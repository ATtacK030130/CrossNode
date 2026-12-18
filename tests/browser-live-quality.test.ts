import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { BrowserDaemonPool } from '../packages/coordinator/src/browser-daemon.ts';
import { BrowserLive } from '../packages/coordinator/src/browser-live.ts';
import type { BrowserLiveFrame, BrowserOwnerInput } from '../packages/coordinator/src/browser-live.ts';

async function until(check: () => boolean, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('The browser frame did not arrive.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
function pngSize(bytes: Buffer) { return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }; }
function percentile(values: number[], proportion: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * proportion) - 1)];
}

test('Real viewer renders device pixels sharply and direct input reaches the same page without an explicit hand-back',
  { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Sharp live browser</title>
      <style>body{margin:0;font:15px Arial,sans-serif;color:#171717;background:#fff}
      button{position:absolute;left:20px;top:20px;width:180px;height:50px}
      p{position:absolute;left:20px;top:90px}</style>
      <button id="count">Clicks: 0</button><p>清晰的文字 · Fine details 0123456789</p>
      <script>let count=0;document.querySelector('#count').onclick=e=>{
      e.target.textContent='Clicks: '+(++count);document.body.style.background=count%2?'#f0d6b0':'#fafafa';};</script>`);
    let inFlight = 0, maximumCaptureConcurrency = 0;
    const createSession = context.newCDPSession.bind(context);
    context.newCDPSession = async (...args) => {
      const session = await createSession(...args);
      const send = session.send.bind(session);
      session.send = (async (method: string, params: any) => {
        if (method !== 'Page.captureScreenshot') return send(method as any, params);
        inFlight++;
        maximumCaptureConcurrency = Math.max(maximumCaptureConcurrency, inFlight);
        try { return await send(method, params); } finally { inFlight--; }
      }) as typeof session.send;
      return session;
    };
    const live = new BrowserLive(page, 'quality-browser', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: Array<{ frame: BrowserLiveFrame; receivedAt: number }> = [];
    const stop = await live.subscribe((frame) => { frames.push({ frame, receivedAt: performance.now() }); });
    t.after(stop);
    await until(() => frames.length > 0);
    assert.equal(frames[0].frame.mime_type, 'image/png');
    assert.equal(frames[0].frame.quality, 'lossless');
    const scaleEvidence: Array<Record<string, number | string>> = [];
    for (const scale of [1.25, 2, 3]) {
      const viewport = await live.configureViewport({ viewer_id: 'quality-viewer', width: 480,
        height: 360, device_scale_factor: scale });
      await until(() => frames.some(({ frame }) => frame.viewport_epoch === viewport.viewport_epoch &&
        frame.mime_type === 'image/png' && frame.width === 480 * scale)).catch((error) => {
          t.diagnostic(JSON.stringify({ scale, viewport, frames: frames.slice(-8).map(({ frame }) => ({
            width: frame.width, height: frame.height, mime: frame.mime_type, epoch: frame.viewport_epoch,
            revision: frame.page_revision,
          })) }));
          throw error;
        });
      const frame = frames.find(({ frame }) => frame.viewport_epoch === viewport.viewport_epoch &&
        frame.mime_type === 'image/png' && frame.width === 480 * scale)!.frame;
      assert.deepEqual(pngSize(frame.data), { width: 480 * scale, height: 360 * scale });
      assert.equal(frame.viewport_width, 480);
      assert.equal(frame.viewport_height, 360);
      assert.equal(await page.evaluate(() => window.devicePixelRatio), scale);
      // Agent evidence stays at CSS resolution and cannot change the viewer's DPR.
      const agentScreenshot = await live.screenshot();
      assert.deepEqual(pngSize(agentScreenshot), { width: 480, height: 360 });
      assert.equal(await page.evaluate(() => window.devicePixelRatio), scale);
      scaleEvidence.push({ device_scale_factor: scale, width: frame.width, height: frame.height,
        viewport_width: frame.viewport_width, viewport_height: frame.viewport_height,
        mime_type: frame.mime_type, bytes: frame.data.length });
    }
    await live.configureViewport({ viewer_id: 'quality-viewer', width: 640, height: 480,
      device_scale_factor: 2 });
    const samples: Array<{ page_effect_ms: number; visible_frame_ms: number; encoding: string }> = [];
    let sequence = 0;
    let owner = await live.takeControl('quality-viewer', true);
    const send = async (input: BrowserOwnerInput['input']) => {
      owner = await live.input({ owner_id: 'quality-viewer', control_epoch: owner.control_epoch,
        viewport_epoch: owner.viewport_epoch, sequence: ++sequence, input });
    };
    for (let index = 0; index < 10; index++) {
      const start = performance.now();
      await send({ type: 'down', x: 60, y: 40, button: 'left' });
      await send({ type: 'up', x: 60, y: 40, button: 'left' });
      assert.equal(await page.locator('#count').innerText(), `Clicks: ${index + 1}`);
      const pageEffect = performance.now() - start;
      await until(() => frames.some(({ frame }) => frame.page_revision >= owner.page_revision &&
        frame.viewport_epoch === owner.viewport_epoch));
      const found = frames.find(({ frame }) => frame.page_revision >= owner.page_revision &&
        frame.viewport_epoch === owner.viewport_epoch)!;
      assert.ok(
        found.frame.width >= 640 && found.frame.height >= 480,
        `Fast frames stream at CSS or HiDPI resolution, got ${found.frame.width}x${found.frame.height}.`,
      );
      assert.ok(
        Math.abs(found.frame.width / found.frame.height - 640 / 480) <= 0.025,
        `Fast frames keep viewport aspect ratio, got ${found.frame.width}x${found.frame.height}.`,
      );
      samples.push({ page_effect_ms: Math.round(pageEffect),
        visible_frame_ms: Math.round(found.receivedAt - start), encoding: found.frame.mime_type });
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    await page.evaluate(() => {
      document.addEventListener('pointermove', (event) => {
        document.querySelector('p')!.textContent = 'Pointer ' + event.clientX;
      });
    });
    await send({ type: 'down', x: 500, y: 300, button: 'left' });
    const beforeDrag = frames.length;
    for (let index = 0; index < 24; index++) {
      await send({ type: 'move', x: 500 - index * 4, y: 300 });
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const framesDuringDrag = frames.length - beforeDrag;
    assert.ok(framesDuringDrag >= 3,
      'Continuous input keeps producing frames instead of dropping every capture until release.');
    await send({ type: 'up', x: 400, y: 300, button: 'left' });
    await until(() => frames.some(({ frame }) => frame.page_revision === owner.page_revision &&
      frame.mime_type === 'image/png' && frame.viewport_epoch === owner.viewport_epoch));
    const lossless = frames.filter(({ frame }) => frame.page_revision === owner.page_revision &&
      frame.mime_type === 'image/png').at(-1)!.frame;
    assert.equal(lossless.width, 1280);
    assert.equal(lossless.quality, 'lossless');
    const pixels = await page.evaluate(async (encoded) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + encoded;
      await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return [...context.getImageData(600, 600, 1, 1).data];
    }, lossless.data.toString('base64'));
    assert.deepEqual(pixels, [250, 250, 250, 255], 'The visible pixels show the actual click result.');
    const stillCount = frames.length;
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(frames.length - stillCount <= 2, 'A still page does not endlessly encode and resend identical frames.');
    await until(() => live.state().mode === 'agent', 4000);
    await live.runAction({ session_id: 'next-agent', expected_revision: live.state().page_revision },
      async () => { await page.locator('#count').click(); });
    assert.equal(await page.locator('#count').innerText(), 'Clicks: 11');
    assert.equal(maximumCaptureConcurrency, 1, 'Frame captures and Agent screenshots are never queued concurrently.');
    const report = { scales: scaleEvidence, samples, frames_during_24_moves: framesDuringDrag,
      maximum_capture_concurrency: maximumCaptureConcurrency,
      page_effect_p50_ms: percentile(samples.map((item) => item.page_effect_ms), .5),
      page_effect_p95_ms: percentile(samples.map((item) => item.page_effect_ms), .95),
      visible_frame_p50_ms: percentile(samples.map((item) => item.visible_frame_ms), .5),
      visible_frame_p95_ms: percentile(samples.map((item) => item.visible_frame_ms), .95) };
    t.diagnostic(JSON.stringify(report));
    if (process.env.CROSSNODE_BROWSER_EVIDENCE) {
      await fs.mkdir(process.env.CROSSNODE_BROWSER_EVIDENCE, { recursive: true });
      await fs.writeFile(path.join(process.env.CROSSNODE_BROWSER_EVIDENCE, 'quality-latency.json'), JSON.stringify(report, null, 2));
      await fs.writeFile(path.join(process.env.CROSSNODE_BROWSER_EVIDENCE, 'sharp-frame-2x.png'), lossless.data);
    }
  });

for (const [scale, compositor] of [[1, 1], [1.5, 1.5], [1, 2]]) test(
  `HTML preview: a blinking caret changes only caret pixels after input at ${scale}x on ${compositor}x`,
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true,
      args: [`--force-device-scale-factor=${compositor}`] });
    const page = await browser.newPage({ viewport: { width: 779, height: 820 } });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;background:#f3f1ec;font:14px Arial;color:#212121}
      p{background:#edf8f1;border:1px solid #8bc7b1;border-radius:12px;padding:8px}
      i{position:absolute;left:450px;top:24px;width:2px;height:16px;background:black}
      </style><p>Codex · 这是一段很长的内容，测试静态文字 0123456789<i></i></p>`);
    const live = new BrowserLive(page, 'blink', 'http://127.0.0.1:19001', () => {}, 'service',
      undefined, undefined, undefined, undefined, { preferLossless: true });
    const frames: BrowserLiveFrame[] = [];
    t.after(async () => { await live.close(); await browser.close(); });
    await live.configureViewport({ viewer_id: 'preview', width: 779, height: 820, device_scale_factor: scale });
    t.after(await live.subscribe(frame => { frames.push(frame); }));
    await until(() => frames.some(f => f.quality === 'lossless'));
    const owner = await live.takeControl('preview', true);
    await live.input({ owner_id: 'preview', control_epoch: owner.control_epoch, viewport_epoch: owner.viewport_epoch,
      sequence: 1, input: { type: 'move', x: 600, y: 80 } });
    for (const visible of [false, true, false, true]) {
      await page.locator('i').evaluate((el, show) => { el.style.opacity = show ? '1' : '0'; }, visible);
      await page.waitForTimeout(520);
    }
    const samples = await page.evaluate(async ({ sources, scale }) => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(779 * scale); canvas.height = 64 * scale;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let reference: Uint8ClampedArray | undefined;
      const caret: boolean[] = [];
      let changed = 0;
      for (const src of sources) {
        const image = new Image(); image.src = src; await image.decode();
        ctx.drawImage(image, 0, 0);
        const text = ctx.getImageData(0, 0, 400 * scale, 64 * scale).data;
        reference ??= text;
        if (text.some((v, i) => v !== reference![i])) changed++;
        const visible = ctx.getImageData(450 * scale, 30 * scale, 1, 1).data[0] < 100;
        if (caret.at(-1) !== visible) caret.push(visible);
      }
      return { caret, changed };
    }, { scale, sources: frames.map(f => `data:${f.mime_type};base64,${f.data.toString('base64')}`) });
    t.diagnostic(JSON.stringify({ ...samples, frames: frames.map(f => f.mime_type) }));
    assert.ok(frames.every(f => f.width === Math.round(779 * scale) && f.height === 820 * scale));
    assert.deepEqual(samples.caret, [true, false, true, false, true]);
    assert.equal(samples.changed, 0, 'the static text region must be pixel-identical on every blink');
  });

