import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

async function openFixture(t: TestContext, contents: string) {
  const browser = await testBrowser(t);
  if (!browser) return null;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://localhost/**', (route) => route.fulfill({ contentType: 'text/html', body: '<html data-locale="zh-CN" data-theme="light"><body style="margin:0"><div id="root" style="padding-top:400px"></div></body></html>' }));
  await page.goto('http://localhost/');
  await page.addStyleTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text });
  return { page, errors };
}

test('an "@" that calls nobody never leaves its menu behind', { timeout: 60000 }, async (t) => {
  const opened = await openFixture(t, `
    import {createRoot} from 'react-dom/client';
    import {ChatComposer} from './packages/workbench/src/ui-conversation.tsx';
    import './packages/workbench/src/styles.css';
    import './packages/workbench/src/styles-chat.css';
    window.sent = [];
    const candidates = () => ['Alpha', 'Beta'].map((name) => ({profile: {id: name, name, provider: 'claude'}, used: false, reusable: false}));
    const props = {mention: {candidates, choose: (profile) => { window.chosen = profile.name; }}, onSend: async (text) => { window.sent.push(text); return true; }};
    createRoot(document.getElementById('root')).render(<>
      <ChatComposer {...props} inlineQuoteKey="rich" />
      <ChatComposer {...props} />
    </>);
  `);
  if (!opened) return;
  const { page, errors } = opened;
  const menu = page.locator('.call-mention-menu');
  const shown = (count: number, why: string) =>
    page.waitForFunction((count) => document.querySelectorAll('.call-mention-menu').length === count, count)
      .catch(() => assert.fail(why));
  // Selection events arrive after the edit; give them two frames before saying nothing changed.
  const settle = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  for (const [kind, selector] of [['rich', '.chat-composer .composer-rich-input'], ['plain', 'textarea.chat-input']] as const) {
    await t.test(kind, async () => {
      const input = page.locator(selector);
      await input.click();

      await page.keyboard.type('把协作者@');
      await shown(1, 'typing "@" opens the menu');
      await page.keyboard.insertText('出来');
      await shown(0, 'text that matches nobody hides it, without needing a space');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      await shown(1, 'deleting back to a match shows it again');
      await page.keyboard.type('al');
      await settle();
      assert.equal(await menu.getByRole('option').count(), 1, 'typing filters');

      await page.keyboard.press('Home');
      await shown(0, 'moving the caret away closes it');
      await page.keyboard.press('End');
      await settle();
      assert.equal(await menu.count(), 0, 'and coming back does not reopen it');

      await page.keyboard.insertText('，我不用');
      await page.keyboard.type('@');
      await shown(1, 'a second "@" opens the menu');
      await page.keyboard.insertText('了');
      await shown(0, 'hidden again');
      await page.keyboard.type('@');
      await shown(1, 'also right after an "@" that named nobody');
      await page.keyboard.insertText('算了');
      await shown(0, 'hidden before sending');
      await page.evaluate(() => { (window as any).sent.length = 0; });
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => (window as any).sent.length === 1);
      assert.deepEqual(await page.evaluate(() => (window as any).sent), ['把协作者@al，我不用@了@算了'], 'Enter sends instead of being swallowed');

      await input.click();
      await page.keyboard.type('@be');
      await shown(1, 'the menu still works afterwards');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => (window as any).chosen), 'Beta');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Delete');
    });
  }
  assert.deepEqual(errors, []);
});

test('the composer keeps its shape while the capsule code loads, and shows no loading state once preloaded', { timeout: 60000 }, async (t) => {
  const opened = await openFixture(t, `
    import {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ChatComposer} from './packages/workbench/src/ui-conversation.tsx';
    import {CallTargetChips} from './packages/workbench/src/ui-agent-call.tsx';
    import {CallTargetsPlaceholder} from './packages/workbench/src/ui-call-targets-placeholder.tsx';
    import {lazyView} from './packages/workbench/src/ui-lazy-view.tsx';
    import './packages/workbench/src/styles.css';
    import './packages/workbench/src/styles-chat.css';
    import './packages/workbench/src/styles-redesign.css';
    window.fetch = async () => new Response(new ReadableStream({start() {}}));
    const gate = new Promise((open) => { window.openGate = open; });
    const options = {fallback: ({seats}) => <CallTargetsPlaceholder seats={seats} />};
    const Slow = lazyView(async () => { await gate; return {default: CallTargetChips}; }, options);
    const Warm = lazyView(async () => ({default: CallTargetChips}), options);
    Warm.preload();
    const seat = (text) => ({key: 'seat', profile: {id: 'c', name: 'Codex', provider: 'codex'}, model: null, modelProvider: null, effort: null, permissionMode: 'full_access', text, reusesContext: false});
    function App() {
      const [state, setState] = useState(null);
      window.show = (kind, text) => setState(kind && {kind, text});
      const View = state?.kind === 'slow' ? Slow : Warm;
      return <ChatComposer attachmentProjectId='work' draftKey='main' onSend={async () => true}
        targets={state ? <View projectId='work' conversationId='chat' seats={[seat(state.text)]} onUpdateSeat={() => {}} onRemoveSeat={() => {}} /> : null} />;
    }
    createRoot(document.getElementById('root')).render(<App />);
  `);
  if (!opened) return;
  const { page, errors } = opened;
  await page.locator('.chat-composer-box').waitFor();
  const size = () => page.evaluate(() => {
    const composer = document.querySelector('.chat-composer-box')!.getBoundingClientRect();
    const capsule = document.querySelector('.call-seg')!.getBoundingClientRect();
    return [composer.height, capsule.height, Math.round(capsule.width)];
  });

  await page.evaluate(() => {
    const seen: string[] = (window as any).seen = [];
    new MutationObserver(() => {
      if (document.querySelector('.boot-stage')) seen.push('stage');
      if (document.querySelector('.call-targets[aria-busy]')) seen.push('placeholder');
    }).observe(document.body, { subtree: true, childList: true });
  });
  await page.evaluate(() => (window as any).show('warm', ''));
  await page.locator('textarea.call-target-input').waitFor();
  const real = await size();
  assert.deepEqual(await page.evaluate(() => (window as any).seen), [], 'preloaded capsules appear at once');

  await page.evaluate(() => (window as any).show(null));
  await page.locator('.call-seg').waitFor({ state: 'detached' });
  await page.evaluate(() => (window as any).show('slow', ''));
  await page.locator('.call-targets[aria-busy]').waitFor();
  assert.deepEqual(await size(), real, 'the placeholder is as large as the capsule');
  assert.ok(!(await page.evaluate(() => (window as any).seen)).includes('stage'), 'no loading stage inside the composer');
  await page.evaluate(() => (window as any).openGate());
  await page.locator('textarea.call-target-input').waitFor();
  assert.deepEqual(await size(), real);
  assert.deepEqual(errors, []);
});
