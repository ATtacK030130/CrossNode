import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { TeamStore } from '../packages/teams/src/store.ts';
import { teamDefinitionSchema } from '../packages/teams/src/contracts.ts';
import type { JobRecord, TeamDefinition, TeamRecord } from '../packages/teams/src/contracts.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { narrowTeamScope, TeamScheduler } from '../packages/coordinator/src/team-scheduler.ts';
import type {
  TeamLaunchContext,
  TeamSchedulerPorts,
  TeamSessionObservation,
} from '../packages/coordinator/src/team-scheduler.ts';

const live = new Set(['accepted', 'preparing', 'running', 'cancelling']);

function definition(id = 'team-a', options: Partial<TeamDefinition> = {}): TeamDefinition {
  return teamDefinitionSchema.parse({
    id,
    task_id: 'task-' + id,
    project_id: 'project-a',
    name: 'Synthetic team',
    goal: 'Exercise the durable scheduler without model calls.',
    supervisor_member_id: 'lead',
    members: ['lead', 'worker-a', 'worker-b', 'worker-c', 'worker-d'].map((member) => ({
      id: member,
      agent_profile_id: id + '-' + member,
      expected_profile_revision: 1,
      role: 'builder',
      scope: {
        modes: ['read', 'edit', 'execute'],
        command_profiles: ['check'],
        browser_ids: ['browser'],
        artifact_ids: ['artifact'],
        visual_origins: ['https://example.com'],
      },
    })),
    limits: { max_concurrent: 4, max_jobs: 40, max_supervisor_rounds: 8 },
    ...options,
  });
}

function portsFor(store: TeamStore) {
  const sessions = new Map<string, TeamSessionObservation>();
  const launched: Array<{
    job_id: string;
    session_id: string;
    team_id: string;
    profile_id: string;
    scope: ReturnType<typeof narrowTeamScope>;
  }> = [];
  const cancelled: string[] = [];
  const state = { external_sessions: 0, project_open: true, fenced: false, write_busy: false };
  const ports: TeamSchedulerPorts = {
    availableSlots: () =>
      4 -
      state.external_sessions -
      [...sessions.values()].filter((session) => live.has(session.status)).length,
    projectState: () => ({
      open: state.project_open,
      fenced: state.fenced,
      write_busy: state.write_busy,
    }),
    profileBusy: (profileId) =>
      launched.some(
        (entry) =>
          entry.profile_id === profileId && live.has(sessions.get(entry.session_id)?.status ?? ''),
      ),
    validate: () => {},
    launch: async (context) => {
      const persisted = store.getJob(context.job.id);
      assert.equal(persisted.status, 'starting');
      assert.equal(
        persisted.session_id,
        context.session_id,
        'session identity must precede submission',
      );
      if (context.signal.aborted)
        return {
          kind: 'rejected',
          error: { code: 'CANCELLED', message: 'Synthetic launch was not submitted.' },
          model_started: false,
        };
      assert.equal(
        sessions.has(context.session_id),
        false,
        'a synthetic model request must never be replayed',
      );
      sessions.set(context.session_id, {
        status: 'running',
        result: { synthetic: true, model_called: false },
      });
      launched.push({
        job_id: context.job.id,
        session_id: context.session_id,
        team_id: context.team.definition.id,
        profile_id: context.member.agent_profile_id,
        scope: narrowTeamScope(context.member, context.job),
      });
      return {
        kind: 'started',
        session_id: context.session_id,
        grant_id: 'grant-' + context.job.id,
      };
    },
    session: (sessionId) => sessions.get(sessionId) ?? null,
    cancel: async (sessionId) => {
      const session = sessions.get(sessionId);
      if (!session)
        throw new CrossnodeError('STATE_UNKNOWN', 'No synthetic session receipt exists.');
      cancelled.push(sessionId);
      if (live.has(session.status)) session.status = 'cancelled';
    },
  };
  return { ports, sessions, launched, cancelled, state };
}

