import * as fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from './fixture.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';

const parent = path.resolve('.crossnode');
await fs.mkdir(parent, { recursive: true });
const fixture = await createFixture(path.join(parent, 'demo-' + Date.now()));
const host = await Host.open(fixture.config);
const endpoint = await host.listen();
await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }), {
  mode: 0o600,
});
const bridgePath = fileURLToPath(new URL('../packages/mcp-bridge/src/main.ts', import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bridgePath],
  env: {
    ...(commandEnvironment() as Record<string, string>),
    CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile,
  },
  stderr: 'pipe',
});
transport.stderr?.on('data', () => {});
const client = new Client({ name: 'crossnode-real-mcp-demo', version: '0.0.1' });
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const structured =
    result.structuredContent ?? JSON.parse((result.content as Array<{ text: string }>)[0].text);
  if (result.isError) throw new Error('MCP tool failed: ' + JSON.stringify(structured));
  return structured as { execution_node_id: string; data: any };
}
async function wait(id: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await call('operations_get', { operation_id: id });
    if (result.data.status !== 'running' && result.data.status !== 'accepted') return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Command did not finish in the bounded demo wait.');
}
try {
  await client.connect(transport);
  const tools = await client.listTools();
  const info = await call('workspace_info');
  const file = (await call('files_read', { paths: ['arithmetic.mjs'] })).data.files[0];
  const changes = {
    files: [
      {
        path: 'arithmetic.mjs',
        expected_hash: file.hash,
        content: 'export function sum(a, b) { return a + b; }\n',
      },
    ],
  };
  await call('changes_preview', changes);
  const applied = await call('changes_apply', { ...changes, idempotency_key: 'demo-fix' });
  const replay = await call('changes_apply', { ...changes, idempotency_key: 'demo-fix' });
  assert.equal(replay.data.id, applied.data.id);
  const test = await wait(
    (await call('commands_start', { profile_id: 'test', idempotency_key: 'demo-test' })).data.id,
  );
  const probe = await wait(
    (await call('commands_start', { profile_id: 'probe', idempotency_key: 'demo-probe' })).data.id,
  );
  assert.equal(test.data.status, 'succeeded');
  assert.equal(test.data.result.exit_code, 0);
  assert.equal(Object.hasOwn(probe.data.result, 'stdout'), false);
  const probeOutput = await call('commands_output', { operation_id: probe.data.id });
  const execution = JSON.parse(probeOutput.data.stdout);
  assert.equal(execution.cwd, fixture.root);
  const restored = await call('changes_restore', {
    operation_id: applied.data.id,
    idempotency_key: 'demo-restore',
  });
  assert.equal(restored.data.status, 'succeeded');
  assert.equal(await fs.readFile(path.join(fixture.root, 'arithmetic.mjs'), 'utf8'), file.content);
  const report = {
    status: 'passed',
    kind: 'real_local_host_and_real_stdio_mcp_no_model',
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    tools: tools.tools.map((tool) => tool.name),
    execution_node_id: info.execution_node_id,
    operations: {
      apply: applied.data.id,
      test: test.data.id,
      probe: probe.data.id,
      restore: restored.data.id,
    },
    idempotency_replay: true,
    test_exit_code: test.data.result.exit_code,
    execution,
    restore_preserved_baseline: true,
    real_remote_agent_verified: false,
  };
  await fs.writeFile(path.join(fixture.base, 'evidence.json'), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        status: 'passed',
        evidence: path.join(fixture.base, 'evidence.json'),
        model_called: false,
        remote_server_contacted: false,
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
  await host.close();
  await fs.unlink(path.join(fixture.state, 'ready.json')).catch(() => {});
}
