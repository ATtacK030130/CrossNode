import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';

function createClock(startWall = Date.parse('2026-11-24T04:00:00.000Z'), startMono = 1000) {
  let wall = startWall;
  let mono = startMono;
  return {
    now: () => wall,
    monotonicNow: () => mono,
    advance(ms: number) {
      wall += ms;
      mono += ms;
    },
    iso(offsetMs = 0) {
      return new Date(wall + offsetMs).toISOString();
    },
  };
}

function setup(
  t: TestContext,
  options: {
    max_active_tasks?: number | null;
    max_queue?: number;
    legacy?: Record<string, number>;
    clock?: ReturnType<typeof createClock>;
  } = {},
) {
  const db = new DatabaseSync(':memory:');
  const clock = options.clock ?? createClock();
  const scheduler = new ExecutionScheduler(db, {
    now: clock.now,
    monotonicNow: clock.monotonicNow,
    pumpIntervalMs: 60_000,
  });
  t.after(() => {
    scheduler.close();
    db.close();
  });
  if (options.legacy) {
    db.prepare('INSERT INTO execution_policy VALUES(1,?,?)').run(
      1,
      JSON.stringify({
        global_limit: 4,
        node_limit: 2,
        provider_limit: 2,
        project_limit: 2,
        max_queue: 256,
        cpu_pause_percent: 95,
        ...options.legacy,
      }),
    );
  } else if (options.max_queue !== undefined) {
    db.prepare('INSERT INTO execution_policy VALUES(1,?,?)').run(
      1,
      JSON.stringify({
        version: 2,
        max_active_tasks: options.max_active_tasks ?? null,
        legacy_constraints: null,
        legacy_original: null,
        max_queue: options.max_queue,
        cpu_pause_percent: 95,
      }),
    );
  } else if (options.max_active_tasks !== undefined) {
    scheduler.setLimit(0, { max_active_tasks: options.max_active_tasks });
  }
  return { scheduler, db, clock };
}

const ticket = (
  id: string,
  project_id = 'a',
  node_id = 'local',
  provider = 'claude',
  runtime = id,
) => ({ id, project_id, node_id, provider, runtime });
const signal = () => new AbortController().signal;
const tick = () => new Promise<void>((r) => setImmediate(r));

