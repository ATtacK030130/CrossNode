import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');

let built: ReturnType<typeof build> | undefined;
function buildFixture() {
  return (built ??= build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { RecordsView } from ${JSON.stringify(source + '/view-records.tsx')};
        import { ExecutionSessionsView } from ${JSON.stringify(source + '/sessions/ExecutionSessionsPanel.tsx')};
        import { client } from ${JSON.stringify(source + '/lib-api.ts')};
        import { useRoute } from ${JSON.stringify(source + '/lib-hooks.ts')};
        import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
        import { __setTickSetter } from ${JSON.stringify(source + '/view-shell.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-settings.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};

        setLocale('zh-CN');
        client.sessionEvents = async function* (_id, _after, signal, onOpen) {
          onOpen?.({ epoch: 'fixture' });
          await new Promise((resolve) => {
            if (signal?.aborted) resolve(undefined);
            else signal?.addEventListener('abort', () => resolve(undefined), { once: true });
          });
        };

        const project = { id: 'project', name: 'work', node_id: 'local-test', root: 'C:/fixture', open: true };
        const mode = new URL(location.href).searchParams.get('mode') || 'records';

        function Fixture() {
          const [route] = useRoute();
          const [tick, setTick] = useState(0);
          __setTickSetter(tick, setTick);
          window.__bumpTick = () => setTick((n) => n + 1);
          return (
            <div className="app">
              <aside className="rail" />
              <main className="main" id="main">
                {mode === 'executions' ? (
                  <section className="sessions-workspace" data-records="1" aria-label="会话工作区">
                    <div className="sessions-body">
                      <ExecutionSessionsView
                        key={project.id}
                        project={project}
                        focus={route.item}
                        executions
                        onNew={() => {}}
                      />
                    </div>
                  </section>
                ) : (
                  <RecordsView project={project} focus={route.item} />
                )}
              </main>
            </div>
          );
        }

        createRoot(document.getElementById('root')).render(<Fixture />);
      `,
    },
    plugins: [
      {
        name: 'master-detail-fixture-context',
        setup(b) {
          b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `
              let currentTick = 0;
              export function __setTickSetter(tick) { currentTick = tick; }
              export function useApp() {
                return {
                  projectTick: currentTick,
                  systemTick: currentTick,
                  go(patch) {
                    const view = patch.view ?? 'executions';
                    const item = patch.item ? '/' + encodeURIComponent(patch.item) : '';
                    window.location.hash = '#/p/project/' + view + item;
                  },
                };
              }
              export const Beacon = () => null;
            `,
            loader: 'js',
          }));
          b.onResolve({ filter: /ui-model-options\.tsx$/ }, () => ({ path: 'model-options', namespace: 'fixture-model' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture-model' }, () => ({
            contents:
              'export const ModelOptions = () => null; export const SessionModelSettings = () => null; export const TeamModelSettings = () => null; export const effortName = (id) => id; export const useModelCatalog = () => ({ loading: false, reload: () => {} });',
            loader: 'js',
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    jsx: 'automatic',
    loader: {
      '.png': 'empty',
      '.jpg': 'empty',
      '.webp': 'empty',
      '.svg': 'empty',
      '.mp4': 'empty',
      '.woff': 'empty',
      '.woff2': 'empty',
    },
  }));
}

function makeOperations(count: number) {
  const base = Date.parse('2026-11-30T10:00:00.000Z');
  return Array.from({ length: count }, (_, i) => {
    const id = `op-${String(i).padStart(2, '0')}-history-item`;
    const ts = new Date(base - i * 60_000).toISOString();
    return {
      id,
      tool: 'commands_exec',
      status: 'succeeded',
      key: `key-${i}`,
      grant_id: 'grant-fixture',
      request_hash: 'sha256:' + String(i).padStart(2, '0').repeat(32),
      created_at: ts,
      updated_at: ts,
      reconciliation: {
        created_at: ts,
        previous_status: 'unknown',
        note: Array.from({ length: 18 }, (_, n) => `reconciliation line ${n} for ${id}`).join('\n'),
      },
      result: {
        exit_code: 0,
        summary: `result for ${id}`,
      },
    };
  });
}

function makeSessions(count: number) {
  const base = Date.parse('2026-11-30T10:00:00.000Z');
  return Array.from({ length: count }, (_, i) => {
    const id = `sess-${String(i).padStart(2, '0')}-execution-item`;
    const ts = new Date(base - i * 60_000).toISOString();
    return {
      id,
      project_id: 'project',
      node_id: 'local-test',
      grant_id: 'grant-fixture',
      provider: 'claude',
      status: 'succeeded',
      created_at: ts,
      updated_at: ts,
      native_session_id: `native-${i}`,
      extensions: null,
      attachments: [],
      agent_profile: {
        profile_id: 'fixture-agent',
        profile_revision: 1,
        name: `Agent ${String(i).padStart(2, '0')}`,
        runtime_hash: 'sha256:' + 'a'.repeat(64),
        model: 'synthetic',
        runtime: {},
      },
      run_policy: { timeout_ms: null, idle_warning_ms: 900000, auto_renew_grant: false },
      runtime: { grant_expires_at: ts, last_activity_at: ts, activity: { phase: 'idle' } },
      result: {
        exit_code: 0,
        summary: `session result for ${id}`,
        project_operations: Array.from({ length: 18 }, (_, n) => ({
          id: `op-${i}-${n}`,
          status: 'succeeded',
          tool: 'commands_exec',
        })),
      },
    };
  });
}

async function startFixtureServer(t: { after: (fn: () => Promise<void> | void) => void }) {
  const bundle = await buildFixture();
  const now = '2026-11-30T10:00:00.000Z';
  const operations = makeOperations(60);
  const sessions = makeSessions(30);
  const profiles = [
    {
      id: 'fixture-agent',
      name: 'Fixture Agent',
      provider: 'claude',
      node_id: 'local-test',
      revision: 1,
      archived_at: null,
      model: 'synthetic',
      executable: 'C:/fixture/claude.exe',
    },
  ];
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const stdoutLines = Array.from({ length: 45 }, (_, n) => `stdout output line ${n}\n`).join('');

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/app.js' || url.pathname === '/app.css') {
      const ext = url.pathname.endsWith('.js') ? '.js' : '.css';
      res.setHeader('Content-Type', ext === '.js' ? 'text/javascript' : 'text/css');
      res.end(bundle.outputFiles!.find((file) => file.path.endsWith(ext))!.contents);
      return;
    }
    if (url.pathname === '/api/v1/rpc') {
      let bytes = '';
      for await (const chunk of req) bytes += chunk;
      const request = JSON.parse(bytes);
      requests.push(request);
      let data: unknown = [];
      if (request.method === 'operations.page') data = { operations, next_cursor: null };
      else if (request.method === 'operations.get') data = operations.find((op) => op.id === request.params.operation_id);
      else if (request.method === 'tools.invoke' && request.params?.request?.tool === 'commands_output')
        data = {
          execution_node_id: 'local-test',
          workspace_id: 'project',
          data: {
            stdout: stdoutLines,
            stderr: '',
            next_stdout_offset: stdoutLines.length,
            next_stderr_offset: 0,
            truncated: false,
          },
        };
      else if (request.method === 'grants.get')
        data = {
          id: 'grant-fixture',
          session_id: 'sess-00-execution-item',
          modes: ['read', 'execute'],
          command_profiles: [],
          permission_mode: 'auto',
          revoked: true,
          revocation_reason: 'session_finished',
          session_managed: false,
          expires_at: now,
          original_expires_at: now,
        };
      else if (request.method === 'sessions.list') data = sessions;
      else if (request.method === 'sessions.get') data = sessions.find((s) => s.id === request.params.session_id) ?? null;
      else if (request.method === 'sessions.events')
        data = Array.from({ length: 35 }, (_, n) => ({
          seq: n + 1,
          kind: 'tool.result',
          created_at: now,
          payload: { step: n, session: request.params.session_id },
        }));
      else if (request.method === 'tasks.list') data = [];
      else if (request.method === 'agent_profiles.list') data = profiles;
      else if (request.method === 'projects.inspect') data = { fenced: false };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data }));
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><html data-theme="light"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

test('records view locks viewport split panes, preserves scroll on select/refresh, resets detail on switch, and degrades cleanly when narrow', { timeout: 35000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const { baseUrl, requests } = await startFixtureServer(t);
  const page = await browser.newPage({ viewport: { width: 1360, height: 820 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${baseUrl}/?mode=records#/p/project/records/op-00-history-item`);
  await page.getByRole('heading', { name: '记录', exact: true }).waitFor();
  await page.getByRole('region', { name: '操作详情' }).waitFor();

  // Assertion 1: outer .main does not scroll; left list & right detail scroll independently
  const initialMetrics = await page.evaluate(() => {
    const main = document.querySelector('#main')!;
    const list = document.querySelector('.split-list')!;
    const detail = document.querySelector('.split-detail')!;
    return {
      mainScrollHeight: main.scrollHeight,
      mainClientHeight: main.clientHeight,
      listScrollHeight: list.scrollHeight,
      listClientHeight: list.clientHeight,
      detailScrollHeight: detail.scrollHeight,
      detailClientHeight: detail.clientHeight,
    };
  });
  assert.ok(
    initialMetrics.mainScrollHeight <= initialMetrics.mainClientHeight + 1,
    `expected .main not to scroll, got ${initialMetrics.mainScrollHeight} > ${initialMetrics.mainClientHeight}`,
  );
  assert.ok(
    initialMetrics.listScrollHeight > initialMetrics.listClientHeight,
    `expected .split-list to scroll independently (${initialMetrics.listScrollHeight} <= ${initialMetrics.listClientHeight})`,
  );
  assert.ok(
    initialMetrics.detailScrollHeight > initialMetrics.detailClientHeight,
    `expected .split-detail to scroll independently (${initialMetrics.detailScrollHeight} <= ${initialMetrics.detailClientHeight})`,
  );

  // Assertion 2: scroll left list to bottom and click last item; list scrollTop stays put & detail stays in viewport
  const scrolledListTop = await page.evaluate(() => {
    const list = document.querySelector('.split-list')!;
    list.scrollTop = list.scrollHeight;
    return list.scrollTop;
  });
  assert.ok(scrolledListTop > 200, `expected list to scroll far down, got ${scrolledListTop}`);

  const lastOption = page.getByRole('option').last();
  await lastOption.click();
  await page.getByRole('region', { name: '操作详情' }).getByText('op-59-history-item', { exact: false }).first().waitFor();

  const afterSelect = await page.evaluate(() => {
    const main = document.querySelector('#main')!;
    const list = document.querySelector('.split-list')!;
    const region = document.querySelector('[aria-label="操作详情"]')!;
    const rect = region.getBoundingClientRect();
    return {
      mainScrollTop: main.scrollTop,
      listScrollTop: list.scrollTop,
      detailTop: rect.top,
      innerHeight: window.innerHeight,
    };
  });
  assert.ok(
    Math.abs(afterSelect.listScrollTop - scrolledListTop) <= 1,
    `expected left list scrollTop to stay at ${scrolledListTop}, got ${afterSelect.listScrollTop}`,
  );
  assert.equal(afterSelect.mainScrollTop, 0);
  assert.ok(
    afterSelect.detailTop > 0 && afterSelect.detailTop < afterSelect.innerHeight,
    `expected detail top within viewport, got ${afterSelect.detailTop} (viewport ${afterSelect.innerHeight})`,
  );

  // Assertion 3: detail scroll preserves on refresh and resets to 0 on switching items
  const scrolledDetailTop = await page.evaluate(() => {
    const detail = document.querySelector('.split-detail')!;
    detail.scrollTop = 200;
    return detail.scrollTop;
  });
  assert.ok(scrolledDetailTop >= 150, `expected detail scrollTop >= 150, got ${scrolledDetailTop}`);

  const pageLoadsBefore = requests.filter((r) => r.method === 'operations.page').length;
  await page.evaluate(() => (window as unknown as { __bumpTick: () => void }).__bumpTick());
  for (let i = 0; i < 20 && requests.filter((r) => r.method === 'operations.page').length <= pageLoadsBefore; i++) {
    await page.waitForTimeout(50);
  }
  assert.ok(requests.filter((r) => r.method === 'operations.page').length > pageLoadsBefore);
  const detailTopAfterRefresh = await page.evaluate(() => document.querySelector('.split-detail')!.scrollTop);
  assert.ok(
    Math.abs(detailTopAfterRefresh - scrolledDetailTop) <= 1,
    `expected detail scrollTop to remain ${scrolledDetailTop} after refresh, got ${detailTopAfterRefresh}`,
  );

  await page.getByRole('option').nth(58).click();
  await page.getByRole('region', { name: '操作详情' }).getByText('op-58-history-item', { exact: false }).first().waitFor();
  const detailTopAfterSwitch = await page.evaluate(() => document.querySelector('.split-detail')!.scrollTop);
  assert.equal(detailTopAfterSwitch, 0, 'expected detail scrollTop to reset to 0 after switching operation');

  // P1 deep-link visibility: focused item far down the list is brought into left list viewport without scrolling .main
  await page.goto(`${baseUrl}/?mode=records&step=deeplink#/p/project/records/op-45-history-item`);
  await page.getByRole('region', { name: '操作详情' }).getByText('op-45-history-item', { exact: false }).first().waitFor();
  const deepLinkMetrics = await page.evaluate(() => {
    const main = document.querySelector('#main')!;
    const list = document.querySelector('.split-list')!;
    const selected = list.querySelector('[aria-selected="true"]')!;
    const listRect = list.getBoundingClientRect();
    const itemRect = selected.getBoundingClientRect();
    return {
      mainScrollTop: main.scrollTop,
      listScrollTop: list.scrollTop,
      inView: itemRect.top >= listRect.top - 1 && itemRect.bottom <= listRect.bottom + 1,
    };
  });
  assert.equal(deepLinkMetrics.mainScrollTop, 0);
  assert.ok(deepLinkMetrics.listScrollTop > 0, 'expected deep-linked item to scroll list');
  assert.equal(deepLinkMetrics.inView, true, 'expected deep-linked selected option to be visible inside .split-list');

  // Assertion 4: narrow viewport (1000x800) degrades to single column with capped list height
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`${baseUrl}/?mode=records&step=narrow#/p/project/records/op-00-history-item`);
  await page.getByRole('region', { name: '操作详情' }).waitFor();
  const narrowMetrics = await page.evaluate(() => {
    const main = document.querySelector('#main')!;
    const list = document.querySelector('.split-list')!;
    return {
      mainScrollable: main.scrollHeight > main.clientHeight,
      listHeight: list.getBoundingClientRect().height,
    };
  });
  assert.equal(narrowMetrics.mainScrollable, true, 'expected .main to scroll in narrow single-column mode');
  assert.ok(narrowMetrics.listHeight <= 361, `expected .split-list height <= 360px when narrow, got ${narrowMetrics.listHeight}`);

  await page.evaluate(() => {
    const list = document.querySelector('.split-list')!;
    list.scrollTop = list.scrollHeight;
  });
  await page.getByRole('option').last().click();
  await page.getByRole('region', { name: '操作详情' }).getByText('op-59-history-item', { exact: false }).first().waitFor();
  const narrowDetailTop = await page.evaluate(() => ({
    top: document.querySelector('[aria-label="操作详情"]')!.getBoundingClientRect().top,
    innerHeight: window.innerHeight,
  }));
  assert.ok(
    narrowDetailTop.top > 0 && narrowDetailTop.top < narrowDetailTop.innerHeight,
    `expected detail top visible directly below capped list in narrow mode, got ${narrowDetailTop.top} (viewport ${narrowDetailTop.innerHeight})`,
  );

  assert.deepEqual(errors, []);
});

