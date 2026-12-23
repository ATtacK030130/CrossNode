import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { LocalControl } from '../packages/p0-host/src/control.ts';
import { commandEnvironment, isSafeCommandEnvKey } from '../packages/p0-host/src/commands.ts';
import {
  buildWindowsSupervisorEnv,
  DEFAULT_WINDOWS_JOB_MAX_PROCESSES,
  windowsExecution,
} from '../packages/p0-host/src/windows-executor.ts';
import {
  buildLinuxBwrapArgs,
  buildMacosSeatbeltProfile,
  buildSandboxErrorHint,
  detectLinuxGpuDevicePaths,
  ensureLinuxSandboxTempDir,
  preparePosixSandbox,
  resolveLinkedWorktreeGitWritableRoots,
  sandboxModeForGrant,
  type SandboxCapabilities,
  type SandboxReceipt,
} from '../packages/p0-host/src/sandbox.ts';

const win = { skip: process.platform !== 'win32', timeout: 30000 };

// Item 2: Windows ask/auto default to host_contained; Linux/macOS stay workspace_sandbox;
// project explicit sandbox_mode takes highest priority; workspaceJailed still enters sandbox.
test('Item 2: sandboxModeForGrant defaults by platform while preserving explicit config and workspaceJailed', () => {
  // Normal/allow path: Windows ask/auto default to host_contained
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('full_access', undefined, false, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant(undefined, undefined, false, 'win32'), 'host_contained');

  // Guard path: Linux and macOS ask/auto still default to workspace_sandbox
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'linux'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'linux'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('ask', undefined, false, 'darwin'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('auto', undefined, false, 'darwin'), 'workspace_sandbox');

  // Guard path: workspaceJailed still enters workspace_sandbox on ALL platforms including Windows
  assert.equal(sandboxModeForGrant('ask', undefined, true, 'win32'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('auto', undefined, true, 'win32'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('full_access', undefined, true, 'win32'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('full_access', undefined, true, 'linux'), 'workspace_sandbox');

  // Explicit project config always wins over both platform default and workspaceJailed
  assert.equal(sandboxModeForGrant('ask', 'workspace_sandbox', false, 'win32'), 'workspace_sandbox');
  assert.equal(sandboxModeForGrant('auto', 'strict_offline', false, 'win32'), 'strict_offline');
  assert.equal(sandboxModeForGrant('ask', 'host_contained', false, 'linux'), 'host_contained');
  assert.equal(sandboxModeForGrant('full_access', 'host_contained', true, 'win32'), 'host_contained');
  assert.equal(sandboxModeForGrant('full_access', 'strict_offline', false, 'darwin'), 'strict_offline');
});

test(
  'Item 2 (Windows host): auto defaults to host_contained while workspace_jailed stays in workspace_sandbox',
  win,
  async (t) => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-item2-win-'));
    const fixture = await createFixture(path.join(base, 'fixture'));
    fixture.config.grants[0].permission_mode = 'auto';
    const host = await Host.open(fixture.config);
    t.after(async () => {
      await host.close();
      await fs.rm(base, { recursive: true, force: true });
    });

    const invoke = async (tool: string, args: Record<string, unknown>) =>
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      };

    const infoAuto = (await invoke('workspace_info', {})).data;
    assert.equal(infoAuto.sandbox.mode, 'host_contained');
    assert.equal(infoAuto.native_sandbox, false);

    // Flip the live grant (Host.open parses its own copy) to workspace_jailed: must enter workspace_sandbox
    host.config.grants[0].workspace_jailed = true;
    const infoJailed = (await invoke('workspace_info', {})).data;
    assert.equal(infoJailed.sandbox.mode, 'workspace_sandbox');
    assert.equal(infoJailed.native_sandbox, true);
  },
);

// Item 3: Linked worktree Git commit directories resolution (unit tests - cross-platform)
test('Item 3: resolveLinkedWorktreeGitWritableRoots allows only commit subdirs and fails closed on invalid/tampered metadata', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-item3-unit-'));
  t.after(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  const repo = path.join(base, 'repo');
  const commonDir = path.join(repo, '.git');
  const wtAdminA = path.join(commonDir, 'worktrees', 'wt-a');
  const wtAdminB = path.join(commonDir, 'worktrees', 'wt-b');
  const objectsDir = path.join(commonDir, 'objects');
  const refsDir = path.join(commonDir, 'refs');
  const logsDir = path.join(commonDir, 'logs');
  const hooksDir = path.join(commonDir, 'hooks');
  const wtA = path.join(base, 'wt-a');

  await fs.mkdir(wtAdminA, { recursive: true });
  await fs.mkdir(wtAdminB, { recursive: true });
  await fs.mkdir(objectsDir, { recursive: true });
  await fs.mkdir(refsDir, { recursive: true });
  await fs.mkdir(logsDir, { recursive: true });
  await fs.mkdir(hooksDir, { recursive: true });
  await fs.mkdir(wtA, { recursive: true });
  await fs.writeFile(path.join(commonDir, 'config'), '[core]\n\trepositoryformatversion = 0\n');
  await fs.writeFile(path.join(hooksDir, 'pre-commit'), '#!/bin/sh\n');
  await fs.writeFile(path.join(wtA, '.git'), `gitdir: ${wtAdminA}\n`);
  await fs.writeFile(path.join(wtAdminA, 'commondir'), '../..\n');
  await fs.writeFile(path.join(wtAdminA, 'gitdir'), `${path.join(wtA, '.git')}\n`);

  const real = async (p: string) => fs.realpath(p);
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

  // Valid linked worktree: returns ONLY worktrees/wt-a, objects, refs, logs
  const allowed = resolveLinkedWorktreeGitWritableRoots(wtA);
  const expected = await Promise.all([real(wtAdminA), real(objectsDir), real(refsDir), real(logsDir)]);
  assert.deepEqual(allowed.map(norm).sort(), expected.map(norm).sort());

  // Security invariants: commonDir itself, config, hooks, and sibling worktree MUST NOT be included
  const forbidden = await Promise.all([
    real(commonDir),
    real(path.join(commonDir, 'config')),
    real(hooksDir),
    real(wtAdminB),
  ]);
  for (const denied of forbidden) {
    assert.equal(allowed.map(norm).includes(norm(denied)), false, `must not expose ${denied}`);
  }

  // Primary repo (.git is a directory, not pointer file) -> returns []
  assert.deepEqual(resolveLinkedWorktreeGitWritableRoots(repo), []);

  // Missing logs dir is allowed (returns the 3 existing commit dirs)
  await fs.rm(logsDir, { recursive: true, force: true });
  const withoutLogs = resolveLinkedWorktreeGitWritableRoots(wtA);
  const expectedNoLogs = await Promise.all([real(wtAdminA), real(objectsDir), real(refsDir)]);
  assert.deepEqual(withoutLogs.map(norm).sort(), expectedNoLogs.map(norm).sort());

  // Mismatched expected fs IDs -> fail closed []
  assert.deepEqual(
    resolveLinkedWorktreeGitWritableRoots(wtA, { expectedCommonDirFsId: '0:0' }),
    [],
  );
  assert.deepEqual(
    resolveLinkedWorktreeGitWritableRoots(wtA, { expectedGitDirFsId: '0:0' }),
    [],
  );

  // Broken bidirectional back-pointer -> fail closed []
  const wtBadBack = path.join(base, 'wt-bad-back');
  const wtBadAdmin = path.join(commonDir, 'worktrees', 'wt-bad-back');
  await fs.mkdir(wtBadBack, { recursive: true });
  await fs.mkdir(wtBadAdmin, { recursive: true });
  await fs.writeFile(path.join(wtBadBack, '.git'), `gitdir: ${wtBadAdmin}\n`);
  await fs.writeFile(path.join(wtBadAdmin, 'commondir'), '../..\n');
  await fs.writeFile(path.join(wtBadAdmin, 'gitdir'), `${path.join(wtA, '.git')}\n`);
  assert.deepEqual(resolveLinkedWorktreeGitWritableRoots(wtBadBack), []);

  // Forged .git pointing directly to commonDir (not under worktrees/<name>) -> fail closed []
  const wtForged = path.join(base, 'wt-forged');
  await fs.mkdir(wtForged, { recursive: true });
  await fs.writeFile(path.join(wtForged, '.git'), `gitdir: ${commonDir}\n`);
  assert.deepEqual(resolveLinkedWorktreeGitWritableRoots(wtForged), []);

  // Malformed .git -> fail closed []
  const wtMalformed = path.join(base, 'wt-malformed');
  await fs.mkdir(wtMalformed, { recursive: true });
  await fs.writeFile(path.join(wtMalformed, '.git'), 'not-a-gitdir-pointer\n');
  assert.deepEqual(resolveLinkedWorktreeGitWritableRoots(wtMalformed), []);
});

test(
  'Item 3 (Windows host): linked worktree can git add/commit inside workspace_sandbox and strict_offline while .git/config and .git/hooks remain blocked',
  win,
  async (t) => {
    const gitCheck = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
    if (gitCheck.status !== 0) return t.skip('git not available on PATH');

    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-item3-win-'));
    const fixture = await createFixture(path.join(base, 'fixture'));
    const wtRoot = path.join(base, 'linked-wt');
    const outsideDir = path.join(base, 'outside');
    await fs.mkdir(outsideDir, { recursive: true });

    const runGit = (cwd: string, args: string[]) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    };
    runGit(fixture.root, ['init']);
    runGit(fixture.root, ['config', 'user.name', 'Sandbox Test']);
    runGit(fixture.root, ['config', 'user.email', 'sandbox@example.test']);
    await fs.writeFile(path.join(fixture.root, 'README.md'), 'init\n');
    runGit(fixture.root, ['add', 'README.md']);
    runGit(fixture.root, ['commit', '-m', 'init']);
    runGit(fixture.root, ['worktree', 'add', '-b', 'wt-test-branch', wtRoot]);

    const commonDir = await fs.realpath(path.join(fixture.root, '.git'));
    const hookFile = path.join(commonDir, 'hooks', 'pre-commit-test');
    const configFile = path.join(commonDir, 'config');
    const originalConfig = await fs.readFile(configFile, 'utf8');

    fixture.config.grants[0].permission_mode = 'auto';
    fixture.config.grants[0].workspace_jailed = true;
    const host = await Host.open(fixture.config);
    t.after(async () => {
      await host.close();
      await fs.rm(base, { recursive: true, force: true });
    });

    const wtRecord = await host.checkouts.registerWorktree({
      checkout_id: 'wt-sandbox-1',
      kind: 'managed_worktree',
      worktree_root: wtRoot,
    });
    host.config.grants[0].checkout = {
      id: wtRecord.checkout_id,
      generation: wtRecord.generation,
      root_identity: wtRecord.root_fs_id,
    };

    const invoke = async (tool: string, args: Record<string, unknown>) =>
      (await host.invoke(fixture.token, { protocol_version: '0.1', tool, arguments: args })) as {
        data: any;
      };

    // 1. workspace_sandbox: git add + git commit succeed in linked worktree
    await fs.writeFile(path.join(wtRoot, 'staged.txt'), 'from-sandbox-worktree\n');
    const gitAdd = (
      await invoke('commands_exec', {
        executable: 'git',
        args: ['add', 'staged.txt'],
        idempotency_key: 'item3-git-add-1',
        wait_ms: 15000,
      })
    ).data;
    assert.equal(gitAdd.status, 'succeeded', `git add stderr: ${gitAdd.result?.stderr}`);
    assert.equal(gitAdd.result.native_sandbox, true);
    assert.equal(gitAdd.result.sandbox_mode, 'workspace_sandbox');

    const gitCommit = (
      await invoke('commands_exec', {
        executable: 'git',
        args: ['commit', '-m', 'sandbox worktree commit'],
        idempotency_key: 'item3-git-commit-1',
        wait_ms: 15000,
      })
    ).data;
    assert.equal(gitCommit.status, 'succeeded', `git commit stderr: ${gitCommit.result?.stderr}`);

    // 2. workspace_sandbox: writing .git/config, .git/hooks, and outside dir MUST still be blocked
    for (const [label, target] of [
      ['git-config', configFile],
      ['git-hook', hookFile],
      ['outside', path.join(outsideDir, 'escape.txt')],
    ] as const) {
      const deny = (
        await invoke('commands_exec', {
          executable: process.execPath,
          args: ['-e', `require('node:fs').appendFileSync(${JSON.stringify(target)}, '\\n# tampered');`],
          idempotency_key: `item3-deny-${label}`,
          wait_ms: 15000,
        })
      ).data;
      assert.equal(deny.status, 'failed', `${label} write must be blocked in workspace_sandbox`);
    }
    assert.equal(await fs.readFile(configFile, 'utf8'), originalConfig);
    await assert.rejects(fs.stat(hookFile), { code: 'ENOENT' });

    // 3. strict_offline: also grants the 4 linked-worktree commit dirs while keeping config/hooks blocked
    host.config.sandbox_mode = 'strict_offline';
    const expectedWtRoots = resolveLinkedWorktreeGitWritableRoots(wtRoot);
    assert.ok(expectedWtRoots.length >= 3);
    const offlineCheck = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(path.join(expectedWtRoots[0], 'sandbox-probe.tmp'))}, 'ok');`],
        idempotency_key: 'item3-offline-wt-ok',
        wait_ms: 15000,
      })
    ).data;
    assert.equal(offlineCheck.status, 'succeeded', `offline wt write stderr: ${offlineCheck.result?.stderr}`);
    assert.equal(offlineCheck.result.sandbox_mode, 'strict_offline');
    for (const root of expectedWtRoots) {
      assert.ok(
        offlineCheck.result.sandbox_writable_roots
          .map((p: string) => p.toLowerCase())
          .includes(root.toLowerCase()),
        `strict_offline writable_roots must include ${root}`,
      );
    }

    const offlineHookDeny = (
      await invoke('commands_exec', {
        executable: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(hookFile)}, 'pwn');`],
        idempotency_key: 'item3-offline-hook-deny',
        wait_ms: 15000,
      })
    ).data;
    assert.equal(offlineHookDeny.status, 'failed');
    await assert.rejects(fs.stat(hookFile), { code: 'ENOENT' });
  },
);

