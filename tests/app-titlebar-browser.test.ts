import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Unified AppTitlebar hosts right dock controls, conversation header, left rail collapse, and Crossnode drafting-key window controls (plus clean Web fallback & 390px mobile fit)',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useEffect, useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { AppTitlebar, TitlebarCenterPortal, TitlebarProvider } from ${JSON.stringify(src + '/ui-titlebar.tsx')};
          import { BackgroundTasksIndicator } from ${JSON.stringify(src + '/ui-background-tasks.tsx')};
          import { TaskBrowserWorkspace, TaskBrowserHeaderTools, useTaskBrowserTools } from ${JSON.stringify(src + '/ui-task-browser.tsx')};
          import { ChangesSummary } from ${JSON.stringify(src + '/ui-changes-summary.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};
          import ${JSON.stringify(src + '/styles-background-tasks.css')};

          const mockProject = {
            id: 'proj-work',
            name: 'work',
            root: 'D:\\\\PythonCode\\\\Agent\\\\work',
            node_id: 'local-project-work',
            open: true,
            created_at: new Date().toISOString(),
            git_summary: {
              checkout_id: 'primary',
              state: 'ready',
              is_git_repo: true,
              head_ref: 'master',
              head_oid: 'a1b2c3d4e5f6',
              detached: false,
              unborn: false,
              upstream: null,
              ahead: 0,
              behind: 0,
              counts: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 },
              dirty: true,
              stale: false,
              observed_at: new Date().toISOString(),
            },
          };

          function ChatInsideShell() {
            const tools = useTaskBrowserTools();
            const registerOverviewHost = tools?.registerOverviewHost;
            useEffect(() => {
              if (!registerOverviewHost) return;
              registerOverviewHost({
                project: mockProject as any,
                conversationId: 'conv-titlebar-1',
                provider: 'claude',
                model: 'claude-opus-4-6',
                agentProfileId: 'prof-claude',
                active: false,
                readOnly: false,
                refreshKey: '1',
              });
              return () => registerOverviewHost(null);
            }, [registerOverviewHost]);

            return (
              <section className="panel chat-pane" style={{ display: 'flex', flexDirection: 'column', height: '100%', border: 0, borderRadius: 0 }}>
                <TitlebarCenterPortal>
                  <div className="app-titlebar-center-inner">
                    <div className="app-titlebar-center-lead">
                      <span className="conversation-title-text">自定义无边框一体顶栏验收</span>
                    </div>
                    <div className="app-titlebar-drag-spacer" />
                    <div className="app-titlebar-center-meta">
                      <ChangesSummary conversationId="conv-titlebar-1" projectId="proj-work" />
                    </div>
                  </div>
                </TitlebarCenterPortal>
                <header className="solo-chat-header">
                  <div className="chat-header-tools">
                    <TaskBrowserHeaderTools />
                  </div>
                </header>
                <div style={{ flex: 1, padding: '20px 24px', color: 'var(--ink-2)' }}>
                  主对话内容区
                </div>
              </section>
            );
          }

          function ShellFixture() {
            const [railOpen, setRailOpen] = useState(true);
            return (
              <TitlebarProvider>
                <div className="app" data-rail-collapsed={!railOpen ? 'true' : undefined}>
                  <AppTitlebar
                    railOpen={railOpen}
                    onToggleRail={() => setRailOpen((v) => !v)}
                    rightStatus={<BackgroundTasksIndicator projectId="proj-work" placement="bottom" />}
                  />
                  <aside className="rail">
                    <div style={{ padding: 12, color: 'var(--ink-2)', fontSize: 13 }}>工作区会话列表</div>
                  </aside>
                  <main className="main" id="main">
                    <TaskBrowserWorkspace projectId="proj-work" target={{ kind: 'conversation', id: 'conv-titlebar-1' }}>
                      <ChatInsideShell />
                    </TaskBrowserWorkspace>
                  </main>
                </div>
              </TitlebarProvider>
            );
          }

          createRoot(document.getElementById('root')!).render(<ShellFixture />);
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
        switch (rpc.method) {
          case 'task_browsers.list':
            data = { enabled: true, web_enabled: false, auto_open: false, service_ids: [], tabs: [], services: [] };
            break;
          case 'files.external_capabilities':
            data = { platform: 'win32', editor: null, default_app: false, reveal: true };
            break;
          case 'projects.inspect':
            data = { node: { id: 'local-project-work', platform: 'win32', arch: 'x64', hostname: 'work' }, workspace: { id: 'proj-work', name: 'work', root: 'D:\\PythonCode\\Agent\\work' } };
            break;
          case 'git.summary':
            data = {
              state: 'ready', is_git_repo: true, repository_root_outside_workspace: false, subproject_prefix: '',
              repo_root: 'D:\\PythonCode\\Agent\\work', git_dir: 'D:\\PythonCode\\Agent\\work\\.git', git_common_dir: 'D:\\PythonCode\\Agent\\work\\.git',
              in_progress_operation: null, branch: { head: 'master', oid: 'a1b2c3d4', detached: false, unborn: false, upstream: null, ahead: 0, behind: 0 },
              counts: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 }, dirty: true, truncated: false, omitted_paths: 0,
              has_custom_filters: false, unavailable_reason: null, observed_at: now, checkout_id: 'primary', stale: false, cached: false, execution_node: 'local-project-work', read_only: true,
            };
            break;
          case 'git.status':
            data = {
              checkout_id: 'primary', entries: [{ status: ' M', path: 'a.ts', original_path: null, additions: 4, deletions: 1, binary: false, staged: false, unstaged: true, untracked: false, conflicted: false }],
              omitted_paths: 0, truncated: false, repository_root_outside_workspace: false,
              stats: { tracked_additions: 4, tracked_deletions: 1, untracked_additions: 0, tracked_files: 1, staged_files: 0, unstaged_files: 1, untracked_files: 0, conflicted_files: 0, binary_files: 0, truncated: false, unborn: false },
              repo_state: { branch: 'master', oid: 'a1b2c3d4', detached: false, unborn: false, upstream: null, ahead: 0, behind: 0, in_progress_operation: null, conflicted: false, can_commit: true, commit_blocked_reason: null },
            };
            break;
          case 'conversations.changes_summary':
            data = { additions: 4, deletions: 1, files: [{ id: 'f1', path: 'a.ts', node_id: 'local', additions: 4, deletions: 1, restored: false }] };
            break;
          case 'conversations.mcp.status':
            data = { status: 'available', observed_at: now, native_session_id: 'n1', reconnect_allowed: false, servers: [], conversation_id: 'conv-titlebar-1', conversation_revision: 1, session_id: 's1' };
            break;
          case 'background_tasks.list':
            data = {
              tasks: [
                {
                  id: 'bg-turn-1',
                  kind: 'model_turn',
                  tier: 'running',
                  status: 'running',
                  title: '正在构建工作台',
                  project_id: 'proj-work',
                  project_name: 'work',
                  started_at: now,
                  can_stop: true,
                },
                {
                  id: 'bg-cmd-2',
                  kind: 'command',
                  tier: 'running',
                  status: 'running',
                  title: 'npm run verify',
                  project_id: 'proj-work',
                  project_name: 'work',
                  started_at: now,
                  can_stop: true,
                },
              ],
            };
            break;
          case 'extensions.preview':
            data = { blocking_issues: [], effective_hash: 'sha256:1', snapshot: { extensions: [] } };
            break;
          default:
            data = {};
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ api_version: '1', ok: true, request_id: rpc.request_id ?? 'req', data }));
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html>
        <html lang="zh-CN" data-theme="light">
          <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head>
          <body><div id="root"></div><script type="module" src="/app.js"></script></body>
        </html>`);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

    // 1. Desktop mode (with windowControls bridge): verify 40px unified titlebar, dock placement, rail toggle & bespoke controls
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.addInitScript(() => {
      const actions: string[] = [];
      (window as any).__winActions = actions;
      (window as any).crossnodeDesktop = Object.freeze({
        protocol: 3,
        windowLabel: 'main',
        setTheme: async () => {},
        windowControls: Object.freeze({
          platform: 'win32',
          minimize: async () => { actions.push('minimize'); },
          toggleMaximize: async () => { actions.push('toggleMaximize'); },
          close: async () => { actions.push('close'); },
          startDragging: async () => { actions.push('startDragging'); },
          startResizeDragging: async (dir: string) => { actions.push(`resize:${dir}`); },
          getState: async () => ({ maximized: false, fullscreen: false }),
        }),
      });
    });

    await page.goto(baseUrl);
    await page.locator('.overview-pane').getByText('master').waitFor();

    // Verify 40px titlebar at y=0 and Overview panel directly beneath at y=40 with ZERO redundant dock-bar or overview-pane-head
    const titlebarBox = await page.locator('.app-titlebar').boundingBox();
    const panelBox = await page.locator('.task-browser-panel').boundingBox();
    assert.ok(titlebarBox && Math.abs(titlebarBox.y) <= 1 && Math.abs(titlebarBox.height - 40) <= 1, `Titlebar should be 40px at y=0, got ${JSON.stringify(titlebarBox)}`);
    assert.ok(panelBox && Math.abs(panelBox.y - 40) <= 1, `Right dock should sit directly under 40px titlebar, got y=${panelBox?.y}`);
    assert.equal(await page.locator('.task-browser-dock-bar').count(), 0, 'Hosted titlebar mode must omit duplicate .task-browser-dock-bar inside panel');
    assert.equal(await page.locator('.overview-pane-head').count(), 0, 'Overview title bar must remain omitted under unified titlebar');
    assert.equal(await page.locator('.app-titlebar-right .chat-header-tool[data-tool="overview"]').count(), 1, 'Overview toggle must live in AppTitlebar right zone');
    assert.equal(await page.locator('.chat-header-tool[data-tool="overview"]').count(), 1, 'Strictly one Overview toggle in entire DOM');
    assert.equal(await page.locator('.app-titlebar-center').getByText('自定义无边框一体顶栏验收').count(), 1);

    // Collapsing Overview keeps the tool strip anchored in AppTitlebar right zone (zero jumping)
    const overviewBtn = page.locator('.app-titlebar-right .chat-header-tool[data-tool="overview"]');
    const beforeX = (await overviewBtn.boundingBox())!.x;
    await overviewBtn.click();
    assert.equal(await page.locator('.task-browser-panel').count(), 0);
    const afterX = (await overviewBtn.boundingBox())!.x;
    assert.ok(Math.abs(beforeX - afterX) <= 1, `Tool strip must stay anchored in titlebar when toggling (before=${beforeX}, after=${afterX})`);
    await overviewBtn.click();
    await page.locator('.overview-pane').waitFor();

    // Left rail collapse toggle
    const railToggle = page.locator('.app-titlebar-rail-toggle');
    await railToggle.click();
    assert.equal(await page.locator('.app').getAttribute('data-rail-collapsed'), 'true');
    const collapsedRailBox = await page.locator('.rail').boundingBox();
    assert.ok(!collapsedRailBox || collapsedRailBox.width <= 1);
    await railToggle.click();
    assert.equal(await page.locator('.app').getAttribute('data-rail-collapsed'), null);

    // Bespoke Crossnode window controls: Minimize, Maximize/Restore, Close + live state sync + unfocused dimming
    assert.equal(await page.locator('.app-titlebar-resize-n').count(), 1, 'Top resize edge active when normal');
    await page.locator('.win-ctrl[data-action="minimize"]').click();
    await page.locator('.win-ctrl[data-action="maximize"]').click();
    await page.locator('.win-ctrl[data-action="close"]').click();

    // Drag spacer single click -> startDragging; double click -> toggleMaximize
    const spacer = page.locator('.app-titlebar-drag-spacer');
    const spacerBox = (await spacer.boundingBox())!;
    await page.mouse.click(spacerBox.x + spacerBox.width / 2, spacerBox.y + spacerBox.height / 2);
    await page.mouse.dblclick(spacerBox.x + spacerBox.width / 2, spacerBox.y + spacerBox.height / 2);

    const actions: string[] = await page.evaluate(() => (window as any).__winActions);
    assert.ok(actions.includes('minimize'));
    assert.ok(actions.includes('toggleMaximize'));
    assert.ok(actions.includes('close'));
    assert.ok(actions.includes('startDragging'));

    // Window state event updates maximize glyph & unfocused dimming and hides top resize edge when maximized
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('crossnode:window-state', { detail: { maximized: true, fullscreen: false, focused: false } }));
    });
    assert.equal(await page.locator('.win-ctrl[data-action="maximize"]').getAttribute('data-maximized'), 'true');
    assert.equal(await page.locator('.win-controls').getAttribute('data-focused'), 'false');
    assert.equal(await page.locator('.app-titlebar-resize-n').count(), 0, 'Top resize edge hidden when maximized');

    // BackgroundTasksIndicator sits in AppTitlebar right zone (left of dock tools) and opens downward without triggering window drag
    const bgPill = page.locator('.app-titlebar-right .app-titlebar-status .bg-tasks-pill');
    await bgPill.waitFor();
    const bgPillBox = (await bgPill.boundingBox())!;
    const overviewBeforeBgBox = (await page.locator('.app-titlebar-right .chat-header-tool[data-tool="overview"]').boundingBox())!;
    assert.ok(bgPillBox.x + bgPillBox.width <= overviewBeforeBgBox.x + 1, 'Background tasks pill must sit to the left of dock tools');
    await bgPill.click();
    const bgPopover = page.locator('.bg-tasks-popover[data-placement="bottom"]');
    await bgPopover.waitFor();
    const bgPopoverBox = (await bgPopover.boundingBox())!;
    assert.ok(bgPopoverBox.y >= titlebarBox!.y + titlebarBox!.height, `Titlebar popover must open downward below titlebar (got y=${bgPopoverBox.y})`);
    assert.ok(bgPopoverBox.x >= 8 && bgPopoverBox.x + bgPopoverBox.width <= 1360 - 8, 'Titlebar popover must stay within viewport horizontally');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.bg-tasks-popover').count(), 0, 'Escape must close background tasks popover');

    // Light & Dark zero overflow check
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(desktopOverflow <= 1, `Desktop should not horizontally overflow (got ${desktopOverflow}px)`);
    assert.deepEqual(errors, [], `Expected zero page errors in desktop mode: ${errors.join('; ')}`);
    await page.close();

    // 2. Web mode (no windowControls) + 390x844 mobile viewport: zero window buttons, zero horizontal overflow
    const webPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    webPage.setDefaultTimeout(8000);
    const webErrors: string[] = [];
    webPage.on('pageerror', (err) => webErrors.push(err.message));
    await webPage.goto(baseUrl);
    await webPage.locator('.app-titlebar').waitFor();
    assert.equal(await webPage.locator('.win-controls').count(), 0, 'Web mode must not render desktop window controls');
    const mobileBgPill = webPage.locator('.app-titlebar-right .app-titlebar-status .bg-tasks-pill');
    await mobileBgPill.waitFor();
    assert.equal(await mobileBgPill.locator('.bg-tasks-pill-short').isVisible(), true, 'Narrow titlebar must compact pill to count');
    assert.equal(await mobileBgPill.locator('.bg-tasks-pill-full').isVisible(), false, 'Narrow titlebar must hide full pill label');
    const mobileOverflow = await webPage.evaluate(() => document.body.scrollWidth - window.innerWidth);
    assert.ok(mobileOverflow <= 1, `390px mobile viewport must not overflow (got ${mobileOverflow}px)`);
    assert.deepEqual(webErrors, [], `Expected zero page errors in Web/mobile mode: ${webErrors.join('; ')}`);
    await webPage.close();
  },
);