function setup(t: TestContext, options: Partial<TeamDefinition> = {}) {
  const db = new DatabaseSync(':memory:');
  const store = new TeamStore(db);
  store.create(definition('team-a', options));
  const simulated = portsFor(store);
  const scheduler = new TeamScheduler(store, simulated.ports);
  t.after(async () => {
    await scheduler.close();
    db.close();
  });
  const current = (teamId = 'team-a') => store.get(teamId);
  const enqueue = (
    jobId: string,
    memberId: string,
    access: 'read' | 'write' = 'read',
    dependencies: string[] = [],
    teamId = 'team-a',
  ) =>
    store.enqueue(
      teamId,
      current(teamId).revision,
      {
        id: jobId,
        member_id: memberId,
        title: jobId,
        prompt: 'Synthetic task only',
        access,
        kind: 'work',
        depends_on: dependencies,
        observed_job_ids: [],
      },
      { type: 'owner' },
      'intent-' + jobId,
    );
  const complete = (job: JobRecord | string, status = 'succeeded') => {
    const value = typeof job === 'string' ? store.getJob(job) : job;
    assert.ok(value.session_id);
    simulated.sessions.get(value.session_id)!.status = status;
  };
  const plan = async (teamId = 'team-a') => {
    store.start(teamId, current(teamId).revision);
    await scheduler.tick();
    const supervisor = store.jobs(teamId).find((job) => job.kind === 'supervisor')!;
    assert.equal(supervisor.status, 'running');
    complete(supervisor);
    await scheduler.tick();
    return store.getJob(supervisor.id);
  };
  return { db, store, scheduler, current, enqueue, complete, plan, ...simulated };
}

test('Team scheduling gives another project a turn before a second team in the same project', async (t) => {
  const f = setup(t);
  f.store.create(definition('team-a2'));
  f.store.create(definition('team-b', { project_id: 'project-b' }));
  for (const id of ['team-a', 'team-a2', 'team-b']) f.store.start(id, f.current(id).revision);
  await f.scheduler.tick();
  assert.deepEqual(
    f.launched.map((l) => l.team_id),
    ['team-a', 'team-b', 'team-a2'],
  );
});

test('Selecting members does not launch models; start queues one supervisor within the owner-authorized scope', async (t) => {
  const f = setup(t);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0);
  assert.equal(f.store.jobs('team-a').length, 0);
  f.store.start('team-a', f.current().revision);
  await Promise.all([f.scheduler.tick(), f.scheduler.tick(), f.scheduler.tick()]);
  assert.equal(f.launched.length, 1);
  assert.deepEqual(f.launched[0].scope.modes, ['read', 'edit', 'execute']);
  assert.deepEqual(f.launched[0].scope.command_profiles, ['check']);
  assert.equal(f.store.jobs('team-a')[0].kind, 'supervisor');
  const member = f.current().definition.members[0];
  const scope = narrowTeamScope(member, { kind: 'work', access: 'write' });
  scope.command_profiles.push('not-owner-granted');
  assert.deepEqual(member.scope.command_profiles, ['check']);
  assert.deepEqual(narrowTeamScope(member, { kind: 'supervisor', access: 'write' }).modes, member.scope.modes);
  assert.throws(
    () =>
      narrowTeamScope(
        { ...member, scope: { ...member.scope, modes: ['read'] } },
        { kind: 'work', access: 'write' },
      ),
    { code: 'SCOPE_DENIED' },
  );
});

test('Independent writer sessions run concurrently while explicit dependencies still wait for reported completion', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('write-first', 'worker-a', 'write');
  f.enqueue('write-second', 'worker-b', 'write');
  f.enqueue('parallel-read', 'worker-c');
  f.enqueue('dependent-read', 'worker-d', 'read', ['write-first']);
  await f.scheduler.tick();
  assert.equal(f.store.getJob('write-first').status, 'running');
  assert.equal(f.store.getJob('parallel-read').status, 'running');
  assert.equal(f.store.getJob('write-second').status, 'running');
  assert.equal(f.store.getJob('dependent-read').status, 'queued');
  f.store.report(
    'team-a',
    f.current().revision,
    {
      id: 'write-first-report',
      job_id: 'write-first',
      reported_status: 'completed',
      summary: 'The assigned write is complete.',
    },
    { type: 'agent', member_id: 'worker-a', job_id: 'write-first', supervisor_term: 1 },
    'write-first-report',
  );
  f.complete('write-first');
  await f.scheduler.tick();
  assert.equal(f.store.getJob('write-second').status, 'running');
  assert.equal(f.store.getJob('dependent-read').status, 'running');
  assert.equal(f.store.getJob('parallel-read').status, 'running');
});