test('Default unlimited policy admits 6 independent tasks across 3 healthy nodes immediately and scales past 16 on healthy load', async (t) => {
  const clock = createClock();
  const { scheduler, db } = setup(t, { clock });

  // Fresh install defaults to unlimited without writing to SQLite on read.
  const initial = scheduler.status();
  assert.equal(initial.max_active_tasks, null);
  assert.equal(initial.effective_global_limit, null);
  assert.equal(initial.legacy_constraints, null);
  assert.equal(initial.revision, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM execution_policy').get()!.n, 0);

  // Same project, 3 nodes, 2 independent tasks per node -> all 6 admitted immediately.
  const leases: Array<() => void> = [];
  for (const node of ['node-a', 'node-b', 'node-c']) {
    for (let i = 0; i < 2; i++) {
      leases.push(await scheduler.acquire(ticket(`${node}-${i}`, 'shared-project', node), signal()));
    }
  }
  assert.equal(scheduler.activeCount, 6);
  assert.equal(scheduler.status().queued.length, 0);
  while (leases.length) leases.shift()!();
  assert.equal(scheduler.activeCount, 0);

  // Single healthy node under default unlimited policy can expand step-by-step past 16 without hitting GLOBAL_CAPACITY.
  const pending: Array<Promise<() => void>> = [];
  const activeLeases: Array<() => void> = [];
  for (let i = 0; i < 18; i++) {
    pending.push(
      scheduler.acquire(ticket(`burst-${i}`, `p-${i}`, 'node-big'), signal()).then((release) => {
        activeLeases.push(release);
        return release;
      }),
    );
  }
  await tick();
  assert.equal(scheduler.activeCount, 8, 'starts at base window 8');
  assert.ok(
    scheduler.status().queued.every((q) => q.reason === 'NODE_CAPACITY' && q.constraint_source === 'node_window'),
  );

  // Feed 10 fresh healthy CPU samples spaced 5 seconds apart -> expands from 8 to 18.
  for (let step = 0; step < 10; step++) {
    clock.advance(5000);
    scheduler.sample('node-big', {
      received_at: clock.iso(),
      cpu_percent: 35,
      available_bytes: 0,
    });
    await tick();
  }
  await Promise.all(pending);
  assert.equal(scheduler.activeCount, 18, 'default unlimited scales past 16 with healthy samples');
  assert.equal(scheduler.status().queued.length, 0);
  while (activeLeases.length) activeLeases.shift()!();
});

test('a seventh Swarm worker queues at the concurrency cap and runs when a slot opens', async (t) => {
  const { scheduler } = setup(t);
  const workerTicket = (i: number) => ({
    ...ticket(`worker-${i}`),
    swarm_id: 'swarm_a',
    is_swarm_worker: true,
    swarm_max_active_workers: 6,
  });
  const releases = await Promise.all(
    Array.from({ length: 6 }, (_, i) => scheduler.acquire(workerTicket(i + 1), signal())),
  );
  const next = scheduler.acquire(workerTicket(7), signal());
  await tick();
  assert.equal(scheduler.activeCount, 6);
  assert.equal(scheduler.status().queued[0]?.reason, 'SWARM_WORKER_CAP');

  releases.pop()!();
  const releaseNext = await next;
  assert.equal(scheduler.activeCount, 6);
  assert.equal(scheduler.status().queued.length, 0);
  releaseNext();
  for (const release of releases) release();
});

test('User limit 10 reaches peak 10 on a healthy node with 12 tasks, and stays at 3 when only 3 tasks are submitted', async (t) => {
  const clock = createClock();
  const { scheduler } = setup(t, { max_active_tasks: 10, clock });

  // Only 3 runnable tasks -> starts 3 immediately within base window 8, peak 3.
  const threePending = [0, 1, 2].map((i) =>
    scheduler.acquire(ticket(`small-${i}`, `p-${i}`, 'node-a'), signal()),
  );
  const threeLeases = await Promise.all(threePending);
  assert.equal(scheduler.activeCount, 3);
  for (const release of threeLeases) release();
  assert.equal(scheduler.activeCount, 0);

  // Idle reset keeps next batch at base window 8.
  const activeLeases: Array<() => void> = [];
  let peak = 0;
  const twelve = Array.from({ length: 12 }, (_, i) =>
    scheduler.acquire(ticket(`long-${i}`, `proj-${i}`, 'node-a'), signal()).then((release) => {
      activeLeases.push(release);
      peak = Math.max(peak, scheduler.activeCount);
      return release;
    }),
  );
  await tick();
  assert.equal(scheduler.activeCount, 8, 'idle node restarts at base window 8');

  // Duplicate timestamp and <5s cooldown must not trigger extra expansion.
  clock.advance(5000);
  const firstStamp = clock.iso();
  scheduler.sample('node-a', { received_at: firstStamp, cpu_percent: 20, available_bytes: 1024 });
  await tick();
  assert.equal(scheduler.activeCount, 9);
  scheduler.sample('node-a', { received_at: firstStamp, cpu_percent: 20, available_bytes: 1024 });
  await tick();
  assert.equal(scheduler.activeCount, 9, 'duplicate sample timestamp ignored');
  clock.advance(2000);
  scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 20, available_bytes: 1024 });
  await tick();
  assert.equal(scheduler.activeCount, 9, 'cooldown < 5s prevents premature expansion');

  // CPU 80..94% holds window steady.
  clock.advance(5000);
  scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 85, available_bytes: 1024 });
  await tick();
  assert.equal(scheduler.activeCount, 9, 'CPU 80-95% holds current window');

  // Continue healthy samples -> expands to 10 and caps strictly at 10.
  for (let step = 0; step < 3; step++) {
    clock.advance(5000);
    scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 30, available_bytes: 1024 });
    await tick();
  }
  assert.equal(scheduler.activeCount, 10);
  assert.equal(peak, 10);
  const queued = scheduler.status().queued;
  assert.equal(queued.length, 2);
  assert.ok(queued.every((item) => item.reason === 'GLOBAL_CAPACITY' && item.constraint_source === 'user_limit'));

  while (activeLeases.length) {
    activeLeases.shift()!();
    await tick();
  }
  await Promise.all(twelve);
  assert.equal(peak, 10);
  assert.equal(scheduler.activeCount, 0);
});