test('execution sessions view locks viewport split panes, preserves scroll on select/refresh, resets detail on switch, and degrades cleanly at 800px', { timeout: 35000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const { baseUrl, requests } = await startFixtureServer(t);
  const page = await browser.newPage({ viewport: { width: 1360, height: 820 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${baseUrl}/?mode=executions#/p/project/executions/sess-00-execution-item`);
  await page.getByRole('heading', { name: '执行记录', exact: true }).waitFor();
  await page.getByRole('region', { name: '会话详情' }).waitFor();

  // Wide viewport: neither .main nor .execution-sessions-page scrolls; left and right panes scroll independently
  const wideMetrics = await page.evaluate(() => {
    const main = document.querySelector('#main')!;
    const execPage = document.querySelector('.execution-sessions-page')!;
    const list = document.querySelector('.split-list')!;
    const detail = document.querySelector('.split-detail')!;
    return {
      mainScrollHeight: main.scrollHeight,
      mainClientHeight: main.clientHeight,
      execScrollHeight: execPage.scrollHeight,
      execClientHeight: execPage.clientHeight,
      listScrollHeight: list.scrollHeight,
      listClientHeight: list.clientHeight,
      detailScrollHeight: detail.scrollHeight,
      detailClientHeight: detail.clientHeight,
    };
  });
  assert.ok(
    wideMetrics.mainScrollHeight <= wideMetrics.mainClientHeight + 1,
    `expected .main not to scroll, got ${wideMetrics.mainScrollHeight} > ${wideMetrics.mainClientHeight}`,
  );
  assert.ok(
    wideMetrics.execScrollHeight <= wideMetrics.execClientHeight + 1,
    `expected .execution-sessions-page not to scroll on 1360x820, got ${wideMetrics.execScrollHeight} > ${wideMetrics.execClientHeight}`,
  );
  assert.ok(wideMetrics.listScrollHeight > wideMetrics.listClientHeight, 'expected sessions .split-list to scroll');
  assert.ok(wideMetrics.detailScrollHeight > wideMetrics.detailClientHeight, 'expected sessions .split-detail to scroll');

  // Scroll left list to bottom, click last session: list scrollTop preserved and detail visible at top
  const scrolledListTop = await page.evaluate(() => {
    const list = document.querySelector('.split-list')!;
    list.scrollTop = list.scrollHeight;
    return list.scrollTop;
  });
  assert.ok(scrolledListTop > 200);
  await page.getByRole('option').last().click();
  await page.getByRole('region', { name: '会话详情' }).getByText('sess-29-execution-item', { exact: false }).first().waitFor();

  const afterSelect = await page.evaluate(() => {
    const list = document.querySelector('.split-list')!;
    const region = document.querySelector('[aria-label="会话详情"]')!;
    return {
      listScrollTop: list.scrollTop,
      detailTop: region.getBoundingClientRect().top,
      innerHeight: window.innerHeight,
    };
  });
  assert.ok(
    Math.abs(afterSelect.listScrollTop - scrolledListTop) <= 1,
    `expected sessions list scrollTop to stay at ${scrolledListTop}, got ${afterSelect.listScrollTop}`,
  );
  assert.ok(afterSelect.detailTop > 0 && afterSelect.detailTop < afterSelect.innerHeight);

  // Detail scroll preserved on background refresh, reset to 0 on switching sessions
  const scrolledDetailTop = await page.evaluate(() => {
    const detail = document.querySelector('.split-detail')!;
    detail.scrollTop = 200;
    return detail.scrollTop;
  });
  assert.ok(scrolledDetailTop >= 150);

  const listLoadsBefore = requests.filter((r) => r.method === 'sessions.list').length;
  await page.evaluate(() => (window as unknown as { __bumpTick: () => void }).__bumpTick());
  for (let i = 0; i < 20 && requests.filter((r) => r.method === 'sessions.list').length <= listLoadsBefore; i++) {
    await page.waitForTimeout(50);
  }
  assert.ok(requests.filter((r) => r.method === 'sessions.list').length > listLoadsBefore);
  const detailAfterRefresh = await page.evaluate(() => document.querySelector('.split-detail')!.scrollTop);
  assert.ok(
    Math.abs(detailAfterRefresh - scrolledDetailTop) <= 1,
    `expected detail scrollTop to remain ${scrolledDetailTop} after refresh, got ${detailAfterRefresh}`,
  );

  await page.getByRole('option').nth(28).click();
  await page.getByRole('region', { name: '会话详情' }).getByText('sess-28-execution-item', { exact: false }).first().waitFor();
  const detailAfterSwitch = await page.evaluate(() => document.querySelector('.split-detail')!.scrollTop);
  assert.equal(detailAfterSwitch, 0, 'expected detail scrollTop to reset to 0 when switching sessions');

  // Deep-link brings focused session into left list view
  await page.goto(`${baseUrl}/?mode=executions&step=deeplink#/p/project/executions/sess-24-execution-item`);
  await page.getByRole('region', { name: '会话详情' }).getByText('sess-24-execution-item', { exact: false }).first().waitFor();
  const deepLinkMetrics = await page.evaluate(() => {
    const list = document.querySelector('.split-list')!;
    const selected = list.querySelector('[aria-selected="true"]')!;
    const listRect = list.getBoundingClientRect();
    const itemRect = selected.getBoundingClientRect();
    return {
      listScrollTop: list.scrollTop,
      inView: itemRect.top >= listRect.top - 1 && itemRect.bottom <= listRect.bottom + 1,
    };
  });
  assert.ok(deepLinkMetrics.listScrollTop > 0);
  assert.equal(deepLinkMetrics.inView, true);

  // Narrow viewport (800x800): single-column fallback with capped list height
  await page.setViewportSize({ width: 800, height: 800 });
  await page.goto(`${baseUrl}/?mode=executions&step=narrow#/p/project/executions/sess-00-execution-item`);
  await page.getByRole('region', { name: '会话详情' }).waitFor();
  const narrowMetrics = await page.evaluate(() => {
    const execPage = document.querySelector('.execution-sessions-page')!;
    const list = document.querySelector('.split-list')!;
    return {
      execScrollable: execPage.scrollHeight > execPage.clientHeight,
      listHeight: list.getBoundingClientRect().height,
    };
  });
  assert.equal(narrowMetrics.execScrollable, true, 'expected .execution-sessions-page to scroll when narrow');
  assert.ok(narrowMetrics.listHeight <= 361, `expected .split-list height <= 360px when narrow, got ${narrowMetrics.listHeight}`);

  await page.evaluate(() => {
    const list = document.querySelector('.split-list')!;
    list.scrollTop = list.scrollHeight;
  });
  await page.getByRole('option').last().click();
  await page.getByRole('region', { name: '会话详情' }).getByText('sess-29-execution-item', { exact: false }).first().waitFor();
  const narrowDetailTop = await page.evaluate(() => ({
    top: document.querySelector('[aria-label="会话详情"]')!.getBoundingClientRect().top,
    innerHeight: window.innerHeight,
  }));
  assert.ok(narrowDetailTop.top > 0 && narrowDetailTop.top < narrowDetailTop.innerHeight);

  assert.deepEqual(errors, []);
});
