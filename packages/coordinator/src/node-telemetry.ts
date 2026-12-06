import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Client, ClientChannel } from 'ssh2';
import { fail } from '../../contracts/src/index.ts';
import { readRemoteBundleText } from '../../platform/src/protected-runtime.ts';
import { Nodes, nodeRuntimeHash, remoteCommand, windowsFramedNodeStdinCommand } from './nodes.ts';
import type { NodeConnections } from './node-connections.ts';

const bytes = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const percentage = z.number().min(0).max(100).nullable();
export const nodeTelemetrySnapshotSchema = z
  .object({
    protocol: z.literal(1),
    sampled_at: z.iso.datetime(),
    sample_interval_ms: z.number().int().min(1).max(60000),
    system: z
      .object({
        platform: z.string().max(20),
        architecture: z.string().max(20),
        kernel_release: z.string().max(200),
        uptime_seconds: bytes,
        scope: z.literal('os_visible'),
      })
      .strict(),
    cpu: z
      .object({
        model: z.string().max(200),
        logical_processors: z.number().int().nonnegative().max(65536),
        frequency_mhz: bytes.nullable(),
        used_percent: percentage,
        load_average: z.array(bytes).length(3).nullable(),
      })
      .strict(),
    memory: z
      .object({
        total_bytes: bytes,
        available_bytes: bytes,
        used_bytes: bytes,
        used_percent: percentage,
        available_estimated: z.boolean(),
        source: z.enum(['proc_meminfo', 'os_memory']),
        swap: z
          .object({ total_bytes: bytes, used_bytes: bytes, used_percent: percentage })
          .strict().nullable(),
      })
      .strict()
      .nullable(),
    disks: z
      .array(
        z
          .object({
            mount: z.string().max(4096),
            filesystem: z.string().max(100),
            device: z.string().max(4096),
            total_bytes: bytes.nullable(),
            free_bytes: bytes.nullable(),
            available_bytes: bytes.nullable(),
            used_bytes: bytes.nullable(),
            reserved_bytes: bytes.nullable(),
            used_percent: percentage,
            status: z.enum(['available', 'unavailable']),
          })
          .strict(),
      )
      .max(32),
    warnings: z.array(z.string().regex(/^[A-Z_]+$/)).max(10),
  })
  .strict();
export type NodeTelemetrySnapshot = z.infer<typeof nodeTelemetrySnapshotSchema>;
type Sample = { sequence: number; received_at: string; snapshot: NodeTelemetrySnapshot };
type Reason =
  | 'NODE_DISCONNECTED'
  | 'NODE_STOPPED'
  | 'NODE_STATE_UNKNOWN'
  | 'TELEMETRY_CONNECTING'
  | 'SSH_AUTH_FAILED'
  | 'SSH_AUTH_REQUIRED'
  | 'SSH_TIMEOUT'
  | 'SSH_NETWORK_UNREACHABLE'
  | 'SSH_HOST_KEY_MISMATCH'
  | 'SSH_CONNECTION_REFUSED'
  | 'SSH_CONNECTION_RESET'
  | 'SSH_CONNECT_FAILED'
  | 'TELEMETRY_TIMEOUT'
  | 'TELEMETRY_UNAVAILABLE'
  | 'INVALID_TELEMETRY'
  | 'BACKEND_CLOSING'
  | 'TELEMETRY_BUSY';
type Entry = {
  client: Client;
  runtime: string;
  epoch: string;
  samples: Sample[];
  attempted: number;
  reason?: Reason;
  pending?: Promise<void>;
  cancel?: () => void;
};
type NodeState = Awaited<ReturnType<NodeConnections['connected']>>;
type Preparation = {
  runtime: string;
  abort: AbortController;
  pending?: Promise<void>;
  failures: number;
  retryAt: number;
  reason?: Reason;
};
const preparationReasons = new Set<Reason>([
  'SSH_AUTH_FAILED', 'SSH_AUTH_REQUIRED', 'SSH_TIMEOUT', 'SSH_NETWORK_UNREACHABLE',
  'SSH_HOST_KEY_MISMATCH', 'SSH_CONNECTION_REFUSED', 'SSH_CONNECTION_RESET',
  'SSH_CONNECT_FAILED',
]);
const explicitReconnect = new Set<Reason>(['SSH_AUTH_FAILED', 'SSH_AUTH_REQUIRED', 'SSH_HOST_KEY_MISMATCH']);
const interval = 5000,
  retained = 120;
