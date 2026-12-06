import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { TeamStore } from '../packages/teams/src/store.ts';
import { teamDefinitionSchema, teamProcedures } from '../packages/teams/src/contracts.ts';
import type { TeamActor, TeamJobInput } from '../packages/teams/src/contracts.ts';

const owner = { type: 'owner' } as const;
const definition = {
  id: 'team-a',
  project_id: 'project-a',
  task_id: 'task-a',
  name: 'Backend team',
  goal: 'Implement and independently verify the task.',
  members: [
    {
      id: 'lead',
      agent_profile_id: 'claude-us',
      expected_profile_revision: 1,
      role: 'reviewer',
      scope: { modes: ['read'] },
    },
    {
      id: 'builder',
      agent_profile_id: 'codex-local',
      expected_profile_revision: 2,
      role: 'builder',
      scope: { modes: ['read', 'edit', 'execute'], command_profiles: ['check'] },
    },
    {
      id: 'tester',
      agent_profile_id: 'dsh-local',
      expected_profile_revision: 1,
      role: 'tester',
      scope: { modes: ['read', 'execute'], command_profiles: ['check'] },
    },
  ],
  supervisor_member_id: 'lead',
  limits: { max_concurrent: 2, max_jobs: 20, max_supervisor_rounds: 4 },
};
function setup(t: TestContext, overrides: Record<string, unknown> = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db);
  store.create({ ...definition, ...overrides }, { lead: { runtime_hash: 'synthetic-lead' } });
  return { db, store };
}
function start(store: TeamStore, teamId = definition.id) {
  return store.start(teamId, store.get(teamId).revision);
}
function jobInput(jobId: string, overrides: Partial<TeamJobInput> = {}) {
  return {
    id: jobId,
    member_id: 'builder',
    title: jobId,
    prompt: 'Perform only this assigned job.',
    access: 'read' as const,
    kind: 'work' as const,
    depends_on: [],
    observed_job_ids: [],
    ...overrides,
  };
}
function enqueue(
  store: TeamStore,
  jobId: string,
  overrides: Partial<TeamJobInput> = {},
  teamId = definition.id,
) {
  return store.enqueue(
    teamId,
    store.get(teamId).revision,
    jobInput(jobId, overrides),
    owner,
    'intent-' + jobId,
  );
}
function running(
  store: TeamStore,
  jobId: string,
  overrides: Partial<TeamJobInput> = {},
  teamId = definition.id,
) {
  enqueue(store, jobId, overrides, teamId);
  assert.ok(store.claim(teamId, jobId, 'session-' + jobId));
  return store.bindSession(jobId, 'session-' + jobId, 'grant-' + jobId);
}
function leadActor(jobId = 'lead-round', term = 1): TeamActor {
  return { type: 'agent', member_id: 'lead', job_id: jobId, supervisor_term: term };
}

test('team schema preserves explicit budgets without arbitrary provider-independent maxima', () => {
  assert.equal(teamDefinitionSchema.parse(definition).members[0].scope.approval_tools.length, 0);
  for (const invalid of [
    { ...definition, supervisor_member_id: 'missing' },
    { ...definition, supervisor_mode: 'elect' },
    { ...definition, members: [definition.members[0], definition.members[0]] },
    { ...definition, members: [{ ...definition.members[0], scope: { modes: ['edit'] } }] },
    { ...definition, limits: { ...definition.limits, max_concurrent: 0 } },
    { ...definition, limits: { ...definition.limits, max_jobs: -1 } },
    { ...definition, limits: { ...definition.limits, max_supervisor_rounds: 1.5 } },
    { ...definition, members: [{ ...definition.members[0], role: 'administrator' }] },
  ])
    assert.equal(teamDefinitionSchema.safeParse(invalid).success, false);
  assert.deepEqual(teamDefinitionSchema.parse({...definition, limits: undefined}).limits, {max_concurrent:null,max_jobs:null,max_supervisor_rounds:null});
  assert.equal(teamDefinitionSchema.safeParse({...definition, limits:{max_concurrent:5,max_jobs:201,max_supervisor_rounds:33}}).success,true);
  for (const schema of Object.values(teamProcedures))
    assert.doesNotThrow(() => schema.toJSONSchema());
  assert.equal(
    teamProcedures['teams.pause'].parse({ team_id: 'team-a', expected_revision: 1 })
      .interrupt_running,
    false,
  );
});

