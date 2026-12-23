import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';

async function openSidebarApp(t: { after: (run: () => unknown) => void }): Promise<Page> {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const first = ['styles.css', 'styles-theme.css'];
  const styles = [...first, ...readdirSync(src).filter((name) => /^styles.*\.css$/.test(name) && !first.includes(name)).sort()];
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
        ${styles.map((name) => `import ${JSON.stringify(src + '/' + name)};`).join('\n')}
        const time = (min) => new Date(Date.now() - min * 60000).toISOString();
        const profile = { id: 'p', name: 'Claude', provider: 'claude', node_id: 'local', archived_at: null };
        const projects = [
          { id: 'work', name: 'work', root: 'D:/work', node_id: 'local', open: true, created_at: time(9000) },
          { id: 'other', name: 'other', root: 'D:/other', node_id: 'local', open: true, created_at: time(8999) },
        ];
        const conv = (project_id, id, title, createdMin, extra = {}) => ({
          id, project_id, title, title_source: 'manual', revision: 1,
          agent_profile_id: 'p', agent_profile: profile,
          created_at: time(createdMin), updated_at: time(createdMin), last_activity_at: time(createdMin),
          turn_count: 3, active_session_id: null, last_session_id: 's-' + id,
          response_completed_at: time(createdMin), cleanup_pending: false,
          unread: false, attention: 'none', archived: false, deleted: false, pinned_at: null,
          status: 'idle', settings: {}, runtime_options: {}, checkout_id: 'primary', ...extra,
        });
        // Pinned old root + 2 unpinned older forks that fall past the first page of 40 newer conversations.
        const pinnedRoot = conv('work', 'chat-root', '当前模型身份', 5000, { pinned_at: time(200) });
        const fork1 = conv('work', 'chat-fork-1', '当前模型身份 (fork)', 4500, { fork_parent_id: 'chat-root', fork_root_id: 'chat-root' });
        const fork2 = conv('work', 'chat-fork-2', '当前模型身份 1', 4600, { fork_parent_id: 'chat-root', fork_root_id: 'chat-root' });
        const newer = Array.from({ length: 45 }, (_, i) => conv('work', 'chat-new-' + String(i + 1).padStart(2, '0'), 'Recent ' + (i + 1), i + 1));
        const otherChat = conv('other', 'chat-other-1', 'Other chat', 2);
        const db = [...newer, fork1, fork2, pinnedRoot, otherChat];
        const listPaged = (projectId, limit, before) => {
          const all = db
            .filter((item) => item.project_id === projectId && !item.archived && !item.deleted)
            .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
          const start = before ? all.findIndex((item) => item.id === before) + 1 : 0;
          return all.slice(Math.max(0, start), Math.max(0, start) + (limit ?? 40));
        };
        const listPinnedWithFamily = (projectId) => {
          const pinned = db.filter((item) => item.pinned_at && (!projectId || item.project_id === projectId));
          const rootIds = new Set(pinned.map((item) => item.fork_root_id ?? item.id));
          const seen = new Set(pinned.map((item) => item.id));
          const family = db.filter(
            (item) =>
              (!projectId || item.project_id === projectId) &&
              !seen.has(item.id) &&
              (rootIds.has(item.id) || (item.fork_root_id && rootIds.has(item.fork_root_id))),
          );
          return [...pinned, ...family];
        };
        const handlers = {
          'projects.list': () => projects,
          'system.preferences.get': () => ({ locale: 'zh-CN', notify_mode: 'background', last_project_id: 'work', theme: 'dark' }),
          'conversations.list': (p) => listPaged(p.project_id, p.limit, p.before),
          'conversations.list_pinned': (p) => listPinnedWithFamily(p.project_id),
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
          if (url.includes('events')) {
            return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
              headers: { 'Content-Type': 'text/event-stream' },
            });
          }
          const req = JSON.parse(init?.body ? String(init.body) : '{}');
          const handler = handlers[req.method];
          const data = handler
            ? handler(req.params ?? {})
            : /\\.(list|messages|interjections|events)$/.test(req.method ?? '')
              ? []
              : { files: [], items: [] };
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
            headers: { 'Content-Type': 'application/json' },
          });
        };
        localStorage.setItem('crossnode.sidebar.folders', JSON.stringify({ work: true, other: true }));
        if (!location.hash) location.hash = '#/p/work/sessions/chat-root';
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    plugins: [
      {
        name: 'stand-in',
        setup(builder) {
          builder.onLoad({ filter: /ConversationDetail\.tsx$/ }, () => ({
            loader: 'tsx',
            contents: `
              export function ConversationDetail({ conversationId, paneActions }) {
                return <section className="panel chat-pane"><header className="solo-chat-header" style={{ minHeight: 40 }}>
                  <span className="pane-name">{conversationId}</span>{paneActions}</header><p className="pane-body">body</p></section>;
              }`,
          }));
        },
      },
    ],
    loader: {
      '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.webm': 'empty',
      '.svg': 'empty', '.gif': 'empty', '.woff': 'empty', '.woff2': 'empty',
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    logLevel: 'error',
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html lang="zh-CN" data-theme="dark"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN' });
  page.setDefaultTimeout(5000);
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('[data-row-id="chat-root"]').waitFor();
  return page;
}

test('Pinned root with older forks keeps its collapse/expand toggle visible before and after collapsing', { timeout: 60000 }, async (t) => {
  const page = await openSidebarApp(t);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const rootRow = page.locator('[data-row-id="chat-root"]');
  const fork1Row = page.locator('[data-row-id="chat-fork-1"]');
  const fork2Row = page.locator('[data-row-id="chat-fork-2"]');
  const toggle = rootRow.locator('.chat-tree-toggle');

  // Both forks beyond page 1 appear under the pinned root, and the unpinned forks are not marked pinned.
  await fork1Row.waitFor();
  await fork2Row.waitFor();
  assert.equal(await rootRow.getAttribute('data-pinned'), '1');
  assert.equal(await fork1Row.getAttribute('data-pinned'), null);
  assert.equal(await fork2Row.getAttribute('data-pinned'), null);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

  // Click collapse on the selected main conversation: forks hide, but the expand button stays visible & clickable.
  await toggle.click();
  await fork1Row.waitFor({ state: 'detached' });
  assert.equal(await fork2Row.count(), 0);
  assert.equal(await toggle.count(), 1);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  const box = await toggle.boundingBox();
  assert.ok(box && box.width >= 20 && box.height >= 20, `expected visible expand button, got ${JSON.stringify(box)}`);
  const opacity = await toggle.evaluate((el) => Number(getComputedStyle(el).opacity));
  assert.ok(opacity > 0.5, `expected opaque expand button, got opacity=${opacity}`);

  // Click expand again: both forks return.
  await toggle.click();
  await fork1Row.waitFor();
  await fork2Row.waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');

  // Switching to another project and back must not lose the pinned root's forks.
  await page.locator('[data-row-id="chat-other-1"] [role="treeitem"]').click();
  await page.locator('[data-row-id="chat-root"]').waitFor();
  assert.equal(await fork1Row.count(), 1);
  await page.locator('[data-row-id="chat-root"] [role="treeitem"]').click();
  await fork1Row.waitFor();
  assert.equal(await toggle.count(), 1);

  assert.deepEqual(errors, []);
});
