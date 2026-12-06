import * as fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  hasWindowsSysHelper,
  sysHelperAclCheckSync,
  sysHelperEnsurePrivateDirSync,
  sysHelperProcessIdentitySync,
} from '../../platform/src/windows-syshelper.ts';

export interface WindowsProcessIdentity {
  user_sid: string;
  start_ticks: string;
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:\/(?:[^<>:"\\|?*\x00-\x1f/]+\/)*[^<>:"\\|?*\x00-\x1f/]+$/;

export function toWirePath(value: string): string {
  return process.platform === 'win32' ? value.replaceAll('\\', '/') : value;
}

export function isCanonicalWindowsPath(value: string): boolean {
  if (typeof value !== 'string' || value.length < 3 || value.length > 1024) return false;
  const slash = value.replaceAll('\\', '/');
  if (!WINDOWS_DRIVE_PATH.test(slash)) return false;
  const parts = slash.split('/').slice(1);
  if (parts.some((part) => part === '.' || part === '..' || /[ .]$/.test(part))) return false;
  return path.win32.resolve(value).replaceAll('\\', '/').toLowerCase() === slash.toLowerCase();
}

export function samePlatformPath(left: string, right: string): boolean {
  if (process.platform === 'win32') {
    return path.win32.resolve(left).toLowerCase() === path.win32.resolve(right).toLowerCase();
  }
  return path.resolve(left) === path.resolve(right);
}

export function windowsRealPathMatches(target: string): boolean {
  const resolved = path.win32.resolve(target);
  return fs.realpathSync(resolved).toLowerCase() === resolved.toLowerCase();
}

export async function windowsRealPathMatchesAsync(target: string): Promise<boolean> {
  const resolved = path.win32.resolve(target);
  return (await fs.promises.realpath(resolved)).toLowerCase() === resolved.toLowerCase();
}

function powershellPath(): string {
  const root = process.env.SystemRoot || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function runPowerShell(script: string, timeout = 10000): { status: number | null; stdout: string } {
  const encoded = Buffer.from(
    '$ProgressPreference = \'SilentlyContinue\'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' + script,
    'utf16le',
  ).toString('base64');
  try {
    const stdout = execFileSync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { status: 0, stdout };
  } catch (error) {
    const err = error as { status?: number | null; stdout?: string | Buffer };
    return {
      status: typeof err.status === 'number' ? err.status : 1,
      stdout: typeof err.stdout === 'string' ? err.stdout : Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : '',
    };
  }
}

const ACL_CHECK_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH_BASE64__'))
$attributes = [IO.File]::GetAttributes($p)
if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 1 }
$acl = if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {
  [IO.Directory]::GetAccessControl($p)
} else { [IO.File]::GetAccessControl($p) }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($user, 'S-1-5-18', 'S-1-5-32-544')
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $entry.IdentityReference.Value -notin $allowed) { exit 1 }
}
exit 0
`;

const ENSURE_PRIVATE_DIR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH_BASE64__'))
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($user, 'S-1-5-18', 'S-1-5-32-544')
if (-not (Test-Path -LiteralPath $p)) {
  $sec = New-Object Security.AccessControl.DirectorySecurity
  $sec.SetAccessRuleProtection($true, $false)
  $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
  foreach ($sid in $allowed) {
    $id = New-Object Security.Principal.SecurityIdentifier($sid)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($id, 'FullControl', $inherit, 'None', 'Allow')
    $sec.AddAccessRule($rule)
  }
  [void][IO.Directory]::CreateDirectory($p, $sec)
}
$attributes = [IO.File]::GetAttributes($p)
if (($attributes -band [IO.FileAttributes]::Directory) -eq 0 -or ($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 1 }
$acl = [IO.Directory]::GetAccessControl($p)
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $entry.IdentityReference.Value -notin $allowed) { exit 1 }
}
exit 0
`;

export function windowsPrivateAclCheck(targetPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const resolved = path.win32.resolve(targetPath);
  if (hasWindowsSysHelper()) return sysHelperAclCheckSync([resolved]);
  const b64 = Buffer.from(resolved, 'utf8').toString('base64');
  return runPowerShell(ACL_CHECK_SCRIPT.replace('__PATH_BASE64__', b64)).status === 0;
}