test('creation persists selected members and snapshots without launching or queuing anything', (t) => {
  const { store } = setup(t);
  const team = store.get(definition.id);
  assert.equal(team.status, 'draft');
  assert.equal(team.supervisor_term, 1);
  assert.deepEqual(team.usage, { jobs: 0, supervisor_rounds: 0, active_jobs: 0 });
  assert.deepEqual(store.jobs(team.definition.id), []);
  assert.equal(store.events(team.definition.id)[0].kind, 'team.created');
  assert.equal(store.list({ project_id: 'other' }).length, 0);
  assert.equal(store.list({ task_id: definition.task_id }).length, 1);
  (team.profile_snapshots.lead as any).runtime_hash = 'client mutation';
  assert.equal(
    (store.get(definition.id).profile_snapshots.lead as any).runtime_hash,
    'synthetic-lead',
  );
  assert.throws(() => store.create(definition), { code: 'VERSION_CONFLICT' });
});

test('draft updates use CAS and freeze member configuration once jobs or runtime start exist', (t) => {
  const { store } = setup(t);
  assert.throws(() => store.update(definition.id, 2, definition), { code: 'VERSION_CONFLICT' });
  const changed = store.update(definition.id, 1, { ...definition, name: 'Renamed team' });
  assert.equal(changed.revision, 2);
  assert.equal(store.history(definition.id)[1].definition.name, definition.name);
  assert.throws(() => store.update(definition.id, 2, { ...definition, project_id: 'other' }), {
    code: 'INVALID_CONFIG',
  });
  enqueue(store, 'planned');
  assert.throws(() => store.update(definition.id, store.get(definition.id).revision, definition), {
    code: 'TEAM_NOT_DRAFT',
  });
  assert.equal(store.claim(definition.id, 'planned'), null);
  start(store);
  assert.throws(() => store.update(definition.id, store.get(definition.id).revision, definition), {
    code: 'TEAM_NOT_DRAFT',
  });
});

test('job dependencies are existing same-team jobs and only succeeded dependencies are claimable', (t) => {
  const { store } = setup(t);
  start(store);
  enqueue(store, 'first');
  enqueue(store, 'second', { member_id: 'tester', depends_on: ['first'] });
  assert.equal(store.claim(definition.id, 'second'), null);
  assert.throws(() => enqueue(store, 'missing-dependency', { depends_on: ['missing'] }), {
    code: 'NOT_FOUND',
  });
  assert.throws(() => enqueue(store, 'self', { depends_on: ['self'] }), {
    code: 'INVALID_REQUEST',
  });
  store.create({ ...definition, id: 'other-team', task_id: 'other-task' });
  start(store, 'other-team');
  enqueue(store, 'foreign', {}, 'other-team');
  assert.throws(() => enqueue(store, 'cross-team', { depends_on: ['foreign'] }), {
    code: 'SCOPE_DENIED',
  });
  assert.ok(store.claim(definition.id, 'first', 'session-first'));
  store.bindSession('first', 'session-first', 'grant-first');
  store.finishJob('first', 'failed', { exit_code: 1 });
  assert.equal(store.claim(definition.id, 'second'), null);
  assert.equal(store.getJob('second').status, 'queued');
  assert.throws(() => store.finishJob('first', 'succeeded'), { code: 'VERSION_CONFLICT' });
});

test('claim enforces per-team concurrency, per-member isolation and stable session ownership', (t) => {
  const { store } = setup(t);
  start(store);
  enqueue(store, 'a');
  enqueue(store, 'b');
  enqueue(store, 'c', { member_id: 'tester' });
  enqueue(store, 'd', { member_id: 'lead' });
  assert.ok(store.claim(definition.id, 'a', 'session-a'));
  assert.equal(store.claim(definition.id, 'b', 'session-b'), null);
  assert.ok(store.claim(definition.id, 'c', 'session-c'));
  assert.equal(store.claim(definition.id, 'd', 'session-d'), null);
  store.bindSession('a', 'session-a', 'grant-a');
  assert.throws(() => store.bindSession('c', 'session-a', 'grant-c'), { code: 'VERSION_CONFLICT' });
  assert.throws(() => store.bindSession('c', 'session-c', 'grant-a'), { code: 'SCOPE_DENIED' });
  store.finishJob('a', 'succeeded', { exit_code: 0 });
  assert.ok(store.claim(definition.id, 'b', 'session-b'));
  assert.equal(store.getJob('a').status, 'succeeded');
  assert.equal(store.getJob('b').status, 'starting');
});

