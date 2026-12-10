import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { Grant } from '../packages/contracts/src/index.ts';
import { filterAgentToolNames, parseToolScope, type ToolScope } from '../packages/contracts/src/tool-scope.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { SwarmStore, SWARM_COORDINATOR_NAME } from '../packages/swarm/src/index.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';

function createHarness() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      sidecar_of TEXT
    );
    CREATE TABLE conversation_turns (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      grant_id TEXT
    );
    CREATE TABLE agent_sessions (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'running',
      native_session_id TEXT
    );
    CREATE TABLE session_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const steerCalls: Array<{ sessionId: string; text: string }> = [];
  let grantSeq = 0;
  let autoBootstrapMode: 'on_user_request' | 'always' | 'manual_only' = 'on_user_request';

  const mockHost = {
    config: {
      workspace: { id: 'proj_1' },
      state_dir: 'D:/tmp/crossnode-swarm-m0-test-state',
      grants,
    },
    store: {
      revoke: () => {},
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
      db: new DatabaseSync(':memory:'),
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const profiles = new Map([
    [
      'prof_agy',
      {
        id: 'prof_agy',
        provider: 'antigravity' as const,
        node_id: 'node_mac',
        model: 'gemini-4-neon',
        reasoning_effort: 'xhigh',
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
      create: () => {
        throw new Error('Mock dispatchTurn should intercept session creation');
      },
      cancel: () => ({ id: 'cancelled', status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
      conversationRuntimes: {
        interjectionCapabilityForSession: () => ({ supported: true, mode: 'native' }) as never,
        interjectForSession: async (sessionId: string, input: { id: string; text: string }) => {
          steerCalls.push({ sessionId, text: input.text });
          return { status: 'accepted', native_message_id: 'steer_1' } as never;
        },
      },
    },
    listModels: async () => ({
      provider: 'antigravity',
      models: [
        { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ],
    }),
    getSwarmAutoBootstrapMode: () => autoBootstrapMode,
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_agy',
      checkout_id: 'primary',
      model: 'gemini-4-neon',
      reasoning_effort: 'xhigh',
    }),
    issueGrant: async (input) => {
      const id = `grant_sw_${++grantSeq}`;
      const grant: Grant = {
        id,
        token_hash: 'hash_' + id,
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        command_profiles: input.command_profiles,
        browser_ids: input.browser_ids,
        visual_origins: input.visual_origins,
        artifact_ids: input.artifact_ids,
        approval_tools: input.approval_tools,
        swarm: input.swarm,
        expires_at: new Date(Date.now() + input.ttl_seconds * 1000).toISOString(),
      };
      grants.push(grant);
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return { outcome: 'succeeded', final_assistant_text: 'ok', had_external_evidence: false };
    },
  });

  return {
    db,
    store,
    service,
    grants,
    dispatched,
    steerCalls,
    setAutoBootstrapMode: (m: 'on_user_request' | 'always' | 'manual_only') => {
      autoBootstrapMode = m;
    },
  };
}

test('tool-scope exposes stable Swarm tools only for eligible ordinary conversations with swarm_auto_bootstrap', () => {
  const baseScope: ToolScope = {
    version: 1,
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    command_execution_available: true,
    has_command_profiles: false,
    team_role: 'none',
    is_call_sidecar: false,
    has_calls: false,
    has_mcp_extensions: false,
    has_visual_origins: false,
    has_artifacts: false,
    swarm_role: 'none',
    swarm_depth: null,
  };

  // Without flag: Swarm tools stay hidden
  const defaultTools = filterAgentToolNames(baseScope);
  assert.equal(defaultTools.includes('swarm_models'), false);
  assert.equal(defaultTools.includes('swarm_spawn'), false);

  // With swarm_auto_bootstrap: true on ordinary full_access conversation: stable coordinator set exposed
  const parsed = parseToolScope({ ...baseScope, swarm_auto_bootstrap: true });
  assert.equal(parsed?.swarm_auto_bootstrap, true);
  const lazyTools = filterAgentToolNames(parsed!);
  assert.ok(lazyTools.includes('swarm_models'));
  assert.ok(lazyTools.includes('swarm_spawn'));
  assert.ok(lazyTools.includes('swarm_overview_update'));
  // Before bootstrap only the three entry tools are advertised; board, landing and
  // member-control tools appear once the conversation actually coordinates a Swarm.
  assert.deepEqual(lazyTools.filter((name) => name.startsWith('swarm_')).sort(), [
    'swarm_models',
    'swarm_overview_update',
    'swarm_spawn',
  ]);

  // In plan mode, sidecar, or team role: still forbidden
  assert.equal(filterAgentToolNames(parsed!, { mode: 'plan' }).includes('swarm_spawn'), false);
  assert.equal(
    filterAgentToolNames({ ...parsed!, is_call_sidecar: true }).includes('swarm_spawn'),
    false,
  );
  assert.equal(
    filterAgentToolNames({ ...parsed!, team_role: 'member' }).includes('swarm_spawn'),
    false,
  );

  // Read-only conversation: exposes spawn/overview but NOT land tools
  const readOnlyLazy = filterAgentToolNames({
    ...parsed!,
    permission_mode: 'read_only',
    modes: ['read'],
  });
  assert.ok(readOnlyLazy.includes('swarm_models'));
  assert.ok(readOnlyLazy.includes('swarm_spawn'));
  assert.equal(readOnlyLazy.includes('swarm_land_execute'), false);
});

test('unlimited wake_limit_mode skips budget exhaustion and swarm.member_sessions / swarm.member_message work atomically', async (t) => {
  const h = createHarness();
  t.after(() => h.service.close());

  const started = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_u1',
    prompt: 'Coordinate unlimited swarm',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    wake_limit_mode: 'fixed',
    epoch_wake_limit: 2,
    idempotency_key: 'start_u1',
  })) as { swarm: { id: string; wake_limit_mode: string }; budget: { unlimited: boolean; wake_limit: number } };

  assert.equal(started.swarm.wake_limit_mode, 'fixed');
  assert.equal(started.budget.unlimited, false);
  assert.equal(started.budget.wake_limit, 2);

  // Switch to unlimited via swarm.set_budget_mode
  const toggled = (await h.service.ownerInvoke('swarm.set_budget_mode', {
    swarm_id: started.swarm.id,
    wake_limit_mode: 'unlimited',
  })) as { swarm: { wake_limit_mode: string }; budget: { unlimited: boolean; exhausted: boolean } };
  assert.equal(toggled.swarm.wake_limit_mode, 'unlimited');
  assert.equal(toggled.budget.unlimited, true);
  assert.equal(toggled.budget.exhausted, false);

  // Spawn a worker
  const coord = h.store.getMember(started.swarm.id, SWARM_COORDINATOR_NAME);
  h.store.updateMemberState(started.swarm.id, SWARM_COORDINATOR_NAME, {
    active_grant_id: 'grant_coord_1',
    member_state: 'working',
  });
  const coordGrant: Grant = {
    id: 'grant_coord_1',
    token_hash: 'h_c1',
    session_id: 'sess_c1',
    workspace_id: 'proj_1',
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    command_profiles: [],
    browser_ids: [],
    visual_origins: [],
    artifact_ids: [],
    approval_tools: [],
    swarm: {
      swarm_id: started.swarm.id,
      member_id: coord.member_id,
      member_name: SWARM_COORDINATOR_NAME,
      role: 'coordinator',
      depth: 0,
      unattended: false,
    },
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  };

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_opus_1',
    name: 'opus-helper',
    brief: 'Audit the M0 Swarm design in full detail.',
    permission: 'read_only',
    workspace: 'inherit',
    model: 'claude-opus-5-5',
    reasoning_effort: 'high',
  });

  // Pump epoch_wake_count far beyond epoch_wake_limit — unlimited mode must NOT exhaust budget
  h.store.incrementEpochWakeCount(started.swarm.id, 10);
  const delta = h.service['router'].buildWakeDeltaEnvelope(started.swarm.id, 'opus-helper');
  assert.match(delta.xml, /mode="unlimited" unlimited="true"/);
  assert.match(delta.xml, /exhausted="false"/);

  // Dispatch worker turn once so swarm_member_sessions has an entry
  await h.service.dispatchMemberTurn(started.swarm.id, 'opus-helper');
  const sessionsRes = (await h.service.ownerInvoke('swarm.member_sessions', {
    swarm_id: started.swarm.id,
    member_name: 'opus-helper',
  })) as { full_brief: string | null; sessions: Array<{ session_id: string; attached_to_main: boolean }> };
  assert.equal(sessionsRes.full_brief, 'Audit the M0 Swarm design in full detail.');
  assert.equal(sessionsRes.sessions.length, 1);
  assert.equal(sessionsRes.sessions[0]!.attached_to_main, false);

  // Side-channel owner message to a working worker steers AND posts to Swarm board without charging budget
  const beforeWakeCount = h.store.getSwarm(started.swarm.id).epoch_wake_count;
  h.store.updateMemberState(started.swarm.id, 'opus-helper', {
    member_state: 'working',
    active_session_id: sessionsRes.sessions[0]!.session_id,
  });
  const msgRes = (await h.service.ownerInvoke('swarm.member_message', {
    swarm_id: started.swarm.id,
    member_name: 'opus-helper',
    text: 'Also check edge case #3 while you are at it.',
    priority: 'urgent',
    idempotency_key: 'owner_msg_1',
  })) as {
    replayed: boolean;
    post: { sender_name: string | null; kind: string; mentions: string[] };
    urgent_receipts: Array<{ delivery: string; status: string }>;
  };
  assert.equal(msgRes.replayed, false);
  assert.equal(msgRes.post.sender_name, null);
  assert.equal(msgRes.post.kind, 'directive');
  assert.deepEqual(msgRes.post.mentions, ['opus-helper']);
  assert.equal(msgRes.urgent_receipts[0]?.delivery, 'mid_turn_steer');
  assert.equal(h.steerCalls.length, 1);
  assert.equal(h.store.getSwarm(started.swarm.id).epoch_wake_count, beforeWakeCount);

  // Replay with same idempotency_key does not double-steer
  const replayRes = (await h.service.ownerInvoke('swarm.member_message', {
    swarm_id: started.swarm.id,
    member_name: 'opus-helper',
    text: 'Also check edge case #3 while you are at it.',
    priority: 'urgent',
    idempotency_key: 'owner_msg_1',
  })) as { replayed: boolean };
  assert.equal(replayRes.replayed, true);
  assert.equal(h.steerCalls.length, 1);
});

