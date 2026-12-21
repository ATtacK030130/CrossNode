import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { agentToolSchemas, swarmToolSchemas, type Grant } from '../packages/contracts/src/index.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { runtimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import {
  antigravityLiveRuntimeHash,
  claudeLiveRuntimeHash,
  type AgentRuntimeSnapshot,
} from '../packages/coordinator/src/agent-runtime.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import {
  buildResumeCompatibility,
  compareRuntimeCompatibility,
} from '../packages/coordinator/src/runtime-compatibility.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import { Workspaces } from '../packages/coordinator/src/workspaces.ts';
import {
  SwarmService,
  type SwarmTurnDispatchContext,
} from '../packages/coordinator/src/swarm-service.ts';
import {
  SWARM_COORDINATOR_NAME,
  SWARM_LIMIT_MAX_BODY_CHARS,
  SWARM_LIMIT_MAX_BRIEF_CHARS,
  SWARM_LIMIT_MAX_SPAWN_BATCH,
  SWARM_LIMIT_MAX_TASK_CHARS,
  SwarmStore,
  swarmSpawnInputSchema,
  type InspectSwarmMemberEvidenceResult,
  type SwarmLandExecuteResult,
  type SwarmLandPlanResult,
  type SwarmReadBoardResult,
  type SwarmSnapshot,
} from '../packages/swarm/src/index.ts';
import { createFixture } from '../scripts/fixture.ts';

const execFileAsync = promisify(execFile);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

async function initGitRepo(root: string): Promise<string> {
  await runGit(root, ['init', '-b', 'main']);
  await runGit(root, ['config', 'user.name', 'Swarm Readiness']);
  await runGit(root, ['config', 'user.email', 'readiness@crossnode.test']);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'index.ts'), 'export const value = 1;\n', 'utf8');
  await runGit(root, ['add', '.']);
  await runGit(root, ['commit', '-m', 'initial commit']);
  const head = await runGit(root, ['rev-parse', 'HEAD']);
  return head.stdout.trim();
}

function createMockHarness(options: {
  onWorkspaceCreate?: () => void;
  readWorkspaceSnapshot?: SwarmService['ports']['readWorkspaceSnapshot'];
} = {}) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants: Grant[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  const emittedEvents: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const forwardedHostEvents: Array<{
    actor: string;
    grantId: string | null;
    kind: string;
    payload: unknown;
  }> = [];
  const cancelledSessions: string[] = [];
  let grantSeq = 0;

  const mockHost = {
    closed: false,
    config: {
      workspace: { id: 'proj_1' },
      state_dir: path.join(os.tmpdir(), 'crossnode-swarm-readiness-state'),
      grants,
    },
    store: {
      revoke: () => {},
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
      event: (actor: string, grantId: string | null, kind: string, payload: unknown) => {
        forwardedHostEvents.push({ actor, grantId, kind, payload });
      },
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
    | ((ctx: SwarmTurnDispatchContext) => Promise<
        | {
            outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown';
            final_assistant_text?: string;
            had_external_evidence?: boolean;
          }
        | void
      >)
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
      cancel: (sid: string) => {
        cancelledSessions.push(sid);
        return { id: sid, status: 'cancelled' } as never;
      },
      get: () => ({ id: 's' }) as never,
    },
    ...(options.onWorkspaceCreate
      ? {
          workspaces: {
            create: async () => {
              options.onWorkspaceCreate!();
              throw new Error('workspaces.create must not be reached on invalid schema');
            },
            rollbackCreated: async () => {},
            remove: async () => {},
          } as unknown as Workspaces,
        }
      : {}),
    ...(options.readWorkspaceSnapshot
      ? { readWorkspaceSnapshot: options.readWorkspaceSnapshot }
      : {}),
    resolveHostConversation: (convId: string) => ({
      agent_profile_id: convId === 'conv_dsh' ? 'prof_dsh' : 'prof_claude',
      checkout_id: PRIMARY_CHECKOUT_ID,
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
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      if (customDispatch) return await customDispatch(ctx);
      return undefined;
    },
    event: (kind, payload) => {
      emittedEvents.push({ kind, payload });
      const projectId = (payload as { project_id?: string } | null)?.project_id;
      if (projectId === 'proj_1' && !(mockHost as unknown as { closed: boolean }).closed) {
        (
          mockHost.store as unknown as {
            event: (a: string, g: string | null, k: string, p: unknown) => void;
          }
        ).event('local-owner', null, kind, payload);
      }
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
    dispatched,
    emittedEvents,
    forwardedHostEvents,
    cancelledSessions,
    getGrant,
    setDispatch: (fn: typeof customDispatch) => {
      customDispatch = fn;
    },
  };
}

test('#47 overview reports remaining and omitted non-terminal workstreams without blocking replacement', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1', host_conversation_id: 'conv_overview', title: 'Overview',
    goal: 'Review', prompt: 'Review', permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true, idempotency_key: 'start_overview',
  })) as SwarmSnapshot;
  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const grant = h.getGrant(h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME).active_grant_id!);
  const update = (key: string, patch: Record<string, unknown>) =>
    h.service.invoke(grant, 'swarm_overview_update', { idempotency_key: key, ...patch });
  const workstreams = ['pending', 'review', 'blocked', 'failed', 'verified', 'cancelled', 'landed']
    .map((status) => ({ id: status, title: status, status }));
  const initial = await update('overview_initial', { workstreams });
  assert.deepEqual(initial.remaining_non_terminal, { count: 4, ids: ['pending', 'review', 'blocked', 'failed'] });
  assert.ok(!('dropped_non_terminal' in initial));
  const patch = await update('overview_title', { title: 'Review again' });
  assert.deepEqual(patch.remaining_non_terminal, initial.remaining_non_terminal);
  assert.ok(!('dropped_non_terminal' in patch));
  const replaced = await update('overview_replace', {
    workstreams: [{ id: 'review', title: 'Review', status: 'verified' }, workstreams[0]],
  });
  assert.deepEqual(replaced.remaining_non_terminal, { count: 1, ids: ['pending'] });
  assert.deepEqual(replaced.dropped_non_terminal, { count: 2, ids: ['blocked', 'failed'] });
  const cleared = await update('overview_clear', { workstreams: [] });
  assert.ok(!('remaining_non_terminal' in cleared));
  assert.deepEqual(cleared.dropped_non_terminal, { count: 1, ids: ['pending'] });
  assert.deepEqual(h.store.getSwarm(snap.swarm.id).overview.workstreams, []);
});

