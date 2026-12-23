import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { ConversationBranches } from '../packages/coordinator/src/conversation-branches.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const sessions = new Sessions(db, new Nodes(db));
  const profiles = new AgentProfiles(db);
  profiles.create({ id: 'profile', name: 'Fixture', provider: 'claude', node_id: 'local', executable: process.execPath });
  const chat = new Conversations(db, sessions, profiles, {
    assertProject() {}, host() { throw Error('No Host access expected'); },
    async validate() {}, async issueGrant() { throw Error('No execution expected'); },
    async abandonGrant() {}, launch() { throw Error('No execution expected'); },
  } as any);
  chat.create({ id: 'chat', project_id: 'p', agent_profile_id: 'profile', expected_profile_revision: 1 });
  t.after(async () => { await sessions.close(); db.close(); });
  const seed = (id: string, status = 'succeeded', reset = false, hasSession = true, control?: string) => {
    const now = '2026-11-01T00:00:00.000Z';
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,context_reset,created_at,updated_at)
      VALUES(?,'chat',?,'fixture',?,?,?, ?,?,?)`).run(id, id, 'question-' + id, 'answer-' + id, status, Number(reset), now, now);
    if (hasSession) db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at)
      VALUES(?,'p','local','g','claude',?,'fixture',?,?,?,'{}',?,?)`).run(id, id, JSON.stringify(control ? { control } : {}), status, 'native-' + id, now, now);
  };
  return { db, sessions, profiles, chat, seed, branches: new ConversationBranches(db) };
}

test('settled conversation summaries use the projected status without hydrating any full sessions', t => {
  const f = fixture(t);
  for (let i = 0; i < 150; i++) f.seed('turn-' + i);
  const get = t.mock.method(f.sessions, 'get');
  const summary = f.chat.get('chat');
  t.diagnostic(`150 turns: ${get.mock.callCount()} full session reads`);
  assert.equal(get.mock.callCount(), 0);
  assert.equal(summary.turn_count, 150);
  assert.equal(summary.last_session_id, 'turn-149');
  assert.equal(summary.status, 'idle');
  assert.equal(summary.active_session_id, null);
  get.mock.resetCalls();
  const list = f.chat.list({ project_id: 'p' });
  assert.equal(list[0].turn_count, 150);
  assert.equal(get.mock.callCount(), 0);
});

test('follow-up reads branch metadata once without copying old replies and grants only attachments since reset', async t => {
  const f = fixture(t);
  for (const id of ['before', 'reset', 'other', 'tail']) {
    f.seed(id, 'succeeded', id === 'reset');
    f.db.prepare('UPDATE conversation_turns SET attachments_json=? WHERE id=?')
      .run(JSON.stringify([{ artifact_id: id }]), id);
  }
  f.db.exec("UPDATE agent_sessions SET runtime_directory='fixture'");
  f.branches.fork('chat', 'other', ['before', 'reset', 'tail'], 'edit', 'Edited');
  const reads = t.mock.method(f.db, 'prepare');
  t.mock.method(f.chat.ports, 'host', () => ({ config: { grants: [] } }) as any);
  const grant = t.mock.method(f.chat.ports, 'issueGrant', async (_input: Record<string, unknown>) => ({ id: 'grant' }));
  const launch = t.mock.method(f.chat.ports, 'launch', (_input: Record<string, unknown>) => ({ status: 'accepted' }) as any);
  await f.chat.send({ conversation_id: 'chat', id: 'next', expected_revision: 1, text: 'continue', idempotency_key: 'send-next' });
  assert.deepEqual(grant.mock.calls.map(call => call.arguments[0].artifact_ids), [['reset', 'tail']]);
  assert.deepEqual(launch.mock.calls.map(call => call.arguments[0].resume_from), ['tail']);
  const queries = reads.mock.calls.map(call => call.arguments[0]).filter(sql => /FROM conversation_turns t WHERE t.id IN/i.test(sql));
  assert.equal(queries.filter(sql => sql.includes('attachments_json')).length, 1);
  for (const sql of queries) assert.doesNotMatch(sql, /t\.\*|assistant_text|projection_json/);
});

