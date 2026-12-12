import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Grant, HostConfig } from '../packages/contracts/src/index.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { Store } from '../packages/p0-host/src/store.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import {
  SwarmStore,
  SWARM_COORDINATOR_NAME,
  type SwarmPendingModelSwitch,
  type SwarmSnapshot,
} from '../packages/swarm/src/index.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
  type SwarmTurnSettlement,
} from '../packages/coordinator/src/swarm-service.ts';
import { swarmRuntimeOptionsChanged } from '../packages/coordinator/src/backend-dispatch.ts';

interface MockCatalog {
  provider: string;
  models: Array<{
    id: string;
    name: string;
    resolved_model?: string;
    provider?: string;
    is_default: boolean;
    default_reasoning_effort: string | null;
    reasoning_efforts: Array<{ id: string; name: string }>;
  }>;
  current_model: string | null;
  current_reasoning_effort: string | null;
}

function createSwitchHarness(options?: {
  catalogs?: Map<string, MockCatalog | Error>;
  hostModel?: string | null;
  hostEffort?: string | null;
  coordinatorProfileId?: 'prof_claude' | 'prof_dsh' | 'prof_null_default';
}) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const revokedGrants = new Set<string>();
  const cancelledSessions: string[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const hostSyncCalls: Array<{
    conversationId: string;
    options: { model: string | null; reasoning_effort: string | null };
  }> = [];
  let grantSeq = 0;
  let nowCounter = Date.parse('2026-12-04T10:00:00.000Z');

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-model-switch-test-state',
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
      'prof_codex',
      {
        id: 'prof_codex',
        provider: 'codex' as const,
        node_id: 'local',
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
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
    [
      'prof_null_default',
      {
        id: 'prof_null_default',
        provider: 'claude' as const,
        node_id: 'local',
        model: undefined,
        reasoning_effort: undefined,
        revision: 1,
      },
    ],
  ]);

  const catalogs =
    options?.catalogs ??
    new Map<string, MockCatalog | Error>([
      [
        'prof_claude',
        {
          provider: 'claude',
          current_model: 'claude-opus-4-6',
          current_reasoning_effort: 'high',
          models: [
            {
              id: 'claude-opus-4-6',
              name: 'Claude Opus 4.6',
              resolved_model: 'claude-opus-4-6-20260501',
              is_default: true,
              default_reasoning_effort: 'high',
              reasoning_efforts: [
                { id: 'low', name: 'Low' },
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
                { id: 'max', name: 'Max' },
              ],
            },
            {
              id: 'claude-sonnet-4-6',
              name: 'Claude Sonnet 4.6',
              resolved_model: 'claude-sonnet-4-6-20260501',
              is_default: false,
              default_reasoning_effort: 'medium',
              reasoning_efforts: [
                { id: 'low', name: 'Low' },
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
              ],
            },
            {
              id: 'claude-haiku-4-5',
              name: 'Claude Haiku 4.5',
              is_default: false,
              default_reasoning_effort: null,
              reasoning_efforts: [],
            },
          ],
        },
      ],
      [
        'prof_codex',
        {
          provider: 'codex',
          current_model: 'gpt-5.4',
          current_reasoning_effort: 'medium',
          models: [
            {
              id: 'gpt-5.4',
              name: 'GPT-5.4',
              is_default: true,
              default_reasoning_effort: 'medium',
              reasoning_efforts: [
                { id: 'low', name: 'Low' },
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
                { id: 'xhigh', name: 'XHigh' },
              ],
            },
            {
              id: 'gpt-5.4-mini',
              name: 'GPT-5.4 Mini',
              is_default: false,
              default_reasoning_effort: 'low',
              reasoning_efforts: [
                { id: 'low', name: 'Low' },
                { id: 'medium', name: 'Medium' },
              ],
            },
          ],
        },
      ],
      [
        'prof_dsh',
        {
          provider: 'dsh',
          current_model: 'deepseek-reasoner',
          current_reasoning_effort: 'high',
          models: [
            {
              id: 'deepseek-reasoner',
              name: 'DeepSeek Reasoner',
              is_default: true,
              default_reasoning_effort: 'high',
              reasoning_efforts: [
                { id: 'medium', name: 'Medium' },
                { id: 'high', name: 'High' },
              ],
            },
            {
              id: 'deepseek-chat',
              name: 'DeepSeek Chat',
              is_default: false,
              default_reasoning_effort: null,
              reasoning_efforts: [],
            },
          ],
        },
      ],
    ]);

  let customDispatch:
    | ((ctx: SwarmTurnDispatchContext) => Promise<SwarmTurnSettlement | void>)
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
      cancel: (sessionId: string) => {
        cancelledSessions.push(sessionId);
        return { id: sessionId, status: 'cancelled' } as never;
      },
      get: () => ({ id: 's' }) as never,
    },
    resolveHostConversation: () => ({
      agent_profile_id: options?.coordinatorProfileId ?? 'prof_claude',
      checkout_id: 'primary',
      model:
        options?.hostModel !== undefined
          ? options.hostModel
          : options?.coordinatorProfileId === 'prof_dsh'
            ? 'deepseek-reasoner'
            : options?.coordinatorProfileId === 'prof_null_default'
              ? null
              : 'claude-opus-4-6',
      reasoning_effort:
        options?.hostEffort !== undefined
          ? options.hostEffort
          : options?.coordinatorProfileId === 'prof_null_default'
            ? null
            : 'high',
    }),
    listModels: async (profileId: string) => {
      const entry = catalogs.get(profileId);
      if (entry instanceof Error) throw entry;
      return entry ?? null;
    },
    syncCoordinatorRuntimeOptionsToHost: (conversationId, opts) => {
      hostSyncCalls.push({ conversationId, options: opts });
    },
    event: (kind, payload) => {
      events.push({ kind, payload });
    },
    nowMs: () => {
      nowCounter += 1000;
      return nowCounter;
    },
    readWorkspaceSnapshot: async () => ({
      checkout_id: 'primary',
      is_git: true,
      branch: 'main',
      head_oid: 'abc1234',
      tree_oid: 'def5678',
      dirty_files: [],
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

  const waitForDispatch = async (count: number, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs;
    while (dispatched.length < count && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(
      dispatched.length >= count,
      `Expected at least ${count} dispatches, got ${dispatched.length}`,
    );
  };

  return {
    db,
    store,
    service,
    grants,
    revokedGrants,
    cancelledSessions,
    dispatched,
    events,
    hostSyncCalls,
    catalogs,
    getGrant,
    waitForDispatch,
    setDispatch: (fn: typeof customDispatch) => {
      customDispatch = fn;
    },
  };
}

test('swarm_models supports optional target_name, cross-vendor inspection, scope enforcement, and pending_model_switch visibility', async (t) => {
  const h = createSwitchHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    title: 'Models Inspection Test',
    goal: 'Inspect cross-vendor models',
    prompt: 'Inspect cross-vendor models',
    permission_ceiling: 'workspace_full',
    authorized_slots: [
      {
        slot_id: 'slot_codex',
        agent_profile_id: 'prof_codex',
        provider: 'codex',
        node_id: 'local',
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
        max_instances: 2,
        display_label: 'Codex Worker',
      },
    ],
    idempotency_key: 'start_models_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;

  await h.waitForDispatch(1);
  const coordCtx = h.dispatched[0]!;
  const coordGrant = h.getGrant(coordCtx.grant_id);

  // Spawn cross-vendor codex worker + same-provider claude worker
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_codex',
    name: 'codex-worker',
    brief: 'Run codex tasks',
    permission: 'read_only',
    authorized_slot_id: 'slot_codex',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_claude',
    name: 'claude-worker',
    brief: 'Run claude tasks',
    permission: 'read_only',
  });

  await h.waitForDispatch(3);
  const codexCtx = h.dispatched.find((d) => d.member.name === 'codex-worker')!;
  const claudeCtx = h.dispatched.find((d) => d.member.name === 'claude-worker')!;
  const codexGrant = h.getGrant(codexCtx.grant_id);
  const claudeGrant = h.getGrant(claudeCtx.grant_id);

  // Claude worker spawns depth-2 helper
  await h.service.invoke(claudeGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_helper',
    name: 'claude-helper',
    brief: 'Assist claude-worker',
    permission: 'read_only',
  });

  // 1. Default swarm_models (omitted target_name) inspects caller itself
  const ownModels = (await h.service.invoke(coordGrant, 'swarm_models', {})) as Record<
    string,
    unknown
  >;
  assert.equal(ownModels.target_name, SWARM_COORDINATOR_NAME);
  assert.equal(ownModels.provider, 'claude');
  assert.equal(ownModels.agent_profile_id, 'prof_claude');
  assert.equal(ownModels.current_model, 'claude-opus-4-6');
  assert.equal(ownModels.current_reasoning_effort, 'high');
  assert.equal(ownModels.pending_model_switch, null);
  assert.ok(String(ownModels.scope_note).includes('target_name'));

  // 2. Coordinator inspects cross-vendor codex-worker via target_name
  const codexModels = (await h.service.invoke(coordGrant, 'swarm_models', {
    target_name: 'codex-worker',
  })) as {
    target_name: string;
    provider: string;
    agent_profile_id: string;
    current_model: string | null;
    current_reasoning_effort: string | null;
    pending_model_switch: SwarmPendingModelSwitch | null;
    catalog: MockCatalog;
  };
  assert.equal(codexModels.target_name, 'codex-worker');
  assert.equal(codexModels.provider, 'codex');
  assert.equal(codexModels.agent_profile_id, 'prof_codex');
  assert.equal(codexModels.current_model, 'gpt-5.4');
  assert.equal(codexModels.current_reasoning_effort, 'medium');
  assert.equal(codexModels.pending_model_switch, null);
  assert.equal(codexModels.catalog.provider, 'codex');
  assert.equal(codexModels.catalog.models.length, 2);

  // 3. Worker can inspect itself and its own spawned helper, but NOT coordinator or sibling
  const selfCheck = (await h.service.invoke(claudeGrant, 'swarm_models', {
    target_name: 'claude-worker',
  })) as { target_name: string };
  assert.equal(selfCheck.target_name, 'claude-worker');

  const helperCheck = (await h.service.invoke(claudeGrant, 'swarm_models', {
    target_name: 'claude-helper',
  })) as { target_name: string };
  assert.equal(helperCheck.target_name, 'claude-helper');

  await assert.rejects(
    () => h.service.invoke(codexGrant, 'swarm_models', { target_name: SWARM_COORDINATOR_NAME }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
  await assert.rejects(
    () => h.service.invoke(codexGrant, 'swarm_models', { target_name: 'claude-worker' }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // 4. Schedule deferred switch on working codex-worker and verify visibility in swarm_models + swarm_status
  await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'defer_codex_1',
    target_name: 'codex-worker',
    model: 'gpt-5.4-mini',
    reasoning_effort: 'low',
    reason: 'Lighter codex model next turn',
  });

  const codexModelsPending = (await h.service.invoke(coordGrant, 'swarm_models', {
    target_name: 'codex-worker',
  })) as { pending_model_switch: SwarmPendingModelSwitch | null };
  assert.equal(codexModelsPending.pending_model_switch?.model, 'gpt-5.4-mini');
  assert.equal(codexModelsPending.pending_model_switch?.reasoning_effort, 'low');

  const statusData = (await h.service.invoke(coordGrant, 'swarm_status', {})) as {
    members: Array<{ name: string; pending_model_switch: SwarmPendingModelSwitch | null }>;
  };
  const codexStatus = statusData.members.find((m) => m.name === 'codex-worker');
  assert.equal(codexStatus?.pending_model_switch?.model, 'gpt-5.4-mini');
  assert.equal(codexStatus?.pending_model_switch?.reasoning_effort, 'low');
  assert.ok(h.store.getMember(swarmId, 'codex-worker').pending_model_switch !== null);
});

test('swarm_switch_model validates catalog models & efforts, supports effort-only/null reset, resolved_model alias, and tolerates catalog errors', async (t) => {
  const h = createSwitchHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    title: 'Catalog Validation Test',
    goal: 'Validate model & effort switches',
    prompt: 'Validate model & effort switches',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_val_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;

  await h.waitForDispatch(1);
  const coordCtx = h.dispatched[0]!;
  const coordGrant = h.getGrant(coordCtx.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_w1',
    name: 'worker-1',
    brief: 'Do work',
    permission: 'read_only',
  });
  await h.waitForDispatch(2);
  const w1Ctx = h.dispatched[1]!;
  await h.service.settleTurn(swarmId, 'worker-1', w1Ctx.session_id, w1Ctx.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
    final_assistant_text: 'Idle now',
  });

  // 1. Invalid model ID rejected with INVALID_REQUEST listing available models
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_switch_model', {
        idempotency_key: 'bad_model_1',
        target_name: 'worker-1',
        model: 'claude-nonexistent-9',
        reason: 'Bad model test',
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'INVALID_REQUEST' &&
      Boolean(err.message?.includes('claude-opus-4-6')) &&
      Boolean(err.message?.includes('claude-sonnet-4-6')),
  );

  // 2. Invalid reasoning_effort for current model rejected with INVALID_REQUEST listing valid efforts
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_switch_model', {
        idempotency_key: 'bad_effort_1',
        target_name: 'worker-1',
        reasoning_effort: 'ultra_bogus',
        reason: 'Bad effort test',
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'INVALID_REQUEST' &&
      Boolean(err.message?.includes('low')) &&
      Boolean(err.message?.includes('high')),
  );

  // 3. Effort-only switch preserves current model
  const effortOnly = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'effort_only_1',
    target_name: 'worker-1',
    reasoning_effort: 'low',
    reason: 'Lower effort only',
  })) as {
    model: string | null;
    reasoning_effort: string | null;
    applied: string;
    context_continuity: string;
  };
  assert.equal(effortOnly.model, 'claude-opus-4-6');
  assert.equal(effortOnly.reasoning_effort, 'low');
  assert.equal(effortOnly.applied, 'immediate');
  assert.equal(effortOnly.context_continuity, 'native_session_resumed');

  // 4. Switching to resolved_model alias succeeds + validates effort against matched model
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_switch_model', {
        idempotency_key: 'sonnet_max_rejected',
        target_name: 'worker-1',
        model: 'claude-sonnet-4-6-20260501',
        reasoning_effort: 'max',
        reason: 'Sonnet does not support max',
      }),
    (err: { code?: string }) => err.code === 'INVALID_REQUEST',
  );

  const aliasOk = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'sonnet_alias_ok',
    target_name: 'worker-1',
    model: 'claude-sonnet-4-6-20260501',
    reasoning_effort: 'medium',
    reason: 'Use resolved_model alias',
  })) as { model: string | null; reasoning_effort: string | null };
  assert.equal(aliasOk.model, 'claude-sonnet-4-6-20260501');
  assert.equal(aliasOk.reasoning_effort, 'medium');

  // 5. Resetting reasoning_effort to null clears it
  const resetEffort = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'reset_effort_null',
    target_name: 'worker-1',
    reasoning_effort: null,
    reason: 'Reset effort to default',
  })) as { model: string | null; reasoning_effort: string | null };
  assert.equal(resetEffort.model, 'claude-sonnet-4-6-20260501');
  assert.equal(resetEffort.reasoning_effort, null);

  // 6. Transient catalog error must NOT block switching
  h.catalogs.set('prof_claude', new Error('Transient CLI catalog timeout'));
  const tolerated = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'catalog_err_tolerated',
    target_name: 'worker-1',
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
    reason: 'Catalog down fallback',
  })) as { model: string | null; reasoning_effort: string | null; applied: string };
  assert.equal(tolerated.applied, 'immediate');
  assert.equal(tolerated.model, 'claude-opus-4-6');
  assert.equal(tolerated.reasoning_effort, 'high');
});

