import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

const ART_PIXEL = 80 / 2750 * 100;

// The union of what is painted right now, in viewport coordinates.
const painted = (page: Page) => page.evaluate(() => {
  const boxes = [...document.querySelectorAll('.composer-mascot path')].filter(item => item.getAttribute('fill-opacity') !== '0').map(item => item.getBoundingClientRect());
  return { left: Math.min(...boxes.map(b => b.left)), right: Math.max(...boxes.map(b => b.right)), top: Math.min(...boxes.map(b => b.top)), bottom: Math.max(...boxes.map(b => b.bottom)) };
});
const watch = async (page: Page, ms: number) => {
  let top = Infinity, bottom = -Infinity;
  const seen = new Set<string>();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const box = await painted(page);
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom);
    seen.add(await page.locator('.composer-mascot svg').innerHTML());
    await page.waitForTimeout(30);
  }
  return { top, bottom, frames: seen.size };
};
const bodyPoint = (page: Page) => page.evaluate(() => {
  const paths = [...document.querySelectorAll('.composer-mascot path')].filter(item => item.getAttribute('fill-opacity') !== '0');
  for (const item of paths) {
    const box = item.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (document.elementFromPoint(x, y) === item) return { x, y };
  }
  throw new Error('no clickable whale pixel');
});

test('the DeepSeek whale surfaces on the composer, blows a spout on click, and never takes focus', { timeout: 60000 }, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{ChatComposer}from ${JSON.stringify(src + '/ui-conversation.tsx')};
    import{DeepseekWhale}from ${JSON.stringify(src + '/ui-deepseek-whale.tsx')};
    import ${JSON.stringify(src + '/styles.css')};import ${JSON.stringify(src + '/styles-theme.css')};import ${JSON.stringify(src + '/styles-chat.css')};
    createRoot(document.getElementById('root')).render(<div className="chat-foot" style={{width:800,margin:'160px auto 0'}}><ChatComposer mascot={<DeepseekWhale/>} onSend={async()=>true}/></div>);` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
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

  const arrival = await watch(page, 3200);
  assert.ok(arrival.frames > 5, 'plays on arrival');
  assert.equal((await watch(page, 500)).frames, 1, 'plays once, then stops');

  const rest = await painted(page);
  assert.ok(Math.abs(rest.right - (form.x + form.width - 8.4)) < 1.5, 'same right inset as Clawd: ' + JSON.stringify({ form, rest }));
  assert.ok(Math.abs(rest.bottom - edge) < 1.5, 'rests on the top edge: ' + JSON.stringify({ edge, rest }));
  assert.ok(Math.abs(rest.right - rest.left - 13 * ART_PIXEL) < 1, '13 art pixels wide');
  assert.ok(Math.abs(rest.bottom - rest.top - 7 * ART_PIXEL) < 1, '7 art pixels tall');
  assert.equal(await page.evaluate(() => { const item = document.querySelector('.chat-foot')!; return item.scrollHeight > item.clientHeight; }), false, 'no scrollbar in the footer');

  const input = page.getByRole('textbox');
  await input.focus();
  const body = await bodyPoint(page);
  await page.mouse.click(body.x, body.y);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'body click keeps focus');
  const spout = await watch(page, 2000);
  assert.ok(spout.frames > 5, 'body click animates');
  assert.ok(rest.top - spout.top >= 2.5 * ART_PIXEL, 'the spout rises above the whale: ' + JSON.stringify({ spout, rest }));
  assert.ok(spout.top >= foot.y, 'the footer does not clip the spout: ' + JSON.stringify({ spout, foot }));
  assert.ok(spout.bottom <= edge + 1.5, 'never sinks through the composer');
  assert.deepEqual(await painted(page), rest, 'lands back in the resting pose');

  // Clicking mid-animation restarts the action and still lands at rest.
  const again = await bodyPoint(page);
  await page.mouse.click(again.x, again.y);
  await page.waitForTimeout(350);
  const moving = await bodyPoint(page);
  await page.mouse.click(moving.x, moving.y);
  await watch(page, 2000);
  assert.deepEqual(await painted(page), rest, 'an interrupted click still lands at rest');

  const crab = (await page.locator('.composer-mascot').boundingBox())!;
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.composer-mascot'), { x: crab.x + 2, y: crab.y + 2 }), false, 'transparent canvas passes through');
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
