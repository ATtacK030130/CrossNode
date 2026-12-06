import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import type { NativeInterjectionCapability, NativeInterjectionResult } from '../packages/agent-host/src/native-interjection.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { compareRuntimeCompatibility } from '../packages/coordinator/src/runtime-compatibility.ts';
import type { RuntimeCompatibilitySnapshot } from '../packages/coordinator/src/runtime-compatibility.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmStore,
  resolveContextTransfer,
} from '../packages/swarm/src/index.ts';
import {
  SwarmService,
  readCheckoutWorkspaceSnapshot,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';

interface FakeOp {
  id: string;
  grant_id: string;
  tool: string;
  status: string;
  created_at: string;
  updated_at: string;
  result: unknown;
}

function createBatchBHarness() {
  const db = new DatabaseSync(':memory:');
  const opsDb = new DatabaseSync(':memory:');
  opsDb.exec(`CREATE TABLE operations(id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, created_at TEXT NOT NULL)`);
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const ops = new Map<string, FakeOp>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  const cancelledSessions: string[] = [];
  let grantSeq = 0;

  let interjectCapFn: (sid: string) => NativeInterjectionCapability = () => ({ supported: true });
  let interjectFn: (sid: string, input: { id: string; text: string }) => Promise<NativeInterjectionResult> =
    async () => ({ status: 'accepted', delivery: 'current_turn', native_message_id: 'nm_1' });
  let forkEligibilityFn: (sid: string, boundary?: 'after') => {
    allowed: boolean;
    reason: string | null;
    message: string | null;
  } = () => ({ allowed: true, reason: null, message: null });

  const addOp = (op: FakeOp) => {
    ops.set(op.id, op);
    opsDb
      .prepare('INSERT OR REPLACE INTO operations(id, grant_id, created_at) VALUES(?,?,?)')
      .run(op.id, op.grant_id, op.created_at);
  };

  const mockHost = {
    config: {
      workspace: { id: 'proj_1', root: 'D:/tmp/proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-batchb-state',
      grants,
    },
    store: {
      revoke: () => {},
      localGet: (opId: string) => {
        const found = ops.get(opId);
        if (!found) throw new Error('NOT_FOUND');
        return found;
      },
      reconciliation: () => null,
      db: opsDb,
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const profiles = new Map([
    [
      'prof_claude',
      { id: 'prof_claude', provider: 'claude' as const, node_id: 'local', model: 'claude-opus-4-6', reasoning_effort: 'high', revision: 1 },
    ],
    [
      'prof_codex_us8',
      { id: 'prof_codex_us8', provider: 'codex' as const, node_id: 'us8', model: 'gpt-5.4', reasoning_effort: 'high', revision: 1 },
    ],
    [
      'prof_agy',
      { id: 'prof_agy', provider: 'antigravity' as const, node_id: 'local', model: 'gemini-4-neon', reasoning_effort: 'high', revision: 1 },
    ],
    [
      'prof_dsh',
      { id: 'prof_dsh', provider: 'dsh' as const, node_id: 'local', model: 'deepseek-reasoner', reasoning_effort: 'high', revision: 1 },
    ],
  ]);

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (id: string) => profiles.get(id) as ReturnType<SwarmService['ports']['profiles']['get']>,
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn intercepts sessions.create');
      },
      cancel: (sid: string) => {
        cancelledSessions.push(sid);
        return { id: sid, status: 'cancelled' } as never;
      },
      get: () => ({ id: 's' }) as never,
      forkEligibility: (sid: string, boundary?: 'after') => forkEligibilityFn(sid, boundary),
    },
    resolveHostConversation: (convId: string) => {
      if (convId === 'conv_agy') return { agent_profile_id: 'prof_agy', checkout_id: 'primary', model: 'gemini-4-neon' };
      if (convId === 'conv_dsh') return { agent_profile_id: 'prof_dsh', checkout_id: 'primary', model: 'deepseek-reasoner' };
      return { agent_profile_id: 'prof_claude', checkout_id: 'primary', model: 'claude-opus-4-6', reasoning_effort: 'high' };
    },
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      is_git: true,
      branch: 'main',
      head_oid: 'abc1234',
      tree_oid: 'tree_oid_v1',
      dirty_files: [{ path: 'src/auth.ts', status: 'M ', hash: 'blob_1' }],
    }),
    issueGrant: async (input) => {
      const id = `grant_b_${++grantSeq}`;
      grants.push({
        id,
        token_hash: 'sha256:' + '0'.repeat(64),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
      });
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
    interjectionCapability: (sid) => interjectCapFn(sid),
    interjectSession: (sid, input) => interjectFn(sid, input),
  });

  const getGrant = (id: string) => {
    const g = grants.find((item) => item.id === id);
    assert.ok(g);
    return g;
  };

  return {
    db,
    opsDb,
    store,
    service,
    dispatched,
    cancelledSessions,
    addOp,
    getGrant,
    setInterject: (
      cap: typeof interjectCapFn,
      fn: typeof interjectFn,
    ) => {
      interjectCapFn = cap;
      interjectFn = fn;
    },
    setForkEligibility: (fn: typeof forkEligibilityFn) => {
      forkEligibilityFn = fn;
    },
  };
}