test('follow-up and Swarm grants inherit only confirmed interjections on the retained path, including fork ancestors', async t => {
  const f = fixture(t);
  for (const id of ['before', 'reset', 'other', 'tail']) f.seed(id, 'succeeded', id === 'reset');
  f.db.exec(`UPDATE agent_sessions SET runtime_directory='fixture';
    UPDATE conversation_turns SET conversation_id='parent' WHERE id IN ('before','reset');`);
  f.branches.fork('chat', 'other', ['before', 'reset', 'tail'], 'edit', 'Edited');
  const insert = f.db.prepare(`INSERT INTO conversation_interjections(
    id,conversation_id,delivered_session_id,key,request_hash,text,attachments_json,snapshot_json,status,delivery,created_at,updated_at
  ) VALUES(?,?,?,?,'hash','input',?,'{}',?,?,'now','now')`);
  const add = (chat: string, turn: string, id: string, status = 'accepted', delivery = 'current_turn') =>
    insert.run(id, chat, turn, id, JSON.stringify([{ artifact_id: id }]), status, delivery);
  add('parent', 'before', 'expired');
  add('parent', 'reset', 'inherited');
  add('chat', 'other', 'off-branch');
  add('chat', 'tail', 'queued-natively', 'accepted', 'native_queue');
  add('chat', 'tail', 'not-confirmed', 'unknown');
  add('chat', 'tail', 'not-delivered', 'rejected');
  add('chat', 'tail', 'separate-turn', 'accepted', 'next_turn');
  add('unrelated', 'tail', 'wrong-owner');
  const expected = ['inherited', 'queued-natively'];
  assert.deepEqual(f.chat.listActiveContextArtifactIds('chat'), expected);
  t.mock.method(f.chat.ports, 'host', () => ({ config: { grants: [] } }) as any);
  const grant = t.mock.method(f.chat.ports, 'issueGrant', async (_input: Record<string, unknown>) => ({ id: 'grant' }));
  const launch = t.mock.method(f.chat.ports, 'launch', (_input: Record<string, unknown>) => ({ status: 'accepted' }) as any);
  const send = () => f.chat.send({ conversation_id: 'chat', id: 'next', expected_revision: 1, text: 'continue', idempotency_key: 'next' });
  assert.deepEqual(f.chat.get('chat').context_recovery, { available: true, reason: 'uncertain_input' });
  await send();
  const unconfirmed = f.db.prepare("SELECT status,acknowledged_at FROM conversation_interjections WHERE id='not-confirmed'").get()!;
  assert.equal(unconfirmed.status, 'unknown', 'continuing never claims the input was delivered');
  assert.ok(unconfirmed.acknowledged_at);
  assert.equal(launch.mock.callCount(), 1, 'the unconfirmed input is not resent');
  assert.deepEqual(grant.mock.calls[0].arguments[0].artifact_ids, expected);
  assert.deepEqual(launch.mock.calls[0].arguments[0].attachments, []);
});

test('the context limit counts distinct confirmed attachment IDs and never truncates the Swarm grant', t => {
  const f = fixture(t);
  f.seed('turn');
  const existing = Array.from({ length: 10000 }, (_, i) => ({ artifact_id: `file-${i}` }));
  f.db.prepare('UPDATE conversation_turns SET attachments_json=? WHERE id=?').run(JSON.stringify(existing), 'turn');
  f.db.prepare(`INSERT INTO conversation_interjections(
    id,conversation_id,delivered_session_id,key,request_hash,text,attachments_json,snapshot_json,status,delivery,created_at,updated_at
  ) VALUES('last','chat','turn','last','hash','input',?,'{}','accepted','current_turn','now','now')`)
    .run(JSON.stringify([existing[0]]));
  assert.equal(f.chat.listActiveContextArtifactIds('chat').length, 10000);
  f.db.prepare('UPDATE conversation_interjections SET attachments_json=? WHERE id=?')
    .run(JSON.stringify([{ artifact_id: 'extra' }]), 'last');
  assert.throws(() => f.chat.listActiveContextArtifactIds('chat'), { code: 'ATTACHMENT_CONTEXT_LIMIT' });
});

