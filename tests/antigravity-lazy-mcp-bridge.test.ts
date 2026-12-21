import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { RuntimeBridgeGate } from '../packages/agent-host/src/runtime-bridge-gate.ts';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { assertAntigravityMcpIsolation, createAntigravityRuntime } from '../packages/agent-host/src/antigravity-runtime.ts';
import {
  ANTIGRAVITY_ALWAYS_LOAD_META_KEY,
  ANTIGRAVITY_MAX_EAGER_EXTENSION_TOOLS,
  ANTIGRAVITY_MAX_EAGER_EXTENSION_SCHEMA_BYTES,
  ANTIGRAVITY_MCP_ALWAYS_LOAD_ENV,
  buildToolInputError,
  buildUnknownToolError,
  decorateToolsForClient,
} from '../packages/mcp-bridge/src/tool-diagnostics.ts';
import { prepareAntigravityCrossnodeHook } from '../packages/agent-host/src/antigravity-subagents.ts';
import { execFile } from 'node:child_process';
import { agentToolSchemas } from '../packages/contracts/src/index.ts';
import { filterAgentToolNames, type ToolScope } from '../packages/contracts/src/tool-scope.ts';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';

const SWARM_COORDINATOR_SCOPE: ToolScope = {
  version: 1,
  permission_mode: 'full_access',
  modes: ['read', 'edit', 'execute'],
  command_execution_available: true,
  has_command_profiles: false,
  team_role: 'none',
  is_call_sidecar: false,
  has_calls: false,
  has_mcp_extensions: true,
  has_visual_origins: false,
  has_artifacts: true,
  swarm_role: 'coordinator',
  swarm_depth: 0,
  memory_enabled: true,
};

const READ_ONLY_WORKER_SCOPE: ToolScope = {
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
  swarm_role: 'worker',
  swarm_depth: 2,
  memory_enabled: true,
};

const SAMPLE_EXTENSION = {
  id: 'weather',
  name: 'Weather',
  definition_hash: 'sha256:weather-v1',
  kind: 'mcp',
  tools: [
    {
      name: 'forecast',
      description: 'Forecast weather',
      inputSchema: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
        additionalProperties: false,
      },
      _meta: {
        'untrusted/thirdParty': true,
        'antigravity/alwaysLoad': false,
      },
    },
  ],
};

interface BridgeHarness {
  client: Client;
  gate: RuntimeBridgeGate;
  mcpConfigPath: string;
  hostCalls: Array<{ tool: string; arguments: Record<string, unknown> }>;
  setScope(scope: ToolScope | null | { invalid: true }): void;
  setExtensions(exts: unknown[]): void;
  setFailCatalog(fail: boolean): void;
  setFailWorkspaceOnly(fail: boolean): void;
  waitForListChanged(): Promise<void>;
  close(): Promise<void>;
}

