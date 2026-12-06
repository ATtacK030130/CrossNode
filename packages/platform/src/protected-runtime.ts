import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual, type KeyObject } from 'node:crypto';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BetaStatusInfo } from './beta-license.ts';
import { ProtectedArchive, type BetaPackPolicy, type PackDomain } from './protected-pack.ts';

export const PROTECTED_BOOTSTRAP_SYMBOL = Symbol.for('crossnode.protected.bootstrap.v1');

export interface ProtectedBootstrapPayload {
  runtimeRoot: string;
  packPath: string;
  entry: string;
  keys: Partial<Record<PackDomain, KeyObject>>;
  betaInfo?: BetaStatusInfo;
  betaPolicy?: BetaPackPolicy;
}

interface ProtectedRuntimeState {
  runtimeRoot: string;
  packPath: string;
  entry: string;
  keys: Partial<Record<PackDomain, KeyObject>>;
  betaInfo?: BetaStatusInfo;
  betaPolicy?: BetaPackPolicy;
  archivePromise?: Promise<ProtectedArchive>;
}

let state: ProtectedRuntimeState | undefined;

function consumeGlobalBootstrap(): ProtectedRuntimeState | undefined {
  if (state) return state;
  const globalObj = globalThis as Record<PropertyKey, unknown>;
  const raw = globalObj[PROTECTED_BOOTSTRAP_SYMBOL] as ProtectedBootstrapPayload | undefined;
  if (!raw || typeof raw !== 'object' || typeof raw.packPath !== 'string') return undefined;
  // Delete immediately so no later code or injected listener can inspect the key objects.
  delete globalObj[PROTECTED_BOOTSTRAP_SYMBOL];
  state = {
    runtimeRoot: raw.runtimeRoot,
    packPath: raw.packPath,
    entry: raw.entry,
    keys: { ...raw.keys },
    betaInfo: raw.betaInfo ? { ...raw.betaInfo } : undefined,
    betaPolicy: raw.betaPolicy ? { ...raw.betaPolicy } : undefined,
  };
  return state;
}

// Claim any bootstrap context eagerly on first import.
consumeGlobalBootstrap();

export function registerProtectedRuntimeForTest(payload: ProtectedBootstrapPayload | undefined): void {
  if (!payload) {
    state = undefined;
    return;
  }
  state = {
    runtimeRoot: payload.runtimeRoot,
    packPath: payload.packPath,
    entry: payload.entry,
    keys: { ...payload.keys },
    betaInfo: payload.betaInfo ? { ...payload.betaInfo } : undefined,
    betaPolicy: payload.betaPolicy ? { ...payload.betaPolicy } : undefined,
  };
}

export function isProtectedRuntime(): boolean {
  return consumeGlobalBootstrap() !== undefined;
}

export function protectedRuntimeRoot(): string | undefined {
  return consumeGlobalBootstrap()?.runtimeRoot;
}

export function getProtectedBetaInfo(): BetaStatusInfo | undefined {
  const current = consumeGlobalBootstrap();
  return current?.betaInfo ? { ...current.betaInfo } : undefined;
}

export function getProtectedBetaPolicy(): BetaPackPolicy | undefined {
  const current = consumeGlobalBootstrap();
  return current?.betaPolicy ? { ...current.betaPolicy } : undefined;
}

export function updateProtectedBetaInfo(next: BetaStatusInfo): void {
  const current = consumeGlobalBootstrap();
  if (!current) return;
  current.betaInfo = { ...next };
}

export async function getProtectedArchive(): Promise<ProtectedArchive | undefined> {
  const current = consumeGlobalBootstrap();
  if (!current) return undefined;
  if (!current.archivePromise) {
    current.archivePromise = ProtectedArchive.open(current.packPath, current.keys);
  }
  return current.archivePromise;
}

export async function closeProtectedArchive(): Promise<void> {
  const current = state;
  if (!current?.archivePromise) return;
  const promise = current.archivePromise;
  current.archivePromise = undefined;
  const archive = await promise.catch(() => undefined);
  await archive?.close();
}

export function protectedLauncherPath(runtimeRoot = protectedRuntimeRoot()): string {
  if (!runtimeRoot) throw new Error('Protected runtime root is unavailable.');
  const name = process.platform === 'win32' ? 'crossnode-launch.exe' : 'crossnode-launch';
  return path.join(runtimeRoot, 'dist/native', name);
}

export function protectedBootPath(runtimeRoot = protectedRuntimeRoot()): string {
  if (!runtimeRoot) throw new Error('Protected runtime root is unavailable.');
  return path.join(runtimeRoot, 'dist/native/cn-boot.cjs');
}

export function resolveLocalRunnerSpawn(
  entryName: string,
  extraArgs: string[],
  fallbackScriptPath: string,
): { executable: string; args: string[] } {
  if (isProtectedRuntime()) {
    return {
      executable: protectedLauncherPath(),
      args: [entryName, ...extraArgs],
    };
  }
  return {
    executable: process.execPath,
    args: [fallbackScriptPath, ...extraArgs],
  };
}

