import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Host, readConfig } from '../../p0-host/src/host.ts';
import { tokenHash } from '../../p0-host/src/hash.ts';
import { inside } from '../../p0-host/src/files.ts';
import { Nodes, shellQuote } from '../../coordinator/src/nodes.ts';
import { fail, CrossnodeError } from '../../contracts/src/index.ts';
import { hostBinding } from './catalogue.ts';
import { remoteProbe } from './remote-probe.ts';
import { readBridgeMetadata, readBridgeMetadataFiles } from './bridge-metadata.ts';
import type { Credentials, ConnectionProfile, Health } from './contracts.ts';
import type { ConnectionTransport } from './runtime.ts';
import type { FrontendPreview } from '../../coordinator/src/frontend-preview.ts';
import type {WorkerSshClient} from './ssh-broker.ts';

export class SshConnectionTransport implements ConnectionTransport {
  host!: Host;
  private db = new DatabaseSync(':memory:');
  private nodes = new Nodes(this.db);
  private endpoint = '';
  private capability = '';
  private sshAlive = false;
  private tunnel = false;
  private mcp = false;
  private closed = false;
  private closing?: Promise<void>;
  onLifecycleStage?: (stage: string, phase: 'begin' | 'end') => void;
  private expiry: string;
  private preview?: FrontendPreview;
  private unlock?: () => Promise<void>;
  private broker?:WorkerSshClient;
  readonly profile: ConnectionProfile;
  readonly credentials: Credentials;
  readonly expectedBinding: string;
  readonly bindPort: (port: number) => void;
  constructor(
    profile: ConnectionProfile,
    credentials: Credentials,
    expectedBinding: string,
    expiresAt: string,
    bindPort: (port: number) => void,
    broker?:WorkerSshClient,
  ) {
    this.profile = profile;
    this.credentials = credentials;
    this.expectedBinding = expectedBinding;
    this.bindPort = bindPort;
    this.broker=broker;
    if(broker)broker.onLost=()=>{this.sshAlive=false;this.tunnel=false;this.mcp=false;};
    this.expiry = expiresAt;
    this.nodes.register(profile.node);
    this.nodes.onDisconnect = () => {
      this.sshAlive = false;
      this.tunnel = false;
      this.mcp = false;
    };
  }
  async open(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const config = await readConfig(this.profile.host_config_file);
    signal?.throwIfAborted();
    if (hostBinding(config) !== this.expectedBinding)
      fail('INVALID_CONFIG', 'Host identity or scope changed; register a new reviewed connection.');
    const grant = config.grants.find((g) => g.id === this.profile.grant_id);
    if (!grant) fail('INVALID_CONFIG', 'Configured grant is missing.');
    if (this.profile.coordination_lock_file) {
      const file = this.profile.coordination_lock_file;
      if (inside(config.workspace.root, file))
        fail('INVALID_CONFIG', 'Coordination lock must be outside the Agent workspace.');
      await fs.mkdir(path.dirname(file), { recursive: true });
      signal?.throwIfAborted();
      const owner = randomUUID();
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        try {
          await fs.writeFile(file, JSON.stringify({ pid: process.pid, owner }), {
            flag: 'wx',
            mode: 0o600,
          });
          this.unlock = async () => {
            const value = await fs.readFile(file, 'utf8').then(JSON.parse, () => null);
            if (value?.owner === owner) await fs.unlink(file);
          };
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const previous = JSON.parse(await fs.readFile(file, 'utf8'));
          if (!Number.isInteger(previous.pid) || previous.pid <= 0)
            fail('INVALID_CONFIG', 'Invalid coordination lock.');
          try {
            process.kill(previous.pid, 0);
          } catch (probe) {
            if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe;
            await fs.unlink(file);
            continue;
          }
          fail('BUSY', 'Another connection owns this project.');
        }
      }
      if (!this.unlock) fail('BUSY', 'Could not acquire project coordination lock.');
    }
    signal?.throwIfAborted();
    grant.expires_at = this.expiry;
    this.host = await Host.open(config);
    signal?.throwIfAborted();
    this.endpoint = await this.host.listen();
    signal?.throwIfAborted();
    if (config.frontend_preview) {
      const { FrontendPreview } = await import('../../coordinator/src/frontend-preview.ts');
      signal?.throwIfAborted();
      this.preview = new FrontendPreview(this.host);
      this.preview.onLifecycleStage = (stage, phase) => this.onLifecycleStage?.(stage, phase);
      await this.stage('preview.open', () => this.preview!.open(signal));
    }
  }
  renew(expiresAt: string) {
    if (this.host.store.revoked(this.profile.grant_id))
      fail('GRANT_REVOKED', 'Revoked grants cannot be renewed.');
    this.expiry = expiresAt;
    this.host.config.grants.find((g) => g.id === this.profile.grant_id)!.expires_at = expiresAt;
  }
  grantState() {
    return {
      expires_at: this.expiry,
      revoked: !this.closed && this.host ? this.host.store.revoked(this.profile.grant_id) : false,
      unresolved:
        !this.closed && this.host
          ? Number(
              this.host.store.db
                .prepare(
                  "SELECT COUNT(*) AS n FROM operations o WHERE status IN ('unknown','partial') AND NOT EXISTS(SELECT 1 FROM reconciliations r WHERE r.operation_id=o.id)",
                )
                .get()?.n ?? 0,
            )
          : 0,
    };
  }
  health(): Health {
    const grant = this.grantState();
    return {
      host: !!this.host && !this.host.closed,
      ssh: this.sshAlive,
      tunnel: this.tunnel,
      mcp: this.mcp,
      grant: !grant.revoked && Date.parse(grant.expires_at) > Date.now(),
    };
  }
  private async bounded<T>(
    signal: AbortSignal,
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.profile.timeout_ms);
    const combined = AbortSignal.any([signal, timeout]);
    let rejectAbort!: (reason: unknown) => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const onAbort = () => {
      this.nodes.live.get(this.profile.node.id)?.destroy();
      rejectAbort(
        new CrossnodeError(
          signal.aborted ? 'STOPPED' : 'CONNECTION_TIMEOUT',
          'Connection step interrupted.',
        ),
      );
    };
    combined.addEventListener('abort', onAbort, { once: true });
    try {
      combined.throwIfAborted();
      return await Promise.race([action(combined), aborted]);
    } finally {
      combined.removeEventListener('abort', onAbort);
    }
  }
  async connect(signal: AbortSignal) {
    if(this.broker){
      signal.throwIfAborted();
      const connected=await this.broker.call('connect', {}, signal);this.sshAlive=true;
      // A resident supervisor may predate this worker after an update. Only
      // use batching when its successful connection receipt advertises it;
      // never retry a timeout or uncertain request via another protocol.
      const {port,capability}=Array.isArray(connected?.capabilities)&&connected.capabilities.includes('metadata')
        ? await this.broker.call('metadata',{},signal)
        : await readBridgeMetadataFiles(this.profile.remote_directory, async name =>
            Buffer.from(await this.broker!.call('read',{name},signal),'base64'));
      this.capability=capability;
      if(tokenHash(this.capability)!==this.host.config.grants.find(g=>g.id===this.profile.grant_id)!.token_hash)fail('CAPABILITY_MISMATCH','Bridge capability mismatch.');
      this.bindPort(port);signal.throwIfAborted();
      await this.broker.call('forward',{local_port:Number(new URL(this.endpoint).port),remote_port:port},signal);this.tunnel=true;return;
    }
    if (!this.credentials.password && !this.profile.node.private_key_file)
      fail('AUTH_REQUIRED', 'SSH authentication required.');
    await this.bounded(signal, (s) =>
      this.nodes.connect(this.profile.node.id, this.credentials, s),
    );
    this.sshAlive = true;
    const port = await this.bounded(signal, async (stepSignal) => {
      const sftp = await this.nodes.sftp(this.profile.node.id, { signal: stepSignal });
      const abort = () => sftp.destroy();
      stepSignal.addEventListener('abort', abort, { once: true });
      try {
        stepSignal.throwIfAborted();
        const metadata = await readBridgeMetadata(sftp, this.profile.remote_directory);
        stepSignal.throwIfAborted();
        this.capability = metadata.capability;
        if (tokenHash(this.capability) !== this.host.config.grants.find(g => g.id === this.profile.grant_id)!.token_hash)
          fail('CAPABILITY_MISMATCH', 'Remote capability does not match this project grant.');
        return metadata.port;
      } finally {
        stepSignal.removeEventListener('abort', abort);
        sftp.end();
      }
    });
    this.bindPort(port);
    await this.bounded(signal, () =>
      this.nodes.forward(this.profile.node.id, Number(new URL(this.endpoint).port), port),
    );
    this.tunnel = true;
  }
  async probe(signal: AbortSignal) {
    this.mcp = false;
    if (this.preview) await this.preview.ensureReady(signal);
    const local = await fetch(this.endpoint + '/v1/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.capability },
      body: JSON.stringify({ protocol_version: '0.1', tool: 'workspace_info', arguments: {} }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.profile.timeout_ms)]),
      redirect: 'error',
    });
    const response = await local.json();
    if (!response.ok)
      throw new CrossnodeError(
        response.error?.code ?? 'LOCAL_HOST_FAILED',
        'Local Host health probe rejected.',
      );
    if (!this.sshAlive) fail('DISCONNECTED', 'SSH connection lost.');
    if(this.broker){
      const result=await this.broker.call('probe', {}, signal);
      if(result.ok!==true)throw new CrossnodeError(result.code??'MCP_PROBE_FAILED','Remote MCP health probe failed.');
      if(result.workspace_id!==this.host.config.workspace.id||result.execution_node_id!==this.host.config.node_id)fail('CAPABILITY_MISMATCH','MCP reached another project.');
      this.mcp=true;return this.health();
    }
    await this.bounded(signal, async () => {
      const node = this.profile.node;
      const args = [
        node.remote_node,
        '-e',
        remoteProbe,
        this.profile.remote_directory + '/crossnode-mcp.mjs',
        this.profile.remote_directory + '/bridge.json',
      ];
      if (node.execution_user && node.execution_user !== node.username)
        args.unshift('runuser', '-u', node.execution_user, '--');
      const channel = await this.nodes.exec(node.id, args.map(shellQuote).join(' '));
      let output = '';
      channel.stdout.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-8192);
      });
      channel.stderr.resume();
      const code = await new Promise<number | null>((resolve, reject) => {
        channel.once('error', reject);
        channel.once('close', resolve);
      });
      let result;
      try {
        result = JSON.parse(output);
      } catch {
        fail('MCP_PROBE_FAILED', 'Remote MCP health probe returned no valid result.');
      }
      if (code !== 0 || result.ok !== true)
        throw new CrossnodeError(
          result.code ?? 'MCP_PROBE_FAILED',
          'Remote MCP health probe failed.',
        );
      if (
        result.workspace_id !== this.host.config.workspace.id ||
        result.execution_node_id !== this.host.config.node_id
      )
        fail('CAPABILITY_MISMATCH', 'MCP reached a different execution workspace.');
    });
    this.mcp = true;
    return this.health();
  }
  async disconnect() {
    this.sshAlive = false;
    this.tunnel = false;
    this.mcp = false;
    this.capability = '';
    if(this.broker){await this.broker.call('release').catch(()=>{});return;}
    this.nodes.live.get(this.profile.node.id)?.destroy();
    this.nodes.disconnect(this.profile.node.id);
  }
  close(): Promise<void> {
    return (this.closing ??= this.closeOwned());
  }
  private async stage<T>(stage: string, action: () => Promise<T>): Promise<T> {
    this.onLifecycleStage?.(stage, 'begin');
    try { return await action(); }
    finally { this.onLifecycleStage?.(stage, 'end'); }
  }
  private async closeOwned() {
    await this.stage('transport.release', () => this.disconnect());
    this.closed = true;
    this.credentials.password = undefined;
    this.credentials.passphrase = undefined;
    await this.stage('preview.close', async () => this.preview?.close());
    await this.stage('host.close', async () => this.host?.close());
    await this.unlock?.();
    this.nodes.close();
    this.db.close();
  }
}
