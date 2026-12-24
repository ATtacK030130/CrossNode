import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fail, type Grant } from '../packages/contracts/src/index.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { buildSandboxErrorHint, type SandboxReceipt } from '../packages/p0-host/src/sandbox.ts';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { SwarmService } from '../packages/coordinator/src/swarm-service.ts';
import { SWARM_COORDINATOR_NAME, SwarmStore } from '../packages/swarm/src/index.ts';

function createConversationFixture(t: TestContext, withSwarmTables = true) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_sessions(
      id TEXT PRIMARY KEY,
      key TEXT,
      status TEXT,
      grant_id TEXT,
      provider TEXT,
      native_session_id TEXT,
      runtime_directory TEXT,
      request_json TEXT,
      result_json TEXT,
      updated_at TEXT
    );
    CREATE TABLE session_events(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      kind TEXT,
      payload_json TEXT,
      created_at TEXT
    );
    CREATE TABLE operations(id TEXT PRIMARY KEY, grant_id TEXT, status TEXT);
    CREATE TABLE approvals(operation_id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE approval_intents(operation_id TEXT PRIMARY KEY, execution_state TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);
    CREATE TABLE management_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, payload_json TEXT, created_at TEXT);
  `);
  const profile = {
    id: 'agent',
    revision: 1,
    archived_at: null,
    provider: 'claude',
    name: 'Fixture Agent',
  };
  const sessions = {
    live: new Map(),
    get: (id: string) => ({
      ...db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!,
      project_id: 'project',
    }),
  };
  const host = {
    closed: false,
    maintenance: false,
    config: { grants: [], command_profiles: [] },
    store: {
      db,
      revoke: () => {},
      hasUnresolvedMutations: () => false,
    },
  };
  const ports = {
    assertProject: () => {},
    host: () => host,
    validate: async () => {},
    issueGrant: async () => {
      throw new Error('Unexpected grant');
    },
    abandonGrant: async () => {
      throw new Error('Unexpected grant abandonment');
    },
    launch: () => {
      throw new Error('Unexpected launch');
    },
    event: () => {},
  };
  const conversations = new Conversations(
    db,
    sessions as never,
    { get: () => profile } as never,
    ports as never,
  );
  const swarmStore = withSwarmTables ? new SwarmStore(db) : null;
  t.after(async () => {
    await conversations.interjections.close();
    db.close();
  });
  const createConv = (id: string) =>
    conversations.create({
      id,
      project_id: 'project',
      agent_profile_id: 'agent',
      expected_profile_revision: 1,
    });
  return { db, conversations, swarmStore, createConv };
}

function createSwarmResilienceHarness(options?: {
  hostPermissionMode?: 'read_only' | 'ask' | 'auto' | 'full_access' | null;
  hostSubagentPolicy?: 'off' | 'balanced' | 'aggressive';
  hostExtensions?: { extension_ids?: string[]; disabled_extension_ids?: string[] };
}) {
  const now = Date.parse('2026-11-30T10:00:00.000Z');
  let hostPermissionMode = options?.hostPermissionMode;
  let hostSubagentPolicy = options?.hostSubagentPolicy;
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_sessions (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      runtime_directory TEXT,
      last_activity_at TEXT
    );
  `);
  const store = new SwarmStore(db, { now: () => new Date(now).toISOString() });
  const grants: Grant[] = [];
  const sessionCreateInputs: Array<Record<string, unknown>> = [];
  const probeInputs: Array<Record<string, unknown>> = [];
  const sessionRecords = new Map<
    string,
    {
      id: string;
      status: string;
      native_session_id?: string | null;
      result?: Record<string, unknown> | null;
    }
  >();
  const liveSessions = new Map<string, { done: Promise<void> }>();
  const doneResolvers = new Map<string, () => void>();
  let createInterceptor: ((input: Record<string, unknown>) => void) | null = null;
  let grantSeq = 0;

  const mockHost = {
    config: {
      workspace: { id: 'proj_res', root: 'D:/tmp/swarm-resilience-test' },
      state_dir: 'D:/tmp/swarm-resilience-test-state',
      grants,
    },
    files: { root: 'D:/tmp/swarm-resilience-test', rootIdentity: 'mock_res' },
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

  const profiles = new Map<string, Record<string, unknown>>([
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
    ...['minimax', 'zcode', 'grok', 'pi'].map((provider): [string, Record<string, unknown>] => [
      'prof_' + provider,
      { id: 'prof_' + provider, provider, node_id: 'local', model: provider + '-model', reasoning_effort: null, revision: 1 },
    ]),
  ]);

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: (profileId: string) => {
        const p = profiles.get(profileId);
        if (!p) throw new Error('Profile not found: ' + profileId);
        return p as unknown as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
    },
    sessions: {
      create: (input: unknown) => {
        const rec = input as Record<string, unknown>;
        sessionCreateInputs.push(rec);
        if (createInterceptor) createInterceptor(rec);
        const id = String(rec.id);
        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        liveSessions.set(id, { done });
        doneResolvers.set(id, resolveDone);
        sessionRecords.set(id, { id, status: 'running', native_session_id: null, result: null });
        return { id } as never;
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: (sessionId: string) => {
        const found = sessionRecords.get(sessionId);
        if (!found) fail('NOT_FOUND', `Session ${sessionId} not found`);
        return found as never;
      },
      live: liveSessions as never,
      extensions: {
        probeForTurn: async (input: Record<string, unknown>) => {
          probeInputs.push(input);
        },
      },
    } as unknown as SwarmService['ports']['sessions'],
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: 'primary',
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
      ...(hostPermissionMode !== undefined ? { permission_mode: hostPermissionMode } : {}),
    }),
    ...(hostSubagentPolicy !== undefined || options?.hostExtensions
      ? {
          resolveHostConversationContext: () => ({
            last_session_id: null,
            runtime_options: { subagent_policy: hostSubagentPolicy },
            ...options?.hostExtensions,
          }),
        }
      : {}),
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      head_oid: 'head_0',
      tree_oid: 'tree_0',
      branch: 'main',
      dirty_files: [],
      is_git: true,
    }),
    issueGrant: async (input) => {
      const id = `grant_res_${++grantSeq}`;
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
    sessionRecords.set(sessionId, { id: sessionId, ...finalState });
    const resolve = doneResolvers.get(sessionId);
    assert.ok(resolve, `Expected live session resolver for ${sessionId}`);
    liveSessions.delete(sessionId);
    doneResolvers.delete(sessionId);
    resolve();
    await new Promise((r) => setTimeout(r, 20));
  };

  return {
    db,
    store,
    service,
    grants,
    sessionCreateInputs,
    probeInputs,
    waitFor,
    finishRealSession,
    setCreateInterceptor: (fn: typeof createInterceptor) => {
      createInterceptor = fn;
    },
  };
}

