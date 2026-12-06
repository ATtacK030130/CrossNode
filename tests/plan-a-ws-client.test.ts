import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CrossnodeApiError,
  CrossnodeClient,
  WsFallbackError,
  isIdempotentReadMethod,
} from '../packages/client/src/index.ts';
import { buildWorkbenchWsUrl } from '../packages/client/src/ws.ts';
import {
  eventStreamTransport,
  isWebSocketEventTransport,
  setWebSocketTransportCheck,
} from '../packages/workbench/src/lib-event-transport.ts';
import { setChatStorageTransport } from '../packages/workbench/src/lib-chat-storage.ts';

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: Array<Record<string, unknown>> = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    if (this.readyState !== MockWebSocket.OPEN) {
      throw new Error('MockWebSocket is not open');
    }
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }

  emitOpenAndReady(wsId = 'ws-test-1'): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({} as Event);
    this.emitMessage({ type: 'ready', version: 1, ws_id: wsId });
  }

  emitMessage(frame: unknown): void {
    if (this.readyState !== MockWebSocket.OPEN) return;
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  }

  emitDrop(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onerror?.({} as Event);
    this.onclose?.({} as CloseEvent);
  }
}

test('buildWorkbenchWsUrl resolves absolute HTTP(S) and relative URLs cleanly', () => {
  assert.equal(
    buildWorkbenchWsUrl('http://127.0.0.1:4321/api/v1'),
    'ws://127.0.0.1:4321/api/v1/ws',
  );
  assert.equal(
    buildWorkbenchWsUrl('https://work.example/api/v1/'),
    'wss://work.example/api/v1/ws',
  );
  assert.throws(() => buildWorkbenchWsUrl('/api/v1'), WsFallbackError);
});

test('CrossnodeClient auto mode keeps HTTP fetch in Node without WS meta tag', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({ api_version: '1', request_id: 'auto-http-1', ok: true, data: { projects: [] } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  const client = new CrossnodeClient();
  assert.equal(client.wsActive, false);
  const res = await client.call('projects.list', {}, { requestId: 'auto-http-1' });
  assert.deepEqual(res, { projects: [] });
  assert.equal(fetchCalls, 1);
  assert.equal(client.wsStats.connectionsOpened, 0);
});

test('CrossnodeClient multiplexes concurrent RPCs, chat_storage, and events over one WS and validates envelopes', async (t) => {
  const sockets: MockWebSocket[] = [];
  const client = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      initialBatchMs: 0,
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        queueMicrotask(() => ws.emitOpenAndReady('ws-mux-1'));
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => client.close());

  assert.equal(client.wsActive, true);

  // Start two concurrent RPCs + one chat_storage write + one event stream.
  const rpc1 = client.call('projects.list', {}, { requestId: 'req-1' });
  const rpc2 = client.call('projects.list', {}, { requestId: 'req-2' });
  const storageWrite = client.writeChatStorage('draft:abc', '{"text":"hi"}');

  const ac = new AbortController();
  let openMeta: unknown = null;
  const receivedEvents: unknown[] = [];
  const streamTask = (async () => {
    for await (const ev of client.managementEvents(0, ac.signal, (meta) => {
      openMeta = meta;
    })) {
      receivedEvents.push(ev);
      if (receivedEvents.length === 1) ac.abort();
    }
  })();

  await delay(10);
  assert.equal(sockets.length, 1, 'all RPCs, storage writes, and events must share one WebSocket');
  const ws = sockets[0]!;
  assert.equal(ws.url, 'ws://127.0.0.1:9999/api/v1/ws');
  assert.equal(client.wsStats.connectionsOpened, 1);
  assert.equal(client.wsStats.connected, true);

  // Reply to req-1 with success, req-2 with structured rejected error, and chat_storage ok.
  const storageFrame = ws.sent.find((f) => f.type === 'chat_storage');
  assert.ok(storageFrame, 'chat_storage frame must be sent over WS');
  const subFrame = ws.sent.find((f) => f.type === 'sub') as
    | { type: 'sub'; channels: Array<{ id: string; source: string }> }
    | undefined;
  assert.ok(subFrame && subFrame.channels.length === 1);
  const chId = subFrame.channels[0]!.id;

  ws.emitMessage({
    type: 'rpc_res',
    id: 'req-1',
    status: 200,
    payload: { api_version: '1', request_id: 'req-1', ok: true, data: { projects: ['p1'] } },
  });
  ws.emitMessage({
    type: 'rpc_res',
    id: 'req-2',
    status: 400,
    payload: {
      api_version: '1',
      request_id: 'req-2',
      ok: false,
      error: { code: 'INVALID_REQUEST', message: 'bad params', outcome: 'rejected' },
    },
  });
  ws.emitMessage({ type: 'chat_storage_res', id: storageFrame.id, ok: true });
  ws.emitMessage({ type: 'ev_open', ch: chId, epoch: 'ep-1', last_sequence: 5 });
  ws.emitMessage({
    type: 'ev',
    ch: chId,
    event: { sequence: 6, kind: 'system.ping', payload: {}, created_at: 'now' },
  });

  assert.deepEqual(await rpc1, { projects: ['p1'] });
  await assert.rejects(rpc2, (err: unknown) => {
    assert.ok(err instanceof CrossnodeApiError);
    assert.equal(err.code, 'INVALID_REQUEST');
    assert.equal(err.httpStatus, 400);
    assert.equal(err.outcome, 'rejected');
    assert.equal(err.requestId, 'req-2');
    return true;
  });
  await storageWrite;
  await streamTask;

  assert.deepEqual(openMeta, { epoch: 'ep-1', last_sequence: 5 });
  assert.equal(receivedEvents.length, 1);
  assert.ok(
    ws.sent.some(
      (f) => f.type === 'unsub' && Array.isArray(f.channel_ids) && f.channel_ids.includes(chId),
    ),
    'aborting channel must send unsub frame',
  );
  assert.equal(client.wsStats.rpcCount, 2);
  assert.equal(client.wsStats.chatStorageCount, 1);
  assert.equal(client.wsStats.eventSubscribes, 1);
  assert.equal(client.wsStats.eventUnsubscribes, 1);
});