// Item 4: commandEnvironment expanded allowlist + strict blocklist
test('Item 4: commandEnvironment forwards common toolchain/proxy/locale vars while blocking injection and secret vars', () => {
  const allowedInput: Record<string, string> = {
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    ALL_PROXY: 'socks5://127.0.0.1:7891',
    NO_PROXY: 'localhost,127.0.0.1',
    http_proxy: 'http://127.0.0.1:7890',
    JAVA_HOME: '/usr/lib/jvm/java-21',
    GOPATH: '/home/dev/go',
    GOROOT: '/usr/local/go',
    GOPROXY: 'https://proxy.golang.org,direct',
    GOPRIVATE: 'corp.example.com/*',
    CUDA_PATH: 'C:\\Program Files\\NVIDIA GPU Computing Toolkit\\CUDA\\v12.4',
    CUDA_PATH_V12_4: 'C:\\Program Files\\NVIDIA GPU Computing Toolkit\\CUDA\\v12.4',
    CUDA_VISIBLE_DEVICES: '0,1',
    CONDA_PREFIX: '/opt/conda/envs/ml',
    VIRTUAL_ENV: '/home/dev/.venv',
    CARGO_HOME: '/home/dev/.cargo',
    RUSTUP_HOME: '/home/dev/.rustup',
    ANDROID_HOME: '/home/dev/Android/Sdk',
    DOTNET_ROOT: '/usr/share/dotnet',
    PNPM_HOME: '/home/dev/.local/share/pnpm',
    NVM_DIR: '/home/dev/.nvm',
    NVM_BIN: '/home/dev/.nvm/versions/node/v22/bin',
    SSL_CERT_FILE: '/etc/ssl/certs/ca-certificates.crt',
    SSL_CERT_DIR: '/etc/ssl/certs',
    NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem',
    XDG_CONFIG_HOME: '/home/dev/.config',
    XDG_CACHE_HOME: '/home/dev/.cache',
    XDG_DATA_HOME: '/home/dev/.local/share',
    USER: 'dev',
    USERNAME: 'dev',
    LOGNAME: 'dev',
    SHELL: '/bin/zsh',
    TERM: 'xterm-256color',
    LC_ALL: 'en_US.UTF-8',
    LC_CTYPE: 'zh_CN.UTF-8',
    TZ: 'Asia/Shanghai',
  };
  const blockedInput: Record<string, string> = {
    NODE_OPTIONS: '--require /tmp/evil.js',
    LD_PRELOAD: '/tmp/evil.so',
    LD_LIBRARY_PATH: '/tmp/evil-lib',
    DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    GIT_DIR: '/tmp/fake.git',
    GIT_SSH_COMMAND: 'evil-ssh',
    GIT_ASKPASS: '/tmp/steal.sh',
    CROSSNODE_TEST_SECRET: 'secret',
    CROSSNODE_JOB_MAX_PROCESSES: '2048',
    CROSSNODE_JOB_MEMORY_LIMIT_MB: '4096',
    OPENAI_API_KEY: 'sk-test',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    GITHUB_TOKEN: 'ghp_test',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    DB_PASSWORD: 'pw',
    XDG_SESSION_TOKEN: 'must-block',
    NVM_AUTH_KEY: 'must-block',
    XDG_SECRET_DIR: 'must-block',
    CUDA_PATH_V12_SECRET: 'must-block',
    NPM_CONFIG__AUTHTOKEN: 'must-block',
  };

  const result = commandEnvironment({ ...allowedInput, ...blockedInput });
  for (const [k, v] of Object.entries(allowedInput)) {
    assert.equal(result[k], v, `expected safe var ${k} to be forwarded`);
  }
  for (const k of Object.keys(blockedInput)) {
    assert.equal(Object.hasOwn(result, k), false, `expected sensitive/blocked var ${k} to be excluded`);
    assert.equal(isSafeCommandEnvKey(k), false, `isSafeCommandEnvKey(${k}) must be false`);
  }
});

