import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildUpdateCommandPlan,
  classifyLocalInstallation,
  compareSemver,
  extractSemver,
  fetchClaudeReleaseChannels,
  parseGrokLeaderList,
  parseGrokUpdateCheckJson,
  publicRegistry,
  readClaudeUpdateChannel,
  writeClaudeUpdateChannel,
} from '../packages/coordinator/src/agent-updates-classify.ts';
import { AgentUpdates } from '../packages/coordinator/src/agent-updates.ts';
import type {
  RemoteAgentUpdater,
  RemoteCheckNodeResult,
  RemoteUpdateTargetResult,
} from '../packages/coordinator/src/agent-updates-types.ts';
import { minimaxCurrentScriptForRelease } from '../packages/agent-host/src/minimax-launcher.ts';
import type { AgentProfileRecord } from '../packages/agent-host/src/profile.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

function fakeProfile(
  overrides: Partial<AgentProfileRecord> & Pick<AgentProfileRecord, 'id' | 'name' | 'provider'>,
): AgentProfileRecord {
  const now = new Date().toISOString();
  return {
    node_id: 'local',
    executable: undefined,
    executable_args: [],
    model: undefined,
    model_provider: undefined,
    reasoning_effort: undefined,
    web_search: 'live',
    max_turns: undefined,
    environment_keys: [],
    native_config: undefined,
    dsh: undefined,
    revision: 1,
    created_at: now,
    updated_at: now,
    archived_at: null,
    ...overrides,
  };
}

function fakeNodes(db: DatabaseSync): Nodes {
  return {
    db,
    config(nodeId: string) {
      return {
        id: nodeId,
        name: `Remote ${nodeId}`,
        host: '10.0.0.2',
        port: 22,
        username: 'dev',
        host_key_sha256: 'sha256:fake',
        remote_platform: nodeId.includes('win') ? 'windows' : 'linux',
        remote_claude: '/home/dev/.local/bin/claude',
      };
    },
  } as unknown as Nodes;
}

