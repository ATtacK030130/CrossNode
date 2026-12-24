import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';

test('Session keyset pagination reaches old records, preserves ties and scopes cursors', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-session-pages-'));
  const db = new DatabaseSync(path.join(directory, 'sessions.sqlite'));
  const sessions = new Sessions(db, new Nodes(db));
  t.after(async () => {
    await sessions.close();
    db.close();
    // The recursive cleanup target is the exact directory created for this test.
    assert.equal(await fs.realpath(directory), path.resolve(directory));
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-session-pages-'));
    await fs.rm(directory, { recursive: true });
  });
  const insert = db.prepare(
    `INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
      VALUES(?,?,'local','fixture-grant','claude',?,'fixture-hash','{}','succeeded',?,?)`,
  );
  const expected: string[] = [];
  for (let i = 0; i < 237; i++) {
    const sessionId = 'session-' + String(i).padStart(3, '0');
    // Deliberately create large groups sharing the same timestamp.
    const timestamp = new Date(Date.UTC(2026, 9, 25, 0, Math.floor(i / 80))).toISOString();
    insert.run(sessionId, 'project-a', sessionId, timestamp, timestamp);
    expected.unshift(sessionId);
  }
  insert.run(
    'other-project-session',
    'project-b',
    'other-project-key',
    '2026-10-26T00:00:00.000Z',
    '2026-10-26T00:00:00.000Z',
  );
  const first = sessions.list('project-a');
  assert.equal(first.length, 100);
  assert.deepEqual(
    first.map((s) => s.id),
    expected.slice(0, 100),
  );
  const visited = first.map((s) => s.id);
  let before = first.at(-1)!.id;
  for (;;) {
    const page = sessions.list('project-a', { limit: 37, before });
    if (!page.length) break;
    visited.push(...page.map((s) => s.id));
    before = page.at(-1)!.id;
  }
  assert.deepEqual(visited, expected);
  assert.equal(new Set(visited).size, 237);
  assert.equal(sessions.list('project-a', { limit: 200 }).length, 200);
  const all = sessions.list(undefined, { limit: 200 });
  assert.equal(all[0].id, 'other-project-session');
  assert.deepEqual(
    sessions.list(undefined, { limit: 200, before: all.at(-1)!.id }).map((s) => s.id),
    expected.slice(199),
  );
  assert.throws(() => sessions.list('project-a', { before: 'missing-session' }), {
    code: 'INVALID_REQUEST',
  });
  assert.throws(() => sessions.list('project-a', { before: 'other-project-session' }), {
    code: 'INVALID_REQUEST',
  });
  for (const limit of [0, 201, -1, 1.5, Number.NaN])
    assert.throws(() => sessions.list('project-a', { limit }));
  assert.throws(() => sessions.list('project-a', { before: '../invalid' }));

  // Newer inserts between page requests must not shift the next page or repeat rows.
  const originalPage = sessions.list('project-a', { limit: 80 });
  insert.run(
    'session-new',
    'project-a',
    'new-session-key',
    '2026-10-27T00:00:00.000Z',
    '2026-10-27T00:00:00.000Z',
  );
  assert.deepEqual(
    sessions.list('project-a', { limit: 200, before: originalPage.at(-1)!.id }).map((s) => s.id),
    expected.slice(80),
  );
});

test('sessions.events exclude_kinds filters noise rows in SQLite while preserving sequence order', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-session-events-filter-'));
  const db = new DatabaseSync(path.join(directory, 'sessions.sqlite'));
  const sessions = new Sessions(db, new Nodes(db));
  t.after(async () => {
    await sessions.close();
    db.close();
    await fs.rm(directory, { recursive: true });
  });
  const now = '2026-11-21T00:00:00.000Z';
  db.prepare(
    `INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
      VALUES('session-noisy','project-a','local','fixture-grant','claude','key-noisy','hash','{}','failed',?,?)`,
  ).run(now, now);
  const insertEvent = db.prepare(
    `INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES('session-noisy',?,'{}',?)`,
  );
  insertEvent.run('session.event', now);
  insertEvent.run('stream.event', now);
  insertEvent.run('message.delta', now);
  insertEvent.run('host.tool_result', now);
  insertEvent.run('stream.event', now);
  insertEvent.run('turn.finished', now);

  const parsed = procedures['sessions.events'].parse({
    session_id: 'session-noisy',
    after: 0,
    limit: 200,
    exclude_kinds: ['stream.event', 'message.delta'],
  });
  const filtered = sessions.events(
    parsed.session_id,
    parsed.after,
    parsed.limit,
    parsed.latest,
    parsed.exclude_kinds,
  );
  assert.deepEqual(
    filtered.map((event) => event.kind),
    ['session.event', 'host.tool_result', 'turn.finished'],
  );
  assert.equal(sessions.events('session-noisy', 0, 200, false).length, 6);
});

