import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { eventEpoch, eventState } from '../packages/p0-host/src/event-cursor.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { ConversationBackground } from '../packages/coordinator/src/conversation-background.ts';
import { BrowserLive } from '../packages/coordinator/src/browser-live.ts';

test('eventEpoch initializes once per handle and reflects explicit rotation', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE management_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,payload_json TEXT,created_at TEXT)');
    const first = eventEpoch(db);
    assert.equal(eventEpoch(db), first);
    assert.equal(eventState(db, 'management_events').epoch, first);
    const rotated = eventEpoch(db, true);
    assert.notEqual(rotated, first);
    assert.equal(eventEpoch(db), rotated);
  } finally {
    db.close();
  }
});

test('Store.hasDecidedApprovals distinguishes empty, pending, and decided approvals', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-approvals-'));
  const store = new Store(path.join(dir, 'operations.sqlite'));
  try {
    assert.equal(store.hasDecidedApprovals(), false);
    const now = new Date().toISOString();
    store.db
      .prepare('INSERT INTO operations(id,grant_id,tool,key,request_hash,status,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run('op-1', 'grant-1', 'commands_exec', 'k1', 'h1', 'awaiting_approval', null, now, now);
    store.db
      .prepare('INSERT INTO approvals(operation_id,policy_hash,state,decision_note,created_at,decided_at) VALUES(?,?,?,?,?,?)')
      .run('op-1', 'p1', 'pending', null, now, null);
    assert.equal(store.hasDecidedApprovals(), false);
    store.db.prepare("UPDATE approvals SET state='approved',decided_at=? WHERE operation_id='op-1'").run(now);
    assert.equal(store.hasDecidedApprovals(), true);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('ConversationBackground.capture records model_started=false terminal turns as observed', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,deleted_at TEXT);
      CREATE TABLE conversation_turns(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT);
      CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,status TEXT,result_json TEXT,request_json TEXT);`);
    const bg = new ConversationBackground(db, {
      get: () => { throw new Error('unexpected get'); },
      session: (id) => ({
        id,
        status: 'failed',
        result: { model_started: false, project_operations: [] },
      }) as any,
      latest: () => undefined,
      host: () => { throw new Error('unexpected host'); },
      send: async () => { throw new Error('unexpected send'); },
      allowed: () => true,
      live: () => false,
      emit: () => {},
      profileRevisionCompatible: () => true,
      bindingCompatible: () => true,
    });
    assert.equal(bg.isObserved('s-1'), false);
    bg.capture('s-1');
    assert.equal(bg.isObserved('s-1'), true);
  } finally {
    db.close();
  }
});

test('Sessions.pruneSettledStreamEvents removes stream.event only from old succeeded sessions', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const nodes = new Nodes(db);
    const profiles = new AgentProfiles(db);
    const sessions = new Sessions(db, nodes, profiles);
    const oldTime = new Date(Date.now() - 120_000).toISOString();
    const freshTime = new Date().toISOString();
    const insertSession = db.prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,status,request_hash,request_json,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insertEvent = db.prepare(
      'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
    );
    insertSession.run('s-old-ok', 'p1', 'local', 'g1', 'claude', 'k1', 'succeeded', 'h1', '{}', oldTime, oldTime);
    insertSession.run('s-fresh-ok', 'p1', 'local', 'g2', 'claude', 'k2', 'succeeded', 'h2', '{}', freshTime, freshTime);
    insertSession.run('s-old-fail', 'p1', 'local', 'g3', 'claude', 'k3', 'failed', 'h3', '{}', oldTime, oldTime);

    for (const id of ['s-old-ok', 's-fresh-ok', 's-old-fail']) {
      insertEvent.run(id, 'session.accepted', '{}', oldTime);
      insertEvent.run(id, 'stream.event', '{"native":{"type":"stream_event"}}', oldTime);
      insertEvent.run(id, 'stream.event', '{"native":{"type":"stream_event"}}', oldTime);
      insertEvent.run(id, 'native.event', '{"native":{"type":"assistant"}}', oldTime);
      insertEvent.run(id, 'turn.finished', '{"status":"completed"}', oldTime);
    }

    const res = sessions.pruneSettledStreamEvents({ minAgeMs: 60_000, maxSessions: 5 });
    assert.deepEqual(res, { sessions: 1, deleted: 2, remaining: false });

    const count = (id: string, kind: string) =>
      Number(db.prepare('SELECT COUNT(*) n FROM session_events WHERE session_id=? AND kind=?').get(id, kind)!.n);
    assert.equal(count('s-old-ok', 'stream.event'), 0);
    assert.equal(count('s-old-ok', 'native.event'), 1);
    assert.equal(count('s-old-ok', 'turn.finished'), 1);
    assert.equal(count('s-fresh-ok', 'stream.event'), 2);
    assert.equal(count('s-old-fail', 'stream.event'), 2);
  } finally {
    db.close();
  }
});

test('BrowserLive.close does not hang when a CDP detach stalls during shutdown', async () => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const fakePage = {
    on(event: string, fn: (...args: any[]) => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
    },
    off(event: string, fn: (...args: any[]) => void) {
      listeners.get(event)?.delete(fn);
    },
    mainFrame() { return {}; },
    title: async () => 'Test',
    url: () => 'http://127.0.0.1/',
    viewportSize: () => ({ width: 800, height: 600 }),
    context: () => ({
      newCDPSession: async () => ({
        send: async () => {},
        on: () => {},
        off: () => {},
        detach: () => new Promise(() => {}),
      }),
    }),
  } as any;
  const live = new BrowserLive(fakePage, 'b-test', 'http://127.0.0.1', () => {});
  // Simulate an active devtools session whose detach never resolves.
  (live as any).devtools = Promise.resolve({ detach: () => new Promise(() => {}) });
  const start = performance.now();
  await live.close();
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 4000, `expected bounded close, took ${elapsed}ms`);
});