test('Shared global limit across nodes, lowering limit drains naturally, raising/clearing wakes waiters, and limit 1 rotates projects', async (t) => {
  const clock = createClock();
  const { scheduler } = setup(t, { max_active_tasks: 10, clock });

  // Node A running 6, Node B running 3 -> total 9. Node C receives 2 tasks -> only 1 admitted.
  const leasesA: Array<() => void> = [];
  for (let i = 0; i < 6; i++) {
    void scheduler.acquire(ticket(`a-${i}`, `pa-${i}`, 'node-a'), signal()).then((r) => leasesA.push(r));
  }
  const leasesB: Array<() => void> = [];
  for (let i = 0; i < 3; i++) {
    void scheduler.acquire(ticket(`b-${i}`, `pb-${i}`, 'node-b'), signal()).then((r) => leasesB.push(r));
  }
  await tick();
  for (let step = 0; step < 5; step++) {
    clock.advance(5000);
    scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 20, available_bytes: 1024 });
    scheduler.sample('node-b', { received_at: clock.iso(), cpu_percent: 20, available_bytes: 1024 });
    await tick();
  }
  assert.equal(leasesA.length, 6);
  assert.equal(leasesB.length, 3);
  assert.equal(scheduler.activeCount, 9);

  // Two concurrent calls on Node C compete for the 10th slot.
  let cAdmitted = 0;
  const leasesC: Array<() => void> = [];
  const c1 = scheduler.acquire(ticket('c-1', 'pc-1', 'node-c'), signal()).then((r) => {
    cAdmitted++;
    leasesC.push(r);
    return r;
  });
  const c2 = scheduler.acquire(ticket('c-2', 'pc-2', 'node-c'), signal()).then((r) => {
    cAdmitted++;
    leasesC.push(r);
    return r;
  });
  await tick();
  assert.equal(cAdmitted, 1, 'strictly one of two competing tasks takes the final global slot');
  assert.equal(scheduler.activeCount, 10);
  assert.equal(scheduler.session('c-2')?.reason, 'GLOBAL_CAPACITY');

  // Drop active to 7, then lower limit from 10 to 3 -> draining state, active stays 7.
  leasesA.pop()!();
  leasesA.pop()!();
  leasesA.pop()!();
  await tick();
  // c-2 got admitted when one released, so 8 active now; release one more -> 7 active.
  await Promise.all([c1, c2]);
  leasesB.pop()!();
  assert.equal(scheduler.activeCount, 7);

  const lowered = scheduler.setLimit(scheduler.policy().revision, { max_active_tasks: 3 });
  assert.equal(lowered.draining, true);
  assert.equal(lowered.max_active_tasks, 3);
  assert.equal(scheduler.activeCount, 7);

  let afterDrainAdmitted = false;
  const waiterAfterLower = scheduler.acquire(ticket('drain-waiter', 'pw', 'node-d'), signal()).then((r) => {
    afterDrainAdmitted = true;
    return r;
  });
  await tick();
  assert.equal(afterDrainAdmitted, false);
  assert.equal(scheduler.session('drain-waiter')?.reason, 'GLOBAL_CAPACITY');

  // Drain from 7 down to 3 -> still waits at 3.
  const remaining = [...leasesA, ...leasesB, ...leasesC];
  for (let i = 0; i < 4; i++) remaining.shift()!();
  await tick();
  assert.equal(scheduler.activeCount, 3);
  assert.equal(afterDrainAdmitted, false, 'at limit 3 still waits');

  // Drop to 2 -> admits waiter (back to 3).
  remaining.shift()!();
  const releaseWaiter = await waiterAfterLower;
  assert.equal(afterDrainAdmitted, true);
  assert.equal(scheduler.activeCount, 3);
  releaseWaiter();
  for (const r of remaining) r();
  assert.equal(scheduler.activeCount, 0);

  // Clearing limit restores unlimited and immediately re-evaluates waiters.
  scheduler.setLimit(scheduler.policy().revision, { max_active_tasks: 1 });
  const held = await scheduler.acquire(ticket('held', 'c', 'node-a'), signal());
  const w1 = scheduler.acquire(ticket('w1', 'a', 'node-b'), signal());
  const w2 = scheduler.acquire(ticket('w2', 'b', 'node-c'), signal());
  await tick();
  assert.equal(scheduler.status().queued.length, 2);
  const cleared = scheduler.setLimit(scheduler.policy().revision, { max_active_tasks: null });
  assert.equal(cleared.max_active_tasks, null);
  const [rw1, rw2] = await Promise.all([w1, w2]);
  assert.equal(scheduler.activeCount, 3);
  held();
  rw1();
  rw2();
});

