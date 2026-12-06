import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { apiSchema } from '../packages/coordinator/src/contracts.ts';
import { buildBackendCapabilities } from '../packages/coordinator/src/backend-capabilities.ts';
import { CredentialVault } from '../packages/connection-service/src/credential-vault.ts';
import type { CredentialProtector } from '../packages/connection-service/src/credential-vault.ts';
import { nodeCredentialBinding } from '../packages/coordinator/src/nodes.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import {
  NODE_SHARE_ENC_PREFIX,
  NODE_SHARE_PREFIX,
  NODE_SHARE_VERSION,
  SHARE_PASSPHRASE_ALPHABET,
  compareSemver,
  decryptShareEnvelope,
  encodeShareCode,
  encryptSharePayload,
  generateSharePassphrase,
  nodeSharePayloadSchema,
  parseRawShareInput,
  sharedNodeSchema,
  validateEncryptPassphrase,
} from '../packages/coordinator/src/node-share.ts';
import type {
  NodeShareEncryptedEnvelope,
  NodeSharePayload,
} from '../packages/coordinator/src/node-share.ts';

const HOST_KEY_A = 'SHA256:' + 'A'.repeat(43);
const HOST_KEY_B = 'SHA256:' + 'B'.repeat(43);

function portableProtector(): CredentialProtector {
  const key = randomBytes(32);
  return {
    async protect(plain, entropy) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(entropy);
      const data = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), data]);
    },
    async unprotect(data, entropy) {
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAAD(entropy);
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
    },
  };
}

async function createTestBackend(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-node-share-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  // Use portable in-memory protector so credential vault tests work cleanly everywhere without touching OS vault.
  backend.nodes.credentialVault = new CredentialVault(path.join(directory, 'vault'), {
    protector: portableProtector(),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    const realDirectory = await fs.realpath(directory);
    assert.equal(realDirectory, path.resolve(directory));
    assert.equal(path.dirname(realDirectory), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(realDirectory).startsWith('crossnode-node-share-'));
    await fs.rm(realDirectory, { recursive: true, force: true });
  });
  const call = async <T = any>(
    method: string,
    params: Record<string, unknown> = {},
    requestId = randomUUID(),
  ): Promise<T> => {
    const response = (await backend.invoke({
      api_version: '1',
      method,
      params,
      request_id: requestId,
    })) as { data: T };
    return response.data;
  };
  return { directory, fixture, host, backend, call };
}

function samplePayload(overrides: Partial<NodeSharePayload> = {}): NodeSharePayload {
  return {
    format: 'crossnode.node-share',
    version: 1,
    min_app_version: '0.1.0',
    exported_at: '2026-11-27T07:00:00.000Z',
    node: {
      name: 'GPU Builder',
      remote_platform: 'linux',
      host: 'gpu-01.internal.example',
      port: 2222,
      username: 'ubuntu',
      execution_user: 'dev',
      host_key_sha256: HOST_KEY_A,
      remote_root: '/srv/crossnode',
      remote_node: '/usr/local/bin/node',
      remote_claude: '/usr/local/bin/claude',
      remote_codex: '/usr/local/bin/codex',
      remote_dsh: null,
      auth_hint: 'password',
      private_key_name: null,
    },
    agents: [
      {
        name: 'Claude Remote',
        provider: 'claude',
        executable: '/usr/local/bin/claude',
        executable_args: [],
        model: 'claude-sonnet-4-5',
        web_search: 'disabled',
        max_turns: 40,
        environment_keys: ['ANTHROPIC_API_KEY'],
      },
    ],
    ...overrides,
  };
}

