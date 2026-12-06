import { CrossnodeApiError } from './index.ts';
import type { StreamMetadata, StreamOptions, StreamReset } from './index.ts';
import type { MuxChannelSpec } from './mux.ts';

/**
 * Thrown strictly BEFORE a frame has been sent on the wire (e.g. WebSocket handshake
 * failed/timed out or transport is in degraded cooldown), signalling `CrossnodeClient`
 * that falling back to HTTP with the exact same `requestId` is safe.
 */
export class WsFallbackError extends Error {
  constructor(message = 'WebSocket transport unavailable before send.') {
    super(message);
    this.name = 'WsFallbackError';
  }
}

export type WsTransportStats = {
  connectionsOpened: number;
  rpcCount: number;
  chatStorageCount: number;
  eventSubscribes: number;
  eventUnsubscribes: number;
  fallbackCount: number;
  connected: boolean;
};

export type WorkbenchWsClientOptions = {
  handshakeTimeoutMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  degradedCooldownMs?: number;
  initialBatchMs?: number;
  createWebSocket?: (url: string) => WebSocket;
};

export type WsRpcRawResponse = {
  status: number;
  payload: unknown;
};

type WsPacket<T> =
  | { type: 'open'; metadata: StreamMetadata }
  | { type: 'reset'; event: StreamReset }
  | { type: 'event'; event: T };

type ServerFrame =
  | { type: 'ready'; version?: number; ws_id?: string }
  | { type: 'rpc_res'; id?: string; status?: number; payload?: unknown }
  | {
      type: 'chat_storage_res';
      id?: string;
      ok?: boolean;
      status?: number;
      error?: { code?: string; message?: string };
    }
  | { type: 'ev_open'; ch?: string; epoch?: string | null; last_sequence?: number | null }
  | { type: 'ev_reset'; ch?: string; event?: StreamReset }
  | { type: 'ev'; ch?: string; event?: unknown }
  | { type: 'ev_err'; ch?: string; code?: string; message?: string }
  | { type: 'pong'; id?: string };

const WS_OPEN = 1;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const DEGRADED_COOLDOWN_MS = 30_000;
const INITIAL_BATCH_MS = 10;
const MAX_WS_QUEUE_PACKETS = 256;
const MAX_WS_QUEUE_BYTES = 4 * 1024 * 1024;
const TRANSPORT_UNKNOWN_MESSAGE =
  'No confirmed response. Query current state or reuse the same request ID; do not blindly retry a mutation.';

function unrefTimer(timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | null): void {
  if (timer && typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }
}

export function buildWorkbenchWsUrl(base: string): string {
  const trimmed = base.replace(/\/$/, '');
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^http/i, 'ws') + '/ws';
  }
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed + '/ws';
  }
  if (typeof window === 'undefined' || !window.location?.origin) {
    throw new WsFallbackError('Cannot resolve relative WebSocket URL without window.location.origin.');
  }
  const resolved = new URL(trimmed + '/ws', window.location.origin);
  resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
  return resolved.toString();
}

function decodeWsMessageData(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return null;
}

class WsPacketQueue<T> {
  private entries: Array<{ packet: WsPacket<T>; bytes: number }> = [];
  private bytes = 0;
  private ended = false;
  private failure: unknown;
  private waiting: {
    resolve: (packet: WsPacket<T> | undefined) => void;
    reject: (error: unknown) => void;
  } | null = null;

  push(packet: WsPacket<T>, channelId: string): boolean {
    if (this.ended) return false;
    const bytes = JSON.stringify(packet).length * 2;
    if (this.entries.length >= MAX_WS_QUEUE_PACKETS || this.bytes + bytes > MAX_WS_QUEUE_BYTES) {
      this.fail(
        new CrossnodeApiError(
          'EVENT_STREAM_RESET',
          'The event consumer fell behind. Reload this view before resuming.',
          channelId,
        ),
      );
      return false;
    }
    if (this.waiting) {
      const waiting = this.waiting;
      this.waiting = null;
      waiting.resolve(packet);
    } else {
      this.entries.push({ packet, bytes });
      this.bytes += bytes;
    }
    return true;
  }

  fail(error: unknown) {
    if (this.ended && this.failure) return;
    this.failure = error;
    this.ended = true;
    this.entries = [];
    this.bytes = 0;
    this.waiting?.reject(error);
    this.waiting = null;
  }

