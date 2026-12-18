import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  DurableRuntimeJournal,
  durableJournalFilename,
  isRebuildableDurableFrame,
  parseDurableFrame,
  type DurableRuntimeJournalOptions,
} from '../packages/agent-host/src/durable-runtime.ts';

function openJournal(t: TestContext, options?: DurableRuntimeJournalOptions) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnode-disk-io-runtime-'));
  let journal: DurableRuntimeJournal | undefined;
  t.after(() => {
    journal?.close();
    const actual = fs.realpathSync(directory);
    assert.equal(path.dirname(actual), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-disk-io-runtime-'));
    fs.rmSync(actual, { recursive: true });
  });
  journal = new DurableRuntimeJournal(directory, 'a'.repeat(48), options);
  const file = path.join(directory, durableJournalFilename(journal.digest));
  return { journal, file };
}

const delta = (i: number) => ({
  type: 'crossnode.runtime.event', id: 't',
  event: { method: 'item/agentMessage/delta', params: { delta: '片段' + i } },
});
const speed = {
  tokens_per_second: 12, duration_ms: 1000, output_tokens: 12,
  quality: 'estimated', phase: 'streaming', basis: 'generation',
};
const dashboard = (reading: Record<string, unknown>) => ({
  type: 'crossnode.runtime.dashboard', id: 't',
  update: { version: 1, provider: 'codex', observed_at: '2026-12-14T12:00:00Z', ...reading },
});

test('disk IO: 20 ms durable deltas and 1 ms dashboard frames batch without losing order or cursors', t => {
  const { journal, file } = openJournal(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames = [journal.append(delta(0))];
  t.mock.timers.tick(12);
  assert.equal(fs.statSync(file).size, frames[0]!.offset, 'first output retains the 12 ms window');
  t.mock.timers.tick(8);
  for (let i = 1; i < 100; i++) {
    frames.push(journal.append(delta(i)));
    t.mock.timers.tick(20);
  }
  const streaming = journal.stats();
  assert.equal(streaming.pending_frames, 0);
  assert.ok(streaming.flushes <= 35, 'a continuous stream must not sync once per frame');
  for (let i = 0; i < 100; i++) {
    frames.push(journal.append(dashboard({ speed: { ...speed, duration_ms: i } })));
    t.mock.timers.tick(1);
  }
  assert.ok(journal.stats().pending_frames > 0);
  journal.close();
  const telemetryFlushes = journal.stats().flushes - streaming.flushes;
  assert.ok(telemetryFlushes <= 4);
  t.diagnostic(`100 deltas: ${streaming.flushes} syncs, 100 display readings: ${telemetryFlushes} syncs`);

  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, frames.length);
  let cursor = { seq: 0, offset: 0 };
  for (const [index, line] of lines.entries()) {
    const parsed = parseDurableFrame(line, journal.digest, cursor);
    assert.deepEqual(parsed, frames[index]);
    cursor = parsed;
  }
  assert.equal(cursor.offset, fs.statSync(file).size);
  assert.throws(() => parseDurableFrame(lines[0]!, journal.digest, cursor), /cursor/);
  assert.throws(() => parseDurableFrame(lines[1]!, journal.digest, { seq: 0, offset: 0 }), /cursor/);
});