test('Real-time event push: all Swarm lifecycle & member state transitions include project_id and forward to host.store.event', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_events',
    title: 'Realtime Events Swarm',
    goal: 'Verify push events',
    prompt: 'Kick off realtime push verification',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_events_1',
  })) as SwarmSnapshot;

  // Dispatch coordinator turn (leaves it in working/active)
  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coordWorking = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(coordWorking.member_state, 'working');
  assert.ok(coordWorking.active_session_id);
  assert.ok(coordWorking.active_grant_id);

  // Simulate durable disconnect/reconnect while working
  h.service.handleDurableConnectionChanged(coordWorking.active_session_id!, false);
  h.service.handleDurableConnectionChanged(coordWorking.active_session_id!, true);

  // Coordinator updates overview
  const coordGrant = h.getGrant(coordWorking.active_grant_id!);
  await h.service.invoke(coordGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_events_1',
    goal: 'Updated goal',
    workstreams: [
      {
        id: 'ws_1',
        title: 'Realtime Push',
        owner: SWARM_COORDINATOR_NAME,
        status: 'in_progress',
      },
    ],
  });

  // Settle turn -> waiting/warm
  h.service.settleTurn(
    snap.swarm.id,
    SWARM_COORDINATOR_NAME,
    coordWorking.active_session_id!,
    coordWorking.active_grant_id!,
    null,
    { outcome: 'succeeded', final_assistant_text: 'Done' },
  );

  // Pause -> Resume -> Refill Budget -> Send -> Shutdown
  await h.service.ownerInvoke('swarm.pause', { swarm_id: snap.swarm.id, reason: 'Owner check' });
  await h.service.ownerInvoke('swarm.resume', { swarm_id: snap.swarm.id });
  await h.service.ownerInvoke('swarm.refill_budget', {
    swarm_id: snap.swarm.id,
    extra_wakes: 15,
    open_new_epoch: false,
  });
  await h.service.ownerInvoke('swarm.send', {
    swarm_id: snap.swarm.id,
    text: 'New directive',
    idempotency_key: 'send_events_1',
  });
  await h.service.ownerInvoke('swarm.shutdown', {
    swarm_id: snap.swarm.id,
    reason: 'Completed test',
    idempotency_key: 'shutdown_events_1',
  });

  const kinds = h.emittedEvents.map((e) => e.kind);
  for (const expectedKind of [
    'swarm.started',
    'swarm.member.state_changed',
    'swarm.member.reconnecting',
    'swarm.member.reconnected',
    'swarm.overview_updated',
    'swarm.paused',
    'swarm.resumed',
    'swarm.budget_updated',
    'swarm.board.posted',
    'swarm.shutdown',
  ]) {
    assert.ok(kinds.includes(expectedKind), `Expected event "${expectedKind}" to be emitted`);
  }

  // Every emitted event must carry project_id and therefore be forwarded to host.store.event
  assert.equal(h.forwardedHostEvents.length, h.emittedEvents.length);
  for (const ev of h.emittedEvents) {
    assert.equal(
      ev.payload.project_id,
      'proj_1',
      `Event "${ev.kind}" must carry project_id="proj_1"`,
    );
  }

  const stateEvents = h.emittedEvents.filter((e) => e.kind === 'swarm.member.state_changed');
  assert.ok(
    stateEvents.some(
      (e) => e.payload.member_state === 'working' && e.payload.runtime_state === 'active',
    ),
  );
  assert.ok(
    stateEvents.some(
      (e) => e.payload.member_state === 'working' && e.payload.runtime_state === 'reconnecting',
    ),
  );
  assert.ok(
    stateEvents.some(
      (e) => e.payload.member_state === 'waiting' && e.payload.runtime_state === 'warm',
    ),
  );
  assert.ok(
    stateEvents.some(
      (e) => e.payload.member_state === 'stopped' && e.payload.runtime_state === 'cold',
    ),
  );
});

test('swarm.start and swarm.send retry idempotency, conflict rejection, and savepoint atomicity', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const startPayload = {
    project_id: 'proj_1',
    host_conversation_id: 'conv_idem',
    title: 'Idempotent Swarm',
    prompt: 'Start once',
    permission_ceiling: 'read_only' as const,
    idempotency_key: 'start_idem_key_1',
  };

  // 1. swarm.start replay returns identical swarm without VERSION_CONFLICT or duplicate event
  const s1 = (await h.service.ownerInvoke('swarm.start', startPayload)) as SwarmSnapshot;
  const s2 = (await h.service.ownerInvoke('swarm.start', startPayload)) as SwarmSnapshot;
  assert.equal(s2.swarm.id, s1.swarm.id);
  assert.equal(h.emittedEvents.filter((e) => e.kind === 'swarm.started').length, 1);

  // Different payload with same swarm.start idempotency_key -> IDEMPOTENCY_CONFLICT
  await assert.rejects(
    () =>
      h.service.ownerInvoke('swarm.start', {
        ...startPayload,
        prompt: 'Mutated start prompt',
      }),
    (err: { code?: string }) => err.code === 'IDEMPOTENCY_CONFLICT',
  );

  // 2. swarm.send replay keeps epoch, slots, and board messages unchanged
  const sendPayload = {
    swarm_id: s1.swarm.id,
    text: 'Round 2 directive',
    authorized_slots: [
      {
        slot_id: 'slot_a',
        agent_profile_id: 'prof_dsh',
        provider: 'dsh' as const,
        node_id: 'local',
        model: 'deepseek-reasoner',
        max_instances: 1,
        display_label: 'DSH Worker',
      },
    ],
    idempotency_key: 'send_idem_key_1',
  };

  const afterSend1 = (await h.service.ownerInvoke('swarm.send', sendPayload)) as SwarmSnapshot;
  assert.equal(afterSend1.swarm.epoch, 2);
  assert.equal(afterSend1.authorized_slots.length, 1);
  const boardCountAfterSend1 = afterSend1.recent_messages.length;
  const boardPostedBeforeReplay = h.emittedEvents.filter(
    (e) => e.kind === 'swarm.board.posted',
  ).length;

  const afterSend2 = (await h.service.ownerInvoke('swarm.send', sendPayload)) as SwarmSnapshot;
  assert.equal(afterSend2.swarm.epoch, 2);
  assert.equal(afterSend2.authorized_slots.length, 1);
  assert.equal(afterSend2.recent_messages.length, boardCountAfterSend1);
  assert.equal(
    h.emittedEvents.filter((e) => e.kind === 'swarm.board.posted').length,
    boardPostedBeforeReplay,
  );

  // Same key + mutated text -> IDEMPOTENCY_CONFLICT and epoch stays 2
  await assert.rejects(
    () =>
      h.service.ownerInvoke('swarm.send', {
        ...sendPayload,
        text: 'Mutated directive',
      }),
    (err: { code?: string }) => err.code === 'IDEMPOTENCY_CONFLICT',
  );
  assert.equal(h.store.getSwarm(s1.swarm.id).epoch, 2);

  // Savepoint rollback: duplicate slot_id inside authorized_slots fails after openNewEpoch -> epoch stays 2
  await assert.rejects(() =>
    h.service.ownerInvoke('swarm.send', {
      swarm_id: s1.swarm.id,
      text: 'Should rollback atomically',
      authorized_slots: [
        {
          slot_id: 'dup_slot',
          agent_profile_id: 'prof_dsh',
          provider: 'dsh',
          node_id: 'local',
          max_instances: 1,
          display_label: 'Dup 1',
        },
        {
          slot_id: 'dup_slot',
          agent_profile_id: 'prof_dsh',
          provider: 'dsh',
          node_id: 'local',
          max_instances: 1,
          display_label: 'Dup 2',
        },
      ],
      idempotency_key: 'send_rollback_key_1',
    }),
  );
  assert.equal(h.store.getSwarm(s1.swarm.id).epoch, 2);
});

test('Unified schema limits and pre-worktree validation prevent orphan worktree allocation', async (t) => {
  assert.equal(SWARM_LIMIT_MAX_SPAWN_BATCH, 8);
  assert.equal(SWARM_LIMIT_MAX_BRIEF_CHARS, 16_000);
  assert.equal(SWARM_LIMIT_MAX_TASK_CHARS, 4_000);
  assert.equal(SWARM_LIMIT_MAX_BODY_CHARS, 16_000);

  // Both schemas agree on n=8 accepted and n=9 rejected
  const baseSpawn = {
    idempotency_key: 'schema_check_1',
    name: 'worker',
    brief: 'Do sharded work',
    permission: 'read_only' as const,
    workspace: 'inherit' as const,
  };
  assert.doesNotThrow(() => swarmToolSchemas.swarm_spawn.parse({ ...baseSpawn, n: 8 }));
  assert.doesNotThrow(() => swarmSpawnInputSchema.parse({ ...baseSpawn, n: 8 }));
  assert.throws(() => swarmToolSchemas.swarm_spawn.parse({ ...baseSpawn, n: 9 }));
  assert.throws(() => swarmSpawnInputSchema.parse({ ...baseSpawn, n: 9 }));

  let workspaceCreateCalls = 0;
  const h = createMockHarness({
    onWorkspaceCreate: () => {
      workspaceCreateCalls += 1;
    },
  });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_schema',
    prompt: 'Test schema guard',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_schema_1',
  })) as SwarmSnapshot;

  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coord = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(coord.active_grant_id!);

  // n=10 with workspace='worktree' must fail validation BEFORE workspaces.create is ever called
  await assert.rejects(() =>
    h.service.invoke(coordGrant, 'swarm_spawn', {
      idempotency_key: 'spawn_too_many',
      name: 'batch',
      brief: 'Too many workers',
      permission: 'workspace_full',
      workspace: 'worktree',
      n: 10,
    }),
  );
  assert.equal(workspaceCreateCalls, 0);
});