function sha256CtrXor(nonce: Buffer, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(data.length);
  let counter = 0;
  let offset = 0;
  while (offset < data.length) {
    const ctr = Buffer.allocUnsafe(4);
    ctr.writeUInt32BE(counter++, 0);
    const block = createHash('sha256')
      .update('cn-boot-mask-v1:')
      .update(nonce)
      .update(ctr)
      .digest();
    const n = Math.min(block.length, data.length - offset);
    for (let i = 0; i < n; i++) out[offset + i] = data[offset + i] ^ block[i];
    offset += n;
  }
  return out;
}

/**
 * Forks a protected worker entry (e.g. `native/connection-worker.jsc` or `native/connection-service.jsc`)
 * while preserving Node's native IPC channel (`fork`). Keys are transferred over a one-shot
 * authenticated loopback socket (never env/argv/disk) and limited strictly to index + workers.
 */
export async function forkProtectedWorker(
  packEntryPath: string,
  args: string[],
  options: ForkOptions = {},
): Promise<ChildProcess> {
  const current = consumeGlobalBootstrap();
  if (!current) throw new Error('forkProtectedWorker requires an active protected runtime.');
  const indexKey = current.keys.index;
  const workersKey = current.keys.workers;
  if (!indexKey || !workersKey) {
    throw new Error('Protected worker domain keys are unavailable.');
  }

  const nonce = randomBytes(32);
  const payloadBuf = Buffer.from(
    JSON.stringify({
      v: 1,
      pack: current.packPath,
      root: current.runtimeRoot,
      entry: packEntryPath,
      keys: {
        index: indexKey.export().toString('hex'),
        workers: workersKey.export().toString('hex'),
      },
    }),
    'utf8',
  );
  const masked = sha256CtrXor(nonce, payloadBuf);
  payloadBuf.fill(0);

  const server = net.createServer();
  let handled = false;
  const timeout = setTimeout(() => {
    masked.fill(0);
    server.close();
  }, 15_000);
  timeout.unref();

  server.on('connection', (socket) => {
    if (handled) {
      socket.destroy();
      return;
    }
    handled = true;
    clearTimeout(timeout);
    server.close();
    const chunks: Buffer[] = [];
    let total = 0;
    const sockTimer = setTimeout(() => socket.destroy(), 5_000);
    sockTimer.unref();
    socket.on('error', () => {
      clearTimeout(sockTimer);
      socket.destroy();
    });
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total > 64) {
        clearTimeout(sockTimer);
        socket.destroy();
        return;
      }
      if (total >= 32) {
        clearTimeout(sockTimer);
        const received = Buffer.concat(chunks).subarray(0, 32);
        if (received.length === 32 && timingSafeEqual(received, nonce)) {
          const header = Buffer.allocUnsafe(4);
          header.writeUInt32BE(masked.length, 0);
          socket.end(Buffer.concat([header, masked]), () => {
            masked.fill(0);
          });
        } else {
          masked.fill(0);
          socket.destroy();
        }
      }
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind protected worker handoff socket.'));
        return;
      }
      resolve(addr.port);
    });
  });

  const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  delete env.NODE_INSPECT_RESUME_ON_START;
  delete env.V8_FLAGS;
  env.CROSSNODE_BOOT_PORT = String(port);
  env.CROSSNODE_BOOT_NONCE = nonce.toString('hex');

  const execArgv = [
    ...(options.execArgv ?? []),
    '--no-flush-bytecode',
  ];

  const child = fork(protectedBootPath(current.runtimeRoot), args, {
    ...options,
    env,
    execArgv,
  });
  child.once('error', () => {
    clearTimeout(timeout);
    masked.fill(0);
    server.close();
  });
  child.once('exit', () => {
    if (!handled) {
      clearTimeout(timeout);
      masked.fill(0);
      server.close();
    }
  });
  return child;
}

export async function readRemoteBundleBytes(
  filename: string,
  fallbackPathOrUrl: string | URL,
): Promise<Buffer> {
  const archive = await getProtectedArchive();
  if (archive) {
    const packKey = 'remote/' + filename.replace(/^\/+/, '');
    return archive.readEntry(packKey);
  }
  const diskPath =
    fallbackPathOrUrl instanceof URL ? fileURLToPath(fallbackPathOrUrl) : fallbackPathOrUrl;
  return fs.readFile(diskPath);
}

export async function readRemoteBundleText(
  filename: string,
  fallbackPathOrUrl: string | URL,
): Promise<string> {
  return (await readRemoteBundleBytes(filename, fallbackPathOrUrl)).toString('utf8');
}

export async function readProtectedBytecode(
  packEntryPath: string,
): Promise<{ bytecode: Buffer; sourceLength: number; runtimeRoot: string } | undefined> {
  const current = consumeGlobalBootstrap();
  if (!current) return undefined;
  const archive = await getProtectedArchive();
  if (!archive) return undefined;
  const meta = archive.stat(packEntryPath);
  if (!meta || !meta.source_len || meta.source_len <= 0) {
    throw new Error('Protected bytecode entry missing or invalid: ' + packEntryPath);
  }
  const bytecode = await archive.readEntry(packEntryPath);
  return {
    bytecode,
    sourceLength: meta.source_len,
    runtimeRoot: current.runtimeRoot,
  };
}