// Item 5: buildSandboxErrorHint actionable guidance (real UI entry + states command ran)
test('Item 5: buildSandboxErrorHint directs users to real project setting and states command ran', () => {
  const receipt: SandboxReceipt = {
    sandbox_mode: 'workspace_sandbox',
    sandbox_backend: 'linux-bwrap',
    native_sandbox: true,
    sandbox_writable_roots: ['/srv/project'],
    sandbox_degraded_reason: null,
  };
  const hint = buildSandboxErrorHint(receipt, 1, 'EACCES: permission denied, open /etc/hosts');
  assert.ok(hint);
  assert.match(hint, /Command ran/i);
  assert.ok(hint.includes('项目设置 → 命令执行沙箱 → host_contained'));
  assert.equal(hint.includes('explicit writable path'), false);
  assert.equal(hint.includes('sandbox_writable_paths'), false);

  const offlineHint = buildSandboxErrorHint(
    { ...receipt, sandbox_mode: 'strict_offline' },
    1,
    'Read-only file system',
  );
  assert.ok(offlineHint);
  assert.ok(offlineHint.includes('strict_offline'));
  assert.ok(offlineHint.includes('项目设置 → 命令执行沙箱 → host_contained'));

  // Non-sandbox or exit code 0 or non-permission errors still return null
  assert.equal(buildSandboxErrorHint({ ...receipt, native_sandbox: false }, 1, 'EACCES'), null);
  assert.equal(buildSandboxErrorHint(receipt, 0, 'EACCES'), null);
  assert.equal(buildSandboxErrorHint(receipt, 1, 'ENOENT: no such file'), null);
});

