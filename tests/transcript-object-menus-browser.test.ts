import { test } from 'node:test';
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
        import '${source}/styles-theme.css';
        import { useContextMenuState } from '${source}/ui-context-menu.tsx';
        import { ConversationInterjections } from '${source}/ui-conversation-interjections.tsx';
        import { openAttachMenu } from '${source}/ui-conversation.tsx';
        import { ReplyActionsContext } from '${source}/ui-file-refs.tsx';
        import { Markdown } from '${source}/ui-markdown.tsx';
        import { StepRow } from '${source}/ui-steps.tsx';

        window.__calls = [];
        const call = name => (...args) => { window.__calls.push([name, ...args]); return Promise.resolve('ok'); };
        const canvas = document.createElement('canvas');
        canvas.width = 120; canvas.height = 80;
        const context = canvas.getContext('2d'); context.fillStyle = '#b4553a'; context.fillRect(0, 0, 120, 80);
        const picture = canvas.toDataURL('image/png');
        const item = extra => ({ sequence: 1, conversation_id: 'c', branch_id: 'b', target_session_id: 's', delivered_session_id: null,
          status: 'queued', delivery: 'next_turn', text: 'Check the tests', attachments: [], created_at: '2026-12-10T10:00:00.000Z',
          updated_at: '2026-12-10T10:00:00.000Z', native_message_id: null, error: null, ...extra });
        const step = { id: 'step', kind: 'command', status: 'succeeded', verb: 'Ran', target: 'npm test', toolName: 'shell', output: 'all good', operationId: 'op_1' };
        function Log({ children }) {
          const menu = useContextMenuState();
          return <div id="log" onContextMenu={event => menu.show(event, { label: 'Parent', groups: [[{ id: 'p', label: 'Parent item' }]] })}>
            {children}{menu.element}</div>;
        }
        function Attach() {
          const menu = useContextMenuState();
          return <><button id="attach" style={{ position: 'fixed', left: 20, bottom: 24, width: 28, height: 28 }}
            onClick={event => openAttachMenu(menu, event.currentTarget, { folderRefsLocal: true, onFiles: call('files'), onFolder: call('folder') })}>+</button>{menu.element}</>;
        }
        createRoot(document.getElementById('root')).render(
          <ReplyActionsContext.Provider value={{ openFile() {}, quote: call('quote') }}>
            <main style={{ width: 640, margin: '20px auto' }}>
              <Log>
                <div id="code"><Markdown text={'\`\`\`ts\\nconst a = 1;\\n\`\`\`'} /></div>
                <div id="image"><Markdown text={'![shot](' + picture + ')'} /></div>
                <ol className="steps-list"><StepRow step={step} projectId="project" /></ol>
              </Log>
              <div id="queue"><ConversationInterjections compact projectId="project"
                items={[item({ id: 'q1' }), item({ id: 'q2', status: 'paused' }), item({ id: 'q3', status: 'dispatching' })]}
                onCancel={call('cancel')} onResume={call('resume')} onReload={call('reload')} onPause={call('pause')} onEdit={call('edit')} onSendNow={call('send')} /></div>
              <Attach />
            </main>
          </ReplyActionsContext.Provider>,
        );
      `,
    },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return (extension: string) => bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents;
}

test('code blocks, steps, images and queued messages have ordered menus, in release builds too', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const file = await app();
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    response.setHeader('Content-Type', 'text/html').end('<!doctype html><html data-locale="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

  for (const release of [false, true]) {
    const page: Page = await browser.newPage({ viewport: { width: 1000, height: 760 }, locale: 'zh-CN' });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    if (release) await page.addInitScript(bridge);
    await page.goto(url);
    await page.locator('#image img').waitFor();
    const name = release ? 'release build: ' : 'normal build: ';
    const menu = page.locator('.context-menu');
    const items = async (selector: string) => {
      await page.locator(selector).first().click({ button: 'right' });
      await menu.waitFor();
      assert.equal(await menu.count(), 1, name + selector + ' opens one menu');
      return page.locator('.context-menu-label').allInnerTexts();
    };
    const close = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' }); };

    assert.deepEqual(await items('#code pre'), ['引用到输入框', '复制代码', '复制为 Markdown 代码块'], name + 'code block');
    assert.equal(await page.locator('.md-pre[data-menu-open]').count(), 1);
    await close();
    assert.equal(await page.locator('.md-pre[data-menu-open]').count(), 0);

    const stepItems = await items('.step .step-line');
    assert.ok(stepItems.includes('复制输出') && stepItems.at(-1) === '查看操作记录', name + 'step: ' + stepItems.join());
    await close();

    assert.deepEqual(await items('.md-image'), ['查看大图', '复制图片', '保存图片'], name + 'reply image');
    assert.equal(await page.locator('.context-menu-head-preview').innerText(), 'image.png');
    await page.getByRole('menuitem', { name: '查看大图' }).click();

    // The viewer is a modal dialog: its menu lives inside it, styled as a menu, and Escape closes only the menu.
    const viewer = page.locator('.step-image-viewer');
    await page.waitForFunction(() => (document.querySelector('.step-image-viewer img') as HTMLImageElement)?.style.visibility === 'visible');
    assert.deepEqual(await items('.step-image-viewer img'), ['复制图片', '保存图片', '关闭大图'], name + 'viewer');
    assert.equal(await viewer.locator('.context-menu').count(), 1, name + 'the viewer menu is inside the dialog');
    assert.equal(await viewer.locator('.context-menu-item').first().evaluate(node => getComputedStyle(node).justifyContent === 'center'), false);
    if (process.env.MENU_SHOT) await page.screenshot({ path: process.env.MENU_SHOT + '-viewer.png' });
    await close();
    assert.equal(await viewer.count(), 1, name + 'Escape closes the menu first');
    await items('.step-image-viewer img');
    await page.getByRole('menuitem', { name: '关闭大图' }).click();
    await viewer.waitFor({ state: 'detached' });
    assert.equal(await menu.count(), 0);

    assert.deepEqual(await items('#queue li:nth-child(1) .interjection-queue-main'), ['立即发送', '编辑', '暂停排队', '复制', '取消这条消息'], name + 'queued');
    await page.getByRole('menuitem', { name: '暂停排队' }).click();
    assert.deepEqual(await items('#queue li:nth-child(2) .interjection-queue-main'), ['立即发送', '编辑', '继续发送', '复制', '取消这条消息'], name + 'paused');
    await page.getByRole('menuitem', { name: '取消这条消息' }).click();
    assert.deepEqual(await items('#queue li:nth-child(3) .interjection-queue-main'), ['复制'], name + 'being delivered');
    await close();
    assert.deepEqual(await page.evaluate(() => (window as any).__calls), [['pause', 'q1'], ['cancel', 'q2']]);

    // A docked composer's "+" menu opens above the button instead of over it.
    await page.locator('#attach').click();
    await menu.waitFor();
    await page.waitForTimeout(250);
    const menuBox = (await menu.boundingBox())!, buttonBox = (await page.locator('#attach').boundingBox())!;
    assert.ok(menuBox.y + menuBox.height <= buttonBox.y, name + 'attach menu clears its button');
    await close();

    if (!release) {
      await page.locator('#code pre').click({ button: 'right', modifiers: ['Shift'] });
      await page.waitForTimeout(60);
      assert.equal(await menu.count(), 0, 'Shift + right-click leaves the browser menu alone');
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});
