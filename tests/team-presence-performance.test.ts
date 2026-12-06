import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamService } from '../packages/coordinator/src/team-service.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

const owner = { type: 'owner' } as const;

function setup(t: TestContext, workers = 2) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new TeamStore(db, { recover: false });
  const members = ['lead', ...Array.from({ length: workers }, (_, index) => 'worker-' + index)];
  store.create({
    id: 'team',
    name: 'Fixture team',
    goal: 'Task',
    project_id: 'project',
    task_id: 'task',
    supervisor_member_id: 'lead',
    members: members.map((id) => ({
      id,
      agent_profile_id: id,
      expected_profile_revision: 1,
      role: 'builder',
      scope: { modes: ['read'] },
    })),
    limits: { max_jobs: 40, max_supervisor_rounds: 8, max_concurrent: 4 },
  });
  store.start('team', store.get('team').revision);
  db.exec(
    'CREATE TABLE agent_sessions(id TEXT PRIMARY KEY); CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT)',
  );
  const host = {
    closed: false,
    maintenance: false,
    store: {
      db,
      pendingApprovals: () =>
        db
          .prepare(
            "SELECT id AS operation_id,grant_id FROM operations WHERE status='awaiting_approval' ORDER BY rowid",
          )
          .all(),
    },
  };
  let hostError: Error | undefined;
  const service = Object.assign(Object.create(TeamService.prototype), {
    db,
    store,
    appearances: { get: () => null },
    runtime: () => ({ name: 'Fixture agent', node_id: 'local', provider: 'codex' }),
    ports: {
      host: () => {
        if (hostError) throw hostError;
        return host;
      },
      sessions: { get: () => null },
      nodes: { live: new Map() },
    },
  }) as TeamService;
  store.executionBlocker = (job) => (service as any).executionBlocker(job);
  const job = (
    id: string,
    member = 'lead',
    depends_on: string[] = [],
    kind: 'work' | 'supervisor' = 'work',
  ) =>
    store.enqueue(
      'team',
      store.get('team').revision,
      {
        id,
        member_id: member,
        kind,
        access: 'read',
        title: id,
        prompt: 'Task',
        depends_on,
      },
      owner,
      'enqueue-' + id,
    );
  const finish = (id: string, status: 'succeeded' | 'unknown' = 'succeeded') => {
    store.claim('team', id, 'session-' + id);
    store.bindSession(id, 'session-' + id, 'grant-' + id);
    store.finishJob(id, status);
  };
  const report = (id: string, jobId: string, status = 'completed') =>
    store.report(
      'team',
      store.get('team').revision,
      { id, job_id: jobId, reported_status: status, summary: 'Fixture report' },
      owner,
      id,
    );
  const operation = (id: string, grant: string, status: string) =>
    db.prepare('INSERT INTO operations VALUES(?,?,?)').run(id, grant, status);
  return {
    db,
    store,
    host,
    service,
    members,
    job,
    finish,
    report,
    operation,
    setHostError: (error?: Error) => {
      hostError = error;
    },
  };
}

test('shared dependency evidence is read once per roster and refreshed on the next observation', (t) => {
  const f = setup(t, 6);
  f.job('dependency');
  f.finish('dependency');
  f.report('progress', 'dependency', 'progress');
  for (const member of f.members.slice(1)) f.job('queued-' + member, member, ['dependency']);
  const read = f.store.dependencySatisfied.bind(f.store);
  const checked = t.mock.method(f.store, 'dependencySatisfied', (id: string) => read(id));
  const first = f.service.get('team').roster;
  assert.deepEqual(
    first.map((member) => member.member_id),
    f.members,
  );
  assert.ok(first.slice(1).every((member) => member.presence.state === 'waiting_dependency'));
  assert.equal(checked.mock.callCount(), 1);
  f.report('completed', 'dependency');
  const next = f.service.presence('team').members;
  assert.ok(next.slice(1).every((member) => member.presence.state === 'queued'));
  assert.equal(checked.mock.callCount(), 2, 'dependency results are not retained between polls');
  f.operation('unresolved', 'grant-dependency', 'unknown');
  const uncertain = f.service.get('team').roster;
  assert.equal(uncertain[0].presence.state, 'unknown');
  assert.ok(uncertain.slice(1).every((member) => member.presence.state === 'waiting_dependency'));
  assert.equal(checked.mock.callCount(), 3);
});

test('older grant approvals and unknown effects retain priority across newer member summaries', (t) => {
  const f = setup(t);
  f.job('earlier');
  f.finish('earlier');
  f.job('summary', 'lead', [], 'supervisor');
  f.finish('summary');
  f.operation('pending', 'grant-earlier', 'awaiting_approval');
  const current = () => f.service.get('team').roster[0].presence;
  assert.equal(current().job_id, 'summary');
  assert.equal(current().state, 'waiting_approval');
  assert.ok(
    current().evidence.some(
      (item) => item.reference_id === 'earlier' && item.code === 'AWAITING_APPROVAL',
    ),
  );
  f.operation('uncertain', 'grant-earlier', 'partial');
  assert.equal(current().state, 'unknown');
  f.db.prepare('DELETE FROM operations WHERE id=?').run('uncertain');
  assert.equal(current().state, 'waiting_approval');
  f.db.prepare('UPDATE team_jobs SET cancel_requested=1 WHERE id=?').run('earlier');
  assert.equal(current().state, 'completed');
  f.db.prepare('UPDATE team_jobs SET cancel_requested=0 WHERE id=?').run('earlier');
  assert.equal(current().state, 'waiting_approval');
  f.store.cancel('team', f.store.get('team').revision);
  assert.equal(
    current().state,
    'completed',
    'team cancellation does not revive old approval waits or relabel a completed summary',
  );
});

test('roster preserves closed-project history without converting unexpected Host or database failures into empty evidence', (t) => {
  const f = setup(t);
  f.job('uncertain');
  f.finish('uncertain', 'unknown');
  f.setHostError(new CrossnodeError('PROJECT_CLOSED', 'Fixture project closed'));
  assert.equal(f.service.get('team').roster[0].presence.state, 'unknown');
  f.setHostError();
  f.host.closed = true;
  assert.equal(f.service.presence('team').members[0].presence.state, 'unknown');
  f.host.closed = false;
  const unexpected = new Error('Host lookup failure');
  f.setHostError(unexpected);
  assert.throws(
    () => f.service.get('team'),
    (error) => error === unexpected,
  );
  f.setHostError();
  const pending = t.mock.method(f.host.store, 'pendingApprovals', () =>
    f.db.prepare('SELECT * FROM absent_approval_table').all(),
  );
  assert.throws(() => f.service.presence('team'), /absent_approval_table/);
  pending.mock.restore();
  t.mock.method(f.host.store, 'pendingApprovals', () => []);
  f.db.exec('DROP TABLE operations');
  assert.throws(() => f.service.get('team'), /no such table: operations/);
});
