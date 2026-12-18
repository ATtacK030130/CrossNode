import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import {
  formatPiModelId,
  parsePiModelId,
  normalizePiThinkingLevel,
} from '../packages/agent-host/src/pi-model-catalog.ts';
import { readQuotaProfile } from '../packages/agent-host/src/quota-reader.ts';
import { unavailableAgentAccount } from '../packages/agent-host/src/agent-account-contracts.ts';
import {
  agentControlCapabilities,
  defaultNativeControls,
  resolveNativeControls,
} from '../packages/agent-host/src/native-controls.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';
import { resolvePiLaunchExecutable } from '../packages/agent-host/src/pi-launch.ts';
import { clampSwarmNativeControls } from '../packages/agent-host/src/swarm-controls.ts';
import { probeRemoteRuntimeStopped } from '../packages/agent-host/src/runtime-recovery-probe.ts';
import { assertTeamSupportedProvider } from '../packages/coordinator/src/team-service.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';
import { readAgentAccount } from '../packages/coordinator/src/agent-account.ts';

test('agentProfileSchema accepts Pi profiles and blocks isolation-breaking env keys & non-disabled web_search', () => {
  const valid = agentProfileSchema.parse({
    id: 'pi-local',
    name: 'Pi Local',
    provider: 'pi',
    node_id: 'local',
    executable: path.resolve('/usr/local/bin/pi'),
    native_config: {
      kind: 'pi',
      agent_dir: path.resolve('/tmp/pi-agent'),
      session_dir: path.resolve('/tmp/pi-sessions'),
    },
  });
  assert.equal(valid.provider, 'pi');
  assert.equal(valid.web_search, 'disabled');
  assert.equal(valid.native_config?.kind, 'pi');

  // web_search must remain disabled for Pi
  assert.equal(
    agentProfileSchema.safeParse({
      id: 'pi-web',
      name: 'Pi Web',
      provider: 'pi',
      node_id: 'local',
      web_search: 'live',
    }).success,
    false,
  );

  // Pi rejects PI_CODING_AGENT_DIR / PI_CODING_AGENT_SESSION_DIR in environment_keys (use native_config)
  for (const blocked of ['PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR']) {
    assert.equal(
      agentProfileSchema.safeParse({
        id: 'pi-env',
        name: 'Pi Env',
        provider: 'pi',
        node_id: 'local',
        environment_keys: [blocked],
      }).success,
      false,
      `${blocked} must be rejected in Pi environment_keys`,
    );
  }

  // Legacy ZCode profiles carrying ZCODE_DATA_BASE_DIR must continue to parse without regression
  const legacyZcode = agentProfileSchema.parse({
    id: 'zcode-legacy',
    name: 'Legacy ZCode',
    provider: 'zcode',
    node_id: 'local',
    environment_keys: ['ZCODE_DATA_BASE_DIR'],
  });
  assert.deepEqual(legacyZcode.environment_keys, ['ZCODE_DATA_BASE_DIR']);
});

test('Pi model ID format/parse is reversible even with nested provider/model slashes', () => {
  assert.equal(formatPiModelId('openai', 'gpt-4.1'), 'openai/gpt-4.1');
  assert.deepEqual(parsePiModelId('openai/gpt-4.1'), { provider: 'openai', modelId: 'gpt-4.1' });

  assert.equal(
    formatPiModelId('openrouter', 'anthropic/claude-sonnet-4'),
    'openrouter/anthropic/claude-sonnet-4',
  );
  assert.deepEqual(parsePiModelId('openrouter/anthropic/claude-sonnet-4'), {
    provider: 'openrouter',
    modelId: 'anthropic/claude-sonnet-4',
  });

  assert.equal(parsePiModelId('bare-model'), null);
  assert.deepEqual(parsePiModelId('bare-model', 'openai'), {
    provider: 'openai',
    modelId: 'bare-model',
  });
  assert.equal(normalizePiThinkingLevel('xhigh'), 'xhigh');
  assert.equal(normalizePiThinkingLevel('minimal'), 'minimal');
  assert.equal(normalizePiThinkingLevel('invalid-level'), null);
});

test('Pi never silently falls back to Claude/Codex in quota reader or account contracts', async () => {
  const quota = await readQuotaProfile({
    id: 'pi-q',
    provider: 'pi',
    node_id: 'local',
    executable: path.resolve('/nonexistent/pi'),
    executable_args: [],
    environment_keys: [],
    web_search: 'disabled',
  });
  assert.equal(quota.update.provider, 'pi');
  assert.equal(quota.update.quota.status, 'unavailable');
  assert.equal(quota.update.quota.reason, 'unsupported_provider');
  assert.equal(quota.model_called, false);

  assert.throws(
    () => unavailableAgentAccount('pi' as any, 'unsupported'),
    /Account probe is unsupported/,
  );

  // readAgentAccount for Pi returns neutral source:'unsupported' (never claude_auth_status)
  const piAccount = await readAgentAccount(
    {
      id: 'pi-acc',
      name: 'Pi',
      provider: 'pi',
      node_id: 'local',
      executable: path.resolve('/nonexistent/pi'),
      executable_args: [],
      environment_keys: [],
      web_search: 'disabled',
      revision: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      archived_at: null,
    },
    {} as any,
  );
  assert.equal(piAccount.status, 'unsupported');
  assert.equal(piAccount.source, 'unsupported');
  assert.equal(piAccount.reason, 'PROVIDER_UNSUPPORTED');

  // Team allowlist must reject Pi explicitly (never silently allow via negative denylist)
  assert.throws(
    () => assertTeamSupportedProvider('pi'),
    (err: any) => err?.code === 'AGENT_PLATFORM_UNSUPPORTED' && /Pi team execution/.test(err?.message ?? ''),
  );
  assert.doesNotThrow(() => assertTeamSupportedProvider('claude'));
  assert.doesNotThrow(() => assertTeamSupportedProvider('codex'));
  assert.doesNotThrow(() => assertTeamSupportedProvider('dsh'));
});

