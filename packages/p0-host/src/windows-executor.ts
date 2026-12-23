import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fail } from '../../contracts/src/index.ts';
import type { WindowsSandboxArgs } from './sandbox.ts';

export const windowsExecutorPath = fileURLToPath(
  new URL('../../../dist/native/crossnode-executor.exe', import.meta.url),
);
export const DEFAULT_WINDOWS_JOB_MAX_PROCESSES = '1024';

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const direct = env[key];
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();
  const target = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === target && typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

/**
 * Forward Job Object resource limits from the Host environment to the Windows supervisor
 * (since `commandEnvironment()` intentionally strips `CROSSNODE_*`), defaulting the active
 * process limit to 1024 instead of the native binary's legacy 128. Explicit values in
 * `callerEnv` always take precedence.
 */
export function buildWindowsSupervisorEnv(
  callerEnv: NodeJS.ProcessEnv,
  hostEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const supervisorEnv: NodeJS.ProcessEnv = { ...callerEnv };
  const callerMaxProcesses = readEnvCaseInsensitive(callerEnv, 'CROSSNODE_JOB_MAX_PROCESSES');
  if (!callerMaxProcesses) {
    const hostMaxProcesses = readEnvCaseInsensitive(hostEnv, 'CROSSNODE_JOB_MAX_PROCESSES');
    const parsedHostMax = hostMaxProcesses ? Number(hostMaxProcesses) : Number.NaN;
    supervisorEnv.CROSSNODE_JOB_MAX_PROCESSES =
      Number.isInteger(parsedHostMax) && parsedHostMax >= 1
        ? String(parsedHostMax)
        : DEFAULT_WINDOWS_JOB_MAX_PROCESSES;
  }
  const callerMemoryMb = readEnvCaseInsensitive(callerEnv, 'CROSSNODE_JOB_MEMORY_LIMIT_MB');
  if (!callerMemoryMb) {
    const hostMemoryMb = readEnvCaseInsensitive(hostEnv, 'CROSSNODE_JOB_MEMORY_LIMIT_MB');
    if (hostMemoryMb) {
      supervisorEnv.CROSSNODE_JOB_MEMORY_LIMIT_MB = hostMemoryMb;
    }
  }
  return supervisorEnv;
}

export function windowsExecution(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  collect: (stream: 'stdout' | 'stderr', data: Buffer) => void,
  sandbox?: WindowsSandboxArgs,
) {
  if (!existsSync(windowsExecutorPath))
    fail(
      'INVALID_CONFIG',
      'Build the Windows executor with npm run build:native before running commands.',
    );
  const supervisorArgs: string[] = [];
  if (sandbox && sandbox.mode !== 'host_contained') {
    supervisorArgs.push('--sandbox-mode', sandbox.mode, '--sandbox-id', sandbox.sandboxId);
    for (const root of sandbox.writableRoots) {
      supervisorArgs.push('--writable-root', root);
    }
    supervisorArgs.push('--');
  }
  supervisorArgs.push(executable, ...args);
  const supervisorEnv = buildWindowsSupervisorEnv(env);
  const child: ChildProcessWithoutNullStreams = spawn(windowsExecutorPath, supervisorArgs, {
    cwd,
    env: supervisorEnv,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const result = {
    child,
    pid: null as number | null,
    exitCode: null as number | null,
    error: null as null | { code: string; message: string },
    started: false,
  };
  let pending: Buffer = Buffer.alloc(0);
  child.stdin.on('error', () => {}); // Parent can race normal supervisor completion.
  child.stdout.on('data', (chunk: Buffer) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (pending.length >= 5 && !result.error) {
      const length = pending.readUInt32LE(1);
      if (length > 8192) {
        result.error = { code: 'EXECUTOR_PROTOCOL', message: 'Invalid supervisor frame.' };
        child.stdin.end('C');
        break;
      }
      if (pending.length < length + 5) break;
      const tag = pending[0],
        body = pending.subarray(5, length + 5);
      pending = pending.subarray(length + 5);
      if (tag === 79 || tag === 69) collect(tag === 79 ? 'stdout' : 'stderr', body);
      else if (length === 4 && tag === 83 && !result.started) {
        result.pid = body.readUInt32LE(0);
        result.started = true;
      } else if (length === 4 && tag === 88 && result.started && result.exitCode === null)
        result.exitCode = body.readUInt32LE(0);
      else if (length === 4 && tag === 70)
        result.error = {
          code: 'EXECUTOR_FAILED',
          message: 'Windows supervisor error ' + body.readUInt32LE(0) + '.',
        };
      else {
        result.error = { code: 'EXECUTOR_PROTOCOL', message: 'Unexpected supervisor frame.' };
        child.stdin.end('C');
      }
    }
  });
  child.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
  return result;
}
