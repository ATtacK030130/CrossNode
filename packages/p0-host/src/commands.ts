import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import type { CommandProfile } from '../../contracts/src/index.ts';
import { fail, publicError } from '../../contracts/src/index.ts';
import type { Store } from './store.ts';
import { windowsExecution } from './windows-executor.ts';
import type { NodeCommandProfile } from './node-command.ts';
import {
  buildSandboxErrorHint,
  preparePosixSandbox,
  prepareWindowsSandbox,
  type SandboxPolicy,
  type SandboxReceipt,
} from './sandbox.ts';

const SAFE_COMMAND_ENV_KEYS = new Set([
  // Core OS & shells
  'path',
  'systemroot',
  'systemdrive',
  'windir',
  'comspec',
  'pathext',
  'temp',
  'tmp',
  'tmpdir',
  'os',
  'processor_architecture',
  'number_of_processors',
  // User profile, terminal & locale
  'home',
  'userprofile',
  'homedrive',
  'homepath',
  'appdata',
  'localappdata',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'programw6432',
  'commonprogramfiles',
  'commonprogramfiles(x86)',
  'commonprogramw6432',
  'user',
  'username',
  'logname',
  'shell',
  'term',
  'colorterm',
  'lang',
  'language',
  'tz',
  // Proxy settings
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  // TLS / CA bundles
  'ssl_cert_file',
  'ssl_cert_dir',
  'node_extra_ca_certs',
  // Toolchains & runtime managers
  'java_home',
  'gopath',
  'goroot',
  'goproxy',
  'goprivate',
  'gocache',
  'gomodcache',
  'cuda_path',
  'cuda_visible_devices',
  'conda_prefix',
  'conda_default_env',
  'virtual_env',
  'pythonutf8',
  'pythonioencoding',
  'cargo_home',
  'rustup_home',
  'android_home',
  'android_sdk_root',
  'dotnet_root',
  'pnpm_home',
]);

const SAFE_COMMAND_ENV_PREFIXES = ['lc_', 'xdg_', 'nvm_'] as const;
const CUDA_PATH_VERSION_PATTERN = /^cuda_path_v[0-9][0-9._-]*$/;
const BLOCKED_COMMAND_ENV_KEYS = new Set(['node_options', 'ld_preload']);
const BLOCKED_COMMAND_ENV_PREFIXES = ['git_', 'crossnode_', 'ld_', 'dyld_'] as const;
const SENSITIVE_COMMAND_ENV_PATTERN =
  /(?:token|secret|key|password|passwd|credential|auth|cookie|private_key)/i;

export function isSafeCommandEnvKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (BLOCKED_COMMAND_ENV_KEYS.has(lower)) return false;
  if (BLOCKED_COMMAND_ENV_PREFIXES.some((prefix) => lower.startsWith(prefix))) return false;
  if (SENSITIVE_COMMAND_ENV_PATTERN.test(lower)) return false;
  if (SAFE_COMMAND_ENV_KEYS.has(lower)) return true;
  if (CUDA_PATH_VERSION_PATTERN.test(lower)) return true;
  if (SAFE_COMMAND_ENV_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  return false;
}

export function commandEnvironment(sourceEnv: NodeJS.ProcessEnv = process.env) {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value && isSafeCommandEnvKey(key)) {
      result[key] = value;
    }
  }
  return result;
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const gb18030Fatal = new TextDecoder('gb18030', { fatal: true });

function trimIncompleteUtf8Tail(bytes: Buffer): Buffer {
  const start = Math.max(0, bytes.length - 3);
  for (let i = bytes.length - 1; i >= start; i--) {
    const byte = bytes[i];
    if ((byte & 0x80) === 0) return bytes;
    if ((byte & 0xc0) === 0x80) continue;
    const needed =
      byte >= 0xf0 && byte <= 0xf4
        ? 4
        : byte >= 0xe0 && byte <= 0xef
          ? 3
          : byte >= 0xc2 && byte <= 0xdf
            ? 2
            : 0;
    return needed > 0 && bytes.length - i < needed ? bytes.subarray(0, i) : bytes;
  }
  return bytes;
}

/** Decode process output as UTF-8 first, falling back to Windows CP936/GB18030
 * when legacy Windows tools emit ANSI code-page text instead of UTF-8. */
