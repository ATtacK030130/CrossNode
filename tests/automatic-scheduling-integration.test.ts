import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import type { Client } from 'ssh2';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { SshPool } from '../packages/coordinator/src/ssh-pool.ts';
import { requestErrorOutcome } from '../packages/contracts/src/request-outcome.ts';

class FakeSocket extends EventEmitter {
  ended = false;
  end() {
    if (!this.ended) {
      this.ended = true;
      this.emit('close');
    }
    return this;
  }
  destroy() {
    return this.end();
  }
}

async function setupBackend(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-auto-sched-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
    allowQuotaReads: false,
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const call = async (method: string, params: Record<string, unknown> = {}, requestId = randomUUID()) =>
    (
      (await backend.invoke({ api_version: '1', request_id: requestId, method, params })) as {
        data: any;
      }
    ).data;
  return { backend, host, call, fixture, directory };
}

test('Backend advertises automatic_execution_scheduling, defaults unlimited, rejects legacy writes, and supports nodes.pool.clear_legacy_limits', async (t) => {
  const f = await setupBackend(t);
  const caps = await f.call('system.capabilities');
  assert.equal(caps.features.automatic_execution_scheduling, true);

  const initial = await f.call('scheduler.status');
  assert.equal(initial.mode, 'automatic');
  assert.equal(initial.max_active_tasks, null);
  assert.equal(initial.effective_global_limit, null);

  // Legacy four-quota configure must fail explicitly without mutating DB.
  await assert.rejects(
    f.call('scheduler.configure', {
      expected_revision: 0,
      policy: { global_limit: 4, node_limit: 2, provider_limit: 2, project_limit: 2 },
    }),
    (error) => {
      assert.equal((error as any).code, 'UPGRADE_REQUIRED');
      assert.equal(requestErrorOutcome(error), 'rejected');
      return true;
    },
  );
  assert.equal((await f.call('scheduler.status')).revision, 0);

  // Set limit > 16 and clear back to unlimited.
  const set24 = await f.call('scheduler.limit.set', { expected_revision: 0, max_active_tasks: 24 });
  assert.equal(set24.revision, 1);
  assert.equal(set24.max_active_tasks, 24);
  const cleared = await f.call('scheduler.limit.set', { expected_revision: 1, max_active_tasks: null });
  assert.equal(cleared.revision, 2);
  assert.equal(cleared.max_active_tasks, null);

  // Register a remote node with a legacy custom 1-connection SSH pool row.
  await f.call('nodes.register', {
    id: 'remote-legacy',
    name: 'Legacy Pool Node',
    host: '10.1.2.3',
    port: 22,
    username: 'dev',
    host_key_sha256: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    remote_root: '/opt/crossnode',
    remote_node: '/usr/bin/node',
  });
  f.backend.db
    .prepare('INSERT INTO node_pool_policies VALUES(?,?,?)')
    .run(
      'remote-legacy',
      3,
      JSON.stringify({
        max_connections: 1,
        channels_per_connection: 4,
        min_idle: 0,
        idle_timeout_ms: 5000,
        queue_timeout_ms: 5000,
        max_queue: 10,
      }),
    );

  // Read-only poolStatus preserves max_connections=1 & channels_per_connection=4, enforces system keepalive/idle defaults, and flags role_conflict.
  const statusBefore = await f.call('nodes.pool.get', { node_id: 'remote-legacy' });
  assert.equal(statusBefore.revision, 3);
  assert.equal(statusBefore.policy.max_connections, 1);
  assert.equal(statusBefore.policy.channels_per_connection, 4);
  assert.equal(statusBefore.policy.idle_timeout_ms, 60000);
  assert.equal(statusBefore.policy.min_idle, 1);
  assert.deepEqual(statusBefore.legacy_limits, { max_connections: 1, channels_per_connection: 4 });
  assert.equal(statusBefore.role_conflict?.code, 'SSH_POOL_ROLE_CAPACITY');

  // Legacy pool configure RPCs must reject explicitly.
  await assert.rejects(
    f.call('nodes.pool.configure', {
      node_id: 'remote-legacy',
      expected_revision: 3,
      policy: { max_connections: 8, min_idle: 2, channels_per_connection: 16, idle_timeout_ms: 120000 },
    }),
    { code: 'UPGRADE_REQUIRED' },
  );
  await assert.rejects(
    f.call('connection_service.pool.configure', {
      server_id: 'remote-legacy',
      expected_revision: 3,
      policy: { max_connections: 8, min_idle: 2, channels_per_connection: 16, idle_timeout_ms: 120000 },
    }),
    { code: 'UPGRADE_REQUIRED' },
  );

  // Attach a synthetic live pool so we verify clearing updates it cleanly.
  const livePool = new SshPool(async () => new FakeSocket() as unknown as Client, statusBefore.policy);
  t.after(() => livePool.close());
  livePool.adopt(new FakeSocket() as unknown as Client, 'controller');
  (f.backend.nodes as any).pools.set('remote-legacy', livePool);

  // Trigger a role conflict error to confirm last_error is surfaced in diagnostics.
  const controllerLease = await livePool.acquire('proj', 'controller');
  await assert.rejects(livePool.acquire('proj', 'data'), { code: 'SSH_POOL_ROLE_CAPACITY' });
  assert.equal((await f.call('nodes.pool.get', { node_id: 'remote-legacy' })).last_error?.code, 'SSH_POOL_ROLE_CAPACITY');
  controllerLease.release();

  // One-time clear restores system defaults (3 connections, 8 channels) and removes role conflict.
  const clearedPool = await f.call('nodes.pool.clear_legacy_limits', {
    node_id: 'remote-legacy',
    expected_revision: 3,
  });
  assert.equal(clearedPool.revision, 4);
  assert.equal(clearedPool.legacy_limits, null);
  assert.equal(clearedPool.role_conflict, null);
  assert.equal(clearedPool.policy.max_connections, 3);
  assert.equal(clearedPool.policy.channels_per_connection, 8);
  assert.equal(livePool.policy.max_connections, 3);

  // Manual stop is exposed directly on nodes.list without calling nodes.pool.get.
  f.backend.nodes.disconnect('remote-legacy', true);
  const listed = await f.call('nodes.list');
  const nodeRow = listed.find((item: any) => item.id === 'remote-legacy');
  assert.equal(nodeRow.manually_stopped, true);
  assert.equal(nodeRow.lifecycle.state, 'stopped');
});

