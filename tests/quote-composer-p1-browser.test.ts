import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import {
  COMPOSER_SEGMENTS_MIME,
  mentionQuoteItem,
  parseComposerMention,
  type ComposerQuoteItem,
  type ComposerSegment,
} from '../packages/workbench/src/lib-quote.ts';
import { testBrowser } from './helpers/browser.ts';

const Q1: ComposerQuoteItem = {
  id: 'q1',
  text: '第一段引用内容',
};
const Q2: ComposerQuoteItem = {
  id: 'q2',
  text: '第二段引用内容',
};
const M1: ComposerQuoteItem = mentionQuoteItem('m1', {
  profileId: 'p-claude',
  provider: 'claude',
  name: 'Claude',
  model: 'claude-opus-4-7',
  modelProvider: 'anthropic',
  effort: 'high',
});

test('parseComposerMention validates and preserves mention metadata', () => {
  assert.deepEqual(
    parseComposerMention({
      profileId: 'p1',
      provider: 'claude',
      name: 'Claude',
      model: 'claude-opus-4-7',
      modelProvider: null,
      effort: 'high',
      extraIgnored: true,
    }),
    {
      profileId: 'p1',
      provider: 'claude',
      name: 'Claude',
      model: 'claude-opus-4-7',
      modelProvider: null,
      effort: 'high',
    },
  );
  assert.equal(parseComposerMention(null), null);
  assert.equal(parseComposerMention({ profileId: '', provider: 'claude', name: 'Claude' }), null);
  assert.equal(parseComposerMention({ profileId: 'p1', provider: 'claude' }), null);
});

