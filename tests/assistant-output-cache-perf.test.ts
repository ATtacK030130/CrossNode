import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';
import { TeamChat } from '../packages/coordinator/src/team-chat.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { TeamStore } from '../packages/teams/src/store.ts';

function isFullProjectionSelect(sql: string, table: string): boolean {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  if (!normalized.includes(`FROM ${table}`)) return false;
  // Metadata queries only access octet_length(projection_json) and substr(projection_json, 1, N).
  return normalized.includes('SELECT *') || /SELECT\s+projection_json\b/i.test(normalized);
}

function createSessionDb(t: TestContext, filePath = ':memory:') {
  const db = new DatabaseSync(filePath);
  if (filePath === ':memory:') t.after(() => db.close());
  db.exec(`CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE IF NOT EXISTS session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  return db;
}

test('multiple AssistantOutputStore instances on the same DatabaseSync share memCache and skip full projection_json reads on hot hits', (t) => {
  const db = createSessionDb(t);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s-hot', 'codex');
  const insert = db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
  );
  const largeBody = '🙂🐉中文HotPayload-'.repeat(4000);
  insert.run('s-hot', 'message.delta', JSON.stringify({ text: largeBody }));
  insert.run('s-hot', 'turn.finished', JSON.stringify({ status: 'completed' }));

  const storeA = new AssistantOutputStore(db);
  const expected = storeA.read('s-hot', 'succeeded', largeBody);
  assert.equal(expected.messages[0]?.text, largeBody);

  // Verify MemCacheEntry does not retain a duplicate full `encoded` JSON string.
  const entry = (storeA as any).memCache.get('s-hot');
  assert.ok(entry, 'memCache entry should be populated');
  assert.equal(
    'encoded' in entry,
    false,
    'full encoded string must not be retained in MemCacheEntry',
  );
  assert.equal(typeof entry.encodedLength, 'number');
  assert.equal([...entry.encodedHead].length, 256);

  // Independent store instances bound to the same db (e.g. Conversations, SwarmService, TeamChat, sessions.ts)
  // share the underlying cache and avoid reading full projection_json or re-serializing.
  const storeB = new AssistantOutputStore(db);
  const storeC = new AssistantOutputStore(db);
  assert.equal((storeB as any).memCache, (storeA as any).memCache);
  assert.equal((storeC as any).planCache, (storeA as any).planCache);

  const getSpy = t.mock.method(StatementSync.prototype, 'get');
  const stringifySpy = t.mock.method(JSON, 'stringify');
  const parseSpy = t.mock.method(JSON, 'parse');
  const totalChanges = db.prepare('SELECT total_changes() AS n');
  const beforeChanges = Number(totalChanges.get()!.n);

  for (let i = 0; i < 10; i++) {
    assert.deepEqual(storeB.read('s-hot', 'succeeded', largeBody), expected);
    assert.deepEqual(storeC.read('s-hot', 'succeeded', largeBody), expected);
  }

  const fullProjectionReads = getSpy.mock.calls.filter(
    (call) =>
      call.this instanceof StatementSync &&
      isFullProjectionSelect(call.this.sourceSQL, 'assistant_output_views'),
  );
  assert.equal(
    fullProjectionReads.length,
    0,
    'hot cache hits across instances must not query full projection_json',
  );
  assert.equal(stringifySpy.mock.callCount(), 0, 'hot cache hits must not run JSON.stringify');
  assert.equal(parseSpy.mock.callCount(), 0, 'hot cache hits must not run JSON.parse');
  assert.equal(
    Number(totalChanges.get()!.n) - beforeChanges,
    0,
    'hot cache hits must not write SQLite',
  );
});

test('hot reads refresh LRU order and cursor() queries only event_cursor on uncached rows', (t) => {
  const db = createSessionDb(t);
  const addSession = db.prepare('INSERT INTO agent_sessions VALUES(?,?)');
  const addEvent = db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
  );
  const store = new AssistantOutputStore(db);

  // Populate all 64 slots of memCache: s-0 is oldest, s-63 is newest.
  for (let i = 0; i < 64; i++) {
    const id = `s-${i}`;
    addSession.run(id, 'codex');
    addEvent.run(id, 'message.delta', JSON.stringify({ text: `Reply ${i}` }));
    store.read(id, 'succeeded', `Reply ${i}`);
  }
  assert.equal((store as any).memCache.size, 64);

  // Hot-reading s-0 with processed === 0 refreshes its LRU position so s-1 becomes oldest.
  assert.equal(store.read('s-0', 'succeeded', 'Reply 0').messages[0]?.text, 'Reply 0');

  addSession.run('s-64', 'codex');
  addEvent.run('s-64', 'message.delta', JSON.stringify({ text: 'Reply 64' }));
  store.read('s-64', 'succeeded', 'Reply 64');

  assert.equal((store as any).memCache.has('s-0'), true, 'recently read s-0 must remain in LRU');
  assert.equal((store as any).memCache.has('s-1'), false, 'unread oldest s-1 must be evicted');

  // Verify cursor() on evicted s-1 (event seq 2) uses lightweight SELECT event_cursor instead of SELECT *.
  const getSpy = t.mock.method(StatementSync.prototype, 'get');
  assert.equal(store.cursor('s-1'), 2);
  const cursorSqls = getSpy.mock.calls
    .filter((call) => call.this instanceof StatementSync)
    .map((call) => (call.this as StatementSync).sourceSQL);
  assert.deepEqual(cursorSqls, [
    'SELECT event_cursor FROM assistant_output_views WHERE session_id=?',
  ]);
});

test('direct SQL UPDATE or DELETE on assistant_output_views immediately invalidates shared memCache and recovers', (t) => {
  const db = createSessionDb(t);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s-mut', 'codex');
  const insert = db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
  );
  insert.run('s-mut', 'message.delta', JSON.stringify({ text: 'Alpha-1111' }));

  const writer = new AssistantOutputStore(db);
  const reader = new AssistantOutputStore(db);
  assert.equal(writer.read('s-mut', 'running', '').messages[0]?.text, 'Alpha-1111');
  assert.equal(reader.read('s-mut', 'running', '').messages[0]?.text, 'Alpha-1111');

  // 1. Same-length in-place SQL UPDATE within projection_json invalidates memCache immediately.
  const originalJson = String(
    db
      .prepare('SELECT projection_json FROM assistant_output_views WHERE session_id=?')
      .get('s-mut')!.projection_json,
  );
  const tamperedSameLen = originalJson.replace('Alpha-1111', 'Bravo-2222');
  assert.equal(Buffer.byteLength(tamperedSameLen, 'utf8'), Buffer.byteLength(originalJson, 'utf8'));
  db.prepare('UPDATE assistant_output_views SET projection_json=? WHERE session_id=?').run(
    tamperedSameLen,
    's-mut',
  );
  assert.equal(reader.read('s-mut', 'running', '').messages[0]?.text, 'Bravo-2222');

  // 2. Corrupt JSON SQL UPDATE invalidates memCache, replays authoritative session_events, and heals row.
  db.prepare("UPDATE assistant_output_views SET projection_json='{corrupt' WHERE session_id=?").run(
    's-mut',
  );
  assert.equal(writer.read('s-mut', 'running', '').messages[0]?.text, 'Alpha-1111');
  assert.doesNotThrow(() =>
    JSON.parse(
      String(
        db
          .prepare('SELECT projection_json FROM assistant_output_views WHERE session_id=?')
          .get('s-mut')!.projection_json,
      ),
    ),
  );

  // 3. Direct SQL DELETE invalidates memCache and rebuilds cleanly from session_events.
  db.prepare('DELETE FROM assistant_output_views WHERE session_id=?').run('s-mut');
  assert.equal(reader.read('s-mut', 'running', '').messages[0]?.text, 'Alpha-1111');

  // 4. Direct SQL DELETE when no session_events remain clears memCache and falls back to legacy text.
  db.prepare('DELETE FROM session_events WHERE session_id=?').run('s-mut');
  db.prepare('DELETE FROM assistant_output_views WHERE session_id=?').run('s-mut');
  const fallback = writer.read('s-mut', 'succeeded', 'Legacy retained text');
  assert.equal(fallback.messages[0]?.text, 'Legacy retained text');
  assert.equal(fallback.messages[0]?.basis, 'legacy');
  assert.equal((writer as any).memCache.has('s-mut'), false);
});

test('cold SQLite reads of persisted historical sessions (processed === 0) skip JSON.stringify and table writes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crossnode-output-cache-'));
  const dbPath = path.join(dir, 'state.sqlite');
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Ignore Windows temp cleanup race. */
    }
  });

  // Phase 1: materialize durable views on disk, then close the database completely.
  {
    const db1 = new DatabaseSync(dbPath);
    db1.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
      CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
    db1.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s-done', 'dsh');
    db1.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s-live', 'codex');
    const ins = db1.prepare(
      'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
    );
    ins.run(
      's-done',
      'message.delta',
      JSON.stringify({
        text: 'Final answer 🙂🐉',
        native: {
          method: 'session.event',
          params: {
            sessionId: 'n1',
            event: {
              type: 'assistant/message',
              data: {
                turn: 1,
                step: 1,
                message: {
                  id: 'm1',
                  role: 'assistant',
                  content: [{ type: 'text', text: 'Final answer 🙂🐉' }],
                },
                stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } }],
              },
            },
          },
        },
      }),
    );
    ins.run(
      's-done',
      'native.event',
      JSON.stringify({
        native: {
          method: 'session.event',
          params: {
            sessionId: 'n1',
            event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
          },
        },
      }),
    );
    ins.run(
      's-done',
      'turn.finished',
      JSON.stringify({
        status: 'completed',
        native: {
          method: 'crossnode/turnFinished',
          params: { session_id: 'n1', status: 'completed', reason: 'completed' },
        },
      }),
    );
    ins.run('s-live', 'message.delta', JSON.stringify({ text: 'Streaming chunk 🙂' }));

    const warm = new AssistantOutputStore(db1);
    assert.equal(warm.read('s-done', 'succeeded', '').status, 'completed');
    assert.equal(warm.read('s-live', 'running', '').status, 'streaming');
    db1.close();
  }

  // Phase 2: open a brand-new DatabaseSync (cold WeakMap cache) and verify cold reads skip JSON.stringify & writes.
  const db2 = new DatabaseSync(dbPath);
  t.after(() => db2.close());
  const coldStore = new AssistantOutputStore(db2);
  const totalChanges = db2.prepare('SELECT total_changes() AS n');
  const beforeChanges = Number(totalChanges.get()!.n);
  const stringifySpy = t.mock.method(JSON, 'stringify');
  const getSpy = t.mock.method(StatementSync.prototype, 'get');

  const doneOut = coldStore.read('s-done', 'succeeded', '');
  const liveOut = coldStore.read('s-live', 'running', '');
  assert.equal(doneOut.messages[0]?.text, 'Final answer 🙂🐉');
  assert.equal(doneOut.status, 'completed');
  assert.equal(liveOut.messages[0]?.text, 'Streaming chunk 🙂');
  assert.equal(liveOut.status, 'streaming');

  assert.equal(
    stringifySpy.mock.callCount(),
    0,
    'cold SQLite hits with 0 new events and no terminal mutation must not run JSON.stringify',
  );
  assert.equal(
    Number(totalChanges.get()!.n) - beforeChanges,
    0,
    'cold SQLite hits with 0 new events must not rewrite assistant_output_views',
  );
  const coldFullReads = getSpy.mock.calls.filter(
    (call) =>
      call.this instanceof StatementSync &&
      isFullProjectionSelect(call.this.sourceSQL, 'assistant_output_views'),
  );
  assert.equal(coldFullReads.length, 2, 'cold read loads projection_json once per session');

  // Subsequent reads now hit memCache with zero full projection_json reads.
  getSpy.mock.resetCalls();
  assert.deepEqual(coldStore.read('s-done', 'succeeded', ''), doneOut);
  assert.deepEqual(new AssistantOutputStore(db2).read('s-live', 'running', ''), liveOut);
  const hotFullReads = getSpy.mock.calls.filter(
    (call) =>
      call.this instanceof StatementSync &&
      isFullProjectionSelect(call.this.sourceSQL, 'assistant_output_views'),
  );
  assert.equal(hotFullReads.length, 0);
});

test('TeamChat streams session_events via iterate(), shares projection cache across instances, and recovers from SQL invalidation', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  store.create({
    id: 'team',
    project_id: 'project',
    task_id: 'task',
    name: 'Team',
    goal: 'Verify streaming TeamChat cache',
    supervisor_member_id: 'lead',
    members: [
      {
        id: 'lead',
        agent_profile_id: 'lead',
        expected_profile_revision: 1,
        role: 'builder',
        scope: { modes: ['read'] },
      },
    ],
    limits: { max_jobs: 20, max_supervisor_rounds: 20, max_concurrent: 2 },
  });
  store.start('team', store.get('team').revision);
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);`);

  const host = {
    closed: false,
    store: { pendingApprovals: () => [] },
  } as unknown as Host;
  const chatA = new TeamChat(db, store, () => host);

  store.enqueue(
    'team',
    store.get('team').revision,
    {
      id: 'job-1',
      member_id: 'lead',
      kind: 'supervisor',
      access: 'read',
      prompt: 'Go',
      title: 'job-1',
    },
    { type: 'owner' },
    'enq-1',
  );
  store.claim('team', 'job-1', 'session-1');
  store.bindSession('job-1', 'session-1', 'grant-1');
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session-1', 'codex');

  const insertEvent = db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
  );
  const ts = '2026-11-01T00:00:00.000Z';
  for (let i = 0; i < 64; i++) {
    const raw = { method: 'item/agentMessage/delta', params: { delta: `Chunk-${i}-🙂 ` } };
    const norm = normalizeCodexEvent(raw);
    insertEvent.run('session-1', norm.kind, JSON.stringify({ ...norm, native: raw }), ts);
  }
  const doneRaw = {
    method: 'turn/completed',
    params: { threadId: 't1', turn: { id: 'u1', status: 'completed' } },
  };
  const doneNorm = normalizeCodexEvent(doneRaw);
  insertEvent.run('session-1', doneNorm.kind, JSON.stringify({ ...doneNorm, native: doneRaw }), ts);
  store.finishJob('job-1', 'succeeded');

  const allSpy = t.mock.method(StatementSync.prototype, 'all');
  const iterateSpy = t.mock.method(StatementSync.prototype, 'iterate');
  const firstPage = chatA.page('team', undefined, 20);
  const reply = firstPage.items.find((item) => item.job_id === 'job-1')!;
  assert.ok(reply.text.startsWith('Chunk-0-🙂 Chunk-1-🙂 '));
  assert.equal(reply.state, 'completed');

  // Verify session_events was streamed via .iterate() and NEVER materialized via .all().
  assert.equal(
    allSpy.mock.calls.some(
      (call) =>
        call.this instanceof StatementSync && call.this.sourceSQL.includes('FROM session_events'),
    ),
    false,
    'session_events must not be queried via StatementSync.all()',
  );
  assert.equal(
    iterateSpy.mock.calls.some(
      (call) =>
        call.this instanceof StatementSync && call.this.sourceSQL.includes('FROM session_events'),
    ),
    true,
    'session_events must be streamed via StatementSync.iterate()',
  );

  // Repeated page() calls (including via a second TeamChat instance on the same db) hit both
  // shared caches without reading full projection_json from either table or writing rows.
  const chatB = new TeamChat(db, store, () => host);
  const getSpy = t.mock.method(StatementSync.prototype, 'get');
  const totalChanges = db.prepare('SELECT total_changes() AS n');
  const beforeChanges = Number(totalChanges.get()!.n);

  for (let i = 0; i < 5; i++) {
    assert.deepEqual(chatA.page('team', undefined, 20), firstPage);
    assert.deepEqual(chatB.page('team', undefined, 20), firstPage);
  }

  const fullReads = getSpy.mock.calls.filter(
    (call) =>
      call.this instanceof StatementSync &&
      (isFullProjectionSelect(call.this.sourceSQL, 'team_chat_projection') ||
        isFullProjectionSelect(call.this.sourceSQL, 'assistant_output_views')),
  );
  assert.equal(
    fullReads.length,
    0,
    'steady TeamChat.page() refreshes must not read full projection_json from SQLite',
  );
  assert.equal(
    Number(totalChanges.get()!.n) - beforeChanges,
    0,
    'steady TeamChat.page() refreshes must perform zero SQLite writes',
  );

  // Direct SQL corruption / deletion on team_chat_projection invalidates cache and heals cleanly.
  db.prepare("UPDATE team_chat_projection SET projection_json='{broken' WHERE job_id=?").run(
    'job-1',
  );
  assert.deepEqual(chatB.page('team', undefined, 20), firstPage);

  db.prepare('DELETE FROM team_chat_projection WHERE job_id=?').run('job-1');
  assert.deepEqual(chatA.page('team', undefined, 20), firstPage);
});