export class NodeTelemetry {
  private entries = new Map<string, Entry>();
  private preparations = new Map<string, Preparation>();
  private closing = false;
  private active = 0;
  private bundle: Promise<string> | undefined;
  nodes: Nodes;
  private connections?: Pick<NodeConnections, 'connected'>;
  constructor(nodes: Nodes, connections?: Pick<NodeConnections, 'connected'>) {
    this.nodes = nodes;
    this.connections = connections;
  }
  /** Synchronous read of the latest cached memory sample for capacity sizing; never triggers I/O. */
  memoryBytes(nodeId: string): { total_bytes: number; available_bytes: number } | undefined {
    const memory = this.entries.get(nodeId)?.samples.at(-1)?.snapshot.memory;
    if (!memory || memory.total_bytes <= 0) return undefined;
    return { total_bytes: memory.total_bytes, available_bytes: memory.available_bytes };
  }
  private localState(nodeId: string): NodeState {
    const node = this.nodes.get(nodeId);
    const stopped = this.nodes.poolStatus(nodeId).manually_stopped;
    return {
      ...node,
      connected: node.connected && !stopped,
      lifecycle: {
        state: stopped ? 'stopped' : node.connected ? 'connected' : 'idle',
        task_connected: node.connected,
        bridge_connected: false,
        bridge_ids: [],
        channels_known: true,
      },
    };
  }
  private async connectionState(nodeId: string) {
    return this.connections ? this.connections.connected(nodeId) : this.localState(nodeId);
  }
  private prepare(nodeId: string) {
    const runtime = nodeRuntimeHash(this.nodes.config(nodeId));
    let preparation = this.preparations.get(nodeId);
    if (preparation && preparation.runtime !== runtime) {
      this.invalidate(nodeId);
      preparation = undefined;
    }
    if (!preparation) {
      preparation = { runtime, abort: new AbortController(), failures: 0, retryAt: 0 };
      this.preparations.set(nodeId, preparation);
    }
    if (preparation.pending || (preparation.reason && explicitReconnect.has(preparation.reason)) || Date.now() < preparation.retryAt) return preparation;
    preparation.abort = new AbortController();
    preparation.reason = undefined;
    const current = preparation;
    // Only prepare a transport. Never replay an Agent operation or change saved credentials.
    current.pending = Promise.resolve()
      .then(() => {
        if (this.closing || current.abort.signal.aborted) return;
        const signal = current.abort.signal;
        const pending = this.nodes.ensureConnected(nodeId, signal);
        // Stop our wait immediately even if the shared connection is still checking
        // its lifecycle through IPC. Never destroy a transport another task owns.
        return new Promise<void>((resolve, reject) => {
          const abort = () => reject(new Error('Telemetry preparation cancelled.'));
          signal.addEventListener('abort', abort, { once: true });
          pending.then(
            () => { signal.removeEventListener('abort', abort); resolve(); },
            (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); },
          );
          if (signal.aborted) abort();
        });
      })
      .then(() => {
        if (this.preparations.get(nodeId) !== current || current.abort.signal.aborted) return;
        current.failures = 0;
        current.retryAt = 0;
      })
      .catch((error: unknown) => {
        if (this.preparations.get(nodeId) !== current || current.abort.signal.aborted) return;
        const errorCode = (error as { code?: string })?.code;
        const code = (errorCode === 'AUTH_REQUIRED' ? 'SSH_AUTH_REQUIRED' : errorCode) as Reason | undefined;
        current.reason = code && preparationReasons.has(code) ? code : 'TELEMETRY_UNAVAILABLE';
        current.failures++;
        current.retryAt = explicitReconnect.has(current.reason) ? 0
          : Date.now() + Math.min(60000, interval * 2 ** Math.min(4, current.failures - 1));
      })
      .finally(() => { current.pending = undefined; });
    return current;
  }
  private entry(nodeId: string) {
    if (this.closing) return undefined;
    const config = this.nodes.config(nodeId),
      client = this.nodes.live.get(nodeId);
    if (!client) {
      this.clearEntry(nodeId);
      return undefined;
    }
    const runtime = nodeRuntimeHash(config);
    let entry = this.entries.get(nodeId);
    if (entry && (entry.client !== client || entry.runtime !== runtime)) {
      this.clearEntry(nodeId);
      entry = undefined;
    }
    if (!entry) {
      entry = { client, runtime, epoch: randomUUID(), samples: [], attempted: 0 };
      this.entries.set(nodeId, entry);
    }
    return entry;
  }
  private view(nodeId: string, entry?: Entry, cached = false, state = this.localState(nodeId)) {
    const node = this.nodes.get(nodeId),
      last = entry?.samples.at(-1);
    const preparation = this.preparations.get(nodeId);
    const samplingConnected = this.nodes.live.has(nodeId);
    const stopped = state.lifecycle.state === 'stopped';
    const unknown = state.lifecycle.state === 'unknown';
    const reason: Reason | null = this.closing ? 'BACKEND_CLOSING'
      : stopped ? 'NODE_STOPPED'
      : unknown ? 'NODE_STATE_UNKNOWN'
      : !samplingConnected && preparation?.pending ? 'TELEMETRY_CONNECTING'
      : !samplingConnected && preparation?.reason ? preparation.reason
      : !samplingConnected ? state.connected ? 'TELEMETRY_UNAVAILABLE' : 'NODE_DISCONNECTED'
      : entry?.reason ?? null;
    return {
      node_id: nodeId,
      node_revision: node.revision,
      connected: state.connected,
      sampling_connected: samplingConnected,
      lifecycle: state.lifecycle,
      status: stopped ? ('paused' as const)
        : reason === 'TELEMETRY_CONNECTING' ? ('preparing' as const)
        : !state.connected && !unknown ? ('disconnected' as const)
        : reason || !last ? ('unavailable' as const) : ('available' as const),
      reason,
      epoch: entry?.epoch ?? null,
      sequence: last?.sequence ?? null,
      sampled_at: last?.snapshot.sampled_at ?? null,
      received_at: last?.received_at ?? null,
      age_ms: last ? Math.max(0, Date.now() - Date.parse(last.received_at)) : null,
      stale:
        !samplingConnected ||
        Boolean(reason) ||
        !last ||
        Date.now() - Date.parse(last.received_at) > interval * 3,
      cached,
      sample_interval_ms: interval,
      next_sample_after_ms: !samplingConnected && preparation
        ? Math.max(0, preparation.retryAt - Date.now())
        : entry ? Math.max(0, interval - (Date.now() - entry.attempted)) : 0,
      retry_requires_reconnect: Boolean(preparation?.reason && explicitReconnect.has(preparation.reason)),
      snapshot: last?.snapshot ?? null,
    };
  }
  async get(nodeId: string) {
    if (this.closing) fail('BUSY', 'Telemetry is shutting down.');
    let state = await this.connectionState(nodeId);
    if (this.closing) return this.view(nodeId, undefined, false, state);
    if (state.lifecycle.state === 'stopped' || state.lifecycle.state === 'unknown') {
      this.invalidate(nodeId);
      return this.view(nodeId, undefined, false, state);
    }
    const entry = this.entry(nodeId);
    if (!entry) {
      // A live bridge is not a task transport. Acquire the latter on demand,
      // respecting Nodes' automatic-connect gate, pinned identity and saved login.
      if (this.connections && state.connected) this.prepare(nodeId);
      return this.view(nodeId, undefined, false, state);
    }
    const preparation = this.preparations.get(nodeId);
    if (preparation && !preparation.pending) this.preparations.delete(nodeId);
    const cached = !entry.pending && Date.now() - entry.attempted < interval;
    if (!entry.pending && !cached) {
      entry.attempted = Date.now();
      entry.pending = this.sample(nodeId, entry).finally(() => {
        entry.pending = undefined;
      });
    }
    await entry.pending;
    state = await this.connectionState(nodeId);
    if (state.lifecycle.state === 'stopped') this.invalidate(nodeId);
    const current = this.entry(nodeId);
    return this.view(nodeId, current, cached, state);
  }
  async getHistory(nodeId: string, after = 0, limit = 120, epoch?: string) {
    return this.history(nodeId, after, limit, epoch, await this.connectionState(nodeId));
  }
  history(nodeId: string, after = 0, limit = 120, epoch?: string, state = this.localState(nodeId)) {
    if (state.lifecycle.state === 'stopped' || state.lifecycle.state === 'unknown') this.invalidate(nodeId);
    const entry = state.lifecycle.state === 'stopped' || state.lifecycle.state === 'unknown' ? undefined : this.entry(nodeId),
      samples = entry?.samples ?? [];
    const reset =
      Boolean(epoch && epoch !== entry?.epoch) ||
      (after > 0 && !samples.length) ||
      Boolean(
        samples.length && (after < samples[0].sequence - 1 || after > samples.at(-1)!.sequence),
      );
    const items = samples.filter((s) => reset || s.sequence > after).slice(0, limit);
    return {
      node_id: nodeId,
      connected: state.connected,
      sampling_connected: Boolean(entry),
      lifecycle: state.lifecycle,
      epoch: entry?.epoch ?? null,
      reset,
      items,
      next_cursor: items.at(-1)?.sequence ?? (reset ? 0 : after),
      retention: 'memory' as const,
      retained_limit: retained,
      sample_interval_ms: interval,
    };
  }
  private async sample(nodeId: string, entry: Entry) {
    if (this.active >= 4) {
      entry.reason = 'TELEMETRY_BUSY';
      return;
    }
    this.active++;
    try {
      // Fixed bundled read-only collector; no model, SFTP install or arbitrary commands.
      const script = await (this.bundle ??= readRemoteBundleText(
        'crossnode-node-telemetry.mjs',
        fileURLToPath(
          new URL('../../../dist/remote/crossnode-node-telemetry.mjs', import.meta.url),
        ),
      ).catch((e) => {
        this.bundle = undefined;
        throw e;
      }));
      if (this.closing || this.entries.get(nodeId) !== entry) return;
      const config = this.nodes.config(nodeId);
      const result = await new Promise<NodeTelemetrySnapshot>((resolve, reject) => {
        const abort=new AbortController();
        let channel: ClientChannel | undefined,
          finished = false,
          output: Buffer[] = [],
          count = 0;
        const finish = (reason?: Reason, snapshot?: NodeTelemetrySnapshot) => {
          if (finished) return;
          finished = true;
          abort.abort();
          clearTimeout(timer);
          entry.cancel = undefined;
          if (reason) {
            channel?.close();
            channel?.destroy();
            reject(Object.assign(new Error(reason), { code: reason }));
          } else resolve(snapshot!);
        };
        const timer = setTimeout(() => finish('TELEMETRY_TIMEOUT'), 8000);
        entry.cancel = () => finish(this.closing ? 'BACKEND_CLOSING' : 'NODE_DISCONNECTED');
        try {
          const windows = config.remote_platform === 'windows';
          const framed = windows
            ? windowsFramedNodeStdinCommand(config, ['--input-type=module', '-'], script, 8000)
            : null;
          void this.nodes.exec(nodeId,
            framed ? framed.command : remoteCommand(config, ['--input-type=module', '--eval', script]),
            {project_id:'telemetry',signal:abort.signal},
          ).then(stream => {
              if (finished) {
                stream?.close();
                stream?.destroy();
                return;
              }
              channel = stream;
              stream.on('data', (data: Buffer) => {
                count += data.length;
                if (count > 131072) finish('INVALID_TELEMETRY');
                else output.push(Buffer.from(data));
              });
              stream.stderr.on('data', (data: Buffer) => {
                count += data.length;
                if (count > 131072) finish('INVALID_TELEMETRY');
              });
              stream.on('error', () => finish('TELEMETRY_UNAVAILABLE'));
              stream.on('close', (code: number | null) => {
                if (finished) return;
                if (code !== 0) {
                  finish('TELEMETRY_UNAVAILABLE');
                  return;
                }
                try {
                  finish(
                    undefined,
                    nodeTelemetrySnapshotSchema.parse(
                      JSON.parse(Buffer.concat(output).toString('utf8')),
                    ),
                  );
                } catch {
                  finish('INVALID_TELEMETRY');
                }
              });
              // Send the fixed collector inside a length+SHA-256 framed stdin packet so
              // Windows cmd.exe's command-length limit is avoided and Win32-OpenSSH
              // cannot hang if stdin EOF is dropped after payload delivery.
              if (framed) stream.end(framed.payload);
            },()=>finish('TELEMETRY_UNAVAILABLE'),
          );
        } catch {
          finish('TELEMETRY_UNAVAILABLE');
        }
      });
      if (
        this.closing ||
        this.entries.get(nodeId) !== entry ||
        this.nodes.live.get(nodeId) !== entry.client ||
        nodeRuntimeHash(this.nodes.config(nodeId)) !== entry.runtime
      )
        return;
      entry.samples.push({
        sequence: (entry.samples.at(-1)?.sequence ?? 0) + 1,
        received_at: new Date().toISOString(),
        snapshot: result,
      });
      if (entry.samples.length > retained) entry.samples.shift();
      entry.reason = undefined;
    } catch (e) {
      if (this.entries.get(nodeId) === entry)
        entry.reason = [
          'TELEMETRY_TIMEOUT',
          'NODE_DISCONNECTED',
          'BACKEND_CLOSING',
          'INVALID_TELEMETRY',
        ].includes((e as { code?: string }).code ?? '')
          ? (e as { code: Reason }).code
          : 'TELEMETRY_UNAVAILABLE';
    } finally {
      this.active--;
    }
  }
  private clearEntry(nodeId: string) {
    const entry = this.entries.get(nodeId);
    this.entries.delete(nodeId);
    entry?.cancel?.();
  }
  invalidate(nodeId: string) {
    this.clearEntry(nodeId);
    const preparation = this.preparations.get(nodeId);
    this.preparations.delete(nodeId);
    preparation?.abort.abort();
  }
  async close() {
    this.closing = true;
    const pending = [
      ...[...this.entries.values()].map((entry) => entry.pending),
      ...[...this.preparations.values()].map((entry) => entry.pending),
    ];
    for (const id of new Set([...this.entries.keys(), ...this.preparations.keys()])) this.invalidate(id);
    await Promise.allSettled(pending);
  }
}
