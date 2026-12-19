import { createServer, createConnection } from 'node:net';
import type { Server, Socket } from 'node:net';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { publicError, CrossnodeError } from '../../contracts/src/index.ts';
import { markRequestRejected, requestErrorOutcome } from '../../contracts/src/request-outcome.ts';
import { acquireHostLock } from '../../p0-host/src/lock.ts';
import { secureDirectory } from '../../../scripts/fixture.ts';
import { assertInstalledUpdateComplete } from '../../../scripts/installed-update-state.ts';
import { ConnectionManager, type RecoveryStatus } from './manager.ts';
import { connectionProcedures } from './protocol.ts';
import { nodeSchema } from '../../coordinator/src/nodes.ts';
import { readServiceLocation, serviceLocationFile } from './location.ts';
import { applicationDataDirectory } from '../../platform/src/paths.ts';

export const serviceMethods = {
  'service.status': z.object({}).strict(),
  'service.stop': z.object({}).strict(),
  'service.pools': connectionProcedures['connection_service.pools'],
  'service.pool.configure': connectionProcedures['connection_service.pool.configure'],
  'service.nodes.register': z
    .object({ node: nodeSchema, stopped: z.boolean().default(false) })
    .strict(),
  'service.nodes.control': z.object({ node: nodeSchema, enabled: z.boolean() }).strict(),
  'service.nodes.state': z.object({ nodes: z.array(nodeSchema).max(1024) }).strict(),
  'application.attach': z.object({ id: z.string().uuid() }).strict(),
  'application.heartbeat': z.object({ id: z.string().uuid() }).strict(),
  'application.release': z.object({ id: z.string().uuid() }).strict(),
  'connections.register': connectionProcedures['connections.register'],
  'connections.list': connectionProcedures['connections.list'],
  'connections.get': connectionProcedures['connections.get'],
  'connections.update': connectionProcedures['connections.update'],
  'connections.archive': connectionProcedures['connections.archive'],
  'connections.start': connectionProcedures['connections.start'],
  'connections.retry': connectionProcedures['connections.retry'],
  'connections.stop': connectionProcedures['connections.stop'],
  'connections.lifetime.set': connectionProcedures['connections.lifetime.set'],
  'connections.revoke': connectionProcedures['connections.revoke'],
  'connections.renew': connectionProcedures['connections.renew'],
  'connections.lookup': connectionProcedures['connections.lookup'],
  'connections.events': connectionProcedures['connections.events'],
  'connections.credentials.status': connectionProcedures['connections.credentials.status'],
  'connections.credentials.forget': connectionProcedures['connections.credentials.forget'],
} as const;
export type ServiceMethod = keyof typeof serviceMethods;
export const defaultServiceDirectory = () =>
  readServiceLocation(
    serviceLocationFile(),
    path.join(applicationDataDirectory(), 'service'),
    process.env.CROSSNODE_SERVICE_DIR,
  );