test('Global session capacity includes unrelated sessions and preserves queued work', async (t) => {
  const f = setup(t);
  f.state.external_sessions = 4;
  f.store.start('team-a', f.current().revision);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 0);
  assert.equal(f.store.jobs('team-a')[0].status, 'queued');
  f.state.external_sessions = 3;
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
});

test('Dispatch uses updated owner authorization instead of the frozen team definition', async t => {
  const readOnly = definition();
  readOnly.members = readOnly.members.map(member => ({...member, scope: {...member.scope, modes: ['read'], command_profiles: []}}));
  const f = setup(t, {members: readOnly.members});
  await f.plan();
  f.store.resolveMemberScope = (_team, member) => ({...member.scope, modes: ['read', 'edit', 'execute'], command_profiles: ['check']});
  f.enqueue('authorized-after-upgrade', 'worker-a', 'write');
  await f.scheduler.tick();
  assert.equal(f.store.getJob('authorized-after-upgrade').status, 'running');
  assert.deepEqual(f.launched.find(entry => entry.job_id === 'authorized-after-upgrade')!.scope.modes, ['read', 'edit', 'execute']);
  assert.deepEqual(f.current().definition.members[1].scope.modes, ['read']);
});

test('Unset budgets follow available capacity beyond four sessions while one member still runs one job', async t => {
  const f = setup(t, {limits: {max_concurrent: null, max_jobs: null, max_supervisor_rounds: null}});
  f.ports.availableSlots = () => 8 - [...f.sessions.values()].filter(session => live.has(session.status)).length;
  await f.plan();
  for (const member of ['lead', 'worker-a', 'worker-b', 'worker-c', 'worker-d']) f.enqueue('work-' + member, member, 'write');
  f.enqueue('next-worker-a', 'worker-a', 'write');
  await f.scheduler.tick();
  await f.scheduler.tick();
  assert.equal(f.store.jobs('team-a').filter(job => job.status === 'running').length, 5);
  assert.equal(f.store.getJob('next-worker-a').status, 'queued');
  assert.equal(f.current().attention_reason, null);
});

test('An automatically scheduled supervisor runs within its authorized scope regardless of legacy fenced flag', async t => {
  const f = setup(t);
  f.state.fenced = true;
  f.store.start('team-a', f.current().revision);
  await f.scheduler.tick();
  const supervisor = f.store.jobs('team-a')[0];
  assert.equal(supervisor.status, 'running');
  assert.equal(supervisor.access, 'write');
  assert.deepEqual(f.launched[0].scope.modes, ['read', 'edit', 'execute']);
});

test('Large terminal history is summarized across bounded prompts without losing unseen jobs', async t => {
  const f = setup(t, {limits: {max_concurrent: null, max_jobs: null, max_supervisor_rounds: null}});
  await f.plan();
  // Seed a durable historical workload directly: this test exercises summary
  // pagination, not hundreds of redundant model launches or assignment intents.
  const insert = f.db.prepare("INSERT INTO team_jobs (id,team_id,member_id,kind,access,input_json,status,cancel_requested,created_by_supervisor_term,owner_reviewed,created_at,updated_at) VALUES(?,'team-a','worker-a','work','read',?,'succeeded',0,1,0,?,?)");
  const ids = Array.from({length: 600}, (_, index) => 'history-' + String(index).padStart(4, '0') + '-' + 'x'.repeat(85));
  const now = new Date().toISOString();
  f.db.exec('BEGIN');
  for (const id of ids) insert.run(id, JSON.stringify({id,member_id:'worker-a',kind:'work',access:'read',title:'Historical job',prompt:'Synthetic history',depends_on:[],observed_job_ids:[]}), now, now);
  f.db.exec('COMMIT');
  await f.scheduler.tick();
  const first = f.store.jobs('team-a').filter(job => job.kind === 'supervisor').at(-1)!;
  assert.ok(first.prompt.length <= 100000);
  assert.ok(first.observed_job_ids.length > 200);
  assert.ok(first.observed_job_ids.length < ids.length);
  for (const id of first.observed_job_ids) assert.ok(first.prompt.includes(id));
  f.complete(first);
  await f.scheduler.tick();
  const second = f.store.jobs('team-a').filter(job => job.kind === 'supervisor').at(-1)!;
  assert.ok(second.prompt.length <= 100000);
  assert.deepEqual([...first.observed_job_ids, ...second.observed_job_ids], ids);
  for (const id of second.observed_job_ids) assert.ok(second.prompt.includes(id));
  f.complete(second);
  await f.scheduler.tick();
  assert.equal(f.current().usage.supervisor_rounds, 3);
});

