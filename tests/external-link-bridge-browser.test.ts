import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import type { Frame, Page } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const bridge = await readFile(new URL('../native/desktop/external-link-bridge.js', import.meta.url), 'utf8');

/** Records what would reach the native new-window handler through window.open. */
function recordWindowOpen() {
  (window as any).__opened = [];
  window.open = (url, target, features) => { (window as any).__opened.push([String(url), target, features]); return null; };
  // Runs after the bridge: keeps this browser on the page and tells whether the bridge took the click.
  document.addEventListener('DOMContentLoaded', () => window.addEventListener('click', event => {
    (window as any).__taken = event.defaultPrevented;
    event.preventDefault();
  }));
}

test('the POSIX WebKit shell injects the external link bridge on macOS and Linux while still refusing other origins', async () => {
  const native = await readFile(new URL('../native/desktop/src/macos_main.rs', import.meta.url), 'utf8');
  assert.match(native, /\.initialization_script\(include_str!\("\.\.\/external-link-bridge\.js"\)\)/);
  assert.match(native, /Some\(origin\) => url\.origin\(\)\.ascii_serialization\(\) == \*origin,/);
});

test('external new-window links go through window.open; everything else is left alone', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ReplyActionsContext } from '${source}/ui-file-refs.tsx';
        import { Markdown } from '${source}/ui-markdown.tsx';
        window.__panel = [];
        createRoot(document.getElementById('root')).render(
          <ReplyActionsContext.Provider value={{ openFile() {}, openUrlInPanel: url => window.__panel.push(url) }}>
            <div id="reply"><Markdown text={'Before [a link](https://example.com/reply) after.'} /></div>
          </ReplyActionsContext.Provider>,
        );
      `,
    },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const frame = '<a id=framed target=_blank href=https://example.com/framed>framed</a>';
  const html = `<!doctype html><meta charset="utf-8"><div id="root"></div>
    <a id="web" target="_blank" href="https://example.com/a?b=1"><span id="nested">web</span></a>
    <a id="upper" target="_BLANK" href="https://example.com/upper">upper</a>
    <a id="mail" target="_blank" href="mailto:someone@example.com">mail</a>
    <a id="port" target="_blank" href="http://127.0.0.1:1/">another local port</a>
    <a id="same" target="_blank" href="/attachment">same origin</a>
    <a id="plain" href="https://example.com/plain">no target</a>
    <a id="download" target="_blank" download href="https://example.com/file">download</a>
    <a id="secret" target="_blank" href="https://user:secret@example.com/">credentials</a>
    <a id="script" target="_blank" href="javascript:void 0">script</a>
    <a id="handled" target="_blank" href="https://example.com/handled" onclick="event.preventDefault()">handled</a>
    <iframe srcdoc="${frame}"></iframe>
    <script type="module" src="/app.js"></script>`;
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(script);
    response.setHeader('Content-Type', 'text/html').end(html);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page: Page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.addInitScript(recordWindowOpen);
  await page.addInitScript(bridge);
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('#reply a').waitFor();
  /** Clicks and reports the addresses opened and whether the page's default was cancelled before our recorder. */
  const click = async (selector: string, options: { button?: 'middle'; modifiers?: ('Control' | 'Alt')[] } = {}, frame: Page | Frame = page) => {
    await frame.evaluate(() => { (window as any).__opened.length = 0; (window as any).__taken = null; });
    await frame.locator(selector).click(options);
    return frame.evaluate(() => ({ opened: (window as any).__opened, taken: (window as any).__taken }));
  };
  const opened = (url: string) => ({ opened: [[url, '_blank', 'noopener,noreferrer']], taken: true });
  const ignored = { opened: [], taken: false };

  assert.deepEqual(await click('#web'), opened('https://example.com/a?b=1'));
  assert.deepEqual(await click('#upper'), opened('https://example.com/upper'), 'case-insensitive _BLANK target');
  assert.deepEqual(await click('#web', { modifiers: ['Alt'] }), ignored, 'Option/Alt-click download gesture left alone');
  assert.deepEqual(await click('#nested'), opened('https://example.com/a?b=1'), 'an element inside the link');
  assert.deepEqual(await click('#mail'), opened('mailto:someone@example.com'));
  assert.deepEqual(await click('#port'), opened('http://127.0.0.1:1/'), 'another local origin');
  assert.deepEqual(await click('#reply a'), opened('https://example.com/reply'), 'a link in a reply');

  for (const selector of ['#same', '#plain', '#download', '#secret', '#script'])
    assert.deepEqual(await click(selector), ignored, selector);
  assert.deepEqual(await click('#handled'), { opened: [], taken: true }, 'the page already handled it');
  assert.deepEqual(await click('#reply a', { modifiers: ['Control'] }), { opened: [], taken: true }, 'opened in the side browser instead');
  assert.deepEqual(await page.evaluate(() => (window as any).__panel), ['https://example.com/reply']);
  assert.deepEqual(await click('#framed', {}, page.frames()[1]), ignored, 'embedded pages do not reach the default browser');
  await page.close();
});
