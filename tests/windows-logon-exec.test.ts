import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import type { ClientChannel } from 'ssh2';
import {
  NODE_LOGON_BOOTSTRAP,
  WIN_LOGON_COMPILE_PS_ENCODED,
  WIN_LOGON_HELPER_HASH,
  ensureWindowsCnsWithLogon,
  execRemoteNodeChannel,
  parseWindowsLogonAccount,
  quoteWindowsCommandArg,
} from '../packages/coordinator/src/windows-logon-exec.ts';
import {
  nodeRuntimeHash,
  nodeSchema,
  sameNodeRuntimeForProvider,
  sameRemoteExecutionUser,
  type Nodes,
} from '../packages/coordinator/src/nodes.ts';
import { WINDOWS_ACL_BATCH_PROBE } from '../packages/coordinator/src/windows-acl.ts';
import {
  remoteDurableIdleRetireScript,
  retireRemoteDurableRuntime,
} from '../packages/coordinator/src/remote-durable-retirement.ts';

class FakeChannel extends Duplex {
  stderr = new PassThrough();
  written: Buffer[] = [];
  ended = false;
  closed = false;
  _read() {}
  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.written.push(Buffer.from(chunk));
    done();
  }
  override end(cb?: () => void): this;
  override end(chunk: any, cb?: () => void): this;
  override end(chunk: any, encoding?: BufferEncoding, cb?: () => void): this;
  override end(...args: any[]): this {
    this.ended = true;
    super.end(...(args as [any]));
    queueMicrotask(() => {
      if (!this.closed) {
        this.closed = true;
        this.emit('close', 0);
      }
    });
    return this;
  }
  close() {
    if (!this.closed) {
      this.closed = true;
      this.emit('close', 0);
    }
    this.destroy();
  }
}

test('parseWindowsLogonAccount handles bare, domain, dot-local and UPN accounts', () => {
  assert.deepEqual(parseWindowsLogonAccount('atk'), { domain: '.', username: 'atk' });
  assert.deepEqual(parseWindowsLogonAccount('  CORP\\atk  '), { domain: 'CORP', username: 'atk' });
  assert.deepEqual(parseWindowsLogonAccount('.\\atk'), { domain: '.', username: 'atk' });
  assert.deepEqual(parseWindowsLogonAccount('atk@corp.local'), { domain: null, username: 'atk@corp.local' });
  assert.deepEqual(parseWindowsLogonAccount('\\leading'), { domain: '.', username: '\\leading' });
});

test('quoteWindowsCommandArg quotes spaces, embedded quotes and trailing backslashes for CommandLineToArgvW', () => {
  assert.equal(quoteWindowsCommandArg(''), '""');
  assert.equal(quoteWindowsCommandArg('--ensure-logon'), '--ensure-logon');
  assert.equal(quoteWindowsCommandArg('C:/Program Files/nodejs/node.exe'), '"C:/Program Files/nodejs/node.exe"');
  assert.equal(quoteWindowsCommandArg('a"b'), '"a\\"b"');
  assert.equal(quoteWindowsCommandArg('C:\\Program Files\\'), '"C:\\Program Files\\\\"');
  assert.equal(quoteWindowsCommandArg('say "hi"\\'), '"say \\"hi\\"\\\\"');
});