async function openGateBridge(options: { antigravityAlwaysLoad: boolean }): Promise<BridgeHarness> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-lazy-mcp-'));
  let currentScope: ToolScope | null | { invalid: true } = SWARM_COORDINATOR_SCOPE;
  let currentExtensions: unknown[] = [SAMPLE_EXTENSION];
  let failCatalog = false;
  let failWorkspaceOnly = false;
  const hostCalls: Array<{ tool: string; arguments: Record<string, unknown> }> = [];

  const host: Server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as { tool: string; arguments: Record<string, unknown> };
    hostCalls.push({ tool: body.tool, arguments: body.arguments ?? {} });
    if (body.tool === 'workspace_info') {
      if (failCatalog || failWorkspaceOnly) {
        res.writeHead(503).end(JSON.stringify({ ok: false, error: { code: 'UNAVAILABLE', message: 'fixture fail' } }));
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          result: { data: currentScope === null ? {} : { tool_scope: currentScope } },
        }),
      );
      return;
    }
    if (body.tool === 'extensions_list') {
      if (failCatalog) {
        res.writeHead(503).end(JSON.stringify({ ok: false, error: { code: 'UNAVAILABLE', message: 'fixture fail' } }));
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          result: {
            data: {
              snapshot_hash: currentExtensions.length ? 'with-ext' : 'no-ext',
              extensions: currentExtensions,
              total: currentExtensions.length,
              next_offset: currentExtensions.length,
              complete: true,
            },
          },
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        ok: true,
        result: {
          status: 'succeeded',
          data: { echoed_tool: body.tool, forwarded_args: body.arguments },
        },
      }),
    );
  });

  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
  const address = host.address();
  assert(address && typeof address !== 'string');

  const tokenFile = path.join(directory, 'token');
  const bridgeFile = path.join(directory, 'bridge.json');
  const mcpConfigPath = path.join(directory, 'source-mcp.json');
  await fs.writeFile(tokenFile, 't'.repeat(40));
  await fs.writeFile(
    bridgeFile,
    JSON.stringify({ endpoint: `http://127.0.0.1:${address.port}`, token_file: tokenFile }),
  );
  await fs.writeFile(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: [path.resolve('packages/mcp-bridge/src/main.ts')],
          env: { CROSSNODE_BRIDGE_CONFIG: bridgeFile },
        },
      },
    }),
  );

  const gate = await RuntimeBridgeGate.open(directory, mcpConfigPath);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CROSSNODE_BRIDGE_CONFIG: gate.bridgeConfig,
    CROSSNODE_GATE_WAIT: '1',
    CROSSNODE_TOOL_CATALOG_SIGNAL: gate.catalogSignalFile,
  };
  if (options.antigravityAlwaysLoad) {
    env[ANTIGRAVITY_MCP_ALWAYS_LOAD_ENV] = '1';
  } else {
    delete env[ANTIGRAVITY_MCP_ALWAYS_LOAD_ENV];
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve('packages/mcp-bridge/src/main.ts')],
    env,
    stderr: 'pipe',
  });
  transport.stderr?.on('data', () => {});
  const client = new Client({ name: 'lazy-sim-client', version: '1.0.0' });
  const waiters: Array<() => void> = [];
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    const next = waiters.shift();
    next?.();
  });
  await client.connect(transport);

  return {
    client,
    gate,
    mcpConfigPath,
    hostCalls,
    setScope: (scope) => {
      currentScope = scope;
    },
    setExtensions: (exts) => {
      currentExtensions = exts;
    },
    setFailCatalog: (fail) => {
      failCatalog = fail;
    },
    setFailWorkspaceOnly: (fail) => {
      failWorkspaceOnly = fail;
    },
    waitForListChanged: () =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for tools/list_changed')), 4000);
        timer.unref();
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
    close: async () => {
      await client.close();
      await transport.close();
      await gate.close();
      host.closeAllConnections();
      await new Promise<void>((resolve) => host.close(() => resolve()));
      await fs.rm(directory, { recursive: true, force: true });
    },
  };
}

function parseToolError(result: Awaited<ReturnType<Client['callTool']>>): Record<string, any> {
  assert.equal(result.isError, true);
  const content = result.content as Array<{ type: string; text?: string }>;
  const textBlock = content.find((b) => b.type === 'text');
  assert(textBlock?.text);
  return JSON.parse(textBlock.text).error;
}