test('deferred model switch while working auto-applies before next wake across succeeded, failed, cancelled, executor-error, quota cooldown, and DSH handoff', async (t) => {
  const h = createSwitchHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    title: 'Deferred Switch Lifecycle',
    goal: 'Test all settlement paths',
    prompt: 'Test all settlement paths',
    permission_ceiling: 'workspace_full',
    authorized_slots: [
      {
        slot_id: 'slot_dsh',
        agent_profile_id: 'prof_dsh',
        provider: 'dsh',
        node_id: 'local',
        model: 'deepseek-reasoner',
        reasoning_effort: 'high',
        max_instances: 1,
        display_label: 'DSH Worker',
      },
    ],
    idempotency_key: 'start_deferred_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;

  await h.waitForDispatch(1);
  const coordCtx = h.dispatched[0]!;
  const coordGrant = h.getGrant(coordCtx.grant_id);

  // Spawn non-DSH worker & DSH worker
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_w_defer',
    name: 'worker-defer',
    brief: 'Run long task',
    permission: 'read_only',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_dsh_defer',
    name: 'worker-dsh',
    brief: 'Run DSH task',
    permission: 'read_only',
    authorized_slot_id: 'slot_dsh',
  });

  await h.waitForDispatch(3);
  const wCtx = h.dispatched.find((d) => d.member.name === 'worker-defer')!;
  const dshCtx = h.dispatched.find((d) => d.member.name === 'worker-dsh')!;
  assert.equal(h.store.getMember(swarmId, 'worker-defer').member_state, 'working');

  // 1. Schedule deferred model switch, then refine effort-only while still working
  const def1 = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_step_1',
    target_name: 'worker-defer',
    model: 'claude-sonnet-4-6',
    reason: 'Switch model for next turn',
  })) as { applied: string; context_continuity: string; pending_model_switch: SwarmPendingModelSwitch };
  assert.equal(def1.applied, 'deferred');
  assert.equal(def1.context_continuity, 'deferred');
  assert.equal(def1.pending_model_switch.model, 'claude-sonnet-4-6');
  assert.ok(h.events.some((e) => e.kind === 'swarm.member.model_switch_scheduled'));

  const def2 = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_step_2',
    target_name: 'worker-defer',
    reasoning_effort: 'low',
    reason: 'Also lower effort',
  })) as { applied: string; pending_model_switch: SwarmPendingModelSwitch };
  assert.equal(def2.applied, 'deferred');
  // Must preserve previously queued pending model!
  assert.equal(def2.pending_model_switch.model, 'claude-sonnet-4-6');
  assert.equal(def2.pending_model_switch.reasoning_effort, 'low');

  // Queue an unread follow-up wake for worker-defer BEFORE settling
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'wake_w_defer_next',
    kind: 'directive',
    body: 'Continue with new model',
    mentions: ['worker-defer'],
  });

  // Settle turn 1 as succeeded -> pending switch MUST apply BEFORE next wake dispatches!
  await h.service.settleTurn(
    swarmId,
    'worker-defer',
    wCtx.session_id,
    wCtx.grant_id,
    SWARM_COORDINATOR_NAME,
    { outcome: 'succeeded', final_assistant_text: 'Turn 1 done' },
  );

  await h.waitForDispatch(4);
  const wCtx2 = h.dispatched.filter((d) => d.member.name === 'worker-defer')[1]!;
  assert.equal(wCtx2.member.model, 'claude-sonnet-4-6');
  assert.equal(wCtx2.member.reasoning_effort, 'low');
  assert.equal(wCtx2.member.pending_model_switch, null);

  // 2. Test settlement with 'failed' applies pending switch
  await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_on_fail',
    target_name: 'worker-defer',
    model: 'claude-opus-4-6',
    reasoning_effort: 'medium',
    reason: 'Switch after fail',
  });
  await h.service.settleTurn(
    swarmId,
    'worker-defer',
    wCtx2.session_id,
    wCtx2.grant_id,
    null,
    { outcome: 'failed', error: { code: 'RUNTIME_FAILED', message: 'boom' } },
  );
  let m = h.store.getMember(swarmId, 'worker-defer');
  assert.equal(m.member_state, 'failed');
  assert.equal(m.model, 'claude-opus-4-6');
  assert.equal(m.reasoning_effort, 'medium');
  assert.equal(m.pending_model_switch, null);

  // 3. Test settlement with 'cancelled' applies pending switch
  h.store.updateMemberState(swarmId, 'worker-defer', {
    member_state: 'working',
    active_grant_id: 'g_cancel_test',
    active_session_id: 's_cancel_test',
  });
  await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_on_cancel',
    target_name: 'worker-defer',
    model: 'claude-haiku-4-5',
    reasoning_effort: null,
    reason: 'Switch after cancel',
  });
  await h.service.settleTurn(swarmId, 'worker-defer', 's_cancel_test', 'g_cancel_test', null, {
    outcome: 'cancelled',
  });
  m = h.store.getMember(swarmId, 'worker-defer');
  assert.equal(m.member_state, 'stopped');
  assert.equal(m.model, 'claude-haiku-4-5');
  assert.equal(m.reasoning_effort, null);
  assert.equal(m.pending_model_switch, null);

  // 4. Test settlement with executor-error text applies pending switch
  h.store.updateMemberState(swarmId, 'worker-defer', {
    member_state: 'working',
    active_grant_id: 'g_exec_err',
    active_session_id: 's_exec_err',
  });
  await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_on_exec_err',
    target_name: 'worker-defer',
    model: 'claude-sonnet-4-6',
    reasoning_effort: 'high',
    reason: 'Switch after executor error',
  });
  await h.service.settleTurn(swarmId, 'worker-defer', 's_exec_err', 'g_exec_err', null, {
    outcome: 'succeeded',
    final_assistant_text: '⚠ agent executor error: building toolbox: disconnected',
  });
  m = h.store.getMember(swarmId, 'worker-defer');
  assert.equal(m.member_state, 'failed');
  assert.equal(m.model, 'claude-sonnet-4-6');
  assert.equal(m.reasoning_effort, 'high');
  assert.equal(m.pending_model_switch, null);

  // 5. Test settlement with quota/429 error applies pending switch BEFORE cooldown wake
  h.store.updateMemberState(swarmId, 'worker-defer', {
    member_state: 'working',
    active_grant_id: 'g_quota_err',
    active_session_id: 's_quota_err',
  });
  await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_on_quota',
    target_name: 'worker-defer',
    model: 'claude-opus-4-6',
    reasoning_effort: 'low',
    reason: 'Switch before quota retry',
  });
  await h.service.settleTurn(swarmId, 'worker-defer', 's_quota_err', 'g_quota_err', null, {
    outcome: 'failed',
    error: { code: 'RATE_LIMITED', message: '429 rate limit exceeded, retry after 60s' },
  });
  m = h.store.getMember(swarmId, 'worker-defer');
  assert.equal(m.member_state, 'queued');
  assert.equal(m.model, 'claude-opus-4-6');
  assert.equal(m.reasoning_effort, 'low');
  assert.equal(m.pending_model_switch, null);

  // 6. Test settlement with 'unknown' does NOT apply pending switch, and switching unknown/killed fails with CONFLICT
  h.store.updateMemberState(swarmId, 'worker-defer', {
    member_state: 'working',
    active_grant_id: 'g_unk',
    active_session_id: 's_unk',
  });
  await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_before_unk',
    target_name: 'worker-defer',
    model: 'claude-haiku-4-5',
    reason: 'Pending before unknown',
  });
  await h.service.settleTurn(swarmId, 'worker-defer', 's_unk', 'g_unk', null, {
    outcome: 'unknown',
  });
  m = h.store.getMember(swarmId, 'worker-defer');
  assert.equal(m.member_state, 'unknown');
  assert.equal(m.model, 'claude-opus-4-6');
  assert.ok(m.pending_model_switch !== null);
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_switch_model', {
        idempotency_key: 'switch_unknown_conflict',
        target_name: 'worker-defer',
        model: 'claude-sonnet-4-6',
        reason: 'Cannot switch unknown',
      }),
    (err: { code?: string }) => err.code === 'CONFLICT',
  );

  // 7. DSH worker deferred switch triggers atomic Self-Handoff on turn settle and injects <self_handoff_pack>
  assert.equal(h.store.getMember(swarmId, 'worker-dsh').member_epoch, 1);
  const dshDeferred = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'def_dsh_1',
    target_name: 'worker-dsh',
    model: 'deepseek-chat',
    reasoning_effort: null,
    reason: 'Switch DSH after current turn',
  })) as { applied: string; context_continuity: string };
  assert.equal(dshDeferred.applied, 'deferred');
  assert.equal(dshDeferred.context_continuity, 'deferred');

  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'wake_dsh_next',
    kind: 'directive',
    body: 'Continue with deepseek-chat',
    mentions: ['worker-dsh'],
  });
  await h.service.settleTurn(
    swarmId,
    'worker-dsh',
    dshCtx.session_id,
    dshCtx.grant_id,
    SWARM_COORDINATOR_NAME,
    { outcome: 'succeeded', final_assistant_text: 'DSH turn 1 finished' },
  );
  const dshDispatchesBefore = h.dispatched.filter((d) => d.member.name === 'worker-dsh').length;
  if (dshDispatchesBefore < 2) {
    await h.waitForDispatch(h.dispatched.length + 1);
  }
  const dshCtx2 = h.dispatched.filter((d) => d.member.name === 'worker-dsh')[1]!;
  assert.equal(dshCtx2.member.model, 'deepseek-chat');
  assert.equal(dshCtx2.member.member_epoch, 2);
  assert.equal(dshCtx2.member.pending_model_switch, null);
  assert.ok(dshCtx2.prompt.includes('<swarm_self_handoff_pack'));
  assert.ok(dshCtx2.prompt.includes('deepseek-chat'));
});

