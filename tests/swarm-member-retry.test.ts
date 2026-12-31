import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fail, type Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { SwarmService } from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore } from '../packages/swarm/src/index.ts';

interface MemberRetryResult {
  target_name: string;
  queued: boolean;
  reason: string | null;
  snapshot: ReturnType<SwarmStore['snapshot']>;
}

function createSwarmRetryHarness() {
  const now = Date.parse('2026-12-10T08:00:00.000Z');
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
  const store = new SwarmStore(db, { now: () => new Date(now).toISOString() });
  const grants: Grant[] = [];
  const sessionCreateInputs: Array<Record<string, unknown>> = [];
  const sessionRecords = new Map<
    string,
    {
      id: string;
      node_id: string;
      status: string;
      native_session_id?: string | null;
      result?: Record<string, unknown> | null;
    }
  >();
  const liveSessions = new Map<string, { done: Promise<void> }>();
  const doneResolvers = new Map<string, () => void>();
  let grantSeq = 0;

  const mockHost = {
    config: {
      workspace: { id: 'proj_retry', root: 'D:/tmp/swarm-retry-test' },
      state_dir: 'D:/tmp/swarm-retry-test-state',
      grants,
    },
    files: { root: 'D:/tmp/swarm-retry-test', rootIdentity: 'mock_retry' },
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
  ]);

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
      create: (input: unknown) => {
        const rec = input as Record<string, unknown>;
        sessionCreateInputs.push(rec);
        const id = String(rec.id);
        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        liveSessions.set(id, { done });
        doneResolvers.set(id, resolveDone);
        sessionRecords.set(id, { id, node_id: 'local', status: 'running', native_session_id: null, result: null });
        return { id } as never;
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: (sessionId: string) => {
        const found = sessionRecords.get(sessionId);
        if (!found) fail('NOT_FOUND', `Session ${sessionId} not found`);
        return found as never;
      },
      live: liveSessions as never,
    } as unknown as SwarmService['ports']['sessions'],
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      head_oid: 'head_0',
      tree_oid: 'tree_0',
      branch: 'main',
      dirty_files: [],
      is_git: true,
    }),
    issueGrant: async (input) => {
      const id = `grant_retry_${++grantSeq}`;
      const grant: Grant = {
        id,
        token_hash: 'sha256:' + '0'.repeat(64),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(now + 3600_000).toISOString(),
        command_profiles: [],
        browser_ids: [],
        visual_origins: [],
        artifact_ids: [],
        approval_tools: [],
        workspace_jailed: input.workspace_jailed,
        swarm: input.swarm,
        ...(input.native_permissions ? { native_permissions: input.native_permissions } : {}),
      };
      grants.push(grant);
      return { id };
    },
    hasUnlandedChanges: () => false,
    nowMs: () => now,
  });

  const waitFor = async (predicate: () => boolean, label: string) => {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
      if (Date.now() > deadline) {
        assert.fail(`Timed out waiting for: ${label}`);
      }
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  const finishRealSession = async (
    sessionId: string,
    finalState: {
      status: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
      native_session_id?: string | null;
      result?: Record<string, unknown> | null;
    },
  ) => {
    sessionRecords.set(sessionId, { id: sessionId, node_id: 'local', ...finalState });
    const resolve = doneResolvers.get(sessionId);
    assert.ok(resolve, `Expected live session resolver for ${sessionId}`);
    liveSessions.delete(sessionId);
    doneResolvers.delete(sessionId);
    resolve();
    await new Promise((r) => setTimeout(r, 25));
  };

  const sessionsForMember = (memberName: string) =>
    grants
      .filter((g) => g.swarm?.member_name === memberName)
      .map((g) => sessionCreateInputs.find((inp) => String(inp.id) === g.session_id))
      .filter((inp): inp is Record<string, unknown> => Boolean(inp));

  return {
    db,
    store,
    service,
    grants,
    sessionCreateInputs,
    waitFor,
    finishRealSession,
    sessionsForMember,
  };
}

