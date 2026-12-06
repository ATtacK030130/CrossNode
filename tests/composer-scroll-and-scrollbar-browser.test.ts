import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test(
  'composer hides scrollbar when empty, places scrollbar left of action buttons like CCD, and auto-scrolls on paste + Shift+Enter',
  { timeout: 30000 },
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
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { ChatComposer } from ${JSON.stringify(source + '/ui-conversation.tsx')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          function App() {
            const [mode, setMode] = useState('rich');
            const [active, setActive] = useState(true);
            window.setMode = setMode;
            window.setActive = setActive;
            window.sent = [];
            return (
              <div style={{ width: 640, padding: 24, background: 'var(--bg)' }}>
                {mode === 'rich' ? (
                  <ChatComposer
                    key="rich"
                    provider="antigravity"
                    attachmentProjectId="proj-1"
                    inlineQuoteKey="test-composer-scroll-rich"
                    active={active}
                    allowWhileActive={true}
                    placeholder="补充信息…"
                    onStop={() => {}}
                    onSend={async (text) => { window.sent.push(text); return true; }}
                  />
                ) : (
                  <ChatComposer
                    key="plain"
                    provider="codex"
                    attachmentProjectId="proj-1"
                    active={active}
                    allowWhileActive={true}
                    placeholder="补充信息…"
                    onStop={() => {}}
                    onSend={async (text) => { window.sent.push(text); return true; }}
                  />
                )}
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
        '.png': 'dataurl',
        '.jpg': 'dataurl',
        '.webp': 'dataurl',
        '.mp4': 'dataurl',
        '.woff2': 'dataurl',
        '.svg': 'dataurl',
      },
    });
    const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
        return;
      }
      res.setHeader('Content-Type', 'text/html');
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

    const page = await browser.newPage({ viewport: { width: 760, height: 640 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

    // 1) Empty active composer (stop button visible): no phantom scrollbar or overflow.
    const richInput = page.locator('.chat-input.composer-rich-input');
    await richInput.waitFor({ state: 'visible' });
    const emptyMetrics = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>('.chat-composer-box')!;
      const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
      const actions = document.querySelector<HTMLElement>('.chat-composer-actions')!;
      const boxRect = box.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const style = getComputedStyle(input);
      return {
        dataEmpty: input.dataset.empty,
        overflowY: style.overflowY,
        hasEmptySentinel:
          input.childNodes.length === 1 &&
          input.firstChild instanceof HTMLBRElement &&
          input.firstChild.dataset.quoteSentinel === '1',
        scrollHeight: input.scrollHeight,
        clientHeight: input.clientHeight,
        boxHeight: boxRect.height,
        inputRight: inputRect.right,
        actionsLeft: actionsRect.left,
        topInset: inputRect.top - boxRect.top,
        bottomInset: boxRect.bottom - inputRect.bottom,
      };
    });
    assert.equal(emptyMetrics.dataEmpty, '1');
    assert.equal(emptyMetrics.overflowY, 'hidden');
    assert.equal(emptyMetrics.hasEmptySentinel, true);
    assert.equal(
      emptyMetrics.scrollHeight,
      emptyMetrics.clientHeight,
      `empty composer must not overflow vertically: ${JSON.stringify(emptyMetrics)}`,
    );
    assert.ok(
      emptyMetrics.inputRight <= emptyMetrics.actionsLeft - 4,
      `input scroll edge must sit cleanly left of action buttons: ${JSON.stringify(emptyMetrics)}`,
    );
    assert.ok(
      emptyMetrics.topInset >= 5 && emptyMetrics.bottomInset >= 5,
      `input must be inset inside rounded composer border: ${JSON.stringify(emptyMetrics)}`,
    );

    // 2) Paste a large multiline block: composer grows, scrollbar sits left of both buttons, and auto-scrolls to bottom.
    const pastedBlock = Array.from(
      { length: 28 },
      (_, i) => `第${i + 1}行：保留了刚才主角的五官和单侧浅笑，换上参考图里的粉色蝴蝶结和舞台灯光。`,
    ).join('\n');
    await richInput.click();
    await page.evaluate((text) => {
      const el = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, pastedBlock);

    const afterPaste = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>('.chat-composer-box')!;
      const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
      const actions = document.querySelector<HTMLElement>('.chat-composer-actions')!;
      const boxRect = box.getBoundingClientRect();
      const inputRect = input.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      return {
        dataActions: box.dataset.actions,
        scrollHeight: input.scrollHeight,
        clientHeight: input.clientHeight,
        scrollTop: input.scrollTop,
        maxScrollTop: input.scrollHeight - input.clientHeight,
        inputRight: inputRect.right,
        actionsLeft: actionsRect.left,
        topInset: inputRect.top - boxRect.top,
        bottomInset: boxRect.bottom - inputRect.bottom,
      };
    });
    assert.equal(afterPaste.dataActions, '2');
    assert.ok(afterPaste.scrollHeight > afterPaste.clientHeight + 80, 'pasted block should overflow and scroll');
    assert.ok(
      afterPaste.scrollTop >= afterPaste.maxScrollTop - 2,
      `paste should scroll to reveal the end of pasted text: ${JSON.stringify(afterPaste)}`,
    );
    assert.ok(
      afterPaste.inputRight <= afterPaste.actionsLeft - 4,
      `with 2 action buttons, scrollbar edge must still stay left of buttons: ${JSON.stringify(afterPaste)}`,
    );

    // 3) Press Shift+Enter twice at the end: each new blank line expands scrollHeight and auto-scrolls to bottom.
    const prevScrollHeight = afterPaste.scrollHeight;
    await page.keyboard.press('Shift+Enter');
    const afterShiftEnter1 = await page.evaluate(() => {
      const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
      return {
        scrollHeight: input.scrollHeight,
        clientHeight: input.clientHeight,
        scrollTop: input.scrollTop,
        maxScrollTop: input.scrollHeight - input.clientHeight,
      };
    });
    assert.ok(
      afterShiftEnter1.scrollHeight >= prevScrollHeight + 18,
      `Shift+Enter should add a visible blank line: ${JSON.stringify({ prevScrollHeight, afterShiftEnter1 })}`,
    );
    assert.ok(
      afterShiftEnter1.scrollTop >= afterShiftEnter1.maxScrollTop - 2,
      `Shift+Enter must auto-scroll to the newly added trailing blank line: ${JSON.stringify(afterShiftEnter1)}`,
    );

    // Even if the user had scrolled away from the bottom before pressing Shift+Enter at the end, jump to the new line.
    await page.evaluate(() => {
      const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
      input.scrollTop = 0;
    });
    await page.keyboard.press('Shift+Enter');
    const afterShiftEnter2 = await page.evaluate(() => {
      const input = document.querySelector<HTMLElement>('.chat-input.composer-rich-input')!;
      return {
        scrollHeight: input.scrollHeight,
        clientHeight: input.clientHeight,
        scrollTop: input.scrollTop,
        maxScrollTop: input.scrollHeight - input.clientHeight,
      };
    });
    assert.ok(
      afterShiftEnter2.scrollHeight >= afterShiftEnter1.scrollHeight + 18,
      `second Shift+Enter should add another blank line: ${JSON.stringify({ afterShiftEnter1, afterShiftEnter2 })}`,
    );
    assert.ok(
      afterShiftEnter2.scrollTop >= afterShiftEnter2.maxScrollTop - 2,
      `second Shift+Enter must jump back to the bottom blank line: ${JSON.stringify(afterShiftEnter2)}`,
    );

    // Typing after Shift+Enter lands on the new line and stays visible at the bottom.
    await page.keyboard.type('请帮我优化这段提示词');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as any).sent.length === 1);
    const sentRich = await page.evaluate(() => (window as any).sent[0] as string);
    assert.equal(sentRich, pastedBlock + '\n\n请帮我优化这段提示词');

    // 4) Plain <textarea> mode: scrollbar left of buttons, and Shift+Enter at end scrolls to bottom.
    await page.evaluate(() => {
      (window as any).setActive(false);
      (window as any).setMode('plain');
    });
    const textarea = page.locator('textarea.chat-input');
    await textarea.waitFor({ state: 'visible' });
    await textarea.fill(pastedBlock);
    await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('textarea.chat-input')!;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.scrollTop = 0;
    });
    await page.keyboard.press('Shift+Enter');
    await page.waitForTimeout(60);
    const plainAfterShiftEnter = await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('textarea.chat-input')!;
      const actions = document.querySelector<HTMLElement>('.chat-composer-actions')!;
      return {
        valueEndsWithNewline: ta.value.endsWith('\n'),
        scrollHeight: ta.scrollHeight,
        clientHeight: ta.clientHeight,
        scrollTop: ta.scrollTop,
        maxScrollTop: ta.scrollHeight - ta.clientHeight,
        taRight: ta.getBoundingClientRect().right,
        actionsLeft: actions.getBoundingClientRect().left,
      };
    });
    assert.equal(plainAfterShiftEnter.valueEndsWithNewline, true);
    assert.ok(
      plainAfterShiftEnter.scrollTop >= plainAfterShiftEnter.maxScrollTop - 2,
      `plain textarea Shift+Enter should scroll to bottom: ${JSON.stringify(plainAfterShiftEnter)}`,
    );
    assert.ok(
      plainAfterShiftEnter.taRight <= plainAfterShiftEnter.actionsLeft - 4,
      `plain textarea scrollbar edge must sit cleanly left of send button: ${JSON.stringify(plainAfterShiftEnter)}`,
    );

    assert.deepEqual(errors, []);
  },
);