test('independent write-capable sessions can coexist without expanding read-only member authorization', (t) => {
  const { store } = setup(t);
  start(store);
  for (const [teamId, projectId] of [
    ['team-b', 'project-a'],
    ['team-c', 'project-c'],
  ]) {
    store.create({ ...definition, id: teamId, project_id: projectId, task_id: 'task-' + teamId });
    start(store, teamId);
  }
  enqueue(store, 'write-a', { access: 'write' });
  enqueue(store, 'write-b', { access: 'write' }, 'team-b');
  enqueue(store, 'read-b', { member_id: 'tester' }, 'team-b');
  enqueue(store, 'write-c', { access: 'write' }, 'team-c');
  assert.ok(store.claim('team-a', 'write-a'));
  assert.ok(store.claim('team-b', 'write-b'));
  assert.ok(store.claim('team-b', 'read-b'));
  assert.ok(store.claim('team-c', 'write-c'));
  assert.throws(
    () => enqueue(store, 'read-only-member-write', { member_id: 'lead', access: 'write' }),
    { code: 'SCOPE_DENIED' },
  );
});

test('deferred claims retain session ID and cannot release a bound or submitted runtime', (t) => {
  const { store } = setup(t);
  start(store);
  enqueue(store, 'deferred');
  store.claim(definition.id, 'deferred', 'fixed-session');
  assert.equal(
    store.releaseClaim('deferred', 'No model submission; port capacity unavailable.').status,
    'queued',
  );
  assert.equal(store.getJob('deferred').session_id, 'fixed-session');
  assert.throws(() => store.claim(definition.id, 'deferred', 'different-session'), {
    code: 'VERSION_CONFLICT',
  });
  assert.ok(store.claim(definition.id, 'deferred', 'fixed-session'));
  store.bindSession('deferred', 'fixed-session', 'grant-deferred');
  assert.throws(() => store.releaseClaim('deferred', 'Cannot claim unsubmitted now.'), {
    code: 'STATE_UNKNOWN',
  });
});

test('supervisor delegation requires current term and an owned running supervisor job', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'lead-round', { member_id: 'lead', kind: 'supervisor' });
  const actor = leadActor();
  const revision = store.get(definition.id).revision;
  const delegated = store.enqueue(
    definition.id,
    revision,
    jobInput('delegated'),
    actor,
    'delegate-once',
  );
  assert.deepEqual(
    store.enqueue(definition.id, revision, jobInput('delegated'), actor, 'delegate-once'),
    delegated,
  );
  assert.equal(store.jobs(definition.id).filter((job) => job.id === 'delegated').length, 1);
  const queued = store.events(definition.id).filter(event => event.kind === 'job.queued');
  assert.equal(queued.filter(event => (event.payload as { job_id: string }).job_id === 'delegated').length, 1);
  assert.deepEqual((queued.find(event => (event.payload as { job_id: string }).job_id === 'delegated')!.payload as any).assigned_by,
    { member_id: 'lead', job_id: 'lead-round' });
  assert.equal((queued.find(event => (event.payload as { job_id: string }).job_id === 'lead-round')!.payload as any).assigned_by,
    undefined, 'an owner assignment must not impersonate the lead handing off work');
  assert.throws(
    () => store.enqueue(definition.id, revision, jobInput('different'), actor, 'delegate-once'),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
  running(store, 'worker-round');
  const worker: TeamActor = {
    type: 'agent',
    member_id: 'builder',
    job_id: 'worker-round',
    supervisor_term: 1,
  };
  assert.throws(
    () =>
      store.enqueue(
        definition.id,
        store.get(definition.id).revision,
        jobInput('worker-delegation'),
        worker,
        'bad-delegation',
      ),
    { code: 'SCOPE_DENIED' },
  );
  assert.throws(
    () =>
      store.requestReview(definition.id, store.get(definition.id).revision, worker, 'bad-review'),
    { code: 'SCOPE_DENIED' },
  );
  const changed = store.setSupervisor(definition.id, store.get(definition.id).revision, 'tester');
  assert.equal(changed.supervisor_term, 2);
  assert.equal(store.getJob('lead-round').cancel_requested, true);
  assert.equal(store.getJob('lead-round').status, 'running');
  assert.equal(store.getJob('delegated').status, 'queued');
  assert.throws(
    () => store.enqueue(definition.id, revision, jobInput('delegated'), actor, 'delegate-once'),
    { code: 'STALE_SUPERVISOR_TERM' },
  );
});

test('delegation events correlate queue, start and handoff completion without changing job execution', t => {
  const { store } = setup(t);
  start(store);
  running(store, 'lead-round', { member_id: 'lead', kind: 'supervisor' });
  const job = store.enqueue(definition.id, store.get(definition.id).revision,
    jobInput('handoff'), leadActor(), 'handoff-once');
  assert.equal(job.status, 'queued');
  assert.ok(store.claim(definition.id, job.id, 'session-handoff'));
  store.bindSession(job.id, 'session-handoff', 'grant-handoff');
  const events = store.events(definition.id).filter(event => (event.payload as { job_id?: string }).job_id === job.id);
  assert.deepEqual(events.map(event => event.kind), ['job.queued', 'job.starting', 'job.running']);
  assert.ok(events.every(event => (event.payload as { member_id: string }).member_id === 'builder'));
  assert.deepEqual((events[0].payload as any).assigned_by, { member_id: 'lead', job_id: 'lead-round' });
  assert.equal(store.getJob(job.id).status, 'running');
});

