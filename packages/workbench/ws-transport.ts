import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomBytes } from 'node:crypto';
import type { RawData, WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { fail, publicError } from '../contracts/src/index.ts';
import type { Host } from '../p0-host/src/host.ts';
import { requestErrorOutcome, type Backend } from '../coordinator/src/backend.ts';
import { rpcSchema } from '../coordinator/src/contracts.ts';
import {
  chatDraftKeyPattern,
  chatSendKeyPattern,
  chatSendPrefix,
  durableChatSendMethods,
} from './chat-storage-contract.ts';

let wsModule: Promise<typeof import('ws')> | undefined;
function loadWs(): Promise<typeof import('ws')> {
  return (wsModule ??= import('ws'));
}

export const MAX_WS_CONNECTIONS = 128;
export const MAX_WS_CHANNELS_PER_CONNECTION = 64;
export const WS_MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;
export const WS_LOW_PRIORITY_PAUSE_BYTES = 1 * 1024 * 1024;
export const WS_HARD_BUFFER_LIMIT_BYTES = 8 * 1024 * 1024;
const WS_HEARTBEAT_MS = 25_000;
const WS_PUMP_INTERVAL_MS = 250;
const HIGH_PRIORITY_EVENTS_PER_PASS = 100;
const LOW_PRIORITY_EVENTS_PER_PASS = 25;

const wsRequestIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const wsChannelIdSchema = z.string().regex(/^[a-zA-Z0-9_:-]{1,64}$/);
const muxChannelSpecSchema = z
  .object({
    id: wsChannelIdSchema,
    source: z.enum(['system', 'project', 'session', 'connection', 'team']),
    target: z.string().min(1).max(100).optional(),
    after: z.coerce.number().int().min(0).default(0),
    epoch: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,100}$/)
      .optional(),
  })
  .strict();

export type WsMuxChannelSpec = z.infer<typeof muxChannelSpecSchema>;

const chatStorageWriteSchema = z
  .object({
    key: z
      .string()
      .refine((value) => chatDraftKeyPattern.test(value) || chatSendKeyPattern.test(value)),
    value: z.string().max(1_000_000).nullable(),
  })
  .strict();

const savedSendSchema = z.object({
  requestId: z.string(),
  method: z.string(),
  persisted: z.literal(true),
});

const incomingFrameSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('ping'),
      id: z.string().max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('rpc'),
      id: wsRequestIdSchema,
      method: z.string().min(1).max(200),
      params: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('chat_storage'),
      id: wsRequestIdSchema,
      key: z.string(),
      value: z.string().nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('sub'),
      channels: z.array(muxChannelSpecSchema).min(1).max(MAX_WS_CHANNELS_PER_CONNECTION),
    })
    .strict(),
  z
    .object({
      type: z.literal('unsub'),
      channel_ids: z.array(wsChannelIdSchema).min(1).max(MAX_WS_CHANNELS_PER_CONNECTION),
    })
    .strict(),
]);

type LiveWsChannel = {
  id: string;
  source: Exclude<WsMuxChannelSpec['source'], 'team'>;
  target: string;
  cursor: number;
  activeEpoch: string;
  host: Host | null;
  unsubscribe?: () => void;
};

type ConnectionPage = {
  events: Array<{ sequence: number }>;
  first_available: number;
  history_truncated: boolean;
  epoch?: string;
  last_sequence?: number;
};

function rawDataToTextAndSize(data: RawData): { text: string; bytes: number } {
  if (Buffer.isBuffer(data)) return { text: data.toString('utf8'), bytes: data.length };
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data);
    return { text: merged.toString('utf8'), bytes: merged.length };
  }
  const buf = Buffer.from(data);
  return { text: buf.toString('utf8'), bytes: buf.byteLength };
}

function isHighPrioritySource(source: WsMuxChannelSpec['source']): boolean {
  return source === 'system' || source === 'project';
}

/**
 * Authenticated Owner-only full-duplex WebSocket transport (`/api/v1/ws`).
 * Carries concurrent RPCs, chat-storage writes, and prioritized multi-channel
 * event streams over a single TCP connection with per-lane backpressure.
 */
export class WorkbenchWsTransport {
  private sockets?: WebSocketServer;
  private closing = false;
  private pendingUpgrades = 0;
  private activeCleanups = new Set<() => void>();