test("sessions.events stream_events 'usage' keeps the token frames of a stream and drops its deltas", async (t) => {
  const db = new DatabaseSync(':memory:');
  const sessions = new Sessions(db, new Nodes(db));
  t.after(async () => { await sessions.close(); db.close(); });
  const now = '2026-12-24T00:00:00.000Z';
  db.prepare(
    `INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
      VALUES('streaming','p','local','g','claude','k','h','{}','running',?,?)`,
  ).run(now, now);
  const insert = db.prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES('streaming',?,?,?)");
  const frame = (type: string) => insert.run('stream.event', JSON.stringify({ native: { type: 'stream_event', event: { type } } }), now);
  frame('message_start');
  frame('content_block_start');
  for (let i = 0; i < 300; i++) frame('content_block_delta');
  insert.run('native.event', '{}', now);
  frame('message_delta');
  frame('message_stop');
  const call = (extra: object) => {
    const p = procedures['sessions.events'].parse({ session_id: 'streaming', limit: 200, ...extra });
    return sessions.events(p.session_id, p.after, p.limit, p.latest, p.exclude_kinds, p.stream_events)
      .map((event) => event.payload.native?.event.type ?? event.kind);
  };
  assert.deepEqual(call({ stream_events: 'usage' }), ['message_start', 'native.event', 'message_delta', 'message_stop']);
  assert.deepEqual(call({ stream_events: 'usage', exclude_kinds: ['native.event'] }), ['message_start', 'message_delta', 'message_stop']);
  assert.equal(call({}).length, 200, 'other callers still read every row');
  assert.equal(call({ stream_events: 'all' }).length, 200);
});

test('sessions.events exclude_subagents drops only what subagents report about themselves', async (t) => {
  const db = new DatabaseSync(':memory:');
  const sessions = new Sessions(db, new Nodes(db));
  t.after(async () => { await sessions.close(); db.close(); });
  const now = '2026-12-24T00:00:00.000Z';
  db.prepare(
    `INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
      VALUES('parent','p','local','g','claude','k','h','{}','running',?,?)`,
  ).run(now, now);
  const insert = db.prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES('parent',?,?,?)");
  const add = (payload: unknown, kind = 'native.event') => insert.run(kind, JSON.stringify(payload), now);
  add({ native: { type: 'assistant' } });
  for (let i = 0; i < 150; i++) {
    add({ native: { method: 'crossnode/subagent', params: { native_id: 'child' } } });
    add({ native: { method: 'crossnode/subagentEvent', params: { native_id: 'child' } } });
  }
  add({ native: { method: 'item/completed' } });
  add({ text: 'crossnode/subagent' });
  add(null, 'turn.finished');
  const call = (extra: object) => {
    const p = procedures['sessions.events'].parse({ session_id: 'parent', limit: 200, ...extra });
    return sessions.events(p.session_id, p.after, p.limit, p.latest, p.exclude_kinds, p.stream_events, p.exclude_subagents)
      .map((event) => event.sequence);
  };
  assert.deepEqual(call({ exclude_subagents: true }), [1, 302, 303, 304]);
  assert.deepEqual(call({ exclude_subagents: true, stream_events: 'usage', exclude_kinds: ['turn.finished'] }), [1, 302, 303]);
  assert.equal(call({}).length, 200, 'other callers still read every row');
  assert.equal(call({ exclude_subagents: false }).length, 200);
});