test('large payload RPCs bypass WebSocket and go directly to HTTP /rpc', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const sockets: MockWebSocket[] = [];
  const fetched: Array<{ method: string; requestId: string }> = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { method: string; request_id: string };
    fetched.push({ method: body.method, requestId: body.request_id });
    return new Response(
      JSON.stringify({ api_version: '1', request_id: body.request_id, ok: true, data: { ok: true } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const client = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => client.close());

  await client.call(
    'artifacts.import_file' as any,
    { project_id: 'p1', content: 'x' } as any,
    { requestId: 'big-upload-1' },
  );
  await client.call(
    'projects.list' as any,
    { padding: 'a'.repeat(513 * 1024) } as any,
    { requestId: 'big-payload-2' },
  );

  assert.equal(sockets.length, 0, 'large payload bypass must never even open a WebSocket');
  assert.deepEqual(fetched, [
    { method: 'artifacts.import_file', requestId: 'big-upload-1' },
    { method: 'projects.list', requestId: 'big-payload-2' },
  ]);
});

test('pre-send WS handshake failure falls back to HTTP with same requestId, while mid-flight drop throws TRANSPORT_UNKNOWN without replay', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  // Part A: pre-ready handshake failure -> safe HTTP fallback with exact same requestId + cooldown.
  const fetchedIds: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { request_id: string };
    fetchedIds.push(body.request_id);
    return new Response(
      JSON.stringify({ api_version: '1', request_id: body.request_id, ok: true, data: { ok: true } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  let handshakeAttempts = 0;
  const degradedClient = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      degradedCooldownMs: 30_000,
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        handshakeAttempts += 1;
        const ws = new MockWebSocket(url);
        queueMicrotask(() => ws.emitDrop());
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => degradedClient.close());

  await degradedClient.call('projects.list', {}, { requestId: 'pre-send-1' });
  assert.equal(degradedClient.wsActive, false, 'client must enter cooldown after pre-ready WS failure');
  assert.equal(degradedClient.wsStats.fallbackCount, 1);

  await degradedClient.call('projects.list', {}, { requestId: 'during-cooldown-2' });
  assert.equal(handshakeAttempts, 1, 'cooldown must skip opening another WS');
  assert.equal(degradedClient.wsStats.fallbackCount, 2);
  assert.deepEqual(fetchedIds, ['pre-send-1', 'during-cooldown-2']);

  // Part B: mid-flight WS drop AFTER ws.send -> MUST NOT fall back to HTTP!
  let midFlightHttpCalls = 0;
  globalThis.fetch = async () => {
    midFlightHttpCalls += 1;
    return new Response('{}', { status: 200 });
  };

  const liveSockets: MockWebSocket[] = [];
  const liveClient = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        liveSockets.push(ws);
        queueMicrotask(() => ws.emitOpenAndReady('ws-mid-1'));
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => liveClient.close());

  const inflight = liveClient.call('projects.list', {}, { requestId: 'mid-flight-1' });
  await delay(10);
  const activeSocket = liveSockets[0];
  assert.ok(activeSocket && activeSocket.sent.length === 1, 'RPC must have been sent over WS');
  activeSocket.emitDrop();

  await assert.rejects(inflight, (err: unknown) => {
    assert.ok(err instanceof CrossnodeApiError);
    assert.equal(err.code, 'TRANSPORT_UNKNOWN');
    assert.equal(err.outcome, 'unknown');
    assert.equal(err.requestId, 'mid-flight-1');
    return true;
  });
  assert.equal(midFlightHttpCalls, 0, 'mid-flight WS drop must NEVER blindly replay over HTTP');
});

test('per-channel ev_err isolates failure without affecting sibling channels or RPCs', async (t) => {
  let ws!: MockWebSocket;
  const client = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      initialBatchMs: 0,
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        ws = new MockWebSocket(url);
        queueMicrotask(() => ws.emitOpenAndReady('ws-iso-1'));
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => client.close());

  const acGood = new AbortController();
  const badStream = (async () => {
    for await (const _ev of client.events('bad-proj', 0)) {
      // Should fail via ev_err
    }
  })();
  const goodEvents: unknown[] = [];
  const goodStream = (async () => {
    for await (const ev of client.events('good-proj', 0, acGood.signal)) {
      goodEvents.push(ev);
      if (goodEvents.length === 1) acGood.abort();
    }
  })();

  await delay(10);
  const subFrames = ws.sent.filter((f) => f.type === 'sub') as Array<{
    channels: Array<{ id: string; target?: string }>;
  }>;
  const channels = subFrames.flatMap((f) => f.channels);
  const badCh = channels.find((c) => c.target === 'bad-proj')!.id;
  const goodCh = channels.find((c) => c.target === 'good-proj')!.id;

  ws.emitMessage({ type: 'ev_err', ch: badCh, code: 'NOT_FOUND', message: 'Project missing' });
  await assert.rejects(badStream, (err: unknown) => {
    assert.ok(err instanceof CrossnodeApiError);
    assert.equal(err.code, 'NOT_FOUND');
    assert.equal(err.requestId, badCh);
    return true;
  });

  // Sibling channel and WS connection must still be healthy.
  assert.equal(client.wsStats.connected, true);
  ws.emitMessage({
    type: 'ev',
    ch: goodCh,
    event: { sequence: 1, kind: 'project.updated', payload: {}, created_at: 'now' },
  });
  await goodStream;
  assert.equal(goodEvents.length, 1);
});