test('budget includes queued and terminal jobs and bounded supervisor rounds', (t) => {
  const { store } = setup(t, {
    limits: { max_concurrent: 2, max_jobs: 2, max_supervisor_rounds: 1 },
  });
  start(store);
  running(store, 'lead-round', { kind: 'supervisor', member_id: 'lead' });
  store.finishJob('lead-round', 'failed');
  assert.throws(() => enqueue(store, 'another-round', { kind: 'supervisor', member_id: 'lead' }), {
    code: 'TEAM_BUDGET_EXHAUSTED',
  });
  enqueue(store, 'only-work');
  store.cancelJob(
    definition.id,
    store.get(definition.id).revision,
    'only-work',
    owner,
    'cancel-work',
  );
  assert.throws(() => enqueue(store, 'over-budget'), { code: 'TEAM_BUDGET_EXHAUSTED' });
  assert.deepEqual(store.get(definition.id).usage, {
    jobs: 2,
    supervisor_rounds: 1,
    active_jobs: 0,
  });
});

test('owner follow-ups queue behind a live supervisor without auto-starting or bypassing budgets', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'lead-round', { kind: 'supervisor', member_id: 'lead' });
  const followup = enqueue(store, 'owner-followup', { kind: 'supervisor', member_id: 'lead' });
  assert.equal(followup.status, 'queued');
  assert.equal(followup.session_id, null);
  assert.equal(store.claim(definition.id, followup.id), null);
  assert.throws(
    () =>
      store.enqueue(
        definition.id,
        store.get(definition.id).revision,
        jobInput('auto-duplicate', { kind: 'supervisor', member_id: 'lead' }),
        { type: 'scheduler', supervisor_term: 1 },
        'auto-duplicate',
      ),
    { code: 'BUSY' },
  );
  assert.throws(
    () =>
      store.enqueue(
        definition.id,
        store.get(definition.id).revision,
        jobInput('agent-duplicate', { kind: 'supervisor', member_id: 'lead' }),
        leadActor(),
        'agent-duplicate',
      ),
    { code: 'BUSY' },
  );
  store.pause(definition.id, store.get(definition.id).revision);
  assert.equal(
    enqueue(store, 'paused-followup', { kind: 'supervisor', member_id: 'lead' }).status,
    'queued',
  );
  assert.equal(store.get(definition.id).status, 'paused');
  assert.equal(store.claim(definition.id, 'paused-followup'), null);
  enqueue(store, 'last-budget-round', { kind: 'supervisor', member_id: 'lead' });
  assert.throws(
    () => enqueue(store, 'too-many-followups', { kind: 'supervisor', member_id: 'lead' }),
    { code: 'TEAM_BUDGET_EXHAUSTED' },
  );
  assert.throws(
    () => enqueue(store, 'wrong-supervisor', { kind: 'supervisor', member_id: 'builder' }),
    { code: 'SCOPE_DENIED' },
  );
  assert.throws(
    () =>
      enqueue(store, 'write-supervisor', {
        kind: 'supervisor',
        member_id: 'lead',
        access: 'write',
      }),
    { code: 'SCOPE_DENIED' },
  );
});

test('scheduler may record terminal work context but cannot create work or claim completion', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'finished-work');
  store.finishJob('finished-work', 'succeeded');
  const scheduler: TeamActor = { type: 'scheduler', supervisor_term: 1 };
  const input = jobInput('automatic-lead', {
    kind: 'supervisor',
    member_id: 'lead',
    observed_job_ids: ['finished-work'],
  });
  assert.deepEqual(
    store.enqueue(definition.id, store.get(definition.id).revision, input, scheduler, 'auto-once')
      .observed_job_ids,
    ['finished-work'],
  );
  assert.throws(
    () =>
      store.enqueue(
        definition.id,
        store.get(definition.id).revision,
        jobInput('bad-auto'),
        scheduler,
        'bad-auto',
      ),
    { code: 'SCOPE_DENIED' },
  );
  assert.throws(
    () =>
      store.requestReview(
        definition.id,
        store.get(definition.id).revision,
        scheduler,
        'fake-complete',
      ),
    { code: 'SCOPE_DENIED' },
  );
  assert.throws(() => enqueue(store, 'spoof-context', { observed_job_ids: ['finished-work'] }), {
    code: 'SCOPE_DENIED',
  });
});