export function windowsPrivateAclCheckMany(targetPaths: string[]): boolean {
  if (process.platform !== 'win32' || targetPaths.length === 0) return false;
  const resolved = targetPaths.map((p) => path.win32.resolve(p));
  if (hasWindowsSysHelper()) return sysHelperAclCheckSync(resolved);
  const payload = Buffer.from(JSON.stringify(resolved), 'utf8').toString('base64');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($user, 'S-1-5-18', 'S-1-5-32-544')
foreach ($p in $paths) {
  $attributes = [IO.File]::GetAttributes($p)
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 1 }
  $acl = if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {
    [IO.Directory]::GetAccessControl($p)
  } else { [IO.File]::GetAccessControl($p) }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
  foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $entry.IdentityReference.Value -notin $allowed) { exit 1 }
  }
}
exit 0
`;
  return runPowerShell(script).status === 0;
}

export function windowsEnsurePrivateDirectory(directoryPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const resolved = path.win32.resolve(directoryPath);
  if (hasWindowsSysHelper()) return sysHelperEnsurePrivateDirSync(resolved);
  const b64 = Buffer.from(resolved, 'utf8').toString('base64');
  return runPowerShell(ENSURE_PRIVATE_DIR_SCRIPT.replace('__PATH_BASE64__', b64)).status === 0;
}

let cachedSelfIdentity: WindowsProcessIdentity | undefined;

export function windowsCurrentProcessIdentity(): WindowsProcessIdentity {
  if (cachedSelfIdentity) return cachedSelfIdentity;
  if (hasWindowsSysHelper()) {
    try {
      const id = sysHelperProcessIdentitySync(process.pid);
      if (id.alive && typeof id.user_sid === 'string' && id.user_sid && typeof id.start_ticks === 'string' && /^\d+$/.test(id.start_ticks)) {
        cachedSelfIdentity = { user_sid: id.user_sid, start_ticks: id.start_ticks };
        return cachedSelfIdentity;
      }
    } catch {
      /* Fall back to PowerShell if helper query fails unexpectedly. */
    }
  }
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$p = [Diagnostics.Process]::GetProcessById(${process.pid})
$u = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
Write-Output ("$u|" + $p.StartTime.ToFileTimeUtc())
`;
  const res = runPowerShell(script);
  if (res.status !== 0) {
    throw Object.assign(new Error('Failed to read Windows process identity.'), { code: 'RUNTIME_OWNER_UNVERIFIED' });
  }
  const [user_sid, start_ticks] = res.stdout.trim().split('|');
  if (!user_sid || !/^\d+$/.test(start_ticks ?? '')) {
    throw Object.assign(new Error('Invalid Windows process identity.'), { code: 'RUNTIME_OWNER_UNVERIFIED' });
  }
  cachedSelfIdentity = { user_sid, start_ticks };
  return cachedSelfIdentity;
}

export function windowsProcessAliveFast(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    throw error;
  }
}

export function windowsStartTicksMatch(expectedStart: string, directStart: string, wmiStart: string): boolean {
  if (!/^\d+$/.test(expectedStart)) return false;
  if (/^\d+$/.test(directStart)) return directStart === expectedStart;
  if (/^\d+$/.test(wmiStart)) {
    const diff = BigInt(wmiStart) - BigInt(expectedStart);
    return diff >= -10_000_000n && diff <= 10_000_000n;
  }
  return false;
}

