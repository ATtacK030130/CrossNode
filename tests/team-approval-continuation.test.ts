import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamService } from '../packages/coordinator/src/team-service.ts';
import { narrowTeamScope } from '../packages/coordinator/src/team-scheduler.ts';
import { ApprovalAwareClock } from '../packages/coordinator/src/approval-clock.ts';

const owner = { type: 'owner' } as const;
const receipt = {
  operation_id: 'op-one',
  approval_state: 'approved',
  operation_status: 'succeeded',
  result: { applied: true },
};
function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  store.create({
    id: 'team',
    name: 'Team',
    goal: 'Task',
    project_id: 'project',
    task_id: 'task',
    supervisor_member_id: 'lead',
    members: ['lead', 'worker', 'reviewer'].map((id) => ({
      id,
      agent_profile_id: id,
      expected_profile_revision: 1,
      role: 'builder',
      scope: {
        modes: ['read', 'edit', 'execute'],
        command_profiles: ['test'],
        approval_tools: ['changes_apply'],
        permission_mode: 'ask',
      },
    })),
    limits: { max_jobs: 3, max_supervisor_rounds: 1, max_concurrent: 3 },
  });
  store.start('team', store.get('team').revision);
  const enqueue = (id: string, member = 'worker', depends_on: string[] = []) =>
    store.enqueue(
      'team',
      store.get('team').revision,
      {
        id,
        member_id: member,
        title: 'Original task',
        prompt: 'Implement and test',
        kind: 'work',
        access: 'write',
        depends_on,
      },
      owner,
      'enqueue-' + id,
    );
  const begin = (id: string) => {
    store.claim('team', id, 'session-' + id);
    store.bindSession(id, 'session-' + id, 'grant-' + id);
  };
  const report = (id: string, status = 'completed') =>
    store.report(
      'team',
      store.get('team').revision,
      { id: 'report-' + id, job_id: id, summary: 'Actual result', reported_status: status },
      owner,
      'report-' + id,
    );
  enqueue('work');
  begin('work');
  report('work', 'blocked');
  store.finishJob('work', 'succeeded');
  return { db, store, enqueue, begin, report };
}

function presenceFixture(t: TestContext, stopReason: string, cancelRequested = false) {
  const f = fixture(t);
  f.db.exec('CREATE TABLE agent_sessions(id TEXT PRIMARY KEY)');
  f.db.prepare('INSERT INTO agent_sessions VALUES(?)').run('session-work');
  f.db
    .prepare('UPDATE team_jobs SET status=?,cancel_requested=?,result_json=? WHERE id=?')
    .run(
      'cancelled',
      cancelRequested ? 1 : 0,
      JSON.stringify({ session_result: { stop_reason: stopReason } }),
      'work',
    );
  f.store.suspendForShutdown('team');
  let pending = true;
  f.store.executionBlocker = (job) => (job.id === 'work' && pending ? 'AWAITING_APPROVAL' : null);
  const service = Object.assign(Object.create(TeamService.prototype), {
    db: f.db,
    store: f.store,
    appearances: { get: () => null },
    runtime: () => ({ name: 'Worker', node_id: 'local', provider: 'claude' }),
    ports: {
      host: () => ({ closed: true }),
      sessions: {
        get: (id: string) => ({
          id,
          status: 'cancelled',
          result: { stop_reason: stopReason },
          runtime: {},
        }),
      },
    },
  }) as TeamService;
  return {
    ...f,
    service,
    settle: () => {
      pending = false;
    },
    presence: () =>
      service.get('team').roster.find((member) => member.member_id === 'worker')!.presence,
  };
}

test('technical Host shutdown with a persisted approval displays waiting approval, then its actual continuation queue', (t) => {
  const f = presenceFixture(t, 'host_closed');
  assert.equal(f.presence().state, 'waiting_approval');
  assert.equal(f.presence().reason, 'AWAITING_APPROVAL');
  f.settle();
  const resumed = f.store.resumeApprovedJob('work', [receipt])!;
  assert.equal(f.store.get('team').status, 'running');
  assert.equal(f.presence().job_id, resumed.id);
  assert.equal(f.presence().state, 'queued');
});

test('explicit user cancellation is never relabelled as an approval wait even during cancellation propagation', (t) => {
  const f = presenceFixture(t, 'cancelled', true);
  assert.equal(f.presence().state, 'cancelled');
  f.settle();
  assert.equal(f.presence().state, 'cancelled');
  assert.equal(f.store.resumeApprovedJob('work', [receipt]), null);
});

