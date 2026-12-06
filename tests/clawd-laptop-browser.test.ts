import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

const bodyPoint = (page: Page) => page.evaluate(() => {
  const paths = [...document.querySelectorAll('.composer-mascot path')].filter(item => item.getAttribute('fill-opacity') !== '0');
  for (const item of paths) {
    const box = item.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (document.elementFromPoint(x, y) === item) return { x, y };
  }
  throw new Error('no clickable crab pixel');
});
const distinctFrames = async (page: Page, ms: number) => {
  const seen = new Set<string>();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    seen.add(await page.locator('.composer-mascot svg').innerHTML());
    await page.waitForTimeout(40);
  }
  return seen;
};

test('Clawd sits on the composer, replays from its body only, and never takes focus', { timeout: 60000 }, async t => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import{createRoot}from'react-dom/client';
    import{ChatComposer}from ${JSON.stringify(src + '/ui-conversation.tsx')};
    import{ClawdLaptop}from ${JSON.stringify(src + '/ui-clawd-laptop.tsx')};
    import ${JSON.stringify(src + '/styles.css')};import ${JSON.stringify(src + '/styles-theme.css')};import ${JSON.stringify(src + '/styles-chat.css')};
    createRoot(document.getElementById('root')).render(<div className="chat-foot" style={{width:800,margin:'160px auto 0'}}><ChatComposer mascot={<ClawdLaptop/>} onSend={async()=>true}/></div>);` }, bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' } });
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
  const crab = (await page.locator('.composer-mascot').boundingBox())!;
  assert.equal(crab.width, 80);
  assert.equal(crab.height, 80);
  assert.ok(Math.abs(crab.x + crab.width - (form.x + form.width + 13)) < 1, 'hangs 13px past the right edge: ' + JSON.stringify({ form, crab }));
  assert.ok(Math.abs(crab.y + crab.height - (form.y + 144 / 11)) < 1, 'feet rest on the top edge');

  assert.equal(await page.evaluate(() => { const foot = document.querySelector('.chat-foot')!; return foot.scrollHeight > foot.clientHeight; }), false, 'no scrollbar in the footer');
  assert.ok(form.y - (await page.locator('.chat-foot').boundingBox())!.y >= 24, 'the footer does not clip the crab');
  assert.ok((await distinctFrames(page, 4200)).size > 1, 'plays on arrival');
  assert.equal((await distinctFrames(page, 600)).size, 1, 'plays once, then stops');
  const input = page.getByRole('textbox');
  await input.focus();
  const body = await bodyPoint(page);
  await page.mouse.click(body.x, body.y);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'body click keeps focus');
  assert.ok((await distinctFrames(page, 2000)).size > 1, 'body click replays');

  const corner = { x: crab.x + 2, y: crab.y + 2 };
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.composer-mascot'), corner), false, 'transparent canvas passes through');
  assert.deepEqual(errors, []);

  const reduced = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1000, height: 420 } });
  reduced.setDefaultTimeout(8000);
  await reduced.goto(url);
  await reduced.locator('.composer-mascot svg').waitFor();
  const still = await reduced.locator('.composer-mascot svg').innerHTML();
  await reduced.waitForTimeout(500);
  assert.equal(await reduced.locator('.composer-mascot svg').innerHTML(), still, 'reduced motion holds a still frame');
});