async function waitForJob(updates: AgentUpdates, jobId: string) {
  for (let i = 0; i < 120; i++) {
    const job = updates.get(jobId);
    if (job.state !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function makeFakeGlobalNpmClaude(root: string): Promise<{ npmRoot: string; exe: string; pkgDir: string }> {
  const npmRoot = path.join(root, 'AppData', 'Roaming', 'npm');
  const pkgDir = path.join(npmRoot, 'node_modules', '@anthropic-ai', 'claude-code');
  const binDir = path.join(pkgDir, 'bin');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.337', bin: { claude: 'bin/claude.exe' } }),
  );
  const exe = path.join(binDir, 'claude.exe');
  await fs.writeFile(exe, 'stub');
  return { npmRoot, exe, pkgDir };
}

test('semver extraction, comparison, publicRegistry, and defensive grok parsers', () => {
  assert.equal(extractSemver('2.1.337 (Claude Code)'), '2.1.337');
  assert.equal(extractSemver('codex-cli 0.167.0-alpha.4.1'), '0.167.0-alpha.4.1');
  assert.equal(compareSemver('2.1.337', '2.1.340'), -1);
  assert.equal(compareSemver('2.1.340', '2.1.340'), 0);
  assert.equal(compareSemver('2.1.340-alpha.1', '2.1.340'), -1);
  assert.equal(compareSemver('2.2.0', '2.1.999'), 1);

  assert.equal(publicRegistry('https://registry.npmmirror.com/'), 'https://registry.npmmirror.com/');
  assert.equal(publicRegistry('https://user:secret@registry.example.com/'), null);
  assert.equal(publicRegistry('https://registry.example.com/?token=123'), null);

  const grokCheck = parseGrokUpdateCheckJson(
    '{"currentVersion":"2.0.15","installedVersion":null,"latestVersion":"2.0.21","updateAvailable":true}',
  );
  assert.deepEqual(grokCheck, {
    currentVersion: '2.0.15',
    latestVersion: '2.0.21',
    updateAvailable: true,
  });
  // Error JSON must never be treated as a successful version check
  assert.equal(parseGrokUpdateCheckJson('{"error":"config defines no custom channel"}'), null);
  assert.equal(parseGrokUpdateCheckJson('{}'), null);

  assert.equal(parseGrokLeaderList('No running leader processes.', '', 0).active, false);
  assert.equal(parseGrokLeaderList('PID 12345  ~/.grok/leader.sock  running', '', 0).active, true);
  // Non-zero exit with numbers in stderr must not false-positive as active leader
  assert.equal(parseGrokLeaderList('', 'Error 404: socket 12345 missing', 1).active, false);
});

test('classifyLocalInstallation handles MiniMax 6-level unwrapped cli.js, Codex tools dir, Pi local npm, git checkout, and Claude npm exe', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-upd-'));
  try {
    // 1. MiniMax unwrapped node.exe + 6-level releases\0.8.5\node_modules\@minimax-ai\code\cli.js with UTF-8 BOM install.json
    const mcodeDir = path.join(tmpRoot, 'MiniMaxCLI');
    const mcodeRelease = path.join(mcodeDir, 'releases', '0.8.5', 'node_modules', '@minimax-ai', 'code');
    await fs.mkdir(mcodeRelease, { recursive: true });
    await fs.writeFile(
      path.join(mcodeDir, 'install.json'),
      '\uFEFF' +
        JSON.stringify({
          schemaVersion: 2,
          layoutVersion: 2,
          updateOwner: 'npm-prefix',
          packageManager: 'npm',
          packageName: '@minimax-ai/code',
          registry: 'https://registry.npmmirror.com/',
          distTag: 'latest',
        }),
    );
    await fs.writeFile(path.join(mcodeDir, 'current'), '0.8.5\r\n');
    const mcodeCmd = path.join(mcodeDir, 'mcode.cmd');
    await fs.writeFile(
      mcodeCmd,
      '@ECHO off\r\nSETLOCAL\r\nSET /P MCODE_RELEASE=<"%~dp0current"\r\nCALL "%~dp0releases\\%MCODE_RELEASE%\\.mcode-launcher.cmd" %*\r\nEXIT /B %ERRORLEVEL%\r\n',
    );
    const mcodeCli = path.join(mcodeRelease, 'cli.js');
    await fs.writeFile(mcodeCli, '// cli\n');
    await fs.writeFile(path.join(mcodeRelease, 'package.json'), JSON.stringify({ name: '@minimax-ai/code', version: '0.8.5' }));

    const mcodeCls = await classifyLocalInstallation({
      provider: 'minimax',
      executable: 'C:\\Program Files\\nodejs\\node.exe',
      executableArgs: [mcodeCli],
      resolvedPath: 'C:\\Program Files\\nodejs\\node.exe',
      platform: 'win32',
    });
    assert.equal(mcodeCls.owner, 'npm_prefix');
    assert.equal(mcodeCls.capability, 'auto_update');
    assert.equal(mcodeCls.check_mode, 'npm_registry');
    assert.equal(mcodeCls.package_name, '@minimax-ai/code');
    assert.equal(mcodeCls.registry, 'https://registry.npmmirror.com/');
    assert.equal(mcodeCls.display_path, mcodeCli);
    assert.equal(mcodeCls.update_executable, mcodeCmd);

    // MiniMax Windows current-follow resolves 0.8.5 cli.js to 0.8.8 cli.js after update
    const mcodeReleaseNewRoot = path.join(mcodeDir, 'releases', '0.8.8');
    const mcodeReleaseNew = path.join(mcodeReleaseNewRoot, 'node_modules', '@minimax-ai', 'code');
    await fs.mkdir(mcodeReleaseNew, { recursive: true });
    const mcodeCliNew = path.join(mcodeReleaseNew, 'cli.js');
    await fs.writeFile(mcodeCliNew, '// cli 0.8.8\n');
    await fs.writeFile(
      path.join(mcodeReleaseNewRoot, '.mcode-launcher.cmd'),
      '@ECHO off\r\n"C:\\Program Files\\nodejs\\node.exe" "%~dp0node_modules\\@minimax-ai\\code\\cli.js" %*\r\nEXIT /B %ERRORLEVEL%\r\n',
    );
    await fs.writeFile(path.join(mcodeDir, 'current'), '0.8.8\r\n');
    const followed = await minimaxCurrentScriptForRelease(mcodeCli, 'win32');
    assert.equal(followed?.toLowerCase(), mcodeCliNew.toLowerCase());

    // 2. Pi local npm project (with real node_modules/@earendil-works/pi-coding-agent/package.json)
    const piDir = path.join(tmpRoot, 'PiCLI');
    const piPkgDir = path.join(piDir, 'node_modules', '@earendil-works', 'pi-coding-agent');
    await fs.mkdir(piPkgDir, { recursive: true });
    await fs.writeFile(
      path.join(piDir, 'package.json'),
      JSON.stringify({ name: 'picli', dependencies: { '@earendil-works/pi-coding-agent': '^1.10.0' } }),
    );
    await fs.writeFile(
      path.join(piPkgDir, 'package.json'),
      JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.10.0' }),
    );
    const piBin = path.join(piDir, 'pi.cmd');
    await fs.writeFile(piBin, '@echo off\r\n"%~dp0node_modules\\.bin\\pi.cmd" %*\r\n');
    const piCls = await classifyLocalInstallation({
      provider: 'pi',
      executable: piBin,
      executableArgs: [],
      resolvedPath: piBin,
      platform: 'win32',
    });
    assert.equal(piCls.owner, 'npm_local_dir');
    assert.equal(piCls.capability, 'auto_update');
    assert.equal(piCls.check_mode, 'npm_registry');
    assert.equal(piCls.package_name, '@earendil-works/pi-coding-agent');
    assert.equal(piCls.install_dir, piDir);

    // 3. Git source checkout (dsh) shows script path as display_path, never node.exe
    const dshDir = path.join(tmpRoot, 'deepseek-harness');
    await fs.mkdir(path.join(dshDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(dshDir, 'apps', 'cli', 'lib'), { recursive: true });
    const dshBin = path.join(dshDir, 'apps', 'cli', 'lib', 'bin.js');
    await fs.writeFile(dshBin, 'console.log("0.2.3");\n');
    const dshCls = await classifyLocalInstallation({
      provider: 'dsh',
      executable: 'C:\\Program Files\\nodejs\\node.exe',
      executableArgs: [dshBin],
      resolvedPath: 'C:\\Program Files\\nodejs\\node.exe',
      platform: 'win32',
    });
    assert.equal(dshCls.owner, 'source_checkout');
    assert.equal(dshCls.capability, 'source_checkout');
    assert.equal(dshCls.display_path, dshBin);

    // 4. Claude global npm native exe inside node_modules/@anthropic-ai/claude-code/bin/claude.exe
    const fakeClaude = await makeFakeGlobalNpmClaude(tmpRoot);
    const claudeCls = await classifyLocalInstallation({
      provider: 'claude',
      executable: fakeClaude.exe,
      executableArgs: [],
      resolvedPath: fakeClaude.exe,
      platform: 'win32',
    });
    assert.equal(claudeCls.owner, 'npm_global');
    assert.equal(claudeCls.capability, 'auto_update');
    assert.equal(claudeCls.check_mode, 'npm_registry');
    assert.equal(claudeCls.package_name, '@anthropic-ai/claude-code');

    // 5. Codex Crossnode/tools/codex-cli-0.177.1/codex.exe -> standalone_versioned + check_only (@openai/codex)
    const codexToolsDir = path.join(tmpRoot, 'AppData', 'Local', 'Crossnode', 'tools', 'codex-cli-0.177.1');
    await fs.mkdir(codexToolsDir, { recursive: true });
    const codexToolsExe = path.join(codexToolsDir, 'codex.exe');
    await fs.writeFile(codexToolsExe, 'stub');
    const codexToolsCls = await classifyLocalInstallation({
      provider: 'codex',
      executable: codexToolsExe,
      executableArgs: [],
      resolvedPath: codexToolsExe,
      platform: 'win32',
    });
    assert.equal(codexToolsCls.owner, 'standalone_versioned');
    assert.equal(codexToolsCls.capability, 'check_only');
    assert.equal(codexToolsCls.check_mode, 'npm_registry');
    assert.equal(codexToolsCls.package_name, '@openai/codex');

    // 6. Codex Windows Desktop / Appx -> desktop_managed
    const codexCls = await classifyLocalInstallation({
      provider: 'codex',
      executable: 'C:\\Users\\demo\\AppData\\Local\\OpenAI\\Codex\\bin\\9e1da79431da526b\\codex.exe',
      executableArgs: [],
      resolvedPath: 'C:\\Users\\demo\\AppData\\Local\\OpenAI\\Codex\\bin\\9e1da79431da526b\\codex.exe',
      platform: 'win32',
    });
    assert.equal(codexCls.owner, 'desktop_managed');
    assert.equal(codexCls.capability, 'managed_externally');
    assert.equal(codexCls.check_mode, 'none');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('buildUpdateCommandPlan enforces exact versions, MiniMax root shim, and env stripping', () => {
  const npmPlan = buildUpdateCommandPlan({
    provider: 'claude',
    owner: 'npm_global',
    executable: 'C:\\Users\\demo\\AppData\\Roaming\\npm\\claude.cmd',
    packageName: '@anthropic-ai/claude-code',
    installDir: 'C:\\Users\\demo\\AppData\\Roaming\\npm',
    registry: null,
    exactVersion: '2.1.340',
    platform: 'win32',
  });
  assert.ok(npmPlan?.args.includes('@anthropic-ai/claude-code@2.1.340'));

  // Refuses missing exact version and injected package names
  assert.equal(
    buildUpdateCommandPlan({
      provider: 'claude',
      owner: 'npm_global',
      executable: null,
      packageName: '@anthropic-ai/claude-code',
      installDir: null,
      registry: null,
      exactVersion: null,
      platform: 'win32',
    }),
    null,
  );
  assert.equal(
    buildUpdateCommandPlan({
      provider: 'claude',
      owner: 'npm_global',
      executable: null,
      packageName: '@anthropic-ai/claude-code && calc',
      installDir: null,
      registry: null,
      exactVersion: '2.1.340',
      platform: 'win32',
    }),
    null,
  );

  // MiniMax uses updateExecutable (mcode.cmd), never node.exe, and is not inPlace
  const mcodePlan = buildUpdateCommandPlan({
    provider: 'minimax',
    owner: 'npm_prefix',
    executable: 'C:\\Program Files\\nodejs\\node.exe',
    updateExecutable: 'D:\\MiniMaxCLI\\mcode.cmd',
    packageName: '@minimax-ai/code',
    installDir: 'D:\\MiniMaxCLI',
    registry: 'https://registry.npmmirror.com/',
    exactVersion: '0.8.8',
    platform: 'win32',
  });
  assert.equal(mcodePlan?.executable, 'D:\\MiniMaxCLI\\mcode.cmd');
  assert.deepEqual(mcodePlan?.args, ['update']);
  assert.equal(mcodePlan?.inPlace, false);

  // Antigravity strips AGY_CLI_DISABLE_AUTO_UPDATE
  const agyPlan = buildUpdateCommandPlan({
    provider: 'antigravity',
    owner: 'native_self_updater',
    executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    updateExecutable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    packageName: null,
    installDir: 'D:\\AntigravityCLI\\bin',
    registry: null,
    exactVersion: null,
    platform: 'win32',
  });
  assert.deepEqual(agyPlan?.args, ['update']);
  assert.deepEqual(agyPlan?.stripEnvKeys, ['AGY_CLI_DISABLE_AUTO_UPDATE']);
});

test('AgentUpdates supports local + remote check/update, offline/uncertain recovery, no false broken on timeout, and anti-downgrade', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-upd-srv-'));
  const db = new DatabaseSync(':memory:');
  try {
    const fakeClaude = await makeFakeGlobalNpmClaude(tmpRoot);
    const nodes = fakeNodes(db);
    let nowMs = 1_700_000_000_000;
    let claudeVersion = '2.1.337';
    let claudeTimeout = false;
    let remoteOffline = false;
    let remoteClaudeVersion = '2.1.320';
    let remoteReturnUncertain = false;
    let npmViewCalls = 0;
    const drained: string[] = [];
    const invalidatedProfiles: string[] = [];

    const profiles: AgentProfileRecord[] = [
      fakeProfile({ id: 'p-claude-1', name: 'Claude Main', provider: 'claude', executable: fakeClaude.exe }),
      fakeProfile({ id: 'p-claude-2', name: 'Claude Alt', provider: 'claude', executable: fakeClaude.exe.toLowerCase() }),
      fakeProfile({
        id: 'p-remote-claude',
        name: 'Remote Claude',
        provider: 'claude',
        node_id: 'node-linux-1',
        executable: '/home/dev/.local/bin/claude',
      }),
    ];

    const remoteUpdater: RemoteAgentUpdater = {
      async checkNode(_nodeId, targets): Promise<RemoteCheckNodeResult> {
        if (remoteOffline) {
          return { ok: false, offline: true, error: 'Node offline', items: [] };
        }
        return {
          ok: true,
          platform: 'linux',
          items: targets.map((t) => ({
            installation_key: t.installation_key,
            resolved_path: '/home/dev/.local/bin/claude',
            classification: {
              owner: 'native_self_updater',
              capability: 'auto_update',
              check_mode: 'update_only',
              package_name: null,
              install_dir: '/home/dev/.local/bin',
              registry: null,
              dist_tag: null,
              display_path: '/home/dev/.local/bin/claude',
              update_executable: '/home/dev/.local/bin/claude',
            },
            available: true,
            current_version: remoteClaudeVersion,
            latest_version: null,
            update_available: null,
            dist_tag: null,
            probe_reason: null,
            check_error: null,
          })),
        };
      },
      async updateTarget(_nodeId, request, hooks): Promise<RemoteUpdateTargetResult> {
        hooks?.onLog?.('Running remote claude update...\n');
        if (remoteReturnUncertain) {
          return {
            status: 'uncertain',
            from_version: remoteClaudeVersion,
            to_version: null,
            target_version: request.exact_version,
            broken: false,
            blockers: [],
            message: 'SSH 连接中断，请重新连接后复测确认版本。',
          };
        }
        const from = remoteClaudeVersion;
        remoteClaudeVersion = '2.1.350';
        return {
          status: 'updated',
          from_version: from,
          to_version: remoteClaudeVersion,
          target_version: null,
          broken: false,
          blockers: [],
          message: `已从 ${from} 升级到 ${remoteClaudeVersion}`,
        };
      },
    };

    const updates = new AgentUpdates(db, nodes, {
      listProfiles: () => profiles,
      assertAppUpdateAvailable: () => {},
      listActiveBlockers: () => [],
      drainProvider: async (nodeId, provider) => {
        drained.push(`${nodeId}:${provider}`);
      },
      remoteUpdater,
      invalidateCachesAfterUpdate: async (list) => {
        for (const p of list) invalidatedProfiles.push(p.id);
      },
      now: () => nowMs,
      platform: 'win32',
      scanExternalProcesses: async () => [],
      probeVersion: async () => {
        if (claudeTimeout) {
          return { available: false, version: null, reason: 'EXECUTABLE_CHECK_TIMEOUT' };
        }
        return { available: true, version: claudeVersion, reason: null };
      },
      runCommand: async ({ args }) => {
        if (args[0] === 'view') {
          npmViewCalls++;
          return { exitCode: 0, stdout: '2.1.340\n', stderr: '' };
        }
        if (args[0] === 'install' && args.includes('@anthropic-ai/claude-code@2.1.340')) {
          claudeVersion = '2.1.340';
          return { exitCode: 0, stdout: 'added 1 package\n', stderr: '' };
        }
        return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
      },
    });

    // 1. Inventory merges duplicate local profiles, returns active_jobs, does not connect remote
    const inv0 = await updates.inventory();
    assert.equal(inv0.installations.length, 2);
    assert.ok(Array.isArray(inv0.active_jobs));
    const localClaude = inv0.installations.find((i) => i.node_id === 'local')!;
    const remoteClaude = inv0.installations.find((i) => i.node_id === 'node-linux-1')!;
    assert.equal(localClaude.profiles.length, 2);
    assert.equal(remoteClaude.check_status, 'unchecked');

    // 2. Full check checks both local and remote; 6h TTL caches success
    const checked1 = await updates.check({ force: false });
    assert.equal(npmViewCalls, 1);
    const localChecked = checked1.installations.find((i) => i.installation_key === localClaude.installation_key)!;
    const remoteChecked = checked1.installations.find((i) => i.installation_key === remoteClaude.installation_key)!;
    assert.equal(localChecked.current_version, '2.1.337');
    assert.equal(localChecked.latest_version, '2.1.340');
    assert.equal(localChecked.update_available, true);
    assert.equal(remoteChecked.capability, 'auto_update');
    assert.equal(remoteChecked.current_version, '2.1.320');
    assert.equal(remoteChecked.check_status, 'ok');

    nowMs += 30 * 60 * 1000;
    await updates.check({ force: false });
    assert.equal(npmViewCalls, 1);

    // 3. Timeout during check must NOT mark installation broken, and must keep previous current_version
    claudeTimeout = true;
    const timeoutRes = await updates.check({ installation_key: localClaude.installation_key, force: true });
    const afterTimeout = timeoutRes.installations.find((i) => i.installation_key === localClaude.installation_key)!;
    assert.equal(afterTimeout.health, 'ok');
    assert.equal(afterTimeout.check_status, 'error');
    assert.equal(afterTimeout.current_version, '2.1.337');
    claudeTimeout = false;

    // 4. Remote offline keeps previous version and marks check_status='offline'
    remoteOffline = true;
    const offlineRes = await updates.check({ node_id: 'node-linux-1', force: true });
    const afterOffline = offlineRes.installations.find((i) => i.installation_key === remoteClaude.installation_key)!;
    assert.equal(afterOffline.check_status, 'offline');
    assert.equal(afterOffline.current_version, '2.1.320');
    remoteOffline = false;

    // 5. Remote disconnect mid-update returns uncertain (never retries write); subsequent read-only check clears uncertain
    remoteReturnUncertain = true;
    const uncStart = await updates.start({ installation_keys: [remoteClaude.installation_key], skip_busy: false });
    const uncJob = await waitForJob(updates, uncStart.id);
    assert.equal(uncJob.state, 'uncertain');
    assert.equal(uncJob.items[0]?.status, 'uncertain');

    remoteReturnUncertain = false;
    remoteClaudeVersion = '2.1.350';
    const rechecked = await updates.check({ installation_key: remoteClaude.installation_key, force: true });
    const resolvedRemote = rechecked.installations.find((i) => i.installation_key === remoteClaude.installation_key)!;
    assert.equal(resolvedRemote.current_version, '2.1.350');
    assert.equal(resolvedRemote.last_update_result?.status, 'updated');

    // 6. Local update drains, updates to exact version, invalidates caches for both profiles
    const localStart = await updates.start({ installation_keys: [localClaude.installation_key], skip_busy: false });
    const localDone = await waitForJob(updates, localStart.id);
    assert.equal(localDone.state, 'completed');
    assert.equal(localDone.items[0]?.status, 'updated');
    assert.equal(localDone.items[0]?.to_version, '2.1.340');
    assert.ok(drained.includes('local:claude'));
    assert.ok(drained.includes('node-linux-1:claude'));
    assert.ok(invalidatedProfiles.includes('p-claude-1'));
    assert.ok(invalidatedProfiles.includes('p-claude-2'));

    // 7. Anti-downgrade: if current > registry latest, skip safely without downgrading
    claudeVersion = '2.2.0';
    const noDowngradeStart = await updates.start({ installation_keys: [localClaude.installation_key], skip_busy: false });
    const noDowngradeDone = await waitForJob(updates, noDowngradeStart.id);
    assert.equal(noDowngradeDone.items[0]?.status, 'up_to_date');
    assert.equal(claudeVersion, '2.2.0');

    await updates.close();
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('AgentUpdates enforces app update mutex, grok leader blocker without kill, and broken-install reinstall recovery', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-upd-blk-'));
  const db = new DatabaseSync(':memory:');
  try {
    const fakeClaude = await makeFakeGlobalNpmClaude(tmpRoot);
    const grokExe = path.join(tmpRoot, 'GrokCLI', 'bin', 'grok.exe');
    await fs.mkdir(path.dirname(grokExe), { recursive: true });
    await fs.writeFile(grokExe, 'stub');

    const nodes = fakeNodes(db);
    let appUpdating = false;
    let claudeWorking = true;
    let claudeVersion: string | null = '2.1.337';
    let grokKillCalled = false;

    const profiles: AgentProfileRecord[] = [
      fakeProfile({ id: 'p-claude', name: 'Claude', provider: 'claude', executable: fakeClaude.exe }),
      fakeProfile({ id: 'p-grok', name: 'Grok', provider: 'grok', executable: grokExe }),
    ];

    const updates = new AgentUpdates(db, nodes, {
      listProfiles: () => profiles,
      assertAppUpdateAvailable: () => {
        if (appUpdating) throw new Error('App update in progress');
      },
      listActiveBlockers: () => [],
      drainProvider: async () => {},
      invalidateCachesAfterUpdate: async () => {},
      platform: 'win32',
      scanExternalProcesses: async () => [],
      probeVersion: async (profile) => {
        if (profile.provider === 'claude') {
          return claudeWorking && claudeVersion
            ? { available: true, version: claudeVersion, reason: null }
            : { available: false, version: null, reason: 'EXECUTABLE_CHECK_FAILED' };
        }
        return { available: true, version: '2.0.15', reason: null };
      },
      runCommand: async ({ args }) => {
        if (args[0] === 'leader' && args[1] === 'list') {
          return { exitCode: 0, stdout: 'PID 4321 ~/.grok/leader.sock running\n', stderr: '' };
        }
        if (args[0] === 'leader' && args[1] === 'kill') {
          grokKillCalled = true;
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'view') {
          return { exitCode: 0, stdout: '2.1.340\n', stderr: '' };
        }
        if (args[0] === 'install' && args.includes('@anthropic-ai/claude-code@2.1.340')) {
          if (claudeWorking) {
            // Simulate broken Windows npm partial uninstall
            claudeWorking = false;
            claudeVersion = null;
            await fs.rm(fakeClaude.pkgDir, { recursive: true, force: true });
            return { exitCode: 1, stdout: '', stderr: 'EPERM' };
          }
          claudeWorking = true;
          claudeVersion = '2.1.340';
          await makeFakeGlobalNpmClaude(tmpRoot);
          return { exitCode: 0, stdout: 'reinstalled ok\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const inv = await updates.inventory();
    const claudeKey = inv.installations.find((i) => i.provider === 'claude')!.installation_key;
    const grokKey = inv.installations.find((i) => i.provider === 'grok')!.installation_key;

    // 1. App update mutex rejects start
    appUpdating = true;
    await assert.rejects(() => updates.start({ installation_keys: [claudeKey] }), /App update in progress/);
    appUpdating = false;

    // 2. Grok leader blocks without ever invoking `grok leader kill`
    const grokStart = await updates.start({ installation_keys: [grokKey], skip_busy: false });
    const grokJob = await waitForJob(updates, grokStart.id);
    assert.equal(grokJob.items[0]?.status, 'blocked');
    assert.equal(grokJob.items[0]?.blockers[0]?.code, 'GROK_LEADER_ACTIVE');
    assert.equal(grokKillCalled, false);

    // 3. Broken npm update marks broken & can_reinstall -> reinstall recovers using verified last_known_meta
    const breakStart = await updates.start({ installation_keys: [claudeKey], skip_busy: false });
    const breakJob = await waitForJob(updates, breakStart.id);
    assert.equal(breakJob.items[0]?.status, 'failed');
    assert.equal(breakJob.items[0]?.broken, true);

    const invBroken = await updates.inventory();
    const brokenClaude = invBroken.installations.find((i) => i.installation_key === claudeKey)!;
    assert.equal(brokenClaude.health, 'broken');
    assert.equal(brokenClaude.can_reinstall, true);

    const recoverStart = await updates.start({ installation_keys: [claudeKey], skip_busy: false, reinstall: true });
    const recoverJob = await waitForJob(updates, recoverStart.id);
    assert.equal(recoverJob.state, 'completed');
    assert.equal(recoverJob.items[0]?.status, 'updated');
    assert.equal(recoverJob.items[0]?.to_version, '2.1.340');
    assert.equal(recoverJob.items[0]?.broken, false);

    await updates.close();
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Claude native channel detection, release fetch, command plan, channel switch, and exact version install', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-chan-'));
  const db = new DatabaseSync(':memory:');
  try {
    const configDir = path.join(tmpRoot, 'claude-cfg');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'settings.json'),
      JSON.stringify({ theme: 'dark', autoUpdatesChannel: 'stable' }, null, 2) + '\n',
      'utf8',
    );
    assert.equal(await readClaudeUpdateChannel({ configDir }), 'stable');

    // Mocked fetchClaudeReleaseChannels merges GCS + npm next (and falls back cleanly)
    const merged = await fetchClaudeReleaseChannels({
      fetchImpl: (async (url: string | URL | Request) => {
        const s = String(url);
        if (s.endsWith('/latest')) return new Response('2.1.353\n', { status: 200 });
        if (s.endsWith('/stable')) return new Response('2.1.352\n', { status: 200 });
        return new Response(JSON.stringify({ stable: '2.1.352', latest: '2.1.353', next: '2.1.354' }), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(merged.error, null);
    assert.deepEqual(merged.channels, { stable: '2.1.352', latest: '2.1.353', next: '2.1.354' });

    const fallback = await fetchClaudeReleaseChannels({
      fetchImpl: (async (url: string | URL | Request) => {
        if (String(url).includes('storage.googleapis.com')) return new Response('err', { status: 503 });
        return new Response(JSON.stringify({ stable: '2.1.352', latest: '2.1.354', next: '2.1.354' }), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(fallback.error, null);
    assert.deepEqual(fallback.channels, { stable: '2.1.352', latest: '2.1.354', next: '2.1.354' });

    // Native Claude installation classification reads settings.json channel and uses claude_native_release
    const localBin = path.join(tmpRoot, '.local', 'bin');
    await fs.mkdir(localBin, { recursive: true });
    const claudeExe = path.join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await fs.writeFile(claudeExe, 'stub');

    const cls = await classifyLocalInstallation({
      provider: 'claude',
      executable: claudeExe,
      executableArgs: [],
      resolvedPath: claudeExe,
      configDir,
      homeDir: tmpRoot,
    });
    assert.equal(cls.owner, 'native_self_updater');
    assert.equal(cls.capability, 'auto_update');
    assert.equal(cls.check_mode, 'claude_native_release');
    assert.equal(cls.dist_tag, 'stable');

    // Command plans for exact version, explicit channel, and default update
    const exactPlan = buildUpdateCommandPlan({
      provider: 'claude',
      owner: 'native_self_updater',
      executable: claudeExe,
      updateExecutable: claudeExe,
      packageName: null,
      installDir: localBin,
      registry: null,
      exactVersion: '2.1.354',
    });
    assert.deepEqual(exactPlan?.args, ['install', '2.1.354']);
    assert.equal(exactPlan?.displayCommand, 'claude install 2.1.354');
    assert.deepEqual(exactPlan?.stripEnvKeys, ['DISABLE_AUTOUPDATER']);

    const channelPlan = buildUpdateCommandPlan({
      provider: 'claude',
      owner: 'native_self_updater',
      executable: claudeExe,
      updateExecutable: claudeExe,
      packageName: null,
      installDir: localBin,
      registry: null,
      targetChannel: 'latest',
      exactVersion: null,
    });
    assert.deepEqual(channelPlan?.args, ['install', 'latest']);

    // End-to-end AgentUpdates: check -> switch stable->latest -> install next -> install exact rollback
    let installedVersion = '2.1.352';
    const executedCommands: Array<{ args: string[]; pathIncludesBin: boolean }> = [];
    const updates = new AgentUpdates(db, fakeNodes(db), {
      listProfiles: () => [
        fakeProfile({
          id: 'p-claude-native',
          name: 'Claude Native',
          provider: 'claude',
          executable: claudeExe,
          native_config: { kind: 'claude', config_dir: configDir },
        }),
      ],
      assertAppUpdateAvailable: () => {},
      listActiveBlockers: () => [],
      invalidateCachesAfterUpdate: async () => {},
      scanExternalProcesses: async () => [],
      fetchClaudeReleaseChannels: async () => ({
        channels: { stable: '2.1.352', latest: '2.1.353', next: '2.1.354' },
        error: null,
      }),
      probeVersion: async () => ({ available: true, version: installedVersion, reason: null }),
      runCommand: async (opts) => {
        const pathVal = Object.entries(opts.env ?? {}).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
        executedCommands.push({
          args: opts.args,
          pathIncludesBin: pathVal.toLowerCase().includes(localBin.toLowerCase()),
        });
        const target = opts.args[opts.args.length - 1];
        if (target && extractSemver(target)) installedVersion = target;
        return { exitCode: 0, stdout: `Installed ${installedVersion}\n`, stderr: '' };
      },
    });

    await updates.check({ force: true });
    const inv1 = await updates.inventory();
    const claudeItem = inv1.installations[0]!;
    assert.equal(claudeItem.check_mode, 'claude_native_release');
    assert.equal(claudeItem.dist_tag, 'stable');
    assert.equal(claudeItem.latest_version, '2.1.352');
    assert.equal(claudeItem.update_available, false);
    assert.deepEqual(claudeItem.channel_versions, { stable: '2.1.352', latest: '2.1.353', next: '2.1.354' });

    // Switch channel stable -> latest
    const switchStart = await updates.start({
      installation_keys: [claudeItem.installation_key],
      skip_busy: false,
      target_channel: 'latest',
    });
    const switchJob = await waitForJob(updates, switchStart.id);
    assert.equal(switchJob.state, 'completed');
    assert.equal(switchJob.items[0]?.status, 'updated');
    assert.equal(switchJob.items[0]?.to_version, '2.1.353');
    assert.deepEqual(executedCommands[0]?.args, ['install', '2.1.353']);
    assert.equal(executedCommands[0]?.pathIncludesBin, true);
    // settings.json updated to latest while preserving theme
    const settingsAfterSwitch = JSON.parse(await fs.readFile(path.join(configDir, 'settings.json'), 'utf8'));
    assert.equal(settingsAfterSwitch.autoUpdatesChannel, 'latest');
    assert.equal(settingsAfterSwitch.theme, 'dark');

    // Install next preview (does NOT change autoUpdatesChannel from latest)
    const nextStart = await updates.start({
      installation_keys: [claudeItem.installation_key],
      skip_busy: false,
      target_channel: 'next',
    });
    const nextJob = await waitForJob(updates, nextStart.id);
    assert.equal(nextJob.state, 'completed');
    assert.equal(nextJob.items[0]?.status, 'updated');
    assert.equal(nextJob.items[0]?.to_version, '2.1.354');
    assert.deepEqual(executedCommands[1]?.args, ['install', '2.1.354']);
    assert.equal(await readClaudeUpdateChannel({ configDir }), 'latest');

    // Explicit version install allows switching back to 2.1.352
    const pinStart = await updates.start({
      installation_keys: [claudeItem.installation_key],
      skip_busy: false,
      target_version: '2.1.352',
    });
    const pinJob = await waitForJob(updates, pinStart.id);
    assert.equal(pinJob.state, 'completed');
    assert.equal(pinJob.items[0]?.status, 'updated');
    assert.equal(pinJob.items[0]?.to_version, '2.1.352');

    // writeClaudeUpdateChannel preserves existing keys
    await writeClaudeUpdateChannel('stable', { configDir });
    assert.equal(await readClaudeUpdateChannel({ configDir }), 'stable');

    // Rejects invalid semver target_version
    await assert.rejects(
      () => updates.start({ installation_keys: [claudeItem.installation_key], target_version: 'not-a-ver' }),
      /版本号格式无效/,
    );

    await updates.close();
  } finally {
    db.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