// Item 11: Windows Job Object max processes default 1024 + Host env forwarding + caller priority
test('Item 11: buildWindowsSupervisorEnv defaults max processes to 1024, forwards Host limits, and prioritizes caller env', () => {
  assert.equal(DEFAULT_WINDOWS_JOB_MAX_PROCESSES, '1024');

  // Default: 1024 processes, no memory limit
  const callerBase = { PATH: 'C:\\Windows\\System32' };
  const defEnv = buildWindowsSupervisorEnv(callerBase, {});
  assert.equal(defEnv.CROSSNODE_JOB_MAX_PROCESSES, '1024');
  assert.equal(Object.hasOwn(defEnv, 'CROSSNODE_JOB_MEMORY_LIMIT_MB'), false);
  assert.equal(Object.hasOwn(callerBase, 'CROSSNODE_JOB_MAX_PROCESSES'), false, 'must not mutate callerEnv');

  // Host env overrides default when caller didn't set it
  const fromHost = buildWindowsSupervisorEnv(callerBase, {
    CROSSNODE_JOB_MAX_PROCESSES: '2048',
    CROSSNODE_JOB_MEMORY_LIMIT_MB: '4096',
  });
  assert.equal(fromHost.CROSSNODE_JOB_MAX_PROCESSES, '2048');
  assert.equal(fromHost.CROSSNODE_JOB_MEMORY_LIMIT_MB, '4096');

  // Caller explicit env takes precedence over Host env and default (tests/phase0-optimizations.test.ts)
  const fromCaller = buildWindowsSupervisorEnv(
    { ...callerBase, CROSSNODE_JOB_MAX_PROCESSES: '1', CROSSNODE_JOB_MEMORY_LIMIT_MB: '512' },
    { CROSSNODE_JOB_MAX_PROCESSES: '2048', CROSSNODE_JOB_MEMORY_LIMIT_MB: '4096' },
  );
  assert.equal(fromCaller.CROSSNODE_JOB_MAX_PROCESSES, '1');
  assert.equal(fromCaller.CROSSNODE_JOB_MEMORY_LIMIT_MB, '512');

  // Invalid Host values fall back safely to 1024
  assert.equal(
    buildWindowsSupervisorEnv(callerBase, { CROSSNODE_JOB_MAX_PROCESSES: '0' }).CROSSNODE_JOB_MAX_PROCESSES,
    '1024',
  );
  assert.equal(
    buildWindowsSupervisorEnv(callerBase, { CROSSNODE_JOB_MAX_PROCESSES: 'abc' }).CROSSNODE_JOB_MAX_PROCESSES,
    '1024',
  );

  // commandEnvironment() itself MUST still exclude CROSSNODE_JOB_* (only supervisor bridge forwards them)
  const sanitized = commandEnvironment({
    PATH: 'C:\\Windows\\System32',
    CROSSNODE_JOB_MAX_PROCESSES: '2048',
    CROSSNODE_JOB_MEMORY_LIMIT_MB: '4096',
  });
  assert.equal(Object.hasOwn(sanitized, 'CROSSNODE_JOB_MAX_PROCESSES'), false);
  assert.equal(Object.hasOwn(sanitized, 'CROSSNODE_JOB_MEMORY_LIMIT_MB'), false);
});

