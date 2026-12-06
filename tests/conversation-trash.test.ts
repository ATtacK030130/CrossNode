import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { conversationProcedures } from '../packages/coordinator/src/conversation-contracts.ts';
import { TeamConversations, teamConversationProcedures } from '../packages/coordinator/src/team-conversations.ts';
import { Backend, requestErrorOutcome } from '../packages/coordinator/src/backend.ts';
import { fail } from '../packages/contracts/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamService } from '../packages/coordinator/src/team-service.ts';

const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
const ids = (rows: { id: string }[]) => rows.map(row => row.id);
const versionConflict = (work: () => unknown) => assert.throws(work, { code: 'VERSION_CONFLICT' });

/** Metadata fixtures fail immediately if a recycle-bin operation tries to start work. */
function agentFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(
    id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,provider TEXT,updated_at TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const calls = { launch: 0, grant: 0 };
  const profile = { id: 'agent', revision: 1, archived_at: null, provider: 'claude', name: 'Fixture Agent' };
  const sessions = {
    live: new Map(),
    get: (id: string) => ({ ...db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!, project_id: 'project' }),
  };
  const host = { config: { grants: [], command_profiles: [] }, store: { db } };
  const ports = {
    assertProject: (id: string) => { if (!['project', 'elsewhere'].includes(id)) fail('NOT_FOUND', 'Fixture project not found.'); },
    host: () => host,
    validate: async () => {},
    issueGrant: async () => { calls.grant++; throw new Error('Recycle-bin operations must not issue a grant'); },
    abandonGrant: async () => { throw new Error('Recycle-bin operations must not alter grants'); },
    launch: () => { calls.launch++; throw new Error('Recycle-bin operations must not launch an Agent'); },
  };
  const construct = () => new Conversations(db, sessions as any, { get: () => profile } as any, ports as any);
  let chat = construct();
  const create = (id: string, project = 'project') => chat.create({
    id, project_id: project, agent_profile_id: profile.id, expected_profile_revision: 1,
  });
  const history = (conversationId: string, turnId = 'historical-turn') => {
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?)')
      .run(turnId, turnId, 'succeeded', 'historical-grant', 'claude', at(2));
    db.prepare(`INSERT INTO conversation_turns
      (id,conversation_id,key,request_hash,text,assistant_text,status,grant_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(turnId, conversationId, turnId, 'history-only', 'Original question',
        'Preserved answer with evidence.', 'succeeded', 'historical-grant', at(1), at(2));
    db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
      .run(turnId, 'turn.finished', JSON.stringify({ status: 'completed' }), at(2));
    db.prepare('INSERT INTO operations VALUES(?,?,?)').run('historical-op', 'historical-grant', 'succeeded');
  };
  return { db, calls, create, history, sessions,host, get chat() { return chat; }, reopen() { chat = construct(); } };
}

function teamFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE squad_runs(id TEXT PRIMARY KEY,team_id TEXT); CREATE TABLE team_jobs(id TEXT PRIMARY KEY,team_id TEXT);');
  db.prepare('INSERT INTO squad_runs VALUES(?,?)').run('legacy-run', 'retained-team');
  const execution: string[] = [];
  const events: string[] = [];
  const forbidden = (name: string) => () => { execution.push(name); throw new Error('Unexpected execution: ' + name); };
  const definition = { id: 'squad', name: 'Fixture squad', supervisor_member_id: 'lead', members: [{ id: 'lead', agent_profile_id: 'profile' }] };
  const run = {
    id: 'legacy-run', project_id: 'project', task_id: 'retained-task', squad_id: 'squad', squad_revision: 1,
    squad_snapshot: definition, members: [{ member_id: 'lead', agent_profile_id: 'profile', expected_profile_revision: 1,
      scope: { modes: ['read'], command_profiles: [], approval_tools: [] }, disabled_extension_ids: [] }],
    team_id: 'retained-team', status: 'cancelled', binding_state: 'bound', team_revision: 1, created_at: at(1),
  };
  const squads = {
    store: { get: () => ({ definition, revision: 1, archived: false }) },
    getRun: (id: string) => { assert.equal(id, run.id); return { ...run }; },
    ownerInvoke: forbidden('squads.ownerInvoke'),
    teams: {
      store: { jobs: () => [], send: forbidden('teams.send') },
      ownerInvoke: forbidden('teams.ownerInvoke'),
      ports: { sessions: { live: new Set(), get: () => ({ status: 'succeeded' }) } },
    },
  };
  const tasks = { get: () => ({ id: run.task_id, title: 'Retained task' }), create: forbidden('tasks.create') };
  const profiles = { get: (id: string) => ({ id, revision: 1, archived_at: null }) };
  const ports = { host: () => ({ config: { command_profiles: [] } }) as any, event: (kind: string) => { events.push(kind); } };
  const construct = () => new TeamConversations(db, squads as any, tasks as any, profiles as any, ports);
  let chat = construct();
  const create = (id: string, project = 'project') => chat.create({
    id, project_id: project, squad_id: definition.id, expected_squad_revision: 1, authorization: 'read',
  });
  const list = (include_archived = false) => chat.list({ project_id: 'project', include_archived, limit: 100 });
  const stamp = (id: string, deletedAt: string, createdAt = at(1)) => {
    const row = db.prepare('SELECT payload_json FROM team_conversations WHERE id=?').get(id)!;
    const record = JSON.parse(String(row.payload_json));
    record.deleted_at = deletedAt;
    record.created_at = createdAt;
    db.prepare('UPDATE team_conversations SET payload_json=?,created_at=? WHERE id=?').run(JSON.stringify(record), createdAt, id);
  };
  return { db, execution, events, create, list, stamp, run, get chat() { return chat; }, reopen() { chat = construct(); } };
}

async function agentApprovalFixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,native_session_id TEXT,
    runtime_directory TEXT,provider TEXT,request_json TEXT,result_json TEXT,updated_at TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const outcomes = new Map<string, any[]>();
  const grants: { id: string; session_id: string }[] = [];
  const launches: Record<string, any>[] = [];
  const profile = { id: 'agent', revision: 1, archived_at: null, provider: 'claude', name: 'Synthetic fixture' };
  const sessions = {
    live: new Map(),
    get: (id: string) => {
      const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!;
      return { ...row, project_id: 'project', node_id: 'local', result: JSON.parse(String(row.result_json ?? '{}')) };
    },
  };
  const host = {
    closed: false, maintenance: false, config: { grants, command_profiles: [] },
    store: { db, hasUnresolvedMutations: () => false, approvalOutcomes: (id: string) => outcomes.get(id) ?? [],
      revocationReason: () => null, approvalEnvelope: () => ({ origin: 'owner_revalidated' }) },
  };
  const ports = {
    assertProject: () => {}, host: () => host, validate: async () => {},
    issueGrant: async (input: any) => { const grant = { id: 'grant-' + input.session_id, session_id: input.session_id }; grants.push(grant); return grant; },
    abandonGrant: async () => { throw new Error('Unexpected grant abandonment'); },
    launch: (input: any) => {
      launches.push(input);
      db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?)').run(
        input.id, input.idempotency_key, 'failed', input.grant_id, 'native-' + input.id,
        'synthetic-runtime', 'claude', JSON.stringify(input), '{}', at(2));
      return sessions.get(input.id);
    },
  };
  const construct = () => new Conversations(db, sessions as any, { get: () => profile } as any, ports as any);
  let chat = construct();
  const create = (id: string) => chat.create({ id, project_id: 'project', agent_profile_id: profile.id, expected_profile_revision: 1 });
  const send = (conversationId: string, id: string) => chat.send({
    conversation_id: conversationId, expected_revision: chat.get(conversationId).revision,
    id, idempotency_key: id, text: 'Explicit owner message ' + id,
  });
  const approve = (id: string) => outcomes.set('grant-' + id, [{
    operation_id: 'op-' + id, approval_state: 'approved', operation_status: 'succeeded', decided_at: at(3), result: { applied: true },
  }]);
  create('chat');
  await send('chat', 'original');
  approve('original');
  return { db, ports, grants, launches, create, send, approve, get chat() { return chat; }, reopen() { chat = construct(); } };
}

function teamApprovalFixture(t: TestContext, adopt = true) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  db.exec('CREATE TABLE squad_runs(id TEXT PRIMARY KEY,team_id TEXT);');
  db.prepare('INSERT INTO squad_runs VALUES(?,?)').run('approval-run', 'approval-team');
  const owner = { type: 'owner' } as const;
  const squad = { id: 'squad', name: 'Approval fixture', supervisor_member_id: 'lead',
    members: ['lead', 'worker'].map(id => ({ id, agent_profile_id: id })) };
  store.create({
    id: 'approval-team', name: 'Approval fixture', goal: 'Fixture task', project_id: 'project', task_id: 'task',
    supervisor_member_id: 'lead', members: squad.members.map(member => ({
      ...member, expected_profile_revision: 1, role: 'builder',
      scope: { modes: ['read', 'edit', 'execute'], command_profiles: ['test'], approval_tools: ['changes_apply'] },
    })), limits: { max_jobs: 10, max_supervisor_rounds: 5, max_concurrent: 2 },
  });
  store.start('approval-team', store.get('approval-team').revision);
  const outcomes = new Map<string, any[]>();
  const finishBlocked = (id: string) => {
    assert.ok(store.claim('approval-team', id, 'session-' + id));
    store.bindSession(id, 'session-' + id, 'grant-' + id);
    store.report('approval-team', store.get('approval-team').revision,
      { id: 'report-' + id, job_id: id, summary: 'Wait for approved operation', reported_status: 'blocked' }, owner, 'report-' + id);
    store.finishJob(id, 'succeeded');
    outcomes.set('grant-' + id, [{
      operation_id: 'op-' + id, approval_state: 'approved', operation_status: 'succeeded', result: { applied: true },
    }]);
  };
  store.enqueue('approval-team', store.get('approval-team').revision,
    { id: 'old-job', member_id: 'worker', title: 'Historical task', prompt: 'Historical work',
      kind: 'work', access: 'write' }, owner, 'old-job');
  finishBlocked('old-job');
  store.pause('approval-team', store.get('approval-team').revision);
  const host = {
    closed: false, maintenance: false, config: { command_profiles: [] },
    store: { hasUnresolvedMutations: () => false, approvalOutcomes: (grant: string) => outcomes.get(grant) ?? [] },
  };
  const squads = {
    store: { get: () => ({ definition: squad, revision: 1, archived: false }) },
    getRun: () => ({
      id: 'approval-run', project_id: 'project', task_id: 'task', squad_id: 'squad', squad_revision: 1,
      squad_snapshot: squad, members: squad.members.map(member => ({ member_id: member.id, agent_profile_id: member.agent_profile_id })),
      team_id: 'approval-team', status: store.get('approval-team').status, team_revision: store.get('approval-team').revision,
      binding_state: 'bound', created_at: at(1),
    }),
    teams: {
      store, ports: { sessions: { live: new Map(), get: () => ({ status: 'succeeded' }) } },
      ownerInvoke: async (method: string, args: any) => {
        assert.equal(method, 'teams.send', 'only an explicit new owner send can enqueue fresh work');
        return store.send(args.team_id, args.expected_revision, args.id, args.text, args.idempotency_key);
      },
    },
  };
  const construct = () => new TeamConversations(db, squads as any, { get: () => ({ title: 'Retained task' }) } as any,
    { get: (id: string) => ({ id, revision: 1, archived_at: null }) } as any, { host: () => host as any, event: () => {} });
  let chat = construct();
  const conversationId = adopt ? chat.fromRun('approval-run').id : null;
  let wakes = 0;
  const makeService = () => Object.assign(Object.create(TeamService.prototype), {
    store, permissionChanges: new Set(), stoppingReplies: new Set(),
    ports: { host: () => host, sessions: { live: new Map() } },
    scheduler: { wake: () => wakes++ },
    canAutoResumeJob: (teamId: string, jobId: string) => chat.canAutoResumeJob(teamId, jobId),
  }) as TeamService;
  let service = makeService();
  return { db, store, host, conversationId, finishBlocked, get wakes() { return wakes; },
    get chat() { return chat; }, get service() { return service; },
    reopen() { chat = construct(); service = makeService(); } };
}

test('restoring an agent conversation blocks historical approval continuation across restart but permits explicit new work', async t => {
  const f = await agentApprovalFixture(t);
  const oldMessages = f.chat.messages({ conversation_id: 'chat' });
  const deleted = f.chat.delete({ conversation_id: 'chat', expected_revision: f.chat.get('chat').revision });
  await f.chat.reconcileApprovals();
  assert.equal(f.launches.length, 1);
  const restored = f.chat.restore({ conversation_id: 'chat', expected_revision: deleted.revision });
  const boundary = f.db.prepare('SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?').get('chat');
  assert.ok(boundary);
  await f.chat.reconcileApprovals();
  f.reopen();
  await f.chat.reconcileApprovals();
  assert.equal(f.launches.length, 1, 'restore and coordinator restart must not revive the approved old turn');
  assert.equal(f.grants.length, 1, 'no fresh authority is issued for restored history');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_approval_continuations').get()!.n, 0);
  assert.deepEqual(f.chat.messages({ conversation_id: 'chat' }), oldMessages);

  await f.send('chat', 'new-owner-turn');
  assert.equal(f.launches.length, 2);
  assert.equal(f.launches[1].resume_from, 'original');
  assert.equal(f.grants.length, 2);
  assert.equal(f.chat.restore({ conversation_id: 'chat', expected_revision: f.chat.get('chat').revision }).deleted, false);
  assert.deepEqual(f.db.prepare('SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?').get('chat'), boundary,
    'a no-op restore must not fence out newer user work');
  f.approve('new-owner-turn');
  await f.chat.reconcileApprovals();
  assert.equal(f.launches.length, 3, 'approval from a new owner-authored turn can continue normally');
  assert.equal(f.launches[2].resume_from, 'new-owner-turn');
  assert.equal(f.chat.get('chat').revision > restored.revision, true);
});

test('approval reconciliation rechecks a restore boundary after another conversation awaited its launch', async t => {
  const f = await agentApprovalFixture(t);
  f.create('later-chat');
  await f.send('later-chat', 'later-original');
  f.approve('later-original');
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.ports.validate = async () => { entered(); await gate; };
  const reconciliation = f.chat.reconcileApprovals();
  await started;
  const deleted = f.chat.delete({ conversation_id: 'chat', expected_revision: f.chat.get('chat').revision });
  f.chat.restore({ conversation_id: 'chat', expected_revision: deleted.revision });
  release();
  await reconciliation;
  assert.equal(f.launches.length, 3, 'only the later chat selected before the restore may continue');
  assert.equal(f.launches[2].resume_from, 'later-original');
  assert.equal(f.grants.length, 3);
  assert.equal(f.chat.messages({ conversation_id: 'chat' }).length, 1);
});

test('team conversation visibility and restored-history boundaries prevent old approvals while new owner jobs remain eligible', async t => {
  const f = teamApprovalFixture(t), id = f.conversationId!;
  const archived = f.chat.archive({ conversation_id: id, expected_revision: f.chat.get(id).revision, archived: true });
  assert.equal(f.chat.canAutoResumeJob('approval-team', 'old-job'), false);
  assert.equal(f.service.reconcileApprovals().continued, false);
  assert.equal(f.store.jobs('approval-team').length, 1);
  f.chat.archive({ conversation_id: id, expected_revision: archived.revision, archived: false });
  const deleted = f.chat.delete({ conversation_id: id, expected_revision: f.chat.get(id).revision });
  assert.equal(f.chat.canAutoResumeJob('approval-team', 'old-job'), false);
  assert.equal(f.service.reconcileApprovals().continued, false);
  f.chat.restore({ conversation_id: id, expected_revision: deleted.revision });
  assert.equal(f.chat.canAutoResumeJob('approval-team', 'old-job'), false);
  assert.equal(f.service.reconcileApprovals().continued, false);
  f.reopen();
  assert.equal(f.service.reconcileApprovals().continued, false);
  assert.equal(f.store.jobs('approval-team').length, 1);
  assert.equal(f.wakes, 0);
  assert.equal(f.store.get('approval-team').status, 'paused');

  await f.chat.send({ conversation_id: id, expected_revision: f.chat.get(id).revision, id: 'new-owner-job',
    text: 'An explicit new user task', idempotency_key: 'new-owner-job' });
  assert.equal(f.chat.canAutoResumeJob('approval-team', 'new-owner-job'), true);
  assert.equal(f.store.getJob('new-owner-job').status, 'queued');
  assert.equal(f.store.get('approval-team').status, 'running');
  f.finishBlocked('new-owner-job');
  f.chat.restore({ conversation_id: id, expected_revision: f.chat.get(id).revision });
  assert.equal(f.chat.canAutoResumeJob('approval-team', 'new-owner-job'), true, 'repeat restore cannot block newer explicit work');
  assert.equal(f.service.reconcileApprovals().continued, true);
  assert.equal(f.store.jobs('approval-team').length, 3);
  assert.equal(f.store.effectiveJobId('old-job'), 'old-job');
  assert.notEqual(f.store.effectiveJobId('new-owner-job'), 'new-owner-job');
  assert.equal(f.wakes, 1);
});

test('teams outside conversation workflow retain their normal approval continuation behavior', t => {
  const f = teamApprovalFixture(t, false);
  assert.equal(f.chat.canAutoResumeJob('approval-team', 'old-job'), true);
  assert.equal(f.service.reconcileApprovals().continued, true);
  assert.equal(f.store.jobs('approval-team').length, 2);
  assert.notEqual(f.store.effectiveJobId('old-job'), 'old-job');
  assert.equal(f.wakes, 1);
});

test('team approval reconciliation consults conversation visibility immediately before resuming a selected job', t => {
  const f = teamApprovalFixture(t), id = f.conversationId!;
  const originalRead = f.host.store.approvalOutcomes;
  f.host.store.approvalOutcomes = grant => {
    const receipts = originalRead(grant);
    f.chat.archive({ conversation_id: id, expected_revision: f.chat.get(id).revision, archived: true });
    return receipts;
  };
  assert.equal(f.service.reconcileApprovals().continued, false);
  assert.equal(f.store.jobs('approval-team').length, 1);
  assert.equal(f.wakes, 0);
});

test('agent recycle bin restores the same conversation, replies and execution evidence without launching work', t => {
  const f = agentFixture(t);
  const initial = f.create('preserved-agent-chat');
  f.history(initial.id);
  const beforeMessages = f.chat.messages({ conversation_id: initial.id });
  const beforeSessions = f.db.prepare('SELECT * FROM agent_sessions ORDER BY id').all();
  const beforeEvents = f.db.prepare('SELECT * FROM session_events ORDER BY seq').all();
  const beforeOperations = f.db.prepare('SELECT * FROM operations ORDER BY id').all();

  const deleted = f.chat.delete({ conversation_id: initial.id, expected_revision: initial.revision });
  assert.deepEqual(ids(f.chat.list({ project_id: 'project' })), []);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project' })), [initial.id]);
  assert.equal(deleted.deleted, true);
  assert.deepEqual(f.chat.messages({ conversation_id: initial.id }), beforeMessages);
  const restored = f.chat.restore({ conversation_id: initial.id, expected_revision: deleted.revision });

  assert.equal(restored.id, initial.id);
  assert.equal(restored.revision, deleted.revision + 1);
  assert.equal(restored.deleted, false);
  assert.equal(restored.deleted_at, null);
  assert.deepEqual(ids(f.chat.list({ project_id: 'project' })), [initial.id]);
  assert.deepEqual(f.chat.listDeleted({ project_id: 'project' }), []);
  assert.deepEqual(f.chat.messages({ conversation_id: initial.id }), beforeMessages);
  assert.deepEqual(f.db.prepare('SELECT * FROM agent_sessions ORDER BY id').all(), beforeSessions);
  assert.deepEqual(f.db.prepare('SELECT * FROM session_events ORDER BY seq').all(), beforeEvents);
  assert.deepEqual(f.db.prepare('SELECT * FROM operations ORDER BY id').all(), beforeOperations);
  assert.deepEqual(f.calls, { launch: 0, grant: 0 });
  assert.equal(restored.active_session_id, null);
  assert.equal(f.chat.pending.size, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations').get()!.n, 1);
});

test('agent restore is revision protected; immediate retries are no-ops but stale requests cannot undo newer changes', t => {
  const f = agentFixture(t);
  const original = f.create('agent-revision');
  const deleted = f.chat.delete({ conversation_id: original.id, expected_revision: original.revision });
  const request = { conversation_id: original.id, expected_revision: deleted.revision };
  versionConflict(() => f.chat.restore({ ...request, expected_revision: original.revision }));
  versionConflict(() => f.chat.restore({ ...request, expected_revision: 999 }));
  assert.equal(f.chat.get(original.id).deleted, true);
  const restored = f.chat.restore(request);
  assert.deepEqual(f.chat.restore(request), restored, 'an immediate retry does not increment the revision again');
  assert.deepEqual(f.chat.restore({ ...request, expected_revision: restored.revision }), restored);

  const renamed = f.chat.update({ conversation_id: original.id, expected_revision: restored.revision, title: 'Newer manual name' });
  versionConflict(() => f.chat.restore(request));
  assert.equal(f.chat.get(original.id).title, renamed.title);
  const deletedAgain = f.chat.delete({ conversation_id: original.id, expected_revision: renamed.revision });
  versionConflict(() => f.chat.restore(request));
  assert.equal(f.chat.get(original.id).deleted, true);
  assert.equal(f.chat.restore({ ...request, expected_revision: deletedAgain.revision }).deleted, false);
  assert.throws(() => f.chat.restore({ conversation_id: 'missing-chat', expected_revision: 1 }), { code: 'NOT_FOUND' });
  assert.deepEqual(f.calls, { launch: 0, grant: 0 });
});

test('agent trash pages by deletion time and ID, isolates projects, and rejects non-trash cursors', t => {
  const f = agentFixture(t);
  for (const id of ['old-deletion', 'tie-a', 'tie-z', 'still-live']) f.create(id);
  f.create('foreign', 'elsewhere');
  for (const id of ['old-deletion', 'tie-a', 'tie-z', 'foreign']) f.chat.delete({ conversation_id: id, expected_revision: 1 });
  const stamp = (id: string, deletedAt: string, createdAt: string) =>
    f.db.prepare('UPDATE conversations SET deleted_at=?,created_at=? WHERE id=?').run(deletedAt, createdAt, id);
  stamp('old-deletion', at(2), at(20));
  stamp('tie-a', at(5), at(10));
  stamp('tie-z', at(5), at(1));
  stamp('foreign', at(9), at(1));
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 1 })), ['tie-z']);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 1, before: 'tie-z' })), ['tie-a']);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 100, before: 'tie-a' })), ['old-deletion']);
  assert.deepEqual(f.chat.listDeleted({ project_id: 'project', before: 'old-deletion' }), []);
  assert.deepEqual(ids(f.chat.listDeleted({})), ['foreign', 'tie-z', 'tie-a', 'old-deletion']);
  assert.deepEqual(ids(f.chat.listDeleted({ before: 'foreign', limit: 1 })), ['tie-z']);
  assert.deepEqual(ids(f.chat.list({ project_id: 'project' })), ['still-live']);
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', before: 'foreign' }), { code: 'SCOPE_DENIED' });
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', before: 'still-live' }), { code: 'INVALID_CURSOR' });
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', before: 'missing' }), { code: 'NOT_FOUND' });
  f.chat.restore({ conversation_id: 'tie-a', expected_revision: f.chat.get('tie-a').revision });
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', before: 'tie-a' }), { code: 'INVALID_CURSOR' });
});

test('agent historical tombstones are readable and recoverable after reopening without migration of their data', t => {
  const f = agentFixture(t);
  const initial = f.create('old-tombstone');
  f.history(initial.id);
  f.db.prepare('UPDATE conversations SET deleted_at=?,revision=? WHERE id=?').run(at(3), 7, initial.id);
  const originalSchema = f.db.prepare('PRAGMA table_info(conversations)').all().map(column => column.name);
  f.reopen();
  assert.deepEqual(f.db.prepare('PRAGMA table_info(conversations)').all().map(column => column.name), originalSchema);
  assert.equal(f.chat.listDeleted({ project_id: 'project' })[0].deleted_at, at(3));
  const restored = f.chat.restore({ conversation_id: initial.id, expected_revision: 7 });
  assert.equal(restored.revision, 8);
  assert.equal(f.chat.messages({ conversation_id: initial.id })[0].assistant_text, 'Preserved answer with evidence.');
  assert.deepEqual(f.calls, { launch: 0, grant: 0 });
});

test('team trash restoration preserves archival status, the legacy binding and stored send history', t => {
  const f = teamFixture(t);
  const adopted = f.chat.fromRun(f.run.id);
  f.db.prepare('INSERT INTO team_conversation_sends(conversation_id,intent_key,request_hash,state,request_json,plan_json,stage) VALUES(?,?,?,?,?,?,?)')
    .run(adopted.id, 'completed-message', 'original-digest', 'succeeded',
      JSON.stringify({ text: 'Historical team message' }), JSON.stringify({ kind: 'followup', run_id: f.run.id }), 'committed');
  const journals = f.db.prepare('SELECT * FROM team_conversation_sends').all();
  const archived = f.chat.archive({ conversation_id: adopted.id, expected_revision: adopted.revision, archived: true });
  const deleted = f.chat.delete({ conversation_id: adopted.id, expected_revision: archived.revision });
  assert.deepEqual(f.list(true), []);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 100 })), [adopted.id]);
  const restored = f.chat.restore({ conversation_id: adopted.id, expected_revision: deleted.revision });

  assert.equal(restored.deleted, false);
  assert.equal(restored.archived, true, 'restoring from trash must not also unarchive');
  assert.equal(restored.archived_at, archived.archived_at);
  assert.equal(restored.run_id, f.run.id);
  assert.equal(restored.task_id, f.run.task_id);
  assert.deepEqual(f.list(), []);
  assert.deepEqual(ids(f.list(true)), [adopted.id]);
  assert.deepEqual(f.db.prepare('SELECT * FROM team_conversation_sends').all(), journals);
  assert.equal(f.chat.fromRun(f.run.id).id, adopted.id, 'adoption after restoring must reuse its wrapper');
  assert.equal(f.chat.fromRun(f.run.id).archived, true);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversations').get()!.n, 1);
  assert.equal(f.run.status, 'cancelled');
  assert.deepEqual(f.execution, []);
  assert.ok(f.events.includes('team_conversation.restored'));
});

test('team restore versions protect rename and repeat deletion while preserving normal list behavior', t => {
  const f = teamFixture(t);
  const initial = f.create('team-revision');
  const deleted = f.chat.delete({ conversation_id: initial.id, expected_revision: initial.revision });
  const request = { conversation_id: initial.id, expected_revision: deleted.revision };
  versionConflict(() => f.chat.restore({ ...request, expected_revision: initial.revision }));
  versionConflict(() => f.chat.restore({ ...request, expected_revision: 999 }));
  const restored = f.chat.restore(request);
  assert.equal(restored.archived, false);
  assert.deepEqual(ids(f.list()), [initial.id]);
  assert.deepEqual(f.chat.restore(request), restored);
  assert.deepEqual(f.chat.restore({ ...request, expected_revision: restored.revision }), restored);
  const renamed = f.chat.update({ conversation_id: initial.id, expected_revision: restored.revision, title: 'Keep this newer title' });
  versionConflict(() => f.chat.restore(request));
  assert.equal(f.chat.get(initial.id).title, renamed.title);
  const deletedAgain = f.chat.delete({ conversation_id: initial.id, expected_revision: renamed.revision });
  versionConflict(() => f.chat.restore(request));
  assert.equal(f.chat.get(initial.id).deleted, true);
  assert.equal(f.chat.restore({ ...request, expected_revision: deletedAgain.revision }).deleted, false);
  assert.throws(() => f.chat.restore({ conversation_id: 'missing', expected_revision: 1 }), { code: 'NOT_FOUND' });
  assert.deepEqual(f.execution, []);
});

test('team recycle-bin pagination reads older tombstones and enforces deletion and project cursor boundaries', t => {
  const f = teamFixture(t);
  for (const id of ['old', 'tie-a', 'tie-z', 'live']) f.create(id);
  f.create('foreign', 'elsewhere');
  // These rows have the pre-recycle-bin payload format: archived_at and
  // deleted_at may be absent until an earlier deletion writes a tombstone.
  f.stamp('old', at(2), at(20));
  f.stamp('tie-a', at(5), at(10));
  f.stamp('tie-z', at(5), at(1));
  f.stamp('foreign', at(9), at(1));
  const originalSchema = f.db.prepare('PRAGMA table_info(team_conversations)').all().map(column => column.name);
  f.reopen();
  assert.deepEqual(f.db.prepare('PRAGMA table_info(team_conversations)').all().map(column => column.name), originalSchema);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 1 })), ['tie-z']);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 1, before: 'tie-z' })), ['tie-a']);
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project', limit: 100, before: 'tie-a' })), ['old']);
  assert.deepEqual(f.chat.listDeleted({ project_id: 'project', limit: 100, before: 'old' }), []);
  assert.deepEqual(ids(f.list(true)), ['live']);
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', limit: 1, before: 'foreign' }), { code: 'SCOPE_DENIED' });
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', limit: 1, before: 'live' }), { code: 'INVALID_CURSOR' });
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', limit: 1, before: 'missing' }), { code: 'NOT_FOUND' });
  const restored = f.chat.restore({ conversation_id: 'tie-a', expected_revision: 1 });
  assert.equal(restored.deleted, false);
  assert.throws(() => f.chat.listDeleted({ project_id: 'project', limit: 1, before: 'tie-a' }), { code: 'INVALID_CURSOR' });
  assert.deepEqual(f.execution, []);
});

test('recycle-bin request schemas reject malformed pagination and restore inputs', () => {
  const agent = conversationProcedures['conversations.list_deleted'];
  const team = teamConversationProcedures['team_conversations.list_deleted'];
  assert.equal(agent.parse({}).limit, 100);
  assert.equal(team.parse({ project_id: 'project' }).limit, 100);
  assert.equal(team.safeParse({}).success, false);
  assert.equal(agent.safeParse({ limit: 0 }).success, false);
  assert.equal(agent.safeParse({ limit: 201 }).success, false);
  assert.equal(team.safeParse({ project_id: 'project', limit: 101 }).success, false);
  assert.equal(agent.safeParse({ before: '../outside' }).success, false);
  for (const schema of [conversationProcedures['conversations.restore'], teamConversationProcedures['team_conversations.restore']]) {
    assert.equal(schema.safeParse({ conversation_id: 'chat' }).success, false);
    assert.equal(schema.safeParse({ conversation_id: 'chat', expected_revision: 0 }).success, false);
    assert.equal(schema.safeParse({ conversation_id: 'chat', expected_revision: 1, force: true }).success, false);
  }
});

test('owner RPC exposes the ordinary recycle bin and restore receipts while retaining legacy team audit records', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-conversation-trash-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'no-service') });
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  const launched: string[] = [];
  backend.conversations.ports.launch = () => { launched.push('launch'); throw new Error('No model launch in trash fixture'); };
  backend.conversations.ports.issueGrant = async () => { launched.push('grant'); throw new Error('No grant issue in trash fixture'); };
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-conversation-trash-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown>, requestId = randomUUID()) =>
    ((await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as { data: any }).data;
  await call('agent_profiles.create', { id: 'profile', name: 'Trash fixture', node_id: 'local', provider: 'claude',
    executable: process.execPath, executable_args: [path.join(directory, 'never-launched.mjs')], web_search: 'disabled' });
  const chat = await call('conversations.create', { id: 'rpc-agent', project_id: fixture.config.workspace.id, agent_profile_id: 'profile', expected_profile_revision: 1 });
  const deleted = await call('conversations.delete', { conversation_id: chat.id, expected_revision: chat.revision });
  assert.deepEqual(ids(await call('conversations.list_deleted', { project_id: fixture.config.workspace.id })), [chat.id]);
  const requestId = randomUUID();
  const params = { conversation_id: chat.id, expected_revision: deleted.revision };
  const restored = await call('conversations.restore', params, requestId);
  assert.deepEqual(await call('conversations.restore', params, requestId), restored);
  assert.equal((await call('conversations.list_deleted', { project_id: fixture.config.workspace.id })).length, 0);
  await assert.rejects(call('conversations.restore', { ...params, expected_revision: 999 }), error => {
    assert.equal((error as { code: string }).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });

  await backend.squads.ownerInvoke('squads.create', { id: 'squad', name: 'Trash fixture squad', supervisor_member_id: 'lead',
    members: [{ id: 'lead', agent_profile_id: 'profile' }] });
  await call('tasks.create', { id: 'retained-task', project_id: fixture.config.workspace.id, title: 'Retained project task', description: 'Audit data only' });
  await backend.squads.ownerInvoke('squads.runs.create', { id: 'legacy-run', squad_id: 'squad', expected_squad_revision: 1,
    project_id: fixture.config.workspace.id, task_id: 'retained-task', goal: 'Never start an Agent',
    members: [{ member_id: 'lead', expected_profile_revision: 1, scope: { modes: ['read'] } }] });
  backend.teamStore.create(backend.squads.store.teamDefinition('legacy-run'));
  backend.squads.store.bindRun('legacy-run', 'squad-run-legacy-run');
  const adopted = await backend.teamConversations.fromRun('legacy-run');
  backend.db.prepare('INSERT INTO team_messages(id,team_id,from_member_id,to_member_id,payload_json) VALUES(?,?,?,?,?)')
    .run('retained-message', 'squad-run-legacy-run', 'lead', null, JSON.stringify({ text: 'Historical message stays intact' }));
  const auditMessages = backend.db.prepare('SELECT * FROM team_messages').all();
  await assert.rejects(call('team_conversations.delete', { conversation_id: adopted.id, expected_revision: adopted.revision }));
  assert.equal(backend.teamConversations.get(adopted.id).deleted, false);
  assert.equal((await call('tasks.get', { task_id: 'retained-task' })).title, 'Retained project task');
  assert.deepEqual(backend.db.prepare('SELECT * FROM team_messages').all(), auditMessages);
  assert.equal(backend.teamStore.jobs('squad-run-legacy-run').length, 0);
  assert.equal(backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
  assert.deepEqual(launched, []);
});

test('permanent purge is idempotent and refuses live or stale conversations', t => {
  const f = agentFixture(t);
  const chat = f.create('purge-agent');
  f.history(chat.id, 'purge-turn');
  assert.throws(() => f.chat.purge({ conversation_id: chat.id, expected_revision: chat.revision }), { code: 'CONVERSATION_NOT_DELETED' });
  const deleted = f.chat.delete({ conversation_id: chat.id, expected_revision: chat.revision });
  assert.throws(() => f.chat.purge({ conversation_id: chat.id, expected_revision: chat.revision }), { code: 'VERSION_CONFLICT' });
  const params = { conversation_id: chat.id, expected_revision: deleted.revision };
  assert.deepEqual(f.chat.purge(params), { id: chat.id, purged: true });
  assert.deepEqual(f.chat.purge(params), { id: chat.id, purged: true });
  assert.throws(() => f.chat.get(chat.id), { code: 'NOT_FOUND' });
  assert.deepEqual(ids(f.chat.listDeleted({ project_id: 'project' })), []);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations WHERE id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_turns WHERE conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM agent_sessions WHERE id=?').get('purge-turn')!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM session_events WHERE session_id=?').get('purge-turn')!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_purges WHERE conversation_id=?').get(chat.id)!.n, 1);
});

test('manual titles are never replaced by native metadata lookup', async t => {
  const f = agentFixture(t); const chat = f.create('manual-title');
  f.history(chat.id, 'manual-turn');
  const manual=f.chat.update({conversation_id:chat.id,expected_revision:chat.revision,title:'Manual title'});
  let reads=0;
  (f.chat.ports as any).nativeMetadata=async()=>{reads++;throw Error('Must not read');};
  await (f.chat as any).syncNativeTitle(chat.id,'manual-turn');
  assert.equal(reads,0); assert.equal(f.chat.get(chat.id).title,manual.title);
});

for(const sample of ['provider','user','no_title','unavailable','read_error','context_mismatch','manual_wins'] as const)
test('Claude title diagnostics report '+sample+' without title, prompt or account payloads',async t=>{
  const f=agentFixture(t),chat=f.create('title-diagnostic'),turn='title-source-turn';f.history(chat.id,turn);
  f.db.exec('ALTER TABLE agent_sessions ADD COLUMN native_session_id TEXT; CREATE TABLE management_events(kind TEXT,payload_json TEXT,created_at TEXT)');
  f.db.prepare('UPDATE agent_sessions SET native_session_id=? WHERE id=?').run('native-context',turn);
  let grants=0,launches=0,releases=0;
  (f.chat as any).ports={...f.chat.ports,host:()=>({store:{revoke:()=>releases++}}),validate:async()=>{},
    nativeMetadata:async()=>{
      if(sample==='read_error')throw Error('Private provider response must not enter diagnostics');
      if(sample==='unavailable')return null;
      if(sample==='manual_wins')f.db.prepare("UPDATE conversations SET title='My manual title',title_source='manual',revision=revision+1 WHERE id=?").run(chat.id);
      return {native_session_id:sample==='context_mismatch'?'foreign-context':'native-context',
        source:'resident_initialize',account:{email:'private@example.test'},
        ...(sample==='no_title'?{}:{title:{value:'Private native title',source:sample==='user'?'user':'provider'}})};
    },
    issueGrant:async()=>{grants++;return{id:'title-grant'};},launch:()=>{launches++;return{status:'succeeded'};}};
  await (f.chat as any).syncNativeTitle(chat.id,turn);
  const raw=String(f.db.prepare("SELECT payload_json FROM management_events WHERE kind='conversation.title_observation'").get()?.payload_json);
  const record=JSON.parse(raw);
  assert.doesNotMatch(raw,/Private|private@example|native-context|title-grant|Generated fallback/);
  assert(Number.isInteger(record.native_read_ms));
  if(sample==='provider'||sample==='user'){
    assert.equal(record.outcome,'native_applied');assert.equal(record.native_source,sample);
    assert.equal(record.generated_task_started,false);assert.equal(grants,0);assert.equal(launches,0);
  }else if(sample==='manual_wins'){
    assert.equal(record.outcome,'superseded');assert.equal(record.generated_task_started,false);
    assert.equal(grants,0);assert.equal(f.db.prepare('SELECT title FROM conversations WHERE id=?').get(chat.id)?.title,'My manual title');
  }else{
    assert.equal(record.native_lookup,sample);assert.equal(record.generated_task_started,false);
    assert.equal(record.outcome,'no_native_title');assert.equal(grants,0);assert.equal(launches,0);assert.equal(releases,0);
  }
});

test('team permanent purge removes the conversation and its send journal but keeps task history', t => {
  const f = teamFixture(t);
  const chat = f.create('purge-team');
  const deleted = f.chat.delete({ conversation_id: chat.id, expected_revision: chat.revision });
  assert.deepEqual(f.chat.purge({ conversation_id: chat.id, expected_revision: deleted.revision }), { id: chat.id, purged: true });
  assert.deepEqual(f.chat.purge({ conversation_id: chat.id, expected_revision: deleted.revision }), { id: chat.id, purged: true });
  assert.throws(() => f.chat.get(chat.id), { code: 'NOT_FOUND' });
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversations WHERE id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversation_purges WHERE conversation_id=?').get(chat.id)!.n, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM squad_runs WHERE id=?').get('legacy-run')!.n, 1);
});

test('mark_read records the read time without changing the conversation revision', (t) => {
  const f = agentFixture(t);
  const chat = f.create('chat-mark-read');
  const before = f.chat.get(chat.id);
  const receipt = f.chat.markRead({ conversation_id: chat.id });
  const after = f.chat.get(chat.id);
  assert.equal(after.revision, before.revision);
  assert.equal(after.updated_at, before.updated_at);
  assert.equal(after.unread, false);
  assert.equal(receipt.read_at.length > 0, true);
  assert.equal(
    String(f.db.prepare('SELECT read_at FROM conversation_reads WHERE conversation_id=?').get(chat.id)?.read_at),
    receipt.read_at,
  );
});

test('purge deletes trashed conversations despite historical unknown/running DB states and pending approvals, and marks rejections cleanly', (t) => {
  const f = agentFixture(t);
  Object.assign(f.host.store, { hasUnresolvedMutations: () => false, revocationReason: () => null });
  Object.assign(f.sessions, {
    recoveryEligibility: () => ({ available: false, reason: 'interruption_unclassified' }),
  });
  const chat = f.create('stuck-purge');
  f.history(chat.id, 'stuck-turn');
  f.db.prepare("UPDATE conversation_turns SET status='running' WHERE id=?").run('stuck-turn');
  f.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id=?").run('stuck-turn');
  f.db.prepare("UPDATE operations SET status='awaiting_approval' WHERE id=?").run('historical-op');
  f.db.prepare('INSERT INTO operations VALUES(?,?,?)').run('unreconciled-op', 'historical-grant', 'unknown');
  f.db.prepare('INSERT INTO conversation_approval_continuations VALUES(?,?,?,?,?,?,?,?)')
    .run('stuck-turn', chat.id, 'continuation', '{}', 'preparing', '[]', JSON.stringify({ code: 'BUSY' }), at(2));
  f.db.prepare(`INSERT INTO conversation_interjections(id,conversation_id,key,request_hash,text,attachments_json,snapshot_json,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run('queued-input', chat.id, 'queued-input', 'fixture', 'Queued input', '[]', '{}', 'queued', at(1), at(2));

  assert.throws(() => f.chat.purge({ conversation_id: chat.id, expected_revision: f.chat.get(chat.id).revision }), (error) => {
    assert.equal((error as { code?: string }).code, 'CONVERSATION_NOT_DELETED');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });

  const deleted = f.chat.delete({ conversation_id: chat.id, expected_revision: f.chat.get(chat.id).revision });
  assert.throws(() => f.chat.purge({ conversation_id: chat.id, expected_revision: deleted.revision + 99 }), (error) => {
    assert.equal((error as { code?: string }).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });

  f.sessions.live.set('stuck-turn', {});
  assert.throws(() => f.chat.purge({ conversation_id: chat.id, expected_revision: deleted.revision }), (error) => {
    assert.equal((error as { code?: string }).code, 'CONVERSATION_BUSY');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });
  f.sessions.live.clear();

  assert.deepEqual(f.chat.purge({ conversation_id: chat.id, expected_revision: deleted.revision }), {
    id: chat.id,
    purged: true,
  });
  assert.throws(() => f.chat.get(chat.id), { code: 'NOT_FOUND' });
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations WHERE id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_turns WHERE conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM agent_sessions WHERE id=?').get('stuck-turn')!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_approval_continuations WHERE conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_interjections WHERE conversation_id=?').get(chat.id)!.n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_purges WHERE conversation_id=?').get(chat.id)!.n, 1);

  const team = teamFixture(t);
  const teamChat = team.create('team-reject-check');
  assert.throws(() => team.chat.purge({ conversation_id: teamChat.id, expected_revision: teamChat.revision }), (error) => {
    assert.equal((error as { code?: string }).code, 'CONVERSATION_NOT_DELETED');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });
  const teamDeleted = team.chat.delete({ conversation_id: teamChat.id, expected_revision: teamChat.revision });
  assert.throws(() => team.chat.purge({ conversation_id: teamChat.id, expected_revision: teamDeleted.revision + 99 }), (error) => {
    assert.equal((error as { code?: string }).code, 'VERSION_CONFLICT');
    assert.equal(requestErrorOutcome(error), 'rejected');
    return true;
  });
});