test('sameRemoteExecutionUser and sameNodeRuntimeForProvider handle Windows and antigravity parity', () => {
  assert.equal(sameRemoteExecutionUser('atk', 'ATK', 'windows'), true);
  assert.equal(sameRemoteExecutionUser('atk', 'CORP\\ATK', 'windows'), true);
  assert.equal(sameRemoteExecutionUser('atk', '.\\atk', 'windows'), true);
  assert.equal(sameRemoteExecutionUser('other', 'CORP\\atk', 'windows'), false);
  assert.equal(sameRemoteExecutionUser('ATK', 'atk', 'linux'), false);
  assert.equal(sameRemoteExecutionUser('atk', 'atk', 'linux'), true);

  const base = nodeSchema.parse({
    id: 'win-node',
    name: 'Win',
    host: '192.0.2.10',
    port: 22,
    username: 'atk',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_platform: 'windows',
    remote_root: 'C:/Users/atk/.crossnode',
    remote_node: 'C:/Program Files/nodejs/node.exe',
  });
  const changedOtherCli = { ...base, remote_claude: 'C:/Users/atk/claude.exe', remote_codex: 'C:/Users/atk/codex.exe' };
  const changedRoot = { ...base, remote_root: 'C:/Users/atk/.crossnode2' };
  assert.equal(sameNodeRuntimeForProvider(base, changedOtherCli, 'antigravity'), true);
  assert.equal(sameNodeRuntimeForProvider(base, changedRoot, 'antigravity'), false);
});

test('ensureWindowsCnsWithLogon sends --ensure-logon directly and passes logon helper payload over stdin without putting password in command args', async () => {
  const config = nodeSchema.parse({
    id: 'win-1',
    name: 'Windows',
    host: '192.0.2.10',
    port: 22,
    username: 'CORP\\atk',
    host_key_sha256: 'SHA256:' + 'b'.repeat(43),
    remote_platform: 'windows',
    remote_root: 'C:/Users/atk/.crossnode',
    remote_node: 'C:/Program Files/nodejs/node.exe',
  });
  const secret = 'P@ssw0rd-Never-In-Argv-991!';
  const commands: string[] = [];
  const channels: FakeChannel[] = [];
  const nodes = {
    config: () => config,
    windowsLogonCredential: async () => ({ username: 'atk', domain: 'CORP', password: secret }),
    exec: async (_id: string, command: string) => {
      commands.push(command);
      const ch = new FakeChannel();
      channels.push(ch);
      return ch as unknown as ClientChannel;
    },
  } as unknown as Nodes;

  await ensureWindowsCnsWithLogon(
    nodes,
    'win-1',
    'C:/Users/atk/.crossnode/crossnode-control-service.mjs',
    'C:/Users/atk/.crossnode',
    'a'.repeat(64),
    'b'.repeat(64),
  );

  assert.equal(commands.length, 1);
  assert.equal(commands[0].includes(secret), false, 'Password must never appear in SSH command string');
  const decodedPs = Buffer.from(commands[0].split('-EncodedCommand ')[1], 'base64').toString('utf16le');
  assert.match(decodedPs, /--ensure-logon/);
  assert.equal(channels.length, 1);
  const raw = Buffer.concat(channels[0].written).toString('utf8');
  const firstLine = raw.split('\n')[0];
  const header = JSON.parse(firstLine);
  assert.equal(header.u, 'atk');
  assert.equal(header.d, 'CORP');
  assert.equal(header.p, secret);
  assert.equal(header.hash, WIN_LOGON_HELPER_HASH);
  assert.equal(header.compile_b64, WIN_LOGON_COMPILE_PS_ENCODED);
  assert.equal(channels[0].ended, true);
});

test('ensureWindowsCnsWithLogon skips SSH exec when node has no password credential (key auth)', async () => {
  const config = nodeSchema.parse({
    id: 'win-key',
    name: 'Windows Key',
    host: '192.0.2.10',
    port: 22,
    username: 'atk',
    host_key_sha256: 'SHA256:' + 'c'.repeat(43),
    remote_platform: 'windows',
    remote_root: 'C:/Users/atk/.crossnode',
    remote_node: 'C:/Program Files/nodejs/node.exe',
  });
  let execCount = 0;
  const nodes = {
    config: () => config,
    windowsLogonCredential: async () => null,
    exec: async () => {
      execCount++;
      return new FakeChannel() as unknown as ClientChannel;
    },
  } as unknown as Nodes;

  await ensureWindowsCnsWithLogon(
    nodes,
    'win-key',
    'C:/Users/atk/.crossnode/crossnode-control-service.mjs',
    'C:/Users/atk/.crossnode',
    'a'.repeat(64),
    'b'.repeat(64),
  );
  assert.equal(execCount, 0);

  const direct = await execRemoteNodeChannel(nodes, 'win-key', ['--version'], { useWindowsLogon: true });
  assert.equal(direct.usedWindowsLogon, false);
  assert.equal(execCount, 1);
});

