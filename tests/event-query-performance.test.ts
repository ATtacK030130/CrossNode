import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { eventEpoch, eventState } from '../packages/p0-host/src/event-cursor.ts';
import { TeamStore } from '../packages/teams/src/store.ts';

test('existing session history gains an ordered cursor index without changing paging or scope', async (t) => {
  const db = new DatabaseSync(':memory:');
  // Simulate an existing database including the older timing index.
  db.exec(`CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,kind TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE INDEX session_events_session_kind_time ON session_events(session_id,kind,created_at);`);
  const insert = db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)');
  const expected: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const session = i % 10 === 0 ? 'target' : 'other';
    const seq = Number(insert.run(session, 'kind-' + i % 7, JSON.stringify({ i }), '2026-11-01').lastInsertRowid);
    if (session === 'target') expected.push(seq);
  }
  const sessions = new Sessions(db, new Nodes(db));
  t.after(async () => { await sessions.close(); db.close(); });
  db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
    VALUES('target','p','local','g','claude','k','h','{}','succeeded','2026-11-01','2026-11-01')`).run();
  const index = db.prepare("PRAGMA index_list('session_events')").all().find(r => r.name === 'session_events_session_seq');
  assert.ok(index);
  assert.equal(index.unique, 0);
  for (const direction of ['ASC', 'DESC']) {
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM session_events WHERE session_id=? AND seq>? ORDER BY seq ' + direction + ' LIMIT ?')
      .all('target', 350, 13).map(r => String(r.detail)).join('\n');
    assert.match(plan, /session_events_session_seq/);
    assert.doesNotMatch(plan, /TEMP B-TREE|SCAN session_events/);
  }
  const visited: number[] = [];
  let after = 0;
  for (;;) {
    const page = sessions.events('target', after, 13);
    if (!page.length) break;
    for (const event of page) {
      assert.equal(event.session_id, 'target');
      assert.equal(event.payload.i % 10, 0);
      visited.push(event.sequence);
    }
    after = page.at(-1)!.sequence;
  }
  assert.deepEqual(visited, expected);
  assert.deepEqual(sessions.events('target', 350, 13, true).map(e => e.sequence), expected.filter(s => s > 350).slice(-13));
  assert.throws(() => sessions.events('missing', 0, 13), { code: 'NOT_FOUND' });
  assert.equal(db.prepare('SELECT count(*) n FROM session_events').get()!.n, 1000);
});

test('existing team history gains a non-unique cursor index for both paging directions', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE team_events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,team_id TEXT NOT NULL,
    kind TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT NOT NULL);`);
  const insert = db.prepare("INSERT INTO team_events(team_id,kind,payload_json,created_at) VALUES(?,'activity','{}','2026-11-01')");
  for (let i = 0; i < 1000; i++) insert.run(i % 10 === 0 ? 'target' : 'other');
  const sql = 'SELECT * FROM team_events WHERE team_id=? AND sequence>? ORDER BY sequence ';
  const before = db.prepare(sql + 'ASC LIMIT ?').all('target', 300, 13);
  new TeamStore(db, { recover: false });
  assert.equal(db.prepare("PRAGMA index_list('team_events')").all().find(r => r.name === 'team_events_team_sequence')?.unique, 0);
  assert.deepEqual(db.prepare(sql + 'ASC LIMIT ?').all('target', 300, 13), before);
  for (const direction of ['ASC', 'DESC']) {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql + direction + ' LIMIT ?')
      .all('target', 300, 13).map(r => String(r.detail)).join('\n');
    assert.match(plan, /team_events_team_sequence/);
    assert.doesNotMatch(plan, /TEMP B-TREE|SCAN team_events/);
  }
  assert.equal(eventState(db, 'team_events', 'target').first_sequence, 1);
  assert.equal(eventState(db, 'team_events', 'target').last_sequence, 991);
  assert.equal(eventState(db, 'team_events', 'missing').last_sequence, 0);
});

test('event bounds preserve empty, scoped, deleted, rolled-back and rotated history across all sources', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE events(seq INTEGER PRIMARY KEY,session_id TEXT);
    CREATE TABLE management_events(seq INTEGER PRIMARY KEY,session_id TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT);
    CREATE TABLE team_events(sequence INTEGER PRIMARY KEY,team_id TEXT);
    CREATE INDEX session_events_session_seq ON session_events(session_id,seq);
    CREATE INDEX team_events_team_sequence ON team_events(team_id,sequence);`);
  const epoch = eventEpoch(db);
  for (const table of ['events', 'management_events', 'session_events', 'team_events'] as const) {
    const column = table === 'team_events' ? 'sequence' : 'seq';
    const scope = table === 'team_events' ? 'team_id' : 'session_id';
    assert.deepEqual(eventState(db, table), { epoch, first_sequence: 0, last_sequence: 0 });
    db.prepare(`INSERT INTO ${table} VALUES(?,?)`).run(2, 'a');
    db.prepare(`INSERT INTO ${table} VALUES(?,?)`).run(9, 'b');
    db.prepare(`INSERT INTO ${table} VALUES(?,?)`).run(25, 'a');
    for (const target of [undefined, 'a', 'b', 'missing']) {
      const statement = db.prepare(`SELECT MIN(${column}) AS first,MAX(${column}) AS last FROM ${table}` + (target === undefined ? '' : ` WHERE ${scope}=?`));
      const old = target === undefined ? statement.get()! : statement.get(target)!;
      assert.deepEqual(eventState(db, table, target), { epoch, first_sequence: Number(old.first ?? 0), last_sequence: Number(old.last ?? 0) });
    }
    db.exec(`BEGIN; DELETE FROM ${table} WHERE ${column}=25;`);
    assert.equal(eventState(db, table, 'a').last_sequence, 2);
    db.exec('ROLLBACK');
    assert.equal(eventState(db, table, 'a').last_sequence, 25);
    db.exec(`DELETE FROM ${table}`);
    assert.deepEqual(eventState(db, table, 'a'), { epoch, first_sequence: 0, last_sequence: 0 });
  }
  const rotated = eventEpoch(db, true);
  assert.notEqual(rotated, epoch);
  assert.equal(eventState(db, 'session_events', 'a').epoch, rotated);
});
