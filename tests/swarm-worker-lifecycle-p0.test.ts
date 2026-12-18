import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { SwarmService, type SwarmTurnDispatchContext } from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore } from '../packages/swarm/src/index.ts';

function createP0Harness(t: TestContext) {
  let now = Date.parse('2026-12-17T08:00:00.000Z');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      runtime_directory TEXT
    );
    CREATE TABLE IF NOT EXISTS session_durable_turns (
      session_id TEXT PRIMARY KEY,
      state TEXT NOT NULL
    );
  `);
  const opsDb = new DatabaseSync(':memory:');
  opsDb.exec(`
    CREATE TABLE operations (
      id TEXT PRIMARY KEY,
      grant_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      status TEXT NOT NULL,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE reconciliations (
      operation_id TEXT PRIMARY KEY
    );
  `);

  const store = new SwarmStore(db, { now: () => new Date(now).toISOString() });
  const checkoutLeases = new CheckoutLeases(db);
  const scheduler = new ExecutionScheduler(db, {
    now: () => now,
    monotonicNow: () => now,
    pumpIntervalMs: 60_000,
  });

  const grants: Grant[] = [];
  const grantsById = new Map<string, Grant>();
  const liveSessions = new Map<string, { status: string }>();
  const closedConversations: string[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  let grantSeq = 0;

  const mockHost = {
    closed: false,
    maintenance: false,
    config: {
      workspace: { id: 'proj_p0', root: 'D:/tmp/swarm-p0' },
      state_dir: 'D:/tmp/swarm-p0-state',
      grants,
    },
    files: { root: 'D:/tmp/swarm-p0', rootIdentity: 'mock_p0' },
    store: {
      db: opsDb,
      revoke: () => {},
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const profiles = new Map([
    [
      'prof_claude',
      {
        id: 'prof_claude',
        provider: 'claude' as const,
        node_id: 'local',
        model: 'opus',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
  ]);

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (id: string) => {
        const p = profiles.get(id);
        if (!p) throw new Error(`missing profile ${id}`);
        return p as never;
      },
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn intercepts sessions.create');
      },
      cancel: (sid: string) => ({ id: sid, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
      live: liveSessions as never,
      conversationRuntimes: {
        interjectionCapabilityForSession: () => ({ supported: false, reason: 'none' }),
        interjectForSession: async () => ({ status: 'rejected', delivery: 'none', reason: 'none' }) as never,
        closeConversation: async (conversationId: string) => {
          closedConversations.push(conversationId);
        },
      },
    },
    checkoutLeases,
    scheduler,
    issueGrant: async (input) => {
      grantSeq += 1;
      const g: Grant = {
        id: `grant_p0_${grantSeq}`,
        token_hash: '0'.repeat(64),
        workspace_id: input.project_id,
        session_id: input.session_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        command_profiles: input.command_profiles,
        browser_ids: input.browser_ids,
        visual_origins: input.visual_origins,
        artifact_ids: input.artifact_ids,
        approval_tools: input.approval_tools,
        expires_at: new Date(now + 3_600_000).toISOString(),
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
      };
      grants.push(g);
      grantsById.set(g.id, g);
      return { id: g.id };
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'opus',
      reasoning_effort: 'high',
    }),
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      is_git: true,
      branch: 'main',
      head_oid: 'a'.repeat(40),
      tree_oid: 'a'.repeat(40),
      dirty_files: [],
    }),
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
    nowMs: () => now,
  });

  t.after(() => {
    service.close();
    scheduler.close();
    db.close();
    opsDb.close();
  });

  return {
    db,
    opsDb,
    store,
    service,
    checkoutLeases,
    scheduler,
    liveSessions,
    closedConversations,
    dispatched,
    getGrant: (id: string) => {
      const g = grantsById.get(id);
      assert.ok(g, `grant ${id} missing`);
      return g;
    },
  };
}

test('P0: canHibernateWorkerRuntime allows idle/killed Swarm workers and blocks active/unsettled ones without touching normal conversations', async (t) => {
  const h = createP0Harness(t);

  // Unknown non-Swarm conversation returns null (caller falls through to Conversations.canHibernateRuntime).
  assert.equal(h.service.canHibernateWorkerRuntime({ conversationId: 'conv_missing' }), null);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_p0',
    host_conversation_id: 'conv_host_1',
    prompt: 'P0 hibernation test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_p0_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  // Host coordinator conversation must return null so normal Conversations.canHibernateRuntime handles it.
  assert.equal(h.service.canHibernateWorkerRuntime({ conversationId: 'conv_host_1' }), null);

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordDispatch = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordDispatch.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_w1',
    name: 'worker-a',
    brief: 'Run round 1 work',
    permission: 'workspace_full',
    workspace: 'inherit',
  });

  const workerBefore = h.store.getMember(swarmId, 'worker-a');
  // Queued worker with scheduled wake must be denied.
  const queuedDecision = h.service.canHibernateWorkerRuntime({
    conversationId: workerBefore.conversation_id,
  });
  assert.equal(queuedDecision?.allowed, false);
  assert.equal(queuedDecision?.reason, 'swarm_wake_scheduled');

  // Dispatch and run turn -> active session must deny hibernation.
  await h.service.dispatchMemberTurn(swarmId, 'worker-a');
  const wDispatch = h.dispatched.find((d) => d.member.name === 'worker-a')!;
  const workingDecision = h.service.canHibernateWorkerRuntime({
    conversationId: workerBefore.conversation_id,
    sessionId: wDispatch.session_id,
  });
  assert.equal(workingDecision?.allowed, false);
  assert.equal(workingDecision?.reason, 'swarm_turn_active');

  // Settle turn -> waiting idle worker is now eligible for hibernation.
  await h.service.settleTurn(swarmId, 'worker-a', wDispatch.session_id, wDispatch.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
    native_session_id: 'nat_w1',
  });
  const idleDecision = h.service.canHibernateWorkerRuntime({
    conversationId: workerBefore.conversation_id,
    sessionId: wDispatch.session_id,
  });
  assert.deepEqual(idleDecision, { allowed: true, reason: 'swarm_worker_idle' });

  // Unsettled host operation on the worker's grant must block hibernation.
  h.opsDb
    .prepare(
      `INSERT INTO operations(id, grant_id, tool, status, created_at, updated_at)
       VALUES('op_1', ?, 'commands_exec', 'running', '2026-12-17T08:00:00.000Z', '2026-12-17T08:00:00.000Z')`,
    )
    .run(wDispatch.grant_id);
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerBefore.conversation_id,
      sessionId: wDispatch.session_id,
    }),
    { allowed: false, reason: 'operation_unsettled' },
  );
  h.opsDb.prepare(`UPDATE operations SET status = 'succeeded' WHERE id = 'op_1'`).run();

  // Active checkout write lease owned by the worker session must block hibernation.
  h.checkoutLeases.tryAcquire({
    physical_checkout_key: 'phys_p0',
    project_id: 'proj_p0',
    checkout_id: 'primary',
    checkout_generation: 1,
    owner_kind: 'session',
    owner_id: wDispatch.session_id,
  });
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerBefore.conversation_id,
      sessionId: wDispatch.session_id,
    }),
    { allowed: false, reason: 'checkout_lease_active' },
  );
  h.checkoutLeases.completeRelease('phys_p0', wDispatch.session_id, {
    grant_revoked: true,
    host_quiescent: true,
    worker_stopped_or_reconciled: true,
  });

  // Pending durable turn recovery must block hibernation.
  h.db
    .prepare(`INSERT INTO session_durable_turns(session_id, state) VALUES(?, 'pending')`)
    .run(wDispatch.session_id);
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerBefore.conversation_id,
      sessionId: wDispatch.session_id,
    }),
    { allowed: false, reason: 'runtime_recovery_pending' },
  );
  h.db.prepare(`DELETE FROM session_durable_turns WHERE session_id = ?`).run(wDispatch.session_id);

  // Killing the worker closes its idle runtime and marks it eligible as swarm_worker_killed.
  await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'kill_w1',
    target_name: 'worker-a',
  });
  assert.deepEqual(h.closedConversations, [workerBefore.conversation_id]);
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerBefore.conversation_id,
      sessionId: wDispatch.session_id,
    }),
    { allowed: true, reason: 'swarm_worker_killed' },
  );
});

test('P0: warmPoolEvictionScore downgrades standby prior-round waiting workers below idle chats and ConversationRuntimes actually evicts them', async (t) => {
  const h = createP0Harness(t);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_p0',
    host_conversation_id: 'conv_host_2',
    prompt: 'Round 2 eviction test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_p0_2',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordDispatch = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordDispatch.grant_id);

  // Spawn two workers: old-worker (from round 1) and active-worker (referenced by round 2 workstream).
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_old',
    name: 'old-worker',
    brief: 'Round 1 task',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_active',
    name: 'active-worker',
    brief: 'Round 2 task',
    permission: 'read_only',
    workspace: 'inherit',
  });

  // Settle both workers into idle waiting state.
  for (const name of ['old-worker', 'active-worker']) {
    await h.service.dispatchMemberTurn(swarmId, name);
    const d = h.dispatched.find((x) => x.member.name === name)!;
    await h.service.settleTurn(swarmId, name, d.session_id, d.grant_id, SWARM_COORDINATOR_NAME, {
      outcome: 'succeeded',
      native_session_id: `nat_${name}`,
    });
  }

  // Round 2 overview only references active-worker.
  await h.service.invoke(coordGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_round2',
    workstreams: [
      { id: 'ws-r2', title: 'Round 2 work', owner: 'active-worker', status: 'in_progress' },
    ],
  });

  const oldWorker = h.store.getMember(swarmId, 'old-worker');
  const activeWorker = h.store.getMember(swarmId, 'active-worker');

  const scoreActive = h.service.warmPoolEvictionScore(activeWorker.conversation_id);
  const scoreChat = h.service.warmPoolEvictionScore('ordinary_chat');
  const scoreStandby = h.service.warmPoolEvictionScore(oldWorker.conversation_id);
  assert.ok(scoreActive > scoreChat, `expected active (${scoreActive}) > ordinary chat (${scoreChat})`);
  assert.ok(scoreChat > scoreStandby, `expected ordinary chat (${scoreChat}) > standby (${scoreStandby})`);

  // Wire a real ConversationRuntimes pool with SwarmService hibernation & eviction score
  // and verify the standby sconv_* resident runtime is actually evicted!
  const pool = new ConversationRuntimes({ config: () => undefined, live: new Map() } as never);
  const internal = pool as unknown as {
    entries: Map<string, Record<string, unknown>>;
    trimResidentCapacity: (maxEntries: number) => Promise<void>;
  };
  const droppedKeys: string[] = [];
  pool.canHibernateRuntime = (input) =>
    h.service.canHibernateWorkerRuntime(input) ?? { allowed: true, reason: 'ordinary_chat_idle' };
  pool.warmPoolEvictionScore = (cid) => h.service.warmPoolEvictionScore(cid);

  const addLocalEntry = (key: string, sessionId: string) => {
    const entry = {
      key,
      node: 'local',
      provider: 'claude',
      directory: 'D:/tmp/swarm-p0',
      lease: 'lease',
      durable: false,
      alive: true,
      preparing: false,
      closing: false,
      transportLost: false,
      idleAt: 1000,
      lastSessionId: sessionId,
      completedNativeId: `nat_${key}`,
      host: { shutdownHooks: new Set() },
      shutdown: () => {},
      readyReject: () => {},
      transport: {
        close: async () => {
          droppedKeys.push(key);
        },
      },
    };
    internal.entries.set(key, entry);
  };

  const oldDispatch = h.dispatched.find((x) => x.member.name === 'old-worker')!;
  const activeDispatch = h.dispatched.find((x) => x.member.name === 'active-worker')!;
  addLocalEntry(oldWorker.conversation_id, oldDispatch.session_id);
  addLocalEntry('ordinary_chat', 'sess_chat');
  addLocalEntry(activeWorker.conversation_id, activeDispatch.session_id);

  // Trim to capacity 2 -> standby prior-round worker must be evicted first, NOT ordinary chat or active worker!
  await internal.trimResidentCapacity(2);
  assert.equal(internal.entries.has(oldWorker.conversation_id), false, 'standby worker runtime must be evicted');
  assert.equal(internal.entries.has('ordinary_chat'), true, 'ordinary chat must stay warmer than standby worker');
  assert.equal(internal.entries.has(activeWorker.conversation_id), true, 'current-round worker must stay warm');
  assert.deepEqual(droppedKeys, [oldWorker.conversation_id]);

  internal.entries.clear();
  await pool.close();
});

test('P0: swarm.shutdown closes idle worker runtimes without closing host coordinator conversation', async (t) => {
  const h = createP0Harness(t);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_p0',
    host_conversation_id: 'conv_host_3',
    prompt: 'Shutdown cleanup test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_p0_3',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordDispatch = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordDispatch.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_sd',
    name: 'worker-sd',
    brief: 'Worker for shutdown test',
    permission: 'read_only',
    workspace: 'inherit',
  });
  const worker = h.store.getMember(swarmId, 'worker-sd');

  await h.service.ownerInvoke('swarm.shutdown', {
    swarm_id: swarmId,
    idempotency_key: 'shutdown_p0_3',
    reason: 'done',
    force: true,
  });

  assert.ok(h.closedConversations.includes(worker.conversation_id), 'worker runtime must be closed on shutdown');
  assert.ok(!h.closedConversations.includes('conv_host_3'), 'host coordinator conversation must NOT be closed on shutdown');
});

test('P0 regression: cancel_turn + late settleTurn + reuse and failed worker rolled-back seq remain eligible to hibernate; foreign sessionId is denied', async (t) => {
  const h = createP0Harness(t);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_p0',
    host_conversation_id: 'conv_host_4',
    prompt: 'P0 regression test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_p0_4',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordDispatch = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordDispatch.grant_id);

  // 1. Spawn, dispatch, cancel_turn, late settleTurn(cancelled), then reuse & succeed -> must allow hibernation.
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_cancel_reuse',
    name: 'worker-cancel',
    brief: 'Initial task',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-cancel');
  const firstTurn = h.dispatched.find((d) => d.member.name === 'worker-cancel')!;
  const workerCancel = h.store.getMember(swarmId, 'worker-cancel');

  // Foreign sessionId must not pass hibernation check.
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerCancel.conversation_id,
      sessionId: 'foreign_session_id',
    }),
    { allowed: false, reason: 'swarm_turn_active' },
  );

  await h.service.invoke(coordGrant, 'swarm_cancel_turn', {
    idempotency_key: 'cancel_w1',
    target_name: 'worker-cancel',
    reason: 'cancelling round 1',
  });
  // Simulate late done callback after cancel cleared active_grant_id.
  await h.service.settleTurn(
    swarmId,
    'worker-cancel',
    firstTurn.session_id,
    firstTurn.grant_id,
    SWARM_COORDINATOR_NAME,
    { outcome: 'cancelled' },
  );

  // Reuse same worker via directed post, run & succeed.
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'reuse_w1',
    kind: 'directive',
    body: 'New task for worker-cancel',
    mentions: ['worker-cancel'],
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-cancel');
  const secondTurn = h.dispatched.filter((d) => d.member.name === 'worker-cancel').at(-1)!;
  await h.service.settleTurn(
    swarmId,
    'worker-cancel',
    secondTurn.session_id,
    secondTurn.grant_id,
    SWARM_COORDINATOR_NAME,
    { outcome: 'succeeded', native_session_id: 'nat_reuse_2' },
  );

  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerCancel.conversation_id,
      sessionId: secondTurn.session_id,
    }),
    { allowed: true, reason: 'swarm_worker_idle' },
  );
  // Foreign sessionId when worker is idle must be denied with runtime_context_unconfirmed.
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: workerCancel.conversation_id,
      sessionId: 'foreign_session_id',
    }),
    { allowed: false, reason: 'runtime_context_unconfirmed' },
  );

  // 2. Failed worker whose delivered_seq rolled back below pending_wake_seq must still be hibernatable.
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_fail',
    name: 'worker-fail',
    brief: 'Task that fails',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-fail');
  const failTurn = h.dispatched.find((d) => d.member.name === 'worker-fail')!;
  await h.service.settleTurn(
    swarmId,
    'worker-fail',
    failTurn.session_id,
    failTurn.grant_id,
    SWARM_COORDINATOR_NAME,
    { outcome: 'failed' },
  );
  const failedMember = h.store.getMember(swarmId, 'worker-fail');
  assert.equal(failedMember.member_state, 'failed');
  assert.ok(failedMember.pending_wake_seq > failedMember.delivered_seq);
  assert.deepEqual(
    h.service.canHibernateWorkerRuntime({
      conversationId: failedMember.conversation_id,
      sessionId: failTurn.session_id,
    }),
    { allowed: true, reason: 'swarm_worker_inactive' },
  );
});