test('HTML preview keeps compositor animation live and falls back when lossless frames exceed the budget',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    await page.setContent(`<style>body{margin:0}</style><canvas width="1100" height="800"></canvas>
      <script>const c=document.querySelector('canvas').getContext('2d');let n=0;
      function tick(){c.fillStyle='hsl('+ n++ * 17 +' 90% 50%)';c.fillRect(0,0,160,160);requestAnimationFrame(tick)}tick()</script>`);
    const live = new BrowserLive(page, 'animated-file', 'http://127.0.0.1:19001', () => {}, 'service',
      undefined, undefined, undefined, undefined, { preferLossless: true });
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: string[] = [];
    let largest = 0;
    t.after(await live.subscribe(frame => {
      frames.push(frame.mime_type);
      largest = Math.max(largest, frame.data.length);
    }));
    await until(() => frames.length > 0);
    await page.waitForTimeout(800);
    assert.ok(frames.length >= 15, `only ${frames.length} animation frames in 800ms`);
    assert.deepEqual([...new Set(frames)], ['image/png']);
    await page.evaluate(() => {
      const context = document.querySelector('canvas')!.getContext('2d')!;
      const image = context.createImageData(1100, 800);
      for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
      context.putImageData(image, 0, 0);
    });
    await until(() => frames.filter(mime => mime === 'image/jpeg').length >= 5);
    assert.ok(largest <= 2 * 1024 * 1024);
    // A large photo in one document must not downgrade later pages in this tab.
    await page.goto('data:text/html,<p>Text document</p><script>let n=0;setInterval(()=>document.querySelector("p").textContent=++n,50)</script>');
    const start = frames.length;
    await until(() => frames.length >= start + 5);
    assert.deepEqual(frames.slice(-4), Array(4).fill('image/png'));
  });