test('Pi native controls and runtimeFailure diagnostics map cleanly', () => {
  const defaults = defaultNativeControls('pi', 'ask');
  assert.deepEqual(defaults, { provider: 'pi', permission_mode: 'default' });
  assert.deepEqual(resolveNativeControls('pi', { provider: 'pi', permission_mode: 'plan' }), {
    provider: 'pi',
    permission_mode: 'plan',
  });
  assert.throws(() =>
    resolveNativeControls('pi', { provider: 'pi', sandbox_mode: 'workspace-write' }),
  );

  const caps = agentControlCapabilities('pi');
  assert.equal(caps.provider, 'pi');
  assert.equal(caps.functions.compact.implementation, 'native');
  assert.equal(caps.functions.plan.implementation, 'native');

  const authFailure = runtimeFailure(
    Object.assign(new Error('invalid api key'), { code: 'AUTHENTICATION_REQUIRED' }),
    { code: 'PERSISTENT_RUNTIME_FAILED', provider: 'pi', phase: 'initializing_agent' },
  );
  assert.equal(authFailure.reason, 'native_authentication_required');
  assert.match(authFailure.message, /Pi CLI/);
});

test('resolvePiLaunchExecutable unwraps .cmd wrapper pointing to cli.js without shell', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-cmd-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const cliJs = path.join(tmp, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js');
  await fs.mkdir(path.dirname(cliJs), { recursive: true });
  await fs.writeFile(cliJs, '// mock pi cli\n', 'utf8');
  const cmdFile = path.join(tmp, 'pi.cmd');
  await fs.writeFile(
    cmdFile,
    '@echo off\r\nnode "%~dp0\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*\r\n',
    'utf8',
  );

  const resolved = await resolvePiLaunchExecutable(cmdFile);
  assert.equal(resolved.executable, process.execPath);
  assert.equal(resolved.scriptPath, path.resolve(cliJs));
  assert.deepEqual(resolved.executableArgs, [path.resolve(cliJs)]);
});

test('Pi Swarm control clamping, prewarm capability flags, and remote recovery probe binding', async (t) => {
  // Prewarm flags are false until Pi supports dynamic post-start MCP/session rebinding
  const caps = providerCapabilities('pi');
  assert.equal(caps.fresh_prewarm, false);
  assert.equal(caps.resume_prewarm, false);

  // clampSwarmNativeControls clamps Pi to provider: 'pi' (never antigravity) for read_only & worktree_jailed_writes
  const baseControls = { provider: 'pi' as const, permission_mode: 'full_access' };
  const readOnlyClamped = clampSwarmNativeControls(
    'pi',
    baseControls,
    { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
    'read_only',
  );
  assert.deepEqual(readOnlyClamped, { provider: 'pi', permission_mode: 'read_only' });

  const jailedClamped = clampSwarmNativeControls(
    'pi',
    baseControls,
    { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: true },
    'workspace_full',
  );
  assert.deepEqual(jailedClamped, { provider: 'pi', permission_mode: 'read_only' });

  // Positive case: workspace_full without worktree_jailed_writes preserves full_access
  const preserved = clampSwarmNativeControls(
    'pi',
    baseControls,
    { role: 'coordinator', depth: 0, unattended: false, worktree_jailed_writes: false },
    'workspace_full',
  );
  assert.deepEqual(preserved, baseControls);

  // probeRemoteRuntimeStopped accepts provider 'pi' past binding validation (and rejects unknown providers)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-probe-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }).catch(() => {}));
  const lease = 'a'.repeat(48);
  const bootstrapFile = path.join(tmp, 'runtime-bootstrap.json');
  await fs.writeFile(
    bootstrapFile,
    JSON.stringify({
      protocol_version: 3,
      durable: false,
      parent_stdin: true,
      runtime_directory: tmp,
      control_lease: lease,
      command_file: path.join(tmp, `runtime-command-${lease}.json`),
    }),
    'utf8',
  );
  const piProbe = await probeRemoteRuntimeStopped(
    { provider: 'pi', runtime_directory: tmp },
    { platform: 'linux', uid: process.getuid?.() ?? 0, scan: async () => false },
  );
  // On Windows lstat.uid is 0 so linux mode with uid 0 verifies binding & reaches OWNED_RUNTIME_STOPPED
  assert.equal(piProbe.stopped, true);
  assert.equal(piProbe.reason, 'OWNED_RUNTIME_STOPPED');

  const invalidProbe = await probeRemoteRuntimeStopped(
    { provider: 'not_a_provider', runtime_directory: tmp },
    { platform: 'linux', uid: process.getuid?.() ?? 0, scan: async () => false },
  );
  assert.equal(invalidProbe.stopped, false);
  assert.equal(invalidProbe.reason, 'REMOTE_RUNTIME_UNCONFIRMED');
});