export function windowsProcessAlive(owner: { pid?: unknown; start_ticks?: unknown; user_sid?: unknown }): boolean {
  if (!owner || !Number.isSafeInteger(owner.pid) || (owner.pid as number) < 1) return false;
  const pid = owner.pid as number;
  if (!windowsProcessAliveFast(pid)) return false;
  const expectedStart = typeof owner.start_ticks === 'string' && /^\d+$/.test(owner.start_ticks) ? owner.start_ticks : undefined;
  const expectedSid = typeof owner.user_sid === 'string' && owner.user_sid.startsWith('S-1-') ? owner.user_sid : undefined;
  const selfSid = windowsCurrentProcessIdentity().user_sid;
  if (expectedSid && expectedSid !== selfSid) return false;
  if (hasWindowsSysHelper()) {
    try {
      const info = sysHelperProcessIdentitySync(pid);
      if (!info.alive) return false;
      const actualStart = typeof info.start_ticks === 'string' ? info.start_ticks : '';
      const actualSid = typeof info.user_sid === 'string' ? info.user_sid : '';
      if (expectedStart && !windowsStartTicksMatch(expectedStart, actualStart, '')) return false;
      if (actualSid && actualSid !== (expectedSid ?? selfSid)) return false;
      return true;
    } catch {
      return false;
    }
  }
  const script = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $p = [Diagnostics.Process]::GetProcessById(${pid})
} catch [ArgumentException] {
  Write-Output 'DEAD'
  exit 0
}
$st = ''
try {
  $st = [string]$p.StartTime.ToFileTimeUtc()
} catch {}
$wmiSt = ''
$sid = ''
$wmiFound = $false
try {
  $searcher = [wmisearcher]"SELECT CreationDate,Handle FROM Win32_Process WHERE ProcessId=${pid}"
  foreach ($proc in $searcher.Get()) {
    $wmiFound = $true
    if ($proc['CreationDate']) {
      try {
        $wmiSt = [string][Management.ManagementDateTimeConverter]::ToDateTime([string]$proc['CreationDate']).ToFileTime()
      } catch {}
    }
    try {
      $own = $proc.InvokeMethod('GetOwnerSid', $null, $null)
      if ($own -and $own['ReturnValue'] -eq 0 -and $own['Sid']) { $sid = [string]$own['Sid'] }
    } catch {}
    break
  }
} catch {}
if (-not $st -and -not $wmiFound) {
  Write-Output 'DEAD'
} else {
  Write-Output ("ALIVE|$st|$wmiSt|$sid")
}
`;
  const res = runPowerShell(script);
  if (res.status !== 0) return false;
  const line = res.stdout.trim();
  if (!line.startsWith('ALIVE|')) return false;
  const [, actualStart = '', wmiStart = '', actualSid = ''] = line.split('|');
  if (expectedStart && !windowsStartTicksMatch(expectedStart, actualStart, wmiStart)) return false;
  if (actualSid && actualSid !== (expectedSid ?? selfSid)) return false;
  return true;
}

export async function scanWindowsRuntimeProcesses(
  input: { runtime_directory: string; dsh_home?: string },
  selfPid: number,
): Promise<boolean> {
  const dirWin = path.win32.resolve(input.runtime_directory);
  const bootstrapWin = path.win32.join(dirWin, 'runtime-bootstrap.json');
  const bootstrapPosix = bootstrapWin.replaceAll('\\', '/');
  const dshWin = input.dsh_home ? path.win32.resolve(input.dsh_home) : '';
  const dshPosix = dshWin.replaceAll('\\', '/');
  const payload = Buffer.from(
    JSON.stringify({ selfPid, needles: [bootstrapWin, bootstrapPosix, ...(dshWin ? [dshWin, dshPosix] : [])].map((v) => v.toLowerCase()) }),
    'utf8',
  ).toString('base64');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$cfg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json
$selfSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$found = $false
$searcher = [wmisearcher]'SELECT ProcessId,CommandLine,Handle FROM Win32_Process'
foreach ($proc in $searcher.Get()) {
  if ([int64]$proc['ProcessId'] -eq [int64]$cfg.selfPid) { continue }
  $cmd = [string]$proc['CommandLine']
  if (-not $cmd) { continue }
  $lower = $cmd.ToLowerInvariant()
  $matched = $false
  foreach ($n in $cfg.needles) {
    if ($lower.Contains($n)) { $matched = $true; break }
  }
  if (-not $matched) { continue }
  $sid = ''
  try {
    $own = $proc.InvokeMethod('GetOwnerSid', $null, $null)
    if ($own -and $own['ReturnValue'] -eq 0 -and $own['Sid']) { $sid = [string]$own['Sid'] }
  } catch {}
  if (-not $sid -or $sid -eq $selfSid) { $found = $true; break }
}
if ($found) { Write-Output 'RUNNING' } else { Write-Output 'STOPPED' }
`;
  const res = runPowerShell(script, 15000);
  if (res.status !== 0) throw new Error('Windows runtime process scan failed.');
  return res.stdout.trim() === 'RUNNING';
}

