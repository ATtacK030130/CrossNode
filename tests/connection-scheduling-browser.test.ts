import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

async function buildConnectionsHarness() {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
        import { reloadCapabilities } from ${JSON.stringify(src + '/lib-caps.ts')};
        import ${JSON.stringify(src + '/styles.css')};
        import ${JSON.stringify(src + '/styles-theme.css')};
        import ${JSON.stringify(src + '/styles-extra.css')};
        import ${JSON.stringify(src + '/styles-feedback.css')};
        import ${JSON.stringify(src + '/styles-onboarding.css')};
        import ${JSON.stringify(src + '/styles-connections.css')};
        import ${JSON.stringify(src + '/styles-chat.css')};
        import ${JSON.stringify(src + '/styles-redesign.css')};

        const now = new Date().toISOString();
        const twoMinAgo = new Date(Date.now() - 120_000).toISOString();
        let locale = 'zh-CN';
        let hostSupportsAuto = true;
        let schedulerRevision = 1;
        let maxActiveTasks = null;
        let legacyConstraints = { node_limit: 2, project_limit: 4 };
        let activeTickets = [];
        let queuedTickets = [];
        let poolGetCalls = [];
        let limitSetCalls = [];
        let poolClearCalls = [];
        let legacyPoolLimits = { max_connections: 1, channels_per_connection: 4 };
        let poolRevision = 1;

        function makeRemoteNode(id, name, host, state) {
          return {
            id,
            name,
            host,
            port: 22,
            username: 'root',
            execution_user: 'dev',
            connected: state === 'connected',
            manually_stopped: state === 'stopped',
            lifecycle: {
              state,
              task_connected: state === 'connected',
              bridge_connected: false,
              bridge_ids: [],
              channels_known: state !== 'unknown',
            },
            revision: 1,
            authentication: 'ssh_password',
            host_key_sha256: 'SHA256:8f9d1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0',
            remote_root: '/opt/crossnode',
            runtime_readiness: { state: state === 'connected' ? 'ready' : 'unchecked' },
          };
        }

        let nodes = [
          makeRemoteNode('us-claude', '美国服务器 - Claude', '203.0.113.10', 'connected'),
          makeRemoteNode('node-stopped', '手动断开节点', '192.0.2.10', 'stopped'),
          makeRemoteNode('node-idle', '按需连接节点', '198.51.100.20', 'idle'),
          makeRemoteNode('node-unknown', '未知状态节点', '198.51.100.21', 'unknown'),
        ];

        window.__stats = () => ({
          poolGetCalls: [...poolGetCalls],
          limitSetCalls: [...limitSetCalls],
          poolClearCalls: [...poolClearCalls],
        });
        window.__resetPoolCalls = () => { poolGetCalls = []; };
        window.__set20Nodes = () => {
          nodes = Array.from({ length: 20 }, (_, i) =>
            makeRemoteNode('node-' + i, '节点 ' + i, '10.0.0.' + (i + 1), i % 4 === 0 ? 'connected' : i % 4 === 1 ? 'stopped' : i % 4 === 2 ? 'idle' : 'unknown'),
          );
        };
        window.__setDrainingAndWaiters = () => {
          maxActiveTasks = 3;
          activeTickets = Array.from({ length: 7 }, (_, i) => ({
            id: 'active-' + i,
            project_id: 'work',
            node_id: 'us-claude',
            runtime: 'claude-opus',
            provider: 'claude',
            since: twoMinAgo,
            admitted_at: twoMinAgo,
            admission_wait_ms: 0,
            recovered: false,
            reason: 'WAITING_TURN',
          }));
          queuedTickets = [
            {
              id: 'wait-limit',
              project_id: 'work',
              node_id: 'us-claude',
              runtime: 'codex-main',
              provider: 'codex',
              since: now,
              reason: 'GLOBAL_CAPACITY',
              constraint_source: 'user_limit',
            },
            {
              id: 'wait-cpu',
              project_id: 'work',
              node_id: 'us-claude',
              runtime: 'claude-opus',
              provider: 'claude',
              since: now,
              reason: 'NODE_CPU_PRESSURE',
              constraint_source: 'node_cpu',
            },
          ];
        };
        window.__setOldHost = async () => {
          hostSupportsAuto = false;
          await reloadCapabilities();
        };
        window.__setLocale = (next) => { locale = next; };

        const projects = [
          { id: 'work', name: 'Crossnode Work', root: 'D:/PythonCode/Agent/work', node_id: 'local', open: true, created_at: now },
        ];
        const profiles = [
          { id: 'claude-opus', name: 'Claude Opus', provider: 'claude', node_id: 'us-claude', archived_at: null },
          { id: 'codex-main', name: 'Codex Main', provider: 'codex', node_id: 'us-claude', archived_at: null },
        ];

        window.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('events')) {
            return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            });
          }
          const req = JSON.parse(String(init?.body ?? '{}'));
          let data = {};
          switch (req.method) {
            case 'system.preferences.get':
              data = { locale, notify_mode: 'background', last_project_id: 'work' };
              break;
            case 'system.preferences.set':
              locale = req.params.locale ?? locale;
              data = { locale, notify_mode: 'background', last_project_id: 'work' };
              break;
            case 'conversations.unread_counts':
              data = [];
              break;
            case 'character_animations.catalogue':
              data = { packs: [], bindings: [] };
              break;
            case 'projects.list':
              data = projects;
              break;
            case 'agent_profiles.list':
              data = profiles;
              break;
            case 'pending.summary':
              data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 0 }] };
              break;
            case 'system.info':
            case 'system.capabilities':
              data = {
                version: '0.1.0',
                api_version: '1',
                features: {
                  elastic_ssh_pools: true,
                  fair_execution_queue: true,
                  ...(hostSupportsAuto ? { automatic_execution_scheduling: true } : {}),
                },
              };
              break;
            case 'connection_service.status':
              data = { status: 'stopped', connections: [] };
              break;
            case 'connections.list':
              data = [];
              break;
            case 'nodes.list':
              data = nodes;
              break;
            case 'scheduler.status':
              data = {
                revision: schedulerRevision,
                mode: 'automatic',
                max_active_tasks: maxActiveTasks,
                effective_global_limit: maxActiveTasks,
                legacy_constraints: legacyConstraints,
                draining: maxActiveTasks !== null && activeTickets.length > maxActiveTasks,
                policy: {
                  max_active_tasks: maxActiveTasks,
                  global_limit: maxActiveTasks,
                  node_limit: legacyConstraints?.node_limit ?? null,
                  provider_limit: legacyConstraints?.provider_limit ?? null,
                  project_limit: legacyConstraints?.project_limit ?? null,
                  max_queue: 256,
                  cpu_pause_percent: 95,
                },
                active: activeTickets,
                queued: queuedTickets,
                samples: [],
                nodes: [
                  {
                    node_id: 'us-claude',
                    window: 4,
                    base_window: 2,
                    active: activeTickets.length,
                    queued: queuedTickets.length,
                    cpu_percent: 42,
                    sample_received_at: now,
                    sample_stale: false,
                    cpu_pressure: false,
                    last_expanded_at: now,
                  },
                ],
                metrics: { total_admitted: 10, queued_admitted: 2, last_wait_ms: 1, max_wait_ms: 5, p95_wait_ms: 4 },
                closed: false,
              };
              break;
            case 'scheduler.limit.set':
              limitSetCalls.push(req.params);
              schedulerRevision++;
              if (req.params.max_active_tasks !== undefined) maxActiveTasks = req.params.max_active_tasks;
              if (req.params.clear_legacy_constraints) legacyConstraints = null;
              data = {
                revision: schedulerRevision,
                mode: 'automatic',
                max_active_tasks: maxActiveTasks,
                effective_global_limit: maxActiveTasks,
                legacy_constraints: legacyConstraints,
                draining: maxActiveTasks !== null && activeTickets.length > maxActiveTasks,
                policy: {
                  max_active_tasks: maxActiveTasks,
                  global_limit: maxActiveTasks,
                  node_limit: legacyConstraints?.node_limit ?? null,
                  provider_limit: legacyConstraints?.provider_limit ?? null,
                  project_limit: legacyConstraints?.project_limit ?? null,
                  max_queue: 256,
                  cpu_pause_percent: 95,
                },
                active: activeTickets,
                queued: queuedTickets,
                samples: [],
                nodes: [],
                metrics: { total_admitted: 10, queued_admitted: 2, last_wait_ms: 1, max_wait_ms: 5, p95_wait_ms: 4 },
                closed: false,
              };
              break;
            case 'nodes.pool.get':
              poolGetCalls.push(req.params.node_id);
              data = {
                node_id: req.params.node_id,
                revision: poolRevision,
                mode: 'automatic',
                connections: 1,
                opening: 0,
                active_channels: 2,
                queued: 0,
                lanes: { control: 1, bulk: 0, interactive: 0, controller: 0, data: 0 },
                queued_projects: [],
                last_error: { code: 'SSH_TIMEOUT', message: 'Synthetic handshake timeout', at: twoMinAgo },
                closed: false,
                manually_stopped: false,
                policy: {
                  max_connections: legacyPoolLimits?.max_connections ?? 3,
                  channels_per_connection: legacyPoolLimits?.channels_per_connection ?? 8,
                  min_idle: 1,
                  idle_timeout_ms: 60000,
                  queue_timeout_ms: 30000,
                  max_queue: 256,
                },
                legacy_limits: legacyPoolLimits,
                role_conflict: legacyPoolLimits?.max_connections === 1
                  ? { code: 'SSH_POOL_ROLE_CAPACITY', message: 'Need at least two SSH connections.' }
                  : null,
                system_defaults: { max_connections: 3, channels_per_connection: 8, min_idle: 1, idle_timeout_ms: 60000 },
              };
              break;
            case 'nodes.pool.clear_legacy_limits':
              poolClearCalls.push(req.params);
              poolRevision++;
              legacyPoolLimits = null;
              data = {
                node_id: req.params.node_id,
                revision: poolRevision,
                mode: 'automatic',
                connections: 1,
                opening: 0,
                active_channels: 2,
                queued: 0,
                lanes: { control: 1, bulk: 0, interactive: 0, controller: 0, data: 0 },
                queued_projects: [],
                last_error: null,
                closed: false,
                manually_stopped: false,
                policy: { max_connections: 3, channels_per_connection: 8, min_idle: 1, idle_timeout_ms: 60000, queue_timeout_ms: 30000, max_queue: 256 },
                legacy_limits: null,
                role_conflict: null,
                system_defaults: { max_connections: 3, channels_per_connection: 8, min_idle: 1, idle_timeout_ms: 60000 },
              };
              break;
            default:
              if (req.method.endsWith('.list')) data = [];
              break;
          }
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
            headers: { 'Content-Type': 'application/json' },
          });
        };

        location.hash = '#/p/work/connections';
        createRoot(document.getElementById('root')!).render(<App />);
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
  return {
    js: bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents,
    css: bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents,
  };
}