test('disk IO: usage evidence and critical frames flush display telemetry immediately', t => {
  const { journal, file } = openJournal(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const usage = { entries: [{
    entry_key: 'call-1', input_tokens: 2, output_tokens: 3, total_tokens: 5,
    cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, calls: 1,
  }] };
  const display = dashboard({ speed });
  assert.ok(isRebuildableDurableFrame(display));
  assert.ok(isRebuildableDurableFrame(dashboard({ quota: { status: 'available', windows: [] } })));
  assert.ok(isRebuildableDurableFrame(dashboard({
    context: { used_tokens: 1, window_tokens: 100, used_percent: 1, quality: 'reported' },
  })));
  for (const barrier of [
    dashboard({ speed, usage }), dashboard({ usage }), dashboard({}), dashboard({ version: 2, speed }),
    { type: 'crossnode.runtime.dashboard', id: 't', update: null },
    { type: 'crossnode.runtime.accepted', id: 't' },
    { type: 'crossnode.runtime.event', id: 't', event: { method: 'session/request_permission' } },
    { type: 'crossnode.runtime.event', id: 't', event: { method: 'item/tool/call' } },
    { type: 'crossnode.runtime.control_receipt', id: 't' },
    { type: 'crossnode.runtime.error', id: 't' },
    { type: 'crossnode.runtime.done', id: 't' },
  ]) {
    assert.equal(isRebuildableDurableFrame(barrier), false);
    journal.append(display);
    assert.equal(journal.stats().pending_frames, 1);
    const last = journal.append(barrier);
    assert.equal(journal.stats().pending_frames, 0);
    assert.equal(fs.statSync(file).size, last.offset);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8').trimEnd().split('\n').at(-1)!), last);
  }

  journal.append(display);
  assert.equal(journal.claim('turn-2', { prompt: 'next' }), true);
  assert.equal(journal.stats().pending_frames, 0);
  journal.append(display);
  const first = journal.append(delta(1));
  t.mock.timers.tick(12);
  assert.equal(fs.statSync(file).size, first.offset, 'earlier display telemetry must not delay the first delta');
  journal.append(delta(2));
  t.mock.timers.tick(47);
  assert.equal(journal.stats().pending_frames, 1);
  t.mock.timers.tick(1);
  assert.equal(journal.stats().pending_frames, 0);
});

test('disk IO: explicit durable window, frame and byte thresholds still take precedence', t => {
  const { journal } = openJournal(t, { groupCommitMaxWaitMs: 70, groupCommitMaxFrames: 3 });
  const disabled = openJournal(t, { groupCommitMaxWaitMs: 0 }).journal;
  const limited = openJournal(t, { groupCommitMaxBytes: 1 }).journal;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const writer of [disabled, limited]) {
    writer.append(dashboard({ speed }));
    assert.equal(writer.stats().flushes, 1);
  }
  journal.append(dashboard({ speed }));
  journal.append(delta(1));
  t.mock.timers.tick(69);
  assert.equal(journal.stats().flushes, 0);
  t.mock.timers.tick(1);
  assert.equal(journal.stats().flushes, 1);
  for (let i = 0; i < 3; i++) journal.append(delta(i));
  assert.equal(journal.stats().flushes, 2);
});

test('disk IO: reasoning without a lifecycle boundary does not delay the first visible answer', t => {
  const { journal, file } = openJournal(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chunk = (sessionUpdate: string) => journal.append({
    type: 'crossnode.runtime.event', id: 't',
    event: { method: 'session/update', params: { update: { sessionUpdate, content: { type: 'text', text: 'hi' } } } },
  });
  chunk('agent_thought_chunk');
  t.mock.timers.tick(12);
  const text = chunk('agent_message_chunk');
  t.mock.timers.tick(12);
  assert.equal(fs.statSync(file).size, text.offset);
  chunk('agent_message_chunk');
  t.mock.timers.tick(20);
  assert.equal(journal.stats().pending_frames, 1);
  journal.append({ type: 'crossnode.runtime.control_receipt', id: 't' });
  const resumed = chunk('agent_message_chunk');
  t.mock.timers.tick(12);
  assert.equal(fs.statSync(file).size, resumed.offset);
});

test('disk IO: failed timed sync never reports a durable close or accepts a later command', t => {
  const errors: unknown[] = [];
  const { journal, file } = openJournal(t, { onFlushError: error => errors.push(error) });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failure = new Error('simulated durable sync failure');
  const sync = t.mock.method(fs, 'fdatasyncSync', () => { throw failure; });
  syncBuiltinESMExports();
  try {
    journal.append(dashboard({ speed }));
    t.mock.timers.tick(48);
    assert.deepEqual(errors, [failure]);
    assert.throws(() => journal.append(delta(1)), failure);
    assert.throws(() => journal.claim('next', {}), failure);
    assert.throws(() => journal.close(), failure);
    const owner = path.join(path.dirname(file), 'runtime-durable-owner.json');
    assert.equal(JSON.parse(fs.readFileSync(owner, 'utf8')).state, 'running');
  } finally {
    sync.mock.restore();
    syncBuiltinESMExports();
  }
});