test('Unencrypted share codec roundtrips share code & JSON, strips private_key_file path, and forbids credentials', async (t) => {
  const f = await createTestBackend(t);

  // Verify JSON schema & capabilities expose node_share cleanly.
  const schema = apiSchema();
  assert.ok('nodes.share.export' in schema.procedures);
  assert.ok('nodes.share.preview' in schema.procedures);
  assert.ok('nodes.share.import' in schema.procedures);
  assert.equal(buildBackendCapabilities({ dashboardQuotas: false }).features.node_share, true);

  // Register a private-key node with an absolute Windows/POSIX key path and two agents.
  const keyPath = 'C:\\Users\\alice\\.ssh\\prod_id_ed25519';
  await f.call('nodes.register', {
    id: 'node-pk',
    name: 'Prod Key Server',
    remote_platform: 'linux',
    host: 'prod-key.example.com',
    port: 22,
    username: 'ops',
    host_key_sha256: HOST_KEY_A,
    private_key_file: keyPath,
    remote_root: '/opt/crossnode',
    remote_node: '/usr/bin/node',
    remote_claude: '/usr/local/bin/claude',
    remote_codex: '/usr/local/bin/codex',
  });
  await f.call('agent_profiles.create', {
    id: 'agent-pk-claude',
    name: 'Prod Claude',
    node_id: 'node-pk',
    provider: 'claude',
    executable: '/usr/local/bin/claude',
    model: 'claude-sonnet-4-5',
    web_search: 'live',
    max_turns: 25,
    environment_keys: ['ANTHROPIC_API_KEY'],
  });
  f.backend.agentProfiles.setDefaultPermission('agent-pk-claude', 'ask');
  await f.call('agent_profiles.create', {
    id: 'agent-pk-codex',
    name: 'Prod Codex',
    node_id: 'node-pk',
    provider: 'codex',
    executable: '/usr/local/bin/codex',
    web_search: 'cached',
    environment_keys: ['OPENAI_API_KEY'],
  });

  const exported = await f.call('nodes.share.export', {
    node_id: 'node-pk',
    include_agents: true,
    include_ssh_password: false,
  });

  assert.equal(exported.encrypted, false);
  assert.equal(exported.includes_ssh_password, false);
  assert.equal(exported.generated_passphrase, undefined);
  assert.equal(exported.agents_exported.length, 2);
  assert.equal(exported.agents_exported[0]?.provider, 'claude');
  assert.ok(exported.share_code.startsWith(NODE_SHARE_PREFIX));
  assert.ok(exported.filename.endsWith('.crossnode-node.json'));

  // Full private_key_file path MUST NEVER appear anywhere in share_code or json_bundle.
  const bundleJson = JSON.stringify(exported.json_bundle);
  assert.equal(exported.share_code.includes('Users'), false);
  assert.equal(bundleJson.includes('Users'), false);
  assert.equal(bundleJson.includes('C:\\'), false);
  assert.equal(bundleJson.includes('agent-pk-claude'), false);
  assert.equal(bundleJson.includes('node-pk'), false);

  // Roundtrip both share_code (with whitespace padding) and raw json_bundle.
  const fromCode = parseRawShareInput(`  \n ${exported.share_code} \t `);
  const fromJson = parseRawShareInput(bundleJson);
  assert.equal(fromCode.encrypted, false);
  assert.equal(fromJson.encrypted, false);
  assert.deepEqual(fromCode.payload, fromJson.payload);
  assert.equal(fromCode.payload.node.auth_hint, 'private_key');
  assert.equal(fromCode.payload.node.private_key_name, 'prod_id_ed25519');
  assert.equal(fromCode.payload.agents.length, 2);
  assert.equal('id' in fromCode.payload.agents[0]!, false);
  assert.equal('node_id' in fromCode.payload.agents[0]!, false);

  // Unencrypted schema MUST strictly reject credentials field.
  const payloadWithCreds = {
    ...samplePayload(),
    credentials: { kind: 'ssh_password', password: 'should-not-be-allowed' },
  };
  assert.equal(nodeSharePayloadSchema.safeParse(payloadWithCreds).success, false);
  assert.throws(() => parseRawShareInput(JSON.stringify(payloadWithCreds)), {
    code: 'INVALID_SHARE_PACKAGE',
  });

  // Reject path traversal & absolute paths in private_key_name.
  for (const badName of ['../id_ed25519', '/home/user/.ssh/id_ed25519', 'C:\\id_rsa', '..', '.']) {
    const res = sharedNodeSchema.safeParse({
      ...samplePayload().node,
      auth_hint: 'private_key',
      private_key_name: badName,
    });
    assert.equal(res.success, false, `Expected private_key_name=${badName} to fail`);
  }

  // Reject invalid platform paths (Windows path on Linux node, POSIX path on Windows node).
  assert.equal(
    sharedNodeSchema.safeParse({
      ...samplePayload().node,
      remote_platform: 'linux',
      remote_root: 'C:/srv/crossnode',
    }).success,
    false,
  );
  assert.equal(
    sharedNodeSchema.safeParse({
      ...samplePayload().node,
      remote_platform: 'windows',
      remote_root: '/srv/crossnode',
      remote_node: '/usr/bin/node',
    }).success,
    false,
  );

  // Reject malformed share input & oversized input.
  assert.throws(() => parseRawShareInput('crossnode-node:v1:!!!not-base64url!!!'), {
    code: 'INVALID_SHARE_PACKAGE',
  });
  assert.throws(() => parseRawShareInput('not-json-or-prefix'), {
    code: 'INVALID_SHARE_PACKAGE',
  });
  assert.throws(() => parseRawShareInput('a'.repeat(512 * 1024 + 10)), {
    code: 'INVALID_SHARE_PACKAGE',
  });
});