export function decodeCommandOutput(
  bytes: Buffer,
  live = false,
  platform: NodeJS.Platform = process.platform,
): string {
  if (bytes.length === 0) return '';
  if (platform !== 'win32') return bytes.toString('utf8');
  const utf8Slice = live ? trimIncompleteUtf8Tail(bytes) : bytes;
  try {
    return utf8Fatal.decode(utf8Slice);
  } catch {
    try {
      return gb18030Fatal.decode(bytes);
    } catch {
      if (
        live &&
        bytes.length > 1 &&
        bytes[bytes.length - 1] >= 0x81 &&
        bytes[bytes.length - 1] <= 0xfe
      ) {
        try {
          return gb18030Fatal.decode(bytes.subarray(0, -1));
        } catch {
          /* Fall back to replacement-safe UTF-8 below. */
        }
      }
      return bytes.toString('utf8');
    }
  }
}
interface Running {
  readonly program: string;
  readonly startedAt: number;
  child: ChildProcessWithoutNullStreams;
  done: Promise<void>;
  stop: () => Promise<void>;
  cancelled: boolean;
  stopReason?: string;
  timedOut: boolean;
  readonly lastOutputMs?: number;
  output: () => { stdout: string; stderr: string; truncated: boolean };
}
export class Commands {
  running = new Map<string, Running>();
  store: Store;
  nodeId: string;
  maxConcurrent: number;
  constructor(store: Store, nodeId: string, maxConcurrent = 2) {
    this.store = store;
    this.nodeId = nodeId;
    this.maxConcurrent = maxConcurrent;
  }
  /** Name what holds the slots so the caller can wait for or cancel the right one.
   * Arguments stay out: they can carry secrets and belong to other sessions. */
  busyMessage(now = Date.now()) {
    const running = [...this.running].sort((a, b) => a[1].startedAt - b[1].startedAt);
    const listed = running.slice(0, 10).map(([id, command]) => {
      const seconds = Math.max(0, Math.round((now - command.startedAt) / 1000));
      return `${id} (${command.program}, ${seconds < 120 ? `${seconds}s` : `${Math.round(seconds / 60)}min`})`;
    });
    const rest = running.length - listed.length;
    return `${this.maxConcurrent} command slots are already occupied: ${listed.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}.`;
  }
  start(
    operationId: string,
    profile: CommandProfile | NodeCommandProfile,
    cwd: string,
    sandbox?: SandboxPolicy,
    extraEnv?: Record<string, string>,
  ) {
    if (!path.isAbsolute(profile.executable))
      fail('INVALID_CONFIG', 'Command executable must be an absolute path.');
    if (this.running.size >= this.maxConcurrent)
      fail('BUSY', this.busyMessage());
    const effectivePolicy: SandboxPolicy = sandbox ?? {
      mode: 'host_contained',
      workspaceRoot: cwd,
      stateDir: '',
    };
    const baseEnv = { ...commandEnvironment(), ...(extraEnv ?? {}) };
    const stdoutChunks: Buffer[] = [],
      stderrChunks: Buffer[] = [];
    let stdoutBytes = 0,
      stderrBytes = 0,
      truncated = false,
      spawnError: unknown;
    const materialize = (chunks: Buffer[], totalBytes: number): Buffer => {
      if (totalBytes === 0 || chunks.length === 0) return Buffer.alloc(0);
      if (chunks.length === 1) return chunks[0];
      const merged = Buffer.concat(chunks, totalBytes);
      chunks.length = 1;
      chunks[0] = merged;
      return merged;
    };
    let lastOutputMs = 0;
    const collect = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      // The capture limit only affects stored bytes. Later output is still evidence of progress.
      if (chunk.length) lastOutputMs = Date.now();
      const room = Math.max(0, profile.max_output_bytes - stdoutBytes - stderrBytes);
      if (chunk.length > room) truncated = true;
      if (room <= 0) return;
      const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
      if (stream === 'stdout') {
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      } else {
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      }
    };
    let sandboxReceipt: SandboxReceipt;
    let native: ReturnType<typeof windowsExecution> | null = null;
    let child: ChildProcessWithoutNullStreams;
    if (process.platform === 'win32') {
      const winPrepared = prepareWindowsSandbox(effectivePolicy, baseEnv);
      sandboxReceipt = winPrepared.receipt;
      this.store.finish(operationId, 'running', {
        profile_id: profile.id,
        execution_node_id: this.nodeId,
        executable: profile.executable,
        cwd,
        sandbox_mode: sandboxReceipt.sandbox_mode,
        sandbox_backend: sandboxReceipt.sandbox_backend,
        native_sandbox: sandboxReceipt.native_sandbox,
      });
      native = windowsExecution(
        profile.executable,
        profile.args,
        cwd,
        winPrepared.env,
        collect,
        winPrepared.windowsSandbox,
      );
      child = native.child;
    } else {
      const posixPrepared = preparePosixSandbox(
        effectivePolicy,
        profile.executable,
        profile.args,
        cwd,
        baseEnv,
      );
      sandboxReceipt = posixPrepared.receipt;
      this.store.finish(operationId, 'running', {
        profile_id: profile.id,
        execution_node_id: this.nodeId,
        executable: profile.executable,
        cwd,
        sandbox_mode: sandboxReceipt.sandbox_mode,
        sandbox_backend: sandboxReceipt.sandbox_backend,
        native_sandbox: sandboxReceipt.native_sandbox,
      });
      child = spawn(posixPrepared.executable, posixPrepared.args, {
        cwd,
        env: posixPrepared.env,
        shell: false,
        windowsHide: true,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
    if (!native) {
      child.stdin.end();
      child.stdout.on('data', (chunk: Buffer) => collect('stdout', chunk));
      child.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
    }
    child.on('error', (error) => {
      spawnError = error;
    });
    let resolveDone: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const state: Running = {
      program: path.basename(profile.executable),
      startedAt: Date.now(),
      child,
      done,
      cancelled: false,
      timedOut: false,
      get lastOutputMs() { return lastOutputMs; },
      output: () => ({
        stdout: decodeCommandOutput(materialize(stdoutChunks, stdoutBytes), true),
        stderr: decodeCommandOutput(materialize(stderrChunks, stderrBytes), true),
        truncated,
      }),
      stop: async () => {
        if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
        if (native) {
          // The private control pipe owns the Job Object. Never target a recorded PID.
          if (!child.stdin.writableEnded) child.stdin.end('C');
        } else {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* Process may already have finished. */
          }
        }
      },
    };
    this.running.set(operationId, state);
    const timer =
      profile.timeout_ms === null
        ? undefined
        : setTimeout(() => {
            state.timedOut = true;
            void state.stop();
          }, profile.timeout_ms);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      const exitCode = native ? native.exitCode : code;
      const status =
        native && native.exitCode === null && (native.started || (!native.error && !spawnError))
          ? 'unknown'
          : state.cancelled
            ? 'cancelled'
            : state.timedOut
              ? 'failed'
              : exitCode === 0 && !spawnError && !native?.error
                ? 'succeeded'
                : 'failed';
      try {
        const finalStdout = decodeCommandOutput(materialize(stdoutChunks, stdoutBytes), false);
        const finalStderr = decodeCommandOutput(materialize(stderrChunks, stderrBytes), false);
        const sandboxHint = buildSandboxErrorHint(sandboxReceipt, exitCode, finalStderr);
        this.store.finish(operationId, status, {
          profile_id: profile.id,
          execution_node_id: this.nodeId,
          executable: profile.executable,
          cwd,
          platform: os.platform(),
          pid: native ? native.pid : (child.pid ?? null),
          supervisor_pid: native ? (child.pid ?? null) : null,
          process_containment: native ? 'windows-job-object' : 'posix-process-group',
          native_sandbox: sandboxReceipt.native_sandbox,
          sandbox_mode: sandboxReceipt.sandbox_mode,
          sandbox_backend: sandboxReceipt.sandbox_backend,
          sandbox_writable_roots: sandboxReceipt.sandbox_writable_roots,
          sandbox_degraded_reason: sandboxReceipt.sandbox_degraded_reason,
          ...(sandboxHint ? { sandbox_hint: sandboxHint } : {}),
          exit_code: exitCode,
          signal,
          stdout: finalStdout,
          stderr: finalStderr,
          truncated,
          timed_out: state.timedOut,
          cancelled: state.cancelled,
          ...(state.stopReason ? { stop_reason: state.stopReason } : {}),
          error:
            native?.error ??
            (spawnError
              ? publicError(spawnError)
              : status === 'unknown'
                ? {
                    code: 'STATE_UNKNOWN',
                    message: 'Supervisor stopped without a final command result.',
                  }
                : null),
        });
      } finally {
        this.running.delete(operationId);
        resolveDone();
      }
    });
    return { operation_id: operationId, status: 'running', execution_node_id: this.nodeId };
  }
  async cancel(id: string, stopReason?: string) {
    const state = this.running.get(id);
    if (!state) fail('STATE_UNKNOWN', 'No live owned process handle; do not kill a saved PID.');
    state.cancelled = true;
    if (stopReason) state.stopReason = stopReason;
    await state.stop();
    await state.done;
  }
  async close() {
    await Promise.all(
      [...this.running.values()].map(async (state) => {
        state.cancelled = true;
        await state.stop();
        await state.done;
      }),
    );
  }
}
