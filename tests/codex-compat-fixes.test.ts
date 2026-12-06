import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { projectCodexAccount } from '../packages/agent-host/src/codex-account.ts';
import { redactCodexAccountStatus } from '../packages/agent-host/src/native-diagnostics.ts';
import { codexModels } from '../packages/agent-host/src/model-catalog.ts';
import {
  agentControlCapabilities,
  resolveNativeControls,
  resolveProfileDefaultPermission,
} from '../packages/agent-host/src/native-controls.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

test('Codex account projection and diagnostics accept chatgptAuthTokens', () => {
  const raw = {
    requiresOpenaiAuth: true,
    account: {
      type: 'chatgptAuthTokens',
      email: 'tokens@example.invalid',
      planType: 'plus',
      workspaceName: 'Acme',
    },
  };
  const projected = projectCodexAccount(raw);
  assert.equal(projected.status, 'available');
  assert.equal(projected.auth_method, 'chatgpt');
  assert.equal(projected.email, 'tokens@example.invalid');
  assert.equal(projected.subscription, 'plus');
  assert.equal(projected.workspace_name, 'Acme');

  const diag = redactCodexAccountStatus(raw);
  assert.equal(diag.state, 'native_account_present');
  assert.equal(diag.mechanism, 'chatgpt');
});

test('codexModels projects supports_fast_mode from serviceTiers and additionalSpeedTiers', () => {
  const catalog = codexModels(
    {
      data: [
        {
          model: 'gpt-5.4',
          displayName: 'GPT-5.4',
          serviceTiers: [
            { id: 'default', name: 'Default', description: 'Standard' },
            { id: 'fast', name: 'Fast', description: 'Priority speed' },
          ],
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
          defaultReasoningEffort: 'medium',
          isDefault: true,
        },
        {
          model: 'gpt-5.4-mini',
          displayName: 'GPT-5.4 Mini',
          serviceTiers: [{ id: 'default', name: 'Default', description: 'Standard' }],
          supportedReasoningEfforts: [],
          isDefault: false,
        },
        {
          model: 'gpt-legacy-fast',
          displayName: 'Legacy Fast',
          additionalSpeedTiers: ['fast'],
          supportedReasoningEfforts: [],
          isDefault: false,
        },
        {
          model: 'gpt-old-cli',
          displayName: 'Old CLI Model',
          supportedReasoningEfforts: [],
          isDefault: false,
        },
      ],
    },
    { config: {} },
  );
  assert.equal(catalog.models.find((m) => m.id === 'gpt-5.4')?.supports_fast_mode, true);
  assert.equal(catalog.models.find((m) => m.id === 'gpt-5.4-mini')?.supports_fast_mode, false);
  assert.equal(catalog.models.find((m) => m.id === 'gpt-legacy-fast')?.supports_fast_mode, true);
  assert.equal('supports_fast_mode' in catalog.models.find((m) => m.id === 'gpt-old-cli')!, false);
});

test('Codex profile default permission supports codex-native-default and codex-profile:<id>', () => {
  const nativeDefault = resolveProfileDefaultPermission('codex', 'codex-native-default');
  assert.equal(nativeDefault?.id, 'codex-native-default');
  assert.deepEqual(nativeDefault?.controls, {
    provider: 'codex',
    codex_permissions: { mode: 'default' },
  });

  const namedProfile = resolveProfileDefaultPermission('codex', 'codex-profile:strict-team');
  assert.equal(namedProfile?.id, 'codex-profile:strict-team');
  assert.deepEqual(namedProfile?.controls, {
    provider: 'codex',
    codex_permissions: { mode: 'profile', id: 'strict-team' },
  });

  assert.equal(resolveProfileDefaultPermission('claude', 'codex-native-default'), undefined);
  assert.equal(resolveProfileDefaultPermission('codex', 'codex-profile:'), undefined);

  const caps = agentControlCapabilities('codex', undefined, undefined, 'codex-profile:strict-team');
  assert.equal(caps.default_permission_id, 'codex-profile:strict-team');
  assert.deepEqual(caps.default_controls, {
    provider: 'codex',
    codex_permissions: { mode: 'profile', id: 'strict-team' },
  });
  assert.equal(caps.codex_modes?.fast_mode.supported, true);

  const resolvedFast = resolveNativeControls('codex', {
    provider: 'codex',
    codex_permissions: { mode: 'default' },
    fast_mode: true,
  });
  assert.equal(resolvedFast.fast_mode, true);
});