test('cancel_active_turn cancels another working member immediately, forbids self-cancel mid-turn, and allows self-deferred switch', async (t) => {
  const h = createSwitchHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    title: 'Cancel Active Turn Switch',
    goal: 'Test cancel_active_turn',
    prompt: 'Test cancel_active_turn',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_cancel_switch_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;

  await h.waitForDispatch(1);
  const coordCtx = h.dispatched[0]!;
  const coordGrant = h.getGrant(coordCtx.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_w_cancel',
    name: 'worker-cancel',
    brief: 'Run cancellable work',
    permission: 'read_only',
  });
  await h.waitForDispatch(2);
  const wCtx = h.dispatched[1]!;

  // 1. Coordinator switching ITSELF mid-turn with cancel_active_turn: true -> INVALID_REQUEST
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_switch_model', {
        idempotency_key: 'self_cancel_forbidden',
        target_name: SWARM_COORDINATOR_NAME,
        model: 'claude-sonnet-4-6',
        cancel_active_turn: true,
        reason: 'Cannot self-cancel',
      }),
    (err: { code?: string }) => err.code === 'INVALID_REQUEST',
  );

  // 2. Coordinator switching ITSELF mid-turn WITHOUT cancel_active_turn -> deferred, then applied on settle + reverse host sync!
  const selfDeferred = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'self_defer_ok',
    target_name: SWARM_COORDINATOR_NAME,
    model: 'claude-sonnet-4-6',
    reasoning_effort: 'medium',
    reason: 'Switch myself next turn',
  })) as { applied: string; pending_model_switch: SwarmPendingModelSwitch };
  assert.equal(selfDeferred.applied, 'deferred');
  assert.equal(h.hostSyncCalls.length, 0);

  // 3. Coordinator cancels working worker-cancel and switches immediately
  const cancelledSwitch = (await h.service.invoke(coordGrant, 'swarm_switch_model', {
    idempotency_key: 'cancel_worker_switch',
    target_name: 'worker-cancel',
    model: 'claude-sonnet-4-6',
    reasoning_effort: 'low',
    cancel_active_turn: true,
    reason: 'Interrupt and switch now',
  })) as {
    applied: string;
    model: string | null;
    reasoning_effort: string | null;
    pending_model_switch: null;
    context_continuity: string;
  };
  assert.equal(cancelledSwitch.applied, 'immediate');
  assert.equal(cancelledSwitch.model, 'claude-sonnet-4-6');
  assert.equal(cancelledSwitch.reasoning_effort, 'low');
  assert.equal(cancelledSwitch.pending_model_switch, null);
  assert.equal(cancelledSwitch.context_continuity, 'native_session_resumed');
  assert.ok(h.cancelledSessions.includes(wCtx.session_id));
  assert.ok(h.events.some((e) => e.kind === 'swarm.member.turn_cancelled'));
  assert.equal(h.store.getMember(swarmId, 'worker-cancel').member_state, 'stopped');
  // Worker switch must NOT trigger host conversation toolbar sync
  assert.equal(h.hostSyncCalls.length, 0);

  // 4. Settling coordinator turn applies coordinator's self-deferred switch AND triggers reverse host sync
  await h.service.settleTurn(
    swarmId,
    SWARM_COORDINATOR_NAME,
    coordCtx.session_id,
    coordCtx.grant_id,
    null,
    { outcome: 'succeeded', final_assistant_text: 'Done' },
  );
  const coordAfter = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coordAfter.model, 'claude-sonnet-4-6');
  assert.equal(coordAfter.reasoning_effort, 'medium');
  assert.equal(coordAfter.pending_model_switch, null);
  assert.equal(h.hostSyncCalls.length, 1);
  assert.deepEqual(h.hostSyncCalls[0], {
    conversationId: 'conv_main',
    options: { model: 'claude-sonnet-4-6', reasoning_effort: 'medium' },
  });
});