test('Batch B Two-Tier fork & handoff: Claude native_fork + mid-turn boundary delta, DSH/AGY/cross-vendor context transfer, and authorized_slots XML', async (t) => {
  const h = createBatchBHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
    h.opsDb.close();
  });

  // 1. Start Claude Coordinator with an Owner-authorized US-8 Codex slot
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_claude',
    title: 'Cross-vendor Billing Refactor',
    goal: 'Refactor billing cleanly across Claude + Codex',
    prompt: 'Coordinate Claude worker and @US8-Codex backend specialist.',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    authorized_slots: [
      {
        slot_id: 'slot_codex_us8',
        agent_profile_id: 'prof_codex_us8',
        provider: 'codex',
        node_id: 'us8',
        model: 'gpt-5.4',
        reasoning_effort: 'high',
        max_instances: 1,
        display_label: 'US8 Codex · gpt-5.4 · high',
      },
    ],
    idempotency_key: 'start_b_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  // Turn 1 of Coordinator: receives <swarm_authorized_slots> XML
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordT1 = h.dispatched[0]!;
  assert.ok(
    coordT1.prompt.includes('<swarm_authorized_slots') &&
      coordT1.prompt.includes('slot_codex_us8'),
    'Coordinator prompt must include authorized cross-vendor slot XML',
  );
  const coordGrant1 = h.getGrant(coordT1.grant_id);

  // Fork on Turn 1 BEFORE any settled turn degrades cleanly to structured_handoff (no_settled_turn)
  const earlyFork = await h.service.invoke(coordGrant1, 'swarm_spawn', {
    idempotency_key: 'sp_early_fork',
    name: 'early-claude',
    brief: 'Explore auth files',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fork',
    fork_from: 'coordinator',
  });
  assert.equal(earlyFork.context_transfer, 'structured_handoff');
  assert.equal(earlyFork.degrade_reason, 'no_settled_turn');

  // Settle Coordinator Turn 1 (records last_settled_session_id = coordT1.session_id)
  h.service.settleTurn(swarmId, SWARM_COORDINATOR_NAME, coordT1.session_id, coordT1.grant_id, null, {
    outcome: 'succeeded',
    native_session_id: 'claude_native_1',
    had_external_evidence: true,
  });

  // Wake Coordinator Turn 2 (now mid-turn with a prior settled turn T1!)
  await h.service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: 'Now fork a Claude worker and spawn the US-8 Codex worker.',
    idempotency_key: 'send_t2',
  });
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordT2 = h.dispatched.find(
    (d) => d.member.name === SWARM_COORDINATOR_NAME && d.session_id !== coordT1.session_id,
  )!;
  assert.equal(coordT2.resume_from, coordT1.session_id, 'Turn 2 must resume prior settled session');
  const coordGrant2 = h.getGrant(coordT2.grant_id);

  // 2. Mid-turn Claude same-profile fork -> Tier 1 native_fork anchored at T1 + <fork_boundary_delta>
  const nativeForkRes = await h.service.invoke(coordGrant2, 'swarm_spawn', {
    idempotency_key: 'sp_native_fork',
    name: 'forked-claude',
    brief: 'Continue from T1 analysis',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fork',
    fork_from: 'coordinator',
  });
  assert.equal(nativeForkRes.context_transfer, 'native_fork');
  assert.equal(nativeForkRes.fork_anchor_session_id, coordT1.session_id);

  await h.service.dispatchMemberTurn(swarmId, 'forked-claude');
  const forkedCtx = h.dispatched.find((d) => d.member.name === 'forked-claude')!;
  assert.deepEqual(forkedCtx.fork_from, { session_id: coordT1.session_id, boundary: 'after' });
  assert.equal(h.service.isAuthorizedFork(forkedCtx.session_id, coordT1.session_id), true);
  assert.ok(
    forkedCtx.prompt.includes('<fork_boundary_delta'),
    'Mid-turn native fork must prepend <fork_boundary_delta>',
  );

  // 3. Cross-vendor Codex US-8 fork -> Tier 2 structured_handoff (cross_vendor)
  const crossVendorSpawn = await h.service.invoke(coordGrant2, 'swarm_spawn', {
    idempotency_key: 'sp_codex_cross',
    name: 'codex-backend',
    brief: 'Refactor billing service on US-8',
    permission: 'workspace_full',
    workspace: 'worktree',
    authorized_slot_id: 'slot_codex_us8',
    context_mode: 'fork',
    fork_from: 'coordinator',
  });
  assert.equal(crossVendorSpawn.context_transfer, 'structured_handoff');
  assert.equal(crossVendorSpawn.degrade_reason, 'cross_vendor');

  await h.service.dispatchMemberTurn(swarmId, 'codex-backend');
  const codexCtx = h.dispatched.find((d) => d.member.name === 'codex-backend')!;
  assert.equal(codexCtx.fork_from, undefined);
  assert.ok(codexCtx.prompt.includes('<swarm_structured_handoff_pack'));
  assert.ok(codexCtx.prompt.includes('<note context_transfer="structured_handoff"'));
  assert.ok(codexCtx.prompt.includes('cross_vendor'));

  // 4. DSH same-vendor fork -> Tier 2 structured_handoff (provider_no_native_fork)
  const dshCaps = providerCapabilities('dsh');
  const dshHeadOnly = dshCaps.native_fork_scope === 'head_only';
  assert.equal(dshCaps.native_fork, false);
  assert.equal(dshCaps.native_fork_scope, 'unsupported');
  const dshRes = resolveContextTransfer({
    requested_mode: 'fork',
    source_member: {
      swarm_id: 's1',
      name: 'coordinator',
      member_id: 'm1',
      role: 'coordinator',
      depth: 0,
      spawned_by: null,
      origin: 'host_conversation',
      agent_profile_id: 'prof_dsh',
      provider: 'dsh',
      node_id: 'local',
      model: 'deepseek-reasoner',
      reasoning_effort: 'high',
      pending_model_switch: null,
      permission: 'workspace_full',
      workspace_mode: 'inherit',
      checkout_id: 'primary',
      physical_checkout_key: null,
      ephemeral_dsh_home: null,
      member_epoch: 1,
      conversation_id: 'conv_dsh',
      native_session_id: 'dsh_1',
      active_session_id: null,
      active_grant_id: null,
      member_state: 'waiting',
      runtime_state: 'warm',
      delivered_seq: 3,
      acked_seq: 3,
      pending_wake_seq: 3,
      verified_tree_oid: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    source_settled_session_id: 'sws_dsh_1',
    source_settled_board_seq: 3,
    source_is_mid_turn: false,
    target_provider: 'dsh',
    target_node_id: 'local',
    target_profile_id: 'prof_dsh',
    provider_supports_native_fork: dshCaps.native_fork,
    provider_head_only_fork: dshHeadOnly,
  });
  assert.equal(dshRes.context_transfer, 'structured_handoff');
  assert.equal(dshRes.degrade_reason, 'provider_no_native_fork');

  // 5. Antigravity (agy >= 1.5.23 head-only ACP session/fork):
  //    idle same-profile source -> Tier 1 native_fork;
  //    mid-turn source -> Tier 2 structured_handoff (source_mid_turn_head_only);
  //    ineligible settled source -> Tier 2 structured_handoff (source_fork_ineligible).
  const agyCaps = providerCapabilities('antigravity');
  const agyHeadOnly = agyCaps.native_fork_scope === 'head_only';
  assert.equal(agyCaps.native_fork, true);
  assert.equal(agyCaps.native_fork_scope, 'head_only');
  const agySourceBase = {
    swarm_id: 's1',
    name: 'worker-a',
    member_id: 'm2',
    role: 'worker' as const,
    depth: 1 as const,
    spawned_by: 'coordinator',
    origin: 'autonomous_spawn' as const,
    agent_profile_id: 'prof_agy',
    provider: 'antigravity' as const,
    node_id: 'local',
    model: 'gemini-4-neon',
    reasoning_effort: 'high',
    pending_model_switch: null,
    permission: 'workspace_full' as const,
    workspace_mode: 'inherit' as const,
    checkout_id: 'primary',
    physical_checkout_key: null,
    ephemeral_dsh_home: null,
    member_epoch: 1,
    conversation_id: 'conv_agy_w',
    native_session_id: 'agy_1',
    active_session_id: null,
    active_grant_id: null,
    member_state: 'waiting' as const,
    runtime_state: 'warm' as const,
    delivered_seq: 3,
    acked_seq: 3,
    pending_wake_seq: 3,
    verified_tree_oid: null,
    last_error: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const agyIdleRes = resolveContextTransfer({
    requested_mode: 'fork',
    source_member: agySourceBase,
    source_settled_session_id: 'sws_agy_1',
    source_settled_board_seq: 3,
    source_is_mid_turn: false,
    target_provider: 'antigravity',
    target_node_id: 'local',
    target_profile_id: 'prof_agy',
    provider_supports_native_fork: agyCaps.native_fork,
    provider_head_only_fork: agyHeadOnly,
  });
  assert.equal(agyIdleRes.context_transfer, 'native_fork');
  assert.equal(agyIdleRes.degrade_reason, null);
  assert.deepEqual(agyIdleRes.native_fork_from, { session_id: 'sws_agy_1', boundary: 'after' });
  assert.equal(agyIdleRes.needs_fork_boundary_delta, false);

  const agyMidTurnRes = resolveContextTransfer({
    requested_mode: 'fork',
    source_member: { ...agySourceBase, member_state: 'working' },
    source_settled_session_id: 'sws_agy_1',
    source_settled_board_seq: 3,
    source_is_mid_turn: true,
    target_provider: 'antigravity',
    target_node_id: 'local',
    target_profile_id: 'prof_agy',
    provider_supports_native_fork: agyCaps.native_fork,
    provider_head_only_fork: agyHeadOnly,
  });
  assert.equal(agyMidTurnRes.context_transfer, 'structured_handoff');
  assert.equal(agyMidTurnRes.degrade_reason, 'source_mid_turn_head_only');

  const agyIneligibleRes = resolveContextTransfer({
    requested_mode: 'fork',
    source_member: agySourceBase,
    source_settled_session_id: 'sws_agy_1',
    source_settled_board_seq: 3,
    source_is_mid_turn: false,
    target_provider: 'antigravity',
    target_node_id: 'local',
    target_profile_id: 'prof_agy',
    provider_supports_native_fork: agyCaps.native_fork,
    provider_head_only_fork: agyHeadOnly,
    source_fork_ineligible_reason: 'CONVERSATION_FORK_UNAVAILABLE',
  });
  assert.equal(agyIneligibleRes.context_transfer, 'structured_handoff');
  assert.equal(agyIneligibleRes.degrade_reason, 'source_fork_ineligible');
});

