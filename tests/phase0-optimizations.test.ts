import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { DatabaseSync } from 'node:sqlite';
import { filterAgentToolNames, parseToolScope, type ToolScope } from '../packages/contracts/src/tool-scope.ts';
import { RuntimeBridgeGate } from '../packages/agent-host/src/runtime-bridge-gate.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { gitStatus } from '../packages/p0-host/src/git.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { windowsExecution } from '../packages/p0-host/src/windows-executor.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';

const run = promisify(execFile);

function baseScope(overrides: Partial<ToolScope> = {}): ToolScope {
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
    has_artifacts: false,
    ...overrides,
  };
}

test('filterAgentToolNames hides inapplicable tools by role, permissions, and capabilities', () => {
  const solo = filterAgentToolNames(baseScope());
  assert.ok(solo.includes('files_read'));
  assert.ok(solo.includes('changes_apply'));
  assert.ok(solo.includes('commands_exec'));
  assert.ok(!solo.some((n) => n.startsWith('team_')), 'solo session omits all 11 team tools');
  assert.ok(!solo.includes('host_conversation_read'));
  assert.ok(!solo.includes('call_result_read'));
  assert.ok(!solo.includes('commands_start'));
  assert.ok(!solo.includes('visual_capture'));
  assert.ok(!solo.includes('artifacts_read'));
  assert.ok(!solo.includes('artifacts_save'));
  assert.ok(!solo.includes('mcp_call'));

  const readOnly = filterAgentToolNames(baseScope({ permission_mode: 'read_only', modes: ['read'], command_execution_available: false, has_artifacts: true }));
  assert.ok(readOnly.includes('files_read'));
  assert.ok(readOnly.includes('artifacts_read'));
  assert.ok(!readOnly.includes('artifacts_save'));
  assert.ok(!readOnly.includes('changes_apply'));
  assert.ok(!readOnly.includes('commands_exec'));
  assert.ok(!readOnly.includes('browser_open'));
  assert.ok(!readOnly.includes('skills_install'));

  const plan = filterAgentToolNames(baseScope({ has_artifacts: true }), { mode: 'plan' });
  assert.ok(plan.includes('files_read'));
  assert.ok(plan.includes('artifacts_read'));
  assert.ok(!plan.includes('artifacts_save'));
  assert.ok(!plan.includes('changes_apply'));
  assert.ok(!plan.includes('commands_exec'));

  assert.deepEqual(filterAgentToolNames(baseScope(), { disableTools: true }), []);

  const member = filterAgentToolNames(baseScope({ team_role: 'member' }));
  assert.ok(member.includes('team_status'));
  assert.ok(member.includes('team_report'));
  assert.ok(!member.includes('team_assign'));
  assert.ok(!member.includes('team_cancel_job'));
  assert.ok(!member.includes('team_request_review'));
  assert.ok(!member.includes('team_interjection_acknowledge'));

  const supervisor = filterAgentToolNames(baseScope({ team_role: 'supervisor' }));
  assert.ok(supervisor.includes('team_assign'));
  assert.ok(supervisor.includes('team_request_review'));

  const sidecar = filterAgentToolNames(baseScope({ is_call_sidecar: true }));
  assert.ok(sidecar.includes('host_conversation_read'));
  assert.ok(!sidecar.includes('call_result_read'));

  const withExtras = filterAgentToolNames(
    baseScope({
      has_calls: true,
      has_command_profiles: true,
      has_mcp_extensions: true,
      has_visual_origins: true,
      has_artifacts: true,
    }),
  );
  for (const expected of ['call_result_read', 'commands_start', 'mcp_call', 'visual_capture', 'artifacts_read', 'artifacts_save'] as const) {
    assert.ok(withExtras.includes(expected), `expected ${expected}`);
  }

  assert.equal(parseToolScope({ version: 2 }), null);
  assert.deepEqual(parseToolScope(baseScope()), baseScope());
});