test('Host restart hydrates surviving durable turns into ExecutionScheduler before accepting new tasks and releases on settle', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const firstSessions = new Sessions(db, nodes);
  // Seed a surviving persisted remote durable turn and user limit = 1.
  firstSessions.scheduler.setLimit(0, { max_active_tasks: 1 });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    'durable-surviving',
    'proj-1',
    'remote-1',
    'grant-1',
    'claude',
    'key-1',
    'sha256:' + 'a'.repeat(64),
    JSON.stringify({ prompt: 'work' }),
    'running',
    null,
    null,
    now,
    now,
    '/opt/crossnode/run/durable-surviving',
  );
  db.prepare(
    `INSERT INTO session_durable_turns(session_id,node_id,record_json,binding_json,cursor_seq,cursor_offset,state,detached_by_restart,updated_at)
     VALUES(?,?,?,?,0,0,'pending',0,?)`,
  ).run('durable-surviving', 'remote-1', '{}', '{}', now);
  await firstSessions.close();

  // Restart Sessions against the same DB.
  const restarted = new Sessions(db, nodes);
  t.after(async () => {
    await restarted.close();
    nodes.close();
    db.close();
  });

  // Surviving durable turn occupies the 1 slot immediately upon startup!
  assert.equal(restarted.scheduler.activeCount, 1);
  assert.equal(restarted.scheduler.status().active[0]?.id, 'durable-surviving');
  assert.equal(restarted.scheduler.status().active[0]?.recovered, true);

  // Re-observing must never double-count.
  restarted.scheduler.trackRecovered({
    id: 'durable-surviving',
    project_id: 'proj-1',
    node_id: 'remote-1',
    provider: 'claude',
    runtime: 'claude:/opt/crossnode/run/durable-surviving',
  });
  assert.equal(restarted.scheduler.activeCount, 1);

  // A new task must queue behind the surviving turn instead of exceeding limit 1.
  const queuedTask = restarted.scheduler.acquire(
    { id: 'after-restart', project_id: 'proj-2', node_id: 'local', provider: 'codex', runtime: 'codex:/local' },
    new AbortController().signal,
  );
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(restarted.scheduler.session('after-restart')?.state, 'queued');
  assert.equal(restarted.scheduler.session('after-restart')?.reason, 'GLOBAL_CAPACITY');

  // Finishing the recovered turn releases its slot and wakes the queued task.
  (restarted as any).finish('durable-surviving', 'succeeded', { exit_code: 0 });
  const releaseNext = await queuedTask;
  assert.equal(restarted.scheduler.activeCount, 1);
  assert.equal(restarted.scheduler.status().active[0]?.id, 'after-restart');
  releaseNext();
  assert.equal(restarted.scheduler.activeCount, 0);
});

