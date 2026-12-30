import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createFixture } from '../scripts/fixture.ts';
import {
  filterAgentToolNames,
  parseToolScope,
  type ToolScope,
} from '../packages/contracts/src/tool-scope.ts';
import { isPublicWebOriginString, swarmToolSchemas } from '../packages/contracts/src/swarm-tools.ts';
import type { Grant, ToolName } from '../packages/contracts/src/index.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import { PRIMARY_CHECKOUT_ID } from '../packages/p0-host/src/checkouts.ts';
import {
  SWARM_COORDINATOR_NAME,
  SwarmStore,
  deriveSwarmMemberAccessScope,
  type SwarmHostPermissionMode,
  type SwarmMemberRecord,
} from '../packages/swarm/src/index.ts';
import type { SwarmRuntimeControls } from '../packages/agent-host/src/swarm-controls.ts';
import { SwarmService, type SwarmServicePorts } from '../packages/coordinator/src/swarm-service.ts';
import { TaskBrowsers } from '../packages/coordinator/src/task-browsers.ts';
import { formatSwarmAccessScope } from '../packages/workbench/src/lib-swarm.ts';

function baseToolScope(overrides: Partial<ToolScope> = {}): ToolScope {
  return {
    version: 1,
    permission_mode: 'read_only',
    modes: ['read'],
    command_execution_available: false,
    has_command_profiles: false,
    team_role: 'none',
    is_call_sidecar: false,
    has_calls: false,
    has_mcp_extensions: false,
    has_visual_origins: false,
    has_artifacts: false,
    memory_enabled: true,
    ...overrides,
  };
}

