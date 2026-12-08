import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readLocalModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import { runCodex } from '../packages/agent-host/src/codex.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AgentConnectionTests } from '../packages/coordinator/src/agent-connection-tests.ts';

async function createBadConfigCodexFixture(dir: string) {
  const script = path.join(dir, 'codex-old-cli.mjs');
  await fs.writeFile(
    script,
    `import { createInterface } from 'node:readline';
const send = (msg) => console.log(JSON.stringify(msg));
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (!m.id) continue;
  if (m.method === 'initialize') {
    send({ id: m.id, result: {} });
  } else if (m.method === 'config/read') {
    send({
      id: m.id,
      error: {
        code: -32603,
        message: 'Error loading configuration: unknown variant \`default\`, expected one of \`fast\`, \`flex\` for service_tier (secret-token-should-not-leak)',
      },
    });
  } else {
    send({ id: m.id, result: {} });
  }
}
`,
  );
  return script;
}

test('Codex config/read RPC rejection reports CODEX_CONFIG_UNREADABLE across model catalog, runtime, and model test runner without leaking raw config details', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-cfg-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const script = await createBadConfigCodexFixture(dir);

  // 1. Model catalog read
  const catalog = await readLocalModelCatalog({
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [script],
    web_search: 'disabled',
    environment_keys: [],
  });
  assert.equal(catalog.source, 'unavailable');
  assert.equal(catalog.reason, 'CODEX_CONFIG_UNREADABLE');
  assert.deepEqual(catalog.models, []);

  // 2. Direct Codex runtime + runtimeFailure mapping
  const bridge = { call: async () => ({}) } as unknown as Parameters<typeof runCodex>[0]['bridge'];
  let caught: unknown;
  try {
    await runCodex({
      executable: process.execPath,
      executableArgs: [script],
      cwd: dir,
      prompt: 'hi',
      webSearch: 'disabled',
      bridge,
      signal: new AbortController().signal,
      emit: () => {},
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.equal((caught as { code?: string }).code, 'CODEX_CONFIG_UNREADABLE');
  assert.doesNotMatch(caught.message, /secret-token-should-not-leak/);

  const diag = runtimeFailure(caught, {
    code: 'CODEX_SESSION_FAILED',
    provider: 'codex',
    phase: 'initializing_agent',
  });
  assert.equal(diag.underlying_code, 'CODEX_CONFIG_UNREADABLE');
  assert.equal(diag.reason, 'codex_config_unreadable');
  assert.match(diag.message, /config\.toml/);

  // 3. Agent model-call test runner
  const inputFile = path.join(dir, 'test-input.json');
  const nonce = createHash('sha256').update('codex-config-unreadable').digest('hex').slice(0, 32);
  await fs.writeFile(
    inputFile,
    JSON.stringify({
      profile: {
        id: 'codex-test',
        name: 'Codex',
        node_id: 'local',
        provider: 'codex',
        executable: process.execPath,
        executable_args: [script],
        environment_keys: [],
        web_search: 'disabled',
      },
      nonce,
      timeout_ms: 15000,
      monitor_stdin: false,
    }),
  );

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--experimental-strip-types', path.resolve('packages/agent-host/src/agent-test-runner.ts'), inputFile],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
    child.once('error', reject);
    child.once('close', () => resolve(out));
  });

  const frames = stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const result = frames.find((frame) => frame.kind === 'agent_test.result');
  assert.ok(result, 'expected agent_test.result frame');
  assert.equal(result.status, 'failed');
  assert.equal(result.model_call_attempted, false);
  assert.equal(result.reason, 'CODEX_CONFIG_UNREADABLE');
  assert.doesNotMatch(stdout, /secret-token-should-not-leak/);
});

