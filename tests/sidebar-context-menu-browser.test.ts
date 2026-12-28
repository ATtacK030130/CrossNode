import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

/** The real shell, sidebar and split workspace; only the chat pane's inside is a stand-in. */
async function openApp(t: { after: (run: () => unknown) => void }): Promise<Page> {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  // Every sheet, so the panes have their real layout and hit areas.
  const first = ['styles.css', 'styles-theme.css'];
  const styles = [...first, ...readdirSync(src).filter(name => /^styles.*\.css$/.test(name) && !first.includes(name)).sort()];
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
      ${styles.map(name => `import ${JSON.stringify(src + '/' + name)};`).join('\n')}
      const time = (min) => new Date(Date.now() - min * 60000).toISOString();
      const profile = { id: 'p', name: 'Codex', provider: 'codex', node_id: 'local', archived_at: null };
      const projects = [['a', 'Alpha'], ['b', 'Beta'], ['c', 'Gamma']].map(([id, name], index) =>
        ({ id, name, root: 'D:/' + name, node_id: 'local', open: true, created_at: time(9000 - index) }));
      const conv = (project_id, id, title, extra = {}) => ({ id, project_id, title, title_source: 'manual', revision: 1,
        agent_profile_id: 'p', agent_profile: profile, created_at: time(9), updated_at: time(4), last_activity_at: time(4),
        turn_count: 3, active_session_id: null, last_session_id: 's-' + id, response_completed_at: time(4), cleanup_pending: false,
        unread: false, attention: 'none', archived: false, deleted: false, pinned_at: null, status: 'idle', settings: {},
        runtime_options: {}, checkout_id: 'primary', ...extra });
      const db = [conv('a', 'chat-a1', 'First chat', { pinned_at: time(1) }), conv('a', 'chat-a2', 'Second chat'), conv('b', 'chat-b1', 'Beta chat')];
      const handlers = {
        'projects.list': () => projects,
        'system.preferences.get': () => ({ locale: 'zh-CN', notify_mode: 'background', last_project_id: 'a', theme: 'light' }),
        'conversations.list': (p) => db.filter((item) => item.project_id === p.project_id),
        'conversations.list_pinned': (p) => db.filter((item) => item.pinned_at && (!p.project_id || item.project_id === p.project_id)),
        'conversations.get': (p) => db.find((item) => item.id === p.conversation_id),
        'conversations.unread_counts': () => [],
        'trash.count': () => ({ archived: 0, deleted: 0 }),
        'agent_profiles.list': () => [profile],
        'agent_models.catalogue': () => ({ items: [] }),
        'character_animations.catalogue': () => ({ packs: [], pack_versions: [], media: [], bindings: [] }),
        'pending.summary': () => ({ projects: [] }),
        'background_tasks.list': () => ({ tasks: [] }),
        'system.info': () => ({ version: '0', features: {} }),
        'system.capabilities': () => ({ version: '0', features: {} }),
      };
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.includes('events')) return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } });
        const req = JSON.parse(init?.body ? String(init.body) : '{}');
        const handler = handlers[req.method];
        const data = handler ? handler(req.params ?? {}) : /\\.(list|messages|interjections|events)$/.test(req.method ?? '') ? [] : { files: [], items: [] };
        return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
      };
      localStorage.setItem('crossnode.sidebar.folders', JSON.stringify({ a: true, b: true }));
      if (!location.hash) location.hash = '#/p/a/sessions/chat-a1';
      // Stands for the browser's own menu: a right-click nothing prevented.
      window.nativeMenus = 0;
      window.addEventListener('contextmenu', (event) => { if (!event.defaultPrevented) window.nativeMenus++; });
      createRoot(document.getElementById('root')).render(<App />);
    ` },
    plugins: [{ name: 'stand-in', setup(builder) {
      builder.onLoad({ filter: /ConversationDetail\.tsx$/ }, () => ({ loader: 'tsx', contents: `
        export function ConversationDetail({ conversationId, paneActions }) {
          return <section className="panel chat-pane"><header className="solo-chat-header" style={{ minHeight: 40 }}>
            <span className="pane-name">{conversationId}</span>{paneActions}</header><p className="pane-body">body</p></section>;
        }` }));
    } }],
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.webm': 'empty', '.svg': 'empty', '.gif': 'empty', '.woff': 'empty', '.woff2': 'empty' },
    bundle: true, write: false, outdir: 'memory', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'error',
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html lang="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN' });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('[data-row-id="chat-b1"]').waitFor();
  return page;
}

test('Sidebar and split pane menus: one menu per object, Shift for the browser, no gaps', { timeout: 60000 }, async t => {
  const page = await openApp(t);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const menu = page.getByRole('menu');
  const items = () => menu.getByRole('menuitem').allInnerTexts();
  const nativeMenus = () => page.evaluate(() => (window as any).nativeMenus as number);
  const dismiss = async () => { await page.keyboard.press('Escape'); assert.equal(await menu.count(), 0); };

  // Project row: the button and the right-click open the same menu, without the list's sorting.
  const beta = page.locator('.chat-folder[data-project-id="b"]');
  const projectItems = ['在此项目新建会话', '上移项目', '下移项目', '项目设置…', '移除项目…'];
  await beta.locator('.chat-folder-name').click({ button: 'right' });
  assert.equal(await menu.getAttribute('aria-label'), '项目操作：Beta');
  assert.deepEqual(await items(), projectItems);
  assert.equal(await menu.getByRole('group').last().getByRole('menuitem').count(), 1);
  assert.equal(await beta.getAttribute('data-expanded'), '1');
  await dismiss();
  await beta.locator('.chat-folder-head').hover();
  assert.equal(await beta.locator('.chat-folder-actions button').count(), 2);
  await beta.getByRole('button', { name: '项目操作：Beta', exact: true }).click();
  assert.deepEqual(await items(), projectItems);
  await menu.getByRole('menuitem', { name: '上移项目' }).click();
  assert.deepEqual(await page.locator('.chat-folder-name').allInnerTexts(), ['Beta', 'Alpha', 'Gamma']);

  // Conversation rows: open, copy, arrange; in every folder. Deleting is on the archive page only.
  const rowItems = [['在分屏中打开', '执行记录'], ['复制名称', '复制会话链接'], ['置顶会话', '选择', '重命名…', '归档会话…']];
  for (const id of ['chat-b1', 'chat-a2']) {
    const row = page.locator(`[data-row-id="${id}"]`);
    await row.locator('[role="treeitem"]').click({ button: 'right' });
    const groups = await menu.getByRole('group').all();
    assert.deepEqual(await Promise.all(groups.map(group => group.getByRole('menuitem').allInnerTexts())), rowItems);
    await dismiss();
    const before = await nativeMenus();
    await row.locator('[role="treeitem"]').click({ button: 'right', modifiers: ['Shift'] });
    assert.equal(await menu.count(), 0);
    assert.equal(await nativeMenus(), before + 1);
    await row.locator('[role="treeitem"]').focus();
    await page.keyboard.press('Shift+F10');
    assert.equal((await items()).length, rowItems.flat().length);
    await dismiss();
    assert.equal(await row.locator('[role="treeitem"]').evaluate(el => el === document.activeElement), true);
    // The hover buttons are part of the row.
    await row.hover();
    await row.locator('.chat-row-more').click({ button: 'right' });
    assert.equal((await items()).length, rowItems.flat().length);
    await dismiss();
  }

  // Blank space: the list's menu, which holds the sorting.
  const listMenu = page.getByRole('menu', { name: '会话列表', exact: true });
  for (const blank of ['.chat-list-shelf', '.chat-tree-pin-sep', '.chat-list-section-label', '.chat-list-body']) {
    const spot = page.locator(blank).first();
    await spot.dispatchEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 });
    assert.equal(await listMenu.getByRole('menuitem', { name: '排序方式' }).count(), 1, blank);
    assert.equal(await listMenu.getByRole('menuitem', { name: '回收站' }).count(), 0, blank);
    assert.match(await listMenu.innerText(), /Shift \+ 右键/);
    await dismiss();
  }

  assert.deepEqual(await page.locator('.chat-list-shelf a').allInnerTexts(), ['已归档']);

  // Picking several conversations offers archiving, not deleting.
  await page.locator('[data-row-id="chat-a2"] [role="treeitem"]').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '选择', exact: true }).click();
  const bulk = page.getByRole('toolbar', { name: '批量操作' });
  assert.deepEqual(await bulk.getByRole('button').allInnerTexts(), ['归档']);
  await page.keyboard.press('Escape');
  await bulk.waitFor({ state: 'detached' });

  // Split panes: the header's menu, only while the workspace is split.
  await page.locator('.solo-chat-header .pane-name').first().click({ button: 'right' });
  assert.equal(await menu.count(), 0);
  await page.locator('[data-row-id="chat-a2"] [role="treeitem"]').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '在分屏中打开' }).click();
  await page.locator('.split-pane-cell').nth(1).waitFor();
  const head = page.locator('.split-pane-cell').nth(1).locator('.pane-name');
  await head.click({ button: 'right' });
  assert.deepEqual(await items(), ['临时放大此分屏', '关闭此分屏']);
  await menu.getByRole('menuitem', { name: '临时放大此分屏' }).click();
  await head.click({ button: 'right' });
  assert.deepEqual(await items(), ['还原分屏布局', '关闭此分屏']);
  await dismiss();
  await page.locator('.split-pane-cell').nth(1).locator('.pane-body').click({ button: 'right' });
  assert.equal(await menu.count(), 0);
  await head.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '关闭此分屏' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.split-pane-cell').length === 1);
  assert.deepEqual(errors, []);
});