test('idle approval reconciliation inspects only the selected last turn instead of every historical reply', async t => {
  const f = fixture(t);
  for (let i = 0; i < 300; i++) f.seed('turn-' + i);
  f.db.exec("UPDATE conversation_turns SET grant_id='grant-' || id");
  // A closed project or a store without decisions exits before reading any summaries.
  const outcomes = t.mock.fn((_grant: string) => [{
    tool:'changes_apply', approval_state:'approved', operation_status:'succeeded', decided_at:'2026-10-31T00:00:00Z',
  }]);
  t.mock.method(f.chat.ports, 'host', () => ({store:{
    hasDecidedApprovals:()=>true, approvalOutcomes:outcomes, revocationReason:()=>null,
  }}) as any);
  const read = t.mock.method(f.chat, 'get');
  const started = performance.now();
  await f.chat.reconcileApprovals();
  t.diagnostic(`300 historical turns: ${read.mock.callCount()} summaries, ${(performance.now() - started).toFixed(2)} ms`);
  assert.equal(read.mock.callCount(), 1);
  assert.deepEqual(outcomes.mock.calls.map(c=>c.arguments[0]),['grant-turn-299']);
  outcomes.mock.resetCalls();
  const original = f.branches.ensure('chat');
  f.branches.fork('chat', 'turn-4', ['turn-1', 'turn-4'], 'branch-fixture', 'Edited');
  read.mock.resetCalls();
  const sessionRead = t.mock.method(f.sessions, 'get');
  await f.chat.reconcileApprovals();
  assert.equal(read.mock.callCount(), 1, 'the selected branch tail is considered even when it is not the newest stored turn');
  assert.deepEqual(outcomes.mock.calls.map(c=>c.arguments[0]),['grant-turn-4']);
  assert.ok(sessionRead.mock.calls.length > 0);
  assert.ok(sessionRead.mock.calls.every(call => call.arguments[0] === 'turn-4'), 'only the selected tail session is loaded');
  f.branches.select('chat', original);
});

test('summary reads observe changed states and only established context resets clear unknown boundaries', t => {
  const f = fixture(t);
  f.seed('old'); f.seed('latest');
  assert.equal(f.chat.get('chat').status, 'idle');
  f.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id='old'").run();
  assert.equal(f.chat.get('chat').status, 'unknown');
  f.seed('failed-reset', 'failed', true, false);
  assert.equal(f.chat.get('chat').status, 'unknown');
  assert.equal(f.chat.get('chat').last_session_id, 'latest');
  f.seed('reset', 'succeeded', true);
  assert.equal(f.chat.get('chat').status, 'idle');
  f.db.prepare("UPDATE agent_sessions SET status='running' WHERE id='reset'").run();
  assert.equal(f.chat.get('chat').active_session_id, 'reset');
  assert.equal(f.chat.get('chat').status, 'running');
  f.db.prepare("DELETE FROM agent_sessions WHERE id='reset'").run();
  assert.equal(f.chat.get('chat').status, 'unknown');
});

test('historical Claude compact success still repairs stored unknown during summary boundary checks', t => {
  const f = fixture(t);
  f.seed('compact', 'unknown', false, true, 'compact');
  f.seed('latest');
  assert.equal(f.chat.get('chat').status, 'unknown');
  const evidence = { status: 'completed', native_session_id: 'native-compact', native: {
    type: 'result', local_command: 'compact', subtype: 'success', is_error: false,
  } };
  f.db.prepare('UPDATE agent_sessions SET result_json=? WHERE id=?').run(JSON.stringify({ final_event: evidence }), 'compact');
  f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run('compact', 'turn.finished', JSON.stringify(evidence), '2026-11-01');
  assert.equal(f.sessions.get('compact').status, 'succeeded');
  assert.equal(f.chat.get('chat').status, 'idle');
});

test('branch metadata and message paging preserve the selected immutable path and original text', t => {
  const f = fixture(t);
  f.seed('a'); f.seed('unknown', 'unknown'); f.seed('c');
  const original = f.branches.ensure('chat');
  const branch = f.branches.fork('chat', 'unknown', ['a', 'c'], 'edit-fixture', 'Edited');
  const summary = f.chat.get('chat');
  assert.equal(summary.branch_count, 2);
  assert.equal(summary.branch_id, branch);
  assert.equal(summary.turn_count, 2);
  assert.equal(summary.status, 'idle');
  // Message paging includes a change summary, even when the project is closed.
  t.mock.method(f.chat.ports, 'host', () => { throw Object.assign(new Error('Closed'), {code:'PROJECT_CLOSED'}); });
  const page = f.chat.messages({ conversation_id: 'chat', limit: 1 });
  assert.equal(page[0].id, 'c');
  assert.equal(page[0].text, 'question-c');
  assert.equal(page[0].assistant_text, 'answer-c');
  assert.equal(f.chat.messages({ conversation_id: 'chat', before: 'c', limit: 1 })[0].id, 'a');
  assert.throws(() => f.chat.messages({ conversation_id: 'chat', before: 'unknown' }), { code: 'SCOPE_DENIED' });
  f.branches.select('chat', original);
  assert.equal(f.chat.get('chat').turn_count, 3);
  assert.equal(f.chat.get('chat').status, 'unknown');
});
