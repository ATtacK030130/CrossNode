import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BrowserLive,
  FULL_DPR_JPEG_QUALITIES,
  isFullDprFrame,
  SHARP_CAPTURE_ECHO_WINDOW_MS,
  SHARP_ECHO_MAX_FRAMES,
  shouldScheduleSharpFrame,
  shouldSuppressSharpEcho,
  type BrowserLiveFrame,
} from '../packages/coordinator/src/browser-live.ts';
import {
  resolveBrowserCanvasResize,
  selectBrowserSmoothingQuality,
} from '../packages/workbench/src/lib-browser-stream.ts';

function fakeJpeg(width: number, height: number, size: number): Buffer {
  // Minimal JPEG header containing SOF0 dimensions so imageDimensions() parses exact width/height.
  const header = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x0b, // length = 11
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ]);
  if (size <= header.length) return header;
  const buf = Buffer.alloc(size, 0x00);
  header.subarray(0, header.length - 2).copy(buf, 0);
  buf[size - 2] = 0xff;
  buf[size - 1] = 0xd9;
  return buf;
}

function fakePng(width: number, height: number, size: number): Buffer {
  const buf = Buffer.alloc(Math.max(24, size), 0);
  // PNG signature + IHDR width/height
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test('resolveBrowserCanvasResize grows/shrinks on viewport change and avoids thrash on same-viewport fallback', () => {
  // Empty canvas always allocates
  assert.equal(
    resolveBrowserCanvasResize(
      { width: 0, height: 0, viewportWidth: 0, viewportHeight: 0 },
      { bitmapWidth: 1280, bitmapHeight: 960, viewportWidth: 640, viewportHeight: 480 },
    ),
    true,
  );
  // Same CSS viewport, smaller fallback bitmap -> keep sharper backing store
  assert.equal(
    resolveBrowserCanvasResize(
      { width: 1280, height: 960, viewportWidth: 640, viewportHeight: 480 },
      { bitmapWidth: 640, bitmapHeight: 480, viewportWidth: 640, viewportHeight: 480 },
    ),
    false,
  );
  // Same CSS viewport, higher-res bitmap -> grow backing store
  assert.equal(
    resolveBrowserCanvasResize(
      { width: 640, height: 480, viewportWidth: 640, viewportHeight: 480 },
      { bitmapWidth: 1280, bitmapHeight: 960, viewportWidth: 640, viewportHeight: 480 },
    ),
    true,
  );
  // Viewport shrank -> shrink backing store atomically
  assert.equal(
    resolveBrowserCanvasResize(
      { width: 1280, height: 960, viewportWidth: 640, viewportHeight: 480 },
      { bitmapWidth: 960, bitmapHeight: 720, viewportWidth: 480, viewportHeight: 360 },
    ),
    true,
  );
});

test('selectBrowserSmoothingQuality uses lossless 1:1 draw or high-quality scaling (never low)', () => {
  assert.equal(selectBrowserSmoothingQuality(1280, 960, 1280, 960), null);
  assert.equal(selectBrowserSmoothingQuality(640, 480, 1280, 960), 'high');
  assert.equal(selectBrowserSmoothingQuality(960, 720, 1280, 960), 'high');
});

test('shouldScheduleSharpFrame stops PNG ping-pong when oversizedPng is active on a full-DPR frame', () => {
  assert.equal(isFullDprFrame(1280, 960, 640, 480, 2), true);
  assert.equal(isFullDprFrame(640, 480, 640, 480, 2), false);

  assert.equal(
    shouldScheduleSharpFrame({
      losslessPreview: false,
      oversizedPng: true,
      lastFrameWidth: 1280,
      lastFrameHeight: 960,
      viewportWidth: 640,
      viewportHeight: 480,
      deviceScaleFactor: 2,
    }),
    false,
  );
  // If somehow stuck below full DPR, still allow recovery capture.
  assert.equal(
    shouldScheduleSharpFrame({
      losslessPreview: false,
      oversizedPng: true,
      lastFrameWidth: 640,
      lastFrameHeight: 480,
      viewportWidth: 640,
      viewportHeight: 480,
      deviceScaleFactor: 2,
    }),
    true,
  );
  // When even lowest-quality full-DPR JPEG exceeded budget, stop repeating 5-capture retries on idle.
  assert.equal(
    shouldScheduleSharpFrame({
      losslessPreview: false,
      oversizedPng: true,
      fullDprExceedsBudget: true,
      lastFrameWidth: 640,
      lastFrameHeight: 480,
      viewportWidth: 640,
      viewportHeight: 480,
      deviceScaleFactor: 2,
    }),
    false,
  );
  assert.equal(
    shouldScheduleSharpFrame({
      losslessPreview: false,
      oversizedPng: false,
      lastFrameWidth: 1280,
      lastFrameHeight: 960,
      viewportWidth: 640,
      viewportHeight: 480,
      deviceScaleFactor: 2,
    }),
    true,
  );
});

test('shouldSuppressSharpEcho drops below-DPR echoes inside window while passing full-DPR paints and out-of-window frames', () => {
  const base = {
    sharpCaptureInFlight: false,
    lastSharpCaptureStartAt: 1000,
    lastSharpCaptureEndAt: 1050,
    now: 1200,
    deviceScaleFactor: 2,
    loading: false,
    hasLatestFrame: true,
    hasLastDamage: true,
    lastInteractionAt: 500,
    lastNavigationAt: 500,
    sameViewportMeta: true,
    incomingWidth: 640,
    incomingHeight: 480,
    latestFrameWidth: 1280,
    latestFrameHeight: 960,
    viewportWidth: 640,
    viewportHeight: 480,
  };
  for (let i = 0; i < SHARP_ECHO_MAX_FRAMES; i += 1) {
    assert.equal(shouldSuppressSharpEcho({ ...base, sharpEchoSuppressed: i }), true, `echo #${i}`);
  }
  assert.equal(shouldSuppressSharpEcho({ ...base, sharpEchoSuppressed: SHARP_ECHO_MAX_FRAMES }), false);
  // Genuine full-DPR async paint inside the 350ms window must pass through immediately.
  assert.equal(
    shouldSuppressSharpEcho({ ...base, sharpEchoSuppressed: 0, incomingWidth: 1280, incomingHeight: 960 }),
    false,
  );
  // Expired echo window lets 1x animation frames through directly (no freeze / capture slideshow).
  assert.equal(
    shouldSuppressSharpEcho({ ...base, sharpEchoSuppressed: 0, now: 1050 + SHARP_CAPTURE_ECHO_WINDOW_MS + 1 }),
    false,
  );
  // New interaction after capture start lets genuine paints through immediately.
  assert.equal(shouldSuppressSharpEcho({ ...base, sharpEchoSuppressed: 0, lastInteractionAt: 1060 }), false);
  // Scroll/viewport metadata change lets genuine paints through immediately.
  assert.equal(shouldSuppressSharpEcho({ ...base, sharpEchoSuppressed: 0, sameViewportMeta: false }), false);
});

test('BrowserLive restarts screencast to JPEG on oversized PNG, suppresses below-DPR echoes in window, and allows real paints', async (t) => {
  const captureCalls: Array<{ format: string; quality?: number; hasClip: boolean }> = [];
  const screencastStarts: Array<{ format: string; quality?: number }> = [];
  const listeners = new Map<string, Set<(params: any) => void>>();
  let currentViewport = { width: 640, height: 480 };

  const cdp = {
    async send(method: string, params?: any) {
      if (method === 'Page.startScreencast') {
        screencastStarts.push({ format: params.format, quality: params.quality });
        return {};
      }
      if (method === 'Page.captureScreenshot') {
        captureCalls.push({
          format: params.format,
          quality: params.quality,
          hasClip: Boolean(params.clip),
        });
        // Oversized 2x PNG (2.5 MiB) -> triggers oversizedPng + restartCdpScreencast + full-DPR JPEG ladder
        if (params.format === 'png') return { data: fakePng(1280, 960, 2_500_000).toString('base64') };
        // q=90 still oversized (2.2 MiB) -> step down to q=82 at FULL DPR (no clip!)
        if (params.quality === FULL_DPR_JPEG_QUALITIES[0] && !params.clip) {
          return { data: fakeJpeg(1280, 960, 2_200_000).toString('base64') };
        }
        // q=82 fits comfortably (400 KB) at FULL 1280x960 DPR!
        return { data: fakeJpeg(1280, 960, 400_000).toString('base64') };
      }
      return {};
    },
    on(event: string, fn: (params: any) => void) {
      let set = listeners.get(event);
      if (!set) { set = new Set(); listeners.set(event, set); }
      set.add(fn);
    },
    off(event: string, fn: (params: any) => void) {
      listeners.get(event)?.delete(fn);
    },
    async detach() {},
  };

  const page = {
    url: () => 'https://example.com/',
    title: async () => 'Example',
    isClosed: () => false,
    addInitScript: async () => {},
    mainFrame: () => ({}),
    goto: async () => null,
    evaluate: async () => ({ pageX: 0, pageY: 0, scale: 1 }),
    viewportSize: () => currentViewport,
    setViewportSize: async (size: { width: number; height: number }) => { currentViewport = size; },
    on() {},
    off() {},
    context: () => ({
      newCDPSession: async () => cdp,
    }),
  } as any;

  const live = new BrowserLive(page, 'retina-quality', 'https://example.com', () => {}, 'public_web');
  t.after(() => live.close());

  const frames: BrowserLiveFrame[] = [];
  await live.subscribe((frame) => { frames.push(frame); });
  await live.configureViewport({ viewer_id: 'v1', width: 640, height: 480, device_scale_factor: 2 });

  // Wait for first frame via captureFrame fallback
  for (let i = 0; i < 40 && frames.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.ok(frames.length >= 1, 'expected at least one rendered frame');
  const first = frames[0]!;
  assert.equal(first.mime_type, 'image/jpeg');
  assert.equal(first.width, 1280);
  assert.equal(first.height, 960);
  assert.equal(captureCalls.some((c) => c.format === 'jpeg' && c.quality === 82 && !c.hasClip), true);
  assert.equal(captureCalls.some((c) => c.hasClip), false, 'should never drop to 1x CSS clip when full-DPR JPEG fits');

  // Wait briefly for the async restartCdpScreencast() triggered by oversizedPng flip.
  for (let i = 0; i < 20 && !screencastStarts.some((s) => s.format === 'jpeg'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(
    screencastStarts.some((s) => s.format === 'jpeg'),
    true,
    'oversizedPng flip in captureFrame must immediately restart Page.startScreencast to jpeg',
  );

  // Seed lastDamage with a prior frame inside the 350ms window, then emit:
  // (1) a 640x480 below-DPR echo frame (must be suppressed),
  // (2) a genuine 1280x960 full-DPR async paint (must pass through immediately).
  const emitScreencast = (buf: Buffer, sessionId: number) => {
    for (const handler of listeners.get('Page.screencastFrame') ?? []) {
      handler({
        data: buf.toString('base64'),
        sessionId,
        metadata: { deviceWidth: 640, deviceHeight: 480, scrollOffsetX: 0, scrollOffsetY: 0 },
      });
    }
  };
  // Trigger a fresh full-DPR JPEG capture so the 350ms echo window is active and lastDamage is seeded.
  (live as any).lastDamage = fakeJpeg(1280, 960, 10_000);
  (live as any).lastDamageMeta = { deviceWidth: 640, deviceHeight: 480, scrollOffsetX: 0, scrollOffsetY: 0 };
  emitScreencast(fakeJpeg(640, 480, 40_000), 1);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(frames.at(-1)!.width, 1280, 'below-DPR echo inside 350ms window must be suppressed');
  assert.equal(frames.at(-1)!.height, 960);

  const countBeforeFullPaint = frames.length;
  emitScreencast(fakeJpeg(1280, 960, 55_000), 2);
  for (let i = 0; i < 20 && frames.length === countBeforeFullPaint; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(frames.length > countBeforeFullPaint, 'full-DPR real paint inside echo window must pass immediately');
  assert.equal(frames.at(-1)!.width, 1280);
  assert.equal(frames.at(-1)!.height, 960);

  // Outside the 350ms echo window, a 1x animation frame is accepted directly (no freeze/slideshow).
  await new Promise((resolve) => setTimeout(resolve, SHARP_CAPTURE_ECHO_WINDOW_MS + 40));
  const countBefore1x = frames.length;
  emitScreencast(fakeJpeg(640, 480, 41_000), 3);
  for (let i = 0; i < 20 && frames.length === countBefore1x; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(frames.length > countBefore1x, 'out-of-window 1x animation frame should be accepted directly');
  assert.equal(frames.at(-1)!.width, 640);
  assert.equal(frames.at(-1)!.height, 480);

  // Verify subsequent sync capture stays on full-DPR JPEG and does not ping-pong back to PNG.
  const callsBefore = captureCalls.length;
  live.requestSyncFrame();
  const countBeforeSync = frames.length;
  for (let i = 0; i < 30 && frames.length === countBeforeSync; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const newCalls = captureCalls.slice(callsBefore);
  assert.equal(newCalls.some((c) => c.format === 'png'), false, 'should not bounce back to oversized PNG');
  assert.equal(frames.at(-1)!.width, 1280);
  assert.equal(frames.at(-1)!.height, 960);
});
