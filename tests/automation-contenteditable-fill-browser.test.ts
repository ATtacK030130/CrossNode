import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { executeBrowserStep, type BrowserActionExecutionContext } from '../packages/coordinator/src/browser-actions.ts';
import { testBrowser } from './helpers/browser.ts';

function createStubObserver(): BrowserActionExecutionContext['observer'] {
  return {
    getPendingDialog: () => undefined,
    onDialogOpened: () => () => {},
    resolveDialog: async () => {},
  } as unknown as BrowserActionExecutionContext['observer'];
}

const stubAx = {} as BrowserActionExecutionContext['ax'];

test('Crossnode rich composer reconciles direct DOM mutations without input event so send button appears immediately', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { ChatComposer } from './packages/workbench/src/ui-conversation.tsx';
        import './packages/workbench/src/styles-chat.css';
        window.__sent = [];
        createRoot(document.getElementById('root')).render(
          <ChatComposer
            inlineQuoteKey="automation-sync-test"
            onSend={async (text) => { window.__sent.push(text); return true; }}
          />
        );
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff2': 'empty' },
  });

  const page = await browser.newPage();
  await page.route('http://localhost/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://localhost/');
  await page.addStyleTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text });

  const rich = page.locator('.chat-composer .composer-rich-input');
  const sendButton = page.locator('button.chat-send:not(.chat-stop)');
  await rich.waitFor();
  assert.equal(await sendButton.count(), 0, 'Send button starts hidden when composer is empty');

  // Direct DOM write with NO input event (simulating UIA / script / extension automation).
  await rich.evaluate((el) => {
    el.textContent = '自动化写入的施工内容';
  });
  await sendButton.waitFor({ state: 'visible', timeout: 3000 });
  await sendButton.click();

  const sent = await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent);
  assert.deepEqual(sent, ['自动化写入的施工内容']);
  assert.equal(await sendButton.count(), 0, 'Send button hides again after submission clears draft');

  // Clearing DOM directly without an input event should also reconcile back to empty.
  await rich.evaluate((el) => {
    el.textContent = '临时内容';
  });
  await sendButton.waitFor({ state: 'visible', timeout: 3000 });
  await rich.evaluate((el) => {
    el.textContent = '';
  });
  await sendButton.waitFor({ state: 'detached', timeout: 3000 });

  // During IME composition, MutationObserver must stay hands-off until compositionend.
  await rich.focus();
  await rich.dispatchEvent('compositionstart');
  await rich.evaluate((el) => {
    el.textContent = 'pin';
  });
  await page.waitForTimeout(50);
  assert.equal(await sendButton.count(), 0, 'Observer must not sync mid-composition');
  await rich.evaluate((el) => {
    el.textContent = '拼';
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼' }));
  });
  await sendButton.waitFor({ state: 'visible', timeout: 3000 });
});

