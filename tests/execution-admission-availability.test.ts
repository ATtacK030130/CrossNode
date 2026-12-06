import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getEventListeners } from 'node:events';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';

function setup(t: TestContext, policy: { global_limit?: number | null; max_queue?: number } = {}) {
  const db = new DatabaseSync(':memory:');
  const scheduler = new ExecutionScheduler(db);
  db.prepare('INSERT INTO execution_policy VALUES(1,?,?)').run(
    1,
    JSON.stringify({
      version: 2,
      max_active_tasks: policy.global_limit !== undefined ? policy.global_limit : 3,
      legacy_constraints: null,
      legacy_original: null,
      max_queue: policy.max_queue ?? 1,
      cpu_pause_percent: 95,
    }),
  );
  t.after(() => {
    scheduler.close();
    db.close();
  });
  return { scheduler, db };
}
const ticket = (id: string, node_id = 'local', runtime = id, project_id = id) => ({
  id,
  node_id,
  runtime,
  project_id,
  provider: 'codex',
});
const signal = () => new AbortController().signal;

test('An immediately available node can start while another node fills the queue under CPU pressure', async (t) => {
  const { scheduler } = setup(t);
  scheduler.sample('cpu-blocked', {
    received_at: new Date().toISOString(),
    cpu_percent: 100,
    available_bytes: 0,
  });
  const abort = new AbortController();
  const waiting = scheduler.acquire(ticket('waiting', 'cpu-blocked'), abort.signal);
  assert.equal(scheduler.session('waiting')?.reason, 'NODE_CPU_PRESSURE');
  let waits = 0;
  const release = await scheduler.acquire(
    ticket('available', 'other-node'),
    signal(),
    () => waits++,
  );
  assert.equal(waits, 0);
  assert.equal(scheduler.activeCount, 1);
  assert.equal(scheduler.status().queued.length, 1);
  await assert.rejects(scheduler.acquire(ticket('still-blocked', 'cpu-blocked'), signal()), {
    code: 'QUEUE_FULL',
  });
  abort.abort();
  await assert.rejects(waiting, { code: 'CANCELLED' });
  release();
});

test('Zero available memory does not queue either a first or subsequent execution', async (t) => {
  const { scheduler } = setup(t);
  scheduler.sample('local', {
    received_at: new Date().toISOString(), cpu_percent: 0, available_bytes: 0,
  });
  let waits = 0;
  const a = await scheduler.acquire(ticket('first'), signal(), () => waits++);
  const b = await scheduler.acquire(ticket('second'), signal(), () => waits++);
  assert.equal(scheduler.activeCount, 2);
  assert.equal(scheduler.status().queued.length, 0);
  assert.equal(waits, 0);
  a(); b();
});

test('An unrelated runtime starts beside a full runtime-blocked queue without bypassing the runtime lock', async (t) => {
  const { scheduler } = setup(t);
  const first = await scheduler.acquire(ticket('first', 'local', 'shared-runtime'), signal());
  const waiting = scheduler.acquire(ticket('waiting', 'local', 'shared-runtime'), signal());
  assert.equal(scheduler.session('waiting')?.reason, 'AGENT_RUNTIME_BUSY');
  const independent = await scheduler.acquire(ticket('independent'), signal());
  assert.equal(scheduler.activeCount, 2);
  assert.equal(scheduler.session('waiting')?.state, 'queued');
  assert.equal(
    scheduler.admissionReason(ticket('collision', 'local', 'shared-runtime')),
    'AGENT_RUNTIME_BUSY',
  );
  first();
  const next = await waiting;
  independent();
  next();
});

test('A full global capacity rejects overflow without retaining abort listeners or emitting a waiting receipt', async (t) => {
  const { scheduler } = setup(t, { global_limit: 1 });
  const release = await scheduler.acquire(ticket('running'), signal());
  const waiting = scheduler.acquire(ticket('waiting'), signal());
  const abort = new AbortController();
  let waits = 0;
  await assert.rejects(
    scheduler.acquire(ticket('overflow'), abort.signal, () => waits++),
    { code: 'QUEUE_FULL' },
  );
  assert.equal(waits, 0);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
  assert.equal(scheduler.session('overflow'), null);
  assert.equal(scheduler.status().queued.length, 1);
  abort.abort();
  release();
  const next = await waiting;
  next();
  assert.equal(scheduler.activeCount, 0);
});

test('A newly available slot retains normal project rotation before considering the arriving request', async (t) => {
  const { scheduler, db } = setup(t, { global_limit: 1, max_queue: 2 });
  const held = await scheduler.acquire(ticket('held', 'local', 'held', 'last'), signal());
  const order: string[] = [];
  const a = scheduler.acquire(ticket('a'), signal()).then((release) => {
    order.push('a');
    return release;
  });
  const b = scheduler.acquire(ticket('b'), signal()).then((release) => {
    order.push('b');
    return release;
  });
  // A policy change outside this object becomes visible on the next pump.
  db.prepare('UPDATE execution_policy SET policy_json=? WHERE id=1').run(
    JSON.stringify({
      version: 2,
      max_active_tasks: 2,
      legacy_constraints: null,
      legacy_original: null,
      max_queue: 2,
      cpu_pause_percent: 95,
    }),
  );
  const c = scheduler.acquire(ticket('c'), signal()).then((release) => {
    order.push('c');
    return release;
  });
  assert.equal(scheduler.session('a')?.state, 'admitted');
  assert.equal(scheduler.session('c')?.state, 'queued');
  assert.equal(scheduler.status().queued.length, 2);
  const releaseA = await a;
  held();
  const releaseB = await b;
  releaseA();
  const releaseC = await c;
  assert.deepEqual(order, ['a', 'b', 'c']);
  releaseB();
  releaseC();
});

test('Cancellation and duplicate identity checks still precede immediate admission with a full queue', async (t) => {
  const { scheduler } = setup(t);
  scheduler.sample('blocked', {
    received_at: new Date().toISOString(),
    cpu_percent: 100,
    available_bytes: null,
  });
  const blockedAbort = new AbortController();
  const waiting = scheduler.acquire(ticket('waiting', 'blocked'), blockedAbort.signal);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(scheduler.acquire(ticket('cancelled', 'free'), cancelled.signal), {
    code: 'CANCELLED',
  });
  await assert.rejects(scheduler.acquire(ticket('waiting', 'free'), signal()), { code: 'BUSY' });
  assert.equal(scheduler.activeCount, 0);
  assert.equal(scheduler.status().queued.length, 1);
  blockedAbort.abort();
  await assert.rejects(waiting, { code: 'CANCELLED' });
  const release = await scheduler.acquire(ticket('waiting', 'free'), signal());
  release();
});