test('client ping/pong liveness tears down stalled socket when pong times out', async (t) => {
  let ws!: MockWebSocket;
  const client = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      pingIntervalMs: 25,
      pongTimeoutMs: 30,
      createWebSocket: (url) => {
        ws = new MockWebSocket(url);
        queueMicrotask(() => ws.emitOpenAndReady('ws-ping-1'));
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => client.close());

  const pending = client.call('projects.list', {}, { requestId: 'ping-check-1' });
  await delay(10);
  assert.equal(client.wsStats.connected, true);

  // Do not reply with pong -> heartbeat must tear down the stalled connection and reject pending RPC.
  await assert.rejects(pending, { code: 'TRANSPORT_UNKNOWN' });
  assert.ok(ws.sent.some((f) => f.type === 'ping'), 'heartbeat must send ping frame');
  assert.equal(client.wsStats.connected, false);
});

test('eventStreamTransport bypasses Web Locks and rotation when WS transport is active', async (t) => {
  setWebSocketTransportCheck(() => true);
  t.after(() => setWebSocketTransportCheck(null));
  assert.equal(isWebSocketEventTransport(), true);

  const ac = new AbortController();
  const states: string[] = [];
  let openedMeta: unknown = null;
  let resetSeen: unknown = null;
  const yielded: Array<{ sequence: number }> = [];

  let producerAborted = false;
  for await (const ev of eventStreamTransport<{ sequence: number }>(
    'system',
    async function* (_after, signal, onOpen, opts) {
      onOpen({ epoch: 'e1', last_sequence: 1 });
      opts.onReset?.({
        sequence: 0,
        kind: 'stream.reset',
        epoch: 'e2',
        payload: { reason: 'test', previous_cursor: 0 },
        created_at: 'now',
      });
      yield { sequence: 1 };
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          producerAborted = true;
          resolve();
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            producerAborted = true;
            resolve();
          },
          { once: true },
        );
      });
    },
    0,
    ac.signal,
    (meta) => {
      openedMeta = meta;
    },
    {
      onReset: (ev) => {
        resetSeen = ev;
      },
    },
    (state) => states.push(state),
  )) {
    yielded.push(ev);
    ac.abort();
  }

  assert.equal(producerAborted, true);
  assert.deepEqual(openedMeta, { epoch: 'e1', last_sequence: 1 });
  assert.ok(resetSeen !== null);
  assert.deepEqual(yielded, [{ sequence: 1 }]);
  assert.equal(states[0], 'connecting');
  // Also confirm setChatStorageTransport accepts/clears custom writer cleanly.
  setChatStorageTransport(async () => {});
  setChatStorageTransport(null);
});