test('syncHostConversationRuntimeOptions syncs toolbar changes without loop, defers while working, and handles profile default reset', async (t) => {
  const h = createSwitchHarness({ coordinatorProfileId: 'prof_null_default' });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_sync',
    title: 'Host Sync Unit Test',
    goal: 'Test toolbar sync',
    prompt: 'Test toolbar sync',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_host_sync_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;

  await h.waitForDispatch(1);
  const coordCtx = h.dispatched[0]!;

  // 1. While coordinator is working, host toolbar change schedules deferred switch and does NOT loop back to host
  await h.service.syncHostConversationRuntimeOptions('conv_sync', {
    model: 'claude-sonnet-4-6',
    reasoning_effort: 'medium',
  });
  let coord = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.pending_model_switch?.model, 'claude-sonnet-4-6');
  assert.equal(coord.pending_model_switch?.reasoning_effort, 'medium');
  assert.equal(h.hostSyncCalls.length, 0);

  // Repeating identical values is a no-op
  const eventCountBefore = h.events.length;
  await h.service.syncHostConversationRuntimeOptions('conv_sync', {
    model: 'claude-sonnet-4-6',
    reasoning_effort: 'medium',
  });
  assert.equal(h.events.length, eventCountBefore);

  // Settle turn -> deferred switch applies
  await h.service.settleTurn(
    swarmId,
    SWARM_COORDINATOR_NAME,
    coordCtx.session_id,
    coordCtx.grant_id,
    null,
    { outcome: 'succeeded', final_assistant_text: 'Settled' },
  );
  coord = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.model, 'claude-sonnet-4-6');
  assert.equal(coord.reasoning_effort, 'medium');
  assert.equal(coord.pending_model_switch, null);

  // 2. While idle, resetting back to profile default (null/undefined) clears model & effort without looping back
  const syncCallsBefore = h.hostSyncCalls.length;
  await h.service.syncHostConversationRuntimeOptions('conv_sync', {});
  coord = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.model, null);
  assert.equal(coord.reasoning_effort, null);
  assert.equal(h.hostSyncCalls.length, syncCallsBefore);

  // 3. After shutdown, syncHostConversationRuntimeOptions is a clean no-op
  await h.service.ownerInvoke('swarm.shutdown', {
    swarm_id: swarmId,
    reason: 'Finished',
    idempotency_key: 'shutdown_sync_1',
  });
  await h.service.syncHostConversationRuntimeOptions('conv_sync', {
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
  });
  assert.equal(h.store.getMember(swarmId, SWARM_COORDINATOR_NAME).model, null);
});