test(
  'InlineQuoteInput P1: arrow traversal across newline+token, selection collapse, mention clipboard, undo/redo, sentinel cleanup, and IME sync',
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
            const [scope, setScope] = useState('s0');
            const ref = useRef(null);
            window.__setSegments = (next, nextScope) => {
              window.__docVersion = (window.__docVersion || 0) + 1;
              if (nextScope !== undefined) setScope(nextScope);
              setSegments(next);
              return window.__docVersion;
            };
            window.__getSegments = () => segments;
            window.__ref = ref;
            React.useLayoutEffect(() => {
              window.__renderedVersion = window.__docVersion || 0;
            }, [segments, scope]);
            return (
              <div className="chat-composer chat-composer-split" style={{ width: 640, padding: 24 }}>
                <div className="chat-composer-box">
                  <div className="chat-input-row" data-has-attach="0" data-has-quote="0">
                    <InlineQuoteInput
                      ref={ref}
                      segments={segments}
                      historyScopeKey={scope}
                      onChange={(next) => setSegments(next)}
                      onMentionClick={() => {}}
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

    let scopeSeq = 1;
    const setDoc = async (segments: ComposerSegment[], focusOffset?: number, freshScope = true) => {
      const nextScope = freshScope ? `s${scopeSeq++}` : undefined;
      const targetVersion = await page.evaluate(
        ([next, sc]) => (window as any).__setSegments(next, sc),
        [segments, nextScope] as const,
      );
      await page.waitForFunction((v) => (window as any).__renderedVersion >= v, targetVersion);
      if (focusOffset !== undefined) {
        await page.evaluate((pos) => (window as any).__ref.current.focus(pos), focusOffset);
      }
    };

    const readState = () =>
      page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
        const segments = (window as any).__getSegments() as ComposerSegment[];
        return {
          dataEmpty: el.dataset.empty,
          caret: (window as any).__ref.current.getSelectionRange(),
          segments,
          summary: segments.map((s) =>
            s.type === 'text' ? s.text : `[${s.quote.mention ? 'M' : 'Q'}:${s.quote.id}]`,
          ),
          mentionDomCount: el.querySelectorAll('.composer-mention-inline').length,
          quoteDomCount: el.querySelectorAll('.composer-quote-inline').length,
          sentinelCount: el.querySelectorAll('br[data-quote-sentinel="1"]').length,
        };
      });

    const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
    const redoKey = process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y';

    // P1 #4: ArrowRight & ArrowLeft across `\n` before/after atomic tokens never skip the pre-token offset
    await setDoc(
      [{ type: 'quote', quote: Q1 }, { type: 'text', text: '\n' }, { type: 'quote', quote: Q2 }, { type: 'text', text: ' ok' }],
      0,
    );
    await page.keyboard.press('ArrowRight');
    assert.deepEqual((await readState()).caret, { start: 1, end: 1 });
    await page.keyboard.press('ArrowRight');
    assert.deepEqual((await readState()).caret, { start: 2, end: 2 }, 'ArrowRight across \\n must land BEFORE Q2');
    await page.keyboard.press('ArrowRight');
    assert.deepEqual((await readState()).caret, { start: 3, end: 3 });
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual((await readState()).caret, { start: 2, end: 2 });
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual((await readState()).caret, { start: 1, end: 1 });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('xy');
    assert.deepEqual((await readState()).summary, ['[Q:q1]', '\nxy', '[Q:q2]', ' ok']);

    // Shift+ArrowRight from offset 0 on `\n[Q1] ok` selects ONLY `\n` (0..1), not `\n[Q1]`
    await setDoc([{ type: 'text', text: '\n' }, { type: 'quote', quote: Q1 }, { type: 'text', text: ' ok' }], 0);
    await page.keyboard.press('Shift+ArrowRight');
    assert.deepEqual((await readState()).caret, { start: 0, end: 1 });

    // P1 #5: Unmodified ArrowLeft/ArrowRight on non-collapsed selection collapses to start/end edge
    await setDoc([{ type: 'text', text: 'abc' }, { type: 'quote', quote: Q1 }, { type: 'text', text: 'def' }]);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      const s = window.getSelection()!;
      s.setBaseAndExtent(el.childNodes[0]!, 0, el.childNodes[2]!, 0); // anchor=0, focus=4 ("abc[Q1]")
    });
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual((await readState()).caret, { start: 0, end: 0 }, 'ArrowLeft collapses to selection start');

    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      const s = window.getSelection()!;
      s.setBaseAndExtent(el.childNodes[2]!, 3, el, 1); // reverse anchor=7, focus=3 ("[Q1]def")
    });
    await page.keyboard.press('ArrowRight');
    assert.deepEqual((await readState()).caret, { start: 7, end: 7 }, 'ArrowRight collapses to selection end');

    // P1 #6: Copy & Paste of `@Agent` mention preserves full mention metadata and renders as mention pill
    await setDoc([{ type: 'text', text: ' ' }, { type: 'quote', quote: M1 }, { type: 'text', text: ' hi' }]);
    await page.evaluate(() => (window as any).__ref.current.focusEnd());
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    const copied = await page.evaluate((mime) => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      const dt = new DataTransfer();
      el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return { plain: dt.getData('text/plain'), custom: dt.getData(mime) };
    }, COMPOSER_SEGMENTS_MIME);
    assert.equal(copied.plain, ' @Claude hi');
    await setDoc([], 0);
    await page.evaluate(
      ([mime, payload]) => {
        const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
        const dt = new DataTransfer();
        dt.setData('text/plain', payload.plain);
        dt.setData(mime, payload.custom);
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      },
      [COMPOSER_SEGMENTS_MIME, copied] as const,
    );
    let st = await readState();
    assert.equal(st.mentionDomCount, 1, 'Pasted mention must remain a mention pill');
    assert.equal(st.quoteDomCount, 0, 'Pasted mention must NOT turn into a quote span');
    const pastedMention = st.segments.find((s) => s.type === 'quote')?.quote.mention;
    assert.deepEqual(pastedMention, M1.mention);

    // P1 #7a: Undo restores exact PRE-edit caret position (not post-edit offset)
    await setDoc([{ type: 'text', text: 'hello' }], 2); // he|llo
    await page.keyboard.type('XYZ');
    assert.deepEqual((await readState()).caret, { start: 5, end: 5 });
    await page.keyboard.press(undoKey);
    st = await readState();
    assert.deepEqual(st.summary, ['hello']);
    assert.deepEqual(st.caret, { start: 2, end: 2 }, 'Undo must restore pre-edit caret 2');
    await page.keyboard.press(redoKey);
    assert.deepEqual((await readState()).summary, ['heXYZllo']);

    // P1 #7b: CJK IME commit records a clean Undo checkpoint to pre-composition state
    await setDoc([{ type: 'quote', quote: Q1 }, { type: 'text', text: ' ' }], 2);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await page.keyboard.insertText('测试');
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '测试' }));
    });
    assert.deepEqual((await readState()).summary, ['[Q:q1]', ' 测试']);
    await page.keyboard.press(undoKey);
    st = await readState();
    assert.deepEqual(st.summary, ['[Q:q1]', ' '], 'Ctrl+Z after IME commit must restore pre-composition state');
    assert.deepEqual(st.caret, { start: 2, end: 2 });

    // P1 #7d: Ctrl+Z when undo stack is empty does NOT fall through to native browser undo
    await page.keyboard.press(undoKey);
    assert.deepEqual((await readState()).summary, ['[Q:q1]', ' ']);

    // Native beforeinput historyRedo restores IME commit cleanly
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyRedo', bubbles: true, cancelable: true }));
    });
    assert.deepEqual((await readState()).summary, ['[Q:q1]', ' 测试']);

    // P1 #8: Displaced sentinel `<br data-quote-sentinel="1">` before text is cleaned up & never traps focusEnd()
    await setDoc([{ type: 'text', text: 'abc' }], 3);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      const br = document.createElement('br');
      br.dataset.quoteSentinel = '1';
      el.prepend(br);
    });
    await page.waitForTimeout(30);
    st = await readState();
    assert.equal(st.sentinelCount, 0, 'MutationObserver + sync must purge displaced non-trailing sentinel <br>');
    await page.evaluate(() => (window as any).__ref.current.focusEnd());
    assert.deepEqual((await readState()).caret, { start: 3, end: 3 });

    // P1 #9: Empty editor -> IME cancel AND IME blur restore `data-empty="1"`
    await setDoc([], 0);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });
    assert.equal((await readState()).dataEmpty, '1', 'IME cancel on empty editor must restore data-empty="1"');

    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.blur();
    });
    assert.equal((await readState()).dataEmpty, '1', 'Blur during IME on empty editor must restore data-empty="1"');

    // P1 #10a: External segments replacement arriving mid-composition is preserved on compositionend
    await setDoc([{ type: 'text', text: 'old' }], 3);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await setDoc([{ type: 'text', text: 'external-draft' }], undefined, false);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼' }));
    });
    st = await readState();
    assert.deepEqual(st.summary, ['external-draft'], 'Stale pre-composition DOM must not overwrite external draft');

    // P1 #10b: External `insertQuote` arriving mid-composition + IME commit preserves both quote and committed text
    await setDoc([{ type: 'text', text: 'hi ' }], 3);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await page.evaluate((q) => (window as any).__ref.current.insertQuote(q), Q2);
    await page.waitForTimeout(30);
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.composer-rich-input')!;
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '世界' }));
    });
    st = await readState();
    assert.deepEqual(st.summary, ['hi ', '[Q:q2]', '世界']);

    assert.deepEqual(pageErrors, []);
  },
);

