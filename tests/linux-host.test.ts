import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  observeLinuxRuntime,
  parseLinuxProcStartTicks,
} from '../packages/coordinator/src/local-agent-execution.ts';
import { verifyLocalRuntimeStopped } from '../packages/coordinator/src/conversation-runtimes.ts';
import { linuxControlSocketAddress } from '../packages/connection-service/src/control.ts';
import { localTerminalShell, terminalHelperFilename } from '../packages/coordinator/src/local-terminal.ts';
import { streamBrowserLaunchOptions } from '../packages/coordinator/src/browsers.ts';
import { EventEmitter } from 'node:events';
import type { BrowserContext } from 'playwright-core';
import { openLinuxOwnerWindow, sanitizeOwnerWindowError } from '../packages/coordinator/src/linux-owner-window.ts';
import { spawnSync } from 'node:child_process';
import { buildLinuxBwrapArgs, detectSandboxCapabilities, preparePosixSandbox } from '../packages/p0-host/src/sandbox.ts';
import { defaultWorkbenchBase } from '../scripts/workbench-storage.ts';
import { serviceCall } from '../packages/connection-service/src/control.ts';
import { dshHomeProfilePrefix } from '../packages/agent-host/src/runtime-lease.ts';

function fakeStatLine(pid: number, comm: string, startTicks: string): string {
  // Fields 3..21 (19 fields) before field 22 (starttime)
  const middle = Array(19).fill('0').join(' ');
  return `${pid} (${comm}) ${middle} ${startTicks} 0 0\n`;
}

test('parseLinuxProcStartTicks handles spaces and parentheses in comm and rejects malformed records', () => {
  assert.equal(parseLinuxProcStartTicks(fakeStatLine(42, 'node (worker)', '987654')), '987654');
  assert.throws(() => parseLinuxProcStartTicks('42 broken'));
  assert.throws(() => parseLinuxProcStartTicks(fakeStatLine(42, 'node', 'notanumber')));
});