test('Version gating rejects newer share format versions and higher min_app_version with UNSUPPORTED_SHARE_VERSION', () => {
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
  assert.equal(compareSemver('0.1.0', '99.0.0'), -1);
  assert.equal(compareSemver('0.2.0', '0.1.9'), 1);
  assert.equal(compareSemver('0.1.0-alpha.1', '0.1.0'), -1);

  const futureVersionJson = JSON.stringify({
    ...samplePayload(),
    version: NODE_SHARE_VERSION + 1,
  });
  assert.throws(() => parseRawShareInput(futureVersionJson), {
    code: 'UNSUPPORTED_SHARE_VERSION',
  });

  const futureMinAppJson = JSON.stringify({
    ...samplePayload(),
    min_app_version: '99.0.0',
  });
  assert.throws(() => parseRawShareInput(futureMinAppJson), {
    code: 'UNSUPPORTED_SHARE_VERSION',
  });

  const futureCodePrefix =
    'crossnode-node:v2:' + Buffer.from(futureVersionJson, 'utf8').toString('base64url');
  assert.throws(() => parseRawShareInput(futureCodePrefix), {
    code: 'UNSUPPORTED_SHARE_VERSION',
  });

  const futureEncPrefix =
    'crossnode-node-enc:v2:' + Buffer.from(futureVersionJson, 'utf8').toString('base64url');
  assert.throws(() => parseRawShareInput(futureEncPrefix), {
    code: 'UNSUPPORTED_SHARE_VERSION',
  });
});

test('Encrypted share crypto: passphrase generation, scrypt+AES-256-GCM roundtrip, AAD tamper detection, zero outer metadata leak', async () => {
  // Passphrase format & alphabet verification.
  const seen = new Set<string>();
  const pattern = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}(?:-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}){4}$/;
  for (let i = 0; i < 20; i++) {
    const pass = generateSharePassphrase();
    assert.match(pass, pattern);
    assert.equal(/[0O1I]/.test(pass), false);
    for (const ch of pass.replaceAll('-', '')) {
      assert.ok(SHARE_PASSPHRASE_ALPHABET.includes(ch));
    }
    seen.add(pass);
  }
  assert.equal(seen.size, 20);

  // Passphrase strength rules.
  assert.throws(() => validateEncryptPassphrase('short-11ch'), { code: 'INVALID_SHARE_PASSPHRASE' });
  assert.throws(() => validateEncryptPassphrase('            '), { code: 'INVALID_SHARE_PASSPHRASE' });
  assert.throws(() => validateEncryptPassphrase('aaaaaaaaaaaa'), { code: 'INVALID_SHARE_PASSPHRASE' });
  assert.throws(() => validateEncryptPassphrase('abababababab'), { code: 'INVALID_SHARE_PASSPHRASE' });
  assert.doesNotThrow(() => validateEncryptPassphrase('ValidPass123!'));

  // Encrypt with embedded ssh_password and verify zero host/user/fingerprint/password leakage outside ciphertext.
  const sshSecret = 'SYNTHETIC_SSH_SECRET_' + randomBytes(6).toString('hex');
  const passphrase = generateSharePassphrase();
  const payload = samplePayload();
  const envelope = await encryptSharePayload(
    {
      ...payload,
      credentials: { kind: 'ssh_password', password: sshSecret },
    },
    passphrase,
  );

  assert.equal(envelope.format, 'crossnode.node-share-encrypted');
  assert.equal(envelope.cipher, 'aes-256-gcm');
  assert.deepEqual(envelope.kdf, { algorithm: 'scrypt', N: 131072, r: 8, p: 1 });
  assert.deepEqual(envelope.meta, { includes_ssh_password: true, agent_count: 1 });

  const outerJson = JSON.stringify(envelope);
  for (const sensitive of [
    payload.node.host,
    payload.node.username,
    payload.node.execution_user!,
    payload.node.host_key_sha256,
    payload.node.name,
    sshSecret,
  ]) {
    assert.equal(
      outerJson.includes(sensitive),
      false,
      `Outer encrypted envelope must not leak ${sensitive}`,
    );
  }

  // Roundtrip via crossnode-node-enc:v1:...
  const code = encodeShareCode(envelope);
  assert.ok(code.startsWith(NODE_SHARE_ENC_PREFIX));
  const parsed = parseRawShareInput(code);
  assert.equal(parsed.encrypted, true);

  const decrypted = await decryptShareEnvelope(parsed.envelope, passphrase);
  assert.deepEqual(decrypted.node, payload.node);
  assert.deepEqual(decrypted.agents, payload.agents);
  assert.deepEqual(decrypted.credentials, { kind: 'ssh_password', password: sshSecret });

  // Wrong passphrase fails INVALID_SHARE_PASSPHRASE.
  await assert.rejects(() => decryptShareEnvelope(envelope, 'WRONG-PASS-PHRA-SE99-AAAA'), {
    code: 'INVALID_SHARE_PASSPHRASE',
  });

  // Tampering outer meta / AAD fails INVALID_SHARE_PASSPHRASE.
  const tamperedMeta: NodeShareEncryptedEnvelope = {
    ...envelope,
    meta: { ...envelope.meta, agent_count: 2 },
  };
  await assert.rejects(() => decryptShareEnvelope(tamperedMeta, passphrase), {
    code: 'INVALID_SHARE_PASSPHRASE',
  });

  // Tampering auth tag fails INVALID_SHARE_PASSPHRASE.
  const badTagBuf = Buffer.from(envelope.tag, 'base64');
  badTagBuf[0]! ^= 0xff;
  await assert.rejects(
    () => decryptShareEnvelope({ ...envelope, tag: badTagBuf.toString('base64') }, passphrase),
    { code: 'INVALID_SHARE_PASSPHRASE' },
  );

  // Tampering ciphertext fails INVALID_SHARE_PASSPHRASE.
  const badCtBuf = Buffer.from(envelope.ciphertext, 'base64');
  badCtBuf[0]! ^= 0xff;
  await assert.rejects(
    () => decryptShareEnvelope({ ...envelope, ciphertext: badCtBuf.toString('base64') }, passphrase),
    { code: 'INVALID_SHARE_PASSPHRASE' },
  );
});