test('a cancelled team takes precedence over a previously recorded technical shutdown', (t) => {
  const f = presenceFixture(t, 'host_closed');
  f.store.cancel('team', f.store.get('team').revision);
  assert.equal(f.presence().state, 'cancelled');
});

test('member approval waits aggregate older work even after the same member finishes a supervisor summary', (t) => {
  const f = fixture(t);
  f.db.exec(
    'CREATE TABLE agent_sessions(id TEXT PRIMARY KEY); CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT)',
  );
  f.db
    .prepare(
      "UPDATE team_jobs SET member_id=?,input_json=json_set(input_json,'$.member_id',?) WHERE id=?",
    )
    .run('lead', 'lead', 'work');
  f.db
    .prepare('INSERT INTO operations VALUES(?,?,?)')
    .run('earlier-write', 'grant-work', 'awaiting_approval');
  const lead = f.store.enqueue(
    'team',
    f.store.get('team').revision,
    {
      id: 'summary',
      member_id: 'lead',
      kind: 'supervisor',
      access: 'read',
      title: 'Summary',
      prompt: 'Explain current progress',
    },
    owner,
    'summary',
  );
  f.begin(lead.id);
  f.report(lead.id, 'blocked');
  f.store.finishJob(lead.id, 'succeeded');
  const pending = [{ grant_id: 'grant-work', operation_id: 'earlier-write' }];
  const service = Object.assign(Object.create(TeamService.prototype), {
    db: f.db,
    store: f.store,
    appearances: { get: () => null },
    runtime: () => ({ name: 'Codex', node_id: 'local', provider: 'codex' }),
    ports: {
      host: () => ({ store: { db: f.db, pendingApprovals: () => pending } }),
      sessions: { get: () => null },
    },
  }) as TeamService;
  const presence = () =>
    service.get('team').roster.find((member) => member.member_id === 'lead')!.presence;
  assert.equal(presence().job_id, 'summary');
  assert.equal(presence().state, 'waiting_approval');
  assert.ok(
    presence().evidence.some(
      (item) => item.reference_id === 'work' && item.code === 'AWAITING_APPROVAL',
    ),
  );
  // An unresolved effect from an older round has priority over a pending approval.
  f.db.prepare('INSERT INTO operations VALUES(?,?,?)').run('uncertain', 'grant-work', 'unknown');
  assert.equal(presence().state, 'unknown');
  f.db.prepare('DELETE FROM operations WHERE id=?').run('uncertain');
  f.db.prepare('UPDATE team_jobs SET cancel_requested=1 WHERE id=?').run('work');
  assert.notEqual(
    presence().state,
    'waiting_approval',
    'owner cancellation cannot restore old pending work',
  );
});

test('owner approval continues original work exactly once and dependencies follow the new actual completion', (t) => {
  const f = fixture(t);
  f.enqueue('review', 'reviewer', ['work']);
  assert.equal(f.store.dependencySatisfied('work'), false);
  const resume = f.store.resumeApprovedJob('work', [receipt])!;
  assert.ok(resume);
  assert.equal(resume.member_id, 'worker');
  assert.equal(resume.status, 'queued');
  assert.equal(f.store.resumeApprovedJob('work', [receipt])!.id, resume.id);
  assert.equal(f.store.jobs('team').length, 3);
  assert.equal(
    f.store.get('team').budget_usage.jobs,
    2,
    'technical continuation does not spend another work budget',
  );
  assert.equal(f.store.claim('team', 'review'), null);
  f.begin(resume.id);
  f.report(resume.id);
  f.store.finishJob(resume.id, 'succeeded');
  assert.equal(f.store.dependencySatisfied('work'), true);
  assert.equal(
    f.store.completionBlocker('work'),
    null,
    'historical waiting report cannot permanently stop dependencies',
  );
  assert.ok(f.store.claim('team', 'review'));
  assert.ok(
    f.store.messages('team', 0, 20).some((m) => m.source === 'system' && m.to_member_id === 'lead'),
  );
});

test('continuation mapping survives store reopening and repeated delivery does not renew budget', (t) => {
  const f = fixture(t),
    resume = f.store.resumeApprovedJob('work', [receipt])!;
  const reopened = new TeamStore(f.db, { recover: false });
  assert.equal(reopened.resumeApprovedJob('work', [receipt])!.id, resume.id);
  assert.equal(reopened.approvalContinuation(resume.id)!.original_job_id, 'work');
  assert.equal(reopened.get('team').budget_usage.jobs, 1);
});

for (const status of ['accepted', 'running', 'unknown', 'partial', 'cancelled'])
  test('approval ' + status + ' does not start continuation', (t) => {
    const f = fixture(t);
    assert.equal(
      f.store.resumeApprovedJob('work', [{ ...receipt, operation_status: status }]),
      null,
    );
    assert.equal(f.store.jobs('team').length, 1);
  });