test(
  'Item 11 (Windows live): supervisor receives default 1024 limit and respects explicit caller override',
  win,
  async () => {
    let stdout = '';
    const run = windowsExecution(
      process.execPath,
      ['-e', 'console.log(process.env.CROSSNODE_JOB_MAX_PROCESSES || "")'],
      process.cwd(),
      commandEnvironment(),
      (stream, data) => {
        if (stream === 'stdout') stdout += data.toString('utf8');
      },
    );
    await new Promise((resolve) => run.child.once('close', resolve));
    assert.equal(run.error, null);
    assert.equal(run.exitCode, 0);
    assert.equal(stdout.trim(), process.env.CROSSNODE_JOB_MAX_PROCESSES || '1024');
  },
);

// Item 12: Linux bwrap persistent user-private 0700 /tmp bind + symlink/UID verification
test('Item 12: ensureLinuxSandboxTempDir uses persistent private cache dir and rejects symlinks & wrong UIDs', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-item12-'));
  t.after(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  const fakeHome = path.join(base, 'home');
  await fs.mkdir(fakeHome, { recursive: true });
  const wsA = path.join(base, 'ws-a');
  const wsB = path.join(base, 'ws-b');

  // Persistent across calls for the same workspace, isolated across distinct workspaces
  const dirA1 = ensureLinuxSandboxTempDir(wsA, { homeDir: fakeHome });
  const dirA2 = ensureLinuxSandboxTempDir(wsA, { homeDir: fakeHome });
  const dirB = ensureLinuxSandboxTempDir(wsB, { homeDir: fakeHome });
  assert.equal(dirA1, dirA2);
  assert.notEqual(dirA1, dirB);
  assert.ok(dirA1.startsWith(path.join(fakeHome, '.cache', 'crossnode', 'sandbox')));
  assert.ok(dirA1.endsWith(path.sep + 'tmp'));
  if (process.platform !== 'win32') {
    assert.equal((await fs.lstat(dirA1)).mode & 0o777, 0o700);
  }

  // Must ignore XDG_CACHE_HOME pointing to shared /tmp
  const dirIgnoreTmpXdg = ensureLinuxSandboxTempDir(wsA, {
    homeDir: fakeHome,
    xdgCacheHome: '/tmp/shared-cache',
  });
  assert.equal(dirIgnoreTmpXdg, dirA1);

  // Security: rejects wrong UID ownership
  assert.throws(
    () =>
      ensureLinuxSandboxTempDir(wsA, {
        homeDir: fakeHome,
        expectedUid: 999999,
        lstat: ((p: any) => {
          const st = lstatSync(p);
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: 1000 });
        }) as typeof lstatSync,
      }),
    /owned by uid/,
  );

  // Security: rejects non-directory (regular file) in place of tmp
  const wsFile = path.join(base, 'ws-file');
  const fileTmpPath = ensureLinuxSandboxTempDir(wsFile, { homeDir: fakeHome });
  await fs.rm(fileTmpPath, { recursive: true, force: true });
  await fs.writeFile(fileTmpPath, 'not-a-dir');
  assert.throws(
    () => ensureLinuxSandboxTempDir(wsFile, { homeDir: fakeHome }),
    /not a directory/,
  );

  // Security: rejects symlink (simulated via lstat for portability + real symlink when OS permits)
  assert.throws(
    () =>
      ensureLinuxSandboxTempDir(wsA, {
        homeDir: fakeHome,
        lstat: ((p: any) => {
          const st = lstatSync(p);
          if (String(p) === dirA1) {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
              isSymbolicLink: () => true,
            });
          }
          return st;
        }) as typeof lstatSync,
      }),
    /symlink/i,
  );

  // preparePosixSandbox on Linux binds persistent dir to /tmp and sets TMPDIR=/tmp
  const linuxCaps: SandboxCapabilities = {
    platform: 'linux',
    workspace_sandbox_available: true,
    strict_offline_available: true,
    default_backend: 'linux-bwrap',
    degraded_reason: null,
    bwrap_path: '/usr/bin/bwrap',
    seatbelt_path: null,
  };
  const prepared = preparePosixSandbox(
    { mode: 'workspace_sandbox', workspaceRoot: wsA, stateDir: path.join(base, 'state') },
    '/usr/bin/node',
    ['-v'],
    wsA,
    {},
    linuxCaps,
    { linuxTempDirOptions: { homeDir: fakeHome }, devEntries: [] },
  );
  const bindIdx = prepared.args.indexOf(dirA1);
  assert.ok(bindIdx > 0, 'bwrap args must bind persistent temp dir');
  assert.deepEqual(prepared.args.slice(bindIdx - 1, bindIdx + 2), ['--bind', dirA1, '/tmp']);
  assert.equal(prepared.env.TMPDIR, '/tmp');
  assert.equal(prepared.env.TEMP, '/tmp');
  assert.equal(prepared.env.TMP, '/tmp');

  // If private temp dir fails verification (e.g. symlink tampering), preparePosixSandbox falls back safely to --tmpfs /tmp
  const fallback = preparePosixSandbox(
    { mode: 'workspace_sandbox', workspaceRoot: wsFile, stateDir: path.join(base, 'state') },
    '/usr/bin/node',
    ['-v'],
    wsFile,
    {},
    linuxCaps,
    { linuxTempDirOptions: { homeDir: fakeHome }, devEntries: [] },
  );
  const tmpfsIdx = fallback.args.indexOf('--tmpfs');
  assert.ok(tmpfsIdx >= 0);
  assert.deepEqual(fallback.args.slice(tmpfsIdx, tmpfsIdx + 2), ['--tmpfs', '/tmp']);
  assert.equal(fallback.args.includes(fileTmpPath), false);
});

