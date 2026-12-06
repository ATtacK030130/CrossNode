import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamConversations, teamConversationProcedures } from '../packages/coordinator/src/team-conversations.ts';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamChat } from '../packages/coordinator/src/team-chat.ts';

const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
const ids = (rows: { id: string }[]) => rows.map(row => row.id);

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  db.exec('CREATE TABLE squad_runs(id TEXT PRIMARY KEY,team_id TEXT,record_json TEXT)');
  const execution: string[] = [];
  const forbidden = (name: string) => () => { execution.push(name); throw new Error('Unexpected execution: ' + name); };
  const definition = { id: 'squad', name: 'Fixture squad', supervisor_member_id: 'lead', members: [{ id: 'lead', agent_profile_id: 'profile' }] };
  const squads = {
    store: { get: () => ({ definition, revision: 1, archived: false }) },
    getRun: (id: string) => {
      const row = db.prepare('SELECT * FROM squad_runs WHERE id=?').get(id)!;
      return { ...JSON.parse(String(row.record_json)), status: store.get(String(row.team_id)).status };
    },
    ownerInvoke: forbidden('squads.ownerInvoke'),
    teams: { store, ownerInvoke: forbidden('teams.ownerInvoke'), ports: { sessions: { live: new Set(), get: () => ({ status: 'succeeded' }) } } },
  };
  const host = { config: { command_profiles: [] }, store: { approvalOutcomes: () => [] } };
  const construct = () => new TeamConversations(db, squads as any,
    { get: () => ({ id: 'task', title: 'Retained task' }), create: forbidden('tasks.create') } as any,
    { get: (id: string) => ({ id, revision: 1, archived_at: null }) } as any,
    { host: () => host as any, event: () => {} });
  let chat = construct();
  const create = (id: string, project_id = 'project') => chat.create({
    id, project_id, squad_id: 'squad', expected_squad_revision: 1, authorization: 'read',
  });
  const stamp = (id: string, changes: Record<string, unknown>) => {
    const row = db.prepare('SELECT payload_json FROM team_conversations WHERE id=?').get(id)!;
    db.prepare('UPDATE team_conversations SET payload_json=? WHERE id=?')
      .run(JSON.stringify({ ...JSON.parse(String(row.payload_json)), ...changes }), id);
  };
  return { db, execution, create, stamp, store, definition, host,
    get chat() { return chat; }, reopen() { chat = construct(); } };
}

test('team archive list uses archived time/id keysets across projects and excludes deleted entries', t => {
  const f = fixture(t);
  for (const [id, project, day] of [['old-created', 'project', 4], ['z', 'project', 3], ['a', 'project', 3], ['other', 'elsewhere', 2]] as const) {
    const created = f.create(id, project);
    f.chat.archive({ conversation_id: id, expected_revision: created.revision, archived: true });
    f.stamp(id, { archived_at: at(day), created_at: at(10 - day) });
  }
  const deleted = f.create('deleted');
  const archived = f.chat.archive({ conversation_id: deleted.id, expected_revision: deleted.revision, archived: true });
  f.chat.delete({ conversation_id: archived.id, expected_revision: archived.revision });
  f.create('active');
  assert.deepEqual(ids(f.chat.listArchived({ project_id: 'project', limit: 2 })), ['old-created', 'z']);
  assert.deepEqual(ids(f.chat.listArchived({ project_id: 'project', before: 'z', limit: 2 })), ['a']);
  assert.deepEqual(ids(f.chat.listArchived({ before: 'z' })), ['a', 'other']);
  assert.deepEqual(ids(f.chat.list({ project_id: 'project', limit: 100, include_archived: false })), ['active']);
  f.reopen();
  assert.deepEqual(ids(f.chat.listArchived({})), ['old-created', 'z', 'a', 'other']);
  assert.deepEqual(f.execution, []);
});

test('team archive cursors require a currently archived, non-deleted conversation in scope', t => {
  const f = fixture(t);
  const add = (id: string, project_id = 'project') => {
    const created = f.create(id, project_id);
    return f.chat.archive({ conversation_id: id, expected_revision: created.revision, archived: true });
  };
  const restored = add('restored');
  f.chat.archive({ conversation_id: restored.id, expected_revision: restored.revision, archived: false });
  const deleted = add('deleted');
  f.chat.delete({ conversation_id: deleted.id, expected_revision: deleted.revision });
  add('outside', 'elsewhere');
  for (const before of ['restored', 'deleted', 'missing'])
    assert.throws(() => f.chat.listArchived({ project_id: 'project', before }), { code: 'INVALID_CURSOR' });
  assert.throws(() => f.chat.listArchived({ project_id: 'project', before: 'outside' }), { code: 'SCOPE_DENIED' });
  const schema = teamConversationProcedures['team_conversations.list_archived'];
  assert.equal(schema.parse({}).limit, 100);
  for (const input of [{ limit: 0 }, { limit: 101 }, { before: '../outside' }])
    assert.equal(schema.safeParse(input).success, false);
});

test('deleted team get/messages remain readable and restore preserves archived time, history and stopped state', t => {
  const f = fixture(t);
  f.store.create({ id: 'team', project_id: 'project', task_id: 'task', name: 'Fixture team', goal: 'Retained goal',
    supervisor_member_id: 'lead', members: [{ id: 'lead', agent_profile_id: 'profile', expected_profile_revision: 1,
      role: 'builder', scope: { modes: ['read'], command_profiles: [], approval_tools: [] } }],
    limits: { max_jobs: 10, max_supervisor_rounds: 5, max_concurrent: 2 } });
  f.db.prepare('INSERT INTO squad_runs VALUES(?,?,?)').run('run', 'team', JSON.stringify({
    id: 'run', team_id: 'team', project_id: 'project', task_id: 'task', squad_id: 'squad', squad_revision: 1,
    squad_snapshot: f.definition, members: [{ member_id: 'lead', agent_profile_id: 'profile', expected_profile_revision: 1 }],
    binding_state: 'bound', created_at: at(1),
  }));
  const created = f.chat.fromRun('run');
  const archived = f.chat.archive({ conversation_id: created.id, expected_revision: created.revision, archived: true });
  const deleted = f.chat.delete({ conversation_id: archived.id, expected_revision: archived.revision });
  f.db.prepare('INSERT INTO team_messages(id,team_id,from_member_id,to_member_id,payload_json) VALUES(?,?,?,?,?)')
    .run('message', 'team', 'lead', null, JSON.stringify({ id: 'message', team_id: 'team', text: 'Retained message' }));
  const original = f.db.prepare('SELECT * FROM team_messages').all();
  const team = f.store.get('team');
  assert.equal(f.chat.get(deleted.id).deleted, true);
  assert.equal(f.store.messages('team', 0, 100)[0]!.text, 'Retained message');
  const preview = new TeamChat(f.db, f.store, () => f.host as any).page('team', undefined, 100);
  assert.equal(preview.items[0]!.text, 'Retained goal');
  const restored = f.chat.restore({ conversation_id: deleted.id, expected_revision: deleted.revision });
  assert.equal(restored.deleted, false);
  assert.equal(restored.archived, true);
  assert.equal(restored.archived_at, archived.archived_at);
  assert.equal(restored.revision, deleted.revision + 1);
  assert.deepEqual(f.store.get('team'), team);
  assert.deepEqual(f.db.prepare('SELECT * FROM team_messages').all(), original);
  assert.deepEqual(ids(f.chat.listArchived({ project_id: 'project' })), [restored.id]);
  assert.deepEqual(f.chat.list({ project_id: 'project', include_archived: false, limit: 100 }), []);
  assert.deepEqual(f.execution, []);
});
