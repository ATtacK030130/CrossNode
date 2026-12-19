import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { fail } from '../../contracts/src/index.ts';
import { isPossibleProviderCommand } from '../../agent-host/src/runtime-recovery-probe.ts';
import { dshHomeProfilePrefix } from '../../agent-host/src/runtime-lease.ts';
import { windowsExecution, windowsExecutorPath } from '../../p0-host/src/windows-executor.ts';
import { isProtectedRuntime, protectedLauncherPath } from '../../platform/src/protected-runtime.ts';

type Collect = (stream: 'stdout' | 'stderr', data: Buffer) => void;
export const localAgentSupervisorPath = () =>
  process.platform === 'win32'
    ? windowsExecutorPath
    : isProtectedRuntime()
      ? protectedLauncherPath()
      : process.execPath;

/** Windows keeps its Job Object supervisor. POSIX workers own a process group
 * and monitor the parent's private stdin pipe; they close provider runtimes on
 * EOF/SIGTERM before the bounded group-kill fallback. No shell is involved. */
export function localAgentExecution(executable: string, args: string[], cwd: string,
  env: NodeJS.ProcessEnv, collect: Collect) {
  if (process.platform === 'win32') {
    const result = windowsExecution(executable, args, cwd, env, collect);
    return Object.assign(result, {
      stop() { if (!result.child.stdin.writableEnded) result.child.stdin.end('C'); } });
  }
  if (!['darwin', 'linux'].includes(process.platform) || !path.isAbsolute(executable))
    fail('UNSUPPORTED', 'Local Agent execution requires an absolute executable on a supported platform.');
  const child: ChildProcessWithoutNullStreams = spawn(executable, args, {
    cwd, env, shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const result = { child, exitCode: null as number | null,
    error: null as null | {code: string; message: string} };
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  child.stdin.on('error', () => {});
  child.stdout.on('data', (bytes: Buffer) => collect('stdout', bytes));
  child.stderr.on('data', (bytes: Buffer) => collect('stderr', bytes));
  child.once('error', () => { result.error = {code: 'EXECUTOR_FAILED', message: 'Local Agent process could not start.'}; });
  child.once('close', (code, signal) => { closed = true; clearTimeout(killTimer); result.exitCode = code ?? (signal ? 1 : null); });
  return Object.assign(result, {
    stop() {
      if (closed || !child.pid || killTimer) return;
      // EOF also shuts down a resident worker after an unplanned Host exit.
      if (!child.stdin.writableEnded) child.stdin.end();
      try { process.kill(-child.pid, 'SIGTERM'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
      killTimer = setTimeout(() => {
        // The leader can exit while a descendant still owns its output pipe.
        // close, rather than exitCode, confirms that these pipes have drained.
        if (closed || !child.pid) return;
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* An exited group needs no signal. */ }
        result.error = {code: 'EXECUTOR_FORCED_STOP', message: 'The local Agent required a forced process-group stop.'};
        // A provider may have detached into its own group. Stop waiting on its
        // inherited pipe; the coordinator separately checks worker absence and
        // retains the lease/owner record if that shutdown is unconfirmed.
        child.stdout.destroy(); child.stderr.destroy();
      }, 5000);
      killTimer.unref();
    } });
}

export type PosixRuntimeInput = { runtime_directory: string; dsh_home?: string };
export type LocalProcessIdentity = {
  pid: number;
  created_at?: string;
  start_ticks?: string;
  executable: string;
};

/** ps is queried only for the execution user's processes, without environment
 * output. An unreadable or malformed observation never proves process absence. */
export function parseMacRuntimeProcessList(output: string, input: PosixRuntimeInput, uid: number, selfPid: number) {
  let matches = 0;
  const dshProfilePrefix = input.dsh_home ? dshHomeProfilePrefix(input.dsh_home) : undefined;
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!row) throw new Error('Invalid macOS process evidence.');
    if (Number(row[1]) === selfPid || Number(row[2]) !== uid || row[3].includes('<defunct>')) continue;
    if (row[3].includes(input.runtime_directory + '/')
      || (input.dsh_home && row[3].includes(input.dsh_home))
      || (dshProfilePrefix && (row[3].includes('--profile ' + dshProfilePrefix) || row[3].includes('--profile=' + dshProfilePrefix)))) matches++;
  }
  return matches;
}

export function parseMacProcessIdentity(pid: number, created: string, executable: string): LocalProcessIdentity {
  const date = created.trim(), file = executable.trim();
  if (!Number.isInteger(pid) || pid <= 0 || !/^[A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}$/.test(date)
    || !path.posix.isAbsolute(file) || /[\x00-\x1f\x7f]/.test(file)) throw new Error('Invalid macOS process identity.');
  const timestamp = Date.parse(date + ' UTC');
  if (!Number.isFinite(timestamp)) throw new Error('Invalid macOS process creation time.');
  return {pid, created_at: new Date(timestamp).toISOString(), executable: file};
}

export async function observeMacRuntime(input: PosixRuntimeInput, pid?: number, options: {
  uid?: number; selfPid?: number; query?: (args: string[]) => Promise<string>;
} = {}) {
  const uid = options.uid ?? process.getuid?.();
  if (uid === undefined) throw new Error('The execution user is unavailable.');
  const query = options.query ?? (async args => (await promisify(execFile)('/bin/ps', args, {
    env: {...process.env, LC_ALL: 'C', TZ: 'UTC'}, timeout: 5000, maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
  })).stdout);
  // -ww avoids truncated command paths; -x includes detached/background workers.
  const table = await query(['-ww', '-axo', 'pid=,uid=,args=']);
  const matching_workers = parseMacRuntimeProcessList(table, input, uid, options.selfPid ?? process.pid);
  let supervisor: LocalProcessIdentity | null = null;
  if (pid && table.split(/\r?\n/).some(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+/);
    return match && Number(match[1]) === pid && Number(match[2]) === uid;
  })) {
    const [created, executable] = await Promise.all([
      query(['-p', String(pid), '-o', 'lstart=']), query(['-ww', '-p', String(pid), '-o', 'comm=']),
    ]);
    supervisor = parseMacProcessIdentity(pid, created, executable);
  }
  return {supervisor, matching_workers};
}