test('DPR1 gestures use high-quality compositor pixels without a second screenshot encoder',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await page.setContent('<style>body{margin:0;background:white}button{width:180px;height:80px}</style>' +
      '<button onclick="this.textContent=Number(this.textContent)+1;document.body.style.background=Number(this.textContent)%2?\'#edc\':\'#fed\'">0</button>');
    let captures = 0;
    const context = page.context(), createSession = context.newCDPSession.bind(context);
    context.newCDPSession = async (...args) => {
      const session = await createSession(...args), send = session.send.bind(session);
      session.send = (async (method: string, params: any) => {
        if (method === 'Page.captureScreenshot') captures++;
        return send(method as any, params);
      }) as typeof session.send;
      return session;
    };
    const live = new BrowserLive(page, 'direct-frames', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: BrowserLiveFrame[] = [];
    await live.subscribe((frame) => { frames.push(frame); });
    await until(() => frames.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const before = captures;
    let owner = await live.takeControl('direct-viewer', true), sequence = 0;
    for (let index = 0; index < 6; index++) {
      const frameCount = frames.length;
      for (const type of ['down', 'up'] as const) owner = await live.input({ owner_id: 'direct-viewer',
        control_epoch: owner.control_epoch, viewport_epoch: owner.viewport_epoch, sequence: ++sequence,
        input: { type, x: 60, y: 40, button: 'left' } });
      await until(() => frames.length > frameCount && frames.at(-1)!.mime_type === 'image/jpeg');
      assert.equal(frames.at(-1)!.width, 640);
      assert.equal(frames.at(-1)!.height, 480);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(await page.locator('button').innerText(), '6');
    assert.ok(captures - before < 6, 'Each click must not trigger a second full screenshot encoder.');
    await until(() => frames.at(-1)!.mime_type === 'image/png');
    assert.equal(frames.at(-1)!.quality, 'lossless');
    assert.equal(await page.evaluate(() => window.devicePixelRatio), 1);
  });

test('DPR1.5 animated page streams high-FPS direct JPEG frames and settles sharply without echo ping-pong',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Animated DPR1.5</title>
      <style>body{margin:0;background:#111;overflow:hidden}canvas{display:block;width:800px;height:600px}</style>
      <canvas id="c" width="800" height="600"></canvas>
      <script>
        const ctx = document.getElementById('c').getContext('2d');
        let n = 0;
        window.__stopAnim = false;
        function draw() {
          n++;
          ctx.fillStyle = n % 2 ? '#162032' : '#1b263b';
          ctx.fillRect(0, 0, 800, 600);
          ctx.fillStyle = 'hsl(' + ((n * 7) % 360) + ', 85%, 60%)';
          ctx.fillRect((n * 11) % 680, 120 + Math.sin(n / 6) * 80, 120, 120);
          ctx.fillStyle = '#fff';
          ctx.font = '28px monospace';
          ctx.fillText('Frame ' + n, 32, 64);
          if (!window.__stopAnim) requestAnimationFrame(draw);
        }
        requestAnimationFrame(draw);
      </script>`);
    let captures = 0;
    const createSession = context.newCDPSession.bind(context);
    context.newCDPSession = async (...args) => {
      const session = await createSession(...args);
      const send = session.send.bind(session);
      session.send = (async (method: string, params: any) => {
        if (method === 'Page.captureScreenshot') captures++;
        return send(method as any, params);
      }) as typeof session.send;
      return session;
    };
    const live = new BrowserLive(page, 'anim-dpr15', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: BrowserLiveFrame[] = [];
    const stop = await live.subscribe((frame) => { frames.push(frame); });
    t.after(stop);
    await until(() => frames.length > 0);
    const viewport = await live.configureViewport({
      viewer_id: 'anim-viewer',
      width: 800,
      height: 600,
      device_scale_factor: 1.5,
    });
    await until(() => frames.some((f) => f.viewport_epoch === viewport.viewport_epoch && f.mime_type === 'image/png'));
    // Allow the brief post-sharp-capture echo window to clear before measuring steady animation FPS.
    await new Promise((resolve) => setTimeout(resolve, 160));
    const startIndex = frames.length;
    const startCaptures = captures;
    await new Promise((resolve) => setTimeout(resolve, 800));
    const windowFrames = frames.slice(startIndex).filter((f) => f.viewport_epoch === viewport.viewport_epoch);
    const jpegFrames = windowFrames.filter((f) => f.mime_type === 'image/jpeg');
    t.diagnostic(JSON.stringify({
      total_window_frames: windowFrames.length,
      jpeg_frames: jpegFrames.length,
      captures_during_window: captures - startCaptures,
      sample_dims: jpegFrames[0] ? [jpegFrames[0].width, jpegFrames[0].height] : null,
    }));
    assert.ok(
      jpegFrames.length >= 15,
      `Expected >= 15 direct JPEG frames in 800ms at DPR=1.5, got ${jpegFrames.length} (captures=${captures - startCaptures}).`,
    );
    assert.ok(
      captures - startCaptures <= 2,
      `Animated DPR=1.5 stream must not collapse into Page.captureScreenshot slideshow (captures=${captures - startCaptures}).`,
    );
    for (const f of jpegFrames) {
      assert.ok(f.width >= Math.round(800 * 0.98) && f.height >= Math.round(600 * 0.98));
      assert.ok(Math.abs(f.width / f.height - 800 / 600) <= 0.025, `Unexpected cropped frame ${f.width}x${f.height}`);
    }
    await page.evaluate(() => { (window as unknown as { __stopAnim: boolean }).__stopAnim = true; });
    const settledStart = frames.length;
    await until(() => frames.slice(settledStart).some(
      (f) => f.viewport_epoch === viewport.viewport_epoch && f.mime_type === 'image/png' && f.width === 1200 && f.height === 900,
    ));
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(frames.at(-1)!.mime_type, 'image/png', 'Settled HiDPI PNG must not be overwritten by a Chromium echo JPEG.');
    assert.equal(frames.at(-1)!.width, 1200);
    assert.equal(frames.at(-1)!.height, 900);
  });

test('Rapid move and wheel inputs do not stall behind page.title() or drop direct frames',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Scroll & Hover</title>
      <style>
        body{margin:0;height:3600px;background:repeating-linear-gradient(180deg,#f8fafc 0 60px,#dbeafe 60px 120px)}
        #dot{position:fixed;left:0;top:0;width:48px;height:48px;background:#ef4444}
        #hud{position:fixed;right:12px;top:12px;padding:8px 12px;background:#111;color:#fff;font:16px monospace}
      </style>
      <div id="dot"></div><div id="hud">0,0 / 0</div>
      <script>
        const dot = document.getElementById('dot');
        const hud = document.getElementById('hud');
        let px = 0, py = 0;
        const render = () => {
          dot.style.transform = 'translate(' + px + 'px,' + py + 'px)';
          hud.textContent = px + ',' + py + ' / ' + Math.round(window.scrollY);
        };
        document.addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; render(); });
        window.addEventListener('scroll', render, { passive: true });
      </script>`);
    const live = new BrowserLive(page, 'hot-input-browser', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: BrowserLiveFrame[] = [];
    const stop = await live.subscribe((frame) => { frames.push(frame); });
    t.after(stop);
    await until(() => frames.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 160));

    // Inject artificial latency into page.title() to prove move/wheel never block on it.
    let titleCalls = 0;
    const origTitle = page.title.bind(page);
    page.title = async () => {
      titleCalls++;
      await new Promise((resolve) => setTimeout(resolve, 120));
      return origTitle();
    };
    let mouseMoveCalls = 0;
    const origMouseMove = page.mouse.move.bind(page.mouse);
    page.mouse.move = async (x, y, options) => {
      mouseMoveCalls++;
      return origMouseMove(x, y, options);
    };

    let owner = await live.takeControl('hot-viewer', true);
    let sequence = 0;
    const send = async (input: BrowserOwnerInput['input']) => {
      owner = await live.input({
        owner_id: 'hot-viewer',
        control_epoch: owner.control_epoch,
        viewport_epoch: owner.viewport_epoch,
        sequence: ++sequence,
        input,
      });
    };

    const startFrames = frames.length;
    const startRev = owner.page_revision;
    const burstStart = performance.now();
    for (let i = 0; i < 16; i++) {
      await send({ type: 'move', x: 100 + i * 20, y: 120 + i * 8 });
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
    assert.equal(owner.page_revision, startRev, 'Pointer moves must not bump page_revision.');

    const movesBeforeWheel = mouseMoveCalls;
    const wheelX = 100 + 15 * 20;
    const wheelY = 120 + 15 * 8;
    for (let i = 0; i < 10; i++) {
      await send({ type: 'wheel', x: wheelX, y: wheelY, delta_x: 0, delta_y: 120 });
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const burstElapsedMs = performance.now() - burstStart;
    const movesDuringWheel = mouseMoveCalls - movesBeforeWheel;
    const directFramesDuringBurst = frames.slice(startFrames).filter((f) => f.mime_type === 'image/jpeg').length;
    t.diagnostic(JSON.stringify({
      burst_elapsed_ms: Math.round(burstElapsedMs),
      title_calls: titleCalls,
      moves_during_stationary_wheel: movesDuringWheel,
      direct_frames_during_burst: directFramesDuringBurst,
    }));

    assert.equal(movesDuringWheel, 0, 'Stationary wheel events must skip redundant page.mouse.move().');
    assert.ok(owner.page_revision > startRev, 'Wheel events still advance page_revision.');
    assert.ok(
      burstElapsedMs < 1800,
      `26 rapid move+wheel inputs must not stall behind slow page.title() (took ${Math.round(burstElapsedMs)}ms, titleCalls=${titleCalls}).`,
    );
    assert.ok(titleCalls <= 3, `Throttled title refresh should fire rarely, got ${titleCalls} calls.`);
    assert.ok(
      directFramesDuringBurst >= 5,
      `Rapid move+wheel must stream direct JPEG frames instead of dropping them (got ${directFramesDuringBurst}).`,
    );
    const scrollY = await page.evaluate(() => window.scrollY);
    assert.ok(scrollY > 0, `Wheel events must scroll the page (scrollY=${scrollY}).`);
  });

test('stopNavigation immediately unblocks a hanging navigation so takeControl and hoverElementAt succeed',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const sockets = new Set<Socket>();
    const server = createServer((req, res) => {
      if (req.url === '/hang') {
        // Deliberately keep connection open without responding so page.goto hangs.
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><meta charset="utf-8"><title>Stop Nav Fixture</title>
        <style>body{margin:0;height:2400px;background:#fff}#pick-target{position:fixed;left:40px;top:40px;width:200px;height:60px}</style>
        <button id="pick-target">Target</button>`);
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + String((server.address() as { port: number }).port);
    const browser = await chromium.launch({
      channel: 'msedge',
      headless: true,
      ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    const live = new BrowserLive(page, 'stop-nav-browser', origin, () => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    t.after(async () => {
      process.off('unhandledRejection', onUnhandled);
      await live.close();
      await browser.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    });
    const frames: BrowserLiveFrame[] = [];
    const stop = await live.subscribe((frame) => { frames.push(frame); });
    t.after(stop);
    await until(() => frames.length > 0);

    const owner = await live.takeControl('stop-viewer', true);
    const navPromise = live.input({
      owner_id: 'stop-viewer',
      control_epoch: owner.control_epoch,
      viewport_epoch: owner.viewport_epoch,
      sequence: 1,
      input: { type: 'navigate', url: origin + '/hang' },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stopStart = performance.now();
    await live.stopNavigation();
    const [navState, nextOwner] = await Promise.all([
      navPromise,
      live.takeControl('next-viewer', true),
    ]);
    const stopElapsedMs = performance.now() - stopStart;
    t.diagnostic(JSON.stringify({ stop_elapsed_ms: Math.round(stopElapsedMs), load_phase: navState.load_phase, mode: nextOwner.mode }));
    assert.ok(stopElapsedMs < 1000, `stopNavigation() must unblock hanging goto in < 1000ms (took ${Math.round(stopElapsedMs)}ms).`);
    assert.equal(nextOwner.mode, 'owner', 'Control must not remain stuck in taking_over.');
    assert.equal(nextOwner.owner_id, 'next-viewer');
    assert.equal(nextOwner.load_phase, 'stopped');

    const pickerState = await live.startPicker();
    await until(() => frames.some(
      (f) => f.page_revision >= pickerState.page_revision && f.viewport_epoch === pickerState.viewport_epoch,
    ), 5000);
    const hover = await live.hoverElementAt(80, 65, pickerState.page_revision, pickerState.viewport_epoch);
    assert.equal(hover.page_changed, false, 'hoverElementAt must stay in sync after stopNavigation().');
    assert.ok(hover.hit !== null, 'hoverElementAt must detect #pick-target.');
    assert.deepEqual(unhandled, [], 'Aborting hanging navigation must never emit unhandledRejection.');
  });

test('Public web wheel scrolling keeps dense 13px text pixel-identical on every live frame',
  { skip: process.platform !== 'win32', timeout: 30000 }, async t => {
    const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--force-device-scale-factor=1.5'] });
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const text = '侧栏浏览器 · Fine details 0123456789 AaBbCc #abcdef ';
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;background:white;color:#181818;font:13px/20px Arial,sans-serif}
      header{position:fixed;inset:0 0 auto;height:60px;background:white;overflow:hidden}
      main{margin-left:32px}
      i{position:absolute;left:0;top:480px;width:20px;height:8px;background:red}
      </style><header>${text.repeat(8)}</header><main>${(text.repeat(2) + '<br>').repeat(100)}</main><i></i>`);
    const live = new BrowserLive(page, 'public-scroll', 'https://example.com', () => {}, 'public_web');
    t.after(async () => { await live.close(); await browser.close(); });
    const viewer = 'sidebar-viewer';
    const viewport = await live.configureViewport({ viewer_id: viewer, width: 640, height: 560, device_scale_factor: 1.5 });
    const frames: BrowserLiveFrame[] = [];
    t.after(await live.subscribe(frame => { frames.push(frame); }));
    const isStill = (f: BrowserLiveFrame) => f.viewport_epoch === viewport.viewport_epoch && f.quality === 'lossless';
    await until(() => frames.some(isStill));
    let cursor = frames.findIndex(isStill);
    const inspect = await page.evaluateHandle(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 960; canvas.height = 840;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let reference: Uint8ClampedArray | undefined;
      return async (src: string) => {
        const image = new Image(); image.src = src; await image.decode();
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, 900, 90).data;
        reference ??= pixels;
        const changed = pixels.some((v, i) => v !== reference![i]);
        // The red marker moves with the document in an otherwise white gutter.
        const gutter = ctx.getImageData(10, 90, 1, 750).data;
        const marker = gutter.findIndex((v, i) => i % 4 === 1 && v < 100);
        return { changed, y: (marker - 1) / 4 };
      };
    });
    const nextFrame = async () => {
      await until(() => cursor < frames.length);
      const f = frames[cursor++];
      const src = `data:${f.mime_type};base64,${f.data.toString('base64')}`;
      const { changed, y } = await inspect.evaluate((read, source) => read(source), src);
      assert.equal(changed, false, `Header pixels changed on frame ${f.sequence} (${f.mime_type})`);
      assert.deepEqual([f.quality, f.mime_type, f.width, f.height], ['lossless', 'image/png', 960, 840]);
      assert.ok(y >= 0, 'The scroll marker must remain visible.');
      return y;
    };
    let y = await nextFrame();
    const owner = await live.takeControl(viewer, true);
    for (let sequence = 1; sequence <= 8; sequence++) {
      await live.input({ owner_id: viewer, sequence, control_epoch: owner.control_epoch, viewport_epoch: owner.viewport_epoch,
        input: { type: 'wheel', x: 300, y: 250, delta_x: 0, delta_y: 40 } });
      // Check every frame, including duplicates, until the stream shows actual motion.
      const previous = y;
      do { y = await nextFrame(); } while (y === previous);
      assert.ok(y < previous, 'The streamed page must advance with each wheel input.');
    }
    assert.ok(await page.evaluate(() => scrollY > 0));
  });

test('Sidebar hover, drag and wheel retain HiDPI detail and CSS input coordinates',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const pool = new BrowserDaemonPool();
    t.after(async () => { await pool.close(); });
    const lease = await pool.acquireEphemeralPage({
      channel: 'msedge', viewport: { width: 800, height: 600 }, displayScale: 1.5,
      proxy: { server: 'http://127.0.0.1:9', username: 'u', password: 'p' },
    });
    t.after(async () => { await lease.release(); });
    const { page } = lease;
    await page.setContent(`<!doctype html><style>
      body{margin:0;height:3000px;font:13px Arial;user-select:none}
      button{position:fixed;bottom:0;right:0;width:64px;height:64px;background:blue;border:0}
      </style>标题栏整理 · Fine details 0123456789 <span></span>
      <button onclick="this.textContent='clicked'"></button>
      <script>onpointermove=e=>document.querySelector('span').textContent=e.clientX</script>`);
    const live = new BrowserLive(page, 'sidebar-hidpi', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); });
    assert.deepEqual(pngSize(await live.screenshot()), { width: 800, height: 600 }, 'Agent before first viewer');
    const frames: BrowserLiveFrame[] = [];
    t.after(await live.subscribe((frame) => { frames.push(frame); }));
    const viewer = 'sidebar-viewer';
    const viewport = await live.configureViewport({ viewer_id: viewer, width: 951, height: 821, device_scale_factor: 1.5 });
    await until(() => frames.some((f) => f.viewport_epoch === viewport.viewport_epoch && f.mime_type === 'image/png'));
    // Measure gestures, not the initial capture's temporary device metrics.
    await new Promise((resolve) => setTimeout(resolve, 160));
    const owner = await live.takeControl(viewer, true);
    let sequence = 0;
    const send = (input: BrowserOwnerInput['input']) => live.input({ owner_id: viewer, sequence: ++sequence,
      control_epoch: owner.control_epoch, viewport_epoch: owner.viewport_epoch, input });
    for (const gesture of ['hover', 'drag', 'wheel']) {
      if (gesture === 'drag') await send({ type: 'down', x: 120, y: 100, button: 'left' });
      const start = frames.length;
      for (let i = 0; i < 12; i++) {
        await send(gesture === 'wheel'
          ? { type: 'wheel', x: 120, y: 100, delta_x: 0, delta_y: 24 }
          : { type: 'move', x: 120 + i * 8, y: 100 });
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const moving = frames.slice(start).filter((f) => f.mime_type === 'image/jpeg');
      assert.ok(moving.length >= 2, `${gesture} must produce live frames`);
      for (const frame of moving) {
        assert.deepEqual([frame.width, frame.height], [1427, 1232], `${gesture} must not drop to CSS pixels`);
      }
      if (gesture === 'hover') {
        // A downsampled compositor frame can have the right dimensions but softer glyphs.
        const still = frames.find((f) => f.viewport_epoch === viewport.viewport_epoch && f.mime_type === 'image/png')!;
        const error = await page.evaluate(async (sources) => {
          const ctx = document.createElement('canvas').getContext('2d')!;
          const pixels = [];
          for (const source of sources) {
            const image = new Image();
            image.src = source;
            await image.decode();
            ctx.drawImage(image, 0, 0);
            pixels.push(ctx.getImageData(0, 0, 240, 24).data);
          }
          // Compare glyph edges in luminance: JPEG subsamples the colored fringes
          // of Windows subpixel text even when each stroke is correctly aligned.
          const luma = (data: Uint8ClampedArray, i: number) =>
            0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const [reference, live] = pixels;
          let sum = 0;
          for (let i = 0; i < reference.length; i += 4) sum += (luma(reference, i) - luma(live, i)) ** 2;
          return Math.sqrt(sum / (reference.length / 4));
        }, [still, moving.at(-1)!].map((f) => `data:${f.mime_type};base64,${f.data.toString('base64')}`));
        t.diagnostic(`13px text hover luma RMSE: ${error.toFixed(2)}`);
        assert.ok(error < 10, `Hover text must remain close to the native PNG, got RMSE ${error}`);
      }
      if (gesture === 'drag') await send({ type: 'up', x: 208, y: 100, button: 'left' });
    }
    const jpeg = frames.filter((f) => f.mime_type === 'image/jpeg').at(-1)!;
    const sample = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + base64;
      await image.decode();
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(image, -Math.round(900 * 1.5), -Math.round(790 * 1.5));
      return { width: image.width, height: image.height, pixel: [...ctx.getImageData(0, 0, 1, 1).data] };
    }, jpeg.data.toString('base64'));
    assert.deepEqual([sample.width, sample.height], [1427, 1232]);
    assert.ok(sample.pixel[0] < 30 && sample.pixel[2] > 220, 'The bottom-right button must not be cropped.');
    assert.ok(await page.evaluate(() => scrollY > 0));
    for (const type of ['down', 'up'] as const) await send({ type, x: 900, y: 790, button: 'left' });
    assert.equal(await page.locator('button').innerText(), 'clicked');
    await until(() => frames.at(-1)?.mime_type === 'image/png');
    assert.deepEqual(pngSize(frames.at(-1)!.data), { width: 1427, height: 1232 });
  });