test('swarm.member_retry retries ONLY the targeted failed member without waking peers or resuming a paused swarm', async (t) => {
  const h = createSwarmRetryHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_retry',
    host_conversation_id: 'conv_targeted',
    title: 'Targeted Retry',
    goal: 'Retry only one failed worker',
    prompt: 'Spawn two workers',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_targeted_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.grants[0]!;

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_a',
    name: 'worker-a',
    brief: 'Task A',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_b',
    name: 'worker-b',
    brief: 'Task B',
    permission: 'workspace_full',
    workspace: 'inherit',
  });

  await h.waitFor(
    () => h.sessionsForMember('worker-a').length === 1 && h.sessionsForMember('worker-b').length === 1,
    'both workers initial dispatch',
  );
  const aTurn1 = String(h.sessionsForMember('worker-a')[0]!.id);
  const bTurn1 = String(h.sessionsForMember('worker-b')[0]!.id);

  await h.finishRealSession(aTurn1, {
    status: 'failed',
    native_session_id: 'native_a_1',
    result: { stop_reason: 'timeout' },
  });
  await h.finishRealSession(bTurn1, {
    status: 'failed',
    native_session_id: 'native_b_1',
    result: { stop_reason: 'timeout' },
  });

  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'failed');
  assert.equal(h.store.getMember(swarmId, 'worker-b').member_state, 'failed');

  // 1) While swarm is paused, member_retry must NOT resume swarm or wake worker-a.
  await h.service.ownerInvoke('swarm.pause', { swarm_id: swarmId, reason: 'Owner paused' });
  const pausedRes = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-a',
    idempotency_key: 'retry_paused_1',
  })) as MemberRetryResult;
  assert.equal(pausedRes.target_name, 'worker-a');
  assert.equal(pausedRes.queued, false);
  assert.equal(pausedRes.reason, 'swarm_paused');
  assert.equal(h.store.getSwarm(swarmId).status, 'paused');
  assert.equal(h.store.getMember(swarmId, 'worker-a').member_state, 'failed');
  assert.equal(h.sessionsForMember('worker-a').length, 1);

  // 2) While swarm is needs_attention, member_retry retries ONLY worker-a (leaves worker-b failed and swarm status untouched).
  h.db.prepare("UPDATE swarms SET status = 'needs_attention', attention_reason = 'Check worker' WHERE id = ?").run(swarmId);
  const retryRes = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-a',
    idempotency_key: 'retry_worker_a_1',
  })) as MemberRetryResult;
  assert.equal(retryRes.target_name, 'worker-a');
  assert.equal(retryRes.queued, true);
  assert.equal(retryRes.reason, null);
  assert.equal(h.store.getSwarm(swarmId).status, 'needs_attention');

  await h.waitFor(() => h.sessionsForMember('worker-a').length === 2, 'worker-a targeted retry dispatch');
  // Give event loop a chance to prove worker-b is NOT woken.
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.sessionsForMember('worker-b').length, 1);
  assert.equal(h.store.getMember(swarmId, 'worker-b').member_state, 'failed');

  // 3) Retrying an already active member returns already_active.
  const activeRes = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-a',
    idempotency_key: 'retry_active_1',
  })) as MemberRetryResult;
  assert.equal(activeRes.queued, false);
  assert.equal(activeRes.reason, 'already_active');

  // 4) Retrying a closed swarm fails with SWARM_CLOSED.
  h.store.shutdownSwarm(swarmId, { status: 'completed' });
  await assert.rejects(
    async () =>
      await h.service.ownerInvoke('swarm.member_retry', {
        swarm_id: swarmId,
        target_name: 'worker-b',
        idempotency_key: 'retry_closed_1',
      }),
    (err: { code?: string }) => err.code === 'SWARM_CLOSED',
  );
});

