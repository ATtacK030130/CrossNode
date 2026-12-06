import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

async function buildBundle(entrySource: string, stubTerminalAndLive = false) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const plugins = stubTerminalAndLive
    ? [
        {
          name: 'batch2-stub-panes',
          setup(builder: any) {
            builder.onLoad({ filter: /ui-terminal\.tsx$/ }, () => ({
              contents: `import React from 'react';
                export function TerminalPane({active, focusRequest}) {
                  return <section data-terminal-pane={String(active)} data-focus-node={focusRequest?.node_id ?? ''} data-focus-terminal={focusRequest?.terminal_id ?? ''}>Terminal</section>;
                }`,
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
            builder.onLoad({ filter: /ui-browser-live\.tsx$/ }, () => ({
              contents: `import React, { useRef, useState } from 'react';
                import { BrowserToolbar, BrowserFailureBanner } from ${JSON.stringify(src + '/ui-browser-toolbar.tsx')};
                export function LiveBrowser({ browserId, initialState, source = 'web', preview, onOpenTerminal }) {
                  const [address, setAddress] = useState(initialState?.display_url ?? initialState?.url ?? '');
                  const inputRef = useRef(null);
                  const effectivePreview = preview && initialState?.forward_disconnected && preview.forwarded
                    ? { ...preview, forward_status: 'disconnected' }
                    : preview;
                  return (
                    <div data-fixture-browser={browserId}>
                      <BrowserToolbar
                        address={address}
                        currentUrl={initialState?.display_url ?? initialState?.url ?? ''}
                        inputRef={inputRef}
                        canGoBack={false}
                        canGoForward={false}
                        isLoading={false}
                        canStop={true}
                        disabled={false}
                        preview={effectivePreview}
                        onOpenTerminal={onOpenTerminal}
                        onAddressChange={setAddress}
                        onEditingChange={() => {}}
                        onBack={() => {}}
                        onForward={() => {}}
                        onReload={() => {}}
                        onStop={() => {}}
                        onSubmit={() => {}}
                      />
                      {initialState?.last_error ? (
                        <BrowserFailureBanner
                          failure={initialState.last_error}
                          isLocalOrService={source === 'local' || source === 'service'}
                          preview={effectivePreview}
                          onOpenTerminal={onOpenTerminal}
                        />
                      ) : null}
                    </div>
                  );
                }`,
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
  'B1 + B2 UI: dual-5173 origin badges, narrow-screen detail access, no external open for remote forwards, one-click services, and source-aware recent previews',
  { timeout: 30000 },
  async (t) => {
    const bundle = await buildBundle(
      `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TaskBrowserHeaderTools, TaskBrowserWorkspace } from '__SRC__/ui-task-browser.tsx';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';

      (window as any).rpcs = [];
      const winTab = {
        browser_id: 'tab-win',
        service_id: '',
        source: 'local',
        title: 'Vite App',
        url: 'http://localhost:5173/dashboard',
        active: true,
        status: 'running',
        preview: {
          kind: 'project_local',
          node_id: 'local',
          node_label: 'Windows',
          original_port: 5173,
          original_origin: 'http://localhost:5173',
          forwarded: false,
        },
        state: {
          browser_id: 'tab-win',
          url: 'http://localhost:5173/dashboard',
          display_url: 'http://localhost:5173/dashboard',
          title: 'Vite App',
          mode: 'agent',
          control_epoch: 1,
          viewport_epoch: 1,
          page_revision: 1,
          width: 800,
          height: 600,
          device_scale_factor: 1,
          streaming: false,
          watchers: 0,
          closed: false,
        },
      };
      const linuxTab = {
        browser_id: 'tab-linux',
        service_id: '',
        source: 'local',
        title: 'Vite App',
        url: 'http://127.0.0.1:5173/app?tab=2',
        active: true,
        status: 'running',
        preview: {
          kind: 'terminal_remote',
          node_id: 'node-linux',
          node_label: '云端 Linux',
          original_port: 5173,
          original_origin: 'http://127.0.0.1:5173',
          forwarded: true,
          terminal_id: 'term-linux',
          terminal_name: 'dev-server',
          forward_status: 'active',
        },
        state: {
          browser_id: 'tab-linux',
          url: 'http://127.0.0.1:43001/app?tab=2',
          display_url: 'http://127.0.0.1:5173/app?tab=2',
          title: 'Vite App',
          mode: 'agent',
          control_epoch: 1,
          viewport_epoch: 1,
          page_revision: 1,
          width: 800,
          height: 600,
          device_scale_factor: 1,
          streaming: false,
          watchers: 0,
          closed: false,
        },
      };
      const webTab = {
        browser_id: 'tab-web',
        service_id: '',
        source: 'web',
        title: 'Docs',
        url: 'https://docs.example/guide',
        active: true,
        status: 'running',
        state: {
          browser_id: 'tab-web',
          url: 'https://docs.example/guide',
          title: 'Docs',
          mode: 'agent',
          control_epoch: 1,
          viewport_epoch: 1,
          page_revision: 1,
          width: 800,
          height: 600,
          device_scale_factor: 1,
          streaming: false,
          watchers: 0,
          closed: false,
        },
      };
      (window as any).mockTabs = [winTab, linuxTab, webTab];
      (window as any).failReopenTerminal = false;
      (window as any).mockRecent = [
        {
          key: 'local:http://localhost:5173/dashboard',
          browser_id: 'tab-win',
          active_browser_id: 'tab-win',
          url: 'http://localhost:5173/dashboard',
          title: 'Vite App',
          source: 'local',
          preview: winTab.preview,
          action: 'focus_active',
          updated_at: '2026-11-24T00:00:05Z',
        },
        {
          key: 'term:term-linux:http://127.0.0.1:5173/app',
          browser_id: 'old-linux',
          active_browser_id: null,
          url: 'http://127.0.0.1:5173/app',
          title: 'Linux Dashboard',
          source: 'local',
          preview: linuxTab.preview,
          action: 'reopen_terminal',
          updated_at: '2026-11-24T00:00:04Z',
        },
        {
          key: 'term:term-closed:http://127.0.0.1:3000/',
          browser_id: 'old-closed',
          active_browser_id: null,
          url: 'http://127.0.0.1:3000/',
          title: 'Closed App',
          source: 'local',
          preview: {
            kind: 'terminal_remote',
            node_id: 'node-gpu',
            node_label: 'GPU Linux',
            original_port: 3000,
            original_origin: 'http://127.0.0.1:3000',
            forwarded: true,
            terminal_id: 'term-closed',
            forward_status: 'disconnected',
          },
          action: 'unavailable',
          unavailable_reason: 'terminal_closed',
          updated_at: '2026-11-24T00:00:03Z',
        },
      ];
      (window as any).fetch = async (_url: string, init: any) => {
        const req = JSON.parse(init.body);
        (window as any).rpcs.push(req);
        if (req.method === 'task_browsers.list') {
          return new Response(
            JSON.stringify({
              api_version: '1',
              ok: true,
              request_id: req.request_id,
              data: {
                tabs: (window as any).mockTabs,
                services: [{ id: 'svc-web', label: 'Web Service', url: 'http://127.0.0.1:5174/', status: 'running' }],
                service_ids: [],
                auto_open: false,
                web_enabled: true,
                recent_previews: (window as any).mockRecent,
              },
            }),
            { headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (req.method === 'task_browsers.open') {
          const opened = {
            browser_id: req.params.id,
            service_id: req.params.service_id ?? '',
            source: req.params.service_id ? 'service' : 'web',
            title: req.params.service_id ? 'Web Service' : 'Opened',
            url: req.params.url ?? 'http://127.0.0.1:5174/',
            active: true,
            status: 'running',
            state: {
              browser_id: req.params.id,
              url: req.params.url ?? 'http://127.0.0.1:5174/',
              title: 'Web Service',
              mode: 'agent',
              control_epoch: 1,
              viewport_epoch: 1,
              page_revision: 1,
              width: 800,
              height: 600,
              device_scale_factor: 1,
              streaming: false,
              watchers: 0,
              closed: false,
            },
          };
          (window as any).mockTabs = [opened, ...(window as any).mockTabs];
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: opened }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (req.method === 'terminals.preview') {
          if ((window as any).failReopenTerminal) {
            return new Response(
              JSON.stringify({
                api_version: '1',
                ok: false,
                request_id: req.request_id,
                error: { code: 'BROWSER_FAILED', message: 'Connection was refused.' },
              }),
              { status: 500, headers: { 'Content-Type': 'application/json' } },
            );
          }
          const reopened = {
            ...linuxTab,
            browser_id: req.params.id,
            title: 'Linux Dashboard Reopened',
          };
          (window as any).mockTabs = [reopened, ...(window as any).mockTabs];
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: reopened }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (req.method === 'task_browsers.close') {
          (window as any).mockTabs = (window as any).mockTabs.map((item: any) =>
            item.browser_id === req.params.browser_id ? { ...item, active: false, status: 'closed', state: null } : item,
          );
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: { closed: true } }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: {} }), {
          headers: { 'Content-Type': 'application/json' },
        });
      };

      createRoot(document.getElementById('root')!).render(
        <div style={{ width: 1200, height: 760 }}>
          <TaskBrowserWorkspace projectId="proj" target={{ kind: 'conversation', id: 'chat' }} initiallyOpen>
            <TaskBrowserHeaderTools />
            <textarea aria-label="Chat draft" />
          </TaskBrowserWorkspace>
        </div>,
      );
      `,
      true,
    );

    const env = await serveApp(t, bundle);
    if (!env) return;
    const { page } = env;

    // 1. Both 5173 tabs have identical page titles ("Vite App") yet distinct origin badges in tab strip & toolbar
    await page.locator('[data-fixture-browser="tab-win"]').waitFor();
    const winBadge = page.locator('[data-preview-origin-badge="true"]');
    assert.equal(await winBadge.textContent(), '项目 Windows · 5173');
    assert.equal(await page.getByLabel('浏览器地址').inputValue(), 'http://localhost:5173/dashboard');

    // Switch to remote Linux 5173 tab
    await page.getByRole('tab', { name: /云端 Linux · 5173/ }).click();
    await page.locator('[data-fixture-browser="tab-linux"]').waitFor();
    assert.equal(await winBadge.textContent(), '云端 Linux · 5173（已转发）');
    assert.equal(await winBadge.getAttribute('data-forwarded'), 'true');
    // Address input shows logical 127.0.0.1:5173, NEVER the ephemeral 43001 port
    assert.equal(await page.getByLabel('浏览器地址').inputValue(), 'http://127.0.0.1:5173/app?tab=2');

    // Click badge -> opens full accessible source detail with terminal name & original origin
    await winBadge.click();
    const detailRegion = page.getByRole('region', { name: '预览来源详情' });
    await detailRegion.waitFor();
    const detailText = await detailRegion.textContent();
    assert.match(detailText ?? '', /云端 Linux/);
    assert.match(detailText ?? '', /dev-server/);
    assert.match(detailText ?? '', /http:\/\/127\.0\.0\.1:5173/);

    // Switch to ordinary public web tab -> NO origin badge chrome rendered
    await page.getByRole('tab', { name: 'Docs' }).click();
    await page.locator('[data-fixture-browser="tab-web"]').waitFor();
    assert.equal(await page.locator('[data-preview-origin-badge="true"]').count(), 0);

    // 2. Open New Tab page -> verify one-click running services and source-aware recent previews
    await page.getByRole('button', { name: '新标签' }).click();
    await page.getByRole('region', { name: '最近预览' }).waitFor();

    // Unavailable terminal_closed entry shows reason + View terminal (no Reopen button)
    const closedRow = page.locator('[data-recent-preview-key="term:term-closed:http://127.0.0.1:3000/"]');
    assert.equal(await closedRow.getAttribute('data-unavailable-reason'), 'terminal_closed');
    assert.equal(await closedRow.getByRole('button', { name: '重新打开' }).count(), 0);
    await closedRow.getByRole('button', { name: '查看终端' }).click();
    const terminalPane = page.locator('[data-terminal-pane="true"]');
    await terminalPane.waitFor();
    assert.equal(await terminalPane.getAttribute('data-focus-node'), 'node-gpu');
    assert.equal(await terminalPane.getAttribute('data-focus-terminal'), 'term-closed');

    // Return to Browser New Tab -> click focus_active ("切换到标签") activates tab-win with zero open RPCs
    await page.evaluate(() => { (window as any).rpcs = []; });
    await page.getByRole('button', { name: '浏览器' }).click();
    const focusRow = page.locator('[data-recent-preview-key="local:http://localhost:5173/dashboard"]');
    await focusRow.getByRole('button', { name: '切换到标签' }).click();
    await page.locator('[data-fixture-browser="tab-win"]').waitFor();
    const openCallsAfterFocus = await page.evaluate(() =>
      (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open' || r.method === 'terminals.preview'),
    );
    assert.equal(openCallsAfterFocus.length, 0);

    // Open New Tab -> simulate remote terminal reopen failure -> verify NO "在系统浏览器打开" button!
    await page.getByRole('button', { name: '新标签' }).click();
    await page.evaluate(() => { (window as any).failReopenTerminal = true; });
    const reopenRow = page.locator('[data-recent-preview-key="term:term-linux:http://127.0.0.1:5173/app"]');
    await reopenRow.getByRole('button', { name: '重新打开' }).click();
    await page.locator('[data-open-failure-category="connection_refused"]').waitFor();
    assert.equal(
      await page.getByRole('button', { name: /在系统浏览器打开/ }).count(),
      0,
      'Remote forwarded preview failure must NEVER offer Open in system browser',
    );
    assert.equal(await page.getByRole('button', { name: '查看终端' }).count(), 1);
    await page.getByRole('button', { name: '关闭', exact: true }).click();

    // Open New Tab -> click one-click running service -> calls task_browsers.open with service_id directly
    await page.getByRole('button', { name: '新标签' }).click();
    await page.evaluate(() => { (window as any).failReopenTerminal = false; (window as any).rpcs = []; });
    await page.locator('[data-service-row="svc-web"] .task-browser-service-open').click();
    await page.waitForFunction(() =>
      (window as any).rpcs.some((r: any) => r.method === 'task_browsers.open' && r.params?.service_id === 'svc-web'),
    );

    // Now 4 tabs are active so "新标签" is disabled; close one tab first to free a slot, then reopen_terminal
    assert.equal(await page.getByRole('button', { name: '新标签' }).isDisabled(), true);
    await page.getByRole('button', { name: '关闭 Docs' }).click();
    await page.getByRole('button', { name: '新标签' }).click();
    await page.evaluate(() => { (window as any).rpcs = []; });
    await page
      .locator('[data-recent-preview-key="term:term-linux:http://127.0.0.1:5173/app"]')
      .getByRole('button', { name: '重新打开' })
      .click();
    await page.waitForFunction(() =>
      (window as any).rpcs.some(
        (r: any) =>
          r.method === 'terminals.preview' &&
          r.params?.terminal_id === 'term-linux' &&
          r.params?.url === 'http://127.0.0.1:5173/app',
      ),
    );
  },
);
