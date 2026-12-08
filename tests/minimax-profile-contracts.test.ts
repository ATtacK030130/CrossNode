import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import {
  agentControlCapabilities,
  defaultNativeControls,
  nativeBridgePermission,
  nativeRequiresFullAccess,
  resolveNativeControls,
} from '../packages/agent-host/src/native-controls.ts';
import { readLocalModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import { readQuotaProfile } from '../packages/agent-host/src/quota-reader.ts';
import {
  minimaxDataDirectory,
  readMinimaxAccount,
} from '../packages/agent-host/src/minimax-account.ts';
import { resolveMinimaxLaunchExecutable } from '../packages/agent-host/src/minimax-runtime.ts';
import { clampSwarmNativeControls } from '../packages/agent-host/src/swarm-controls.ts';
import { swarmProviderSchema } from '../packages/swarm/src/contracts.ts';
import { animationPackDefinitionSchema } from '../packages/teams/src/animation-contracts.ts';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import { ALL_EXTENSION_PROVIDERS, skillDefinitionSchema } from '../packages/extensions/src/contracts.ts';
import { discoverLocalAgents } from '../packages/coordinator/src/agent-discovery.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';

const profile = agentProfileSchema.parse({
  id: 'minimax-fixture',
  name: 'MiniMax fixture',
  node_id: 'local',
  provider: 'minimax',
  executable: 'mcode',
});

test('MiniMax profile contracts validate native_config, controls, swarm, and animation scopes', () => {
  assert.equal(agentProfileSchema.safeParse({ ...profile, node_id: 'remote-box' }).success, true);
  assert.equal(
    agentProfileSchema.safeParse({
      ...profile,
      native_config: { kind: 'minimax', profile: 'work-cn' },
    }).success,
    true,
  );
  assert.equal(
    agentProfileSchema.safeParse({
      ...profile,
      native_config: { kind: 'minimax', data_dir: path.join(os.tmpdir(), 'minimax-test-data') },
    }).success,
    true,
  );
  for (const badProfile of ['../outside', 'a/b', 'C:\\absolute', '.', '..']) {
    assert.equal(
      agentProfileSchema.safeParse({
        ...profile,
        native_config: { kind: 'minimax', profile: badProfile },
      }).success,
      false,
    );
  }
  assert.equal(agentProfileSchema.safeParse({ ...profile, web_search: 'live' }).success, false);
  assert.equal(agentProfileSchema.safeParse({ ...profile, reasoning_effort: 'xhigh' }).success, true);

  const caps = agentControlCapabilities('minimax');
  assert.deepEqual(
    caps.permissions.map((p) => p.id),
    ['read_only', 'default', 'plan', 'auto', 'full_access'],
  );
  assert.equal(nativeBridgePermission(caps.default_controls), 'ask');
  assert.deepEqual(caps.functions.plan, { supported: true, implementation: 'native' });
  assert.deepEqual(caps.functions.compact, { supported: true, implementation: 'native' });
  assert.deepEqual(resolveNativeControls('minimax', undefined, 'full_access'), {
    provider: 'minimax',
    permission_mode: 'full_access',
  });
  assert.equal(nativeRequiresFullAccess(defaultNativeControls('minimax', 'full_access')), true);
  assert.equal(nativeBridgePermission(defaultNativeControls('minimax', 'read_only')), 'read_only');
  assert.equal(nativeBridgePermission(defaultNativeControls('minimax', 'auto')), 'auto');
  for (const bad of [
    { provider: 'minimax', permission_mode: 'danger-full-access' },
    { provider: 'minimax', permission_mode: 'default', sandbox_mode: 'workspace-write' },
    { provider: 'minimax', permission_mode: 'default', approval_policy: 'ask' },
  ] as const) {
    assert.throws(() => resolveNativeControls('minimax', bad), {
      code: 'NATIVE_PERMISSION_UNAVAILABLE',
    });
  }

  assert.equal(swarmProviderSchema.safeParse('minimax').success, true);
  assert.deepEqual(
    clampSwarmNativeControls(
      'minimax',
      { provider: 'minimax', permission_mode: 'full_access' },
      { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
      'read_only',
    ),
    { provider: 'minimax', permission_mode: 'read_only' },
  );
  assert.deepEqual(
    clampSwarmNativeControls(
      'minimax',
      { provider: 'minimax', permission_mode: 'full_access' },
      { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: true },
      'workspace_full',
    ),
    { provider: 'minimax', permission_mode: 'read_only' },
  );

  const providerCap = providerCapabilities('minimax');
  assert.equal(providerCap.live_inference_update, true);
  assert.equal(providerCap.native_compact, true);
  assert.equal(providerCap.native_interjection, true);
  assert.equal(providerCap.account_probe_source, 'minimax_acp');
  assert.equal(providerCap.remote_executable_field, 'remote_minimax');

  assert.equal(
    animationPackDefinitionSchema.safeParse({
      name: 'MiniMax custom',
      base: 'builtin',
      builtin_provider: 'minimax',
      slots: {},
    }).success,
    true,
  );
});

test('minimaxDataDirectory follows mcode --profile (~/.minimax-<name>) and MINIMAX_DATA_DIR precedence', () => {
  const fakeHome = path.join(os.tmpdir(), 'fake-mm-home');
  const env: NodeJS.ProcessEnv =
    process.platform === 'win32' ? { USERPROFILE: fakeHome } : { HOME: fakeHome };
  assert.equal(minimaxDataDirectory({ kind: 'minimax' }, env), path.join(fakeHome, '.minimax'));
  assert.equal(
    minimaxDataDirectory({ kind: 'minimax', profile: 'default' }, env),
    path.join(fakeHome, '.minimax'),
  );
  assert.equal(
    minimaxDataDirectory({ kind: 'minimax', profile: 'work-cn' }, env),
    path.join(fakeHome, '.minimax-work-cn'),
  );
  const customDir = path.join(fakeHome, 'custom-mm');
  assert.equal(
    minimaxDataDirectory({ kind: 'minimax', data_dir: customDir, profile: 'ignored' }, env),
    path.resolve(customDir),
  );
  assert.equal(
    minimaxDataDirectory({ kind: 'minimax', profile: 'ignored' }, { ...env, MINIMAX_DATA_DIR: customDir }),
    path.resolve(customDir),
  );
});

test('MiniMax extensions, model catalog, and quota safety never fall through to another provider', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const registry = new ExtensionRegistry(db);
    const extensions = new ManagedExtensions(db, registry);
    const context = { project_id: 'fixture-project', session_id: 'fixture-session', provider: 'minimax' as const };
    const skill = skillDefinitionSchema.parse({
      id: 'mm-skill',
      kind: 'skill',
      metadata: { name: 'MM Skill', description: 'Synthetic', version: '1' },
      files: [{ path: 'SKILL.md', content: 'Synthetic', encoding: 'utf8' }],
    });
    assert.deepEqual(skill.metadata.providers, [...ALL_EXTENSION_PROVIDERS]);
    registry.create(skill);
    registry.setExtensionProviders('mm-skill', ['minimax']);
    const preview = extensions.preview(context);
    assert.equal(preview.blocking_issues.length, 0);
    assert.deepEqual(
      extensions.prepare(context, preview.effective_hash!).extensions.map((e) => e.definition.id),
      ['mm-skill'],
    );
    assert.equal(extensions.preview({ ...context, provider: 'claude' }).snapshot!.extensions.length, 0);
  } finally {
    db.close();
  }

  const catalog = await readLocalModelCatalog({ ...profile, executable: 'must-not-execute-anything' });
  assert.equal(catalog.provider, 'minimax');
  assert.equal(catalog.source, 'unavailable');
  assert.equal(catalog.model_called, false);

  const quota = await readQuotaProfile({ ...profile, executable: 'must-not-execute-anything' });
  assert.equal(quota.update.provider, 'minimax');
  assert.equal(quota.model_called, false);
  assert.equal(quota.update.quota.reason, 'unsupported_provider');
});