  end(discard = false) {
    this.ended = true;
    if (discard) {
      this.entries = [];
      this.bytes = 0;
    }
    if (!this.entries.length) {
      this.waiting?.resolve(undefined);
      this.waiting = null;
    }
  }

  async take(): Promise<WsPacket<T> | undefined> {
    if (this.failure) throw this.failure;
    const entry = this.entries.shift();
    if (entry) {
      this.bytes -= entry.bytes;
      return entry.packet;
    }
    if (this.ended) return undefined;
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
    });
  }
}

type PendingRpc = {
  resolve: (result: WsRpcRawResponse) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

type PendingStorage = {
  resolve: () => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

type ChannelEntry = {
  id: string;
  spec: MuxChannelSpec;
  queue: WsPacketQueue<unknown>;
};

type ActiveWsConnection = {
  ws: WebSocket;
  opened: boolean;
  ready: boolean;
  wsId: string | null;
  closed: boolean;
  readyPromise: Promise<ActiveWsConnection>;
  resolveReady: (conn: ActiveWsConnection) => void;
  rejectReady: (error: Error) => void;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  pongTimer: ReturnType<typeof setTimeout> | null;
  pendingRpcs: Map<string, PendingRpc>;
  pendingStorage: Map<string, PendingStorage>;
  attachedChannelIds: Set<string>;
};

/**
 * Full-duplex WebSocket transport multiplexing RPCs, `chat_storage` writes, and all
 * 5 logical event stream sources over one `/api/v1/ws` connection per CrossnodeClient.
 */
export class WorkbenchWsClient {
  private readonly base: string;
  private readonly handshakeTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly degradedCooldownMs: number;
  private readonly initialBatchMs: number;
  private readonly createWebSocket: (url: string) => WebSocket;

  private connection: ActiveWsConnection | null = null;
  private channels = new Map<string, ChannelEntry>();
  private pendingSubs = new Map<string, MuxChannelSpec>();
  private subBatchTimer: ReturnType<typeof setTimeout> | null = null;
  private nextChannelId = 0;
  private pingSeq = 0;
  private degradedUntil = 0;
  private closed = false;

  readonly stats: WsTransportStats = {
    connectionsOpened: 0,
    rpcCount: 0,
    chatStorageCount: 0,
    eventSubscribes: 0,
    eventUnsubscribes: 0,
    fallbackCount: 0,
    connected: false,
  };

  constructor(base: string, options: WorkbenchWsClientOptions = {}) {
    this.base = base;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    this.pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
    this.pongTimeoutMs = options.pongTimeoutMs ?? PONG_TIMEOUT_MS;
    this.degradedCooldownMs = options.degradedCooldownMs ?? DEGRADED_COOLDOWN_MS;
    this.initialBatchMs = options.initialBatchMs ?? INITIAL_BATCH_MS;
    this.createWebSocket = options.createWebSocket ?? ((url) => new WebSocket(url));
  }

  isAvailable(): boolean {
    return !this.closed && Date.now() >= this.degradedUntil;
  }

  recordFallback(): void {
    this.stats.fallbackCount += 1;
  }

  async call(
    method: string,
    params: unknown,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<WsRpcRawResponse> {
    if (signal?.aborted) {
      throw new CrossnodeApiError('TRANSPORT_UNKNOWN', TRANSPORT_UNKNOWN_MESSAGE, requestId);
    }
    if (!this.isAvailable()) {
      throw new WsFallbackError('WebSocket transport is unavailable.');
    }
    const conn = await this.awaitReady(requestId, signal);
    if (signal?.aborted) {
      throw new CrossnodeApiError('TRANSPORT_UNKNOWN', TRANSPORT_UNKNOWN_MESSAGE, requestId);
    }
    if (conn.closed || !conn.ready || conn.ws.readyState !== WS_OPEN) {
      throw new WsFallbackError('WebSocket closed before sending RPC.');
    }
    const frame = JSON.stringify({
      type: 'rpc',
      id: requestId,
      method,
      params: params === undefined ? {} : params,
    });
    return new Promise<WsRpcRawResponse>((resolve, reject) => {
      const onAbort = () => {
        if (!conn.pendingRpcs.delete(requestId)) return;
        cleanup();
        reject(new CrossnodeApiError('TRANSPORT_UNKNOWN', TRANSPORT_UNKNOWN_MESSAGE, requestId));
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      conn.pendingRpcs.set(requestId, { resolve, reject, cleanup });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        conn.ws.send(frame);
        this.stats.rpcCount += 1;
      } catch {
        conn.pendingRpcs.delete(requestId);
        cleanup();
        reject(new WsFallbackError('WebSocket send failed before transmission.'));
      }
    });
  }

  async writeChatStorage(
    key: string,
    value: string | null,
    signal?: AbortSignal,
  ): Promise<void> {
    const id = crypto.randomUUID();
    if (signal?.aborted) {
      throw new CrossnodeApiError('TRANSPORT_UNKNOWN', 'Chat storage write aborted.', id);
    }
    if (!this.isAvailable()) {
      throw new WsFallbackError('WebSocket transport is unavailable.');
    }
    const conn = await this.awaitReady(id, signal);
    if (signal?.aborted) {
      throw new CrossnodeApiError('TRANSPORT_UNKNOWN', 'Chat storage write aborted.', id);
    }
    if (conn.closed || !conn.ready || conn.ws.readyState !== WS_OPEN) {
      throw new WsFallbackError('WebSocket closed before sending chat_storage write.');
    }
    const frame = JSON.stringify({ type: 'chat_storage', id, key, value });
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        if (!conn.pendingStorage.delete(id)) return;
        cleanup();
        reject(new CrossnodeApiError('TRANSPORT_UNKNOWN', 'Chat storage write aborted.', id));
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      conn.pendingStorage.set(id, { resolve, reject, cleanup });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        conn.ws.send(frame);
        this.stats.chatStorageCount += 1;
      } catch {
        conn.pendingStorage.delete(id);
        cleanup();
        reject(new WsFallbackError('WebSocket send failed before chat_storage transmission.'));
      }
    });
  }

  async *subscribe<T>(
    spec: Omit<MuxChannelSpec, 'id'>,
    signal?: AbortSignal,
    onOpen?: (metadata: StreamMetadata) => void,
    options: StreamOptions = {},
  ): AsyncGenerator<T> {
    if (signal?.aborted) return;
    if (!this.isAvailable()) {
      throw new WsFallbackError('WebSocket transport is unavailable.');
    }
    const id = 'ws' + String(++this.nextChannelId);
    const fullSpec: MuxChannelSpec = {
      id,
      source: spec.source,
      ...(spec.target ? { target: spec.target } : {}),
      after: spec.after,
      ...(spec.epoch ? { epoch: spec.epoch } : {}),
    };
    const queue = new WsPacketQueue<unknown>();
    const entry: ChannelEntry = { id, spec: fullSpec, queue };
    this.channels.set(id, entry);

    const onAbort = () => {
      queue.end(true);
      this.detachChannel(id);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    this.attachChannel(entry);

    try {
      while (!signal?.aborted) {
        const packet = await queue.take();
        if (!packet) break;
        if (packet.type === 'open') {
          onOpen?.(packet.metadata);
        } else if (packet.type === 'reset') {
          if (options.onReset) {
            options.onReset(packet.event);
          } else {
            throw new CrossnodeApiError(
              'EVENT_STREAM_RESET',
              'Event history changed. Clear the saved cursor and reload this view.',
              id,
            );
          }
        } else {
          yield packet.event as T;
        }
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      queue.end(true);
      this.detachChannel(id);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearSubBatchTimer();
    const conn = this.connection;
    if (conn) {
      this.teardownConnection(conn, true);
    }
    for (const [id, entry] of this.channels) {
      this.channels.delete(id);
      this.pendingSubs.delete(id);
      entry.queue.end(true);
    }
    this.pendingSubs.clear();
    this.stats.connected = false;
  }

  private markDegraded(): void {
    this.degradedUntil = Date.now() + this.degradedCooldownMs;
  }

  private clearSubBatchTimer(): void {
    if (this.subBatchTimer !== null) {
      clearTimeout(this.subBatchTimer);
      this.subBatchTimer = null;
    }
  }

  private async awaitReady(requestId: string, signal?: AbortSignal): Promise<ActiveWsConnection> {
    const conn = this.ensureConnection();
    if (conn.ready && !conn.closed && conn.ws.readyState === WS_OPEN) return conn;
    if (!signal) return conn.readyPromise;
    return new Promise<ActiveWsConnection>((resolve, reject) => {
      if (signal.aborted) {
        reject(new CrossnodeApiError('TRANSPORT_UNKNOWN', TRANSPORT_UNKNOWN_MESSAGE, requestId));
        return;
      }
      const onAbort = () => {
        reject(new CrossnodeApiError('TRANSPORT_UNKNOWN', TRANSPORT_UNKNOWN_MESSAGE, requestId));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      conn.readyPromise.then(
        (readyConn) => {
          signal.removeEventListener('abort', onAbort);
          resolve(readyConn);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  private ensureConnection(): ActiveWsConnection {
    if (this.connection && !this.connection.closed) {
      return this.connection;
    }
    const url = buildWorkbenchWsUrl(this.base);
    let ws: WebSocket;
    try {
      ws = this.createWebSocket(url);
    } catch {
      this.markDegraded();
      throw new WsFallbackError('Failed to construct WebSocket client.');
    }

    let resolveReady!: (conn: ActiveWsConnection) => void;
    let rejectReady!: (error: Error) => void;
    const readyPromise = new Promise<ActiveWsConnection>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    readyPromise.catch(() => {});

    const conn: ActiveWsConnection = {
      ws,
      opened: false,
      ready: false,
      wsId: null,
      closed: false,
      readyPromise,
      resolveReady,
      rejectReady,
      handshakeTimer: null,
      pingTimer: null,
      pongTimer: null,
      pendingRpcs: new Map(),
      pendingStorage: new Map(),
      attachedChannelIds: new Set(),
    };
    this.connection = conn;

    conn.handshakeTimer = setTimeout(() => {
      if (conn.closed || conn.ready) return;
      this.markDegraded();
      this.teardownConnection(conn, false, new WsFallbackError('WebSocket handshake timed out.'));
    }, this.handshakeTimeoutMs);
    unrefTimer(conn.handshakeTimer);

    ws.onopen = () => {
      if (conn.closed) {
        try {
          ws.close(1000, 'closed');
        } catch {}
        return;
      }
      conn.opened = true;
    };

    ws.onmessage = (event) => {
      if (conn.closed) return;
      const text = decodeWsMessageData(event.data);
      if (text === null) return;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(text) as ServerFrame;
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') return;
      this.handleFrame(conn, frame);
    };

    ws.onerror = () => {
      if (conn.closed) return;
      // Wait for onclose in standard browsers; if readyState is already CLOSED or
      // the mock socket never fires onclose after error, teardown immediately on CLOSED.
      if (ws.readyState === 3) {
        if (!conn.ready) this.markDegraded();
        this.teardownConnection(
          conn,
          false,
          conn.ready ? undefined : new WsFallbackError('WebSocket connection error before ready.'),
        );
      }
    };

    ws.onclose = () => {
      if (conn.closed) return;
      if (!conn.ready) this.markDegraded();
      this.teardownConnection(
        conn,
        false,
        conn.ready ? undefined : new WsFallbackError('WebSocket closed before ready.'),
      );
    };

    return conn;
  }

  private startHeartbeat(conn: ActiveWsConnection): void {
    if (this.pingIntervalMs <= 0 || conn.closed) return;
    conn.pingTimer = setInterval(() => {
      if (conn.closed || !conn.ready || conn.ws.readyState !== WS_OPEN) return;
      if (conn.pongTimer !== null) return;
      const pingId = 'p' + String(++this.pingSeq);
      try {
        conn.ws.send(JSON.stringify({ type: 'ping', id: pingId }));
      } catch {
        this.teardownConnection(conn, false);
        return;
      }
      conn.pongTimer = setTimeout(() => {
        conn.pongTimer = null;
        if (conn.closed) return;
        this.teardownConnection(conn, false);
      }, this.pongTimeoutMs);
      unrefTimer(conn.pongTimer);
    }, this.pingIntervalMs);
    unrefTimer(conn.pingTimer);
  }

  private handleFrame(conn: ActiveWsConnection, frame: ServerFrame): void {
    if (frame.type === 'ready') {
      if (conn.ready) return;
      if (conn.handshakeTimer !== null) {
        clearTimeout(conn.handshakeTimer);
        conn.handshakeTimer = null;
      }
      conn.opened = true;
      conn.ready = true;
      conn.wsId = typeof frame.ws_id === 'string' ? frame.ws_id : null;
      this.stats.connectionsOpened += 1;
      this.stats.connected = true;
      this.startHeartbeat(conn);
      conn.resolveReady(conn);
      if (this.pendingSubs.size > 0) {
        this.scheduleFlushPendingSubs(conn);
      }
      return;
    }

    if (frame.type === 'pong') {
      if (conn.pongTimer !== null) {
        clearTimeout(conn.pongTimer);
        conn.pongTimer = null;
      }
      return;
    }

    if (frame.type === 'rpc_res') {
      if (typeof frame.id !== 'string') return;
      const pending = conn.pendingRpcs.get(frame.id);
      if (!pending) return;
      conn.pendingRpcs.delete(frame.id);
      pending.cleanup();
      pending.resolve({
        status: typeof frame.status === 'number' ? frame.status : 200,
        payload: frame.payload,
      });
      return;
    }

    if (frame.type === 'chat_storage_res') {
      if (typeof frame.id !== 'string') return;
      const pending = conn.pendingStorage.get(frame.id);
      if (!pending) return;
      conn.pendingStorage.delete(frame.id);
      pending.cleanup();
      if (frame.ok === true) {
        pending.resolve();
      } else {
        const status = typeof frame.status === 'number' ? frame.status : 400;
        const code =
          typeof frame.error?.code === 'string' && frame.error.code
            ? frame.error.code
            : status === 401
              ? 'AUTH_REQUIRED'
              : status === 403
                ? 'SCOPE_DENIED'
                : 'HTTP_ERROR';
        const message =
          typeof frame.error?.message === 'string' && frame.error.message
            ? frame.error.message
            : 'Chat storage write failed';
        pending.reject(
          new CrossnodeApiError(
            code,
            message,
            frame.id,
            status,
            [400, 401, 403].includes(status) ? 'rejected' : 'unknown',
          ),
        );
      }
      return;
    }

    if (
      frame.type === 'ev_open' ||
      frame.type === 'ev_reset' ||
      frame.type === 'ev' ||
      frame.type === 'ev_err'
    ) {
      const ch = typeof frame.ch === 'string' ? frame.ch : '';
      const target = ch ? this.channels.get(ch) : undefined;
      if (!target) return;
      if (frame.type === 'ev_open') {
        const ok = target.queue.push(
          {
            type: 'open',
            metadata: {
              epoch: typeof frame.epoch === 'string' ? frame.epoch : null,
              last_sequence: typeof frame.last_sequence === 'number' ? frame.last_sequence : null,
            },
          },
          target.id,
        );
        if (!ok) this.detachChannel(target.id);
      } else if (frame.type === 'ev_reset') {
        if (!frame.event) return;
        const ok = target.queue.push({ type: 'reset', event: frame.event }, target.id);
        if (!ok) this.detachChannel(target.id);
      } else if (frame.type === 'ev') {
        const ok = target.queue.push({ type: 'event', event: frame.event }, target.id);
        if (!ok) this.detachChannel(target.id);
      } else if (frame.type === 'ev_err') {
        conn.attachedChannelIds.delete(target.id);
        this.channels.delete(target.id);
        target.queue.fail(
          new CrossnodeApiError(
            typeof frame.code === 'string' && frame.code ? frame.code : 'HTTP_ERROR',
            typeof frame.message === 'string' && frame.message
              ? frame.message
              : 'Event channel failed.',
            target.id,
          ),
        );
      }
    }
  }

  private attachChannel(entry: ChannelEntry): void {
    const conn = this.connection;
    if (
      conn &&
      !conn.closed &&
      conn.ready &&
      conn.ws.readyState === WS_OPEN &&
      this.subBatchTimer === null
    ) {
      conn.attachedChannelIds.add(entry.id);
      this.stats.eventSubscribes += 1;
      try {
        conn.ws.send(JSON.stringify({ type: 'sub', channels: [entry.spec] }));
      } catch {
        conn.attachedChannelIds.delete(entry.id);
        this.channels.delete(entry.id);
        entry.queue.fail(
          new CrossnodeApiError(
            'TRANSPORT_UNKNOWN',
            'WebSocket event subscribe failed.',
            entry.id,
          ),
        );
      }
      return;
    }

    this.pendingSubs.set(entry.id, entry.spec);
    if (conn && !conn.closed && conn.ready && conn.ws.readyState === WS_OPEN) {
      // Initial batch timer is already armed; this channel piggybacks on the same `sub` frame.
      return;
    }
    try {
      this.ensureConnection();
    } catch (error) {
      this.pendingSubs.delete(entry.id);
      this.channels.delete(entry.id);
      entry.queue.fail(error);
    }
  }

  private scheduleFlushPendingSubs(conn: ActiveWsConnection): void {
    if (this.subBatchTimer !== null) return;
    if (this.initialBatchMs <= 0) {
      this.flushPendingSubs(conn);
      return;
    }
    this.subBatchTimer = setTimeout(() => {
      this.subBatchTimer = null;
      this.flushPendingSubs(conn);
    }, this.initialBatchMs);
    unrefTimer(this.subBatchTimer);
  }

  private flushPendingSubs(conn: ActiveWsConnection): void {
    if (this.pendingSubs.size === 0) return;
    if (conn.closed || !conn.ready || conn.ws.readyState !== WS_OPEN) return;
    const specs: MuxChannelSpec[] = [];
    for (const [id, spec] of this.pendingSubs) {
      if (this.channels.has(id)) specs.push(spec);
    }
    this.pendingSubs.clear();
    if (specs.length === 0) return;
    for (const spec of specs) {
      conn.attachedChannelIds.add(spec.id);
    }
    this.stats.eventSubscribes += specs.length;
    try {
      conn.ws.send(JSON.stringify({ type: 'sub', channels: specs }));
    } catch {
      this.teardownConnection(conn, false);
    }
  }

  private detachChannel(channelId: string): void {
    this.channels.delete(channelId);
    this.pendingSubs.delete(channelId);
    const conn = this.connection;
    if (!conn || conn.closed) return;
    if (conn.attachedChannelIds.delete(channelId) && conn.ready && conn.ws.readyState === WS_OPEN) {
      this.stats.eventUnsubscribes += 1;
      try {
        conn.ws.send(JSON.stringify({ type: 'unsub', channel_ids: [channelId] }));
      } catch {
        /* Best-effort unsubscribe; connection close cleans up server-side state. */
      }
    }
  }

  private teardownConnection(
    conn: ActiveWsConnection,
    intentional: boolean,
    preReadyError?: WsFallbackError,
  ): void {
    if (conn.closed) return;
    conn.closed = true;
    this.clearSubBatchTimer();
    if (conn.handshakeTimer !== null) {
      clearTimeout(conn.handshakeTimer);
      conn.handshakeTimer = null;
    }
    if (conn.pingTimer !== null) {
      clearInterval(conn.pingTimer);
      conn.pingTimer = null;
    }
    if (conn.pongTimer !== null) {
      clearTimeout(conn.pongTimer);
      conn.pongTimer = null;
    }
    if (this.connection === conn) {
      this.connection = null;
    }
    this.stats.connected = false;

    try {
      conn.ws.onopen = null;
      conn.ws.onmessage = null;
      conn.ws.onerror = null;
      conn.ws.onclose = null;
      if (conn.ws.readyState === 0 || conn.ws.readyState === WS_OPEN) {
        conn.ws.close(1000, intentional ? 'client_closed' : 'transport_reset');
      }
    } catch {
      /* Ignore close errors on already-closed sockets. */
    }

    if (!conn.ready) {
      const err =
        preReadyError ?? new WsFallbackError('WebSocket closed before ready handshake.');
      conn.rejectReady(err);
      for (const id of [...this.pendingSubs.keys()]) {
        this.pendingSubs.delete(id);
        const entry = this.channels.get(id);
        if (!entry) continue;
        this.channels.delete(id);
        if (intentional) entry.queue.end(true);
        else entry.queue.fail(err);
      }
    }

    for (const [reqId, pending] of conn.pendingRpcs) {
      conn.pendingRpcs.delete(reqId);
      pending.cleanup();
      pending.reject(new CrossnodeApiError('TRANSPORT_UNKNOWN', TRANSPORT_UNKNOWN_MESSAGE, reqId));
    }

    for (const [id, pending] of conn.pendingStorage) {
      conn.pendingStorage.delete(id);
      pending.cleanup();
      pending.reject(
        new CrossnodeApiError(
          'TRANSPORT_UNKNOWN',
          'Chat storage write connection closed without confirmation.',
          id,
        ),
      );
    }

    if (conn.ready) {
      for (const chId of [...this.pendingSubs.keys()]) {
        this.pendingSubs.delete(chId);
        const target = this.channels.get(chId);
        if (!target) continue;
        this.channels.delete(chId);
        if (intentional) target.queue.end(true);
        else
          target.queue.fail(
            new CrossnodeApiError('TRANSPORT_UNKNOWN', 'WebSocket event stream disconnected.', chId),
          );
      }
      for (const chId of conn.attachedChannelIds) {
        const target = this.channels.get(chId);
        if (!target) continue;
        this.channels.delete(chId);
        if (intentional) target.queue.end(true);
        else
          target.queue.fail(
            new CrossnodeApiError('TRANSPORT_UNKNOWN', 'WebSocket event stream disconnected.', chId),
          );
      }
      conn.attachedChannelIds.clear();
    }
  }
}