test('member reports are self-reports only and cannot update another job or terminal evidence', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'work-a');
  running(store, 'work-b', { member_id: 'tester' });
  const actor: TeamActor = {
    type: 'agent',
    member_id: 'builder',
    job_id: 'work-a',
    supervisor_term: 1,
  };
  const report = store.report(
    definition.id,
    store.get(definition.id).revision,
    {
      id: 'report-a',
      job_id: 'work-a',
      summary: 'I consider my change complete.',
      reported_status: 'completed',
    },
    actor,
    'report-once',
  );
  assert.equal(report.model_self_report, true);
  assert.equal(report.submitted_by, 'agent');
  assert.equal(report.grants_authority, false);
  assert.equal(store.getJob('work-a').status, 'running');
  assert.equal(store.get(definition.id).status, 'running');
  assert.throws(
    () =>
      store.report(
        definition.id,
        store.get(definition.id).revision,
        { id: 'report-b', job_id: 'work-b', summary: 'Cannot report another job.' },
        actor,
        'bad-report',
      ),
    { code: 'SCOPE_DENIED' },
  );
  assert.equal(store.reports(definition.id, 'work-a').length, 1);
});

test('implicit Agent message/report revisions do not break durable replay after other team changes', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'worker');
  const actor: TeamActor = {
    type: 'agent',
    member_id: 'builder',
    job_id: 'worker',
    supervisor_term: 1,
  };
  const message = { id: 'message-once', text: 'A durable worker message.' };
  const firstMessage = store.postMessage(
    definition.id,
    store.get(definition.id).revision,
    message,
    actor,
    'message-key',
  );
  const reportInput = { id: 'report-once', job_id: 'worker', summary: 'My progress report.' };
  const firstReport = store.report(
    definition.id,
    store.get(definition.id).revision,
    reportInput,
    actor,
    'report-key',
  );
  store.postMessage(
    definition.id,
    store.get(definition.id).revision,
    { id: 'owner-intervened', text: 'Another revision changed.' },
    owner,
    'owner-intervened',
  );
  const currentRevision = store.get(definition.id).revision;
  assert.deepEqual(
    store.postMessage(definition.id, currentRevision, message, actor, 'message-key'),
    firstMessage,
  );
  assert.deepEqual(
    store.report(definition.id, currentRevision, reportInput, actor, 'report-key'),
    firstReport,
  );
  assert.equal(store.get(definition.id).revision, currentRevision);
  assert.equal(store.messages(definition.id).filter((m) => m.id === message.id).length, 1);
  assert.equal(store.reports(definition.id).filter((r) => r.id === reportInput.id).length, 1);
  assert.throws(
    () =>
      store.postMessage(
        definition.id,
        currentRevision,
        { ...message, text: 'Different intent.' },
        actor,
        'message-key',
      ),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
  assert.throws(
    () =>
      store.report(
        definition.id,
        currentRevision,
        { ...reportInput, summary: 'Changed report.' },
        actor,
        'report-key',
      ),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
  assert.throws(
    () =>
      store.postMessage(
        definition.id,
        1,
        { id: 'new-stale-message', text: 'First attempt is still CAS guarded.' },
        actor,
        'new-stale-key',
      ),
    { code: 'VERSION_CONFLICT' },
  );
  const ownerRevision = store.get(definition.id).revision;
  const ownerReportInput = {
    id: 'owner-filled-report',
    job_id: 'worker',
    summary: 'Owner supplied this note; not an Agent utterance.',
  };
  const ownerReport = store.report(
    definition.id,
    ownerRevision,
    ownerReportInput,
    owner,
    'owner-report-key',
  );
  assert.equal(ownerReport.submitted_by, 'owner');
  assert.equal(ownerReport.model_self_report, true);
  assert.equal(ownerReport.grants_authority, false);
  assert.throws(
    () =>
      store.report(
        definition.id,
        store.get(definition.id).revision,
        ownerReportInput,
        owner,
        'owner-report-key',
      ),
    { code: 'IDEMPOTENCY_CONFLICT' },
  );
});