test('refusal is delivered as a decision, while cancellation and unrelated unknown work keep their barrier', (t) => {
  const f = fixture(t);
  const resumed = f.store.resumeApprovedJob('work', [
    { ...receipt, approval_state: 'denied', operation_status: 'denied' },
  ])!;
  assert.match(resumed.prompt, /denial is the owner decision/);
  assert.equal(f.store.get('team').status, 'running');
  f.store.cancel('team', f.store.get('team').revision);
  assert.equal(f.store.getJob(resumed.id).status, 'cancelled');
  const replay = f.store.resumeApprovedJob('work', [receipt]);
  assert.equal(
    replay?.status,
    'cancelled',
    'receipt replay cannot revive a cancelled continuation',
  );
});

test('paused team records continuation without unpausing; submitted old team can continue after its approval', (t) => {
  const f = fixture(t);
  f.store.pause('team', f.store.get('team').revision);
  const resumed = f.store.resumeApprovedJob('work', [receipt])!;
  assert.equal(f.store.get('team').status, 'paused');
  assert.equal(f.store.claim('team', resumed.id), null);
});
test('shutdown suspension waits for an owner decision and then continues, unlike explicit pause', (t) => {
  const f = fixture(t);
  f.store.suspendForShutdown('team');
  assert.equal(f.store.get('team').status, 'paused');
  f.store.resumeApprovedJob('work', [receipt]);
  assert.equal(f.store.get('team').status, 'running');
});
test('submitted legacy team resumes after approval without a mandatory acceptance form', (t) => {
  const f = fixture(t);
  f.db
    .prepare("UPDATE teams SET status='review_required',review_requested=1 WHERE id='team'")
    .run();
  const resumed = f.store.resumeApprovedJob('work', [receipt])!;
  assert.equal(resumed.status, 'queued');
  assert.equal(f.store.get('team').status, 'running');
  assert.equal(f.store.get('team').review_requested, false);
});

test('unknown work, explicit cancellation and accepted teams cannot be implicitly restarted', (t) => {
  const f = fixture(t);
  f.enqueue('unknown', 'reviewer');
  f.begin('unknown');
  f.store.finishJob('unknown', 'unknown');
  assert.equal(f.store.resumeApprovedJob('work', [receipt]), null);
  f.db.prepare("UPDATE team_jobs SET status='succeeded' WHERE id='unknown'").run();
  f.db.prepare("UPDATE teams SET status='cancelled' WHERE id='team'").run();
  assert.equal(f.store.resumeApprovedJob('work', [receipt]), null);
  f.db.prepare("UPDATE teams SET status='accepted' WHERE id='team'").run();
  assert.equal(f.store.resumeApprovedJob('work', [receipt]), null);
});

test('continuation scheduling rolls back both the job and mapping when assignment is no longer allowed', (t) => {
  const f = fixture(t);
  f.store.validateAssignment = () => {
    throw new Error('Owner forbids assignment');
  };
  assert.throws(() => f.store.resumeApprovedJob('work', [receipt]), /Owner forbids/);
  assert.equal(f.store.jobs('team').length, 1);
  assert.equal(f.store.effectiveJobId('work'), 'work');
});

test('execute jobs preserve full-access approval policy and explicitly read-only supervisor rounds stay read-only', (t) => {
  const f = fixture(t),
    member = f.store.get('team').definition.members[1];
  member.scope.permission_mode = 'full_access';
  const execute = narrowTeamScope(member, { kind: 'work', access: 'execute' });
  assert.deepEqual(execute.modes, ['read', 'execute']);
  assert.deepEqual(execute.command_profiles, ['test']);
  assert.equal(execute.permission_mode, 'full_access');
  assert.equal(
    narrowTeamScope(member, { kind: 'supervisor', access: 'read' }).permission_mode,
    'read_only',
  );
  assert.throws(
    () =>
      narrowTeamScope(
        { ...member, scope: { ...member.scope, modes: ['read'] } },
        { kind: 'work', access: 'execute' },
      ),
    { code: 'SCOPE_DENIED' },
  );
});

test('approval waiting pauses elapsed execution time rather than extending or restarting a model request', () => {
  const clock = new ApprovalAwareClock();
  assert.equal(clock.sample(0, false), 0);
  assert.equal(clock.sample(1000, false), 1000);
  assert.equal(clock.sample(3600000, true), 1000);
  assert.equal(clock.sample(3601000, false), 2000);
  assert.equal(clock.sample(3600000, false), 2000);
});

