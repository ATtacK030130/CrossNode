import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { testBrowser } from './helpers/browser.ts';

async function buildBundle(entrySource: string, stubPanes = false) {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const plugins = stubPanes
    ? [
        {
          name: 'stub-browser-panes',
          setup(builder: any) {
            builder.onLoad({ filter: /ui-terminal\.tsx$/ }, () => ({
              contents: `import React from 'react'; export function TerminalPane({active}){return <section data-terminal-pane={String(active)}>Terminal</section>}`,
              loader: 'tsx',
              resolveDir: process.cwd(),
            }));
            builder.onLoad({ filter: /ui-browser-live\.tsx$/ }, () => ({
              contents: `import React from 'react'; export function LiveBrowser({browserId, initialState}){return <div data-fixture-browser={browserId} data-fixture-url={initialState?.url ?? ''}>{browserId}</div>}`,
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
    loader: {
      '.png': 'empty',
      '.jpg': 'empty',
      '.webp': 'empty',
      '.mp4': 'empty',
      '.svg': 'empty',
      '.woff': 'empty',
      '.woff2': 'empty',
    },
    plugins,
  });
  return {
    js: result.outputFiles.find((f) => f.path.endsWith('.js'))!.contents,
    css: result.outputFiles.find((f) => f.path.endsWith('.css'))?.contents ?? '',
  };
}

test(
  'R6 E2E (real Edge + WorkbenchServer + LiveBrowser): Markdown HTML click goes straight to Browser, reuses state, keeps Files sticky, enforces 4-tab reuse-before-limit, and preserves source line jumps',
  { skip: process.platform !== 'win32', timeout: 120000 },
  async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-r6-e2e-'));
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const root = fixture.root;
    await fs.mkdir(path.join(root, 'demo'), { recursive: true });
    await fs.mkdir(path.join(root, 'other'), { recursive: true });
    await fs.mkdir(path.join(root, 'src'), { recursive: true });

    await fs.writeFile(
      path.join(root, 'demo', 'bike.css'),
      `html,body{margin:0;padding:0;width:100%;height:100%;font:18px sans-serif;background:#fff}
       @keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
       #wheel{position:fixed;right:20px;top:20px;width:40px;height:40px;border:4px solid #e34c26;border-top-color:#172554;border-radius:50%;pointer-events:none;z-index:1;animation:spin 2s linear infinite}
       #inc{position:fixed;inset:0;width:100%;height:100%;font-size:32px;cursor:pointer;border:0;background:#f8fafc}`,
    );
    await fs.writeFile(
      path.join(root, 'demo', 'bike.js'),
      `let n = 0;
       const btn = document.getElementById('inc');
       btn.addEventListener('click', () => {
         n += 1;
         btn.textContent = 'Count: ' + n;
         document.title = 'Bike ' + n;
       });`,
    );
    await fs.writeFile(
      path.join(root, 'demo', 'pelican-bike.html'),
      `<!doctype html><meta charset="utf-8"><title>Bike 0</title>
       <link rel="stylesheet" href="bike.css">
       <div id="wheel"></div>
       <button id="inc" type="button">Count: 0</button>
       <script src="bike.js"></script>`,
    );
    await fs.writeFile(
      path.join(root, 'demo', 'other.html'),
      `<!doctype html><meta charset="utf-8"><title>Other Page</title><h1>Other Page</h1>`,
    );
    await fs.writeFile(
      path.join(root, 'other', 'pelican-bike.html'),
      `<!doctype html><meta charset="utf-8"><title>Other Bike 0</title><h1>Other Bike</h1>`,
    );
    for (const num of [3, 4, 5, 6, 7, 8, 9]) {
      await fs.writeFile(
        path.join(root, 'demo', `extra-${num}.html`),
        `<!doctype html><meta charset="utf-8"><title>Extra ${num}</title><h1>Extra ${num}</h1>`,
      );
    }
    const sourceLines = Array.from({ length: 30 }, (_, idx) => `export const line_${idx + 1} = ${idx + 1};`).join('\n');
    await fs.writeFile(path.join(root, 'src', 'app.tsx'), sourceLines);

    const host = await Host.open(fixture.config);
    const workbench = new WorkbenchServer(host);
    const started = await workbench.listen();
    const login = await fetch(started.launch_url, { redirect: 'manual' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];

    const rpcDirect = async (method: string, params: unknown) => {
      const response = await fetch(started.endpoint + '/api/v1/rpc', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: started.endpoint,
          'Content-Type': 'application/json',
          'X-Crossnode-Control': '1',
        },
        body: JSON.stringify({ api_version: '1', request_id: randomUUID(), method, params }),
      });
      const body = (await response.json()) as any;
      assert.equal(body.ok, true, JSON.stringify(body.error));
      return body.data;
    };

    await rpcDirect('agent_profiles.create', {
      id: 'r6-profile',
      name: 'R6 fixture',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
    });
    await rpcDirect('conversations.create', {
      id: 'r6-chat',
      project_id: fixture.config.workspace.id,
      agent_profile_id: 'r6-profile',
      expected_profile_revision: 1,
    });

    const absBikePath = path.join(root, 'demo', 'pelican-bike.html').replaceAll('\\', '/');
    const reportPath = path.join(root, 'demo', '测试 报告_1.pptx').replaceAll('\\', '/');
    await fs.writeFile(reportPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
    const replyMarkdown = [
      'Deliverables:',
      '- [pelican-bike.html](demo/pelican-bike.html)',
      `- [pelican-abs](${absBikePath})`,
      '- [other-dir-bike](other/pelican-bike.html)',
      '- [extra-3.html](demo/extra-3.html)',
      '- [extra-4.html](demo/extra-4.html)',
      '- [extra-5.html](demo/extra-5.html)',
      '- [extra-6.html](demo/extra-6.html)',
      '- [extra-7.html](demo/extra-7.html)',
      '- [extra-8.html](demo/extra-8.html)',
      '- [extra-9.html](demo/extra-9.html)',
      '- [app.tsx:12](src/app.tsx:12)',
      `- :codex-file-citation{path="${reportPath}" purpose="output"}`,
    ].join('\n');

    const bundle = await buildBundle(`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TaskBrowserHeaderTools, TaskBrowserWorkspace } from '__SRC__/ui-task-browser.tsx';
      import { Markdown } from '__SRC__/ui-markdown.tsx';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';
      import '__SRC__/styles-file-viewer.css';

      (window as any).rpcLog = [];
      (window as any).rpcDone = [];
      (window as any).toolHistory = [];
      const origFetch = window.fetch.bind(window);
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        let parsedRpc: { method?: string; params?: unknown } | null = null;
        if (url.endsWith('/api/v1/rpc') && typeof init?.body === 'string') {
          try {
            parsedRpc = JSON.parse(init.body);
            (window as any).rpcLog.push({ method: parsedRpc?.method, params: parsedRpc?.params });
          } catch {}
        }
        const response = await origFetch(input, init);
        if (parsedRpc?.method) {
          (window as any).rpcDone.push({ method: parsedRpc.method, status: response.status });
        }
        return response;
      }) as typeof fetch;

      const observer = new MutationObserver(() => {
        const panel = document.querySelector<HTMLElement>('.task-browser-panel');
        const current = panel ? panel.getAttribute('data-active-tool') : 'collapsed';
        const history = (window as any).toolHistory as string[];
        if (history[history.length - 1] !== current) history.push(current ?? 'collapsed');
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-active-tool'] });

      createRoot(document.getElementById('root')!).render(
        <div style={{ width: 1200, height: 760 }}>
          <TaskBrowserWorkspace projectId=${JSON.stringify(fixture.config.workspace.id)} target={{ kind: 'conversation', id: 'r6-chat' }}>
            <div style={{ padding: 12 }}>
              <TaskBrowserHeaderTools />
              <Markdown text={${JSON.stringify(replyMarkdown)}} />
            </div>
          </TaskBrowserWorkspace>
        </div>,
      );
    `);

    // Serve the test harness HTML/JS/CSS on the same origin while proxying /api/v1/* to the real WorkbenchServer.
    const harness = createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      if (reqUrl === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(bundle.js);
        return;
      }
      if (reqUrl === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(bundle.css);
        return;
      }
      if (reqUrl.startsWith('/api/v1/')) {
        void (async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = chunks.length ? Buffer.concat(chunks) : undefined;
          const upstream = await fetch(started.endpoint + reqUrl, {
            method: req.method,
            headers: {
              Cookie: cookie,
              Origin: started.endpoint,
              'X-Crossnode-Control': '1',
              ...(req.headers['content-type'] ? { 'Content-Type': String(req.headers['content-type']) } : {}),
            },
            ...(body ? { body } : {}),
          });
          const headers: Record<string, string> = {};
          const ct = upstream.headers.get('content-type');
          if (ct) headers['Content-Type'] = ct;
          res.writeHead(upstream.status, headers);
          if (!upstream.body) {
            res.end();
            return;
          }
          const reader = upstream.body.getReader();
          req.on('close', () => { void reader.cancel().catch(() => {}); });
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!res.destroyed && !res.writableEnded) res.write(value);
            }
          } catch {
            /* client closed */
          } finally {
            if (!res.destroyed && !res.writableEnded) res.end();
          }
        })();
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    });
    await new Promise<void>((r) => harness.listen(0, '127.0.0.1', r));
    const harnessOrigin = `http://127.0.0.1:${(harness.address() as { port: number }).port}`;

    const browser = await testBrowser(t);
    t.after(async () => {
      harness.closeAllConnections();
      await new Promise<void>((r) => harness.close(() => r()));
      await workbench.close();
      await host.close();
      await fs.rm(await fs.realpath(directory), { recursive: true, force: true });
    });
    if (!browser) return;

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 });
    page.setDefaultTimeout(15000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    t.after(() => assert.deepEqual(pageErrors, []));
    await page.goto(harnessOrigin);
    const chip = (label: string) => page.locator('button.md-file', { hasText: label });
    await chip('pelican-bike.html').waitFor();

    const openCalls = () =>
      page.evaluate(() =>
        (window as any).rpcDone.filter(
          (entry: any) =>
            (entry.method === 'task_browsers.open' || entry.method === 'task_browsers.open_file') &&
            entry.status === 200,
        ).length,
      );
    const openFileCalls = () =>
      page.evaluate(() => (window as any).rpcLog.filter((entry: any) => entry.method === 'task_browsers.open_file').length);
    const previewCalls = () =>
      page.evaluate(() => (window as any).rpcLog.filter((entry: any) => entry.method === 'files.preview').length);
    const waitOpenDone = (count: number) =>
      page.waitForFunction(
        (expected: number) =>
          (window as any).rpcDone.filter(
            (entry: any) =>
              (entry.method === 'task_browsers.open' || entry.method === 'task_browsers.open_file') &&
              entry.status === 200,
          ).length >= expected,
        count,
      );

    // 1. First plain click goes straight to Browser (NEVER 'files') via single-RPC open_file and renders live interactive animation.
    await chip('pelican-bike.html').click();
    await page.locator('.task-browser-panel[data-active-tool="browser"]').waitFor();
    await page.locator('.task-browser-stream-state').filter({ hasText: '实时' }).waitFor();
    const historyAfterFirst = await page.evaluate(() => [...(window as any).toolHistory]);
    assert.ok(!historyAfterFirst.includes('files'), `first click must never flash Files panel, saw: ${JSON.stringify(historyAfterFirst)}`);
    assert.equal(await openCalls(), 1);
    assert.equal(await openFileCalls(), 1, 'cold open should use single-RPC task_browsers.open_file');
    assert.equal(await previewCalls(), 0, 'single-RPC open_file must skip separate files.preview round-trip');
    assert.equal(workbench.backend.browsers.live.size, 1);

    const firstBrowserId = [...workbench.backend.browsers.live.keys()][0]!;
    const backendPage = workbench.backend.browsers.live.get(firstBrowserId)!.page;
    const cdp = await backendPage.context().newCDPSession(backendPage);
    const { screenInfos } = await cdp.send('Emulation.getScreenInfos');
    await cdp.detach();
    assert.equal(screenInfos.find((s) => s.isPrimary)?.devicePixelRatio, 1.5,
      'The sidebar must rasterize at the viewing display scale.');
    // Verify CSS animation & script loaded via relative URLs and click directly on the streamed canvas!
    const animName = await backendPage.locator('#wheel').evaluate((el) => getComputedStyle(el).animationName);
    assert.equal(animName, 'spin');
    const canvas = page.locator('.task-browser-viewport canvas');
    await canvas.waitFor();
    // The animated project file is streamed here (no desktop bridge). Inspect
    // multiple paints, not just the initial sharp screenshot.
    const firstFrame = await canvas.getAttribute('data-frame-sequence');
    await page.waitForFunction(seq => Number(document.querySelector<HTMLCanvasElement>('.task-browser-viewport canvas')?.dataset.frameSequence) > Number(seq) + 2, firstFrame);
    assert.equal(await canvas.getAttribute('data-frame-type'), 'image/png');
    // Wait for initial viewport fit to settle so frame.viewport_epoch matches state.viewport_epoch.
    await page.waitForTimeout(350);
    const canvasBox = await canvas.boundingBox();
    assert.ok(canvasBox && canvasBox.width > 50 && canvasBox.height > 50);
    await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
    await backendPage.waitForFunction(() => document.title === 'Bike 1');
    assert.equal(await backendPage.locator('#inc').innerText(), 'Count: 1');
    assert.equal(await backendPage.title(), 'Bike 1');

    // 2. Click the exact same Markdown link again -> focuses SAME browser_id, count stays 1, 0 new opens.
    await chip('pelican-bike.html').click();
    await page.waitForTimeout(300);
    assert.equal(await openCalls(), 1, 'repeat click must not open a second tab');
    assert.equal(workbench.backend.browsers.live.size, 1);
    assert.equal(await backendPage.locator('#inc').innerText(), 'Count: 1');

    // 3. Click absolute path pointing to the same file -> focuses SAME browser_id, count stays 1, 0 new opens.
    await chip('pelican-abs').click();
    await page.waitForTimeout(300);
    assert.equal(await openCalls(), 1, 'absolute path to same file must reuse active tab');
    assert.equal(workbench.backend.browsers.live.size, 1);
    assert.equal(await backendPage.locator('#inc').innerText(), 'Count: 1');

    // 4. Manually switch to "文件" header button -> MUST stay on "文件", 0 new browser opens!
    await page.locator('button.chat-header-tool[data-tool="files"]').click();
    await page.locator('.task-browser-panel[data-active-tool="files"]').waitFor();
    await page.waitForTimeout(500);
    assert.equal(
      await page.locator('.task-browser-panel').getAttribute('data-active-tool'),
      'files',
      'manual switch to Files must remain in Files',
    );
    assert.equal(await openCalls(), 1, 'switching to Files must trigger 0 browser open requests');
    assert.equal(workbench.backend.browsers.live.size, 1);

    // 5. Clicking the chat link again returns to Browser on the SAME browser_id with Count: 1 preserved.
    await chip('pelican-bike.html').click();
    await page.locator('.task-browser-panel[data-active-tool="browser"]').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await openCalls(), 1);
    assert.equal(await backendPage.locator('#inc').innerText(), 'Count: 1');

    // 6. Navigate inside the tab to another document (demo/other.html) -> clicking pelican-bike.html opens a NEW tab!
    const currentOrigin = new URL(backendPage.url()).origin;
    await backendPage.goto(`${currentOrigin}/demo/other.html`, { waitUntil: 'domcontentloaded' });
    await chip('pelican-bike.html').click();
    await waitOpenDone(2);
    assert.equal(workbench.backend.browsers.live.size, 2, 'navigated-away tab must not be hijacked as pelican-bike.html');
    const secondBrowserId = [...workbench.backend.browsers.live.keys()].find((id) => id !== firstBrowserId)!;
    assert.ok(secondBrowserId);

    // 7. Same filename in a different directory (other/pelican-bike.html) opens an independent 3rd tab.
    await chip('other-dir-bike').click();
    await waitOpenDone(3);
    assert.equal(workbench.backend.browsers.live.size, 3);

    // 8. Fill up to the 8-tab limit (extra-3..extra-7). At 8 active tabs:
    //    - clicking already-open pelican-bike.html focuses it with NO error and NO new open;
    //    - clicking 9th distinct file (extra-9.html) shows limit_reached and does NOT create a 9th tab.
    for (const [idx, num] of [3, 4, 5, 6, 7].entries()) {
      await chip(`extra-${num}.html`).click();
      await waitOpenDone(4 + idx);
    }
    assert.equal(workbench.backend.browsers.live.size, 8);

    await chip('pelican-bike.html').click();
    await page.waitForTimeout(300);
    assert.equal(await openCalls(), 8, 'already-open file must still focus when 8 tabs are open');
    assert.equal(await page.locator('[data-open-failure-category="limit_reached"]').count(), 0);

    await chip('extra-9.html').click();
    await page.locator('[data-open-failure-category="limit_reached"]').waitFor();
    assert.equal(await openCalls(), 8, '9th distinct file must be blocked by 8-tab limit without creating a 9th tab');
    assert.equal(workbench.backend.browsers.live.size, 8);

    // 9. Ordinary source file with line number still opens in Files pane and highlights line 12.
    await chip('app.tsx:12').click();
    await page.locator('.task-browser-panel[data-active-tool="files"]').waitFor();
    await page.locator('.file-pane').waitFor();
    const markedRow = page.locator('.file-code-row[data-marked="true"][data-line="12"]');
    await markedRow.waitFor();
    assert.match(await markedRow.innerText(), /line_12/);

    // A Codex deliverable follows the same file action as a Markdown link, including spaces and CJK.
    const report = chip('测试 报告_1.pptx');
    assert.equal((await report.getAttribute('title'))?.split('\n')[0], reportPath);
    await report.click();
    await page.locator('.file-pane-note-actions').getByRole('button', { name: '用默认应用打开' }).waitFor();
    assert.equal(
      await page.evaluate(() => (window as any).rpcLog.filter((r: any) => r.method === 'files.preview').at(-1).params.path),
      reportPath,
    );

    // 10. Closing a streamed tab keeps Host alive (no unhandled rejection) and reopening creates a fresh tab.
    await page.locator('button.chat-header-tool[data-tool="browser"]').click();
    await page.locator('.task-browser-panel[data-active-tool="browser"]').waitFor();
    await rpcDirect('task_browsers.close', {
      project_id: fixture.config.workspace.id,
      target: { kind: 'conversation', id: 'r6-chat' },
      browser_id: secondBrowserId,
    });
    await page.waitForTimeout(200);
    assert.deepEqual(unhandled, [], 'closing streamed tab must not crash Host');

    await chip('pelican-bike.html').click();
    await waitOpenDone(9);
    assert.equal(workbench.backend.browsers.live.size, 8);
    assert.deepEqual(unhandled, []);
  },
);

