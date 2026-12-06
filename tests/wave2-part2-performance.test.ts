import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import {
  DurableRuntimeJournal,
  durableJournalFilename,
  durableLeaseDigest,
  durableOwnerFilename,
  isRebuildableDurableFrame,
  parseDurableFrame,
} from '../packages/agent-host/src/durable-runtime.ts';
import { streamDurableRuntime } from '../packages/agent-host/src/durable-runtime-observer.ts';
import { promptSha256 } from '../packages/agent-host/src/native-fork.ts';
import { RuntimeBundleVersion } from '../packages/coordinator/src/runtime-bundle-version.ts';
import { RUNTIME_BUNDLE_FILES, CONTROL_SERVICE_BUNDLE_FILE } from '../packages/coordinator/src/runtime-bundle-files.ts';
import { remoteControlIdentity } from '../packages/coordinator/src/remote-controlled-runtime.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { ConversationBranches } from '../packages/coordinator/src/conversation-branches.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { sameSnapshot } from '../packages/workbench/src/lib-live-resource.ts';

async function tempDir(t: TestContext, prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.chmod(dir, 0o700);
  t.after(async () => {
    const resolved = await fs.realpath(dir);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  return dir;
}

const claudeDelta = (id: string, text: string) => ({
  type: 'crossnode.runtime.event',
  id,
  event: {
    type: 'stream_event',
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  },
});

const codexDelta = (id: string, delta: string) => ({
  type: 'crossnode.runtime.event',
  id,
  event: { method: 'item/agentMessage/delta', params: { itemId: 'm1', delta } },
});

const antigravityDelta = (id: string, text: string) => ({
  type: 'crossnode.runtime.event',
  id,
  event: {
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
  },
});

const dshDelta = (id: string, text: string) => ({
  type: 'crossnode.runtime.event',
  id,
  event: {
    method: 'crossnode/assistantStream',
    params: { frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text } } },
  },
});

test('isRebuildableDurableFrame restricts group commit strictly to rebuildable streaming deltas', () => {
  assert.equal(isRebuildableDurableFrame({ type: 'crossnode.runtime.stderr', id: 't1', text: 'warn' }), true);
  assert.equal(isRebuildableDurableFrame(claudeDelta('t1', 'hi')), true);
  assert.equal(isRebuildableDurableFrame(codexDelta('t1', 'hi')), true);
  assert.equal(isRebuildableDurableFrame(antigravityDelta('t1', 'hi')), true);
  assert.equal(isRebuildableDurableFrame(dshDelta('t1', 'hi')), true);

  // Critical lifecycle, tool, usage, replay, and prompt-anchor frames must NEVER be delayed.
  const criticalFrames: Array<Record<string, unknown>> = [
    { type: 'ready' },
    { type: 'crossnode.runtime.accepted', id: 't1' },
    { type: 'crossnode.runtime.done', id: 't1' },
    { type: 'crossnode.runtime.error', id: 't1', code: 'FAILED' },
    { type: 'crossnode.runtime.control_receipt', id: 'c1' },
    { type: 'crossnode.runtime.elicitation_completed', id: 't1' },
    {
      type: 'crossnode.runtime.event',
      id: 't1',
      event: { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } } },
    },
    {
      type: 'crossnode.runtime.event',
      id: 't1',
      event: { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'files_read' } } },
    },
    { type: 'crossnode.runtime.event', id: 't1', event: { method: 'turn/completed', params: {} } },
    { type: 'crossnode.runtime.event', id: 't1', event: { method: 'item/tool/call', params: {} } },
    { type: 'crossnode.runtime.event', id: 't1', event: { method: 'crossnode/promptAnchor', params: { provider: 'claude' } } },
    {
      type: 'crossnode.runtime.event',
      id: 't1',
      event: { method: 'session/update', crossnode: { replay: true }, params: { update: { sessionUpdate: 'agent_message_chunk' } } },
    },
    {
      type: 'crossnode.runtime.event',
      id: 't1',
      event: { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', title: 'read' } } },
    },
    {
      type: 'crossnode.runtime.event',
      id: 't1',
      event: { method: 'crossnode/assistantStream', params: { frame: { type: 'end' } } },
    },
  ];
  for (const frame of criticalFrames) {
    assert.equal(isRebuildableDurableFrame(frame), false, JSON.stringify(frame));
  }
});

