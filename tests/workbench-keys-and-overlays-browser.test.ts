import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');

async function buildOverlayHarness() {
  const styles = [
    'styles',
    'styles-theme',
    'styles-chat',
    'styles-redesign',
    'styles-claude-effort',
    'styles-background-tasks',
    'styles-context-menu',
    'styles-file-viewer',
  ];
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useEffect, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        ${styles.map((name) => `import '${source}/${name}.css';`).join('\n')}
        import { ClaudeEffortControl } from '${source}/ui-claude-effort.tsx';
        import { Dialog } from '${source}/ui-kit.tsx';
        import { useContextMenuState } from '${source}/ui-context-menu.tsx';
        import { openAttachMenu } from '${source}/ui-conversation.tsx';
        import { BackgroundTasksIndicator, seedBackgroundTasksSnapshot } from '${source}/ui-background-tasks.tsx';
        import { FilePane } from '${source}/ui-file-viewer.tsx';

        function Harness() {
          const [effortValue, setEffortValue] = useState<string | null>('minimal');
          const [dialogOpen, setDialogOpen] = useState(false);
          const [showFilePane, setShowFilePane] = useState(false);
          const [rightClickCount, setRightClickCount] = useState(0);
          const moreMenu = useContextMenuState();
          const attachMenu = useContextMenuState();
          const cardMenu = useContextMenuState();

          useEffect(() => {
            seedBackgroundTasksSnapshot([
              {
                id: 'task_1',
                tier: 'running',
                kind: 'command',
                title: 'npm run check',
                subtitle: 'work',
                status: 'running',
                project_id: 'p1',
                project_name: 'work',
                conversation_id: 'c1',
                started_at: new Date().toISOString(),
                actions: [],
              } as any,
            ]);
          }, []);

          (window as any).__setDialogOpen = setDialogOpen;
          (window as any).__setShowFilePane = setShowFilePane;

          return (
            <div style={{ padding: 16, minHeight: '100vh', boxSizing: 'border-box', position: 'relative' }}>
              {/* Permanent listbox simulating view-agents / view-memories / ExecutionSessionsPanel */}
              <div role="listbox" aria-label="Permanent list" style={{ height: 24 }}>
                <div role="option" aria-selected="true">Static item</div>
              </div>

              <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginTop: 12 }}>
                <BackgroundTasksIndicator projectId="p1" />

                <ClaudeEffortControl
                  modelName="claude-opus-4-6"
                  value={effortValue}
                  stops={[
                    { id: 'minimal', label: 'minimal' },
                    { id: 'fast', label: 'fast' },
                    { id: 'high', label: 'high' },
                  ]}
                  fast={{ available: true, on: true, onChange: () => {} }}
                  onChange={(v) => setEffortValue(v)}
                />

                <button
                  id="more-btn"
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={moreMenu.isOpen}
                  onClick={(e) =>
                    moreMenu.openFrom(
                      e.currentTarget,
                      {
                        label: 'More actions',
                        groups: [[
                          { id: 'copy', label: 'Copy path', onSelect: () => {} },
                          { id: 'open', label: 'Open external', onSelect: () => {} },
                        ]],
                      },
                      'end',
                    )
                  }
                >
                  ⋯
                </button>
                {moreMenu.element}

                <div
                  id="context-card"
                  data-rc={rightClickCount}
                  style={{ padding: '6px 12px', border: '1px solid #ccc' }}
                  onContextMenu={(e) => {
                    cardMenu.show(e, {
                      label: 'Card menu',
                      groups: [[{ id: 'act', label: 'Card action', onSelect: () => setRightClickCount((n) => n + 1) }]],
                    });
                  }}
                >
                  Right-click card
                </div>
                {cardMenu.element}
              </div>

              {showFilePane ? (
                <div style={{ width: 640, height: 340, marginTop: 16 }}>
                  <FilePane
                    projectId="p1"
                    workspaceId="primary"
                    fileRef={{ path: 'src/app.ts', nonce: 1 }}
                    actions={{}}
                    onOpenWeb={() => {}}
                  />
                </div>
              ) : null}

              {/* Bottom-docked "+" attach button (< 80px from bottom so openAttachMenu uses above: true) */}
              <button
                id="attach-btn"
                type="button"
                aria-haspopup="menu"
                aria-expanded={attachMenu.isOpen}
                style={{ position: 'fixed', left: 24, bottom: 16 }}
                onClick={(e) =>
                  openAttachMenu(attachMenu, e.currentTarget, {
                    folderRefsLocal: true,
                    onFiles: () => {},
                    onFolder: () => {},
                  })
                }
              >
                +
              </button>
              {attachMenu.element}

              <Dialog open={dialogOpen} title="Global Modal" onClose={() => setDialogOpen(false)}>
                <p>Modal body</p>
              </Dialog>
            </div>
          );
        }

        createRoot(document.getElementById('root')!).render(<Harness />);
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
      '.mp4': 'empty',
      '.svg': 'empty',
      '.woff': 'empty',
      '.woff2': 'empty',
    },
  });
  return (ext: string) => bundle.outputFiles.find((f) => f.path.endsWith(ext))!.contents;
}

