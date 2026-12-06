import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_VIEWPORT_PRESETS,
  BrowserFrameDecodeError,
  BrowserStreamRequestError,
  BrowserStreamRequests,
  browserDeviceScale,
  browserViewportTarget,
  decodeBrowserBinaryFrame,
  formatBrowserStreamSize,
  matchBrowserViewportPreset,
  MAX_BROWSER_FRAME_BYTES,
  viaBrowserStream,
} from '../packages/workbench/src/lib-browser-stream.ts';
import {
  appendBrowserInput,
  type CapturedBrowserInput,
} from '../packages/workbench/src/lib-browser-input.ts';

function frame(header: Record<string, unknown>, image = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.byteLength + image.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, false);
  out.set(json, 4);
  out.set(image, 4 + json.byteLength);
  return out.buffer;
}
const header = {
  type: 'frame', browser_id: 'b1', sequence: 7, mime_type: 'image/png', quality: 80, width: 2560, height: 1600,
  viewport_width: 1280, viewport_height: 800, viewport_epoch: 3, page_revision: 9, at: '2026-12-04T00:00:00Z',
};

test('binary frames decode without base64 and keep the raw image bytes', () => {
  const { header: decoded, bytes } = decodeBrowserBinaryFrame(frame(header, new Uint8Array([1, 2, 3])));
  assert.equal(decoded.sequence, 7);
  assert.equal(decoded.mime_type, 'image/png');
  assert.equal(decoded.viewport_width, 1280);
  assert.deepEqual([...bytes], [1, 2, 3]);
  // Missing mime defaults to JPEG.
  const { mime_type: _omit, ...noMime } = header;
  assert.equal(decodeBrowserBinaryFrame(frame(noMime)).header.mime_type, 'image/jpeg');
});

test('malformed binary frames are rejected', () => {
  const bad = (buffer: ArrayBuffer) => assert.throws(() => decodeBrowserBinaryFrame(buffer), BrowserFrameDecodeError);
  bad(new ArrayBuffer(3));
  bad(frame({ ...header, type: 'state' }));
  bad(frame({ ...header, mime_type: 'image/svg+xml' }));
  bad(frame({ ...header, width: 0 }));
  bad(frame({ ...header, viewport_epoch: 'x' }));
  bad(frame(header, new Uint8Array(0)));
  const lying = new Uint8Array(frame(header));
  new DataView(lying.buffer).setUint32(0, 1_000_000, false);
  bad(lying.buffer);
  const garbage = new Uint8Array(12);
  new DataView(garbage.buffer).setUint32(0, 4, false);
  garbage.set([0x7b, 0x7b, 0x7b, 0x7b], 4);
  bad(garbage.buffer);
  bad(new ArrayBuffer(MAX_BROWSER_FRAME_BYTES + 1));
});

test('stream requests correlate acks by id and classify failures for replay safety', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const socket = { readyState: 1, send: (data: string) => { sent.push(JSON.parse(data)); } };
  const requests = new BrowserStreamRequests(1000);

  const ok = requests.request<{ mode: string }>(socket, { type: 'control', action: 'take', owner_id: 'v1' });
  assert.equal(sent[0]!.type, 'control');
  assert.equal(typeof sent[0]!.id, 'string');
  assert.equal(requests.settle({ type: 'ack', id: sent[0]!.id, ok: true, state: { mode: 'owner' } }), true);
  assert.deepEqual(await ok, { mode: 'owner' });

  const rejected = requests.request(socket, { type: 'input', request: {} });
  requests.settle({ type: 'ack', id: sent[1]!.id, ok: false, error: { code: 'BROWSER_CONTROL_CHANGED', message: 'changed' } });
  await assert.rejects(rejected, (error: unknown) =>
    error instanceof BrowserStreamRequestError && error.code === 'BROWSER_CONTROL_CHANGED' && error.sent && error.rejected);

  // Unknown ids and non-acks are handled without throwing.
  assert.equal(requests.settle({ type: 'ack', id: 'nope', ok: true }), true);
  assert.equal(requests.settle({ type: 'state', state: {} }), false);

  // Socket not open: never sent.
  await assert.rejects(requests.request({ readyState: 0, send() {} }, { type: 'viewport' }), (error: unknown) =>
    error instanceof BrowserStreamRequestError && error.code === 'BROWSER_STREAM_UNAVAILABLE' && !error.sent);
  await assert.rejects(requests.request(null, { type: 'viewport' }), BrowserStreamRequestError);

  // Socket closed after send: outcome unknown.
  const lost = requests.request(socket, { type: 'input', request: {} });
  assert.equal(requests.size, 1);
  requests.failAll();
  assert.equal(requests.size, 0);
  await assert.rejects(lost, (error: unknown) =>
    error instanceof BrowserStreamRequestError && error.code === 'BROWSER_STREAM_LOST' && error.sent && !error.rejected);

  // Ack timeout counts as lost.
  const slow = new BrowserStreamRequests(20);
  await assert.rejects(slow.request(socket, { type: 'viewport' }), (error: unknown) =>
    error instanceof BrowserStreamRequestError && error.code === 'BROWSER_STREAM_LOST');
});