test('Codex startup crash with config.toml error on stderr also reports CODEX_CONFIG_UNREADABLE across catalog, runtime, and test runner', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-crash-'));
  let cleanupDb: (() => Promise<void>) | undefined;
  t.after(async () => {
    await cleanupDb?.();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const script = path.join(dir, 'codex-startup-crash.mjs');
  await fs.writeFile(
    script,
    `if (process.argv.includes('--version')) {
  console.log('codex-cli 0.130.0-alpha.5');
  process.exit(0);
}
console.error('Error loading configuration from config.toml: unknown variant \`default\` for service_tier (secret-startup-leak)');
process.exit(1);
`,
  );

  // 1. Model catalog
  const catalog = await readLocalModelCatalog({
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [script],
    web_search: 'disabled',
    environment_keys: [],
  });
  assert.equal(catalog.source, 'unavailable');
  assert.equal(catalog.reason, 'CODEX_CONFIG_UNREADABLE');

  // 2. Direct Codex runtime
  const bridge = { call: async () => ({}) } as unknown as Parameters<typeof runCodex>[0]['bridge'];
  let caught: unknown;
  try {
    await runCodex({
      executable: process.execPath,
      executableArgs: [script],
      cwd: dir,
      prompt: 'hi',
      webSearch: 'disabled',
      bridge,
      signal: new AbortController().signal,
      emit: () => {},
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.equal((caught as { code?: string }).code, 'CODEX_CONFIG_UNREADABLE');
  assert.doesNotMatch(caught.message, /secret-startup-leak/);

  // 3. CLI check (configuration mode) catches it before inference test!
  const db = new DatabaseSync(path.join(dir, 'catalogue.sqlite'));
  const nodes = new Nodes(db);
  const tests = new AgentConnectionTests(db, nodes, path.join(dir, 'agent-tests'));
  cleanupDb = async () => {
    await tests.close();
    nodes.close();
    db.close();
  };
  await tests.start({
    id: 'codex-cli-config-check',
    mode: 'configuration',
    profile: {
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [script],
    },
  });
  const deadline = Date.now() + 8000;
  let record = tests.get('codex-cli-config-check');
  while (!['succeeded', 'failed', 'unknown', 'cancelled'].includes(record.state) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
    record = tests.get('codex-cli-config-check');
  }
  assert.equal(record.state, 'failed');
  assert.equal(record.cli_check?.available, true);
  assert.equal(record.model_call_attempted, false);
  assert.equal(record.reason, 'CODEX_CONFIG_UNREADABLE');
});

test('Codex CLI check finishes right after config/read without waiting on model/list and distinguishes -32601 Method not found', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-cfgonly-'));
  let cleanupDb: (() => Promise<void>) | undefined;
  t.after(async () => {
    await cleanupDb?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // 1. config/read succeeds, model/list hangs forever -> CLI check must succeed quickly without sending model/list.
  const hungListScript = path.join(dir, 'codex-hung-list.mjs');
  const seenMethods = path.join(dir, 'seen-methods.jsonl');
  await fs.writeFile(
    hungListScript,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) {
  console.log('codex-cli 0.167.0-alpha.4.1');
  process.exit(0);
}
const send = (msg) => console.log(JSON.stringify(msg));
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(seenMethods)}, m.method + '\\n');
  if (!m.id) continue;
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  // Intentionally never reply to model/list.
}
`,
  );

  // 2. config/read returns -32601 Method not found -> CLI_PROTOCOL_UNSUPPORTED (not CODEX_CONFIG_UNREADABLE).
  const unsupportedScript = path.join(dir, 'codex-unsupported-rpc.mjs');
  await fs.writeFile(
    unsupportedScript,
    `import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) {
  console.log('codex-cli 0.0.1');
  process.exit(0);
}
const send = (msg) => console.log(JSON.stringify(msg));
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (!m.id) continue;
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
}
`,
  );

  const db = new DatabaseSync(path.join(dir, 'catalogue.sqlite'));
  const nodes = new Nodes(db);
  const tests = new AgentConnectionTests(db, nodes, path.join(dir, 'agent-tests'));
  cleanupDb = async () => {
    await tests.close();
    nodes.close();
    db.close();
  };

  await tests.start({
    id: 'codex-config-only-ok',
    mode: 'configuration',
    profile: {
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [hungListScript],
    },
  });
  let okRecord = tests.get('codex-config-only-ok');
  const deadline1 = Date.now() + 8000;
  while (!['succeeded', 'failed', 'unknown', 'cancelled'].includes(okRecord.state) && Date.now() < deadline1) {
    await new Promise((r) => setTimeout(r, 20));
    okRecord = tests.get('codex-config-only-ok');
  }
  assert.equal(okRecord.state, 'succeeded');
  const methods = (await fs.readFile(seenMethods, 'utf8')).trim().split(/\r?\n/);
  assert.ok(methods.includes('config/read'));
  assert.equal(methods.includes('model/list'), false);

  await tests.start({
    id: 'codex-config-unsupported-method',
    mode: 'configuration',
    profile: {
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [unsupportedScript],
    },
  });
  let unsupportedRecord = tests.get('codex-config-unsupported-method');
  const deadline2 = Date.now() + 8000;
  while (!['succeeded', 'failed', 'unknown', 'cancelled'].includes(unsupportedRecord.state) && Date.now() < deadline2) {
    await new Promise((r) => setTimeout(r, 20));
    unsupportedRecord = tests.get('codex-config-unsupported-method');
  }
  assert.equal(unsupportedRecord.state, 'failed');
  assert.equal(unsupportedRecord.reason, 'CLI_PROTOCOL_UNSUPPORTED');

  const catalog = await readLocalModelCatalog({
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [unsupportedScript],
    web_search: 'disabled',
    environment_keys: [],
  });
  assert.equal(catalog.reason, 'CLI_PROTOCOL_UNSUPPORTED');

  const bridge = { call: async () => ({}) } as unknown as Parameters<typeof runCodex>[0]['bridge'];
  let caught: unknown;
  try {
    await runCodex({
      executable: process.execPath,
      executableArgs: [unsupportedScript],
      cwd: dir,
      prompt: 'hi',
      webSearch: 'disabled',
      bridge,
      signal: new AbortController().signal,
      emit: () => {},
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.equal((caught as { code?: string }).code, 'CLI_PROTOCOL_UNSUPPORTED');
  const diag = runtimeFailure(caught, {
    code: 'CODEX_SESSION_FAILED',
    provider: 'codex',
    phase: 'initializing_agent',
  });
  assert.equal(diag.reason, 'cli_protocol_unsupported');
});
