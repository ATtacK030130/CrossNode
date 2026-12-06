import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Nodes, shellQuote } from '../../coordinator/src/nodes.ts';
import type {NodeConfig} from '../../coordinator/src/nodes.ts';
import {serverTransportKey,lifecycleTable} from './node-lifecycle-store.ts';
import { CrossnodeError, fail } from '../../contracts/src/index.ts';
import { remoteProbe } from './remote-probe.ts';
import { readBridgeMetadata } from './bridge-metadata.ts';
import type { ConnectionProfile, Credentials } from './contracts.ts';

/** One supervisor owns pooled SSH sockets; workers retain independent Hosts and grants. */
export class ServiceSshBroker {
  private db: DatabaseSync;
  readonly nodes: Nodes;
  private connecting = new Map<string, Promise<unknown>>();
  private openingSignals = new Map<string, AbortController>();
  private borrowers = new Map<string, Set<symbol>>();
  private generations = new Map<string, number>();
  private closed = false;
  private bindings = new Map<
    string,
    {
      key: string;
      profile: ConnectionProfile;
      notify: () => void;
      forward?: Awaited<ReturnType<Nodes['forward']>>;
    }
  >();
  private key(profile: ConnectionProfile) {
    return this.serverKey(profile.node);
  }
  private serverKey(node:NodeConfig){return serverTransportKey(node);}
  parent(node:NodeConfig){const row=this.db.prepare('SELECT node_id,enabled FROM server_lifecycle WHERE server_key=?').get(this.serverKey(node));return row?{node_id:String(row.node_id),enabled:!!row.enabled}:null;}
  registerParent(node:NodeConfig,stopped:boolean){
    const key=this.serverKey(node);
    this.db.prepare('INSERT OR IGNORE INTO server_lifecycle VALUES(?,?,1)').run(key,node.id);
    if(stopped)this.db.prepare('UPDATE server_lifecycle SET enabled=0 WHERE server_key=?').run(key);
    return this.parent(node)!;
  }
  setParent(node:NodeConfig,enabled:boolean){
    const key=this.serverKey(node);
    this.db.prepare('INSERT INTO server_lifecycle VALUES(?,?,?) ON CONFLICT(server_key) DO UPDATE SET node_id=excluded.node_id,enabled=excluded.enabled').run(key,node.id,Number(enabled));
    if(!enabled){this.openingSignals.get(key)?.abort();this.nodes.disconnect(key,true);}
    return this.parent(node)!;
  }
  nodeState(node:NodeConfig){const key=this.serverKey(node),parent=this.parent(node);return {node_id:node.id,enabled:parent?.enabled??true,connections:this.nodes.live.has(key)?this.nodes.poolStatus(key).connections:0,opening:this.connecting.has(key),bridge_ids:[...this.bindings].filter(([,b])=>b.key===key).map(([id])=>id)};}
  constructor(directory: string) {
    this.db = new DatabaseSync(path.join(directory, 'transport-pools.sqlite'));
    this.db.exec('PRAGMA busy_timeout=3000');this.db.exec(lifecycleTable);
    this.nodes = new Nodes(this.db);
    this.nodes.onDisconnect = (key) => {
      for (const binding of this.bindings.values()) if (binding.key === key) binding.notify();
    };
  }
  private unused(key: string) {
    if (this.borrowers.get(key)?.size || [...this.bindings.values()].some((b) => b.key === key))
      return;
    this.openingSignals.get(key)?.abort();
    this.nodes.disconnect(key);
  }
  async request(
    id: string,
    profile: ConnectionProfile,
    credentials: Credentials,
    action: string,
    params: any,
    notify: () => void,
    signal?: AbortSignal,
  ) {
    const key = this.key(profile);
    if (this.closed) fail('DISCONNECTED', 'Server transport broker has closed.');
    if(action!=='release'&&this.parent(profile.node)?.enabled===false)fail('NODE_STOPPED','Reconnect the parent node before using its channels.');
    signal?.throwIfAborted();
    const generation = this.generations.get(id) ?? 0;
    const current = () => {
      signal?.throwIfAborted();
      if(this.parent(profile.node)?.enabled===false)fail('NODE_STOPPED','Parent node was disconnected.');
      if (this.closed || generation !== (this.generations.get(id) ?? 0))
        fail('CANCELLED', 'Bridge transport lease was released.');
    };
    if (action === 'connect') {
      const borrower = Symbol(id),
        borrowers = this.borrowers.get(key) ?? new Set<symbol>();
      borrowers.add(borrower);
      this.borrowers.set(key, borrowers);
      try {
        if (!this.nodes.list().some((n) => n.id === key))
          this.nodes.register({ ...profile.node, id: key });
        let pending = this.connecting.get(key);
        if (!this.nodes.live.has(key) && !pending) {
          const abort = new AbortController();
          this.openingSignals.set(key, abort);
          pending = this.nodes.connect(key, credentials, abort.signal);
          this.connecting.set(key, pending);
          void pending
            .finally(() => {
              this.connecting.delete(key);
              this.openingSignals.delete(key);
            })
            .catch(() => {});
        }
        if (pending)
          await new Promise<void>((resolve, reject) => {
            const abort = () =>
              reject(new CrossnodeError('CANCELLED', 'Bridge connection cancelled.'));
            signal?.addEventListener('abort', abort, { once: true });
            pending!
              .then(() => resolve(), reject)
              .finally(() => signal?.removeEventListener('abort', abort));
            if (signal?.aborted) abort();
          });
        current();
        if (!this.nodes.live.has(key))
          fail('DISCONNECTED', 'Shared server transport is unavailable.');
        const old = this.bindings.get(id);
        await old?.forward?.close();
        current();
        this.bindings.set(id, { key, profile, notify });
        return { connected: true, capabilities: ['metadata'] };
      } finally {
        borrowers.delete(borrower);
        if (!borrowers.size) this.borrowers.delete(key);
        this.unused(key);
      }
    }
    const binding = this.bindings.get(id);
    if (action === 'release') {
      await this.release(id);
      return { released: true };
    }
    if (!binding || binding.key !== key)
      fail('DISCONNECTED', 'Connection has no server transport lease.');
    if (action === 'metadata') {
      const sftp = await this.nodes.sftp(key, { project_id: id, signal });
      const abort = () => sftp.destroy();
      signal?.addEventListener('abort', abort, { once: true });
      try {
        current();
        const metadata = await readBridgeMetadata(sftp, profile.remote_directory);
        current();
        return metadata;
      } finally {
        signal?.removeEventListener('abort', abort);
        sftp.end();
      }
    }
    if (action === 'read') {
      if (!['bridge.json', 'endpoint.json', 'capability.token'].includes(params?.name))
        fail('SCOPE_DENIED', 'Invalid bridge metadata request.');
      const max = params.name === 'capability.token' ? 4096 : 16384;
      const sftp = await this.nodes.sftp(key, { project_id: id, signal });
      const abort = () => sftp.destroy();
      signal?.addEventListener('abort', abort, { once: true });
      try {
        current();
        return await new Promise<string>((resolve, reject) => {
          const chunks: Buffer[] = [];
          let size = 0;
          const stream = sftp.createReadStream(profile.remote_directory + '/' + params.name);
          stream.on('data', (b: Buffer) => {
            size += b.length;
            if (size > max) stream.destroy(new Error('OUTPUT_LIMIT'));
            else chunks.push(b);
          });
          stream.once('error', () =>
            reject(
              Object.assign(new Error('Bridge metadata unavailable'), {
                code: 'REMOTE_CONFIG_UNAVAILABLE',
              }),
            ),
          );
          stream.once('close', () =>
            reject(new CrossnodeError('DISCONNECTED', 'Metadata channel closed.')),
          );
          stream.once('end', () => resolve(Buffer.concat(chunks).toString('base64')));
        });
      } finally {
        signal?.removeEventListener('abort', abort);
        sftp.end();
      }
    }
    if (action === 'forward') {
      if (
        !Number.isInteger(params?.local_port) ||
        params.local_port < 1 ||
        params.local_port > 65535 ||
        !Number.isInteger(params?.remote_port) ||
        params.remote_port < 1 ||
        params.remote_port > 65535
      )
        fail('INVALID_REQUEST', 'Invalid loopback bridge port.');
      await binding.forward?.close();
      current();
      const forward = await this.nodes.forward(key, params.local_port, params.remote_port, {
        project_id: id,
        on_disconnect: notify,
        signal,
      });
      try {
        current();
      } catch (error) {
        await forward.close();
        throw error;
      }
      binding.forward = forward;
      return { remote_port: forward.remotePort };
    }
    if (action === 'probe') {
      const node = profile.node,
        args = [
          node.remote_node,
          '-e',
          remoteProbe,
          profile.remote_directory + '/crossnode-mcp.mjs',
          profile.remote_directory + '/bridge.json',
        ];
      if (node.execution_user && node.execution_user !== node.username)
        args.unshift('runuser', '-u', node.execution_user, '--');
      const channel = await this.nodes.exec(key, args.map(shellQuote).join(' '), {
        project_id: id,
        signal,
      });
      const abort = () => channel.destroy();
      signal?.addEventListener('abort', abort, { once: true });
      let text = '';
      channel.stdout.on('data', (b: Buffer) => {
        text = (text + b.toString('utf8')).slice(-8192);
      });
      channel.stderr.resume();
      const timeout = setTimeout(() => channel.destroy(), profile.timeout_ms);
      try {
        if (signal?.aborted) channel.destroy();
        const code = await new Promise<number | null>((resolve, reject) => {
          channel.once('close', resolve);
          channel.once('error', reject);
        });
        current();
        if (code !== 0) fail('MCP_PROBE_FAILED', 'Remote MCP check failed.');
        try {
          return JSON.parse(text);
        } catch {
          fail('MCP_PROBE_FAILED', 'Remote MCP check returned invalid metadata.');
        }
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
      }
    }
    fail('INVALID_REQUEST', 'Unknown server transport operation.');
  }
  async release(id: string) {
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
    const binding = this.bindings.get(id);
    this.bindings.delete(id);
    try {
      await binding?.forward?.close();
    } finally {
      if (binding) this.unused(binding.key);
    }
  }
  status() {
    return this.nodes
      .list()
      .map((n) => ({
        ...this.nodes.poolStatus(n.id),
        server: { host: n.host, port: n.port, username: n.username },
        bridge_leases: [...this.bindings].filter(([, b]) => b.key === n.id).map(([id]) => id),
      }));
  }
  configure(id: string, revision: number, policy: unknown) {
    return this.nodes.configurePool(id, revision, policy);
  }
  async close() {
    this.closed = true;
    for (const abort of this.openingSignals.values()) abort.abort();
    await Promise.allSettled([...this.connecting.values()]);
    await Promise.allSettled([...this.bindings.keys()].map((id) => this.release(id)));
    this.nodes.close();
    this.db.close();
  }
}

