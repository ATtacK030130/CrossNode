import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fail } from '../../contracts/src/index.ts';
import type { WindowsSandboxArgs } from './sandbox.ts';

export const windowsExecutorPath = fileURLToPath(
  new URL('../../../dist/native/crossnode-executor.exe', import.meta.url),
);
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
  const child: ChildProcessWithoutNullStreams = spawn(windowsExecutorPath, supervisorArgs, {
    cwd,
    env,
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
