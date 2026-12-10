import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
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
  readZcodeAccount,
  zcodeAccountSchema,
  zcodeDataDirectory,
} from '../packages/agent-host/src/zcode-account.ts';
import {
  decryptZcodeCredentialValue,
  encryptZcodeCredentialValue,
  resolveZcodeLaunchExecutable,
} from '../packages/agent-host/src/zcode-credentials.ts';
import { clampSwarmNativeControls } from '../packages/agent-host/src/swarm-controls.ts';
import { nativeMetadataSchema } from '../packages/agent-host/src/native-metadata.ts';
import { swarmProviderSchema } from '../packages/swarm/src/contracts.ts';
import { animationPackDefinitionSchema } from '../packages/teams/src/animation-contracts.ts';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import { ALL_EXTENSION_PROVIDERS, skillDefinitionSchema } from '../packages/extensions/src/contracts.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';

const profile = agentProfileSchema.parse({
  id: 'zcode-fixture',
  name: 'ZCode fixture',
  node_id: 'local',
  provider: 'zcode',
  executable: 'zcode',
});

test('ZCode profile contracts validate native_config, controls, swarm, animation, and provider capabilities', () => {
  assert.equal(agentProfileSchema.safeParse({ ...profile, node_id: 'remote-box' }).success, true);
  assert.equal(
    agentProfileSchema.safeParse({
      ...profile,
      native_config: { kind: 'zcode' },
    }).success,
    true,
  );
  assert.equal(
    agentProfileSchema.safeParse({
      ...profile,
      native_config: { kind: 'zcode', data_dir: path.join(os.tmpdir(), 'zcode-test-data') },
    }).success,
    true,
  );
  assert.equal(
    agentProfileSchema.safeParse({
      ...profile,
      native_config: { kind: 'zcode', profile: 'work-cn' },
    }).success,
    true,
  );
  for (const badProfile of ['../outside', 'a/b', 'C:\\absolute', '.', '..']) {
    assert.equal(
      agentProfileSchema.safeParse({
        ...profile,
        native_config: { kind: 'zcode', profile: badProfile },
      }).success,
      false,
    );
  }
  assert.equal(
    agentProfileSchema.safeParse({
      ...profile,
      native_config: { kind: 'minimax' },
    }).success,
    false,
  );
  assert.equal(agentProfileSchema.safeParse({ ...profile, web_search: 'disabled' }).success, true);
  assert.equal(agentProfileSchema.safeParse({ ...profile, web_search: 'live' }).success, false);
  assert.equal(agentProfileSchema.safeParse({ ...profile, web_search: 'cached' }).success, false);
  assert.equal(agentProfileSchema.safeParse({ ...profile, reasoning_effort: 'high' }).success, true);
  assert.equal(agentProfileSchema.safeParse({ ...profile, reasoning_effort: 'xhigh' }).success, true);

  const caps = agentControlCapabilities('zcode');
  assert.deepEqual(
    caps.permissions.map((p) => p.id),
    ['read_only', 'default', 'plan', 'auto', 'full_access'],
  );
  assert.equal(nativeBridgePermission(caps.default_controls), 'ask');
  assert.deepEqual(caps.functions.plan, { supported: true, implementation: 'native' });
  assert.deepEqual(caps.functions.compact, { supported: true, implementation: 'native' });
  assert.deepEqual(caps.functions.goal, {
    supported: true,
    implementation: 'crossnode',
    max_input_chars: 20000,
  });
  assert.deepEqual(resolveNativeControls('zcode', undefined, 'full_access'), {
    provider: 'zcode',
    permission_mode: 'full_access',
  });
  assert.equal(nativeRequiresFullAccess(defaultNativeControls('zcode', 'full_access')), true);
  assert.equal(nativeBridgePermission(defaultNativeControls('zcode', 'read_only')), 'read_only');
  assert.equal(nativeBridgePermission(defaultNativeControls('zcode', 'auto')), 'auto');
  for (const bad of [
    { provider: 'zcode', permission_mode: 'danger-full-access' },
    { provider: 'zcode', permission_mode: 'default', sandbox_mode: 'workspace-write' },
    { provider: 'zcode', permission_mode: 'default', approval_policy: 'ask' },
  ] as const) {
    assert.throws(() => resolveNativeControls('zcode', bad), {
      code: 'NATIVE_PERMISSION_UNAVAILABLE',
    });
  }

  assert.equal(swarmProviderSchema.safeParse('zcode').success, true);
  assert.deepEqual(
    clampSwarmNativeControls(
      'zcode',
      { provider: 'zcode', permission_mode: 'full_access' },
      { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
      'read_only',
    ),
    { provider: 'zcode', permission_mode: 'read_only' },
  );
  assert.deepEqual(
    clampSwarmNativeControls(
      'zcode',
      { provider: 'zcode', permission_mode: 'full_access' },
      { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: true },
      'workspace_full',
    ),
    { provider: 'zcode', permission_mode: 'read_only' },
  );

  const providerCap = providerCapabilities('zcode');
  assert.equal(providerCap.provider, 'zcode');
  assert.equal(providerCap.native_web_search, 'unsupported');
  assert.equal(providerCap.live_inference_update, true);
  assert.equal(providerCap.native_compact, true);
  assert.equal(providerCap.native_interjection, false);
  assert.equal(providerCap.native_fork, false);
  assert.equal(providerCap.account_probe_source, 'zcode_cli');
  assert.equal(providerCap.remote_executable_field, 'remote_zcode');

  assert.equal(
    animationPackDefinitionSchema.safeParse({
      name: 'ZCode custom',
      base: 'builtin',
      builtin_provider: 'zcode',
      slots: {},
    }).success,
    true,
  );

  assert.equal(
    nativeMetadataSchema.safeParse({
      source: 'zcode_session_store',
      native_session_id: 'zc-session-1',
      title: { value: 'ZCode Test Session', source: 'provider' },
    }).success,
    true,
  );
});

test('ZCode extensions, configOnly model catalog, and quota safety never fall through to another provider', async (t) => {
  assert.equal((ALL_EXTENSION_PROVIDERS as readonly string[]).includes('zcode'), true);

  const db = new DatabaseSync(':memory:');
  try {
    const registry = new ExtensionRegistry(db);
    const extensions = new ManagedExtensions(db, registry);
    const context = {
      project_id: 'fixture-project',
      session_id: 'fixture-session',
      provider: 'zcode' as const,
    };
    const skill = skillDefinitionSchema.parse({
      id: 'zc-skill',
      kind: 'skill',
      metadata: { name: 'ZCode Skill', description: 'Synthetic', version: '1' },
      files: [{ path: 'SKILL.md', content: 'Synthetic', encoding: 'utf8' }],
    });
    assert.deepEqual(skill.metadata.providers, [...ALL_EXTENSION_PROVIDERS]);
    registry.create(skill);
    registry.setExtensionProviders('zc-skill', ['zcode']);
    const preview = extensions.preview(context);
    assert.equal(preview.blocking_issues.length, 0);
    assert.deepEqual(
      extensions.prepare(context, preview.effective_hash!).extensions.map((e) => e.definition.id),
      ['zc-skill'],
    );
    assert.equal(
      extensions.preview({ ...context, provider: 'claude' }).snapshot!.extensions.length,
      0,
    );
  } finally {
    db.close();
  }

  const isolatedDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-zcode-catalog-'));
  t.after(() => fs.rm(isolatedDataDir, { recursive: true, force: true }).catch(() => {}));

  const catalog = await readLocalModelCatalog(
    {
      ...profile,
      executable: 'must-not-execute-anything',
      native_config: { kind: 'zcode', data_dir: isolatedDataDir },
    },
    10_000,
    undefined,
    { configOnly: true },
  );
  assert.equal(catalog.provider, 'zcode');
  assert.equal(catalog.source, 'native_configuration');
  assert.equal(catalog.model_called, false);
  assert.equal(catalog.account?.signed_in, false);
  assert.equal(catalog.reason, 'AUTHENTICATION_REQUIRED');
  assert.ok(catalog.models.length > 0);

  const quota = await readQuotaProfile({
    ...profile,
    executable: 'must-not-execute-anything',
    native_config: { kind: 'zcode', data_dir: isolatedDataDir },
  });
  assert.equal(quota.update.provider, 'zcode');
  assert.equal(quota.model_called, false);
  assert.equal(quota.update.quota.reason, 'unsupported_provider');
});

test('ZCode credentials round-trip enc:v1: and enc:v2:env: values and unwrap .cmd launchers to .cjs', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-zcode-creds-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));

  const credsFile = path.join(dir, '.zcode', 'v2', 'credentials.json');
  const v2Env: NodeJS.ProcessEnv = {
    ZCODE_CREDENTIAL_SECRET: 'zcode-test-secret-material-v2-0123456789',
  };

  // enc:v2:env: encrypt + decrypt round-trip
  const encryptedV2 = await encryptZcodeCredentialValue('sk-zcode-v2-secret-token', {
    credentialsFilePath: credsFile,
    env: v2Env,
  });
  assert.ok(encryptedV2.startsWith('enc:v2:env:'));
  const decryptedV2 = await decryptZcodeCredentialValue(encryptedV2, {
    credentialsFilePath: credsFile,
    env: v2Env,
  });
  assert.equal(decryptedV2, 'sk-zcode-v2-secret-token');

  await assert.rejects(
    () =>
      decryptZcodeCredentialValue(encryptedV2, {
        credentialsFilePath: credsFile,
        env: { ZCODE_CREDENTIAL_SECRET: 'different-wrong-secret-0123456789' },
      }),
    { code: 'CREDENTIAL_KEY_MISMATCH' },
  );

  // enc:v1: legacy decrypt round-trip
  const legacySecret = 'zcode-legacy-v1-secret-0123456789';
  const legacyKey = createHash('sha256').update(legacySecret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
  const ciphertext = Buffer.concat([
    cipher.update('sk-zcode-v1-legacy-token', 'utf8'),
    cipher.final(),
  ]);
  const encryptedV1 =
    'enc:v1:' + [iv, cipher.getAuthTag(), ciphertext].map((b) => b.toString('base64url')).join('.');
  const decryptedV1 = await decryptZcodeCredentialValue(encryptedV1, {
    credentialsFilePath: credsFile,
    env: { ZCODE_CREDENTIAL_SECRET: legacySecret },
  });
  assert.equal(decryptedV1, 'sk-zcode-v1-legacy-token');

  // Plaintext passthrough
  assert.equal(
    await decryptZcodeCredentialValue('plain-value', {
      credentialsFilePath: credsFile,
      env: {},
    }),
    'plain-value',
  );

  // resolveZcodeLaunchExecutable unwraps a temporary .cmd wrapper pointing to a .cjs script
  const distDir = path.join(dir, 'dist');
  await fs.mkdir(distDir, { recursive: true });
  const cjsPath = path.join(distDir, 'zcode.cjs');
  const cmdPath = path.join(dir, 'zcode.cmd');
  await fs.writeFile(cjsPath, '// synthetic zcode entrypoint\n', 'utf8');
  await fs.writeFile(
    cmdPath,
    `@echo off\r\nnode "%~dp0${path.join('dist', 'zcode.cjs')}" %*\r\n`,
    'utf8',
  );

  const resolved = await resolveZcodeLaunchExecutable(cmdPath, ['--verbose'], { PATH: '' });
  assert.equal(resolved.executable, process.execPath);
  assert.equal(resolved.scriptPath, path.resolve(cjsPath));
  assert.deepEqual(resolved.prefixArgs, [path.resolve(cjsPath)]);
  assert.deepEqual(resolved.executableArgs, [path.resolve(cjsPath), '--verbose']);

  // zcodeDataDirectory honors explicit native_config.data_dir
  assert.equal(zcodeDataDirectory({ kind: 'zcode', data_dir: dir }, {}), path.resolve(dir));
});

