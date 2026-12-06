import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  describeQueueBlocker,
  queueWaitLabel,
  type QueueBlocker,
} from '../packages/workbench/src/lib-connections.ts';

const lease = (owner: string, key = 'phys:primary', checkout = 'primary') => ({
  physical_checkout_key: key,
  project_id: 'proj-1',
  checkout_id: checkout,
  checkout_generation: 1,
  owner_kind: 'session' as const,
  owner_id: owner,
});

function claimFor(leases: CheckoutLeases, owner: string) {
  return () => {
    const res = leases.tryAcquire(lease(owner));
    return res.ok
      ? { ok: true as const, lease_epoch: res.lease.lease_epoch }
      : {
          ok: false as const,
          reason: res.reason,
          source: 'checkout_write_lease' as const,
          holder: {
            owner_kind: res.holder.owner_kind,
            owner_id: res.holder.owner_id,
            checkout_id: res.holder.checkout_id,
            lease_state: res.holder.state,
            drain_reason: res.holder.drain_reason,
            since: res.holder.acquired_at,
          },
        };
  };
}

function insertSession(db: DatabaseSync, id: string, status: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'proj-1', 'local', 'grant-' + id, 'claude', 'key-' + id, 'sha256:x', '{}', status, now, now);
}

test('queued tickets expose the lease holder that blocks them', async () => {
  const db = new DatabaseSync(':memory:');
  const leases = new CheckoutLeases(db);
  const scheduler = new ExecutionScheduler(db, { pumpIntervalMs: 60_000 });
  const abort = new AbortController();
  try {
    // An external (non-scheduler) owner holds the lease: the claim reports it.
    assert.equal(leases.tryAcquire(lease('sess-holder')).ok, true);
    let waitReason = '';
    const waiter = scheduler.acquire(
      {
        id: 'sess-waiter',
        project_id: 'proj-1',
        node_id: 'local',
        provider: 'antigravity',
        runtime: 'antigravity:dir-w',
        checkout_physical_key: 'phys:primary',
        checkout_access: 'write',
        tryClaimCheckoutLease: claimFor(leases, 'sess-waiter'),
      },
      abort.signal,
      (reason) => {
        waitReason = reason;
      },
    );
    assert.equal(waitReason, 'CHECKOUT_WRITE_LEASE_BUSY');
    const queued = scheduler.session('sess-waiter');
    assert.equal(queued?.state, 'queued');
    assert.equal(queued?.blocked_by?.owner_id, 'sess-holder');
    assert.equal(queued?.blocked_by?.checkout_id, 'primary');
    assert.equal(queued?.blocked_by?.lease_state, 'active');
    assert.equal(scheduler.status().queued[0]?.blocked_by?.owner_id, 'sess-holder');

    // Draining is reported as such, then release admits the waiter and clears the holder.
    leases.beginDrain('phys:primary', 'sess-holder', 'awaiting:host_quiescent');
    scheduler.wake();
    assert.equal(scheduler.session('sess-waiter')?.reason, 'CHECKOUT_LEASE_DRAINING');
    assert.equal(scheduler.session('sess-waiter')?.blocked_by?.lease_state, 'draining');
    leases.completeRelease('phys:primary', 'sess-holder', {
      grant_revoked: true,
      host_quiescent: true,
      worker_stopped_or_reconciled: true,
    });
    scheduler.wake();
    const release = await waiter;
    assert.deepEqual(scheduler.session('sess-waiter'), {
      state: 'admitted',
      reason: null,
      blocked_by: null,
    });
    release();
  } finally {
    abort.abort();
    scheduler.close();
  }
});

test('an admitted writer is reported as the holder of the same checkout', async () => {
  const db = new DatabaseSync(':memory:');
  const scheduler = new ExecutionScheduler(db, { pumpIntervalMs: 60_000 });
  const abort = new AbortController();
  try {
    const base = {
      project_id: 'proj-1',
      node_id: 'local',
      provider: 'claude',
      checkout_physical_key: 'phys:primary',
      checkout_access: 'write' as const,
    };
    const first = await scheduler.acquire({ ...base, id: 'sess-a', runtime: 'claude:a' }, abort.signal);
    void scheduler.acquire({ ...base, id: 'sess-b', runtime: 'claude:b' }, abort.signal).catch(() => {});
    const queued = scheduler.session('sess-b');
    assert.equal(queued?.reason, 'CHECKOUT_WRITE_LEASE_BUSY');
    assert.equal(queued?.blocked_by?.owner_id, 'sess-a');
    assert.equal(queued?.blocked_by?.owner_kind, 'session');
    first();
  } finally {
    abort.abort();
    scheduler.close();
  }
});

