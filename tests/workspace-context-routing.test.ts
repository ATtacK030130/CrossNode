import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { turnPermissionContext } from '../packages/contracts/src/permissions.ts';
import { contextPolicy, executionPermissionPolicy } from '../packages/contracts/src/context-policy.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import { splitAntigravitySlashPrompt } from '../packages/agent-host/src/antigravity-slash-commands.ts';
import { stripCrossnodePromptContext } from '../packages/agent-host/src/native-title.ts';

const execFileAsync = promisify(execFile);

function runGit(cwd: string, args: string[]) {
  return execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    windowsHide: true,
  });
}

async function callHostTool(
  bridgeConfigFile: string,
  tool: string,
  args: Record<string, unknown>,
) {
  const bridge = JSON.parse(await fs.readFile(bridgeConfigFile, 'utf8')) as {
    endpoint: string;
    token_file: string;
  };
  const token = (await fs.readFile(bridge.token_file, 'utf8')).trim();
  const res = await fetch(`${bridge.endpoint}/v1/invoke`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ protocol_version: '0.1', tool, arguments: args }),
  });
  const body = (await res.json()) as Record<string, any>;
  return { status: res.status, body: body.ok ? (body.result as Record<string, any>) : body };
}

test('workspace_info reports project_name, workspace_root, and worktree primary_workspace_root', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-workspace-info-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  await fs.writeFile(path.join(f.root, 'README.md'), '# primary\n', 'utf8');
  await runGit(f.root, ['init', '-b', 'main']);
  await runGit(f.root, ['config', 'user.name', 'Crossnode Test']);
  await runGit(f.root, ['config', 'user.email', 'test@example.invalid']);
  await runGit(f.root, ['add', '.']);
  await runGit(f.root, ['commit', '-m', 'initial']);

  const host = await Host.open(f.config);
  await host.listen();
  let backend: Backend | undefined;
  t.after(async () => {
    await backend?.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  // Standalone Host falls back to workspace folder basename when no Coordinator projectName is wired.
  assert.equal(host.resolvedProjectName(), path.basename(f.root));

  backend = new Backend(host);

  const call = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  // Register a second project whose display name differs from its directory basename.
  const secondRoot = path.join(directory, 'repo-dir');
  await fs.mkdir(secondRoot, { recursive: true });
  await fs.writeFile(path.join(secondRoot, 'index.ts'), 'export const ok = true;\n', 'utf8');
  await runGit(secondRoot, ['init', '-b', 'main']);
  await runGit(secondRoot, ['config', 'user.name', 'Crossnode Test']);
  await runGit(secondRoot, ['config', 'user.email', 'test@example.invalid']);
  await runGit(secondRoot, ['add', '.']);
  await runGit(secondRoot, ['commit', '-m', 'init second']);

  const reg = await call('projects.register', {
    id: 'proj-work-alias',
    name: 'work-display-name',
    root: secondRoot,
  });
  const realSecondRoot = await fs.realpath(secondRoot);
  assert.equal(reg.id, 'proj-work-alias');

  const primaryGrant = await call('grants.issue', {
    project_id: 'proj-work-alias',
    session_id: 'sess-primary',
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    command_profiles: [],
    approval_tools: [],
  });

  const primaryInfo = await callHostTool(primaryGrant.bridge_config_file, 'workspace_info', {});
  assert.equal(primaryInfo.status, 200, JSON.stringify(primaryInfo.body));
  assert.equal(primaryInfo.body.data.project_name, 'work-display-name');
  assert.equal(primaryInfo.body.data.workspace_root, realSecondRoot);
  assert.equal(primaryInfo.body.data.primary_workspace_root, undefined);
  assert.equal(primaryInfo.body.data.checkout_id, 'primary');

  // Create a managed worktree checkout and verify workspace_info distinguishes active vs primary roots.
  const wt = await call('workspaces.create', {
    project_id: 'proj-work-alias',
    id: 'wt-feature',
    root: path.join(directory, 'wt-feature'),
    create_branch: true,
  });
  const realWtRoot = await fs.realpath(wt.code_root);

  const wtGrant = await call('grants.issue', {
    project_id: 'proj-work-alias',
    session_id: 'sess-wt',
    checkout_id: 'wt-feature',
    permission_mode: 'full_access',
    modes: ['read', 'edit', 'execute'],
    command_profiles: [],
    approval_tools: [],
  });

  const wtInfo = await callHostTool(wtGrant.bridge_config_file, 'workspace_info', {});
  assert.equal(wtInfo.status, 200, JSON.stringify(wtInfo.body));
  assert.equal(wtInfo.body.data.project_name, 'work-display-name');
  assert.equal(wtInfo.body.data.workspace_root, realWtRoot);
  assert.equal(wtInfo.body.data.primary_workspace_root, realSecondRoot);
  assert.equal(wtInfo.body.data.checkout_id, 'wt-feature');
  assert.equal(wtInfo.body.data.checkout_kind, 'managed_worktree');
});

test('turnPermissionContext includes workspace identity and remote topology while staying compatible with slash splitting and title stripping', () => {
  const remoteCtx = turnPermissionContext(
    { permission_mode: 'full_access', modes: ['read', 'edit', 'execute'], approval_tools: [] },
    {
      project_name: 'work',
      workspace_root: 'D:\\PythonCode\\Agent\\work',
      execution_node_platform: 'win32',
      agent_host_is_remote: true,
      agent_cwd_is_workspace: false,
      checkout_id: 'primary',
    },
  );
  assert.doesNotMatch(remoteCtx, /\p{Script=Han}/u);
  const lines = remoteCtx.trim().split('\n');
  assert.equal(lines[0], '[Crossnode current-turn authorization]');
  const parsed = JSON.parse(lines[1]);
  assert.equal(parsed.project_name, 'work');
  assert.equal(parsed.workspace_root, 'D:\\PythonCode\\Agent\\work');
  assert.equal(parsed.execution_node_platform, 'win32');
  assert.equal(parsed.agent_host_is_remote, true);
  assert.equal(parsed.agent_cwd_is_workspace, false);
  assert.equal(parsed.checkout_id, undefined);
  assert.match(remoteCtx, /NOT in this Agent process working directory/);
  assert.match(remoteCtx, /do not use native Bash\/Read\/Glob\/LS on the Agent host/);
  assert.match(remoteCtx, /rather than inferring them from user screenshots/);

  // Non-primary checkout includes checkout_id; local native cwd omits remote directory warning.
  const localWtCtx = turnPermissionContext(
    { permission_mode: 'full_access', modes: ['read', 'edit', 'execute'], approval_tools: [] },
    {
      project_name: 'work',
      workspace_root: 'D:\\PythonCode\\Agent\\wt-1',
      execution_node_platform: 'win32',
      agent_host_is_remote: false,
      agent_cwd_is_workspace: true,
      checkout_id: 'wt-1',
    },
  );
  const localParsed = JSON.parse(localWtCtx.trim().split('\n')[1]);
  assert.equal(localParsed.checkout_id, 'wt-1');
  assert.equal(localParsed.agent_host_is_remote, false);
  assert.equal(localParsed.agent_cwd_is_workspace, true);
  assert.doesNotMatch(localWtCtx, /NOT in this Agent process working directory/);
  assert.match(localWtCtx, /Verify actual workspace contents with files_list or files_search/);

  // Compatibility with Antigravity slash splitting and native title stripping.
  const blocks = splitAntigravitySlashPrompt('/boost improve steps UI' + remoteCtx);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].text, '/boost improve steps UI');
  assert.ok(blocks[1].text.startsWith('[Crossnode current-turn authorization]\n'));
  assert.equal(
    stripCrossnodePromptContext('Improve Crossnode steps UI' + remoteCtx).trim(),
    'Improve Crossnode steps UI',
  );
});