test(
  'ChatComposer P1 #7c: slash chip transition resets history scope (no duplicate /cmd prefix on Ctrl+Z) and mention menu pick is undoable',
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
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};

          window.__sent = [];
          const slashCommands = [
            { name: 'plan', description: 'Plan mode', acceptsArgument: true, stageArgument: true },
          ];
          const inlineMention = {
            candidates: () => [{
              profile: { id: 'p-alpha', name: 'Alpha', provider: 'claude' },
              used: false,
              reusable: false,
            }],
          };
          createRoot(document.getElementById('root')).render(
            <div style={{ width: 640, padding: 24 }}>
              <ChatComposer
                provider="antigravity"
                inlineQuoteKey="p1-slash-undo-test"
                slashCommands={slashCommands}
                inlineMention={inlineMention}
                onSend={async (text) => { window.__sent.push(text); return true; }}
              />
            </div>,
          );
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
    const chip = page.locator('.chat-slash-chip');
    const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';

    // 1) Slash chip transition: typing `/plan migrate` -> Tab -> type ` now` -> Ctrl+Z never duplicates `/plan`
    await rich.click();
    await page.keyboard.type('/plan migrate');
    await chip.waitFor({ state: 'visible' });
    assert.equal((await rich.textContent())?.trim(), 'migrate');
    await page.keyboard.press(undoKey);
    const afterFirstUndo = (await rich.textContent()) ?? '';
    assert.doesNotMatch(afterFirstUndo, /\/plan/, `Ctrl+Z inside slash chip must never resurrect /plan prefix: ${JSON.stringify(afterFirstUndo)}`);

    // Clear chip and test @Agent mention pick -> Ctrl+Z undo
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.press('Backspace');
    if (await chip.count()) {
      await page.keyboard.press('Backspace'); // dismiss chip
    }
    await chip.waitFor({ state: 'detached' });
    // Let dismissSlashChip's rAF focus(0) settle before typing @
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    await page.keyboard.type('@al');
    const menu = page.locator('.call-mention-menu');
    await menu.waitFor({ state: 'visible' });
    await menu.getByText('Alpha', { exact: true }).click();
    await rich.locator('.composer-mention-inline').waitFor({ state: 'visible' });
    await page.keyboard.press(undoKey);
    assert.equal(await rich.locator('.composer-mention-inline').count(), 0, 'Ctrl+Z must undo MentionMenu insertion');
    assert.equal(await rich.textContent(), '@al');

    assert.deepEqual(pageErrors, []);
  },
);