test('#5A: Re-opening /swarm after shutdown, legacy DB migration, swarm.list filtering, and warmPoolEvictionScore', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  // 1. First Swarm on conv_reopen
  const first = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_reopen',
    title: 'Swarm Round 1',
    prompt: 'First swarm',
    permission_ceiling: 'read_only',
    idempotency_key: 'reopen_1',
  })) as SwarmSnapshot;

  // Second active Swarm on the same host_conversation_id must fail with VERSION_CONFLICT
  await assert.rejects(
    () =>
      h.service.ownerInvoke('swarm.start', {
        project_id: 'proj_1',
        host_conversation_id: 'conv_reopen',
        title: 'Swarm Concurrent',
        prompt: 'Should fail',
        permission_ceiling: 'read_only',
        idempotency_key: 'reopen_conflict',
      }),
    (err: { code?: string }) => err.code === 'VERSION_CONFLICT',
  );

  // Shutdown Swarm #1 -> now a second Swarm on conv_reopen succeeds
  await h.service.ownerInvoke('swarm.shutdown', {
    swarm_id: first.swarm.id,
    reason: 'Done with round 1',
    idempotency_key: 'reopen_shutdown_1',
  });

  const second = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_reopen',
    title: 'Swarm Round 2',
    prompt: 'Second swarm',
    permission_ceiling: 'read_only',
    idempotency_key: 'reopen_2',
  })) as SwarmSnapshot;
  assert.notEqual(second.swarm.id, first.swarm.id);

  // 2. swarm.list filtering (include_closed & host_conversation_id)
  const listAll = (await h.service.ownerInvoke('swarm.list', {
    project_id: 'proj_1',
    include_closed: true,
  })) as { swarms: Array<{ id: string }> };
  assert.equal(listAll.swarms.length, 2);

  const listActive = (await h.service.ownerInvoke('swarm.list', {
    project_id: 'proj_1',
    include_closed: false,
  })) as { swarms: Array<{ id: string }> };
  assert.deepEqual(
    listActive.swarms.map((s) => s.id),
    [second.swarm.id],
  );

  const listByConv = (await h.service.ownerInvoke('swarm.list', {
    host_conversation_id: 'conv_reopen',
    include_closed: false,
  })) as { swarms: Array<{ id: string }> };
  assert.deepEqual(
    listByConv.swarms.map((s) => s.id),
    [second.swarm.id],
  );

  const listOtherConv = (await h.service.ownerInvoke('swarm.list', {
    host_conversation_id: 'conv_other',
  })) as { swarms: Array<{ id: string }> };
  assert.equal(listOtherConv.swarms.length, 0);

  // 3. warmPoolEvictionScore orders active/newest first when a conversation_id is reused
  assert.equal(h.service.warmPoolEvictionScore('conv_reopen'), 300);

  // 4. Legacy DB migration (swarms.host_conversation_id TEXT NOT NULL UNIQUE -> partial unique index)
  const legacyDb = new DatabaseSync(':memory:');
  t.after(() => legacyDb.close());
  legacyDb.exec(`
    CREATE TABLE swarms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      host_conversation_id TEXT NOT NULL UNIQUE,
      title TEXT,
      goal TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      attention_reason TEXT,
      permission_ceiling TEXT NOT NULL,
      write_ceiling_confirmed INTEGER NOT NULL DEFAULT 0,
      base_oid TEXT,
      base_mode TEXT NOT NULL DEFAULT 'head',
      epoch INTEGER NOT NULL DEFAULT 1,
      epoch_wake_count INTEGER NOT NULL DEFAULT 0,
      epoch_wake_limit INTEGER NOT NULL DEFAULT 30,
      max_active_workers INTEGER NOT NULL DEFAULT 4,
      overview_json TEXT NOT NULL DEFAULT '{}',
      board_head_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO swarms (
      id, project_id, host_conversation_id, title, status, permission_ceiling, created_at, updated_at
    ) VALUES (
      'swarm_legacy_closed', 'proj_1', 'conv_legacy', 'Old Closed', 'shutdown', 'read_only',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    );
  `);
  const migratedStore = new SwarmStore(legacyDb);
  assert.equal(migratedStore.getSwarm('swarm_legacy_closed').status, 'shutdown');
  const reopened = migratedStore.createSwarm({
    swarm_id: 'swarm_legacy_reopened',
    project_id: 'proj_1',
    host_conversation_id: 'conv_legacy',
    title: 'New Active After Migration',
    initial_prompt: 'Reopen swarm after legacy migration',
    permission_ceiling: 'read_only',
    write_ceiling_confirmed: false,
    base_mode: 'head',
    max_active_workers: 4,
    idempotency_key: 'legacy_reopen_1',
    coordinator: {
      member_id: 'sm_legacy_coord',
      agent_profile_id: 'prof_claude',
      provider: 'claude',
      node_id: 'local',
      checkout_id: PRIMARY_CHECKOUT_ID,
    },
    authorized_slots: [],
  });
  assert.equal(reopened.replayed, false);
  assert.equal(reopened.swarm.id, 'swarm_legacy_reopened');

  // Second active Swarm on conv_legacy still rejected by partial unique index
  assert.throws(
    () =>
      migratedStore.createSwarm({
        swarm_id: 'swarm_legacy_conflict',
        project_id: 'proj_1',
        host_conversation_id: 'conv_legacy',
        initial_prompt: 'Conflicting active swarm',
        permission_ceiling: 'read_only',
        write_ceiling_confirmed: false,
        base_mode: 'head',
        max_active_workers: 4,
        idempotency_key: 'legacy_reopen_conflict',
        coordinator: {
          member_id: 'sm_legacy_coord2',
          agent_profile_id: 'prof_claude',
          provider: 'claude',
          node_id: 'local',
          checkout_id: PRIMARY_CHECKOUT_ID,
        },
        authorized_slots: [],
      }),
    (err: { code?: string }) => err.code === 'VERSION_CONFLICT',
  );
});