test(
  'NODE_LOGON_BOOTSTRAP caches under user home and falls back cleanly on corrupt .exe without losing stdin payload',
  { skip: process.platform !== 'win32', timeout: 25000 },
  async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-logon-home-'));
    t.after(async () => {
      await fs.rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    });
    const fakeHash = 'deadbeef01234567';
    const cacheDir = path.join(home, '.crossnode-logon-helper');
    const corruptExe = path.join(cacheDir, `crossnode-win-logon-${fakeHash}.exe`);
    await fs.mkdir(cacheDir, { recursive: true });
    // Non-empty non-PE file triggers a Windows spawn error before the 'spawn' event fires.
    await fs.writeFile(corruptExe, 'NOT_A_VALID_PE_EXECUTABLE');

    // Synthetic PowerShell fallback that echoes received stdin lines as JSON instead of calling Win32 Logon.
    const psFallback = Buffer.from(
      `$ProgressPreference='SilentlyContinue';$raw=[Console]::In.ReadToEnd();Write-Output $raw`,
      'utf16le',
    ).toString('base64');

    const child = spawn(process.execPath, ['-e', NODE_LOGON_BOOTSTRAP], {
      env: { ...process.env, USERPROFILE: home, HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));

    const header = JSON.stringify({
      u: 'atk',
      d: '.',
      p: 'ephemeral-test-secret',
      cmd: 'node --version',
      cwd: null,
      hash: fakeHash,
      forward_env: true,
      compile_b64: psFallback,
      ps_b64: psFallback,
    });
    const payloadPart1 = 'PAYLOAD_CHUNK_ONE_中文_';
    const payloadPart2 = 'PAYLOAD_CHUNK_TWO_END';

    child.stdin.write(header + '\n' + payloadPart1);
    // Delay second chunk slightly to confirm process.stdin stayed paused during corrupt .exe spawn error.
    setTimeout(() => {
      child.stdin.end(payloadPart2);
    }, 80);

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(exitCode, 0, Buffer.concat(errChunks).toString('utf8'));

    // Corrupt cached .exe must have been unlinked on spawn error.
    await assert.rejects(fs.lstat(corruptExe), { code: 'ENOENT' });

    const lines = Buffer.concat(outChunks).toString('utf8').replace(/\r\n/g, '\n').split('\n');
    const echoedCfg = JSON.parse(lines[0]);
    const echoedEnv = JSON.parse(lines[1]);
    const echoedRest = lines.slice(2).join('\n').trim();
    assert.equal(echoedCfg.u, 'atk');
    assert.equal(echoedCfg.p, 'ephemeral-test-secret');
    assert.equal(typeof echoedEnv.env, 'object');
    assert.equal(echoedRest, payloadPart1 + payloadPart2);
  },
);

