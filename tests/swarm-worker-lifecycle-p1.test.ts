import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { swarmToolSchemas } from '../packages/contracts/src/swarm-tools.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { SwarmService, type SwarmTurnDispatchContext } from '../packages/coordinator/src/swarm-service.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmBoardRouter,
  SwarmStore,
  formatAuthorizedSlotsXml,
  partitionSwarmMembersByScope,
} from '../packages/swarm/src/index.ts';
import { makeLegacyHelper } from './helpers/legacy-swarm-member.ts';

function createP1Harness(
  t: TestContext,
  options: { dirtyCheckouts?: ReadonlySet<string> } = {},
) {
  let now = Date.parse('2026-12-17T09:00:00.000Z');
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
  const router = new SwarmBoardRouter(store);
  const checkoutLeases = new CheckoutLeases(db);
  const scheduler = new ExecutionScheduler(db, {
    now: () => now,
    monotonicNow: () => now,
    pumpIntervalMs: 60_000,
  });

  const grants: Grant[] = [];
  const grantsById = new Map<string, Grant>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  const closedConversations: string[] = [];
  let grantSeq = 0;

  const mockHost = {
    closed: false,
    maintenance: false,
    config: {
      workspace: { id: 'proj_p1', root: 'D:/tmp/swarm-p1' },
      state_dir: 'D:/tmp/swarm-p1-state',
      grants,
    },
    files: { root: 'D:/tmp/swarm-p1', rootIdentity: 'mock_p1' },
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
    hasUnlandedChanges: (_projectId, checkoutId) => options.dirtyCheckouts?.has(checkoutId) ?? false,
    issueGrant: async (input) => {
      grantSeq += 1;
      const g: Grant = {
        id: `grant_p1_${grantSeq}`,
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
      head_oid: 'b'.repeat(40),
      tree_oid: 'b'.repeat(40),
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
    store,
    router,
    service,
    dispatched,
    closedConversations,
    getGrant: (id: string) => {
      const g = grantsById.get(id);
      assert.ok(g, `grant ${id} missing`);
      return g;
    },
  };
}

test('P1: partitionSwarmMembersByScope separates current round, standby, and retired cleanly', () => {
  const members = [
    { name: 'coordinator', role: 'coordinator', depth: 0, spawned_by: null, member_state: 'waiting', checkout_id: 'primary' },
    { name: 'old-a', role: 'worker', depth: 1, spawned_by: 'coordinator', member_state: 'waiting', checkout_id: 'primary' },
    { name: 'old-b', role: 'worker', depth: 1, spawned_by: 'coordinator', member_state: 'stopped', checkout_id: 'wt_old' },
    { name: 'cur-a', role: 'worker', depth: 1, spawned_by: 'coordinator', member_state: 'waiting', checkout_id: 'primary' },
    { name: 'cur-helper', role: 'worker', depth: 2, spawned_by: 'cur-a', member_state: 'waiting', checkout_id: 'primary' },
    { name: 'old-helper', role: 'worker', depth: 2, spawned_by: 'old-a', member_state: 'waiting', checkout_id: 'primary' },
    { name: 'busy-orphan', role: 'worker', depth: 1, spawned_by: 'coordinator', member_state: 'working', checkout_id: 'primary' },
    { name: 'failed-old', role: 'worker', depth: 1, spawned_by: 'coordinator', member_state: 'failed', checkout_id: 'primary' },
    { name: 'gone', role: 'worker', depth: 1, spawned_by: 'coordinator', member_state: 'killed', checkout_id: 'primary' },
  ];

  // Empty workstreams -> all non-killed stay in current.
  const emptyWs = partitionSwarmMembersByScope(members, []);
  assert.equal(emptyWs.standby.length, 0);
  assert.deepEqual(emptyWs.retired.map((m) => m.name), ['gone']);
  assert.equal(emptyWs.current.length, 8);

  // Planned workstreams -> only coordinator, referenced owners, their helpers, and busy/failed stay current.
  const round2 = partitionSwarmMembersByScope(members, [
    { owner: 'cur-a', checkout_id: 'primary' },
  ]);
  assert.deepEqual(
    round2.current.map((m) => m.name),
    ['coordinator', 'cur-a', 'cur-helper', 'busy-orphan', 'failed-old'],
  );
  assert.deepEqual(
    round2.standby.map((m) => m.name),
    ['old-a', 'old-b', 'old-helper'],
  );
  assert.deepEqual(round2.retired.map((m) => m.name), ['gone']);
});

test('P1: @all excludes standby prior-round workers, <standby_workers> is coordinator-only, and reused worker summary updates', async (t) => {
  const h = createP1Harness(t);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_p1',
    host_conversation_id: 'conv_p1_1',
    prompt: 'Multi-round scope test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_p1_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordDispatch = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordDispatch.grant_id);

  // Protocol block includes round-start worker hygiene guidance.
  assert.match(coordDispatch.prompt, /Multi-round worker hygiene/);
  assert.match(coordDispatch.prompt, /target_names=\[\.\.\.\]/);

  // Spawn round 1 worker (old-r1) and round 2 worker (cur-r2), settle both into waiting.
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_r1',
    name: 'old-r1',
    brief: 'Round 1 scroll fix',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_r2',
    name: 'cur-r2',
    brief: 'Round 2 profile UI',
    permission: 'read_only',
    workspace: 'inherit',
  });
  for (const name of ['old-r1', 'cur-r2']) {
    await h.service.dispatchMemberTurn(swarmId, name);
    const d = h.dispatched.find((x) => x.member.name === name)!;
    await h.service.settleTurn(swarmId, name, d.session_id, d.grant_id, SWARM_COORDINATOR_NAME, {
      outcome: 'succeeded',
      native_session_id: `nat_${name}`,
    });
  }

  // Round 2 overview only references cur-r2 -> old-r1 becomes standby.
  await h.service.invoke(coordGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_p1_r2',
    workstreams: [{ id: 'ws-2', title: 'Round 2 UI', owner: 'cur-r2', status: 'in_progress' }],
  });

  // 1. Broadcast @all must wake cur-r2 and NOT old-r1 (both router and store receipts).
  const broadcast = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'bcast_r2',
    kind: 'directive',
    body: 'Sync round 2 status',
    mentions: ['all'],
  })) as { woken_members: string[]; delivery_receipts: Array<{ target_name: string }> };
  assert.deepEqual(broadcast.woken_members, ['cur-r2']);
  assert.deepEqual(
    broadcast.delivery_receipts.map((r) => r.target_name),
    ['cur-r2'],
  );

  // 2. Wake delta XML: Coordinator sees <standby_workers count="1"> with old-r1; cur-r2 does NOT.
  const coordDelta = h.router.buildWakeDeltaEnvelope(swarmId, SWARM_COORDINATOR_NAME);
  assert.match(coordDelta.xml, /<roster standby_count="1">/);
  assert.match(coordDelta.xml, /<standby_workers count="1">/);
  assert.match(coordDelta.xml, /<worker name="old-r1"/);

  const workerDelta = h.router.buildWakeDeltaEnvelope(swarmId, 'cur-r2');
  assert.match(workerDelta.xml, /<roster standby_count="1">/);
  assert.ok(!workerDelta.xml.includes('<standby_workers'), 'workers must not receive standby_workers block');
  assert.ok(!workerDelta.xml.includes('name="old-r1"'), 'standby member must not clutter worker roster');

  // 3. Direct mention STILL wakes standby worker for explicit reuse EVEN IN THE SAME EPOCH
  //    AND updates member_summaries.brief_excerpt without replaying the unaddressed @all broadcast!
  const reusePost = (await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'reuse_old_r1',
    kind: 'directive',
    body: 'Round 3 reuse: audit memory cleanup',
    mentions: ['old-r1'],
  })) as { woken_members: string[] };
  assert.deepEqual(reusePost.woken_members, ['old-r1']);

  const snapAfterReuse = h.store.snapshot(swarmId);
  assert.equal(
    snapAfterReuse.member_summaries['old-r1']?.brief_excerpt,
    'Round 3 reuse: audit memory cleanup',
  );

  // Even in the SAME epoch, old-r1 was standby during @all (no delivery receipt), so @all is folded!
  const reusedDelta = h.router.buildWakeDeltaEnvelope(swarmId, 'old-r1', { mailbox_first: true });
  assert.match(reusedDelta.xml, /<folded_post[^>]*mentions="all"/);
  assert.match(reusedDelta.xml, /Round 3 reuse: audit memory cleanup/);

  // mentions_me read_board filter must also exclude the unaddressed @all for old-r1.
  const oldMentionsMe = h.store.readBoardMessages(swarmId, {
    mentions_me: true,
    viewer_name: 'old-r1',
  });
  assert.ok(
    !oldMentionsMe.messages.some((m) => m.mentions.includes('all')),
    'mentions_me must exclude @all broadcast that was not delivered to standby worker',
  );

  // 4. formatAuthorizedSlotsXml encourages reuse via swarm_post before spawning fresh.
  const slotXml = formatAuthorizedSlotsXml([
    {
      slot_id: 'slot_1',
      swarm_id: swarmId,
      epoch: 1,
      agent_profile_id: 'prof_claude',
      provider: 'claude',
      node_id: 'local',
      model: 'opus',
      reasoning_effort: 'high',
      max_instances: 1,
      spawned_count: 1,
      display_label: 'Claude · opus',
      created_at: new Date().toISOString(),
    },
  ]);
  assert.match(slotXml, /Prefer reusing an existing matching worker via swarm_post/);
});

