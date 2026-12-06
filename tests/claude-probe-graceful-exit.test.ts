import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { terminateOwned } from '../packages/agent-host/src/owned-process.ts';
import {
  catalogProfileSchema,
  readLocalModelCatalog,
} from '../packages/agent-host/src/model-catalog.ts';
import { readNativeQuota } from '../packages/agent-host/src/quota-native.ts';

test('terminateOwned with gracefulMs lets child finish async flush on stdin EOF without force kill', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-graceful-owned-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'flushed.txt');
  const script = path.join(dir, 'child.mjs');
  await fs.writeFile(
    script,
    `import fs from 'node:fs';
process.stdin.resume();
process.stdin.once('end', () => {
  setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(marker)}, 'flushed-cleanly');
    process.exit(0);
  }, 150);
});
console.log('ready');
`,
  );
  const child = spawn(process.execPath, [script], {
    cwd: dir,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.stdout.once('data', () => resolve());
  });
  await terminateOwned(child, { gracefulMs: 2000 });
  assert.equal(await fs.readFile(marker, 'utf8'), 'flushed-cleanly');
  assert.equal(child.exitCode, 0);
});

test('terminateOwned with gracefulMs escalates to forceful kill when child ignores stdin EOF', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-graceful-escalate-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'hung.mjs');
  await fs.writeFile(
    script,
    `process.stdin.resume();
setInterval(() => {}, 60000);
console.log('ready');
`,
  );
  const child = spawn(process.execPath, [script], {
    cwd: dir,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.stdout.once('data', () => resolve());
  });
  const started = Date.now();
  await terminateOwned(child, { gracefulMs: 120 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 100, `expected grace window before forceful kill, got ${elapsed}ms`);
  assert.ok(child.exitCode !== 0 || child.signalCode !== null);
});

test('readLocalModelCatalog waits for Claude CLI graceful exit so in-flight OAuth refresh finishes writing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-model-graceful-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const credFile = path.join(dir, 'credentials.json');
  const cli = path.join(dir, 'fake-claude.mjs');
  await fs.writeFile(
    cli,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: {
        request_id: msg.request_id,
        subtype: 'success',
        response: { models: [{ value: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6' }] },
      },
    }) + '\\n');
    // Simulate an in-flight OAuth refresh that completes ~180ms after initialize responds.
    setTimeout(() => {
      fs.writeFileSync(${JSON.stringify(credFile)}, JSON.stringify({ refreshed: true }));
      process.exit(0);
    }, 180);
  }
});
`,
  );
  const profile = catalogProfileSchema.parse({
    node_id: 'local',
    provider: 'claude',
    executable: process.execPath,
    executable_args: [cli],
  });
  const catalog = await readLocalModelCatalog(profile, 8000);
  assert.equal(catalog.models[0]?.id, 'claude-sonnet-4-6');
  assert.deepEqual(JSON.parse(await fs.readFile(credFile, 'utf8')), { refreshed: true });
});

test('readNativeQuota waits for Claude CLI graceful exit so in-flight OAuth refresh finishes writing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-quota-graceful-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const credFile = path.join(dir, 'credentials.json');
  const cli = path.join(dir, 'fake-claude-quota.mjs');
  await fs.writeFile(
    cli,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: {
        request_id: msg.request_id,
        subtype: 'success',
        response: { account: { accountUuid: 'acct-1', apiProvider: 'firstParty', tokenSource: 'claude.ai' } },
      },
    }) + '\\n');
  } else if (msg.type === 'control_request' && msg.request?.subtype === 'get_usage') {
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: {
        request_id: msg.request_id,
        subtype: 'success',
        response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 25, resets_at: '2026-12-05T08:00:00Z' },
          },
        },
      },
    }) + '\\n');
    setTimeout(() => {
      fs.writeFileSync(${JSON.stringify(credFile)}, JSON.stringify({ refreshed: true }));
      process.exit(0);
    }, 180);
  }
});
`,
  );
  const result = await readNativeQuota(
    {
      provider: 'claude',
      executable: process.execPath,
      executable_args: [cli],
      timeout_ms: 10000,
    },
    undefined,
    { environment: { ...process.env, HOME: dir, USERPROFILE: dir } },
  );
  assert.equal(result.source, 'claude_cli_usage');
  assert.equal(result.update.quota?.status, 'available');
  assert.deepEqual(JSON.parse(await fs.readFile(credFile, 'utf8')), { refreshed: true });
});