test('conversations.update forwards a DSH route-only toolbar change to the Swarm coordinator', () => {
  const base = { model: 'deepseek-reasoner', model_provider: 'route-a', reasoning_effort: 'high' };
  assert.equal(swarmRuntimeOptionsChanged(base, { ...base, model_provider: 'route-b' }), true);
  assert.equal(swarmRuntimeOptionsChanged(base, { ...base, model: 'deepseek-chat' }), true);
  assert.equal(swarmRuntimeOptionsChanged(base, { ...base, reasoning_effort: 'max' }), true);
  assert.equal(swarmRuntimeOptionsChanged(base, { ...base }), false);
  assert.equal(
    swarmRuntimeOptionsChanged({ model: 'm' }, { model: 'm', model_provider: null, reasoning_effort: null }),
    false,
    'absent and null are the same profile default',
  );
});

test('DSH route: effort is validated against the target route, and a queued route survives a later effort-only switch', async (t) => {
  const catalogs = new Map<string, MockCatalog | Error>([
    [
      'prof_dsh',
      {
        provider: 'dsh',
        current_model: 'deepseek-reasoner',
        current_reasoning_effort: 'high',
        models: [
          {
            id: 'deepseek-reasoner',
            name: 'DeepSeek Reasoner (route A)',
            provider: 'route-a',
            is_default: true,
            default_reasoning_effort: 'high',
            reasoning_efforts: [{ id: 'high', name: 'High' }],
          },
          {
            id: 'deepseek-reasoner',
            name: 'DeepSeek Reasoner (route B)',
            provider: 'route-b',
            is_default: false,
            default_reasoning_effort: 'high',
            reasoning_efforts: [
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
              { id: 'max', name: 'Max' },
            ],
          },
        ],
      },
    ],
  ]);
  const h = createSwitchHarness({ coordinatorProfileId: 'prof_dsh', catalogs });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_dsh_route',
    title: 'DSH Route Switch',
    goal: 'Route-aware switches',
    prompt: 'Route-aware switches',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_dsh_route_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;
  await h.waitForDispatch(1);
  const coordCtx = h.dispatched[0]!;
  assert.equal(h.store.getMember(swarmId, SWARM_COORDINATOR_NAME).provider, 'dsh');

  // Route A does not offer "max" ...
  await assert.rejects(
    h.service.syncHostConversationRuntimeOptions('conv_dsh_route', {
      model: 'deepseek-reasoner',
      model_provider: 'route-a',
      reasoning_effort: 'max',
    }),
    /not supported/,
  );
  // ... route B does, even though route A's same-named entry is listed first.
  await h.service.syncHostConversationRuntimeOptions('conv_dsh_route', {
    model: 'deepseek-reasoner',
    model_provider: 'route-b',
    reasoning_effort: 'max',
  });
  let coord = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.pending_model_switch?.model_provider, 'route-b');
  assert.equal(coord.pending_model_switch?.reasoning_effort, 'max');

  // An effort-only switch while still working keeps the queued route B (and validates on B).
  await h.service.ownerInvoke('swarm.member_switch_model', {
    swarm_id: swarmId,
    target_name: SWARM_COORDINATOR_NAME,
    reasoning_effort: 'medium',
    reason: 'Lower effort',
    idempotency_key: 'dsh_route_effort_1',
  });
  coord = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.pending_model_switch?.model_provider, 'route-b');
  assert.equal(coord.pending_model_switch?.reasoning_effort, 'medium');

  await h.service.settleTurn(
    swarmId,
    SWARM_COORDINATOR_NAME,
    coordCtx.session_id,
    coordCtx.grant_id,
    null,
    { outcome: 'succeeded', final_assistant_text: 'Done' },
  );
  coord = h.store.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.pending_model_switch, null);
  assert.equal(coord.model_provider, 'route-b');
  assert.equal(coord.reasoning_effort, 'medium');
});