test('Export security invariants: private-key forbids SSH password; password export NEVER reads CredentialVault or poolSecrets', async (t) => {
  const f = await createTestBackend(t);

  await f.call('nodes.register', {
    id: 'node-pk-only',
    name: 'Private Key Node',
    remote_platform: 'linux',
    host: 'pk-only.example.com',
    port: 22,
    username: 'ops',
    host_key_sha256: HOST_KEY_A,
    private_key_file: '/home/owner/.ssh/id_ed25519',
    remote_root: '/srv/crossnode',
    remote_node: '/usr/bin/node',
  });

  await assert.rejects(
    () =>
      f.call('nodes.share.export', {
        node_id: 'node-pk-only',
        include_ssh_password: true,
        password_override: 'some-password',
      }),
    { code: 'UNSUPPORTED_AUTH_MODE' },
  );

  await f.call('nodes.register', {
    id: 'node-pw-saved',
    name: 'Saved Password Node',
    remote_platform: 'linux',
    host: 'pw-saved.example.com',
    port: 22,
    username: 'dev',
    host_key_sha256: HOST_KEY_A,
    remote_root: '/srv/crossnode',
    remote_node: '/usr/bin/node',
  });

  // Save a real password into the CredentialVault AND inject into private poolSecrets.
  const savedConfig = f.backend.nodes.config('node-pw-saved');
  const vaultSecret = 'VAULT_SAVED_SECRET_MUST_NEVER_BE_READ';
  await f.backend.nodes.credentialVault!.save(
    'nodes:node-pw-saved',
    nodeCredentialBinding(savedConfig),
    { password: vaultSecret },
  );
  (f.backend.nodes as unknown as { poolSecrets: Map<string, { password?: string }> }).poolSecrets.set(
    'node-pw-saved',
    { password: vaultSecret },
  );

  // Exporting with include_ssh_password: true WITHOUT password_override MUST fail AUTH_REQUIRED!
  await assert.rejects(
    () =>
      f.call('nodes.share.export', {
        node_id: 'node-pw-saved',
        include_ssh_password: true,
      }),
    { code: 'AUTH_REQUIRED' },
  );

  // Custom passphrase < 12 chars rejected.
  await assert.rejects(
    () =>
      f.call('nodes.share.export', {
        node_id: 'node-pw-saved',
        include_ssh_password: true,
        password_override: 'explicit-pass',
        passphrase: 'too-short',
      }),
    { code: 'INVALID_SHARE_PASSPHRASE' },
  );

  // Config-only encryption with custom passphrase >= 12 chars succeeds without ssh_password.
  const encryptedConfigOnly = await f.call('nodes.share.export', {
    node_id: 'node-pw-saved',
    include_ssh_password: false,
    passphrase: 'CustomStrongPassphrase#2026',
  });
  assert.equal(encryptedConfigOnly.encrypted, true);
  assert.equal(encryptedConfigOnly.includes_ssh_password, false);
  assert.equal(encryptedConfigOnly.generated_passphrase, undefined);
});