test('The same Agent profile is not run simultaneously by two teams', async (t) => {
  const f = setup(t);
  const second = definition('team-b');
  second.members[0].agent_profile_id = f.current().definition.members[0].agent_profile_id;
  f.store.create(second);
  f.store.start('team-a', f.current().revision);
  f.store.start('team-b', f.current('team-b').revision);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 1);
  const firstJob = f.store.getJob(f.launched[0].job_id);
  f.complete(firstJob);
  await f.scheduler.tick();
  assert.equal(f.launched.length, 2);
  assert.notEqual(f.launched[0].team_id, f.launched[1].team_id);
});

test('Pause stops dispatch and explicit interruption cancels only that team without replaying jobs', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('paused-job', 'worker-a');
  f.store.pause('team-a', f.current().revision);
  await f.scheduler.tick();
  assert.equal(f.store.getJob('paused-job').status, 'queued');
  f.store.resume('team-a', f.current().revision);
  await f.scheduler.tick();
  assert.equal(f.store.getJob('paused-job').status, 'running');
  f.store.pause('team-a', f.current().revision);
  await f.scheduler.cancelTeam('team-a');
  assert.equal(f.current().status, 'paused');
  assert.equal(f.store.getJob('paused-job').status, 'cancelled');
  const count = f.launched.length;
  await f.scheduler.tick();
  assert.equal(f.launched.length, count);
});

test('A confirmed no-submission deferral retains the same persisted session identity', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('deferred-job', 'worker-a');
  const original = f.ports.launch;
  let deferredId = '';
  f.ports.launch = async (context) => {
    deferredId = context.session_id;
    return { kind: 'deferred', reason: 'Synthetic global slot race; no model was submitted.' };
  };
  await f.scheduler.tick();
  assert.equal(f.store.getJob('deferred-job').status, 'queued');
  assert.equal(f.store.getJob('deferred-job').session_id, deferredId);
  f.ports.launch = original;
  await f.scheduler.tick();
  assert.equal(f.store.getJob('deferred-job').session_id, deferredId);
  assert.equal(f.store.getJob('deferred-job').status, 'running');
});

test('An unconfirmed launch becomes unknown and is never automatically replayed', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('unknown-job', 'worker-a');
  let calls = 0;
  const originalLaunch = f.ports.launch;
  f.ports.launch = async (context) => {
    if (context.job.id !== 'unknown-job') return originalLaunch(context);
    calls++;
    f.sessions.set(context.session_id, { status: 'running' });
    throw new CrossnodeError('TRANSPORT_UNKNOWN', 'Synthetic receipt was lost.');
  };
  await f.scheduler.tick();
  assert.equal(calls, 1);
  assert.equal(f.store.getJob('unknown-job').status, 'unknown');
  assert.equal(f.current().status, 'needs_attention');
  await f.scheduler.tick();
  await f.scheduler.tick();
  assert.equal(calls, 1);
  assert.throws(() => f.store.resume('team-a', f.current().revision), { code: 'TEAM_UNRESOLVED' });
  f.store.reconcileJob(
    'unknown-job',
    f.current().revision,
    'Reviewed synthetic uncertainty; preserve unknown history.',
    true,
  );
  f.store.resume('team-a', f.current().revision);
  await f.scheduler.tick();
  assert.equal(calls, 1);
  assert.equal(f.store.getJob('unknown-job').status, 'unknown');
  assert.equal(f.store.jobs('team-a').filter(job => job.kind === 'supervisor').length, 2,
    'After owner reconciliation a fresh coordination round may inspect the unknown history without replaying the job');
});

test('A known configuration rejection pauses dispatch without claiming a model ran', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('rejected-job', 'worker-a');
  f.ports.launch = async () => ({
    kind: 'rejected',
    error: { code: 'AGENT_PROFILE_CHANGED', message: 'Synthetic configuration changed.' },
    model_started: false,
  });
  await f.scheduler.tick();
  const job = f.store.getJob('rejected-job');
  assert.equal(job.status, 'failed');
  assert.equal((job.result as { model_started: boolean }).model_started, false);
  assert.equal(f.current().status, 'needs_attention');
});