  get connectionCount(): number {
    return this.activeCleanups.size;
  }

  async upgrade(
    backend: Backend,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    guard?: (method: string, params: Record<string, unknown>) => void,
  ) {
    if (this.closing) fail('BUSY', 'The WebSocket transport is stopping.');
    if (this.activeCleanups.size + this.pendingUpgrades >= MAX_WS_CONNECTIONS) {
      fail('BUSY', 'Too many active WebSocket transport connections.');
    }
    this.pendingUpgrades += 1;
    let handedOff = false;
    try {
      const { WebSocket, WebSocketServer } = await loadWs();
      if (socket.destroyed || this.closing) return;
      const sockets = (this.sockets ??= new WebSocketServer({
        noServer: true,
        maxPayload: WS_MAX_PAYLOAD_BYTES,
        perMessageDeflate: false,
      }));
      handedOff = true;
      sockets.handleUpgrade(request, socket, head, (ws) => {
        this.pendingUpgrades = Math.max(0, this.pendingUpgrades - 1);
        sockets.emit('connection', ws, request);
        this.connect(backend, ws, WebSocket.OPEN, guard);
      });
    } finally {
      if (!handedOff) {
        this.pendingUpgrades = Math.max(0, this.pendingUpgrades - 1);
      }
    }
  }

