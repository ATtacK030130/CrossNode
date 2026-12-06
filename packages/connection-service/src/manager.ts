import path from 'node:path';
import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fail, publicError } from '../../contracts/src/index.ts';
import { forkProtectedWorker, isProtectedRuntime } from '../../platform/src/protected-runtime.ts';
import { CredentialVault } from './credential-vault.ts';
import type { CredentialBinding } from './credential-vault.ts';
import { canonical } from '../../p0-host/src/hash.ts';
import { readConfig } from '../../p0-host/src/host.ts';
import { inside } from '../../p0-host/src/files.ts';
import { ConnectionCatalogue, hostBinding } from './catalogue.ts';
import { connectionSchema, emptyHealth, safeCode } from './contracts.ts';
import type { Credentials, RuntimeStatus, ConnectionProfile } from './contracts.ts';
import {ServiceSshBroker} from './ssh-broker.ts';
import {nodeTransportIdentity} from '../../coordinator/src/nodes.ts';
import type {NodeConfig} from '../../coordinator/src/nodes.ts';
type ConnectionProfileNode = ConnectionProfile['node'];

export interface RecoveryStatus {
  state: 'idle' | 'running' | 'settled';
  total: number;
  completed: number;
  failed: number;
  started_at: string | null;
  settled_at: string | null;
  duration_ms: number | null;
}