test('stream requests honor per-request timeoutMs overrides', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const socket = { readyState: 1, send: (data: string) => { sent.push(JSON.parse(data)); } };
  const requests = new BrowserStreamRequests(25);

  // Extended per-request timeout survives past the 25ms default and settles cleanly.
  const extended = requests.request<{ ok: boolean }>(socket, { type: 'input', request: { kind: 'nav' } }, 250);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(requests.size, 1);
  assert.equal(requests.settle({ type: 'ack', id: sent[0]!.id, ok: true, state: { ok: true } }), true);
  assert.deepEqual(await extended, { ok: true });

  // Shorter per-request timeout rejects promptly even when the default timeout is long.
  const longDefault = new BrowserStreamRequests(5000);
  await assert.rejects(
    longDefault.request(socket, { type: 'viewport' }, 20),
    (error: unknown) =>
      error instanceof BrowserStreamRequestError && error.code === 'BROWSER_STREAM_LOST' && error.sent,
  );
  assert.equal(longDefault.size, 0);
});

test('fallback policy: never-sent always falls back; lost input is never replayed', async () => {
  let rpcCalls = 0;
  const rpc = async () => { rpcCalls++; return 'http'; };
  const unavailable = () => Promise.reject(new BrowserStreamRequestError('BROWSER_STREAM_UNAVAILABLE', 'x', false));
  const lost = () => Promise.reject(new BrowserStreamRequestError('BROWSER_STREAM_LOST', 'x', true));
  const rejected = () => Promise.reject(new BrowserStreamRequestError('BROWSER_CONTROL_CHANGED', 'x', true, true));

  assert.equal(await viaBrowserStream(async () => 'ws', rpc, false), 'ws');
  assert.equal(await viaBrowserStream(unavailable, rpc, false), 'http');
  assert.equal(await viaBrowserStream(lost, rpc, true), 'http');
  assert.equal(rpcCalls, 2);
  await assert.rejects(viaBrowserStream(lost, rpc, false), (error: unknown) =>
    error instanceof BrowserStreamRequestError && error.code === 'BROWSER_STREAM_LOST');
  await assert.rejects(viaBrowserStream(rejected, rpc, true), (error: unknown) =>
    error instanceof BrowserStreamRequestError && error.code === 'BROWSER_CONTROL_CHANGED');
  await assert.rejects(viaBrowserStream(() => Promise.reject(new Error('other')), rpc, true), /other/);
  assert.equal(rpcCalls, 2);
});

test('viewport presets, HiDPI scale and size label', () => {
  assert.equal(browserDeviceScale(0.5), 1);
  assert.equal(browserDeviceScale(1.25), 1.25);
  assert.equal(browserDeviceScale(2), 2);
  assert.equal(browserDeviceScale(4), 3);
  assert.equal(browserDeviceScale(Number.NaN), 1);
  assert.equal(browserDeviceScale(1.3333333), 1.33);

  assert.deepEqual(browserViewportTarget('fit', { width: 700.4, height: 500.6 }, 2), { width: 700, height: 501, device_scale_factor: 2 });
  assert.deepEqual(browserViewportTarget('fit', { width: 100, height: 5000 }, 1), { width: 320, height: 1200, device_scale_factor: 1 });
  assert.deepEqual(browserViewportTarget('fit', { width: 2400, height: 100 }, 1), { width: 1600, height: 240, device_scale_factor: 1 });
  assert.equal(browserViewportTarget('fit', null, 1), null);
  assert.equal(browserViewportTarget('fit', { width: 0, height: 0 }, 1), null);
  assert.deepEqual(browserViewportTarget('mobile', null, 2), { width: 390, height: 844, device_scale_factor: 2 });
  for (const preset of Object.values(BROWSER_VIEWPORT_PRESETS)) {
    // Every preset must satisfy the backend viewport schema bounds.
    assert.ok(preset.width >= 320 && preset.width <= 1600 && preset.height >= 240 && preset.height <= 1200);
  }

  assert.equal(matchBrowserViewportPreset(1280, 800), 'laptop');
  assert.equal(matchBrowserViewportPreset(768, 1024), 'tablet');
  assert.equal(matchBrowserViewportPreset(1000, 700), null);
  assert.equal(matchBrowserViewportPreset(undefined, undefined), null);

  assert.equal(formatBrowserStreamSize(1280, 800, 2), '1280×800 · 2x');
  assert.equal(formatBrowserStreamSize(1440, 900, 1.25), '1440×900 · 1.25x');
  assert.equal(formatBrowserStreamSize(1440, 900, undefined), '1440×900 · 1x');
  assert.equal(formatBrowserStreamSize(undefined, 900, 1), '—');
});