test('P1: batch swarm_kill enforces schema mutex, coordinator-only, safe skips, helper-first ordering, idempotency, and never blocks new spawns', async (t) => {
  const dirtyCheckouts = new Set<string>();
  const h = createP1Harness(t, { dirtyCheckouts });

  // Schema mutex checks
  assert.throws(() =>
    swarmToolSchemas.swarm_kill.parse({
      idempotency_key: 'k_none',
    }),
  );
  assert.throws(() =>
    swarmToolSchemas.swarm_kill.parse({
      idempotency_key: 'k_both',
      target_name: 'a',
      target_names: ['b'],
    }),
  );

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_p1',
    host_conversation_id: 'conv_p1_2',
    prompt: 'Batch retire test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_p1_2',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordDispatch = h.dispatched.find((d) => d.member.name === SWARM_COORDINATOR_NAME)!;
  const coordGrant = h.getGrant(coordDispatch.grant_id);

  // Spawn workers:
  // - w-parent (gets a stored depth-2 h-child; both retired together in one batch!)
  // - w-parent-kept-child (has a live child NOT in batch -> must skip with has_active_children)
  // - w-busy (working -> must skip with member_busy)
  // - w-active-ws (in non-terminal workstream -> must skip with in_active_workstream)
  // - w-dirty (unlanded worktree -> must skip with unlanded_worktree_changes)
  for (const spec of [
    { name: 'w-parent', ws: 'inherit' as const },
    { name: 'w-parent2', ws: 'inherit' as const },
    { name: 'w-busy', ws: 'inherit' as const },
    { name: 'w-active-ws', ws: 'inherit' as const },
    { name: 'w-dirty', ws: 'worktree' as const },
  ]) {
    await h.service.invoke(coordGrant, 'swarm_spawn', {
      idempotency_key: `sp_${spec.name}`,
      name: spec.name,
      brief: `Task for ${spec.name}`,
      permission: 'workspace_full',
      workspace: spec.ws,
    });
  }

  // w-parent owns h-child and w-parent2 owns h-child2, as in Swarms stored before workers lost swarm_spawn
  await h.service.dispatchMemberTurn(swarmId, 'w-parent');
  const wp1 = h.dispatched.find((d) => d.member.name === 'w-parent')!;
  const wp1Grant = h.getGrant(wp1.grant_id);
  // A worker cannot retire members.
  await assert.rejects(
    () =>
      h.service.invoke(wp1Grant, 'swarm_kill', {
        idempotency_key: 'worker_batch_denied',
        target_names: ['w-busy'],
      }),
    /Tool "swarm_kill" was not run: only @coordinator can use it/,
  );

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_hc1',
    name: 'h-child',
    brief: 'Child of w-parent',
    permission: 'read_only',
    workspace: 'inherit',
  });
  makeLegacyHelper(h.store, swarmId, 'h-child', 'w-parent');
  await h.service.settleTurn(swarmId, 'w-parent', wp1.session_id, wp1.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
  });

  await h.service.dispatchMemberTurn(swarmId, 'w-parent2');
  const wp2 = h.dispatched.find((d) => d.member.name === 'w-parent2')!;
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_hc2',
    name: 'h-child2',
    brief: 'Child of w-parent2',
    permission: 'read_only',
    workspace: 'inherit',
  });
  makeLegacyHelper(h.store, swarmId, 'h-child2', 'w-parent2');
  await h.service.settleTurn(swarmId, 'w-parent2', wp2.session_id, wp2.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
  });

  // Settle helpers, w-active-ws, and w-dirty into idle waiting; leave w-busy actively working.
  for (const name of ['h-child', 'h-child2', 'w-active-ws', 'w-dirty']) {
    await h.service.dispatchMemberTurn(swarmId, name);
    const d = h.dispatched.find((x) => x.member.name === name)!;
    await h.service.settleTurn(swarmId, name, d.session_id, d.grant_id, SWARM_COORDINATOR_NAME, {
      outcome: 'succeeded',
    });
  }
  await h.service.dispatchMemberTurn(swarmId, 'w-busy');

  // Mark w-dirty's worktree as having unlanded changes.
  const dirtyMember = h.store.getMember(swarmId, 'w-dirty');
  dirtyCheckouts.add(dirtyMember.checkout_id);

  // Put w-active-ws in a current non-terminal workstream.
  await h.service.invoke(coordGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_batch_test',
    workstreams: [{ id: 'ws-keep', title: 'Keep active', owner: 'w-active-ws', status: 'in_progress' }],
  });

  // Batch mode rejects force_discard!
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_kill', {
        idempotency_key: 'batch_force_denied',
        target_names: ['w-dirty'],
        worktree_action: 'force_discard',
      }),
    /does not allow force_discard/,
  );

  // Execute batch retirement with mixed targets (parent listed BEFORE child -> helper-first still retires both!).
  const batchRes = (await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'batch_retire_1',
    target_names: [
      'w-parent',
      'h-child',
      'w-parent2',
      'w-busy',
      'w-active-ws',
      'w-dirty',
      'missing-x',
      'coordinator',
    ],
    reason: 'retired',
  })) as {
    mode: string;
    retired_count: number;
    skipped_count: number;
    results: Array<{ target_name: string; status: string; reason?: string }>;
  };

  assert.equal(batchRes.mode, 'batch');
  assert.equal(batchRes.retired_count, 2);
  assert.equal(batchRes.skipped_count, 6);
  const byName = new Map(batchRes.results.map((r) => [r.target_name, r]));
  assert.equal(byName.get('w-parent')?.status, 'retired');
  assert.equal(byName.get('h-child')?.status, 'retired');
  assert.deepEqual(byName.get('w-parent2'), {
    target_name: 'w-parent2',
    status: 'skipped',
    reason: 'has_active_children',
  });
  assert.deepEqual(byName.get('w-busy'), {
    target_name: 'w-busy',
    status: 'skipped',
    reason: 'member_busy',
  });
  assert.deepEqual(byName.get('w-active-ws'), {
    target_name: 'w-active-ws',
    status: 'skipped',
    reason: 'in_active_workstream',
  });
  assert.deepEqual(byName.get('w-dirty'), {
    target_name: 'w-dirty',
    status: 'skipped',
    reason: 'unlanded_worktree_changes',
  });
  assert.deepEqual(byName.get('missing-x'), {
    target_name: 'missing-x',
    status: 'skipped',
    reason: 'not_found',
  });
  assert.deepEqual(byName.get('coordinator'), {
    target_name: 'coordinator',
    status: 'skipped',
    reason: 'cannot_kill_coordinator',
  });

  // Skipping dirty/busy old workers must NOT block spawning an independent new worker!
  const newSpawn = (await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_new_r2',
    name: 'fresh-r2',
    brief: 'Independent round 2 task',
    permission: 'read_only',
    workspace: 'inherit',
  })) as { members: Array<{ name: string }> };
  assert.equal(newSpawn.members[0]?.name, 'fresh-r2');

  // Settle w-busy into idle AND spawn 'missing-x' (previously skipped as not_found),
  // then replay the EXACT same batch idempotency_key + target_names:
  // true batch idempotency must return the cached result with ZERO new kills!
  const busyTurn = h.dispatched.find((d) => d.member.name === 'w-busy')!;
  await h.service.settleTurn(swarmId, 'w-busy', busyTurn.session_id, busyTurn.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_missing_x',
    name: 'missing-x',
    brief: 'Spawned after initial batch call',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'missing-x');
  const mxTurn = h.dispatched.find((d) => d.member.name === 'missing-x')!;
  await h.service.settleTurn(swarmId, 'missing-x', mxTurn.session_id, mxTurn.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
  });

  const replayRes = (await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'batch_retire_1',
    target_names: [
      'w-parent',
      'h-child',
      'w-parent2',
      'w-busy',
      'w-active-ws',
      'w-dirty',
      'missing-x',
      'coordinator',
    ],
    reason: 'retired',
  })) as { replayed: boolean; retired_count: number; skipped_count: number };
  assert.equal(replayRes.replayed, true);
  assert.equal(replayRes.retired_count, 2);
  assert.equal(replayRes.skipped_count, 6);
  assert.equal(h.store.getMember(swarmId, 'w-busy').member_state, 'waiting', 'replay must not newly kill w-busy');
  assert.equal(h.store.getMember(swarmId, 'missing-x').member_state, 'waiting', 'replay must not newly kill missing-x');

  // Reusing the same idempotency_key with different target_names must reject with IDEMPOTENCY_CONFLICT.
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_kill', {
        idempotency_key: 'batch_retire_1',
        target_names: ['w-busy'],
      }),
    /IDEMPOTENCY_CONFLICT|already used/,
  );

  // Shared worktree checkout: a read_only verifier bound via target_checkout prevents batch retiring the worktree owner.
  dirtyCheckouts.delete(dirtyMember.checkout_id);
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_verifier_shared',
    name: 'wt-verifier',
    brief: 'Verify worktree',
    permission: 'read_only',
    workspace: 'target_checkout',
    target_checkout_id: dirtyMember.checkout_id,
  });
  const sharedRes = (await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'batch_retire_shared_wt',
    target_names: ['w-dirty'],
  })) as { results: Array<{ target_name: string; status: string; reason?: string }> };
  assert.deepEqual(sharedRes.results, [
    { target_name: 'w-dirty', status: 'skipped', reason: 'shared_worktree_checkout' },
  ]);
});