function createSwarmHarness(options?: {
  hostPermissionMode?: SwarmHostPermissionMode | null;
  hostWebEnabled?: boolean;
}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE IF NOT EXISTS task_browser_settings (
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    service_ids_json TEXT NOT NULL DEFAULT '[]',
    web_enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (project_id, kind, target_id)
  );`);
  const store = new SwarmStore(db);
  const grants = new Map<string, Grant>();
  const syncRevokedGrants = new Set<string>();
  const closedSessionBrowsers: Array<{ projectId: string; sessionId: string }> = [];
  const cancelledSessions: string[] = [];
  const dispatched: Array<{
    member: SwarmMemberRecord;
    session_id: string;
    grant_id: string;
    prompt: string;
    swarm_controls: SwarmRuntimeControls;
  }> = [];
  let currentHostMode: SwarmHostPermissionMode | null =
    options?.hostPermissionMode !== undefined ? options.hostPermissionMode : 'auto';
  let grantSeq = 0;

  if (options?.hostWebEnabled === false) {
    db.prepare(
      `INSERT INTO task_browser_settings(project_id, kind, target_id, enabled, service_ids_json, web_enabled)
       VALUES (?, 'conversation', ?, 1, '[]', 0)`,
    ).run('proj_1', 'conv_1');
  }

  const mockHost = {
    closed: false,
    config: { workspace: { id: 'proj_1', root: 'D:/fake-project' }, grants: [] as Grant[] },
    store: {
      revoke: (id: string) => {
        syncRevokedGrants.add(id);
      },
      revoked: (id: string) => syncRevokedGrants.has(id),
    },
    revokeGrant: async (id: string) => {
      syncRevokedGrants.add(id);
    },
  };

  const ports: SwarmServicePorts = {
    host: () => mockHost as never,
    profiles: {
      get: (profileId: string) =>
        ({
          id: profileId,
          provider: 'claude',
          node_id: 'local',
          model: 'claude-opus-4-6',
          reasoning_effort: 'high',
          revision: 1,
        }) as never,
    },
    sessions: {
      cancel: (sessionId: string) => {
        cancelledSessions.push(sessionId);
      },
    } as never,
    issueGrant: async (input) => {
      const id = `grant_${++grantSeq}`;
      const record: Grant = {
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
        ...(input.external_read_dirs !== undefined
          ? { external_read_dirs: input.external_read_dirs }
          : {}),
        ...(input.public_web_read !== undefined
          ? { public_web_read: input.public_web_read }
          : {}),
        swarm: input.swarm,
      };
      grants.set(id, record);
      mockHost.config.grants.push(record);
      return { id };
    },
    closeSessionBrowsers: async (projectId, sessionId) => {
      closedSessionBrowsers.push({ projectId, sessionId });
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
  };

  const service = new SwarmService(db, store, ports);
  return {
    db,
    store,
    service,
    grants,
    syncRevokedGrants,
    closedSessionBrowsers,
    cancelledSessions,
    dispatched,
    setHostMode: (mode: SwarmHostPermissionMode | null) => {
      currentHostMode = mode;
    },
  };
}

test('#48 access scope derivation, origin validation, and inline UI formatting distinguish project/external/browser scope', () => {
  assert.equal(isPublicWebOriginString('https://github.com'), true);
  assert.equal(isPublicWebOriginString('https://docs.rs'), true);
  assert.equal(isPublicWebOriginString('https://github.com/path'), false);
  assert.equal(isPublicWebOriginString('http://localhost:3000'), false);
  assert.equal(isPublicWebOriginString('http://127.0.0.1:8080'), false);
  assert.equal(isPublicWebOriginString('http://192.168.1.10'), false);
  assert.equal(isPublicWebOriginString('https://wiki.internal'), false);
  assert.equal(isPublicWebOriginString('https://user:pass@github.com'), false);

  // Backward-compatible schema calls without optional task grant fields
  assert.doesNotThrow(() =>
    swarmToolSchemas.swarm_post.parse({
      idempotency_key: 'post_legacy_1',
      kind: 'directive',
      body: 'Inspect src/',
      mentions: ['scout'],
    }),
  );

  const taskScope = deriveSwarmMemberAccessScope(
    {
      role: 'worker',
      permission: 'read_only',
      task_read_grant: {
        external_read_dirs: ['D:/shared/specs', 'D:/shared/rfc'],
        public_web_origins: ['https://github.com'],
        workstream_id: 'ws_1',
      },
    },
    { hostPermissionMode: 'auto', hostWebEnabled: true },
  );
  assert.deepEqual(taskScope, {
    filesystem_scope: 'project',
    write_access: false,
    command_execution: false,
    external_dirs: 'scoped_read_only',
    external_read_dirs: ['D:/shared/specs', 'D:/shared/rfc'],
    task_browser: 'public_read_only',
    task_browser_reason: 'task_public_read_only',
    public_web_origins: ['https://github.com'],
    task_grant_workstream_id: 'ws_1',
  });

  // Clamped when host is read_only or host public web is disabled
  const clampedScope = deriveSwarmMemberAccessScope(
    {
      role: 'worker',
      permission: 'read_only',
      task_read_grant: {
        external_read_dirs: ['D:/shared/specs'],
        public_web_origins: ['https://github.com'],
      },
    },
    { hostPermissionMode: 'read_only', hostWebEnabled: false },
  );
  assert.equal(clampedScope.external_dirs, 'denied');
  assert.equal(clampedScope.task_browser, 'unavailable');

  const display = formatSwarmAccessScope(
    { role: 'worker', permission: 'read_only', active_grant_id: 'grant_1' },
    taskScope,
  );
  assert.ok(display.summary.includes(display.label));
  assert.ok(display.summary.includes('2'));
  assert.ok(display.summary.includes('1'));
  assert.ok(display.title.includes('D:/shared/specs'));
  assert.ok(display.title.includes('https://github.com'));
});

test('#48 tool discovery exposes only read-only browser tools for workers with public_web_read without enabling execute tools', () => {
  const defaultWorkerTools = filterAgentToolNames(
    baseToolScope({ swarm_role: 'worker', swarm_depth: 1 }),
  );
  assert.equal(
    defaultWorkerTools.some((t) => t.startsWith('browser_')),
    false,
  );

  const webReadScope = parseToolScope(
    baseToolScope({ swarm_role: 'worker', swarm_depth: 1, public_web_read: true }),
  );
  assert.ok(webReadScope);
  const grantedTools = filterAgentToolNames(webReadScope!);
  for (const allowed of [
    'browser_tabs',
    'browser_open',
    'browser_navigate',
    'browser_snapshot',
    'browser_screenshot',
    'browser_release',
  ] as const) {
    assert.ok(grantedTools.includes(allowed), `expected ${allowed} to be exposed`);
  }
  for (const forbidden of [
    'browser_action',
    'browser_batch',
    'browser_eval',
    'browser_emulate',
    'commands_exec',
    'changes_apply',
    'skills_install',
  ] as const) {
    assert.equal(grantedTools.includes(forbidden), false, `expected ${forbidden} to stay hidden`);
  }
});

test('#48 Host enforces scoped external_read_dirs bidirectionally (allowed dir, outside dir, sensitive files, symlinks, read-only browser gates)', async (t) => {
  const tempParent = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-issue48-fix-'));
  const fixture = await createFixture(path.join(tempParent, 'fixture'));

  const extRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-issue48-ext-'));
  t.after(() => fs.rm(extRoot, { recursive: true, force: true }));
  const allowedDir = path.join(extRoot, 'allowed-docs');
  const forbiddenDir = path.join(extRoot, 'other-docs');
  await fs.mkdir(allowedDir, { recursive: true });
  await fs.mkdir(forbiddenDir, { recursive: true });
  const allowedFile = path.join(allowedDir, 'spec.md');
  const sensitiveEnv = path.join(allowedDir, '.env');
  const forbiddenFile = path.join(forbiddenDir, 'secret-plan.md');
  await fs.writeFile(allowedFile, '# Public Spec\nAllowed content\n', 'utf8');
  await fs.writeFile(sensitiveEnv, 'API_KEY=top-secret\n', 'utf8');
  await fs.writeFile(forbiddenFile, 'Outside allowed root\n', 'utf8');

  // Directory junction inside allowedDir pointing outside to forbiddenDir
  const escapeLinkDir = path.join(allowedDir, 'escape-junction');
  await fs.symlink(forbiddenDir, escapeLinkDir, 'junction');

  const resourceCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const workerToken = 'tok_issue48_scoped_worker_0123456789abcdef';
  const writableWorkerToken = 'tok_issue48_writable_worker_0123456789abcd';
  const host = await Host.open(
    {
      protocol_version: '0.1',
      node_id: 'local-48',
      state_dir: fixture.state,
      workspace: { id: 'proj_48', root: fixture.root },
      port: 0,
      command_profiles: [],
      grants: [
        {
          id: 'g_scoped_worker',
          token_hash: tokenHash(workerToken),
          session_id: 'sws_48_1',
          workspace_id: 'proj_48',
          permission_mode: 'read_only',
          modes: ['read'],
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          command_profiles: [],
          visual_origins: [],
          artifact_ids: [],
          workspace_jailed: true,
          external_read_dirs: [allowedDir],
          public_web_read: { allowed_origins: ['https://github.com'] },
          swarm: {
            swarm_id: 'sw_48',
            member_id: 'sm_48_1',
            member_name: 'doc-reader',
            role: 'worker',
            depth: 1,
            unattended: true,
          },
        },
        {
          id: 'g_writable_worker',
          token_hash: tokenHash(writableWorkerToken),
          session_id: 'sws_48_2',
          workspace_id: 'proj_48',
          permission_mode: 'auto',
          modes: ['read', 'edit', 'execute'],
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          command_profiles: [],
          visual_origins: [],
          artifact_ids: [],
          workspace_jailed: false,
          public_web_read: { allowed_origins: ['https://github.com'] },
          swarm: {
            swarm_id: 'sw_48',
            member_id: 'sm_48_2',
            member_name: 'code-worker',
            role: 'worker',
            depth: 1,
            unattended: true,
          },
        },
      ],
    },
  );
  host.scopedResourceTool = async (_grant, tool, args, beforeAction) => {
    beforeAction?.();
    resourceCalls.push({ tool, args });
    return { ok: true, tool };
  };
  t.after(async () => {
    await host.close();
    await fs.rm(tempParent, { recursive: true, force: true });
  });

  const invoke = (tool: ToolName, args: Record<string, unknown>) =>
    host.invoke(workerToken, { protocol_version: '0.1', tool, arguments: args });

  // 1. workspace_info reports scoped_directories + public_web_read transparently
  const wsInfo = (await invoke('workspace_info', {})) as {
    data: {
      execution_scope: string;
      external_read_scope: string;
      external_read_dirs: string[];
      public_web_read: { available: boolean; allowed_origins: string[] };
    };
  };
  assert.equal(wsInfo.data.execution_scope, 'project');
  assert.equal(wsInfo.data.external_read_scope, 'scoped_directories');
  assert.deepEqual(wsInfo.data.external_read_dirs, [allowedDir]);
  assert.deepEqual(wsInfo.data.public_web_read, {
    available: true,
    allowed_origins: ['https://github.com'],
  });

  // 2. Positive: read, list, search, stat inside allowedDir succeed
  const readRes = (await invoke('files_read', { paths: [allowedFile] })) as {
    data: { files: Array<{ content: string }> };
  };
  assert.match(readRes.data.files[0]?.content ?? '', /Allowed content/);

  const listRes = (await invoke('files_list', { path: allowedDir, offset: 0, limit: 50 })) as {
    data: { entries: Array<{ path: string }> };
  };
  assert.ok(listRes.data.entries.some((e) => e.path.endsWith('spec.md')));
  assert.equal(listRes.data.entries.some((e) => e.path.endsWith('.env')), false);

  const searchRes = (await invoke('files_search', {
    path: allowedDir,
    query: 'Allowed content',
    limit: 20,
  })) as { data: { matches: Array<{ path: string }> } };
  assert.equal(searchRes.data.matches.length, 1);

  const statAllowed = (await invoke('files_stat', { paths: [allowedFile] })) as {
    data: { entries: Array<{ exists: boolean }> };
  };
  assert.equal(statAllowed.data.entries[0]?.exists, true);

  // 3. Negative: sibling outside directory, symlink escape, and sensitive file inside allowedDir are all blocked
  await assert.rejects(
    () => invoke('files_read', { paths: [forbiddenFile] }),
    (err: { code?: string; message?: string }) =>
      err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('task-authorized')),
  );
  await assert.rejects(
    () => invoke('files_read', { paths: [path.join(escapeLinkDir, 'secret-plan.md')] }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );
  await assert.rejects(
    () => invoke('files_read', { paths: [sensitiveEnv] }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // 4. Read-only browser tools pass Host gate without 'execute' mode; interactive/eval browser tools fail-closed
  const openRes = (await invoke('browser_open', {
    url: 'https://github.com/ATtacK030130/CrossNode',
    idempotency_key: 'open_gh_1',
  })) as { data: { status: string } };
  assert.equal(openRes.data.status, 'succeeded');
  await invoke('browser_tabs', {});
  assert.equal(resourceCalls.length, 2);

  for (const blockedTool of [
    ['browser_action', { browser_id: 'tb_1', action: 'click', selector: 'a', idempotency_key: 'act_1' }],
    ['browser_eval', { browser_id: 'tb_1', expression: 'document.cookie', idempotency_key: 'ev_1' }],
  ] as const) {
    await assert.rejects(
      () => invoke(blockedTool[0], blockedTool[1]),
      (err: { code?: string }) => err.code === 'SCOPE_DENIED',
    );
    await assert.rejects(
      () =>
        host.invoke(writableWorkerToken, {
          protocol_version: '0.1',
          tool: blockedTool[0],
          arguments: blockedTool[1],
        }),
      (err: { code?: string; message?: string }) =>
        err.code === 'SCOPE_DENIED' && Boolean(err.message?.includes('strictly read-only')),
    );
  }
});

test('#48 TaskBrowsers enforces zero-login ephemeral isolation, blocks local/private/cross-origin targets, and hides host tabs', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE conversations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, checkout_id TEXT, deleted_at TEXT);
    CREATE TABLE conversation_turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL);
    CREATE TABLE swarms (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, host_conversation_id TEXT NOT NULL);
    INSERT INTO conversations(id, project_id, checkout_id, deleted_at) VALUES ('conv_main', 'proj_tb', 'primary', NULL);
    INSERT INTO swarms(id, project_id, host_conversation_id) VALUES ('sw_tb', 'proj_tb', 'conv_main');
  `);

  const createdCalls: Array<Record<string, unknown>> = [];
  const closedIds: string[] = [];
  const liveMap = new Map<string, { page: { once: () => void; url: () => string } }>();
  const mockBrowsers = {
    live: liveMap,
    liveState: () => null,
    cleanupPending: () => false,
    prewarmEnabled: () => false,
    nativeAvailable: false,
    ownerProfilesAvailable: true,
    discardStandby: async () => {},
    discardStandbyForProject: async () => {},
    discardStandbyForTarget: async () => {},
    create: async (_host: unknown, p: Record<string, unknown>, _sig: unknown, beforeNav?: () => Promise<void>) => {
      await beforeNav?.();
      createdCalls.push(p);
      db.prepare(
        `INSERT INTO browser_instances(id, project_id, origin, status, created_at, updated_at, navigation_mode, profile_id, restorable, last_url, last_title)
         VALUES (?, 'proj_tb', ?, 'running', datetime('now'), datetime('now'), 'public_web', NULL, 0, ?, 'GitHub')`,
      ).run(String(p.id), new URL(String(p.url)).origin, String(p.url));
      liveMap.set(String(p.id), {
        page: { once: () => {}, url: () => String(p.url) },
      });
    },
    close: async (_host: unknown, id: string) => {
      closedIds.push(id);
      liveMap.delete(id);
      db.prepare(`UPDATE browser_instances SET status='closed' WHERE id=?`).run(id);
    },
    info: (_host: unknown, id: string) => {
      const row = db.prepare(`SELECT * FROM browser_instances WHERE id=?`).get(id) as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        id,
        project_id: 'proj_tb',
        origin: String(row.origin),
        navigation_mode: 'public_web',
        url: String(row.last_url ?? ''),
        title: String(row.last_title ?? ''),
        status: String(row.status),
        active: liveMap.has(id),
      };
    },
  };
  db.exec(`
    CREATE TABLE browser_instances (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      origin TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      navigation_mode TEXT NOT NULL DEFAULT 'public_web',
      owner_persistent INTEGER NOT NULL DEFAULT 0,
      profile_id TEXT,
      restorable INTEGER NOT NULL DEFAULT 0,
      last_url TEXT,
      last_title TEXT
    );
  `);

  const taskBrowsers = new TaskBrowsers(
    db,
    mockBrowsers as never,
    { list: () => [], get: () => { throw new Error('no service'); } } as never,
  );
  t.after(async () => {
    await taskBrowsers.closeFilePreviews();
  });
  const mockHost = {
    closed: false,
    config: { node_id: 'local', workspace: { id: 'proj_tb', root: 'D:/proj' } },
  } as never;

  // Seed an existing host-conversation logged-in tab to ensure the worker can NEVER see or access it
  db.prepare(
    `INSERT INTO browser_instances(id, project_id, origin, status, created_at, updated_at, navigation_mode, profile_id, restorable, last_url, last_title)
     VALUES ('host_tab_1', 'proj_tb', 'https://github.com', 'running', datetime('now'), datetime('now'), 'public_web', 'prof_persist', 1, 'https://github.com/settings', 'Settings')`,
  ).run();
  liveMap.set('host_tab_1', { page: { once: () => {}, url: () => 'https://github.com/settings' } });
  db.prepare(
    `INSERT INTO task_browser_tabs(browser_id, project_id, kind, target_id, service_id, request_hash, created_at, profile_id, owner_session_id, owner_only)
     VALUES ('host_tab_1', 'proj_tb', 'conversation', 'conv_main', '', 'hash_host_1', datetime('now'), 'prof_persist', 'turn_host_1', 0)`,
  ).run();

  const workerGrant: Grant = {
    id: 'grant_w_tb',
    token_hash: '0'.repeat(64),
    session_id: 'sws_worker_tb_1',
    workspace_id: 'proj_tb',
    permission_mode: 'read_only',
    modes: ['read'],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    command_profiles: [],
    visual_origins: [],
    public_web_read: { allowed_origins: ['https://github.com'] },
    swarm: {
      swarm_id: 'sw_tb',
      member_id: 'sm_tb_1',
      member_name: 'web-scout',
      role: 'worker',
      depth: 1,
      unattended: true,
    },
  };

  // Host tab is invisible and inaccessible to worker
  assert.equal(taskBrowsers.canAccess(mockHost, workerGrant, 'host_tab_1'), false);
  const initialList = taskBrowsers.agentList(mockHost, workerGrant);
  assert.equal(initialList.web_enabled, true);
  assert.equal(initialList.tabs.length, 0);

  // Blocked targets: file://, loopback, private IP, persistent profile, unallowed origin
  for (const badArgs of [
    { url: 'file:///D:/proj/index.html', idempotency_key: 'bad_file' },
    { url: 'http://127.0.0.1:5173/', idempotency_key: 'bad_loopback' },
    { url: 'http://localhost:3000/', idempotency_key: 'bad_localhost' },
    { url: 'http://192.168.1.5/', idempotency_key: 'bad_private' },
    { url: 'https://github.com/ATtacK030130', profile_mode: 'project' as const, idempotency_key: 'bad_profile' },
    { url: 'https://example.com/other', idempotency_key: 'bad_origin' },
  ]) {
    await assert.rejects(
      () => taskBrowsers.agentOpen(mockHost, workerGrant, badArgs),
      (err: { code?: string }) => err.code === 'SCOPE_DENIED',
    );
  }

  // Allowed public web open forces ephemeral zero-login, native_view: false, and pinned allowed_public_origins
  const opened = await taskBrowsers.agentOpen(mockHost, workerGrant, {
    url: 'https://github.com/ATtacK030130/CrossNode',
    idempotency_key: 'ok_open_1',
  });
  assert.equal(createdCalls.length, 1);
  assert.equal(createdCalls[0]?.profile_mode, 'ephemeral');
  assert.equal(createdCalls[0]?.profile_id, undefined);
  assert.equal(createdCalls[0]?.native_target, undefined);
  assert.equal(createdCalls[0]?.owner_profile, undefined);
  assert.deepEqual(createdCalls[0]?.allowed_public_origins, ['https://github.com']);
  assert.equal(taskBrowsers.canAccess(mockHost, workerGrant, opened.browser_id), true);

  // Another worker session cannot access this worker's tab
  const otherWorkerGrant: Grant = { ...workerGrant, id: 'grant_w_tb_2', session_id: 'sws_worker_tb_2' };
  assert.equal(taskBrowsers.canAccess(mockHost, otherWorkerGrant, opened.browser_id), false);

  // Session-end cleanup closes only the worker session's ephemeral tab, leaving host_tab_1 untouched
  const closedCount = await taskBrowsers.closeOwnerSessionTabs(mockHost, 'sws_worker_tb_1');
  assert.equal(closedCount, 1);
  assert.deepEqual(closedIds, [opened.browser_id]);
  assert.equal(liveMap.has('host_tab_1'), true);
});

