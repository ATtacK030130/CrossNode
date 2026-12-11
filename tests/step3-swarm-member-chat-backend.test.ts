import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { publicError, type Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import {
  SwarmService,
  type SwarmMemberMessageResult,
  type SwarmMemberSessionsResult,
  type SwarmTurnDispatchContext,
  type SwarmTurnSettlement,
} from '../packages/coordinator/src/swarm-service.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmStore,
  type SwarmProvider,
  type SwarmSnapshot,
} from '../packages/swarm/src/index.ts';

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

interface ProfileSpec {
  id: string;
  provider: SwarmProvider;
  node_id: string;
  model: string;
  reasoning_effort: string | null;
  revision: number;
}

function createMemberChatHarness(projectId = 'proj_chat') {
  let tick = Date.parse('2026-12-10T10:00:00.000Z');
  const nextIso = () => {
    tick += 1000;
    return new Date(tick).toISOString();
  };

  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      runtime_directory TEXT,
      last_activity_at TEXT
    );
    CREATE TABLE IF NOT EXISTS session_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      kind TEXT,
      payload_json TEXT,
      created_at TEXT
    );
  `);

  const store = new SwarmStore(db, { now: nextIso });
  const grants = new Map<string, Grant>();
  const issuedGrantInputs: Array<{ session_id: string; artifact_ids: string[] }> = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const validatedAttachments: Array<{
    projectId: string;
    provider: string;
    attachments: Array<{ artifact_id: string }>;
  }> = [];
  const interjectCalls: Array<{ sessionId: string; id: string; text: string }> = [];
  const cancelledSessions: string[] = [];
  const emittedEvents: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let grantSeq = 0;

  let dispatchHandler: (ctx: SwarmTurnDispatchContext) => Promise<SwarmTurnSettlement | void> =
    async () => ({
      outcome: 'succeeded',
      final_assistant_text: 'Completed turn.',
    });

  const mockHost = {
    config: {
      workspace: { id: projectId, root: 'D:/tmp/swarm-member-chat-test' },
      state_dir: 'D:/tmp/swarm-member-chat-test-state',
      grants: [],
    },
    files: { root: 'D:/tmp/swarm-member-chat-test', rootIdentity: 'mock_chat' },
    runningCommandsForCheckout: () => 0,
    store: {
      db: new DatabaseSync(':memory:'),
      revoke: () => {},
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const profiles = new Map<string, ProfileSpec>([
    [
      'prof_claude',
      {
        id: 'prof_claude',
        provider: 'claude',
        node_id: 'local',
        model: 'claude-opus-4-6',
        reasoning_effort: 'high',
        revision: 1,
      },
    ],
    [
      'prof_grok',
      {
        id: 'prof_grok',
        provider: 'grok',
        node_id: 'local',
        model: 'grok-4',
        reasoning_effort: 'medium',
        revision: 1,
      },
    ],
    [
      'prof_zcode',
      {
        id: 'prof_zcode',
        provider: 'zcode',
        node_id: 'local',
        model: 'zcode-pro',
        reasoning_effort: null,
        revision: 1,
      },
    ],
  ]);

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        const p = profiles.get(profileId);
        if (!p) throw new Error(`Profile not found: ${profileId}`);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
    },
    sessions: {
      create: () => ({ id: 'unused' }) as never,
      cancel: (sessionId: string) => {
        cancelledSessions.push(sessionId);
        return { id: sessionId, status: 'cancelled' } as never;
      },
      get: (sessionId: string) => ({ id: sessionId, status: 'succeeded' }) as never,
    } as unknown as SwarmService['ports']['sessions'],
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    validateAttachments: (pid, provider, attachments) => {
      validatedAttachments.push({ projectId: pid, provider, attachments: [...attachments] });
    },
    interjectionCapability: () => ({ supported: true }),
    interjectSession: async (sessionId, input) => {
      interjectCalls.push({ sessionId, id: input.id, text: input.text });
      return {
        status: 'accepted',
        delivery: 'current_turn',
        native_message_id: `steer_${interjectCalls.length}`,
      };
    },
    readWorkspaceSnapshot: async (_pid, checkoutId) => ({
      checkout_id: checkoutId,
      head_oid: 'head_chat_0',
      tree_oid: 'tree_chat_0',
      branch: 'main',
      dirty_files: [],
      is_git: true,
    }),
    issueGrant: async (input) => {
      const id = `grant_chat_${++grantSeq}`;
      const grant: Grant = {
        id,
        token_hash: 'sha256:' + '0'.repeat(64),
        workspace_id: input.project_id,
        session_id: input.session_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: input.artifact_ids,
        approval_tools: [],
        expires_at: '2026-12-11T00:00:00.000Z',
        workspace_jailed: input.workspace_jailed ?? false,
        swarm: input.swarm,
      };
      grants.set(id, grant);
      issuedGrantInputs.push({
        session_id: input.session_id,
        artifact_ids: [...input.artifact_ids],
      });
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return await dispatchHandler(ctx);
    },
    event: (kind, payload) => {
      emittedEvents.push({ kind, payload });
    },
    nowMs: () => tick,
  });

  return {
    db,
    store,
    service,
    projectId,
    dispatched,
    issuedGrantInputs,
    validatedAttachments,
    interjectCalls,
    cancelledSessions,
    emittedEvents,
    getGrant: (id: string) => {
      const g = grants.get(id);
      if (!g) throw new Error(`Grant not found: ${id}`);
      return g;
    },
    setDispatch: (fn: (ctx: SwarmTurnDispatchContext) => Promise<SwarmTurnSettlement | void>) => {
      dispatchHandler = fn;
    },
  };
}

test('memberSessions returns member metadata, brief, and chronological sessions window', async (t) => {
  const h = createMemberChatHarness();
  t.after(() => h.service.close());

  let coordGrantId = '';
  h.setDispatch(async (ctx) => {
    if (ctx.member.name === SWARM_COORDINATOR_NAME && !coordGrantId) {
      coordGrantId = ctx.grant_id;
      // Hold coordinator turn briefly so we can invoke swarm_spawn with its active grant.
      return undefined;
    }
    return { outcome: 'succeeded', final_assistant_text: `Done ${ctx.member.name}` };
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_sessions_1',
    prompt: 'Coordinate the member chat rollout.',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_sessions_1',
  })) as SwarmSnapshot;
  await flushMicrotasks();

  const coordGrant = h.getGrant(coordGrantId);
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_worker_alpha',
    name: 'worker-alpha',
    brief: 'Audit the backend member chat contracts and write unit tests.',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await flushMicrotasks();

  // Settle coordinator so it is idle too.
  h.service.settleTurn(
    started.swarm.id,
    SWARM_COORDINATOR_NAME,
    h.dispatched[0]!.session_id,
    coordGrantId,
    null,
    { outcome: 'succeeded', final_assistant_text: 'Spawned worker-alpha.' },
  );
  await flushMicrotasks();

  // Trigger two additional turns on worker-alpha via memberMessage -> total 3 sessions.
  await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'worker-alpha',
    text: 'Follow-up turn 2',
    priority: 'normal',
    idempotency_key: 'msg_alpha_turn_2',
  });
  await flushMicrotasks();

  await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'worker-alpha',
    text: 'Follow-up turn 3',
    priority: 'normal',
    idempotency_key: 'msg_alpha_turn_3',
  });
  await flushMicrotasks();

  const allWorkerSessions = h.service.memberSessions({
    swarm_id: started.swarm.id,
    member_name: 'worker-alpha',
  });
  assert.equal(allWorkerSessions.swarm_id, started.swarm.id);
  assert.equal(allWorkerSessions.member.name, 'worker-alpha');
  assert.equal(
    allWorkerSessions.full_brief,
    'Audit the backend member chat contracts and write unit tests.',
  );
  assert.ok(typeof allWorkerSessions.brief_seq === 'number' && allWorkerSessions.brief_seq >= 2);
  assert.equal(allWorkerSessions.sessions.length, 3);
  assert.ok(
    allWorkerSessions.sessions[0]!.created_at <= allWorkerSessions.sessions[1]!.created_at &&
      allWorkerSessions.sessions[1]!.created_at <= allWorkerSessions.sessions[2]!.created_at,
    'sessions should be ordered chronologically oldest -> newest',
  );

  // Limit window returns the latest 2 sessions, still in chronological order.
  const latestTwo = (await dispatchManagementProcedure(
    { swarmService: h.service } as never,
    'swarm.member_sessions',
    {
      swarm_id: started.swarm.id,
      member_name: 'worker-alpha',
      limit: 2,
    },
  )) as SwarmMemberSessionsResult;
  assert.equal(latestTwo.sessions.length, 2);
  assert.equal(latestTwo.sessions[0]!.session_id, allWorkerSessions.sessions[1]!.session_id);
  assert.equal(latestTwo.sessions[1]!.session_id, allWorkerSessions.sessions[2]!.session_id);

  // Coordinator brief resolves from initial directive.
  const coordSessions = (await h.service.ownerInvoke('swarm.member_sessions', {
    swarm_id: started.swarm.id,
    member_name: SWARM_COORDINATOR_NAME,
  })) as SwarmMemberSessionsResult;
  assert.equal(coordSessions.full_brief, 'Coordinate the member chat rollout.');
  assert.equal(coordSessions.brief_seq, 1);
  assert.ok(coordSessions.sessions.length >= 1);
  assert.equal(coordSessions.sessions[0]!.session_id, h.dispatched[0]!.session_id);

  // Unknown member throws NOT_FOUND.
  assert.throws(
    () =>
      h.service.memberSessions({
        swarm_id: started.swarm.id,
        member_name: 'no-such-worker',
      }),
    (err: unknown) => publicError(err).code === 'NOT_FOUND',
  );
});

test('memberMessage posts user-origin directive, wakes target, and replays idempotently without double-wake', async (t) => {
  const h = createMemberChatHarness();
  t.after(() => h.service.close());

  let coordGrantId = '';
  h.setDispatch(async (ctx) => {
    if (ctx.member.name === SWARM_COORDINATOR_NAME && !coordGrantId) {
      coordGrantId = ctx.grant_id;
      return undefined;
    }
    return { outcome: 'succeeded', final_assistant_text: 'Ack.' };
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_msg_1',
    prompt: 'Start team.',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_msg_1',
  })) as SwarmSnapshot;
  await flushMicrotasks();

  await h.service.invoke(h.getGrant(coordGrantId), 'swarm_spawn', {
    idempotency_key: 'spawn_scout',
    name: 'scout',
    brief: 'Scout files.',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await flushMicrotasks();

  const workerDispatchesBefore = h.dispatched.filter((d) => d.member.name === 'scout').length;
  assert.equal(workerDispatchesBefore, 1);

  const res1 = (await dispatchManagementProcedure(
    { swarmService: h.service } as never,
    'swarm.member_message',
    {
      swarm_id: started.swarm.id,
      member_name: 'scout',
      text: 'Please also check packages/swarm/src/contracts.ts',
      priority: 'urgent',
      idempotency_key: 'idem_member_msg_1',
    },
  )) as SwarmMemberMessageResult;
  await flushMicrotasks();

  assert.equal(res1.replayed, false);
  assert.equal(res1.post.kind, 'directive');
  assert.equal(res1.post.sender_name, null);
  assert.deepEqual(res1.post.mentions, ['scout']);
  assert.equal(res1.post.body, 'Please also check packages/swarm/src/contracts.ts');
  assert.equal(res1.delivery_receipts.length, 1);
  assert.equal(res1.delivery_receipts[0]!.target_name, 'scout');
  assert.equal(res1.delivery_receipts[0]!.status, 'queued');

  const workerDispatchesAfterFirst = h.dispatched.filter((d) => d.member.name === 'scout').length;
  assert.equal(workerDispatchesAfterFirst, 2);

  // User-origin direct message must NOT consume epoch wake budget.
  assert.equal(res1.snapshot.budget.wake_count, 1);

  // Idempotent replay returns same post, empty receipts, and does NOT wake target again.
  const res2 = await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'scout',
    text: 'Please also check packages/swarm/src/contracts.ts',
    priority: 'urgent',
    idempotency_key: 'idem_member_msg_1',
  });
  await flushMicrotasks();

  assert.equal(res2.replayed, true);
  assert.equal(res2.post.seq, res1.post.seq);
  assert.deepEqual(res2.delivery_receipts, []);
  assert.deepEqual(res2.urgent_receipts, []);
  assert.equal(h.dispatched.filter((d) => d.member.name === 'scout').length, 2);

  // Reusing the same idempotency_key with different text fails with IDEMPOTENCY_CONFLICT.
  await assert.rejects(
    () =>
      h.service.memberMessage({
        swarm_id: started.swarm.id,
        member_name: 'scout',
        text: 'Different body with same key',
        priority: 'urgent',
        idempotency_key: 'idem_member_msg_1',
      }),
    (err: unknown) => publicError(err).code === 'IDEMPOTENCY_CONFLICT',
  );
});

test('memberMessage rejects non-active Swarms (paused, needs_attention, completed, cancelled, shutdown), killed/unknown members, and empty payloads', async (t) => {
  const h = createMemberChatHarness();
  t.after(() => h.service.close());

  let coordGrantId = '';
  h.setDispatch(async (ctx) => {
    if (ctx.member.name === SWARM_COORDINATOR_NAME && !coordGrantId) {
      coordGrantId = ctx.grant_id;
      return undefined;
    }
    return { outcome: 'succeeded', final_assistant_text: 'Ok.' };
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_guards_1',
    prompt: 'Test guards.',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_guards_1',
  })) as SwarmSnapshot;
  await flushMicrotasks();

  await h.service.invoke(h.getGrant(coordGrantId), 'swarm_spawn', {
    idempotency_key: 'spawn_worker_guard',
    name: 'worker-guard',
    brief: 'Guard check.',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await flushMicrotasks();

  // Empty text + empty attachments must be rejected.
  await assert.rejects(
    () =>
      h.service.memberMessage({
        swarm_id: started.swarm.id,
        member_name: 'worker-guard',
        text: '   ',
        attachments: [],
        idempotency_key: 'msg_empty_1',
      }),
    (err: unknown) => {
      const code = publicError(err).code;
      return code === 'INVALID_REQUEST' || code === 'INVALID_INPUT';
    },
  );

  // Fence worker-guard as unknown -> rejected with UNKNOWN_MEMBER_FENCED.
  h.store.updateMemberState(started.swarm.id, 'worker-guard', { member_state: 'unknown' });
  await assert.rejects(
    () =>
      h.service.memberMessage({
        swarm_id: started.swarm.id,
        member_name: 'worker-guard',
        text: 'Hello unknown',
        idempotency_key: 'msg_unknown_1',
      }),
    (err: unknown) => publicError(err).code === 'UNKNOWN_MEMBER_FENCED',
  );

  // Kill worker-guard -> rejected with INVALID_STATE.
  h.store.updateMemberState(started.swarm.id, 'worker-guard', { member_state: 'killed' });
  await assert.rejects(
    () =>
      h.service.memberMessage({
        swarm_id: started.swarm.id,
        member_name: 'worker-guard',
        text: 'Hello killed',
        idempotency_key: 'msg_killed_1',
      }),
    (err: unknown) => publicError(err).code === 'INVALID_STATE',
  );

  // Restore worker-guard to waiting and test every non-active Swarm status.
  h.store.updateMemberState(started.swarm.id, 'worker-guard', { member_state: 'waiting' });

  for (const status of ['paused', 'needs_attention', 'completed', 'cancelled', 'shutdown'] as const) {
    h.db.prepare('UPDATE swarms SET status = ? WHERE id = ?').run(status, started.swarm.id);
    await assert.rejects(
      () =>
        h.service.memberMessage({
          swarm_id: started.swarm.id,
          member_name: 'worker-guard',
          text: `Should fail in ${status}`,
          idempotency_key: `msg_status_${status}`,
        }),
      (err: unknown) => publicError(err).code === 'INVALID_STATE',
      `memberMessage must reject Swarm in status="${status}"`,
    );
  }
});

test('memberMessage supports attachment-only, text+attachments, urgent working delivery, and 7-provider parity (grok/zcode)', async (t) => {
  const h = createMemberChatHarness();
  t.after(() => h.service.close());

  let coordGrantId = '';
  let holdGrokTurn = false;
  h.setDispatch(async (ctx) => {
    if (ctx.member.name === SWARM_COORDINATOR_NAME && !coordGrantId) {
      coordGrantId = ctx.grant_id;
      return undefined;
    }
    if (ctx.member.name === 'grok-worker' && holdGrokTurn) {
      return undefined;
    }
    return { outcome: 'succeeded', final_assistant_text: `Handled by ${ctx.member.name}` };
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_att_1',
    prompt: 'Test attachments and providers.',
    permission_ceiling: 'read_only',
    authorized_slots: [
      {
        slot_id: 'slot_grok',
        agent_profile_id: 'prof_grok',
        provider: 'grok',
        node_id: 'local',
        model: 'grok-4',
        reasoning_effort: 'medium',
        max_instances: 1,
        display_label: 'Grok 4',
      },
      {
        slot_id: 'slot_zcode',
        agent_profile_id: 'prof_zcode',
        provider: 'zcode',
        node_id: 'local',
        model: 'zcode-pro',
        reasoning_effort: null,
        max_instances: 1,
        display_label: 'ZCode Pro',
      },
    ],
    idempotency_key: 'start_att_1',
  })) as SwarmSnapshot;
  await flushMicrotasks();

  const coordGrant = h.getGrant(coordGrantId);
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_grok_1',
    name: 'grok-worker',
    brief: 'Analyze visual specs with Grok.',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: 'slot_grok',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_zcode_1',
    name: 'zcode-worker',
    brief: 'Inspect code with ZCode.',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: 'slot_zcode',
  });
  await flushMicrotasks();

  // 1. Attachment-only message to zcode-worker
  const attOnlyRes = await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'zcode-worker',
    text: '',
    attachments: [{ artifact_id: 'art_zcode_1' }],
    priority: 'urgent',
    idempotency_key: 'msg_zcode_att_only',
  });
  await flushMicrotasks();

  assert.equal(attOnlyRes.post.body, 'Please inspect the attached files.');
  assert.deepEqual(attOnlyRes.post.artifact_ids, ['art_zcode_1']);
  assert.equal(h.validatedAttachments.at(-1)?.provider, 'zcode');
  const zcodeTurn = h.dispatched.filter((d) => d.member.name === 'zcode-worker').at(-1)!;
  assert.deepEqual(zcodeTurn.attachments, [{ artifact_id: 'art_zcode_1' }]);
  const zcodeGrant = h.issuedGrantInputs.find((g) => g.session_id === zcodeTurn.session_id)!;
  assert.ok(zcodeGrant.artifact_ids.includes('art_zcode_1'));

  // 2. Text + attachments to grok-worker while holding its turn in working state
  holdGrokTurn = true;
  const grokRes1 = await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'grok-worker',
    text: 'Inspect this screenshot carefully.',
    attachments: [{ artifact_id: 'art_grok_1' }],
    priority: 'urgent',
    idempotency_key: 'msg_grok_text_att',
  });
  await flushMicrotasks();

  assert.equal(grokRes1.post.body, 'Inspect this screenshot carefully.');
  assert.deepEqual(grokRes1.post.artifact_ids, ['art_grok_1']);
  assert.equal(h.validatedAttachments.at(-1)?.provider, 'grok');
  const grokWorkingTurn = h.dispatched.filter((d) => d.member.name === 'grok-worker').at(-1)!;
  assert.deepEqual(grokWorkingTurn.attachments, [{ artifact_id: 'art_grok_1' }]);
  assert.equal(h.store.getMember(started.swarm.id, 'grok-worker').member_state, 'working');

  // 3. Urgent text-only steer while grok-worker is working uses native interjection
  const steerRes = await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'grok-worker',
    text: 'Also verify header alignment.',
    priority: 'urgent',
    idempotency_key: 'msg_grok_steer',
  });
  assert.equal(h.interjectCalls.length, 1);
  assert.equal(steerRes.urgent_receipts.length, 1);
  assert.equal(steerRes.urgent_receipts[0]!.delivery, 'mid_turn_steer');
  assert.equal(steerRes.urgent_receipts[0]!.status, 'accepted');

  // 4. Urgent attachment message while grok-worker is working (interrupt_if_unsteerable: false)
  // must NOT use text-only steer; stays queued for next fresh turn.
  const queuedAttRes = await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'grok-worker',
    text: '',
    attachments: [{ artifact_id: 'art_grok_2' }],
    priority: 'urgent',
    interrupt_if_unsteerable: false,
    idempotency_key: 'msg_grok_att_queued',
  });
  assert.equal(h.interjectCalls.length, 1, 'must not steer attachments over text-only interjection');
  assert.equal(queuedAttRes.urgent_receipts[0]!.delivery, 'queued_next_turn');
  assert.equal(queuedAttRes.urgent_receipts[0]!.reason, 'attachments_require_fresh_turn');

  // 5. Urgent attachment message while grok-worker is working with interrupt_if_unsteerable: true
  // cancels active turn and immediately dispatches a fresh turn with the new attachment.
  holdGrokTurn = false;
  const interruptAttRes = await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: 'grok-worker',
    text: 'Switch to this updated spec immediately.',
    attachments: [{ artifact_id: 'art_grok_3' }],
    priority: 'urgent',
    interrupt_if_unsteerable: true,
    idempotency_key: 'msg_grok_att_interrupt',
  });
  await flushMicrotasks();

  assert.equal(interruptAttRes.urgent_receipts[0]!.delivery, 'cancelled_and_requeued');
  assert.equal(interruptAttRes.urgent_receipts[0]!.status, 'cancelled_requeued');
  assert.ok(h.cancelledSessions.includes(grokWorkingTurn.session_id));

  const grokFreshTurn = h.dispatched.filter((d) => d.member.name === 'grok-worker').at(-1)!;
  assert.notEqual(grokFreshTurn.session_id, grokWorkingTurn.session_id);
  const freshArtifactIds = (grokFreshTurn.attachments ?? []).map((a) => a.artifact_id);
  assert.ok(freshArtifactIds.includes('art_grok_2'));
  assert.ok(freshArtifactIds.includes('art_grok_3'));
});

test('resolveMemberTelemetryTarget resolves active/latest session across grok & zcode and enforces project isolation', async (t) => {
  const h = createMemberChatHarness('proj_telemetry');
  t.after(() => h.service.close());

  let coordGrantId = '';
  let holdGrok = true;
  h.setDispatch(async (ctx) => {
    if (ctx.member.name === SWARM_COORDINATOR_NAME && !coordGrantId) {
      coordGrantId = ctx.grant_id;
      return undefined;
    }
    if (ctx.member.name === 'grok-telemetry' && holdGrok) {
      return undefined;
    }
    return { outcome: 'succeeded', final_assistant_text: 'Settled.' };
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_tel_1',
    prompt: 'Telemetry test.',
    permission_ceiling: 'read_only',
    authorized_slots: [
      {
        slot_id: 'slot_grok_t',
        agent_profile_id: 'prof_grok',
        provider: 'grok',
        node_id: 'local',
        model: 'grok-4',
        reasoning_effort: 'medium',
        max_instances: 1,
        display_label: 'Grok 4',
      },
      {
        slot_id: 'slot_zcode_t',
        agent_profile_id: 'prof_zcode',
        provider: 'zcode',
        node_id: 'local',
        model: 'zcode-pro',
        reasoning_effort: null,
        max_instances: 1,
        display_label: 'ZCode Pro',
      },
    ],
    idempotency_key: 'start_tel_1',
  })) as SwarmSnapshot;
  await flushMicrotasks();

  const coordGrant = h.getGrant(coordGrantId);
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_grok_tel',
    name: 'grok-telemetry',
    brief: 'Run Grok telemetry check.',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: 'slot_grok_t',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_zcode_tel',
    name: 'zcode-telemetry',
    brief: 'Run ZCode telemetry check.',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: 'slot_zcode_t',
  });
  await flushMicrotasks();

  const grokTurn = h.dispatched.find((d) => d.member.name === 'grok-telemetry')!;
  const zcodeTurn = h.dispatched.find((d) => d.member.name === 'zcode-telemetry')!;

  // Active working worker resolves active_session_id
  const activeGrokTarget = h.service.resolveMemberTelemetryTarget(
    h.projectId,
    started.swarm.id,
    'grok-telemetry',
  );
  assert.deepEqual(activeGrokTarget, {
    projectId: h.projectId,
    swarmId: started.swarm.id,
    memberName: 'grok-telemetry',
    sessionId: grokTurn.session_id,
    agentProfileId: 'prof_grok',
    provider: 'grok',
    model: 'grok-4',
    reasoningEffort: 'medium',
    conversationId: 'conv_tel_1',
  });

  // Settled idle worker resolves most recent swarm_member_sessions row
  const settledZcodeTarget = h.service.resolveMemberTelemetryTarget(
    h.projectId,
    started.swarm.id,
    'zcode-telemetry',
  );
  assert.equal(h.store.getMember(started.swarm.id, 'zcode-telemetry').active_session_id, null);
  assert.deepEqual(settledZcodeTarget, {
    projectId: h.projectId,
    swarmId: started.swarm.id,
    memberName: 'zcode-telemetry',
    sessionId: zcodeTurn.session_id,
    agentProfileId: 'prof_zcode',
    provider: 'zcode',
    model: 'zcode-pro',
    reasoningEffort: null,
    conversationId: 'conv_tel_1',
  });

  // Settle grok-telemetry and verify fallback still returns its latest session_id
  holdGrok = false;
  h.service.settleTurn(
    started.swarm.id,
    'grok-telemetry',
    grokTurn.session_id,
    grokTurn.grant_id,
    null,
    { outcome: 'succeeded', final_assistant_text: 'Grok done.' },
  );
  const postSettleGrok = h.service.resolveMemberTelemetryTarget(
    h.projectId,
    started.swarm.id,
    'grok-telemetry',
  );
  assert.equal(postSettleGrok?.sessionId, grokTurn.session_id);

  // Project isolation: wrong projectId MUST return null
  assert.equal(
    h.service.resolveMemberTelemetryTarget('proj_other', started.swarm.id, 'grok-telemetry'),
    null,
  );
  assert.equal(
    h.service.resolveMemberTelemetryTarget(h.projectId, 'swarm_nonexistent', 'grok-telemetry'),
    null,
  );
  assert.equal(
    h.service.resolveMemberTelemetryTarget(h.projectId, started.swarm.id, 'no-such-member'),
    null,
  );
});

test('memberSessions returns projected assistant_output, assistant_text, and assistant_output_seq for Antigravity ACP turns (completed and active)', async (t) => {
  const h = createMemberChatHarness();
  t.after(() => h.service.close());
  h.db.exec('ALTER TABLE agent_sessions ADD COLUMN provider TEXT');

  let coordTurn1: SwarmTurnDispatchContext | null = null;
  let coordTurn2: SwarmTurnDispatchContext | null = null;
  let turnNum = 0;

  h.setDispatch(async (ctx) => {
    if (ctx.member.name !== SWARM_COORDINATOR_NAME) return { outcome: 'succeeded', final_assistant_text: 'ok' };
    turnNum += 1;
    if (turnNum === 1) {
      coordTurn1 = ctx;
      h.db
        .prepare('INSERT INTO agent_sessions(id, status, provider) VALUES(?, ?, ?)')
        .run(ctx.session_id, 'succeeded', 'antigravity');
      const insertEv = h.db.prepare(
        'INSERT INTO session_events(session_id, kind, payload_json, created_at) VALUES(?, ?, ?, ?)',
      );
      const now = '2026-12-10T10:01:00.000Z';
      insertEv.run(
        ctx.session_id,
        'session.started',
        JSON.stringify({
          native: {
            method: 'crossnode/antigravity',
            params: { event: 'session_started', sessionId: 'agy_nat_1' },
          },
        }),
        now,
      );
      insertEv.run(
        ctx.session_id,
        'message.delta',
        JSON.stringify({
          text: 'Checking durable-runtime.ts first.',
          native: {
            method: 'session/update',
            params: {
              sessionId: 'agy_nat_1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'Checking durable-runtime.ts first.' },
              },
            },
          },
        }),
        now,
      );
      insertEv.run(
        ctx.session_id,
        'tool.requested',
        JSON.stringify({
          tool: 'Read files',
          tool_call_id: 'tc_agy_1',
          native: {
            method: 'session/update',
            params: {
              sessionId: 'agy_nat_1',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc_agy_1',
                title: 'Read files',
              },
            },
          },
        }),
        now,
      );
      insertEv.run(
        ctx.session_id,
        'message.delta',
        JSON.stringify({
          text: 'All 181 tests passed ',
          native: {
            method: 'session/update',
            params: {
              sessionId: 'agy_nat_1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'All 181 tests passed ' },
              },
            },
          },
        }),
        now,
      );
      insertEv.run(
        ctx.session_id,
        'message.delta',
        JSON.stringify({
          text: 'with zero TypeScript errors.',
          native: {
            method: 'session/update',
            params: {
              sessionId: 'agy_nat_1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'with zero TypeScript errors.' },
              },
            },
          },
        }),
        now,
      );
      insertEv.run(
        ctx.session_id,
        'turn.finished',
        JSON.stringify({
          status: 'completed',
          native_session_id: 'agy_nat_1',
          native: {
            method: 'crossnode/antigravity',
            params: {
              event: 'turn_finished',
              sessionId: 'agy_nat_1',
              status: 'completed',
              stopReason: 'end_turn',
            },
          },
        }),
        now,
      );
      return { outcome: 'succeeded', final_assistant_text: 'All 181 tests passed with zero TypeScript errors.' };
    }
    coordTurn2 = ctx;
    h.db
      .prepare('INSERT INTO agent_sessions(id, status, provider) VALUES(?, ?, ?)')
      .run(ctx.session_id, 'running', 'antigravity');
    const insertEv = h.db.prepare(
      'INSERT INTO session_events(session_id, kind, payload_json, created_at) VALUES(?, ?, ?, ?)',
    );
    const now = '2026-12-10T10:02:00.000Z';
    insertEv.run(
      ctx.session_id,
      'session.started',
      JSON.stringify({
        native: {
          method: 'crossnode/antigravity',
          params: { event: 'session_started', sessionId: 'agy_nat_1' },
        },
      }),
      now,
    );
    insertEv.run(
      ctx.session_id,
      'message.delta',
      JSON.stringify({
        text: 'Streaming live update...',
        native: {
          method: 'session/update',
          params: {
            sessionId: 'agy_nat_1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Streaming live update...' },
            },
          },
        },
      }),
      now,
    );
    return undefined;
  });

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: h.projectId,
    host_conversation_id: 'conv_agy_sessions',
    prompt: 'Verify agy member chat projection.',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_agy_sessions',
  })) as SwarmSnapshot;
  await flushMicrotasks();
  assert.ok(coordTurn1);

  await h.service.memberMessage({
    swarm_id: started.swarm.id,
    member_name: SWARM_COORDINATOR_NAME,
    text: 'Follow up with a live turn',
    priority: 'urgent',
    idempotency_key: 'msg_agy_turn2',
  });
  await flushMicrotasks();
  assert.ok(coordTurn2);

  const res = h.service.memberSessions({
    swarm_id: started.swarm.id,
    member_name: SWARM_COORDINATOR_NAME,
    limit: 10,
  });

  assert.equal(res.sessions.length, 2);
  const completedEntry = res.sessions[0]!;
  // Assigned inside the dispatch callback, so TS narrows the `let` to `null` (then `never`).
  assert.equal(completedEntry.session_id, (coordTurn1 as SwarmTurnDispatchContext | null)?.session_id);
  assert.equal(completedEntry.status, 'succeeded');
  assert.ok(completedEntry.assistant_output, 'Completed Antigravity turn must include assistant_output');
  assert.equal(completedEntry.assistant_output.status, 'completed');
  assert.deepEqual(
    completedEntry.assistant_output.messages.map((m) => m.text),
    ['Checking durable-runtime.ts first.', 'All 181 tests passed with zero TypeScript errors.'],
  );
  assert.equal(
    completedEntry.assistant_text,
    'Checking durable-runtime.ts first.\n\nAll 181 tests passed with zero TypeScript errors.',
  );
  assert.ok((completedEntry.assistant_output_seq ?? 0) > 0);

  const liveEntry = res.sessions[1]!;
  assert.equal(liveEntry.session_id, (coordTurn2 as SwarmTurnDispatchContext | null)?.session_id);
  assert.equal(liveEntry.status, 'active');
  assert.ok(liveEntry.assistant_output, 'Active Antigravity turn must include streaming assistant_output');
  assert.equal(liveEntry.assistant_output.status, 'streaming');
  assert.equal(liveEntry.assistant_text, 'Streaming live update...');
  assert.ok((liveEntry.assistant_output_seq ?? 0) > (completedEntry.assistant_output_seq ?? 0));
});
