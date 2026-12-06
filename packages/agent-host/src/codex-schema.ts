import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

export interface CodexSchemaOptions {
  executable: string;
  executableArgs?: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

type Schema = { properties?: Record<string, unknown>; definitions?: Record<string, any> };
export interface CodexAppServerSchema {
  client: unknown;
  resume: Schema | null;
  fork: Schema | null;
  turn: Schema | null;
  compact: Schema | null;
  goal: Schema | null;
  threadList?: Schema | null;
  threadSettingsUpdate?: Schema | null;
}

const checks = new Map<string, Promise<CodexAppServerSchema>>();

/** The generated schema describes the selected executable, not a user's thread.
 * Share its single read across fork, tools and controls. Cancelling one caller
 * abandons only that wait; failed probes are not cached as missing capabilities. */
export async function readCodexAppServerSchema(options: CodexSchemaOptions): Promise<CodexAppServerSchema> {
  options.signal?.throwIfAborted();
  const fingerprint = async (value: string) => {
    const resolved = path.resolve(options.cwd, value);
    const stat = await fs.stat(resolved).catch(() => null);
    return stat ? [resolved, stat.mtimeMs, stat.size] : value;
  };
  const key = JSON.stringify([await fingerprint(options.executable),
    await Promise.all((options.executableArgs ?? []).map(fingerprint)),
    path.isAbsolute(options.executable) ? undefined : options.cwd,
    options.env.PATH ?? options.env.Path]);
  options.signal?.throwIfAborted();
  let checking = checks.get(key);
  if (!checking) {
    checking = (async () => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-schema-'));
      try {
        await new Promise<void>((resolve, reject) => execFile(options.executable,
          [...(options.executableArgs ?? []), 'app-server', 'generate-json-schema', '--experimental', '--out', directory],
          { cwd: options.cwd, env: options.env, windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
          error => error ? reject(error) : resolve()));
        const read = async (name: string, optional = false) => {
          try { return JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')); }
          catch (error) {
            if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
          }
        };
        const [client, resume, fork, turn, compact, goal, threadList, threadSettingsUpdate] = await Promise.all([
          read('ClientRequest.json'), read('v2/ThreadResumeParams.json', true),
          read('v2/ThreadForkParams.json', true), read('v2/TurnStartParams.json', true),
          read('v2/ThreadCompactStartParams.json', true), read('v2/ThreadGoalSetParams.json', true),
          read('v2/ThreadListParams.json', true), read('v2/ThreadSettingsUpdateParams.json', true),
        ]);
        return { client, resume, fork, turn, compact, goal, threadList, threadSettingsUpdate };
      } finally {
        const resolved = await fs.realpath(directory);
        if (path.dirname(resolved) === await fs.realpath(os.tmpdir()) &&
            path.basename(resolved).startsWith('crossnode-codex-schema-'))
          await fs.rm(resolved, { recursive: true, force: true });
      }
    })();
    checks.set(key, checking);
    void checking.catch(() => { if (checks.get(key) === checking) checks.delete(key); });
  }
  if (!options.signal) return checking;
  const signal = options.signal;
  return new Promise<CodexAppServerSchema>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Codex schema query was cancelled.'));
    signal.addEventListener('abort', abort, {once:true});
    if (signal.aborted) abort();
    void checking!.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
