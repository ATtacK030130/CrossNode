import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { TeamConversations } from '../packages/coordinator/src/team-conversations.ts';
import { TeamStore } from '../packages/teams/src/store.ts';
import { Trash } from '../packages/coordinator/src/trash.ts';
import { trashProcedures } from '../packages/coordinator/src/trash-contracts.ts';

const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
type Kind = 'agent' | 'team';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,provider TEXT,updated_at TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);
    CREATE TABLE agent_profiles(id TEXT PRIMARY KEY,config_json TEXT);
    CREATE TABLE squad_runs(id TEXT PRIMARY KEY,team_id TEXT,record_json TEXT);`);
  const profile = { id: 'profile', name: 'Fixture Agent', revision: 1, archived_at: null, provider: 'claude' };
  db.prepare('INSERT INTO agent_profiles VALUES(?,?)').run(profile.id, JSON.stringify(profile));
  const execution: string[] = [];
  const forbidden = (name: string) => () => { execution.push(name); throw new Error('Unexpected execution: ' + name); };
  const sessions = { live: new Map(), get: (id: string) => ({
    ...db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!, project_id: 'project',
  }) };
  const host = { config: { grants: [], command_profiles: [] }, store: { db } };
  const profiles = { get: () => profile };
  const conversations = new Conversations(db, sessions as any, profiles as any, {
    assertProject: () => {}, host: () => host, validate: async () => {},
    issueGrant: forbidden('grant'), abandonGrant: forbidden('abandonGrant'), launch: forbidden('launch'),
  } as any);
  const store = new TeamStore(db, { recover: false });
  const definition = { id: 'squad', name: 'Fixture squad', supervisor_member_id: 'lead', members: [{ id: 'lead', agent_profile_id: 'profile' }] };
  const teamConversations = new TeamConversations(db, {
    store: { get: () => ({ definition, revision: 1, archived: false }) },
    getRun: (id: string) => {
      const row = db.prepare('SELECT * FROM squad_runs WHERE id=?').get(id)!;
      return { ...JSON.parse(String(row.record_json)), status: store.get(String(row.team_id)).status };
    },
    ownerInvoke: forbidden('squad execution'), teams: { store, ports: { sessions }, ownerInvoke: forbidden('team execution') },
  } as any, { create: forbidden('task creation') } as any, profiles as any,
  { host: () => host as any, event: () => {} });
  const trash = new Trash(db, conversations);
  const stamp = (kind: Kind, id: string, changes: Record<string, unknown>) => {
    if (kind === 'agent') {
      for (const [key, value] of Object.entries(changes))
        db.prepare(`UPDATE conversations SET ${key}=? WHERE id=?`).run(value as string | number | null, id);
    } else {
      const row = db.prepare('SELECT payload_json FROM team_conversations WHERE id=?').get(id)!;
      db.prepare('UPDATE team_conversations SET payload_json=? WHERE id=?')
        .run(JSON.stringify({ ...JSON.parse(String(row.payload_json)), ...changes }), id);
    }
  };
  const create = (kind: Kind, id: string, state: 'active' | 'archived' | 'deleted', day = 1, project_id = 'project') => {
    if (kind === 'agent') conversations.create({ id, project_id, agent_profile_id: profile.id, expected_profile_revision: 1 });
    else teamConversations.create({ id, project_id, squad_id: 'squad', expected_squad_revision: 1, authorization: 'read' });
    // Seed independent historical timestamps without wall-clock timing dependencies.
    stamp(kind, id, { archived_at: state === 'archived' ? at(day) : null, deleted_at: state === 'deleted' ? at(day) : null });
  };
  const turn = (conversationId: string, turnId: string, status: string) => db.prepare(`INSERT INTO conversation_turns
    (id,conversation_id,key,request_hash,text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`)
    .run(turnId, conversationId, turnId, 'fixture', 'Retained question', status, at(1), at(1));
  return { db, execution, sessions, conversations, teamConversations, trash, create, stamp, turn };
}

test('trash contracts require an explicit project/tab and keep pagination bounded', () => {
  assert.equal(trashProcedures['trash.list'].parse({ project_id: 'project', tab: 'deleted' }).limit, 100);
  for (const input of [{}, { project_id: 'project' }, { tab: 'deleted' },
    { project_id: 'project', tab: 'deleted', limit: 0 }, { project_id: 'project', tab: 'deleted', limit: 101 }])
    assert.equal(trashProcedures['trash.list'].safeParse(input).success, false);
  for (const name of ['trash.count', 'trash.clear'] as const) {
    assert.equal(trashProcedures[name].safeParse({}).success, false);
    assert.equal(trashProcedures[name].safeParse({ project_id: 'project' }).success, true);
  }
});

test('trash list/count preserve conversation pagination and ignore retired team rows', t => {
  const f = fixture(t);
  for (const kind of ['agent', 'team'] as const) {
    for (const id of ['z', 'a']) f.create(kind, id, 'deleted', 3);
    f.create(kind, 'older', 'deleted', 2);
    f.create(kind, 'archived', 'archived', 4);
    f.create(kind, 'active', 'active');
    f.create(kind, 'outside', 'deleted', 5, 'elsewhere');
    f.create(kind, 'archive-then-delete', 'deleted', 4);
    f.stamp(kind, 'archive-then-delete', { archived_at: at(1) });
  }
  const collected: string[] = [];
  let before: string | undefined;
  do {
    const page = f.trash.list({ project_id: 'project', tab: 'deleted', limit: 3, before });
    assert.ok(page.items.length <= 3);
    collected.push(...page.items.map(row => row.kind + ':' + row.id));
    before = page.next_cursor ?? undefined;
  } while (before);
  assert.deepEqual(collected, ['agent:archive-then-delete', 'agent:z', 'agent:a', 'agent:older']);
  assert.deepEqual(f.trash.count({ project_id: 'project' }), { archived: 1, deleted: 4 });
  assert.deepEqual(f.trash.count({ project_id: 'empty' }), { archived: 0, deleted: 0 });
  const archived = f.trash.list({ project_id: 'project', tab: 'archived' });
  assert.deepEqual(archived.items.map(row => row.kind + ':' + row.id), ['agent:archived']);
  assert.equal(archived.next_cursor, null);
  assert.equal(archived.items[0]!.agent_name, 'Fixture Agent');
  assert.deepEqual(Object.keys(archived.items[0]!).sort(), ['agent_name', 'archived_at', 'deleted_at', 'id', 'kind', 'project_id', 'revision', 'status', 'title']);
  assert.deepEqual(f.execution, []);
});

test('trash opaque cursors reject wrong scope/tab and items restored, unarchived, purged or moved', t => {
  const f = fixture(t);
  for (const kind of ['agent', 'team'] as const) {
    f.create(kind, 'anchor', 'deleted', 3);
    f.create(kind, 'next', 'deleted', 2);
  }
  const first = f.trash.list({ project_id: 'project', tab: 'deleted', limit: 1 });
  const before = first.next_cursor!;
  assert.ok(before);
  for (const args of [{ project_id: 'elsewhere', tab: 'deleted', before },
    { project_id: 'project', tab: 'archived', before },
    { project_id: 'project', tab: 'deleted', before: 'not-a-cursor' }])
    assert.throws(() => f.trash.list(args), { code: 'INVALID_CURSOR' });
  assert.equal(f.trash.list({ project_id: 'project', tab: 'deleted', before }).items[0]?.id, 'next');
  const retiredCursor = Buffer.from(JSON.stringify({
    project_id: 'project', tab: 'deleted', kind: 'team', id: 'anchor', stamp: at(3),
  })).toString('base64url');
  assert.throws(() => f.trash.list({ project_id: 'project', tab: 'deleted', before: retiredCursor }), { code: 'INVALID_CURSOR' });
  f.conversations.restore({ conversation_id: 'anchor', expected_revision: 1 });
  assert.throws(() => f.trash.list({ project_id: 'project', tab: 'deleted', before }), { code: 'INVALID_CURSOR' });
  f.stamp('agent', 'anchor', { deleted_at: at(4) });
  const purgeCursor = f.trash.list({ project_id: 'project', tab: 'deleted', limit: 1 }).next_cursor!;
  f.conversations.purge({ conversation_id: 'anchor', expected_revision: 2 });
  assert.throws(() => f.trash.list({ project_id: 'project', tab: 'deleted', before: purgeCursor }), { code: 'INVALID_CURSOR' });
  f.create('agent', 'archived', 'archived', 3);
  f.create('agent', 'next-archived', 'archived', 2);
  const archiveCursor = f.trash.list({ project_id: 'project', tab: 'archived', limit: 1 }).next_cursor!;
  f.stamp('agent', 'archived', { archived_at: null });
  assert.throws(() => f.trash.list({ project_id: 'project', tab: 'archived', before: archiveCursor }), { code: 'INVALID_CURSOR' });
});

test('trash display selects the current branch and session status without full conversation reads', t => {
  const f = fixture(t);
  f.create('agent', 'branched', 'archived');
  f.turn('branched', 'selected', 'failed');
  f.turn('branched', 'other-branch', 'unknown');
  f.db.prepare('INSERT INTO conversation_branches VALUES(?,?,NULL,NULL,?,?,?)')
    .run('branch', 'branched', JSON.stringify(['selected']), 'Selected', at(1));
  f.db.prepare('INSERT INTO conversation_branch_heads VALUES(?,?)').run('branched', 'branch');
  f.db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?)').run('selected', 'selected', 'succeeded', null, 'claude', at(1));
  f.conversations.get = () => { throw new Error('Trash metadata must not hydrate a conversation'); };
  f.teamConversations.get = () => { throw new Error('Trash metadata must not hydrate a team conversation'); };
  assert.equal(f.trash.list({ project_id: 'project', tab: 'archived' }).items[0]!.status, 'idle');
  f.db.prepare('UPDATE conversation_branches SET path_json=? WHERE id=?').run('[]', 'branch');
  assert.equal(f.trash.list({ project_id: 'project', tab: 'archived' }).items[0]!.status, 'empty');
});

test('trash.clear traverses more than one page, purges unresolved outcomes, preserves live busy items and reports the actual remainder', async t => {
  const f = fixture(t);
  for (let index = 0; index < 205; index++)
    f.create('agent', 'item-' + String(index).padStart(3, '0'), 'deleted');
  f.create('agent', 'unknown-agent', 'deleted', 2);
  f.turn('unknown-agent', 'unknown-turn', 'unknown');
  f.create('team', 'attention-team', 'deleted', 2);
  f.stamp('team', 'attention-team', { phase: 'needs_attention' });
  f.create('agent', 'busy-agent', 'deleted', 2);
  f.turn('busy-agent', 'live-turn', 'running');
  f.sessions.live.set('live-turn', {});
  f.create('team', 'busy-team', 'deleted', 2);
  f.stamp('team', 'busy-team', { phase: 'preparing' });
  f.create('agent', 'retained-archive', 'archived');
  f.create('team', 'retained-active', 'active');
  f.create('agent', 'outside', 'deleted', 2, 'elsewhere');
  const result = await f.trash.clear({ project_id: 'project' });
  assert.equal(result.deleted, 206);
  assert.equal(result.remaining, 1);
  assert.deepEqual(result.skipped, [
    { kind: 'agent', conversation_id: 'busy-agent', reason: 'CONVERSATION_BUSY' },
  ]);
  assert.deepEqual(f.trash.count({ project_id: 'project' }), { archived: 1, deleted: 1 });
  assert.equal(f.trash.count({ project_id: 'elsewhere' }).deleted, 1);
  assert.equal(f.teamConversations.get('retained-active').deleted, false);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_purges').get()!.n, 206);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversation_purges').get()!.n, 0);
  assert.equal(f.teamConversations.get('attention-team').deleted, true);
  assert.deepEqual(f.execution, []);
  assert.deepEqual(await f.trash.clear({ project_id: 'empty' }), { deleted: 0, remaining: 0, skipped: [] });
});

test('trash.clear rereads revisions and continues failures without replaying a successful purge', async t => {
  const f = fixture(t);
  f.create('agent', 'a', 'deleted', 2);
  f.create('agent', 'b', 'deleted', 1);
  f.create('team', 'c', 'deleted', 3);
  const seen: Array<{ conversation_id: string; expected_revision: number }> = [];
  const service = new Trash(f.db, { purge: (input: unknown) => {
    const args = input as { conversation_id: string; expected_revision: number };
    seen.push(args);
    if (args.conversation_id === 'a') f.stamp('agent', 'b', { revision: 7 });
    return f.conversations.purge(input);
  } });
  const result = await service.clear({ project_id: 'project' });
  assert.deepEqual(seen, [{ conversation_id: 'a', expected_revision: 1 }, { conversation_id: 'b', expected_revision: 7 }]);
  assert.deepEqual(result, { deleted: 2, remaining: 0, skipped: [] });
  assert.equal(f.teamConversations.get('c').deleted, true);
});