test('Live probe against installed D:\\MiniMaxCLI\\mcode.cmd (when present)', async (t) => {
  const installedCmd = 'D:\\MiniMaxCLI\\mcode.cmd';
  const exists = await fs.stat(installedCmd).then(() => true, () => false);
  if (!exists) {
    t.skip('D:\\MiniMaxCLI\\mcode.cmd not installed on this machine');
    return;
  }

  const resolved = await resolveMinimaxLaunchExecutable(installedCmd);
  assert.match(path.basename(resolved.executable).toLowerCase(), /^node(\.exe)?$/);
  assert.equal(resolved.executableArgs.length, 1);
  assert.match(resolved.executableArgs[0]!, /@minimax-ai[\\/]code[\\/]cli\.js$/i);

  const discovery = await discoverLocalAgents({ providers: ['minimax'] });
  const mmCandidates = discovery.candidates.filter((c) => c.provider === 'minimax');
  assert.ok(mmCandidates.length >= 1, 'discoverLocalAgents should find D:\\MiniMaxCLI mcode installation');

  const isolatedDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mm-live-probe-'));
  t.after(() => fs.rm(isolatedDataDir, { recursive: true, force: true }).catch(() => {}));

  const liveProfile = agentProfileSchema.parse({
    id: 'minimax-live-probe',
    name: 'MiniMax live probe',
    node_id: 'local',
    provider: 'minimax',
    executable: installedCmd,
    native_config: { kind: 'minimax', data_dir: isolatedDataDir },
  });

  const catalog = await readLocalModelCatalog(liveProfile, 25_000);
  assert.equal(catalog.provider, 'minimax');
  assert.equal(catalog.model_called, false);
  assert.equal(catalog.account?.signed_in, false);
  assert.equal(catalog.reason, 'AUTHENTICATION_REQUIRED');
  assert.ok(catalog.models.some((m) => /MiniMax-M4/i.test(m.id)), 'fallback catalog should include MiniMax-M4');

  const account = await readMinimaxAccount({
    executable: installedCmd,
    nativeConfig: { kind: 'minimax', data_dir: isolatedDataDir },
    env: {
      ...process.env,
      MINIMAX_DATA_DIR: isolatedDataDir,
      MINIMAX_API_KEY: '',
      MINIMAX_CN_API_KEY: '',
      MCODE_PROVIDER_API_KEY: '',
    },
    timeoutMs: 20_000,
  });
  assert.equal(account.source, 'minimax_acp');
  assert.equal(account.status, 'unauthenticated');
});
