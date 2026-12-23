import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('Enter, Ctrl+Enter, ArrowUp and Escape drive the queue the way Claude Code does', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {ChatComposer} from './packages/workbench/src/ui-conversation.tsx';
      import './packages/workbench/src/styles.css';
      import './packages/workbench/src/styles-chat.css';
      const log = window.log = [];
      window.accept = true;
      window.returned = [];
      function Fixture() {
        const [state, setState] = useState({active: true, waiting: 2, menu: false});
        window.setFixture = (next) => setState((current) => ({...current, ...next}));
        const shared = {active: state.active, allowWhileActive: true, activeSendBehavior: 'auto', waitingCount: state.waiting,
          slashCommands: [{name: 'status', description: 'Status', run: () => {}}],
          onSend: async (text, ids, mentions, files, mode) => {log.push('send:' + mode + ':' + text); return window.accept},
          onSendAll: async () => {log.push('all')},
          onTakeBackQueued: async () => {log.push('take'); return window.returned},
          onInterrupt: () => {log.push('interrupt')}, onStop: () => {log.push('stop')}};
        return <div style={{width: 420}}>
          <ChatComposer {...shared} inlineQuoteKey='queue-keys' />
          <ChatComposer {...shared} />
          {state.menu ? <div role='menu'>open</div> : null}
        </div>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const page = await browser.newPage();
  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://localhost/');
  await page.addStyleTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text });
  const rich = page.locator('.chat-composer .composer-rich-input');
  const plain = page.locator('textarea.chat-input');
  await rich.waitFor();
  const take = () => page.evaluate(() => (window as any).log.splice(0) as string[]);
  const until = async (count: number) => {
    await page.waitForFunction((count) => (window as any).log.length >= count, count);
    await page.waitForTimeout(50);
    return take();
  };
  const setFixture = (next: object) => page.evaluate((next) => (window as any).setFixture(next), next);
  const setReturned = (texts: string[]) => page.evaluate((texts) => {
    (window as any).returned = texts.map((text) => ({ text, attachments: [] }));
  }, texts);
  const type = async (input: typeof rich, text: string) => {
    await input.focus();
    await page.keyboard.insertText(text);
  };

  for (const [name, input] of [['rich', rich], ['plain', plain]] as const) await t.test(name, async () => {
    const value = () => name === 'plain' ? (input as typeof plain).inputValue() : input.evaluate((node) => (node as HTMLElement).innerText.trimEnd());
    await setFixture({ active: true, waiting: 2, menu: false });

    await type(input, 'first');
    await input.press('Enter');
    assert.deepEqual(await until(1), ['send:auto:first']);

    // The draft joins the queue behind the others before everything leaves.
    await type(input, 'last');
    await input.press('Control+Enter');
    assert.deepEqual(await until(2), ['send:queue:last', 'all']);
    await input.press('Control+Enter');
    assert.deepEqual(await until(1), ['all'], 'an empty box still sends what is waiting');
    await setFixture({ waiting: 0 });
    await input.press('Control+Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(await take(), [], 'nothing waiting, nothing to send');
    await page.evaluate(() => { (window as any).accept = false; });
    await type(input, 'kept');
    await input.press('Control+Enter');
    assert.deepEqual(await until(1), ['send:queue:kept'], 'a draft that failed to queue holds the rest back');
    assert.equal(await value(), 'kept');
    await page.evaluate(() => { (window as any).accept = true; });
    await input.press('Control+a');
    await input.press('Delete');

    // ArrowUp returns the queue ahead of the draft, but only from the first row.
    await setFixture({ waiting: 2 });
    await setReturned(['one', 'two']);
    await input.press('ArrowUp');
    assert.deepEqual(await until(1), ['take']);
    await page.waitForTimeout(50);
    assert.equal(await value(), 'one\ntwo');
    await setReturned(['zero']);
    await input.press('Control+End');
    await input.press('ArrowUp');
    await page.waitForTimeout(100);
    assert.deepEqual(await take(), [], 'from the second row it only moves the caret');
    await input.press('Control+Home');
    await input.press('ArrowUp');
    assert.deepEqual(await until(1), ['take']);
    await page.waitForTimeout(50);
    assert.equal(await value(), 'zero\none\ntwo');

    // Escape interrupts and leaves the draft alone.
    await input.press('Escape');
    assert.deepEqual(await until(1), ['interrupt']);
    assert.equal(await value(), 'zero\none\ntwo');
    await setFixture({ menu: true });
    await input.press('Escape');
    await setFixture({ menu: false });
    await input.dispatchEvent('compositionstart');
    await input.press('Escape');
    await input.dispatchEvent('compositionend');
    await input.press('Escape');
    await page.waitForTimeout(100);
    assert.deepEqual(await take(), [], 'menus and IME candidates keep Escape for themselves');
    await input.press('Escape');
    assert.deepEqual(await until(1), ['interrupt']);
    await input.press('Control+a');
    await input.press('Delete');
    await input.pressSequentially('/');
    await page.locator('.chat-slash-menu').waitFor();
    await input.press('Escape');
    await page.locator('.chat-slash-menu').waitFor({ state: 'detached' });
    assert.deepEqual(await take(), [], 'the first Escape closes the command menu');
    await input.press('Escape');
    assert.deepEqual(await until(1), ['interrupt']);
    await input.press('Control+a');
    await input.press('Delete');
  });
});