test('Preview & Import lifecycle: locked/unlocked preview, trust gate, host key probe, agent dedupe, failure isolation, offline pending_trust, and SQLite zero-secret audit', async (t) => {
  const f = await createTestBackend(t);

  // Step 1: Create source node + 2 agents and export an encrypted share package with SSH password.
  await f.call('nodes.register', {
    id: 'src-node',
    name: 'Team GPU Server',
    remote_platform: 'linux',
    host: 'team-gpu.example.com',
    port: 2222,
    username: 'builder',
    execution_user: 'worker',
    host_key_sha256: HOST_KEY_A,
    remote_root: '/srv/crossnode',
    remote_node: '/usr/local/bin/node',
    remote_claude: '/usr/local/bin/claude',
    remote_codex: '/usr/local/bin/codex',
  });
  await f.call('agent_profiles.create', {
    id: 'src-claude',
    name: 'Team Claude',
    node_id: 'src-node',
    provider: 'claude',
    executable: '/usr/local/bin/claude',
    model: 'claude-sonnet-4-5',
    web_search: 'disabled',
  });
  await f.call('agent_profiles.create', {
    id: 'src-codex',
    name: 'Team Codex',
    node_id: 'src-node',
    provider: 'codex',
    executable: '/usr/local/bin/codex',
    web_search: 'cached',
  });

  const sentinelPassword = 'SENTINEL_SSH_PASSWORD_' + randomBytes(8).toString('hex');
  const exported = await f.call('nodes.share.export', {
    node_id: 'src-node',
    include_agents: true,
    include_ssh_password: true,
    password_override: sentinelPassword,
  });
  assert.equal(exported.encrypted, true);
  assert.equal(exported.includes_ssh_password, true);
  assert.ok(typeof exported.generated_passphrase === 'string');
  const sentinelPassphrase = exported.generated_passphrase!;
  const exportedEnvelope = exported.json_bundle as unknown as NodeShareEncryptedEnvelope;
  const sentinelCiphertext = exportedEnvelope.ciphertext;

  // Step 2: Locked preview (no passphrase) returns meta only, zero host/username.
  const locked = await f.call('nodes.share.preview', { raw: exported.share_code });
  assert.equal(locked.locked, true);
  assert.equal(locked.encrypted, true);
  assert.deepEqual(locked.meta, { includes_ssh_password: true, agent_count: 2 });
  assert.equal('node' in locked, false);
  assert.equal('agents' in locked, false);

  // Step 3: Unlocked preview on the same backend detects exact match -> recommended_target_mode: 'reuse',
  // plus equivalent_profile_ids_by_node populated.
  const exactPreview = await f.call('nodes.share.preview', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
  });
  assert.equal(exactPreview.locked, false);
  assert.equal(exactPreview.recommended_target_mode, 'reuse');
  assert.equal(exactPreview.recommended_existing_node_id, 'src-node');
  assert.equal(exactPreview.existing_matches.length, 1);
  assert.equal(exactPreview.existing_matches[0].exact_runtime_match, true);
  assert.deepEqual(exactPreview.existing_matches[0].diff_fields, []);
  assert.equal(exactPreview.agents[0].name, 'Team Claude');
  assert.equal(exactPreview.agents[0].provider, 'claude');
  assert.equal(exactPreview.agents[0].equivalent_profile_ids_by_node['src-node'], 'src-claude');
  assert.equal(exactPreview.agents[1].equivalent_profile_ids_by_node['src-node'], 'src-codex');
  assert.equal(exactPreview.credential_storage_available, true);

  // Step 4: Use a fresh recipient Backend to test diff match, trust gate, host key mismatch/revoked,
  // fresh create + connect + agent creation + dedupe + single agent failure + offline import + SQLite audit.
  const recipient = await createTestBackend(t);

  // 4a. Unlocked preview with NO matching node recommends 'create'.
  const noMatchPreview = await recipient.call('nodes.share.preview', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
  });
  assert.equal(noMatchPreview.locked, false);
  assert.equal(noMatchPreview.existing_matches.length, 0);
  assert.equal(noMatchPreview.recommended_target_mode, 'create');
  assert.equal(noMatchPreview.recommended_existing_node_id, null);

  // 4b. Register a local node with SAME host/port/user/execution_user but DIFFERENT remote_root -> diff match,
  // MUST recommend 'create' (never overwrite silently!).
  await recipient.call('nodes.register', {
    id: 'diff-node',
    name: 'Existing Diff Node',
    remote_platform: 'linux',
    host: 'team-gpu.example.com',
    port: 2222,
    username: 'builder',
    execution_user: 'worker',
    host_key_sha256: HOST_KEY_A,
    remote_root: '/srv/different-root',
    remote_node: '/usr/local/bin/node',
  });
  const diffPreview = await recipient.call('nodes.share.preview', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
  });
  assert.equal(diffPreview.existing_matches.length, 1);
  assert.equal(diffPreview.existing_matches[0].exact_runtime_match, false);
  assert.ok(diffPreview.existing_matches[0].diff_fields.includes('remote_root'));
  assert.equal(diffPreview.existing_matches[0].identity_changed, false);
  assert.equal(diffPreview.recommended_target_mode, 'create');
  assert.equal(diffPreview.recommended_existing_node_id, null);

  // 4c. Import without confirm_share_trust fails TRUST_CONFIRMATION_REQUIRED.
  await assert.rejects(
    () =>
      recipient.call('nodes.share.import', {
        raw: exported.share_code,
        passphrase: sentinelPassphrase,
        confirm_share_trust: false,
      }),
    { code: 'TRUST_CONFIRMATION_REQUIRED' },
  );

  // Mock identities.inspect, nodes.connect, agentTests.start, and agentDiscovery.start on recipient.
  let probeResponse = {
    id: 'probe-1',
    host: 'team-gpu.example.com',
    port: 2222,
    fingerprint: HOST_KEY_B, // mismatched first
    algorithm: 'ssh-ed25519',
    trust: 'new' as const,
    known_fingerprints: [] as string[],
    existing_node_ids: [] as string[],
    expires_at: new Date(Date.now() + 60000).toISOString(),
    authentication_attempted: false as const,
    revoked: false,
  };
  let inspectCalls = 0;
  recipient.backend.nodeOnboarding.identities.inspect = async () => {
    inspectCalls++;
    return probeResponse;
  };

  let prewarmCalls = 0;
  recipient.backend.prewarmRuntime = () => {
    prewarmCalls++;
  };

  const connectCalls: Array<{ id: string; password?: string; options?: Record<string, unknown> }> = [];
  const origConnect = recipient.backend.nodes.connect.bind(recipient.backend.nodes);
  recipient.backend.nodes.connect = async (
    nodeId: string,
    input?: unknown,
    _signal?: AbortSignal,
    options?: { remember_credentials?: boolean; use_saved_credentials?: boolean; confirm_pending_trust?: boolean },
  ) => {
    const creds = (input ?? {}) as { password?: string; passphrase?: string };
    connectCalls.push({ id: nodeId, password: creds.password, options });
    if (recipient.backend.nodes.hasPendingTrust(nodeId) && !options?.confirm_pending_trust) {
      throw new CrossnodeError('HOST_TRUST_CONFIRMATION_REQUIRED', 'Confirm trust first.');
    }
    recipient.backend.nodes.clearPendingTrust(nodeId);
    recipient.backend.nodes.live.set(nodeId, {
      end() {},
      destroy() {},
      on() {},
      once() {},
    } as never);
    return {
      ...recipient.backend.nodes.get(nodeId),
      credential_save: { saved: Boolean(options?.remember_credentials) },
    };
  };

  const startedTests: Array<{ id: string; node_id: string; provider: string; mode: string }> = [];
  recipient.backend.agentTests.start = async (input: unknown) => {
    const args = input as { id: string; profile: { node_id: string; provider: string }; mode: string };
    startedTests.push({
      id: args.id,
      node_id: args.profile.node_id,
      provider: args.profile.provider,
      mode: args.mode,
    });
    return { id: args.id } as never;
  };
  recipient.backend.agentDiscovery.start = () => ({ scan_id: 'mock-scan' }) as never;

  // 4d. Host key mismatch blocks with SSH_HOST_KEY_MISMATCH and creates zero new nodes.
  const beforeCount = recipient.backend.nodes.list().length;
  await assert.rejects(
    () =>
      recipient.call('nodes.share.import', {
        raw: exported.share_code,
        passphrase: sentinelPassphrase,
        confirm_share_trust: true,
        target_mode: 'create',
      }),
    { code: 'SSH_HOST_KEY_MISMATCH' },
  );
  assert.equal(recipient.backend.nodes.list().length, beforeCount);

  // 4e. Revoked host key blocks with SSH_HOST_KEY_REVOKED.
  probeResponse = { ...probeResponse, fingerprint: HOST_KEY_A, revoked: true };
  await assert.rejects(
    () =>
      recipient.call('nodes.share.import', {
        raw: exported.share_code,
        passphrase: sentinelPassphrase,
        confirm_share_trust: true,
        target_mode: 'create',
      }),
    { code: 'SSH_HOST_KEY_REVOKED' },
  );
  assert.equal(recipient.backend.nodes.list().length, beforeCount);

  // 4f. Successful online import: creates node, connects with decrypted password, creates 2 agents, starts config tests.
  probeResponse = { ...probeResponse, fingerprint: HOST_KEY_A, revoked: false, trust: 'new' };
  const imported = await recipient.call('nodes.share.import', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
    confirm_share_trust: true,
    target_mode: 'create',
    connect_now: true,
    remember_credentials: true,
    auto_test_agents: true,
  });

  assert.equal(imported.node_action, 'created');
  assert.equal(imported.connected, true);
  assert.equal(imported.connect_error, null);
  assert.equal(imported.node.pending_trust, false);
  assert.equal(imported.host_key_probe.checked, true);
  assert.equal(imported.host_key_probe.fingerprint, HOST_KEY_A);
  assert.equal(imported.host_key_probe.matches_share, true);
  assert.equal(imported.trust_note, 'share_trusted');
  assert.equal(imported.credentials_saved, true);
  assert.equal(imported.credential_save_reason, null);
  assert.equal(imported.cns_prewarm_started, true);
  assert.equal(connectCalls.length, 1);
  assert.equal(connectCalls[0]!.id, imported.node.id);
  assert.equal(connectCalls[0]!.password, sentinelPassword);
  assert.equal(connectCalls[0]!.options?.confirm_pending_trust, true);

  assert.equal(imported.agents.length, 2);
  assert.equal(imported.agents[0].status, 'created');
  assert.equal(imported.agents[0].error, null);
  assert.equal(imported.agents[1].status, 'created');
  assert.equal(imported.agents[1].error, null);
  assert.ok(imported.agents[0].profile_id);
  assert.ok(imported.agents[1].profile_id);
  assert.ok(imported.agents[0].test_id);
  assert.ok(imported.agents[1].test_id);
  assert.equal(startedTests.length, 2);
  assert.equal(startedTests[0]!.node_id, imported.node.id);
  assert.equal(startedTests[0]!.mode, 'configuration');

  // Verify remapped node_id on created agent profiles.
  const importedProfile0 = recipient.backend.agentProfiles.get(imported.agents[0].profile_id);
  assert.equal(importedProfile0.node_id, imported.node.id);

  // 4g. Second import targeting 'reuse' deduplicates equivalent agents and triggers prewarm on already-connected node.
  const prewarmBeforeReuse = prewarmCalls;
  const reimported = await recipient.call('nodes.share.import', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
    confirm_share_trust: true,
    target_mode: 'reuse',
    existing_node_id: imported.node.id,
    connect_now: true,
    auto_test_agents: false,
  });
  assert.equal(reimported.node_action, 'reused');
  assert.equal(prewarmCalls, prewarmBeforeReuse + 1);
  assert.equal(reimported.agents.length, 2);
  assert.equal(reimported.agents[0].status, 'reused_equivalent');
  assert.equal(reimported.agents[0].profile_id, imported.agents[0].profile_id);
  assert.equal(reimported.agents[1].status, 'reused_equivalent');
  assert.equal(reimported.agents[1].profile_id, imported.agents[1].profile_id);

  // 4g2. Import targeting 'update' updates diff-node when expected_revision matches and rejects stale revisions.
  await assert.rejects(
    () =>
      recipient.call('nodes.share.import', {
        raw: exported.share_code,
        passphrase: sentinelPassphrase,
        confirm_share_trust: true,
        target_mode: 'update',
        existing_node_id: 'diff-node',
        expected_revision: 999,
        connect_now: false,
      }),
    { code: 'VERSION_CONFLICT' },
  );
  const diffRev = recipient.backend.nodes.get('diff-node').revision;
  const updated = await recipient.call('nodes.share.import', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
    confirm_share_trust: true,
    target_mode: 'update',
    existing_node_id: 'diff-node',
    expected_revision: diffRev,
    selected_agent_indices: [0],
    connect_now: true,
    auto_test_agents: false,
  });
  assert.equal(updated.node_action, 'updated');
  assert.equal(updated.node.id, 'diff-node');
  assert.equal(updated.node.remote_root, '/srv/crossnode');
  assert.equal(updated.agents.length, 1);
  assert.equal(updated.agents[0].status, 'created');

  // 4g3. Updating an existing node with changed host_key_sha256 MUST require explicit confirm_identity_change
  // (confirm_share_trust alone MUST NOT silently bypass identity-change confirmation!).
  await recipient.call('nodes.register', {
    id: 'id-diff-node',
    name: 'Identity Diff Node',
    remote_platform: 'linux',
    host: 'team-gpu.example.com',
    port: 2222,
    username: 'builder',
    execution_user: 'worker',
    host_key_sha256: HOST_KEY_B,
    remote_root: '/srv/crossnode',
    remote_node: '/usr/local/bin/node',
  });
  await assert.rejects(
    () =>
      recipient.call('nodes.share.import', {
        raw: exported.share_code,
        passphrase: sentinelPassphrase,
        confirm_share_trust: true,
        target_mode: 'update',
        existing_node_id: 'id-diff-node',
        expected_revision: 1,
        confirm_identity_change: false,
        connect_now: false,
      }),
    { code: 'NODE_IDENTITY_CONFIRMATION_REQUIRED' },
  );

  // 4h. Single agent failure isolation: 2nd agent fails storage validation, node and 1st agent still succeed!
  const origValidateStorage = recipient.backend.validateAgentStorage.bind(recipient.backend);
  recipient.backend.validateAgentStorage = async (profile) => {
    if (profile.provider === 'codex') {
      throw new CrossnodeError('SCOPE_DENIED', 'Simulated storage overlap on codex agent.');
    }
    return origValidateStorage(profile);
  };
  const partial = await recipient.call('nodes.share.import', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
    confirm_share_trust: true,
    target_mode: 'create',
    name_override: 'Isolated Failure Node',
    connect_now: true,
    auto_test_agents: false,
  });
  recipient.backend.validateAgentStorage = origValidateStorage;

  assert.equal(partial.node_action, 'created');
  assert.equal(partial.connected, true);
  assert.equal(partial.agents.length, 2);
  assert.equal(partial.agents[0].status, 'created');
  assert.ok(partial.agents[0].profile_id);
  assert.equal(partial.agents[1].status, 'failed');
  assert.equal(partial.agents[1].profile_id, null);
  assert.equal(partial.agents[1].error?.code, 'SCOPE_DENIED');

  // 4i. Offline import (connect_now: false) skips probe & connect, marks pending_trust, reports 'unverified_offline',
  // and subsequent real Nodes.connect without confirm_pending_trust rejects with HOST_TRUST_CONFIRMATION_REQUIRED.
  const inspectBeforeOffline = inspectCalls;
  const connectBeforeOffline = connectCalls.length;
  const offline = await recipient.call('nodes.share.import', {
    raw: exported.share_code,
    passphrase: sentinelPassphrase,
    confirm_share_trust: true,
    target_mode: 'create',
    name_override: 'Offline Imported Node',
    connect_now: false,
  });
  assert.equal(inspectCalls, inspectBeforeOffline, 'Offline import must not probe host key');
  assert.equal(connectCalls.length, connectBeforeOffline, 'Offline import must not connect');
  assert.equal(offline.node_action, 'created');
  assert.equal(offline.connected, false);
  assert.equal(offline.host_key_probe.checked, false);
  assert.equal(offline.trust_note, 'unverified_offline');
  assert.equal(offline.node.pending_trust, true);
  assert.equal(recipient.backend.nodes.hasPendingTrust(offline.node.id), true);
  assert.equal(offline.agents.length, 2);
  assert.equal(offline.agents[0].status, 'created');
  assert.equal(offline.agents[0].test_id, null);

  // Restore real Nodes.connect and verify pending_trust enforcement at the RPC boundary!
  recipient.backend.nodes.connect = origConnect;
  await assert.rejects(
    () =>
      recipient.call('nodes.connect', {
        node_id: offline.node.id,
        credentials: { password: 'any-password' },
      }),
    { code: 'HOST_TRUST_CONFIRMATION_REQUIRED' },
  );

  // Step 5: SQLite Zero-Secret Audit across BOTH source and recipient catalogue.sqlite!
  const forbiddenSecrets = [sentinelPassword, sentinelPassphrase, sentinelCiphertext];
  for (const [label, backend] of [
    ['source', f.backend],
    ['recipient', recipient.backend],
  ] as const) {
    // management_requests & management_events must contain ZERO occurrences of secrets/ciphertext.
    for (const table of [
      'management_requests',
      'management_events',
      'nodes',
      'node_revisions',
      'agent_profiles',
      'agent_profile_revisions',
      'agent_connection_tests',
    ]) {
      const exists = backend.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(table);
      if (!exists) continue;
      const rows = backend.db.prepare(`SELECT * FROM ${table}`).all();
      const serialized = JSON.stringify(rows);
      for (const secret of forbiddenSecrets) {
        assert.equal(
          serialized.includes(secret),
          false,
          `Secret leaked into ${label}.${table}!`,
        );
      }
    }
    // Specifically verify nodes.share.import WAS recorded in management_events on recipient (with node_id, no secrets)
    // and NEVER in management_requests.
    const shareReqRows = backend.db
      .prepare("SELECT * FROM management_requests WHERE result_json LIKE '%crossnode-node%'")
      .all();
    assert.equal(shareReqRows.length, 0, `${label}: nodes.share.* must never be persisted in management_requests`);
  }

  const importEvents = recipient.backend.db
    .prepare("SELECT kind, payload_json FROM management_events WHERE kind='nodes.share.import'")
    .all();
  assert.ok(importEvents.length >= 3, 'Expected nodes.share.import management events on recipient');
  for (const ev of importEvents) {
    const payload = JSON.parse(String(ev.payload_json)) as { node_id?: string };
    assert.ok(typeof payload.node_id === 'string' && payload.node_id.length > 0);
  }
});