test('sibling key namespacing, BackgroundTasks/Breadcrumb Escape layering, and ContextMenu openFrom toggle', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const file = await buildOverlayHarness();
  const server = createServer(async (request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    if (request.method !== 'POST') {
      if (/event/.test(request.url!)) return void response.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
      return void response
        .setHeader('Content-Type', 'text/html')
        .end('<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { method, request_id } = JSON.parse(body);
    const data =
      method === 'background_tasks.list'
        ? {
            tasks: [
              {
                id: 'task_1',
                tier: 'running',
                kind: 'command',
                title: 'npm run check',
                subtitle: 'work',
                status: 'running',
                project_id: 'p1',
                project_name: 'work',
                conversation_id: 'c1',
                started_at: new Date().toISOString(),
                actions: [],
              },
            ],
          }
        : method === 'workspace.files.list' || method === 'files.list'
          ? { entries: [{ name: 'app.ts', path: 'src/app.ts', kind: 'file' }] }
          : method === 'files.preview'
            ? { kind: 'text', path: 'src/app.ts', content: 'export const x = 1;', truncated: false, size: 19 }
            : [];
    response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ api_version: '1', ok: true, request_id, data }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));

  const page = await browser.newPage({ viewport: { width: 1088, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.stack ?? err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. ClaudeEffortControl with non-standard stops ('minimal', 'fast' + fast.on=true): zero duplicate-key console errors
  await page.locator('.ce-chip').click();
  await page.locator('.ce-pop').waitFor();
  await page.locator('.ce-label', { hasText: 'fast' }).click();
  await page.locator('.ce-label', { hasText: 'high' }).click();
  await page.locator('.ce-label', { hasText: 'minimal' }).click();
  await page.keyboard.press('Escape');
  await page.locator('.ce-pop').waitFor({ state: 'detached' });
  assert.deepEqual(errors, [], 'ClaudeEffortControl must not emit React duplicate-key errors');

  // 2. BackgroundTasksIndicator on a page with a permanent [role="listbox"]:
  //    Escape still closes BackgroundTasksIndicator; and when a modal <Dialog> is open, Escape closes modal first.
  await page.locator('.bg-tasks-pill').click();
  await page.locator('.bg-tasks-popover').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.bg-tasks-popover').waitFor({ state: 'detached' });

  await page.locator('.bg-tasks-pill').click();
  await page.locator('.bg-tasks-popover').waitFor();
  await page.evaluate(() => (window as any).__setDialogOpen(true));
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.bg-tasks-popover').count(), 1, 'Escape on modal Dialog must leave BackgroundTasksIndicator open');
  await page.keyboard.press('Escape');
  await page.locator('.bg-tasks-popover').waitFor({ state: 'detached' });

  // 3. BreadcrumbTreePopover + modal <Dialog>: Escape closes modal Dialog first, not stolen by BreadcrumbTreePopover
  await page.evaluate(() => (window as any).__setShowFilePane(true));
  await page.locator('.file-pane-crumb').first().waitFor();
  await page.locator('.file-pane-crumb').first().click();
  await page.locator('.breadcrumb-popover').waitFor();
  await page.evaluate(() => (window as any).__setDialogOpen(true));
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.breadcrumb-popover').count(), 1, 'BreadcrumbTreePopover must yield Escape to modal Dialog');
  await page.keyboard.press('Escape');
  await page.locator('.breadcrumb-popover').waitFor({ state: 'detached' });

  // 4. ContextMenu.openFrom ("⋯" button): mouse open -> close -> open, drag-off keeps menu open & keyboard-usable, keyboard open -> Escape -> open
  const moreBtn = page.locator('#more-btn');
  await moreBtn.click();
  await page.locator('.context-menu-layer').waitFor();
  assert.equal(await moreBtn.getAttribute('aria-expanded'), 'true');
  await moreBtn.click();
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });
  assert.equal(await moreBtn.getAttribute('aria-expanded'), 'false');
  await moreBtn.click();
  await page.locator('.context-menu-layer').waitFor();

  // Drag off the trigger button while open: mousedown on button -> drag outside -> mouseup outside keeps menu open and keyboard-usable
  const box = (await moreBtn.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 120);
  await page.mouse.up();
  assert.equal(await page.locator('.context-menu-layer').count(), 1, 'dragging off trigger must leave menu open');
  await page.keyboard.press('Escape');
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'more-btn', 'Escape returns focus to trigger');

  // Keyboard re-open after Escape
  await page.keyboard.press('Enter');
  await page.locator('.context-menu-layer').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });

  // 5. Bottom-docked "+" button (openAttachMenu with above: true): mouse open -> close -> open
  const attachBtn = page.locator('#attach-btn');
  await attachBtn.click();
  await page.locator('.context-menu-layer').waitFor();
  await attachBtn.click();
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });
  await attachBtn.click();
  await page.locator('.context-menu-layer').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });

  // 6. Right-click show() menu unchanged: clicking back on the card closes the menu cleanly
  const card = page.locator('#context-card');
  await card.click({ button: 'right' });
  await page.locator('.context-menu-layer').waitFor();
  await card.click();
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });

  assert.deepEqual(errors, [], 'expected zero pageerror or console errors across all overlay checks');
});