async function createBackendFixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-switch-backend-'));
  const root = path.join(directory, 'project');
  const state = path.join(directory, 'state');
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(state, { recursive: true });
  const token = randomBytes(32).toString('base64url');
  const config: HostConfig = {
    protocol_version: '0.1',
    node_id: 'windows-local-p0',
    workspace: { id: 'p0-workspace', root },
    state_dir: state,
    port: 0,
    acknowledge_p0_limits: true,
    command_slots: 2,
    grants: [
      {
        id: 'p0-developer',
        token_hash: tokenHash(token),
        session_id: 'p0-session',
        workspace_id: 'p0-workspace',
        modes: ['read', 'edit', 'execute'],
        expires_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
        command_profiles: [],
        visual_origins: [],
      },
    ],
    command_profiles: [],
  };
  const store = new Store(path.join(state, 'operations.sqlite'));
  const fakeHost = {
    config,
    store,
    closed: false,
    commands: { running: new Map() },
    checkouts: {
      get: () => ({ id: 'primary', code_root: root }),
      list: () => [{ id: 'primary', code_root: root }],
    },
    issueGrant: async (grant: Grant) => {
      config.grants.push(grant);
      return grant;
    },
    revokeGrant: async (grantId: string) => {
      store.revoke(grantId);
    },
    interruptWaits: () => {},
    close: async () => {
      fakeHost.closed = true;
      store.db.close();
    },
  } as unknown as Host;
  const backend = new Backend(fakeHost, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await fakeHost.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-swarm-switch-backend-'));
    await fs.rm(actual, { recursive: true, force: true });
  });
  const call = async (
    method: Procedure,
    params: Record<string, unknown> = {},
    request_id = randomUUID(),
  ) =>
    ((await backend.invoke({ api_version: '1', request_id, method, params })) as { data: any })
      .data;
  const project_id = config.workspace.id;
  await call('agent_profiles.create', {
    id: 'prof_coord',
    name: 'Coordinator Profile',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
  });
  return { directory, host: fakeHost, backend, call, project_id };
}

