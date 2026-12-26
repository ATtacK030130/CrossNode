import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import { filterAgentToolNames, type ToolScope } from '../packages/contracts/src/tool-scope.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { codexDeveloperInstructions } from '../packages/agent-host/src/codex.ts';
import {
  clampSwarmNativeControls,
  isNativeSwarmOrchestrationTool,
  type SwarmRuntimeControls,
} from '../packages/agent-host/src/swarm-controls.ts';
import { defaultNativeControls, nativeBridgePermission, resolveNativeControls } from '../packages/agent-host/src/native-controls.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { hash, tokenHash } from '../packages/p0-host/src/hash.ts';
import { sandboxModeForGrant } from '../packages/p0-host/src/sandbox.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmBoardRouter,
  SwarmStore,
  deriveSwarmMemberAccessScope,
  isSwarmWorkerWorkspaceJailed,
  type SwarmHostPermissionMode,
  type SwarmMemberRecord,
} from '../packages/swarm/src/index.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { SwarmService, type SwarmServicePorts } from '../packages/coordinator/src/swarm-service.ts';
import { dispatchManagementProcedure } from '../packages/coordinator/src/backend-dispatch.ts';
import type { Grant, ToolName } from '../packages/contracts/src/index.ts';

function baseToolScope(overrides: Partial<ToolScope> = {}): ToolScope {
  return {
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
    has_artifacts: true,
    memory_enabled: true,
    ...overrides,
  };
}

function createSwarmHarness(options?: {
  hostPermissionMode?: SwarmHostPermissionMode | null;
  provider?: 'claude' | 'codex' | 'antigravity' | 'dsh';
  onIssueGrant?: (input: { session_id: string; permission_mode: string }) => Promise<void> | void;
  onRevokeGrant?: (id: string, reason: string) => Promise<void> | void;
}) {
  const db = new DatabaseSync(':memory:');
  const store = new SwarmStore(db);
  const grants = new Map<string, Grant>();
  const syncRevokedGrants = new Set<string>();
  const revokedGrants: Array<{ id: string; reason: string }> = [];
  const cancelledSessions: string[] = [];
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const dispatched: Array<{
    member: SwarmMemberRecord;
    session_id: string;
    grant_id: string;
    prompt: string;
    swarm_controls: SwarmRuntimeControls;
  }> = [];
  let currentHostMode: SwarmHostPermissionMode | null =
    options?.hostPermissionMode !== undefined ? options.hostPermissionMode : 'full_access';
  let grantSeq = 0;

  const mockHost = {
    closed: false,
    config: { workspace: { root: 'D:/fake-project' } },
    store: {
      revoke: (id: string, reason: string) => {
        syncRevokedGrants.add(id);
        revokedGrants.push({ id, reason });
      },
      revoked: (id: string) => syncRevokedGrants.has(id),
    },
    revokeGrant: async (id: string, reason: string) => {
      syncRevokedGrants.add(id);
      if (options?.onRevokeGrant) await options.onRevokeGrant(id, reason);
      revokedGrants.push({ id, reason });
    },
  };

  const provider = options?.provider ?? 'claude';
  const ports: SwarmServicePorts = {
    host: () => mockHost as never,
    profiles: {
      get: (profileId: string) =>
        ({
          id: profileId,
          provider,
          node_id: 'local',
          model: provider === 'claude' ? 'claude-opus-4-6' : 'gpt-5.4',
          reasoning_effort: 'high',
          revision: 1,
        }) as never,
      list: () => [],
    } as never,
    sessions: {
      cancel: (sessionId: string) => {
        cancelledSessions.push(sessionId);
      },
    } as never,
    issueGrant: async (input) => {
      if (options?.onIssueGrant) {
        await options.onIssueGrant({
          session_id: input.session_id,
          permission_mode: input.permission_mode,
        });
      }
      const id = `grant_${++grantSeq}`;
      grants.set(id, {
        id,
        token_hash: '0'.repeat(64),
        session_id: input.session_id,
        workspace_id: input.project_id,
        permission_mode: input.permission_mode,
        modes: input.modes,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        command_profiles: input.command_profiles,
        browser_ids: input.browser_ids,
        visual_origins: input.visual_origins,
        artifact_ids: input.artifact_ids,
        approval_tools: input.approval_tools,
        workspace_jailed: input.workspace_jailed,
        ...(input.allow_external_read !== undefined
          ? { allow_external_read: input.allow_external_read }
          : {}),
        swarm: input.swarm,
        ...(input.native_permissions ? { native_permissions: input.native_permissions } : {}),
      });
      return { id };
    },
    resolveHostConversation: () => ({
      agent_profile_id: 'prof_main',
      checkout_id: PRIMARY_CHECKOUT_ID,
      permission_mode: currentHostMode,
    }),
    dispatchTurn: async (ctx) => {
      dispatched.push({
        member: ctx.member,
        session_id: ctx.session_id,
        grant_id: ctx.grant_id,
        prompt: ctx.prompt,
        swarm_controls: ctx.swarm_controls,
      });
    },
    event: (kind, payload) => {
      events.push({ kind, payload });
    },
  };

  const service = new SwarmService(db, store, ports);
  return {
    db,
    store,
    service,
    mockHost,
    grants,
    syncRevokedGrants,
    revokedGrants,
    cancelledSessions,
    events,
    dispatched,
    getGrant: (id: string) => grants.get(id)!,
    setHostMode: (mode: SwarmHostPermissionMode | null) => {
      currentHostMode = mode;
    },
  };
}

test('A1 & B4: filterAgentToolNames hides browser_* and skill mutation tools from workers while preserving coordinator and read tools', () => {
  const coordTools = filterAgentToolNames(baseToolScope({ swarm_role: 'coordinator', swarm_depth: 0 }));
  const workerFullTools = filterAgentToolNames(baseToolScope({ swarm_role: 'worker', swarm_depth: 1 }));
  const workerReadOnlyTools = filterAgentToolNames(
    baseToolScope({
      swarm_role: 'worker',
      swarm_depth: 1,
      permission_mode: 'read_only',
      modes: ['read'],
      command_execution_available: false,
    }),
  );

  for (const browserTool of [
    'browser_tabs',
    'browser_snapshot',
    'browser_screenshot',
    'browser_release',
    'browser_open',
    'browser_navigate',
    'browser_action',
    'browser_batch',
    'browser_eval',
    'browser_emulate',
  ] as ToolName[]) {
    assert.ok(coordTools.includes(browserTool), `coordinator keeps ${browserTool}`);
    assert.ok(!workerFullTools.includes(browserTool), `full worker hides ${browserTool}`);
    assert.ok(!workerReadOnlyTools.includes(browserTool), `read_only worker hides ${browserTool}`);
  }

  for (const skillMut of ['skills_install', 'skills_install_cancel'] as ToolName[]) {
    assert.ok(coordTools.includes(skillMut), `coordinator keeps ${skillMut}`);
    assert.ok(!workerFullTools.includes(skillMut), `full worker hides ${skillMut}`);
    assert.ok(!workerReadOnlyTools.includes(skillMut), `read_only worker hides ${skillMut}`);
  }

  // Read-only skill/extension discovery remains available to workers.
  for (const allowed of ['extensions_list', 'skills_read', 'skills_install_status'] as ToolName[]) {
    assert.ok(workerFullTools.includes(allowed), `worker keeps ${allowed}`);
    assert.ok(workerReadOnlyTools.includes(allowed), `read_only worker keeps ${allowed}`);
  }
});