test('swarm.member_retry returns no_pending_task without faking queued when pending_wake_seq <= acked_seq', async (t) => {
  const h = createSwarmRetryHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_retry',
    host_conversation_id: 'conv_no_task',
    title: 'No Pending Task',
    goal: 'Reject retry when no unacked wake exists',
    prompt: 'Spawn worker-idle',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_no_task_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.grants[0]!;
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_idle',
    name: 'worker-idle',
    brief: 'Run once',
    permission: 'workspace_full',
    workspace: 'inherit',
  });

  await h.waitFor(() => h.sessionsForMember('worker-idle').length === 1, 'worker-idle initial dispatch');
  const turn1Id = String(h.sessionsForMember('worker-idle')[0]!.id);
  await h.finishRealSession(turn1Id, {
    status: 'succeeded',
    native_session_id: 'native_idle_1',
  });

  // Member has acked its only task (pending_wake_seq <= acked_seq); simulate it entering failed state with no pending work.
  const settled = h.store.getMember(swarmId, 'worker-idle');
  assert.ok(settled.pending_wake_seq <= settled.acked_seq);
  h.store.updateMemberState(swarmId, 'worker-idle', {
    member_state: 'failed',
    last_error: { code: 'RUNTIME_FAILED', message: 'Late failure after ack' },
  });

  const res = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-idle',
    idempotency_key: 'retry_no_task_1',
  })) as MemberRetryResult;

  assert.equal(res.target_name, 'worker-idle');
  assert.equal(res.queued, false);
  assert.equal(res.reason, 'no_pending_task');
  assert.equal(h.store.getMember(swarmId, 'worker-idle').member_state, 'failed');
  const snapMember = res.snapshot.members.find((m) => m.name === 'worker-idle');
  assert.equal(snapMember?.member_state, 'failed');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.sessionsForMember('worker-idle').length, 1);

  // Also verify budget_exhausted guard when pending work exists.
  h.store.updateMemberState(swarmId, 'worker-idle', {
    pending_wake_seq: settled.acked_seq + 1,
  });
  h.db.prepare('UPDATE swarms SET epoch_wake_count = epoch_wake_limit WHERE id = ?').run(swarmId);
  const budgetRes = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-idle',
    idempotency_key: 'retry_budget_1',
  })) as MemberRetryResult;
  assert.equal(budgetRes.queued, false);
  assert.equal(budgetRes.reason, 'budget_exhausted');
  assert.equal(h.store.getMember(swarmId, 'worker-idle').member_state, 'failed');
  assert.equal(h.sessionsForMember('worker-idle').length, 1);
});