test(
  'R6 UI deterministic: Frame-1 opening placeholder, in-flight coalescing, missing-file restore + 1-click Retry, late-result respect, and non-auto-jumping FilePane',
  { timeout: 30000 },
  async (t) => {
    const bundle = await buildBundle(
      `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TaskBrowserHeaderTools, TaskBrowserWorkspace } from '__SRC__/ui-task-browser.tsx';
      import { Markdown } from '__SRC__/ui-markdown.tsx';
      import { FilePane } from '__SRC__/ui-file-viewer.tsx';
      import '__SRC__/styles.css';
      import '__SRC__/styles-theme.css';
      import '__SRC__/styles-redesign.css';
      import '__SRC__/styles-task-browser.css';
      import '__SRC__/styles-file-viewer.css';

      (window as any).rpcs = [];
      (window as any).tabs = [];
      (window as any).toolHistory = [];
      (window as any).missingReady = false;
      (window as any).holdPreview = false;
      (window as any).releasePreview = null;
      (window as any).holdOpen = false;
      (window as any).releaseOpen = null;
      (window as any).directFilePaneOpens = [];

      const observer = new MutationObserver(() => {
        const panel = document.querySelector<HTMLElement>('.task-browser-panel');
        const current = panel ? panel.getAttribute('data-active-tool') : 'collapsed';
        const history = (window as any).toolHistory as string[];
        if (history[history.length - 1] !== current) history.push(current ?? 'collapsed');
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-active-tool'] });

      (window as any).fetch = async (_url: string, init: any) => {
        const req = JSON.parse(init.body);
        (window as any).rpcs.push(req);
        if (req.method === 'files.external_capabilities') {
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: { platform: 'win32', default_app: true, reveal: true, editor: null } }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (req.method === 'task_browsers.list') {
          return new Response(JSON.stringify({
            api_version: '1', ok: true, request_id: req.request_id,
            data: { tabs: (window as any).tabs, recent_previews: [], services: [], service_ids: [], auto_open: true, web_enabled: true },
          }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (req.method === 'files.preview') {
          const p = String(req.params.path);
          if ((window as any).holdPreview) {
            await new Promise<void>((resolve) => { (window as any).releasePreview = resolve; });
          }
          if (p.includes('missing.html') && !(window as any).missingReady) {
            return new Response(JSON.stringify({
              api_version: '1', ok: false, request_id: req.request_id,
              error: { code: 'NOT_FOUND', message: 'File does not exist.', outcome: 'rejected' },
            }), { status: 404, headers: { 'Content-Type': 'application/json' } });
          }
          const rel = p.replace(/^\\.\\//, '');
          const fileUrl = 'file:///D:/repo/' + rel;
          return new Response(JSON.stringify({
            api_version: '1', ok: true, request_id: req.request_id,
            data: { kind: 'web', path: rel, bytes: 120, file_url: fileUrl, root: 'D:\\\\repo', execution_node: 'local' },
          }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (req.method === 'task_browsers.open') {
          const makeTab = () => {
            const fileUrl = String(req.params.url);
            const rel = fileUrl.replace(/^file:\\/\\/\\/D:\\/repo\\//i, '');
            const origin = 'http://127.0.0.1:55123';
            const tab = {
              browser_id: req.params.id,
              project_id: 'p1',
              target: { kind: 'conversation', id: 'c1' },
              service_id: '',
              source: 'local',
              local_preview: { origin, authorization: 'project_file', file_url: fileUrl },
              preview: { kind: 'project_file', node_id: 'local', node_label: 'Windows', original_port: 0, original_origin: origin, forwarded: false },
              title: rel,
              url: origin + '/' + rel,
              active: true,
              status: 'running',
              state: { url: origin + '/' + rel, display_url: origin + '/' + rel },
            };
            (window as any).tabs = [tab, ...(window as any).tabs];
            return tab;
          };
          if ((window as any).holdOpen) {
            return await new Promise<Response>((resolve) => {
              (window as any).releaseOpen = () => {
                const tab = makeTab();
                resolve(new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: tab }), { headers: { 'Content-Type': 'application/json' } }));
              };
            });
          }
          const tab = makeTab();
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: tab }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (req.method === 'task_browsers.close') {
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: { closed: true } }), { headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error('Unexpected RPC: ' + req.method);
      };

      const md = [
        '- [missing.html](demo/missing.html)',
        '- [pelican-bike.html](demo/pelican-bike.html)',
        '- [late.html](demo/late.html)',
        '- [collapsed-late.html](demo/collapsed-late.html)',
      ].join('\\n');

      createRoot(document.getElementById('root')!).render(
        <div style={{ width: 1200, height: 740 }}>
          <TaskBrowserWorkspace projectId="p1" target={{ kind: 'conversation', id: 'c1' }}>
            <div style={{ padding: 12 }}>
              <TaskBrowserHeaderTools />
              <Markdown text={md} />
              <div data-direct-filepane="true">
                <FilePane
                  projectId="p1"
                  fileRef={{ path: 'demo/static-check.html' }}
                  actions={{ openFile: () => {} }}
                  onOpenWeb={(url, p) => (window as any).directFilePaneOpens.push({ url, path: p })}
                />
              </div>
            </div>
          </TaskBrowserWorkspace>
        </div>,
      );
    `,
      true,
    );

    const browser = await testBrowser(t);
    if (!browser) return;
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

    // 0. Direct FilePane showing a web file MUST NOT auto-call onOpenWeb on mount.
    await page.locator('[data-direct-filepane="true"]').getByRole('button', { name: '在浏览器中打开' }).waitFor();
    assert.equal(await page.evaluate(() => (window as any).directFilePaneOpens.length), 0);

    const mdChip = (label: string) =>
      page.locator('button.md-file').filter({ has: page.locator('.md-file-name', { hasText: new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }) });

    // 1. Missing HTML in a 0-tab session -> shows real NOT_FOUND error card in Browser; restore + 1-click Retry enters deliverable directly!
    await mdChip('missing.html').click();
    await page.locator('.task-browser-panel[data-active-tool="browser"]').waitFor();
    await page.locator('[data-open-failure-category="file_not_found"][data-file-missing="true"]').waitFor();
    assert.equal(await page.locator('.task-browser-pending-card h3').innerText(), '文件不存在');
    assert.equal(
      await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length),
      0,
    );

    await page.evaluate(() => { (window as any).missingReady = true; });
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.locator('[data-fixture-browser]').waitFor();
    assert.equal(
      await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length),
      1,
      'single click on Retry must open the restored HTML directly',
    );
    assert.ok(
      !(await page.evaluate(() => (window as any).toolHistory.includes('files'))),
      'missing -> retry flow must never detour through Files pane',
    );

    // 2. Slow files.preview + slow task_browsers.open: Frame-1 shows "正在打开 pelican-bike.html",
    //    duplicate clicks coalesce into 1 files.preview and 1 task_browsers.open.
    await page.evaluate(() => {
      (window as any).holdPreview = true;
      (window as any).holdOpen = true;
    });
    const bikeLink = mdChip('pelican-bike.html');
    await bikeLink.click();
    await page.locator('.task-browser-pending-card h3').filter({ hasText: '正在打开 pelican-bike.html' }).waitFor();
    assert.equal(await page.locator('[data-pending-open]').count(), 1);

    // Repeat click while files.preview is still pending; verify legacy fallback runs files.preview + task_browsers.list in parallel.
    await bikeLink.click();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('[data-pending-open]').count(), 1, 'concurrent preview clicks must coalesce into 1 placeholder');
    assert.equal(
      await page.evaluate(() =>
        (window as any).rpcs.filter((r: any) => r.method === 'files.preview' && r.params.path === 'demo/pelican-bike.html').length,
      ),
      1,
    );
    assert.ok(
      await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.list').length >= 2),
      'legacy fallback without task_browsers.open_file should issue task_browsers.list in parallel with files.preview',
    );

    // Release files.preview -> advances SAME placeholder into task_browsers.open (still held)
    await page.evaluate(() => { (window as any).holdPreview = false; (window as any).releasePreview?.(); });
    await page.waitForFunction(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length === 2);

    // Repeat click while task_browsers.open is still pending -> STILL only 1 open for pelican-bike.html!
    await bikeLink.click();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('[data-pending-open]').count(), 1);
    assert.equal(
      await page.evaluate(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length),
      2,
      'repeat click while task_browsers.open is pending must not send a second open request',
    );

    // Release task_browsers.open -> transitions in-place to live tab
    await page.evaluate(() => { (window as any).holdOpen = false; (window as any).releaseOpen?.(); });
    await page.locator('[data-fixture-url="http://127.0.0.1:55123/demo/pelican-bike.html"]').waitFor();
    assert.equal(await page.locator('[data-pending-open]').count(), 0);

    // 3. Late result respects user's latest choice: user switches to Files while late.html is opening -> stays on Files!
    await page.evaluate(() => { (window as any).holdOpen = true; });
    await mdChip('late.html').click();
    await page.waitForFunction(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length === 3);
    await page.locator('button.chat-header-tool[data-tool="files"]').click();
    await page.locator('.task-browser-panel[data-active-tool="files"]').waitFor();
    await page.evaluate(() => { (window as any).holdOpen = false; (window as any).releaseOpen?.(); });
    await page.waitForTimeout(200);
    assert.equal(
      await page.locator('.task-browser-panel').getAttribute('data-active-tool'),
      'files',
      'late open completion must not pull user back from Files',
    );
    assert.equal(
      await page.locator('button.chat-header-tool[data-tool="browser"] .task-browser-unread').count(),
      1,
      'background completion marks Browser unread',
    );

    // 4. Late result when user collapses the sidebar while opening -> stays collapsed!
    await page.evaluate(() => { (window as any).holdOpen = true; });
    await mdChip('collapsed-late.html').click();
    await page.waitForFunction(() => (window as any).rpcs.filter((r: any) => r.method === 'task_browsers.open').length === 4);
    await page.getByRole('button', { name: '收起工具栏', exact: true }).click();
    await page.locator('.task-browser-workspace[data-open="false"]').waitFor();
    await page.evaluate(() => { (window as any).holdOpen = false; (window as any).releaseOpen?.(); });
    await page.waitForTimeout(200);
    assert.equal(
      await page.locator('.task-browser-workspace').getAttribute('data-open'),
      'false',
      'late open completion must not reopen a collapsed sidebar',
    );
  },
);
