import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ControlFrameDecoder, encodeControlFrame, type ControlFrame } from '../packages/agent-host/src/remote-control-protocol.ts';
import { connectRemoteControlService, readEnsureEnv, readRemoteControlOwner } from '../packages/agent-host/src/remote-control-runner.ts';
import { controlEnvironmentHash, remoteControlPaths, controlOwnerAlive } from '../packages/agent-host/src/remote-control-identity.ts';
import {
  scanWindowsRuntimeProcesses,
  windowsCurrentProcessIdentity,
  windowsEnsurePrivateDirectory,
  windowsProcessAlive,
  windowsStartTicksMatch,
} from '../packages/agent-host/src/windows-control-platform.ts';
import { matchesExecutionUser, probeRemoteRuntimeStopped } from '../packages/agent-host/src/runtime-recovery-probe.ts';
import { cnsInstallationSchema, cnsInstallationPublishProgram } from '../packages/coordinator/src/cns-installation-manifest.ts';
import { RUNTIME_BUNDLE_FILES } from '../packages/coordinator/src/runtime-bundle-files.ts';
import { execFile, spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';

const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');

async function rpc(socket: import('node:net').Socket, method: string, params: Record<string, unknown> = {}) {
  const decoder = new ControlFrameDecoder();
  const id = 'win-' + randomUUID();
  return new Promise<any>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      for (const frame of decoder.push(chunk) as ControlFrame[]) {
        if (frame.meta.type === 'response' && frame.meta.id === id) {
          socket.off('data', onData);
          if (frame.meta.ok) resolve(frame.meta.result);
          else reject(Object.assign(new Error(frame.meta.error?.message ?? 'RPC failed'), { code: frame.meta.error?.code }));
        }
      }
    };
    socket.on('data', onData);
    socket.write(encodeControlFrame({ type: 'request', id, method, params }));
  });
}

test('Windows CNS spawns detached daemon over Named Pipe, validates wire paths, verifies bundle, and reuses daemon',
  { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
    const controlBundle = path.resolve('dist/remote/crossnode-control-service.mjs');
    const controlBytes = await fs.readFile(controlBundle);
    const controlVersion = sha(controlBytes);

    const rootWin = path.join(os.tmpdir(), 'crossnode-win-cns-' + randomUUID());
    assert.equal(windowsEnsurePrivateDirectory(rootWin), true);
    const rootWire = rootWin.replaceAll('\\', '/');
    const binding = 'sha256:' + sha('win-binding-' + rootWire);

    const bundleFiles: Record<string, Buffer> = {};
    for (const name of RUNTIME_BUNDLE_FILES) {
      const bytes = name === 'crossnode-control-service.mjs'
        ? controlBytes
        : await fs.readFile(path.resolve('dist/remote', name));
      bundleFiles[name] = bytes;
      await fs.writeFile(path.join(rootWin, name), bytes);
    }
    const executable = path.join(rootWin, 'crossnode-control-service.mjs');
    const paths = remoteControlPaths(rootWire, controlVersion, binding);

    let daemonPid: number | undefined;
    t.after(async () => {
      if (daemonPid) {
        try { process.kill(daemonPid); } catch {}
      }
      await fs.rm(rootWin, { recursive: true, force: true }).catch(() => {});
      await fs.rm(paths.directory, { recursive: true, force: true }).catch(() => {});
    });

    const sock1 = await connectRemoteControlService(rootWire, controlVersion, binding, executable);
    t.after(() => sock1.destroy());
    const owner = readRemoteControlOwner(paths.owner, rootWire, controlVersion, binding);
    daemonPid = owner.pid;
    assert.equal(controlOwnerAlive(owner), true);
    assert.equal(owner.uid, 0);
    assert.ok(typeof owner.start_ticks === 'string' && /^\d+$/.test(owner.start_ticks));
    assert.ok(typeof owner.user_sid === 'string' && owner.user_sid.startsWith('S-1-'));

    const hello1 = await rpc(sock1, 'hello');
    assert.equal(hello1.protocol, 1);
    assert.equal(hello1.root, rootWire);
    assert.equal(hello1.version, controlVersion);
    assert.equal(hello1.binding, binding);
    assert.equal(hello1.epoch, owner.epoch);

    const hashes = Object.fromEntries(Object.entries(bundleFiles).map(([n, b]) => [n, sha(b)]));
    const sizes = Object.fromEntries(Object.entries(bundleFiles).map(([n, b]) => [n, b.length]));
    const verified = await rpc(sock1, 'verify_bundle', { roots: [rootWire], hashes, sizes });
    assert.deepEqual(verified, { directory: rootWire });

    // Verify Windows wire-path (forward slashes) stage() matches command_file on Windows
    const { RemoteControlRuntime } = await import('../packages/agent-host/src/remote-control-runtime.ts');
    const { durableLeaseDigest } = await import('../packages/agent-host/src/durable-runtime.ts');
    const sessionDir = path.join(rootWin, 'session-stage-test');
    const sessionDirWire = sessionDir.replaceAll('\\', '/');
    const lease = 'a'.repeat(48);
    const leaseHash = durableLeaseDigest(lease);
    const cmdName = `runtime-command-${lease}.json`;
    const rt = new RemoteControlRuntime(rootWire);
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.writeFile(
      path.join(sessionDir, 'runtime-bootstrap.json'),
      JSON.stringify({
        protocol_version: 3,
        durable: true,
        parent_stdin: false,
        runtime_directory: sessionDirWire,
        control_lease: lease,
        command_file: `${sessionDirWire}/${cmdName}`,
      }),
    );
    const staged = rt.stage(
      { runtime_directory: sessionDirWire, lease_sha256: leaseHash, runner: `${rootWire}/crossnode-persistent-session.mjs` },
      [
        { name: 'turn-1.token', size: 1 },
        { name: 'turn-1.bridge.json', size: 2 },
        { name: 'turn-1.mcp.json', size: 2 },
        { name: cmdName, size: 2 },
      ],
      'req-stage-win',
    );
    rt.discard(staged);

    // Second connection reuses the exact same running Windows CNS daemon
    const sock2 = await connectRemoteControlService(rootWire, controlVersion, binding, executable);
    t.after(() => sock2.destroy());
    const hello2 = await rpc(sock2, 'hello');
    assert.equal(hello2.epoch, hello1.epoch);

    // Windows CNS installation manifest publishes and validates cleanly
    const version = sha(JSON.stringify(Object.fromEntries(Object.keys(hashes).sort().map((n) => [n, hashes[n]]))));
    const program = '(function(){' + cnsInstallationPublishProgram({
      root: rootWire,
      user: os.userInfo().username,
      node: process.execPath.replaceAll('\\', '/'),
      bundle: rootWire,
      version,
      files: Object.fromEntries(Object.keys(hashes).sort().map((n) => [n, { sha256: hashes[n], size: sizes[n] }])),
      platform: 'windows',
    }) + '})()';
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=commonjs', '--eval', program], { windowsHide: true });
    const published = JSON.parse(stdout.trim());
    assert.equal(published.ok, true);
    assert.equal(cnsInstallationSchema.safeParse(published.manifest).success, true);
    assert.equal(published.manifest.root, rootWire);
    assert.equal(published.manifest.runtime_directory, rootWire);
    // Clean up test manifest file under user's home registry
    const manifestFile = path.join(os.userInfo().homedir, '.local', 'share', 'crossnode-cns', 'installations', sha(rootWire) + '.json');
    await fs.rm(manifestFile, { force: true }).catch(() => {});
  });

