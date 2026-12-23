import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'ChangesSummary and ConversationChangesCard open in the right-hand Changes sidebar (with modal fallback outside workspace)',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { TaskBrowserWorkspace, TaskBrowserHeaderTools } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
          import { ChangesSummary } from ${JSON.stringify(src + '/ui-changes-summary.tsx')};
          import { ConversationChangesCard } from ${JSON.stringify(src + '/ui-changes-card.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          createRoot(document.getElementById('root')!).render(
            <div style={{ display: 'grid', gridTemplateRows: 'minmax(0, 1fr) auto', height: '100dvh', padding: 12, gap: 12 }}>
              <TaskBrowserWorkspace projectId="proj-1" target={{ kind: 'conversation', id: 'conv-1' }}>
                <div className="chat-pane" style={{ padding: 16 }}>
                  <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
                    <strong>Chat stage</strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <ChangesSummary conversationId="conv-1" projectId="proj-1" />
                      <TaskBrowserHeaderTools />
                    </div>
                  </header>
                  <div id="chat-body">
                    <p>Reply body stays interactive beside the Changes sidebar.</p>
                    <ConversationChangesCard conversationId="conv-1" sessionId="sess-reply" projectId="proj-1" />
                  </div>
                </div>
              </TaskBrowserWorkspace>
              <section id="standalone-fallback" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                <ConversationChangesCard conversationId="conv-standalone" projectId="proj-1" />
              </section>
            </div>
          );
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      platform: 'browser',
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

    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const now = new Date().toISOString();
    const convFiles = [
      { id: 'f-app', path: 'packages/workbench/src/app.tsx', node_id: 'local', additions: 10, deletions: 2, restored: false },
      { id: 'f-css', path: 'packages/workbench/src/styles-redesign.css', node_id: 'local', additions: 5, deletions: 0, restored: false },
      { id: 'f-doc', path: 'README.md', node_id: 'local', additions: 3, deletions: 1, restored: false },
      { id: 'f-cfg', path: 'package.json', node_id: 'local', additions: 2, deletions: 1, restored: false },
      { id: 'f-util', path: 'packages/workbench/src/lib-utils.ts', node_id: 'local', additions: 4, deletions: 0, restored: false },
      { id: 'f-extra', path: 'packages/workbench/src/extra.ts', node_id: 'local', additions: 1, deletions: 0, restored: false },
    ];
    const replyFiles = convFiles.slice(0, 2);
    const detailRequests: Array<{ conversation_id: string; file_id: string; session_id?: string }> = [];

    const server = createServer(async (req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
        return;
      }
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      if (req.url === '/api/v1/rpc') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const rpc = JSON.parse(body || '{}');
        let data: unknown = {};
        if (rpc.method === 'task_browsers.list') {
          data = { enabled: true, web_enabled: false, auto_open: false, service_ids: [], tabs: [], services: [] };
        } else if (rpc.method === 'files.external_capabilities') {
          data = { available: false, editor: null, default_app: false, reveal: false };
        } else if (rpc.method === 'conversations.changes_summary') {
          const files = rpc.params.session_id ? replyFiles : convFiles;
          data = {
            files,
            additions: files.reduce((s, f) => s + f.additions, 0),
            deletions: files.reduce((s, f) => s + f.deletions, 0),
          };
        } else if (rpc.method === 'conversations.changes_detail') {
          detailRequests.push(rpc.params);
          const file = convFiles.find((f) => f.id === rpc.params.file_id) ?? convFiles[0];
          data = {
            file,
            changes: [
              {
                id: 'chg-' + file.id,
                source: 'claude',
                diff_scope: 'unified',
                restored: false,
                restorable: false,
                created_at: now,
                diff: `@@ -1,2 +1,3 @@\n const before = true;\n+const updated_${file.id.replace('-', '_')} = true;\n`,
              },
            ],
          };
        } else if (rpc.method === 'files.preview') {
          if (rpc.params.path === 'packages/workbench/src/missing.md') {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              api_version: '1',
              ok: false,
              request_id: rpc.request_id,
              error: { code: 'NOT_FOUND', message: 'Requested file does not exist: packages/workbench/src/missing.md' },
            }));
            return;
          }
          const sample = rpc.params.path === 'packages/workbench/src/app.tsx'
            ? [
                "import { useEffect, useRef, useState } from 'react';",
                "import { client, newId, read, toApiError, type ApiError, type Data, type Params } from './lib-api.ts';",
                "type Provider = 'claude' | 'codex' | 'dsh';",
                'export const ok = true;',
                "const SOURCE: Record<string, string> = { path: 'PATH', known_location: '常见安装位置', additional_directory: '指定目录' };",
                'const TIMEOUT_MS: Record<Provider, number> = { configuration: 30000, inference: 45000 };',
                'function DeniedOr({ error }: { error: ApiError }) {',
                "  if (error.code === 'SCOPE_DENIED') {",
                '    return (',
                '      <Notice tone="muted" title="验收范围限制" detail={<span className="mono">SCOPE_DENIED</span>}>',
                '        {SOURCE.path}',
                '      </Notice>',
                '    );',
                '  }',
                '  return null;',
                '}',
              ].join('\n')
            : rpc.params.path === 'packages/workbench/src/styles-redesign.css'
              ? [
                  '/* preview of packages/workbench/src/styles-redesign.css */',
                  '.workspace-conversation-list .chat-list-new .btn:hover {',
                  '  border-color: transparent;',
                  '  background: color-mix(in srgb, var(--ink) 8%, var(--paper));',
                  '  font-size: 13px;',
                  '  font-weight: 400;',
                  '}',
                ].join('\n')
              : '// preview of ' + rpc.params.path + '\nexport const ok = true;\n';
          data = { kind: 'text', path: rpc.params.path, root: 'D:\\work', content: sample, bytes: sample.length };
        } else if (rpc.method === 'files.list') {
          const dir = String(rpc.params.path ?? '').replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
          const table: Record<string, Array<{ name: string; path: string; kind: 'directory' | 'file'; bytes?: number }>> = {
            '': [
              { name: 'packages', path: 'packages', kind: 'directory' },
              { name: 'README.md', path: 'README.md', kind: 'file', bytes: 120 },
            ],
            packages: [
              { name: 'workbench', path: 'packages/workbench', kind: 'directory' },
            ],
            'packages/workbench': [
              { name: 'src', path: 'packages/workbench/src', kind: 'directory' },
              { name: 'package.json', path: 'packages/workbench/package.json', kind: 'file', bytes: 420 },
            ],
            'packages/workbench/src': [
              { name: 'app.tsx', path: 'packages/workbench/src/app.tsx', kind: 'file', bytes: 50 },
              { name: 'styles-redesign.css', path: 'packages/workbench/src/styles-redesign.css', kind: 'file', bytes: 2048 },
              { name: 'missing.md', path: 'packages/workbench/src/missing.md', kind: 'file', bytes: 0 },
            ],
          };
          data = { path: dir, root: 'D:\\work', entries: table[dir] ?? [], truncated: false };
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ api_version: '1', ok: true, request_id: rpc.request_id, data }));
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    await page.goto(baseUrl);
    const menu = page.locator('.context-menu');
    const menuItems = async (target: ReturnType<typeof page.locator>) => {
      await target.click({ button: 'right' });
      await menu.waitFor();
      return menu.locator('.context-menu-label').allInnerTexts();
    };
    const dismissMenu = async () => {
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
    };

    // 1. Inside TaskBrowserWorkspace, ChangesSummary merges into the single Changes toolbar button (no duplicate pill)
    const changesToolBtn = page.locator('.chat-header-tool[data-tool="changes"]');
    await changesToolBtn.waitFor();
    await page.waitForFunction(() => document.querySelector('.chat-header-tool[data-tool="changes"]')?.getAttribute('data-has-changes') === 'true');
    assert.equal(await page.locator('.task-browser-workspace .changes-summary-trigger').count(), 0, 'must not render duplicate ChangesSummary pill inside TaskBrowserWorkspace');
    assert.match(await changesToolBtn.innerText(), /\+25\s*−4/);
    assert.match((await changesToolBtn.getAttribute('aria-label')) ?? '', /6 个文件/);
    await changesToolBtn.click();

    const panel = page.locator('.task-browser-panel');
    await panel.waitFor();
    await panel.locator('.changes-pane-item').first().waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0, 'opening Changes uses docked sidebar, never a modal');
    assert.equal(await panel.getAttribute('data-active-tool'), 'changes');
    assert.equal(await changesToolBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(await panel.locator('.conversation-tool-tabs').count(), 0, 'docked sidebar uses 2-tier CCD layout without inner tool tabs');
    assert.equal(await panel.evaluate((el) => getComputedStyle(el).borderRadius), '0px', 'split panel is edge-to-edge flush');
    // Large diff (>5 files) starts collapsed without firing detail RPCs for all 6 files
    assert.equal(await panel.locator('.changes-pane-item').count(), 6);
    assert.equal(await panel.locator('.changes-pane-diff').count(), 0);
    assert.equal(detailRequests.length, 0);
    assert.equal(await page.locator('#chat-body').isVisible(), true);

    // 2. Clicking the merged Changes toolbar button again collapses the sidebar
    await changesToolBtn.click();
    await panel.waitFor({ state: 'detached' });

    // 3. Clicking a specific file row inside ConversationChangesCard opens Changes sidebar scoped to that reply and expands that file
    await page.locator('#chat-body .conversation-change-row').nth(1).click();
    await panel.waitFor();
    const expandedDiff = panel.locator('.changes-pane-item[data-change-file-id="f-css"] .changes-pane-diff');
    await expandedDiff.waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await panel.locator('.changes-pane-item').count(), 2);
    assert.match(await expandedDiff.innerText(), /const updated_f_css = true/);
    assert.equal(detailRequests.length, 1);
    assert.equal(detailRequests[0].file_id, 'f-css');
    assert.equal(detailRequests[0].session_id, 'sess-reply');

    // 4. Switch scope inside sidebar from 本轮回复 to 本次会话
    await panel.getByRole('button', { name: '本次会话', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.changes-pane-item').length === 6);

    // 5. Search filter narrows rows, then clearing restores all 6
    await panel.getByRole('button', { name: '筛选文件', exact: true }).click();
    const searchInput = panel.getByRole('searchbox', { name: '筛选变更文件', exact: true });
    await searchInput.fill('README');
    assert.equal(await panel.locator('.changes-pane-item').count(), 1);
    await searchInput.fill('');
    assert.equal(await panel.locator('.changes-pane-item').count(), 6);

    // 6. Expand all / collapse all toggles all visible rows
    await panel.getByRole('button', { name: '全部展开', exact: true }).click();
    assert.equal(await panel.locator('.changes-pane-item[data-expanded="true"]').count(), 6);
    await panel.getByRole('button', { name: '全部收起', exact: true }).click();
    assert.equal(await panel.locator('.changes-pane-item[data-expanded="true"]').count(), 0);

    // A changed file's menu: its diff, then the actions the "在 Files 中打开" button implies
    const changeItems = ['查看差异', '打开文件', '添加到输入框', '复制路径'];
    assert.deepEqual(await menuItems(panel.locator('.changes-pane-item[data-change-file-id="f-app"] .changes-pane-row')), changeItems);
    await menu.getByRole('menuitem', { name: '查看差异', exact: true }).click();
    assert.equal(await panel.locator('.changes-pane-item[data-change-file-id="f-app"]').getAttribute('data-expanded'), 'true');
    assert.equal((await menuItems(panel.locator('.changes-pane-item[data-change-file-id="f-app"] .changes-pane-row')))[0], '收起差异');
    await dismissMenu();
    assert.deepEqual(await menuItems(page.locator('#chat-body .conversation-change-row').first()), changeItems);
    await dismissMenu();

    // 7. Clicking "在 Files 中打开" switches panel to Files tab (interactive breadcrumb + directory browser + overflow menu)
    await panel.locator('.changes-pane-item[data-change-file-id="f-app"] .changes-pane-open-file').click();
    assert.equal(await panel.getAttribute('data-active-tool'), 'files');
    assert.equal(await page.locator('.chat-header-tool[data-tool="files"]').getAttribute('aria-expanded'), 'true');
    assert.equal(await panel.locator('.conversation-tool-tabs').count(), 0);
    await panel.locator('.file-pane').waitFor();
    assert.match(await panel.locator('.task-browser-pill[data-selected="true"]').innerText(), /app\.tsx/);
    assert.deepEqual(
      await panel.locator('.file-pane-crumb-dir').allInnerTexts(),
      ['packages', 'workbench', 'src'],
    );
    assert.equal(await panel.locator('.file-pane-crumb-file').innerText(), 'app.tsx');
    assert.match(await panel.locator('.file-pane').innerText(), /export const ok = true/);
    // CCD-aligned code viewport: Geist Mono font, rich syntax tokens, soft-wrapped rows without horizontal overflow
    const codeBox = panel.locator('.file-pane .file-code');
    assert.equal(await codeBox.getAttribute('data-wrapped'), 'true');
    const codeFont = await panel.locator('.file-pane .file-code-line').first().evaluate((el) => getComputedStyle(el).fontFamily);
    assert.match(codeFont, /Geist Mono Variable/i, 'code lines inherit --mono instead of UA Courier New');
    assert.ok(await panel.locator('.file-pane .file-code .tk-kw').count() > 0, 'keywords highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-type').count() > 0, 'types highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-str').count() > 0, 'strings highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-fn').count() > 0, 'functions highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-tag').count() > 0, 'JSX tags highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-prop').count() > 0, 'props highlighted');
    assert.equal(
      await codeBox.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true,
      'wrapped code viewport has no horizontal overflow',
    );
    await panel.getByRole('button', { name: '关闭自动换行', exact: true }).click();
    assert.equal(await codeBox.getAttribute('data-wrapped'), 'false');
    await panel.getByRole('button', { name: '开启自动换行', exact: true }).click();
    assert.equal(await codeBox.getAttribute('data-wrapped'), 'true');
    const shotDir = path.resolve('.scratch/file-viewer-ccd');
    await fs.mkdir(shotDir, { recursive: true });
    await panel.screenshot({ path: path.join(shotDir, 'tsx-light.png') });

    // Hovering a directory breadcrumb reveals its full OS path tooltip
    await panel.locator('.file-pane-crumb-dir[data-dir-path="packages/workbench"]').hover();
    const tooltip = page.locator('[role="tooltip"]');
    await tooltip.waitFor();
    assert.equal(await tooltip.innerText(), 'D:\\work\\packages\\workbench');

    await panel.getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '复制路径', exact: true }).waitFor();
    await page.getByRole('menuitem', { name: '重新读取', exact: true }).waitFor();
    const paneItems = await menu.locator('.context-menu-label').allInnerTexts();
    await dismissMenu();
    // The body and the file's breadcrumb open the same menu as the button; a folder can only be copied
    assert.deepEqual(await menuItems(panel.locator('.file-pane-body')), paneItems);
    await dismissMenu();
    assert.deepEqual(await menuItems(panel.locator('.file-pane-crumb-file')), paneItems);
    await dismissMenu();
    assert.deepEqual(await menuItems(panel.locator('.file-pane-crumb-dir').first()), ['复制路径']);
    await dismissMenu();
    assert.deepEqual(await menuItems(panel.locator('.task-browser-pill')), ['添加到输入框', '复制路径', '关闭文件']);
    await dismissMenu();

    // Clicking a directory breadcrumb opens CCD-style floating tree popover without adding a directory tab
    await panel.locator('.file-pane-crumb-dir[data-dir-path="packages/workbench"]').click();
    const popover = page.locator('.breadcrumb-popover');
    await popover.waitFor();
    assert.equal(await panel.locator('.task-browser-pill').count(), 1);
    assert.match(await panel.locator('.task-browser-pill').innerText(), /app\.tsx/);
    await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/package.json"]').waitFor();

    // Expanding a folder inside the tree popover reveals its children inline
    await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src"]').click();
    assert.equal(
      await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src"]').getAttribute('aria-expanded'),
      'true',
    );
    await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src/styles-redesign.css"]').waitFor();

    // A row's context menu lies outside the popover: using or dismissing it keeps the tree open
    assert.deepEqual(await menuItems(popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src"]')), ['复制路径']);
    await dismissMenu();
    assert.equal(await popover.isVisible(), true);
    assert.deepEqual(
      await menuItems(popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src/styles-redesign.css"]')),
      ['打开文件', '添加到输入框', '复制路径'],
    );
    await menu.getByRole('menuitem', { name: '复制路径', exact: true }).click();
    await menu.waitFor({ state: 'detached' });
    assert.equal(await popover.isVisible(), true);

    // Clicking a file row inside the tree popover opens it in FilePane and closes the popover
    await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src/styles-redesign.css"]').click();
    await popover.waitFor({ state: 'detached' });
    await panel.locator('.file-pane .file-code').waitFor();
    assert.match(await panel.locator('.task-browser-pill[data-selected="true"]').innerText(), /styles-redesign\.css/);
    assert.match(await panel.locator('.file-pane').innerText(), /preview of packages\/workbench\/src\/styles-redesign\.css/);
    assert.ok(await panel.locator('.file-pane .file-code .tk-type').count() > 0, 'CSS selectors highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-prop').count() > 0, 'CSS properties highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-fn').count() > 0, 'CSS functions highlighted');
    assert.ok(await panel.locator('.file-pane .file-code .tk-num').count() > 0, 'CSS numbers/units highlighted');
    await panel.screenshot({ path: path.join(shotDir, 'css-light.png') });

    // Clicking the filename breadcrumb opens the popover for its parent folder with the current file highlighted
    await panel.locator('.file-pane-crumb-file').click();
    await popover.waitFor();
    assert.equal(
      await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src/styles-redesign.css"]').getAttribute('data-current'),
      'true',
    );
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'detached' });

    // Opening a missing file shows a calm missing-file state rather than technical NOT_FOUND box
    await panel.locator('.file-pane-crumb-file').click();
    await popover.waitFor();
    await popover.locator('.breadcrumb-tree-row[data-entry-path="packages/workbench/src/missing.md"]').click();
    await popover.waitFor({ state: 'detached' });
    const missingState = panel.locator('[data-file-missing="true"]');
    await missingState.waitFor();
    assert.equal(await panel.locator('.file-pane .err, .file-pane .error-note').count(), 0);
    const missingText = await missingState.innerText();
    assert.match(missingText, /文件不存在/);
    assert.match(missingText, /该文件可能尚未创建，或已被移动、删除。/);
    assert.doesNotMatch(missingText, /未找到目标/);

    // Closing all open file pills in Files automatically collapses the sidebar
    while (await panel.locator('.task-browser-pill .task-browser-tab-close').count() > 0) {
      await panel.locator('.task-browser-pill .task-browser-tab-close').first().click();
    }
    await panel.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.chat-header-tool[data-tool="files"]').getAttribute('aria-expanded'), 'false');

    // 8. Standalone ConversationChangesCard outside TaskBrowserWorkspace still uses Dialog fallback
    assert.deepEqual(await menuItems(page.locator('#standalone-fallback .conversation-change-row').first()), ['查看差异', '复制路径']);
    await dismissMenu();
    await page.locator('#standalone-fallback .conversation-change-row').first().click();
    await page.locator('dialog[open] .conversation-changes-detail').waitFor();
    await page.keyboard.press('Escape');

    assert.deepEqual(errors, []);
  },
);
