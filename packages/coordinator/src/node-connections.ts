import { Nodes, nodeTransportIdentity } from './nodes.ts';
import type { NodeConfig } from './nodes.ts';
import type { ServiceMethod } from '../../connection-service/src/control.ts';
import { fail } from '../../contracts/src/index.ts';

type Call = (method: ServiceMethod, params?: any, signal?: AbortSignal) => Promise<any>;
type State = {
  node_id: string;
  enabled: boolean;
  connections: number;
  opening: boolean;
  bridge_ids: string[];
};
const unavailable = (error: unknown) =>
  ['ENOENT', 'ECONNREFUSED', 'SERVICE_UNAVAILABLE'].includes(String((error as any)?.code));

/** A node is the lifecycle owner of both task transports and external channels. */
export class NodeConnections {
  private nodes: Nodes;
  private call: Call;
  private persist?: (node: NodeConfig, enabled: boolean) => Promise<void>;
  constructor(
    nodes: Nodes,
    call: Call,
    persist?: (node: NodeConfig, enabled: boolean) => Promise<void>,
  ) {
    this.nodes = nodes;
    this.call = call;
    this.persist = persist;
  }
  async registerParents(signal?: AbortSignal) {
    signal?.throwIfAborted();
    for (const node of this.nodes.list()) {
      signal?.throwIfAborted();
      await this.call(
        'service.nodes.register',
        {
          node: this.nodes.config(node.id),
          stopped: this.nodes.poolStatus(node.id).manually_stopped,
        },
        signal,
      );
    }
  }
  async assertAutomatic(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    // A live task transport already passed the pinned identity and saved-login
    // checks. Do not make every Agent turn wait for another service IPC state
    // round trip; disconnect callbacks invalidate this fast path immediately.
    if (this.nodes.poolStatus(id).manually_stopped)
      fail('NODE_STOPPED', 'Reconnect the server node before using its channels.');
    if (this.nodes.live.has(id)) return;
    let states: State[];
    try {
      states = await this.call('service.nodes.state', { nodes: [this.nodes.config(id)] }, signal);
    } catch (error) {
      if (unavailable(error)) return;
      throw error;
    }
    if (states[0]?.enabled === false)
      fail('NODE_STOPPED', 'Reconnect the server node before using its channels.');
  }
  async list() {
    const nodes = this.nodes.list();
    let states: State[] = [],
      known = true;
    try {
      states = await this.call('service.nodes.state', {
        nodes: nodes.map((node) => this.nodes.config(node.id)),
      });
    } catch (error) {
      known = unavailable(error);
    }
    return nodes.map((node) => {
      const state = states.find((state) => state.node_id === node.id),
        taskConnected = this.nodes.live.has(node.id),
        bridgeConnected = (state?.connections ?? 0) > 0;
      const stopped = this.nodes.poolStatus(node.id).manually_stopped || state?.enabled === false;
      const lifecycleState = stopped
        ? 'stopped'
        : !known && !taskConnected
          ? 'unknown'
          : taskConnected || bridgeConnected
            ? 'connected'
            : state?.opening || this.nodes.isConnecting(node.id)
              ? 'connecting'
              : 'idle';
      return {
        ...node,
        connected: lifecycleState === 'connected',
        manually_stopped: stopped,
        lifecycle: {
          state: lifecycleState,
          task_connected: taskConnected,
          bridge_connected: bridgeConnected,
          bridge_ids: state?.bridge_ids ?? [],
          channels_known: known,
        },
      };
    });
  }
  async connected(id: string) {
    this.nodes.config(id);
    return (await this.list()).find((node) => node.id === id)!;
  }
  async enable(id: string) {
    await this.persist?.(this.nodes.config(id), true);
    try {
      return await this.call('service.nodes.control', {
        node: this.nodes.config(id),
        enabled: true,
      });
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }
  async disconnect(id: string, snapshot?: NodeConfig) {
    const node = snapshot ?? this.nodes.config(id);
    // The durable local stop precedes IPC, so new task launches stop immediately.
    this.nodes.disconnect(id, true);
    await this.persist?.(node, false);
    try {
      await this.call('service.nodes.control', { node, enabled: false });
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
    return { disconnected: true, channels_stopped: true };
  }
  async assertEditable(id: string) {
    const state = await this.connected(id);
    if (
      state.connected ||
      state.lifecycle.state === 'unknown' ||
      state.lifecycle.state === 'connecting'
    )
      fail('BUSY', 'Disconnect this node and its channels before changing its connection.');
  }
  async prepareBridge(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const connection = await this.call('connections.get', { id }, signal);
    signal?.throwIfAborted();
    const node = this.nodes
      .list()
      .find(
        (node) =>
          nodeTransportIdentity(this.nodes.config(node.id)) ===
          nodeTransportIdentity(connection.profile.node),
      );
    if (!node)
      fail('NODE_REQUIRED', 'Register the server node before attaching an external Agent.');
    if (this.nodes.poolStatus(node.id).manually_stopped)
      fail('NODE_STOPPED', 'Reconnect the server node before attaching an external Agent.');
    const parent = await this.call(
      'service.nodes.register',
      {
        node: this.nodes.config(node.id),
        stopped: false,
      },
      signal,
    );
    signal?.throwIfAborted();
    if (parent.enabled === false)
      fail('NODE_STOPPED', 'Reconnect the server node before attaching an external Agent.');
    await this.nodes.ensureConnected(node.id, signal);
  }
  async validateBridge(node: NodeConfig) {
    const parent = this.nodes
      .list()
      .find((n) => nodeTransportIdentity(this.nodes.config(n.id)) === nodeTransportIdentity(node));
    if (!parent) fail('NODE_REQUIRED', 'Select a registered server node for this connection.');
    await this.call('service.nodes.register', {
      node: this.nodes.config(parent.id),
      stopped: this.nodes.poolStatus(parent.id).manually_stopped,
    });
  }
}