test('browser_action fill wakes key-gated contentEditable editors (ASCII, CJK, multiline, maxLength, clear) without premature submit', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const page = await browser.newPage();
  await page.setContent(`<!doctype html>
    <html><body>
      <div id="editor" contenteditable="true" role="textbox" style="min-height:40px;border:1px solid #999;"></div>
      <div id="actions"></div>
      <div id="capped" contenteditable="true" role="textbox" style="min-height:40px;border:1px solid #999;"></div>
      <input id="plain" type="text" />
      <script>
        window.__prematureSubmits = 0;
        window.__submitted = [];
        const editor = document.getElementById('editor');
        const actions = document.getElementById('actions');
        let lastContent = '';
        let dirtyWithoutKey = false;

        function renderSend(visible) {
          if (visible && !document.getElementById('send-btn')) {
            const btn = document.createElement('button');
            btn.id = 'send-btn';
            btn.textContent = 'Send';
            btn.onclick = () => {
              window.__submitted.push(editor.innerText.trim());
              editor.textContent = '';
              lastContent = '';
              renderSend(false);
            };
            actions.appendChild(btn);
          } else if (!visible) {
            document.getElementById('send-btn')?.remove();
          }
        }

        // Simulate rich-text editors where send-button visibility only reconciles after a real keyup.
        editor.addEventListener('input', () => {
          const text = editor.innerText.replace(/\\u200B/g, '');
          if (text !== lastContent) dirtyWithoutKey = true;
        });
        editor.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            window.__prematureSubmits += 1;
          }
        });
        editor.addEventListener('keyup', () => {
          const text = editor.innerText.replace(/\\u200B/g, '').trim();
          lastContent = text;
          dirtyWithoutKey = false;
          renderSend(text.length > 0);
        });

        // Simulate a max-length bounded contentEditable (max 4 chars).
        const capped = document.getElementById('capped');
        capped.addEventListener('beforeinput', (e) => {
          if (e.inputType === 'insertText' && e.data) {
            const current = capped.innerText.replace(/\\r?\\n/g, '');
            if (current.length + e.data.length > 4) {
              e.preventDefault();
            }
          }
        });
      </script>
    </body></html>`);

  const ctx = {
    page,
    ax: stubAx,
    observer: createStubObserver(),
    docEpoch: () => 1,
  };

  // 1. ASCII tail
  await executeBrowserStep(ctx, { action: 'fill', selector: '#editor', value: 'Build ready!' });
  assert.equal((await page.locator('#editor').innerText()).trim(), 'Build ready!');
  assert.equal(await page.locator('#send-btn').count(), 1, 'ASCII fill must mount key-gated send button');

  // 2. Replace with CJK punctuation tail (previously relied on Input.insertText with zero keyup)
  await executeBrowserStep(ctx, { action: 'fill', selector: '#editor', value: '请帮我自动化施工。' });
  assert.equal((await page.locator('#editor').innerText()).trim(), '请帮我自动化施工。');
  assert.equal(await page.locator('#send-btn').count(), 1, 'CJK fill must mount key-gated send button');

  // 3. Replace with multiline CJK text — must use Shift+Enter without triggering Enter submit
  await executeBrowserStep(ctx, { action: 'fill', selector: '#editor', value: '第一行内容\n第二行收尾。' });
  const multilineText = (await page.locator('#editor').innerText()).replace(/\r\n/g, '\n').trim();
  assert.equal(multilineText, '第一行内容\n第二行收尾。');
  assert.equal(await page.evaluate(() => (window as unknown as { __prematureSubmits: number }).__prematureSubmits), 0);
  assert.equal(await page.locator('#send-btn').count(), 1, 'Multiline CJK fill must mount key-gated send button');

  // Click the mounted send button to confirm end-to-end flow succeeds.
  await page.locator('#send-btn').click();
  assert.deepEqual(
    await page.evaluate(() => (window as unknown as { __submitted: string[] }).__submitted),
    ['第一行内容\n第二行收尾。'],
  );

  // 4. Max-length bounded CJK editor must not lose its last character during keystroke probe.
  await executeBrowserStep(ctx, { action: 'fill', selector: '#capped', value: '你好世界' });
  assert.equal((await page.locator('#capped').innerText()).replace(/\r?\n/g, ''), '你好世界');

  // 5. Explicit empty fill clears contentEditable and hides send button.
  await executeBrowserStep(ctx, { action: 'fill', selector: '#editor', value: '待清空' });
  assert.equal(await page.locator('#send-btn').count(), 1);
  await executeBrowserStep(ctx, { action: 'fill', selector: '#editor', value: '' });
  assert.equal((await page.locator('#editor').innerText()).replace(/\r?\n/g, ''), '');
  assert.equal(await page.locator('#send-btn').count(), 0);

  // 6. Standard <input> keeps working normally.
  await executeBrowserStep(ctx, { action: 'fill', selector: '#plain', value: 'normal-input' });
  assert.equal(await page.locator('#plain').inputValue(), 'normal-input');
});