test('#6A: All 7 new Owner RPCs + snapshot.member_summaries (including real-Git land_plan and land_execute)', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-readiness-git-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  await initGitRepo(fixture.root);

  const host = await Host.open(fixture.config);
  const projectId = host.config.workspace.id;
  const db = new DatabaseSync(':memory:');
  const workspaces = new Workspaces(db);
  const checkoutLeases = new CheckoutLeases(db);
  const store = new SwarmStore(db);
  const grantsById = new Map<string, Grant>();
  const emitted: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const cancelledSessions: string[] = [];
  let grantSeq = 0;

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

  const service = new SwarmService(db, store, {
    host: () => host,
    profiles: {
      get: (id: string) => {
        const p = profiles.get(id);
        if (!p) throw new Error(`Missing profile: ${id}`);
        return p as ReturnType<SwarmService['ports']['profiles']['get']>;
      },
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
    },
    workspaces,
    checkoutLeases,
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: PRIMARY_CHECKOUT_ID,
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_rg_${++grantSeq}`;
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
      grantsById.set(id, grant);
      host.config.grants.push(grant);
      return { id };
    },
    dispatchTurn: async () => undefined,
    event: (kind, payload) => {
      emitted.push({ kind, payload });
    },
  });

  t.after(async () => {
    await service.close();
    db.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  // Start Swarm with an authorized DSH slot
  const snap0 = (await service.ownerInvoke('swarm.start', {
    project_id: projectId,
    host_conversation_id: 'conv_owner_rpcs',
    title: 'Owner RPCs Swarm',
    goal: 'Test all 7 new owner RPCs',
    prompt: 'Coordinate feature implementation',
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
        display_label: 'DSH Reviewer',
      },
    ],
    idempotency_key: 'start_owner_rpcs_1',
  })) as SwarmSnapshot;

  await service.dispatchMemberTurn(snap0.swarm.id, SWARM_COORDINATOR_NAME);
  const coord = store.getMember(snap0.swarm.id, SWARM_COORDINATOR_NAME);
  const coordGrant = grantsById.get(coord.active_grant_id!)!;

  // Spawn 1 worktree worker (Claude) and 1 read_only DSH worker
  await service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_builder',
    name: 'builder',
    brief: 'Implement src/feature.ts in an isolated worktree',
    permission: 'workspace_full',
    workspace: 'worktree',
  });
  await service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_dsh_reviewer',
    name: 'reviewer',
    brief: 'Review changes with DeepSeek Reasoner',
    permission: 'read_only',
    workspace: 'inherit',
    authorized_slot_id: 'slot_dsh',
  });
  await service.invoke(coordGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_owner_rpcs',
    workstreams: [
      {
        id: 'ws_feature',
        title: 'Feature Module',
        owner: 'builder',
        status: 'in_progress',
      },
    ],
  });

  // Check snapshot.member_summaries
  const snap1 = (await service.ownerInvoke('swarm.snapshot', {
    swarm_id: snap0.swarm.id,
  })) as SwarmSnapshot;
  assert.ok(snap1.member_summaries.builder);
  assert.match(snap1.member_summaries.builder.brief_excerpt ?? '', /Implement src\/feature\.ts/);
  assert.equal(snap1.member_summaries.builder.active_workstream_id, 'ws_feature');
  assert.equal(snap1.member_summaries.builder.active_workstream_title, 'Feature Module');
  assert.ok(snap1.member_summaries.builder.last_activity_at.length > 0);

  // 1. swarm.board_read
  const board = (await service.ownerInvoke('swarm.board_read', {
    swarm_id: snap0.swarm.id,
    limit: 20,
  })) as SwarmReadBoardResult;
  assert.ok(board.messages.length >= 3);
  assert.equal(board.board_head_seq, snap1.swarm.board_head_seq);

  // 2. swarm.inspect_evidence
  const evidence = (await service.ownerInvoke('swarm.inspect_evidence', {
    swarm_id: snap0.swarm.id,
    member_name: 'builder',
  })) as InspectSwarmMemberEvidenceResult;
  assert.equal(evidence.member_name, 'builder');
  assert.equal(
    evidence.checkout_tree.checkout_id,
    store.getMember(snap0.swarm.id, 'builder').checkout_id,
  );

  // 3. swarm.member_cancel on a working member
  await service.dispatchMemberTurn(snap0.swarm.id, 'builder');
  const builderWorking = store.getMember(snap0.swarm.id, 'builder');
  assert.equal(builderWorking.member_state, 'working');
  const cancelRes = (await service.ownerInvoke('swarm.member_cancel', {
    swarm_id: snap0.swarm.id,
    target_name: 'builder',
    reason: 'Owner paused builder',
    idempotency_key: 'cancel_builder_1',
  })) as {
    target_name: string;
    cancelled_active_session: boolean;
    reason: string;
    snapshot: SwarmSnapshot;
  };
  assert.equal(cancelRes.target_name, 'builder');
  assert.equal(cancelRes.cancelled_active_session, true);
  assert.equal(cancelRes.reason, 'Owner paused builder');
  assert.equal(
    cancelRes.snapshot.members.find((m) => m.name === 'builder')?.member_state,
    'stopped',
  );
  assert.ok(cancelledSessions.includes(builderWorking.active_session_id!));
  assert.ok(emitted.some((e) => e.kind === 'swarm.member.turn_cancelled'));

  // 4. swarm.member_switch_model (non-DSH + DSH)
  const switchClaude = (await service.ownerInvoke('swarm.member_switch_model', {
    swarm_id: snap0.swarm.id,
    target_name: 'builder',
    model: 'claude-sonnet-4-6',
    reasoning_effort: 'medium',
    reason: 'Faster iteration',
    idempotency_key: 'switch_builder_1',
  })) as {
    target_name: string;
    model: string;
    reasoning_effort: string | null;
    context_continuity: string;
    snapshot: SwarmSnapshot;
  };
  assert.equal(switchClaude.model, 'claude-sonnet-4-6');
  assert.equal(switchClaude.reasoning_effort, 'medium');
  assert.equal(switchClaude.context_continuity, 'native_session_resumed');

  // Settle reviewer if its auto-scheduled initial wake already transitioned it to working
  const reviewerNow = store.getMember(snap0.swarm.id, 'reviewer');
  if (reviewerNow.member_state === 'working' && reviewerNow.active_session_id) {
    const deferredDsh = (await service.ownerInvoke('swarm.member_switch_model', {
      swarm_id: snap0.swarm.id,
      target_name: 'reviewer',
      model: 'deepseek-chat',
      reason: 'Defer DSH switch while working',
      idempotency_key: 'switch_reviewer_deferred',
    })) as {
      target_name: string;
      model: string | null;
      applied: string;
      context_continuity: string;
      pending_model_switch?: { model: string | null } | null;
      snapshot: SwarmSnapshot;
    };
    assert.equal(deferredDsh.applied, 'deferred');
    assert.equal(deferredDsh.context_continuity, 'deferred');
    assert.equal(deferredDsh.pending_model_switch?.model, 'deepseek-chat');
    assert.ok(emitted.some((e) => e.kind === 'swarm.member.model_switch_scheduled'));
    await service.settleTurn(
      snap0.swarm.id,
      'reviewer',
      reviewerNow.active_session_id,
      reviewerNow.active_grant_id!,
      SWARM_COORDINATOR_NAME,
      { outcome: 'succeeded', final_assistant_text: 'Review paused' },
    );
    const reviewerAfter = store.getMember(snap0.swarm.id, 'reviewer');
    assert.equal(reviewerAfter.model, 'deepseek-chat');
    assert.equal(reviewerAfter.member_epoch, 2);
    assert.equal(reviewerAfter.pending_model_switch, null);
    assert.ok(emitted.some((e) => e.kind === 'swarm.member.model_switched'));
  } else {
    const switchDsh = (await service.ownerInvoke('swarm.member_switch_model', {
      swarm_id: snap0.swarm.id,
      target_name: 'reviewer',
      model: 'deepseek-chat',
      reason: 'Switch DSH model via owner',
      idempotency_key: 'switch_reviewer_1',
    })) as {
      target_name: string;
      model: string;
      context_continuity: string;
      member_epoch?: number;
      snapshot: SwarmSnapshot;
    };
    assert.equal(switchDsh.context_continuity, 'handoff_reincarnated');
    assert.equal(switchDsh.member_epoch, 2);
    assert.ok(emitted.some((e) => e.kind === 'swarm.member.model_switched'));
  }

  // 5 & 6. swarm.land_plan and swarm.land_execute (real Git worktree -> primary)
  const builderMember = store.getMember(snap0.swarm.id, 'builder');
  const builderCheckout = host.checkouts.get(builderMember.checkout_id);
  await fs.writeFile(
    path.join(builderCheckout.code_root, 'src', 'feature.ts'),
    'export const feature = "ready";\n',
    'utf8',
  );
  await service.anchorVerifiedTree(snap0.swarm.id, { member_name: 'builder' });

  const planRes = (await service.ownerInvoke('swarm.land_plan', {
    swarm_id: snap0.swarm.id,
    member_names: ['builder'],
  })) as SwarmLandPlanResult;
  assert.equal(planRes.ready_to_land, true);
  assert.deepEqual(planRes.pairwise_conflicts, []);
  assert.deepEqual(planRes.sequential_conflict_files, []);

  const execRes = (await service.ownerInvoke('swarm.land_execute', {
    swarm_id: snap0.swarm.id,
    member_names: ['builder'],
    stage_only: false,
    allow_stale_verification: false,
    idempotency_key: 'owner_land_exec_1',
  })) as SwarmLandExecuteResult & { snapshot: SwarmSnapshot };
  assert.equal(execRes.stage, 'landed');
  assert.ok(execRes.snapshot.landings.some((l) => l.status === 'landed'));
  const landedContent = await fs.readFile(path.join(fixture.root, 'src', 'feature.ts'), 'utf8');
  assert.equal(landedContent, 'export const feature = "ready";\n');

  // 7. swarm.member_kill (Owner kills worker, replays idempotently, cannot kill coordinator)
  const killRes = (await service.ownerInvoke('swarm.member_kill', {
    swarm_id: snap0.swarm.id,
    target_name: 'builder',
    worktree_action: 'force_discard',
    idempotency_key: 'owner_kill_builder_1',
  })) as {
    replayed: boolean;
    target_name: string;
    orphaned_children: string[];
    worktree_cleanup: { removed: boolean; preserved: boolean; warning: string | null } | null;
    snapshot: SwarmSnapshot;
  };
  assert.equal(killRes.replayed, false);
  assert.equal(killRes.target_name, 'builder');
  assert.equal(killRes.worktree_cleanup?.removed, true);
  assert.equal(
    killRes.snapshot.members.find((m) => m.name === 'builder')?.member_state,
    'killed',
  );

  // Replay kill with identical idempotency_key -> replayed: true (no IDEMPOTENCY_CONFLICT)
  const killReplay = (await service.ownerInvoke('swarm.member_kill', {
    swarm_id: snap0.swarm.id,
    target_name: 'builder',
    worktree_action: 'force_discard',
    idempotency_key: 'owner_kill_builder_1',
  })) as { replayed: boolean; target_name: string };
  assert.equal(killReplay.replayed, true);
  assert.equal(killReplay.target_name, 'builder');

  // Owner cannot kill coordinator via swarm.member_kill
  await assert.rejects(
    () =>
      service.ownerInvoke('swarm.member_kill', {
        swarm_id: snap0.swarm.id,
        target_name: SWARM_COORDINATOR_NAME,
        idempotency_key: 'owner_kill_coord_1',
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
});

test('Live-runtime fixes: verifiedRuntimeBinding supports runtime.swarm, failed turn rolls back delivered_seq for swarm.resume retry, and cancelled turn ignores stale settleTurn', async (t) => {
  // 1. verifiedRuntimeBinding / liveRuntimeHash must accept runtime.swarm without throwing
  const swarmControls = {
    role: 'coordinator' as const,
    depth: 0 as const,
    unattended: false,
    worktree_jailed_writes: false,
  };
  const agyProfile = agentProfileSchema.parse({
    id: 'agent-1',
    name: 'Antigravity',
    provider: 'antigravity',
    node_id: 'local',
    executable: 'agy',
    executable_args: [],
    model: 'gemini-4-neon',
    reasoning_effort: 'high',
    web_search: 'disabled',
    environment_keys: [],
    native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
  });
  const agyRuntime = { ...runtimeSettings(agyProfile), swarm: swarmControls };
  const agyBinding = {
    provider: 'antigravity' as const,
    node_id: 'local',
    node_runtime_hash: 'sha256:' + 'a'.repeat(64),
    executable: 'agy',
    executable_args: [] as string[],
    model: 'gemini-4-neon',
    runtime: agyRuntime,
  };
  const agySnapshot = JSON.parse(
    JSON.stringify({
      profile_id: 'agent-1',
      provider: 'antigravity',
      node_id: 'local',
      node_runtime_hash: agyBinding.node_runtime_hash,
      executable: 'agy',
      executable_args: [],
      model: 'gemini-4-neon',
      runtime: agyRuntime,
      runtime_hash: hash(canonical(agyBinding)),
    }),
  ) as AgentRuntimeSnapshot;
  const agyLiveHash = antigravityLiveRuntimeHash(agySnapshot);
  assert.ok(
    agyLiveHash && agyLiveHash.startsWith('sha256:'),
    'antigravityLiveRuntimeHash must verify runtime.swarm cleanly after JSON persistence',
  );

  const claudeProfile = agentProfileSchema.parse({
    id: 'agent-2',
    name: 'Claude Code',
    provider: 'claude',
    node_id: 'us-server',
    executable: '/usr/bin/claude',
    executable_args: [],
    model: 'opus',
    reasoning_effort: 'medium',
    web_search: 'disabled',
    environment_keys: [],
  });
  const claudeRuntime = {
    ...runtimeSettings(claudeProfile),
    swarm: { ...swarmControls, role: 'worker' as const, depth: 1 as const, unattended: true },
  };
  const claudeBinding = {
    provider: 'claude' as const,
    node_id: 'us-server',
    node_runtime_hash: 'sha256:' + 'b'.repeat(64),
    executable: '/usr/bin/claude',
    executable_args: [] as string[],
    model: 'opus',
    runtime: claudeRuntime,
  };
  const claudeSnapshot = JSON.parse(
    JSON.stringify({
      profile_id: 'agent-2',
      provider: 'claude',
      node_id: 'us-server',
      node_runtime_hash: claudeBinding.node_runtime_hash,
      executable: '/usr/bin/claude',
      executable_args: [],
      model: 'opus',
      runtime: claudeRuntime,
      runtime_hash: hash(canonical(claudeBinding)),
    }),
  ) as AgentRuntimeSnapshot;
  assert.ok(claudeLiveRuntimeHash(claudeSnapshot)?.startsWith('sha256:'));

  // 2. Failed turn rolls back delivered_seq so swarm.resume cleanly retries, and cancelled turn fences stale settleTurn
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_retry_fix',
    prompt: 'Retry after failure test',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_retry_fix_1',
  })) as SwarmSnapshot;

  // Dispatch and fail the coordinator turn
  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const firstRun = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(firstRun.member_state, 'working');
  h.service.settleTurn(
    snap.swarm.id,
    SWARM_COORDINATOR_NAME,
    firstRun.active_session_id!,
    firstRun.active_grant_id!,
    null,
    {
      outcome: 'failed',
      error: { code: 'INVALID_RUNTIME_COMMAND', message: 'Stale bundle rejected runtime.swarm' },
    },
  );
  const failedCoord = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(failedCoord.member_state, 'failed');
  assert.equal(failedCoord.delivered_seq, 0, 'failed turn must roll back delivered_seq to acked_seq');

  // Owner retries via swarm.resume -> coordinator can immediately re-dispatch seq 1
  await h.service.ownerInvoke('swarm.resume', { swarm_id: snap.swarm.id });
  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const secondRun = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(secondRun.member_state, 'working');
  const staleSessionId = secondRun.active_session_id!;
  const staleGrantId = secondRun.active_grant_id!;

  // Owner cancels the turn -> stale settleTurn from the cancelled session must be ignored
  await h.service.ownerInvoke('swarm.member_cancel', {
    swarm_id: snap.swarm.id,
    target_name: SWARM_COORDINATOR_NAME,
    reason: 'Stop turn',
    idempotency_key: 'cancel_fence_1',
  });
  assert.equal(h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME).member_state, 'stopped');

  h.service.settleTurn(snap.swarm.id, SWARM_COORDINATOR_NAME, staleSessionId, staleGrantId, null, {
    outcome: 'succeeded',
    final_assistant_text: 'Late arrival after cancel',
  });
  assert.equal(
    h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME).member_state,
    'stopped',
    'stale settleTurn must not overwrite stopped state after cancel',
  );
});

test('MCP JSON Schemas are RE2-safe (no Perl lookarounds), cold turns include <swarm_protocol>, and Antigravity executor error text marks member failed', async (t) => {
  // 1. Every MCP tool JSON Schema must be free of RE2-incompatible lookarounds / backreferences
  for (const [name, schema] of Object.entries(agentToolSchemas)) {
    const js = toJsonSchemaCompat(schema, { strictUnions: true, pipeStrategy: 'input' });
    const serialized = JSON.stringify(js);
    for (const match of serialized.matchAll(/"pattern":"([^"]+)"/g)) {
      assert.equal(
        /\(\?[=!<]|\\[1-9]/.test(match[1]!),
        false,
        `MCP tool "${name}" emitted RE2-incompatible regex pattern: ${match[1]}`,
      );
    }
  }

  // 2. Cold coordinator turn includes <swarm_protocol> and agent executor error text marks member failed with rollback
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_agy_exec_err',
    prompt: 'Test protocol header and executor error guard',
    permission_ceiling: 'read_only',
    idempotency_key: 'start_agy_exec_err_1',
  })) as SwarmSnapshot;

  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const ctx = h.dispatched.at(-1)!;
  assert.match(ctx.prompt, /<swarm_protocol role="coordinator"/);
  assert.match(ctx.prompt, /swarm_spawn/);
  assert.match(ctx.prompt, /Task triage & execution balance/);
  assert.match(ctx.prompt, /lightweight native subagents/);
  assert.match(ctx.prompt, /omit `authorized_slot_id` to spawn same-provider helper workers/);
  assert.match(ctx.prompt, /<capacity enrolled_workers="0" max_concurrent_workers="6" soft_roster_limit="16" \/>/);
  assert.match(
    ctx.prompt,
    /<workspace checkout_id="primary" is_git="false" dirty="false" worktree_available="false" \/>/,
  );
  assert.doesNotMatch(
    ctx.prompt.slice(0, ctx.prompt.indexOf('</swarm_protocol>')),
    /\p{Script=Han}/u,
  );

  // Dirty Git workspace metadata is surfaced truthfully in <control><workspace .../></control>
  const gitHarness = createMockHarness({
    readWorkspaceSnapshot: async (_projectId, checkoutId) => ({
      checkout_id: checkoutId,
      is_git: true,
      branch: 'main',
      head_oid: '1234567890abcdef',
      tree_oid: 'sha256:' + 'a'.repeat(64),
      dirty_files: [{ path: 'packages/foo.ts', status: ' M' }],
    }),
  });
  t.after(async () => {
    await gitHarness.service.close();
    gitHarness.db.close();
  });
  const gitSnap = (await gitHarness.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_git_dirty_ctrl',
    prompt: 'Verify dirty git workspace control tag',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_git_dirty_ctrl_1',
  })) as SwarmSnapshot;
  await gitHarness.service.dispatchMemberTurn(gitSnap.swarm.id, SWARM_COORDINATOR_NAME);
  const gitCtx = gitHarness.dispatched.at(-1)!;
  assert.match(
    gitCtx.prompt,
    /<workspace checkout_id="primary" is_git="true" dirty="true" worktree_available="true" \/>/,
  );

  h.service.settleTurn(
    snap.swarm.id,
    SWARM_COORDINATOR_NAME,
    ctx.session_id,
    ctx.grant_id,
    null,
    {
      outcome: 'succeeded',
      final_assistant_text:
        '\n⚠ agent executor error: building toolbox: tool "mcp_crossnode_swarm_spawn" invalid schema',
    },
  );
  const afterErr = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  assert.equal(afterErr.member_state, 'failed');
  assert.equal(afterErr.delivered_seq, 0);
  assert.equal(afterErr.last_error?.code, 'AGENT_EXECUTOR_ERROR');
});

test('Swarm synthetic sconv_ IDs do not throw NOT_FOUND in durableIdleTimeoutMs and Swarm snapshots pass resume compatibility after JSON round-trip', async (t) => {
  // 1. Regression for remote Claude worker failing in starting_worker with NOT_FOUND: Conversation not found.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swarm-sidecar-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(fixture.config.state_dir, 'conn-service'),
    allowQuotaReads: false,
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const syntheticId = 'sconv_f4cea0c84a5a410f812f';
  assert.equal(backend.sessions.conversationRuntimes.isSidecarConversation?.(syntheticId), false);
  assert.equal(
    backend.sessions.conversationRuntimes.durableIdleTimeoutMs('node-remote-claude', syntheticId),
    20 * 60 * 1000,
  );

  // 2. Regression for coordinator / worker Turn 2 failing with AGENT_PROFILE_CHANGED (INVALID_RUNTIME_SNAPSHOT)
  const profile = agentProfileSchema.parse({
    id: 'agent-coord-1',
    name: 'Antigravity',
    provider: 'antigravity',
    node_id: 'local',
    executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    executable_args: [],
    model: 'gemini-4-neon',
    reasoning_effort: 'high',
    native_config: { kind: 'antigravity', app_data_dir: 'crossnode' },
  });
  const swarmRuntime = {
    ...runtimeSettings(profile),
    swarm: {
      role: 'coordinator' as const,
      depth: 0,
      unattended: false,
      worktree_jailed_writes: false,
    },
  };
  const binding = {
    provider: profile.provider,
    node_id: profile.node_id,
    node_runtime_hash: null,
    executable: profile.executable!,
    executable_args: profile.executable_args,
    model: profile.model ?? null,
    runtime: swarmRuntime,
  };
  const inMemorySnapshot = {
    profile_id: profile.id,
    profile_revision: 3,
    ...binding,
    runtime_hash: hash(canonical(binding)),
  } as unknown as AgentRuntimeSnapshot;
  inMemorySnapshot.resume_compatibility = buildResumeCompatibility(inMemorySnapshot);

  // Simulate SQLite persistence (JSON.stringify drops `max_turns: undefined` and `dsh: undefined`)
  const persistedSnapshot = JSON.parse(JSON.stringify(inMemorySnapshot)) as AgentRuntimeSnapshot;
  const cmp = compareRuntimeCompatibility(persistedSnapshot, inMemorySnapshot, {
    allowInferenceChange: true,
  });
  assert.deepEqual(cmp, { compatible: true, reason: 'COMPATIBLE', changed_fields: [] });
  assert.equal(
    buildResumeCompatibility(persistedSnapshot).binding_hash,
    inMemorySnapshot.resume_compatibility.binding_hash,
  );
});

test('swarm_cancel_turn consumes pending wakes, clears failed/rate-limited state, and prevents swarm.resume resurrection', async (t) => {
  const h = createMockHarness();
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_cancel_hardening',
    prompt: 'Implement feature and review',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_cancel_hardening',
  })) as SwarmSnapshot;

  await h.service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coord = h.store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(coord.active_grant_id!);

  // Spawn a reviewer worker (leaves it queued on brief seq 2)
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_claude_rev',
    name: 'claude-reviewer',
    brief: 'Review the UI changes.',
    permission: 'read_only',
    workspace: 'inherit',
  });

  // 1. Cancel while queued: consumes pending_wake_seq so dispatchMemberTurn & swarm.resume will NOT run it
  await h.service.invoke(coordGrant, 'swarm_cancel_turn', {
    idempotency_key: 'cancel_queued_rev',
    target_name: 'claude-reviewer',
    reason: 'User cancelled Claude review because quota is exhausted.',
  });
  const afterQueuedCancel = h.store.getMember(snap.swarm.id, 'claude-reviewer');
  assert.equal(afterQueuedCancel.member_state, 'stopped');
  assert.equal(afterQueuedCancel.delivered_seq, afterQueuedCancel.pending_wake_seq);
  assert.equal(afterQueuedCancel.acked_seq, afterQueuedCancel.pending_wake_seq);

  const dispatchesBefore = h.dispatched.filter((d) => d.member.name === 'claude-reviewer').length;
  await h.service.ownerInvoke('swarm.resume', { swarm_id: snap.swarm.id });
  await h.service.dispatchMemberTurn(snap.swarm.id, 'claude-reviewer');
  assert.equal(
    h.dispatched.filter((d) => d.member.name === 'claude-reviewer').length,
    dispatchesBefore,
    'cancelled queued worker must not be resurrected by swarm.resume or dispatchMemberTurn',
  );

  // 2. Wake reviewer again, let it fail with CLAUDE_RATE_LIMITED, then cancel/dismiss it
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'post_rev_2',
    kind: 'review_request',
    body: '@claude-reviewer please review epoch 3',
    mentions: ['claude-reviewer'],
  });
  await h.service.dispatchMemberTurn(snap.swarm.id, 'claude-reviewer');
  const revWorking = h.store.getMember(snap.swarm.id, 'claude-reviewer');
  assert.equal(revWorking.member_state, 'working');

  await h.service.settleTurn(
    snap.swarm.id,
    'claude-reviewer',
    revWorking.active_session_id!,
    revWorking.active_grant_id!,
    SWARM_COORDINATOR_NAME,
    {
      outcome: 'failed',
      error: {
        code: 'CLAUDE_RATE_LIMITED',
        message: 'Claude 模型服务达到用量或速率上限，请等待恢复或选择其他可用模型；原会话上下文仍保留。',
      },
    },
  );
  const revFailed = h.store.getMember(snap.swarm.id, 'claude-reviewer');
  assert.equal(revFailed.member_state, 'failed');
  assert.equal(revFailed.last_error?.code, 'CLAUDE_RATE_LIMITED');
  assert.ok(revFailed.pending_wake_seq > revFailed.delivered_seq);

  // Cancel / dismiss the failed member: transitions failed -> stopped, clears last_error & consumes pending wake
  await h.service.invoke(coordGrant, 'swarm_cancel_turn', {
    idempotency_key: 'cancel_failed_rev',
    target_name: 'claude-reviewer',
    reason: 'Skip Claude review due to CLAUDE_RATE_LIMITED.',
  });
  const revDismissed = h.store.getMember(snap.swarm.id, 'claude-reviewer');
  assert.equal(revDismissed.member_state, 'stopped');
  assert.equal(revDismissed.last_error, null);
  assert.equal(revDismissed.delivered_seq, revDismissed.pending_wake_seq);
  assert.equal(revDismissed.acked_seq, revDismissed.pending_wake_seq);

  const dispatchesAfterFail = h.dispatched.filter((d) => d.member.name === 'claude-reviewer').length;
  await h.service.ownerInvoke('swarm.resume', { swarm_id: snap.swarm.id });
  await h.service.dispatchMemberTurn(snap.swarm.id, 'claude-reviewer');
  assert.equal(
    h.dispatched.filter((d) => d.member.name === 'claude-reviewer').length,
    dispatchesAfterFail,
    'dismissed failed worker must not re-run on swarm.resume',
  );
});

test('dispatchMemberTurn aborts before launching runtime if member is cancelled while awaiting issueGrant', async (t) => {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const revokedGrants: string[] = [];
  const dispatched: SwarmTurnDispatchContext[] = [];
  let releaseWorkerGrant: (() => void) | null = null;
  let workerGrantEntered: (() => void) | null = null;
  const workerGrantStarted = new Promise<void>((resolve) => {
    workerGrantEntered = resolve;
  });
  let grantSeq = 0;
  const grants: Grant[] = [];
  const mockHost = {
    closed: false,
    config: {
      workspace: { id: 'proj_1' },
      state_dir: path.join(os.tmpdir(), 'crossnode-swarm-race-state'),
      grants,
    },
    store: {
      revoke: (id: string) => revokedGrants.push(id),
      localGet: () => {
        throw new Error('NOT_FOUND');
      },
      reconciliation: () => null,
      event: () => {},
      db: new DatabaseSync(':memory:'),
    },
    commands: { running: new Map() },
  } as unknown as Host;

  const service = new SwarmService(db, store, {
    host: () => mockHost,
    profiles: {
      get: () =>
        ({
          id: 'prof_claude',
          provider: 'claude' as const,
          node_id: 'local',
          model: 'claude-opus-4-6',
          reasoning_effort: 'high',
          revision: 1,
        }) as ReturnType<SwarmService['ports']['profiles']['get']>,
    },
    sessions: {
      create: () => {
        throw new Error('Unexpected sessions.create');
      },
      cancel: (sid: string) => ({ id: sid, status: 'cancelled' }) as never,
      get: () => ({ id: 's' }) as never,
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_claude',
      checkout_id: PRIMARY_CHECKOUT_ID,
      model: 'claude-opus-4-6',
      reasoning_effort: 'high',
    }),
    issueGrant: async (input) => {
      const id = `grant_race_${++grantSeq}`;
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
      if (input.swarm?.member_name === 'claude-reviewer') {
        workerGrantEntered?.();
        await new Promise<void>((resolve) => {
          releaseWorkerGrant = resolve;
        });
      }
      return { id };
    },
    dispatchTurn: async (ctx) => {
      dispatched.push(ctx);
      return undefined;
    },
  });
  t.after(async () => {
    await service.close();
    db.close();
  });

  const snap = (await service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_race_cancel',
    prompt: 'Start race test',
    permission_ceiling: 'workspace_full',
    idempotency_key: 'start_race_1',
  })) as SwarmSnapshot;
  await service.dispatchMemberTurn(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coord = store.getMember(snap.swarm.id, SWARM_COORDINATOR_NAME);
  const coordGrant = grants.find((g) => g.id === coord.active_grant_id)!;

  await service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_race_rev',
    name: 'claude-reviewer',
    brief: 'Audit UI',
    permission: 'read_only',
    workspace: 'inherit',
  });

  // Begin dispatching claude-reviewer; pause inside issueGrant
  const dispatchPromise = service.dispatchMemberTurn(snap.swarm.id, 'claude-reviewer');
  await workerGrantStarted;

  // Cancel claude-reviewer while issueGrant is still in flight
  await service.invoke(coordGrant, 'swarm_cancel_turn', {
    idempotency_key: 'cancel_mid_grant',
    target_name: 'claude-reviewer',
    reason: 'Cancelled before worker launch',
  });

  releaseWorkerGrant!();
  await dispatchPromise;

  assert.equal(
    dispatched.filter((d) => d.member.name === 'claude-reviewer').length,
    0,
    'worker cancelled during async issueGrant must not launch a turn',
  );
  assert.ok(revokedGrants.includes('grant_race_2'), 'unused grant must be revoked cleanly');
  assert.equal(store.getMember(snap.swarm.id, 'claude-reviewer').member_state, 'stopped');
});

test('queued main-chat interjection routes through open Swarm instead of solo Conversations.send', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swarm-interject-route-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(fixture.config.state_dir, 'conn-service'),
    allowQuotaReads: false,
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Wire spies on swarmService so we verify exact routing without spawning external agent binaries
  const swarmSendCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const origFindOpen = backend.swarmService.findOpenSwarmForConversation.bind(backend.swarmService);
  const origOwnerInvoke = backend.swarmService.ownerInvoke.bind(backend.swarmService);
  backend.swarmService.findOpenSwarmForConversation = (convId: string) =>
    convId === 'conv_open_swarm_ij' ? ({ id: 'swarm_live_ij' } as never) : origFindOpen(convId);
  backend.swarmService.ownerInvoke = (async (method: string, params: Record<string, unknown>) => {
    if (method === 'swarm.send') {
      swarmSendCalls.push({ method, params });
      return {} as never;
    }
    return origOwnerInvoke(method as never, params as never);
  }) as typeof backend.swarmService.ownerInvoke;

  const profile = backend.agentProfiles.create({
    id: 'agent-ij-test',
    name: 'Claude Test',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [],
    model: 'claude-opus-4-6',
    reasoning_effort: 'high',
  });
  const conv = backend.conversations.create({
    id: 'conv_open_swarm_ij',
    project_id: fixture.config.workspace.id,
    agent_profile_id: profile.id,
    expected_profile_revision: profile.revision,
    runtime_options: { model: 'claude-opus-4-6', reasoning_effort: 'high' },
  });

  // Also test the full ConversationInterjections.drain() path via submit + reconcile
  const origConvSend = backend.conversations.send.bind(backend.conversations);
  let soloSendCalls = 0;
  backend.conversations.send = (async (...args: Parameters<typeof origConvSend>) => {
    soloSendCalls += 1;
    return origConvSend(...args);
  }) as typeof backend.conversations.send;

  const submitted = backend.conversations.interjections.submit({
    conversation_id: conv.id,
    id: 'ij_swarm_1',
    expected_revision: conv.revision,
    idempotency_key: 'ij_key_swarm_1',
    text: '不要让claude审核了，它没额度了',
    mode: 'queue',
  });
  assert.equal(submitted.status, 'queued');
  await backend.conversations.interjections.reconcile();

  assert.equal(soloSendCalls, 0, 'queued interjection on an open Swarm must NOT call solo Conversations.send');
  assert.equal(swarmSendCalls.length, 1);
  assert.equal(swarmSendCalls[0]!.params.swarm_id, 'swarm_live_ij');
  assert.equal(swarmSendCalls[0]!.params.text, '不要让claude审核了，它没额度了');
  assert.equal(swarmSendCalls[0]!.params.from_main_chat, true);
  assert.match(String(swarmSendCalls[0]!.params.preferred_session_id), /^input-turn-/);
  assert.equal(swarmSendCalls[0]!.params.await_dispatch, true);
  assert.equal(swarmSendCalls[0]!.params.idempotency_key, 'main_interject_ij_swarm_1');

  const drainedRecord = backend.conversations.interjections.get({
    conversation_id: 'conv_open_swarm_ij',
    id: 'ij_swarm_1',
  });
  assert.equal(drainedRecord.status, 'accepted');
  assert.equal(drainedRecord.delivered_session_id, null, 'board acceptance alone is not a turn');

  // Non-swarm conversation falls back to normal Conversations.send (returns false)
  const routedOther = await backend.conversations.routeInterjectionSend?.(
    {
      conversation_id: 'conv_no_swarm',
      id: 'input-turn-other',
      text: 'plain chat',
      attachments: [],
    },
    'ij-queue-2',
  );
  assert.equal(routedOther, false);
});

// Reproduce the cleanup → board acceptance → delayed Swarm settlement ordering.
for (const scenario of ['resume', 'owner stop', 'stop during grant', 'merge', 'two inputs', 'paused', 'pause after settlement', 'late send'] as const) {
  test(`Swarm interjection between cleanup and cancellation settlement: ${scenario}`, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swarm-ij-settle-'));
    const fixture = await createFixture(path.join(dir, 'fixture'));
    const host = await Host.open(fixture.config);
    const backend = new Backend(host, {
      connectionServiceDirectory: path.join(fixture.config.state_dir, 'conn-service'),
      allowQuotaReads: false,
    });
    t.after(async () => {
      await backend.close();
      await host.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const profile = backend.agentProfiles.create({
      id: 'agent-ij-settle', name: 'Test', provider: 'claude', node_id: 'local',
      executable: process.execPath, executable_args: [], model: 'claude-opus-4-6', reasoning_effort: 'high',
    });
    const chat = backend.conversations;
    const conv = chat.create({
      id: 'conv_settle', project_id: fixture.config.workspace.id, agent_profile_id: profile.id,
      expected_profile_revision: profile.revision, runtime_options: { model: profile.model },
    });
    const service = backend.swarmService;
    const launched: SwarmTurnDispatchContext[] = [];
    service.ports.issueGrant = async ({ session_id }) => ({ id: 'grant_' + session_id });
    let onFollowup!: () => void;
    const followup = new Promise<void>(resolve => { onFollowup = resolve; });
    service.ports.dispatchTurn = async ctx => {
      launched.push(ctx);
      if (launched.length === 2) onFollowup();
    };
    const { swarm } = await service.ownerInvoke('swarm.start', {
      project_id: conv.project_id, host_conversation_id: conv.id, prompt: 'Original task',
      permission_ceiling: 'read_only', idempotency_key: 'start_settle',
    }) as SwarmSnapshot;
    await service.dispatchMemberTurn(swarm.id, SWARM_COORDINATOR_NAME);
    const old = launched[0]!;
    assert.ok(old);
    const text = 'Please continue';
    const input = { conversation_id: conv.id, id: 'ij_settle', expected_revision: chat.get(conv.id).revision,
      idempotency_key: 'key_settle', text, mode: 'queue', interrupt_if_unsteerable: true };
    assert.equal(chat.interjections.submit(input).target_session_id, old.session_id);
    // Cleanup finishes between submission and drain, while the Swarm watcher is still settling.
    backend.db.prepare("UPDATE conversation_turns SET status='cancelled' WHERE id=?").run(old.session_id);
    await chat.interjections.reconcile();
    const receipt = () => chat.interjections.get({ conversation_id: conv.id, id: input.id });
    assert.equal(receipt().status, 'accepted');
    assert.equal(launched.length, 1);
    const before = receipt().delivered_session_id;
    const send = { swarm_id: swarm.id, text, from_main_chat: true, await_dispatch: true,
      preferred_session_id: 'session_followup', idempotency_key: 'main_send_followup' };
    if (scenario === 'owner stop') chat.cancel(conv.id);
    if (scenario === 'paused') await service.ownerInvoke('swarm.pause', { swarm_id: swarm.id });
    if (scenario === 'two inputs') {
      chat.interjections.submit({ ...input, id: 'ij_other', idempotency_key: 'key_other' });
      await chat.interjections.reconcile();
    }
    if (scenario === 'stop during grant' || scenario === 'late send') {
      const issue = service.ports.issueGrant;
      service.ports.issueGrant = async request => {
        service.ports.issueGrant = issue;
        if (scenario === 'late send') await service.ownerInvoke('swarm.send', send);
        else chat.cancel(conv.id);
        return issue(request);
      };
    }
    if (scenario === 'merge') {
      await service.ownerInvoke('swarm.send', send);
      await service.ownerInvoke('swarm.send', send);
    }
    await service.settleTurn(swarm.id, SWARM_COORDINATOR_NAME, old.session_id, old.grant_id, null, { outcome: 'cancelled' });
    const coord = backend.swarmStore.getMember(swarm.id, SWARM_COORDINATOR_NAME);
    if (scenario === 'owner stop' || scenario === 'stop during grant') {
      if (scenario === 'stop during grant') {
        assert.equal(coord.member_state, 'queued');
        await service.dispatchMemberTurn(swarm.id, SWARM_COORDINATOR_NAME);
      }
      assert.equal(backend.swarmStore.getMember(swarm.id, SWARM_COORDINATOR_NAME).member_state, 'stopped');
      assert.equal(receipt().delivered_session_id, null);
      assert.equal(launched.length, 1);
      service.router.routePost(swarm.id, null, {
        idempotency_key: 'late_worker_report', kind: 'system_fallback', body: 'Worker finished',
        mentions: [SWARM_COORDINATOR_NAME], priority: 'normal', artifact_ids: [], evidence_op_ids: [],
      });
      await service.dispatchMemberTurn(swarm.id, SWARM_COORDINATOR_NAME);
      assert.equal(launched.length, 1, 'a worker report cannot restart the stopped continuation');
      assert.equal(receipt().delivered_session_id, null);
      await service.ownerInvoke('swarm.send', { ...send, text: 'Resume explicitly' });
      assert.equal(launched.length, 2, 'a fresh owner send is still allowed');
      assert.ok(launched[1]!.prompt.includes('Resume explicitly'));
    } else {
      if (scenario === 'paused' || scenario === 'pause after settlement') {
        if (scenario === 'pause after settlement') {
          assert.equal(coord.member_state, 'queued');
          await service.ownerInvoke('swarm.pause', { swarm_id: swarm.id });
        } else assert.equal(coord.member_state, 'stopped');
        await service.dispatchMemberTurn(swarm.id, SWARM_COORDINATOR_NAME);
        assert.equal(launched.length, 1);
        await service.ownerInvoke('swarm.resume', { swarm_id: swarm.id });
      } else assert.equal(coord.member_state, 'queued');
      await followup;
      assert.equal(launched.length, 2);
      const next = launched[1]!;
      if (scenario === 'merge' || scenario === 'late send') assert.equal(next.session_id, 'session_followup');
      if (scenario === 'two inputs') {
        assert.equal(chat.interjections.get({ conversation_id: conv.id, id: 'ij_other' }).delivered_session_id, next.session_id);
      }
      assert.equal(receipt().delivered_session_id, next.session_id);
      const merged = ['merge', 'two inputs', 'late send'].includes(scenario);
      assert.equal(chat.getTurn(next.session_id).text, merged ? `${text}\n\n${text}` : text);
      assert.ok(next.prompt.includes(text));
    }
    assert.equal(before, null);
  });
}
