import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { SwarmStore, SWARM_COORDINATOR_NAME } from '../packages/swarm/src/index.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';

function createMockHarness() {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const revokedGrants = new Set<string>();
  const dispatched: SwarmTurnDispatchContext[] = [];
  let unlandedWorktrees = new Set<string>();
  let grantSeq = 0;

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-test-state',
      grants,
    },
    store: {
      revoke: (id: string) => {
        revokedGrants.add(id);
      },
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
      db: new DatabaseSync(':memory:'),
    },
    commands: {
      running: new Map(),
    },
  } as unknown as Host;

  const profiles = new Map([
    [
      'prof_claude',
      {
        id: 'prof_claude',
        provider: 'claude' as const,
        node_id: 'local',
        model: 'claude-opus-4-6',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
    [
      'prof_dsh',
      {
        id: 'prof_dsh',
        provider: 'dsh' as const,
        node_id: 'local',
        model: 'deepseek-reasoner',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
  ]);

  let customDispatch:
    | ((ctx: SwarmTurnDispatchContext) => Promise<{
        outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
        final_assistant_text?: string;
        had_external_evidence?: boolean;
      } | void>)
    | null = null;

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        const p = profiles.get(profileId);
        if (!p) throw new Error('Profile not found: ' + profileId);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
    },
    sessions: {
      create: () => {
        throw new Error('Mock dispatchTurn should intercept session creation');
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    resolveHostConversation: (convId: string) => ({
      agent_profile_id: convId === 'conv_dsh' ? 'prof_dsh' : 'prof_claude',
      checkout_id: 'primary',
      model: convId === 'conv_dsh' ? 'deepseek-reasoner' : 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_sw_${++grantSeq}`;
      const grant: Grant = {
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
      };
      grants.push(grant);
      return { id };
    },
    hasUnlandedChanges: (_projectId, checkoutId) => unlandedWorktrees.has(checkoutId),
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      if (customDispatch) return await customDispatch(ctx);
      return undefined;
    },
  });

  const getGrant = (id: string) => {
    const found = grants.find((g) => g.id === id);
    assert.ok(found, `Grant ${id} must exist`);
    return found;
  };

  return {
    db,
    store,
    service,
    grants,
    revokedGrants,
    dispatched,
    getGrant,
    setDispatch: (fn: typeof customDispatch) => {
      customDispatch = fn;
    },
    setUnlanded: (ids: string[]) => {
      unlandedWorktrees = new Set(ids);
    },
  };
}

test('SwarmService end-to-end: independent grant identity, zero spoofing, piggyback delta, silent fallback, and DSH model switch', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  // 1. Owner starts Swarm
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    title: 'Swarm Test',
    goal: 'Build and verify feature',
    prompt: 'Split into worker-a and worker-b',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  // Dispatch Coordinator Turn 1 (keep it active while calling swarm_* tools)
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.dispatched.length, 1);
  const coordCtx = h.dispatched[0]!;
  assert.equal(coordCtx.swarm_controls.role, 'coordinator');
  assert.equal(coordCtx.swarm_controls.unattended, false);
  const coordGrant = h.getGrant(coordCtx.grant_id);
  assert.equal(coordGrant.workspace_jailed, false);

  // 2. Coordinator spawns worker-a (workspace_full, worktree) and worker-b (read_only, inherit)
  const spawnA = await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_a',
    name: 'worker-a',
    brief: 'Write implementation',
    permission: 'workspace_full',
    workspace: 'worktree',
  });
  assert.equal((spawnA.members as unknown[]).length, 1);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_b',
    name: 'worker-b',
    brief: 'Review worker-a',
    permission: 'read_only',
    workspace: 'inherit',
  });

  // Dispatch worker-a & worker-b simultaneously
  await h.service.dispatchMemberTurn(swarmId, 'worker-a');
  await h.service.dispatchMemberTurn(swarmId, 'worker-b');
  const ctxA = h.dispatched.find((d) => d.member.name === 'worker-a')!;
  const ctxB = h.dispatched.find((d) => d.member.name === 'worker-b')!;
  assert.notEqual(ctxA.grant_id, ctxB.grant_id);
  assert.notEqual(ctxA.grant_id, coordCtx.grant_id);
  assert.equal(ctxA.swarm_controls.unattended, true);
  assert.equal(ctxA.swarm_controls.worktree_jailed_writes, true);
  assert.equal(h.getGrant(ctxA.grant_id).workspace_jailed, true);

  const grantA = h.getGrant(ctxA.grant_id);
  const grantB = h.getGrant(ctxB.grant_id);

  // 3. Identity spoofing check: forging member_name on grant fails SCOPE_DENIED
  const forgedGrant: Grant = {
    ...grantA,
    swarm: { ...grantA.swarm!, member_name: 'coordinator', role: 'coordinator', depth: 0 },
  };
  await assert.rejects(
    () => h.service.invoke(forgedGrant, 'swarm_status', {}),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // 4. Piggyback delta: worker-a posts @worker-b while worker-b is working -> worker-b sees piggyback on swarm_status!
  await h.service.invoke(grantA, 'swarm_post', {
    idempotency_key: 'post_a_1',
    kind: 'handoff',
    body: 'Implementation ready for review.',
    mentions: ['worker-b'],
  });
  const statusB = await h.service.invoke(grantB, 'swarm_status', {});
  assert.ok(statusB.piggyback_delta, 'Working peer must receive unread delta piggybacked on MCP response');

  // 5. Depth 2 helper cannot invoke swarm_spawn server-side
  await h.service.invoke(grantA, 'swarm_spawn', {
    idempotency_key: 'sp_helper_a',
    name: 'helper-a',
    brief: 'Check edge cases',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'helper-a');
  const ctxH = h.dispatched.find((d) => d.member.name === 'helper-a')!;
  const grantH = h.getGrant(ctxH.grant_id);
  await assert.rejects(
    () =>
      h.service.invoke(grantH, 'swarm_spawn', {
        idempotency_key: 'sp_depth_3',
        name: 'illegal-depth3',
        brief: 'Should fail',
        permission: 'read_only',
        workspace: 'inherit',
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // 6. Silent-turn fallback: helper-a settles with 0 swarm_post calls -> emits system_fallback & revokes grant!
  h.service.settleTurn(swarmId, 'helper-a', ctxH.session_id, ctxH.grant_id, 'worker-a', {
    outcome: 'succeeded',
    final_assistant_text: 'Edge case audit looks completely clean.',
    had_external_evidence: true,
  });
  assert.ok(h.revokedGrants.has(ctxH.grant_id), 'Per-turn grant must be revoked immediately on turn end');
  const board = h.store.readBoardMessages(swarmId, { limit: 50 }).messages;
  const fallbackMsg = board.find((m) => m.kind === 'system_fallback');
  assert.ok(fallbackMsg, 'Silent worker turn must produce a Host system_fallback message');
  assert.ok(fallbackMsg.body.includes('Edge case audit looks completely clean.'));

  // 7. Unlanded worktree kill guard
  const workerARec = h.store.getMember(swarmId, 'worker-a');
  h.setUnlanded([workerARec.checkout_id]);
  h.service.settleTurn(swarmId, 'worker-a', ctxA.session_id, ctxA.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
    had_external_evidence: true,
  });
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_kill', {
        idempotency_key: 'kill_a_reject',
        target_name: 'worker-a',
        worktree_action: 'require_landed',
      }),
    (err: { code?: string }) => err.code === 'UNLANDED_WORKTREE_CHANGES',
  );
  const killOk = await h.service.invoke(coordGrant, 'swarm_kill', {
    idempotency_key: 'kill_a_keep',
    target_name: 'worker-a',
    worktree_action: 'keep_branch',
  });
  assert.deepEqual(killOk.orphaned_children, ['helper-a']);

  // 8. DSH Swarm member gets ephemeral_dsh_home and atomic handoff_reincarnated model switch
  const dshSnap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_dsh',
    prompt: 'DSH swarm test',
    permission_ceiling: 'read_only',
    write_ceiling_confirmed: false,
    idempotency_key: 'start_dsh',
  })) as { swarm: { id: string } };
  const dshSwarmId = dshSnap.swarm.id;
  await h.service.dispatchMemberTurn(dshSwarmId, SWARM_COORDINATOR_NAME);
  const dshCoordCtx = h.dispatched.find((d) => d.swarm.id === dshSwarmId)!;
  assert.ok(dshCoordCtx.swarm_controls.ephemeral_dsh_home, 'DSH Swarm member must receive ephemeral_dsh_home');
  const dshCoordGrant = h.getGrant(dshCoordCtx.grant_id);

  await h.service.invoke(dshCoordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_dsh_w1',
    name: 'dsh-w1',
    brief: 'Analyze with DSH',
    permission: 'read_only',
    workspace: 'inherit',
  });
  const dshW1 = h.store.getMember(dshSwarmId, 'dsh-w1');
  assert.ok(dshW1.ephemeral_dsh_home);
  assert.notEqual(
    dshW1.ephemeral_dsh_home,
    h.store.getMember(dshSwarmId, SWARM_COORDINATOR_NAME).ephemeral_dsh_home,
    'Concurrent DSH Swarm members must get distinct ephemeral_dsh_home paths',
  );
  h.store.updateMemberState(dshSwarmId, 'dsh-w1', { member_state: 'waiting' });
  const switched = await h.service.invoke(dshCoordGrant, 'swarm_switch_model', {
    idempotency_key: 'sw_dsh_model',
    target_name: 'dsh-w1',
    model: 'deepseek-chat',
    reason: 'Faster analysis model',
  });
  assert.equal(switched.context_continuity, 'handoff_reincarnated');
  assert.equal(switched.member_epoch, 2);
});

test('reconcile_unknown batches stay silent while anyone is quarantined, wake the Coordinator once after the last, and resume_pending re-dispatches', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_reconcile',
    prompt: 'Split work',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_reconcile',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordCtx = h.dispatched[0]!;
  const coordGrant = h.getGrant(coordCtx.grant_id);
  const names = ['w-a', 'w-b', 'w-c'];
  for (const name of names) {
    await h.service.invoke(coordGrant, 'swarm_spawn', {
      idempotency_key: `sp_${name}`, name, brief: `Slice ${name}`, permission: 'read_only', workspace: 'inherit',
    });
  }
  h.service.settleTurn(swarmId, SWARM_COORDINATOR_NAME, coordCtx.session_id, coordCtx.grant_id, null, { outcome: 'succeeded' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const name of names) h.store.updateMemberState(swarmId, name, { member_state: 'unknown' });
  const coordinatorTurns = () => h.dispatched.filter((d) => d.member.name === SWARM_COORDINATOR_NAME).length;
  const lastPost = () => h.store.readBoardMessages(swarmId, {}).messages.at(-1)!;
  const before = coordinatorTurns();
  const pendingBefore = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME).pending_wake_seq;

  // A partial batch is a non-waking status update naming who is still quarantined.
  await h.service.ownerInvoke('swarm.reconcile_unknown', {
    swarm_id: swarmId, member_names: ['w-a', 'w-b'], resolution: 'stopped', idempotency_key: 'rec_ab',
  });
  assert.equal(h.store.getMember(swarmId, 'w-a').member_state, 'stopped');
  assert.equal(h.store.getMember(swarmId, 'w-b').member_state, 'stopped');
  let post = lastPost();
  assert.equal(post.kind, 'status_update');
  assert.deepEqual(post.mentions, []);
  assert.match(post.body, /@w-a, @w-b/);
  assert.match(post.body, /NOT removed/);
  assert.match(post.body, /Still quarantined: @w-c/);
  assert.equal(h.store.getMember(swarmId, SWARM_COORDINATOR_NAME).pending_wake_seq, pendingBefore);

  // Exactly one selector; a batch is validated as a whole before anything changes.
  await assert.rejects(
    h.service.ownerInvoke('swarm.reconcile_unknown', {
      swarm_id: swarmId, member_name: 'w-c', all_unknown: true, resolution: 'stopped', idempotency_key: 'rec_bad',
    }),
  );
  await assert.rejects(
    h.service.ownerInvoke('swarm.reconcile_unknown', {
      swarm_id: swarmId, member_names: ['w-c', 'w-a'], resolution: 'stopped', idempotency_key: 'rec_mixed',
    }),
    { code: 'CONFLICT' },
  );
  assert.equal(h.store.getMember(swarmId, 'w-c').member_state, 'unknown');

  // The last quarantined member wakes the Coordinator, once, after the debounce.
  await h.service.ownerInvoke('swarm.reconcile_unknown', {
    swarm_id: swarmId, all_unknown: true, resolution: 'stopped', idempotency_key: 'rec_rest',
  });
  post = lastPost();
  assert.equal(post.kind, 'directive');
  assert.deepEqual(post.mentions, [SWARM_COORDINATOR_NAME]);
  assert.doesNotMatch(post.body, /Still quarantined/);
  assert.equal(coordinatorTurns(), before, 'the wake is debounced, not immediate');
  await new Promise((resolve) => setTimeout(resolve, 1700));
  assert.equal(coordinatorTurns(), before + 1);

  // resume_pending re-dispatches a member whose unread mention was queued while quarantined.
  const member = h.store.getMember(swarmId, 'w-a');
  h.store.updateMemberState(swarmId, 'w-a', {
    member_state: 'unknown', active_session_id: null, active_grant_id: null,
    pending_wake_seq: member.delivered_seq + 1,
  });
  const workerTurns = h.dispatched.filter((d) => d.member.name === 'w-a').length;
  await h.service.ownerInvoke('swarm.reconcile_unknown', {
    swarm_id: swarmId, member_name: 'w-a', resolution: 'stopped', resume_pending: true, idempotency_key: 'rec_resume',
  });
  assert.match(lastPost().body, /re-dispatched now/);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(h.dispatched.filter((d) => d.member.name === 'w-a').length, workerTurns + 1);
});