test('Execution admission rotates three projects under limit 1, caps the queue, and never replays an admission', async (t) => {
  const { scheduler } = setup(t, { max_active_tasks: 1, max_queue: 6 });
  const held = await scheduler.acquire(ticket('held', 'c'), signal());
  const order: string[] = [];
  const leases: Array<() => void> = [];
  const pending = ['a', 'a', 'b', 'b', 'c', 'c'].map((p, i) =>
    scheduler.acquire(ticket('id-' + i, p), signal()).then((release) => {
      order.push(p);
      leases.push(release);
    }),
  );
  await assert.rejects(scheduler.acquire(ticket('overflow'), signal()), { code: 'QUEUE_FULL' });
  held();
  await tick();
  while (leases.length) {
    leases.shift()!();
    await tick();
  }
  await Promise.all(pending);
  assert.deepEqual(order, ['a', 'b', 'c', 'a', 'b', 'c']);
  assert.equal(scheduler.activeCount, 0);
});

test('CPU pressure pauses launches, resets node window to base, allows other nodes, and ignores stale/invalid/reset samples', async (t) => {
  const clock = createClock();
  const { scheduler } = setup(t, { clock });

  // Expand node-a past base window 8 to 9 first.
  const baseLeases: Array<() => void> = [];
  for (let i = 1; i <= 8; i++) {
    baseLeases.push(await scheduler.acquire(ticket(`a${i}`, `p${i}`, 'node-a'), signal()));
  }
  const p9 = scheduler.acquire(ticket('a9', 'p9', 'node-a'), signal());
  clock.advance(5000);
  scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 20, available_bytes: 0 });
  const l9 = await p9;
  assert.equal(scheduler.status().nodes.find((n) => n.node_id === 'node-a')?.window, 9);

  // Fresh CPU >= 95% pauses new launches on node-a and resets window to base 8.
  clock.advance(5000);
  scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 98, available_bytes: 0 });
  const abort = new AbortController();
  const waitingCpu = scheduler.acquire(ticket('a10', 'p10', 'node-a'), abort.signal);
  assert.equal(scheduler.session('a10')?.reason, 'NODE_CPU_PRESSURE');
  assert.equal(scheduler.status().nodes.find((n) => n.node_id === 'node-a')?.window, 8);

  // Other healthy nodes continue admitting unaffected.
  const other = await scheduler.acquire(ticket('b1', 'pb1', 'node-b'), signal());
  assert.equal(scheduler.activeCount, 10);
  other();

  // CPU recovers < 95%, releasing two active tasks lets a10 enter at base window 8.
  clock.advance(5000);
  scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 40, available_bytes: 0 });
  baseLeases.pop()!();
  baseLeases.pop()!();
  const l10 = await waitingCpu;
  assert.equal(scheduler.session('a10')?.state, 'admitted');
  while (baseLeases.length) baseLeases.pop()!();
  l9();
  l10();

  // Stale (>= 15s), invalid, or generation-changed samples reset expanded window back to base 8.
  const gLeases: Array<() => void> = [];
  for (let i = 1; i <= 8; i++) {
    gLeases.push(await scheduler.acquire(ticket(`g${i}`, `pg${i}`, 'node-g'), signal()));
  }
  const p9g = scheduler.acquire(ticket('g9', 'pg9', 'node-g'), signal());
  clock.advance(5000);
  scheduler.sample('node-g', { received_at: clock.iso(), cpu_percent: 10, available_bytes: 0, generation: 1 });
  const s9 = await p9g;
  assert.equal(scheduler.status().nodes.find((n) => n.node_id === 'node-g')?.window, 9);
  clock.advance(16000);
  assert.equal(scheduler.status().nodes.find((n) => n.node_id === 'node-g')?.window, 8, 'stale sample resets window to base');
  scheduler.resetNode('node-g', 2);
  assert.equal(scheduler.status().nodes.find((n) => n.node_id === 'node-g')?.window, 8);
  while (gLeases.length) gLeases.pop()!();
  s9();
});

