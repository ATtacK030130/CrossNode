import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import {
  composerSegmentsPlainText,
  insertSegmentsAtRange,
  mentionQuoteItem,
  type ComposerQuoteItem,
  type ComposerSegment,
} from '../packages/workbench/src/lib-quote.ts';
import { testBrowser } from './helpers/browser.ts';

const Q1: ComposerQuoteItem = {
  id: 'q1',
  text: '引用一段背景说明',
};
const M1: ComposerQuoteItem = mentionQuoteItem('m1', {
  profileId: 'p-claude',
  provider: 'claude',
  name: 'Claude',
  model: 'claude-opus-4-7',
  effort: 'high',
});

test('insertSegmentsAtRange respects maxLength consistently when @Agent mentions are present', () => {
  // "@Claude" has plain-text length 7; with maxLength=10, only 3 extra text chars may remain.
  const clamped = insertSegmentsAtRange(
    [],
    [{ type: 'quote', quote: M1 }, { type: 'text', text: ' 123456789' }],
    { start: 0, end: 0 },
    { maxLength: 10 },
  );
  assert.equal(composerSegmentsPlainText(clamped.segments), '@Claude 12');
  assert.ok(composerSegmentsPlainText(clamped.segments).length <= 10);

  // Regular quotes do not consume plain-text maxLength budget.
  const withQuote = insertSegmentsAtRange(
    [],
    [{ type: 'quote', quote: Q1 }, { type: 'text', text: '123456' }],
    { start: 0, end: 0 },
    { maxLength: 4 },
  );
  assert.deepEqual(withQuote.segments, [
    { type: 'quote', quote: Q1 },
    { type: 'text', text: '1234' },
  ]);
});

test(
  'InlineQuoteInput P2: blocks rich formatting & HTML drops, preserves file drops, fixes onFirstRow, Enter shortcuts, and mention interactive toggling',
  { timeout: 45000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;

    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const built = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-chat.css')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          import React, { useRef, useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { InlineQuoteInput } from ${JSON.stringify(source + '/ui-quote-composer.tsx')};

          function App() {
            const [segments, setSegments] = useState([]);
            const [interactive, setInteractive] = useState(false);
            const ref = useRef(null);
            window.__setSegments = (next) => {
              window.__docVersion = (window.__docVersion || 0) + 1;
              setSegments(next);
              return window.__docVersion;
            };
            window.__setInteractive = (flag) => {
              window.__docVersion = (window.__docVersion || 0) + 1;
              setInteractive(flag);
              return window.__docVersion;
            };
            window.__getSegments = () => segments;
            window.__ref = ref;
            window.__lastOnFirstRow = null;
            window.__outerFileDrops = 0;
            React.useLayoutEffect(() => {
              window.__renderedVersion = window.__docVersion || 0;
            }, [segments, interactive]);
            return (
              <div
                className="chat-composer chat-composer-split"
                style={{ width: 420, padding: 24 }}
                onDrop={(e) => {
                  if (!e.defaultPrevented && e.dataTransfer.files.length > 0) {
                    e.preventDefault();
                    window.__outerFileDrops += 1;
                  }
                }}
              >
                <div className="chat-composer-box">
                  <div className="chat-input-row" data-has-attach="0" data-has-quote="0">
                    <InlineQuoteInput
                      ref={ref}
                      segments={segments}
                      onChange={(next) => setSegments(next)}
                      onMentionClick={interactive ? () => {} : undefined}
                      onKeyDown={(e, meta) => {
                        if (e.key === 'ArrowUp') {
                          window.__lastOnFirstRow = meta.onFirstRow();
                        }
                      }}
                      placeholder="Type here..."
                    />
                  </div>
                </div>
              </div>
            );
          }
          createRoot(document.getElementById('root')).render(<App />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.svg': 'empty',
        '.mp4': 'empty',
        '.woff2': 'empty',
      },
    });

    const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );

    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.waitForSelector('.composer-rich-input');

    const setDoc = async (segments: ComposerSegment[], focusOffset?: number) => {
      const v = await page.evaluate((next) => (window as any).__setSegments(next), segments);
      await page.waitForFunction((target) => (window as any).__renderedVersion >= target, v);
      if (focusOffset !== undefined) {
        await page.evaluate((pos) => (window as any).__ref.current.focus(pos), focusOffset);
      }
    };

    const modKey = process.platform === 'darwin' ? 'Meta' : 'Control';

    // P2 #11a: Ctrl/Cmd+B/I/U and beforeinput formatBold must NOT inject <b>/<i>/<u> tags
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' hello' }]);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      const r = document.createRange();
      r.setStart(el.childNodes[1]!, 1);
      r.setEnd(el.childNodes[1]!, 6);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    });
    await page.keyboard.press(`${modKey}+b`);
    await page.keyboard.press(`${modKey}+i`);
    await page.keyboard.press(`${modKey}+u`);
    const formatTags = await page.evaluate(() =>
      document.querySelectorAll('.composer-rich-input b, .composer-rich-input i, .composer-rich-input u').length,
    );
    assert.equal(formatTags, 0, 'Rich-text formatting shortcuts must not inject <b>/<i>/<u> into composer');

    // P2 #11b: Dragging a quote span is prevented; dropping HTML inserts clean plain text; dropping Files reaches outer handler
    const dragPrevented = await page.evaluate(() => {
      const span = document.querySelector<HTMLElement>('.composer-quote-inline')!;
      const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true });
      span.dispatchEvent(ev);
      return { prevented: ev.defaultPrevented, draggable: span.draggable };
    });
    assert.equal(dragPrevented.prevented, true);
    assert.equal(dragPrevented.draggable, false);

    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' hi' }], 4);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      const dt = new DataTransfer();
      dt.setData('text/html', '<b style="color:red">dropped</b>');
      dt.setData('text/plain', ' dropped');
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    const afterTextDrop = await page.evaluate(() => ({
      segs: (window as any).__getSegments().map((s: ComposerSegment) => (s.type === 'text' ? s.text : '[Q]')),
      boldCount: document.querySelectorAll('.composer-rich-input b').length,
    }));
    assert.deepEqual(afterTextDrop.segs, ['[Q]', ' hi dropped']);
    assert.equal(afterTextDrop.boldCount, 0);

    // File drops must bubble to the outer composer drop handler untouched
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      const dt = new DataTransfer();
      dt.items.add(new File(['abc'], 'note.txt', { type: 'text/plain' }));
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    assert.equal(await page.evaluate(() => (window as any).__outerFileDrops), 1);

    // P2 #13: onFirstRow() works accurately right after a quote on row 1, on row 2 after \n, and on wrapped row 2
    await setDoc([{ type: 'quote', quote: Q1 }], 1);
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => (window as any).__lastOnFirstRow), true, '[Q]| is on first row');

    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: '\n' }], 2);
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => (window as any).__lastOnFirstRow), false, '[Q]\\n| is on row 2');

    await setDoc([{ type: 'text', text: 'wrapping '.repeat(20) }], 180);
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => (window as any).__lastOnFirstRow), false, 'soft-wrapped row 2 is not first row');

    // P2 #14a: Ctrl+Shift+Enter must NOT insert a newline; beforeinput insertLineBreak inserts clean \n
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: 'hi' }], 3);
    await page.keyboard.press(`${modKey}+Shift+Enter`);
    assert.deepEqual(
      await page.evaluate(() => (window as any).__getSegments().map((s: ComposerSegment) => (s.type === 'text' ? s.text : '[Q]'))),
      ['[Q]', 'hi'],
    );
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertLineBreak', bubbles: true, cancelable: true }));
    });
    assert.deepEqual(
      await page.evaluate(() => (window as any).__getSegments().map((s: ComposerSegment) => (s.type === 'text' ? s.text : '[Q]'))),
      ['[Q]', 'hi\n'],
    );

    // P2 #14c: Toggling onMentionClick updates mention DOM interactive attributes + caret without segments changing
    await setDoc([{ type: 'quote', quote: M1 }, { type: 'text', text: ' hi' }]);
    assert.equal(await page.locator('.composer-mention-inline[data-interactive="1"]').count(), 0);
    assert.equal(await page.locator('.composer-mention-caret').count(), 0);
    const iv = await page.evaluate(() => (window as any).__setInteractive(true));
    await page.waitForFunction((target) => (window as any).__renderedVersion >= target, iv);
    assert.equal(await page.locator('.composer-mention-inline[data-interactive="1"]').count(), 1);
    assert.equal(await page.locator('.composer-mention-caret').count(), 1);

    assert.deepEqual(pageErrors, []);
  },
);

