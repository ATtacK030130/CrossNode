import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { procedures } from '../packages/coordinator/src/contracts.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { applicationDataDirectory } from '../packages/platform/src/paths.ts';
import { isConversationItemId } from '../packages/workbench/src/lib-conversation-id.ts';
import { createFixture } from '../scripts/fixture.ts';
import {
  classifyOperatorWebhookEvent,
  createInProcessOperatorExecutor,
  executeOperatorTool,
  handleOperatorMcpHttpRequest,
  isOperatorReadOnlyRpc,
  isSwarmRoundStandby,
  LazyOperatorClient,
  listOperatorTools,
  newOperatorConversationId,
  OPERATOR_WEBHOOK_EVENTS,
  OperatorDiscoveryError,
  OperatorHttpClient,
  OperatorRpcError,
  resolveOperatorConnection,
  runOperatorCli,
} from '../plugins/operator/lib/index.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO_OPERATOR_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'operator');
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface OperatorPluginStatus {
  enabled: boolean;
  listening: boolean;
  endpoint: string | null;
  port: number | null;
  mcp_http_url: string | null;
  rpc_url: string | null;
  events_url: string | null;
  plugin_dir: string;
  data_dir: string;
  node_command: string;
  mcp_stdio_script: string;
  cli_script: string;
  skill_path: string;
  endpoint_file: string;
  state_endpoint_file: string;
  credentials_file: string;
  init_error: string | null;
  active_streams: number;
  default_token: {
    id: string;
    name: string;
    prefix: string;
    created_at: string;
    last_used_at: string | null;
  } | null;
  tokens: Array<{
    id: string;
    name: string;
    prefix: string;
    is_default_local: boolean;
    created_at: string;
    last_used_at: string | null;
    revoked_at: string | null;
  }>;
  webhook: {
    enabled: boolean;
    url: string;
    has_secret: boolean;
    auth_header_name: string;
    has_auth_header_value: boolean;
    events: string[];
    last_delivery: {
      event_kind: string;
      sent_at: string;
      ok: boolean;
      status_code: number | null;
      error: string | null;
    } | null;
  };
  recent_activity: Array<{
    id: string;
    timestamp: string;
    token_id: string;
    token_name: string;
    channel: 'MCP' | 'RPC';
    method: string;
    summary: string;
    ok: boolean;
    error_code: string | null;
  }>;
  stats: {
    total_requests: number;
    total_writes: number;
    last_request_at: string | null;
  };
}

const pause = (ms = 25) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitUntil(predicate: () => unknown | Promise<unknown>, label: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) {
      assert.fail(`Timed out waiting for: ${label}`);
    }
    await pause(25);
  }
}

async function prepareOperatorPluginDir(tempDir: string): Promise<string> {
  if (existsSync(path.join(REPO_OPERATOR_PLUGIN_DIR, 'plugin.json'))) {
    return REPO_OPERATOR_PLUGIN_DIR;
  }
  const staged = path.join(tempDir, 'operator-plugin-staged');
  await fs.cp(REPO_OPERATOR_PLUGIN_DIR, staged, { recursive: true });
  await fs.writeFile(
    path.join(staged, 'plugin.json'),
    JSON.stringify(
      {
        id: 'operator',
        name: '外部接管',
        version: '1.0.0',
        description: 'Local 127.0.0.1 Operator Bridge plugin for Crossnode.',
      },
      null,
      2,
    ),
    'utf8',
  );
  return staged;
}