test('#48 SwarmService enforces coordinator-only task grants and auto-reclaims on turn end, workstream completion, and host narrowing', async (t) => {
  const h = createSwarmHarness({ hostPermissionMode: 'auto' });
  t.after(async () => {
    await h.service.close();
    h.db.close();
  });

  h.store.createSwarm({
    swarm_id: 'sw_life',
    project_id: 'proj_1',
    host_conversation_id: 'conv_1',
    title: 'Task Grant Lifecycle',
    initial_prompt: 'Test per-task read-only grants',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    idempotency_key: 'init_life',
    coordinator: {
      agent_profile_id: 'prof_main',
      provider: 'claude',
      node_id: 'local',
      checkout_id: PRIMARY_CHECKOUT_ID,
    },
    authorized_slots: [],
  });

  const coordMember = h.store.getMember('sw_life', SWARM_COORDINATOR_NAME);
  h.store.updateMemberState('sw_life', SWARM_COORDINATOR_NAME, {
    member_state: 'working',
    active_session_id: 'sws_coord_1',
    active_grant_id: 'g_coord',
  });
  const coordGrant: Grant = {
    id: 'g_coord',
    token_hash: '0'.repeat(64),
    session_id: 'sws_coord_1',
    workspace_id: 'proj_1',
    permission_mode: 'auto',
    modes: ['read', 'edit', 'execute'],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    command_profiles: [],
    visual_origins: [],
    swarm: {
      swarm_id: 'sw_life',
      member_id: coordMember.member_id,
      member_name: SWARM_COORDINATOR_NAME,
      role: 'coordinator',
      depth: 0,
      unattended: false,
    },
  };

  // 1. Spawn a read_only worker with single-turn task grant (no workstream_id)
  await h.service.invoke(coordGrant, 'swarm_spawn', {
    idempotency_key: 'spawn_scout_1',
    name: 'scout',
    brief: 'Read external spec and public repo page',
    permission: 'read_only',
    workspace: 'inherit',
    external_read_dirs: ['D:/docs/spec'],
    public_web_origins: ['https://github.com'],
  });

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.dispatched.length, 1);
  const turn1 = h.dispatched[0]!;
  const grant1 = h.grants.get(turn1.grant_id)!;
  assert.deepEqual(grant1.external_read_dirs, ['D:/docs/spec']);
  assert.deepEqual(grant1.public_web_read, { allowed_origins: ['https://github.com'] });
  assert.match(turn1.prompt, /Task-scoped external read-only directory grant active/);
  assert.match(turn1.prompt, /Task-scoped stateless public web read-only grant active/);

  // Negative: worker cannot grant task read-only access via swarm_post
  await assert.rejects(
    () =>
      h.service.invoke(grant1, 'swarm_post', {
        idempotency_key: 'worker_escalate_attempt',
        kind: 'question',
        body: 'Try self-grant',
        mentions: ['scout'],
        public_web_read: true,
      }),
    (err: { code?: string }) => err.code === 'SCOPE_DENIED',
  );

  // Settle turn 1 -> ephemeral session browsers closed & task_read_grant automatically reclaimed!
  await (h.service as any).settleTurn('sw_life', 'scout', turn1.session_id, turn1.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
    final_assistant_text: 'Done task 1',
  });
  assert.ok(h.closedSessionBrowsers.some((entry) => entry.sessionId === turn1.session_id));
  assert.equal(h.store.getMember('sw_life', 'scout').task_read_grant, undefined);

  // Dispatch turn 2 WITHOUT task grant -> defaults back to OFF
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'post_plain_task_2',
    kind: 'directive',
    priority: 'urgent',
    body: 'Check workspace files only',
    mentions: ['scout'],
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.dispatched.length, 2);
  const turn2 = h.dispatched[1]!;
  const grant2 = h.grants.get(turn2.grant_id)!;
  assert.equal(grant2.external_read_dirs, undefined);
  assert.equal(grant2.public_web_read, undefined);
  await (h.service as any).settleTurn('sw_life', 'scout', turn2.session_id, turn2.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
    final_assistant_text: 'Done task 2',
  });

  // 2. Workstream-bound task grant persists while workstream is in_progress, then reclaims on verified
  await h.service.invoke(coordGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_ws_open',
    workstreams: [
      { id: 'ws_research', title: 'External RFC check', owner: 'scout', status: 'in_progress' },
    ],
  });
  await h.service.invoke(coordGrant, 'swarm_post', {
    idempotency_key: 'post_ws_grant',
    kind: 'directive',
    priority: 'urgent',
    body: 'Start RFC check',
    mentions: ['scout'],
    external_read_dirs: ['D:/docs/rfc'],
    public_web_read: true,
    task_workstream_id: 'ws_research',
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(h.dispatched.length, 3);
  const turn3 = h.dispatched[2]!;
  assert.deepEqual(h.grants.get(turn3.grant_id)?.external_read_dirs, ['D:/docs/rfc']);
  await (h.service as any).settleTurn('sw_life', 'scout', turn3.session_id, turn3.grant_id, SWARM_COORDINATOR_NAME, {
    outcome: 'succeeded',
    final_assistant_text: 'Waiting for clarification',
  });
  // Still retained because ws_research is in_progress
  assert.ok(h.store.getMember('sw_life', 'scout').task_read_grant);

  // Host narrowing to read_only strips external_read_dirs immediately while preserving public_web_read
  h.setHostMode('read_only');
  await h.service.enforceHostPermissionNarrowing(
    'conv_1',
    { permission_mode: 'auto', modes: ['read', 'edit', 'execute'] },
    { permission_mode: 'read_only', modes: ['read'] },
  );
  assert.equal(h.store.getMember('sw_life', 'scout').task_read_grant?.external_read_dirs, undefined);
  assert.equal(h.store.getMember('sw_life', 'scout').task_read_grant?.public_web_read, true);

  // Re-activate coordinator under the narrowed read_only mode, then completing ws_research reclaims the remainder
  h.store.updateMemberState('sw_life', SWARM_COORDINATOR_NAME, {
    member_state: 'working',
    active_session_id: 'sws_coord_2',
    active_grant_id: 'g_coord_ro',
  });
  const coordRoGrant: Grant = {
    ...coordGrant,
    id: 'g_coord_ro',
    session_id: 'sws_coord_2',
    permission_mode: 'read_only',
    modes: ['read'],
  };
  await h.service.invoke(coordRoGrant, 'swarm_overview_update', {
    idempotency_key: 'ov_ws_done',
    workstreams: [
      { id: 'ws_research', title: 'External RFC check', owner: 'scout', status: 'verified' },
    ],
  });
  assert.equal(h.store.getMember('sw_life', 'scout').task_read_grant, undefined);
});