test('A supervisor reacts to new results without waiting for slower workers and coalesces events during its active round', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('batch-a', 'worker-a');
  f.enqueue('batch-b', 'worker-b');
  await f.scheduler.tick();
  f.complete('batch-a');
  await f.scheduler.tick();
  assert.equal(f.current().usage.supervisor_rounds, 2);
  assert.equal(f.store.getJob('batch-b').status, 'running');
  f.complete('batch-b');
  await f.scheduler.tick();
  assert.equal(f.current().usage.supervisor_rounds, 2);
  const review = f.store
    .jobs('team-a')
    .filter((job) => job.kind === 'supervisor')
    .at(-1)!;
  assert.deepEqual(review.observed_job_ids, ['batch-a']);
  f.complete(review);
  await f.scheduler.tick();
  const nextReview = f.store.jobs('team-a').filter(job => job.kind === 'supervisor').at(-1)!;
  assert.deepEqual(nextReview.observed_job_ids, ['batch-b']);
  f.complete(nextReview);
  for (let i = 0; i < 5; i++) await f.scheduler.tick();
  assert.equal(f.current().usage.supervisor_rounds, 3);
  assert.equal(f.current().status, 'running', 'model completion is not owner acceptance');
});

test('A failed dependency is not retried, but a bounded supervisor review can examine the blocked batch', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('failed-input', 'worker-a');
  f.enqueue('blocked-output', 'worker-b', 'read', ['failed-input']);
  await f.scheduler.tick();
  f.complete('failed-input', 'failed');
  await f.scheduler.tick();
  assert.equal(f.store.getJob('blocked-output').status, 'queued');
  assert.equal(f.current().usage.supervisor_rounds, 2);
  assert.equal(f.launched.filter((entry) => entry.job_id === 'failed-input').length, 1);
});

for (const condition of ['unreported', 'blocked', 'approval'] as const)
  test(`A successful CLI with ${condition} work cannot release dependencies; approval waits without another model round`, async (t) => {
    const f = setup(t);
    await f.plan();
    f.enqueue('input', 'worker-a');
    f.enqueue('dependent', 'worker-b', 'read', ['input']);
    await f.scheduler.tick();
    if (condition !== 'unreported')
      f.store.report(
        'team-a',
        f.current().revision,
        {
          id: 'input-report',
          job_id: 'input',
          summary: 'Synthetic result',
          reported_status: condition === 'blocked' ? 'blocked' : 'completed',
        },
        { type: 'agent', member_id: 'worker-a', job_id: 'input', supervisor_term: 1 },
        'input-report',
      );
    if (condition === 'approval')
      f.store.executionBlocker = (job) => (job.id === 'input' ? 'AWAITING_APPROVAL' : null);
    f.complete('input');
    await f.scheduler.tick();
    assert.equal(f.store.getJob('input').status, 'succeeded');
    assert.equal(f.store.getJob('dependent').status, 'queued');
    assert.equal(f.current().usage.supervisor_rounds, condition === 'approval' ? 1 : 2);
    assert.equal(
      f.store.claim('team-a', 'dependent'),
      null,
      'direct claims share dependency enforcement',
    );
  });

test('Coordination budgets stop automatic review rounds without an infinite model loop', async (t) => {
  const f = setup(t, { limits: { max_concurrent: 4, max_jobs: 40, max_supervisor_rounds: 1 } });
  await f.plan();
  f.enqueue('budget-work', 'worker-a');
  await f.scheduler.tick();
  f.complete('budget-work');
  await f.scheduler.tick();
  assert.equal(f.current().status, 'needs_attention');
  assert.equal(f.current().attention_reason, 'TEAM_COORDINATION_BUDGET_EXHAUSTED');
  assert.equal(f.current().usage.supervisor_rounds, 1);
});

test('Supervisor replacement cancels old coordination, while an existing worker finishes before becoming lead', async (t) => {
  const f = setup(t);
  f.store.start('team-a', f.current().revision);
  await f.scheduler.tick();
  const previous = f.store.jobs('team-a')[0];
  f.enqueue('existing-work', 'worker-a');
  await f.scheduler.tick();
  f.store.setSupervisor('team-a', f.current().revision, 'worker-a');
  await f.scheduler.interruptSupersededSupervisor('team-a');
  await f.scheduler.tick();
  assert.equal(f.store.getJob(previous.id).status, 'cancelled');
  assert.equal(f.store.getJob('existing-work').status, 'running');
  const replacement = f.store
    .jobs('team-a')
    .find((job) => job.kind === 'supervisor' && job.created_by_supervisor_term === 2)!;
  assert.equal(replacement.status, 'queued');
  f.complete('existing-work');
  await f.scheduler.tick();
  assert.equal(f.store.getJob(replacement.id).status, 'running');
});

