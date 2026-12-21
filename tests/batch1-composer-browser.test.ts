import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('#46 a long goal shares a narrow footer with actions, plan, queue and composer', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1360, height: 800 } });
  await page.setContent(`<div class="split-workspace-shell" data-split="1"><div class="chat-foot">
    <div class="chat-column stack">
      <div class="chat-plan-dock">Plan</div><div class="chat-queue">Queue</div>
      <div class="session-goal"><svg width="16" height="16"></svg>
        <div class="session-goal-main">
          <div class="session-goal-heading"><strong>Paused</strong><span>Crossnode compatibility</span><span>10 turns / 100</span></div>
          <details><summary>${'x'.repeat(500)}</summary><div class="session-goal-detail">${'y'.repeat(500)}</div></details>
        </div>
        <div class="session-goal-actions"><button>Continue</button><button>Stop</button></div>
      </div>
      <form class="chat-composer">Composer</form>
    </div></div></div>`);
  for (const name of ['styles', 'styles-chat', 'styles-session-controls', 'styles-split-workspace']) {
    await page.addStyleTag({ content: await readFile(`packages/workbench/src/${name}.css`, 'utf8') });
  }
  for (const width of [320, 400, 760]) {
    const overflow = await page.locator('.chat-foot').evaluate((foot, width) => {
      foot.style.width = `${width}px`;
      foot.querySelector('details')!.open = true;
      const heading = foot.querySelector('.session-goal-heading')!;
      return { footer: foot.scrollWidth - foot.clientWidth, heading: heading.scrollWidth - heading.clientWidth };
    }, width);
    assert.deepEqual(overflow, { footer: 0, heading: 0 }, `pane ${width}px: ${JSON.stringify(overflow)}`);
  }
});

test('#45 IME commits and plain paste summon at the model caret, not during composition', async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import {ChatComposer} from './packages/workbench/src/ui-conversation.tsx';
      import {InlineQuoteInput} from './packages/workbench/src/ui-quote-composer.tsx';
      import './packages/workbench/src/styles-chat.css';
      const inlineMention = {candidates: () => ['Alpha', 'Beta'].map(name => ({
        profile: {id: name, name, provider: 'claude'}, used: false, reusable: false,
      }))};
      const props = {inlineMention, onSend: async () => true};
      createRoot(document.getElementById('root')).render(<>
        <ChatComposer {...props} inlineQuoteKey="test-rich" />
        <ChatComposer {...props} />
        <InlineQuoteInput ariaLabel="At limit" segments={[{type:'text', text:'界'}]} maxLength={1}
          onChange={() => {}} onTextEdited={({element}) => {element.dataset.edited = 'yes'}} />
      </>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff2': 'empty' },
  });
  const page = await browser.newPage();
  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://localhost/');
  await page.addStyleTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text });
  const rich = page.locator('.chat-composer .composer-rich-input');
  const plain = page.locator('textarea.chat-input');
  const menu = page.locator('.call-mention-menu');
  const commit = (input: typeof plain, data: string) => input.evaluate((root, data) => {
    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }));
  }, data);
  const paste = (text: string) => rich.evaluate((root, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await rich.focus();
  await paste('name@example.org');
  assert.equal(await menu.count(), 0);
  await rich.press('Control+a');
  await paste('@');
  await menu.getByText('Alpha', { exact: true }).click();
  const pills = rich.locator('.composer-mention-inline');
  assert.equal(await pills.count(), 1);
  await rich.press('End');
  await rich.dispatchEvent('compositionstart');
  await page.keyboard.insertText('＠');
  assert.equal(await menu.count(), 0);
  await commit(rich, '＠');
  assert.equal(await menu.getByRole('option').count(), 2, `IME commit: ${await rich.innerHTML()}`);
  await rich.dispatchEvent('input', { data: '＠' });
  assert.equal(await menu.getByRole('option').count(), 2, 'unchanged trailing input');
  await paste('be');
  assert.equal(await menu.getByRole('option').count(), 1, `filtered: ${await rich.innerHTML()}`);
  await menu.getByText('Beta', { exact: true }).click();
  assert.equal(await pills.count(), 2);
  assert.doesNotMatch(await rich.innerText(), /＠be/);

  await plain.focus();
  await plain.dispatchEvent('compositionstart');
  await page.keyboard.insertText('@');
  assert.equal(await menu.count(), 0);
  await commit(plain, '@');
  await menu.waitFor();
  await plain.press('Escape');
  await plain.fill('替换');
  await plain.selectText();
  await plain.dispatchEvent('compositionstart');
  await page.keyboard.insertText('＠');
  assert.equal(await plain.inputValue(), '＠');
  assert.equal(await plain.evaluate((el) => (el as HTMLTextAreaElement).selectionStart), 1);
  await commit(plain, '＠');
  assert.equal(await menu.getByRole('option').count(), 2, 'replacement commit');
  await menu.getByText('Alpha', { exact: true }).click();
  assert.equal(await plain.inputValue(), '@Alpha ');
  await plain.fill('');
  await plain.fill('@x');
  await plain.press('Backspace');
  assert.equal(await plain.inputValue(), '@');
  assert.equal(await menu.count(), 0, 'deleting after @ is not an insertion');
  await plain.fill('');
  await plain.dispatchEvent('compositionstart');
  await commit(plain, '');
  assert.equal(await menu.count(), 0);
  await plain.dispatchEvent('compositionstart');
  await commit(plain, '@');
  await page.keyboard.insertText('@');
  await menu.waitFor();

  const full = page.getByRole('textbox', { name: 'At limit' });
  await full.press('End');
  await full.dispatchEvent('compositionstart');
  await page.keyboard.insertText('@');
  await commit(full, '@');
  assert.equal(await full.textContent(), '界');
  assert.equal(await full.getAttribute('data-edited'), null);
});