export async function serviceDirectory(input?: string) {
  await assertInstalledUpdateComplete();
  const directory = input ? path.resolve(input) : defaultServiceDirectory();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error('Service state must be a real directory.');
  await secureDirectory(directory);
  return fs.realpath(directory);
}
export function controlAddress(directory: string) {
  if (process.platform === 'darwin') return macControlSocketAddress(directory, process.getuid!());
  if (process.platform === 'linux') return linuxControlSocketAddress(directory, process.getuid!());
  const digest = createHash('sha256')
    .update(path.resolve(directory).toLowerCase() + os.userInfo().username)
    .digest('hex')
    .slice(0, 24);
  return process.platform === 'win32'
    ? '\\\\.\\pipe\\crossnode-service-' + digest
    : path.join(directory, 'control.sock');
}
/** macOS sun_path is only 104 bytes; Application Support and fixture paths can exceed it. */
export function macControlSocketAddress(directory: string, uid: number) {
  if (!Number.isInteger(uid) || uid < 0) throw new Error('Invalid macOS execution user.');
  const digest = createHash('sha256').update(path.posix.resolve(directory)).digest('hex').slice(0, 32);
  return `/private/tmp/crossnode-service-${uid}/${digest}.sock`;
}
/** Linux sun_path is 108 bytes; prefer XDG_RUNTIME_DIR when short enough, else /tmp per-UID. */
export function linuxControlSocketAddress(
  directory: string,
  uid: number,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (!Number.isInteger(uid) || uid < 0) throw new Error('Invalid Linux execution user.');
  const digest = createHash('sha256').update(path.posix.resolve(directory)).digest('hex').slice(0, 32);
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
  if (runtimeDir && path.posix.isAbsolute(runtimeDir)) {
    const candidate = path.posix.join(runtimeDir, 'crossnode', `${digest}.sock`);
    if (Buffer.byteLength(candidate) < 108) return candidate;
  }
  return `/tmp/crossnode-service-${uid}/${digest}.sock`;
}
async function prepareControlSocketDirectory() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  const uid = process.getuid!();
  const directory = path.dirname(controlAddress('/'));
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077) !== 0
    || await fs.realpath(directory) !== directory)
    throw new Error('The private POSIX service socket directory has unsafe ownership or permissions.');
}
export class ServiceControl {
  manager: ConnectionManager;
  server?: Server;
  private sockets = new Set<Socket>();
  private token = randomBytes(32).toString('base64url');
  private lock?: Awaited<ReturnType<typeof acquireHostLock>>;
  private closing?: Promise<void>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private writing: Promise<void> = Promise.resolve();
  readonly directory: string;
  private constructor(directory: string) {
    this.directory = directory;
    this.manager = new ConnectionManager(directory);
  }
  recovery: Promise<RecoveryStatus> = Promise.resolve({
    state: 'idle',
    total: 0,
    completed: 0,
    failed: 0,
    started_at: null,
    settled_at: null,
    duration_ms: null,
  });
  static async open(
    directory: string,
    options: { waitForRecovery?: boolean; recoveryConcurrency?: number } = {},
  ) {
    await assertInstalledUpdateComplete();
    await prepareControlSocketDirectory();
    // Packaged Windows launchers can expose the same directory through a redirected
    // LocalAppData path. Bind the lock, catalogue and IPC address to its real path.
    directory = await fs.realpath(directory);
    // Lock precedes opening catalogue so a duplicate launch cannot emit false lifecycle events.
    const lock = await acquireHostLock(directory);
    let service: ServiceControl;
    try {
      // Close the race with a pending updater that held this same service lock.
      await assertInstalledUpdateComplete();
      service = new ServiceControl(directory);
    } catch (error) {
      await lock.close();
      throw error;
    }
    service.lock = lock;
    void lock.lost?.then(() => service.close());
    try {
      await service.listen();
      service.recovery = service.manager.recover({ concurrency: options.recoveryConcurrency });
      service.recovery.catch(() => {});
      if (options.waitForRecovery !== false) await service.recovery;
      return service;
    } catch (error) {
      await service.close();
      throw error;
    }
  }
  private state(status: string) {
    return (this.writing = this.writing
      .catch(() => {})
      .then(async () => {
        const target = path.join(this.directory, 'service-state.json');
        await fs.writeFile(
          target + '.tmp',
          JSON.stringify({
            status,
            pid: process.pid,
            heartbeat_at: new Date().toISOString(),
            version: 2,
            endpoint: controlAddress(this.directory),
          }),
          { mode: 0o600 },
        );
        await fs.rename(target + '.tmp', target);
      }));
  }
  private async listen() {
    const endpoint = controlAddress(this.directory);
    if (process.platform !== 'win32')
      await fs.unlink(endpoint).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    await fs.writeFile(path.join(this.directory, 'owner.token'), this.token, { mode: 0o600 });
    this.server = createServer((socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      socket.on('error', () => {});
      socket.setTimeout(15000, () => socket.destroy());
      let text = '',
        started = false;
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        if (started) return;
        text += chunk;
        if (Buffer.byteLength(text) > 65536) {
          socket.destroy();
          return;
        }
        if (!text.includes('\n')) return;
        started = true;
        void this.handle(text.slice(0, text.indexOf('\n'))).then(
          (result) => {
            socket.end(JSON.stringify({ ok: true, data: result }) + '\n');
          },
          (error) =>
            socket.end(
              JSON.stringify({
                ok: false,
                error: { ...publicError(error), outcome: requestErrorOutcome(error) },
              }) + '\n',
            ),
        );
        text = '';
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(endpoint, resolve);
    });
    await this.state('running');
    // Only the CLI's historical last_observed fallback reads this file.
    // Service IPC, worker heartbeats and desktop leases track live availability.
    this.heartbeat = setInterval(() => void this.state('running').catch(() => this.close()), 60_000);
  }
  private async handle(text: string): Promise<unknown> {
    const request = z
      .object({ token: z.string().max(128), method: z.string(), params: z.unknown() })
      .strict()
      .parse(JSON.parse(text));
    const a = Buffer.from(request.token),
      b = Buffer.from(this.token);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      const { fail } = await import('../../contracts/src/index.ts');
      fail('AUTH_REQUIRED', 'Local owner authentication required.');
    }
    const method = z
      .enum(Object.keys(serviceMethods) as [ServiceMethod, ...ServiceMethod[]])
      .parse(request.method);
    const p = serviceMethods[method].parse(request.params) as any;
    const manager = this.manager;
    if (method === 'service.status')
      return {
        version: 2,
        pid: process.pid,
        status: 'running',
        service_ready: true,
        recovery: manager.recoveryStatus(),
        capabilities: {
          visual_origins: true,
          frontend_migration: 1,
          frontend_browser_preview: 1,
          connection_event_epochs: 1,
          saved_ssh_credentials: process.platform === 'win32',
          application_lifetime: 1,
          elastic_transport_pools: 1,
          node_lifecycle: 1,
        },
        connections: manager.catalogue.list().map((r) => manager.status(r.id)),
      };
    if (method === 'service.stop') {
      setTimeout(() => void this.close(), 50);
      return { stopping: true };
    }
    if (method === 'service.pools') return manager.transportPools.status();
    if (method === 'service.nodes.register') return manager.registerParent(p.node, p.stopped);
    if (method === 'service.nodes.control') return manager.controlParent(p.node, p.enabled);
    if (method === 'service.nodes.state')
      return p.nodes.map((node: any) => manager.transportPools.nodeState(node));
    if (method === 'service.pool.configure')
      return manager.transportPools.configure(p.server_id, p.expected_revision, p.policy);
    if (method === 'application.attach') return manager.attachApplication(p.id);
    if (method === 'application.heartbeat') return manager.heartbeatApplication(p.id);
    if (method === 'application.release') return manager.releaseApplication(p.id);
    if (method === 'connections.list')
      return manager.catalogue.list().map((r) => manager.status(r.id));
    if (method === 'connections.events')
      return manager.catalogue.events(p.after, p.limit, p.latest, p.connection_id);
    if (method === 'connections.get') return manager.status(p.id);
    if (method === 'connections.credentials.status') return manager.credentialStatus(p.id);
    if (method === 'connections.lookup')
      return manager.lookup(p.id, p.idempotency_key, p.request_hash);
    if (method === 'connections.register')
      return manager.serialize('__catalogue__', () => manager.register(p));
    return manager.serialize(p.id, async () => {
      switch (method) {
        case 'connections.update':
          return manager.update(p.id, p.expected_revision, p.profile, p.confirm_identity_change);
        case 'connections.archive':
          return manager.archive(p.id, p.expected_revision);
        case 'connections.start':
          return manager.start(p.id, p.credentials, p);
        case 'connections.retry':
          return manager.retry(p.id, p.credentials, p);
        case 'connections.credentials.forget':
          return manager.forgetCredentials(p.id);
        case 'connections.stop':
          return manager.stop(p.id);
        case 'connections.lifetime.set':
          return manager.setLifetime(p.id, p.expected_revision, p.mode, p.expires_at, p.request_id);
        case 'connections.revoke':
          return manager.revoke(p.id);
        case 'connections.renew':
          return manager.renew(p.id, p.expected_revision, p.expires_at, p.request_id);
      }
    });
  }
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      clearInterval(this.heartbeat);
      for (const socket of this.sockets) socket.destroy();
      await new Promise<void>((resolve) =>
        this.server ? this.server.close(() => resolve()) : resolve(),
      );
      await this.manager.close();
      this.token = '';
      await fs.unlink(path.join(this.directory, 'owner.token')).catch(() => {});
      await this.state('stopped');
      await this.lock?.close();
    })());
  }
}