async function setupHostWithBackend(t: TestContext) {
  const closers: Array<() => Promise<unknown>> = [];
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-operator-plugin-'));
  t.after(async () => {
    for (const close of closers.reverse()) {
      await close();
    }
    const resolved = await fs.realpath(tempDir);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  const fixture = await createFixture(path.join(tempDir, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  closers.push(() => host.close());

  const backend = new Backend(host);
  closers.push(() => backend.close());

  const call = async <T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    requestId: string = randomUUID(),
  ): Promise<T> => {
    const res = (await backend.invoke({
      api_version: '1',
      request_id: requestId,
      method,
      params,
    })) as { data: T };
    return res.data;
  };

  return { tempDir, fixture, host, backend, call, closers };
}

test('E2E Host.open + plugins.install: status contract, p0-host credentials guard, Origin/Bearer/pause auth, active stream severance, reload port persistence, and unload cleanup', async (t) => {
  const env = await setupHostWithBackend(t);
  const pluginSource = await prepareOperatorPluginDir(env.tempDir);

  const realGlobalEndpointFile = path.join(applicationDataDirectory(), 'operator-endpoint.json');
  const hadRealGlobalBefore = existsSync(realGlobalEndpointFile);
  const realGlobalBytesBefore = hadRealGlobalBefore
    ? await fs.readFile(realGlobalEndpointFile, 'utf8')
    : null;

  const installed = await env.call<{
    id: string;
    host: string;
    enabled: boolean;
    error: string | null;
  }>('plugins.install', { source: pluginSource });

  assert.equal(installed.id, 'operator');
  assert.equal(installed.host, 'running', installed.error ?? undefined);
  assert.equal(installed.enabled, true);
  assert.equal(installed.error, null);

  const callHost = <T = OperatorPluginStatus>(
    method: string,
    params: Record<string, unknown> = {},
  ) => env.call<T>('plugins.call', { id: 'operator', method, params });

  // 1. Verify full OperatorPluginStatus contract shape
  const status = await callHost<OperatorPluginStatus>('status');
  assert.equal(status.enabled, true);
  assert.equal(status.listening, true);
  assert.equal(status.init_error, null);
  assert.ok(status.port && status.port > 0);
  assert.equal(status.endpoint, `http://127.0.0.1:${status.port}`);
  assert.equal(status.mcp_http_url, `${status.endpoint}/api/v1/operator/mcp`);
  assert.equal(status.rpc_url, `${status.endpoint}/api/v1/rpc`);
  assert.equal(status.events_url, `${status.endpoint}/api/v1/events`);
  assert.equal(status.active_streams, 0);
  assert.ok(status.default_token);
  assert.equal(status.tokens.length, 1);
  assert.equal(status.tokens[0]?.is_default_local, true);
  assert.deepEqual(status.webhook.events, [...OPERATOR_WEBHOOK_EVENTS]);
  assert.equal(existsSync(status.endpoint_file), true);
  assert.equal(existsSync(status.state_endpoint_file), true);
  assert.equal(existsSync(status.credentials_file), true);
  assert.equal(existsSync(path.join(status.data_dir, 'operator.sqlite')), true);

  // Verify temp stateDir never pollutes real host appDataDir discovery file
  if (!hadRealGlobalBefore) {
    assert.equal(existsSync(realGlobalEndpointFile), false);
  } else {
    assert.equal(await fs.readFile(realGlobalEndpointFile, 'utf8'), realGlobalBytesBefore);
  }

  // Verify SQLite stores SHA-256 hash rather than plaintext token
  const revealed = await callHost<{ token: string | null }>('reveal_local_token');
  assert.ok(revealed.token && revealed.token.startsWith('cn_op_'));
  const sqlite = new DatabaseSync(path.join(status.data_dir, 'operator.sqlite'));
  try {
    const row = sqlite
      .prepare('SELECT token_hash, token_prefix FROM tokens WHERE id=?')
      .get(status.default_token!.id) as { token_hash: string; token_prefix: string };
    assert.notEqual(row.token_hash, revealed.token);
    assert.equal(row.token_hash.length, 64);
    assert.equal(row.token_prefix, revealed.token!.slice(0, 12));
  } finally {
    sqlite.close();
  }

  // 2. Bidirectional p0-host sensitivity test: credentials.operator.json blocked, ordinary file allowed
  const wsCheckDir = path.join(env.tempDir, 'ws-cred-guard');
  await fs.mkdir(path.join(wsCheckDir, 'plugin-data', 'operator'), { recursive: true });
  await fs.writeFile(
    path.join(wsCheckDir, 'plugin-data', 'operator', 'credentials.operator.json'),
    await fs.readFile(status.credentials_file, 'utf8'),
    'utf8',
  );
  await fs.writeFile(
    path.join(wsCheckDir, 'plugin-data', 'operator', 'operator-endpoint.json'),
    await fs.readFile(status.endpoint_file, 'utf8'),
    'utf8',
  );
  const wsFiles = await Files.open(wsCheckDir);
  await assert.rejects(
    () => wsFiles.read('plugin-data/operator/credentials.operator.json'),
    (err: unknown) => (err as { code?: string })?.code === 'SCOPE_DENIED',
  );
  await assert.rejects(
    () => wsFiles.readExternal(status.credentials_file),
    (err: unknown) => (err as { code?: string })?.code === 'SCOPE_DENIED',
  );
  const allowedDiscoveryRead = await wsFiles.read('plugin-data/operator/operator-endpoint.json');
  assert.ok(allowedDiscoveryRead.content.includes(status.endpoint!));

  // 3. Zero-config auto-discovery from stateDir (and fallback to plugin-data/operator/operator-endpoint.json)
  const discovered = await resolveOperatorConnection({ stateDir: env.fixture.config.state_dir });
  assert.equal(discovered.endpoint, status.endpoint);
  assert.equal(discovered.token, revealed.token);
  assert.equal(discovered.mcpHttpUrl, status.mcp_http_url);

  // 4. Bidirectional Origin & Bearer auth checks
  const noAuthRes = await fetch(status.rpc_url!, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ api_version: '1', request_id: 'r1', method: 'projects.list', params: {} }),
  });
  assert.equal(noAuthRes.status, 401);
  assert.deepEqual(await noAuthRes.json(), {
    error: {
      code: 'AUTH_REQUIRED',
      message: 'Invalid or missing Operator Bearer token.',
    },
  });

  const crossOriginRes = await fetch(status.rpc_url!, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${discovered.token}`,
      origin: 'https://malicious.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ api_version: '1', request_id: 'r2', method: 'projects.list', params: {} }),
  });
  assert.equal(crossOriginRes.status, 403);
  assert.deepEqual(await crossOriginRes.json(), {
    error: {
      code: 'ORIGIN_DENIED',
      message: 'Cross-origin browser request denied.',
    },
  });

  const sameLoopbackOriginRes = await fetch(`${status.endpoint}/rpc`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${discovered.token}`,
      origin: `http://localhost:${status.port}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ api_version: '1', request_id: 'r3', method: 'projects.list', params: {} }),
  });
  assert.equal(sameLoopbackOriginRes.status, 200);
  const sameOriginPayload = (await sameLoopbackOriginRes.json()) as {
    ok: boolean;
    data: Array<{ id: string }>;
  };
  assert.equal(sameOriginPayload.ok, true);
  assert.ok(sameOriginPayload.data.length >= 1);

  // 5. /api/v1/schema (and /schema) exposes all 388 Owner RPC JSON Schemas
  const httpClient = new OperatorHttpClient({
    endpoint: discovered.endpoint,
    token: discovered.token,
  });
  const schemaDoc = await httpClient.getSchema();
  const procNames = Object.keys((schemaDoc.procedures as Record<string, unknown>) ?? {});
  assert.equal(procNames.length, 388);
  assert.ok(procNames.includes('plugins.install'));
  assert.ok(procNames.includes('swarm.start'));

  // 6. Streamable HTTP MCP (/api/v1/operator/mcp and /mcp) + RPC escape hatch + Activity Ledger
  const mcpInit = await fetch(`${status.endpoint}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${discovered.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'grok', version: '1' } },
    }),
  });
  assert.equal(mcpInit.status, 200);

  const mcpNotif = await fetch(status.mcp_http_url!, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${discovered.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(mcpNotif.status, 202);

  const mcpGet = await fetch(status.mcp_http_url!, {
    method: 'GET',
    headers: { authorization: `Bearer ${discovered.token}` },
  });
  assert.equal(mcpGet.status, 405);

  const mcpDelete = await fetch(status.mcp_http_url!, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${discovered.token}` },
  });
  assert.equal(mcpDelete.status, 204);

  const mcpEscapeRes = await fetch(status.mcp_http_url!, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${discovered.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'cn_rpc_call',
        arguments: {
          method: 'memory.upsert',
          params: {
            scope_kind: 'global',
            slug: 'operator-plugin-e2e',
            title: 'Operator Plugin Memory',
            summary: 'Verified Owner RPC write through plugin HTTP MCP.',
            content: 'Full Owner RPC pass-through works.',
            idempotency_key: 'op_plugin_mem_001',
          },
        },
      },
    }),
  });
  assert.equal(mcpEscapeRes.status, 200);
  const mcpEscapeJson = (await mcpEscapeRes.json()) as {
    result?: { isError?: boolean };
  };
  assert.notEqual(mcpEscapeJson.result?.isError, true);

  // Verify RPC error preserves code, message, and rejected outcome, and records failed write
  await assert.rejects(
    () =>
      httpClient.invokeRpc('conversations.archive', {
        project_id: 'no_such_project',
        conversation_id: 'no_such_conv',
      }),
    (err: unknown) => {
      assert.ok(err instanceof OperatorRpcError);
      assert.equal(err.outcome, 'rejected');
      return true;
    },
  );

  const afterWritesStatus = await callHost<OperatorPluginStatus>('status');
  assert.ok(afterWritesStatus.stats.total_requests >= 5);
  assert.ok(afterWritesStatus.stats.total_writes >= 2);
  assert.ok(
    afterWritesStatus.recent_activity.some(
      (a) => a.method === 'memory.upsert' && a.channel === 'MCP' && a.ok === true,
    ),
  );
  assert.ok(
    afterWritesStatus.recent_activity.some(
      (a) => a.method === 'conversations.archive' && a.channel === 'RPC' && a.ok === false && Boolean(a.error_code),
    ),
  );

  const clearedStatus = await callHost<OperatorPluginStatus>('clear_activity');
  assert.equal(clearedStatus.recent_activity.length, 0);

  // 7. Named token issuance, SSE active stream tracking, and instant stream severance on revoke & pause
  const issuedNamed = await callHost<{
    id: string;
    name: string;
    prefix: string;
    token: string;
    status: OperatorPluginStatus;
  }>('create_token', { name: 'Mobile Grok Relay' });
  assert.equal(issuedNamed.name, 'Mobile Grok Relay');
  assert.ok(issuedNamed.token.startsWith('cn_op_'));
  assert.equal(issuedNamed.status.tokens.length, 2);

  const sseAbort1 = new AbortController();
  const sseRes1 = await fetch(`${status.endpoint}/api/v1/system-events?after=0`, {
    headers: { authorization: `Bearer ${issuedNamed.token}` },
    signal: sseAbort1.signal,
  });
  assert.equal(sseRes1.status, 200);
  await waitUntil(async () => (await callHost<OperatorPluginStatus>('status')).active_streams === 1, 'SSE active_streams=1');

  const reader1 = sseRes1.body!.getReader();
  const afterRevoke = await callHost<OperatorPluginStatus>('revoke_token', { id: issuedNamed.id });
  assert.equal(afterRevoke.tokens.length, 1);
  assert.equal(afterRevoke.active_streams, 0);

  // Stream opened with revoked token must end promptly
  while (true) {
    const chunk = await reader1.read();
    if (chunk.done) break;
  }
  reader1.releaseLock();

  // Open SSE with default local token and verify set_enabled(false) immediately severs it and returns 403 OPERATOR_PAUSED
  const sseRes2 = await fetch(`${status.endpoint}/system-events?after=0`, {
    headers: { authorization: `Bearer ${discovered.token}` },
  });
  assert.equal(sseRes2.status, 200);
  await waitUntil(async () => (await callHost<OperatorPluginStatus>('status')).active_streams === 1, 'default SSE active_streams=1');
  const reader2 = sseRes2.body!.getReader();

  const pausedStatus = await callHost<OperatorPluginStatus>('set_enabled', { enabled: false });
  assert.equal(pausedStatus.enabled, false);
  assert.equal(pausedStatus.active_streams, 0);
  while (true) {
    const chunk = await reader2.read();
    if (chunk.done) break;
  }
  reader2.releaseLock();

  const pausedRpcRes = await fetch(status.rpc_url!, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${discovered.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ api_version: '1', request_id: 'r_paused', method: 'projects.list', params: {} }),
  });
  assert.equal(pausedRpcRes.status, 403);
  assert.deepEqual(await pausedRpcRes.json(), {
    error: {
      code: 'OPERATOR_PAUSED',
      message: 'Operator bridge is currently paused in Crossnode.',
    },
  });

  const resumedStatus = await callHost<OperatorPluginStatus>('set_enabled', { enabled: true });
  assert.equal(resumedStatus.enabled, true);

  // 8. Reload preserves preferred_port and existing tokens
  const originalPort = status.port!;
  const reloadedInfo = await env.call<{ host: string; error: string | null }>('plugins.reload', {
    id: 'operator',
  });
  assert.equal(reloadedInfo.host, 'running', reloadedInfo.error ?? undefined);
  const reloadedStatus = await callHost<OperatorPluginStatus>('status');
  assert.equal(reloadedStatus.port, originalPort);
  assert.equal(reloadedStatus.default_token?.id, status.default_token?.id);

  // 9. Unloading/disabling plugin closes HTTP server and cleans up discovery files
  await env.call('plugins.set_enabled', { id: 'operator', enabled: false });
  assert.equal(existsSync(status.endpoint_file), false);
  assert.equal(existsSync(status.state_endpoint_file), false);
  await assert.rejects(() => fetch(status.rpc_url!));
});

test('mcp-stdio.mjs bundle (100% ASCII, no node:sqlite, lazy startup before Crossnode opens, live 401 token rotation self-healing) and cn.mjs CLI subprocess', async (t) => {
  const mcpBundlePath = path.join(REPO_OPERATOR_PLUGIN_DIR, 'mcp-stdio.mjs');
  const cliScriptPath = path.join(REPO_OPERATOR_PLUGIN_DIR, 'cn.mjs');

  // 1. Verify mcp-stdio.mjs bundle invariants
  const bundleBytes = await fs.readFile(mcpBundlePath);
  assert.ok(bundleBytes.length > 50_000);
  assert.ok(bundleBytes.every((b) => b <= 127), 'mcp-stdio.mjs must be 100% ASCII');
  const bundleSource = bundleBytes.toString('utf8');
  assert.doesNotMatch(bundleSource, /node:sqlite/);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-op-stdio-lazy-'));
  const closers: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    for (const close of closers.reverse()) {
      await close();
    }
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  const fixture = await createFixture(path.join(tempDir, 'fixture'));

  // 2. Start mcp-stdio.mjs BEFORE Host/Backend or Operator plugin is running!
  const mcpClient = new Client({ name: 'grok-bot-lazy-stdio', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpBundlePath, '--state-dir', fixture.config.state_dir],
    env: { ...(process.env as Record<string, string>) },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', () => {});
  await mcpClient.connect(transport);
  closers.push(() => mcpClient.close());

  const toolsBeforeStart = await mcpClient.listTools();
  assert.equal(toolsBeforeStart.tools.length, 11);

  const callBeforeStart = await mcpClient.callTool({ name: 'cn_overview', arguments: {} });
  assert.equal(callBeforeStart.isError, true);

  // 3. Now start real Host + Backend and install the Operator plugin!
  const host = await Host.open(fixture.config);
  await host.listen();
  closers.push(() => host.close());
  const backend = new Backend(host);
  closers.push(() => backend.close());

  const call = async <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: T }).data;

  const pluginSource = await prepareOperatorPluginDir(tempDir);
  const installed = await call<{ host: string; error: string | null }>('plugins.install', {
    source: pluginSource,
  });
  assert.equal(installed.host, 'running', installed.error ?? undefined);

  // Without restarting mcp-stdio.mjs, next tool call auto-discovers and succeeds!
  const callAfterStart = await mcpClient.callTool({ name: 'cn_overview', arguments: {} });
  assert.notEqual(callAfterStart.isError, true, JSON.stringify(callAfterStart));
  const afterStartText = (callAfterStart.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  const overviewData = JSON.parse(afterStartText) as { projects: Array<{ id: string }> };
  assert.ok(overviewData.projects.length >= 1);

  // 4. Rotate local token while mcp-stdio.mjs stays open -> LazyOperatorClient self-heals on 401!
  const beforeStatus = await call<OperatorPluginStatus>('plugins.call', {
    id: 'operator',
    method: 'status',
  });
  const rotated = await call<{ token: string; status: OperatorPluginStatus }>('plugins.call', {
    id: 'operator',
    method: 'rotate_local_token',
  });
  assert.notEqual(rotated.status.default_token?.id, beforeStatus.default_token?.id);

  const callAfterRotate = await mcpClient.callTool({ name: 'cn_inbox', arguments: {} });
  assert.notEqual(callAfterRotate.isError, true, JSON.stringify(callAfterRotate));
  const inboxText = (callAfterRotate.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
  assert.equal((JSON.parse(inboxText) as { complete?: boolean }).complete, true);

  // 5. Spawn standalone `node plugins/operator/cn.mjs` subprocesses
  const runCliSubprocess = (args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [cliScriptPath, ...args], {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += String(d)));
      child.stderr.on('data', (d) => (stderr += String(d)));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });

  const cliSetup = await runCliSubprocess([
    'grokbot-setup',
    '--state-dir',
    fixture.config.state_dir,
    '--json',
  ]);
  assert.equal(cliSetup.code, 0, cliSetup.stderr);
  const setupReport = JSON.parse(cliSetup.stdout) as {
    status: string;
    available_mcp_tools: string[];
  };
  assert.equal(setupReport.status, 'connected_ready');
  assert.equal(setupReport.available_mcp_tools.length, 11);

  const cliSchema = await runCliSubprocess([
    'schema',
    'plugins.install',
    '--state-dir',
    fixture.config.state_dir,
    '--json',
  ]);
  assert.equal(cliSchema.code, 0, cliSchema.stderr);
  assert.equal((JSON.parse(cliSchema.stdout) as { method: string }).method, 'plugins.install');
});

test('Automation Webhook: HMAC-SHA256 signature, custom auth header, secret preservation, 5s cross-stream deduplication, and 6 event categories', async (t) => {
  // 1. Unit check all 6 webhook event classifiers
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'conversation.turn_finished', payload: { status: 'succeeded' } }),
    'turn_finished',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'conversation.turn_finished', payload: { status: 'failed' } }),
    'turn_finished',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'question.created', payload: {} }),
    'question_asked',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'approval.requested', payload: {} }),
    'approval_requested',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'swarm.needs_attention', payload: {} }),
    'swarm_attention',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'swarm.round_settled', payload: {} }),
    'swarm_settled',
  );
  assert.equal(
    classifyOperatorWebhookEvent({ kind: 'usage_limit.reached', payload: {} }),
    'usage_limit',
  );
  assert.equal(isOperatorReadOnlyRpc('projects.list'), true);
  assert.equal(isOperatorReadOnlyRpc('tools.invoke', { request: { tool: 'files_read' } }), true);
  assert.equal(isOperatorReadOnlyRpc('tools.invoke', { request: { tool: 'commands_exec' } }), false);
  assert.equal(isOperatorReadOnlyRpc('memory.upsert'), false);

  // 2. Live Webhook delivery with HMAC-SHA256 + custom auth header + secret retention + 5s dedupe
  const receivedDeliveries: Array<{
    headers: http.IncomingHttpHeaders;
    rawBody: string;
    json: Record<string, unknown>;
  }> = [];

  const webhookServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    receivedDeliveries.push({
      headers: req.headers,
      rawBody,
      json: JSON.parse(rawBody) as Record<string, unknown>,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => webhookServer.close(() => resolve())));
  const webhookUrl = `http://127.0.0.1:${(webhookServer.address() as AddressInfo).port}/hook`;

  const env = await setupHostWithBackend(t);
  const pluginSource = await prepareOperatorPluginDir(env.tempDir);
  await env.call('plugins.install', { source: pluginSource });

  const callHost = <T = OperatorPluginStatus>(method: string, params: Record<string, unknown> = {}) =>
    env.call<T>('plugins.call', { id: 'operator', method, params });

  const configured1 = await callHost<OperatorPluginStatus>('configure_webhook', {
    enabled: true,
    url: webhookUrl,
    secret: 'hmac_secret_key_789',
    auth_header_name: 'X-Grok-Token',
    auth_header_value: 'grok_token_abc',
    events: ['turn_finished', 'question_asked', 'swarm_settled'],
  });
  assert.equal(configured1.webhook.enabled, true);
  assert.equal(configured1.webhook.has_secret, true);
  assert.equal(configured1.webhook.auth_header_name, 'X-Grok-Token');
  assert.equal(configured1.webhook.has_auth_header_value, true);

  // Omitting secret & auth_header_value preserves existing secrets
  const configured2 = await callHost<OperatorPluginStatus>('configure_webhook', {
    url: `${webhookUrl}?v=2`,
  });
  assert.equal(configured2.webhook.has_secret, true);
  assert.equal(configured2.webhook.has_auth_header_value, true);

  const testResult = await callHost<{
    ok: boolean;
    status_code: number | null;
    error: string | null;
    status: OperatorPluginStatus;
  }>('test_webhook');
  assert.equal(testResult.ok, true);
  assert.equal(testResult.status_code, 200);
  assert.equal(receivedDeliveries.length, 1);

  const first = receivedDeliveries[0]!;
  const expectedSig =
    'sha256=' + createHmac('sha256', 'hmac_secret_key_789').update(first.rawBody, 'utf8').digest('hex');
  assert.equal(first.headers['x-crossnode-signature'], expectedSig);
  assert.equal(first.headers['x-grok-token'], 'grok_token_abc');
  assert.equal(first.json.event_type, 'test');

  // Inject duplicate question_asked event in both management_events (system) and project store (project) within 5s window -> must deduplicate to 1 delivery!
  const projects = await env.call<Array<{ id: string }>>('projects.list');
  const projectId = projects[0]!.id;
  const nowIso = new Date().toISOString();
  env.backend.db
    .prepare('INSERT INTO management_events(kind, payload_json, created_at) VALUES(?,?,?)')
    .run(
      'question.created',
      JSON.stringify({ project_id: projectId, question_id: 'q_dedupe_99' }),
      nowIso,
    );
  const projectHost = env.backend.hosts.get(projectId)!;
  projectHost.store.event('owner', 'q_dedupe_99', 'question.created', {
    project_id: projectId,
    question_id: 'q_dedupe_99',
  });

  await waitUntil(() => receivedDeliveries.length >= 2, 'live webhook event delivery');
  await pause(750);
  assert.equal(receivedDeliveries.length, 2, 'Duplicate system + project question event must fire once');
  assert.equal(receivedDeliveries[1]?.json.event_type, 'question_asked');

  // clear_secret: true clears secret while keeping auth_header_value
  const configured3 = await callHost<OperatorPluginStatus>('configure_webhook', {
    clear_secret: true,
  });
  assert.equal(configured3.webhook.has_secret, false);
  assert.equal(configured3.webhook.has_auth_header_value, true);
});

test('HTTP MCP >320ms wait keep-alive and all 11 cn_* blind-review regression checks', async () => {
  // Verify standby state machine port
  assert.equal(
    isSwarmRoundStandby({
      swarm: {
        status: 'active',
        overview: { workstreams: [{ status: 'completed' }] },
      },
      members: [{ name: 'coordinator', role: 'coordinator', member_state: 'waiting_for_user' }],
    }),
    true,
  );

  // Spin up controlled RPC/SSE server using handleOperatorMcpHttpRequest to test >320ms HTTP MCP wait + all 11 tool regressions
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const openProjects = new Set(['proj_1', 'proj_empty']);
  const conversations = new Map<string, Record<string, unknown>>([
    [
      'conv_plan_1',
      {
        id: 'conv_plan_1',
        project_id: 'proj_1',
        title: 'Existing Plan Session',
        agent_profile_id: 'prof_claude',
        checkout_id: 'primary',
        status: 'idle',
        attention: 'none',
        active_session_id: null,
        settings: {
          work_mode: 'plan',
          authorization: {
            modes: ['read', 'edit', 'execute'],
            permission_mode: 'auto',
          },
        },
        runtime_options: {
          model: 'claude-opus-4-6',
          reasoning_effort: 'high',
        },
        updated_at: new Date().toISOString(),
      },
    ],
  ]);
  const turns = new Map<string, Array<Record<string, unknown>>>();
  let eventSeq = 10;
  let onSendHook: ((convId: string, turnId: string) => void) | undefined;
  const eventListeners = new Set<(ev: { sequence: number; kind: string; payload: unknown; created_at: string }) => void>();

  const emitProjectEvent = (kind: string, payload: unknown) => {
    eventSeq += 1;
    const ev = { sequence: eventSeq, kind, payload, created_at: new Date().toISOString() };
    for (const fn of eventListeners) fn(ev);
  };

  const dispatchMockRpc = async (method: string, rawParams: Record<string, unknown>) => {
    const schema = (procedures as Record<string, { parse: (v: unknown) => unknown }>)[method];
    const params = schema ? (schema.parse(rawParams) as Record<string, unknown>) : rawParams;
    calls.push({ method, params });

    switch (method) {
      case 'events.state':
        return { epoch: 'ep_1', last_sequence: eventSeq };
      case 'events.list':
        return { events: [] };
      case 'system.events':
        return [];
      case 'projects.list':
        return [
          { id: 'proj_1', name: 'MainRepo', root: 'D:/Main', node_id: 'local', open: openProjects.has('proj_1') },
          { id: 'proj_closed', name: 'ClosedRepo', root: 'D:/Closed', node_id: 'local', open: openProjects.has('proj_closed') },
          { id: 'proj_empty', name: 'EmptyRepo', root: 'D:/Empty', node_id: 'local', open: openProjects.has('proj_empty') },
        ];
      case 'projects.open':
        openProjects.add(String(params.project_id));
        return { project_id: params.project_id, open: true };
      case 'agent_profiles.list':
        return [{ id: 'prof_claude', name: 'Claude', node_id: 'local', provider: 'claude', executable: 'claude', revision: 3 }];
      case 'workspaces.changes':
        return {
          workspace_id: params.workspace_id,
          files: [{ path: 'src/app.ts', unchanged: false, diff: '+ok' }],
        };
      case 'workspaces.compare':
        return {
          workspace_id: params.workspace_id,
          paths: params.paths,
          inspection_hash: 'sha256:' + 'c'.repeat(64),
        };
      case 'workspaces.integrate':
        return {
          integrated: true,
          paths: params.paths,
          inspection_hash: params.inspection_hash,
        };
      case 'conversations.list':
        return [...conversations.values()].filter((c) => c.project_id === params.project_id);
      case 'conversations.get': {
        const c = conversations.get(String(params.conversation_id));
        if (!c) {
          const err = new Error('Not found') as Error & { code?: string };
          err.code = 'NOT_FOUND';
          throw err;
        }
        if (!openProjects.has(String(c.project_id))) {
          const err = new Error('Project closed') as Error & { code?: string };
          err.code = 'PROJECT_CLOSED';
          throw err;
        }
        return c;
      }
      case 'conversations.create': {
        if (!openProjects.has(String(params.project_id))) {
          const err = new Error('Project closed') as Error & { code?: string };
          err.code = 'PROJECT_CLOSED';
          throw err;
        }
        const conv = {
          id: String(params.id),
          project_id: params.project_id,
          title: params.title ?? 'New Chat',
          agent_profile_id: params.agent_profile_id,
          checkout_id: params.checkout_id ?? 'primary',
          status: 'idle',
          attention: 'none',
          active_session_id: null,
          settings: params.settings,
          runtime_options: params.runtime_options ?? {},
          updated_at: new Date().toISOString(),
        };
        conversations.set(conv.id, conv);
        return conv;
      }
      case 'conversations.send': {
        const convId = String(params.conversation_id);
        const conv = conversations.get(convId)!;
        if (!openProjects.has(String(conv.project_id))) {
          const err = new Error('Project closed') as Error & { code?: string };
          err.code = 'PROJECT_CLOSED';
          throw err;
        }
        const turnId = String(params.id);
        conv.status = 'running';
        conv.active_session_id = `sess_${turnId}`;
        const turn = { id: turnId, text: params.text, status: 'running', assistant_text: '' };
        const arr = turns.get(convId) ?? [];
        arr.push(turn);
        turns.set(convId, arr);
        onSendHook?.(convId, turnId);
        return { conversation: conv, turn };
      }
      case 'conversations.messages':
        return { turns: turns.get(String(params.conversation_id)) ?? [] };
      case 'conversations.changes_summary':
        return { changed_files: 1 };
      case 'questions.list':
        return [];
      case 'approvals.list':
        return [];
      case 'operations.list':
        return [];
      case 'swarm.list':
        return {
          swarms: [
            {
              id: 'swarm_1',
              project_id: params.project_id,
              title: 'Wrapped Swarm List',
              status: 'active',
              epoch: 1,
              updated_at: new Date().toISOString(),
            },
          ],
        };
      case 'swarm.snapshot':
        return {
          swarm: {
            id: 'swarm_1',
            project_id: 'proj_1',
            title: 'Wrapped Swarm List',
            status: 'active',
            overview: {
              decisions: ['Refactor Operator Bridge into zero-intrusion Crossnode plugin'],
              workstreams: [{ status: 'completed' }],
            },
          },
          members: [{ name: 'coordinator', role: 'coordinator', member_state: 'waiting_for_user' }],
          landings: [],
          active_loop_edges: [],
          budget: { exhausted: false },
        };
      case 'swarm.landing_abort':
        return { landing_id: params.landing_id, status: 'aborted' };
      case 'swarm.reconcile_unknown_member':
        return {
          member_name: params.member_name,
          resolution: params.resolution,
          worktree_action: params.worktree_action,
        };
      case 'swarm.start':
        return { swarm: { id: 'swarm_sp_1', base_mode: params.base_mode } };
      case 'memory.promote_swarm_decisions':
        return { promoted: true, decisions: params.decisions };
      case 'task_browsers.open':
        return { browser_id: 'tb_1', url: params.url };
      case 'browsers.list':
        return [{ id: 'br_1', project_id: 'proj_1', url: 'http://127.0.0.1:4173' }];
      case 'browsers.screenshot':
        return { mime_type: 'image/png', data_base64: TINY_PNG_BASE64 };
      case 'tools.invoke': {
        const req = params.request as { tool: string };
        if (req.tool === 'browser_screenshot') {
          return { mime_type: 'image/png', data_base64: TINY_PNG_BASE64 };
        }
        return { ok: true };
      }
      default:
        return {};
    }
  };

  const server = http.createServer((req, res) => {
    void handleOperatorMcpHttpRequest(req, res, {
      endpoint: 'http://127.0.0.1',
      invoke: (method, params) => dispatchMockRpc(method, params),
      schema: () => ({ api_version: '1', procedures: {} }),
      waitForEvents: (opts) =>
        new Promise((resolve) => {
          const timer = setTimeout(() => {
            cleanup();
            resolve('timeout');
          }, opts.timeoutMs);
          const onAbort = () => {
            cleanup();
            resolve('timeout');
          };
          const onEv = async (ev: { sequence: number; kind: string; payload: unknown; created_at: string }) => {
            const hit = await opts.onEvent({
              source: 'project',
              target: opts.projectId,
              ...ev,
            });
            if (hit) {
              cleanup();
              resolve('matched');
            }
          };
          const cleanup = () => {
            clearTimeout(timer);
            eventListeners.delete(onEv);
            opts.signal?.removeEventListener('abort', onAbort);
          };
          opts.signal?.addEventListener('abort', onAbort, { once: true });
          eventListeners.add(onEv);
        }),
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mcpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/operator/mcp`;

  try {
    // 1. >320ms HTTP MCP wait must stay alive after request stream finishes
    onSendHook = (convId, turnId) => {
      setTimeout(() => {
        const conv = conversations.get(convId)!;
        conv.status = 'idle';
        conv.active_session_id = null;
        const turn = turns.get(convId)?.find((item) => item.id === turnId);
        if (turn) {
          turn.status = 'succeeded';
          turn.assistant_text = 'Completed after 360ms over HTTP MCP.';
        }
        emitProjectEvent('conversation.turn_finished', {
          project_id: 'proj_1',
          conversation_id: convId,
          status: 'succeeded',
        });
      }, 360);
    };

    const startedAt = Date.now();
    const waitRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'cn_chat_drive',
          arguments: {
            action: 'send',
            conversation_id: 'conv_plan_1',
            text: 'Continue plan mode session without losing settings',
            wait_mode: 'until_attention_or_done',
            wait_timeout_ms: 5000,
          },
        },
      }),
    });
    const elapsed = Date.now() - startedAt;
    assert.equal(waitRes.status, 200);
    assert.ok(elapsed >= 320, `Expected >=320ms HTTP MCP wait, got ${elapsed}ms`);
    const waitBody = (await waitRes.json()) as {
      result: { isError?: boolean; content: Array<{ text?: string }> };
    };
    assert.notEqual(waitBody.result.isError, true, JSON.stringify(waitBody));
    const waitData = JSON.parse(waitBody.result.content[0]?.text ?? '{}') as {
      wait_outcome: string;
      latest_turn: { assistant_text: string };
    };
    assert.equal(waitData.wait_outcome, 'turn_finished');
    assert.equal(waitData.latest_turn.assistant_text, 'Completed after 360ms over HTTP MCP.');

    // Verify lossless settings & runtime_options preservation on cn_chat_drive send:
    // (a) No overrides -> omits settings & runtime_options so Backend preserves existing values
    const sendCall = calls.find((c) => c.method === 'conversations.send');
    assert.ok(sendCall);
    assert.equal(sendCall.params.settings, undefined);
    assert.equal(sendCall.params.runtime_options, undefined);

    // 2. Direct executor checks for remaining double-blind review fixes
    const executor = createInProcessOperatorExecutor({
      endpoint: 'http://127.0.0.1',
      invoke: (m, p) => dispatchMockRpc(m, p),
      schema: () => ({ api_version: '1', procedures: {} }),
    });

    // (b) Partial override -> merges without clobbering existing work_mode: 'plan' or model
    onSendHook = undefined;
    conversations.get('conv_plan_1')!.status = 'idle';
    conversations.get('conv_plan_1')!.active_session_id = null;
    const partialOverrideRes = await executeOperatorTool(
      'cn_chat_drive',
      {
        action: 'send',
        conversation_id: 'conv_plan_1',
        text: 'Upgrade permission while keeping plan mode and model',
        permission_mode: 'full_access',
        reasoning_effort: 'xhigh',
        wait_mode: 'none',
      },
      executor,
    );
    assert.notEqual(partialOverrideRes.isError, true, JSON.stringify(partialOverrideRes));
    const mergedSendCall = [...calls].reverse().find((c) => c.method === 'conversations.send')!;
    assert.equal((mergedSendCall.params.settings as Record<string, unknown>).work_mode, 'plan');
    assert.equal(
      ((mergedSendCall.params.settings as Record<string, unknown>).authorization as Record<string, unknown>)
        .permission_mode,
      'full_access',
    );
    assert.deepEqual(mergedSendCall.params.runtime_options, {
      model: 'claude-opus-4-6',
      reasoning_effort: 'xhigh',
    });
    const closedSend = await executeOperatorTool(
      'cn_chat_drive',
      {
        action: 'create_and_send',
        project_id: 'proj_closed',
        text: 'Auto-open closed project',
        wait_mode: 'none',
      },
      executor,
    );
    assert.notEqual(closedSend.isError, true);
    assert.equal(openProjects.has('proj_closed'), true);

    const closedConvId = (
      JSON.parse((closedSend.content[0] as { type: 'text'; text: string }).text) as {
        conversation_id: string;
      }
    ).conversation_id;
    assert.ok(
      closedConvId.startsWith('chat-') && isConversationItemId(closedConvId),
      `Expected create_and_send conversation_id to satisfy isConversationItemId, got ${closedConvId}`,
    );
    for (const generatedId of [
      newOperatorConversationId(),
      newOperatorConversationId('swarm'),
      newOperatorConversationId('browser'),
    ]) {
      assert.ok(
        generatedId.startsWith('chat-') && isConversationItemId(generatedId),
        `Expected generated conversation ID to satisfy isConversationItemId, got ${generatedId}`,
      );
      assert.match(generatedId, /^[a-zA-Z0-9_-]{1,100}$/);
    }
    const waitActionRes = await executeOperatorTool(
      'cn_chat_drive',
      {
        action: 'wait',
        project_id: 'proj_closed',
        conversation_id: closedConvId,
        wait_timeout_ms: 80,
      },
      executor,
    );
    assert.notEqual(waitActionRes.isError, true);

    // workspaces.compare inspection_hash in cn_projects worktree_integrate
    const wtIntegrate = await executeOperatorTool(
      'cn_projects',
      { action: 'worktree_integrate', project_id: 'proj_1', workspace_id: 'wt_1' },
      executor,
    );
    assert.notEqual(wtIntegrate.isError, true);
    assert.ok(
      calls.some(
        (c) =>
          c.method === 'workspaces.integrate' &&
          c.params.inspection_hash === 'sha256:' + 'c'.repeat(64),
      ),
    );

    // swarm.list { swarms } unwrapping
    const swarmListRes = await executeOperatorTool(
      'cn_swarm_drive',
      { action: 'list', project_id: 'proj_1' },
      executor,
    );
    assert.notEqual(swarmListRes.isError, true);
    assert.equal(
      (JSON.parse((swarmListRes.content[0] as { type: 'text'; text: string }).text) as { swarms: unknown[] }).swarms
        .length,
      1,
    );

    // cn_decide "reject" -> swarm.landing_abort and force_discard / snapshot_patch enum
    const rejectLanding = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'swarm_landing',
        project_id: 'proj_1',
        swarm_id: 'swarm_1',
        landing_id: 'land_99',
        decision: 'reject',
      },
      executor,
    );
    assert.notEqual(rejectLanding.isError, true);
    assert.ok(calls.some((c) => c.method === 'swarm.landing_abort' && c.params.landing_id === 'land_99'));

    const forceDiscardMember = await executeOperatorTool(
      'cn_decide',
      {
        kind: 'swarm_unknown_member',
        swarm_id: 'swarm_1',
        member_name: 'worker-z',
        resolution: 'kill',
        worktree_action: 'force_discard',
      },
      executor,
    );
    assert.notEqual(forceDiscardMember.isError, true, JSON.stringify(forceDiscardMember));

    const snapshotPatchStart = await executeOperatorTool(
      'cn_swarm_drive',
      {
        action: 'start',
        project_id: 'proj_1',
        prompt: 'Start swarm with snapshot_patch base_mode',
        base_mode: 'snapshot_patch',
        wait_mode: 'none',
      },
      executor,
    );
    assert.notEqual(snapshotPatchStart.isError, true, JSON.stringify(snapshotPatchStart));
    assert.ok(calls.some((c) => c.method === 'swarm.start' && c.params.base_mode === 'snapshot_patch'));
    const swarmHostCreate = [...calls].reverse().find((c) => c.method === 'conversations.create');
    assert.ok(swarmHostCreate, 'Expected cn_swarm_drive start to create a host conversation');
    const swarmHostConvId = String(swarmHostCreate.params.id);
    assert.ok(
      swarmHostConvId.startsWith('chat-swarm-') && isConversationItemId(swarmHostConvId),
      `Expected swarm host conversation ID to satisfy isConversationItemId, got ${swarmHostConvId}`,
    );

    // browser_open task anchoring + browser_screenshot native MCP image content
    const browserOpen = await executeOperatorTool(
      'cn_verify',
      { action: 'browser_open', project_id: 'proj_1', url: 'http://127.0.0.1:4173/app' },
      executor,
    );
    assert.notEqual(browserOpen.isError, true);
    assert.ok(calls.some((c) => c.method === 'task_browsers.open'));

    const emptyProjectBrowserOpen = await executeOperatorTool(
      'cn_verify',
      { action: 'browser_open', project_id: 'proj_empty', url: 'http://127.0.0.1:4173/empty' },
      executor,
    );
    assert.notEqual(emptyProjectBrowserOpen.isError, true);
    const browserAnchorCreate = [...calls].reverse().find((c) => c.method === 'conversations.create');
    assert.ok(browserAnchorCreate, 'Expected browser_open on empty project to create an anchor conversation');
    const browserAnchorConvId = String(browserAnchorCreate.params.id);
    assert.ok(
      browserAnchorConvId.startsWith('chat-browser-') && isConversationItemId(browserAnchorConvId),
      `Expected browser anchor conversation ID to satisfy isConversationItemId, got ${browserAnchorConvId}`,
    );

    const screenshot = await executeOperatorTool(
      'cn_verify',
      { action: 'browser_screenshot', project_id: 'proj_1', browser_id: 'br_1' },
      executor,
    );
    assert.notEqual(screenshot.isError, true);
    assert.equal(screenshot.content[1]?.type, 'image');

    // memory_promote_swarm_decisions auto-extracts swarm.overview.decisions
    const promote = await executeOperatorTool(
      'cn_memory_history',
      { action: 'memory_promote_swarm_decisions', project_id: 'proj_1', swarm_id: 'swarm_1' },
      executor,
    );
    assert.notEqual(promote.isError, true);
    assert.deepEqual(
      (JSON.parse((promote.content[0] as { type: 'text'; text: string }).text) as { decisions: string[] }).decisions,
      ['Refactor Operator Bridge into zero-intrusion Crossnode plugin'],
    );

    // CLI --project / --text flag parsing
    const cliOut: string[] = [];
    const cliCode = await runOperatorCli(
      ['chat', 'create', '--project', 'proj_1', '--text', 'CLI flag test', '--no-wait', '--json'],
      { executor, stdout: (s) => cliOut.push(s), stderr: () => {} },
    );
    assert.equal(cliCode, 0);
    assert.equal(
      (JSON.parse(cliOut.join('\n')) as { send_result: { turn: { text: string } } }).send_result.turn.text,
      'CLI flag test',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('discovery error messages and plugin-data/operator fallback work cleanly', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-op-disc-fallback-'));
  try {
    await assert.rejects(
      () => resolveOperatorConnection({ stateDir: path.join(tmp, 'missing'), env: {} }),
      (err: unknown) =>
        err instanceof OperatorDiscoveryError && err.code === 'OPERATOR_ENDPOINT_NOT_FOUND',
    );

    const pluginDataDir = path.join(tmp, 'state', 'plugin-data', 'operator');
    await fs.mkdir(pluginDataDir, { recursive: true });
    const credsPath = path.join(pluginDataDir, 'credentials.operator.json');
    await fs.writeFile(credsPath, JSON.stringify({ token: 'cn_op_fallback_tok_123' }), 'utf8');
    await fs.writeFile(
      path.join(pluginDataDir, 'operator-endpoint.json'),
      JSON.stringify({
        endpoint: 'http://127.0.0.1:45555',
        credentials_file: credsPath,
      }),
      'utf8',
    );

    const resolved = await resolveOperatorConnection({
      stateDir: path.join(tmp, 'state'),
      env: {},
    });
    assert.equal(resolved.endpoint, 'http://127.0.0.1:45555');
    assert.equal(resolved.token, 'cn_op_fallback_tok_123');
    assert.equal(listOperatorTools().length, 11);

    // Explicit --endpoint-file takes precedence over CROSSNODE_OPERATOR_ENDPOINT env
    const explicitEndpointFile = path.join(pluginDataDir, 'operator-endpoint.json');
    const resolvedExplicitFile = await resolveOperatorConnection({
      endpointFile: explicitEndpointFile,
      env: { CROSSNODE_OPERATOR_ENDPOINT: 'http://127.0.0.1:59999' },
    });
    assert.equal(resolvedExplicitFile.endpoint, 'http://127.0.0.1:45555');
    assert.equal(resolvedExplicitFile.token, 'cn_op_fallback_tok_123');

    // Explicit --endpoint differing from discovered appDataDir endpointDoc must not leak mismatched global token
    const xdgRoot = path.join(tmp, 'xdg');
    const globalOpData = path.join(xdgRoot, 'crossnode', 'plugin-data', 'operator');
    await fs.mkdir(globalOpData, { recursive: true });
    const globalCreds = path.join(globalOpData, 'credentials.operator.json');
    await fs.writeFile(globalCreds, JSON.stringify({ token: 'cn_op_global_tok_45555' }), 'utf8');
    await fs.writeFile(
      path.join(globalOpData, 'operator-endpoint.json'),
      JSON.stringify({ endpoint: 'http://127.0.0.1:45555', credentials_file: globalCreds }),
      'utf8',
    );
    await assert.rejects(
      () =>
        resolveOperatorConnection({
          endpoint: 'http://127.0.0.1:58888',
          platform: 'linux',
          home: tmp,
          env: { XDG_DATA_HOME: xdgRoot },
        }),
      (err: unknown) =>
        err instanceof OperatorDiscoveryError && err.code === 'OPERATOR_TOKEN_NOT_FOUND',
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Epoch 2 blind-review regressions: durable external request_id replay/conflict, real Swarm snapshot-derived swarm_settled & distinct member failure Webhooks, node_command discovery, and PowerShell CLI format', async (t) => {
  const deliveries: Array<Record<string, unknown>> = [];
  const webhookServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    deliveries.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => webhookServer.close(() => resolve())));
  const webhookUrl = `http://127.0.0.1:${(webhookServer.address() as AddressInfo).port}/hook`;

  const env = await setupHostWithBackend(t);
  const pluginSource = await prepareOperatorPluginDir(env.tempDir);
  await env.call('plugins.install', { source: pluginSource });

  const callHost = <T = OperatorPluginStatus>(method: string, params: Record<string, unknown> = {}) =>
    env.call<T>('plugins.call', { id: 'operator', method, params });

  const status = await callHost<OperatorPluginStatus>('status');
  const discovered = await resolveOperatorConnection({ endpointFile: status.endpoint_file, env: {} });
  assert.equal(discovered.nodeCommand, status.node_command);
  const endpointJson = JSON.parse(await fs.readFile(status.endpoint_file, 'utf8')) as {
    node_command?: string;
  };
  assert.equal(endpointJson.node_command, status.node_command);

  // 1. External request_id durable write deduplication & IDEMPOTENCY_CONFLICT rejected outcome
  const rpcClient = new OperatorHttpClient({
    endpoint: discovered.endpoint,
    token: discovered.token,
  });
  const sharedReqId = 'ext_durable_req_' + randomUUID().replace(/[^a-zA-Z0-9_-]/g, '');
  const upsertParams = {
    scope_kind: 'global',
    slug: 'operator-durable-idempotency',
    title: 'Durable Request ID',
    summary: 'Verify external request_id deduplication',
    content: 'Initial revision content',
    reason: 'regression test',
  };

  const firstUpsert = (await rpcClient.invokeRpc('memory.upsert', upsertParams, sharedReqId)) as {
    entry?: { current_rev?: number };
    current_rev?: number;
  };
  const rev1 = firstUpsert.entry?.current_rev ?? firstUpsert.current_rev;
  assert.equal(rev1, 1);

  // Exact same request_id + identical params (still without expected_rev!) must replay rev 1 instead of failing
  const replayedUpsert = (await rpcClient.invokeRpc('memory.upsert', upsertParams, sharedReqId)) as {
    entry?: { current_rev?: number };
    current_rev?: number;
  };
  assert.equal(replayedUpsert.entry?.current_rev ?? replayedUpsert.current_rev, 1);

  // Same request_id + mutated params must fail pre-dispatch with IDEMPOTENCY_CONFLICT & outcome: 'rejected'
  await assert.rejects(
    () =>
      rpcClient.invokeRpc(
        'memory.upsert',
        { ...upsertParams, content: 'Conflicting intent' },
        sharedReqId,
      ),
    (err: unknown) =>
      err instanceof OperatorRpcError &&
      err.code === 'IDEMPOTENCY_CONFLICT' &&
      err.outcome === 'rejected',
  );

  // 2. Real Swarm snapshot-derived swarm_settled + distinct member failure Webhooks + swarm.usage_limit.waiting
  await callHost<OperatorPluginStatus>('configure_webhook', {
    enabled: true,
    url: webhookUrl,
    events: ['swarm_settled', 'swarm_attention', 'usage_limit'],
  });

  const projects = await env.call<Array<{ id: string }>>('projects.list');
  const projectId = projects[0]!.id;
  const hostChatId = 'conv_op_swarm_' + randomUUID().slice(0, 8);
  const swarmId = 'swarm_real_settle_1';
  env.backend.swarmStore.createSwarm({
    swarm_id: swarmId,
    project_id: projectId,
    host_conversation_id: hostChatId,
    title: 'Snapshot Settled Swarm',
    goal: 'Verify snapshot-derived swarm_settled webhook',
    initial_prompt: 'Run plugin verification',
    permission_ceiling: 'workspace_full',
    coordinator: {
      agent_profile_id: 'profile_op_test',
      provider: 'claude',
      node_id: 'local',
      model: 'opus',
      checkout_id: 'primary',
    },
  });

  const projectHost = env.backend.hosts.get(projectId)!;

  // Two distinct member failures within 5s must BOTH deliver swarm_attention (not swallowed by coarse swarm_id dedupe)
  projectHost.store.event('owner', 'fail_a', 'swarm.member.state_changed', {
    project_id: projectId,
    swarm_id: swarmId,
    member_name: 'worker-a',
    member_state: 'failed',
  });
  projectHost.store.event('owner', 'fail_b', 'swarm.member.state_changed', {
    project_id: projectId,
    swarm_id: swarmId,
    member_name: 'worker-b',
    member_state: 'failed',
  });
  // Real swarm.usage_limit.waiting must deliver usage_limit
  projectHost.store.event('owner', 'ul_wait_1', 'swarm.usage_limit.waiting', {
    project_id: projectId,
    swarm_id: swarmId,
    member_name: 'worker-a',
  });

  await waitUntil(() => deliveries.length >= 3, '2 distinct swarm_attention + 1 usage_limit webhooks');
  assert.equal(
    deliveries.filter((d) => d.event_type === 'swarm_attention').length,
    2,
    'Two distinct member failures within 5s must both fire swarm_attention',
  );
  assert.equal(deliveries.filter((d) => d.event_type === 'usage_limit').length, 1);

  // Transition real Swarm in SwarmStore into round-standby (all workstreams terminal + coordinator waiting_for_user)
  env.backend.swarmStore.updateOverview(swarmId, 'coordinator', {
    idempotency_key: 'ov_terminal_1',
    workstreams: [{ id: 'ws-done', title: 'Plugin verified', status: 'verified' }],
  });
  env.backend.swarmStore.updateMemberState(swarmId, 'coordinator', {
    member_state: 'waiting_for_user',
    runtime_state: 'warm',
    delivered_seq: 1,
  });
  projectHost.store.event('owner', 'coord_idle_1', 'swarm.member.state_changed', {
    project_id: projectId,
    swarm_id: swarmId,
    member_name: 'coordinator',
    member_state: 'waiting_for_user',
  });

  await waitUntil(
    () => deliveries.some((d) => d.event_type === 'swarm_settled'),
    'snapshot-derived swarm_settled webhook delivery',
  );
  await pause(350);
  // Coordinator entering waiting_for_user at round end must fire swarm_settled ONCE and NOT a spurious 3rd swarm_attention
  assert.equal(deliveries.filter((d) => d.event_type === 'swarm_settled').length, 1);
  assert.equal(deliveries.filter((d) => d.event_type === 'swarm_attention').length, 2);

  // 3. grokbot-setup uses discovered nodeCommand and platform-accurate CLI snippet
  const setupLines: string[] = [];
  const setupExit = await runOperatorCli(
    ['grokbot-setup', '--endpoint-file', status.endpoint_file, '--json'],
    { stdout: (s) => setupLines.push(s), stderr: () => {} },
  );
  assert.equal(setupExit, 0);
  const setupJson = JSON.parse(setupLines.join('\n')) as {
    grokbot_mcp_stdio_config: {
      mcpServers: { 'crossnode-operator': { command: string; args: string[] } };
    };
    cli_examples: string[];
  };
  assert.equal(
    setupJson.grokbot_mcp_stdio_config.mcpServers['crossnode-operator'].command,
    status.node_command,
  );
  assert.ok(setupJson.cli_examples[0]?.includes('--endpoint-file'));
  if (process.platform === 'win32') {
    assert.ok(setupJson.cli_examples[0]?.startsWith("& '"), setupJson.cli_examples[0]);
  }
});
