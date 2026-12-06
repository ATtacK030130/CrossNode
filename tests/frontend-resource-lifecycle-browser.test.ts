import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright-core';

async function testBrowser(t: TestContext) {
  // Use the same installed channels as the application's browser tests; the
  // final default also honors Playwright's PLAYWRIGHT_BROWSERS_PATH setting.
  const channels = process.platform === 'win32' ? ['msedge', 'chrome', undefined] : ['chrome', 'msedge', undefined];
  for (const channel of channels) {
    try {
      const browser = await chromium.launch({ channel, headless: true });
      t.after(() => browser.close());
      return browser;
    } catch (error) {
      // Missing installations can skip this optional browser test. A browser
      // that is installed but crashes or cannot start must still fail it.
      if (!/Executable doesn't exist|is not found at/.test(String(error))) throw error;
    }
  }
  t.skip('No installed Edge, Chrome or Playwright Chromium is available.');
  return null;
}

async function fixture(mode: 'events' | 'clock' | 'avatars', browser: Browser) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { contents: `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{useEventStream,useNow}from ${JSON.stringify(src + '/lib-hooks.ts')};
    import{DailyAvatar}from ${JSON.stringify(src + '/ui-daily-avatar.tsx')};
    import{ImportedCharacter}from ${JSON.stringify(src + '/ui-imported-character.tsx')};
    const metrics=window.metrics;let release;const pending=[];
    window.emit=(events)=>{pending.push(...events);release?.();};
    async function* open(after,signal,onOpen,options){
      metrics.opens.push(after);onOpen({epoch:'resource-test',last_sequence:after});
      signal.addEventListener('abort',()=>release?.(),{once:true});
      while(!signal.aborted){
        if(!pending.length)await new Promise(resolve=>release=resolve);
        while(pending.length&&!signal.aborted){const event=pending.shift();
          if(event.reset){options.onReset?.({epoch:'reset',reason:'test'});continue;}
          yield event;
        }
      }
    }
    function Events(){const stream=useEventStream('resource-lifecycle-test',open,e=>metrics.received.push(e.sequence));
      metrics.eventRenders++;return <output data-testid="events">{stream.status}</output>}
    function Clock(){const now=useNow(1000);metrics.clockRenders++;return <output data-testid="clock">{now}</output>}
    const clip={media_ids:['work'],loop:true,fit:'contain',position_x:50,position_y:50,start_ms:0,end_ms:null,speed:1};
    const pack={id:'own',name:'Own',revision:1,base:'standalone',builtin_provider:null,poster_media_id:'work',slots:{working:clip}};
    const trimmed={...pack,id:'trimmed',slots:{working:{...clip,end_ms:2000}}};
    const media=[{id:'work',mime_type:'video/mp4',url:'/video.mp4',poster_url:'/poster.svg',compact_url:'/video.mp4',animated:true}];
    const portrait={character:'codex',full:{src:'/video.mp4',poster:'/poster.svg',width:40},compact:[]};
    function Avatars(){return <>{Array.from({length:10},(_,i)=><DailyAvatar key={i} pack={portrait} size={40} label={'Daily '+i}/>)}
      {Array.from({length:10},(_,i)=><ImportedCharacter key={i} pack={pack} media={media} state="working" size={40} label={'Imported '+i}/>)}
      <ImportedCharacter pack={trimmed} media={media} state="working" size={40} label="Trimmed"/></>}
    const root=createRoot(document.getElementById('root'));window.unmount=()=>root.unmount();
    root.render(${mode === 'events' ? '<Events/>' : mode === 'clock' ? '<Clock/>' : '<Avatars/>'});`,
    resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic' });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const video = await readFile(path.join(src, 'assets/codex/small/portrait-40.mp4'));
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/video.mp4') { res.setHeader('Content-Type', 'video/mp4'); res.end(video); }
    else if (req.url === '/poster.svg') { res.setHeader('Content-Type', 'image/svg+xml'); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="gold"/></svg>'); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.clock.install();
  await page.addInitScript(() => {
    const w = window as any;
    w.metrics = { received: [], opens: [], writes: [], eventRenders: 0, clockRenders: 0, loads: 0, frames: [] };
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith('crossnode.cursor.')) w.metrics.writes.push(value);
      originalSetItem.call(this, key, value);
    };
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    w.setHidden = (next: boolean) => { hidden = next; document.dispatchEvent(new Event('visibilitychange')); };
    const observers = new Set<any>();
    w.IntersectionObserver = class {
      callback: any; target: any;
      constructor(callback: any) { this.callback = callback; observers.add(this); }
      observe(target: any) { this.target = target; }
      disconnect() { observers.delete(this); }
    };
    w.intersect = (visible: boolean) => observers.forEach(observer => observer.callback([{ isIntersecting: visible, target: observer.target }]));
    w.observers = observers;
    const positions = new WeakMap<HTMLMediaElement, number>();
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { get() { return positions.get(this) ?? 0; }, set(value) { positions.set(this, value); } });
    Object.defineProperty(HTMLMediaElement.prototype, 'duration', { get: () => 5 });
    HTMLMediaElement.prototype.play = async function() {};
    const originalLoad = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load = function() { w.metrics.loads++; originalLoad.call(this); };
    HTMLVideoElement.prototype.requestVideoFrameCallback = function() { w.metrics.frames.push(this.parentElement?.parentElement?.getAttribute('data-pack-id')); return w.metrics.frames.length; };
    HTMLVideoElement.prototype.cancelVideoFrameCallback = function() {};
    w.mediaReady = () => document.querySelectorAll('video[src]').forEach(element => {
      element.dispatchEvent(new Event('loadedmetadata')); element.dispatchEvent(new Event('canplay'));
    });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  return { page, errors, close: async () => {
    await browser.close();
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
  } };
}

test('event bursts preserve every delivery but checkpoint storage and activity only once per burst', { timeout: 30000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const f = await fixture('events', browser); t.after(f.close);
  await f.page.getByTestId('events').filter({ hasText: 'live' }).waitFor();
  // Separate batches allow the actual bounded transport queue to drain.
  for (let batch = 0; batch < 20; batch++) {
    await f.page.evaluate(start => (window as any).emit(Array.from({ length: 50 }, (_, i) => ({ sequence: start + i + 1 }))), batch * 50);
    await f.page.waitForFunction(n => (window as any).metrics.received.length === n, (batch + 1) * 50);
  }
  await f.page.clock.runFor(300);
  const stats = await f.page.evaluate(() => ({ ...(window as any).metrics, cursor: localStorage.getItem('crossnode.cursor.resource-lifecycle-test') }));
  assert.equal(stats.received.length, 1000);
  assert.equal(new Set(stats.received).size, 1000);
  assert.equal(stats.cursor, '1000');
  assert.ok(stats.writes.length <= 5, `Expected coalesced storage writes, got ${stats.writes.length}`);
  assert.ok(stats.eventRenders < 15, `Expected a bounded activity render count, got ${stats.eventRenders}`);
  t.diagnostic(`1,000 events: ${stats.writes.length} cursor writes, ${stats.eventRenders} hook renders`);
  // A reset invalidates a pending checkpoint from the previous source epoch.
  await f.page.evaluate(() => (window as any).emit([{ sequence: 1001 }, { reset: true }]));
  await f.page.waitForFunction(() => (window as any).metrics.received.length === 1001);
  await f.page.waitForFunction(() => localStorage.getItem('crossnode.cursor.resource-lifecycle-test') === '0');
  await f.page.clock.runFor(300);
  assert.equal(await f.page.evaluate(() => localStorage.getItem('crossnode.cursor.resource-lifecycle-test')), '0');
  // Closing the view before the next checkpoint persists its final delivery.
  await f.page.evaluate(() => (window as any).emit([{ sequence: 1 }]));
  await f.page.waitForFunction(() => (window as any).metrics.received.length === 1002);
  await f.page.evaluate(() => (window as any).unmount());
  assert.equal(await f.page.evaluate(() => localStorage.getItem('crossnode.cursor.resource-lifecycle-test')), '1');
  assert.deepEqual(f.errors, []);
});

test('relative-time labels stop waking while the window is hidden and catch up when shown', { timeout: 30000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const f = await fixture('clock', browser); t.after(f.close);
  await f.page.getByTestId('clock').waitFor();
  await f.page.clock.runFor(1100);
  await f.page.evaluate(() => (window as any).setHidden(true));
  const before = await f.page.evaluate(() => (window as any).metrics.clockRenders);
  const prior = await f.page.getByTestId('clock').textContent();
  await f.page.clock.runFor(60000);
  assert.equal(await f.page.evaluate(() => (window as any).metrics.clockRenders), before);
  await f.page.evaluate(() => (window as any).setHidden(false));
  await f.page.waitForFunction(previous => document.querySelector('output')?.textContent !== previous, prior);
  assert.deepEqual(f.errors, []);
});

test('offscreen portraits release retained sources, resume their position and dispose on unmount', { timeout: 30000 }, async t => {
  const browser = await testBrowser(t); if (!browser) return;
  const f = await fixture('avatars', browser); t.after(f.close);
  await f.page.waitForFunction(() => (window as any).observers.size === 21);
  assert.equal(await f.page.locator('video[src]').count(), 0);
  await f.page.evaluate(() => (window as any).intersect(true));
  await f.page.waitForFunction(() => document.querySelectorAll('video[src]').length === 21);
  await f.page.waitForFunction(() => [...document.querySelectorAll('video')].every(element => element.readyState >= 2));
  await f.page.evaluate(() => {
    (window as any).mediaReady();
    document.querySelectorAll('video').forEach(element => { element.currentTime = 0.5; });
  });
  const framePacks = await f.page.evaluate(() => (window as any).metrics.frames);
  assert.ok(framePacks.length > 0);
  assert.ok(framePacks.every((pack: string) => pack === 'trimmed'), 'Only explicitly trimmed clips need per-frame callbacks');
  await f.page.evaluate(() => (window as any).intersect(false));
  await f.page.clock.runFor(1000);
  assert.equal(await f.page.locator('video[src]').count(), 21, 'Brief scrolling should keep sources warm');
  await f.page.clock.runFor(15000);
  assert.equal(await f.page.locator('video[src]').count(), 0);
  assert.equal(await f.page.evaluate(() => (window as any).metrics.loads), 21);
  await f.page.evaluate(() => (window as any).intersect(true));
  await f.page.waitForFunction(() => document.querySelectorAll('video[src]').length === 21);
  await f.page.evaluate(() => (window as any).mediaReady());
  assert.deepEqual(await f.page.locator('video').evaluateAll(elements => elements.map(element => (element as HTMLVideoElement).currentTime)), Array(21).fill(0.5));
  await f.page.evaluate(() => (window as any).setHidden(true));
  await f.page.clock.runFor(15100);
  assert.equal(await f.page.locator('video[src]').count(), 0, 'A hidden application also releases video resources');
  await f.page.evaluate(() => (window as any).setHidden(false));
  await f.page.waitForFunction(() => document.querySelectorAll('video[src]').length === 21);
  await f.page.evaluate(() => { (window as any).retired = [...document.querySelectorAll('video')]; (window as any).unmount(); });
  assert.equal(await f.page.evaluate(() => (window as any).retired.filter((element: HTMLVideoElement) => element.hasAttribute('src')).length), 0);
  assert.equal(await f.page.evaluate(() => (window as any).observers.size), 0);
  assert.equal(await f.page.evaluate(() => (window as any).metrics.loads), 63);
  assert.deepEqual(f.errors, []);
  t.diagnostic('21 activated portraits: 21 warm sources during brief scrolling, 0 after 15 seconds, all positions restored');
});