test('Backend bidirectional sync: conversations.update (normal & permission-change) <-> swarm.member_switch_model', async (t) => {
  const f = await createBackendFixture(t);
  // Prevent real agent launch and return deterministic catalog via swarmService port override
  const ports = (f.backend.swarmService as unknown as { ports: Record<string, unknown> }).ports;
  assert.equal(typeof ports.listModels, 'function', 'Backend must wire listModels into SwarmService');
  assert.equal(
    typeof ports.syncCoordinatorRuntimeOptionsToHost,
    'function',
    'Backend must wire syncCoordinatorRuntimeOptionsToHost into SwarmService',
  );
  ports.listModels = async () => ({
    provider: 'claude',
    current_model: 'claude-opus-4-6',
    current_reasoning_effort: 'high',
    models: [
      {
        id: 'claude-opus-4-6',
        name: 'Claude Opus 4.6',
        is_default: true,
        default_reasoning_effort: 'high',
        reasoning_efforts: [
          { id: 'low', name: 'Low' },
          { id: 'medium', name: 'Medium' },
          { id: 'high', name: 'High' },
        ],
      },
      {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        is_default: false,
        default_reasoning_effort: 'medium',
        reasoning_efforts: [
          { id: 'low', name: 'Low' },
          { id: 'medium', name: 'Medium' },
          { id: 'high', name: 'High' },
        ],
      },
    ],
  });
  ports.dispatchTurn = async () => undefined;

  const conv = await f.call('conversations.create', {
    id: 'conv_swarm_bidir',
    project_id: f.project_id,
    agent_profile_id: 'prof_coord',
    expected_profile_revision: 1,
    runtime_options: { model: 'claude-opus-4-6', reasoning_effort: 'high' },
  });

  const snap = (await f.call('swarm.start', {
    project_id: f.project_id,
    host_conversation_id: conv.id,
    title: 'Bidir Sync Swarm',
    goal: 'Verify bidirectional sync',
    prompt: 'Verify bidirectional sync',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'bidir_start_1',
  })) as SwarmSnapshot;
  const swarmId = snap.swarm.id;

  // Wait briefly for initial wake to settle into working, then settle coordinator so it is idle
  for (let i = 0; i < 50; i++) {
    const c = f.backend.swarmStore.getMember(swarmId, SWARM_COORDINATOR_NAME);
    if (c.member_state === 'working' && c.active_session_id && c.active_grant_id) {
      await f.backend.swarmService.settleTurn(
        swarmId,
        SWARM_COORDINATOR_NAME,
        c.active_session_id,
        c.active_grant_id,
        null,
        { outcome: 'succeeded', final_assistant_text: 'Ready' },
      );
      break;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.notEqual(
    f.backend.swarmStore.getMember(swarmId, SWARM_COORDINATOR_NAME).member_state,
    'working',
  );

  // 1. Forward sync (normal conversations.update): toolbar changes model & effort -> coordinator updates
  const convAfterNormal = await f.call('conversations.update', {
    conversation_id: conv.id,
    expected_revision: conv.revision,
    runtime_options: { model: 'claude-sonnet-4-6', reasoning_effort: 'medium' },
  });
  let coord = f.backend.swarmStore.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.model, 'claude-sonnet-4-6');
  assert.equal(coord.reasoning_effort, 'medium');

  // 2. Forward sync (permission-change branch of conversations.update): toolbar changes both authorization & effort
  const convAfterPerm = await f.call('conversations.update', {
    conversation_id: conv.id,
    expected_revision: convAfterNormal.revision,
    runtime_options: { model: 'claude-sonnet-4-6', reasoning_effort: 'low' },
    settings: {
      ...convAfterNormal.settings,
      authorization: {
        ...convAfterNormal.settings.authorization,
        modes: ['read', 'edit'],
      },
    },
  });
  coord = f.backend.swarmStore.getMember(swarmId, SWARM_COORDINATOR_NAME);
  assert.equal(coord.model, 'claude-sonnet-4-6');
  assert.equal(coord.reasoning_effort, 'low');

  // 3. Reverse sync: swarm.member_switch_model on coordinator updates host conversation runtime_options & emits conversation.updated
  const switchRes = await f.call('swarm.member_switch_model', {
    swarm_id: swarmId,
    target_name: SWARM_COORDINATOR_NAME,
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
    reason: 'Switched coordinator via Swarm panel',
    idempotency_key: 'bidir_reverse_1',
  });
  assert.equal(switchRes.applied, 'immediate');
  assert.equal(switchRes.model, 'claude-opus-4-6');
  assert.equal(switchRes.reasoning_effort, 'high');

  const convAfterReverse = f.backend.conversations.get(conv.id);
  assert.equal(convAfterReverse.runtime_options.model, 'claude-opus-4-6');
  assert.equal(convAfterReverse.runtime_options.reasoning_effort, 'high');
  assert.equal(convAfterReverse.revision, convAfterPerm.revision + 1);

  const updatedEvents = f.backend.db
    .prepare("SELECT payload_json FROM management_events WHERE kind = 'conversation.updated'")
    .all() as Array<{ payload_json: string }>;
  assert.ok(
    updatedEvents.some((row) => {
      const p = JSON.parse(row.payload_json) as { conversation_id?: string; revision?: number };
      return p.conversation_id === conv.id && p.revision === convAfterReverse.revision;
    }),
    'Reverse sync must emit conversation.updated event',
  );
});
