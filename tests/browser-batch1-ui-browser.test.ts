import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

async function buildBundle(entrySource: string, stubPanes = false) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const plugins = stubPanes
    ? [
        {
          name: 'stub-panes',
          setup(builder: any) {
            builder.onLoad({ filter: /ui-terminal\.tsx$/ }, () => ({
              contents: `import React from 'react'; export function TerminalPane({active}){return <section data-terminal-pane={String(active)}>Terminal</section>}`,
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
            builder.onLoad({ filter: /ui-browser-live\.tsx$/ }, () => ({
              contents: `import React from 'react'; export function LiveBrowser({browserId}){return <div data-fixture-browser={browserId}>{browserId}</div>}`,
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
          },
        },
      ]
    : [];
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: entrySource.replaceAll('__SRC__', src) },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
    plugins,
  });
  return {
    js: result.outputFiles.find((f) => f.path.endsWith('.js'))!.contents,
    css: result.outputFiles.find((f) => f.path.endsWith('.css'))?.contents ?? '',
  };
}

async function serveApp(t: TestContext, bundle: { js: Uint8Array; css: Uint8Array | string }) {
  const browser = await testBrowser(t);
  if (!browser) return null;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(bundle.js);
    } else if (req.url === '/app.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(bundle.css);
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  return { page, errors };
}

test(
  'A1 + A2 + A3(IME/Esc/Ctrl+L) + A4 + A5 UI: LiveBrowser toolbar state, out-of-band stop, IME Enter guard, popup notices, and error recovery',
  { timeout: 30000 },
  async (t) => {
    const bundle = await buildBundle(`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { LiveBrowser } from '__SRC__/ui-browser-live.tsx';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';
      const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
      (window as any).rpcs = [];
      (window as any).terminalClicks = 0;
      (window as any).holdNav = false;
      (window as any).releaseNav = null;
      (window as any).streamController = null;
      (window as any).mockState = {
        browser_id: 'b1', mode: 'agent', control_epoch: 1, owner_id: null, owner_control_mode: null,
        controller_session_id: null, page_revision: 1, viewport_epoch: 1, width: 600, height: 400,
        device_scale_factor: 1, title: 'Home', url: 'https://docs.example/home', streaming: true,
        watchers: 1, closed: false, navigation_mode: 'public_web', presentation: 'stream', native_focused: false,
        can_go_back: false, can_go_forward: false, loading: false, load_phase: 'idle', navigation_id: 1,
        last_error: null, popup_notice: null, capabilities: { stop: true, navigation_state: true },
        owner_lease_expires_at: null, agent_lease_expires_at: null,
      };
      (window as any).fetch = async (url: string | URL, init: any) => {
        const href = String(url);
        if (href.includes('/api/v1/browser-stream')) {
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              (window as any).streamController = controller;
              const frame = {
                type: 'frame', browser_id: 'b1', sequence: 1, data: png1x1, mime_type: 'image/png',
                width: 600, height: 400, viewport_width: 600, viewport_height: 400,
                viewport_epoch: 1, page_revision: (window as any).mockState.page_revision,
                state: (window as any).mockState,
              };
              controller.enqueue(encoder.encode(JSON.stringify(frame) + '\\n'));
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
        }
        const req = JSON.parse(init.body);
        (window as any).rpcs.push(req);
        if (req.method === 'task_browsers.control') {
          if (req.params.action === 'take') {
            (window as any).mockState = { ...(window as any).mockState, mode: 'owner', owner_id: req.params.owner_id, control_epoch: (window as any).mockState.control_epoch + 1 };
          } else {
            (window as any).mockState = { ...(window as any).mockState, mode: 'agent', owner_id: null, control_epoch: (window as any).mockState.control_epoch + 1 };
          }
        } else if (req.method === 'task_browsers.input') {
          (window as any).mockState = { ...(window as any).mockState, loading: true, load_phase: 'loading', navigation_id: (window as any).mockState.navigation_id + 1 };
          if ((window as any).holdNav) {
            await new Promise<void>((resolve) => { (window as any).releaseNav = resolve; });
          } else if (req.params.input.type === 'navigate') {
            (window as any).mockState = { ...(window as any).mockState, url: req.params.input.url, can_go_back: true, loading: false, load_phase: 'idle', page_revision: (window as any).mockState.page_revision + 1 };
          }
        } else if (req.method === 'task_browsers.stop') {
          (window as any).mockState = { ...(window as any).mockState, loading: false, load_phase: 'stopped', page_revision: (window as any).mockState.page_revision + 1 };
          (window as any).releaseNav?.();
        }
        return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: (window as any).mockState }), { headers: { 'Content-Type': 'application/json' } });
      };
      createRoot(document.getElementById('root')!).render(
        <div style={{ width: 640, height: 520 }}>
          <LiveBrowser
            base={{ project_id: 'p1', target: { kind: 'conversation', id: 'c1' } }}
            browserId="b1"
            source="local"
            initialState={(window as any).mockState}
            onOpenTerminal={() => { (window as any).terminalClicks++; }}
            onOpenPublicTab={(url: string) => { (window as any).publicTab = url; }}
          />
        </div>
      );
      (window as any).pushState = (patch: any) => {
        (window as any).mockState = { ...(window as any).mockState, ...patch, page_revision: (window as any).mockState.page_revision + 1 };
        const controller = (window as any).streamController;
        if (controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'state', state: (window as any).mockState }) + '\\n'));
        }
      };
    `);
    const app = await serveApp(t, bundle);
    if (!app) return;
    const { page } = app;

    const backBtn = page.getByRole('button', { name: '后退', exact: true });
    const fwdBtn = page.getByRole('button', { name: '前进', exact: true });
    const address = page.getByRole('textbox', { name: '浏览器地址', exact: true });

    // A1: initial Back & Forward disabled
    assert.equal(await backBtn.isDisabled(), true);
    assert.equal(await fwdBtn.isDisabled(), true);

    // A3 IME: Enter during composition must NOT submit; next Enter submits ONCE
    await address.click();
    await address.fill('https://docs.example/ime');
    await address.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    });
    assert.equal(
      await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.input').length),
      0,
      'IME confirmation Enter must not navigate',
    );
    await address.press('Enter');
    await page.waitForFunction(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.input').length === 1);
    assert.equal(await backBtn.isDisabled(), false, 'Back button enables once history has a previous entry');

    // Esc reverts edited address bar back to current URL
    await address.click();
    await address.fill('https://typed-but-cancelled.example');
    await address.press('Escape');
    assert.equal(await address.inputValue(), 'https://docs.example/ime');

    // Searching from a local preview must not navigate its same-origin page.
    await address.fill('github 项目');
    await address.press('Enter');
    const opened = new URL(await page.evaluate(() => (window as any).publicTab));
    assert.equal(opened.hostname, 'www.bing.com');
    assert.equal(opened.searchParams.get('q'), 'github 项目');
    assert.equal(await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.input').length), 1);

    // A2: Stop button appears during slow navigate and executes out-of-band without waiting for input RPC
    await page.evaluate(() => { (window as any).holdNav = true; });
    await address.click();
    await address.fill('https://docs.example/slow');
    await address.press('Enter');
    const stopBtn = page.locator('[data-browser-action="stop"]');
    await stopBtn.waitFor();
    assert.equal(await stopBtn.isDisabled(), false, 'Stop button must stay enabled while navigation is pending');
    await stopBtn.click();
    await page.waitForFunction(() => (window as any).rpcs.some((r: any) => r.method === 'task_browsers.stop'));
    await page.locator('.task-browser-stream-state').filter({ hasText: '已停止' }).waitFor();

    // A4: popup limit & requires_window banner
    await page.evaluate(() => {
      (window as any).pushState({
        popup_notice: {
          id: 'p-1', kind: 'requires_window', url: 'https://accounts.example/login',
          external_url: 'https://docs.example/', reason: '此流程需要独立窗口。', at: new Date().toISOString(),
        },
      });
    });
    await page.locator('[data-popup-kind="requires_window"]').waitFor();
    assert.equal(await page.getByRole('button', { name: '在系统浏览器打开原站', exact: true }).count(), 1);

    // A5: structured connection_refused failure banner with terminal button
    await page.evaluate(() => {
      (window as any).pushState({
        load_phase: 'error',
        last_error: {
          category: 'connection_refused', stage: 'navigation',
          message: 'Page navigation failed: Connection was refused.', url: 'http://localhost:5173/',
          uncertain: true, at: new Date().toISOString(),
        },
      });
    });
    await page.locator('[data-failure-category="connection_refused"]').waitFor();
    await page.getByRole('button', { name: '查看终端', exact: true }).click();
    assert.equal(await page.evaluate(() => (window as any).terminalClicks), 1);
  },
);

test(
  'A3 + A5 UI: opening a slow link expands panel immediately without stealing chat focus, and failed open renders actionable recovery card',
  { timeout: 30000 },
  async (t) => {
    const bundle = await buildBundle(`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TaskBrowserWorkspace, TaskBrowserHeaderTools } from '__SRC__/ui-task-browser.tsx';
      import { ReplyLink } from '__SRC__/ui-file-refs.tsx';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';
      (window as any).rpcs = [];
      (window as any).tabs = [];
      (window as any).openMode = 'hold';
      (window as any).resolveOpen = null;
      (window as any).rejectOpen = null;
      (window as any).fetch = async (_url: string, init: any) => {
        const req = JSON.parse(init.body);
        (window as any).rpcs.push(req);
        if (req.method === 'task_browsers.list') {
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: { tabs: (window as any).tabs, services: [], service_ids: [], auto_open: false, web_enabled: true } }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (req.method === 'task_browsers.open') {
          if ((window as any).openMode === 'hold') {
            return await new Promise<Response>((resolve) => {
              (window as any).resolveOpen = () => {
                const tab = { browser_id: req.params.id, service_id: '', source: 'web', title: 'Slow Docs', url: req.params.url, active: true, status: 'running', state: null };
                (window as any).tabs.push(tab);
                resolve(new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: tab }), { headers: { 'Content-Type': 'application/json' } }));
              };
            });
          }
          if ((window as any).openMode === 'refused') {
            return new Response(JSON.stringify({
              api_version: '1', ok: false, request_id: req.request_id,
              error: { code: 'BROWSER_EFFECT_UNKNOWN', message: 'Page navigation failed: Connection was refused. The page may have loaded before the error; its external effects remain unconfirmed.', outcome: 'unknown' },
            }), { status: 500, headers: { 'Content-Type': 'application/json' } });
          }
          if ((window as any).openMode === 'snapshot_failed') {
            return new Response(JSON.stringify({
              api_version: '1', ok: false, request_id: req.request_id,
              error: { code: 'BROWSER_EFFECT_UNKNOWN', message: 'Initial page snapshot failed: Timed out. The page may have loaded before the error; its external effects remain unconfirmed.', outcome: 'unknown' },
            }), { status: 500, headers: { 'Content-Type': 'application/json' } });
          }
        }
        if (req.method === 'task_browsers.close') {
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: { closed: true } }), { headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error('Unexpected RPC ' + req.method);
      };
      createRoot(document.getElementById('root')!).render(
        <div style={{ width: 1200, height: 700 }}>
          <TaskBrowserWorkspace projectId="p1" target={{ kind: 'conversation', id: 'c1' }}>
            <TaskBrowserHeaderTools />
            <ReplyLink href="https://slow.example/docs">Slow Docs</ReplyLink>
            <ReplyLink href="http://localhost:5173/app">Local App</ReplyLink>
            <ReplyLink href="https://snap.example/page">Snap Page</ReplyLink>
            <textarea aria-label="Chat draft" />
          </TaskBrowserWorkspace>
        </div>
      );
    `, true);
    const app = await serveApp(t, bundle);
    if (!app) return;
    const { page } = app;

    // 1. Open slow link from chat via context menu ("在侧边浏览器中打开")
    await page.getByRole('link', { name: 'Slow Docs' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在侧边浏览器中打开' }).click();

    // Panel expands IMMEDIATELY showing opening placeholder before task_browsers.open resolves
    await page.locator('[data-browser-opening]').waitFor();
    assert.equal(await page.locator('.task-browser-pending-dest').textContent(), 'slow.example/docs');

    // User focuses chat draft and types while slow page is still opening
    const chat = page.getByRole('textbox', { name: 'Chat draft' });
    await chat.click();
    await chat.type('still typing');

    // User collapses the panel before slow page resolves
    await page.getByRole('button', { name: '收起工具栏', exact: true }).click();
    await chat.click();
    assert.equal(await page.locator('[data-tool-layout]').count(), 0);

    // Slow open resolves later: must NOT reopen panel or steal chat focus, and shows unread indicator
    await page.evaluate(() => (window as any).resolveOpen?.());
    await page.locator('[aria-label="新页面"]').waitFor();
    assert.equal(await page.locator('[data-tool-layout]').count(), 0, 'Collapsed panel must stay collapsed');
    assert.equal(await chat.evaluate((el) => document.activeElement === el), true, 'Chat focus must not be stolen');

    // 2. Local connection_refused failure renders actionable card with 查看终端 + 重新打开
    await page.evaluate(() => { (window as any).openMode = 'refused'; });
    await page.getByRole('link', { name: 'Local App' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在侧边浏览器中打开' }).click();
    await page.locator('[data-open-failure-category="connection_refused"]').waitFor();
    assert.equal(await page.getByRole('button', { name: '查看终端', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: '重新打开', exact: true }).count(), 1);

    // 3. Initial snapshot failure after navigation renders uncertain state with 核对状态 and does NOT auto-replay
    const opensBeforeSnap = await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length);
    await page.evaluate(() => { (window as any).openMode = 'snapshot_failed'; });
    await page.getByRole('link', { name: 'Snap Page' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在侧边浏览器中打开' }).click();
    await page.locator('[data-open-failure-category="snapshot_failed"][data-failure-uncertain="true"]').waitFor();
    assert.equal(await page.getByRole('button', { name: '核对状态', exact: true }).count(), 1);
    await page.waitForTimeout(150);
    const opensAfterSnap = await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length);
    assert.equal(opensAfterSnap, opensBeforeSnap + 1, 'Uncertain open failure must never auto-replay');
  },
);

test(
  'A2 + A5 UI: LiveBrowser stops slow navigation out-of-band, keeps stream distinct from document failures, and reconnects same browser_id',
  { timeout: 30000 },
  async (t) => {
    const bundle = await buildBundle(`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { LiveBrowser } from '__SRC__/ui-browser-live.tsx';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';
      const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
      (window as any).rpcs = [];
      (window as any).streamOpens = [];
      (window as any).closeStream = null;
      (window as any).releaseNav = null;
      (window as any).liveState = {
        browser_id: 'stream-1', mode: 'agent', control_epoch: 1, owner_id: null, owner_control_mode: null,
        controller_session_id: null, page_revision: 1, viewport_epoch: 1, width: 640, height: 480,
        device_scale_factor: 1, title: 'Stream Home', url: 'https://stream.example/home', streaming: true,
        watchers: 1, closed: false, navigation_mode: 'public_web', presentation: 'stream', native_focused: false,
        can_go_back: false, can_go_forward: false, loading: false, load_phase: 'idle', navigation_id: 1,
        last_error: null, popup_notice: null, capabilities: { stop: true, navigation_state: true },
        owner_lease_expires_at: null, agent_lease_expires_at: null,
      };
      (window as any).fetch = async (url: string | URL, init: any) => {
        const href = String(url);
        if (href.includes('/api/v1/browser-stream')) {
          (window as any).streamOpens.push(href);
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              const frame = {
                type: 'frame', browser_id: 'stream-1', sequence: 1, data: png1x1, mime_type: 'image/png',
                width: 640, height: 480, viewport_width: 640, viewport_height: 480,
                viewport_epoch: 1, page_revision: (window as any).liveState.page_revision,
                state: (window as any).liveState,
              };
              controller.enqueue(encoder.encode(JSON.stringify(frame) + '\\n'));
              (window as any).closeStream = () => { try { controller.close(); } catch {} };
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
        }
        const req = JSON.parse(init.body);
        (window as any).rpcs.push(req);
        if (req.method === 'task_browsers.control' && req.params.action === 'take') {
          (window as any).liveState = { ...(window as any).liveState, mode: 'owner', owner_id: req.params.owner_id, owner_control_mode: 'automatic', control_epoch: (window as any).liveState.control_epoch + 1 };
        } else if (req.method === 'task_browsers.input' && req.params.input.type === 'navigate') {
          (window as any).liveState = { ...(window as any).liveState, loading: true, load_phase: 'loading', navigation_id: (window as any).liveState.navigation_id + 1 };
          await new Promise<void>((resolve) => { (window as any).releaseNav = resolve; });
        } else if (req.method === 'task_browsers.stop') {
          (window as any).liveState = { ...(window as any).liveState, loading: false, load_phase: 'stopped', page_revision: (window as any).liveState.page_revision + 1 };
          (window as any).releaseNav?.();
        }
        return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: (window as any).liveState }), { headers: { 'Content-Type': 'application/json' } });
      };
      createRoot(document.getElementById('root')!).render(
        <div style={{ width: 680, height: 520 }}>
          <LiveBrowser base={{ project_id: 'p1', target: { kind: 'conversation', id: 'c1' } }} browserId="stream-1" initialState={(window as any).liveState} />
        </div>
      );
    `);
    const app = await serveApp(t, bundle);
    if (!app) return;
    const { page } = app;

    // Wait for live frame
    await page.locator('.task-browser-stream-state').filter({ hasText: '实时' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '后退', exact: true }).isDisabled(), true);

    // Start slow navigation and stop out-of-band
    const address = page.getByRole('textbox', { name: '浏览器地址', exact: true });
    await address.click();
    await address.fill('https://stream.example/slow');
    await address.press('Enter');
    const stopBtn = page.locator('[data-browser-action="stop"]');
    await stopBtn.waitFor();
    await stopBtn.click();
    await page.waitForFunction(() => (window as any).rpcs.some((r: any) => r.method === 'task_browsers.stop'));
    await page.locator('.task-browser-stream-state').filter({ hasText: '已停止' }).waitFor();

    // Simulate stream disconnect -> distinct disconnected UI + reconnects SAME browser_id
    await page.evaluate(() => (window as any).closeStream?.());
    await page.locator('[data-stream-disconnected="true"]').waitFor();
    await page.getByRole('button', { name: '重新连接画面', exact: true }).click();
    await page.locator('.task-browser-stream-state').filter({ hasText: '已停止' }).waitFor();
    const opens = await page.evaluate(() => (window as any).streamOpens as string[]);
    assert.equal(opens.length, 2);
    assert.ok(opens.every((href) => href.includes('browser_id=stream-1')));

    await address.fill('github');
    await address.press('Enter');
    // The local loading state appears before control acquisition and input dispatch.
    await page.waitForFunction(() => (window as any).rpcs
      .filter((r: any) => r.method === 'task_browsers.input' && r.params.input.type === 'navigate').length >= 2);
    assert.deepEqual(await page.evaluate(() => (window as any).rpcs
      .filter((r: any) => r.method === 'task_browsers.input' && r.params.input.type === 'navigate')
      .map((r: any) => r.params.input.url)), ['https://stream.example/slow', 'https://www.bing.com/search?q=github']);
    await stopBtn.click();
  },
);
