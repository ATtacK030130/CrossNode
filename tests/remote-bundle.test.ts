import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { commandEnvironment } from '../packages/p0-host/src/commands.ts';

test('portable remote bundle is ASCII, hash-matched, and supports an independent MCP client', async () => {
  const repository = fileURLToPath(new URL('..', import.meta.url));
  const manifest = JSON.parse(
    await fs.readFile(path.join(repository, 'dist/remote/manifest.json'), 'utf8'),
  );
  assert.ok(manifest.artifacts.some((artifact: { filename: string }) => artifact.filename === 'crossnode-control-service.mjs'));
  for (const artifact of manifest.artifacts) {
    const bytes = await fs.readFile(path.join(repository, 'dist/remote', artifact.filename));
    assert.ok(bytes.every((byte) => byte < 128));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
  }
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-bundle-test-'));
  const fixture = await createFixture(path.join(parent, 'fixture'));
  const host = await Host.open(fixture.config);
  const client = new Client({ name: 'portable-bridge-test', version: '0.0.1' });
  try {
    const endpoint = await host.listen();
    await fs.writeFile(path.join(fixture.state, 'ready.json'), JSON.stringify({ endpoint }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(repository, 'dist/remote/crossnode-mcp.mjs')],
      env: {
        ...(commandEnvironment() as Record<string, string>),
        CROSSNODE_BRIDGE_CONFIG: fixture.bridgeFile,
      },
      stderr: 'pipe',
    });
    transport.stderr?.on('data', () => {});
    await client.connect(transport);
    const result = await client.callTool({ name: 'workspace_info', arguments: {} });
    assert.equal(result.isError, false);
    assert.equal(
      (result.structuredContent as { execution_node_id: string }).execution_node_id,
      fixture.config.node_id,
    );
  } finally {
    await client.close();
    await host.close();
    assert.equal(await fs.realpath(parent), path.resolve(parent));
    assert.equal(path.dirname(parent), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(parent).startsWith('crossnode-bundle-test-'));
    await fs.rm(parent, { recursive: true });
  }
});