test('Batch B Antigravity SwarmService fork: idle worker native_fork vs mid-turn source_mid_turn_head_only vs ineligible source_fork_ineligible', async (t) => {
  const h = createBatchBHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
    h.opsDb.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_agy',
    title: 'Antigravity Swarm Fork Verification',
    goal: 'Verify head-only native_fork on idle worker and accurate mid-turn degradation',
    prompt: 'Coordinate AGY workers.',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_agy_fork_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  // Coordinator Turn 1 (no settled turn yet) -> fork_from coordinator degrades with no_settled_turn
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordT1 = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant1 = h.getGrant(coordT1.grant_id);
  const earlyAgyFork = await h.service.invoke(coordGrant1, 'swarm_spawn', {
    idempotency_key: 'sp_agy_early',
    name: 'agy-early',
    brief: 'Round-1 check before settled turn',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fork',
    fork_from: 'coordinator',
  });
  assert.equal(earlyAgyFork.context_transfer, 'structured_handoff');
  assert.equal(earlyAgyFork.degrade_reason, 'no_settled_turn');

  // Settle Coordinator Turn 1 and wake Turn 2 (now mid-turn with settled T1)
  h.service.settleTurn(swarmId, SWARM_COORDINATOR_NAME, coordT1.session_id, coordT1.grant_id, null, {
    outcome: 'succeeded',
    native_session_id: 'agy_coord_native_1',
    had_external_evidence: true,
  });
  await h.service.ownerInvoke('swarm.send', {
    swarm_id: swarmId,
    text: 'Now test mid-turn coordinator fork and idle worker fork.',
    idempotency_key: 'send_agy_t2',
  });
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordT2 = h.dispatched.find(
    (d) => d.member.name === SWARM_COORDINATOR_NAME && d.session_id !== coordT1.session_id,
  )!;
  const coordGrant2 = h.getGrant(coordT2.grant_id);

  // 1. Mid-turn AGY Coordinator self-fork -> structured_handoff with source_mid_turn_head_only
  const midTurnAgyFork = await h.service.invoke(coordGrant2, 'swarm_spawn', {
    idempotency_key: 'sp_agy_mid_turn',
    name: 'agy-mid-turn',
    brief: 'Mid-turn coordinator fork must report head-only degrade reason',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fork',
    fork_from: 'coordinator',
  });
  assert.equal(midTurnAgyFork.context_transfer, 'structured_handoff');
  assert.equal(midTurnAgyFork.degrade_reason, 'source_mid_turn_head_only');
  await h.service.dispatchMemberTurn(swarmId, 'agy-mid-turn');
  const midTurnCtx = h.dispatched.find((d) => d.member.name === 'agy-mid-turn')!;
  assert.equal(midTurnCtx.fork_from, undefined);
  assert.ok(midTurnCtx.prompt.includes('reason="source_mid_turn_head_only"'));

  // 2. Spawn & settle AGY worker-a so it is waiting (idle at head)
  await h.service.invoke(coordGrant2, 'swarm_spawn', {
    idempotency_key: 'sp_agy_worker_a',
    name: 'agy-worker-a',
    brief: 'Analyze module A',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fresh',
  });
  await h.service.dispatchMemberTurn(swarmId, 'agy-worker-a');
  const workerAT1 = h.dispatched.find((d) => d.member.name === 'agy-worker-a')!;
  h.service.settleTurn(swarmId, 'agy-worker-a', workerAT1.session_id, workerAT1.grant_id, null, {
    outcome: 'succeeded',
    native_session_id: 'agy_worker_a_native_1',
    had_external_evidence: true,
  });

  // 3. Fork idle AGY worker-a -> Tier 1 native_fork (boundary: 'after', no boundary delta)
  const idleWorkerFork = await h.service.invoke(coordGrant2, 'swarm_spawn', {
    idempotency_key: 'sp_agy_worker_b',
    name: 'agy-worker-b',
    brief: 'Continue from idle AGY worker-a context',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fork',
    fork_from: 'agy-worker-a',
  });
  assert.equal(idleWorkerFork.context_transfer, 'native_fork');
  assert.equal(idleWorkerFork.degrade_reason, undefined);
  assert.equal(idleWorkerFork.fork_anchor_session_id, workerAT1.session_id);

  await h.service.dispatchMemberTurn(swarmId, 'agy-worker-b');
  const workerBCtx = h.dispatched.find((d) => d.member.name === 'agy-worker-b')!;
  assert.deepEqual(workerBCtx.fork_from, { session_id: workerAT1.session_id, boundary: 'after' });
  assert.equal(h.service.isAuthorizedFork(workerBCtx.session_id, workerAT1.session_id), true);
  assert.ok(
    !workerBCtx.prompt.includes('<fork_boundary_delta'),
    'Idle AGY native fork must not prepend <fork_boundary_delta>',
  );

  // 4. When forkEligibility rejects a settled idle AGY turn -> source_fork_ineligible (not no_settled_turn)
  h.setForkEligibility(() => ({
    allowed: false,
    reason: 'CONVERSATION_FORK_UNAVAILABLE',
    message: 'Source session is no longer at native head.',
  }));
  const ineligibleFork = await h.service.invoke(coordGrant2, 'swarm_spawn', {
    idempotency_key: 'sp_agy_worker_c',
    name: 'agy-worker-c',
    brief: 'Fork after source became ineligible',
    permission: 'read_only',
    workspace: 'inherit',
    context_mode: 'fork',
    fork_from: 'agy-worker-a',
  });
  assert.equal(ineligibleFork.context_transfer, 'structured_handoff');
  assert.equal(ineligibleFork.degrade_reason, 'source_fork_ineligible');
});