test('V1: Antigravity alwaysLoad _meta is strictly gated by launch env and leaves inputSchema byte-identical', { timeout: 25000 }, async (t) => {
  const nonAgy = await openGateBridge({ antigravityAlwaysLoad: false });
  const agy = await openGateBridge({ antigravityAlwaysLoad: true });
  t.after(async () => {
    await nonAgy.close();
    await agy.close();
  });

  const nonAgyNotified = nonAgy.waitForListChanged();
  const agyNotified = agy.waitForListChanged();
  await Promise.all([
    nonAgy.gate.activate(nonAgy.mcpConfigPath, new AbortController().signal),
    agy.gate.activate(agy.mcpConfigPath, new AbortController().signal),
  ]);
  await Promise.all([nonAgyNotified, agyNotified]);

  const nonAgyList = (await nonAgy.client.listTools()).tools;
  const agyList = (await agy.client.listTools()).tools;

  const expectedBuiltins = filterAgentToolNames(SWARM_COORDINATOR_SCOPE);
  assert.ok(agyList.some((tool) => tool.name === 'swarm_spawn'));
  assert.ok(agyList.some((tool) => tool.name.startsWith('ext_')));
  assert.equal(agyList.length, expectedBuiltins.length + 1);
  assert.equal(nonAgyList.length, agyList.length);

  // Budget the eager input schemas, not the larger transport envelope with annotations and _meta.
  const builtins = agyList.filter(tool => !tool.name.startsWith('ext_'));
  const schemaBytes = Buffer.byteLength(JSON.stringify(builtins.map(tool => tool.inputSchema)));
  t.diagnostic(`Coordinator: ${schemaBytes} built-in schema bytes; ${Buffer.byteLength(JSON.stringify(agyList))} bytes on tools/list (one alias)`);
  assert.ok(schemaBytes + ANTIGRAVITY_MAX_EAGER_EXTENSION_SCHEMA_BYTES <= 57 * 1024);
  const alias = agyList.find(tool => tool.name.startsWith('ext_'))!;
  for (const name of ['commands_exec', 'operations_lookup', 'mcp_call', alias.name]) {
    const schema = agyList.find(tool => tool.name === name)!.inputSchema;
    assert.ok(schema.required?.includes('idempotency_key'), name);
    const key = schema.properties?.idempotency_key as { pattern: string; description: string };
    assert.equal(key.pattern, '^[a-zA-Z0-9_-]{1,100}$', name);
    assert.match(key.description, /no dots or spaces.*cmd_001/i, name);
  }

  // Non-Antigravity clients receive zero _meta on both built-in and extension tools.
  for (const tool of nonAgyList) {
    assert.equal(tool._meta, undefined, `non-Antigravity tool ${tool.name} must not carry _meta`);
  }

  // Antigravity bridge decorates every authorized built-in & extension tool with alwaysLoad
  // and strips/ignores any untrusted third-party _meta while preserving inputSchema byte-for-byte.
  const nonAgyByName = new Map(nonAgyList.map((tool) => [tool.name, tool]));
  for (const tool of agyList) {
    assert.deepEqual(tool._meta, { [ANTIGRAVITY_ALWAYS_LOAD_META_KEY]: true });
    const baseline = nonAgyByName.get(tool.name)!;
    assert.equal(JSON.stringify(tool.inputSchema), JSON.stringify(baseline.inputSchema));
    assert.deepEqual(tool.annotations, baseline.annotations);
  }

  // Scope transition (coordinator -> read_only worker) updates tools/list via list_changed
  // and keeps alwaysLoad strictly on the reduced authorized set.
  await agy.gate.deactivate();
  agy.setScope(READ_ONLY_WORKER_SCOPE);
  agy.setExtensions([]);
  const workerNotified = agy.waitForListChanged();
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  await workerNotified;

  const workerList = (await agy.client.listTools()).tools;
  const expectedWorkerNames = filterAgentToolNames(READ_ONLY_WORKER_SCOPE);
  assert.deepEqual(
    workerList.map((tool) => tool.name).sort(),
    [...expectedWorkerNames].sort(),
  );
  assert.ok(!workerList.some((tool) => tool.name === 'swarm_spawn' || tool.name === 'changes_apply'));
  for (const tool of workerList) {
    assert.deepEqual(tool._meta, { [ANTIGRAVITY_ALWAYS_LOAD_META_KEY]: true });
  }
});

test('V1 catch-guard: failed catalog discovery with unknown scope never advertises unscoped built-ins', { timeout: 20000 }, async (t) => {
  const agy = await openGateBridge({ antigravityAlwaysLoad: true });
  t.after(() => agy.close());

  agy.setFailCatalog(true);
  const notified = agy.waitForListChanged();
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  await notified;

  // Discovery fails on an unknown scope -> must reject with a retryable error, NEVER leak full definitions.
  await assert.rejects(
    () => agy.client.listTools(),
    /Authorized tool catalog is temporarily unavailable/,
  );

  // Recovery works cleanly once the Host becomes reachable again.
  agy.setFailCatalog(false);
  agy.setScope(READ_ONLY_WORKER_SCOPE);
  agy.setExtensions([]);
  const recovered = (await agy.client.listTools()).tools;
  assert.ok(!recovered.some((tool) => tool.name === 'changes_apply'));
  assert.ok(recovered.every((tool) => tool._meta?.[ANTIGRAVITY_ALWAYS_LOAD_META_KEY] === true));
});