test('supervisor change does not silence old workers but never preserves old control authority', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'old-worker');
  running(store, 'lead-round', { member_id: 'lead', kind: 'supervisor' });
  const worker: TeamActor = {
    type: 'agent',
    member_id: 'builder',
    job_id: 'old-worker',
    supervisor_term: 1,
  };
  store.setSupervisor(definition.id, store.get(definition.id).revision, 'tester');
  const report = store.report(
    definition.id,
    store.get(definition.id).revision,
    {
      id: 'after-election-report',
      job_id: 'old-worker',
      summary: 'My already assigned work continues.',
    },
    worker,
    'after-election-report',
  );
  assert.equal(report.supervisor_term, 1);
  const message = store.postMessage(
    definition.id,
    store.get(definition.id).revision,
    {
      id: 'after-election-message',
      text: 'Reporting to the newly appointed supervisor.',
      to_member_id: 'tester',
    },
    worker,
    'after-election-message',
  );
  assert.equal(message.supervisor_term, 1);
  assert.throws(
    () =>
      store.report(
        definition.id,
        store.get(definition.id).revision,
        {
          id: 'forged-term-report',
          job_id: 'old-worker',
          summary: 'Cannot rewrite my assigned term.',
        },
        { ...worker, supervisor_term: 2 },
        'forged-term-report',
      ),
    { code: 'STALE_SUPERVISOR_TERM' },
  );
  assert.throws(
    () =>
      store.enqueue(
        definition.id,
        store.get(definition.id).revision,
        jobInput('old-lead-delegation'),
        leadActor(),
        'old-control',
      ),
    { code: 'STALE_SUPERVISOR_TERM' },
  );
  store.finishJob('old-worker', 'succeeded');
  assert.equal(store.getJob('old-worker').status, 'succeeded');
});

test('supervisor may inspect unknown work without resolving its outcome or satisfying dependencies', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'unknown-context');
  store.finishJob('unknown-context', 'unknown');
  store.reconcileJob(
    'unknown-context',
    store.get(definition.id).revision,
    'Owner inspected external state and preserved the unknown outcome.',
    true,
  );
  store.resume(definition.id, store.get(definition.id).revision);
  assert.doesNotThrow(
    () =>
      store.enqueue(
        definition.id,
        store.get(definition.id).revision,
        jobInput('summary', {
          kind: 'supervisor',
          member_id: 'lead',
          observed_job_ids: ['unknown-context'],
        }),
        { type: 'scheduler', supervisor_term: 1 },
        'unknown-summary',
      ),
  );
  assert.equal(store.getJob('unknown-context').status, 'unknown');
  assert.equal(store.dependencySatisfied('unknown-context'), false);
});

test('messages derive sender identity and filter recipient visibility before cursor pagination', (t) => {
  const { store } = setup(t);
  start(store);
  const send = (message: unknown, key: string) =>
    store.postMessage(definition.id, store.get(definition.id).revision, message, owner, key);
  const secret = send(
    { id: 'private-tester', to_member_id: 'tester', text: 'PRIVATE-TESTER-ONLY' },
    'secret',
  );
  const broadcast = send({ id: 'broadcast', text: 'Visible to the whole team.' }, 'broadcast');
  assert.equal(secret.sequence + 1, broadcast.sequence);
  assert.deepEqual(
    store.messages(definition.id, 0, 1, 'builder').map((m) => m.id),
    ['broadcast'],
  );
  assert.deepEqual(
    store.messages(definition.id, 0, 1, 'tester').map((m) => m.id),
    ['private-tester'],
  );
  assert.deepEqual(
    store.messages(definition.id, secret.sequence, 1, 'tester').map((m) => m.id),
    ['broadcast'],
  );
  assert.equal(JSON.stringify(store.events(definition.id)).includes('PRIVATE-TESTER-ONLY'), false);
  running(store, 'message-worker');
  const actor: TeamActor = {
    type: 'agent',
    member_id: 'builder',
    job_id: 'message-worker',
    supervisor_term: 1,
  };
  const own = store.postMessage(
    definition.id,
    store.get(definition.id).revision,
    { id: 'worker-message', to_member_id: 'lead', text: 'Please review this result.' },
    actor,
    'worker-msg',
  );
  assert.equal(own.from_member_id, 'builder');
  assert.equal(own.job_id, 'message-worker');
  assert.ok(store.messages(definition.id, 0, 100, 'builder').some((m) => m.id === own.id));
  assert.equal(
    store.messages(definition.id, 0, 100, 'tester').some((m) => m.id === own.id),
    false,
  );
});