for (const failureCode of ['CLAUDE_AUTHENTICATION_FAILED', 'NATIVE_CONTEXT_UNREADABLE'])
test(`retrying a member that failed with ${failureCode} preserves native_session_id and uses resume_from`, async (t) => {
  const h = createSwarmRetryHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_retry',
    host_conversation_id: 'conv_auth_fail',
    title: 'Auth Failure Retry',
    goal: 'Preserve native session across auth failure',
    prompt: 'Spawn worker-auth',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_auth_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.grants[0]!;
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_auth',
    name: 'worker-auth',
    brief: 'Run auth-sensitive task',
    permission: 'workspace_full',
    workspace: 'inherit',
  });

  await h.waitFor(() => h.sessionsForMember('worker-auth').length === 1, 'worker-auth turn 1');
  const turn1Id = String(h.sessionsForMember('worker-auth')[0]!.id);
  await h.finishRealSession(turn1Id, {
    status: 'failed',
    native_session_id: 'native_claude_auth_1',
    result: {
      error: {
        code: failureCode,
        message: 'Claude login expired; please re-authenticate.',
      },
    },
  });

  // Must stay failed (no automatic cold-start fallback) and preserve native_session_id.
  await new Promise((r) => setTimeout(r, 30));
  const afterFail = h.store.getMember(swarmId, 'worker-auth');
  assert.equal(afterFail.member_state, 'failed');
  assert.equal(afterFail.native_session_id, 'native_claude_auth_1');
  assert.equal(afterFail.last_error?.code, failureCode);
  assert.equal(h.sessionsForMember('worker-auth').length, 1);

  // Targeted retry must resume from turn1Id (no cold-start or self_handoff).
  const retryRes = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-auth',
    idempotency_key: 'retry_auth_1',
  })) as MemberRetryResult;
  assert.equal(retryRes.queued, true);

  await h.waitFor(() => h.sessionsForMember('worker-auth').length === 2, 'worker-auth turn 2');
  const turn2Input = h.sessionsForMember('worker-auth')[1]!;
  assert.equal(turn2Input.resume_from, turn1Id);
  assert.doesNotMatch(String(turn2Input.prompt), /<swarm_self_handoff_pack/);

  // Even if the resumed turn fails AGAIN with the same error, still no cold-start fallback.
  await h.finishRealSession(String(turn2Input.id), {
    status: 'failed',
    native_session_id: 'native_claude_auth_1',
    result: {
      error: {
        code: failureCode,
        message: 'Still unauthenticated.',
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.store.getMember(swarmId, 'worker-auth').member_state, 'failed');
  assert.equal(h.store.getMember(swarmId, 'worker-auth').native_session_id, 'native_claude_auth_1');
  assert.equal(h.sessionsForMember('worker-auth').length, 2);
});

test('async NATIVE_SESSION_MISMATCH triggers ONE self_handoff cold-start fallback only when no evidence committed and never loops', async (t) => {
  const h = createSwarmRetryHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_retry',
    host_conversation_id: 'conv_mismatch',
    title: 'Non-Resumable Fallback',
    goal: 'Strict one-shot cold-start fallback on NATIVE_SESSION_MISMATCH',
    prompt: 'Spawn worker-clean and worker-evidenced',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_mismatch_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.grants[0]!;

  // --- Worker 1: clean failure (no evidence, no posts) -> ONE self_handoff cold-start fallback, no loop ---
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_clean',
    name: 'worker-clean',
    brief: 'Implement slice cleanly',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.waitFor(() => h.sessionsForMember('worker-clean').length === 1, 'worker-clean turn 1');
  const cleanTurn1Id = String(h.sessionsForMember('worker-clean')[0]!.id);

  // Turn 1 fails transiently with timeout, saving native_session_id so Turn 2 will resume.
  await h.finishRealSession(cleanTurn1Id, {
    status: 'failed',
    native_session_id: 'native_clean_1',
    result: { stop_reason: 'timeout' },
  });

  // Owner retries worker-clean -> Turn 2 dispatches with resume_from = cleanTurn1Id.
  const retryClean = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-clean',
    idempotency_key: 'retry_clean_1',
  })) as MemberRetryResult;
  assert.equal(retryClean.queued, true);
  await h.waitFor(() => h.sessionsForMember('worker-clean').length === 2, 'worker-clean turn 2 (resumed)');
  const cleanTurn2Input = h.sessionsForMember('worker-clean')[1]!;
  const cleanTurn2Id = String(cleanTurn2Input.id);
  assert.equal(cleanTurn2Input.resume_from, cleanTurn1Id);

  // Turn 2 fails asynchronously with NATIVE_SESSION_MISMATCH and NO committed evidence/posts.
  await h.finishRealSession(cleanTurn2Id, {
    status: 'failed',
    native_session_id: 'native_clean_stale',
    result: {
      error: {
        code: 'NATIVE_SESSION_MISMATCH',
        message: 'Provider rejected resumed native session id.',
      },
    },
  });

  // One-shot cold-start fallback MUST auto-dispatch Turn 3 with self_handoff and NO resume_from, clearing native_session_id.
  await h.waitFor(() => h.sessionsForMember('worker-clean').length === 3, 'worker-clean turn 3 (cold fallback)');
  const cleanTurn3Input = h.sessionsForMember('worker-clean')[2]!;
  const cleanTurn3Id = String(cleanTurn3Input.id);
  assert.equal(cleanTurn3Input.resume_from, undefined);
  assert.match(String(cleanTurn3Input.prompt), /<swarm_protocol role="worker"/);
  assert.match(String(cleanTurn3Input.prompt), /<swarm_self_handoff_pack /);
  assert.equal(h.store.getMember(swarmId, 'worker-clean').native_session_id, null);

  // If the cold-started Turn 3 ALSO fails, it must NOT loop.
  await h.finishRealSession(cleanTurn3Id, {
    status: 'failed',
    native_session_id: 'native_clean_3',
    result: {
      error: {
        code: 'NATIVE_SESSION_MISMATCH',
        message: 'Cold-started session also failed.',
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.store.getMember(swarmId, 'worker-clean').member_state, 'failed');
  assert.equal(h.sessionsForMember('worker-clean').length, 3);

  // Even if owner manually retries Turn 4 (which resumes with native_clean_3?) — wait: native_clean_3 wasn't persisted on NATIVE_SESSION_MISMATCH,
  // so verify manually setting native_session_id + retrying + failing with NATIVE_SESSION_MISMATCH STILL does NOT trigger a 2nd auto-fallback before a success!
  h.store.updateMemberState(swarmId, 'worker-clean', { native_session_id: 'native_clean_manual' });
  const retryClean2 = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-clean',
    idempotency_key: 'retry_clean_2',
  })) as MemberRetryResult;
  assert.equal(retryClean2.queued, true);
  await h.waitFor(() => h.sessionsForMember('worker-clean').length === 4, 'worker-clean turn 4 (manual retry)');
  const cleanTurn4Input = h.sessionsForMember('worker-clean')[3]!;
  assert.equal(cleanTurn4Input.resume_from, cleanTurn3Id);
  await h.finishRealSession(String(cleanTurn4Input.id), {
    status: 'failed',
    result: {
      error: {
        code: 'NATIVE_SESSION_MISMATCH',
        message: 'Second non-resumable failure before any success.',
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.store.getMember(swarmId, 'worker-clean').member_state, 'failed');
  assert.equal(h.sessionsForMember('worker-clean').length, 4);

  // --- Worker 2: had_external_evidence === true -> MUST NOT auto-fallback ---
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_evidenced',
    name: 'worker-evidenced',
    brief: 'Run with external tool evidence',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.waitFor(
    () => h.sessionsForMember('worker-evidenced').length === 1,
    'worker-evidenced turn 1',
  );
  const evTurn1Id = String(h.sessionsForMember('worker-evidenced')[0]!.id);
  await h.finishRealSession(evTurn1Id, {
    status: 'failed',
    native_session_id: 'native_ev_1',
    result: { stop_reason: 'timeout' },
  });

  const retryEv = (await h.service.ownerInvoke('swarm.member_retry', {
    swarm_id: swarmId,
    target_name: 'worker-evidenced',
    idempotency_key: 'retry_ev_1',
  })) as MemberRetryResult;
  assert.equal(retryEv.queued, true);
  await h.waitFor(
    () => h.sessionsForMember('worker-evidenced').length === 2,
    'worker-evidenced turn 2 (resumed)',
  );
  const evTurn2Input = h.sessionsForMember('worker-evidenced')[1]!;
  const evTurn2Id = String(evTurn2Input.id);
  assert.equal(evTurn2Input.resume_from, evTurn1Id);

  // Record a non-swarm native tool call event so watchRealSessionCompletion sets had_external_evidence = true.
  h.db
    .prepare(
      `INSERT INTO session_events(session_id, kind, payload_json, created_at)
       VALUES(?, 'tool.call', ?, ?)`,
    )
    .run(
      evTurn2Id,
      JSON.stringify({ type: 'tool_use', name: 'files_write' }),
      new Date().toISOString(),
    );

  await h.finishRealSession(evTurn2Id, {
    status: 'failed',
    result: {
      error: {
        code: 'NATIVE_SESSION_MISMATCH',
        message: 'Mismatch after external tool call.',
      },
    },
  });

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.store.getMember(swarmId, 'worker-evidenced').member_state, 'failed');
  assert.equal(h.sessionsForMember('worker-evidenced').length, 2);
});

