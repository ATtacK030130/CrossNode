import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const scheduler = new ExecutionScheduler(db);
  scheduler.setLimit(0, { max_active_tasks: 1 });
  const reads = { policy: 0 };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    if (sql === 'SELECT * FROM execution_policy WHERE id=1') reads.policy++;
    return prepare(sql);
  };
  t.after(() => {
    scheduler.close();
    db.close();
  });
  return { db, scheduler, reads };
}

const ticket = (id: string, project_id = id, node_id = 'local') => ({
  id,
  project_id,
  node_id,
  provider: 'claude',
  runtime: id,
});
const sample = () => ({
  received_at: new Date().toISOString(),
  cpu_percent: 0,
  available_bytes: null,
});

test('A full queue reads policy once per synchronous admission pass', async (t) => {
  const { scheduler, reads } = setup(t);
  await scheduler.acquire(ticket('running'), new AbortController().signal);
  for (let i = 0; i < 256; i++)
    void scheduler.acquire(ticket('queued-' + i), new AbortController().signal).catch(() => {});

  reads.policy = 0;
  scheduler.sample('local', sample());
  assert.equal(reads.policy, 1);
  assert.equal(scheduler.activeCount, 1);
  const queued = scheduler.status().queued;
  assert.equal(queued.length, 256);
  assert.ok(queued.every((entry) => entry.reason === 'GLOBAL_CAPACITY'));
});

test('Admission rereads changed policy and refreshes active state between admissions', async (t) => {
  const { db, scheduler, reads } = setup(t);
  await scheduler.acquire(ticket('held', 'c', 'node-held'), new AbortController().signal);
  for (const [index, project] of ['a', 'a', 'b', 'b', 'c', 'c'].entries())
    void scheduler
      .acquire(ticket('q' + index, project, 'node-' + index), new AbortController().signal)
      .catch(() => {});

  const next = {
    version: 2,
    max_active_tasks: 3,
    legacy_constraints: null,
    legacy_original: null,
    max_queue: 256,
    cpu_pause_percent: 95,
  };
  // Another writer may update the database; no policy cache may outlive a pump.
  db.prepare('UPDATE execution_policy SET revision=2,policy_json=? WHERE id=1').run(
    JSON.stringify(next),
  );
  reads.policy = 0;
  scheduler.sample('local', sample());
  assert.equal(reads.policy, 1);
  const state = scheduler.status();
  assert.equal(state.revision, 2);
  assert.deepEqual(
    state.active.map((entry) => entry.id),
    ['held', 'q0', 'q2'],
  );
  assert.deepEqual(
    state.queued.map((entry) => entry.id),
    ['q1', 'q3', 'q4', 'q5'],
  );
  assert.ok(state.queued.every((entry) => entry.reason === 'GLOBAL_CAPACITY'));
});

test('Session lookups preserve the public snapshot without reading policy or exposing tickets', async (t) => {
  const { scheduler, reads } = setup(t);
  const release = await scheduler.acquire(ticket('running'), new AbortController().signal);
  const abort = new AbortController();
  const pending = scheduler.acquire(ticket('waiting'), abort.signal);
  const expected = { state: 'queued', ...scheduler.status().queued[0] };

  reads.policy = 0;
  const queued = scheduler.session('waiting');
  assert.deepEqual(queued, expected);
  assert.deepEqual(scheduler.session('running'), { state: 'admitted', reason: null, blocked_by: null });
  assert.equal(scheduler.session('missing'), null);
  assert.equal(reads.policy, 0);
  queued!.reason = 'changed by caller';
  assert.deepEqual(scheduler.session('waiting'), expected);

  abort.abort();
  await assert.rejects(pending, { code: 'CANCELLED' });
  assert.equal(scheduler.session('waiting'), null);
  release();
  assert.equal(scheduler.session('running'), null);
});