test('observeLinuxRuntime inspects /proc for matching workers and supervisor start_ticks without shell', async () => {
  const input = {
    runtime_directory: '/home/arch/runtime with spaces',
    dsh_home: '/home/arch/dsh-home',
  };
  const profilePrefix = dshHomeProfilePrefix(input.dsh_home);
  const procs: Record<
    string,
    { uid: number; cmdline?: string; stat?: string; exe?: string; err?: string }
  > = {
    '100': {
      uid: 1000,
      cmdline: `/usr/bin/node\0${input.runtime_directory}/runtime-bootstrap.json\0`,
      stat: fakeStatLine(100, 'node', '123456'),
      exe: '/usr/bin/node',
    },
    '101': {
      uid: 0, // foreign UID must be ignored
      cmdline: `/usr/bin/node\0${input.runtime_directory}/runtime-bootstrap.json\0`,
    },
    '102': {
      uid: 1000, // selfPid must be ignored
      cmdline: `/usr/bin/node\0${input.dsh_home}\0`,
    },
    '103': {
      uid: 1000,
      cmdline: `/opt/dsh/cli\0--profile=${profilePrefix}11111111-2222-3333-4444-555555555555\0`,
    },
    '104': {
      uid: 1000,
      cmdline: '/usr/bin/ssh-agent\0',
      err: 'EACCES', // a non-dumpable daemon exposes argv but not cwd
    },
    '105': {
      uid: 1000,
      err: 'ENOENT', // transient exited process must not abort scan
    },
  };
  const io = {
    readdir: async () => Object.keys(procs),
    stat: async (target: string) => {
      const id = path.posix.basename(target);
      const row = procs[id];
      if (!row || row.err === 'ENOENT') {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      }
      return { uid: row.uid };
    },
    readFile: async (target: string) => {
      const id = path.posix.basename(path.posix.dirname(target));
      const file = path.posix.basename(target);
      const row = procs[id];
      if (file === 'cmdline' && row?.cmdline) return row.cmdline;
      if (row?.err) throw Object.assign(new Error(row.err), { code: row.err });
      if (file === 'cmdline') return row?.cmdline ?? '';
      if (file === 'stat') return row?.stat ?? '';
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    readlink: async (target: string) => {
      const id = path.posix.basename(path.posix.dirname(target));
      const row = procs[id];
      if (row?.err) throw Object.assign(new Error(row.err), { code: row.err });
      if (!row?.exe) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return row.exe;
    },
  };

  const options = { uid: 1000, selfPid: 102, io };
  await assert.rejects(observeLinuxRuntime(input, 104, options), { code: 'EACCES' });
  const observed = await observeLinuxRuntime(input, 100, options);
  assert.equal(observed.matching_workers, 2);
  procs['104'].cmdline = 'node\0worker.js\0';
  await assert.rejects(observeLinuxRuntime(input, 100, options), { code: 'EACCES' });
  delete procs['104'].cmdline;
  await assert.rejects(observeLinuxRuntime(input, 100, options), { code: 'EACCES' });
  assert.deepEqual(observed.supervisor, {
    pid: 100,
    start_ticks: '123456',
    executable: '/usr/bin/node',
  });
});

test('linuxControlSocketAddress prefers short XDG_RUNTIME_DIR and falls back to /tmp within sun_path bounds', () => {
  const longDir = '/home/archuser/.local/share/CrossnodeWorkstation/' + 'nested/'.repeat(30);
  const xdgAddr = linuxControlSocketAddress(longDir, 1000, { XDG_RUNTIME_DIR: '/run/user/1000' });
  assert.ok(Buffer.byteLength(xdgAddr) < 104);
  assert.match(xdgAddr, /^\/run\/user\/1000\/crossnode\/[a-f0-9]{32}\.sock$/);

  const fallbackAddr = linuxControlSocketAddress(longDir, 1000, {});
  assert.ok(Buffer.byteLength(fallbackAddr) < 104);
  assert.match(fallbackAddr, /^\/tmp\/crossnode-service-1000\/[a-f0-9]{32}\.sock$/);

  const tooLongXdg = '/run/user/' + 'a'.repeat(90);
  const clippedFallback = linuxControlSocketAddress(longDir, 1000, { XDG_RUNTIME_DIR: tooLongXdg });
  assert.match(clippedFallback, /^\/tmp\/crossnode-service-1000\/[a-f0-9]{32}\.sock$/);

  assert.throws(() => linuxControlSocketAddress('/tmp', -1));
});

test('Linux terminal shell selection supports /usr/bin merged layouts and rejects unsafe commands', async () => {
  const available = async (file: string) => ['/usr/bin/bash', '/usr/bin/zsh', '/usr/bin/fish'].includes(file);
  assert.deepEqual(
    await localTerminalShell('default', { SHELL: '/usr/bin/fish' }, { platform: 'linux', available }),
    { executable: '/usr/bin/fish', args: ['-l'], name: 'fish' },
  );
  assert.deepEqual(
    await localTerminalShell('default', { SHELL: 'bash -c bad' }, { platform: 'linux', available }),
    { executable: '/usr/bin/bash', args: ['-l'], name: 'bash' },
  );
  assert.deepEqual(
    await localTerminalShell('zsh', {}, { platform: 'linux', available }),
    { executable: '/usr/bin/zsh', args: ['-l'], name: 'zsh' },
  );
  await assert.rejects(localTerminalShell('cmd', {}, { platform: 'linux', available }), {
    code: 'INVALID_INPUT',
  });
  assert.equal(terminalHelperFilename('crossnode-terminal-0123456789abcdef', 'linux'), true);
  assert.equal(terminalHelperFilename('crossnode-terminal-0123456789abcdef.exe', 'linux'), false);
});

test('Linux stream browser resolution honors env override, system chromium, and chrome channel fallback', () => {
  assert.deepEqual(
    streamBrowserLaunchOptions('chrome', {
      platform: 'linux',
      env: { CROSSNODE_BROWSER_EXECUTABLE: '/opt/custom/chromium' },
      exists: (file) => file === '/opt/custom/chromium',
    }),
    { executablePath: '/opt/custom/chromium' },
  );
  assert.deepEqual(
    streamBrowserLaunchOptions('chrome', {
      platform: 'linux',
      env: {},
      exists: (file) => file === '/usr/bin/chromium',
    }),
    { executablePath: '/usr/bin/chromium' },
  );
  assert.deepEqual(
    streamBrowserLaunchOptions('chrome', {
      platform: 'linux',
      env: {},
      exists: () => false,
    }),
    { channel: 'chrome' },
  );
});

test('verifyLocalRuntimeStopped recognizes Linux start_ticks identity for running vs reused/exited PIDs', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-linux-recovery-'));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const lease = 'b'.repeat(48);
  const boot = {
    source: 'linux' as const,
    machine_id: '0123456789abcdef0123456789abcdef',
    id: '11111111-2222-3333-4444-555555555555',
    started_at: '2026-12-18T00:00:00.000Z',
  };
  await fs.writeFile(
    path.join(directory, 'runtime-bootstrap.json'),
    JSON.stringify({
      control_lease: lease,
      parent_stdin: true,
      runtime_directory: directory,
    }),
  );
  const executable =
    process.platform === 'win32'
      ? path.resolve('dist/native/crossnode-executor.exe')
      : process.execPath;
  await fs.writeFile(
    path.join(directory, 'runtime-owner.json'),
    JSON.stringify({
      version: 1,
      directory,
      provider: 'claude',
      lease,
      boot,
      supervisor: { pid: 4242, start_ticks: '77777', executable },
    }),
  );

  const stillRunning = await verifyLocalRuntimeStopped(
    { node_id: 'local', provider: 'claude', runtime_directory: directory },
    {
      bootIdentity: async () => boot,
      observe: async () => ({
        matching_workers: 0,
        supervisor: { pid: 4242, start_ticks: '77777', executable },
      }),
    },
  );
  assert.equal(stillRunning.stopped, false);
  assert.equal(stillRunning.reason, 'RUNTIME_STILL_RUNNING');

  const incomplete = await verifyLocalRuntimeStopped(
    { node_id: 'local', provider: 'claude', runtime_directory: directory },
    { bootIdentity: async () => boot, observe: async () => ({ matching_workers: 0,
      supervisor: { pid: 4242, created_at: boot.started_at, executable } }) },
  );
  assert.equal(incomplete.reason, 'RUNTIME_OWNER_UNVERIFIED');

  const pidReused = await verifyLocalRuntimeStopped(
    { node_id: 'local', provider: 'claude', runtime_directory: directory },
    {
      bootIdentity: async () => boot,
      observe: async () => ({
        matching_workers: 0,
        supervisor: { pid: 4242, start_ticks: '99999', executable },
      }),
    },
  );
  assert.equal(pidReused.stopped, true);
  assert.equal(pidReused.reason, 'OWNED_RUNTIME_STOPPED');
  if (process.platform === 'linux') {
    const link = path.join(directory, 'node-alias');
    await fs.symlink(process.execPath, link);
    const file = path.join(directory, 'runtime-owner.json');
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    const check = async (name: string) => {
      record.supervisor.executable = name;
      await fs.writeFile(file, JSON.stringify(record));
      return verifyLocalRuntimeStopped({ node_id: 'local', provider: 'claude', runtime_directory: directory },
        { bootIdentity: async () => boot, observe: async () => ({ matching_workers: 0, supervisor: null }) });
    };
    assert.equal((await check(link)).stopped, true);
    assert.equal((await check(process.execPath + ' (deleted)')).stopped, true);
    assert.equal((await check('/bin/false')).reason, 'RUNTIME_OWNER_UNVERIFIED');
  }
});