interface Child {
  process: ChildProcess;
  generation: number;
  attempt_id: string;
  heartbeat: number;
  intentional: boolean;
  terminal: boolean;
  done: Promise<void>;
  pending: Map<
    string,
    { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >;
}
export class ConnectionManager {
  catalogue: ConnectionCatalogue;
  credentialVault: CredentialVault;
  readonly transportPools:ServiceSshBroker;
  private remember = new Map<
    string,
    { credentials: Credentials; binding: CredentialBinding; generation: number }
  >();
  private credentialGeneration = new Map<string, number>();
  private workerGeneration = new Map<string, number>();
  private credentialSave = new Map<
    string,
    { state: 'pending' | 'saved' | 'failed'; reason?: string }
  >();
  private children = new Map<string, Child>();
  private credentials = new Map<string, Credentials>();
  private crashes = new Map<string, number[]>();
  private queues = new Map<string, Promise<unknown>>();
  private closing = false;
  private applications = new Map<string, number>();
  private maintaining?: Promise<void>;
  private recovering?: Promise<RecoveryStatus>;
  private recoveryState: RecoveryStatus = {
    state: 'idle',
    total: 0,
    completed: 0,
    failed: 0,
    started_at: null,
    settled_at: null,
    duration_ms: null,
  };
  readonly applicationLeaseMs = 30000;
  private watchdog: ReturnType<typeof setInterval>;
  readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
    this.transportPools=new ServiceSshBroker(directory);
    this.credentialVault = new CredentialVault(path.join(directory, 'ssh-credentials'));
    this.catalogue = new ConnectionCatalogue(path.join(directory, 'connections.sqlite'));
    this.catalogue.event(null, 'supervisor.started', { pid: process.pid });
    this.watchdog = setInterval(() => {
      void this.maintainApplications();
      for (const [id, child] of this.children)
        if(this.transportPools.parent(this.catalogue.get(id).profile.node)?.enabled===false){
          const node=this.catalogue.get(id).profile.node;
          void this.serialize('parent-stop:'+nodeTransportIdentity(node),()=>this.controlParent(node,false)).catch(()=>{});
        }else
        if (Date.now() - child.heartbeat > 15000) {
          this.catalogue.event(id, 'worker.heartbeat_lost', {});
          child.heartbeat = Date.now();
          child.process.kill();
        }
    }, 2000);
  }
  applicationAlive() {
    const now = performance.now();
    for (const [id, until] of this.applications) if (until <= now) this.applications.delete(id);
    return this.applications.size > 0;
  }
  async registerParent(node:NodeConfig,stopped:boolean){
    const parent=this.transportPools.registerParent(node,stopped);
    if(!parent.enabled)await this.controlParent(node,false);
    return parent;
  }
  async controlParent(node:NodeConfig,enabled:boolean){
    const parent=this.transportPools.setParent(node,enabled);
    const affected=this.catalogue.list().filter(c=>nodeTransportIdentity(c.profile.node)===nodeTransportIdentity(node));
    await Promise.all(affected.map(row=>this.serialize(row.id,async()=>{
      if(!enabled){await this.stopWorker(row.id);if(this.catalogue.get(row.id).status?.state!=='revoked')this.catalogue.status(row.id,this.stoppedStatus(row.id,'stopped','NODE_STOPPED'));}
      else if(row.desired==='running'&&this.catalogue.get(row.id).status?.reason==='NODE_STOPPED')await this.start(row.id);
    })));
    return {...parent,connection_ids:affected.map(row=>row.id),...this.transportPools.nodeState(node)};
  }
  async attachApplication(id: string) {
    this.applications.set(id, performance.now() + this.applicationLeaseMs);
    await this.maintainApplications();
    return { attached: true, lease_ms: this.applicationLeaseMs };
  }
  heartbeatApplication(id: string) {
    this.applicationAlive();
    if (!this.applications.has(id)) fail('NOT_FOUND', 'Application lease ended; attach again.');
    this.applications.set(id, performance.now() + this.applicationLeaseMs);
    return { alive: true };
  }
  async releaseApplication(id: string) {
    this.applications.delete(id);
    await this.maintaining;
    await this.maintainApplications();
    return { released: true };
  }
  private maintainApplications(): Promise<void> {
    if (this.closing) return Promise.resolve();
    if (this.maintaining) return this.maintaining;
    // Connection queues are independent. One slow worker must not delay sending
    // stop to every other application-bound worker during desktop shutdown.
    this.maintaining = Promise.all(
      this.catalogue.list()
        .filter((row) => row.profile.lifetime === 'application' && row.desired === 'running')
        .map((row) => this.serialize(row.id, async () => {
          const current = this.catalogue.get(row.id);
          if (current.profile.lifetime !== 'application' || current.desired !== 'running') return;
          if (!this.applicationAlive()) {
            if (
              !this.children.has(row.id) &&
              ['auth_required', 'blocked', 'revoked', 'expired'].includes(
                current.status?.state ?? '',
              )
            )
              return;
            await this.stopWorker(row.id);
            const old = this.catalogue.get(row.id).status;
            if (old?.reason !== 'APPLICATION_CLOSED')
              this.catalogue.status(
                row.id,
                this.stoppedStatus(row.id, 'stopped', 'APPLICATION_CLOSED'),
              );
          } else if (!this.children.has(row.id)) {
            // Authentication/identity failures need an explicit user retry.
            if (
              !current.status ||
              ['APPLICATION_CLOSED', 'APPLICATION_REQUIRED'].includes(current.status.reason ?? '')
            )
              await this.start(row.id);
          } else if (Date.parse(current.expires_at) - Date.now() < 30 * 60000) {
            await this.renew(
              row.id,
              current.revision,
              new Date(Date.now() + 3600000).toISOString(),
              'application-' + randomUUID(),
            );
          }
        }).catch(() => this.catalogue.event(row.id, 'application.maintenance_failed', {}))),
    ).then(() => {}).finally(() => {
      this.maintaining = undefined;
    });
    return this.maintaining;
  }
  serialize<T>(id: string, action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Service shutting down'));
    const next = (this.queues.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
    this.queues.set(id, next);
    void next
      .finally(() => {
        if (this.queues.get(id) === next) this.queues.delete(id);
      })
      .catch(() => {});
    return next;
  }
  recoveryStatus(): RecoveryStatus {
    return { ...this.recoveryState };
  }
  recover(options: { concurrency?: number } = {}): Promise<RecoveryStatus> {
    if (this.recovering) return this.recovering;
    const envConcurrency = Number(process.env.CROSSNODE_RECOVERY_CONCURRENCY);
    const requested =
      options.concurrency ?? (Number.isInteger(envConcurrency) && envConcurrency > 0 ? envConcurrency : 3);
    const concurrency = Math.max(1, Math.min(4, Math.floor(requested)));
    const targets = this.catalogue.list().filter((record) => record.desired === 'running');
    const startedMs = performance.now();
    this.recoveryState = {
      state: 'running',
      total: targets.length,
      completed: 0,
      failed: 0,
      started_at: new Date().toISOString(),
      settled_at: null,
      duration_ms: null,
    };
    const run = (async (): Promise<RecoveryStatus> => {
      let nextIndex = 0;
      const lane = async () => {
        while (!this.closing) {
          const index = nextIndex++;
          if (index >= targets.length) return;
          const record = targets[index];
          try {
            await this.serialize(record.id, async () => {
              if (this.closing) return;
              const current = this.catalogue.get(record.id);
              if (current.desired !== 'running') return;
              this.catalogue.event(record.id, 'supervisor.recovered', {
                previous_state: current.status?.state ?? null,
              });
              await this.start(record.id);
            });
            this.recoveryState.completed++;
          } catch (error) {
            this.recoveryState.failed++;
            if (!this.closing) {
              try {
                this.catalogue.event(record.id, 'supervisor.recovery_failed', {
                  code: safeCode(error),
                });
              } catch {}
            }
          }
        }
      };
      const lanes = Math.min(concurrency, targets.length);
      if (lanes > 0) await Promise.all(Array.from({ length: lanes }, () => lane()));
      this.recoveryState = {
        ...this.recoveryState,
        state: 'settled',
        settled_at: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - startedMs),
      };
      return this.recoveryStatus();
    })();
    const tracked = run.finally(() => {
      if (this.recovering === tracked) this.recovering = undefined;
    });
    this.recovering = tracked;
    return tracked;
  }
  async register(input: unknown) {
    const profile = connectionSchema.parse(input);
    const config = await readConfig(profile.host_config_file);
    const grant = config.grants.find((g) => g.id === profile.grant_id);
    if (!grant) fail('INVALID_CONFIG', 'Grant not found in Host configuration.');
    if (
      inside(config.workspace.root, this.directory) ||
      inside(this.directory, config.workspace.root)
    )
      fail('INVALID_CONFIG', 'Service state must be separate from the Agent workspace.');
    for (const other of this.catalogue.list()) {
      const otherConfig = await readConfig(other.profile.host_config_file);
      if (
        path.resolve(otherConfig.state_dir).toLowerCase() ===
        path.resolve(config.state_dir).toLowerCase()
      )
        fail('VERSION_CONFLICT', 'A connection already owns this Host state.');
    }
    return this.catalogue.register(profile, hostBinding(config), grant.expires_at);
  }
  private credentialBinding(node: ConnectionProfileNode): CredentialBinding {
    return {
      host: node.host,
      port: node.port,
      username: node.username,
      host_key_sha256: node.host_key_sha256,
      ...(node.execution_user ? { execution_user: node.execution_user } : {}),
      ...(node.private_key_file ? { private_key_file: path.resolve(node.private_key_file) } : {}),
    };
  }
  async credentialStatus(id: string) {
    const status = await this.credentialVault.status(
      'connections:' + id,
      this.credentialBinding(this.catalogue.get(id).profile.node),
    );
    const memory = this.credentials.get(id);
    return {
      ...status,
      reusable: status.saved || !!(memory?.password || memory?.passphrase),
      source: status.saved
        ? ('connection_saved' as const)
        : memory?.password || memory?.passphrase
          ? ('connection_memory' as const)
          : null,
    };
  }
  async forgetCredentials(id: string) {
    const record = this.catalogue.get(id);
    this.credentialGeneration.set(id, (this.credentialGeneration.get(id) ?? 0) + 1);
    this.remember.delete(id);
    this.credentialSave.delete(id);
    const result = await this.credentialVault.forget(
      'connections:' + id,
      this.credentialBinding(record.profile.node),
    );
    this.catalogue.event(id, 'credentials.forgotten', {});
    return result;
  }
  private stoppedStatus(id: string, state: RuntimeStatus['state'], reason: string): RuntimeStatus {
    const record = this.catalogue.get(id);
    return {
      state,
      reason,
      health: emptyHealth(),
      attempt: 0,
      retry_at: null,
      last_healthy_at: record.status?.last_healthy_at ?? null,
      heartbeat_at: new Date().toISOString(),
      expires_at: record.expires_at,
      expiry_warning:
        record.profile.lifetime !== 'application' &&
        Date.parse(record.expires_at) - Date.now() < 900000,
      unresolved_operations: record.status?.unresolved_operations ?? 0,
    };
  }
  async update(id: string, revision: number, input: unknown, confirmIdentity: boolean) {
    const record = this.catalogue.get(id);
    if (record.revision !== revision) fail('VERSION_CONFLICT', 'Connection revision changed.');
    if (this.children.has(id) || record.desired !== 'stopped')
      fail('BUSY', 'Stop the connection before editing.');
    const profile = connectionSchema.parse(input);
    profile.lifetime ??= record.profile.lifetime;
    if (
      profile.id !== id ||
      profile.host_config_file !== record.profile.host_config_file ||
      profile.grant_id !== record.profile.grant_id ||
      profile.coordination_lock_file !== record.profile.coordination_lock_file
    )
      fail(
        'SCOPE_DENIED',
        'Host, grant and coordination binding cannot be edited. Register a new connection.',
      );
    const identity = (p: typeof profile) =>
      canonical({ node: p.node, remote_directory: p.remote_directory });
    if (identity(profile) !== identity(record.profile) && !confirmIdentity)
      fail('SCOPE_DENIED', 'Explicit identity change confirmation required.');
    const config = await readConfig(profile.host_config_file);
    if (hostBinding(config) !== record.binding_hash) fail('INVALID_CONFIG', 'Host scope changed.');
    const endpoint = (p: typeof profile) =>
      canonical({
        host: p.node.host,
        port: p.node.port,
        username: p.node.username,
        host_key_sha256: p.node.host_key_sha256,
        remote_directory: p.remote_directory,
      });
    const changedEndpoint = endpoint(profile) !== endpoint(record.profile);
    if (
      canonical(this.credentialBinding(profile.node)) !==
      canonical(this.credentialBinding(record.profile.node))
    )
      await this.forgetCredentials(id);
    this.credentials.delete(id);
    return this.catalogue.edit(id, revision, profile, changedEndpoint);
  }
  async archive(id: string, revision: number) {
    const record = this.catalogue.get(id);
    if (record.revision !== revision) fail('VERSION_CONFLICT', 'Connection revision changed.');
    if (this.children.has(id) || record.desired !== 'stopped')
      fail('BUSY', 'Stop the connection before archiving.');
    this.credentials.delete(id);
    await this.forgetCredentials(id);
    return this.catalogue.edit(id, revision);
  }
  async start(
    id: string,
    credentials?: Credentials,
    options: { remember_credentials?: boolean; use_saved_credentials?: boolean } = {},
  ) {
    let record = this.catalogue.get(id);
    if (record.archived_at) fail('INVALID_REQUEST', 'Archived connection cannot start.');
    if(this.transportPools.parent(record.profile.node)?.enabled===false){this.catalogue.status(id,this.stoppedStatus(id,'stopped','NODE_STOPPED'));return this.status(id);}
    try {
      await this.renewableRecord(id);
    } catch (error) {
      if (publicError(error).code !== 'GRANT_REVOKED') throw error;
      await this.stop(id);
      this.catalogue.status(id, this.stoppedStatus(id, 'revoked', 'GRANT_REVOKED'));
      return this.status(id);
    }
    if (this.children.has(id)) {
      if (options.remember_credentials && (credentials?.password || credentials?.passphrase))
        this.credentialSave.set(id, { state: 'failed', reason: 'RECONNECT_REQUIRED' });
      return this.status(id);
    }
    if (credentials) this.credentials.set(id, { ...credentials });
    this.catalogue.desired(id, 'running');
    if (record.profile.lifetime === 'application') {
      if (!this.applicationAlive()) {
        this.catalogue.status(id, this.stoppedStatus(id, 'stopped', 'APPLICATION_REQUIRED'));
        return this.status(id);
      }
      if (Date.parse(record.expires_at) - Date.now() < 30 * 60000) {
        await this.renew(
          id,
          record.revision,
          new Date(Date.now() + 3600000).toISOString(),
          'application-' + randomUUID(),
          false,
        );
        record = this.catalogue.get(id);
      }
    }
    if (this.children.size >= 16) {
      this.catalogue.status(id, this.stoppedStatus(id, 'blocked', 'CONNECTION_CAPACITY'));
      return this.status(id);
    }
    if (Date.parse(record.expires_at) <= Date.now()) {
      this.catalogue.status(id, this.stoppedStatus(id, 'expired', 'GRANT_EXPIRED'));
      return this.status(id);
    }
    if (
      !this.credentials.get(id)?.password &&
      !this.credentials.get(id)?.passphrase &&
      options.use_saved_credentials !== false &&
      this.credentialVault.available
    ) {
      try {
        const saved = await this.credentialVault.resolve(
          'connections:' + id,
          this.credentialBinding(record.profile.node),
        );
        if (saved) this.credentials.set(id, saved);
      } catch (error) {
        this.catalogue.status(id, this.stoppedStatus(id, 'auth_required', publicError(error).code));
        return this.status(id);
      }
    }
    if (options.remember_credentials && (credentials?.password || credentials?.passphrase)) {
      this.remember.set(id, {
        credentials: { ...credentials },
        binding: this.credentialBinding(record.profile.node),
        generation: this.credentialGeneration.get(id) ?? 0,
      });
      this.credentialSave.set(id, { state: 'pending' });
    }
    if (!record.profile.node.private_key_file && !this.credentials.get(id)?.password) {
      this.catalogue.status(id, this.stoppedStatus(id, 'auth_required', 'AUTH_REQUIRED'));
      return this.status(id);
    }
    this.catalogue.status(id, this.stoppedStatus(id, 'starting', 'WORKER_STARTING'));
    if (record.profile.lifetime === 'application' && !this.applicationAlive()) {
      this.catalogue.status(id, this.stoppedStatus(id, 'stopped', 'APPLICATION_CLOSED'));
      return this.status(id);
    }
    // Worker stderr is deliberately not persisted: third-party diagnostics may contain secrets.
    if(this.transportPools.parent(record.profile.node)?.enabled===false){this.catalogue.status(id,this.stoppedStatus(id,'stopped','NODE_STOPPED'));return this.status(id);}
    // Credential resolution can yield while another connection starts. Recheck
    // at the final synchronous admission point, including parallel restoration.
    if (this.children.size >= 16) {
      this.catalogue.status(id, this.stoppedStatus(id, 'blocked', 'CONNECTION_CAPACITY'));
      return this.status(id);
    }
    const generation = (this.workerGeneration.get(id) ?? 0) + 1;
    this.workerGeneration.set(id, generation);
    const attempt_id = randomUUID();
    const workerForkOptions = {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'] as ['ignore', 'ignore', 'ignore', 'ipc'],
    };
    const child = isProtectedRuntime()
      ? await forkProtectedWorker('native/connection-worker.jsc', [this.directory, id], workerForkOptions)
      : fork(
          fileURLToPath(new URL('./worker.ts', import.meta.url)),
          [this.directory, id],
          workerForkOptions,
        );
    let resolveDone!: () => void;
    const live: Child = {
      process: child,
      generation,
      attempt_id,
      heartbeat: Date.now(),
      intentional: false,
      terminal: false,
      done: new Promise((resolve) => {
        resolveDone = resolve;
      }),
      pending: new Map(),
    };
    this.children.set(id, live);
    const isCurrent = () =>
      this.children.get(id) === live && this.workerGeneration.get(id) === live.generation;
    child.on('error', () => {
      if (!isCurrent()) return;
      this.catalogue.event(id, 'worker.spawn_error', { generation: live.generation, attempt_id: live.attempt_id });
    });
    const sshRequests=new Map<string,AbortController>();
    child.once('close',()=>{for(const abort of sshRequests.values())abort.abort();});
    child.on('message', (message: any) => {
      if (message?.type === 'reply') {
        const pending = live.pending.get(message.request_id);
        if (pending) {
          clearTimeout(pending.timer);
          live.pending.delete(message.request_id);
          if (message.ok) pending.resolve();
          else pending.reject(new Error(message.code));
        }
      }
      if (!isCurrent()) return;
      live.heartbeat = Date.now();
      if (message?.type === 'shutdown.stage' &&
          typeof message.stage === 'string' && /^[a-z_.]{1,60}$/.test(message.stage) &&
          ['begin', 'end'].includes(message.phase) &&
          Number.isFinite(message.elapsed_ms) && message.elapsed_ms >= 0) {
        this.catalogue.event(id, 'worker.shutdown_stage', {
          stage: message.stage, phase: message.phase, elapsed_ms: Math.round(message.elapsed_ms),
        });
      }
      if(message?.type==='ssh.request'&&typeof message.request_id==='string'&&message.request_id.length<=100){
        const reply=(value:any)=>{if(child.connected&&isCurrent())child.send({type:'ssh.reply',request_id:message.request_id,...value});};
        if(sshRequests.size>=32||sshRequests.has(message.request_id)){reply({ok:false,code:'BUSY'});return;}
        const abort=new AbortController();sshRequests.set(message.request_id,abort);
        const timeout=setTimeout(()=>abort.abort(),24000);
        void this.transportPools.request(id,record.profile,this.credentials.get(id)??{},message.action,message.params,()=>{if(child.connected&&isCurrent())child.send({type:'ssh.lost'});},abort.signal).then(data=>reply({ok:true,data}),error=>reply({ok:false,code:publicError(error).code})).finally(()=>{clearTimeout(timeout);sshRequests.delete(message.request_id);});
      }
      if(message?.type==='ssh.cancel')sshRequests.get(message.request_id)?.abort();
      if (message?.type === 'status') {
        if(this.transportPools.parent(record.profile.node)?.enabled===false)return;
        this.catalogue.status(id, message.status);
        live.terminal = ['blocked', 'auth_required', 'expired', 'revoked', 'stopped'].includes(
          message.status.state,
        );
        const pendingSave = this.remember.get(id);
        if (
          pendingSave &&
          message.status.health?.ssh === true &&
          ['ready', 'degraded'].includes(message.status.state)
        ) {
          this.remember.delete(id);
          void this.serialize(id, async () => {
            try {
              if (
                !isCurrent() ||
                live.intentional ||
                pendingSave.generation !== (this.credentialGeneration.get(id) ?? 0) ||
                canonical(pendingSave.binding) !==
                  canonical(this.credentialBinding(this.catalogue.get(id).profile.node))
              )
                return;
              await this.credentialVault.save(
                'connections:' + id,
                pendingSave.binding,
                pendingSave.credentials,
              );
              if (pendingSave.generation !== (this.credentialGeneration.get(id) ?? 0)) return;
              this.credentialSave.set(id, { state: 'saved' });
              this.catalogue.event(id, 'credentials.saved', {});
            } catch (error) {
              const reason = publicError(error).code;
              this.credentialSave.set(id, { state: 'failed', reason });
              this.catalogue.event(id, 'credentials.save_failed', { code: reason });
            } finally {
              pendingSave.credentials.password = undefined;
              pendingSave.credentials.passphrase = undefined;
            }
          }).catch(() => {});
        }
        if (live.terminal && this.remember.has(id)) {
          this.remember.delete(id);
          this.credentialSave.set(id, { state: 'failed', reason: 'AUTHENTICATION_NOT_CONFIRMED' });
        }
      }
    });
    child.once('close', (code, signal) => {
      const isCurrentChild = this.children.get(id) === live;
      const currentOwner = isCurrentChild && this.workerGeneration.get(id) === live.generation;
      for (const pending of live.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Worker exited'));
      }
      if (isCurrentChild) {
        void this.transportPools.release(id).catch(()=>{});
        this.children.delete(id);
      }
      this.catalogue.event(id, 'worker.exited', {
        code,
        signal,
        intentional: live.intentional,
        generation: live.generation,
        attempt_id: live.attempt_id,
        ...(currentOwner ? {} : { stale: true }),
      });
      resolveDone();
      if (
        !currentOwner ||
        this.closing ||
        live.intentional ||
        live.terminal ||
        this.catalogue.get(id).desired !== 'running'
      )
        return;
      const recent = [
        ...(this.crashes.get(id) ?? []).filter((at) => Date.now() - at < 60000),
        Date.now(),
      ];
      this.crashes.set(id, recent);
      if (recent.length > 5) {
        this.catalogue.status(id, this.stoppedStatus(id, 'blocked', 'WORKER_CRASH_LIMIT'));
        return;
      }
      this.catalogue.status(id, this.stoppedStatus(id, 'backoff', 'WORKER_EXITED'));
      const expectedGeneration = live.generation;
      const timer = setTimeout(
        () => {
          if (
            !this.closing &&
            this.workerGeneration.get(id) === expectedGeneration &&
            !this.children.has(id) &&
            this.catalogue.get(id).desired === 'running'
          )
            void this.serialize(id, async () => {
              if (this.workerGeneration.get(id) !== expectedGeneration || this.children.has(id))
                return;
              await this.start(id);
            }).catch(() => this.catalogue.event(id, 'worker.restart_failed', {}));
        },
        Math.min(10000, 500 * 2 ** (recent.length - 1)),
      );
      timer.unref();
    });
    child.send({ type: 'start', credentials: this.credentials.get(id) ?? {} });
    return this.status(id);
  }
  private async stopWorker(id: string) {
    const live = this.children.get(id);
    if (!live) return;
    live.intentional = true;
    const stopStarted = performance.now();
    this.catalogue.event(id, 'worker.stop_requested', {});
    if (live.process.connected) live.process.send({ type: 'stop' });
    const timer = setTimeout(() => {
      this.catalogue.event(id, 'worker.stop_timeout', { elapsed_ms: Math.round(performance.now() - stopStarted) });
      live.process.kill();
    }, 10000);
    try {
      await live.done;
    } finally {
      clearTimeout(timer);
      this.catalogue.event(id, 'worker.stop_completed', { elapsed_ms: Math.round(performance.now() - stopStarted) });
    }
  }
  async stop(id: string) {
    this.credentialGeneration.set(id, (this.credentialGeneration.get(id) ?? 0) + 1);
    this.catalogue.desired(id, 'stopped');
    await this.stopWorker(id);
    // Fence any pending crash-backoff timers from earlier generations after clean stop.
    this.workerGeneration.set(id, (this.workerGeneration.get(id) ?? 0) + 1);
    this.credentials.delete(id);
    this.remember.delete(id);
    this.catalogue.status(id, this.stoppedStatus(id, 'stopped', 'STOPPED_BY_OWNER'));
    return this.status(id);
  }
  async retry(
    id: string,
    credentials?: Credentials,
    options: { remember_credentials?: boolean; use_saved_credentials?: boolean } = {},
  ) {
    await this.stopWorker(id);
    this.crashes.delete(id);
    return this.start(id, credentials, options);
  }
  async revoke(id: string) {
    await this.stop(id);
    const record = this.catalogue.get(id);
    const config = await readConfig(record.profile.host_config_file);
    const db = new DatabaseSync(path.join(config.state_dir, 'operations.sqlite'));
    try {
      db.exec(
        'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS revoked(grant_id TEXT PRIMARY KEY)',
      );
      db.prepare('INSERT OR IGNORE INTO revoked VALUES(?)').run(record.profile.grant_id);
    } finally {
      db.close();
    }
    this.catalogue.status(id, this.stoppedStatus(id, 'revoked', 'GRANT_REVOKED'));
    this.catalogue.event(id, 'grant.revoked', {});
    return this.status(id);
  }
  status(id: string) {
    const record = this.catalogue.get(id),
      live = this.children.get(id);
    const stale = !!live && Date.now() - live.heartbeat > 10000;
    const parent=this.transportPools.parent(record.profile.node);
    return {
      ...record,
      parent_node_id:parent?.node_id??null,
      parent_enabled:parent?.enabled??true,
      lifetime_mode: record.profile.lifetime ?? 'timed',
      effective_expires_at: record.profile.lifetime === 'application' ? null : record.expires_at,
      ...(record.status && record.profile.lifetime === 'application'
        ? { status: { ...record.status, expiry_warning: false } }
        : {}),
      credential_save: this.credentialSave.get(id) ?? null,
      connection_generation: this.workerGeneration.get(id) ?? 0,
      attempt_id: live?.attempt_id ?? null,
      worker_pid: live?.process.pid ?? null,
      worker_alive: !!live,
      heartbeat_stale: stale,
      available:
        parent?.enabled!==false &&
        (record.profile.lifetime !== 'application' || this.applicationAlive()) &&
        !!live &&
        !stale &&
        ['ready', 'degraded'].includes(record.status?.state ?? '') &&
        Date.parse(record.status?.expires_at ?? '') > Date.now() &&
        Date.parse(record.expires_at) > Date.now(),
    };
  }
  private async renewableRecord(id: string) {
    const record = this.catalogue.get(id);
    if (record.archived_at) fail('INVALID_REQUEST', 'Archived connection cannot renew.');
    const config = await readConfig(record.profile.host_config_file);
    if (hostBinding(config) !== record.binding_hash) fail('INVALID_CONFIG', 'Host scope changed.');
    const filename = path.join(config.state_dir, 'operations.sqlite');
    if (
      await fs.access(filename).then(
        () => true,
        () => false,
      )
    ) {
      const db = new DatabaseSync(filename, { readOnly: true });
      try {
        if (db.prepare('SELECT 1 FROM revoked WHERE grant_id=?').get(record.profile.grant_id))
          fail('GRANT_REVOKED', 'Revoked grant cannot be renewed.');
      } finally {
        db.close();
      }
    }
    return record;
  }
  async setLifetime(
    id: string,
    revision: number,
    mode: 'application' | 'timed',
    expiresAt: string | undefined,
    requestId: string,
  ) {
    const record = await this.renewableRecord(id);
    const result = this.catalogue.setLifetime(id, revision, mode, expiresAt, requestId);
    const applied = await this.applyRenewal(id);
    if (mode === 'application' && !this.applicationAlive()) {
      await this.stopWorker(id);
      this.catalogue.status(id, this.stoppedStatus(id, 'stopped', 'APPLICATION_REQUIRED'));
    } else if (!this.children.has(id) && record.desired === 'running' && mode === 'application')
      await this.start(id);
    return { ...result, runtime_applied: applied, durable: true };
  }
  private async applyRenewal(id: string) {
    const live = this.children.get(id);
    if (live && !live.terminal) {
      const request = randomUUID();
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            live.pending.delete(request);
            reject(new Error('Renewal acknowledgement timeout'));
          }, 5000);
          live.pending.set(request, { resolve, reject, timer });
          live.process.send({ type: 'renew', request_id: request });
        });
      } catch {
        return false;
      }
    }
    return !!live;
  }
  async renew(id: string, revision: number, expiresAt: string, requestId: string, restart = true) {
    const record = await this.renewableRecord(id);
    const result = this.catalogue.renew(id, revision, expiresAt, requestId);
    if (this.children.has(id)) {
      if (!(await this.applyRenewal(id)))
        return { ...result, runtime_applied: false, action: 'retry_connection', durable: true };
    } else if (restart && record.desired === 'running') await this.retry(id);
    return { ...result, runtime_applied: !!this.children.get(id), durable: true };
  }
  async lookup(id: string, key: string, requestHash?: string) {
    const record = this.catalogue.get(id),
      config = await readConfig(record.profile.host_config_file);
    const db = new DatabaseSync(path.join(config.state_dir, 'operations.sqlite'), {
      readOnly: true,
    });
    try {
      const operation = db
        .prepare(
          'SELECT id,tool,status,request_hash,created_at,updated_at FROM operations WHERE grant_id=? AND key=?',
        )
        .get(record.profile.grant_id, key);
      if (!operation)
        return {
          found: false,
          replay_allowed: false,
          guidance:
            'No durable acceptance record. Check file versions and reuse the exact original intent/key; no automatic replay.',
        };
      if (requestHash && operation.request_hash !== requestHash)
        fail('IDEMPOTENCY_CONFLICT', 'Original request hash differs.');
      return {
        found: true,
        operation: {
          id: String(operation.id),
          tool: String(operation.tool),
          status: String(operation.status),
          request_hash: String(operation.request_hash),
          created_at: String(operation.created_at),
          updated_at: String(operation.updated_at),
        },
        replay_allowed: false,
        requires_reconciliation: ['unknown', 'partial'].includes(String(operation.status)),
      };
    } finally {
      db.close();
    }
  }
  async close() {
    this.closing = true;
    clearInterval(this.watchdog);
    await this.recovering?.catch(() => {});
    await this.maintaining;
    await Promise.allSettled([...this.queues.values()]);
    await Promise.all([...this.children.keys()].map((id) => this.stopWorker(id)));
    await this.transportPools.close();
    this.credentials.clear();
    for (const pending of this.remember.values()) {
      pending.credentials.password = undefined;
      pending.credentials.passphrase = undefined;
    }
    this.remember.clear();
    this.credentialSave.clear();
    this.credentialGeneration.clear();
    this.catalogue.event(null, 'supervisor.stopped', {});
    this.catalogue.close();
  }
}