test(
  'Codex explicitly selects Fast and standard, restores the profile tier and preserves account notifications',
  { timeout: 15000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-compat-'));
    let runtime: Awaited<ReturnType<typeof createCodexRuntime>> | undefined;
    t.after(async () => {
      await runtime?.close();
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      await fs.rm(directory, { recursive: true, force: true });
    });
    const source = path.join(directory, 'fixture.mjs');
    const logPath = path.join(directory, 'rpc.jsonl');
    await fs.writeFile(
      source,
      `import { createInterface } from 'node:readline';
import fs from 'node:fs';
const send = (m) => console.log(JSON.stringify(m));
const log = (m) => fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(m) + '\\n');
if (process.argv.includes('generate-json-schema')) {
  const out = process.argv[process.argv.indexOf('--out') + 1];
  fs.mkdirSync(out + '/v2', { recursive: true });
  fs.writeFileSync(out + '/ClientRequest.json', JSON.stringify(['thread/start', 'turn/start', 'thread/settings/update']));
  fs.writeFileSync(out + '/v2/TurnStartParams.json', JSON.stringify({ properties: { serviceTier: { type: ['string', 'null'] } } }));
  process.exit(0);
}
let threadSeq = 0;
let turnSeq = 0;
let serviceTier = 'priority';
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  if (m.method === 'config/read') send({ id: m.id, result: { config: { model: 'gpt-6.2-astra', service_tier: 'priority' } } });
  if (m.method === 'thread/start' || m.method === 'thread/resume') {
    const id = m.params.threadId ?? 'thr-' + (++threadSeq);
    if (m.params?.ephemeral) {
      // Emit a global account/updated during permissionProbe!
      send({ method: 'account/updated', params: { authMode: 'chatgpt' } });
      send({ method: 'thread/started', params: { thread: { id } } });
      send({ id: m.id, result: { thread: { id }, model: 'gpt-6.2-astra', sandbox: 'workspace-write', approvalPolicy: 'on-request' } });
      return;
    }
    serviceTier = m.params.serviceTier ?? 'priority';
    send({ id: m.id, result: { thread: { id }, model: 'gpt-6.2-astra', sandbox: 'workspace-write', approvalPolicy: 'on-request', serviceTier } });
  }
  if (m.method === 'thread/unsubscribe') send({ id: m.id, result: {} });
  if (m.method === 'thread/settings/update') {
    send({ method: 'thread/settings/updated', params: { threadId: m.params.threadId, threadSettings: { model: 'gpt-6.2-astra', effort: null, serviceTier, sandbox: m.params.sandbox ?? 'workspace-write', approvalPolicy: m.params.approvalPolicy ?? 'on-request' } } });
    send({ id: m.id, result: {} });
  }
  if (m.method === 'turn/start') {
    const turnId = 'turn-' + (++turnSeq);
    if (Object.hasOwn(m.params, 'serviceTier')) serviceTier = m.params.serviceTier ?? 'default';
    send({ id: m.id, result: { turn: { id: turnId } } });
    send({ method: 'thread/settings/updated', params: { threadId: m.params.threadId, threadSettings: {
      model: 'gpt-6.2-astra', effort: null, sandbox: 'workspace-write', approvalPolicy: 'on-request', serviceTier,
      collaborationMode: { mode: 'default' },
    } } });
    send({ method: 'turn/completed', params: { threadId: m.params.threadId, turn: { id: turnId, status: 'completed' } } });
  }
}).on('close', () => process.exit(0));
`,
    );

    let accountInvalidated = 0;
    const controls = {
      provider: 'codex', sandbox_mode: 'workspace-write', approval_policy: 'on-request',
    } as const;
    const options = {
      executable: process.execPath,
      executableArgs: [source],
      cwd: directory,
      nativeControls: { ...controls, fast_mode: false },
      accountChanged: () => {
        accountInvalidated++;
      },
      signal: AbortSignal.timeout(10000),
      stderr: () => {},
      bridge: {} as BridgeClient,
    };
    runtime = await createCodexRuntime(options);

    const r1 = await runtime.prompt({
      prompt: 'Turn 1 fast',
      nativeControls: { ...controls, fast_mode: true },
      signal: AbortSignal.timeout(5000),
      emit: () => {},
      bridge: {} as BridgeClient,
    });
    assert.equal(r1.status, 'completed');

    // Turn 2: toggle fast_mode off + trigger turn-level permissionProbe (codex_permissions: default)
    const r2 = await runtime.prompt({
      prompt: 'Turn 2 standard',
      nativeControls: {
        provider: 'codex',
        codex_permissions: { mode: 'default' },
        fast_mode: false,
      },
      signal: AbortSignal.timeout(5000),
      emit: () => {},
      bridge: {} as BridgeClient,
    });
    assert.equal(r2.status, 'completed');
    for (const prompt of ['Return to profile', 'Continue with profile']) {
      const result = await runtime.prompt({
        prompt, nativeControls: controls, signal: AbortSignal.timeout(5000), emit: () => {},
      });
      assert.equal(result.status, 'completed');
    }
    await runtime.close();
    runtime = await createCodexRuntime({
      ...options, resume: 'thr-1', nativeControls: { ...controls, fast_mode: true },
    });

    assert.ok(accountInvalidated >= 1, 'expected account/updated during permissionProbe to be observed');

    const rpcs = (await fs.readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const startThread = rpcs.find((m) => m.method === 'thread/start' && !m.params?.ephemeral);
    assert.equal(startThread?.params?.serviceTier, 'default', 'explicit off overrides the Fast profile at startup');
    assert.equal(rpcs.find((m) => m.method === 'thread/resume')?.params.serviceTier, 'priority');
    const turns = rpcs.filter((m) => m.method === 'turn/start');
    assert.deepEqual(turns.map((m) => m.params.serviceTier), ['priority', 'default', 'priority', undefined]);
    assert.ok(turns.every((m) => m.params.threadId === 'thr-1'));
  },
);