test('review request waits for real supervisor/work termination and only owner review accepts', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'lead-round', { kind: 'supervisor', member_id: 'lead' });
  running(store, 'work-a');
  assert.throws(()=>store.requestReview(definition.id,store.get(definition.id).revision,leadActor(),'premature-review'),{code:'TEAM_UNRESOLVED'});
  store.report(definition.id,store.get(definition.id).revision,{id:'work-a-report',job_id:'work-a',summary:'Work completed and verified',reported_status:'completed'},owner,'work-a-report');
  store.finishJob('work-a', 'succeeded', { exit_code: 0 });
  const requested = store.requestReview(
    definition.id,
    store.get(definition.id).revision,
    leadActor(),
    'ask-review',
  );
  assert.equal(requested.review_requested, true);
  assert.equal(requested.status, 'running');
  assert.throws(() => store.review(definition.id, requested.revision, true, 'Premature'), {
    code: 'INVALID_REQUEST',
  });
  store.finishJob('lead-round', 'succeeded', { model_reported_complete: true });
  const ready = store.get(definition.id);
  assert.equal(ready.status, 'review_required');
  assert.throws(() => store.review(definition.id, ready.revision - 1, true, 'Stale'), {
    code: 'VERSION_CONFLICT',
  });
  const returned = store.review(definition.id, ready.revision, false, 'Need a second check.');
  assert.equal(returned.status, 'changes_requested');
  store.resume(definition.id, returned.revision);
  running(store, 'lead-round-2', { kind: 'supervisor', member_id: 'lead' });
  store.requestReview(
    definition.id,
    store.get(definition.id).revision,
    leadActor('lead-round-2'),
    'ask-review-2',
  );
  store.finishJob('lead-round-2', 'succeeded');
  const accepted = store.review(
    definition.id,
    store.get(definition.id).revision,
    true,
    'Owner independently accepted.',
  );
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.latest_review?.note, 'Owner independently accepted.');
  assert.deepEqual(
    store.reviews(definition.id).map((review) => review.accepted),
    [true, false],
  );
  assert.equal(store.get(definition.id).latest_review?.reviewed_revision, accepted.revision - 1);
  assert.throws(() => enqueue(store, 'late-work'), { code: 'TEAM_CLOSED' });
});

test('pause blocks new dispatch but does not invent completion of active jobs', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'active');
  enqueue(store, 'queued', { member_id: 'tester' });
  const paused = store.pause(definition.id, store.get(definition.id).revision);
  assert.equal(paused.status, 'paused');
  assert.equal(store.getJob('active').status, 'running');
  assert.equal(store.claim(definition.id, 'queued'), null);
  store.finishJob('active', 'succeeded');
  const resumed = store.resume(definition.id, store.get(definition.id).revision);
  assert.equal(resumed.status, 'running');
  assert.ok(store.claim(definition.id, 'queued'));
});

test('cancel marks queued jobs terminal but active outcomes require runtime confirmation', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'active');
  enqueue(store, 'queued', { member_id: 'tester' });
  const cancelled = store.cancel(definition.id, store.get(definition.id).revision);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(store.getJob('queued').status, 'cancelled');
  assert.equal(store.getJob('active').status, 'running');
  assert.equal(store.getJob('active').cancel_requested, true);
  assert.equal(store.claim(definition.id, 'queued'), null);
  store.finishJob('active', 'unknown', { cancellation_confirmation_missing: true });
  assert.equal(store.get(definition.id).status, 'cancelled');
  assert.equal(store.getJob('active').status, 'unknown');
});

test('supervisor cancellation is scoped and records reason without falsifying active job termination', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'lead-round', { kind: 'supervisor', member_id: 'lead' });
  running(store, 'active-work');
  const actor = leadActor();
  const revision = store.get(definition.id).revision;
  const cancelled = store.cancelJob(
    definition.id,
    revision,
    'active-work',
    actor,
    'cancel-active',
    'The owner-requested subtask changed.',
  );
  assert.equal(cancelled.status, 'running');
  assert.equal(cancelled.cancel_requested, true);
  assert.deepEqual(
    store.cancelJob(
      definition.id,
      revision,
      'active-work',
      actor,
      'cancel-active',
      'The owner-requested subtask changed.',
    ),
    cancelled,
  );
  assert.ok(
    store
      .events(definition.id)
      .some(
        (event) =>
          event.kind === 'job.cancellation_requested' &&
          (event.payload as any).reason.includes('owner-requested'),
      ),
  );
  store.finishJob('active-work', 'cancelled');
});

test('unknown jobs need owner reconciliation before resume and remain unsatisfied dependencies', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'unknown-work');
  enqueue(store, 'dependent', { member_id: 'tester', depends_on: ['unknown-work'] });
  enqueue(store, 'independent', { member_id: 'lead' });
  store.finishJob('unknown-work', 'unknown', { transport_lost: true });
  const attention = store.get(definition.id);
  assert.equal(attention.status, 'needs_attention');
  assert.throws(() => store.resume(definition.id, attention.revision), { code: 'TEAM_UNRESOLVED' });
  assert.throws(
    () =>
      store.reconcileJob(
        'unknown-work',
        attention.revision,
        '已核对服务外部副作用并保留未知结果。',
      ),
    /./,
  );
  const reconciled = store.reconcileJob('unknown-work', attention.revision, '已核对', true);
  assert.equal(reconciled.status, 'unknown');
  assert.equal(reconciled.owner_reviewed, true);
  assert.equal(reconciled.owner_review_note, '已核对');
  store.resume(definition.id, store.get(definition.id).revision);
  assert.equal(store.claim(definition.id, 'dependent'), null);
  assert.ok(store.claim(definition.id, 'independent'));
  assert.throws(() => store.finishJob('unknown-work', 'succeeded'), { code: 'VERSION_CONFLICT' });
});