test('BrowserDaemonPool headless launch renders a visible vertical scrollbar on tall pages',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const pool = new BrowserDaemonPool();
    t.after(async () => { await pool.close(); });
    const lease = await pool.acquireEphemeralPage({
      channel: 'msedge',
      viewport: { width: 800, height: 600 },
      proxy: { server: 'http://127.0.0.1:9', username: 'u', password: 'p' },
    });
    t.after(async () => { await lease.release(); });
    await lease.page.setContent('<!doctype html><style>body{margin:0;height:3000px;background:#fff}</style><div>Tall</div>');
    const scrollbarWidth = await lease.page.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
    t.diagnostic(JSON.stringify({ scrollbar_width: scrollbarWidth }));
    assert.ok(scrollbarWidth > 0, `Expected visible native scrollbar width > 0, got ${scrollbarWidth}.`);
  });

test('startPicker and hoverElementAt stay synchronized right after wheel scrolling and stopNavigation',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({
      channel: 'msedge',
      headless: true,
      ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Picker Scroll Sync</title>
      <style>
        body{margin:0;height:3000px;background:repeating-linear-gradient(180deg,#fff 0 80px,#e2e8f0 80px 160px)}
        #sticky-btn{position:fixed;left:40px;top:40px;width:200px;height:60px;font-size:18px}
      </style>
      <button id="sticky-btn">Pick Me</button>`);
    const live = new BrowserLive(page, 'picker-sync-browser', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: BrowserLiveFrame[] = [];
    const stop = await live.subscribe((frame) => { frames.push(frame); });
    t.after(stop);
    await until(() => frames.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 160));

    let owner = await live.takeControl('picker-viewer', true);
    for (let i = 1; i <= 6; i++) {
      owner = await live.input({
        owner_id: 'picker-viewer',
        control_epoch: owner.control_epoch,
        viewport_epoch: owner.viewport_epoch,
        sequence: i,
        input: { type: 'wheel', x: 400, y: 300, delta_x: 0, delta_y: 160 },
      });
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    const scrollY = await page.evaluate(() => window.scrollY);
    assert.ok(scrollY > 0, `Direct CDP mouseWheel must scroll page (scrollY=${scrollY}).`);

    const pickerAfterScroll = await live.startPicker();
    await until(() => frames.some(
      (f) => f.page_revision >= pickerAfterScroll.page_revision && f.viewport_epoch === pickerAfterScroll.viewport_epoch,
    ), 5000);
    const hoverAfterScroll = await live.hoverElementAt(
      100,
      70,
      pickerAfterScroll.page_revision,
      pickerAfterScroll.viewport_epoch,
    );
    assert.equal(hoverAfterScroll.page_changed, false, 'hoverElementAt after wheel scroll must not report page_changed.');
    assert.ok(hoverAfterScroll.hit !== null, 'hoverElementAt after wheel scroll must hit #sticky-btn.');
    assert.equal(hoverAfterScroll.hit!.tag, 'button');

    await live.stopNavigation();
    const pickerAfterStop = await live.startPicker();
    await until(() => frames.some(
      (f) => f.page_revision >= pickerAfterStop.page_revision && f.viewport_epoch === pickerAfterStop.viewport_epoch,
    ), 5000);
    const hoverAfterStop = await live.hoverElementAt(
      100,
      70,
      pickerAfterStop.page_revision,
      pickerAfterStop.viewport_epoch,
    );
    assert.equal(hoverAfterStop.page_changed, false, 'hoverElementAt after stopNavigation must not report page_changed.');
    assert.ok(hoverAfterStop.hit !== null, 'hoverElementAt after stopNavigation must hit #sticky-btn.');
    assert.equal(hoverAfterStop.hit!.tag, 'button');
  });

test('Scrolled page sharp PNG frames and CSS screenshots stay aligned with screencast frames without bouncing to y=0',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({
      channel: 'msedge',
      headless: true,
      ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Scrolled alignment</title>
      <style>
        html, body { margin: 0; padding: 0; height: 2400px; }
        body { background: linear-gradient(to bottom, #dc2626 0 360px, #16a34a 360px 1080px, #2563eb 1080px 2400px); }
        #blink { position: fixed; right: 24px; bottom: 24px; width: 24px; height: 24px; background: #111; }
      </style>
      <div id="blink"></div>`);
    const live = new BrowserLive(page, 'scrolled-align-browser', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: BrowserLiveFrame[] = [];
    const stop = await live.subscribe((frame) => { frames.push(frame); });
    t.after(stop);
    await until(() => frames.length > 0);

    const sampleTopAndBottom = async (data: Buffer, mime: 'image/png' | 'image/jpeg') => {
      const b64 = data.toString('base64');
      return page.evaluate(async ([encoded, type]) => {
        const img = new Image();
        img.src = `data:${type};base64,${encoded}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const top = Array.from(ctx.getImageData(20, 20, 1, 1).data);
        const bottom = Array.from(ctx.getImageData(20, img.height - 20, 1, 1).data);
        return { width: img.width, height: img.height, top, bottom };
      }, [b64, mime] as const);
    };

    const assertGreenTopBlueBottom = (
      sample: { top: number[]; bottom: number[] },
      label: string,
    ) => {
      // Green band (#16a34a -> ~22,163,74), never white (#ffffff) or top red band (#dc2626).
      assert.ok(
        sample.top[1] > 120 && sample.top[0] < 80 && sample.top[2] < 120,
        `${label} top pixel must be green band (scrolled viewport), got rgb(${sample.top.slice(0, 3).join(',')})`,
      );
      // Blue band (#2563eb -> ~37,99,235) near viewport bottom when scrolled to y=560 (560..1160).
      assert.ok(
        sample.bottom[2] > 170 && sample.bottom[0] < 90,
        `${label} bottom pixel must be blue band, got rgb(${sample.bottom.slice(0, 3).join(',')})`,
      );
    };

    for (const dpr of [1, 1.5]) {
      const vp = await live.configureViewport({
        viewer_id: 'scroll-viewer',
        width: 800,
        height: 600,
        device_scale_factor: dpr,
      });
      await until(() => frames.some((f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/png'));
      // Allow the post-sharp-capture echo suppression window (120ms) to clear before scrolling.
      await new Promise((resolve) => setTimeout(resolve, 160));
      await page.evaluate(() => window.scrollTo(0, 560));
      const beforeScrollIndex = frames.length;
      // Trigger a compositor update (like a blinking cursor) after scrolling.
      await page.evaluate(() => {
        const el = document.getElementById('blink')!;
        el.style.background = el.style.background === 'yellow' ? '#111' : 'yellow';
      });
      await until(
        () => frames.slice(beforeScrollIndex).some((f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/jpeg'),
        5000,
      );
      const directJpeg = frames.slice(beforeScrollIndex).find(
        (f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/jpeg',
      )!;
      // Wait for the idle sharp lossless PNG frame to follow (~460ms).
      const afterJpegIndex = frames.length;
      await until(
        () => frames.slice(afterJpegIndex).some((f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/png'),
        5000,
      );
      const sharpPng = frames.slice(afterJpegIndex).find(
        (f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/png',
      )!;

      const jpegSample = await sampleTopAndBottom(directJpeg.data, 'image/jpeg');
      const pngSample = await sampleTopAndBottom(sharpPng.data, 'image/png');
      assertGreenTopBlueBottom(jpegSample, `DPR=${dpr} direct JPEG`);
      assertGreenTopBlueBottom(pngSample, `DPR=${dpr} idle sharp PNG`);
      assert.equal(pngSample.width, Math.round(800 * dpr));
      assert.equal(pngSample.height, Math.round(600 * dpr));

      // Agent CSS-sized screenshot must also capture the scrolled viewport (not y=0).
      const agentShot = await live.screenshot();
      const agentSample = await sampleTopAndBottom(agentShot, 'image/png');
      assertGreenTopBlueBottom(agentSample, `DPR=${dpr} agent CSS screenshot`);
      assert.equal(agentSample.width, 800);
      assert.equal(agentSample.height, 600);
    }
  });

test('Deep-scrolled page with modal dialog never blanks to white, settles without PNG/JPEG echo flicker, and delivers immediate post-sharp paints',
  { skip: process.platform !== 'win32', timeout: 30000 }, async (t) => {
    const browser = await chromium.launch({
      channel: 'msedge',
      headless: true,
      ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Deep scroll modal</title>
      <style>
        html, body { margin: 0; padding: 0; background: #1e293b; }
        #tall { height: 4200px; background: linear-gradient(to bottom, #334155 0 1200px, #0f766e 1200px 4200px); }
        dialog { width: 420px; padding: 24px; background: #fef08a; border: 4px solid #dc2626; }
        #banner { position: fixed; left: 24px; top: 24px; width: 320px; height: 120px; background: #0f766e; }
      </style>
      <div id="tall"></div>
      <div id="banner"></div>
      <dialog id="dlg"><p>Confirm delete</p></dialog>`);
    const live = new BrowserLive(page, 'deep-scroll-modal', 'http://127.0.0.1:19001', () => {});
    t.after(async () => { await live.close(); await browser.close(); });
    const frames: BrowserLiveFrame[] = [];
    const stop = await live.subscribe((frame) => { frames.push(frame); });
    t.after(stop);
    await until(() => frames.length > 0);

    const sampleCenterAndEdge = async (data: Buffer, mime: 'image/png' | 'image/jpeg') => {
      const b64 = data.toString('base64');
      return page.evaluate(async ([encoded, type]) => {
        const img = new Image();
        img.src = `data:${type};base64,${encoded}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const edge = Array.from(ctx.getImageData(40, 40, 1, 1).data);
        const center = Array.from(ctx.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data);
        return { width: img.width, height: img.height, edge, center };
      }, [b64, mime] as const);
    };

    const vp = await live.configureViewport({
      viewer_id: 'deep-viewer',
      width: 1440,
      height: 900,
      device_scale_factor: 1,
    });
    await until(() => frames.some((f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/png'));

    // Scroll well beyond 2x viewport height (where old y=0 clip returned 100% pure white 5851-byte PNGs)
    // and open a modal dialog right away (even inside the echo window!).
    const beforeModal = frames.length;
    await page.evaluate(() => {
      window.scrollTo(0, 2400);
      document.body.style.overflow = 'hidden';
      (document.getElementById('dlg') as HTMLDialogElement).showModal();
    });

    await until(
      () => frames.slice(beforeModal).some((f) => f.viewport_epoch === vp.viewport_epoch && f.mime_type === 'image/png'),
      5000,
    );
    const settledIndex = frames.length;
    const latestPng = [...frames.slice(beforeModal)].reverse().find((f) => f.mime_type === 'image/png')!;
    const modalSample = await sampleCenterAndEdge(latestPng.data, 'image/png');
    assert.ok(
      !(modalSample.edge[0] > 245 && modalSample.edge[1] > 245 && modalSample.edge[2] > 245),
      `Deep-scrolled modal PNG must never be pure white, got edge rgb(${modalSample.edge.slice(0, 3).join(',')})`,
    );
    assert.ok(
      modalSample.center[0] > 200 && modalSample.center[1] > 200 && modalSample.center[2] < 180,
      `Modal center must render yellow dialog (#fef08a), got rgb(${modalSample.center.slice(0, 3).join(',')})`,
    );

    // Confirm no endless PNG<->JPEG echo flicker loop while idle.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const idleFrames = frames.slice(settledIndex);
    assert.ok(
      idleFrames.length <= 2,
      `Idle page must not ping-pong between JPEG and PNG (got ${idleFrames.length} frames in 1.1s: ${idleFrames.map((f) => f.mime_type).join(',')})`,
    );

    // Trigger an immediate visual change inside the echo window right after requestSyncFrame().
    const beforeSync = frames.length;
    live.requestSyncFrame();
    await until(() => frames.slice(beforeSync).some((f) => f.mime_type === 'image/png'), 5000);
    const beforeBannerChange = frames.length;
    await page.evaluate(() => {
      const b = document.getElementById('banner')!;
      b.style.width = '100vw';
      b.style.height = '100vh';
      b.style.left = '0';
      b.style.top = '0';
      b.style.background = '#7c3aed';
    });
    await until(() => frames.length > beforeBannerChange, 5000);
    const afterBanner = frames.at(-1)!;
    const bannerSample = await sampleCenterAndEdge(afterBanner.data, afterBanner.mime_type);
    assert.ok(
      bannerSample.edge[2] > 160 && bannerSample.edge[0] > 80 && bannerSample.edge[1] < 110,
      `Immediate post-sharp visual change must not be dropped by echo suppression, got rgb(${bannerSample.edge.slice(0, 3).join(',')})`,
    );
  });