export class WorkerSshClient {
  private pending = new Map<
    string,
    {
      resolve: (value: any) => void;
      reject: (error: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
      dispose: () => void;
    }
  >();
  onLost?: () => void;
  constructor() {
    process.on('message', this.receive);
    process.once('disconnect', () => this.close());
  }
  private receive = (message: any) => {
    if (message?.type === 'ssh.lost') {
      this.onLost?.();
      return;
    }
    if (message?.type !== 'ssh.reply') return;
    const pending = this.pending.get(message.request_id);
    if (!pending) return;
    this.pending.delete(message.request_id);
    clearTimeout(pending.timer);
    pending.dispose();
    if (message.ok) pending.resolve(message.data);
    else
      pending.reject(
        Object.assign(new Error('Shared transport request failed'), { code: message.code }),
      );
  };
  call(action: string, params: any = {}, signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!process.connected)
      return Promise.reject(
        Object.assign(new Error('Supervisor disconnected'), { code: 'DISCONNECTED' }),
      );
    const request_id = randomUUID();
    return new Promise<any>((resolve, reject) => {
      const cancel = () => {
        const pending = this.pending.get(request_id);
        if (!pending) return;
        this.pending.delete(request_id);
        clearTimeout(pending.timer);
        pending.dispose();
        if (process.connected) process.send?.({ type: 'ssh.cancel', request_id }, () => {});
        reject(signal?.reason ?? new CrossnodeError('CANCELLED', 'Bridge transport cancelled.'));
      };
      const timer = setTimeout(() => {
        const pending = this.pending.get(request_id);
        this.pending.delete(request_id);
        pending?.dispose();
        if (process.connected) process.send?.({ type: 'ssh.cancel', request_id }, () => {});
        reject(Object.assign(new Error('Transport timeout'), { code: 'CONNECTION_TIMEOUT' }));
      }, 25000);
      this.pending.set(request_id, { resolve, reject, timer, dispose: () => signal?.removeEventListener('abort', cancel) });
      signal?.addEventListener('abort', cancel, { once: true });
      process.send?.({ type: 'ssh.request', request_id, action, params }, (error) => {
        if (!error) return;
        const pending = this.pending.get(request_id);
        if (!pending) return;
        this.pending.delete(request_id);
        clearTimeout(pending.timer);
        pending.dispose();
        pending.reject(new CrossnodeError('DISCONNECTED', 'Supervisor unavailable.'));
      });
    });
  }
  close() {
    process.off('message', this.receive);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.dispose();
      p.reject(Object.assign(new Error('Supervisor disconnected'), { code: 'DISCONNECTED' }));
    }
    this.pending.clear();
  }
}
