import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import {
  computeComposerDeleteRange,
  deleteComposerRange,
  mentionQuoteItem,
  type ComposerQuoteItem,
  type ComposerSegment,
} from '../packages/workbench/src/lib-quote.ts';
import { testBrowser } from './helpers/browser.ts';

const Q1: ComposerQuoteItem = {
  id: 'q1',
  text: '基础题会顺着简历问下去。比如 MySQL 索引和事务隔离级别怎么实现',
};
const Q2: ComposerQuoteItem = {
  id: 'q2',
  text: '第二段引用内容测试',
};
const M1: ComposerQuoteItem = mentionQuoteItem('m1', {
  profileId: 'p-claude',
  provider: 'claude',
  name: 'Claude',
  model: 'opus',
  effort: 'high',
});

test('computeComposerDeleteRange + deleteComposerRange protect atomic tokens and handle char/word/line/range deletions', () => {
  const segs = (items: ComposerSegment[]) => items;

  // 1) Deleting last char before a quote deletes only the char (no newline, token preserved)
  {
    const doc = segs([{ type: 'text', text: 'a' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    const range = computeComposerDeleteRange(doc, { start: 1, end: 1 }, 'backward', 'char');
    assert.deepEqual(range, { start: 0, end: 1 });
    const res = deleteComposerRange(doc, range!);
    assert.deepEqual(res.segments, [{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    assert.equal(res.caret, 0);
    assert.deepEqual(res.removedQuoteIds, []);
  }

  // 2) Deleting newline before a quote deletes only '\n', never the quote
  {
    const doc = segs([{ type: 'text', text: 'abc\n' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    const backRange = computeComposerDeleteRange(doc, { start: 4, end: 4 }, 'backward', 'char');
    assert.deepEqual(backRange, { start: 3, end: 4 });
    assert.deepEqual(deleteComposerRange(doc, backRange!).segments, [
      { type: 'text', text: 'abc' },
      { type: 'quote', quote: Q1 },
      { type: 'text', text: ' ok' },
    ]);

    const fwdRange = computeComposerDeleteRange(doc, { start: 3, end: 3 }, 'forward', 'char');
    assert.deepEqual(fwdRange, { start: 3, end: 4 });
    assert.deepEqual(deleteComposerRange(doc, fwdRange!).segments, [
      { type: 'text', text: 'abc' },
      { type: 'quote', quote: Q1 },
      { type: 'text', text: ' ok' },
    ]);
  }

  // 3) Word backward stops strictly at token boundary and never crosses into token
  {
    const doc = segs([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    // Step 1: "[Q] ok|" -> "[Q] "
    const r1 = computeComposerDeleteRange(doc, { start: 4, end: 4 }, 'backward', 'word');
    assert.deepEqual(r1, { start: 2, end: 4 });
    const d1 = deleteComposerRange(doc, r1!);
    assert.deepEqual(d1.segments, [{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ' }]);
    // Step 2: "[Q] |" -> "[Q]" (stops at Q boundary, does NOT eat Q)
    const r2 = computeComposerDeleteRange(d1.segments, { start: 2, end: 2 }, 'backward', 'word');
    assert.deepEqual(r2, { start: 1, end: 2 });
    const d2 = deleteComposerRange(d1.segments, r2!);
    assert.deepEqual(d2.segments, [{ type: 'quote', quote: Q1 }]);
    // Step 3: "[Q]|" -> "" (atomic token delete)
    const r3 = computeComposerDeleteRange(d2.segments, { start: 1, end: 1 }, 'backward', 'word');
    assert.deepEqual(r3, { start: 0, end: 1 });
    const d3 = deleteComposerRange(d2.segments, r3!);
    assert.deepEqual(d3.segments, []);
    assert.deepEqual(d3.removedQuoteIds, ['q1']);
  }

  // 4) Word forward stops strictly before token (Windows consumes trailing space, Mac stops after word)
  {
    const doc = segs([{ type: 'text', text: 'hello ' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    const winRange = computeComposerDeleteRange(doc, { start: 0, end: 0 }, 'forward', 'word', { isMac: false });
    assert.deepEqual(winRange, { start: 0, end: 6 });
    assert.deepEqual(deleteComposerRange(doc, winRange!).segments, [
      { type: 'quote', quote: Q1 },
      { type: 'text', text: ' ok' },
    ]);

    const macRange = computeComposerDeleteRange(doc, { start: 0, end: 0 }, 'forward', 'word', { isMac: true });
    assert.deepEqual(macRange, { start: 0, end: 5 });
  }

  // 5) Surrogate pair / emoji single-char deletion never splits a code point
  {
    const doc = segs([{ type: 'text', text: '👍' }, { type: 'quote', quote: Q1 }]);
    const back = computeComposerDeleteRange(doc, { start: 2, end: 2 }, 'backward', 'char');
    assert.deepEqual(back, { start: 0, end: 2 });
    const fwd = computeComposerDeleteRange(doc, { start: 0, end: 0 }, 'forward', 'char');
    assert.deepEqual(fwd, { start: 0, end: 2 });
  }

  // 6) Line deletion backward/forward
  {
    const doc = segs([
      { type: 'text', text: 'line1\nfoo ' },
      { type: 'quote', quote: Q1 },
      { type: 'text', text: ' bar\nline3' },
    ]);
    // Caret at end of line2 (after " bar"): offsets: "line1\n" = 6, "foo " = 4, Q1 = 1, " bar" = 4 -> 15
    const lineBack = computeComposerDeleteRange(doc, { start: 15, end: 15 }, 'backward', 'line');
    assert.deepEqual(lineBack, { start: 6, end: 15 });
    const resBack = deleteComposerRange(doc, lineBack!);
    assert.deepEqual(resBack.segments, [{ type: 'text', text: 'line1\n\nline3' }]);
    assert.deepEqual(resBack.removedQuoteIds, ['q1']);
  }
});

test(
  'InlineQuoteInput P0: deleting around inline quotes & mentions never leaves ghost blank lines or swallows tokens',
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
            const ref = useRef(null);
            window.__setSegments = (next) => {
              window.__docVersion = (window.__docVersion || 0) + 1;
              setSegments(next);
              return window.__docVersion;
            };
            window.__getSegments = () => segments;
            window.__ref = ref;
            window.__edits = [];
            React.useLayoutEffect(() => {
              window.__renderedVersion = window.__docVersion || 0;
            }, [segments]);
            return (
              <div className="chat-composer chat-composer-split" style={{ width: 640, padding: 24 }}>
                <div className="chat-composer-box">
                  <div
                    className="chat-input-row"
                    data-has-attach="0"
                    data-has-quote={segments.some((s) => s.type === 'quote') ? '1' : '0'}
                  >
                    <InlineQuoteInput
                      ref={ref}
                      segments={segments}
                      onChange={(next) => setSegments(next)}
                      onTextEdited={(info) => window.__edits.push({ prev: info.previousPlain, next: info.nextPlain, caret: info.caret, inserted: info.inserted })}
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
      const targetVersion = await page.evaluate((next) => (window as any).__setSegments(next), segments);
      await page.waitForFunction((v) => (window as any).__renderedVersion >= v, targetVersion);
      if (focusOffset !== undefined) {
        await page.evaluate((pos) => (window as any).__ref.current.focus(pos), focusOffset);
      }
    };

    const readState = () =>
      page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
        const rect = el.getBoundingClientRect();
        const span = el.querySelector<HTMLElement>('[data-quote-id]');
        const spanRect = span ? span.getBoundingClientRect() : null;
        const bareBrs = Array.from(el.querySelectorAll('br')).filter(
          (br) => br.dataset.quoteSentinel !== '1',
        ).length;
        const segments = (window as any).__getSegments() as ComposerSegment[];
        return {
          height: Math.round(rect.height),
          spanTop: spanRect ? Math.round(spanRect.top - rect.top) : null,
          bareBrs,
          dataEmpty: el.dataset.empty,
          caret: (window as any).__ref.current.getSelectionRange(),
          summary: segments.map((s) =>
            s.type === 'text' ? s.text : `[${s.quote.mention ? 'M' : 'Q'}:${s.quote.id}]`,
          ),
        };
      });

    // Baseline single-line metrics with a quote
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 0);
    const baseline = await readState();
    assert.equal(baseline.bareBrs, 0);

    // 1. Deleting text before a quote (Backspace, Delete, selection+Backspace, Ctrl+Backspace, Ctrl+X)
    //    must NEVER synthesize a leading `<br>` ghost blank line!
    await setDoc([{ type: 'text', text: 'a' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 1);
    await page.keyboard.press('Backspace');
    let st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0);
    assert.equal(st.height, baseline.height, `Backspace before quote must stay single-line: ${JSON.stringify(st)}`);
    assert.equal(st.spanTop, baseline.spanTop);
    assert.deepEqual(st.caret, { start: 0, end: 0 });
    // Typing right after must stay on the same line before the quote
    await page.keyboard.type('x');
    st = await readState();
    assert.deepEqual(st.summary, ['x', '[Q:q1]', ' ok']);
    assert.equal(st.height, baseline.height);

    // Delete at offset 0 of `|a[Q] ok`
    await setDoc([{ type: 'text', text: 'a' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 0);
    await page.keyboard.press('Delete');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0);
    assert.equal(st.height, baseline.height);

    // Select `"abc"` before `[Q] ok` and press Backspace
    await setDoc([{ type: 'text', text: 'abc' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      const r = document.createRange();
      r.setStart(el.childNodes[0]!, 0);
      r.setEnd(el.childNodes[0]!, 3);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    });
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0);
    assert.equal(st.height, baseline.height);

    // Select `"abc"` before `[Q] ok` and Cut (Ctrl+X)
    await setDoc([{ type: 'text', text: 'abc' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }]);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      const r = document.createRange();
      r.setStart(el.childNodes[0]!, 0);
      r.setEnd(el.childNodes[0]!, 3);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+x' : 'Control+x');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0);
    assert.equal(st.height, baseline.height);

    // 2. Deleting text AFTER a quote (`[Q]a|` Backspace, `[Q] ok` select+Backspace) must NEVER leave phantom `"\n"`
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: 'a' }], 2);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]']);
    assert.equal(st.bareBrs, 0);
    assert.deepEqual(st.caret, { start: 1, end: 1 });
    await page.evaluate((q) => (window as any).__ref.current.insertQuote(q), Q2);
    await page.waitForFunction(() => (window as any).__getSegments().length === 2);
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', '[Q:q2]']);

    // Deleting text BETWEEN two quotes (`[Q1]a|[Q2]` Backspace) must stay on one line with no `<br>`
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: 'a' }, { type: 'quote', quote: Q2 }], 2);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', '[Q:q2]']);
    assert.equal(st.bareBrs, 0);
    assert.deepEqual(st.caret, { start: 1, end: 1 });

    // 3. Deleting a newline before a quote (`abc\n|[Q]`, `\n|[Q]`, `abc|\n[Q]`, `|\n[Q]`, `[Q1]\n|[Q2]`)
    //    must delete ONLY `'\n'` and NEVER swallow the quote!
    await setDoc([{ type: 'text', text: 'abc\n' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 4);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['abc', '[Q:q1]', ' ok']);
    assert.equal(st.height, baseline.height);
    assert.deepEqual(st.caret, { start: 3, end: 3 });

    await setDoc([{ type: 'text', text: '\n' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 1);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.height, baseline.height);
    assert.deepEqual(st.caret, { start: 0, end: 0 });

    await setDoc([{ type: 'text', text: 'abc\n' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 3);
    await page.keyboard.press('Delete');
    st = await readState();
    assert.deepEqual(st.summary, ['abc', '[Q:q1]', ' ok']);
    assert.equal(st.height, baseline.height);

    await setDoc([{ type: 'text', text: '\n' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 0);
    await page.keyboard.press('Delete');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.height, baseline.height);

    await setDoc(
      [{ type: 'quote', quote: Q1 }, { type: 'text', text: '\n' }, { type: 'quote', quote: Q2 }, { type: 'text', text: ' ok' }],
      2,
    );
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', '[Q:q2]', ' ok']);

    // 4. Word-level deletion (`Ctrl+Backspace` / `Ctrl+Delete` on non-Mac, `Alt+Backspace`/`Alt+Delete` on Mac)
    //    stops cleanly at token boundaries and never leaves `<br>` or eats adjacent tokens!
    const wordBackKey = process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace';
    const wordFwdKey = process.platform === 'darwin' ? 'Alt+Delete' : 'Control+Delete';

    await setDoc([{ type: 'text', text: 'hello ' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 6);
    await page.keyboard.press(wordBackKey);
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0);
    assert.equal(st.height, baseline.height);

    await setDoc([{ type: 'text', text: 'hello ' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 0);
    await page.keyboard.press(wordFwdKey);
    st = await readState();
    assert.deepEqual(
      st.summary,
      process.platform === 'darwin' ? [' ', '[Q:q1]', ' ok'] : ['[Q:q1]', ' ok'],
    );
    assert.equal(st.bareBrs, 0);

    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 4);
    await page.keyboard.press(wordBackKey);
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ']);
    await page.keyboard.press(wordBackKey);
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]']);
    assert.equal(st.bareBrs, 0);
    await page.keyboard.press(wordBackKey);
    st = await readState();
    assert.deepEqual(st.summary, []);
    assert.equal(st.dataEmpty, '1');

    // 5. Same P0 guarantees apply to inline `@Agent` mention capsules!
    await setDoc([{ type: 'text', text: 'a' }, { type: 'quote', quote: M1 }, { type: 'text', text: ' ok' }], 1);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[M:m1]', ' ok']);
    assert.equal(st.bareBrs, 0);
    assert.equal(st.height, baseline.height);

    await setDoc([{ type: 'text', text: '\n' }, { type: 'quote', quote: M1 }, { type: 'text', text: ' ok' }], 1);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[M:m1]', ' ok']);

    await setDoc([{ type: 'quote', quote: M1 }, { type: 'text', text: 'a' }], 2);
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[M:m1]']);
    assert.equal(st.bareBrs, 0);

    // 6. Cancelling CJK IME composition before `[Q] ok` must NOT leave a Blink `<br>` blank line!
    const cdp = await page.context().newCDPSession(page);
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 0);
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await page.waitForTimeout(20);
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await page.waitForTimeout(30);
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0, `Cancelled IME before quote must leave zero bare <br>: ${JSON.stringify(st)}`);
    assert.equal(st.height, baseline.height);
    await cdp.detach();

    // 7. Rapid repeated Backspace + Undo restores cleanly with no dropped keypresses
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' abcd' }], 6);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]']);
    assert.equal(st.bareBrs, 0);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' abcd']);

    // 8. Native `beforeinput` deletion (e.g. context menu Delete) is also intercepted cleanly
    await setDoc([{ type: 'text', text: 'a' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 1);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
    });
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' ok']);
    assert.equal(st.bareBrs, 0);

    assert.deepEqual(pageErrors, []);
  },
);