test('readEnsureEnv preserves multi-byte UTF-8 across chunk boundaries and rejects empty env', async () => {
  const env = {
    PATH: 'C:\\工具\\中文目录;C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\测试用户',
    EXTRA: '🚀'.repeat(40),
  };
  const payload = Buffer.from(JSON.stringify({ env }) + '\nignored-tail', 'utf8');
  const stream = new PassThrough();
  // Slice in 7-byte chunks so multi-byte UTF-8 characters split across chunk boundaries.
  for (let i = 0; i < payload.length; i += 7) {
    stream.write(payload.subarray(i, Math.min(i + 7, payload.length)));
  }
  stream.end();

  const decoded = await readEnsureEnv(stream);
  assert.deepEqual(decoded, env);
  assert.equal(
    controlEnvironmentHash(decoded as NodeJS.ProcessEnv),
    controlEnvironmentHash(env),
  );

  // Empty stdin and empty env object must return undefined.
  const emptyStream = new PassThrough();
  emptyStream.end();
  assert.equal(await readEnsureEnv(emptyStream), undefined);

  const emptyEnvStream = new PassThrough();
  emptyEnvStream.end('{"env":{}}\n');
  assert.equal(await readEnsureEnv(emptyEnvStream), undefined);
});

test('remote-control-runner --ensure-logon rejects empty stdin on Windows without spawning',
  { skip: process.platform !== 'win32', timeout: 15000 }, async (t) => {
    const runnerPath = path.resolve('packages/agent-host/src/remote-control-runner.ts');
    const version = sha(await fs.readFile(runnerPath));
    const rootWin = path.join(os.tmpdir(), 'crossnode-win-ensure-empty-' + randomUUID());
    assert.equal(windowsEnsurePrivateDirectory(rootWin), true);
    t.after(() => fs.rm(rootWin, { recursive: true, force: true }).catch(() => {}));
    const rootWire = rootWin.replaceAll('\\', '/');
    const binding = 'sha256:' + sha('empty-ensure-' + rootWire);

    const child = spawn(
      process.execPath,
      ['--experimental-strip-types', runnerPath, '--ensure-logon', rootWire, version, binding],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    child.stdin.end();
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
    assert.notEqual(code, 0);
    assert.match(stderr, /INVALID_REQUEST/);
  });

test('Windows [wmisearcher] process liveness, WMI CreationDate ToFileTime parity, and runtime scan',
  { skip: process.platform !== 'win32', timeout: 25000 }, async (t) => {
    const selfId = windowsCurrentProcessIdentity();
    assert.equal(windowsProcessAlive({ pid: process.pid, ...selfId }), true);
    assert.equal(windowsProcessAlive({ pid: process.pid, user_sid: selfId.user_sid, start_ticks: '1' }), false);

    // Verify WMI CreationDate.ToFileTime() (NOT ToFileTimeUtc) matches StartTime.ToFileTimeUtc() within 1s (10_000_000n ticks).
    const psScript = `$ProgressPreference='SilentlyContinue'; $s=[wmisearcher]"SELECT CreationDate FROM Win32_Process WHERE ProcessId=${process.pid}"; foreach ($p in $s.Get()) { Write-Output ([Management.ManagementDateTimeConverter]::ToDateTime([string]$p['CreationDate']).ToFileTime()); break }`;
    const psExe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout: wmiOut } = await promisify(execFile)(
      psExe,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript],
      { windowsHide: true, encoding: 'utf8' },
    );
    const wmiTicks = wmiOut.trim();
    assert.match(wmiTicks, /^\d+$/);
    const diff = BigInt(wmiTicks) - BigInt(selfId.start_ticks);
    assert.ok(diff >= -10_000_000n && diff <= 10_000_000n, `expected WMI ToFileTime within 1s of StartTimeUtc, got diff=${diff}`);
    // Simulate cross-IL AccessDenied where direct StartTime is empty and WMI fallback verifies start_ticks.
    assert.equal(windowsStartTicksMatch(selfId.start_ticks, '', wmiTicks), true);
    assert.equal(windowsStartTicksMatch(selfId.start_ticks, '', String(BigInt(selfId.start_ticks) + 20_000_000n)), false);
    assert.equal(windowsStartTicksMatch(selfId.start_ticks, '', ''), false);

    const fakeDir = path.join(os.tmpdir(), 'crossnode-win-scan-' + randomUUID());
    const needle = path.join(fakeDir, 'runtime-bootstrap.json');
    const sleeper = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 30000);', needle],
      { windowsHide: true, stdio: 'ignore' },
    );
    t.after(() => { try { sleeper.kill(); } catch {} });
    await new Promise<void>((resolve) => sleeper.once('spawn', resolve));

    assert.equal(await scanWindowsRuntimeProcesses({ runtime_directory: fakeDir }, process.pid), true);
    sleeper.kill();
    await new Promise<void>((resolve) => sleeper.once('close', () => resolve()));
    assert.equal(await scanWindowsRuntimeProcesses({ runtime_directory: fakeDir }, process.pid), false);
  });

