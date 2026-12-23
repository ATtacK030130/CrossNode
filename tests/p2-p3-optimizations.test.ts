import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { sandboxModeForGrant } from '../packages/p0-host/src/sandbox.ts';
import { hash } from '../packages/p0-host/src/hash.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import type { Procedure } from '../packages/coordinator/src/contracts.ts';
import { ExtensionMcpRuntime } from '../packages/extensions/src/mcp-runtime.ts';
import { mcpDefinitionSchema } from '../packages/extensions/src/contracts.ts';

test('P2-2 & P2-3 & P3: 2 MiB batch read, safe .git metadata read, live project settings for .env and host_contained sandbox', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-p2p3-'));
  const fixture = await createFixture(path.join(directory, 'primary'));
  const root = fixture.config.workspace.root;
  const outsideEnv = path.join(directory, '.env');
  await fs.writeFile(outsideEnv, 'OUTSIDE_SECRET=1\n');
  await fs.writeFile(path.join(root, '.env'), 'LOCAL_PORT=3000\n');
  await fs.writeFile(path.join(root, '.env.example'), 'LOCAL_PORT=3000\n');
  await fs.writeFile(path.join(root, 'secret.pem'), 'PRIVATE KEY');
  await fs.writeFile(path.join(root, 'server.key'), 'PRIVATE KEY');
  await fs.writeFile(path.join(root, 'credentials.json'), '{"secret":1}');
  await fs.mkdir(path.join(root, '.git', 'refs', 'heads'), { recursive: true });
  await fs.mkdir(path.join(root, '.git', 'info'), { recursive: true });
  await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
  await fs.writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await fs.writeFile(path.join(root, '.git', 'refs', 'heads', 'main'), '0123456789abcdef\n');
  await fs.writeFile(path.join(root, '.git', 'info', 'exclude'), '*.log\n');
  await fs.writeFile(path.join(root, '.git', 'config'), '[remote "origin"]\n\turl = https://token@example.com/repo.git\n');
  await fs.writeFile(path.join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n');

  // Batch read fixtures: 3 files x 400 KiB = 1.2 MiB (> 512 KiB old limit, < 2 MiB new limit)
  const chunk400k = 'a'.repeat(400 * 1024);
  for (let i = 1; i <= 6; i++) {
    await fs.writeFile(path.join(root, `batch-${i}.txt`), chunk400k);
  }

  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host);
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const rpc = async (method: Procedure, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;

  const token = fixture.token;
  const invokeTool = async (tool: string, args: Record<string, unknown> = {}) =>
    ((await host.invoke(token, { protocol_version: '0.1', tool: tool as any, arguments: args })) as { data: any }).data;

  // 1. P2-2: Batch read > 512 KiB succeeds up to 2 MiB; > 2 MiB fails with updated message
  const batchOk = await invokeTool('files_read', {
    paths: ['batch-1.txt', 'batch-2.txt', 'batch-3.txt'],
  });
  assert.equal(batchOk.files.length, 3);
  await assert.rejects(
    invokeTool('files_read', {
      paths: ['batch-1.txt', 'batch-2.txt', 'batch-3.txt', 'batch-4.txt', 'batch-5.txt', 'batch-6.txt'],
    }),
    (error: any) => error?.code === 'OUTPUT_LIMIT' && /2 MiB/.test(error?.message ?? ''),
  );

  // 2. P2-3: Safe .git metadata direct reads allowed, sensitive .git files & writes & discovery blocked
  const gitHead = await invokeTool('files_read', { paths: ['.git/HEAD'] });
  assert.equal(gitHead.files[0].content, 'ref: refs/heads/main\n');
  const gitRef = await invokeTool('files_read', { paths: ['.git/refs/heads/main'] });
  assert.equal(gitRef.files[0].content, '0123456789abcdef\n');
  const gitExclude = await invokeTool('files_read', { paths: ['.git/info/exclude'] });
  assert.equal(gitExclude.files[0].content, '*.log\n');
  const gitStat = await invokeTool('files_stat', { paths: ['.git/HEAD'] });
  assert.equal(gitStat.entries[0].exists, true);
  await assert.rejects(invokeTool('files_read', { paths: ['.git/config'] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(invokeTool('files_read', { paths: ['.git/hooks/pre-commit'] }), { code: 'SCOPE_DENIED' });
  const gitWrite = await invokeTool('changes_apply', {
    idempotency_key: 'deny-git-write',
    files: [{ path: '.git/HEAD', expected_hash: hash('ref: refs/heads/main\n'), content: 'ref: refs/heads/other\n' }],
  });
  assert.equal(gitWrite.status, 'failed');
  assert.equal(gitWrite.result.error.code, 'SCOPE_DENIED');
  const listedBefore = await invokeTool('files_list', {});
  assert.equal(listedBefore.entries.some((e: any) => e.path === '.git' || e.path.startsWith('.git/')), false);
  assert.equal(listedBefore.entries.some((e: any) => e.path === '.env'), false);
  assert.equal(listedBefore.entries.some((e: any) => e.path === '.env.example'), true);

  // 3. P2-3: .env blocked by default, .env.example allowed; live toggle enables direct .env read/edit
  await assert.rejects(invokeTool('files_read', { paths: ['.env'] }), { code: 'SCOPE_DENIED' });
  const envExample = await invokeTool('files_read', { paths: ['.env.example'] });
  assert.equal(envExample.files[0].content, 'LOCAL_PORT=3000\n');

  const initialProject = await rpc('projects.get', { project_id: fixture.config.workspace.id });
  assert.equal(initialProject.sandbox_mode, null);
  assert.equal(initialProject.allow_project_env_files, false);

  const updatedProject = await rpc('projects.update_settings', {
    project_id: fixture.config.workspace.id,
    sandbox_mode: 'host_contained',
    allow_project_env_files: true,
  });
  assert.equal(updatedProject.sandbox_mode, 'host_contained');
  assert.equal(updatedProject.allow_project_env_files, true);

  // Live effect without reopening host: .env direct read/stat/edit works
  const envRead = await invokeTool('files_read', { paths: ['.env'] });
  assert.equal(envRead.files[0].content, 'LOCAL_PORT=3000\n');
  const envEdit = await invokeTool('changes_apply', {
    idempotency_key: 'edit-env-allowed',
    files: [{ path: '.env', expected_hash: envRead.files[0].hash, content: 'LOCAL_PORT=4000\n' }],
  });
  assert.equal(envEdit.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(root, '.env'), 'utf8'), 'LOCAL_PORT=4000\n');

  // Even when allow_project_env_files=true: blind list/search still skips .env, and external .env / keys stay denied
  const listedAfter = await invokeTool('files_list', {});
  assert.equal(listedAfter.entries.some((e: any) => e.path === '.env'), false);
  const searchAfter = await invokeTool('files_search', { query: 'LOCAL_PORT' });
  assert.equal(searchAfter.matches.some((m: any) => m.path === '.env'), false);
  await assert.rejects(invokeTool('files_read', { paths: [outsideEnv] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(invokeTool('files_read', { paths: ['secret.pem'] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(invokeTool('files_read', { paths: ['server.key'] }), { code: 'SCOPE_DENIED' });
  await assert.rejects(invokeTool('files_read', { paths: ['credentials.json'] }), { code: 'SCOPE_DENIED' });

  // 4. P3: sandboxModeForGrant honors explicit project sandbox_mode even for workspaceJailed Swarm workers
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'linux'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'darwin'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('full_access', undefined, true), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('ask', 'host_contained', false), 'host_contained');
  assert.equal(sandboxModeForGrant('full_access', 'host_contained', true), 'host_contained');
  assert.equal(sandboxModeForGrant('full_access', 'workspace_sandbox', false), 'workspace_sandbox');

  // Resetting sandbox_mode to null restores Auto behavior
  const resetProject = await rpc('projects.update_settings', {
    project_id: fixture.config.workspace.id,
    sandbox_mode: null,
    allow_project_env_files: false,
  });
  assert.equal(resetProject.sandbox_mode, null);
  assert.equal(resetProject.allow_project_env_files, false);
  await assert.rejects(invokeTool('files_read', { paths: ['.env'] }), { code: 'SCOPE_DENIED' });
});

test('P2-4: MCP stdio servers survive >1 MiB stderr without being killed and surface redacted stderr on startup failure', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcp-stderr-'));
  const runtime = new ExtensionMcpRuntime();
  t.after(async () => {
    await runtime.closeAll();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const noisyScript = path.join(dir, 'noisy-mcp.mjs');
  await fs.writeFile(
    noisyScript,
    `import { Server } from ${JSON.stringify(pathToFileURL(path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js')).href)};
import { StdioServerTransport } from ${JSON.stringify(pathToFileURL(path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js')).href)};
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(pathToFileURL(path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/types.js')).href)};
const server = new Server({ name: 'noisy', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: 'spam', description: 'emit >1MiB stderr and reply', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
}));
server.setRequestHandler(CallToolRequestSchema, async () => {
  const chunk = 'LOG_LINE_' + 'x'.repeat(16300) + '\\n';
  for (let i = 0; i < 80; i++) process.stderr.write(chunk); // ~1.3 MiB
  return { content: [{ type: 'text', text: 'still-alive' }] };
});
await server.connect(new StdioServerTransport());
`,
  );

  const crashScript = path.join(dir, 'crash-mcp.mjs');
  await fs.writeFile(
    crashScript,
    `process.stderr.write('BOOT_DIAGNOSTIC_MARKER secret=' + (process.env.TEST_MCP_SECRET ?? '') + '\\n');
process.exit(1);
`,
  );

  const noisyDef = mcpDefinitionSchema.parse({
    kind: 'mcp',
    id: 'noisy-mcp',
    name: 'Noisy MCP',
    node_id: 'local',
    transport: { type: 'stdio', command: process.execPath, args: [noisyScript], cwd: dir },
    allowed_tools: ['spam'],
    trust: 'owner_trusted',
  });
  const first = await runtime.call(noisyDef, 'sess-noisy', 'spam', {});
  assert.equal((first.content[0] as any).text, 'still-alive');
  // Second call proves the >1 MiB stderr did NOT kill the persistent server
  const second = await runtime.call(noisyDef, 'sess-noisy', 'spam', {});
  assert.equal((second.content[0] as any).text, 'still-alive');

  const secretValue = 'SUPER_SECRET_MCP_TOKEN_999';
  const prevEnv = process.env.TEST_MCP_SECRET;
  process.env.TEST_MCP_SECRET = secretValue;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.TEST_MCP_SECRET;
    else process.env.TEST_MCP_SECRET = prevEnv;
  });

  const crashDef = mcpDefinitionSchema.parse({
    kind: 'mcp',
    id: 'crash-mcp',
    name: 'Crash MCP',
    node_id: 'local',
    transport: {
      type: 'stdio',
      command: process.execPath,
      args: [crashScript],
      cwd: dir,
      environment_keys: ['TEST_MCP_SECRET'],
    },
    allowed_tools: ['any'],
    trust: 'owner_trusted',
  });
  await assert.rejects(
    runtime.probe(crashDef),
    (error: any) => {
      const msg = String(error?.message ?? error);
      return msg.includes('BOOT_DIAGNOSTIC_MARKER') && !msg.includes(secretValue);
    },
  );
});