test('recovery fences running teams, marks inflight unknown and never replays queued jobs', (t) => {
  const { db, store } = setup(t);
  start(store);
  running(store, 'was-running');
  enqueue(store, 'was-queued', { member_id: 'tester' });
  const reopened = new TeamStore(db);
  assert.equal(reopened.get(definition.id).status, 'needs_attention');
  assert.equal(reopened.getJob('was-running').status, 'unknown');
  assert.equal(reopened.getJob('was-running').session_id, 'session-was-running');
  assert.equal(reopened.getJob('was-queued').status, 'queued');
  assert.equal(reopened.claim(definition.id, 'was-queued'), null);
  assert.throws(() => reopened.resume(definition.id, reopened.get(definition.id).revision), {
    code: 'TEAM_UNRESOLVED',
  });
  assert.ok(reopened.events(definition.id).some((event) => event.kind === 'team.recovered'));
});

test('unknown work never becomes reviewable even after owner acknowledges its external risk', (t) => {
  const { store } = setup(t);
  start(store);
  running(store, 'unknown-work');
  store.finishJob('unknown-work', 'unknown');
  const reconciled = store.reconcileJob('unknown-work', store.get(definition.id).revision, undefined, true);
  assert.equal(reconciled.owner_review_note, '');
  store.resume(definition.id, store.get(definition.id).revision);
  running(store, 'lead-round', { kind: 'supervisor', member_id: 'lead' });
  assert.throws(()=>store.requestReview(
    definition.id,
    store.get(definition.id).revision,
    leadActor(),
    'review-with-unknown',
  ),{code:'TEAM_UNRESOLVED'});
  store.finishJob('lead-round', 'succeeded');
  assert.equal(store.get(definition.id).status, 'running');
  assert.throws(
    () =>
      store.review(
        definition.id,
        store.get(definition.id).revision,
        true,
        'Cannot silently accept unknown.',
      ),
    { code: 'INVALID_REQUEST' },
  );
  assert.equal(
    store.cancelJob(
      definition.id,
      store.get(definition.id).revision,
      'unknown-work',
      owner,
      'cancel-unknown',
    ).status,
    'unknown',
  );
});

test('events and intent receipts roll back with failed state updates and preserve stable cursors', (t) => {
  const { db, store } = setup(t);
  start(store);
  const before = store.get(definition.id);
  db.exec(
    "CREATE TRIGGER reject_team_event BEFORE INSERT ON team_events WHEN NEW.kind='job.queued' BEGIN SELECT RAISE(ABORT,'event rejected'); END;",
  );
  assert.throws(() => enqueue(store, 'rolled-back'));
  assert.equal(store.jobs(definition.id).length, 0);
  assert.equal(store.get(definition.id).revision, before.revision);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM team_intents').get()!.n, 0);
  db.exec('DROP TRIGGER reject_team_event');
  enqueue(store, 'rolled-back');
  const first = store.events(definition.id, 0, 1);
  const rest = store.events(definition.id, first[0].sequence, 200);
  assert.ok(rest.every((event) => event.sequence > first[0].sequence));
  assert.equal(
    new Set([...first, ...rest].map((event) => event.sequence)).size,
    first.length + rest.length,
  );
});

test('real SQLite reopen preserves team/profile/job/message history and does not auto-start drafts', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-teams-store-'));
  const filename = path.join(directory, 'teams.sqlite');
  let db = new DatabaseSync(filename);
  t.after(async () => {
    db.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  let store = new TeamStore(db);
  store.create(definition, { builder: { runtime_hash: 'frozen-test-profile' } });
  store.postMessage(
    definition.id,
    1,
    { id: 'owner-note', text: 'Plan first; do not launch yet.' },
    owner,
    'owner-note-key',
  );
  enqueue(store, 'draft-planned');
  db.close();
  db = new DatabaseSync(filename);
  store = new TeamStore(db);
  assert.equal(store.get(definition.id).status, 'draft');
  assert.equal(store.getJob('draft-planned').status, 'queued');
  assert.equal(store.messages(definition.id)[0].text, 'Plan first; do not launch yet.');
  assert.equal(
    (store.get(definition.id).profile_snapshots.builder as any).runtime_hash,
    'frozen-test-profile',
  );
  assert.equal(store.history(definition.id).length, 3);
});
