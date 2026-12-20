import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { RawData, WebSocket, WebSocketServer } from 'ws';
import { id, publicError, fail } from '../contracts/src/index.ts';
import type { Backend } from '../coordinator/src/backend.ts';
import type { BrowserLiveFrame, BrowserOwnerInput } from '../coordinator/src/browser-live.ts';
import { browserTaskTargetSchema } from '../coordinator/src/task-browser-contracts.ts';

let wsModule: Promise<typeof import('ws')> | undefined;
function loadWs(): Promise<typeof import('ws')> {
  return (wsModule ??= import('ws'));
}

const WS_FRAME_HIGH_WATER_BYTES = 2 * 1024 * 1024;
const WS_FRAME_LOW_WATER_BYTES = 1 * 1024 * 1024;
const WS_FRAME_FLUSH_MS = 32;
const WS_HEARTBEAT_MS = 25_000;
const WS_MAX_CLIENT_MESSAGE_BYTES = 64 * 1024;

/** Encode a live frame into [uint32BE headerLen][UTF-8 JSON header][raw image bytes]. */
export function encodeBinaryBrowserFrame<T extends { data: Buffer }>(frame: T): Buffer {
  const { data, ...header } = frame;
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const packet = Buffer.allocUnsafe(4 + headerBytes.byteLength + data.byteLength);
  packet.writeUInt32BE(headerBytes.byteLength, 0);
  headerBytes.copy(packet, 4);
  data.copy(packet, 4 + headerBytes.byteLength);
  return packet;
}

/** Decode a binary browser frame packet back into its JSON header and raw image bytes. */
export function decodeBinaryBrowserFrame(packet: Buffer): {
  header: Omit<BrowserLiveFrame, 'data'>;
  bytes: Buffer;
} {
  if (packet.byteLength < 4) fail('INVALID_REQUEST', 'Binary browser frame packet is truncated.');
  const headerLen = packet.readUInt32BE(0);
  if (headerLen === 0 || 4 + headerLen > packet.byteLength) {
    fail('INVALID_REQUEST', 'Binary browser frame header length is out of bounds.');
  }
  const header = JSON.parse(packet.subarray(4, 4 + headerLen).toString('utf8')) as Omit<BrowserLiveFrame, 'data'>;
  const bytes = packet.subarray(4 + headerLen);
  return { header, bytes };
}