test('DurableRuntimeJournal batches rebuildable deltas while keeping exact seq/offset and strict critical/anchor/claim/close flush barriers', async (t) => {
  const dir = await tempDir(t, 'wave2-durable-group-commit-');
  const lease = 'c'.repeat(48);
  const digest = durableLeaseDigest(lease);
  const journalFile = path.join(dir, durableJournalFilename(digest));
  const ownerFile = path.join(dir, durableOwnerFilename);
  const journal = new DurableRuntimeJournal(dir, lease, {
    groupCommitMaxWaitMs: 80,
    groupCommitMaxFrames: 32,
    groupCommitMaxBytes: 64 * 1024,
  });
  t.after(() => journal.close());

  assert.equal(journal.claim('turn-1', { input: { provider: 'claude', prompt: 'hello world' } }), true);

  // Append 10 rebuildable deltas across providers; none should force an immediate flush.
  const appended = [];
  for (let i = 0; i < 10; i++) {
    const frame =
      i % 4 === 0 ? claudeDelta('turn-1', `中文-${i}`)
        : i % 4 === 1 ? codexDelta('turn-1', `tok-${i}`)
          : i % 4 === 2 ? antigravityDelta('turn-1', `ag-${i}`)
            : dshDelta('turn-1', `dsh-${i}`);
    appended.push(journal.append(frame));
  }
  const beforeAnchor = journal.stats();
  assert.equal(beforeAnchor.rebuildable_frames, 10);
  assert.equal(beforeAnchor.pending_frames, 10);
  assert.equal(beforeAnchor.flushes, 0);

  // Appending a promptAnchor MUST synchronously flush all 10 prior deltas + itself BEFORE owner receipt update.
  const anchorFrame = journal.append({
    type: 'crossnode.runtime.event',
    id: 'turn-1',
    event: {
      method: 'crossnode/promptAnchor',
      params: {
        provider: 'claude',
        native_session_id: 'native-1',
        message_id: 'msg-1',
        prompt_sha256: promptSha256('hello world'),
      },
    },
  });
  appended.push(anchorFrame);
  const afterAnchor = journal.stats();
  assert.equal(afterAnchor.pending_frames, 0);
  assert.equal(afterAnchor.flushes, 1);
  assert.equal(afterAnchor.batched_flushes, 1);

  const onDiskAfterAnchor = await fs.readFile(journalFile);
  assert.equal(onDiskAfterAnchor.length, anchorFrame.offset, 'anchor and all prior deltas are physically on disk');
  const ownerAfterAnchor = JSON.parse(await fs.readFile(ownerFile, 'utf8'));
  assert.equal(ownerAfterAnchor.context.anchor_seq, anchorFrame.seq);

  // Burst 40 deltas: hits groupCommitMaxFrames (32) once, leaving 8 buffered until claim() flushes them.
  for (let i = 0; i < 40; i++) appended.push(journal.append(claudeDelta('turn-1', `burst-${i}`)));
  assert.equal(journal.stats().flushes, 2);
  assert.equal(journal.stats().pending_frames, 8);

  // claim() MUST flush all pending deltas before admitting turn-2 and clearing owner.context.
  assert.equal(journal.claim('turn-2', { input: { provider: 'claude', prompt: 'second' } }), true);
  assert.equal(journal.stats().pending_frames, 0);
  assert.equal(journal.stats().flushes, 3);
  assert.equal((await fs.readFile(journalFile)).length, appended.at(-1)!.offset);

  // Buffer 5 stderr chunks and verify timer-based flush persists them within groupCommitMaxWaitMs.
  for (let i = 0; i < 5; i++) appended.push(journal.append({ type: 'crossnode.runtime.stderr', id: 'turn-2', text: `err-${i}` }));
  assert.equal(journal.stats().pending_frames, 5);
  await delay(140);
  assert.equal(journal.stats().pending_frames, 0);
  assert.equal(journal.stats().flushes, 4);

  // Final buffered deltas flushed synchronously on close() before closed owner record.
  for (let i = 0; i < 4; i++) appended.push(journal.append(codexDelta('turn-2', `tail-${i}`)));
  assert.equal(journal.stats().pending_frames, 4);
  journal.close();
  assert.equal(journal.stats().pending_frames, 0);
  assert.equal(journal.stats().flushes, 5);
  assert.equal(appended.length, 60);

  const finalBytes = await fs.readFile(journalFile);
  let cursor = { seq: 0, offset: 0 };
  const lines = finalBytes.toString('utf8').trimEnd().split('\n');
  assert.equal(lines.length, appended.length);
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseDurableFrame(lines[i]!, digest, cursor);
    assert.equal(parsed.seq, appended[i]!.seq);
    assert.equal(parsed.offset, appended[i]!.offset);
    cursor = { seq: parsed.seq, offset: parsed.offset };
  }
  assert.equal(cursor.offset, finalBytes.length);
  const closedOwner = JSON.parse(await fs.readFile(ownerFile, 'utf8'));
  assert.equal(closedOwner.state, 'closed');
  assert.equal(closedOwner.seq, cursor.seq);
  assert.equal(closedOwner.offset, cursor.offset);
});