test(
  'execRemoteNodeChannel logon command fits under 7000 chars and runs cleanly through cmd.exe /d /s /c',
  { skip: process.platform !== 'win32', timeout: 25000 },
  async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-logon-cmd-'));
    t.after(async () => {
      await fs.rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    });
    const config = nodeSchema.parse({
      id: 'win-cmd',
      name: 'Win Cmd',
      host: '127.0.0.1',
      port: 22,
      username: 'atk',
      host_key_sha256: 'SHA256:' + 'd'.repeat(43),
      remote_platform: 'windows',
      remote_root: home.replaceAll('\\', '/'),
      remote_node: process.execPath.replaceAll('\\', '/'),
    });
    let capturedCommand = '';
    const fakeChannel = new FakeChannel();
    const nodes = {
      config: () => config,
      windowsLogonCredential: async () => ({ username: 'atk', domain: '.', password: 'secret' }),
      exec: async (_id: string, command: string) => {
        capturedCommand = command;
        return fakeChannel as unknown as ClientChannel;
      },
    } as unknown as Nodes;
    await execRemoteNodeChannel(nodes, 'win-cmd', ['--version'], { useWindowsLogon: true });
    assert.ok(
      capturedCommand.length < 7000,
      `Expected logon command < 7000 chars for cmd.exe, got ${capturedCommand.length}`,
    );

    // Run that exact captured command through real cmd.exe /d /s /c with a synthetic PowerShell fallback.
    const psEcho = Buffer.from(
      `$ProgressPreference='SilentlyContinue';$line=[Console]::In.ReadLine();Write-Output $line`,
      'utf16le',
    ).toString('base64');
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${capturedCommand}"`], {
      env: { ...process.env, USERPROFILE: home, HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));
    child.stdin.end(
      JSON.stringify({
        u: 'atk',
        d: '.',
        p: 'cmd-test-secret',
        cmd: 'node --version',
        cwd: null,
        hash: '0011223344556677',
        forward_env: false,
        compile_b64: psEcho,
        ps_b64: psEcho,
      }) + '\n',
    );
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(code, 0, Buffer.concat(errChunks).toString('utf8'));
    const echoed = JSON.parse(Buffer.concat(outChunks).toString('utf8').trim());
    assert.equal(echoed.u, 'atk');
    assert.equal(echoed.p, 'cmd-test-secret');
  },
);