test('Claude, DSH, and shared context policy forbid remote-host scanning and screenshot workspace guessing', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-prompt-routing-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const mcpConfig = path.join(root, 'mcp.json');
  const bridgeConfig = path.join(root, 'bridge.json');
  await fs.writeFile(
    bridgeConfig,
    JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: path.join(root, 'unused.token') }),
  );
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['fixture-bridge.mjs'],
          env: { CROSSNODE_BRIDGE_CONFIG: bridgeConfig },
        },
      },
    }),
  );

  assert.doesNotMatch(contextPolicy, /\p{Script=Han}/u);
  assert.match(executionPermissionPolicy, /project_name, workspace_root/);
  assert.match(
    executionPermissionPolicy,
    /Verify what files exist in the current workspace using files_list or files_search/,
  );

  const claudeArgs = claudeLaunchSpec({
    mcpConfig,
    nativeControls: { provider: 'claude', permission_mode: 'bypassPermissions' },
  }).args;
  const claudePrompt = claudeArgs[claudeArgs.indexOf('--append-system-prompt') + 1];
  assert.doesNotMatch(claudePrompt, /\p{Script=Han}/u);
  assert.match(claudePrompt, /different computer/);
  assert.match(claudePrompt, /agent_cwd_is_workspace is false/);
  assert.match(claudePrompt, /Never infer the current workspace contents from user screenshots/);

  const dshServer = path.join(root, 'dsh-server.mjs');
  await fs.writeFile(dshServer, 'export class HarnessSdkJsonRpcServer {}\n', 'utf8');
  const profile = await prepareDshProfile({
    cwd: root,
    mcpConfig,
    nativeControls: { provider: 'dsh', sandbox_mode: 'danger-full-access' },
    controlModules: {
      server: dshServer,
      protocol: dshServer,
      tokenMeter: dshServer,
      compaction: dshServer,
      nativePermissions: { sandboxPolicy: dshServer, approval: dshServer, plugins: [] },
    },
    dsh: {
      home: path.join(root, 'dsh'),
      profile: 'crossnode',
      provider: 'deepseek-official',
      patches: [],
    },
  });
  try {
    const rows = JSON.parse(
      await fs.readFile(path.join(profile.home, 'profiles', profile.profile, 'cordis.patch.yml'), 'utf8'),
    )[0].insert;
    const system = rows.find((row: { id: string }) => row.id === 'system-prompt');
    assert.doesNotMatch(system.config.personaPrefix, /\p{Script=Han}/u);
    assert.match(system.config.personaPrefix, /agent_cwd_is_workspace is false/);
    assert.match(system.config.personaPrefix, /rather than inferring them from user screenshots/);
  } finally {
    await profile.release();
  }

  // Verify live MCP bridge advertises project_name & workspace_root in workspace_info and instructions.
  const client = new Client({ name: 'workspace-context-routing-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url))],
    env: { CROSSNODE_BRIDGE_CONFIG: bridgeConfig },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    assert.match(client.getInstructions()!, /project_name, workspace_root/);
    const tools = await client.listTools();
    const workspaceInfoTool = tools.tools.find((tool) => tool.name === 'workspace_info');
    assert.ok(workspaceInfoTool?.description);
    assert.match(workspaceInfoTool.description, /project_name, workspace_root/);
    assert.match(workspaceInfoTool.description, /permission_mode, and node_command/);
    assert.doesNotMatch(workspaceInfoTool.description, /\p{Script=Han}/u);
  } finally {
    await client.close();
  }
});