test('MCP bridge dynamically filters built-in tools via RuntimeBridgeGate tool_scope', { timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-tool-scope-'));
  let currentScope: ToolScope = baseScope();
  const host = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.tool === 'extensions_list') {
      res.end(JSON.stringify({ ok: true, result: { data: { snapshot_hash: 's1', extensions: [], total: 0, next_offset: 0, complete: true } } }));
      return;
    }
    if (body.tool === 'workspace_info') {
      res.end(JSON.stringify({ ok: true, result: { data: { tool_scope: currentScope } } }));
      return;
    }
    res.end(JSON.stringify({ ok: true, result: { data: {} } }));
  });
  await new Promise<void>((r) => host.listen(0, '127.0.0.1', r));
  const addr = host.address();
  assert(addr && typeof addr !== 'string');
  const mcp = path.join(directory, 'source.json');
  const token = path.join(directory, 'token');
  const bridge = path.join(directory, 'bridge.json');
  await fs.writeFile(token, 'a'.repeat(40));
  await fs.writeFile(bridge, JSON.stringify({ endpoint: `http://127.0.0.1:${addr.port}`, token_file: token }));
  await fs.writeFile(mcp, JSON.stringify({
    mcpServers: { crossnode: { command: process.execPath, args: [path.resolve('packages/mcp-bridge/src/main.ts')], env: { CROSSNODE_BRIDGE_CONFIG: bridge } } },
  }));
  const gate = await RuntimeBridgeGate.open(directory, mcp);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('packages/mcp-bridge/src/main.ts')],
    env: {
      ...(process.env as Record<string, string>),
      CROSSNODE_BRIDGE_CONFIG: gate.bridgeConfig,
      CROSSNODE_GATE_WAIT: '1',
      CROSSNODE_TOOL_CATALOG_SIGNAL: gate.catalogSignalFile,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'scope-test', version: '1' });
  let notify!: () => void;
  const resetNotify = () => new Promise<void>((resolve) => { notify = resolve; });
  let changed = resetNotify();
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => notify());
  t.after(async () => {
    await client.close();
    await transport.close();
    await gate.close();
    host.closeAllConnections();
    await new Promise<void>((r) => host.close(() => r()));
    await fs.rm(directory, { recursive: true });
  });

  await client.connect(transport);
  await gate.activate(mcp, new AbortController().signal);
  await Promise.race([changed, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('missing listChanged')), 3000))]);
  const soloNames = (await client.listTools()).tools.map((x) => x.name);
  assert.ok(soloNames.includes('files_read'));
  assert.ok(soloNames.includes('commands_exec'));
  assert.ok(!soloNames.some((n) => n.startsWith('team_')));
  assert.ok(!soloNames.includes('host_conversation_read'));
  assert.ok(!soloNames.includes('commands_start'));

  await gate.deactivate();
  changed = resetNotify();
  currentScope = baseScope({ team_role: 'member' });
  await gate.activate(mcp, new AbortController().signal);
  await Promise.race([changed, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('missing listChanged 2')), 3000))]);
  const memberNames = (await client.listTools()).tools.map((x) => x.name);
  assert.ok(memberNames.includes('team_status'));
  assert.ok(!memberNames.includes('team_assign'));

  await gate.deactivate();
  changed = resetNotify();
  await gate.activate(mcp, new AbortController().signal, { mode: 'plan' });
  await Promise.race([changed, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('missing listChanged 3')), 3000))]);
  const planNames = (await client.listTools()).tools.map((x) => x.name);
  assert.ok(planNames.includes('files_read'));
  assert.ok(!planNames.includes('changes_apply'));
  assert.ok(!planNames.includes('commands_exec'));

  await gate.deactivate();
  changed = resetNotify();
  await gate.activate(mcp, new AbortController().signal, { disableTools: true });
  await Promise.race([changed, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('missing listChanged 4')), 3000))]);
  assert.deepEqual((await client.listTools()).tools, []);
});

test('rules_read accepts root dot paths while still rejecting traversal', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-rules-dot-'));
  t.after(async () => fs.rm(dir, { recursive: true }));
  await fs.writeFile(path.join(dir, 'AGENTS.md'), 'Root rule\n');
  const files = await Files.open(dir);
  for (const input of ['', '.', './', '.\\']) {
    const result = await files.rules(input);
    assert.deepEqual(result.rules.map((r) => r.path), ['AGENTS.md'], `input=${JSON.stringify(input)}`);
  }
  await assert.rejects(files.rules('../outside.txt'), { code: 'SCOPE_DENIED' });
});

test('gitStatus enforces entry cap and reports external repository root', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-git-cap-'));
  t.after(async () => fs.rm(root, { recursive: true }));
  await run('git', ['init'], { cwd: root, windowsHide: true });
  const sub = path.join(root, 'sub');
  await fs.mkdir(sub);
  for (let i = 0; i < 8; i++) {
    await fs.writeFile(path.join(sub, `file-${i}.txt`), `content-${i}\n`);
  }
  const files = await Files.open(sub);
  const status = await gitStatus(files, 3);
  assert.equal(status.entries.length, 3);
  assert.equal(status.truncated, true);
  assert.equal(status.omitted_paths, 5);
  assert.equal(status.repository_root_outside_workspace, true);
});

test('ManagedExtensions.prompt stays compact while preserving header contract', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const svc = new ManagedExtensions(db, new ExtensionRegistry(db));
  const emptyPrompt = svc.prompt({
    schema_version: 1,
    snapshot_hash: 'h',
    context: { project_id: 'p', session_id: 's', provider: 'claude', agent_profile_id: 'a', disabled_extension_ids: [] },
    extensions: [],
    bindings: [],
    denied_ids: [],
  });
  assert.ok(emptyPrompt.startsWith('\n\n[Workstation-assigned extensions]\n[]\n'));
  assert.ok(emptyPrompt.length < 450, `empty prompt should stay compact, got ${emptyPrompt.length}`);
});

test(
  'Hardened Windows executor enforces ActiveProcessLimit in command mode',
  { skip: process.platform !== 'win32', timeout: 20000 },
  async () => {
    let stdout = '';
    const env = { ...commandEnvironment(), CROSSNODE_JOB_MAX_PROCESSES: '1' };
    const script = `
      const { spawnSync } = require('node:child_process');
      const r = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true });
      console.log(JSON.stringify({ status: r.status, error: r.error?.code ?? null }));
    `;
    const runExec = windowsExecution(process.execPath, ['-e', script], process.cwd(), env, (stream, data) => {
      if (stream === 'stdout') stdout += data.toString('utf8');
    });
    await new Promise((resolve) => runExec.child.once('close', resolve));
    assert.equal(runExec.error, null);
    assert.equal(runExec.exitCode, 0);
    const parsed = JSON.parse(stdout.trim());
    assert.ok(parsed.error !== null || parsed.status !== 0, 'Job ActiveProcessLimit=1 must block child spawn');
  },
);