test('ordinary conversation lazy Swarm bootstrap exposes own profile models and upgrades in-place without mutating grant', async (t) => {
  const h = createHarness();
  t.after(() => h.service.close());

  h.db
    .prepare('INSERT INTO conversations(id, project_id, sidecar_of) VALUES(?, ?, NULL)')
    .run('conv_lazy_1', 'proj_1');
  h.db
    .prepare('INSERT INTO conversation_turns(id, conversation_id, sequence, grant_id) VALUES(?, ?, 1, ?)')
    .run('sess_ordinary_1', 'conv_lazy_1', 'grant_ordinary_1');

  const ordinaryGrant: Grant = {
    id: 'grant_ordinary_1',
    token_hash: 'h_ord',
    session_id: 'sess_ordinary_1',
    workspace_id: 'proj_1',
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    command_profiles: [],
    browser_ids: [],
    visual_origins: [],
    artifact_ids: [],
    approval_tools: [],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  };

  // 1. Pre-bootstrap swarm_models returns own profile catalog (including claude-opus-5-5)
  const modelsRes = (await h.service.invoke(ordinaryGrant, 'swarm_models', {})) as {
    swarm_active: boolean;
    catalog: { models: Array<{ id: string }> };
  };
  assert.equal(modelsRes.swarm_active, false);
  assert.ok(modelsRes.catalog.models.some((m) => m.id === 'claude-opus-5-5'));

  // 2. Non-bootstrap Swarm tool returns SWARM_NOT_ACTIVE cleanly
  await assert.rejects(() => h.service.invoke(ordinaryGrant, 'swarm_status', {}), {
    code: 'SWARM_NOT_ACTIVE',
  });

  // 3. Passing authorized_slot_id during lazy bootstrap is rejected
  await assert.rejects(
    () =>
      h.service.invoke(ordinaryGrant, 'swarm_spawn', {
        idempotency_key: 'bad_slot_1',
        name: 'other',
        brief: 'Not allowed',
        permission: 'read_only',
        authorized_slot_id: 'slot_fake',
      }),
    { code: 'SCOPE_DENIED' },
  );

  // 4. Calling swarm_spawn with same-profile model bootstraps Swarm in-place without mutating grant
  const spawned = (await h.service.invoke(ordinaryGrant, 'swarm_spawn', {
    idempotency_key: 'lazy_spawn_opus',
    name: 'opus-reviewer',
    brief: 'Review the architecture using Claude Opus 5.5 from our own Antigravity profile.',
    permission: 'read_only',
    workspace: 'inherit',
    model: 'claude-opus-5-5',
    reasoning_effort: 'high',
  })) as { members: Array<{ name: string; model: string; reasoning_effort: string }> };

  assert.equal(ordinaryGrant.swarm, undefined, 'Grant object must never be mutated in place');
  assert.equal(spawned.members[0]?.name, 'opus-reviewer');
  assert.equal(spawned.members[0]?.model, 'claude-opus-5-5');
  assert.equal(spawned.members[0]?.reasoning_effort, 'high');

  // 5. Subsequent Swarm calls in the SAME turn authenticate via bootstrap_grant_id seamlessly
  const statusAfter = (await h.service.invoke(ordinaryGrant, 'swarm_status', {})) as {
    swarm: { permission_ceiling: string };
    members: Array<{ name: string }>;
  };
  assert.equal(statusAfter.swarm.permission_ceiling, 'workspace_full');
  assert.ok(statusAfter.members.some((m) => m.name === 'opus-reviewer'));
});
