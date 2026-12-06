import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

async function fixture(t: TestContext, controlled = true) {
  const browser = await testBrowser(t); if (!browser) return null;
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {SoloAgentStrip} from ${JSON.stringify(src + '/ui-solo-agent-strip.tsx')};
    import ${JSON.stringify(src + '/styles.css')};
    const root=createRoot(document.getElementById('root'));
    window.scene=(state,phase)=>root.render(<SoloAgentStrip profileId="fixture" provider="claude" name="Claude Code"
      state={state} activityPhase={phase} activityLabel={phase==='thinking'?'思考中':'准备中'} activityTone="active"/>);
    window.scene('starting','starting_cli');
  `, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, outdir: 'memory',
    format: 'esm', jsx: 'automatic', platform: 'browser', plugins: [{ name: 'local-media', setup(build) {
      if (process.env.CROSSNODE_AVATAR_BASELINE) build.onLoad({ filter: /[\\/]ui-avatar\.tsx$/ }, async args => ({
        contents: await readFile(process.env.CROSSNODE_AVATAR_BASELINE!, 'utf8'), loader: 'tsx', resolveDir: path.dirname(args.path),
      }));
      build.onLoad({ filter: /\.(mp4|png|jpg|webp|svg)$/ }, args => ({
        contents: `export default ${JSON.stringify('/media/' + path.relative(path.resolve('packages/workbench/src/assets'), args.path).replaceAll('\\', '/'))}`,
        loader: 'js',
      }));
    } }] });
  const errors: string[] = [];
  const mediaRequests: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/app.js' || url.pathname === '/app.css') {
      const extension = path.extname(url.pathname);
      res.setHeader('Content-Type', extension === '.js' ? 'text/javascript' : 'text/css');
      res.end(bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents);
    } else if (url.pathname.startsWith('/media/')) {
      mediaRequests.push(url.pathname);
      if (controlled && url.pathname.endsWith('.mp4')) return; // Readiness is driven explicitly below.
      try {
        const bytes = await readFile(path.join(src, 'assets', decodeURIComponent(url.pathname.slice(7))));
        res.setHeader('Content-Type', url.pathname.endsWith('.mp4') ? 'video/mp4' : url.pathname.endsWith('.webp') ? 'image/webp' : url.pathname.endsWith('.png') ? 'image/png' : 'image/jpeg');
        res.end(bytes);
      } catch { res.writeHead(404); res.end(); }
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  if (controlled) await page.addInitScript(() => {
    const control = { mode: 'resolve', plays: 0, pending: [] as Array<{ node: HTMLMediaElement; resolve: () => void; reject: () => void }> };
    Object.assign(window, { mediaControl: control });
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get: () => 0 });
    HTMLMediaElement.prototype.pause = function () {};
    HTMLMediaElement.prototype.play = function () {
      control.plays++;
      if (control.mode === 'reject') return Promise.reject(new DOMException('Blocked fixture playback', 'NotAllowedError'));
      if (control.mode === 'defer') return new Promise<void>((resolve, reject) => control.pending.push({ node: this, resolve, reject: () => reject(new Error('old node')) }));
      return Promise.resolve();
    };
  });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('video[src]').first().waitFor({ state: 'attached' });
  return { page, errors, mediaRequests, close: async () => {
    await browser.close(); await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
  } };
}

test('working state shows its poster immediately, survives rejection and recovers on visibility', { timeout: 30000 }, async t => {
  const f = await fixture(t); if (!f) return; t.after(f.close);
  await f.page.evaluate(() => (window as any).scene('working', 'thinking'));
  await f.page.locator('.ts-state').filter({ hasText: '思考中' }).waitFor();
  assert.equal(await f.page.locator('video[data-clip="idle"]:not(.character-video-hidden)').count(), 0, 'thinking must not display the previous idle pose while loading');
  const poster = f.page.locator('.character-video-state-poster[data-clip="working"]');
  await poster.waitFor();
  await f.page.waitForFunction(() => (document.querySelector('.character-video-state-poster') as HTMLImageElement)?.naturalWidth > 0);
  if (process.env.CROSSNODE_AVATAR_SCREENSHOTS) await f.page.locator('.solo-agent-strip').screenshot({ path: path.join(process.env.CROSSNODE_AVATAR_SCREENSHOTS, 'working-poster.png') });
  assert.equal(await f.page.locator('video[data-clip="idle"]:not(.character-video-hidden)').count(), 0);
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'reject'; document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('canplay')); });
  await poster.waitFor();
  const plays = await f.page.evaluate(() => (window as any).mediaControl.plays);
  await f.page.waitForTimeout(550);
  assert.equal(await f.page.evaluate(() => (window as any).mediaControl.plays), plays, 'no retry loop after playback rejection');
  await f.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'resolve'; Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
  await f.page.locator('video[data-clip="working"][src]').waitFor({ state: 'attached' });
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('canplay')));
  await poster.waitFor({ state: 'detached' });
  assert.equal(await f.page.locator('video[data-clip="working"]:not(.character-video-hidden)').count(), 1);
  assert.deepEqual(f.errors, []);
});

test('late playback promises cannot overwrite a newer state or a hidden avatar', { timeout: 30000 }, async t => {
  const f = await fixture(t); if (!f) return; t.after(f.close);
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'defer'; (window as any).scene('working', 'thinking'); });
  await f.page.locator('.character-video-state-poster').waitFor();
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('canplay')));
  await f.page.evaluate(() => (window as any).scene('starting', 'starting_cli'));
  await f.page.locator('.ts-seat[data-state="starting"]').waitFor();
  await f.page.evaluate(() => { for (const pending of (window as any).mediaControl.pending.splice(0)) pending.resolve(); });
  await f.page.waitForTimeout(550);
  assert.equal(await f.page.locator('video[data-clip="working"]:not(.character-video-hidden)').count(), 0);
  await f.page.evaluate(() => (window as any).scene('working', 'thinking'));
  await f.page.locator('.character-video-state-poster').waitFor();
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('canplay')));
  await f.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await f.page.evaluate(() => { for (const pending of (window as any).mediaControl.pending.splice(0)) pending.resolve(); });
  await f.page.waitForTimeout(550);
  assert.equal(await f.page.locator('video[data-clip="working"]:not(.character-video-hidden)').count(), 0);
  assert.equal(await f.page.locator('.character-video-state-poster[data-clip="working"]').count(), 1);
  assert.deepEqual(f.errors, []);
});

test('variant replacement ignores old-node rejection; media errors retain current pose', { timeout: 30000 }, async t => {
  const f = await fixture(t); if (!f) return; t.after(f.close);
  await f.page.emulateMedia({ reducedMotion: 'reduce' });
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'defer'; (window as any).scene('working', 'thinking'); });
  await f.page.locator('video[data-clip="working"][data-preframed="true"]').waitFor({ state: 'attached' });
  await f.page.evaluate(() => { const video = document.querySelector('video[data-clip="working"]')!; video.dispatchEvent(new Event('canplay')); video.dispatchEvent(new Event('error')); });
  await f.page.locator('video[data-clip="working"][data-preframed="false"]').waitFor({ state: 'attached' });
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'resolve'; document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('canplay')); for (const pending of (window as any).mediaControl.pending.splice(0)) pending.reject(); });
  await f.page.locator('.character-video-state-poster').waitFor({ state: 'detached' });
  assert.equal(await f.page.locator('video[data-clip="working"]:not(.character-video-hidden)').count(), 1);
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('error')));
  await f.page.locator('.character-video-state-poster[data-clip="working"]').waitFor();
  assert.equal(await f.page.locator('video:not(.character-video-hidden)').count(), 0);
  assert.deepEqual(f.errors, []);
});

test('real Claude portrait media plays after idle-to-thinking transition', { timeout: 30000 }, async t => {
  const f = await fixture(t, false); if (!f) return; t.after(f.close);
  await f.page.waitForFunction(() => { const video = document.querySelector('video:not(.character-video-hidden)') as HTMLVideoElement; return video?.currentTime > 0 && !video.paused; });
  await f.page.evaluate(() => (window as any).scene('working', 'thinking'));
  await f.page.waitForFunction(() => { const video = document.querySelector('video[data-clip="working"]:not(.character-video-hidden)') as HTMLVideoElement; return video?.currentTime > 0 && !video.paused && video.readyState >= 3; });
  // The state poster lingers beneath the incoming video until the pose fade settles.
  await f.page.locator('.character-video-state-poster').waitFor({ state: 'detached' });
  const playbackTime = await f.page.locator('video[data-clip="working"]:not(.character-video-hidden)').evaluate(video => (video as HTMLVideoElement).currentTime);
  await f.page.waitForFunction(previous => (document.querySelector('video[data-clip="working"]:not(.character-video-hidden)') as HTMLVideoElement).currentTime > previous + 0.1, playbackTime);
  assert.equal(await f.page.locator('.character-video-state-poster').count(), 0);
  if (process.env.CROSSNODE_AVATAR_SCREENSHOTS) await f.page.locator('.solo-agent-strip').screenshot({ path: path.join(process.env.CROSSNODE_AVATAR_SCREENSHOTS, 'working-video.png') });
  assert.ok(f.mediaRequests.some(request => /claude\/session\/working-\d+\.mp4$/.test(request)));
  assert.deepEqual(f.errors, []);
});

test('a media error invalidates pending play and transition timers without blocking later recovery', { timeout: 30000 }, async t => {
  const f = await fixture(t); if (!f) return; t.after(f.close);
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'defer'; (window as any).scene('working', 'thinking'); });
  await f.page.locator('video[data-clip="working"][data-preframed="true"]').waitFor({ state: 'attached' });
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('error')));
  await f.page.locator('video[data-clip="working"][data-preframed="false"]').waitFor({ state: 'attached' });
  await f.page.evaluate(() => { const video = document.querySelector('video[data-clip="working"]')!; video.dispatchEvent(new Event('canplay')); video.dispatchEvent(new Event('error')); });
  await f.page.evaluate(() => { for (const pending of (window as any).mediaControl.pending.splice(0)) pending.resolve(); });
  await f.page.waitForTimeout(550);
  assert.equal(await f.page.locator('.character-video-state-poster[data-clip="working"]').count(), 1);
  assert.equal(await f.page.locator('video:not(.character-video-hidden)').count(), 0);
  await f.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await f.page.evaluate(() => { (window as any).mediaControl.mode = 'resolve'; Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
  await f.page.locator('video[data-clip="working"][src]').waitFor({ state: 'attached' });
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('canplay')));
  await f.page.locator('.character-video-entering').waitFor({ state: 'attached' });
  await f.page.evaluate(() => document.querySelector('video[data-clip="working"]')!.dispatchEvent(new Event('error')));
  await f.page.waitForTimeout(550);
  assert.equal(await f.page.locator('.character-video-state-poster[data-clip="working"]').count(), 1);
  assert.equal(await f.page.locator('video:not(.character-video-hidden)').count(), 0);
  assert.deepEqual(f.errors, []);
});