test('A4: isNativeSwarmOrchestrationTool allows bare filesystem paths while blocking real orchestration identifiers', () => {
  const allowCases = [
    '/tmp/worktree/file.ts',
    './worktree/a.ts',
    '../schedule/b.ts',
    '~/workflow/notes.md',
    'C:\\repo\\worktree\\file.ts',
    'docs/worktree/file.ts',
    'Read /docs/workflow.md',
    'Read schedule.txt',
    'Read /tmp/worktree/file.ts',
  ];
  for (const sample of allowCases) {
    assert.equal(isNativeSwarmOrchestrationTool(sample), false, `must allow path-like title: ${sample}`);
  }

  const blockCases = [
    'workflow.run',
    'cron.create daily',
    'native/workflow/run',
    'EnterWorktree example',
    'schedule_wakeup',
    'swarm',
    'team_create',
  ];
  for (const sample of blockCases) {
    assert.equal(isNativeSwarmOrchestrationTool(sample), true, `must block orchestration tool: ${sample}`);
  }
});

test('B2 & D2: clampSwarmNativeControls locks non-full_access workers to MCP-only native modes and unifies Claude read_only', () => {
  const nonFullWorker: SwarmRuntimeControls = {
    role: 'worker',
    depth: 1,
    unattended: true,
    worktree_jailed_writes: false,
    mcp_only_native_tools: true,
  };
  const providers = ['claude', 'codex', 'dsh', 'minimax', 'zcode', 'grok', 'pi', 'antigravity'] as const;
  for (const provider of providers) {
    const autoDefaults = defaultNativeControls(provider, 'auto');
    const clamped = clampSwarmNativeControls(provider, autoDefaults, nonFullWorker, 'workspace_full');
    if (provider === 'claude') {
      assert.equal(clamped, undefined, 'Claude non-full_access worker runs --restricted (undefined native_controls)');
      const spec = claudeLaunchSpec({
        mcpConfig: path.resolve('mock-mcp.json'),
        nativeControls: clamped,
        swarm: nonFullWorker,
      });
      assert.ok(spec.args.includes('--restricted'));
      assert.ok(!spec.args.includes('bypassPermissions'));
    } else if (provider === 'antigravity') {
      // Antigravity relies on its fixed PreToolUse allowlist hook (not widened by native_controls).
      assert.equal(clamped, autoDefaults);
    } else {
      assert.ok(clamped);
      const resolved = resolveNativeControls(provider, clamped);
      assert.equal(
        nativeBridgePermission(resolved),
        'read_only',
        `${provider} non-full_access worker must clamp native tools to read_only`,
      );
    }
  }
  assert.equal(
    clampSwarmNativeControls(
      'claude',
      { provider: 'claude', permission_mode: 'bypassPermissions' },
      { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
      'read_only',
    ),
    undefined,
  );
  // A2: Windows ask/auto unjailed write worker uses host_contained, Linux keeps workspace_sandbox.
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'linux'), 'workspace_sandbox');
});

