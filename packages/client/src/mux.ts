import { CrossnodeApiError } from './index.ts';
import type { StreamMetadata, StreamOptions, StreamReset } from './index.ts';

export type MuxChannelSource = 'system' | 'project' | 'session' | 'team' | 'connection';

export type MuxChannelSpec = {
  id: string;
  source: MuxChannelSource;
  target?: string;
  after: number;
  epoch?: string;
};

type MuxPacket<T> =
  | { type: 'open'; metadata: StreamMetadata }
  | { type: 'reset'; event: StreamReset }
  | { type: 'event'; event: T };

const MAX_MUX_QUEUE_PACKETS = 256;
const MAX_MUX_QUEUE_BYTES = 4 * 1024 * 1024;
const INITIAL_BATCH_MS = 10;
const MAX_INITIAL_QUERY_CHANNELS = 8;

class MuxPacketQueue<T> {
  private entries: Array<{ packet: MuxPacket<T>; bytes: number }> = [];
  private bytes = 0;
  private ended = false;
  private failure: unknown;
  private waiting: {
    resolve: (packet: MuxPacket<T> | undefined) => void;
    reject: (error: unknown) => void;
  } | null = null;

  push(packet: MuxPacket<T>, channelId: string) {
    if (this.ended) return;
    const bytes = JSON.stringify(packet).length * 2;
    if (this.entries.length >= MAX_MUX_QUEUE_PACKETS || this.bytes + bytes > MAX_MUX_QUEUE_BYTES) {
      this.fail(
        new CrossnodeApiError(
          'EVENT_STREAM_RESET',
          'The event consumer fell behind. Reload this view before resuming.',
          channelId,
        ),
      );
      return;
    }
    if (this.waiting) {
      const waiting = this.waiting;
      this.waiting = null;
      waiting.resolve(packet);
    } else {
      this.entries.push({ packet, bytes });
      this.bytes += bytes;
    }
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

  async take(): Promise<MuxPacket<T> | undefined> {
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

type ChannelEntry = {
  id: string;
  spec: MuxChannelSpec;
  queue: MuxPacketQueue<unknown>;
};

type ActiveConnection = {
  controller: AbortController;
  muxId: string | null;
  attachedIds: Set<string>;
  pendingSubscribe: Map<string, MuxChannelSpec>;
  pendingUnsubscribe: Set<string>;
  closed: boolean;
};

type MuxWireFrame =
  | { ch: string; type: 'open'; epoch?: string | null; last_sequence?: number | null }
  | { ch: string; type: 'reset'; event: StreamReset }
  | { ch: string; type: 'event'; event: unknown }
  | { ch: string; type: 'error'; code?: string; message?: string };

/**
 * Shares a single HTTP/1.1 SSE connection (`/api/v1/events/mux`) across all active
 * logical event subscriptions for a CrossnodeClient instance.
 */
export class EventMuxClient {
  private readonly base: string;
  private nextId = 0;
  private channels = new Map<string, ChannelEntry>();
  private connection: ActiveConnection | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  readonly stats = { connectionsOpened: 0, subscribePosts: 0, unsubscribePosts: 0 };

  constructor(base: string) {
    this.base = base;
  }

  async *subscribe<T>(
    spec: Omit<MuxChannelSpec, 'id'>,
    signal?: AbortSignal,
    onOpen?: (metadata: StreamMetadata) => void,
    options: StreamOptions = {},
  ): AsyncGenerator<T> {
    if (signal?.aborted) return;
    const id = 'ch' + String(++this.nextId);
    const fullSpec: MuxChannelSpec = {
      id,
      source: spec.source,
      ...(spec.target ? { target: spec.target } : {}),
      after: spec.after,
      ...(spec.epoch ? { epoch: spec.epoch } : {}),
    };
    const queue = new MuxPacketQueue<unknown>();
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
              200,
            );
          }
        } else {
          yield packet.event as T;
        }
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.detachChannel(id);
    }
  }

  private attachChannel(entry: ChannelEntry) {
    const conn = this.connection;
    if (conn && !conn.closed) {
      conn.attachedIds.add(entry.id);
      if (conn.muxId) {
        void this.postSubscribe(conn, [entry.spec]);
      } else {
        conn.pendingSubscribe.set(entry.id, entry.spec);
      }
      return;
    }
    this.scheduleConnect();
  }

  private detachChannel(id: string) {
    if (!this.channels.delete(id)) return;
    if (this.channels.size === 0) {
      if (this.connectTimer !== null) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      if (this.connection) {
        const conn = this.connection;
        conn.closed = true;
        this.connection = null;
        conn.controller.abort();
      }
      return;
    }
    const conn = this.connection;
    if (!conn || conn.closed || !conn.attachedIds.has(id)) return;
    conn.attachedIds.delete(id);
    if (conn.pendingSubscribe.has(id)) {
      conn.pendingSubscribe.delete(id);
      return;
    }
    if (conn.muxId) {
      void this.postUnsubscribe(conn, [id]);
    } else {
      conn.pendingUnsubscribe.add(id);
    }
  }

  private scheduleConnect() {
    if (this.connectTimer !== null || this.connection || this.channels.size === 0) return;
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      this.startConnection();
    }, INITIAL_BATCH_MS);
  }

  private startConnection() {
    if (this.connection || this.channels.size === 0) return;
    const allEntries = [...this.channels.values()];
    const initialEntries = allEntries.slice(0, MAX_INITIAL_QUERY_CHANNELS);
    const overflowEntries = allEntries.slice(MAX_INITIAL_QUERY_CHANNELS);
    const conn: ActiveConnection = {
      controller: new AbortController(),
      muxId: null,
      attachedIds: new Set(allEntries.map((entry) => entry.id)),
      pendingSubscribe: new Map(overflowEntries.map((entry) => [entry.id, entry.spec])),
      pendingUnsubscribe: new Set(),
      closed: false,
    };
    this.connection = conn;
    this.stats.connectionsOpened += 1;
    void this.runConnection(
      conn,
      initialEntries.map((entry) => entry.spec),
    );
  }

  private async postSubscribe(conn: ActiveConnection, specs: MuxChannelSpec[]) {
    if (!conn.muxId || conn.closed || !specs.length) return;
    this.stats.subscribePosts += 1;
    try {
      const response = await fetch(this.base + '/events/mux', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({
          mux_id: conn.muxId,
          op: 'subscribe',
          channels: specs,
        }),
        signal: conn.controller.signal,
      });
      if (!response.ok) {
        // Server no longer recognizes this mux stream or rejected the control call:
        // tear down the mux connection so channels cleanly reconnect.
        if (!conn.closed) {
          conn.closed = true;
          if (this.connection === conn) this.connection = null;
          conn.controller.abort();
        }
      }
    } catch {
      if (!conn.closed) {
        conn.closed = true;
        if (this.connection === conn) this.connection = null;
        conn.controller.abort();
      }
    }
  }

  private async postUnsubscribe(conn: ActiveConnection, ids: string[]) {
    if (!conn.muxId || conn.closed || !ids.length) return;
    this.stats.unsubscribePosts += 1;
    try {
      await fetch(this.base + '/events/mux', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({
          mux_id: conn.muxId,
          op: 'unsubscribe',
          channel_ids: ids,
        }),
        signal: conn.controller.signal,
      });
    } catch {
      /* Best-effort unsubscribe; closing the mux cleans up any remaining channels. */
    }
  }

  private async runConnection(conn: ActiveConnection, initialSpecs: MuxChannelSpec[]) {
    const requestId = crypto.randomUUID();
    let fatalError: unknown;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const query = initialSpecs.length
        ? '?channels=' + encodeURIComponent(JSON.stringify(initialSpecs))
        : '';
      let response: Response;
      try {
        response = await fetch(this.base + '/events/mux' + query, {
          headers: { 'X-Crossnode-Control': '1' },
          credentials: 'same-origin',
          signal: conn.controller.signal,
          redirect: 'error',
        });
      } catch {
        if (conn.closed || conn.controller.signal.aborted) return;
        throw new CrossnodeApiError(
          'TRANSPORT_UNKNOWN',
          'Multiplexed event stream connection failed.',
          requestId,
        );
      }
      if (!response.ok) {
        let code: string | undefined;
        let message: string | undefined;
        try {
          const parsed = (await response.json()) as {
            error?: { code?: string; message?: string };
          };
          code = parsed?.error?.code;
          message = parsed?.error?.message;
        } catch {}
        throw new CrossnodeApiError(
          code ??
            (response.status === 401
              ? 'AUTH_REQUIRED'
              : response.status === 403
                ? 'SCOPE_DENIED'
                : 'HTTP_ERROR'),
          message ?? 'The server did not return a successful multiplexed event stream.',
          requestId,
          response.status,
          [401, 403].includes(response.status) ? 'rejected' : 'unknown',
        );
      }
      const muxId = response.headers.get('X-Crossnode-Mux-Id');
      if (
        !response.body ||
        !response.headers.get('content-type')?.startsWith('text/event-stream') ||
        !muxId
      ) {
        throw new CrossnodeApiError(
          'INVALID_EVENT_STREAM',
          'Expected a multiplexed event stream response.',
          requestId,
          response.status,
        );
      }
      conn.muxId = muxId;

      if (conn.pendingSubscribe.size > 0) {
        const specs = [...conn.pendingSubscribe.values()];
        conn.pendingSubscribe.clear();
        void this.postSubscribe(conn, specs);
      }
      if (conn.pendingUnsubscribe.size > 0) {
        const ids = [...conn.pendingUnsubscribe];
        conn.pendingUnsubscribe.clear();
        void this.postUnsubscribe(conn, ids);
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!conn.closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 2 * 1024 * 1024) {
          throw new CrossnodeApiError(
            'INVALID_EVENT_STREAM',
            'Multiplexed event frame exceeds the supported bound.',
            requestId,
            response.status,
          );
        }
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const frameText = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const dataLine = frameText.split('\n').find((line) => line.startsWith('data: '));
          if (!dataLine) continue;
          let frame: MuxWireFrame;
          try {
            frame = JSON.parse(dataLine.slice(6)) as MuxWireFrame;
          } catch {
            throw new CrossnodeApiError(
              'INVALID_EVENT_STREAM',
              'Invalid multiplexed event JSON.',
              requestId,
              response.status,
            );
          }
          const target = typeof frame?.ch === 'string' ? this.channels.get(frame.ch) : undefined;
          if (!target) continue;
          if (frame.type === 'open') {
            target.queue.push(
              {
                type: 'open',
                metadata: {
                  epoch: typeof frame.epoch === 'string' ? frame.epoch : null,
                  last_sequence:
                    typeof frame.last_sequence === 'number' ? frame.last_sequence : null,
                },
              },
              target.id,
            );
          } else if (frame.type === 'reset') {
            target.queue.push({ type: 'reset', event: frame.event }, target.id);
          } else if (frame.type === 'event') {
            target.queue.push({ type: 'event', event: frame.event }, target.id);
          } else if (frame.type === 'error') {
            conn.attachedIds.delete(target.id);
            target.queue.fail(
              new CrossnodeApiError(
                frame.code ?? 'HTTP_ERROR',
                frame.message ?? 'Event channel failed.',
                target.id,
              ),
            );
          }
        }
      }
    } catch (error) {
      if (!conn.closed && !conn.controller.signal.aborted) {
        fatalError = error;
      }
    } finally {
      if (reader) {
        await reader.cancel().catch(() => {});
        try {
          reader.releaseLock();
        } catch {}
      }
      conn.closed = true;
      if (this.connection === conn) {
        this.connection = null;
      }
      for (const chId of conn.attachedIds) {
        const target = this.channels.get(chId);
        if (!target) continue;
        // Remove ended/failed channels from `this.channels` before checking whether any
        // newly added channels still need a fresh connection.
        this.channels.delete(chId);
        if (fatalError) target.queue.fail(fatalError);
        else target.queue.end();
      }
      conn.attachedIds.clear();
      conn.pendingSubscribe.clear();
      conn.pendingUnsubscribe.clear();
      if (this.channels.size > 0) {
        this.scheduleConnect();
      }
    }
  }
}
