import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { AntigravitySubagentTracker } from '../packages/agent-host/src/antigravity-subagents.ts';

async function brain(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-disk-io-brain-'));
  const events: Record<string, unknown>[] = [];
  const tracker = new AntigravitySubagentTracker({
    brainBaseDir: dir, rootSessionId: 'root', emit: event => events.push(event),
    sendCancelChild: () => {}, pollIntervalMs: 60_000,
  });
  t.after(async () => {
    tracker.close();
    const actual = await fs.realpath(dir);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-disk-io-brain-'));
    await fs.rm(actual, { recursive: true });
  });
  const messages = (id: string) => path.join(dir, id, '.system_generated', 'messages');
  const subagents = path.join(dir, 'root', '.system_generated', 'subagents');
  for (const folder of [messages('root'), messages('child'), subagents]) {
    await fs.mkdir(folder, { recursive: true });
  }
  return {
    tracker, events,
    meta: path.join(subagents, 'child.json'),
    reply: (name: string) => path.join(messages('root'), name + '.json'),
    inbox: (name: string) => path.join(messages('child'), name + '.json'),
  };
}

const message = (sender: string, content: string, call: string) => JSON.stringify({
  timestamp: '2026-12-14T12:00:00Z', content,
  sourceMetadata: { tool: { conversationId: sender, toolCall: { id: call } } },
});
const metadata = (state: 'ALIVE' | 'KILLED') => JSON.stringify({
  conversationId: 'child', state: 'SUBAGENT_STATE_' + state,
}).padEnd(96);

async function replaceWithSameSizeAndTime(filename: string, data: string) {
  const replacement = filename + '.next';
  const original = await fs.stat(filename);
  assert.equal(Buffer.byteLength(data), original.size);
  await fs.writeFile(replacement, data);
  await fs.utimes(replacement, original.atime, original.mtime);
  await fs.rename(replacement, filename);
}

test('disk IO: unchanged Antigravity history and subagent metadata reuse their projections without replay', async t => {
  const { tracker, events, meta, reply, inbox } = await brain(t);
  await fs.writeFile(meta, metadata('ALIVE'));
  await fs.writeFile(inbox('init'), message('root', 'initial task', 'invoke'));
  await fs.writeFile(inbox('read'), '{"init":true}');
  const history = message('child', 'a'.repeat(10_000), 'old-reply');
  await Promise.all(Array.from({ length: 100 }, (_, i) => fs.writeFile(reply('old-' + i), history)));
  const reads = t.mock.method(fs, 'readFile');
  const stats = t.mock.method(fs, 'lstat');
  await tracker.baselineBrain();
  assert.equal(reads.mock.callCount(), 102);
  assert.equal(stats.mock.calls.filter(c => c.arguments[0] === inbox('init')).length, 1);
  assert.equal(events.length, 0);
  tracker.beginTurn();
  reads.mock.resetCalls();
  for (let pass = 0; pass < 5; pass++) await tracker.syncBrain();
  assert.equal(reads.mock.callCount(), 0, 'no unchanged JSON file should be reread');
  assert.equal(events.length, 0, 'cold baseline and read.json are silent');
  await fs.writeFile(reply('old-10'), message('child', 'old edited reply', 'old-reply'));
  await tracker.syncBrain();
  assert.deepEqual(reads.mock.calls.map(c => c.arguments[0]), [reply('old-10')]);
  assert.equal(events.length, 0, 'redelivery of a known message ID must not replay it');
  t.diagnostic('100 history messages: 0 JSON rereads over five unchanged scans, 1 after a single edit');

  // A temporarily removed file is no longer cached, even if the same inode returns.
  await fs.rename(reply('old-10'), reply('old-10') + '.removed');
  await tracker.syncBrain();
  await fs.rename(reply('old-10') + '.removed', reply('old-10'));
  await tracker.syncBrain();
  assert.equal(reads.mock.callCount(), 2);
  assert.equal(events.length, 0);
});

test('disk IO: Antigravity sees same-size replacements with restored mtime and preserves early replies', async t => {
  const { tracker, meta, reply, inbox } = await brain(t);
  const time = new Date('2026-12-14T12:00:00Z');
  await fs.writeFile(reply('early'), message('child', 'early answer', 'call-1'));
  await tracker.syncBrain();
  await fs.writeFile(meta, metadata('ALIVE'));
  await fs.utimes(meta, time, time);
  await fs.writeFile(inbox('init'), message('root', 'task', 'invoke'));
  await fs.writeFile(reply('late'), message('other', 'late answer', 'call-2'));
  await fs.utimes(reply('late'), time, time);
  await tracker.syncBrain();
  const child = tracker.resolveChild('child')!;
  assert.equal(child.output, 'early answer');
  assert.equal(child.status, 'running');

  await replaceWithSameSizeAndTime(reply('late'), message('child', 'late answer', 'call-2'));
  await replaceWithSameSizeAndTime(meta, metadata('KILLED'));
  await tracker.settleTurn('completed');
  assert.equal(child.output, 'late answer');
  assert.equal(child.status, 'cancelled');
  assert.equal(child.attemptSeq, 1);
});

test('disk IO: truncated Antigravity files never supply stale data or mask a later repair', async t => {
  const { tracker, meta, inbox, reply } = await brain(t);
  await fs.writeFile(meta, metadata('ALIVE'));
  await fs.writeFile(inbox('init'), message('root', 'task', 'invoke'));
  await tracker.syncBrain();
  const child = tracker.resolveChild('child')!;
  await fs.truncate(meta, 2);
  await fs.writeFile(reply('repair'), message('child', 'new answer', 'reply'));
  const reads = t.mock.method(fs, 'readFile');
  await tracker.syncBrain();
  await tracker.syncBrain();
  assert.equal(child.output, '', 'a broken metadata file must not reuse an old child binding');
  assert.equal(reads.mock.calls.filter(c => c.arguments[0] === meta).length, 2);
  await fs.writeFile(meta, metadata('ALIVE'));
  await tracker.syncBrain();
  assert.equal(child.output, 'new answer');
  await fs.writeFile(inbox('wake'), '{"content":"missing timestamp"}');
  await tracker.syncBrain();
  await tracker.syncBrain();
  assert.equal(reads.mock.calls.filter(c => c.arguments[0] === inbox('wake')).length, 2);
  assert.equal(child.attemptSeq, 1);
  await fs.writeFile(inbox('wake'), message('root', 'follow up', 'call-2'));
  await tracker.syncBrain();
  await tracker.syncBrain();
  assert.equal(child.attemptSeq, 2);
  assert.equal(child.attemptId, 'call-2');
  assert.equal(child.output, '', 'the old answer must not be reused on a wake-up');
});