test('B1 & A3 & C2: host permission narrowing clamps next turn & revokes active worker grants; upgrades never interrupt; allow_external_read enforces host mode', async (t) => {
  const h = createSwarmHarness({ hostPermissionMode: 'full_access' });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    prompt: 'Test permission boundaries',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_b1_c2',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);
  assert.equal(coordGrant.permission_mode, 'full_access');

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_writer',
    name: 'writer',
    brief: 'Write worker',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_ext_scout',
    name: 'ext-scout',
    brief: 'Read-only external scout',
    permission: 'read_only',
    allow_external_read: true,
    workspace: 'inherit',
  });

  // Dispatch both workers so they have active grants/sessions.
  await h.service.dispatchMemberTurn(swarmId, 'writer');
  await h.service.dispatchMemberTurn(swarmId, 'ext-scout');
  const writerGrant1 = h.getGrant(h.dispatched.find((d) => d.member.name === 'writer')!.grant_id);
  const scoutGrant1 = h.getGrant(h.dispatched.find((d) => d.member.name === 'ext-scout')!.grant_id);
  assert.equal(writerGrant1.permission_mode, 'full_access');
  assert.equal(scoutGrant1.permission_mode, 'read_only');
  assert.equal(scoutGrant1.allow_external_read, true);
  assert.equal(scoutGrant1.workspace_jailed, true);

  // Mark both working with active grants to simulate live turns during permission narrowing.
  h.store.updateMemberState(swarmId, 'writer', {
    member_state: 'working',
    active_session_id: 'sess_writer_live',
    active_grant_id: writerGrant1.id,
  });
  h.store.updateMemberState(swarmId, 'ext-scout', {
    member_state: 'working',
    active_session_id: 'sess_scout_live',
    active_grant_id: scoutGrant1.id,
  });

  // Narrow full_access -> auto: revokes active coordinator + writer grants, leaves read_only ext-scout untouched!
  const closedExtSessions: string[] = [];
  const narrowToAuto = await h.service.enforceHostPermissionNarrowing(
    'conv_main',
    { permission_mode: 'full_access' },
    { permission_mode: 'auto' },
    (sid) => {
      closedExtSessions.push(sid);
    },
  );
  assert.deepEqual(narrowToAuto.revoked_members, ['coordinator', 'writer']);
  assert.ok(narrowToAuto.revoked_grants.includes(writerGrant1.id));
  assert.ok(closedExtSessions.includes('sess_writer_live'));
  assert.ok(h.cancelledSessions.includes('sess_writer_live'));
  assert.equal(h.store.getMember(swarmId, 'ext-scout').member_state, 'working');

  // Upgrade auto -> full_access must NOT revoke anything.
  const upgradeNoop = await h.service.enforceHostPermissionNarrowing(
    'conv_main',
    { permission_mode: 'auto' },
    { permission_mode: 'full_access' },
  );
  assert.deepEqual(upgradeNoop.revoked_members, []);

  // Narrow auto -> read_only: revokes ext-scout active grant + historical grants of affected workspace_full members.
  const narrowToRo = await h.service.enforceHostPermissionNarrowing(
    'conv_main',
    { permission_mode: 'auto' },
    { permission_mode: 'read_only' },
  );
  assert.deepEqual(narrowToRo.revoked_members, ['ext-scout']);
  assert.ok(narrowToRo.revoked_grants.includes(scoutGrant1.id));
  assert.ok(narrowToRo.revoked_grants.includes(writerGrant1.id));
  assert.deepEqual(narrowToRo.failed_revocations, []);

  // Next turn under host = read_only narrows BOTH existing writer AND ext-scout!
  h.setHostMode('read_only');
  h.service.syncHostConversationPermission('conv_main', { permission_mode: 'read_only' });
  const dispatchedBeforeRo = h.dispatched.length;
  h.store.updateMemberState(swarmId, 'writer', { pending_wake_seq: 99 });
  h.store.updateMemberState(swarmId, 'ext-scout', { pending_wake_seq: 99 });
  await h.service.dispatchMemberTurn(swarmId, 'writer');
  await h.service.dispatchMemberTurn(swarmId, 'ext-scout');
  assert.equal(h.dispatched.length, dispatchedBeforeRo + 2, 'both narrowed members must dispatch a new turn');
  const writerGrantRo = h.getGrant(h.dispatched.filter((d) => d.member.name === 'writer').at(-1)!.grant_id);
  const scoutGrantRo = h.getGrant(h.dispatched.filter((d) => d.member.name === 'ext-scout').at(-1)!.grant_id);
  assert.equal(writerGrantRo.permission_mode, 'read_only');
  assert.deepEqual(writerGrantRo.modes, ['read']);
  assert.equal(writerGrantRo.workspace_jailed, true);
  assert.equal(scoutGrantRo.allow_external_read, undefined);

  // Under host = read_only, spawning with allow_external_read: true is rejected.
  await assert.rejects(
    () =>
      h.service.invoke(coordGrant, 'swarm_spawn', {
        idempotency_key: 'sp_ext_denied',
        name: 'ext-denied',
        brief: 'Denied under read_only host',
        permission: 'read_only',
        allow_external_read: true,
        workspace: 'inherit',
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
});

test('B1 extension cleanup: conversations.update includes swarm_member_sessions in closeIdleExcluded', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE conversation_turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, grant_id TEXT);
    CREATE TABLE swarms (id TEXT PRIMARY KEY, host_conversation_id TEXT NOT NULL);
    CREATE TABLE swarm_member_sessions (swarm_id TEXT NOT NULL, session_id TEXT NOT NULL);
    INSERT INTO conversation_turns VALUES ('turn_main', 'conv_1', NULL);
    INSERT INTO swarms VALUES ('sw_1', 'conv_1');
    INSERT INTO swarm_member_sessions VALUES ('sw_1', 'sws_worker_1');
  `);
  const closedLists: string[][] = [];
  const prevConv = {
    id: 'conv_1',
    project_id: 'proj_1',
    active_session_id: null,
    archived: false,
    deleted: false,
    forked: false,
    native_fork_pending: false,
    runtime_options: {},
    settings: {
      authorization: { permission_mode: 'full_access', modes: ['read', 'edit', 'execute'] },
      disabled_extension_ids: [],
    },
  };
  const nextConv = {
    ...prevConv,
    settings: { ...prevConv.settings, disabled_extension_ids: ['ext_blocked'] },
  };
  const backend = {
    db,
    assertConversationInput() {},
    conversationPermissionChanges: new Set(),
    conversationForksInFlight: new Set(),
    conversationGoals: { pauseForUser() {} },
    conversations: {
      get: () => prevConv,
      update: () => nextConv,
      assertNoActiveTurnForUpdate() {},
    },
    extensions: {
      closeIdleExcluded: async (ids: string[]) => {
        closedLists.push(ids);
      },
    },
    swarmService: {},
    sessions: { conversationRuntimes: { sparesInferenceChange: () => true } },
    prepareFreshClaudeConversation: async () => {},
  };
  await dispatchManagementProcedure(backend as never, 'conversations.update', {
    conversation_id: 'conv_1',
    settings: {
      authorization: prevConv.settings.authorization,
      disabled_extension_ids: ['ext_blocked'],
    },
  });
  assert.equal(closedLists.length, 1);
  assert.ok(closedLists[0]!.includes('turn_main'));
  assert.ok(closedLists[0]!.includes('sws_worker_1'));
  db.close();
});

test('B3: worker brief posts obey peer auto-routing budget and never overwrite authoritative brief_excerpt', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new SwarmStore(db);
  const router = new SwarmBoardRouter(store);

  store.createSwarm({
    swarm_id: 'sw_b3',
    project_id: 'proj_1',
    host_conversation_id: 'conv_b3',
    title: 'B3 Test',
    initial_prompt: 'Verify privileged brief rules',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'create_b3',
    coordinator: {
      agent_profile_id: 'prof_c',
      provider: 'claude',
      node_id: 'local',
      checkout_id: PRIMARY_CHECKOUT_ID,
    },
    authorized_slots: [],
  });
  store.spawnMembers('sw_b3', SWARM_COORDINATOR_NAME, {
    idempotency_key: 'sp_a',
    name: 'worker-a',
    brief: 'Authoritative coordinator task for worker-a',
    permission: 'read_only',
    workspace: 'inherit',
  });
  store.spawnMembers('sw_b3', SWARM_COORDINATOR_NAME, {
    idempotency_key: 'sp_b',
    name: 'worker-b',
    brief: 'Authoritative coordinator task for worker-b',
    permission: 'read_only',
    workspace: 'inherit',
  });

  const beforeBudget = store.getSwarm('sw_b3').epoch_wake_count;
  const workerBrief = router.routePost('sw_b3', 'worker-a', {
    idempotency_key: 'wb_1',
    kind: 'brief',
    body: 'Spoofed worker brief targeting worker-b',
    mentions: ['worker-b'],
  });
  assert.equal(workerBrief.receipts[0]?.status, 'queued');
  assert.equal(
    store.getSwarm('sw_b3').epoch_wake_count,
    beforeBudget + 1,
    'worker brief must consume epoch wake budget like peer auto-routing',
  );

  const snap = store.snapshot('sw_b3');
  assert.equal(
    snap.member_summaries['worker-b']?.brief_excerpt,
    'Authoritative coordinator task for worker-b',
    'worker brief must not overwrite coordinator assignment summary',
  );

  // Normal worker result/question still wakes coordinator cleanly.
  const normalResult = router.routePost('sw_b3', 'worker-a', {
    idempotency_key: 'wr_1',
    kind: 'result',
    body: 'Completed analysis.',
    mentions: [SWARM_COORDINATOR_NAME],
  });
  assert.equal(normalResult.receipts[0]?.status, 'queued');
});

test('C1, C2 & C4 on real Host: ask/auto external write denied with path, in-project absolute write allowed, allow_external_read works safely, worktree cannot edit primary', async (t) => {
  const outerDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-perm-host-'));
  const fixtureDir = path.join(outerDir, 'project');
  const worktreeDir = path.join(outerDir, 'wt-worker-1');
  const externalDir = path.join(outerDir, 'external-docs');
  await fs.mkdir(externalDir, { recursive: true });

  const externalNotePath = path.join(externalDir, 'note.txt');
  const externalEnvPath = path.join(externalDir, '.env');
  await fs.writeFile(externalNotePath, 'external-readable\n', 'utf8');
  await fs.writeFile(externalEnvPath, 'SECRET=123\n', 'utf8');

  const fixture = await createFixture(fixtureDir);
  // Turn fixture workspace into a real Git repo + linked worktree so HostCheckouts.registerWorktree validates it.
  execFileSync('git', ['init', '-b', 'main'], { cwd: fixture.root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: fixture.root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: fixture.root, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: fixture.root, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: fixture.root, stdio: 'ignore' });
  execFileSync('git', ['worktree', 'add', '-b', 'wt-branch-1', worktreeDir, 'main'], {
    cwd: fixture.root,
    stdio: 'ignore',
  });
  await fs.writeFile(path.join(worktreeDir, 'wt-file.txt'), 'wt-initial\n', 'utf8');
  const autoWorkerToken = 'tok-auto-worker-0123456789abcdef0123456789';
  const extReadWorkerToken = 'tok-ext-ro-worker-0123456789abcdef01234567';
  const plainRoWorkerToken = 'tok-plain-ro-worker-0123456789abcdef012345';
  const worktreeWorkerToken = 'tok-wt-full-worker-0123456789abcdef0123456';

  fixture.config.grants.push(
    {
      id: 'g_auto_worker',
      token_hash: tokenHash(autoWorkerToken),
      session_id: 's_auto_worker',
      workspace_id: fixture.config.workspace.id,
      permission_mode: 'auto',
      modes: ['read', 'edit', 'execute'],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      command_profiles: [],
      visual_origins: [],
      workspace_jailed: false,
      swarm: {
        swarm_id: 'sw_host',
        member_id: 'sm_auto',
        member_name: 'auto-w',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
    },
    {
      id: 'g_ext_ro_worker',
      token_hash: tokenHash(extReadWorkerToken),
      session_id: 's_ext_ro_worker',
      workspace_id: fixture.config.workspace.id,
      permission_mode: 'read_only',
      modes: ['read'],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      command_profiles: [],
      visual_origins: [],
      workspace_jailed: true,
      allow_external_read: true,
      swarm: {
        swarm_id: 'sw_host',
        member_id: 'sm_ext_ro',
        member_name: 'ext-ro',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
    },
    {
      id: 'g_plain_ro_worker',
      token_hash: tokenHash(plainRoWorkerToken),
      session_id: 's_plain_ro_worker',
      workspace_id: fixture.config.workspace.id,
      permission_mode: 'read_only',
      modes: ['read'],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      command_profiles: [],
      visual_origins: [],
      workspace_jailed: true,
      swarm: {
        swarm_id: 'sw_host',
        member_id: 'sm_plain_ro',
        member_name: 'plain-ro',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
    },
  );

  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    await fs.rm(outerDir, { recursive: true, force: true });
  });

  const wtRecord = await host.checkouts.registerWorktree({
    checkout_id: 'wt_worker_1',
    kind: 'managed_worktree',
    worktree_root: worktreeDir,
  });
  host.config.grants.push({
    id: 'g_wt_full_worker',
    token_hash: tokenHash(worktreeWorkerToken),
    session_id: 's_wt_full_worker',
    workspace_id: fixture.config.workspace.id,
    checkout: {
      id: wtRecord.checkout_id,
      generation: wtRecord.generation,
      root_identity: wtRecord.root_fs_id,
    },
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    command_profiles: [],
    visual_origins: [],
    workspace_jailed: false,
    swarm: {
      swarm_id: 'sw_host',
      member_id: 'sm_wt',
      member_name: 'wt-w',
      role: 'worker',
      depth: 1,
      unattended: true,
    },
  });

  const invoke = (token: string, tool: ToolName, args: Record<string, unknown>) =>
    host.invoke(token, { protocol_version: '0.1', tool, arguments: args });

  // C1: auto worker can read external non-sensitive file AND write inside project via absolute path
  const extReadByAuto = (await invoke(autoWorkerToken, 'files_read', {
    paths: [externalNotePath],
  })) as { data: { files: Array<{ content: string }> } };
  assert.equal(extReadByAuto.data.files[0]?.content, 'external-readable\n');

  const inProjectAbs = path.join(fixture.root, 'abs-inside.txt');
  const writeInsideAbs = (await invoke(autoWorkerToken, 'changes_apply', {
    idempotency_key: 'auto_inside_abs',
    files: [{ path: inProjectAbs, expected_hash: null, content: 'ok-inside\n' }],
  })) as { data: { status: string } };
  assert.equal(writeInsideAbs.data.status, 'succeeded');

  // C1 negative: auto worker cannot write outside project — denied cleanly with external path + @coordinator guidance
  await assert.rejects(
    () =>
      invoke(autoWorkerToken, 'changes_apply', {
        idempotency_key: 'auto_ext_write_denied',
        files: [{ path: externalNotePath, expected_hash: hash('external-readable\n'), content: 'nope\n' }],
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' &&
      Boolean(err.message?.includes('not executed')) &&
      Boolean(err.message?.includes('@coordinator')) &&
      Boolean(err.message?.includes('note.txt')),
  );

  // C2 positive: read_only worker with allow_external_read reads external non-sensitive file,
  // still blocked from .env / state_dir across files_read, files_stat, files_list, files_search, documents_read, and writes.
  const extReadByOptIn = (await invoke(extReadWorkerToken, 'files_read', {
    paths: [externalNotePath],
  })) as { data: { files: Array<{ content: string }> } };
  assert.equal(extReadByOptIn.data.files[0]?.content, 'external-readable\n');

  await assert.rejects(
    () => invoke(extReadWorkerToken, 'files_read', { paths: [externalEnvPath] }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
  const statSensitive = (await invoke(extReadWorkerToken, 'files_stat', {
    paths: [externalEnvPath],
  })) as { data: { entries: Array<{ error?: { code?: string } }> } };
  assert.equal(statSensitive.data.entries[0]?.error?.code, 'SCOPE_DENIED');

  const listExternal = (await invoke(extReadWorkerToken, 'files_list', {
    path: externalDir,
  })) as { data: { entries: Array<{ path: string }> } };
  assert.ok(
    listExternal.data.entries.some((f) => f.path.endsWith('note.txt')),
    'files_list sees non-sensitive external file',
  );
  assert.equal(
    listExternal.data.entries.some((f) => f.path.endsWith('.env')),
    false,
    'files_list must omit sensitive external .env',
  );

  const searchExternal = (await invoke(extReadWorkerToken, 'files_search', {
    path: externalDir,
    query: 'SECRET',
  })) as { data: { matches: unknown[] } };
  assert.equal(searchExternal.data.matches.length, 0, 'files_search must skip sensitive external .env');

  const sensitiveDocInState = path.join(fixture.state, 'secret-doc.pdf');
  await fs.writeFile(sensitiveDocInState, '%PDF-1.4\n', 'utf8');
  await assert.rejects(
    () => invoke(extReadWorkerToken, 'documents_read', { path: sensitiveDocInState, mode: 'info' }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
  await assert.rejects(
    () => invoke(extReadWorkerToken, 'documents_read', { path: externalEnvPath, mode: 'info' }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
  await assert.rejects(
    () =>
      invoke(extReadWorkerToken, 'changes_apply', {
        idempotency_key: 'ro_no_write',
        files: [{ path: 'nope.txt', expected_hash: null, content: 'x' }],
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // C2 negative: plain read_only worker without allow_external_read cannot read external file
  await assert.rejects(
    () => invoke(plainRoWorkerToken, 'files_read', { paths: [externalNotePath] }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // C4 negative: full_access worktree worker cannot directly edit primary checkout (existing or new file)
  await assert.rejects(
    () =>
      invoke(worktreeWorkerToken, 'changes_apply', {
        idempotency_key: 'wt_edit_primary_existing',
        files: [
          {
            path: path.join(fixture.root, 'arithmetic.mjs'),
            expected_hash: hash('export function sum(a, b) { return a - b; }\n'),
            content: 'hijacked\n',
          },
        ],
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' &&
      Boolean(err.message?.includes('primary')) &&
      Boolean(err.message?.includes('swarm_land_execute')),
  );
  await assert.rejects(
    () =>
      invoke(worktreeWorkerToken, 'changes_apply', {
        idempotency_key: 'wt_edit_primary_new',
        files: [{ path: path.join(fixture.root, 'new-in-primary.txt'), expected_hash: null, content: 'nope\n' }],
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // C4 positive: full_access worktree worker CAN edit inside its own worktree AND unrelated external dir
  const wtOwnEdit = (await invoke(worktreeWorkerToken, 'changes_apply', {
    idempotency_key: 'wt_edit_own',
    files: [{ path: 'wt-file.txt', expected_hash: hash('wt-initial\n'), content: 'wt-updated\n' }],
  })) as { data: { status: string } };
  assert.equal(wtOwnEdit.data.status, 'succeeded');

  const wtExtEdit = (await invoke(worktreeWorkerToken, 'changes_apply', {
    idempotency_key: 'wt_edit_external_ok',
    files: [{ path: externalNotePath, expected_hash: hash('external-readable\n'), content: 'wt-ext-ok\n' }],
  })) as { data: { status: string } };
  assert.equal(wtExtEdit.data.status, 'succeeded');
});

test('C2 legacy DB migration and helper consistency', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE swarms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      host_conversation_id TEXT NOT NULL,
      title TEXT,
      goal TEXT,
      status TEXT NOT NULL,
      attention_reason TEXT,
      permission_ceiling TEXT NOT NULL,
      write_ceiling_confirmed INTEGER NOT NULL DEFAULT 0,
      base_oid TEXT,
      base_mode TEXT NOT NULL DEFAULT 'head',
      epoch INTEGER NOT NULL DEFAULT 1,
      epoch_wake_count INTEGER NOT NULL DEFAULT 0,
      epoch_wake_limit INTEGER NOT NULL DEFAULT 30,
      max_active_workers INTEGER NOT NULL DEFAULT 6,
      overview_json TEXT NOT NULL DEFAULT '{"goal":"","workstreams":[],"decisions":[]}',
      board_head_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE swarm_members (
      swarm_id TEXT NOT NULL,
      name TEXT NOT NULL,
      member_id TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL,
      depth INTEGER NOT NULL,
      spawned_by TEXT,
      origin TEXT NOT NULL,
      agent_profile_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      node_id TEXT NOT NULL,
      model TEXT,
      reasoning_effort TEXT,
      permission TEXT NOT NULL,
      workspace_mode TEXT NOT NULL,
      checkout_id TEXT NOT NULL,
      physical_checkout_key TEXT,
      ephemeral_dsh_home TEXT,
      member_epoch INTEGER NOT NULL DEFAULT 1,
      conversation_id TEXT NOT NULL,
      native_session_id TEXT,
      active_session_id TEXT,
      active_grant_id TEXT,
      member_state TEXT NOT NULL,
      runtime_state TEXT NOT NULL,
      delivered_seq INTEGER NOT NULL DEFAULT 0,
      acked_seq INTEGER NOT NULL DEFAULT 0,
      pending_wake_seq INTEGER NOT NULL DEFAULT 0,
      verified_tree_oid TEXT,
      last_error_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, name)
    );
  `);
  const store = new SwarmStore(db);
  assert.ok(store);
  assert.equal(isSwarmWorkerWorkspaceJailed({ role: 'worker', permission: 'workspace_full' }, 'ask'), false);
  assert.equal(isSwarmWorkerWorkspaceJailed({ role: 'worker', permission: 'workspace_full' }, 'auto'), false);
  assert.equal(isSwarmWorkerWorkspaceJailed({ role: 'worker', permission: 'workspace_full' }, 'full_access'), false);
  assert.equal(isSwarmWorkerWorkspaceJailed({ role: 'worker', permission: 'workspace_full' }, 'read_only'), true);
  assert.equal(isSwarmWorkerWorkspaceJailed({ role: 'worker', permission: 'workspace_full' }, null), true);
  assert.equal(
    deriveSwarmMemberAccessScope(
      { role: 'worker', permission: 'read_only', allow_external_read: true },
      { hostPermissionMode: 'read_only' },
    ).external_dirs,
    'denied',
  );
});

