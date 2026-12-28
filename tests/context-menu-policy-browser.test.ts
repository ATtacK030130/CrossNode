import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const bridge = await readFile(new URL('../native/desktop/protected-bridge.js', import.meta.url), 'utf8');

async function app() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import '${source}/styles.css';
        import { ContextMenuPolicy } from '${source}/ui-context-menu-policy.tsx';
        import { nativeMenuHint, useContextMenuState } from '${source}/ui-context-menu.tsx';
        import { ReplyActionsContext } from '${source}/ui-file-refs.tsx';
        import { Markdown } from '${source}/ui-markdown.tsx';
        import { useTranscriptMenu, messageMenu } from '${source}/ui-transcript-menu.tsx';

        window.__native = [];
        window.addEventListener('contextmenu', event => window.__native.push(!event.defaultPrevented));
        function Region() {
          const menu = useContextMenuState();
          return <div id="region" style={{ padding: 20 }} onContextMenu={event => menu.show(event, {
            label: 'Region', footer: nativeMenuHint(), groups: [[{ id: 'one', label: 'Region item' }]],
          })}>
            <video id="avatar" width="40" height="40" onContextMenu={event => event.preventDefault()} />
            {menu.element}
          </div>;
        }
        function Log() {
          const menu = useTranscriptMenu({
            selection: () => ({ onQuote: () => { window.__quoted = true; } }),
            message: target => { const element = target.closest('.reply'); return element ? { element, spec: messageMenu({ title: 'Reply', text: 'hello' }) } : null; },
          });
          return <div id="log" onContextMenu={menu.onContextMenu}>
            <div className="reply"><Markdown text={'Plain words before [a link](https://example.com/x) and after.'} /></div>
            {menu.element}
          </div>;
        }
        createRoot(document.getElementById('root')).render(
          <ReplyActionsContext.Provider value={{ openFile() {} }}>
            <p><span id="plain">Nothing here has a menu</span></p>
            <a id="outside" href="https://example.com/page">outside</a>{' '}<a id="inside" href="#/view">inside</a>
            <textarea id="field" />
            <Region /><Log />
            <ContextMenuPolicy />
          </ReplyActionsContext.Provider>,
        );
      `,
    },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return (extension: string) => bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents;
}

async function serve(t: TestContext) {
  const file = await app();
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    response.setHeader('Content-Type', 'text/html').end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

/**
 * What WebKit and Chrome do on a Mac: after `mousedown`, prevented or not, a right-click outside the
 * selection selects the word under it, unless `selectstart` is cancelled; `contextmenu` follows.
 * Other systems send `contextmenu` after `mouseup`, so that is where the word is selected here.
 */
function emulateMacWordSelection() {
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  window.addEventListener('mouseup', event => {
    if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) return;
    const { clientX: x, clientY: y } = event;
    const selection = getSelection()!;
    if (!selection.isCollapsed && Array.from(selection.getRangeAt(0).getClientRects()).some(rect =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) return;
    const caret = document.caretRangeFromPoint(x, y);
    if (caret?.startContainer.nodeType !== Node.TEXT_NODE) return;
    if (!event.target!.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))) return;
    selection.removeAllRanges();
    selection.addRange(caret);
    selection.modify('move', 'backward', 'word');
    selection.modify('extend', 'forward', 'word');
  }, true);
}

test('on a Mac, a right-click opens the menu of what is under it without selecting a word', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const url = await serve(t);
  for (const release of [false, true]) {
    const page: Page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    if (process.platform !== 'darwin') await page.addInitScript(emulateMacWordSelection);
    if (release) await page.addInitScript(bridge);
    await page.goto(url);
    await page.locator('#region').waitFor();
    const name = release ? 'release build: ' : 'normal build: ';
    const selected = () => page.evaluate(() => String(getSelection()));
    const select = (selector: string) => page.evaluate(value => getSelection()!.selectAllChildren(document.querySelector(value)!), selector);
    /** Clicks on the first word and reports our menu's name and the selected text. */
    const press = async (selector: string, options: { button?: 'left' | 'right'; modifiers?: ('Shift' | 'Control')[] } = {}) => {
      await page.keyboard.press('Escape');
      await page.locator(selector).click({ button: 'right', position: { x: 12, y: 10 }, ...options });
      await page.waitForTimeout(60);
      const menu = page.locator('.context-menu');
      return { ours: await menu.count() ? await menu.first().getAttribute('aria-label') : null, text: await selected() };
    };
    const reply = '#log .reply p';
    assert.deepEqual(await press(reply), { ours: 'Reply', text: '' }, name + 'message');
    assert.deepEqual(await press('#plain'), { ours: null, text: '' }, name + 'plain text');
    assert.deepEqual(await press('#log a'), { ours: '链接', text: '' }, name + 'link');
    assert.equal((await press('#plain', { button: 'left', modifiers: ['Control'] })).text, '', name + 'Ctrl + click');

    await select('#plain');
    assert.deepEqual(await press(reply), { ours: 'Reply', text: '' }, name + 'an older selection elsewhere goes away');
    await select(reply);
    const kept = await selected();
    assert.deepEqual(await press(reply), { ours: '选中文字', text: kept }, name + 'selected text under the pointer stays');

    // Only the press that opens a menu is affected.
    await page.keyboard.press('Escape');
    await page.locator('#plain').dblclick({ position: { x: 12, y: 10 } });
    assert.equal((await selected()).trim(), 'Nothing', name + 'a double-click still selects');
    if (!release) {
      await page.evaluate(() => getSelection()!.removeAllRanges());
      assert.notEqual((await press(reply, { modifiers: ['Shift'] })).text, '', name + 'the browser menu keeps its selection');
    }
    await page.close();
  }
});

test('right-click policy: one menu per target, the browser menu only for text fields and Shift', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const url = await serve(t);

  for (const release of [false, true]) {
    const page: Page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    if (release) await page.addInitScript(bridge);
    await page.goto(url);
    await page.locator('#region').waitFor();
    const menu = page.locator('.context-menu');
    /** Right-clicks and reports our menu's name and whether the browser's menu was left alone. */
    const probe = async (selector: string, options: { shift?: boolean } = {}) => {
      await page.keyboard.press('Escape');
      await page.evaluate(() => { (window as any).__native.length = 0; });
      await page.locator(selector).click({ button: 'right', modifiers: options.shift ? ['Shift'] : [] });
      await page.waitForTimeout(60);
      const native = await page.evaluate(() => (window as any).__native.at(-1) ?? null);
      return { ours: await menu.count() ? await menu.first().getAttribute('aria-label') : null, native };
    };
    const name = release ? 'release build: ' : 'normal build: ';
    assert.deepEqual(await probe('#region'), { ours: 'Region', native: false }, name + 'region');
    assert.equal(await page.locator('.context-menu-foot').count(), release ? 0 : 1, name + 'the Shift hint shows only where it works');
    assert.equal((await probe('#avatar')).ours, 'Region', name + 'an avatar video does not swallow its region\'s menu');
    assert.equal((await probe('#plain')).ours, null, name + 'plain text');
    assert.equal((await probe('#outside')).ours, '链接', name + 'outside link');
    assert.equal((await probe('#inside')).ours, null, name + 'in-app link');
    assert.deepEqual(await probe('#field'), { ours: null, native: true }, name + 'text field');
    assert.equal((await probe('#log a')).ours, '链接', name + 'reply link');
    assert.equal((await probe('#log .reply')).ours, 'Reply', name + 'message');
    const shifted = await probe('#region', { shift: true });
    assert.deepEqual(shifted, release ? { ours: 'Region', native: false } : { ours: null, native: true }, name + 'Shift');

    // Selected text wins over the link inside it, and over a region without a menu.
    await page.keyboard.press('Escape');
    const select = (selector: string) => page.evaluate(value => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(value)!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }, selector);
    await select('#log .reply');
    assert.equal((await probe('#log a')).ours, '选中文字', name + 'selection over a link');
    await page.getByRole('menuitem', { name: '引用到输入框' }).click();
    assert.equal(await page.evaluate(() => (window as any).__quoted), true);
    await select('#plain');
    assert.equal((await probe('#plain')).ours, '选中文字', name + 'selection anywhere');
    assert.deepEqual(errors, []);
    await page.close();
  }
});