test(
  'ConnectionsView enforces on-demand 0/1 pool reads (4 & 20 nodes), single optional limit, draining banner, and old-Host capability prompt',
  { timeout: 60000 },
  async (t) => {
    const { js, css } = await buildConnectionsHarness();
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(js);
      } else if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        res.end(
          '<!doctype html><html lang="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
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

    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const port = (server.address() as { port: number }).port;
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

    await page.waitForSelector('.connection-page');
    // Overview summary + node states distinguished directly without calling nodes.pool.get.
    const bodyText = await page.locator('.connection-page').innerText();
    assert.ok(bodyText.includes('1 台远端节点在线 · 0 个任务运行中 · 0 个等待'), bodyText);
    assert.ok(bodyText.includes('已手动断开'));
    assert.ok(bodyText.includes('按需连接'));
    assert.ok(bodyText.includes('状态未确认'));
    assert.equal(bodyText.includes('并发配额'), false, 'daily 4-quota strip must be removed');

    // Switch nodes and click Refresh while diagnostics collapsed -> strictly 0 nodes.pool.get calls.
    await page.getByRole('button', { name: /手动断开节点/ }).click();
    await page.getByRole('button', { name: /未知状态节点/ }).click();
    await page.getByRole('button', { name: /美国服务器 - Claude/ }).click();
    await page.getByRole('button', { name: '刷新' }).click();
    await page.waitForTimeout(700);
    let stats = await page.evaluate(() => (window as any).__stats());
    assert.equal(stats.poolGetCalls.length, 0, 'collapsed diagnostics must issue 0 nodes.pool.get calls');

    // Expand diagnostics -> at most 1 call, shows read-only stats, last error, role conflict & clear button; no manual SSH form.
    await page.getByRole('button', { name: '展开诊断' }).click();
    await page.waitForSelector('.connection-diagnostics-body');
    stats = await page.evaluate(() => (window as any).__stats());
    assert.deepEqual(stats.poolGetCalls, ['us-claude']);
    const diagText = await page.locator('.connection-pool-section').innerText();
    assert.ok(diagText.includes('SSH_TIMEOUT'), 'recent pool error shown');
    assert.ok(diagText.includes('控制通道'), 'CNS role conflict shown');
    assert.equal(await page.getByRole('button', { name: '连接池设置' }).count(), 0);
    await page.getByRole('button', { name: '清除继承的连接池限制' }).click();
    await page.waitForTimeout(300);
    stats = await page.evaluate(() => (window as any).__stats());
    assert.equal(stats.poolClearCalls.length, 1);

    // Collapse diagnostics and switch to 20 nodes -> 0 calls collapsed, 1 call expanded.
    await page.getByRole('button', { name: '收起诊断' }).click();
    await page.evaluate(() => {
      (window as any).__resetPoolCalls();
      (window as any).__set20Nodes();
    });
    await page.getByRole('button', { name: '刷新' }).click();
    await page.waitForTimeout(700);
    assert.equal(await page.locator('.connection-node').count(), 21); // local + 20 remote
    stats = await page.evaluate(() => (window as any).__stats());
    assert.equal(stats.poolGetCalls.length, 0, '20-node collapsed refresh must make 0 pool detail calls');
    await page.getByRole('button', { name: '展开诊断' }).click();
    await page.waitForSelector('.connection-diagnostics-body');
    stats = await page.evaluate(() => (window as any).__stats());
    assert.equal(stats.poolGetCalls.length, 1, '20-node expanded diagnostics must make at most 1 pool detail call');
    await page.getByRole('button', { name: '收起诊断' }).click();

    // Test draining state, waiting reasons, and single optional limit > 16 + clear + remove legacy constraints.
    await page.evaluate(() => {
      (window as any).__setDrainingAndWaiters();
    });
    await page.getByRole('button', { name: /节点 0/ }).click(); // select first remote node; switch back to us-claude? Let's refresh on 3-node or use dialog!
    // Reload page cleanly for draining & advanced settings check on us-claude.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.connection-page');
    await page.evaluate(() => (window as any).__setDrainingAndWaiters());
    await page.getByRole('button', { name: '刷新' }).click();
    await page.waitForTimeout(700);
    const drainText = await page.locator('.connection-page').innerText();
    assert.ok(drainText.includes('7 个运行中，上限已调为 3，现有任务将自然完成'), drainText);
    assert.ok(drainText.includes('已达到你设置的 3 个任务上限'), drainText);
    assert.ok(drainText.includes('此节点 CPU 繁忙，恢复后自动开始'), drainText);

    // Jump from waiting reason directly to Advanced settings.
    await page.getByRole('button', { name: '前往高级设置' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await dialog.locator('input[type="number"]').count(), 1, 'exactly one optional execution setting');
    assert.ok((await dialog.innerText()).includes('移除旧范围限制'));
    await dialog.getByRole('button', { name: '移除旧范围限制' }).click();
    await page.waitForTimeout(300);
    await dialog.locator('input[type="number"]').fill('24');
    await dialog.getByRole('button', { name: '保存' }).click();
    await page.waitForTimeout(300);
    stats = await page.evaluate(() => (window as any).__stats());
    assert.equal(stats.limitSetCalls[0].clear_legacy_constraints, true);
    assert.equal(stats.limitSetCalls[1].max_active_tasks, 24);

    // Clear limit back to null (unlimited).
    await page.getByRole('button', { name: '高级设置', exact: true }).click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('button', { name: '清除上限' }).click();
    await dialog.getByRole('button', { name: '保存' }).click();
    await page.waitForTimeout(300);
    stats = await page.evaluate(() => (window as any).__stats());
    assert.equal(stats.limitSetCalls[2].max_active_tasks, null);

    // Old Host without capability flag shows capability notice and disables Advanced settings.
    await page.evaluate(() => (window as any).__setOldHost());
    await page.waitForTimeout(200);
    assert.ok((await page.locator('.connection-page').innerText()).includes('Host 版本较旧'));
    assert.equal(await page.getByRole('button', { name: '高级设置', exact: true }).isDisabled(), true);

    assert.deepEqual(errors, []);
  },
);