test(
  'ChatComposer P2 #12: @Agent mention menu still works when inline quotes are present in the composer',
  { timeout: 45000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;

    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const built = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-chat.css')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};

          function App() {
            const [quoteReq, setQuoteReq] = useState(null);
            window.__insertQuote = (text) => setQuoteReq({ id: 'q-req-' + Date.now(), capture: { text } });
            const inlineMention = {
              candidates: () => [{
                profile: { id: 'p-alpha', name: 'Alpha', provider: 'claude' },
                used: false,
                reusable: false,
              }],
            };
            return (
              <div style={{ width: 640, padding: 24 }}>
                <ChatComposer
                  provider="antigravity"
                  inlineQuoteKey="p2-quote-plus-mention"
                  inlineMention={inlineMention}
                  quoteInsertRequest={quoteReq}
                  onSend={async () => true}
                />
              </div>
            );
          }
          createRoot(document.getElementById('root')).render(<App />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.svg': 'empty',
        '.mp4': 'empty',
        '.woff2': 'empty',
      },
    });

    const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );

    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto(`http://127.0.0.1:${address.port}/`);

    const rich = page.locator('.chat-composer .composer-rich-input');
    await rich.waitFor();
    await page.evaluate(() => (window as any).__insertQuote('这是引用的段落'));
    await rich.locator('.composer-quote-inline').waitFor({ state: 'visible' });

    await page.keyboard.type(' @al');
    const menu = page.locator('.call-mention-menu');
    await menu.waitFor({ state: 'visible' });
    await menu.getByText('Alpha', { exact: true }).click();

    assert.equal(await rich.locator('.composer-quote-inline').count(), 1, 'Inline quote stays intact');
    assert.equal(await rich.locator('.composer-mention-inline').count(), 1, '@Agent mention pill inserted alongside quote');
    assert.deepEqual(pageErrors, []);
  },
);
