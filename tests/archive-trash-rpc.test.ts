import {seedLegacyApproval} from './helpers/legacy-approval.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import { apiSchema, type Procedure } from '../packages/coordinator/src/contracts.ts';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-archive-rpc-'));
  const f = await createFixture(path.join(directory, 'host'));
  f.config.grants[0].approval_tools = ['changes_apply'];
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'service') });
  t.after(async () => {
    await backend.close(); await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-archive-rpc-'));
    await fs.rm(actual, { recursive: true, force: true });
  });
  t.mock.method(backend.sessions, 'create', () => { throw new Error('Archive/trash RPC must not launch a model'); });
  const call = async (method: Procedure, params: Record<string, unknown> = {}, request_id = randomUUID()) =>
    ((await backend.invoke({ api_version: '1', request_id, method, params })) as { data: any }).data;
  const project_id = f.config.workspace.id;
  await call('agent_profiles.create', { id: 'profile', name: 'Archive fixture', provider: 'claude', node_id: 'local', executable: process.execPath });
  const agent = (id: string) => call('conversations.create', { id, project_id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  return { ...f, directory, host, backend, call, project_id, agent };
}

test('fixed team routes are retired while ordinary archive, tasks and Swarm remain available', async t => {
  const f = await fixture(t);
  const schema = apiSchema();
  for (const method of ['teams.list', 'squads.list', 'team_conversations.list', 'verifications.run'] as const) {
    assert.equal(Object.hasOwn(schema.procedures, method), false);
    await assert.rejects(() => f.call(method, { project_id: f.project_id }));
  }
  const capabilities = await f.call('system.capabilities');
  assert.equal(capabilities.features.persistent_squads, false);
  assert.equal(capabilities.features.team_conversations, false);
  assert.equal(Object.hasOwn(schema.procedures, 'swarm.list'), true);
  const swarms = await f.call('swarm.list', { project_id: f.project_id });
  assert.deepEqual(swarms.swarms, []);

  const task = await f.call('tasks.create', { project_id: f.project_id, id: 'ordinary-task', title: 'Ordinary task' });
  assert.equal(task.id, 'ordinary-task');
  const chat = await f.agent('agent-chat');
  const other = await f.agent('another-chat');
  const archived = await f.call('conversations.archive', { conversation_id: chat.id, expected_revision: chat.revision, archived: true });
  await f.call('conversations.archive', { conversation_id: other.id, expected_revision: other.revision, archived: true });
  assert.equal(archived.archived, true);
  assert.deepEqual(await f.call('conversations.list', { project_id: f.project_id }), []);
  assert.equal((await f.call('conversations.list', { project_id: f.project_id, include_archived: true })).length, 2);
  const page = await f.call('trash.list', { project_id: f.project_id, tab: 'archived', limit: 1 });
  assert.equal(page.items.length, 1);
  assert.ok(page.next_cursor);
  const next = await f.call('trash.list', { project_id: f.project_id, tab: 'archived', before: page.next_cursor });
  assert.notEqual(next.items[0].id, page.items[0].id);
  assert.ok(f.backend.managementEvents().some(entry => entry.kind === 'conversation.archived'));

  const deleted = await f.call('conversations.delete', { conversation_id: chat.id, expected_revision: archived.revision });
  assert.deepEqual(await f.call('conversations.messages', { conversation_id: chat.id }), []);
  const restored = await f.call('conversations.restore', { conversation_id: chat.id, expected_revision: deleted.revision });
  assert.equal(restored.archived_at, archived.archived_at);
  await f.call('conversations.delete', { conversation_id: chat.id, expected_revision: restored.revision });
  const clearId = randomUUID();
  const cleared = await f.call('trash.clear', { project_id: f.project_id }, clearId);
  assert.deepEqual(cleared, { deleted: 1, remaining: 0, skipped: [] });
  assert.deepEqual(await f.call('trash.clear', { project_id: f.project_id }, clearId), cleared);
  assert.deepEqual(await f.call('trash.count', { project_id: f.project_id }), { archived: 1, deleted: 0 });
  assert.ok(f.host.store.localEvents(0).some((entry: any) => entry.kind === 'trash.cleared'));
});

test('Retiring a fixed team revokes only its job grant and preserves historical records', async t => {
  const f = await fixture(t);
  const task = await f.call('tasks.create', { project_id: f.project_id, id: 'legacy-task', title: 'Legacy task' });
  const sessions = f.backend.teamStore;
  const team = sessions.create({
    id: 'stored-team', project_id: f.project_id, task_id: task.id, name: 'Legacy team', goal: 'Historical fixture',
    supervisor_member_id: 'lead',
    members: [{ id: 'lead', agent_profile_id: 'profile', expected_profile_revision: 1, role: 'reviewer', scope: { modes: ['read'] } }],
  });
  sessions.start(team.definition.id, team.revision);
  sessions.enqueue(team.definition.id, sessions.get(team.definition.id).revision,
    { id: 'legacy-job', member_id: 'lead', title: 'Review', prompt: 'Read', kind: 'work', access: 'read' },
    { type: 'owner' }, 'legacy-job');
  assert.ok(sessions.claim(team.definition.id, 'legacy-job', 'legacy-session'));
  const grant = await f.call('grants.issue', { project_id: f.project_id, session_id: 'legacy-session', modes: ['read'] });
  sessions.bindSession('legacy-job', 'legacy-session', grant.id);
  assert.equal(f.host.store.revoked(grant.id), false);
  f.backend.revokeUncertainSessions(f.host);
  assert.equal(f.host.store.revocationReason(grant.id), 'permission_changed');
  assert.equal(f.host.store.revoked(f.config.grants[0]!.id), false);
  assert.equal(sessions.getJob('legacy-job').grant_id, grant.id);
  assert.equal(sessions.get(team.definition.id).definition.task_id, task.id);
  assert.equal(f.backend.capabilities().features.persistent_squads, false);
});


test('archived conversations reject approval execution and native resume while keeping reconciliation evidence visible', async t => {
  const f = await fixture(t), chat = await f.agent('guarded');
  const grant = f.config.grants[0], now = new Date().toISOString();
  f.backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run('old-turn', f.project_id, 'local', grant.id, 'claude', 'old-turn', 'fixture', '{}', 'failed', now, now);
  f.backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('old-turn', chat.id, 'old-turn', 'fixture', 'Saved question', 'failed', grant.id, now, now);
  const original = await f.host.files.read('arithmetic.mjs');
  const operation = {data:await seedLegacyApproval(f.host,grant,'changes_apply', {
    idempotency_key: 'pending-change', files: [{ path: original.path, expected_hash: original.hash, content: 'Must remain pending while archived.' }],
  })};
  assert.equal(operation.data.status, 'awaiting_approval');
  assert.equal((await f.call('pending.summary')).approvals, 1);
  const archived = await f.call('conversations.archive', { conversation_id: chat.id, expected_revision: chat.revision, archived: true });
  assert.equal((await f.call('pending.summary')).approvals, 0);
  await assert.rejects(f.call('approvals.decide', { project_id: f.project_id, operation_id: operation.data.id, approved: true, note: 'Fixture review' }), { code: 'CONVERSATION_ARCHIVED' });
  await assert.rejects(f.call('approvals.revalidate', { project_id: f.project_id, operation_id: operation.data.id,
    expected_request_hash: f.host.store.localGet(operation.data.id).request_hash }), { code: 'CONVERSATION_ARCHIVED' });
  await assert.rejects(f.call('conversations.send', { conversation_id: chat.id, expected_revision: archived.revision,
    id: 'blocked-send', text: 'Do not run', idempotency_key: 'blocked-send' }), { code: 'CONVERSATION_ARCHIVED' });
  for (const source of [{ resume_from: 'old-turn' }, { fork_from: { session_id: 'old-turn' } }]) {
    await assert.rejects(f.call('sessions.create', { id: 'blocked-native', project_id: f.project_id, node_id: 'local', grant_id: grant.id,
      provider: 'claude', prompt: 'Do not run', idempotency_key: 'blocked-native', ...source }), { code: 'CONVERSATION_ARCHIVED' });
  }
  assert.equal((await f.host.files.read(original.path)).content, original.content);
  const unknown = f.host.store.create(grant.id, 'changes_apply', 'historical-unknown', {}).operation;
  f.host.store.finish(unknown.id, 'unknown', { reason: 'Retained reconciliation evidence' });
  assert.equal((await f.call('pending.summary')).reconciliation, 1);
  f.host.store.reconcile(unknown.id, 'sha256:fixture', 'Verified by owner', { ok: true });
  assert.equal((await f.call('pending.summary')).reconciliation, 0);
  await f.call('approvals.decide', { project_id: f.project_id, operation_id: operation.data.id, approved: false, note: 'Deny old request' });
  assert.equal(f.host.store.localGet(operation.data.id).status, 'denied');
});

test('archiving immediately pauses an active goal and unarchiving cannot resume it', async t => {
  const f = await fixture(t), chat = await f.agent('goal-chat');
  await f.call('conversations.goal.set', { conversation_id: chat.id, expected_revision: chat.revision,
    id: 'goal', objective: 'Synthetic goal without a model turn' });
  const before = await f.call('conversations.get', { conversation_id: chat.id });
  const archived = await f.call('conversations.archive', { conversation_id: chat.id, expected_revision: before.revision, archived: true });
  assert.equal((await f.call('conversations.goal.get', { conversation_id: chat.id })).reason, 'conversation_archived');
  await f.call('conversations.archive', { conversation_id: chat.id, expected_revision: archived.revision, archived: false });
  assert.equal((await f.call('conversations.goal.get', { conversation_id: chat.id })).status, 'paused');
});

test('trash.clear runs the full purge finalizer and cleans up sidecars, runs, side questions, feedback, terminals, previews and runtimes', async t => {
  const f = await fixture(t), chat = await f.agent('host-chat');
  const now = new Date().toISOString();
  const callSidecar = f.backend.conversations.create({
    id: 'call-sidecar',
    project_id: f.project_id,
    agent_profile_id: 'profile',
    expected_profile_revision: 1,
  });
  const sqSidecar = f.backend.conversations.create({
    id: 'sq-sidecar',
    project_id: f.project_id,
    agent_profile_id: 'profile',
    expected_profile_revision: 1,
  });
  f.backend.db.prepare('UPDATE conversations SET sidecar_of=? WHERE id IN (?,?)').run(chat.id, callSidecar.id, sqSidecar.id);
  f.backend.db
    .prepare(
      `INSERT INTO conversation_call_seats(id,project_id,host_conversation_id,agent_profile_id,sidecar_conversation_id,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?)`,
    )
    .run('seat-1', f.project_id, chat.id, 'profile', callSidecar.id, now, now);
  f.backend.db
    .prepare(
      `INSERT INTO conversation_call_runs(id,batch_id,project_id,host_conversation_id,seat_id,sidecar_conversation_id,sidecar_turn_id,agent_profile_id,anchor_turn_id,order_index,included,synced_to_turn_id,runtime_options_json,permission_mode,created_at,updated_at,key,request_hash)
       VALUES(?,?,?,?,?,?,?,?,NULL,0,1,NULL,'{}','read_only',?,?,?,?)`,
    )
    .run('run-1', 'batch-1', f.project_id, chat.id, 'seat-1', callSidecar.id, 'turn-1', 'profile', now, now, 'k-1', 'h-1');
  f.backend.db
    .prepare(
      `INSERT INTO conversation_side_questions(id,project_id,host_conversation_id,sidecar_conversation_id,source_turn_id,source_role,quoted_text,title,title_is_default,created_at,updated_at)
       VALUES(?,?,?,?,NULL,NULL,'quote','Side Q',1,?,?)`,
    )
    .run('sq-1', f.project_id, chat.id, sqSidecar.id, now, now);
  f.backend.db
    .prepare(
      `INSERT INTO conversation_feedback(conversation_id,target_kind,target_id,project_id,rating,revision,first_positive_at,created_at,updated_at)
       VALUES(?,?,?,?,?,1,?,?,?)`,
    )
    .run(chat.id, 'turn', 'turn-x', f.project_id, 'up', now, now, now);

  const closedRuntimes: string[] = [];
  const closedTerminals: string[] = [];
  const closedPreviews: string[] = [];
  t.mock.method(f.backend.sessions.conversationRuntimes, 'closeConversation', async (id: string) => {
    closedRuntimes.push(id);
  });
  t.mock.method(f.backend.terminals, 'closeTarget', async (scope: { target: { id: string } }) => {
    closedTerminals.push(scope.target.id);
  });
  t.mock.method(f.backend.terminalPreviews, 'closeTarget', async (scope: { target: { id: string } }) => {
    closedPreviews.push(scope.target.id);
  });

  await f.call('conversations.delete', { conversation_id: chat.id, expected_revision: chat.revision });
  closedRuntimes.length = 0;
  closedTerminals.length = 0;
  closedPreviews.length = 0;

  const cleared = await f.call('trash.clear', { project_id: f.project_id });
  assert.deepEqual(cleared, { deleted: 1, remaining: 0, skipped: [] });
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM conversation_call_seats WHERE host_conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM conversation_call_runs WHERE host_conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM conversation_side_questions WHERE host_conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM conversation_feedback WHERE conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE id IN (?,?,?)').get(chat.id, callSidecar.id, sqSidecar.id)!.n, 0);
  assert.ok(closedRuntimes.includes(chat.id));
  assert.ok(closedRuntimes.includes(callSidecar.id));
  assert.ok(closedRuntimes.includes(sqSidecar.id));
  assert.deepEqual(closedTerminals, [chat.id]);
  assert.deepEqual(closedPreviews, [chat.id]);
});