test('Exclusive runtime and legacy constraints never trigger spurious node window expansion', async (t) => {
  const clock = createClock();
  const { scheduler } = setup(t, { clock });
  const l1 = await scheduler.acquire(ticket('r1', 'p1', 'node-x', 'dsh', 'dsh:/shared-home'), signal());
  const l2 = await scheduler.acquire(ticket('r2', 'p2', 'node-x', 'claude', 'claude:/dir2'), signal());
  const abort = new AbortController();
  const sameRuntime = scheduler.acquire(ticket('r3', 'p3', 'node-x', 'dsh', 'dsh:/shared-home'), abort.signal);
  await tick();
  assert.equal(scheduler.session('r3')?.reason, 'AGENT_RUNTIME_BUSY');
  clock.advance(5000);
  scheduler.sample('node-x', { received_at: clock.iso(), cpu_percent: 10, available_bytes: 0 });
  await tick();
  assert.equal(
    scheduler.status().nodes.find((n) => n.node_id === 'node-x')?.window,
    8,
    'runtime-blocked waiter must not expand node window',
  );
  abort.abort();
  await assert.rejects(sameRuntime, { code: 'CANCELLED' });
  l1();
  l2();
});

test('Legacy policy migration preserves constraint strength without writing on read, rejects old configure, and supports safe rollback', async (t) => {
  const clock = createClock();

  // Case 1: Symmetric 10/10/10/10 -> imports max_active_tasks: 10, no legacy_constraints.
  {
    const db = new DatabaseSync(':memory:');
    const s = new ExecutionScheduler(db, { now: clock.now, monotonicNow: clock.monotonicNow, pumpIntervalMs: 60_000 });
    t.after(() => { s.close(); db.close(); });
    const legacy = {
      global_limit: 10,
      node_limit: 10,
      provider_limit: 10,
      project_limit: 10,
      max_queue: 256,
      cpu_pause_percent: 95,
      memory_reserve_mb: 32768,
      estimated_session_mb: 32768,
    };
    const serialized = JSON.stringify(legacy);
    db.prepare('INSERT INTO execution_policy VALUES(1,?,?)').run(7, serialized);
    const status = s.status();
    assert.equal(status.revision, 7);
    assert.equal(status.max_active_tasks, 10);
    assert.equal(status.legacy_constraints, null);
    assert.equal('memory_reserve_mb' in status.policy, false);
    assert.equal(
      db.prepare('SELECT policy_json FROM execution_policy WHERE id=1').get()!.policy_json,
      serialized,
      'reading status must not rewrite SQLite',
    );
  }

  // Case 2: Asymmetric 10/2/3/4 -> imports global 10 + legacy_constraints { node_limit: 2, provider_limit: 3, project_limit: 4 }.
  const { scheduler, db } = setup(t, {
    clock,
    legacy: { global_limit: 10, node_limit: 2, provider_limit: 3, project_limit: 4 },
  });
  const migrated = scheduler.status();
  assert.equal(migrated.max_active_tasks, 10);
  assert.deepEqual(migrated.legacy_constraints, { node_limit: 2, provider_limit: 3, project_limit: 4 });

  // Reject legacy configure cleanly with UPGRADE_REQUIRED and rejected outcome.
  assert.throws(
    () => scheduler.configure(1, { global_limit: 4, node_limit: 2, provider_limit: 2, project_limit: 2 }),
    (error) => {
      assert.equal((error as any).code, 'UPGRADE_REQUIRED');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  assert.equal(scheduler.policy().revision, 1);

  // Enforce legacy node_limit=2 even with healthy CPU samples (must not expand past legacy node_limit).
  const n1 = await scheduler.acquire(ticket('n1', 'p1', 'node-a', 'claude'), signal());
  const n2 = await scheduler.acquire(ticket('n2', 'p2', 'node-a', 'codex'), signal());
  const abortN3 = new AbortController();
  const n3 = scheduler.acquire(ticket('n3', 'p3', 'node-a', 'dsh'), abortN3.signal);
  await tick();
  assert.equal(scheduler.session('n3')?.reason, 'NODE_CAPACITY');
  assert.equal(scheduler.session('n3')?.constraint_source, 'legacy_node_limit');
  clock.advance(5000);
  scheduler.sample('node-a', { received_at: clock.iso(), cpu_percent: 5, available_bytes: 0 });
  await tick();
  assert.equal(scheduler.activeCount, 2, 'legacy node_limit still caps expansion');
  abortN3.abort();
  await assert.rejects(n3, { code: 'CANCELLED' });
  n1();
  n2();

  // Changing or clearing max_active_tasks preserves legacy_constraints until explicitly cleared.
  const lowered = scheduler.setLimit(1, { max_active_tasks: 3 });
  assert.equal(lowered.revision, 2);
  assert.equal(lowered.max_active_tasks, 3);
  assert.deepEqual(lowered.legacy_constraints, { node_limit: 2, provider_limit: 3, project_limit: 4 });

  // Transactional rollback writes global_limit=3 (never resurrects stale 10!).
  const downgraded = scheduler.downgradeToLegacyPolicy(2);
  assert.equal(downgraded.revision, 3);
  assert.equal(downgraded.policy.global_limit, 3);
  assert.equal(downgraded.policy.node_limit, 2);
  assert.equal(downgraded.policy.provider_limit, 3);
  assert.equal(downgraded.policy.project_limit, 3);

  // Re-migrate and remove legacy constraints permanently; clearing limit afterwards never resurrects them.
  const clearedLegacy = scheduler.setLimit(3, { clear_legacy_constraints: true });
  assert.equal(clearedLegacy.legacy_constraints, null);
  const clearedLimit = scheduler.setLimit(4, { max_active_tasks: null });
  assert.equal(clearedLimit.max_active_tasks, null);
  assert.equal(clearedLimit.legacy_constraints, null);

  // Restart with same DB -> removed legacy constraints stay removed.
  const restarted = new ExecutionScheduler(db, { now: clock.now, monotonicNow: clock.monotonicNow, pumpIntervalMs: 60_000 });
  t.after(() => restarted.close());
  assert.equal(restarted.policy().max_active_tasks, null);
  assert.equal(restarted.policy().legacy_constraints, null);
});

test('Recovered sessions after Host restart hold slots without double-counting and wake waiters on release', async (t) => {
  const { scheduler } = setup(t, { max_active_tasks: 2 });
  const release1 = scheduler.trackRecovered({
    id: 'durable-1',
    project_id: 'proj-1',
    node_id: 'remote-1',
    provider: 'claude',
    runtime: 'claude:/r1',
  });
  // Idempotent re-observation must not double-count.
  scheduler.trackRecovered({
    id: 'durable-1',
    project_id: 'proj-1',
    node_id: 'remote-1',
    provider: 'claude',
    runtime: 'claude:/r1',
  });
  const release2 = scheduler.trackRecovered({
    id: 'durable-2',
    project_id: 'proj-2',
    node_id: 'remote-2',
    provider: 'codex',
    runtime: 'codex:/r2',
  });
  assert.equal(scheduler.activeCount, 2);

  // New task must wait because recovered turns fill the limit of 2.
  const pending = scheduler.acquire(ticket('new-task', 'proj-3', 'remote-3'), signal());
  await tick();
  assert.equal(scheduler.session('new-task')?.state, 'queued');
  assert.equal(scheduler.session('new-task')?.reason, 'GLOBAL_CAPACITY');

  // Releasing recovered turn immediately admits queued work.
  release1();
  const newRelease = await pending;
  assert.equal(scheduler.activeCount, 2);
  newRelease();
  release2();
  assert.equal(scheduler.activeCount, 0);
});

test('Isolated frontend acceptance cannot change execution admission or connect server pools', () => {
  for (const method of [
    'nodes.ensure',
    'nodes.pool.configure',
    'nodes.pool.clear_legacy_limits',
    'scheduler.configure',
    'scheduler.limit.set',
    'connection_service.pool.configure',
    'connection_service.pools',
  ])
    assert.throws(() => previewRpcGuard('fixture', method, {}), { code: 'SCOPE_DENIED' });
});

test('Throwing inside onWait removes the waiting ticket and never leaks active capacity', async (t) => {
  const { scheduler } = setup(t, { max_active_tasks: 1, max_queue: 4 });
  const held = await scheduler.acquire(ticket('held', 'a'), signal());
  const abort = new AbortController();
  const boom = new Error('onWait listener exploded');
  await assert.rejects(
    scheduler.acquire(ticket('leaked', 'b'), abort.signal, () => {
      throw boom;
    }),
    (error) => error === boom,
  );
  assert.equal(scheduler.status().queued.length, 0);
  assert.equal(scheduler.activeCount, 1);
  abort.abort();
  held();
  await tick();
  assert.equal(scheduler.activeCount, 0);
  const next = await scheduler.acquire(ticket('reused', 'c'), signal());
  assert.equal(scheduler.activeCount, 1);
  next();
  assert.equal(scheduler.activeCount, 0);
});

test('Version conflict on setLimit is marked rejected and hot-path admissions record monotonic timing metrics', async (t) => {
  const { scheduler } = setup(t, { max_active_tasks: 2 });
  assert.throws(
    () => scheduler.setLimit(0, { max_active_tasks: 5 }),
    (error) => {
      assert.equal((error as any).code, 'VERSION_CONFLICT');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  for (let i = 0; i < 120; i++) {
    const release = await scheduler.acquire(ticket(`hot-${i}`, 'p', 'local'), signal());
    release();
  }
  const metrics = scheduler.status().metrics;
  assert.equal(metrics.total_admitted, 120);
  assert.ok(Number.isFinite(metrics.p95_wait_ms) && metrics.p95_wait_ms >= 0);
});