/** Authenticated Owner-only live pixels. Bounded latest-frame delivery; no event persistence. */
export class BrowserStreams {
  private viewers = new Map<string, symbol>();
  private sockets?: WebSocketServer;
  private closing = false;
  private activeWsCleanups = new Set<() => void>();
  async open(
    backend: Backend,
    url: URL,
    res: ServerResponse,
    guard?: (method: string, params: Record<string, unknown>) => void,
  ) {
    const projectId = id.parse(url.searchParams.get('project_id'));
    const browserId = id.parse(url.searchParams.get('browser_id'));
    const viewerId = id.parse(url.searchParams.get('viewer_id'));
    const target = browserTaskTargetSchema.parse({
      kind: url.searchParams.get('target_kind'),
      id: url.searchParams.get('target_id'),
    });
    guard?.('task_browsers.state', { project_id: projectId, target, browser_id: browserId });
    const host = backend.requireOpen(projectId);
    backend.taskBrowsers.tab(host, target, browserId);
    const state = backend.browsers.liveState(host, browserId);
    if (state.watchers >= 4) fail('BUSY', 'This browser already has four live viewers.');
    const key = projectId + '/' + browserId + '/' + viewerId,
      token = Symbol();
    this.viewers.set(key, token);
    let closed = false,
      blocked = false,
      pending: string | undefined,
      unsubscribe: (() => Promise<void>) | undefined,
      unsubscribeState: (() => void) | undefined,
      unsubscribeClipboard: (() => void) | undefined;
    let firstFrame = false;
    const write = (value: unknown) => {
      if (closed || res.destroyed || res.writableEnded) return;
      const line = JSON.stringify(value) + '\n';
      if (blocked) {
        pending = line;
        return;
      }
      blocked = !res.write(line);
    };
    const drain = () => {
      blocked = false;
      if (pending) {
        const line = pending;
        pending = undefined;
        blocked = !res.write(line);
      }
    };
    res.on('drain', drain);
    const cleanup = async () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(firstDeadline);
      pending = undefined;
      res.off('drain', drain);
      try {
        if (this.viewers.get(key) === token) {
          this.viewers.delete(key);
          if (!host.closed && backend.browsers.live.has(browserId)) {
            await backend.browsers.disconnectOwner(host, browserId, viewerId);
          }
        }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code !== 'NOT_FOUND' && code !== 'BROWSER_CLOSED') {
          // Teardown errors on a closing/closed browser must not crash the Host process.
        }
      } finally {
        try {
          unsubscribeState?.();
        } catch {
          /* ignore */
        }
        unsubscribeState = undefined;
        try {
          unsubscribeClipboard?.();
        } catch {
          /* ignore */
        }
        unsubscribeClipboard = undefined;
        const stopFrames = unsubscribe;
        unsubscribe = undefined;
        try {
          await stopFrames?.();
        } catch {
          /* ignore */
        }
      }
    };
    const end = (error: unknown) => {
      write({ type: 'error', error: publicError(error) });
      res.end();
      void cleanup();
    };
    const heartbeat = setInterval(() => {
      try {
        if (host.closed || !backend.browsers.live.has(browserId)) {
          res.end();
          void cleanup();
          return;
        }
        // A state update must not replace the newest pending image during backpressure.
        if (!blocked) write({ type: 'state', state: backend.browsers.liveState(host, browserId) });
      } catch (error) {
        end(error);
      }
    }, 1000);
    const firstDeadline = setTimeout(() => {
      if (!firstFrame) end(new Error('The browser did not produce its first live frame.'));
    }, 15000);
    res.on('close', () => void cleanup());
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      Connection: 'keep-alive',
    });
    res.flushHeaders();
    write({ type: 'state', state });
    try {
      unsubscribeState = backend.browsers.subscribeState(host, browserId, (nextState) => {
        if (!blocked) write({ type: 'state', state: nextState });
      });
      unsubscribeClipboard = backend.browsers.subscribeClipboard(host, browserId, (clip) => {
        if (!closed && !res.destroyed && !res.writableEnded) {
          res.write(JSON.stringify(clip) + '\n');
        }
      });
      unsubscribe = await backend.browsers.subscribeFrames(host, browserId, (frame) => {
        firstFrame = true;
        clearTimeout(firstDeadline);
        write({ ...frame, data: frame.data.toString('base64') });
      });
      if (closed) {
        try {
          unsubscribeState?.();
        } catch {
          /* ignore */
        }
        unsubscribeState = undefined;
        try {
          unsubscribeClipboard?.();
        } catch {
          /* ignore */
        }
        unsubscribeClipboard = undefined;
        const stopFrames = unsubscribe;
        unsubscribe = undefined;
        await stopFrames?.().catch(() => {});
      }
    } catch (error) {
      end(error);
    }
  }

  async upgrade(
    backend: Backend,
    url: URL,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    guard?: (method: string, params: Record<string, unknown>) => void,
  ) {
    if (this.closing) fail('BUSY', 'The browser stream service is stopping.');
    const projectId = id.parse(url.searchParams.get('project_id'));
    const browserId = id.parse(url.searchParams.get('browser_id'));
    const viewerId = id.parse(url.searchParams.get('viewer_id'));
    const target = browserTaskTargetSchema.parse({
      kind: url.searchParams.get('target_kind'),
      id: url.searchParams.get('target_id'),
    });
    guard?.('task_browsers.state', { project_id: projectId, target, browser_id: browserId });
    const host = backend.requireOpen(projectId);
    backend.taskBrowsers.tab(host, target, browserId);
    const state = backend.browsers.liveState(host, browserId);
    if (state.watchers >= 4) fail('BUSY', 'This browser already has four live viewers.');

    const binaryMode = url.searchParams.get('binary') === '1';
    const { WebSocket, WebSocketServer } = await loadWs();
    if (socket.destroyed || this.closing) return;
    // Re-check viewer cap after async ws load before completing upgrade.
    const currentState = backend.browsers.liveState(host, browserId);
    if (currentState.watchers >= 4) fail('BUSY', 'This browser already has four live viewers.');
    const sockets = (this.sockets ??= new WebSocketServer({
      noServer: true,
      maxPayload: WS_MAX_CLIENT_MESSAGE_BYTES,
      perMessageDeflate: false,
    }));
    sockets.handleUpgrade(req, socket, head, (ws) => {
      sockets.emit('connection', ws, req);
      void this.connectWs(
        backend,
        host,
        browserId,
        viewerId,
        projectId,
        target,
        currentState,
        ws,
        WebSocket.OPEN,
        binaryMode,
        guard,
      );
    });
  }

  private async connectWs(
    backend: Backend,
    host: ReturnType<Backend['requireOpen']>,
    browserId: string,
    viewerId: string,
    projectId: string,
    target: { kind: 'conversation' | 'team_conversation'; id: string },
    initialState: ReturnType<Backend['browsers']['liveState']>,
    ws: WebSocket,
    wsOpen: number,
    binaryMode: boolean,
    guard?: (method: string, params: Record<string, unknown>) => void,
  ) {
    const key = projectId + '/' + browserId + '/' + viewerId;
    const token = Symbol();
    this.viewers.set(key, token);
    let closed = false;
    let alive = true;
    let firstFrame = false;
    let pendingFrame: Buffer | string | undefined;
    let flushTimer: ReturnType<typeof setInterval> | undefined;
    let unsubscribe: (() => Promise<void>) | undefined;
    let unsubscribeState: (() => void) | undefined;
    let unsubscribeClipboard: (() => void) | undefined;

    const sendRawFrame = (payload: Buffer | string) => {
      if (Buffer.isBuffer(payload)) ws.send(payload, { binary: true });
      else ws.send(payload);
    };

    const stopFlushTimer = () => {
      if (flushTimer !== undefined) {
        clearInterval(flushTimer);
        flushTimer = undefined;
      }
    };

    const ensureFlushTimer = () => {
      if (flushTimer !== undefined || closed) return;
      flushTimer = setInterval(() => {
        if (closed || ws.readyState !== wsOpen || !pendingFrame) {
          stopFlushTimer();
          return;
        }
        if (ws.bufferedAmount <= WS_FRAME_LOW_WATER_BYTES) {
          const next = pendingFrame;
          pendingFrame = undefined;
          stopFlushTimer();
          sendRawFrame(next);
        }
      }, WS_FRAME_FLUSH_MS);
      flushTimer.unref();
    };

    const sendJson = (value: unknown) => {
      if (closed || ws.readyState !== wsOpen) return;
      ws.send(JSON.stringify(value));
    };

    const sendState = (nextState: ReturnType<Backend['browsers']['liveState']>) => {
      if (closed || ws.readyState !== wsOpen) return;
      // A state update must not crowd or replace the newest pending image during backpressure.
      if (pendingFrame !== undefined || ws.bufferedAmount > WS_FRAME_HIGH_WATER_BYTES) return;
      ws.send(JSON.stringify({ type: 'state', state: nextState }));
    };

    const sendFrame = <T extends { data: Buffer }>(frame: T) => {
      if (closed || ws.readyState !== wsOpen) return;
      const serialized: Buffer | string = binaryMode
        ? encodeBinaryBrowserFrame(frame)
        : JSON.stringify({ ...frame, data: frame.data.toString('base64') });
      if (ws.bufferedAmount > WS_FRAME_HIGH_WATER_BYTES) {
        pendingFrame = serialized;
        ensureFlushTimer();
        return;
      }
      pendingFrame = undefined;
      stopFlushTimer();
      sendRawFrame(serialized);
    };

    const handleClientMessage = async (raw: RawData, isBinary: boolean) => {
      if (closed || isBinary) return;
      let text: string;
      try {
        text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : Buffer.concat(raw as Buffer[]).toString('utf8');
      } catch {
        return;
      }
      if (Buffer.byteLength(text, 'utf8') > WS_MAX_CLIENT_MESSAGE_BYTES) {
        sendJson({ type: 'ack', id: '', ok: false, error: publicError(new Error('Client WebSocket message exceeds size limit.')) });
        return;
      }
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        sendJson({ type: 'ack', id: '', ok: false, error: { code: 'INVALID_REQUEST', message: 'Malformed JSON message.' } });
        return;
      }
      const reqId = typeof msg.id === 'string' ? msg.id : '';
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      if (!reqId || !['input', 'control', 'viewport', 'sync'].includes(msgType)) {
        if (reqId) {
          sendJson({ type: 'ack', id: reqId, ok: false, error: { code: 'INVALID_REQUEST', message: 'Unsupported WebSocket message type.' } });
        }
        return;
      }
      try {
        if (host.closed || !backend.browsers.live.has(browserId)) {
          fail('NOT_FOUND', 'Browser is closed.');
        }
        if (msgType === 'input') {
          guard?.('task_browsers.input', { project_id: projectId, target, browser_id: browserId });
          const reqObj = (msg.request && typeof msg.request === 'object' ? msg.request : msg) as Record<string, unknown>;
          const seq = typeof reqObj.sequence === 'number' ? reqObj.sequence : Number(reqObj.input_sequence);
          const ownerInput: BrowserOwnerInput = {
            owner_id: viewerId,
            control_epoch: Number(reqObj.control_epoch),
            viewport_epoch: Number(reqObj.viewport_epoch),
            sequence: seq,
            input: reqObj.input as BrowserOwnerInput['input'],
          };
          const nextState = await backend.browsers.input(host, browserId, ownerInput);
          sendJson({ type: 'ack', id: reqId, ok: true, state: nextState });
          return;
        }
        if (msgType === 'control') {
          guard?.('task_browsers.control', { project_id: projectId, target, browser_id: browserId });
          const action = typeof msg.action === 'string' ? msg.action : '';
          let nextState: ReturnType<Backend['browsers']['liveState']>;
          if (action === 'take') {
            nextState = await backend.browsers.takeControl(host, browserId, viewerId, Boolean(msg.automatic));
          } else if (action === 'return') {
            nextState = await backend.browsers.returnControl(host, browserId, viewerId, Number(msg.control_epoch));
          } else if (action === 'disconnect') {
            nextState = await backend.browsers.disconnectOwner(host, browserId, viewerId);
          } else {
            fail('INVALID_REQUEST', 'Unsupported browser control action.');
          }
          sendJson({ type: 'ack', id: reqId, ok: true, state: nextState });
          return;
        }
        if (msgType === 'viewport') {
          guard?.('task_browsers.viewport', { project_id: projectId, target, browser_id: browserId });
          const nextState = await backend.browsers.configureViewport(host, browserId, {
            viewer_id: viewerId,
            width: Number(msg.width),
            height: Number(msg.height),
            device_scale_factor: Number(msg.device_scale_factor),
          });
          sendJson({ type: 'ack', id: reqId, ok: true, state: nextState });
          return;
        }
        if (msgType === 'sync') {
          const nextState = backend.browsers.requestSyncFrame(host, browserId);
          sendJson({ type: 'ack', id: reqId, ok: true, state: nextState });
        }
      } catch (error) {
        sendJson({ type: 'ack', id: reqId, ok: false, error: publicError(error) });
      }
    };

    ws.on('message', (raw, isBinary) => {
      void handleClientMessage(raw, isBinary);
    });

    const cleanup = async () => {
      if (closed) return;
      closed = true;
      this.activeWsCleanups.delete(syncCleanup);
      clearInterval(stateHeartbeat);
      clearInterval(wsHeartbeat);
      clearTimeout(firstDeadline);
      stopFlushTimer();
      pendingFrame = undefined;
      try {
        if (this.viewers.get(key) === token) {
          this.viewers.delete(key);
          if (!host.closed && backend.browsers.live.has(browserId)) {
            await backend.browsers.disconnectOwner(host, browserId, viewerId);
          }
        }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code !== 'NOT_FOUND' && code !== 'BROWSER_CLOSED') {
          // Teardown errors on a closing/closed browser must not crash the Host process.
        }
      } finally {
        try {
          unsubscribeState?.();
        } catch {
          /* ignore */
        }
        unsubscribeState = undefined;
        try {
          unsubscribeClipboard?.();
        } catch {
          /* ignore */
        }
        unsubscribeClipboard = undefined;
        const stopFrames = unsubscribe;
        unsubscribe = undefined;
        try {
          await stopFrames?.();
        } catch {
          /* ignore */
        }
      }
    };

    const syncCleanup = () => {
      void cleanup();
    };
    this.activeWsCleanups.add(syncCleanup);

    const end = (error: unknown) => {
      if (!closed && ws.readyState === wsOpen) {
        ws.send(JSON.stringify({ type: 'error', error: publicError(error) }));
        ws.close(1011, 'Browser stream error');
      }
      void cleanup();
    };

    const wsHeartbeat = setInterval(() => {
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
    wsHeartbeat.unref();
    ws.on('pong', () => {
      alive = true;
    });

    const stateHeartbeat = setInterval(() => {
      try {
        if (host.closed || !backend.browsers.live.has(browserId)) {
          if (ws.readyState === wsOpen) ws.close(1000, 'Browser closed');
          void cleanup();
          return;
        }
        sendState(backend.browsers.liveState(host, browserId));
      } catch (error) {
        end(error);
      }
    }, 1000);
    stateHeartbeat.unref();

    const firstDeadline = setTimeout(() => {
      if (!firstFrame) end(new Error('The browser did not produce its first live frame.'));
    }, 15_000);
    firstDeadline.unref();

    ws.once('close', syncCleanup);
    ws.once('error', syncCleanup);

    if (ws.readyState === wsOpen) {
      ws.send(JSON.stringify({ type: 'state', state: initialState }));
    }

    try {
      unsubscribeState = backend.browsers.subscribeState(host, browserId, (nextState) => {
        sendState(nextState);
      });
      unsubscribeClipboard = backend.browsers.subscribeClipboard(host, browserId, (clip) => {
        if (closed || ws.readyState !== wsOpen) return;
        ws.send(JSON.stringify(clip));
      });
      unsubscribe = await backend.browsers.subscribeFrames(host, browserId, (frame) => {
        firstFrame = true;
        clearTimeout(firstDeadline);
        sendFrame(frame);
      });
      if (closed) {
        try {
          unsubscribeState?.();
        } catch {
          /* ignore */
        }
        unsubscribeState = undefined;
        try {
          unsubscribeClipboard?.();
        } catch {
          /* ignore */
        }
        unsubscribeClipboard = undefined;
        const stopFrames = unsubscribe;
        unsubscribe = undefined;
        await stopFrames?.().catch(() => {});
      }
    } catch (error) {
      end(error);
    }
  }

  close() {
    this.closing = true;
    for (const stop of [...this.activeWsCleanups]) stop();
    this.activeWsCleanups.clear();
    if (!this.sockets) return;
    for (const client of this.sockets.clients) client.terminate();
    this.sockets.close();
  }
}
