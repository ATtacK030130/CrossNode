import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  LazyOperatorClient,
  OperatorHttpClient,
  resolveOperatorConnection,
  runOperatorCli,
} from '../packages/operator-bridge/src/index.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { buildDesktopHost } from '../scripts/desktop-host-build.ts';
import { createFixture } from '../scripts/fixture.ts';

test('full-stack Operator Bridge E2E: auto-discovery, built-in /api/v1/operator/mcp, cn CLI, full RPC escape hatch, and desktop host bundle', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'crossnode-operator-e2e-'));
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(dir, 'service'),
    allowQuotaReads: false,
  });
  const launch = await server.listen();
  t.after(async () => {
    await server.close();
    await host.close();
    const resolved = await realpath(dir);
    assert.equal(path.dirname(resolved), await realpath(os.tmpdir()));
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  // 1. Zero-config auto-discovery from state_dir
  const conn = await resolveOperatorConnection({ stateDir: fixture.config.state_dir });
  assert.equal(conn.endpoint, launch.endpoint);
  assert.equal(conn.mcpHttpUrl, `${launch.endpoint}/api/v1/operator/mcp`);
  assert.match(conn.token, /^cn_op_/);

  // 2. Built-in Streamable HTTP MCP on WorkbenchServer (/api/v1/operator/mcp) works out of the box
  const initRes = await fetch(conn.mcpHttpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${conn.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'grok-bot-local', version: '1.0.0' },
      },
    }),
  });
  assert.equal(initRes.status, 200);
  const initBody = (await initRes.json()) as {
    result?: { serverInfo?: { name?: string }; capabilities?: { tools?: unknown } };
  };
  assert.equal(initBody.result?.serverInfo?.name, 'crossnode-operator');
  assert.ok(initBody.result?.capabilities?.tools);

  const toolsRes = await fetch(conn.mcpHttpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${conn.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  assert.equal(toolsRes.status, 200);
  const toolsBody = (await toolsRes.json()) as {
    result?: { tools?: Array<{ name: string }> };
  };
  const toolNames = (toolsBody.result?.tools ?? []).map((item) => item.name);
  for (const expected of [
    'cn_overview',
    'cn_inbox',
    'cn_decide',
    'cn_projects',
    'cn_profiles',
    'cn_chat_drive',
    'cn_swarm_drive',
    'cn_verify',
    'cn_memory_history',
    'cn_rpc_schema',
    'cn_rpc_call',
  ]) {
    assert.ok(toolNames.includes(expected), `Expected MCP tool ${expected} in ${toolNames.join(', ')}`);
  }

  // Call cn_overview and cn_rpc_call over built-in HTTP MCP against real Backend
  const overviewMcpRes = await fetch(conn.mcpHttpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${conn.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'cn_overview', arguments: {} },
    }),
  });
  assert.equal(overviewMcpRes.status, 200);
  const overviewMcpBody = (await overviewMcpRes.json()) as {
    result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> };
  };
  assert.notEqual(overviewMcpBody.result?.isError, true, JSON.stringify(overviewMcpBody));
  const overviewData = JSON.parse(overviewMcpBody.result?.content?.[0]?.text ?? '{}') as {
    projects?: Array<{ id: string }>;
  };
  assert.ok(Array.isArray(overviewData.projects) && overviewData.projects.length >= 1);

  // Mutate via cn_rpc_call escape hatch and verify activity audit log recorded it
  const escapeMcpRes = await fetch(conn.mcpHttpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${conn.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'cn_rpc_call',
        arguments: {
          method: 'memory.upsert',
          params: {
            scope_kind: 'global',
            slug: 'grokbot-bridge-e2e',
            title: 'Grok Bot Bridge Test',
            summary: 'Operator bridge E2E verified full owner RPC mutation.',
            content: 'Verified via /api/v1/operator/mcp.',
            idempotency_key: 'e2e_mem_upsert_001',
          },
        },
      },
    }),
  });
  assert.equal(escapeMcpRes.status, 200);
  const escapeBody = (await escapeMcpRes.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  assert.notEqual(escapeBody.result?.isError, true, JSON.stringify(escapeBody));

  // Verify audit trail recorded memory.upsert via OperatorHttpClient
  const httpClient = new OperatorHttpClient({ endpoint: conn.endpoint, token: conn.token });
  const activity = await httpClient.invokeRpc<Array<{ method: string; token_name: string }>>(
    'operator.activity.list',
    {},
  );
  assert.ok(
    activity.some((entry) => entry.method === 'memory.upsert'),
    `Expected memory.upsert in operator.activity.list: ${JSON.stringify(activity)}`,
  );

  // Verify LazyOperatorClient auto-recovers across real WorkbenchServer token rotation (401 { error } without ok)
  const lazyClient = new LazyOperatorClient({ stateDir: fixture.config.state_dir });
  const beforeRotateProjects = await lazyClient.invokeRpc<Array<{ id: string }>>(
    'projects.list',
    {},
  );
  assert.ok(beforeRotateProjects.length >= 1);

  const rotated = await httpClient.invokeRpc<{ token: string }>('operator.tokens.rotate_local', {});
  assert.match(rotated.token, /^cn_op_/);
  assert.notEqual(rotated.token, conn.token);

  const afterRotateProjects = await lazyClient.invokeRpc<Array<{ id: string }>>(
    'projects.list',
    {},
  );
  assert.equal(afterRotateProjects.length, beforeRotateProjects.length);

  // Verify cn_inbox over built-in HTTP MCP with rotated token
  const inboxMcpRes = await fetch(conn.mcpHttpUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${rotated.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'cn_inbox', arguments: {} },
    }),
  });
  assert.equal(inboxMcpRes.status, 200);
  const inboxMcpBody = (await inboxMcpRes.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  assert.notEqual(inboxMcpBody.result?.isError, true, JSON.stringify(inboxMcpBody));
  const inboxData = JSON.parse(inboxMcpBody.result?.content?.[0]?.text ?? '{}') as {
    complete?: boolean;
  };
  assert.equal(inboxData.complete, true);

  // 3. runOperatorCli against the live WorkbenchServer using state-dir discovery
  let cliOut = '';
  const overviewCode = await runOperatorCli(
    ['--state-dir', fixture.config.state_dir, '--json', 'overview'],
    { stdout: (chunk) => (cliOut += chunk), stderr: () => {} },
  );
  assert.equal(overviewCode, 0);
  const cliOverview = JSON.parse(cliOut) as { projects?: unknown[] };
  assert.ok(Array.isArray(cliOverview.projects) && cliOverview.projects.length >= 1);

  let setupOut = '';
  const setupCode = await runOperatorCli(
    ['--state-dir', fixture.config.state_dir, 'grokbot-setup'],
    { stdout: (chunk) => (setupOut += chunk), stderr: () => {} },
  );
  assert.equal(setupCode, 0);
  assert.match(setupOut, /crossnode-operator/);

  // 4. Desktop Host bundle builds cleanly without pulling forbidden startup packages
  const hostBundleOut = path.join(dir, 'workbench-host.mjs');
  await buildDesktopHost(hostBundleOut, { installed: true });
  const bundledSource = await readFile(hostBundleOut, 'utf8');
  assert.match(bundledSource, /handleOperatorMcpHttpRequest|crossnode-operator/);
  assert.doesNotMatch(bundledSource, /^import\b[^\n]*@modelcontextprotocol\/sdk/m);
});