test('pre-aborted and mid-flight aborted RPCs reject with TRANSPORT_UNKNOWN and event streams fall back to HTTP SSE on WS handshake failure', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  // 1. Pre-aborted & mid-flight aborted RPCs.
  const sockets: MockWebSocket[] = [];
  const client = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        queueMicrotask(() => ws.emitOpenAndReady('ws-abort-1'));
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => client.close());

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    client.call('projects.list', {}, { requestId: 'pre-abort-1', signal: preAborted.signal }),
    { code: 'TRANSPORT_UNKNOWN', requestId: 'pre-abort-1', outcome: 'unknown' },
  );
  assert.equal(sockets.length, 0, 'pre-aborted RPC must not open WS');

  const midAbort = new AbortController();
  const inFlight = client.call('projects.list', {}, { requestId: 'mid-abort-2', signal: midAbort.signal });
  await delay(10);
  midAbort.abort();
  await assert.rejects(inFlight, {
    code: 'TRANSPORT_UNKNOWN',
    requestId: 'mid-abort-2',
    outcome: 'unknown',
  });
  // Late rpc_res after abort must be ignored cleanly without throwing.
  sockets[0]!.emitMessage({
    type: 'rpc_res',
    id: 'mid-abort-2',
    status: 200,
    payload: { api_version: '1', request_id: 'mid-abort-2', ok: true, data: {} },
  });

  // 2. Event stream pre-ready WS failure transparently falls back to HTTP SSE.
  const sseEvent = { sequence: 1, kind: 'system.ok', payload: {}, created_at: 'now' };
  globalThis.fetch = async () =>
    new Response('data: ' + JSON.stringify(sseEvent) + '\n\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'X-Crossnode-Event-Epoch': 'sse-ep',
        'X-Crossnode-Event-Last': '1',
      },
    });

  const fallbackClient = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        queueMicrotask(() => ws.emitDrop());
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => fallbackClient.close());

  const got: unknown[] = [];
  for await (const ev of fallbackClient.managementEvents(0)) {
    got.push(ev);
  }
  assert.deepEqual(got, [sseEvent]);
  assert.equal(fallbackClient.wsStats.fallbackCount, 1);
});

test('idempotentRead falls back to HTTP on mid-flight WS drop unless aborted, and classifies only pure reads', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  assert.equal(isIdempotentReadMethod('subagents.list'), true);
  assert.equal(isIdempotentReadMethod('subagents.get'), true);
  assert.equal(isIdempotentReadMethod('projects.list'), true);
  assert.equal(isIdempotentReadMethod('system.capabilities'), true);
  assert.equal(isIdempotentReadMethod('system.select_file'), false);
  assert.equal(isIdempotentReadMethod('tools.invoke'), false);
  assert.equal(isIdempotentReadMethod('subagents.stop'), false);
  assert.equal(isIdempotentReadMethod('conversations.send'), false);
  assert.equal(isIdempotentReadMethod('agent_profiles.discovery.start'), false);

  const httpCalls: Array<{ request_id: string; method: string }> = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { request_id: string; method: string };
    httpCalls.push({ request_id: body.request_id, method: body.method });
    return new Response(
      JSON.stringify({ api_version: '1', request_id: body.request_id, ok: true, data: [{ id: 'sub-1' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const sockets: MockWebSocket[] = [];
  const client = new CrossnodeClient('http://127.0.0.1:9999/api/v1', {
    transport: 'ws',
    wsOptions: {
      pingIntervalMs: 0,
      createWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        queueMicrotask(() => ws.emitOpenAndReady('ws-read-fallback-' + String(sockets.length)));
        return ws as unknown as WebSocket;
      },
    },
  });
  t.after(() => client.close());

  const recovered = client.call(
    'subagents.list',
    { project_id: 'p1', conversation_id: 'c1' },
    { requestId: 'read-drop-1', idempotentRead: true },
  );
  await delay(10);
  assert.equal(sockets[0]?.sent.length, 1);
  sockets[0]!.emitDrop();

  const list = await recovered;
  assert.deepEqual(list, [{ id: 'sub-1' }]);
  assert.deepEqual(httpCalls, [{ request_id: 'read-drop-1', method: 'subagents.list' }]);
  assert.equal(client.wsStats.fallbackCount, 1);

  const ac = new AbortController();
  const abortedRead = client.call(
    'subagents.list',
    { project_id: 'p1', conversation_id: 'c1' },
    { requestId: 'read-abort-2', signal: ac.signal, idempotentRead: true },
  );
  await delay(10);
  ac.abort();
  await assert.rejects(abortedRead, { code: 'TRANSPORT_UNKNOWN', requestId: 'read-abort-2' });
  assert.equal(httpCalls.length, 1, 'aborted idempotentRead must not replay over HTTP');
});