test('Linux observation preserves argv boundaries and finds detached workers by private cwd', async () => {
  const input = { runtime_directory: '/data/work space', dsh_home: '/data/home' };
  const seen = async (cmdline: string, cwd = '/data/work space-2') => (await observeLinuxRuntime(input, undefined, {
    uid: 42, selfPid: 1, io: {
      readdir: async () => ['42'], stat: async () => ({ uid: 42 }),
      readFile: async () => cmdline, readlink: async () => cwd,
    },
  })).matching_workers;
  assert.equal(await seen('node\0/data/work\0space/input.json\0/data/home-2\0'), 0);
  assert.equal(await seen('node\0--config=/data/work space/input.json\0'), 1);
  assert.equal(await seen('node\0--profile\0' + dshHomeProfilePrefix(input.dsh_home) + 'uuid\0'), 1);
  assert.equal(await seen('node\0worker.js\0', input.runtime_directory + '/child'), 1);
  assert.equal(await seen('', input.runtime_directory), 0);
});

test('Linux Owner window keeps the private link off argv, uses its own profile and cleans up failed opens', async () => {
  const launch = 'http://127.0.0.1:43210/launch/fixture';
  let closed = 0, exits = 0, navigated = '';
  const events = new EventEmitter();
  const page = Object.assign(events, {
    goto: async (url: string) => { navigated = url; return { ok: (): boolean => true }; }, isClosed: () => false,
  });
  const context = { pages: () => [page], close: async () => { closed++; } } as unknown as BrowserContext;
  const window = await openLinuxOwnerWindow(launch, () => { exits++; }, {
    launchPersistentContext: async (dir, options) => {
      assert.equal(dir, '');
      assert.equal(options?.chromiumSandbox, true);
      assert.deepEqual(options?.args, ['--app=about:blank']);
      assert.ok(!JSON.stringify(options).includes(launch));
      return context;
    },
  });
  assert.equal(navigated, launch);
  events.emit('close');
  assert.equal(exits, 1);
  await window.close();
  assert.equal(closed, 1);
  page.goto = async () => ({ ok: () => false });
  await assert.rejects(openLinuxOwnerWindow(launch, () => {}, { launchPersistentContext: async () => context }));
  assert.equal(closed, 2);
  let optOutSandbox: boolean | undefined;
  await openLinuxOwnerWindow(
    launch,
    () => {},
    {
      launchPersistentContext: async (_dir, options) => {
        optOutSandbox = options?.chromiumSandbox;
        page.goto = async () => ({ ok: () => true });
        return context;
      },
    },
    { CROSSNODE_LINUX_BROWSER_NO_SANDBOX: '1' },
  );
  assert.equal(optOutSandbox, false);
  const sanitized = sanitizeOwnerWindowError(
    new Error(`Failed to open ${launch} (No usable sandbox)\nsecond line`),
    launch,
  );
  assert.equal(sanitized.includes('/launch/fixture'), false);
  assert.match(sanitized, /No usable sandbox/);
});