test('appendBrowserInput coalesces adjacent wheel events with clamped deltas and latest coordinates', () => {
  const queue: CapturedBrowserInput[] = [];
  appendBrowserInput(queue, {
    input: { type: 'wheel', x: 100, y: 200, delta_x: 15, delta_y: 120 },
    control_epoch: 2,
    viewport_epoch: 3,
    page_revision: 10,
  });
  appendBrowserInput(queue, {
    input: { type: 'wheel', x: 140, y: 260, delta_x: -5, delta_y: 180 },
    control_epoch: 2,
    viewport_epoch: 3,
    page_revision: 11,
  });
  assert.equal(queue.length, 1);
  assert.deepEqual(queue[0], {
    input: { type: 'wheel', x: 140, y: 260, delta_x: 10, delta_y: 300 },
    control_epoch: 2,
    viewport_epoch: 3,
    page_revision: 11,
  });

  // Positive clamp at 1600
  appendBrowserInput(queue, {
    input: { type: 'wheel', x: 150, y: 270, delta_x: 2000, delta_y: 1500 },
    control_epoch: 2,
    viewport_epoch: 3,
    page_revision: 12,
  });
  assert.equal(queue.length, 1);
  assert.deepEqual(queue[0], {
    input: { type: 'wheel', x: 150, y: 270, delta_x: 1600, delta_y: 1600 },
    control_epoch: 2,
    viewport_epoch: 3,
    page_revision: 12,
  });

  // Negative clamp at -1600
  const negQueue: CapturedBrowserInput[] = [];
  appendBrowserInput(negQueue, {
    input: { type: 'wheel', x: 10, y: 20, delta_x: -900, delta_y: -1000 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 1,
  });
  appendBrowserInput(negQueue, {
    input: { type: 'wheel', x: 30, y: 40, delta_x: -1000, delta_y: -900 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 2,
  });
  assert.equal(negQueue.length, 1);
  assert.deepEqual(negQueue[0], {
    input: { type: 'wheel', x: 30, y: 40, delta_x: -1600, delta_y: -1600 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 2,
  });
});

test('appendBrowserInput never coalesces wheel across non-wheel events or epoch changes', () => {
  const queue: CapturedBrowserInput[] = [];
  const w1: CapturedBrowserInput = {
    input: { type: 'wheel', x: 10, y: 10, delta_x: 0, delta_y: 100 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 1,
  };
  const down: CapturedBrowserInput = {
    input: { type: 'down', x: 10, y: 10, button: 'left' },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 1,
  };
  const w2: CapturedBrowserInput = {
    input: { type: 'wheel', x: 20, y: 20, delta_x: 0, delta_y: 50 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 1,
  };
  appendBrowserInput(queue, w1);
  appendBrowserInput(queue, down);
  appendBrowserInput(queue, w2);
  assert.deepEqual(queue, [w1, down, w2]);

  // control_epoch boundary
  const w3: CapturedBrowserInput = {
    input: { type: 'wheel', x: 25, y: 25, delta_x: 0, delta_y: 40 },
    control_epoch: 2,
    viewport_epoch: 1,
    page_revision: 2,
  };
  appendBrowserInput(queue, w3);
  assert.equal(queue.length, 4);
  assert.deepEqual(queue[3], w3);

  // viewport_epoch boundary
  const w4: CapturedBrowserInput = {
    input: { type: 'wheel', x: 30, y: 30, delta_x: 0, delta_y: 60 },
    control_epoch: 2,
    viewport_epoch: 2,
    page_revision: 3,
  };
  appendBrowserInput(queue, w4);
  assert.equal(queue.length, 5);
  assert.deepEqual(queue[4], w4);
});

test('appendBrowserInput keeps existing move coalescing behavior', () => {
  const queue: CapturedBrowserInput[] = [];
  appendBrowserInput(queue, {
    input: { type: 'move', x: 10, y: 20 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 5,
  });
  appendBrowserInput(queue, {
    input: { type: 'move', x: 50, y: 60 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 6,
  });
  assert.equal(queue.length, 1);
  assert.deepEqual(queue[0], {
    input: { type: 'move', x: 50, y: 60 },
    control_epoch: 1,
    viewport_epoch: 1,
    page_revision: 6,
  });

  // Does not coalesce across epoch changes or non-move events
  appendBrowserInput(queue, {
    input: { type: 'move', x: 70, y: 80 },
    control_epoch: 1,
    viewport_epoch: 2,
    page_revision: 7,
  });
  appendBrowserInput(queue, {
    input: { type: 'down', x: 70, y: 80, button: 'left' },
    control_epoch: 1,
    viewport_epoch: 2,
    page_revision: 7,
  });
  appendBrowserInput(queue, {
    input: { type: 'move', x: 90, y: 100 },
    control_epoch: 1,
    viewport_epoch: 2,
    page_revision: 7,
  });
  assert.equal(queue.length, 4);
  assert.equal(queue[1]!.input.type, 'move');
  assert.equal(queue[2]!.input.type, 'down');
  assert.equal(queue[3]!.input.type, 'move');
});