test('Pausing while a side-effect-free validation is pending prevents model submission', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('validation-race', 'worker-a');
  let release!: () => void;
  let entered!: () => void;
  const entry = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.ports.validate = async () => {
    entered();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  const pending = f.scheduler.tick();
  await entry;
  f.store.pause('team-a', f.current().revision);
  release();
  await pending;
  assert.equal(f.store.getJob('validation-race').status, 'queued');
  assert.equal(f.launched.filter((entry) => entry.job_id === 'validation-race').length, 0);
});

test('Shutdown cancels a late accepted launch and leaves durable work requiring owner attention', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('late-launch', 'worker-a');
  let release!: () => void;
  let entered!: () => void;
  const entry = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.ports.launch = async (context) => {
    entered();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    // Simulate a launch crossing the cancellation boundary despite an abort signal.
    f.sessions.set(context.session_id, { status: 'running' });
    return { kind: 'started', session_id: context.session_id, grant_id: 'late-grant' };
  };
  const pending = f.scheduler.tick();
  await entry;
  const closing = f.scheduler.close();
  release();
  await Promise.all([pending, closing]);
  const job = f.store.getJob('late-launch');
  assert.equal(job.status, 'cancelled');
  assert.equal(f.sessions.get(job.session_id!)!.status, 'cancelled');
  assert.equal(f.current().status, 'needs_attention');
  await f.scheduler.tick();
  assert.equal(f.store.getJob('late-launch').status, 'cancelled');
});

test('A closed project blocks all dispatch', async (t) => {
  const f = setup(t);
  await f.plan();
  f.enqueue('fenced-work', 'worker-a', 'write');
  f.enqueue('diagnosis', 'worker-b', 'read');
  f.state.project_open = false;
  await f.scheduler.tick();
  assert.equal(f.current().attention_reason, 'PROJECT_CLOSED');
  assert.equal(f.store.getJob('fenced-work').status, 'queued');
  assert.equal(f.store.getJob('diagnosis').status, 'queued');
  assert.equal(f.launched.filter((entry) => entry.job_id === 'fenced-work').length, 0);
});

test('Reopening the durable queue records interrupted sessions as unknown and does not replay them', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-team-scheduler-'));
  const database = path.join(directory, 'teams.sqlite');
  const firstDb = new DatabaseSync(database);
  const first = new TeamStore(firstDb);
  first.create(definition());
  first.start('team-a', first.get('team-a').revision);
  const simulated = portsFor(first);
  const beforeCrash = new TeamScheduler(first, simulated.ports);
  await beforeCrash.tick();
  const previous = first.jobs('team-a')[0];
  assert.equal(previous.status, 'running');
  // No timer was started. Closing only SQLite simulates loss of the prior coordinator.
  firstDb.close();
  const db = new DatabaseSync(database);
  const store = new TeamStore(db);
  const restartedPorts = portsFor(store);
  const scheduler = new TeamScheduler(store, restartedPorts.ports);
  t.after(async () => {
    await scheduler.close();
    db.close();
    const actual = await fs.realpath(directory);
    assert.equal(actual, path.resolve(directory));
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-team-scheduler-'));
    await fs.rm(actual, { recursive: true });
  });
  await scheduler.tick();
  assert.equal(store.getJob(previous.id).status, 'unknown');
  assert.equal(store.get('team-a').status, 'needs_attention');
  assert.equal(restartedPorts.launched.length, 0);
});