/** Extract field 22 (starttime in clock ticks since boot) from /proc/<pid>/stat. */
export function parseLinuxProcStartTicks(statText: string): string {
  const closeParen = statText.lastIndexOf(')');
  if (closeParen < 0) throw new Error('Invalid Linux /proc stat record.');
  const fields = statText.slice(closeParen + 2).trim().split(/\s+/);
  const ticks = fields[19];
  if (!ticks || !/^\d+$/.test(ticks)) throw new Error('Invalid Linux process start ticks.');
  return ticks;
}

function linuxCommandMatchesRuntime(command: string, input: PosixRuntimeInput, dshProfilePrefix?: string): boolean {
  const args = command.split('\0');
  return args.some((arg, index) => {
    const value = arg.startsWith('-') && arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : arg;
    return value === input.runtime_directory || value.startsWith(input.runtime_directory + '/') ||
      (!!input.dsh_home && (value === input.dsh_home || value.startsWith(input.dsh_home + '/'))) ||
      (!!dshProfilePrefix && (arg === '--profile' ? args[index + 1]?.startsWith(dshProfilePrefix)
        : arg.startsWith('--profile=' + dshProfilePrefix)));
  });
}

type LinuxProcIo = {
  readdir(dir: string): Promise<string[]>;
  stat(target: string): Promise<{ uid: number }>;
  readFile(target: string, encoding: 'utf8'): Promise<string>;
  readlink(target: string): Promise<string>;
};

const linuxProcessGone = (error: unknown) => ['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException)?.code ?? '');

/** A just-spawned child is known: startup does not need to read every process's argv. */
export async function linuxSupervisorIdentity(pid: number, io: LinuxProcIo = fs, procRoot = '/proc'): Promise<LocalProcessIdentity | null> {
  const dir = path.posix.join(procRoot, String(pid));
  try {
    const [stat, executable] = await Promise.all([
      io.readFile(path.posix.join(dir, 'stat'), 'utf8'), io.readlink(path.posix.join(dir, 'exe')),
    ]);
    if (!path.posix.isAbsolute(executable)) throw new Error('Invalid Linux process executable.');
    return { pid, start_ticks: parseLinuxProcStartTicks(stat), executable };
  } catch (error) {
    if (linuxProcessGone(error)) return null;
    throw error;
  }
}

/** Observe local Linux workers and supervisor identity via /proc without spawning a shell. */
export async function observeLinuxRuntime(
  input: PosixRuntimeInput,
  pid?: number,
  options: { uid?: number; selfPid?: number; procRoot?: string; io?: LinuxProcIo } = {},
): Promise<{ supervisor: LocalProcessIdentity | null; matching_workers: number }> {
  const uid = options.uid ?? process.getuid?.();
  if (uid === undefined) throw new Error('The execution user is unavailable.');
  const selfPid = options.selfPid ?? process.pid;
  const procRoot = options.procRoot ?? '/proc';
  const io = options.io ?? fs;
  const dshProfilePrefix = input.dsh_home ? dshHomeProfilePrefix(input.dsh_home) : undefined;
  const entries = await io.readdir(procRoot);
  let matching_workers = 0;
  let supervisor: LocalProcessIdentity | null = null;
  for (const name of entries) {
    if (!/^\d+$/.test(String(name))) continue;
    const entryPid = Number(name);
    if (entryPid === selfPid) continue;
    const procDir = path.posix.join(procRoot, String(name));
    try {
      const stat = await io.stat(procDir);
      if (stat.uid !== uid) continue;
      const cmdline = await io.readFile(path.posix.join(procDir, 'cmdline'), 'utf8');
      if (entryPid === pid) supervisor = await linuxSupervisorIdentity(pid, io, procRoot);
      if (cmdline.length) {
        if (linuxCommandMatchesRuntime(cmdline, input, dshProfilePrefix)) {
          matching_workers++;
          continue;
        }
        // A detached provider can inherit only the private runtime cwd, not
        // bootstrap arguments. Do not mistake a sibling directory for this one.
        const cwd = await io.readlink(path.posix.join(procDir, 'cwd')).catch(error => {
          // Non-dumpable desktop daemons may deny cwd access even to the same
          // user. Only skip after checking argv and excluding provider workers.
          const code = (error as NodeJS.ErrnoException).code;
          if (entryPid !== pid && (code === 'EACCES' || code === 'EPERM') && !isPossibleProviderCommand(cmdline)) return '';
          throw error;
        });
        if (cwd === input.runtime_directory || cwd.startsWith(input.runtime_directory + '/')) matching_workers++;
      }
    } catch (error) {
      if (linuxProcessGone(error)) continue;
      // An unreadable same-user cmdline is not evidence of absence.
      throw error;
    }
  }
  return { supervisor, matching_workers };
}

export async function observePosixRuntime(input: PosixRuntimeInput, pid?: number) {
  if (process.platform === 'darwin') return observeMacRuntime(input, pid);
  if (process.platform === 'linux') return observeLinuxRuntime(input, pid);
  throw new Error('POSIX runtime process evidence is unavailable on this platform.');
}
