import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// The real App on the fixture RPC layer of the toolbar test, with one chat whose last turn was cut.
const source = readFileSync('tests/composer-toolbar-switch-browser.test.ts', 'utf8').replaceAll('\r\n', '\n');
let entry = source.slice(source.indexOf('String.raw`') + 11, source.indexOf('`;\n\ntype Frame'));
const swap = (from: string, to: string) => {
  assert.ok(entry.includes(from), 'fixture changed: ' + from);
  entry = entry.replace(from, to);
};
swap("  const dash = id => ({", `
  const query = new URLSearchParams(location.search);
  const recovery = query.get('recovery') === 'none' ? { available: false, reason: 'native_context_unavailable' }
    : { available: true, ...(query.get('reason') ? { reason: query.get('reason') } : {}) };
  Object.assign(chats[0], { status: 'unknown', context_recovery: recovery });
  const cutTurn = { id: 'turn-1', conversation_id: 'chat-a', sequence: 1, kind: 'message', text: '你把codex叫出来', status: 'unknown',
    created_at: now, updated_at: now, attachments: [], error: null, assistant_text: '',
    assistant_output: { version: 1, messages: [], final_message_id: null, status: 'unknown', truncated: false },
    timing: { accepted_at: now, response_completed_at: null, finished_at: null, cleanup_pending: false },
    session: { id: 's-chat-a', provider: 'claude', status: 'unknown', result: null } };
  const dash = id => ({`);
swap("    'conversations.calls.list':", "    'conversations.messages': p => p.conversation_id === 'chat-a' ? [cutTurn] : [],\n    'conversations.calls.list':");
swap('|unread_counts)$/', '|unread_counts|events)$/');

const shots = process.env.INTERRUPTED_SHOTS;

test('an interrupted turn is marked once, and one line above the input says how to go on', { timeout: 120000 }, async (t) => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: entry },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl', '.mp4': 'empty', '.woff': 'dataurl', '.woff2': 'dataurl' },
  });
  const file = (ext: string) => bundle.outputFiles.find((f) => f.path.endsWith(ext))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(file('.js')); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(file('.css')); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html lang="zh-CN" data-locale="zh-CN"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  if (shots) mkdirSync(shots, { recursive: true });

  const open = async (query: string, width: number, theme: 'dark' | 'light') => {
    const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 1.5, colorScheme: theme });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/?${query}#/p/work/sessions/chat-a`);
    await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
    await page.locator('.chat-composer-banners .notice').waitFor();
    await page.locator('.msg-actions .pill').waitFor({ state: 'attached' });
    await page.waitForTimeout(700);
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${theme}-${width}.png` }); };
    return { page, errors, shot };
  };

  for (const [width, theme] of [[1360, 'dark'], [1360, 'light'], [620, 'dark']] as const) {
    await t.test(`resumable ${width}px ${theme}`, async () => {
      const { page, errors, shot } = await open('', width, theme);
      const notice = page.locator('.chat-composer-banners .notice');
      await shot('interrupted');
      assert.equal(await notice.locator('.body').innerText(), '上一轮中断了，直接发消息就能接着聊');
      const layout = () => notice.evaluate((el) => {
        const text = el.querySelector('.body')!.getBoundingClientRect(), button = el.querySelector('button')!.getBoundingClientRect(), box = el.getBoundingClientRect();
        return { height: box.height, apart: button.left >= text.right, inside: button.right <= box.right, overflow: el.scrollWidth > el.clientWidth };
      });
      const before = await layout();
      assert.deepEqual([before.apart, before.inside, before.overflow], [true, true, false]);
      assert.ok(before.height <= 44, 'one line: ' + before.height);

      // The turn carries one mark; nothing else repeats it.
      assert.equal(await page.locator('.chat-turn .notice').count(), 0);
      assert.equal(await page.locator('.msg-actions .pill').innerText(), '已中断');
      for (const text of ['结果未确认', '最终答复尚未确认。', '用时未知'])
        assert.equal(await page.getByText(text, { exact: true }).count(), 0, text);
      assert.equal(await page.locator('.solo-agent-strip .ts-state-text').innerText(), '待命');

      await notice.locator('.notice-hint').hover();
      await page.getByRole('tooltip').waitFor();
      assert.equal(await page.getByRole('tooltip').innerText(), '不会自动重发上一条消息，也不会重做已执行的操作。');
      await shot('hint');

      await notice.getByRole('button', { name: '改用新上下文' }).click();
      assert.equal(await notice.locator('.body').innerText(), '下一条消息从新上下文开始，聊天记录会保留');
      assert.equal((await layout()).height, before.height, 'choosing does not move the input');
      await shot('chosen');
      await notice.getByRole('button', { name: '撤销' }).click();
      assert.equal(await notice.locator('.body').innerText(), '上一轮中断了，直接发消息就能接着聊');
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  await t.test('a context that is really gone keeps the unconfirmed marks and asks for a new one', async () => {
    const { page, errors, shot } = await open('recovery=none', 1360, 'dark');
    await shot('unavailable');
    const notice = page.locator('.chat-composer-banners .notice');
    assert.equal(await notice.locator('.body').innerText(), '之前的上下文接不上了，聊天记录还在');
    assert.match((await notice.getByRole('button', { name: '用新上下文继续' }).getAttribute('class'))!, /primary/);
    assert.equal(await page.locator('.msg-actions .pill').innerText(), '结果未确认');
    assert.equal(await page.locator('.solo-agent-strip .ts-state-text').innerText(), '结果未确认');
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test('a message that may not have arrived is said in the line itself', async () => {
    const { page, shot } = await open('reason=interruption_unclassified', 620, 'light');
    await shot('unconfirmed');
    assert.match(await page.locator('.chat-composer-banners .notice .body').innerText(), /可能没送达/);
    await page.close();
  });
});