test('Conversations.list reports accurate swarm_activity across active, needs_attention, closed, and missing-table DBs', (t) => {
  // 1. Minimal DB without swarms / swarm_members tables degrades gracefully to null
  const minimal = createConversationFixture(t, false);
  minimal.createConv('conv_min');
  const minimalList = minimal.conversations.list({ project_id: 'project' });
  assert.equal(minimalList.length, 1);
  assert.equal(minimalList[0]!.swarm_activity, null);
  assert.equal(minimal.conversations.get('conv_min').swarm_activity, null);

  // 2. Full DB with Swarm tables
  const f = createConversationFixture(t, true);
  assert.ok(f.swarmStore);
  f.createConv('conv_working');
  f.createConv('conv_failed');
  f.createConv('conv_attention');
  f.createConv('conv_closed');
  f.createConv('conv_none');

  const baseCoordinator = {
    agent_profile_id: 'agent',
    provider: 'claude' as const,
    node_id: 'local',
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
    checkout_id: 'primary',
  };

  // Active swarm with 1 working member + 1 queued member + 1 killed failed member (ignored)
  const workingSwarm = f.swarmStore.createSwarm({
    project_id: 'project',
    host_conversation_id: 'conv_working',
    initial_prompt: 'Build feature',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    coordinator: baseCoordinator,
  });
  f.swarmStore.updateMemberState(workingSwarm.swarm.id, SWARM_COORDINATOR_NAME, {
    member_state: 'working',
  });
  f.swarmStore.spawnMembers(workingSwarm.swarm.id, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'spawn_w_1',
    name: 'dev',
    n: 2,
    brief: 'Implement slice',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  f.swarmStore.updateMemberState(workingSwarm.swarm.id, 'dev-1', { member_state: 'queued' });
  f.swarmStore.updateMemberState(workingSwarm.swarm.id, 'dev-2', { member_state: 'killed' });

  // Active swarm with 0 working members and 1 failed worker -> needs_attention: true
  const failedSwarm = f.swarmStore.createSwarm({
    project_id: 'project',
    host_conversation_id: 'conv_failed',
    initial_prompt: 'Verify feature',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    coordinator: baseCoordinator,
  });
  f.swarmStore.updateMemberState(failedSwarm.swarm.id, SWARM_COORDINATOR_NAME, {
    member_state: 'waiting',
  });
  f.swarmStore.spawnMembers(failedSwarm.swarm.id, SWARM_COORDINATOR_NAME, {
    idempotency_key: 'spawn_f_1',
    name: 'worker',
    brief: 'Run check',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  f.swarmStore.updateMemberState(failedSwarm.swarm.id, 'worker', { member_state: 'failed' });

  // Swarm explicitly marked needs_attention
  const attentionSwarm = f.swarmStore.createSwarm({
    project_id: 'project',
    host_conversation_id: 'conv_attention',
    initial_prompt: 'Coordinate review',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    coordinator: baseCoordinator,
  });
  f.swarmStore.updateMemberState(attentionSwarm.swarm.id, SWARM_COORDINATOR_NAME, {
    member_state: 'waiting',
  });
  f.db
    .prepare("UPDATE swarms SET status = 'needs_attention' WHERE id = ?")
    .run(attentionSwarm.swarm.id);

  // Closed/completed swarm -> swarm_activity: null
  const closedSwarm = f.swarmStore.createSwarm({
    project_id: 'project',
    host_conversation_id: 'conv_closed',
    initial_prompt: 'Finished task',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    coordinator: baseCoordinator,
  });
  f.swarmStore.shutdownSwarm(closedSwarm.swarm.id, { status: 'completed' });

  const listed = new Map(
    f.conversations.list({ project_id: 'project' }).map((c) => [c.id, c]),
  );

  assert.deepEqual(listed.get('conv_working')!.swarm_activity, {
    swarm_id: workingSwarm.swarm.id,
    status: 'active',
    working_members: 2,
    needs_attention: false,
  });
  assert.deepEqual(listed.get('conv_failed')!.swarm_activity, {
    swarm_id: failedSwarm.swarm.id,
    status: 'active',
    working_members: 0,
    needs_attention: true,
  });
  assert.deepEqual(listed.get('conv_attention')!.swarm_activity, {
    swarm_id: attentionSwarm.swarm.id,
    status: 'needs_attention',
    working_members: 0,
    needs_attention: true,
  });
  assert.equal(listed.get('conv_closed')!.swarm_activity, null);
  assert.equal(listed.get('conv_none')!.swarm_activity, null);
  assert.deepEqual(
    f.conversations.get('conv_working').swarm_activity,
    listed.get('conv_working')!.swarm_activity,
  );
});

test('SwarmService.dispatchMemberTurn sets timeout_ms=null, auto_renew_grant=true, idle_warning_ms=900_000 and derives worker workspace_jailed from permission + host full_access', async (t) => {
  const h = createSwarmResilienceHarness({ hostPermissionMode: 'full_access' });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_res',
    host_conversation_id: 'conv_timeout',
    title: 'Timeout Fix',
    goal: 'Ensure workers do not hit 10m wall-clock timeout',
    prompt: 'Run long worker task',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_timeout_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(h.sessionCreateInputs.length, 1);
  assert.equal(h.sessionCreateInputs[0]!.timeout_ms, null);
  assert.equal(h.sessionCreateInputs[0]!.auto_renew_grant, true);
  assert.equal(h.sessionCreateInputs[0]!.idle_warning_ms, 900_000);

  const coordGrant = h.grants[0]!;
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_long_worker',
    name: 'worker-a',
    brief: 'Long running build & test task',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_ro_worker',
    name: 'worker-ro',
    brief: 'Read-only verification task',
    permission: 'read_only',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-a');
  await h.service.dispatchMemberTurn(swarmId, 'worker-ro');

  assert.equal(h.sessionCreateInputs.length, 3);
  const workerInput = h.sessionCreateInputs[1]!;
  assert.equal(workerInput.timeout_ms, null);
  assert.equal(workerInput.auto_renew_grant, true);
  assert.equal(workerInput.idle_warning_ms, 900_000);

  const workerGrant = h.grants.find((g) => g.swarm?.member_name === 'worker-a');
  const roWorkerGrant = h.grants.find((g) => g.swarm?.member_name === 'worker-ro');
  assert.ok(workerGrant);
  assert.ok(roWorkerGrant);
  assert.equal(workerGrant.workspace_jailed, false);
  assert.equal(roWorkerGrant.workspace_jailed, true);
});

test('Extensions turned off in the main conversation stay off for workers, and an untouched selection is not pinned', async (t) => {
  for (const hostExtensions of [
    { extension_ids: ['ext-a'], disabled_extension_ids: ['ext-b'] },
    { extension_ids: [] },
    {},
  ]) {
    const h = createSwarmResilienceHarness({ hostPermissionMode: 'full_access', hostExtensions });
    t.after(async () => {
      await h.service.close();
      h.db.close();
    });
    const { swarm: { id: swarmId } } = (await h.service.ownerInvoke('swarm.start', {
      project_id: 'proj_res',
      host_conversation_id: 'conv_ext',
      prompt: 'Use the selected extensions',
      permission_ceiling: 'workspace_full',
      write_ceiling_confirmed: true,
      idempotency_key: 'start_ext',
    })) as { swarm: { id: string } };
    await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
    await h.service.invoke(h.grants[0]!, 'swarm_spawn', {
      idempotency_key: 'sp_ext',
      name: 'worker-ext',
      brief: 'Build a slice',
      permission: 'workspace_full',
      workspace: 'inherit',
    });
    await h.service.dispatchMemberTurn(swarmId, 'worker-ext');
    assert.equal(h.sessionCreateInputs.length, 2);
    assert.equal(h.probeInputs.length, 2);
    for (const input of [...h.sessionCreateInputs, ...h.probeInputs]) {
      const { extension_ids, disabled_extension_ids } = input;
      assert.deepEqual(
        {
          ...('extension_ids' in input ? { extension_ids } : {}),
          ...('disabled_extension_ids' in input ? { disabled_extension_ids } : {}),
        },
        hostExtensions,
      );
    }
  }
});

test('Coordinator is told which workers may be unable to split their own work, only when there are any', async (t) => {
  const coordinatorPrompt = async (
    hostSubagentPolicy: 'off' | 'balanced',
    authorized_slots: Array<Record<string, unknown>>,
  ) => {
    const h = createSwarmResilienceHarness({ hostPermissionMode: 'full_access', hostSubagentPolicy });
    t.after(async () => {
      await h.service.close();
      h.db.close();
    });
    const { swarm: { id: swarmId } } = (await h.service.ownerInvoke('swarm.start', {
      project_id: 'proj_res',
      host_conversation_id: 'conv_limits',
      prompt: 'Split the work',
      permission_ceiling: 'workspace_full',
      write_ceiling_confirmed: true,
      idempotency_key: 'start_limits',
      authorized_slots,
    })) as { swarm: { id: string } };
    await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
    await h.service.invoke(h.grants[0]!, 'swarm_spawn', {
      idempotency_key: 'sp_limits',
      name: 'worker-limits',
      brief: 'Build a slice',
      permission: 'workspace_full',
      workspace: 'inherit',
    });
    await h.service.dispatchMemberTurn(swarmId, 'worker-limits');
    assert.doesNotMatch(String(h.sessionCreateInputs[1]!.prompt), /<swarm_workers_without_subagents>/);
    const prompt = String(h.sessionCreateInputs[0]!.prompt);
    return prompt.match(/<swarm_workers_without_subagents>[\s\S]*<\/swarm_workers_without_subagents>/)?.[0] ?? null;
  };
  const slotFor = (provider: string) => ({
    slot_id: 'slot_' + provider,
    agent_profile_id: 'prof_' + provider,
    provider,
    node_id: 'local',
    model: provider + '-model',
    display_label: provider,
  });
  const slot = slotFor('pi');

  assert.equal(await coordinatorPrompt('balanced', []), null, 'Claude workers can use native subagents');
  assert.equal(await coordinatorPrompt('balanced', ['minimax', 'zcode', 'grok'].map(slotFor)), null, 'confirmed Agents need no notice');

  const withSlot = await coordinatorPrompt('balanced', [slot]);
  assert.ok(withSlot);
  assert.match(withSlot, /spawn one worker per part/);
  assert.match(withSlot, /A single linear task still needs only one worker/);
  assert.match(withSlot, /<worker provider="pi" slot_ids="slot_pi" reason="unsupported_by_agent" \/>/);
  assert.doesNotMatch(withSlot, /provider="claude"/);

  const policyOff = await coordinatorPrompt('off', [slot]);
  assert.ok(policyOff);
  assert.match(policyOff, /<worker provider="claude" spawned="without_slot" reason="disabled_by_policy" \/>/);
  assert.match(policyOff, /<worker provider="pi" slot_ids="slot_pi" reason="disabled_by_policy" \/>/);
});

test('Item 27: SwarmService propagates host conversation subagent_policy to worker sessions and updates worker protocol prompt', async (t) => {
  const h = createSwarmResilienceHarness({
    hostPermissionMode: 'full_access',
    hostSubagentPolicy: 'aggressive',
  });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_res',
    host_conversation_id: 'conv_subagent_prop',
    prompt: 'Propagate subagent_policy to worker',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_subagent_prop',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.grants[0]!;
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_subagent_worker',
    name: 'worker-sub',
    brief: 'Use parallel subagents if helpful',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.dispatchMemberTurn(swarmId, 'worker-sub');

  const workerCreateInput = h.sessionCreateInputs[1]!;
  assert.equal(
    (workerCreateInput.runtime_options as { subagent_policy?: string } | undefined)?.subagent_policy,
    'aggressive',
  );
  const workerPrompt = String(workerCreateInput.prompt ?? '');
  assert.ok(workerPrompt.includes('native subagents for parallel subtasks'));
  assert.ok(workerPrompt.includes('do NOT invoke native workflow, schedule/cron, worktree, or built-in swarm tools'));
});

test('SwarmService surfaces timeout/stop_reason/stderr errors, preserves native_session_id on failed turns, resumes on swarm.resume, and falls back to cold start on SCOPE_DENIED', async (t) => {
  const h = createSwarmResilienceHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_res',
    host_conversation_id: 'conv_resume',
    title: 'Resume Continuity',
    goal: 'Preserve native session across failure retries',
    prompt: 'Delegate to worker-a',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_resume_1',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.grants[0]!;
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_res',
    name: 'worker-a',
    brief: 'Implement feature and verify',
    permission: 'workspace_full',
    workspace: 'inherit',
  });

  // Turn 1 of worker-a: let swarm_spawn's scheduled wake dispatch turn 1 cleanly
  await h.waitFor(() => h.sessionCreateInputs.length >= 2, 'worker-a turn 1 dispatch');
  const turn1Input = h.sessionCreateInputs.at(-1)!;
  const turn1SessionId = String(turn1Input.id);
  assert.equal(turn1Input.resume_from, undefined);

  await h.finishRealSession(turn1SessionId, {
    status: 'failed',
    native_session_id: 'native_worker_1',
    result: { stop_reason: 'timeout' },
  });

  const failedMember1 = h.store.getMember(swarmId, 'worker-a');
  assert.equal(failedMember1.member_state, 'failed');
  assert.deepEqual(failedMember1.last_error, {
    code: 'SESSION_TIMEOUT',
    message: 'Turn timed out before completing.',
  });
  assert.equal(failedMember1.native_session_id, 'native_worker_1');

  // Owner triggers swarm.resume -> worker-a should wake and resume from turn1SessionId!
  const beforeTurn2 = h.sessionCreateInputs.length;
  await h.service.ownerInvoke('swarm.resume', { swarm_id: swarmId });
  await h.waitFor(() => h.sessionCreateInputs.length > beforeTurn2, 'worker-a turn 2 resume');

  const turn2Input = h.sessionCreateInputs.at(-1)!;
  const turn2SessionId = String(turn2Input.id);
  assert.notEqual(turn2SessionId, turn1SessionId);
  assert.equal(turn2Input.resume_from, turn1SessionId);

  // Turn 2 fails with stderr only (no error, no stop_reason) and preserves updated native_session_id
  await h.finishRealSession(turn2SessionId, {
    status: 'failed',
    native_session_id: 'native_worker_2',
    result: { stderr: '  fatal: worker OOM killed  ' },
  });
  const failedMember2 = h.store.getMember(swarmId, 'worker-a');
  assert.equal(failedMember2.member_state, 'failed');
  assert.deepEqual(failedMember2.last_error, {
    code: 'RUNTIME_FAILED',
    message: 'fatal: worker OOM killed',
  });
  assert.equal(failedMember2.native_session_id, 'native_worker_2');

  // Next swarm.resume: sessions.create rejects resume_from with SCOPE_DENIED -> clean cold-start fallback!
  let rejectedResumeFrom: unknown = null;
  h.setCreateInterceptor((input) => {
    if (input.resume_from) {
      rejectedResumeFrom = input.resume_from;
      fail('SCOPE_DENIED', 'Resume requires a known completed session.');
    }
  });

  const beforeFallbackCount = h.sessionCreateInputs.length;
  await h.service.ownerInvoke('swarm.resume', { swarm_id: swarmId });
  await h.waitFor(
    () => h.sessionCreateInputs.length >= beforeFallbackCount + 2,
    'worker-a resume attempt + cold-start fallback',
  );
  h.setCreateInterceptor(null);

  assert.equal(rejectedResumeFrom, turn2SessionId);
  assert.equal(h.sessionCreateInputs.length, beforeFallbackCount + 2);
  const attemptedResume = h.sessionCreateInputs[beforeFallbackCount]!;
  const coldFallback = h.sessionCreateInputs[beforeFallbackCount + 1]!;
  assert.equal(attemptedResume.resume_from, turn2SessionId);
  assert.equal(coldFallback.resume_from, undefined);
  assert.equal(coldFallback.id, attemptedResume.id);
  assert.match(String(coldFallback.prompt), /<swarm_protocol role="worker"/);

  // Turn 3 fails with a non-empty stop_reason ('max_turns')
  await h.finishRealSession(String(coldFallback.id), {
    status: 'failed',
    native_session_id: 'native_worker_3',
    result: { stop_reason: 'max_turns' },
  });
  const failedMember3 = h.store.getMember(swarmId, 'worker-a');
  assert.deepEqual(failedMember3.last_error, {
    code: 'RUNTIME_FAILED',
    message: 'Turn failed (max_turns).',
  });
  assert.equal(failedMember3.native_session_id, 'native_worker_3');

  // Non-resumable error (e.g. SCOPE_DENIED) during settle must NOT persist a new native_session_id
  const beforeTurn4 = h.sessionCreateInputs.length;
  await h.service.ownerInvoke('swarm.resume', { swarm_id: swarmId });
  await h.waitFor(() => h.sessionCreateInputs.length > beforeTurn4, 'worker-a turn 4 dispatch');
  const turn4SessionId = String(h.sessionCreateInputs.at(-1)!.id);
  await h.finishRealSession(turn4SessionId, {
    status: 'failed',
    native_session_id: 'native_should_not_persist',
    result: { error: { code: 'SCOPE_DENIED', message: 'Scope mismatch.' } },
  });
  assert.equal(h.store.getMember(swarmId, 'worker-a').native_session_id, 'native_worker_3');
});

test('buildSandboxErrorHint distinguishes Windows spawn EPERM under windows-restricted-token from regular EACCES file writes', () => {
  const winReceipt: SandboxReceipt = {
    sandbox_mode: 'workspace_sandbox',
    sandbox_backend: 'windows-restricted-token',
    native_sandbox: true,
    sandbox_writable_roots: ['D:\\proj'],
    sandbox_degraded_reason: null,
  };

  const spawnHint1 = buildSandboxErrorHint(winReceipt, 1, 'Error: spawn EPERM\n    at ChildProcess.spawn');
  assert.ok(spawnHint1);
  assert.ok(spawnHint1.includes('workspace_sandbox'));
  assert.ok(spawnHint1.includes('windows-restricted-token'));
  assert.ok(spawnHint1.includes('full_access'));
  assert.ok(spawnHint1.includes('@coordinator'));
  assert.match(spawnHint1, /named-pipe/i);
  assert.match(spawnHint1, /do not retry/i);

  const spawnHint2 = buildSandboxErrorHint(
    winReceipt,
    1,
    "Error: failed to start esbuild\n  errno: -4048,\n  code: 'EPERM',\n  syscall: 'spawn'",
  );
  assert.ok(spawnHint2);
  assert.match(spawnHint2, /spawn EPERM/i);

  // Regular file-write EACCES still gets the file-write permission hint (not the spawn EPERM hint)
  const fileWriteHint = buildSandboxErrorHint(
    winReceipt,
    1,
    'Error: EACCES: permission denied, open C:\\outside.txt',
  );
  assert.ok(fileWriteHint);
  assert.ok(fileWriteHint.includes('workspace_sandbox'));
  assert.ok(fileWriteHint.includes('full_access'));
  assert.ok(fileWriteHint.includes('Writes are limited'));
  assert.doesNotMatch(fileWriteHint, /named-pipe/i);

  // Non-permission spawn failure (ENOENT) must not emit a sandbox hint
  const enoentHint = buildSandboxErrorHint(
    winReceipt,
    1,
    "Error: spawn missing-bin ENOENT\n  code: 'ENOENT',\n  syscall: 'spawn'",
  );
  assert.equal(enoentHint, null);

  // Non-Windows backend should not get the Windows restricted-token named-pipe hint
  const linuxHint = buildSandboxErrorHint(
    { ...winReceipt, sandbox_backend: 'linux-bwrap' },
    1,
    'Error: spawn EPERM',
  );
  assert.ok(linuxHint);
  assert.ok(linuxHint.includes('Writes are limited'));
  assert.doesNotMatch(linuxHint, /named-pipe/i);
});