test('Owner interruption creates a fresh response and coordination round within current authorization', async (t) => {
  const f = setup(t);
  f.store.start('team-a', f.current().revision);
  await f.scheduler.tick();
  const original = f.store.jobs('team-a').find((j) => j.kind === 'supervisor')!;
  const entry = f.store.interject(
    'team-a',
    f.current().revision,
    {
      id: 'interrupt-supervisor',
      member_id: 'lead',
      job_id: original.id,
      mode: 'interrupt',
      text: 'Stop and explain before continuing',
    },
    { type: 'owner' },
    'interrupt-supervisor',
  );
  await f.scheduler.interruptJob('team-a', original.id);
  await f.scheduler.tick();
  assert.equal(f.store.getJob(original.id).status, 'cancelled');
  assert.equal(f.store.getInterjection(entry.id).stop_status, 'stopped');
  const delivery = f.store.getJob(entry.delivery_job_id!);
  assert.equal(delivery.status, 'running');
  assert.equal(delivery.kind, 'work');
  assert.equal(delivery.access, 'write');
  const actor = {
    type: 'agent',
    member_id: 'lead',
    job_id: delivery.id,
    supervisor_term: f.current().supervisor_term,
  } as const;
  assert.throws(
    () =>
      f.store.enqueue(
        'team-a',
        f.current().revision,
        {
          id: 'forbidden-delegation',
          member_id: 'worker-a',
          title: 'No delegation',
          prompt: 'No',
          kind: 'work',
          access: 'read',
        },
        actor,
        'forbidden',
      ),
    { code: 'SCOPE_DENIED' },
  );
  f.store.confirmInterjection(
    'team-a',
    f.current().revision,
    { interjection_id: entry.id, status: 'confirmed' },
    actor,
    'confirm',
  );
  f.store.report(
    'team-a',
    f.current().revision,
    {
      id: 'interruption-report',
      job_id: delivery.id,
      reported_status:'completed',
      interjection_id: entry.id,
      summary: 'No interrupted operation was resumed',
    },
    actor,
    'report',
  );
  f.complete(delivery);
  await f.scheduler.tick();
  assert.equal(f.current().status, 'running');
  const rounds = f.store.jobs('team-a').filter((j) => j.kind === 'supervisor');
  assert.equal(rounds.length, 2);
  const replacement = rounds.at(-1)!;
  assert.equal(replacement.status, 'running');
  assert.equal(replacement.access, 'write');
  assert.notEqual(replacement.session_id, original.session_id);
  assert.ok(replacement.observed_job_ids.includes(delivery.id));
  await f.scheduler.tick();
  assert.equal(f.store.jobs('team-a').filter((j) => j.kind === 'supervisor').length, 2);
  const lead = {
    type: 'agent',
    member_id: 'lead',
    job_id: replacement.id,
    supervisor_term: f.current().supervisor_term,
  } as const;
  f.store.acknowledgeInterjection(
    'team-a',
    f.current().revision,
    { interjection_id: entry.id, phase: 'report' },
    lead,
    'acknowledge-report',
  );
  f.store.requestReview('team-a', f.current().revision, lead, 'request-review');
  f.complete(replacement);
  await f.scheduler.tick();
  assert.equal(f.current().status, 'review_required');
  assert.ok(f.store.getInterjection(entry.id).supervisor_acknowledged_at);
});

for (const mode of [
  'ordinary-cancel',
  'append-cancel',
  'failed-interrupt',
  'unknown-interrupt',
] as const)
  test('Supervisor recovery preserves the stop barrier for ' + mode, async (t) => {
    const f = setup(t);
    f.store.start('team-a', f.current().revision);
    await f.scheduler.tick();
    const original = f.store.jobs('team-a')[0];
    let deliveryId: string | null = null;
    if (mode !== 'ordinary-cancel') {
      const entry = f.store.interject(
        'team-a',
        f.current().revision,
        {
          id: 'notice',
          member_id: 'lead',
          job_id: original.id,
          mode: mode === 'append-cancel' ? 'append' : 'interrupt',
          text: 'Owner note',
        },
        { type: 'owner' },
        'notice',
      );
      deliveryId = entry.delivery_job_id;
    }
    if (mode === 'ordinary-cancel' || mode === 'append-cancel') {
      f.store.cancelJob(
        'team-a',
        f.current().revision,
        original.id,
        { type: 'owner' },
        'ordinary-cancel',
      );
      await f.scheduler.interruptJob('team-a', original.id);
    } else {
      f.complete(original, mode === 'failed-interrupt' ? 'failed' : 'unknown');
    }
    await f.scheduler.tick();
    if (deliveryId && f.store.getJob(deliveryId).status === 'running') {
      f.complete(deliveryId);
      await f.scheduler.tick();
    }
    assert.equal(f.current().status, 'needs_attention');
    assert.equal(f.store.jobs('team-a').filter((j) => j.kind === 'supervisor').length, 1);
    assert.equal(f.store.hasConfirmedOwnerInterruption(original.id), false);
  });