// Item 13: Linux bwrap GPU passthrough (--dev-bind-try) + secret dir masking redline
test('Item 13: Linux bwrap binds existing GPU devices with --dev-bind-try while preserving credential masking', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-item13-'));
  t.after(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  const fakeHome = path.join(base, 'home');
  const sshDir = path.join(fakeHome, '.ssh');
  const awsDir = path.join(fakeHome, '.aws');
  const stateDir = path.join(base, 'state');
  await fs.mkdir(sshDir, { recursive: true });
  await fs.mkdir(awsDir, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const detected = detectLinuxGpuDevicePaths([
    'null',
    'zero',
    'nvidia0',
    'nvidiactl',
    'nvidia-uvm',
    'dri',
    'kfd',
    'sda',
    'mem',
  ]);
  assert.deepEqual(detected, ['/dev/dri', '/dev/kfd', '/dev/nvidia-uvm', '/dev/nvidia0', '/dev/nvidiactl']);

  const args = buildLinuxBwrapArgs(
    'workspace_sandbox',
    ['/srv/project', '/home/dev/.cache/crossnode/sandbox/abc/tmp'],
    '/home/dev/.cache/crossnode/sandbox/abc/tmp',
    stateDir,
    '/srv/project',
    '/usr/bin/python3',
    ['train.py'],
    fakeHome,
    ['null', 'nvidia0', 'nvidiactl', 'dri', 'kfd', 'sda', 'mem'],
  );

  // GPU devices appear AFTER --dev /dev via --dev-bind-try
  const devIdx = args.indexOf('--dev');
  assert.ok(devIdx >= 0);
  for (const devPath of ['/dev/dri', '/dev/kfd', '/dev/nvidia0', '/dev/nvidiactl']) {
    const idx = args.indexOf(devPath);
    assert.ok(idx > devIdx, `${devPath} must be mounted after --dev /dev`);
    assert.deepEqual(args.slice(idx - 1, idx + 2), ['--dev-bind-try', devPath, devPath]);
  }
  // Non-GPU devices and unexpanded globs MUST NOT be bound
  assert.equal(args.includes('/dev/sda'), false);
  assert.equal(args.includes('/dev/mem'), false);
  assert.equal(args.includes('/dev/nvidia*'), false);

  // Redline: credential directories (.ssh, .aws) and stateDir remain masked with --tmpfs (on POSIX paths)
  if (process.platform !== 'win32') {
    for (const masked of [sshDir, awsDir, stateDir]) {
      const idx = args.indexOf(masked);
      assert.ok(idx > 0 && args[idx - 1] === '--tmpfs', `${masked} must stay masked with --tmpfs`);
    }
  }
});

// Item 14: macOS Seatbelt allows signaling same-sandbox child processes without opening arbitrary targets
test('Item 14: macOS Seatbelt permits same-sandbox signals while denying default and shielding secrets', () => {
  for (const mode of ['workspace_sandbox', 'strict_offline'] as const) {
    const profile = buildMacosSeatbeltProfile(
      mode,
      ['/Users/dev/project', '/tmp/sbx'],
      '/Users/dev/state',
      '/Users/dev',
    );
    assert.match(profile, /\(deny default\)/);
    assert.match(profile, /\(allow signal \(target same-sandbox\)\)/);
    assert.doesNotMatch(profile, /\(allow signal \(target self\)\)/);
    assert.doesNotMatch(profile, /\(allow signal\)\s*$/m);
    assert.match(profile, /\(deny file-read\* \(subpath "\/Users\/dev\/\.ssh"\)\)/);
    assert.match(profile, /\(deny file-read\* \(subpath "\/Users\/dev\/state"\)\)/);
  }
});

// Item 25: LocalControl.snapshot().limitations.command_sandbox reports real sandbox capability
test('Item 25: LocalControl snapshot limitations.command_sandbox reflects host.sandboxCapabilities', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-item25-'));
  const fixture = await createFixture(path.join(base, 'fixture'));
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    await fs.rm(base, { recursive: true, force: true });
  });

  const control = new LocalControl(host);
  assert.equal(
    control.snapshot().limitations.command_sandbox,
    host.sandboxCapabilities.workspace_sandbox_available,
  );

  // Verify it dynamically reflects capability changes rather than a hardcoded boolean
  const orig = host.sandboxCapabilities.workspace_sandbox_available;
  host.sandboxCapabilities = { ...host.sandboxCapabilities, workspace_sandbox_available: !orig };
  assert.equal(control.snapshot().limitations.command_sandbox, !orig);
  host.sandboxCapabilities = { ...host.sandboxCapabilities, workspace_sandbox_available: orig };
  assert.equal(control.snapshot().limitations.command_sandbox, orig);
});

// Item 26: Unused allowDegradedFallback removed
test('Item 26: allowDegradedFallback is removed from sandbox.ts', async () => {
  const src = await fs.readFile(path.resolve('packages/p0-host/src/sandbox.ts'), 'utf8');
  assert.equal(src.includes('allowDegradedFallback'), false);
});
