import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'out-of-order node telemetry updates never shift sibling server rows, and row expansion shows unified diagnostics',
  { timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { App } from ${JSON.stringify(src + '/view-shell.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-extra.css')};
          import ${JSON.stringify(src + '/styles-feedback.css')};
          import ${JSON.stringify(src + '/styles-onboarding.css')};
          import ${JSON.stringify(src + '/styles-connections.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          let releaseSlowNode;
          window.slowNodeGate = new Promise((resolve) => { releaseSlowNode = resolve; });
          window.releaseSlowNode = () => releaseSlowNode();

          const now = new Date().toISOString();
          const nodes = [
            {
              id: 'us-claude',
              name: '美国服务器 · Claude',
              host: '203.0.113.10',
              port: 22,
              username: 'root',
              execution_user: 'dev',
              connected: true,
              revision: 2,
              authentication: 'ssh_password',
              host_key_sha256: 'SHA256:8f9d1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0',
              remote_root: '/opt/crossnode',
              runtime_readiness: { state: 'ready', directory: '/home/dev/.crossnode', checked_at: now },
            },
            {
              id: 'node-offline',
              name: '192.0.2.10',
              host: '192.0.2.10',
              port: 22,
              username: 'atk',
              execution_user: 'atk',
              connected: false,
              revision: 1,
              authentication: 'ssh_password',
              host_key_sha256: 'SHA256:1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r9s0t1u2',
              remote_root: '/opt/crossnode',
              runtime_readiness: { state: 'unchecked' },
            },
            {
              id: 'us-zone-8',
              name: '美8区',
              host: '198.51.100.20',
              port: 22,
              username: 'root',
              execution_user: 'dev',
              connected: true,
              revision: 3,
              authentication: 'private_key_reference',
              host_key_sha256: 'SHA256:9z8y7x6w5v4u3t2s1r0q9p8o7n6m5l4k3j2i1h0g9f8',
              remote_root: '/opt/crossnode',
              runtime_readiness: { state: 'ready', directory: '/home/dev/.crossnode', checked_at: now },
            },
          ];

          const makeSnapshot = (cpuPct, cores, memPct, memUsedGiB, memTotalGiB, diskPct, diskUsedGiB, diskTotalGiB) => ({
            system: { platform: 'linux', architecture: 'x64', kernel_release: '6.8.0-45-generic', uptime_seconds: 86400 * 14 + 3920 },
            cpu: { model: 'AMD EPYC 7763 64-Core', logical_processors: cores, frequency_mhz: 2450, used_percent: cpuPct, load_average: [0.42, 0.38, 0.31] },
            memory: {
              total_bytes: memTotalGiB * 1024 ** 3,
              used_bytes: memUsedGiB * 1024 ** 3,
              available_bytes: (memTotalGiB - memUsedGiB) * 1024 ** 3,
              used_percent: memPct,
              available_estimated: false,
              source: 'proc_meminfo',
              swap: { total_bytes: 0, used_bytes: 0, used_percent: null },
            },
            disks: [{
              mount: '/',
              device: '/dev/vda1',
              filesystem: 'ext4',
              status: 'available',
              total_bytes: diskTotalGiB * 1024 ** 3,
              used_bytes: diskUsedGiB * 1024 ** 3,
              available_bytes: (diskTotalGiB - diskUsedGiB) * 1024 ** 3,
              used_percent: diskPct,
              reserved_bytes: 0,
            }],
            warnings: [],
          });

          const makeHistory = (cpuVals, memVals) => cpuVals.map((c, idx) => ({
            sequence: idx + 1,
            received_at: new Date(Date.now() - (cpuVals.length - idx) * 5000).toISOString(),
            snapshot: makeSnapshot(c, 4, memVals[idx], 2.8, 7.8, 29, 23.2, 80),
          }));

          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('events')) {
              return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
                headers: { 'Content-Type': 'text/event-stream' },
              });
            }
            const req = JSON.parse(init.body);
            let data = {};
            switch (req.method) {
              case 'projects.list':
                data = [{ id: 'work', name: 'work', root: 'D:/PythonCode/Agent/work', node_id: 'local', open: true, created_at: now }];
                break;
              case 'system.preferences.get':
                data = { locale: 'zh-CN', notify_mode: 'background', last_project_id: 'work' };
                break;
              case 'conversations.unread_counts':
                data = [];
                break;
              case 'agent_profiles.list':
                data = [];
                break;
              case 'character_animations.catalogue':
                data = { packs: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 3 }] };
                break;
              case 'system.info':
              case 'system.capabilities':
                data = {
                  version: '0.1.0',
                  features: {
                    guided_node_onboarding: true,
                    node_auto_environment_setup: true,
                    saved_ssh_credentials: true,
                    node_hardware_telemetry: true,
                  },
                };
                break;
              case 'nodes.list':
                data = nodes;
                break;
              case 'nodes.credentials.status':
                data = { available: true, saved: req.params.node_id !== 'node-offline', fields: ['password'], updated_at: now };
                break;
              case 'nodes.history':
                data = [{ revision: 2, created_at: now, changed_fields: ['name'], identity_changed: false }];
                break;
              case 'nodes.telemetry.get': {
                if (req.params.node_id === 'us-claude') {
                  await window.slowNodeGate;
                  data = {
                    status: 'available',
                    epoch: 'e1',
                    sample_interval_ms: 5000,
                    sampled_at: now,
                    age_ms: 200,
                    cached: false,
                    sampling_connected: true,
                    snapshot: makeSnapshot(12, 4, 36, 2.8, 7.8, 29, 23.2, 80),
                  };
                } else {
                  data = {
                    status: 'available',
                    epoch: 'e2',
                    sample_interval_ms: 5000,
                    sampled_at: now,
                    age_ms: 150,
                    cached: false,
                    sampling_connected: true,
                    snapshot: makeSnapshot(4, 8, 50, 7.9, 15.8, 41, 65.6, 160),
                  };
                }
                break;
              }
              case 'nodes.telemetry.history': {
                const items = req.params.node_id === 'us-claude'
                  ? makeHistory([9, 11, 10, 14, 13, 11, 15, 12], [35, 35, 36, 36, 36, 36, 36, 36])
                  : makeHistory([3, 4, 5, 4, 3, 4, 4, 4], [49, 49, 50, 50, 50, 50, 50, 50]);
                data = { epoch: req.params.node_id === 'us-claude' ? 'e1' : 'e2', reset: false, next_cursor: items.length, items };
                break;
              }
              default:
                if (req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };

          location.hash = '#/p/work/nodes';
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
    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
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
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '/#/p/work/nodes');

    // Wait until fast bottom node #3 ("美8区") has rendered its 50% memory while top node #1 ("美国服务器 · Claude") is still sampling
    await page.locator('.node-row').nth(2).getByText('50%').waitFor();
    await page.locator('.node-row').nth(0).getByText('采集中…').waitFor();

    const measureRows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.node-row')].map((el) => {
          const r = el.getBoundingClientRect();
          return { y: Math.round(r.y * 100) / 100, height: Math.round(r.height * 100) / 100 };
        }),
      );

    const beforeRects = await measureRows();
    assert.equal(beforeRects.length, 3);

    // Now release slow top node #1 ("美国服务器 · Claude") and verify ZERO vertical shift on all 3 rows!
    await page.evaluate(() => (window as unknown as { releaseSlowNode: () => void }).releaseSlowNode());
    await page.locator('.node-row').nth(0).getByText('12%').waitFor();
    await page.locator('.node-row').nth(0).getByText('29%').waitFor(); // Smart 3rd slot shows Disk '/' 29% instead of disabled Swap!

    const afterRects = await measureRows();
    assert.deepEqual(
      afterRects,
      beforeRects,
      'top node finishing telemetry later must cause 0px layout shift on rows below',
    );

    const screenshotDir = process.env.SCREENSHOT_DIR;
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'nodes-rows-collapsed-light.png') });
    }

    // Expand row #1 to inspect full sparklines + diagnostics drawer
    await page.locator('.node-row').nth(0).locator('.node-expand-btn').click();
    await page.locator('.node-row-drawer').waitFor();
    await page.getByText('AMD EPYC 7763 64-Core · 2.45 GHz').waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'nodes-rows-expanded-light.png') });
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark';
      });
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(screenshotDir, 'nodes-rows-expanded-dark.png') });
    }

    assert.deepEqual(errors, []);
  },
);