export function atomicRenameSync(from: string, to: string): void {
  if (process.platform !== 'win32') {
    fs.renameSync(from, to);
    return;
  }
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < 5) {
        Atomics.wait(sleeper, 0, 0, 15 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
}

function quoteWinArg(value: string): string {
  if (value.length === 0) return '""';
  if (!/[\s"]/.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

export interface WindowsDaemonLogon {
  username: string;
  domain: string | null;
  password: string;
  helperHash: string;
  compileB64: string;
}

function validHelperExe(target: string): boolean {
  try {
    const s = fs.lstatSync(target);
    return s.isFile() && !s.isSymbolicLink() && s.size > 0;
  } catch {
    return false;
  }
}

function ensureWindowsLogonHelperExe(helperHash: string, compileB64: string): string | null {
  if (!/^[a-f0-9]{16}$/.test(helperHash) || !compileB64) return null;
  const dir = path.win32.join(os.homedir(), '.crossnode-logon-helper');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ds = fs.lstatSync(dir);
    if (!ds.isDirectory() || ds.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  const exe = path.win32.join(dir, 'crossnode-win-logon-' + helperHash + '.exe');
  try {
    const ex = fs.lstatSync(exe);
    if (ex.isFile() && !ex.isSymbolicLink() && ex.size > 0) return exe;
    if (ex.isSymbolicLink() || ex.isDirectory()) return null;
    try { fs.unlinkSync(exe); } catch { return null; }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') return null;
  }
  const tmp = path.win32.join(
    dir,
    'crossnode-win-logon-' + helperHash + '.' + process.pid + '.' + randomBytes(4).toString('hex') + '.tmp.exe',
  );
  try {
    const res = spawnSync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', compileB64],
      {
        env: { ...process.env, CROSSNODE_LOGON_OUT: tmp },
        stdio: 'ignore',
        windowsHide: true,
        timeout: 20000,
      },
    );
    if (res.status === 0 && validHelperExe(tmp)) {
      try { fs.renameSync(tmp, exe); } catch { try { fs.unlinkSync(tmp); } catch {} }
      const currentName = 'crossnode-win-logon-' + helperHash + '.exe';
      try {
        for (const entry of fs.readdirSync(dir)) {
          if (entry !== currentName && /^crossnode-win-logon-[a-f0-9]{16}\.exe$/i.test(entry)) {
            try { fs.unlinkSync(path.win32.join(dir, entry)); } catch {}
          }
        }
      } catch {}
    } else {
      try { fs.unlinkSync(tmp); } catch {}
    }
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
  }
  return validHelperExe(exe) ? exe : null;
}

function wmiCreateHiddenProcess(commandLine: string, currentDirectory: string | null, budgetMs: number): { rv: string; pid: string } {
  const cmdB64 = Buffer.from(commandLine, 'utf8').toString('base64');
  const dirExpr = currentDirectory
    ? `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(currentDirectory, 'utf8').toString('base64')}'))`
    : '$null';
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$cmd = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cmdB64}'))
$dir = ${dirExpr}
$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance()
$startup.ShowWindow = 0
$r = ([wmiclass]'Win32_Process').Create($cmd, $dir, $startup)
Write-Output ("$($r.ReturnValue)|$($r.ProcessId)")
`;
  const res = runPowerShell(script, budgetMs);
  if (res.status !== 0) return { rv: '', pid: '' };
  const [rv = '', pid = ''] = res.stdout.trim().split('|');
  return { rv, pid };
}

async function launchViaWmiLogonPipe(
  helperExe: string,
  commandLine: string,
  logon: WindowsDaemonLogon,
  budgetMs: number,
): Promise<number | null> {
  const shortName = 'crossnode-logon-' + randomBytes(16).toString('hex');
  const fullPipe = '\\\\.\\pipe\\' + shortName;
  const timeoutMs = Math.max(4000, Math.min(12000, budgetMs));

  return await new Promise<number | null>((resolve) => {
    let settled = false;
    let activeSocket: net.Socket | undefined;
    const server = net.createServer((sock) => {
      if (settled || activeSocket) {
        sock.destroy();
        return;
      }
      activeSocket = sock;
      try { server.close(); } catch {}
      const chunks: Buffer[] = [];
      let total = 0;
      sock.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > 1024) {
          sock.destroy();
          done(null);
          return;
        }
        chunks.push(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.includes('\n')) {
          const line = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
          const match = /^OK:(\d+)$/.exec(line);
          sock.end();
          done(match ? Number(match[1]) : null);
        }
      });
      sock.on('error', () => done(null));
      sock.once('end', () => {
        const line = Buffer.concat(chunks).toString('utf8').split(/\r?\n/, 1)[0]?.trim() ?? '';
        const match = /^OK:(\d+)$/.exec(line);
        done(match ? Number(match[1]) : null);
      });
      sock.write(
        JSON.stringify({
          u: logon.username,
          d: logon.domain,
          p: logon.password,
          cmd: commandLine,
          cwd: null,
        }) + '\n',
      );
    });
    server.maxConnections = 1;

    const timer = setTimeout(() => done(null), timeoutMs);
    const done = (pid: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { activeSocket?.destroy(); } catch {}
      try { server.close(); } catch {}
      resolve(pid && pid > 0 ? pid : null);
    };

    server.once('error', () => done(null));
    server.listen(fullPipe, () => {
      const wmiCmd = [helperExe, '--pipe', shortName].map(quoteWinArg).join(' ');
      const { rv, pid } = wmiCreateHiddenProcess(wmiCmd, null, Math.min(8000, timeoutMs));
      if (rv !== '0' || !/^\d+$/.test(pid)) {
        done(null);
      }
    });
  });
}

export async function spawnWindowsDetachedDaemon(options: {
  executable: string;
  root: string;
  version: string;
  binding: string;
  directory: string;
  deadline: number;
  logon?: WindowsDaemonLogon;
  parseReady: (value: unknown) => boolean;
  parseFailure: (value: unknown) => { code: string; phase: string } | undefined;
  controlError: (code: string) => Error & { code: string };
  fallbackSpawn: () => Promise<void>;
}): Promise<void> {
  const nonce = randomBytes(12).toString('hex');
  const specFile = path.win32.join(options.directory, 'launch-spec-' + nonce + '.json');
  const receiptFile = path.win32.join(options.directory, 'launch-receipt-' + nonce + '.json');
  const fd = fs.openSync(specFile, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ env: process.env, receipt: receiptFile }));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  const commandLine = [
    process.execPath,
    options.executable,
    '--serve',
    options.root,
    options.version,
    options.binding,
    '--launch-file',
    specFile,
  ]
    .map(quoteWinArg)
    .join(' ');

  let launchedPid = 0;
  try {
    const budget = Math.max(5000, Math.min(22000, options.deadline - Date.now()));
    if (options.logon) {
      const helperExe = ensureWindowsLogonHelperExe(options.logon.helperHash, options.logon.compileB64);
      if (helperExe) {
        const logonPid = await launchViaWmiLogonPipe(helperExe, commandLine, options.logon, budget);
        if (logonPid) launchedPid = logonPid;
      }
    }
    if (launchedPid === 0) {
      const { rv, pid: pidStr } = wmiCreateHiddenProcess(
        commandLine,
        path.win32.resolve(options.directory),
        budget,
      );
      if (rv !== '0' || !/^\d+$/.test(pidStr)) {
        try { fs.unlinkSync(specFile); } catch {}
        try { fs.unlinkSync(receiptFile); } catch {}
        await options.fallbackSpawn();
        return;
      }
      launchedPid = Number(pidStr);
    }
    while (Date.now() < options.deadline) {
      if (fs.existsSync(receiptFile)) {
        let raw: string;
        try {
          raw = fs.readFileSync(receiptFile, 'utf8');
        } catch {
          await delay(25);
          continue;
        }
        try {
          const parsed = JSON.parse(raw);
          const failure = options.parseFailure(parsed);
          if (failure && failure.phase === 'daemon_bootstrap') {
            const err = options.controlError(failure.code);
            Object.assign(err, { startupDiagnostic: failure });
            throw err;
          }
          if (options.parseReady(parsed)) return;
          throw options.controlError('CONTROL_START_FAILED');
        } catch (error) {
          if ((error as { code?: string })?.code) throw error;
          await delay(25);
          continue;
        }
      }
      if (launchedPid > 0 && !windowsProcessAliveFast(launchedPid)) {
        // Give one last read in case receipt was written right before exit.
        if (fs.existsSync(receiptFile)) continue;
        throw options.controlError('CONTROL_START_FAILED');
      }
      await delay(25);
    }
    throw options.controlError('CONTROL_CONNECT_TIMEOUT');
  } finally {
    try { fs.unlinkSync(specFile); } catch {}
    try { fs.unlinkSync(receiptFile); } catch {}
  }
}

export function spawnWindowsDirectFallback(
  executable: string,
  args: string[],
  directory: string,
): ReturnType<typeof spawn> {
  return spawn(executable, args, {
    cwd: directory,
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: process.env,
    windowsHide: true,
  });
}
