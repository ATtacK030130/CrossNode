import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

const RESET_RED = 'rgb(228,50,45)'; // lottie floors the art's #E5322D
const HIS_INK = 'rgb(22,22,27)'; // Likewise #16161C.

// Reads every vertex painted right now in viewport coordinates, because the bounding box of a rotated
// path is far larger than the path. All the art is straight segments. Optionally only one fill.
const painted = (page: Page, fill?: string) => page.evaluate((color) => {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const item of document.querySelectorAll<SVGPathElement>('.composer-mascot path')) {
    if (item.getAttribute('fill-opacity') === '0' || (color && item.getAttribute('fill') !== color)) continue;
    const m = item.getScreenCTM()!, numbers = (item.getAttribute('d') ?? '').match(/-?[\d.]+/g) ?? [];
    for (let at = 0; at + 1 < numbers.length; at += 2) {
      const u = Number(numbers[at]), v = Number(numbers[at + 1]);
      const x = m.a * u + m.c * v + m.e, y = m.b * u + m.d * v + m.f;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
  }
  return box;
}, fill);
const watch = async (page: Page, ms: number) => {
  let top = Infinity, left = Infinity, reset = false, gap = Infinity;
  const seen = new Set<string>();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const box = await painted(page);
    top = Math.min(top, box.top);
    left = Math.min(left, box.left);
    const text = await painted(page, RESET_RED);
    if (text.right !== -Infinity) {
      reset = true;
      gap = Math.min(gap, (await painted(page, HIS_INK)).left - text.right);
    }
    seen.add(await page.locator('.composer-mascot svg').innerHTML());
    await page.waitForTimeout(30);
  }
  return { top, left, reset, gap, frames: seen.size };
};
// A visible pixel of him above the composer's edge.
const bodyPoint = (page: Page) => page.evaluate(() => {
  const edge = document.querySelector('form.chat-composer')!.getBoundingClientRect().top;
  const paths = [...document.querySelectorAll('.composer-mascot path')].filter(item => item.getAttribute('fill-opacity') !== '0');
  for (const item of paths) {
    const box = item.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (y < edge && document.elementFromPoint(x, y) === item) return { x, y };
  }
  throw new Error('no clickable Tibo pixel');
});

test('Tibo rises behind the composer, hammers a button on click, pops Reset! clear of himself, and never takes focus', { timeout: 60000 }, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{ChatComposer}from ${JSON.stringify(src + '/ui-conversation.tsx')};
    import{CodexTibo}from ${JSON.stringify(src + '/ui-codex-tibo.tsx')};
    import ${JSON.stringify(src + '/styles.css')};import ${JSON.stringify(src + '/styles-theme.css')};import ${JSON.stringify(src + '/styles-chat.css')};
    createRoot(document.getElementById('root')).render(<div className="chat-foot" style={{width:800,margin:'160px auto 0'}}><ChatComposer mascot={<CodexTibo/>} onSend={async()=>true}/></div>);` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
  const js = bundle.outputFiles.find(f => f.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(f => f.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => { if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); } else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); } else { res.setHeader('Content-Type', 'text/html'); res.end('<html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); } });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(async () => { await browser.close(); await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }); });
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

  const page = await browser.newPage({ viewport: { width: 1000, height: 420 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.locator('.composer-mascot svg').waitFor();
  const form = (await page.locator('form.chat-composer').boundingBox())!;
  const foot = (await page.locator('.chat-foot').boundingBox())!;
  const edge = form.y;

  const arrival = await watch(page, 2600);
  assert.ok(arrival.frames > 5, 'plays on arrival');
  assert.equal(arrival.reset, false, 'arrival keeps the button hidden');
  assert.equal((await watch(page, 500)).frames, 1, 'plays once, then stops');

  const rest = await painted(page);
  assert.ok(Math.abs(rest.right - (form.x + form.width - 8.4)) < 1.5, 'same right inset as Clawd: ' + JSON.stringify({ form, rest }));
  assert.ok(rest.right - rest.left > 30 && rest.right - rest.left < 48, 'a bust, not a whole figure: ' + JSON.stringify(rest));
  assert.ok(edge - rest.top > 44 && edge - rest.top < 58, 'tall enough to read his face: ' + JSON.stringify({ edge, rest }));
  assert.equal(await page.evaluate(() => { const item = document.querySelector('.chat-foot')!; return item.scrollHeight > item.clientHeight; }), false, 'no scrollbar in the footer');

  // Whatever sinks below the composer's edge is clipped by the canvas, and the composer stays clickable.
  const svg = (await page.locator('.composer-mascot svg').boundingBox())!;
  assert.ok(Math.abs(svg.y + svg.height - edge) < 1.5, 'the canvas ends on the composer edge: ' + JSON.stringify({ svg, edge }));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.composer-mascot svg')!).overflow), 'hidden');
  const below = { x: rest.right - 12, y: edge + 6 };
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.composer-mascot'), below), false, 'his clipped shoulders do not cover the composer');

  const input = page.getByRole('textbox');
  await input.focus();
  const body = await bodyPoint(page);
  await page.mouse.click(body.x, body.y);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'body click keeps focus');
  const smash = await watch(page, 5400);
  assert.ok(smash.frames > 20, 'body click animates');
  assert.equal(smash.reset, true, 'Reset! pops out');
  assert.ok(smash.gap >= 6, 'Reset! keeps clear of him: ' + smash.gap);
  assert.ok(rest.left - smash.left >= 25, 'the button lands left of him: ' + JSON.stringify({ smash, rest }));
  assert.ok(smash.top >= foot.y, 'the footer does not clip the wind-up: ' + JSON.stringify({ smash, foot }));
  assert.ok(smash.left >= form.x, 'stays over the composer');
  assert.deepEqual(await painted(page), rest, 'lands back in the resting pose');

  // Clicking mid-animation restarts the action and still lands at rest.
  const again = await bodyPoint(page);
  await page.mouse.click(again.x, again.y);
  await page.waitForTimeout(600);
  const moving = await bodyPoint(page);
  await page.mouse.click(moving.x, moving.y);
  await watch(page, 5400);
  assert.deepEqual(await painted(page), rest, 'an interrupted click still lands at rest');

  const box = (await page.locator('.composer-mascot').boundingBox())!;
  assert.equal(box.width, 128);
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.composer-mascot'), { x: box.x + 2, y: box.y + 2 }), false, 'transparent canvas passes through');
  assert.deepEqual(errors, []);

  const reduced = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1000, height: 420 } });
  reduced.setDefaultTimeout(8000);
  await reduced.goto(url);
  await reduced.locator('.composer-mascot svg').waitFor();
  await reduced.waitForTimeout(100);
  const still = await reduced.locator('.composer-mascot svg').innerHTML();
  assert.deepEqual(await painted(reduced), rest, 'reduced motion shows the resting pose at once');
  const quiet = await bodyPoint(reduced);
  await reduced.mouse.click(quiet.x, quiet.y);
  await reduced.waitForTimeout(400);
  assert.equal(await reduced.locator('.composer-mascot svg').innerHTML(), still, 'reduced motion ignores clicks');
});
