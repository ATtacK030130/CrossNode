import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { classifyGrokRpcError, classifyGrokText } from './grok-diagnostics.ts';
import { terminateOwned } from './owned-process.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const MAX_FRAME_BYTES = 1024 * 1024;

export interface GrokAcpProbeOptions {
  executable: string;
  executableArgs?: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  readUsage?: boolean;
}

export interface GrokAcpProbeResult {
  initialized: boolean;
  signedIn: boolean;
  authMeta?: ObjectValue;
  usage?: ObjectValue;
  authError?: string | null;
  protocolError?: string | null;
  enoent?: boolean;
  stderrText: string;
}

/**
 * Lightweight one-shot Grok ACP stdio probe (`initialize` -> `authenticate` -> optional `_x.ai/account/usage`).
 * Works across both `[unified]` and `[stable]` Grok CLI channels when CLI subcommands (`whoami`, `usage --json`)
 * are missing or differ across releases.
 */
export async function probeGrokAcp(options: GrokAcpProbeOptions): Promise<GrokAcpProbeResult> {
  const { executable, executableArgs = [], env, signal, readUsage = false } = options;
  if (signal?.aborted) {
    return { initialized: false, signedIn: false, protocolError: 'CANCELLED', stderrText: '' };
  }
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 20_000, 3_000), 45_000);
  const probeEnv: NodeJS.ProcessEnv = {
    ...env,
    GROK_CLAUDE_MCPS_ENABLED: 'false',
    GROK_CURSOR_MCPS_ENABLED: 'false',
    GROK_CLAUDE_HOOKS_ENABLED: 'false',
    GROK_CLAUDE_SKILLS_ENABLED: 'false',
  };

  let tempRoot: string | undefined;
  try {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-grok-probe-'));
    return await new Promise<GrokAcpProbeResult>((resolve) => {
      let settled = false;
      let nextId = 1;
      let stderrText = '';
      let buffer = '';
      let bytes = 0;
      const decoder = new StringDecoder('utf8');
      const pending = new Map<
        number,
        { resolve: (value: unknown) => void; reject: (err: unknown) => void }
      >();

      const child = spawn(
        executable,
        [...executableArgs, 'agent', '--no-leader', 'stdio'],
        {
          cwd: tempRoot,
          env: probeEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        },
      );

      const finish = (result: GrokAcpProbeResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        for (const entry of pending.values()) entry.reject(new Error('closed'));
        pending.clear();
        void terminateOwned(child, { gracefulMs: 1000 })
          .catch(() => undefined)
          .finally(() => resolve(result));
      };

      const onAbort = () =>
        finish({ initialized: false, signedIn: false, protocolError: 'CANCELLED', stderrText });
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        const classified = classifyGrokText(stderrText);
        finish({
          initialized: false,
          signedIn: false,
          authError: classified,
          protocolError: classified ?? 'ACP_PROBE_TIMEOUT',
          stderrText,
        });
      }, timeoutMs);

      const request = (method: string, params: ObjectValue) =>
        new Promise<unknown>((res, rej) => {
          const id = nextId++;
          pending.set(id, { resolve: res, reject: rej });
          try {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
          } catch (err) {
            pending.delete(id);
            rej(err);
          }
        });

      child.stdin.on('error', () => {
        finish({
          initialized: false,
          signedIn: false,
          protocolError: 'ACP_STDIN_ERROR',
          stderrText,
        });
      });

      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrText.length < 16_384) stderrText += chunk.toString('utf8');
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        finish({
          initialized: false,
          signedIn: false,
          enoent: err?.code === 'ENOENT',
          protocolError: err?.code === 'ENOENT' ? 'EXECUTABLE_NOT_FOUND' : 'SPAWN_ERROR',
          stderrText,
        });
      });

      child.on('exit', () => {
        if (!settled) {
          const classified = classifyGrokText(stderrText);
          finish({
            initialized: false,
            signedIn: false,
            authError: classified,
            protocolError: classified ?? 'ACP_EXITED',
            stderrText,
          });
        }
      });

      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_FRAME_BYTES * 4) {
          finish({
            initialized: false,
            signedIn: false,
            protocolError: 'ACP_FRAME_LIMIT',
            stderrText,
          });
          return;
        }
        buffer += decoder.write(chunk);
        if (buffer.length > MAX_FRAME_BYTES) {
          finish({
            initialized: false,
            signedIn: false,
            protocolError: 'ACP_FRAME_LIMIT',
            stderrText,
          });
          return;
        }
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          let frame: unknown;
          try {
            frame = JSON.parse(line);
          } catch {
            continue;
          }
          if (!record(frame) || typeof frame.id !== 'number') continue;
          const entry = pending.get(frame.id);
          if (!entry) continue;
          pending.delete(frame.id);
          if (record(frame.error)) entry.reject(frame.error);
          else entry.resolve(frame.result);
        }
      });

      void (async () => {
        const init = await request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'crossnode_grok_probe', version: '1.0.0' },
        });
        if (!record(init) || init.protocolVersion !== 1) {
          finish({
            initialized: false,
            signedIn: false,
            protocolError: 'ACP_PROTOCOL_UNSUPPORTED',
            stderrText,
          });
          return;
        }

        const methodId = probeEnv.XAI_API_KEY?.trim() ? 'xai.api_key' : 'cached_token';
        let authMeta: ObjectValue | undefined;
        try {
          const auth = await request('authenticate', { methodId, _meta: { headless: true } });
          if (record(auth) && record(auth._meta)) authMeta = auth._meta;
        } catch (authCause) {
          const authError =
            classifyGrokRpcError(authCause) ?? classifyGrokText(stderrText) ?? 'AUTH_FAILED';
          finish({
            initialized: true,
            signedIn: false,
            authError,
            stderrText,
          });
          return;
        }

        let usage: ObjectValue | undefined;
        if (readUsage) {
          try {
            const rawUsage = await request('_x.ai/account/usage', {});
            if (record(rawUsage)) usage = rawUsage;
          } catch {
            // Optional: older builds or API-key auth may not support _x.ai/account/usage.
          }
        }

        finish({
          initialized: true,
          signedIn: true,
          ...(authMeta ? { authMeta } : {}),
          ...(usage ? { usage } : {}),
          stderrText,
        });
      })().catch((cause: unknown) => {
        if (settled) return;
        const classified = classifyGrokRpcError(cause) ?? classifyGrokText(stderrText);
        finish({
          initialized: false,
          signedIn: false,
          authError: classified,
          protocolError: classified ?? 'ACP_PROBE_FAILED',
          stderrText,
        });
      });
    });
  } catch {
    return {
      initialized: false,
      signedIn: false,
      protocolError: signal?.aborted ? 'CANCELLED' : 'ACP_PROBE_UNAVAILABLE',
      stderrText: '',
    };
  } finally {
    if (tempRoot) {
      await fs
        .rm(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => {});
    }
  }
}