test('matchesExecutionUser and probeRemoteRuntimeStopped support remote Windows Antigravity recovery',
  { skip: process.platform !== 'win32', timeout: 25000 }, async (t) => {
    assert.equal(matchesExecutionUser('ATK', 'atk', 'win32'), true);
    assert.equal(matchesExecutionUser('WORKGROUP\\ATK', 'atk', 'win32'), true);
    assert.equal(matchesExecutionUser('.\\Atk', 'atk', 'win32'), true);
    assert.equal(matchesExecutionUser('other', 'atk', 'win32'), false);
    assert.equal(matchesExecutionUser('ATK', 'atk', 'linux'), false);
    assert.equal(matchesExecutionUser('DOMAIN\\atk', 'atk', 'linux'), false);
    assert.equal(matchesExecutionUser('atk', 'atk', 'linux'), true);

    const runtimeDir = path.join(os.tmpdir(), 'crossnode-win-agy-probe-' + randomUUID());
    assert.equal(windowsEnsurePrivateDirectory(runtimeDir), true);
    t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }).catch(() => {}));

    const lease = 'b'.repeat(48);
    const leaseHash = sha(lease);
    // Deliberately flip drive letter case and use forward slashes in bootstrap to verify case-insensitive Windows path matching.
    const flippedDir = (runtimeDir[0] === runtimeDir[0]!.toUpperCase()
      ? runtimeDir[0]!.toLowerCase()
      : runtimeDir[0]!.toUpperCase()) + runtimeDir.slice(1).replaceAll('\\', '/');
    const cmdFile = `${flippedDir}/runtime-command-${lease}.json`;

    await fs.writeFile(
      path.join(runtimeDir, 'runtime-bootstrap.json'),
      JSON.stringify({
        protocol_version: 3,
        durable: true,
        parent_stdin: false,
        runtime_directory: flippedDir,
        control_lease: lease,
        command_file: cmdFile,
      }),
    );
    await fs.writeFile(
      path.join(runtimeDir, 'runtime-durable-owner.json'),
      JSON.stringify({
        version: 1,
        lease_sha256: leaseHash,
        pid: 999999,
        state: 'closed',
      }),
    );

    const stopped = await probeRemoteRuntimeStopped(
      { provider: 'antigravity', runtime_directory: runtimeDir },
      { platform: 'win32', scan: async () => false },
    );
    assert.deepEqual(stopped, { stopped: true, reason: 'OWNED_RUNTIME_STOPPED', lease_released: false });
  });