test('Batch B Evidence Truth Separation: auto-attested evidence, anti-forgery foreign op rejection, stale detection, and unbounded UTF-16 paginated inspection', async (t) => {
  const h = createBatchBHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
    h.opsDb.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_ev',
    prompt: 'Code and verify',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_ev',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_coder',
    name: 'coder',
    brief: 'Edit auth.ts and test',
    permission: 'workspace_full',
    workspace: 'worktree',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_verifier',
    name: 'verifier',
    brief: 'Inspect evidence',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'coder');
  await h.service.dispatchMemberTurn(swarmId, 'verifier');
  const coderCtx = h.dispatched.find((d) => d.member.name === 'coder')!;
  const verifierCtx = h.dispatched.find((d) => d.member.name === 'verifier')!;
  const coderGrant = h.getGrant(coderCtx.grant_id);
  const verifierGrant = h.getGrant(verifierCtx.grant_id);

  // Record a test run at t1, then a subsequent file edit at t2 (making the test stale!)
  const hugeStdout = 'LINE_A_'.repeat(3000) + 'END_MARKER'; // > 21,000 chars
  h.addOp({
    id: 'op_cmd_1',
    grant_id: coderGrant.id,
    tool: 'commands_exec',
    status: 'succeeded',
    created_at: '2026-11-28T10:00:01.000Z',
    updated_at: '2026-11-28T10:00:02.000Z',
    result: { exit_code: 0, stdout: hugeStdout, stderr: '', truncated: false },
  });
  h.addOp({
    id: 'op_edit_2',
    grant_id: coderGrant.id,
    tool: 'changes_apply',
    status: 'succeeded',
    created_at: '2026-11-28T10:00:03.000Z',
    updated_at: '2026-11-28T10:00:04.000Z',
    result: { files: [{ path: 'src/auth.ts' }] },
  });
  h.addOp({
    id: 'op_foreign_99',
    grant_id: 'grant_some_other_chat',
    tool: 'commands_exec',
    status: 'succeeded',
    created_at: '2026-11-28T10:00:05.000Z',
    updated_at: '2026-11-28T10:00:05.000Z',
    result: { exit_code: 0, stdout: 'secret', stderr: '' },
  });

  // Coder posts result citing both own op and forged foreign op
  const postRes = (await h.service.invoke(coderGrant, 'swarm_post', {
    idempotency_key: 'post_res_1',
    kind: 'result',
    body: 'All tests passed!',
    mentions: ['verifier'],
    evidence_op_ids: ['op_cmd_1', 'op_foreign_99'],
  })) as {
    attested_evidence?: { stale_against_current_tree: boolean; changed_paths: string[]; operations: Array<{ op_id: string }> };
    unverified_evidence_refs?: Array<{ op_id: string; reason: string }>;
  };

  assert.ok(postRes.attested_evidence);
  assert.equal(postRes.attested_evidence.stale_against_current_tree, true, 'Post-test edit must flag stale_against_current_tree');
  assert.ok(postRes.attested_evidence.changed_paths.includes('src/auth.ts'));
  assert.equal(
    postRes.attested_evidence.operations.some((o) => o.op_id === 'op_foreign_99'),
    false,
    'Foreign op must never enter attested evidence',
  );
  assert.deepEqual(postRes.unverified_evidence_refs, [
    { op_id: 'op_foreign_99', reason: 'foreign_member' },
  ]);

  // Verifier paginates full stdout > 21,000 chars with UTF-16 cursor pagination (no arbitrary cap!)
  const page1 = (await h.service.invoke(verifierGrant, 'swarm_inspect_evidence', {
    member_name: 'coder',
    op_id: 'op_cmd_1',
    include_output: true,
    stdout_offset: 0,
    limit: 12000,
  })) as {
    output: { stdout: string; next_stdout_offset: number; has_more_stdout: boolean };
  };
  assert.equal(page1.output.stdout.length, 12000);
  assert.equal(page1.output.has_more_stdout, true);

  const page2 = (await h.service.invoke(verifierGrant, 'swarm_inspect_evidence', {
    member_name: 'coder',
    op_id: 'op_cmd_1',
    include_output: true,
    stdout_offset: page1.output.next_stdout_offset,
    limit: 12000,
  })) as {
    output: { stdout: string; has_more_stdout: boolean };
  };
  assert.equal(page2.output.has_more_stdout, false);
  assert.equal(page1.output.stdout + page2.output.stdout, hugeStdout);

  // Foreign op_id denied with SCOPE_DENIED
  await assert.rejects(
    () =>
      h.service.invoke(verifierGrant, 'swarm_inspect_evidence', {
        member_name: 'coder',
        op_id: 'op_foreign_99',
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
});

test('Batch B priority=urgent two-track delivery: accepted steer, lossless rejected fallback, unknown fence, and DSH interrupt_if_unsteerable', async (t) => {
  const h = createBatchBHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
    h.opsDb.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_u',
    prompt: 'Test urgent delivery',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    authorized_slots: [
      {
        slot_id: 'slot_dsh',
        agent_profile_id: 'prof_dsh',
        provider: 'dsh',
        node_id: 'local',
        model: 'deepseek-reasoner',
        max_instances: 1,
        display_label: 'Local DSH',
      },
    ],
    idempotency_key: 'start_u',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_w1',
    name: 'worker-claude',
    brief: 'Long task',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_dsh',
    name: 'worker-dsh',
    brief: 'DSH long task',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: 'slot_dsh',
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-claude');
  await h.service.dispatchMemberTurn(swarmId, 'worker-dsh');

  // 1. Accepted native steer advances delivered_seq immediately
  h.setInterject(
    () => ({ supported: true }),
    async () => ({ status: 'accepted', delivery: 'current_turn', native_message_id: 'msg_99' }),
  );
  const u1 = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'urg_1',
    kind: 'directive',
    priority: 'urgent',
    body: 'Stop touching file A!',
    mentions: ['worker-claude'],
  })) as { seq: number; urgent_deliveries: Array<{ delivery: string; status: string }> };
  assert.equal(u1.urgent_deliveries[0]!.delivery, 'mid_turn_steer');
  assert.equal(h.store.getMember(swarmId, 'worker-claude').delivered_seq, u1.seq);

  // 2. Rejected native steer falls back cleanly to queued_next_turn (NOT unknown!)
  h.setInterject(
    () => ({ supported: true }),
    async () => ({ status: 'rejected', delivery: 'current_turn', reason: 'CONTROL_IN_PROGRESS' }),
  );
  const u2 = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'urg_2',
    kind: 'directive',
    priority: 'urgent',
    body: 'Switch priority to B',
    mentions: ['worker-claude'],
  })) as { urgent_deliveries: Array<{ delivery: string; reason?: string }> };
  assert.equal(u2.urgent_deliveries[0]!.delivery, 'queued_next_turn');
  assert.equal(h.store.getMember(swarmId, 'worker-claude').member_state, 'working');

  // 3. Unknown steer receipt immediately fences worker into unknown!
  h.setInterject(
    () => ({ supported: true }),
    async () => ({ status: 'unknown', delivery: 'current_turn', reason: 'TRANSPORT_LOST' }),
  );
  const u3 = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'urg_3',
    kind: 'directive',
    priority: 'urgent',
    body: 'Abort now',
    mentions: ['worker-claude'],
  })) as { urgent_deliveries: Array<{ delivery: string }> };
  assert.equal(u3.urgent_deliveries[0]!.delivery, 'unknown_fenced');
  assert.equal(h.store.getMember(swarmId, 'worker-claude').member_state, 'unknown');

  // 4. DSH unsteerable: default returns honest queued_next_turn; interrupt_if_unsteerable cancels & requeues
  h.setInterject(
    () => ({ supported: false, reason: 'provider_no_native_steer' }),
    async () => {
      throw new Error('Should not call interject when unsupported');
    },
  );
  const u4 = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'urg_dsh_queue',
    kind: 'directive',
    priority: 'urgent',
    body: 'Note for next turn',
    mentions: ['worker-dsh'],
    interrupt_if_unsteerable: false,
  })) as { urgent_deliveries: Array<{ delivery: string; native_steer?: string }> };
  assert.equal(u4.urgent_deliveries[0]!.delivery, 'queued_next_turn');
  assert.equal(u4.urgent_deliveries[0]!.native_steer, 'unsupported_by_provider');

  const u5 = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'urg_dsh_interrupt',
    kind: 'directive',
    priority: 'urgent',
    body: 'Hard stop and pivot now!',
    mentions: ['worker-dsh'],
    interrupt_if_unsteerable: true,
  })) as { urgent_deliveries: Array<{ delivery: string }> };
  assert.equal(u5.urgent_deliveries[0]!.delivery, 'cancelled_and_requeued');
  assert.equal(h.cancelledSessions.length, 1);
  assert.equal(h.store.getMember(swarmId, 'worker-dsh').member_state, 'queued');

  // 5. DSH self-handoff reincarnation injects <self_handoff_pack> on next wake after model switch
  h.store.updateMemberState(swarmId, 'worker-dsh', { member_state: 'waiting' });
  const switched = await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'sw_dsh_b',
    target_name: 'worker-dsh',
    model: 'deepseek-chat',
    reason: 'Switch to faster model',
  });
  assert.equal(switched.context_continuity, 'handoff_reincarnated');
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'wake_dsh_after_switch',
    kind: 'directive',
    body: 'Resume with new model',
    mentions: ['worker-dsh'],
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-dsh');
  const dshReincarnated = h.dispatched.filter((d) => d.member.name === 'worker-dsh').at(-1)!;
  assert.ok(
    dshReincarnated.prompt.includes('<swarm_self_handoff_pack') &&
      dshReincarnated.prompt.includes('handoff_reincarnated') &&
      dshReincarnated.prompt.includes('deepseek-chat'),
    'Reincarnated DSH member must receive deterministic self-handoff pack on next wake',
  );
});

