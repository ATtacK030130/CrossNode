import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { RuntimeBundleVersion } from '../packages/coordinator/src/runtime-bundle-version.ts';
import { toolCatalogVersion } from '../packages/agent-host/src/tool-catalog-version.ts';

test('Runtime identity follows execution bundles while the control service has an independent identity', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-runtime-tools-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-runtime-tools-'));
    await fs.rm(directory, { recursive: true });
  });
  const worker = path.join(directory, 'crossnode-persistent-session.mjs');
  const mcp = path.join(directory, 'crossnode-mcp.mjs');
  const fork = path.join(directory, 'crossnode-claude-fork.mjs');
  const control = path.join(directory, 'crossnode-control-service.mjs');
  await fs.writeFile(worker, 'worker-v1');
  await fs.writeFile(mcp, 'mcp-v1');
  await fs.writeFile(fork, 'fork-v1');
  await fs.writeFile(control, 'control-v1');
  const version = new RuntimeBundleVersion(directory);
  const initial = await version.identity();
  assert.match(toolCatalogVersion, /^sha256:[a-f0-9]{64}$/);
  assert.equal(await version.identity(), initial);
  await fs.writeFile(mcp, 'mcp-v2');
  const next = await version.identity();
  assert.notEqual(next, initial);
  await fs.writeFile(worker, 'worker-v2');
  assert.notEqual(await version.identity(), next);
  const beforeFork = await version.identity();
  await fs.writeFile(fork, 'fork-v2');
  assert.notEqual(await version.identity(), beforeFork);
  const beforeControl = await version.identity();
  const controlHash = await version.controlIdentity();
  assert.match(controlHash, /^[a-f0-9]{64}$/);
  await fs.writeFile(control, 'control-v2');
  assert.equal(await version.identity(), beforeControl);
  assert.notEqual(await version.controlIdentity(), controlHash);
  await fs.writeFile(fork, 'fork-v1');
  await fs.writeFile(worker, 'worker-v1');
  await fs.writeFile(mcp, 'mcp-v1');
  await fs.writeFile(control, 'control-v1');
  assert.equal(
    await version.identity(),
    initial,
    'identity follows content instead of metadata-only churn',
  );
  await fs.unlink(control);
  assert.equal(await version.identity(), initial, 'old workers remain identifiable without a newly introduced controller');
  await assert.rejects(version.controlIdentity(), { code: 'RUNTIME_BUNDLE_UNAVAILABLE' });
  await fs.writeFile(control, 'control-v1');
  await fs.unlink(mcp);
  await assert.rejects(version.identity(), { code: 'RUNTIME_BUNDLE_UNAVAILABLE' });
});