test('idle processes are reclaimed only after the member turn is settled, on success and on a settlement error', async (t) => {
  const h = createSwarmRetryHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_retry',
    host_conversation_id: 'conv_idle_trim',
    title: 'Idle Trim',
    goal: 'Reclaim idle members after settlement',
    prompt: 'Coordinate',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_idle_trim_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.waitFor(() => h.sessionsForMember(SWARM_COORDINATOR_NAME).length === 1, 'coordinator turn 1');
  const coordGrant = h.grants[0]!;
  for (const name of ['worker-ok', 'worker-error'])
    await h.service.invoke(coordGrant, 'swarm_spawn', {
      idempotency_key: 'spawn_' + name,
      name,
      brief: 'Do the work',
      permission: 'workspace_full',
      workspace: 'inherit',
    });
  await h.waitFor(
    () => ['worker-ok', 'worker-error'].every((name) => h.sessionsForMember(name).length === 1),
    'both workers dispatched',
  );

  let watched = 'worker-ok';
  const requests: Array<{ node: string; member: string; active: string | null }> = [];
  h.service.ports.sessions.conversationRuntimes = {
    interjectionCapabilityForSession: () => ({ supported: false, reason: 'none' }),
    interjectForSession: async () => ({ status: 'rejected', delivery: 'none', reason: 'none' }),
    requestIdleTrim: (node: string) => {
      requests.push({ node, member: watched, active: h.store.getMember(swarmId, watched).active_session_id });
    },
  } as never;
  await h.finishRealSession(String(h.sessionsForMember('worker-ok')[0]!.id), { status: 'succeeded', native_session_id: 'native_ok' });
  assert.deepEqual(requests, [{ node: 'local', member: 'worker-ok', active: null }]);

  watched = 'worker-error';
  t.mock.method(h.service as never, 'getWorkspaceSnapshot' as never, (async () => {
    throw new Error('Synthetic snapshot failure');
  }) as never);
  await h.finishRealSession(String(h.sessionsForMember('worker-error')[0]!.id), { status: 'succeeded', native_session_id: 'native_error' });
  assert.deepEqual(requests.slice(1), [{ node: 'local', member: 'worker-error', active: null }]);
});

test('transient BUSY error re-queues coordinator with backoff instead of immediately failing', async (t) => {
  const h = createSwarmRetryHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_retry',
    host_conversation_id: 'conv_busy_retry',
    title: 'Busy Backoff',
    goal: 'Handle transient BUSY runtime contention cleanly',
    prompt: 'Coordinate tasks',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_busy_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.waitFor(() => h.sessionsForMember(SWARM_COORDINATOR_NAME).length === 1, 'coordinator turn 1');
  const turn1Id = String(h.sessionsForMember(SWARM_COORDINATOR_NAME)[0]!.id);

  // Settle turn 1 with transient BUSY -> coordinator should transition to queued (not failed)
  // and roll back delivered_seq so the wake retries automatically.
  await h.finishRealSession(turn1Id, {
    status: 'failed',
    result: {
      error: {
        code: 'BUSY',
        message: 'This conversation runtime is still executing.',
      },
    },
  });

  const afterBusy = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(afterBusy.member_state, 'queued');
  assert.equal(afterBusy.last_error?.code, 'BUSY');
  assert.equal(afterBusy.delivered_seq, 0);
});