test('durable runtime observer streams grouped delta batches continuously without gaps', async (t) => {
  const dir = await tempDir(t, 'wave2-durable-observer-batch-');
  const lease = 'f'.repeat(48);
  const journal = new DurableRuntimeJournal(dir, lease, { groupCommitMaxWaitMs: 15, groupCommitMaxFrames: 16 });
  const bootstrap = path.join(dir, 'runtime-bootstrap.json');
  await fs.writeFile(
    bootstrap,
    JSON.stringify({
      runtime_directory: dir,
      command_file: path.join(dir, 'command.json'),
      durable: true,
      parent_stdin: false,
      protocol_version: 3,
      control_lease: lease,
    }),
    { mode: 0o600 },
  );
  const received: Array<{ seq?: number; offset?: number; frame?: { type?: string } }> = [];
  const abort = new AbortController();
  const streaming = streamDurableRuntime({
    filename: bootstrap,
    digest: journal.digest,
    seq: 0,
    offset: 0,
    signal: abort.signal,
    write: async (line) => {
      const parsed = JSON.parse(line);
      if (typeof parsed.seq === 'number') received.push(parsed);
    },
  });
  try {
    for (let i = 0; i < 35; i++) journal.append(claudeDelta('obs-1', `chunk-${i}`));
    journal.append({ type: 'crossnode.runtime.done', id: 'obs-1' });
    journal.close();
    await streaming;
  } finally {
    abort.abort();
  }
  assert.equal(received.length, 36);
  assert.equal(received[0]!.seq, 1);
  assert.equal(received.at(-1)!.seq, 36);
  assert.equal(received.at(-1)!.frame?.type, 'crossnode.runtime.done');
  assert.ok(journal.stats().flushes <= 4, `expected <=4 flushes for 36 frames, got ${journal.stats().flushes}`);
});

test('RuntimeBundleVersion.snapshot reuses cached bytes and SHA-256 digests and invalidates on disk change', async (t) => {
  const dir = await tempDir(t, 'wave2-bundle-snapshot-');
  const contents = Object.fromEntries(
    RUNTIME_BUNDLE_FILES.map((name) => [name, Buffer.from(`bundle-body:${name}`)]),
  );
  await Promise.all(
    Object.entries(contents).map(([name, bytes]) => fs.writeFile(path.join(dir, name), bytes)),
  );
  const originalRead = fs.readFile.bind(fs);
  const readSpy = t.mock.method(fs, 'readFile', ((...args: Parameters<typeof fs.readFile>) =>
    originalRead(...args)) as typeof fs.readFile);
  syncBuiltinESMExports();
  t.after(() => {
    readSpy.mock.restore();
    syncBuiltinESMExports();
  });

  const bundles = new RuntimeBundleVersion(dir);
  const snap1 = await bundles.snapshot();
  assert.equal(readSpy.mock.callCount(), RUNTIME_BUNDLE_FILES.length);

  // Subsequent identity/controlIdentity/preparationIdentity/snapshot calls must perform ZERO disk reads!
  const [prepId, ctrlId, liveId, snap2] = await Promise.all([
    bundles.preparationIdentity(),
    bundles.controlIdentity(),
    bundles.identity(),
    bundles.snapshot(),
  ]);
  assert.equal(readSpy.mock.callCount(), RUNTIME_BUNDLE_FILES.length);
  assert.equal(snap1.version, prepId);
  assert.equal(snap2.version, prepId);
  assert.equal(snap1.controlVersion, ctrlId);
  assert.ok(liveId.startsWith('sha256:'));
  assert.equal(
    snap1.controlVersion,
    createHash('sha256').update(contents[CONTROL_SERVICE_BUNDLE_FILE]!).digest('hex'),
  );
  assert.equal(
    snap1.totalBytes,
    Object.values(contents).reduce((sum, buf) => sum + buf.length, 0),
  );
  assert.deepEqual(
    remoteControlIdentity('/opt/crossnode', '/opt/crossnode/run', '/opt/crossnode/bundles/v1', snap1.files[CONTROL_SERVICE_BUNDLE_FILE], 'linux', snap1.controlVersion),
    remoteControlIdentity('/opt/crossnode', '/opt/crossnode/run', '/opt/crossnode/bundles/v1', snap1.files[CONTROL_SERVICE_BUNDLE_FILE], 'linux'),
  );

  // Mutate a single file on disk -> only that 1 file is re-read and version updates immediately.
  const updated = Buffer.from('rebuilt-control-service-v2');
  await fs.writeFile(path.join(dir, CONTROL_SERVICE_BUNDLE_FILE), updated);
  const snap3 = await bundles.snapshot();
  assert.equal(readSpy.mock.callCount(), RUNTIME_BUNDLE_FILES.length + 1);
  assert.notEqual(snap3.version, snap1.version);
  assert.equal(snap3.controlVersion, createHash('sha256').update(updated).digest('hex'));
});