test('service waits for all decisions and skips live CLI; after it exits a single persisted continuation is created', (t) => {
  const f = fixture(t);
  let outcomes: any[] = [{ ...receipt, operation_status: 'running' }];
  const live = new Map();
  live.set('session-work', {});
  const host = {
    closed: false,
    maintenance: false,
    store: { hasUnresolvedMutations: () => false, approvalOutcomes: () => outcomes },
  };
  let wakes = 0;
  const service = Object.assign(Object.create(TeamService.prototype), {
    store: f.store,
    permissionChanges: new Set(),
    stoppingReplies: new Set(),
    ports: { host: () => host, sessions: { live } },
    scheduler: { wake: () => wakes++ },
  }) as TeamService;
  service.reconcileApprovals();
  assert.equal(f.store.jobs('team').length, 1);
  outcomes = [receipt];
  service.reconcileApprovals();
  assert.equal(f.store.jobs('team').length, 1);
  live.clear();
  service.reconcileApprovals();
  service.reconcileApprovals();
  assert.equal(f.store.jobs('team').length, 2);
  assert.equal(wakes, 1);
});
test('approval already consumed by a successful completed CLI does not schedule another model round', (t) => {
  const f = fixture(t);
  f.store.report(
    'team',
    f.store.get('team').revision,
    {
      id: 'completion',
      job_id: 'work',
      reported_status: 'completed',
      summary: 'Approved operation and remaining work completed',
    },
    owner,
    'completion',
  );
  let wakes = 0;
  const host = {
    closed: false,
    maintenance: false,
    store: { hasUnresolvedMutations: () => false, approvalOutcomes: () => [receipt] },
  };
  const service = Object.assign(Object.create(TeamService.prototype), {
    store: f.store,
    permissionChanges: new Set(),
    stoppingReplies: new Set(),
    ports: { host: () => host, sessions: { live: new Map() } },
    scheduler: { wake: () => wakes++ },
  }) as TeamService;
  service.reconcileApprovals();
  assert.equal(f.store.jobs('team').length, 1);
  assert.equal(wakes, 0);
});

test('continuation can report its approved original operation but cannot borrow another operation or member evidence', (t) => {
  const f = fixture(t);
  const continuation = f.store.resumeApprovedJob('work', [receipt])!;
  f.begin(continuation.id);
  const sourceGrant = f.store.getJob('work').grant_id;
  const host = {
    store: {
      localGet: (id: string) => ({
        id,
        grant_id: id === 'foreign' ? 'another-member' : sourceGrant,
      }),
    },
  };
  const service = Object.assign(Object.create(TeamService.prototype), {
    store: f.store,
    ports: { host: () => host },
  }) as TeamService;
  assert.doesNotThrow(() => service.validateOwnerReport(continuation.id, ['op-one']));
  assert.throws(() => service.validateOwnerReport(continuation.id, ['foreign']), {
    code: 'SCOPE_DENIED',
  });
  assert.throws(() => service.validateOwnerReport(continuation.id, ['unapproved-old-operation']), {
    code: 'SCOPE_DENIED',
  });
});

for (const outcome of ['failed', 'cancelled', 'unreported'] as const)
  test(
    'ready submission refuses current worker ' + outcome + ' and permits successful continuation',
    (t) => {
      const f = fixture(t);
      f.db.prepare('DELETE FROM team_reports WHERE job_id=?').run('work');
      if (outcome !== 'unreported')
        f.db.prepare('UPDATE team_jobs SET status=? WHERE id=?').run(outcome, 'work');
      const lead = f.store.enqueue(
        'team',
        f.store.get('team').revision,
        {
          id: 'lead',
          member_id: 'lead',
          kind: 'supervisor',
          access: 'read',
          title: 'Summary',
          prompt: 'Summarize',
        },
        owner,
        'lead',
      );
      f.begin(lead.id);
      f.report(lead.id);
      f.store.finishJob(lead.id, 'succeeded');
      assert.throws(
        () => f.store.requestReview('team', f.store.get('team').revision, owner, 'ready'),
        { code: 'TEAM_UNRESOLVED' },
      );
      if (outcome === 'cancelled') return;
      const continuation = f.store.resumeApprovedJob('work', [receipt])!;
      f.begin(continuation.id);
      f.report(continuation.id);
      f.store.finishJob(continuation.id, 'succeeded');
      f.store.requestReview(
        'team',
        f.store.get('team').revision,
        owner,
        'ready-after-continuation',
      );
      assert.equal(f.store.get('team').status, 'review_required');
    },
  );