export async function serviceCall(
  directory: string,
  method: ServiceMethod,
  params: unknown = {},
  timeout = 20000,
  signal?: AbortSignal,
): Promise<any> {
  signal?.throwIfAborted();
  // Resolve at the IPC boundary so callers cannot accidentally hash a path alias
  // into a different Windows named pipe while reading the correct owner token.
  directory = await fs.realpath(directory);
  await prepareControlSocketDirectory();
  const token = await fs.readFile(path.join(directory, 'owner.token'), 'utf8');
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = createConnection(controlAddress(directory));
    const abort = () =>
      socket.destroy(
        signal!.reason instanceof Error ? signal!.reason : new Error('Service request cancelled.'),
      );
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal?.removeEventListener('abort', abort));
    if (signal?.aborted) abort();
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(timeout, () => socket.destroy(new Error('Service request timed out')));
    socket.once('error', reject);
    socket.once('connect', () => socket.write(JSON.stringify({ token, method, params }) + '\n'));
    socket.on('data', (chunk) => {
      response += chunk;
      if (Buffer.byteLength(response) > 4 * 1024 * 1024) {
        socket.destroy(new Error('Service response too large'));
        return;
      }
      if (!response.includes('\n')) return;
      try {
        const result = JSON.parse(response.slice(0, response.indexOf('\n')));
        socket.destroy();
        if (result.ok) resolve(result.data);
        else {
          const error = new CrossnodeError(result.error.code, result.error.message);
          if (result.error.outcome === 'rejected') markRequestRejected(error);
          reject(error);
        }
      } catch (error) {
        socket.destroy();
        reject(error);
      }
    });
    socket.once('end', () => {
      if (!response.includes('\n')) reject(new Error('Service response interrupted'));
    });
  });
}