test('ConversationRuntimes concurrent trimming evicts exactly 2 of 8 idle workers for 2 concurrent reservations and retries on failed retirement', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const runtimes = new ConversationRuntimes(nodes);
  t.after(async () => {
    await runtimes.close();
    nodes.close();
    db.close();
  });

  const internal = runtimes as any;
  const makeEntry = (key: string, idleAt: number) => ({
    key,
    idleAt,
    provider: 'codex',
    alive: true,
    active: undefined,
    preparing: false,
    closing: false,
    mcpMaintenance: false,
    idleRetirement: undefined,
    host: { shutdownHooks: new Set() },
    shutdown: async () => {},
  });

  // Scenario 1: 8 idle workers, 2 new reservations, target capacity 8 -> exactly 2 evicted!
  for (let i = 1; i <= 8; i++) internal.entries.set('idle-' + i, makeEntry('idle-' + i, i * 100));
  internal.capacityReservations.add('new-1');
  internal.capacityReservations.add('new-2');

  const dropped: string[] = [];
  internal.drop = async (entry: any) => {
    await new Promise((r) => setTimeout(r, 25));
    dropped.push(entry.key);
    internal.entries.delete(entry.key);
  };

  await Promise.all([
    internal.trimResidentCapacity(8),
    internal.trimResidentCapacity(8),
  ]);
  assert.deepEqual(dropped.sort(), ['idle-1', 'idle-2'], 'must evict exactly 2 oldest idle workers, not 4');
  assert.equal(internal.entries.size, 6);

  // Scenario 2: If an in-flight retirement fails (e.g. target got new input), the concurrent trimmer recalculates and evicts a replacement victim.
  internal.entries.clear();
  internal.capacityReservations.clear();
  dropped.length = 0;
  for (let i = 1; i <= 4; i++) internal.entries.set('r-' + i, makeEntry('r-' + i, i * 100));
  internal.capacityReservations.add('incoming-a');
  internal.capacityReservations.add('incoming-b');

  internal.drop = async (entry: any) => {
    await new Promise((r) => setTimeout(r, 20));
    if (entry.key === 'r-1') {
      // Simulate new input preventing retirement of r-1.
      entry.active = { id: 'live-turn' };
      return;
    }
    dropped.push(entry.key);
    internal.entries.delete(entry.key);
  };

  await Promise.all([
    internal.trimResidentCapacity(4),
    internal.trimResidentCapacity(4),
  ]);
  assert.deepEqual(dropped.sort(), ['r-2', 'r-3'], 'failed retirement must trigger replacement eviction to meet target');
  assert.equal(internal.entries.size, 2);
});

test('TeamService availableSlots separates running executions from queue budget', async (t) => {
  const f = await setupBackend(t);
  const availableSlots = f.backend.teamService.scheduler.ports.availableSlots;
  const maxQueue = f.backend.sessions.scheduler.policy().policy.max_queue;
  assert.equal(availableSlots(), maxQueue);

  // Simulate 5 running admitted sessions (present in both live and scheduler.active).
  const releases: Array<() => void> = [];
  for (let i = 0; i < 5; i++) {
    const id = 'running-' + i;
    const release = await f.backend.sessions.scheduler.acquire(
      { id, project_id: 'p-' + i, node_id: 'node-' + i, provider: 'claude', runtime: id },
      new AbortController().signal,
    );
    releases.push(release);
    (f.backend.sessions.live as any).set(id, { node_id: 'node-' + i });
  }
  assert.equal(availableSlots(), maxQueue, 'active admitted executions must not double-deduct team queue slots');

  // Add 3 unadmitted (queued/preparing) entries -> reduces queue budget by exactly 3.
  for (let i = 0; i < 3; i++) {
    (f.backend.sessions.live as any).set('queued-' + i, { node_id: 'node-q' });
  }
  assert.equal(availableSlots(), maxQueue - 3);

  for (let i = 0; i < 3; i++) f.backend.sessions.live.delete('queued-' + i);
  for (let i = 0; i < 5; i++) f.backend.sessions.live.delete('running-' + i);
  for (const r of releases) r();
});
