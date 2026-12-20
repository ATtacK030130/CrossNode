import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket, { type RawData } from 'ws';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import type { BrowserLiveFrame, BrowserLiveState, BrowserOwnerInput } from '../packages/coordinator/src/browser-live.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import {
  BrowserStreams,
  decodeBinaryBrowserFrame,
  encodeBinaryBrowserFrame,
} from '../packages/workbench/browser-stream.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { createFixture } from '../scripts/fixture.ts';

function isJpegOrPng(bytes: Buffer): boolean {
  const isJpeg = bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng =
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;
  return isJpeg || isPng;
}

function rawToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

interface WsQueueMessage {
  isBinary: boolean;
  data: Buffer;
}

function createWsReader(ws: WebSocket) {
  const queue: WsQueueMessage[] = [];
  const waiters: Array<{
    predicate: (msg: WsQueueMessage) => boolean;
    resolve: (msg: WsQueueMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  let closedError: Error | null = null;

  ws.on('message', (raw, isBinary) => {
    const msg: WsQueueMessage = { isBinary, data: rawToBuffer(raw) };
    const idx = waiters.findIndex((w) => w.predicate(msg));
    if (idx >= 0) {
      const [waiter] = waiters.splice(idx, 1);
      clearTimeout(waiter!.timer);
      waiter!.resolve(msg);
      return;
    }
    queue.push(msg);
  });

  const failWaiters = (err: Error) => {
    if (!closedError) closedError = err;
    while (waiters.length > 0) {
      const waiter = waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  };

  ws.on('error', (err) => failWaiters(err));
  ws.on('close', (code) => failWaiters(new Error(`WebSocket closed (code=${code})`)));

  return {
    next(
      predicate: (msg: WsQueueMessage) => boolean = () => true,
      timeoutMs = 10_000,
    ): Promise<WsQueueMessage> {
      const queuedIdx = queue.findIndex(predicate);
      if (queuedIdx >= 0) {
        return Promise.resolve(queue.splice(queuedIdx, 1)[0]!);
      }
      if (closedError) return Promise.reject(closedError);
      return new Promise<WsQueueMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref();
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    async nextJson(
      predicate: (json: any) => boolean = () => true,
      timeoutMs = 10_000,
    ): Promise<any> {
      const msg = await this.next((m) => {
        if (m.isBinary) return false;
        try {
          return predicate(JSON.parse(m.data.toString('utf8')));
        } catch {
          return false;
        }
      }, timeoutMs);
      return JSON.parse(msg.data.toString('utf8'));
    },
    async nextBinaryFrame(
      predicate: (decoded: ReturnType<typeof decodeBinaryBrowserFrame>) => boolean = () => true,
      timeoutMs = 10_000,
    ): Promise<ReturnType<typeof decodeBinaryBrowserFrame>> {
      const msg = await this.next((m) => {
        if (!m.isBinary) return false;
        try {
          return predicate(decodeBinaryBrowserFrame(m.data));
        } catch {
          return false;
        }
      }, timeoutMs);
      return decodeBinaryBrowserFrame(msg.data);
    },
  };
}

function makeMockState(overrides: Partial<BrowserLiveState> = {}): BrowserLiveState {
  return {
    browser_id: 'ws-unit-browser',
    mode: 'agent',
    control_epoch: 1,
    owner_id: null,
    owner_control_mode: null,
    controller_session_id: null,
    page_revision: 1,
    viewport_epoch: 1,
    width: 800,
    height: 600,
    device_scale_factor: 1,
    title: '测试页面 · HiDPI',
    url: 'http://127.0.0.1:4100/',
    streaming: true,
    watchers: 1,
    closed: false,
    navigation_mode: 'service',
    presentation: 'stream',
    owner_lease_expires_at: null,
    agent_lease_expires_at: null,
    ...overrides,
  };
}

test('unit: encodeBinaryBrowserFrame / decodeBinaryBrowserFrame wire layout and malformed header rejection', () => {
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const baseState = makeMockState();

  for (const [mime, raw] of [
    ['image/jpeg', jpegBytes],
    ['image/png', pngBytes],
  ] as const) {
    const frame: BrowserLiveFrame = {
      type: 'frame',
      browser_id: 'ws-unit-browser',
      sequence: 7,
      data: raw,
      mime_type: mime,
      quality: mime === 'image/jpeg' ? 'compressed' : 'lossless',
      width: 1600,
      height: 1200,
      viewport_width: 800,
      viewport_height: 600,
      viewport_epoch: 2,
      page_revision: 3,
      at: '2026-12-04T00:00:00.000Z',
      state: baseState,
    };

    const packet = encodeBinaryBrowserFrame(frame);
    const headerLen = packet.readUInt32BE(0);
    assert.ok(headerLen > 0 && 4 + headerLen + raw.byteLength === packet.byteLength);

    const decoded = decodeBinaryBrowserFrame(packet);
    assert.equal(decoded.header.type, 'frame');
    assert.equal(decoded.header.browser_id, 'ws-unit-browser');
    assert.equal(decoded.header.sequence, 7);
    assert.equal(decoded.header.mime_type, mime);
    assert.equal(decoded.header.width, 1600);
    assert.equal(decoded.header.height, 1200);
    assert.equal(decoded.header.state.title, '测试页面 · HiDPI');
    assert.equal((decoded.header as Record<string, unknown>).data, undefined);
    assert.deepEqual(decoded.bytes, raw);
    assert.equal(isJpegOrPng(decoded.bytes), true);
  }

  // Truncated packet (< 4 bytes)
  assert.throws(
    () => decodeBinaryBrowserFrame(Buffer.from([0x00, 0x01])),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
  );
  // Zero header length
  assert.throws(
    () => decodeBinaryBrowserFrame(Buffer.from([0x00, 0x00, 0x00, 0x00, 0xff, 0xd8])),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
  );
  // Out-of-bounds header length
  const oob = Buffer.alloc(8);
  oob.writeUInt32BE(9999, 0);
  assert.throws(
    () => decodeBinaryBrowserFrame(oob),
    (err: unknown) => err instanceof CrossnodeError && err.code === 'INVALID_REQUEST',
  );
});

test('unit: BrowserStreams WS supports ?binary=1, legacy text JSON fallback, full-duplex control/viewport/input acks, and safely rejects malformed/oversized payloads', async (t) => {
  const streams = new BrowserStreams();
  const jpegSample = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x01, 0xff, 0xd9]);
  let currentState = makeMockState();
  const frameListeners = new Set<(frame: BrowserLiveFrame) => void>();
  const recordedInputs: BrowserOwnerInput[] = [];
  const recordedViewports: Array<{ viewer_id: string; width: number; height: number; device_scale_factor: number }> = [];

  const mockHost = { closed: false };
  const mockBackend = {
    requireOpen: () => mockHost,
    taskBrowsers: {
      tab: () => ({ browser_id: 'ws-unit-browser' }),
    },
    browsers: {
      live: new Map([['ws-unit-browser', {}]]),
      liveState: () => ({ ...currentState }),
      subscribeState: () => () => {},
      subscribeClipboard: () => () => {},
      subscribeFrames: async (_host: unknown, _id: string, cb: (frame: BrowserLiveFrame) => void) => {
        frameListeners.add(cb);
        // Emit one immediate frame on subscribe.
        queueMicrotask(() => {
          cb({
            type: 'frame',
            browser_id: 'ws-unit-browser',
            sequence: 1,
            data: jpegSample,
            mime_type: 'image/jpeg',
            quality: 'compressed',
            width: Math.round(currentState.width * currentState.device_scale_factor),
            height: Math.round(currentState.height * currentState.device_scale_factor),
            viewport_width: currentState.width,
            viewport_height: currentState.height,
            viewport_epoch: currentState.viewport_epoch,
            page_revision: currentState.page_revision,
            at: new Date().toISOString(),
            state: { ...currentState },
          });
        });
        return async () => {
          frameListeners.delete(cb);
        };
      },
      takeControl: async (_host: unknown, _id: string, ownerId: string, automatic: boolean) => {
        currentState = {
          ...currentState,
          mode: 'owner',
          owner_id: ownerId,
          owner_control_mode: automatic ? 'automatic' : 'explicit',
          control_epoch: currentState.control_epoch + 1,
        };
        return { ...currentState };
      },
      returnControl: async (_host: unknown, _id: string) => {
        currentState = {
          ...currentState,
          mode: 'agent',
          owner_id: null,
          owner_control_mode: null,
          control_epoch: currentState.control_epoch + 1,
        };
        return { ...currentState };
      },
      disconnectOwner: async () => ({ ...currentState }),
      configureViewport: async (
        _host: unknown,
        _id: string,
        vp: { viewer_id: string; width: number; height: number; device_scale_factor: number },
      ) => {
        recordedViewports.push(vp);
        currentState = {
          ...currentState,
          width: vp.width,
          height: vp.height,
          device_scale_factor: vp.device_scale_factor,
          viewport_epoch: currentState.viewport_epoch + 1,
        };
        return { ...currentState };
      },
      input: async (_host: unknown, _id: string, input: BrowserOwnerInput) => {
        recordedInputs.push(input);
        currentState = { ...currentState, page_revision: currentState.page_revision + 1 };
        return { ...currentState };
      },
    },
  } as unknown as Parameters<BrowserStreams['upgrade']>[0];

  const server = createServer();
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void streams.upgrade(mockBackend, url, req, socket, head).catch(() => {
      if (!socket.destroyed) socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  t.after(async () => {
    await streams.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const baseQuery = new URLSearchParams({
    project_id: 'proj_1',
    target_kind: 'conversation',
    target_id: 'chat_1',
    browser_id: 'ws-unit-browser',
    viewer_id: 'viewer_bin',
  });

  // 1. Binary mode (?binary=1)
  const wsBin = new WebSocket(`ws://127.0.0.1:${port}/api/v1/browser-stream?${baseQuery}&binary=1`);
  const binReader = createWsReader(wsBin);
  t.after(() => wsBin.close());

  const initialStateMsg = await binReader.nextJson((m) => m.type === 'state');
  assert.equal(initialStateMsg.state.browser_id, 'ws-unit-browser');
  const firstBin = await binReader.nextBinaryFrame();
  assert.equal(firstBin.header.type, 'frame');
  assert.equal(firstBin.header.mime_type, 'image/jpeg');
  assert.deepEqual(firstBin.bytes, jpegSample);

  // Malformed JSON -> safe INVALID_REQUEST ack, socket stays open
  wsBin.send('{not valid json');
  const malformedAck = await binReader.nextJson((m) => m.type === 'ack' && m.ok === false);
  assert.equal(malformedAck.error.code, 'INVALID_REQUEST');

  // Unsupported message type -> safe INVALID_REQUEST ack
  wsBin.send(JSON.stringify({ type: 'unknown_op', id: 'bad-1' }));
  const unknownAck = await binReader.nextJson((m) => m.type === 'ack' && m.id === 'bad-1');
  assert.equal(unknownAck.ok, false);
  assert.equal(unknownAck.error.code, 'INVALID_REQUEST');

  // Valid viewport + control + input messages over the same WS
  wsBin.send(JSON.stringify({ type: 'viewport', id: 'vp-1', width: 800, height: 600, device_scale_factor: 2 }));
  const vpAck = await binReader.nextJson((m) => m.type === 'ack' && m.id === 'vp-1');
  assert.equal(vpAck.ok, true);
  assert.equal(vpAck.state.device_scale_factor, 2);
  assert.equal(recordedViewports.length, 1);

  wsBin.send(JSON.stringify({ type: 'control', id: 'ctl-1', action: 'take', owner_id: 'viewer_bin', automatic: true }));
  const ctlAck = await binReader.nextJson((m) => m.type === 'ack' && m.id === 'ctl-1');
  assert.equal(ctlAck.ok, true);
  assert.equal(ctlAck.state.mode, 'owner');

  wsBin.send(
    JSON.stringify({
      type: 'input',
      id: 'in-1',
      request: {
        owner_id: 'viewer_bin',
        control_epoch: ctlAck.state.control_epoch,
        viewport_epoch: vpAck.state.viewport_epoch,
        page_revision: ctlAck.state.page_revision,
        input_sequence: 1,
        input: { type: 'down', x: 100, y: 80, button: 'left' },
      },
    }),
  );
  const inAck = await binReader.nextJson((m) => m.type === 'ack' && m.id === 'in-1');
  assert.equal(inAck.ok, true);
  assert.equal(recordedInputs.length, 1);
  assert.equal(recordedInputs[0]!.sequence, 1);

  // Oversized payload (> 64 KiB) closes the offending WS cleanly (1009) without crashing server
  const oversizedClosed = new Promise<number>((resolve) => wsBin.once('close', (code) => resolve(code)));
  wsBin.send(JSON.stringify({ type: 'viewport', id: 'huge', pad: 'x'.repeat(70 * 1024) }));
  const closeCode = await oversizedClosed;
  assert.equal(closeCode, 1009);

  // 2. Legacy text JSON mode (without binary=1) still works right after oversized rejection!
  baseQuery.set('viewer_id', 'viewer_text');
  const wsText = new WebSocket(`ws://127.0.0.1:${port}/api/v1/browser-stream?${baseQuery}`);
  const textReader = createWsReader(wsText);
  t.after(() => wsText.close());

  const textFrame = await textReader.nextJson((m) => m.type === 'frame');
  assert.equal(textFrame.browser_id, 'ws-unit-browser');
  assert.equal(textFrame.mime_type, 'image/jpeg');
  assert.deepEqual(Buffer.from(textFrame.data, 'base64'), jpegSample);
});

test(
  'e2e: full-duplex ?binary=1 WS streams HiDPI frames and routes viewport, control, and DOM click input end-to-end',
  { skip: !['win32', 'darwin', 'linux'].includes(process.platform), timeout: 60_000 },
  async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-v2-ws-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const workbench = new WorkbenchServer(host);

    const dev = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html>
<html>
  <head><title>WS HiDPI Fixture</title></head>
  <body style="margin:0;background:#111;color:#fff;font-family:sans-serif;">
    <button
      id="ws-btn"
      data-clicks="0"
      style="position:fixed;left:20px;top:20px;width:240px;height:80px;font-size:20px;background:#22c55e;color:#000;border:none;cursor:pointer;"
      onclick="const n = Number(this.dataset.clicks || 0) + 1; this.dataset.clicks = String(n); this.textContent = 'Clicked ' + n;"
    >Click Me</button>
  </body>
</html>`);
    });
    await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));

    t.after(async () => {
      await workbench.close();
      await host.close();
      dev.closeAllConnections();
      await new Promise<void>((resolve) => dev.close(() => resolve()));
      await fs.rm(await fs.realpath(directory), { recursive: true, force: true }).catch(() => {});
    });

    const started = await workbench.listen();
    const login = await fetch(started.launch_url, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const rpc = async (method: string, params: unknown) => {
      const response = await fetch(started.endpoint + '/api/v1/rpc', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: started.endpoint,
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const value = (await response.json()) as any;
      assert.equal(value.ok, true, JSON.stringify(value.error));
      return value.data;
    };

    await rpc('agent_profiles.create', {
      id: 'ws-e2e-profile',
      name: 'WS E2E Profile',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    });
    await rpc('conversations.create', {
      id: 'ws-e2e-chat',
      project_id: fixture.config.workspace.id,
      agent_profile_id: 'ws-e2e-profile',
      expected_profile_revision: 1,
    });

    const devOrigin = 'http://127.0.0.1:' + String((dev.address() as { port: number }).port);
    await rpc('services.register', {
      project_id: fixture.config.workspace.id,
      id: 'ws-e2e-service',
      profile_id: 'probe',
      url: devOrigin,
      max_duration_ms: 60_000,
    });
    const op = host.store.create('local-owner', 'service_start', 'ws-e2e-service-live', {}).operation;
    host.store.finish(op.id, 'running', null);
    workbench.backend.db
      .prepare('UPDATE services SET operation_id=? WHERE id=?')
      .run(op.id, 'ws-e2e-service');

    const scope = {
      project_id: fixture.config.workspace.id,
      target: { kind: 'conversation', id: 'ws-e2e-chat' },
    };
    await rpc('task_browsers.open', {
      ...scope,
      id: 'ws-e2e-browser',
      service_id: 'ws-e2e-service',
      width: 800,
      height: 600,
    });

    const query = new URLSearchParams({
      project_id: scope.project_id,
      target_kind: 'conversation',
      target_id: 'ws-e2e-chat',
      browser_id: 'ws-e2e-browser',
      viewer_id: 'viewer-ws-e2e',
      binary: '1',
    });
    const wsEndpoint = started.endpoint.replace(/^http/, 'ws') + '/api/v1/browser-stream?' + query;
    const ws = new WebSocket(wsEndpoint, {
      headers: {
        Cookie: cookie,
        Origin: started.endpoint,
      },
    });
    const reader = createWsReader(ws);
    t.after(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    });

    // 1. Receive initial binary frame with valid JPEG/PNG header & complete JSON metadata.
    const firstFrame = await reader.nextBinaryFrame(() => true, 15_000);
    assert.equal(firstFrame.header.type, 'frame');
    assert.equal(firstFrame.header.browser_id, 'ws-e2e-browser');
    assert.equal(typeof firstFrame.header.sequence, 'number');
    assert.ok(firstFrame.header.width > 0 && firstFrame.header.height > 0);
    assert.ok(firstFrame.header.state && firstFrame.header.state.closed === false);
    assert.equal(
      isJpegOrPng(firstFrame.bytes),
      true,
      `Expected valid JPEG or PNG magic header, got [${[...firstFrame.bytes.subarray(0, 4)].join(', ')}]`,
    );

    // 2. Configure HiDPI 2x viewport over the same WS -> ack ok + physical pixel width >= 1200.
    ws.send(
      JSON.stringify({
        type: 'viewport',
        id: 'v1',
        width: 800,
        height: 600,
        device_scale_factor: 2,
      }),
    );
    const vpAck = await reader.nextJson((m) => m.type === 'ack' && m.id === 'v1', 10_000);
    assert.equal(vpAck.ok, true, JSON.stringify(vpAck.error));
    assert.equal(vpAck.state.device_scale_factor, 2);
    assert.equal(vpAck.state.width, 800);
    assert.equal(vpAck.state.height, 600);

    const hiDpiFrame = await reader.nextBinaryFrame(
      (decoded) =>
        decoded.header.viewport_epoch >= vpAck.state.viewport_epoch &&
        decoded.header.width >= 1200,
      15_000,
    );
    assert.ok(
      hiDpiFrame.header.width >= 1200,
      `Expected HiDPI physical frame width >= 1200, got ${hiDpiFrame.header.width}`,
    );
    assert.equal(isJpegOrPng(hiDpiFrame.bytes), true);

    // 3. Take control + click #ws-btn (at 140, 60) over the same WS -> ack ok + DOM click fires.
    ws.send(
      JSON.stringify({
        type: 'control',
        id: 'c1',
        action: 'take',
        owner_id: 'viewer-ws-e2e',
        automatic: true,
      }),
    );
    const controlAck = await reader.nextJson((m) => m.type === 'ack' && m.id === 'c1', 10_000);
    assert.equal(controlAck.ok, true, JSON.stringify(controlAck.error));
    assert.equal(controlAck.state.mode, 'owner');
    assert.equal(controlAck.state.owner_id, 'viewer-ws-e2e');

    ws.send(
      JSON.stringify({
        type: 'input',
        id: 'i1',
        request: {
          owner_id: 'viewer-ws-e2e',
          control_epoch: controlAck.state.control_epoch,
          viewport_epoch: controlAck.state.viewport_epoch,
          page_revision: controlAck.state.page_revision,
          input_sequence: 1,
          input: { type: 'down', x: 140, y: 60, button: 'left' },
        },
      }),
    );
    const downAck = await reader.nextJson((m) => m.type === 'ack' && m.id === 'i1', 10_000);
    assert.equal(downAck.ok, true, JSON.stringify(downAck.error));

    ws.send(
      JSON.stringify({
        type: 'input',
        id: 'i2',
        request: {
          owner_id: 'viewer-ws-e2e',
          control_epoch: downAck.state.control_epoch,
          viewport_epoch: downAck.state.viewport_epoch,
          page_revision: downAck.state.page_revision,
          input_sequence: 2,
          input: { type: 'up', x: 140, y: 60, button: 'left' },
        },
      }),
    );
    const upAck = await reader.nextJson((m) => m.type === 'ack' && m.id === 'i2', 10_000);
    assert.equal(upAck.ok, true, JSON.stringify(upAck.error));

    const surface = workbench.backend.browsers.live.get('ws-e2e-browser');
    assert.ok(surface, 'Expected live browser surface');
    const clicks = await surface.page.locator('#ws-btn').getAttribute('data-clicks');
    assert.equal(clicks, '1', 'WS click input must actually click the DOM button');

    // Clean close
    ws.close();
    await rpc('task_browsers.close', { ...scope, browser_id: 'ws-e2e-browser' });
    assert.equal(workbench.backend.browsers.live.size, 0);
    assert.deepEqual(unhandled, []);
  },
);

test(
  'e2e: streamed browser bridges page clipboard writes (writeText, execCommand, setData) and copy/cut commands over WS',
  { skip: !['win32', 'darwin', 'linux'].includes(process.platform), timeout: 60_000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-v2-clip-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    const workbench = new WorkbenchServer(host);

    const dev = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html>
<html>
  <head><title>Clipboard Bridge Fixture</title></head>
  <body style="margin:0;padding:16px;font-family:sans-serif;">
    <button id="btn-write" style="position:fixed;left:20px;top:20px;width:160px;height:44px;">Copy Link</button>
    <button id="btn-exec" style="position:fixed;left:200px;top:20px;width:160px;height:44px;">Exec Copy</button>
    <button id="btn-setdata" style="position:fixed;left:380px;top:20px;width:160px;height:44px;">SetData Copy</button>
    <input id="field" value="selected-field-text" style="position:fixed;left:20px;top:90px;width:240px;height:36px;" />
    <div id="status" data-state="idle"></div>
    <script>
      document.getElementById('btn-write').addEventListener('click', async () => {
        await navigator.clipboard.writeText('https://aidp.example.test/task/7720508851976949504');
        document.getElementById('status').setAttribute('data-state', 'write-ok');
      });
      document.getElementById('btn-exec').addEventListener('click', () => {
        const ta = document.createElement('textarea');
        ta.value = 'exec-command-copied-value';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      });
      document.getElementById('btn-setdata').addEventListener('click', () => {
        const handler = (e) => {
          e.clipboardData.setData('text/plain', 'clipboard-data-custom-link');
          e.preventDefault();
        };
        document.addEventListener('copy', handler, { once: true });
        document.execCommand('copy');
      });
    </script>
  </body>
</html>`);
    });
    await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
    const devOrigin = 'http://127.0.0.1:' + String((dev.address() as { port: number }).port);

    t.after(async () => {
      await workbench.close();
      await new Promise<void>((resolve) => dev.close(() => resolve()));
      await host.close();
      await fs.rm(directory, { recursive: true, force: true });
    });

    const started = await workbench.listen();
    const login = await fetch(started.launch_url, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const rpc = async (method: string, params: Record<string, unknown>) => {
      const res = await fetch(`${started.endpoint}/api/v1/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: started.endpoint,
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const json = (await res.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } };
      if (!json.ok) throw new Error(`${method} failed: ${json.error?.code} ${json.error?.message}`);
      return json.data;
    };

    const projectId = fixture.config.workspace.id;
    await rpc('agent_profiles.create', {
      id: 'agent-clip',
      name: 'Clip Agent',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    });
    await rpc('conversations.create', {
      id: 'chat-clip',
      project_id: projectId,
      agent_profile_id: 'agent-clip',
      expected_profile_revision: 1,
    });
    await rpc('services.register', {
      project_id: projectId,
      id: 'ws-clip-service',
      profile_id: 'probe',
      url: devOrigin,
      max_duration_ms: 60_000,
    });
    const op = host.store.create('local-owner', 'service_start', 'ws-clip-service-live', {}).operation;
    host.store.finish(op.id, 'running', null);
    workbench.backend.db
      .prepare('UPDATE services SET operation_id=? WHERE id=?')
      .run(op.id, 'ws-clip-service');

    const scope = { project_id: projectId, target: { kind: 'conversation', id: 'chat-clip' } };
    await rpc('task_browsers.open', {
      ...scope,
      id: 'ws-clip-browser',
      service_id: 'ws-clip-service',
      width: 800,
      height: 600,
    });

    const query = new URLSearchParams({
      project_id: projectId,
      target_kind: 'conversation',
      target_id: 'chat-clip',
      browser_id: 'ws-clip-browser',
      viewer_id: 'viewer-ws-clip',
      binary: '1',
    });
    const ws = new WebSocket(started.endpoint.replace(/^http/, 'ws') + '/api/v1/browser-stream?' + query, {
      headers: { Cookie: cookie, Origin: started.endpoint },
    });
    const reader = createWsReader(ws);
    t.after(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    });

    await reader.nextBinaryFrame(() => true, 15_000);

    // Take owner control
    ws.send(JSON.stringify({ type: 'control', id: 'c-take', action: 'take', owner_id: 'viewer-ws-clip', automatic: true }));
    let latestState = (await reader.nextJson((m) => m.type === 'ack' && m.id === 'c-take', 10_000)).state;
    let seq = 0;

    const sendInput = async (input: Record<string, unknown>) => {
      const id = `in-${++seq}`;
      ws.send(JSON.stringify({
        type: 'input',
        id,
        request: {
          owner_id: 'viewer-ws-clip',
          control_epoch: latestState.control_epoch,
          viewport_epoch: latestState.viewport_epoch,
          page_revision: latestState.page_revision,
          input_sequence: seq,
          input,
        },
      }));
      const ack = await reader.nextJson((m) => m.type === 'ack' && m.id === id, 10_000);
      assert.equal(ack.ok, true, JSON.stringify(ack.error));
      latestState = ack.state;
      return ack;
    };

    const clickAt = async (x: number, y: number) => {
      await sendInput({ type: 'down', x, y, button: 'left' });
      await sendInput({ type: 'up', x, y, button: 'left' });
    };

    // 1. navigator.clipboard.writeText via page button
    await clickAt(80, 40);
    const clip1 = await reader.nextJson((m) => m.type === 'clipboard', 8_000);
    assert.equal(clip1.text, 'https://aidp.example.test/task/7720508851976949504');
    const surface = workbench.backend.browsers.live.get('ws-clip-browser');
    assert.ok(surface);
    await surface.page.waitForFunction(
      () => document.getElementById('status')?.getAttribute('data-state') === 'write-ok',
      null,
      { timeout: 5_000 },
    );

    // 2. document.execCommand('copy') with temporary textarea
    await clickAt(260, 40);
    const clip2 = await reader.nextJson((m) => m.type === 'clipboard', 8_000);
    assert.equal(clip2.text, 'exec-command-copied-value');

    // 3. copy event listener calling clipboardData.setData('text/plain', ...)
    await clickAt(440, 40);
    const clip3 = await reader.nextJson((m) => m.type === 'clipboard', 8_000);
    assert.equal(clip3.text, 'clipboard-data-custom-link');

    // 4. Ctrl+C / Ctrl+X via { type: 'copy' } and { type: 'cut' } on selected input text
    await surface.page.evaluate(() => {
      const el = document.getElementById('field') as HTMLInputElement;
      el.focus();
      el.setSelectionRange(0, el.value.length);
    });
    await sendInput({ type: 'copy' });
    const clip4 = await reader.nextJson((m) => m.type === 'clipboard', 8_000);
    assert.equal(clip4.text, 'selected-field-text');

    await surface.page.evaluate(() => {
      const el = document.getElementById('field') as HTMLInputElement;
      el.focus();
      el.setSelectionRange(0, 8);
    });
    await sendInput({ type: 'cut' });
    const clip5 = await reader.nextJson((m) => m.type === 'clipboard', 8_000);
    assert.equal(clip5.text, 'selected');
    const remainingValue = await surface.page.locator('#field').inputValue();
    assert.equal(remainingValue, '-field-text');

    ws.close();
    await rpc('task_browsers.close', { ...scope, browser_id: 'ws-clip-browser' });
  },
);