test('Batch B runtime-compatibility permits Swarm coordinator->worker fork & non-Git checkout snapshot degrades cleanly', async (t) => {
  const profile = agentProfileSchema.parse({
    id: 'prof_claude',
    name: 'Claude',
    node_id: 'local',
    provider: 'claude',
    executable: 'C:/fixture/claude.exe',
    model: 'claude-opus-4-6',
  });
  const base = previewAgentProfile(
    { ...profile, revision: 1, created_at: '', updated_at: '', archived_at: null },
    {} as Nodes,
  );
  const withSwarm = (
    swarm: NonNullable<RuntimeCompatibilitySnapshot['runtime']['swarm']>,
  ): RuntimeCompatibilitySnapshot => {
    const snap: RuntimeCompatibilitySnapshot = JSON.parse(JSON.stringify(base));
    snap.runtime.swarm = swarm;
    snap.runtime_hash = hash(
      canonical({
        provider: snap.provider,
        node_id: snap.node_id,
        node_runtime_hash: snap.node_runtime_hash,
        executable: snap.executable,
        executable_args: snap.executable_args,
        model: snap.model,
        runtime: snap.runtime,
      }),
    );
    return snap;
  };
  const coordSnap = withSwarm({
    role: 'coordinator',
    depth: 0,
    unattended: false,
    worktree_jailed_writes: false,
  });
  const workerSnap = withSwarm({
    role: 'worker',
    depth: 1,
    unattended: true,
    worktree_jailed_writes: true,
  });
  const compat = compareRuntimeCompatibility(coordSnap, workerSnap);
  assert.equal(compat.compatible, true, 'Swarm role guard difference must not block parent->child native fork compatibility');

  // Non-Git directory degrades gracefully without throwing GIT_UNAVAILABLE
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-nongit-swarm-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const fakeHost = {
    files: Files.open(tmpDir),
    config: { workspace: { root: tmpDir } },
  } as unknown as Host;
  const ws = await readCheckoutWorkspaceSnapshot(fakeHost, 'primary');
  assert.equal(ws.is_git, false);
  assert.equal(ws.head_oid, null);
  assert.equal(ws.tree_oid, null);
});