  private connect(
    backend: Backend,
    ws: WebSocket,
    wsOpen: number,
    guard?: (method: string, params: Record<string, unknown>) => void,
  ) {
    const wsId = randomBytes(16).toString('hex');
    const channels = new Map<string, LiveWsChannel>();
    const pendingChannelTokens = new Map<string, symbol>();
    let closed = false;
    let alive = true;
    let pumping = false;
    let wakeup: ReturnType<typeof setImmediate> | undefined;

    const sendControl = (frame: Record<string, unknown>): boolean => {
      if (closed || ws.readyState !== wsOpen) return false;
      if (ws.bufferedAmount > WS_HARD_BUFFER_LIMIT_BYTES) {
        ws.close(1013, 'Reconnect to resume');
        return false;
      }
      ws.send(JSON.stringify(frame));
      return true;
    };

    const sendEvent = (frame: Record<string, unknown>, highPriority: boolean): boolean => {
      if (closed || ws.readyState !== wsOpen) return false;
      if (ws.bufferedAmount > WS_HARD_BUFFER_LIMIT_BYTES) {
        ws.close(1013, 'Reconnect to resume');
        return false;
      }
      if (!highPriority && ws.bufferedAmount > WS_LOW_PRIORITY_PAUSE_BYTES) {
        return false;
      }
      ws.send(JSON.stringify(frame));
      return true;
    };

    const wake = () => {
      if (closed || wakeup || ws.readyState !== wsOpen) return;
      wakeup = setImmediate(() => {
        wakeup = undefined;
        void pump();
      });
    };

    const readConnectionPage = async (
      cursor: number,
      connectionId: string | undefined,
      limit: number,
    ): Promise<ConnectionPage> =>
      (
        (await backend.invoke({
          api_version: '1',
          request_id: randomBytes(16).toString('hex'),
          method: 'connections.events',
          params: { after: cursor, limit, connection_id: connectionId },
        })) as { data: ConnectionPage }
      ).data;

    const subscribeChannels = async (specs: WsMuxChannelSpec[]) => {
      for (const spec of specs) {
        if (closed || ws.readyState !== wsOpen) return;
        const existing = channels.get(spec.id);
        if (existing) {
          existing.unsubscribe?.();
          channels.delete(spec.id);
        }
        if (channels.size >= MAX_WS_CHANNELS_PER_CONNECTION) {
          sendControl({
            type: 'ev_err',
            ch: spec.id,
            code: 'BUSY',
            message: 'Too many channels on WebSocket transport.',
          });
          continue;
        }
        const token = Symbol();
        pendingChannelTokens.set(spec.id, token);
        try {
           if (spec.source === 'team') fail('NOT_FOUND', 'Fixed team events are no longer available.');
           const target = spec.target ?? '';
          let host: Host | null = null;
          if (spec.source === 'project') {
            if (!target) fail('INVALID_REQUEST', 'Project ID is required.');
            host = backend.requireOpen(target);
          } else if (spec.source === 'session') {
            if (!target) fail('INVALID_REQUEST', 'Session ID is required.');
            backend.sessions.get(target);
          }
          const initialPage =
            spec.source === 'connection'
              ? await readConnectionPage(spec.after, target || undefined, LOW_PRIORITY_EVENTS_PER_PASS)
              : null;
          if (closed || ws.readyState !== wsOpen || pendingChannelTokens.get(spec.id) !== token) {
            continue;
          }
          if (
            initialPage &&
            (typeof initialPage.epoch !== 'string' ||
              !Number.isSafeInteger(initialPage.last_sequence))
          ) {
            fail(
              'SERVICE_UPGRADE_REQUIRED',
              'Restart the connection service to enable event epochs.',
            );
          }
          const initialState = initialPage
            ? { epoch: initialPage.epoch!, last_sequence: initialPage.last_sequence! }
            : backend.eventState({
                source: spec.source as 'system' | 'project' | 'session',
                ...(spec.source === 'session'
                  ? { session_id: target }
                  : spec.source === 'project'
                    ? { project_id: target }
                    : {}),
              });
          const unsubscribe =
            spec.source === 'session' ? backend.sessions.subscribe(target, wake) : undefined;
          channels.set(spec.id, {
            id: spec.id,
            source: spec.source,
            target,
            cursor: spec.after,
            activeEpoch: spec.epoch ?? initialState.epoch,
            host,
            unsubscribe,
          });
          sendControl({
            type: 'ev_open',
            ch: spec.id,
            epoch: initialState.epoch,
            last_sequence: initialState.last_sequence,
          });
        } catch (error) {
          if (pendingChannelTokens.get(spec.id) !== token) continue;
          const safe = publicError(error);
          sendControl({
            type: 'ev_err',
            ch: spec.id,
            code: safe.code,
            message: safe.message,
          });
        } finally {
          if (pendingChannelTokens.get(spec.id) === token) {
            pendingChannelTokens.delete(spec.id);
          }
        }
      }
      if (channels.size > 0) wake();
    };

    const unsubscribeChannels = (ids: string[]) => {
      for (const channelId of ids) {
        pendingChannelTokens.delete(channelId);
        const existing = channels.get(channelId);
        if (!existing) continue;
        existing.unsubscribe?.();
        channels.delete(channelId);
      }
    };

    const pumpChannel = async (
      ch: LiveWsChannel,
      highPriority: boolean,
    ): Promise<{ needsDrain: boolean; paused: boolean }> => {
      if (closed || ws.readyState !== wsOpen || !channels.has(ch.id)) {
        return { needsDrain: false, paused: false };
      }
      if (ws.bufferedAmount > WS_HARD_BUFFER_LIMIT_BYTES) {
        ws.close(1013, 'Reconnect to resume');
        return { needsDrain: false, paused: true };
      }
      if (!highPriority && ws.bufferedAmount > WS_LOW_PRIORITY_PAUSE_BYTES) {
        return { needsDrain: false, paused: true };
      }
      const limit = highPriority ? HIGH_PRIORITY_EVENTS_PER_PASS : LOW_PRIORITY_EVENTS_PER_PASS;
      try {
        if (ch.host?.closed) {
          ch.unsubscribe?.();
          channels.delete(ch.id);
          sendControl({
            type: 'ev_err',
            ch: ch.id,
            code: 'NOT_FOUND',
            message: 'Project closed.',
          });
          return { needsDrain: false, paused: false };
        }
        const page =
          ch.source === 'connection'
            ? await readConnectionPage(ch.cursor, ch.target || undefined, limit)
            : null;
        if (closed || ws.readyState !== wsOpen || !channels.has(ch.id)) {
          return { needsDrain: false, paused: false };
        }
        if (
          page &&
          (typeof page.epoch !== 'string' || !Number.isSafeInteger(page.last_sequence))
        ) {
          ch.unsubscribe?.();
          channels.delete(ch.id);
          sendControl({
            type: 'ev_err',
            ch: ch.id,
            code: 'SERVICE_UPGRADE_REQUIRED',
            message: 'Restart the connection service to enable event epochs.',
          });
          return { needsDrain: false, paused: false };
        }
        const state = page
          ? { epoch: page.epoch!, last_sequence: page.last_sequence! }
          : backend.eventState({
              source: ch.source as 'system' | 'project' | 'session',
              ...(ch.source === 'session'
                ? { session_id: ch.target }
                : ch.source === 'project'
                  ? { project_id: ch.target }
                  : {}),
            });
        if (state.epoch !== ch.activeEpoch || ch.cursor > state.last_sequence) {
          const previousCursor = ch.cursor;
          const reason = state.epoch !== ch.activeEpoch ? 'epoch_changed' : 'cursor_ahead';
          if (
            !sendEvent(
              {
                type: 'ev_reset',
                ch: ch.id,
                event: {
                  sequence: 0,
                  kind: 'stream.reset',
                  epoch: state.epoch,
                  payload: { reason, previous_cursor: previousCursor },
                  created_at: new Date().toISOString(),
                },
              },
              highPriority,
            )
          ) {
            return { needsDrain: false, paused: !highPriority };
          }
          ch.cursor = 0;
          ch.activeEpoch = state.epoch;
          if (ch.source === 'connection') {
            return { needsDrain: true, paused: false };
          }
        }
        if (page?.history_truncated) {
          const nextCursor = page.first_available - 1;
          if (
            !sendEvent(
              {
                type: 'ev_reset',
                ch: ch.id,
                event: {
                  sequence: nextCursor,
                  kind: 'history.truncated',
                  connection_id: null,
                  details: { first_available: page.first_available },
                  created_at: new Date().toISOString(),
                },
              },
              highPriority,
            )
          ) {
            return { needsDrain: false, paused: !highPriority };
          }
          ch.cursor = nextCursor;
        }
        if (ch.source !== 'connection' && ch.cursor >= state.last_sequence) {
          return { needsDrain: false, paused: false };
        }
        const events =
          ch.source === 'connection'
            ? page!.events
            : ch.source === 'system'
              ? backend.managementEvents(ch.cursor, limit)
               : ch.source === 'session'
                 ? backend.sessions.events(ch.target, ch.cursor, limit)
                 : ch.host!.store.localEvents(ch.cursor, limit);
        for (const event of events) {
          if (!sendEvent({ type: 'ev', ch: ch.id, event }, highPriority)) {
            return { needsDrain: false, paused: !highPriority };
          }
          ch.cursor = event.sequence;
        }
        return { needsDrain: events.length === limit, paused: false };
      } catch (error) {
        ch.unsubscribe?.();
        channels.delete(ch.id);
        const safe = publicError(error);
        sendControl({
          type: 'ev_err',
          ch: ch.id,
          code: safe.code,
          message: safe.message,
        });
        return { needsDrain: false, paused: false };
      }
    };

    const pump = async () => {
      if (closed || pumping || ws.readyState !== wsOpen) return;
      if (ws.bufferedAmount > WS_HARD_BUFFER_LIMIT_BYTES) {
        ws.close(1013, 'Reconnect to resume');
        return;
      }
      pumping = true;
      try {
        const highPriorityChannels: LiveWsChannel[] = [];
        const lowPriorityChannels: LiveWsChannel[] = [];
        for (const ch of channels.values()) {
          if (isHighPrioritySource(ch.source)) highPriorityChannels.push(ch);
          else lowPriorityChannels.push(ch);
        }
        let needsDrain = false;
        let lowPriorityPaused = false;

        // Pump high-priority system/project lanes first so they are never starved by noisy sessions.
        for (const ch of highPriorityChannels) {
          if (closed || ws.readyState !== wsOpen) break;
          const result = await pumpChannel(ch, true);
          if (result.needsDrain) needsDrain = true;
        }

        // Pump low-priority session and connection lanes with per-channel fairness and a 1 MiB pause.
        for (const ch of lowPriorityChannels) {
          if (closed || ws.readyState !== wsOpen) break;
          if (ws.bufferedAmount > WS_LOW_PRIORITY_PAUSE_BYTES) {
            lowPriorityPaused = true;
            break;
          }
          const result = await pumpChannel(ch, false);
          if (result.paused) {
            lowPriorityPaused = true;
            break;
          }
          if (result.needsDrain) needsDrain = true;
        }

        if (needsDrain && !lowPriorityPaused && !closed && ws.readyState === wsOpen) {
          wake();
        }
      } finally {
        pumping = false;
      }
    };

    const handleRpc = async (
      msg: { id: string; method: string; params?: unknown },
      rawBytes: number,
    ) => {
      let dispatched = false;
      try {
        if (
          rawBytes > 4 * 1024 * 1024 &&
          !['artifacts.import_file', 'character_media.import'].includes(msg.method)
        ) {
          fail('OUTPUT_LIMIT', 'Request too large.');
        }
        const request = rpcSchema.parse({
          api_version: '1',
          request_id: msg.id,
          method: msg.method,
          params: msg.params,
        });
        guard?.(request.method, request.params);
        dispatched = true;
        const payload = await backend.invoke(request);
        sendControl({ type: 'rpc_res', id: msg.id, status: 200, payload });
      } catch (error) {
        sendControl({
          type: 'rpc_res',
          id: msg.id,
          status: 400,
          payload: {
            api_version: '1',
            request_id: msg.id,
            ok: false,
            error: {
              ...publicError(error),
              outcome: dispatched ? requestErrorOutcome(error) : 'rejected',
            },
          },
        });
      }
    };

    const handleChatStorage = (msg: { id: string; key: string; value: string | null }) => {
      try {
        const { key, value } = chatStorageWriteSchema.parse({ key: msg.key, value: msg.value });
        if (value !== null && chatSendKeyPattern.test(key)) {
          const parsed = savedSendSchema.safeParse(JSON.parse(value));
          if (
            !parsed.success ||
            key !== chatSendPrefix + parsed.data.requestId ||
            !durableChatSendMethods.has(parsed.data.method)
          ) {
            fail('INVALID_REQUEST', 'Invalid saved chat send.');
          }
        }
        if (value === null) {
          backend.db.prepare('DELETE FROM workbench_chat_storage WHERE key=?').run(key);
        } else {
          backend.db
            .prepare(
              `INSERT INTO workbench_chat_storage(key,value) VALUES(?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
            )
            .run(key, value);
        }
        sendControl({ type: 'chat_storage_res', id: msg.id, ok: true });
      } catch (error) {
        sendControl({
          type: 'chat_storage_res',
          id: msg.id,
          ok: false,
          status: 400,
          error: publicError(error),
        });
      }
    };

    const heartbeat = setInterval(() => {
      if (closed) return;
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }, WS_HEARTBEAT_MS);
    heartbeat.unref();
    ws.on('pong', () => {
      alive = true;
    });

    const pumpTimer = setInterval(() => {
      void pump();
    }, WS_PUMP_INTERVAL_MS);
    pumpTimer.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearInterval(pumpTimer);
      if (wakeup) {
        clearImmediate(wakeup);
        wakeup = undefined;
      }
      pendingChannelTokens.clear();
      for (const ch of channels.values()) ch.unsubscribe?.();
      channels.clear();
      this.activeCleanups.delete(cleanup);
    };
    this.activeCleanups.add(cleanup);
    ws.once('close', cleanup);
    ws.once('error', cleanup);

    ws.on('message', (data, isBinary) => {
      if (closed) return;
      if (isBinary) {
        ws.close(1008, 'Binary frames are not supported');
        return;
      }
      const { text, bytes } = rawDataToTextAndSize(data);
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        ws.close(1008, 'Malformed JSON');
        return;
      }
      const parsed = incomingFrameSchema.safeParse(raw);
      if (!parsed.success) {
        sendControl({
          type: 'error',
          error: { code: 'INVALID_REQUEST', message: 'Invalid WebSocket frame.' },
        });
        return;
      }
      const msg = parsed.data;
      if (msg.type === 'ping') {
        sendControl({ type: 'pong', ...(msg.id ? { id: msg.id } : {}) });
      } else if (msg.type === 'rpc') {
        void handleRpc(msg, bytes);
      } else if (msg.type === 'chat_storage') {
        handleChatStorage(msg);
      } else if (msg.type === 'sub') {
        void subscribeChannels(msg.channels);
      } else if (msg.type === 'unsub') {
        unsubscribeChannels(msg.channel_ids);
      }
    });

    sendControl({ type: 'ready', version: 1, ws_id: wsId });
  }

  close() {
    this.closing = true;
    for (const cleanup of [...this.activeCleanups]) cleanup();
    this.activeCleanups.clear();
    if (!this.sockets) return;
    for (const client of this.sockets.clients) client.terminate();
    this.sockets.close();
  }
}
