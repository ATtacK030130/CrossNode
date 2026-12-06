import { canonical } from '../../p0-host/src/hash.ts';
import { Nodes, nodeCredentialBinding } from './nodes.ts';
import type { NodeConfig } from './nodes.ts';
import type { ServiceMethod } from '../../connection-service/src/control.ts';
import type { Credentials } from '../../connection-service/src/contracts.ts';

type Call = (method: ServiceMethod, params?: any, signal?: AbortSignal) => Promise<any>;
function identity(node: NodeConfig) {
  const binding = nodeCredentialBinding(node);
  return canonical({ ...binding, host: binding.host.toLowerCase() });
}

/** Reuse a locally saved login only for the exact reviewed SSH identity. */
export class ConnectionAuthentication {
  prepare?: (id: string, signal?: AbortSignal) => Promise<void>;
  beforeRestore?: (signal?: AbortSignal) => Promise<void>;
  private nodes: Nodes;
  private call: Call;
  constructor(nodes: Nodes, call: Call) {
    this.nodes = nodes;
    this.call = call;
  }
  private async source(connection: any, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.nodes.credentialVault) return null;
    const expected = identity(connection.profile.node);
    for (const node of this.nodes.list()) {
      const config = this.nodes.config(node.id);
      if (identity(config) !== expected) continue;
      const status = await this.nodes.credentialStatus(node.id);
      signal?.throwIfAborted();
      if (status.saved) return { node_id: node.id, status, identity: expected };
    }
    return null;
  }
  async status(id: string) {
    const connection = await this.call('connections.get', { id });
    const status = await this.call('connections.credentials.status', { id });
    if (connection.status?.state === 'revoked' || connection.status?.reason === 'GRANT_REVOKED')
      return { ...status, reusable: false, source: null, node_id: undefined };
    if (status.saved) return { ...status, reusable: true };
    const source = await this.source(connection);
    return source
      ? { ...source.status, reusable: true, source: 'node_saved' as const, node_id: source.node_id }
      : status;
  }
  async connect(
    method: 'connections.start' | 'connections.retry',
    params: any,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const connection = await this.call('connections.get', { id: params.id }, signal);
    signal?.throwIfAborted();
    // Do not decrypt any saved password for a revoked registration.
    if (connection.status?.state === 'revoked' || connection.status?.reason === 'GRANT_REVOKED')
      return this.call(method, params, signal);
    await this.prepare?.(params.id, signal);
    signal?.throwIfAborted();
    if (
      params.credentials?.password ||
      params.credentials?.passphrase ||
      params.use_saved_credentials === false
    )
      return this.call(method, params, signal);
    const own = await this.call('connections.credentials.status', { id: params.id }, signal);
    signal?.throwIfAborted();
    if (own.saved || own.reusable) return this.call(method, params, signal);
    const source = await this.source(connection, signal);
    if (!source) return this.call(method, params, signal);
    const config = this.nodes.config(source.node_id);
    if (identity(config) !== source.identity) return this.call(method, params);
    let credentials: Credentials | null = null;
    try {
      credentials = await this.nodes.credentialVault!.resolve(
        'nodes:' + source.node_id,
        nodeCredentialBinding(config),
      );
      signal?.throwIfAborted();
      if (!credentials) return this.call(method, params, signal);
      // The original node remains the sole durable owner; no duplicate credential is saved.
      return await this.call(
        method,
        { ...params, credentials, remember_credentials: false },
        signal,
      );
    } finally {
      if (credentials) {
        credentials.password = undefined;
        credentials.passphrase = undefined;
      }
    }
  }
  async forget(id: string) {
    const connection = await this.call('connections.get', { id });
    const source = await this.source(connection);
    if (source) await this.nodes.forgetCredentials(source.node_id);
    return this.call('connections.credentials.forget', { id });
  }
  async restore(connectionIds?: string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    await this.beforeRestore?.(signal);
    signal?.throwIfAborted();
    for (const connection of await this.call('connections.list', undefined, signal)) {
      signal?.throwIfAborted();
      if (
        (connectionIds
          ? !connectionIds.includes(connection.id)
          : connection.profile.lifetime !== 'application') ||
        connection.desired !== 'running' ||
        connection.status?.state !== 'auth_required' ||
        connection.status?.reason !== 'AUTH_REQUIRED'
      )
        continue;
      // Actual SSH rejection/identity failures always require an explicit retry.
      try {
        if (await this.source(connection, signal))
          await this.connect('connections.retry', { id: connection.id }, signal);
      } catch {
        signal?.throwIfAborted();
      }
    }
  }
}
