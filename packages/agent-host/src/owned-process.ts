import {execFile} from 'node:child_process';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import path from 'node:path';

export interface TerminateOwnedOptions {
  /**
   * When > 0, close stdin first and wait up to `gracefulMs` for the child to exit
   * cleanly (e.g. so Claude CLI can finish flushing an in-flight OAuth token refresh
   * to `.credentials.json`) before escalating to forceful termination.
   */
  gracefulMs?: number;
  signal?: AbortSignal;
}

export async function terminateOwned(
  child: ChildProcessWithoutNullStreams,
  options?: TerminateOwnedOptions,
): Promise<void> {
  if (!child.pid) {
    child.stdin.destroy();
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    child.stdin.destroy();
    return;
  }
  const gracefulMs = options?.gracefulMs ?? 0;
  if (gracefulMs > 0 && !options?.signal?.aborted) {
    try {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) {
        child.stdin.end();
      }
    } catch {
      /* Stdin already closed. */
    }
    const exited = await new Promise<boolean>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(true);
        return;
      }
      let settled = false;
      const done = (value: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        child.off('exit', onExit);
        child.off('close', onExit);
        resolve(value);
      };
      const onExit = () => done(true);
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(false), gracefulMs);
      timer.unref?.();
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      child.once('exit', onExit);
      child.once('close', onExit);
    });
    if (exited || child.exitCode !== null || child.signalCode !== null) {
      child.stdin.destroy();
      return;
    }
  }
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* Already gone. */
    }
    child.stdin.destroy();
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    child.stdin.destroy();
    return;
  }
  const system = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (system) {
    await new Promise<void>((resolve) =>
      execFile(
        path.join(system, 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 2000, maxBuffer: 8192 },
        () => resolve(),
      ),
    );
  }
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* Already gone. */
    }
  }
  // Keep the parent alive until its owned tree has been terminated. Closing
  // stdin first races app-server exit and leaves inherited child pipes open.
  child.stdin.destroy();
}