test('settled checkout leases are released automatically; unknown or running owners are kept', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const sessions = new Sessions(db, nodes);
  const leases = new CheckoutLeases(db);
  sessions.checkoutLeases = leases;
  t.after(async () => {
    await sessions.close();
    nodes.close();
  });

  insertSession(db, 'sess-done', 'succeeded');
  insertSession(db, 'sess-unknown', 'unknown');
  insertSession(db, 'sess-running', 'running');
  insertSession(db, 'sess-busy-host', 'cancelled');
  assert.equal(leases.tryAcquire(lease('sess-done', 'phys:a', 'a')).ok, true);
  leases.beginDrain('phys:a', 'sess-done', 'awaiting:host_quiescent');
  assert.equal(leases.tryAcquire(lease('sess-unknown', 'phys:b', 'b')).ok, true);
  assert.equal(leases.tryAcquire(lease('sess-running', 'phys:c', 'c')).ok, true);
  assert.equal(leases.tryAcquire(lease('sess-missing', 'phys:d', 'd')).ok, true);
  assert.equal(leases.tryAcquire(lease('sess-busy-host', 'phys:e', 'e')).ok, true);
  leases.beginDrain('phys:e', 'sess-busy-host', 'awaiting:host_quiescent');

  // The turn that drained phys:e still has an in-flight Crossnode mutation on
  // its Host. A background command (dev server) alone never pins the lease.
  let mutating = true;
  const fakeHost = {
    closed: false,
    isCheckoutBusy: () => mutating,
    runningCommandsForCheckout: () => 1,
  };
  (sessions as unknown as { drainingLeaseHosts: Map<string, unknown> }).drainingLeaseHosts.set(
    'phys:e\u0000sess-busy-host',
    fakeHost,
  );

  assert.equal(sessions.releaseSettledCheckoutLeases(), 2);
  const remaining = () => leases.list().map((l) => l.owner_id).sort();
  assert.deepEqual(remaining(), ['sess-busy-host', 'sess-running', 'sess-unknown']);

  mutating = false;
  assert.equal(sessions.releaseSettledCheckoutLeases(), 1);
  assert.deepEqual(remaining(), ['sess-running', 'sess-unknown']);

  // Idempotent: nothing else is eligible.
  assert.equal(sessions.releaseSettledCheckoutLeases(), 0);
});

test('queue labels name the blocking conversation and offer the right action', () => {
  setLocale('zh-CN');
  const blocker: QueueBlocker = {
    owner_kind: 'session',
    owner_id: 'sess-holder',
    checkout_id: 'primary',
    lease_state: 'active',
    drain_reason: null,
    since: new Date(Date.now() - 125_000).toISOString(),
    session_status: 'running',
    conversation_id: 'conv-1',
    conversation_title: 'Antigravity 插话机制分析',
    needs_owner_reconcile: false,
  };
  const busy = { state: 'queued', reason: 'CHECKOUT_WRITE_LEASE_BUSY', blocker };
  assert.equal(queueWaitLabel(busy, '等待资源'), '等待「Antigravity 插话机制分析」释放工作区');
  const view = describeQueueBlocker(busy, Date.parse(blocker.since!) + 125_000);
  assert.equal(view?.canStop, true);
  assert.equal(view?.canReconcile, false);
  assert.match(view!.detail, /2 分 5 秒/);

  // Without a blocker the reason itself is still mapped (no more generic fallback).
  assert.equal(queueWaitLabel({ state: 'queued', reason: 'CHECKOUT_WRITE_LEASE_BUSY' }, '等待资源'), '等待工作区空闲');
  assert.equal(queueWaitLabel({ state: 'queued', reason: 'SOMETHING_NEW' }, '等待资源'), '等待资源');

  const unknownOwner = {
    state: 'queued',
    reason: 'CHECKOUT_LEASE_DRAINING',
    blocker: { ...blocker, lease_state: 'draining' as const, session_status: 'unknown', needs_owner_reconcile: true },
  };
  const reconcile = describeQueueBlocker(unknownOwner);
  assert.equal(reconcile?.canReconcile, true);
  assert.equal(reconcile?.canStop, false);
  assert.equal(queueWaitLabel(unknownOwner, '等待资源'), '工作区待你确认释放');

  setLocale('en');
  assert.equal(
    queueWaitLabel(busy, 'Waiting for resources'),
    'Waiting for "Antigravity 插话机制分析" to release the workspace',
  );
  setLocale('zh-CN');
});