test('Linux bubblewrap uses private tmpfs and preserves explicit project mounts', () => {
  const args = buildLinuxBwrapArgs('strict_offline', ['/tmp/my project', '/tmp'], '/tmp', '/data/state',
    '/tmp/my project', '/bin/sh', ['-c', 'true'], '/home/user');
  const i = args.indexOf('--tmpfs');
  assert.deepEqual(args.slice(i, i + 5), ['--tmpfs', '/tmp', '--bind', '/tmp/my project', '/tmp/my project']);
  assert.ok(args.includes('--unshare-net'));
});

test('real bubblewrap permits /tmp workspaces without exposing private state or host /tmp',
  { skip: process.platform !== 'linux' }, async t => {
    if (!detectSandboxCapabilities().bwrap_path) return t.skip('bubblewrap namespaces unavailable');
    const root = await fs.mkdtemp('/tmp/cn-sandbox-');
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, 'project'), state = path.join(workspace, 'private');
    await fs.mkdir(state, { recursive: true });
    await fs.writeFile(path.join(state, 'marker'), 'private');
    await fs.writeFile(path.join(root, 'outside'), 'outside');
    const launch = preparePosixSandbox({ mode: 'workspace_sandbox', workspaceRoot: workspace, stateDir: state },
      '/bin/sh', ['-ec', 'test ! -e private/marker; test ! -e ../outside; touch ok "$TMPDIR/check"'], workspace, process.env);
    const result = spawnSync(launch.executable, launch.args, { env: launch.env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    await fs.access(path.join(workspace, 'ok'));
  });

test('Linux uses existing checkout history until XDG state exists and protects service sockets',
  { skip: process.platform !== 'linux' }, async t => {
    const home = await fs.mkdtemp('/tmp/cn-linux-');
    const env = { HOME: home, XDG_DATA_HOME: path.join(home, 'state'), XDG_RUNTIME_DIR: path.join(home, 'run/user') };
    for (const [key, value] of Object.entries(env)) {
      const old = process.env[key];
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
      process.env[key] = value;
    }
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const current = defaultWorkbenchBase('/src/crossnode');
    const legacy = path.join(home, 'CrossnodeWorkstation/workbenches', path.basename(current));
    await fs.mkdir(legacy, { recursive: true });
    assert.equal(defaultWorkbenchBase('/src/crossnode'), legacy);
    await fs.mkdir(current, { recursive: true });
    assert.equal(defaultWorkbenchBase('/src/crossnode'), current);
    await assert.rejects(serviceCall(home, 'service.status'), { code: 'ENOENT' });
    const sockets = path.join(env.XDG_RUNTIME_DIR, 'crossnode');
    assert.equal((await fs.stat(sockets)).mode & 0o777, 0o700);
    await fs.chmod(sockets, 0o755);
    await assert.rejects(serviceCall(home, 'service.status'), /unsafe ownership or permissions/);
  });