test('batched Conversations.list/listArchived/listDeleted/unreadCounts match get() exactly and eliminate N+1 reads', async (t) => {
  const db = new DatabaseSync(':memory:');
  const sessions = new Sessions(db, new Nodes(db));
  const profiles = new AgentProfiles(db);
  profiles.create({ id: 'p-claude', name: 'Claude', provider: 'claude', node_id: 'local', executable: process.execPath });
  const conversations = new Conversations(db, sessions, profiles, {
    assertProject() {},
    host() { throw Error('No Host access expected'); },
    async validate() {},
    async issueGrant() { throw Error('No execution expected'); },
    async abandonGrant() {},
    launch() { throw Error('No execution expected'); },
  } as any);
  const branches = new ConversationBranches(db);
  t.after(async () => {
    await sessions.close();
    db.close();
  });

  const seedTurn = (
    chatId: string,
    projectId: string,
    turnId: string,
    status: string,
    createdAt: string,
    completedAt?: string,
  ) => {
    db.prepare(
      `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,context_reset,created_at,updated_at)
       VALUES(?,?,?,'h','q','a',?,0,?,?)`,
    ).run(turnId, chatId, turnId, status, createdAt, createdAt);
    db.prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at)
       VALUES(?,?,'local','g','claude',?,'h','{}',?,'native','{}',?,?)`,
    ).run(turnId, projectId, turnId, status, createdAt, createdAt);
    if (completedAt) {
      db.prepare(
        `INSERT INTO conversation_turn_timing(session_id,started_at,first_response_at,response_completed_at,response_status,finished_at,queued_at)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(turnId, createdAt, completedAt, completedAt, status === 'failed' ? 'failed' : 'completed', completedAt, null);
    }
  };

  // Seed 24 diverse conversations across 3 projects.
  const allActiveIds: string[] = [];
  for (let i = 0; i < 24; i++) {
    const projectId = `proj-${i % 3}`;
    const id = `chat-${String(i).padStart(2, '0')}`;
    conversations.create({ id, project_id: projectId, agent_profile_id: 'p-claude', expected_profile_revision: 1 });
    const baseTime = `2026-11-01T00:${String(i).padStart(2, '0')}:00.000Z`;
    const doneTime = `2026-11-01T00:${String(i).padStart(2, '0')}:30.000Z`;
    db.prepare('UPDATE conversations SET created_at=?,updated_at=? WHERE id=?').run(baseTime, baseTime, id);
    if (i % 6 === 0) {
      // empty conversation
    } else if (i % 6 === 1) {
      // unread succeeded
      seedTurn(id, projectId, `t-${i}-1`, 'succeeded', baseTime, doneTime);
    } else if (i % 6 === 2) {
      // read succeeded
      seedTurn(id, projectId, `t-${i}-1`, 'succeeded', baseTime, doneTime);
      db.prepare('INSERT OR REPLACE INTO conversation_reads(conversation_id,read_at) VALUES(?,?)').run(id, '2026-11-01T01:00:00.000Z');
    } else if (i % 6 === 3) {
      // unread failed -> attention: 'failed'
      seedTurn(id, projectId, `t-${i}-1`, 'failed', baseTime, doneTime);
    } else if (i % 6 === 4) {
      // awaiting_approval -> attention: 'input'
      seedTurn(id, projectId, `t-${i}-1`, 'awaiting_approval', baseTime);
    } else {
      // branched conversation with 2 turns
      seedTurn(id, projectId, `t-${i}-1`, 'succeeded', baseTime, doneTime);
      seedTurn(id, projectId, `t-${i}-2`, 'succeeded', baseTime, doneTime);
      branches.ensure(id);
      branches.fork(id, `t-${i}-1`, [`t-${i}-1`], `branch-${i}`, 'Edited');
    }
    if (i === 20) db.prepare('UPDATE conversations SET archived_at=? WHERE id=?').run('2026-11-02T00:00:00.000Z', id);
    else if (i === 21) db.prepare('UPDATE conversations SET deleted_at=? WHERE id=?').run('2026-11-02T00:00:00.000Z', id);
    else allActiveIds.push(id);
  }

  // 1. Exact parity between batched list()/listArchived()/listDeleted() and individual get().
  const profileGetSpy = t.mock.method(profiles, 'get');
  const listed = conversations.list({ limit: 50 });
  assert.equal(listed.length, allActiveIds.length);
  assert.equal(profileGetSpy.mock.callCount(), 1, 'list() must deduplicate agent_profile lookups across all conversations');
  for (const item of listed) {
    assert.deepEqual(item, conversations.get(item.id), `list parity mismatch for ${item.id}`);
  }

  const archived = conversations.listArchived({ limit: 50 });
  assert.equal(archived.length, 1);
  assert.deepEqual(archived[0], conversations.get('chat-20'));

  const deleted = conversations.listDeleted({ limit: 50 });
  assert.equal(deleted.length, 1);
  assert.deepEqual(deleted[0], conversations.get('chat-21'));

  // 2. Exact parity of unreadCounts() with ZERO full sessions.get() / profiles.get() calls for non-unknown turns.
  const sessionGetSpy = t.mock.method(sessions, 'get');
  profileGetSpy.mock.resetCalls();
  const actualCounts = conversations.unreadCounts().sort((a, b) => a.project_id.localeCompare(b.project_id));
  assert.equal(sessionGetSpy.mock.callCount(), 0, 'unreadCounts() must avoid full sessions.get() for non-unknown turns');
  assert.equal(profileGetSpy.mock.callCount(), 0, 'unreadCounts() must not hydrate agent profiles');

  const expectedMap = new Map<string, { unread: number; attention: number }>();
  for (const id of allActiveIds) {
    const conv = conversations.get(id);
    if (!conv.unread && conv.attention === 'none') continue;
    const entry = expectedMap.get(conv.project_id) ?? { unread: 0, attention: 0 };
    if (conv.unread) entry.unread++;
    if (conv.attention !== 'none') entry.attention++;
    expectedMap.set(conv.project_id, entry);
  }
  const expectedCounts = [...expectedMap]
    .map(([project_id, c]) => ({ project_id, ...c }))
    .sort((a, b) => a.project_id.localeCompare(b.project_id));
  assert.deepEqual(actualCounts, expectedCounts);
});

test('sameSnapshot matches JSON equality semantics and short-circuits unchanged shared references', () => {
  let accessed = 0;
  const heavySharedTurn = {};
  Object.defineProperty(heavySharedTurn, 'body', {
    enumerable: true,
    get() {
      accessed++;
      return 'large markdown body';
    },
  });
  const previous = [heavySharedTurn, { id: 'tail', text: 'hello', extra: undefined }];
  const unchangedTail = [heavySharedTurn, { id: 'tail', text: 'hello' }];
  const changedTail = [heavySharedTurn, { id: 'tail', text: 'hello world' }];

  assert.equal(sameSnapshot(previous, unchangedTail), true);
  assert.equal(accessed, 0, 'unchanged shared element must not be traversed or serialized');
  assert.equal(sameSnapshot(previous, changedTail), false);
  assert.equal(accessed, 0, 'shared prefix must not be traversed even when tail changes');
  assert.equal(sameSnapshot({ a: -0, b: [1, { c: null }] }, { a: 0, b: [1, { c: null }] }), true);
  assert.equal(sameSnapshot({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(sameSnapshot(undefined, { a: 1 }), false);
});