test(
  'WINDOWS_ACL_BATCH_PROBE returns accurate per-path results for 0, 1 and 2+ paths in PowerShell 5.1',
  { skip: process.platform !== 'win32', timeout: 25000 },
  async (t) => {
    const privateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-acl-batch-'));
    t.after(async () => {
      await fs.rm(privateDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    });
    const ps = path.win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const runPs = (script: string) =>
      execFileSync(
        ps,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(script, 'utf16le').toString('base64'),
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );

    // Lock down privateDir to current user + SYSTEM + Administrators, matching production DACL.
    const dirB64 = Buffer.from(privateDir, 'utf8').toString('base64');
    runPs(`
      $ProgressPreference = 'SilentlyContinue'
      $ErrorActionPreference = 'Stop'
      $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${dirB64}'))
      $u = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $s = New-Object Security.AccessControl.DirectorySecurity
      $s.SetAccessRuleProtection($true, $false)
      $i = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
      foreach ($x in @($u, 'S-1-5-18', 'S-1-5-32-544')) {
        $s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($x)), 'FullControl', $i, 'None', 'Allow')))
      }
      [IO.Directory]::SetAccessControl($p, $s)
    `);

    const probe = (paths: string[]) =>
      runPs(
        WINDOWS_ACL_BATCH_PROBE.replace(
          '__PATHS_BASE64__',
          Buffer.from(JSON.stringify(paths), 'utf8').toString('base64'),
        ),
      ).trim();

    assert.equal(probe([]), '');
    assert.equal(probe([privateDir]), '1');
    // Second path is a world-writable/Users-readable system directory (e.g. C:\Windows) to guarantee '0'.
    const nonPrivateDir = process.env.SystemRoot || 'C:\\Windows';
    assert.equal(probe([privateDir, nonPrivateDir]), '1,0');
    assert.equal(probe([nonPrivateDir, privateDir, privateDir]), '0,1,1');
  },
);

test(
  'remote-durable-retirement uses short Windows stdin command (< 3500 chars) and WMI CreationDate .ToFileTime() matches Process.StartTime.ToFileTimeUtc()',
  { skip: process.platform !== 'win32', timeout: 20000 },
  async () => {
    const config = nodeSchema.parse({
      id: 'win-retire',
      name: 'Win Retire',
      host: '192.0.2.10',
      port: 22,
      username: 'atk',
      host_key_sha256: 'SHA256:' + 'e'.repeat(43),
      remote_platform: 'windows',
      remote_root: 'C:/Users/atk/.crossnode',
      remote_node: 'C:/Program Files/nodejs/node.exe',
    });
    let capturedCommand = '';
    let capturedStdin = '';
    const nodes = {
      config: () => config,
      ensureConnected: async () => config,
      exec: async (_id: string, command: string) => {
        capturedCommand = command;
        const chunks: Buffer[] = [];
        const ch = new Duplex({
          read() {},
          write(chunk: Buffer, _enc, done) {
            chunks.push(Buffer.from(chunk));
            done();
          },
          final(done) {
            capturedStdin = Buffer.concat(chunks).toString('utf8');
            done();
            queueMicrotask(() => {
              ch.emit('data', Buffer.from(JSON.stringify({ ok: true, state: 'stopped_or_exiting' }) + '\n'));
              ch.emit('close', 0);
            });
          },
        }) as Duplex & { stderr: PassThrough; close: () => void };
        ch.stderr = new PassThrough();
        ch.close = () => ch.destroy();
        return ch as unknown as ClientChannel;
      },
    } as unknown as Nodes;

    const result = await retireRemoteDurableRuntime({
      nodes,
      record: {
        node_id: 'win-retire',
        node_runtime_hash: nodeRuntimeHash(config),
        project_id: 'proj-1',
        runtime_directory: 'C:/Users/atk/.crossnode/runtime-1',
        runner: 'C:/Users/atk/.crossnode/crossnode-persistent-session.mjs',
        mcpScript: 'C:/Users/atk/.crossnode/crossnode-mcp.mjs',
        lease_sha256: 'a'.repeat(64),
      },
      sessionId: 'sess-1',
      cursor: { seq: 1, offset: 10 },
      verifyStopped: async () => ({ stopped: true }),
    });
    assert.deepEqual(result, { stopped: true });
    assert.ok(
      capturedCommand.length < 3500,
      `Expected Windows retirement command < 3500 chars (well under cmd.exe 8191 limit), got ${capturedCommand.length}`,
    );
    const split = capturedStdin.indexOf('\n');
    assert.ok(split > 0, 'framed Windows retirement stdin should begin with JSON args header line');
    const framedArgs = JSON.parse(capturedStdin.slice(0, split));
    assert.equal(framedArgs[0], '-');
    assert.equal(typeof framedArgs[1], 'string');
    assert.equal(capturedStdin.slice(split + 1), remoteDurableIdleRetireScript);
    assert.ok(
      remoteDurableIdleRetireScript.includes('.ToFileTime()'),
      'WMI CreationDate conversion must use .ToFileTime(), not .ToFileTimeUtc()',
    );

    // Verify WMI ManagementDateTimeConverter.ToDateTime(...).ToFileTime() matches Process.StartTime.ToFileTimeUtc() within 1s.
    const ps = path.win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const out = execFileSync(
      ps,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ProgressPreference='SilentlyContinue';$p=[Diagnostics.Process]::GetProcessById(${process.pid});$a=$p.StartTime.ToFileTimeUtc();$s=[wmisearcher]('SELECT CreationDate FROM Win32_Process WHERE ProcessId=${process.pid}');$rows=@($s.Get());$b=[Management.ManagementDateTimeConverter]::ToDateTime($rows[0].CreationDate).ToFileTime();Write-Output "$a|$b"`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    ).trim();
    const [directTicks, wmiTicks] = out.split('|');
    assert.match(directTicks, /^\d+$/);
    assert.match(wmiTicks, /^\d+$/);
    const diff = BigInt(directTicks) - BigInt(wmiTicks);
    assert.ok(
      diff >= -10000000n && diff <= 10000000n,
      `Expected WMI .ToFileTime() within 1s of StartTime.ToFileTimeUtc(), diff=${diff}`,
    );
  },
);