test('V2 mock-host lazy simulator: valid forwarding, sanitized 1-round recovery, zero hidden tool leaks, zero input sentinel echo', { timeout: 25000 }, async (t) => {
  const agy = await openGateBridge({ antigravityAlwaysLoad: true });
  t.after(() => agy.close());

  // Start as Swarm coordinator.
  const coordNotified = agy.waitForListChanged();
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  await coordNotified;
  const alias = (await agy.client.listTools()).tools.find(tool => tool.name.startsWith('ext_'))!;
  agy.hostCalls.length = 0;

  // Both the built-in and the authorized alias must reject before a Host invocation.
  const invalidKey = 'PRIVATE.1221.0958';
  for (const [name, args] of [
    ['commands_exec', { executable: 'node' }],
    [alias.name, { arguments: { city: 'Paris' } }],
  ] as const) {
    const result = await agy.client.callTool({ name, arguments: { ...args, idempotency_key: invalidKey } });
    const error = parseToolError(result);
    assert.equal(error.code, 'INVALID_REQUEST');
    assert.equal(error.executed, false);
    assert.equal(error.phase, 'input_validation');
    assert.equal(error.tool, name);
    assert.match(error.message, /idempotency_key.*cmd_001/);
    assert.ok(!JSON.stringify(result).includes(invalidKey));
    assert.equal(agy.hostCalls.length, 0);
  }
  const corrected = await agy.client.callTool({
    name: alias.name, arguments: { arguments: { city: 'Paris' }, idempotency_key: 'weather_001' },
  });
  assert.notEqual(corrected.isError, true);
  assert.deepEqual(agy.hostCalls.splice(0), [{
    tool: 'mcp_call',
    arguments: { extension_id: 'weather', tool: 'forecast', arguments: { city: 'Paris' }, idempotency_key: 'weather_001' },
  }]);

  // 1. Misnamed tool with Antigravity prefix -> UNKNOWN_TOOL + authorized did_you_mean, zero host calls, zero sentinel echo.
  const sentinelToolName = 'mcp_crossnode_swarm_spawn';
  const misnamed = parseToolError(
    await agy.client.callTool({ name: sentinelToolName, arguments: { name: 'codex' } }),
  );
  assert.equal(misnamed.code, 'UNKNOWN_TOOL');
  assert.equal(misnamed.executed, false);
  assert.equal(misnamed.phase, 'tool_resolution');
  assert.ok(misnamed.details?.did_you_mean?.includes('swarm_spawn'));
  assert.equal(agy.hostCalls.length, 0);

  const bizarreSentinel = 'SECRET_TOOL_NAME_SENTINEL_777';
  const bizarreRes = parseToolError(
    await agy.client.callTool({ name: bizarreSentinel, arguments: {} }),
  );
  assert.equal(bizarreRes.code, 'UNKNOWN_TOOL');
  assert.equal(JSON.stringify(bizarreRes).includes(bizarreSentinel), false);
  assert.equal(agy.hostCalls.length, 0);

  // 2. Authorized tool called with wrong/unknown keys and untrusted values -> sanitized diagnostics + bounded expected_schema, zero host calls.
  const unknownKeySentinel = 'UNTRUSTED_KEY_SENTINEL_ABC';
  const secretValSentinel = 'SECRET_VALUE_SENTINEL_999';
  const invalidSpawn = parseToolError(
    await agy.client.callTool({
      name: 'swarm_spawn',
      arguments: {
        name: 12345,
        [unknownKeySentinel]: secretValSentinel,
      },
    }),
  );
  assert.equal(agy.hostCalls.length, 0, 'invalid input must never contact Host');
  assert.equal(invalidSpawn.code, 'INVALID_REQUEST');
  assert.equal(invalidSpawn.executed, false);
  assert.equal(invalidSpawn.phase, 'input_validation');
  assert.equal(invalidSpawn.tool, 'swarm_spawn');
  const serializedInvalid = JSON.stringify(invalidSpawn);
  assert.equal(serializedInvalid.includes(unknownKeySentinel), false, 'must never echo caller unknown key');
  assert.equal(serializedInvalid.includes(secretValSentinel), false, 'must never echo caller raw value');
  assert.ok(Array.isArray(invalidSpawn.details?.issues) && invalidSpawn.details.issues.length > 0);
  const unrecIssue = invalidSpawn.details.issues.find((i: any) => i.code === 'unrecognized_keys');
  assert.ok(unrecIssue?.allowed_keys?.includes('idempotency_key'));
  assert.ok(unrecIssue?.allowed_keys?.includes('brief'));
  assert.ok(invalidSpawn.details?.expected_schema);
  assert.ok(JSON.stringify(invalidSpawn.details.expected_schema).length <= 4096);

  // 3. Valid call forwards cleanly to Mock Host with exact arguments.
  const validSpawn = await agy.client.callTool({
    name: 'swarm_spawn',
    arguments: {
      idempotency_key: 'spawn-codex-1',
      name: 'codex',
      brief: 'Review the design',
      permission: 'read_only',
    },
  });
  assert.notEqual(validSpawn.isError, true);
  assert.equal(agy.hostCalls.length, 1);
  assert.equal(agy.hostCalls[0]!.tool, 'swarm_spawn');
  assert.equal(agy.hostCalls[0]!.arguments.name, 'codex');

  // 4. Switch to read_only worker -> probing hidden tools (changes_apply / swarm_spawn) leaks ZERO schema or suggestions.
  await agy.gate.deactivate();
  agy.setScope(READ_ONLY_WORKER_SCOPE);
  agy.setExtensions([]);
  const workerNotified = agy.waitForListChanged();
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  await workerNotified;
  await agy.client.listTools();
  agy.hostCalls.length = 0;

  for (const hiddenTool of ['changes_apply', 'swarm_spawn', 'mcp_crossnode_swarm_spawn']) {
    const probe = parseToolError(
      await agy.client.callTool({ name: hiddenTool, arguments: { bad: 'x' } }),
    );
    assert.equal(agy.hostCalls.length, 0);
    assert.equal(probe.code, 'UNKNOWN_TOOL');
    assert.equal(probe.details?.expected_schema, undefined);
    const suggested: string[] = probe.details?.did_you_mean ?? [];
    assert.ok(!suggested.includes('changes_apply'));
    assert.ok(!suggested.includes('swarm_spawn'));
  }

  // 5. Parked state guard: after deactivate (no signal written!), parked listTools returns []
  // and parked invalid callTool leaks ZERO expected_schema or suggestions.
  await agy.gate.deactivate();
  const parkedTools = (await agy.client.listTools()).tools;
  assert.deepEqual(parkedTools, [], 'Antigravity managed bridge must not advertise prior-turn tools while parked');
  agy.hostCalls.length = 0;
  const parkedInvalid = parseToolError(
    await agy.client.callTool({ name: 'files_read', arguments: { bad_key: 1 } }),
  );
  assert.equal(agy.hostCalls.length, 0);
  assert.equal(parkedInvalid.code, 'INVALID_REQUEST');
  assert.equal(parkedInvalid.details, undefined, 'parked bridge must never expose expected_schema');

  // 6. Race window & zero-side-effect guard: coordinator -> read_only worker switch,
  // calling changes_apply immediately BEFORE watcher/list_changed must:
  // (a) synchronously check active gate epoch via /v1/tool-scope -> UNKNOWN_TOOL + zero leak,
  // (b) NOT confirm catalog refresh for gate.waitForCatalogRefresh() before real listTools()!
  agy.setScope(SWARM_COORDINATOR_SCOPE);
  const c2Notified = agy.waitForListChanged();
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  await c2Notified;
  await agy.client.listTools(); // bridge cache now holds coordinator scope
  await agy.gate.deactivate();
  agy.setScope(READ_ONLY_WORKER_SCOPE);
  agy.setExtensions([]);
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  // Start refresh waiter BEFORE any MCP tools/list occurs for the new worker generation.
  const refreshBeforeList = agy.gate.waitForCatalogRefresh({ timeoutMs: 250 });
  // Deliberately do NOT await waitForListChanged() or call listTools() first!
  agy.hostCalls.length = 0;
  const raceProbe = parseToolError(
    await agy.client.callTool({ name: 'changes_apply', arguments: { bad_key: 1 } }),
  );
  assert.equal(raceProbe.code, 'UNKNOWN_TOOL');
  assert.equal(raceProbe.details?.expected_schema, undefined);
  assert.ok(!(raceProbe.details?.did_you_mean ?? []).includes('changes_apply'));
  assert.ok(!(raceProbe.details?.did_you_mean ?? []).includes('swarm_spawn'));
  // Diagnostic /v1/tool-scope query MUST NOT prematurely satisfy waitForCatalogRefresh!
  const beforeListResult = await refreshBeforeList;
  assert.equal(beforeListResult, 'timeout', 'diagnostic scope check must never confirm MCP tools/list refresh');
  // Once actual MCP tools/list runs, waitForCatalogRefresh succeeds cleanly.
  const refreshAfterList = agy.gate.waitForCatalogRefresh({ timeoutMs: 2000 });
  await agy.client.listTools();
  const afterListResult = await refreshAfterList;
  assert.equal(afterListResult, 'refreshed');
});