test('A1, B4, C3 & D1 on Backend: worker browser/skills_install denied, scoped history_search/read enforced, has_artifacts always advertised', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-backend-perm-'));
  const f = await createFixture(path.join(dir, 'host'));
  const host = await Host.open(f.config);
  await host.listen();
  const backend = new Backend(host, {
    allowQuotaReads: false,
    connectionServiceDirectory: path.join(dir, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const projectId = f.config.workspace.id;
  const now = new Date().toISOString();
  backend.db
    .prepare('INSERT INTO projects(id,name,config_json,created_at) VALUES(?,?,?,?)')
    .run('other_proj', 'Other Project', JSON.stringify(f.config), now);
  backend.db
    .prepare(
      `INSERT INTO conversations(
         id, project_id, agent_profile_id, expected_profile_revision, title, title_source, revision,
         runtime_options_json, settings_json, create_hash, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run('conv_cur', projectId, 'prof_a', 1, 'Current Chat', 'manual', 1, '{}', '{}', 'h_cc', now, now);
  backend.db
    .prepare(
      `INSERT INTO conversations(
         id, project_id, agent_profile_id, expected_profile_revision, title, title_source, revision,
         runtime_options_json, settings_json, create_hash, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run('conv_other', 'other_proj', 'prof_a', 1, 'Other Chat', 'manual', 1, '{}', '{}', 'h_co', now, now);
  backend.db
    .prepare(
      `INSERT INTO conversation_turns(id,conversation_id,sequence,key,request_hash,text,status,assistant_text,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run('turn_cur', 'conv_cur', 1, 'k_cur', 'h_cur', 'CURRENT_PROJECT_SECRET_MARKER', 'succeeded', 'ok cur', now, now);
  backend.db
    .prepare(
      `INSERT INTO conversation_turns(id,conversation_id,sequence,key,request_hash,text,status,assistant_text,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run('turn_other', 'conv_other', 2, 'k_oth', 'h_oth', 'OTHER_PROJECT_SECRET_MARKER', 'succeeded', 'ok other', now, now);
  backend.historySearch.indexConversationTurn('turn_cur');
  backend.historySearch.indexConversationTurn('turn_other');

  const autoWorkerTok = 'tok-be-auto-worker-0123456789abcdef01234567';
  const fullWorkerTok = 'tok-be-full-worker-0123456789abcdef01234567';
  const roWorkerTok = 'tok-be-ro-worker-0123456789abcdef0123456789';
  host.config.grants.push(
    {
      id: 'g_be_auto_worker',
      token_hash: tokenHash(autoWorkerTok),
      session_id: 's_be_auto_worker',
      workspace_id: projectId,
      permission_mode: 'auto',
      modes: ['read', 'edit', 'execute'],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      command_profiles: [],
      visual_origins: [],
      artifact_ids: [],
      swarm: {
        swarm_id: 'sw_be',
        member_id: 'sm_be_auto',
        member_name: 'be-auto',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
    },
    {
      id: 'g_be_full_worker',
      token_hash: tokenHash(fullWorkerTok),
      session_id: 's_be_full_worker',
      workspace_id: projectId,
      permission_mode: 'full_access',
      modes: ['read', 'edit', 'execute'],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      command_profiles: [],
      visual_origins: [],
      artifact_ids: [],
      swarm: {
        swarm_id: 'sw_be',
        member_id: 'sm_be_full',
        member_name: 'be-full',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
    },
    {
      id: 'g_be_ro_worker',
      token_hash: tokenHash(roWorkerTok),
      session_id: 's_be_ro_worker',
      workspace_id: projectId,
      permission_mode: 'read_only',
      modes: ['read'],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      command_profiles: [],
      visual_origins: [],
      artifact_ids: [],
      swarm: {
        swarm_id: 'sw_be',
        member_id: 'sm_be_ro',
        member_name: 'be-ro',
        role: 'worker',
        depth: 1,
        unattended: true,
      },
    },
  );

  const mcp = (token: string, tool: ToolName, args: Record<string, unknown>) =>
    host.invoke(token, { protocol_version: '0.1', tool, arguments: args });

  // D1: has_artifacts is true for Swarm workers even when grant.artifact_ids is empty
  const workerGrant = host.config.grants.find((g) => g.id === 'g_be_auto_worker')!;
  assert.equal(host.toolScopeForGrant(workerGrant).has_artifacts, true);

  // A1: worker calling browser_open or browser_tabs directly gets actionable SCOPE_DENIED mentioning @coordinator
  await assert.rejects(
    () => mcp(fullWorkerTok, 'browser_open', { url: 'https://example.com', idempotency_key: 'b_open_1' }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('@coordinator')),
  );
  await assert.rejects(
    () => mcp(fullWorkerTok, 'browser_tabs', {}),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('@coordinator')),
  );

  // A1 & B4 prompt hygiene: worker prompts omit browser_open and skills_install instructions,
  // while coordinator/ordinary prompts keep them.
  const workerClaudeArgs = claudeLaunchSpec({
    mcpConfig: path.join(dir, 'mcp.json'),
    swarm: {
      role: 'worker',
      depth: 1,
      unattended: true,
      worktree_jailed_writes: false,
      mcp_only_native_tools: true,
    },
  }).args;
  const workerClaudePrompt = workerClaudeArgs[workerClaudeArgs.indexOf('--append-system-prompt') + 1] ?? '';
  assert.equal(workerClaudePrompt.includes('browser_open'), false);
  assert.equal(workerClaudePrompt.includes('browser_tabs'), false);

  const coordClaudeArgs = claudeLaunchSpec({
    mcpConfig: path.join(dir, 'mcp.json'),
    swarm: {
      role: 'coordinator',
      depth: 0,
      unattended: false,
      worktree_jailed_writes: false,
    },
  }).args;
  const coordClaudePrompt = coordClaudeArgs[coordClaudeArgs.indexOf('--append-system-prompt') + 1] ?? '';
  assert.equal(coordClaudePrompt.includes('browser_open'), true);

  const workerCodexPrompt = codexDeveloperInstructions({
    swarm: {
      role: 'worker',
      depth: 1,
      unattended: true,
      worktree_jailed_writes: false,
      mcp_only_native_tools: true,
    },
  });
  assert.equal(workerCodexPrompt.includes('browser_open'), false);
  const coordCodexPrompt = codexDeveloperInstructions({
    swarm: {
      role: 'coordinator',
      depth: 0,
      unattended: false,
      worktree_jailed_writes: false,
    },
  });
  assert.equal(coordCodexPrompt.includes('browser_open'), true);

  const emptyExtSnapshot = backend.extensions.resolveTurn({
    project_id: projectId,
    session_id: 's_prompt_test',
    provider: 'claude',
  }).snapshot;
  const workerExtPrompt = backend.extensions.prompt(
    emptyExtSnapshot,
    undefined,
    { canInstallSkills: false },
  );
  assert.equal(workerExtPrompt.includes('call skills_install'), false);
  assert.equal(workerExtPrompt.includes('@coordinator'), true);
  const coordExtPrompt = backend.extensions.prompt(
    emptyExtSnapshot,
    undefined,
    { canInstallSkills: true },
  );
  assert.equal(coordExtPrompt.includes('call skills_install'), true);

  // B4: worker calling skills_install or skills_install_cancel gets SCOPE_DENIED mentioning @coordinator
  await assert.rejects(
    () =>
      mcp(fullWorkerTok, 'skills_install', {
        source: 'skillry:demo',
        idempotency_key: 'sk_inst_1',
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('@coordinator')),
  );
  await assert.rejects(
    () =>
      mcp(fullWorkerTok, 'skills_install_cancel', {
        install_id: 'inst_1',
        idempotency_key: 'sk_cancel_1',
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('@coordinator')),
  );

  // C3: auto and read_only workers are scoped to current project in history_search and history_read
  for (const scopedTok of [autoWorkerTok, roWorkerTok]) {
    const otherHits = (await mcp(scopedTok, 'history_search', {
      query: 'OTHER_PROJECT_SECRET_MARKER',
      all_projects: true,
    })) as { data: { hits: unknown[] } };
    assert.equal(otherHits.data.hits.length, 0, 'scoped worker must not see other project history');

    const ownHits = (await mcp(scopedTok, 'history_search', {
      query: 'CURRENT_PROJECT_SECRET_MARKER',
    })) as { data: { hits: unknown[] } };
    assert.equal(ownHits.data.hits.length, 1, 'scoped worker can still search current project history');

    await assert.rejects(
      () => mcp(scopedTok, 'history_search', { project_id: 'other_proj', query: 'OTHER_PROJECT_SECRET_MARKER' }),
      (err: { code?: string }) => err.code === 'SCOPE_DENIED',
    );
    await assert.rejects(
      () => mcp(scopedTok, 'history_read', { conversation_id: 'conv_other' }),
      (err: { code?: string }) => err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () => mcp(scopedTok, 'history_read', { project_id: 'other_proj', conversation_id: 'conv_other' }),
      (err: { code?: string }) => err.code === 'SCOPE_DENIED',
    );
  }

  // C3 positive: full_access write worker keeps cross-project history access
  const fullOtherHits = (await mcp(fullWorkerTok, 'history_search', {
    query: 'OTHER_PROJECT_SECRET_MARKER',
    all_projects: true,
  })) as { data: { hits: unknown[] } };
  assert.equal(fullOtherHits.data.hits.length, 1);
});

test('Review #1 Race A: narrowing while issueGrant is suspended revokes stale grant and never launches with old mode', async (t) => {
  let releaseIssueGrant: (() => void) | null = null;
  let blockWorkerGrant = false;
  let grantEnteredResolve: (() => void) | null = null;
  const grantEntered = new Promise<void>((resolve) => {
    grantEnteredResolve = resolve;
  });

  const h = createSwarmHarness({
    hostPermissionMode: 'full_access',
    onIssueGrant: async () => {
      if (!blockWorkerGrant) return;
      blockWorkerGrant = false;
      grantEnteredResolve?.();
      await new Promise<void>((resolve) => {
        releaseIssueGrant = resolve;
      });
    },
  });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    prompt: 'Race A test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_race_a',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);

  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_race_a_worker',
    name: 'race-worker',
    brief: 'Do work safely',
    permission: 'workspace_full',
    workspace: 'inherit',
  });

  // Start dispatching race-worker under full_access, suspended inside issueGrant.
  blockWorkerGrant = true;
  const dispatchPromise = h.service.dispatchMemberTurn(swarmId, 'race-worker');
  await grantEntered;

  // Host permission narrows to read_only while issueGrant is still pending.
  h.setHostMode('read_only');
  h.service.syncHostConversationPermission(
    'conv_main',
    { permission_mode: 'read_only' },
    { permission_mode: 'full_access' },
  );
  releaseIssueGrant!();
  await dispatchPromise;

  // The stale full_access grant must have been revoked and the worker must NOT have launched with it.
  const staleGrant = [...h.grants.values()].find(
    (g) => g.swarm?.member_name === 'race-worker' && g.permission_mode === 'full_access',
  );
  assert.ok(staleGrant, 'stale grant was issued during suspension');
  assert.equal(h.syncRevokedGrants.has(staleGrant.id), true, 'stale grant must be revoked immediately');
  assert.equal(
    h.dispatched.filter((d) => d.member.name === 'race-worker').length,
    0,
    'worker must NOT launch with stale full_access grant',
  );

  // Brief/wake was preserved (delivered_seq not advanced), so next dispatch launches with read_only.
  const memberAfterAbort = h.store.getMember(swarmId, 'race-worker');
  assert.ok(memberAfterAbort.pending_wake_seq > memberAfterAbort.delivered_seq);
  await h.service.dispatchMemberTurn(swarmId, 'race-worker');
  const relaunched = h.dispatched.find((d) => d.member.name === 'race-worker');
  assert.ok(relaunched, 'worker relaunches cleanly under new mode');
  assert.equal(h.getGrant(relaunched.grant_id).permission_mode, 'read_only');
});

test('Review #1 Race B, #3 & #4: commit-first conversations.update closes async window, stops historical grants, surfaces errors, preserves queued worker, and notifies board', async (t) => {
  let blockRevokeForGrantId: string | null = null;
  let failRevokeForGrantId: string | null = null;
  let releaseRevoke: (() => void) | null = null;
  let revokeEnteredResolve: (() => void) | null = null;
  const revokeEntered = new Promise<void>((resolve) => {
    revokeEnteredResolve = resolve;
  });

  const h = createSwarmHarness({
    hostPermissionMode: 'full_access',
    onRevokeGrant: async (id) => {
      if (id === failRevokeForGrantId) {
        throw new Error('simulated command cancel failure');
      }
      if (id === blockRevokeForGrantId) {
        blockRevokeForGrantId = null;
        revokeEnteredResolve?.();
        await new Promise<void>((resolve) => {
          releaseRevoke = resolve;
        });
      }
    },
  });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  // Add conversation_turns / agent_sessions tables required by dispatchManagementProcedure.
  h.db.exec(`
    CREATE TABLE conversation_turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, grant_id TEXT);
    CREATE TABLE agent_sessions (id TEXT PRIMARY KEY, grant_id TEXT);
  `);

  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    prompt: 'Race B + #3 + #4 test',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'start_race_b',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordGrant = h.getGrant(h.dispatched[0]!.grant_id);

  // Spawn worker-a (will run turn 1 & finish leaving historical grant, then run turn 2 live),
  // and worker-b (stays queued/unstarted during narrowing).
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_a',
    name: 'worker-a',
    brief: 'Active worker A',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'sp_worker_b',
    name: 'worker-b',
    brief: 'Queued worker B brief must survive',
    permission: 'workspace_full',
    workspace: 'inherit',
  });
  // Settle coordinator to waiting so board notice from worker cancellation wakes it.
  h.store.updateMemberState(swarmId, SWARM_COORDINATOR_NAME, {
    member_state: 'waiting',
    active_session_id: null,
    active_grant_id: null,
  });

  // Turn 1 of worker-a settles, leaving historical grant in swarm_member_sessions (Fix #3).
  await h.service.dispatchMemberTurn(swarmId, 'worker-a');
  const histGrantA = h.dispatched.find((d) => d.member.name === 'worker-a')!.grant_id;
  h.store.updateMemberState(swarmId, 'worker-a', {
    member_state: 'waiting',
    active_session_id: null,
    active_grant_id: null,
    pending_wake_seq: 50,
  });
  // Turn 2 of worker-a is live when narrowing arrives.
  await h.service.dispatchMemberTurn(swarmId, 'worker-a');
  const liveGrantA = h.dispatched.filter((d) => d.member.name === 'worker-a').at(-1)!.grant_id;
  h.store.updateMemberState(swarmId, 'worker-a', {
    member_state: 'working',
    active_session_id: 'sess_a_live',
    active_grant_id: liveGrantA,
  });
  // Worker-b remains queued with pending wake (never dispatched yet).
  h.store.updateMemberState(swarmId, 'worker-b', {
    member_state: 'queued',
    active_session_id: null,
    active_grant_id: null,
  });

  let savedAuth: { permission_mode: SwarmHostPermissionMode; modes: string[] } = {
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
  };
  let savedNativeControls: Record<string, unknown> = {
    provider: 'claude',
    permission_mode: 'bypassPermissions',
  };
  const makeConv = () => ({
    id: 'conv_main',
    project_id: 'proj_1',
    revision: 1,
    active_session_id: null,
    archived: false,
    deleted: false,
    forked: false,
    native_fork_pending: false,
    runtime_options: {},
    settings: {
      authorization: { ...savedAuth },
      native_controls: { ...savedNativeControls },
      work_mode: 'build',
      disabled_extension_ids: [],
    },
  });

  const mockBackend = {
    db: h.db,
    assertConversationInput: () => {},
    conversationPermissionChanges: new Set<string>(),
    conversationForksInFlight: new Set<string>(),
    conversationGoals: { pauseForUser: () => {} },
    conversations: {
      get: () => makeConv(),
      assertNoActiveTurnForUpdate: () => {},
      update: (input: {
        settings?: {
          authorization?: { permission_mode: SwarmHostPermissionMode; modes: string[] };
          native_controls?: Record<string, unknown>;
        };
      }) => {
        // Mirror conversations.ts recalculating authorization.permission_mode from native_controls.
        if (input.settings?.native_controls) {
          savedNativeControls = { ...input.settings.native_controls };
        }
        if (input.settings?.native_controls?.permission_mode === 'crossnode_read_only') {
          savedAuth = { permission_mode: 'read_only', modes: ['read'] };
        } else if (input.settings?.authorization) {
          savedAuth = { ...input.settings.authorization };
        }
        h.setHostMode(savedAuth.permission_mode);
        return makeConv();
      },
    },
    requireOpen: () => h.mockHost,
    extensions: {
      closeSession: async () => {},
      closeIdleExcluded: async () => {},
    },
    sessions: {
      conversationRuntimes: {
        sparesInferenceChange: () => false,
        discardFreshPreparation: async () => {},
      },
    },
    swarmService: h.service,
    prepareFreshClaudeConversation: async () => {},
  };

  // Trigger real conversations.update where only native_controls changes (forcing authorization -> read_only),
  // and suspend worker-a's async command cancellation mid-way!
  blockRevokeForGrantId = liveGrantA;
  const updatePromise = dispatchManagementProcedure(mockBackend as never, 'conversations.update', {
    conversation_id: 'conv_main',
    expected_revision: 1,
    settings: {
      authorization: { permission_mode: 'full_access', modes: ['read', 'edit', 'execute'] },
      native_controls: { provider: 'claude', permission_mode: 'crossnode_read_only' },
      disabled_extension_ids: [],
    },
  });
  await revokeEntered;

  // While worker-a's async revokeGrant is STILL hanging:
  // 1) Both liveGrantA and historical histGrantA are ALREADY synchronously revoked!
  assert.equal(h.syncRevokedGrants.has(liveGrantA), true, 'live grant synchronously revoked before await');
  assert.equal(h.syncRevokedGrants.has(histGrantA), true, 'historical grant synchronously revoked before await');
  // 2) Waking queued worker-b right now MUST see the committed read_only mode (never full_access)!
  const workerBBefore = h.store.getMember(swarmId, 'worker-b');
  assert.ok(workerBBefore.pending_wake_seq > workerBBefore.delivered_seq, 'Fix #4: queued worker-b wake preserved');
  await h.service.dispatchMemberTurn(swarmId, 'worker-b');
  const workerBLaunch = h.dispatched.find((d) => d.member.name === 'worker-b');
  assert.ok(workerBLaunch, 'queued worker-b dispatches with preserved brief');
  assert.equal(h.getGrant(workerBLaunch.grant_id).permission_mode, 'read_only');
  assert.ok(workerBLaunch.prompt.includes('Queued worker B brief must survive'));

  // Release hanging revokeGrant and verify completion.
  releaseRevoke!();
  await updatePromise;

  // Fix #4: Board notice was posted informing @coordinator that @worker-a was stopped by narrowing.
  const boardPosts = h.store.readBoardMessages(swarmId, { from_seq: 1, limit: 50 }).messages;
  const narrowPost = boardPosts.find(
    (p) => p.sender_name === null && p.body.includes('@worker-a') && p.body.includes('narrowed'),
  );
  assert.ok(narrowPost, 'system board notice posted when active worker stopped by permission narrowing');
  assert.equal(narrowPost.kind, 'directive');
  assert.ok(narrowPost.mentions.includes(SWARM_COORDINATOR_NAME));

  // Fix #1 (unknown prevMode) & Fix #3 (revocation error surfacing):
  failRevokeForGrantId = histGrantA;
  const unknownPrevRes = await h.service.enforceHostPermissionNarrowing(
    'conv_main',
    null,
    { permission_mode: 'read_only' },
  );
  assert.ok(
    unknownPrevRes.failed_revocations.some((f) => f.grant_id === histGrantA),
    'failed revocation must be reported instead of swallowed',
  );
  assert.equal(
    h.events.filter((e) => e.kind === 'swarm.permission_narrowing_revocation_failed').length,
    1,
    'revocation failure event emitted',
  );
});

test('Review #2 & #6: downgrading host on read-only Swarm keeps read_only ceiling; unknown host mode fails closed to ask for coordinator', async (t) => {
  const h = createSwarmHarness({ hostPermissionMode: 'full_access' });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  // User explicitly launches a read-only collaboration Swarm while host is full_access.
  const snap = (await h.service.ownerInvoke('swarm.start', {
    project_id: 'proj_1',
    host_conversation_id: 'conv_main',
    prompt: 'Read-only collaboration',
    permission_ceiling: 'read_only',
    write_ceiling_confirmed: false,
    idempotency_key: 'start_ro_collab',
  })) as { swarm: { id: string } };
  const swarmId = snap.swarm.id;

  // Fix #2: Downgrading host full_access -> ask must NOT raise ceiling to workspace_full!
  h.setHostMode('ask');
  const downRes = h.service.syncHostConversationPermission(
    'conv_main',
    { permission_mode: 'ask' },
    { permission_mode: 'full_access' },
  );
  assert.equal(downRes.updated, false);
  assert.equal(h.store.getSwarm(swarmId).permission_ceiling, 'read_only');
  assert.equal(h.store.getMember(swarmId, SWARM_COORDINATOR_NAME).permission, 'read_only');

  // Fix #2 positive: Strictly upgrading ask -> auto DOES unlock workspace_full.
  h.setHostMode('auto');
  const upRes = h.service.syncHostConversationPermission(
    'conv_main',
    { permission_mode: 'auto' },
    { permission_mode: 'ask' },
  );
  assert.equal(upRes.updated, true);
  assert.equal(h.store.getSwarm(swarmId).permission_ceiling, 'workspace_full');

  // Fix #6: When host permission mode is unknown (null), coordinator fails closed to 'ask' (not full_access).
  h.setHostMode(null);
  await h.service.dispatchMemberTurn(swarmId, SWARM_COORDINATOR_NAME);
  const coordUnknownGrant = h.getGrant(h.dispatched.at(-1)!.grant_id);
  assert.equal(coordUnknownGrant.permission_mode, 'ask');
});

test('Review #5 (C4 subproject-in-repo): worktree nested under repo root can edit own files via absolute path while primary stays protected', async (t) => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-c4-subproj-'));
  t.after(() => fs.rm(baseDir, { recursive: true, force: true }).catch(() => {}));

  const repoRoot = path.join(baseDir, 'mono-repo');
  const subprojDir = path.join(repoRoot, 'apps', 'web');
  const nestedWtRoot = path.join(repoRoot, '.nested-wt', 'worker-1');
  const stateDir = path.join(baseDir, 'state');
  await fs.mkdir(subprojDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(subprojDir, 'index.ts'), 'export const v = 1;\n', 'utf8');

  execFileSync('git', ['init', '-b', 'main'], { cwd: repoRoot, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoRoot, stdio: 'pipe' });
  execFileSync('git', ['add', '.'], { cwd: repoRoot, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot, stdio: 'pipe' });
  execFileSync('git', ['worktree', 'add', '-b', 'wt-sub', nestedWtRoot, 'HEAD'], {
    cwd: repoRoot,
    stdio: 'pipe',
  });

  const wtToken = 'tok_nested_wt_worker_0123456789abcdef';
  const host = await Host.open({
    protocol_version: '0.1',
    node_id: 'local-subproj',
    state_dir: stateDir,
    workspace: { id: 'proj_sub', root: subprojDir },
    port: 0,
    command_profiles: [],
    grants: [],
  });
  t.after(() => host.close());

  const wtRecord = await host.checkouts.registerWorktree({
    checkout_id: 'wt_nested_1',
    kind: 'managed_worktree',
    worktree_root: nestedWtRoot,
    base_oid: null,
    managed_branch_ref: 'refs/heads/wt-sub',
  });
  host.config.grants.push({
    id: 'g_nested_wt',
    token_hash: tokenHash(wtToken),
    session_id: 's_nested_wt',
    workspace_id: 'proj_sub',
    checkout: {
      id: wtRecord.checkout_id,
      generation: wtRecord.generation,
      root_identity: wtRecord.root_fs_id,
    },
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    command_profiles: [],
    visual_origins: [],
    artifact_ids: [],
    workspace_jailed: false,
    swarm: {
      swarm_id: 'sw_sub',
      member_id: 'sm_sub_1',
      member_name: 'wt-sub-worker',
      role: 'worker',
      depth: 1,
      unattended: true,
    },
  });

  const invoke = (tool: ToolName, args: Record<string, unknown>) =>
    host.invoke(wtToken, { protocol_version: '0.1', tool, arguments: args });

  // Positive: editing OWN file inside nested worktree via absolute path MUST SUCCEED
  // even though nestedWtRoot lies inside primary's repoRoot (worktree_root).
  const ownAbsFile = path.join(nestedWtRoot, 'apps', 'web', 'index.ts');
  const ownRes = (await invoke('changes_apply', {
    idempotency_key: 'subproj_own_abs_edit',
    files: [{ path: ownAbsFile, expected_hash: hash('export const v = 1;\n'), content: 'export const v = 2;\n' }],
  })) as { data: { status: string } };
  assert.equal(ownRes.data.status, 'succeeded');

  // Negative: editing primary's file via absolute path MUST STILL BE DENIED.
  const primaryAbsFile = path.join(subprojDir, 'index.ts');
  await assert.rejects(
    () =>
      invoke('changes_apply', {
        idempotency_key: 'subproj_primary_edit_denied',
        files: [{ path: primaryAbsFile, expected_hash: hash('export const v = 1;\n'), content: 'hijack\n' }],
      }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('primary')),
  );
});