test('narrow ConversationSidebar multi-select Escape exits selection first, then closes sidebar drawer', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const first = ['styles.css', 'styles-theme.css'];
  const styles = [...first, ...readdirSync(source).filter((name) => /^styles.*\.css$/.test(name) && !first.includes(name)).sort()];
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from ${JSON.stringify(source + '/view-shell.tsx')};
        ${styles.map((name) => `import ${JSON.stringify(source + '/' + name)};`).join('\n')}
        const projects = [
          { id: 'a', name: 'Alpha', workspace_root: '/a', open: true, revision: 1, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' },
        ];
        const profile = { id: 'p-1', name: 'Claude', provider: 'claude', node_id: 'local', model: 'opus', default_permission: 'full_access', archived_at: null };
        const chat = (id: string, title: string) => ({
          id, project_id: 'a', title, kind: 'chat', status: 'active', agent_profile_id: 'p-1', provider: 'claude',
          created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-02T00:00:00Z', last_message_at: '2026-10-02T00:00:00Z',
          pinned_at: null, starred_at: null, archived_at: null,
        });
        const db = [chat('chat-a1', 'First chat'), chat('chat-a2', 'Second chat')];
        const handlers: Record<string, (p: any) => any> = {
          'projects.list': () => projects,
          'projects.get': () => projects[0],
          'conversations.list': () => db,
          'conversations.list_pinned': () => [],
          'conversations.get': (p) => db.find((item) => item.id === p.conversation_id) ?? db[0],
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
        localStorage.setItem('crossnode.sidebar.folders', JSON.stringify({ a: true }));
        if (!location.hash) location.hash = '#/p/a/sessions/chat-a1';
        createRoot(document.getElementById('root')!).render(<App />);
      `,
    },
    plugins: [{
      name: 'stand-in',
      setup(builder) {
        builder.onLoad({ filter: /ConversationDetail\.tsx$/ }, () => ({
          loader: 'tsx',
          contents: `
            export function ConversationDetail({ conversationId, listToggle, paneActions }) {
              return <section className="panel chat-pane"><header className="solo-chat-header" style={{ minHeight: 40 }}>
                {listToggle}<span className="pane-name">{conversationId}</span>{paneActions}</header><p className="pane-body">body</p></section>;
            }
          `,
        }));
      },
    }],
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.webm': 'empty', '.svg': 'empty', '.gif': 'empty', '.woff': 'empty', '.woff2': 'empty' },
    bundle: true, write: false, outdir: 'memory', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'error',
  });
  const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html lang="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  // Narrow viewport (< 821px) triggers the drawer mode of ConversationSidebar
  const page = await browser.newPage({ viewport: { width: 680, height: 800 }, locale: 'zh-CN' });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.stack ?? err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('button.chat-list-toggle[title="会话列表"]').click();
  await page.locator('.chat-layout[data-list-open="1"]').waitFor();

  // Open list options menu via openFrom button -> enter multi-select
  const listOptsBtn = page.locator('button[aria-label="列表选项"]');
  await listOptsBtn.click();
  await page.locator('.context-menu-layer').waitFor();
  // Verify toggle close & re-open on the real sidebar list options button
  await listOptsBtn.click();
  await page.locator('.context-menu-layer').waitFor({ state: 'detached' });
  await listOptsBtn.click();
  await page.locator('.context-menu-layer [role="menuitem"]').filter({ hasText: /选择|Select/ }).first().click();
  await page.locator('.chat-list-section-done').waitFor();

  // 1st Escape exits multi-select ONLY; narrow sidebar drawer remains open
  await page.keyboard.press('Escape');
  await page.locator('.chat-list-section-done').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.chat-layout[data-list-open="1"]').count(), 1, '1st Escape must exit multi-select without closing narrow sidebar drawer');

  // 2nd Escape closes narrow sidebar drawer
  await page.keyboard.press('Escape');
  await page.locator('.chat-layout[data-list-open="1"]').waitFor({ state: 'detached' });

  assert.deepEqual(errors, [], 'expected zero pageerror or console errors in narrow sidebar test');
});