test('readZcodeAccount on isolated temp data_dir distinguishes unauthenticated, unavailable, and available states', async (t) => {
  const isolatedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-zcode-account-'));
  t.after(() => fs.rm(isolatedDir, { recursive: true, force: true }).catch(() => {}));

  const dummyCjs = path.join(isolatedDir, 'zcode.cjs');
  await fs.writeFile(dummyCjs, '// synthetic zcode cli\n', 'utf8');

  const cleanEnv: NodeJS.ProcessEnv = {
    PATH: '',
    ZCODE_API_KEY: '',
    ZAI_API_KEY: '',
    BIGMODEL_API_KEY: '',
    ZHIPU_API_KEY: '',
  };

  // Missing credentials -> unauthenticated
  const unauth = await readZcodeAccount({
    executable: dummyCjs,
    nativeConfig: { kind: 'zcode', data_dir: isolatedDir },
    env: cleanEnv,
  });
  assert.equal(zcodeAccountSchema.safeParse(unauth).success, true);
  assert.equal(unauth.source, 'zcode_cli');
  assert.equal(unauth.status, 'unauthenticated');
  assert.equal(unauth.signed_in, false);
  assert.equal(unauth.reason, 'AUTHENTICATION_REQUIRED');

  // Executable unavailable -> unavailable
  const unavailable = await readZcodeAccount({
    executable: path.join(isolatedDir, 'missing-zcode-cli.exe'),
    nativeConfig: { kind: 'zcode', data_dir: isolatedDir },
    env: cleanEnv,
  });
  assert.equal(zcodeAccountSchema.safeParse(unavailable).success, true);
  assert.equal(unavailable.source, 'zcode_cli');
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.reason, 'EXECUTABLE_UNAVAILABLE');

  // API key present in env -> available
  const available = await readZcodeAccount({
    executable: dummyCjs,
    nativeConfig: { kind: 'zcode', data_dir: isolatedDir },
    env: { ...cleanEnv, ZAI_API_KEY: 'sk-synthetic-test-key' },
  });
  assert.equal(zcodeAccountSchema.safeParse(available).success, true);
  assert.equal(available.source, 'zcode_cli');
  assert.equal(available.status, 'available');
  assert.equal(available.signed_in, true);
  assert.equal(available.active_provider, 'zai');
  assert.equal(available.auth_method, 'api_key');
});