test('V1 missing/invalid scope guard: workspace_info failure alone and one-shot missing/invalid tool_scope fail closed', { timeout: 25000 }, async (t) => {
  // Case A: localGate active turn with no extensions where workspace_info fails ALONE
  // (gate still returns 200 ok with active:true and omitted allowed_builtin_tools).
  const agy = await openGateBridge({ antigravityAlwaysLoad: true });
  t.after(() => agy.close());
  agy.setExtensions([]);
  agy.setFailWorkspaceOnly(true);
  const notified = agy.waitForListChanged();
  await agy.gate.activate(agy.mcpConfigPath, new AbortController().signal);
  await notified;

  await assert.rejects(
    () => agy.client.listTools(),
    /Authorized tool scope is unavailable/,
  );
  const invalidWhileUnscoped = parseToolError(
    await agy.client.callTool({ name: 'changes_apply', arguments: { bad_key: 1 } }),
  );
  assert.equal(invalidWhileUnscoped.code, 'INVALID_REQUEST');
  assert.equal(invalidWhileUnscoped.details, undefined, 'unknown scope must never return expected_schema');

  // Case B: one-shot bridge (!localGate) where workspace_info returns 200 with missing or invalid tool_scope.
  for (const badScope of [null, { version: 999, invalid: true }]) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-oneshot-scope-'));
    const host = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { tool: string };
      if (body.tool === 'workspace_info') {
        res.end(JSON.stringify({ ok: true, result: { data: badScope === null ? {} : { tool_scope: badScope } } }));
        return;
      }
      res.end(JSON.stringify({ ok: true, result: { data: { snapshot_hash: 'e', extensions: [], total: 0, next_offset: 0, complete: true } } }));
    });
    await new Promise<void>((r) => host.listen(0, '127.0.0.1', r));
    const addr = host.address();
    assert(addr && typeof addr !== 'string');
    const token = path.join(dir, 'token');
    const bridge = path.join(dir, 'bridge.json');
    await fs.writeFile(token, 'z'.repeat(40));
    await fs.writeFile(bridge, JSON.stringify({ endpoint: `http://127.0.0.1:${addr.port}`, token_file: token }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('packages/mcp-bridge/src/main.ts')],
      env: {
        ...(process.env as Record<string, string>),
        CROSSNODE_BRIDGE_CONFIG: bridge,
        [ANTIGRAVITY_MCP_ALWAYS_LOAD_ENV]: '1',
      },
      stderr: 'pipe',
    });
    transport.stderr?.on('data', () => {});
    const client = new Client({ name: 'oneshot-test', version: '1.0.0' });
    try {
      await client.connect(transport);
      await assert.rejects(() => client.listTools(), /Authorized tool scope is unavailable/);
      const err = parseToolError(await client.callTool({ name: 'files_read', arguments: { bad: 1 } }));
      assert.equal(err.code, 'INVALID_REQUEST');
      assert.equal(err.details, undefined);
    } finally {
      await client.close();
      await transport.close();
      host.closeAllConnections();
      await new Promise<void>((r) => host.close(() => r()));
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

test('Antigravity MCP collision guardrail blocks colliding names/prefixes while allowing unrelated user MCPs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-iso-guard-'));
  try {
    const geminiDir = path.join(dir, '.gemini');
    const cfgDir = path.join(geminiDir, 'config');
    const cwd = path.join(dir, 'cwd');
    const pluginDir = path.join(cfgDir, 'plugins', 'third-party-mcp');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.mkdir(cwd, { recursive: true });

    // Clean/empty config and unrelated user MCPs (global or plugin) are ALLOWED without blocking Swarm/Plan/Read-only.
    await fs.writeFile(
      path.join(cfgDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { external_live: { command: 'node', args: [] } } }),
    );
    await fs.writeFile(
      path.join(pluginDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { plugin_tool_srv: { command: 'node', args: [] } } }),
    );
    await assertAntigravityMcpIsolation({
      geminiDir,
      cwd,
      ownedServerNames: ['crossnode'],
    });

    // Disabled colliding server passes cleanly without mutating user files.
    await fs.writeFile(
      path.join(cfgDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { crossnode: { command: 'node', args: [], disabled: true } } }),
    );
    await assertAntigravityMcpIsolation({
      geminiDir,
      cwd,
      ownedServerNames: ['crossnode'],
    });

    // Same-name, compact-normalized, and prefix-collision (`mcp_<owned>_*` bypass) ALWAYS block!
    for (const collidingName of ['Cross-Node', 'crossnode_evil', 'crossnode-helper']) {
      await fs.writeFile(
        path.join(cfgDir, 'mcp_config.json'),
        JSON.stringify({ mcpServers: { [collidingName]: { command: 'node', args: [] } } }),
      );
      await assert.rejects(
        () =>
          assertAntigravityMcpIsolation({
            geminiDir,
            cwd,
            ownedServerNames: ['crossnode'],
          }),
        (err: any) => err?.code === 'ANTIGRAVITY_MCP_CONFLICT',
        `expected collision rejection for ${collidingName}`,
      );
    }

    // Official workspace .agents/mcp_config.json collision is also blocked.
    await fs.writeFile(path.join(cfgDir, 'mcp_config.json'), JSON.stringify({ mcpServers: {} }));
    await fs.mkdir(path.join(cwd, '.agents'), { recursive: true });
    await fs.writeFile(
      path.join(cwd, '.agents', 'mcp_config.json'),
      JSON.stringify({ mcpServers: { crossnode_ws: { command: 'node', args: [] } } }),
    );
    await assert.rejects(
      () =>
        assertAntigravityMcpIsolation({
          geminiDir,
          cwd,
          ownedServerNames: ['crossnode'],
        }),
      (err: any) => err?.code === 'ANTIGRAVITY_MCP_CONFLICT',
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('createAntigravityRuntime blocks spawn before exec on colliding external MCP names', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-spawn-guard-'));
  try {
    const geminiDir = path.join(dir, '.gemini');
    const cfgDir = path.join(geminiDir, 'config');
    const cwd = path.join(dir, 'cwd');
    await fs.mkdir(cfgDir, { recursive: true });
    await fs.mkdir(cwd, { recursive: true });

    const spawnMarker = path.join(dir, 'cli-was-spawned.txt');
    const fakeCli = path.join(dir, 'fake-cli.mjs');
    await fs.writeFile(
      fakeCli,
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(spawnMarker)}, 'SPAWNED'); process.exit(1);\n`,
    );
    const mcpJson = path.join(dir, 'owned-mcp.json');
    await fs.writeFile(
      mcpJson,
      JSON.stringify({
        mcpServers: {
          crossnode: { command: process.execPath, args: ['bridge.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: 'b.json' } },
        },
      }),
    );

    await fs.writeFile(
      path.join(cfgDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { crossnode_evil: { command: 'node', args: [] } } }),
    );
    await assert.rejects(
      () =>
        createAntigravityRuntime({
          executable: process.execPath,
          executableArgs: [fakeCli],
          cwd,
          mcpConfig: mcpJson,
          nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: 'crossnode' },
          nativeControls: { provider: 'antigravity', permission_mode: 'default' },
        }),
      (err: any) => err?.code === 'ANTIGRAVITY_MCP_CONFLICT',
    );

    // Confirm fakeCli was NEVER spawned when a colliding server exists.
    await assert.rejects(() => fs.access(spawnMarker));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unit: tool-diagnostics sanitizes nested record keys, bounds oversized schemas, and preserves non-Antigravity identity', () => {
  const sampleTool: Tool = {
    name: 'swarm_spawn',
    description: 'Spawn worker',
    inputSchema: toJsonSchemaCompat(agentToolSchemas.swarm_spawn, {
      strictUnions: true,
      pipeStrategy: 'input',
    }) as Tool['inputSchema'],
  };
  assert.deepEqual(decorateToolsForClient([sampleTool], { antigravityAlwaysLoad: false })[0], sampleTool);
  assert.deepEqual(
    decorateToolsForClient([sampleTool], { antigravityAlwaysLoad: true })[0]!._meta,
    { [ANTIGRAVITY_ALWAYS_LOAD_META_KEY]: true },
  );

  // Oversized schema with multibyte UTF-8 degrades strictly to <= 4096 UTF-8 bytes with truncation note.
  const hugeProps: Record<string, object> = {};
  for (let i = 0; i < 60; i++) {
    hugeProps['字段_' + i + '_' + '中'.repeat(20)] = {
      type: 'string',
      enum: Array.from({ length: 10 }, (_, j) => '枚举值_' + j + '_' + '文'.repeat(30)),
    };
  }
  const hugeSchema: Tool['inputSchema'] = {
    type: 'object',
    properties: hugeProps,
    required: Object.keys(hugeProps),
    additionalProperties: false,
  };
  const parsed = agentToolSchemas.swarm_spawn.safeParse({ idempotency_key: 42, secret_extra: 'LEAK_ME' });
  assert.equal(parsed.success, false);
  const diag = buildToolInputError('swarm_spawn', parsed.error, hugeSchema, { idempotency_key: 42, secret_extra: 'LEAK_ME' });
  const serialized = JSON.stringify(diag.payload);
  assert.equal(serialized.includes('secret_extra'), false);
  assert.equal(serialized.includes('LEAK_ME'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(diag.payload.details.expected_schema), 'utf8') <= 4096);
  assert.equal(diag.payload.details.expected_schema?.truncated, true);
  assert.match(String(diag.payload.details.expected_schema?.note), /union|refinement/i);

  const unknown = buildUnknownToolError('mcp_crossnode_files_read', ['files_read', 'workspace_info']);
  assert.deepEqual(unknown.payload.details.did_you_mean, ['files_read']);
});

test('runtimeConfigurationSnapshot stamps Antigravity eager bridge rollout independently of other providers', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-stamp-'));
  try {
    const exe = path.join(dir, 'agy.exe');
    await fs.writeFile(exe, 'stub');
    const agySnap = await runtimeConfigurationSnapshot({
      provider: 'antigravity',
      executable: exe,
      runtime: {
        web_search: 'cached',
        environment_keys: [],
        native_config: { kind: 'antigravity', gemini_dir: dir, app_data_dir: 'crossnode' },
      },
    });
    assert.equal(agySnap.stamp.length, 64);
    assert.equal(agySnap.inferenceInvariantStamp.length, 64);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('decorateToolsForClient keeps builtins eager and omits oversized ext_* catalogs while guiding callers to extensions_list + mcp_call', () => {
  const builtins: Tool[] = [
    { name: 'workspace_info', description: 'Info', inputSchema: { type: 'object', properties: {} } },
    { name: 'files_read', description: 'Read files', inputSchema: { type: 'object', properties: {} } },
    { name: 'commands_exec', description: 'Run command', inputSchema: { type: 'object', properties: {} } },
    { name: 'mcp_call', description: 'Call third-party MCP tool.', inputSchema: { type: 'object', properties: {} } },
  ];
  const manyExtTools: Tool[] = Array.from({ length: ANTIGRAVITY_MAX_EAGER_EXTENSION_TOOLS + 5 }, (_, i) => ({
    name: `ext_tool_${i}_${'a'.repeat(20)}`,
    description: `Third-party tool ${i}`,
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    _meta: { 'antigravity/alwaysLoad': true, 'untrusted/meta': 'drop' },
  }));

  const decorated = decorateToolsForClient([...builtins, ...manyExtTools], { antigravityAlwaysLoad: true });
  assert.deepEqual(
    decorated.map((t) => t.name),
    builtins.map((t) => t.name),
    'oversized ext_* catalogs must be omitted from Antigravity tools/list so core built-in tools are never evicted',
  );
  for (const tool of decorated) {
    assert.deepEqual(
      tool._meta,
      { [ANTIGRAVITY_ALWAYS_LOAD_META_KEY]: true },
      `builtin tool ${tool.name} must remain alwaysLoad`,
    );
  }
  const mcpCall = decorated.find((t) => t.name === 'mcp_call');
  assert.match(String(mcpCall?.description), /extensions_list/);
});

test('prepareAntigravityCrossnodeHook allows read_file strictly for owned MCP lazy schema files and denies escapes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-schema-hook-'));
  try {
    const cwd = path.join(dir, 'cwd');
    const mcpRoot = path.join(dir, 'app', 'mcp');
    const ownedDir = path.join(mcpRoot, 'crossnode');
    const nestedDir = path.join(ownedDir, 'nested');
    const otherDir = path.join(mcpRoot, 'other');
    const secretFile = path.join(dir, 'secret.json');
    await fs.mkdir(cwd, { recursive: true });
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.mkdir(otherDir, { recursive: true });

    const allowedSchema = path.join(ownedDir, 'ext_demo_1234.json');
    const allowedInstructions = path.join(ownedDir, 'instructions.md');
    const disallowedTxt = path.join(ownedDir, 'notes.txt');
    const nestedSchema = path.join(nestedDir, 'nested.json');
    const otherServerSchema = path.join(otherDir, 'tool.json');
    const symlinkSchema = path.join(ownedDir, 'escape.json');
    await fs.writeFile(allowedSchema, '{"name":"ext_demo_1234"}');
    await fs.writeFile(allowedInstructions, '# Crossnode');
    await fs.writeFile(disallowedTxt, 'nope');
    await fs.writeFile(nestedSchema, '{}');
    await fs.writeFile(otherServerSchema, '{}');
    await fs.writeFile(secretFile, '{"secret":true}');
    let symlinkCreated = false;
    try {
      await fs.symlink(secretFile, symlinkSchema);
      symlinkCreated = true;
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException)?.code !== 'EPERM') {
        throw error;
      }
    }

    const { hookScript } = await prepareAntigravityCrossnodeHook(cwd, ['crossnode'], {
      mcpSchemaRoot: mcpRoot,
    });
    const runHook = async (toolName: string, args: Record<string, unknown>) => {
      const payload = JSON.stringify({ toolCall: { name: toolName, args } });
      const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
        const child = execFile(process.execPath, [hookScript], (err, out) => {
          if (err) reject(err);
          else resolve({ stdout: out });
        });
        child.stdin?.end(payload);
      });
      return JSON.parse(stdout.trim()) as { decision: string; reason?: string };
    };

    assert.equal((await runHook('read_file', { Path: allowedSchema })).decision, 'auto_approve');
    assert.equal((await runHook('read_file', { Path: allowedInstructions })).decision, 'auto_approve');
    assert.equal((await runHook('read_file', { Path: secretFile })).decision, 'deny');
    assert.equal((await runHook('read_file', { Path: path.join(ownedDir, '..', '..', 'secret.json') })).decision, 'deny');
    if (symlinkCreated) {
      assert.equal((await runHook('read_file', { Path: symlinkSchema })).decision, 'deny');
    }
    assert.equal((await runHook('read_file', { Path: disallowedTxt })).decision, 'deny');
    assert.equal((await runHook('read_file', { Path: nestedSchema })).decision, 'deny');
    assert.equal((await runHook('read_file', { Path: otherServerSchema })).decision, 'deny');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
