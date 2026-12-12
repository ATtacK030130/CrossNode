import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { Store } from '../packages/p0-host/src/store.ts';

/** Real durable conversation/store queries with no process, grant or model call. */
function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:'), store = new Store(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT,native_session_id TEXT,
    runtime_directory TEXT,request_json TEXT,result_json TEXT,updated_at TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE session_durable_turns(session_id TEXT PRIMARY KEY,state TEXT);
    CREATE TABLE session_compact_jobs(session_id TEXT PRIMARY KEY,state TEXT);
    CREATE TABLE native_subagents(session_id TEXT,native_id TEXT,record_json TEXT);
    CREATE TABLE conversation_goals(conversation_id TEXT,status TEXT);`);
  const live = new Map<string, unknown>();
  const host = { closed: false, maintenance: false, store };
  const sessions = { live, get: (id: string) => db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id) };
  const profiles = { get: () => ({ id: 'profile', revision: 1, name: 'fixture', provider: 'claude', archived_at: null }),
    matchesExecutionRevision: () => true };
  const conversations = new Conversations(db, sessions as any, profiles as any, {
    assertProject: () => {}, host: () => host, validate: async () => {},
    issueGrant: async () => { throw Error('Must not issue a grant'); },
    abandonGrant: async () => { throw Error('Must not revoke a grant'); },
    launch: () => { throw Error('Must not launch a task'); },
  } as any);
  conversations.create({ id: 'chat', project_id: 'project', agent_profile_id: 'profile', expected_profile_revision: 1 });
  const now = new Date().toISOString();
  const addTurn = (id = 'turn', status = 'succeeded', native = 'native-context', directory = '/owned/runtime') => {
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)')
      .run(id, 'grant-' + id, status, native, directory, '{}', '{}', now);
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, 'chat', id, id, 'Synthetic historical task', status, 'grant-' + id, now, now);
  };
  const operation = (status = 'succeeded', tool = 'commands_exec', grant = 'grant-turn', request = {}, result = {}) => {
    const op = store.create(grant, tool, 'key-' + store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n, request).operation;
    store.finish(op.id, status as any, result);
    return op;
  };
  const decision = (sessionId: string | undefined = 'turn') => conversations.canHibernateRuntime({ conversationId: 'chat', sessionId });
  const child = (status: string, session = 'turn') => db.prepare('INSERT INTO native_subagents VALUES(?,?,?)')
    .run(session, 'child-' + session, JSON.stringify({ status }));
  const snapshot = () => JSON.stringify({
    catalogue: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map(({ name }) => [name, db.prepare('SELECT * FROM ' + name).all()]),
    operations: store.db.prepare('SELECT * FROM operations').all(),
    events: store.db.prepare('SELECT * FROM events').all(),
    revoked: store.db.prepare('SELECT * FROM revoked').all(),
  });
  t.after(() => { conversations.stopPending(); db.close(); store.db.close(); });
  return { db, store, conversations, host, live, addTurn, operation, decision, child, snapshot, now };
}

test('empty and settled eligibility is read-only and creates no native/session/permission state', t => {
  const f = fixture(t), empty = f.snapshot();
  assert.deepEqual(f.conversations.canHibernateRuntime({ conversationId: 'chat' }), { allowed: true, reason: 'empty' });
  assert.equal(f.snapshot(), empty);
  f.addTurn(); f.operation(); f.child('completed');
  const before = f.snapshot();
  assert.deepEqual(f.decision(), { allowed: true, reason: 'settled' });
  assert.deepEqual(f.decision(), { allowed: true, reason: 'settled' });
  assert.equal(f.snapshot(), before);
});

test('a verified unclaimed history spare bypasses only the missing session check', t=>{
  const f=fixture(t); f.addTurn();
  const candidate = {conversationId:'chat',unclaimedResumePrewarm:true as const};
  assert.equal(f.conversations.canHibernateRuntime({conversationId:'chat'}).reason,'runtime_session_required');
  assert.equal(f.conversations.canHibernateRuntime(candidate).allowed,true);
  f.live.set('turn',{});
  assert.equal(f.conversations.canHibernateRuntime(candidate).allowed,false);
  f.live.clear();
  f.child('running');
  assert.equal(f.conversations.canHibernateRuntime(candidate).allowed,false);
  f.addTurn('preflight','failed','','');
  assert.equal(f.conversations.canHibernateRuntime(candidate).reason,'subagent_unsettled');
});

test('a prepared empty context is not treated as persisted resumable history', t => {
  const f = fixture(t);
  assert.equal(f.decision('unpersisted-native-id').reason, 'runtime_context_unconfirmed');
  f.addTurn('preflight', 'failed', '', '');
  assert.equal(f.decision('preflight').reason, 'runtime_context_unconfirmed');
  assert.equal(f.conversations.canHibernateRuntime({ conversationId: 'chat' }).reason, 'runtime_session_required');
});

for (const status of ['accepted', 'preparing', 'running', 'queued', 'cancelling', 'awaiting_approval', 'unknown'])
  test('unfinished turn ' + status + ' prevents automatic hibernation', t => {
    const f = fixture(t); f.addTurn('turn', status);
    const before = f.snapshot(); assert.equal(f.decision().allowed, false); assert.equal(f.snapshot(), before);
  });

test('settled response is still protected while host cleanup/live ownership remains', t => {
  const f = fixture(t); f.addTurn(); f.live.set('turn', {});
  assert.equal(f.decision().reason, 'turn_unsettled');
  f.live.delete('turn'); f.host.maintenance = true;
  assert.equal(f.decision().reason, 'host_unavailable');
  f.host.maintenance = false; f.host.closed = true;
  assert.equal(f.decision().reason, 'host_unavailable');
  f.host.closed = false; f.conversations.stopPending();
  assert.equal(f.decision().reason, 'host_stopping');
});

test('input preparation and branch/background submission races are protected before native admission', t => {
  const f = fixture(t); f.addTurn();
  const internal = f.conversations as any;
  for (const name of ['pending', 'branchMutations', 'backgroundSubmissions']) {
    if (name === 'pending') internal[name].set('chat', { cancelled: false, project_id: 'project' });
    else internal[name].add('chat');
    assert.equal(f.decision().reason, 'input_preparing'); internal[name].delete('chat');
  }
  assert.equal(f.decision().allowed, true);
});

test('queued inputs and uncertain delivery are never discarded by hibernation', t => {
  const f = fixture(t); f.addTurn();
  const columns = f.db.prepare('PRAGMA table_info(conversation_interjections)').all();
  assert.ok(columns.some(column => column.name === 'target_session_id'));
  const insert = `INSERT INTO conversation_interjections(id,conversation_id,key,request_hash,text,status,created_at,updated_at,target_session_id,attachments_json,snapshot_json)
    VALUES('input','chat','key','hash','pending input',?,?,?,'turn','[]','{}')`;
  f.db.prepare(insert).run('queued', f.now, f.now);
  assert.equal(f.decision().reason, 'input_pending');
  f.db.prepare("UPDATE conversation_interjections SET status='dispatching'").run();
  assert.equal(f.decision().reason, 'input_pending');
  f.db.prepare("UPDATE conversation_interjections SET status='unknown'").run();
  assert.equal(f.decision().reason, 'outcome_unconfirmed');
});

for (const status of ['running', 'waiting_input', 'waiting_approval', 'unknown'])
  test('native subagent ' + status + ' protects the parent after its final reply', t => {
    const f = fixture(t); f.addTurn(); f.child(status);
    assert.equal(f.decision().reason, 'subagent_unsettled');
  });

test('old child uncertainty is scoped to native context and does not poison a reset context', t => {
  const f = fixture(t); f.addTurn('old'); f.child('unknown', 'old');
  f.addTurn('new', 'succeeded', 'new-native', '/owned/new-runtime');
  assert.equal(f.decision('old').reason, 'subagent_unsettled');
  assert.equal(f.decision('new').allowed, true);
});

for (const [table, state, reason] of [
  ['session_durable_turns', 'pending', 'runtime_recovery_pending'],
  ['session_durable_turns', 'cancel_requested', 'runtime_recovery_pending'],
  ['session_compact_jobs', 'pending', 'compact_pending'],
] as const) test(table + ' ' + state + ' cannot be closed before reconciliation', t => {
  const f = fixture(t); f.addTurn();
  f.db.prepare('INSERT INTO ' + table + ' VALUES(?,?)').run('turn', state);
  assert.equal(f.decision().reason, reason);
});

test('background continuation, approval continuation and active goals preserve runtime ownership', t => {
  const f = fixture(t); f.addTurn();
  f.db.prepare(`INSERT INTO conversation_background_continuations(source_session_id,conversation_id,task_turn_id,
    target_turn_id,operation_ids_json,binding_hash,state,created_at,updated_at) VALUES('turn','chat','turn','next','[]','hash','waiting',?,?)`).run(f.now, f.now);
  for (const state of ['waiting', 'preparing']) {
    f.db.prepare('UPDATE conversation_background_continuations SET state=?').run(state);
    assert.equal(f.decision().reason, 'background_pending');
  }
  f.db.prepare("UPDATE conversation_background_continuations SET state='recorded'").run();
  f.db.prepare(`INSERT INTO conversation_approval_continuations(source_session_id,conversation_id,target_turn_id,
    request_json,state,receipt_json,created_at) VALUES('turn','chat','approval-next','{}','preparing','[]',?)`).run(f.now);
  assert.equal(f.decision().reason, 'approval_continuation_pending');
  f.db.prepare("UPDATE conversation_approval_continuations SET state='recorded'").run();
  f.db.prepare('INSERT INTO conversation_goals VALUES(?,?)').run('chat', 'active');
  assert.equal(f.decision().reason, 'goal_active');
  f.db.prepare("UPDATE conversation_goals SET status='paused'").run();
  assert.equal(f.decision().allowed, true);
});

for (const status of ['accepted', 'running', 'awaiting_approval', 'unknown', 'partial'])
  test('owned operation ' + status + ' blocks hibernation without changing its result', t => {
    const f = fixture(t); f.addTurn(); f.operation(status);
    const before = f.snapshot(); assert.equal(f.decision().reason, 'operation_unsettled'); assert.equal(f.snapshot(), before);
  });

test('reconciled effects and unrelated project operations do not keep an idle context resident', t => {
  const f = fixture(t); f.addTurn();
  const operation = f.operation('partial');
  f.store.reconcile(operation.id, 'sha256:' + '0'.repeat(64), 'Isolated completed-effect evidence', {});
  f.operation('running', 'commands_exec', 'different-conversation');
  assert.equal(f.decision().allowed, true);
});

test('owner approval bookkeeping remains authoritative even after an operation status changed', t => {
  const f = fixture(t); f.addTurn(); const op = f.operation();
  f.store.db.prepare('INSERT INTO approvals VALUES(?,?,?,NULL,?,NULL)').run(op.id, 'policy', 'pending', f.now);
  assert.equal(f.decision().reason, 'approval_pending');
  f.store.db.prepare("UPDATE approvals SET state='approved'").run();
  f.store.db.prepare('INSERT INTO approval_intents VALUES(?,?,?,NULL,NULL)').run(op.id, '{}', 'claimed');
  assert.equal(f.decision().reason, 'approval_pending');
  f.store.db.prepare("UPDATE approval_intents SET execution_state='settled'").run();
  assert.equal(f.decision().allowed, true);
});

test('accepted URL elicitation protects its future completion notification until observed', t => {
  const f = fixture(t); f.addTurn();
  const op = f.operation('succeeded', 'agent_user_input', 'grant-turn', { elicitation: { mode: 'url' } },
    { elicitation_response: { action: 'accept' } });
  assert.equal(f.decision().reason, 'elicitation_completion_pending');
  f.store.recordElicitationCompletion(op.id);
  assert.equal(f.decision().allowed, true);
});

test('unavailable lifecycle evidence is not permission to shut down', t => {
  const f = fixture(t); f.addTurn(); f.db.exec('DROP TABLE native_subagents');
  assert.deepEqual(f.decision(), { allowed: false, reason: 'state_unavailable' });
  assert.equal(f.conversations.canHibernateRuntime({ conversationId: 'missing' }).reason, 'conversation_missing');
});

test('a different conversation session never proves this runtime resumable', t => {
  const f = fixture(t); f.addTurn();
  f.conversations.create({ id: 'other', project_id: 'project', agent_profile_id: 'profile', expected_profile_revision: 1 });
  assert.equal(f.conversations.canHibernateRuntime({ conversationId: 'other', sessionId: 'turn' }).reason, 'runtime_context_unconfirmed');
  assert.equal(f.conversations.canHibernateRuntime({ conversationId: 'other' }).reason, 'empty');
});

test('an inherited fork remains protected before it owns an independently resumable context', t => {
  const f = fixture(t);
  f.db.prepare('INSERT INTO conversation_forks(conversation_id,source_conversation_id,created_at,root_conversation_id) VALUES(?,?,?,?)')
    .run('chat', 'source', f.now, 'source');
  assert.equal(f.conversations.canHibernateRuntime({ conversationId: 'chat' }).reason, 'runtime_session_required');
});

test('partially persisted grant bindings cannot hide a pending local operation', t => {
  const f = fixture(t); f.addTurn();
  f.db.prepare("UPDATE conversation_turns SET grant_id='previous-bound-grant'").run();
  f.operation('running', 'commands_exec', 'previous-bound-grant');
  assert.equal(f.decision().reason, 'operation_unsettled');
});
