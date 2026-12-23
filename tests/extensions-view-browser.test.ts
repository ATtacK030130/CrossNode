import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'ExtensionsView renders clean horizontal Skill & MCP rows, filter pills, expandable audit drawer, MCP probe, and assignment rule chips',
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

          const now = new Date().toISOString();
          const extensions = [
            {
              revision: 1,
              revocation_epoch: 0,
              definition_hash: 'sha256:06d89f37c12a8b4e9012f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e070fd',
              created_at: now,
              updated_at: now,
              definition: {
                id: 'vibe-motion-sound',
                kind: 'skill',
                enabled: true,
                metadata: {
                  name: 'sound',
                  description: 'Vibe Motion sound：从 Freesound 搜索环境音效、转场音效并生成时间轴配乐清单。',
                  version: 'git-85a3715fc3ec',
                  providers: ['claude'],
                },
                files: [
                  { path: 'SKILL.md', content: '# Sound', encoding: 'utf8' },
                  { path: 'references/freesound-api.md', content: 'docs', encoding: 'utf8' },
                  { path: 'scripts/search.py', content: 'print(1)', encoding: 'utf8' },
                  { path: 'templates/cue-sheet.json', content: '{}', encoding: 'utf8' },
                  { path: 'examples/ambient.md', content: 'ex', encoding: 'utf8' },
                  { path: 'examples/transition.md', content: 'ex', encoding: 'utf8' },
                ],
              },
            },
            {
              revision: 3,
              revocation_epoch: 0,
              definition_hash: 'sha256:92bc81e4f001928374655647382910abcdef1234567890abcdef123499a1',
              created_at: now,
              updated_at: now,
              definition: {
                id: 'context7-docs',
                kind: 'mcp',
                name: 'Context7 文档检索',
                enabled: true,
                node_id: 'us-claude',
                transport: { type: 'http', url: 'https://mcp.context7.com/mcp' },
                allowed_tools: ['resolve-library-id', 'get-library-docs'],
              },
            },
            {
              revision: 2,
              revocation_epoch: 1,
              definition_hash: 'sha256:41aa77b2c001928374655647382910abcdef1234567890abcdef123411c8',
              created_at: now,
              updated_at: now,
              definition: {
                id: 'playwright-local',
                kind: 'mcp',
                name: 'Playwright 浏览器调试',
                enabled: false,
                node_id: 'local',
                transport: { type: 'stdio', command: 'npx @playwright/mcp@latest --headless' },
                allowed_tools: ['browser_navigate', 'browser_snapshot', 'browser_click'],
              },
            },
          ];

          const bindings = [
            {
              revision: 2,
              created_at: now,
              updated_at: now,
              definition: {
                id: 'work-project-default',
                enabled: true,
                scope: { type: 'project', target_id: 'work' },
                allow: ['vibe-motion-sound', 'context7-docs'],
                deny: ['playwright-local'],
              },
            },
            {
              revision: 1,
              created_at: now,
              updated_at: now,
              definition: {
                id: 'global-skills',
                enabled: true,
                scope: { type: 'global' },
                allow: ['vibe-motion-sound'],
                deny: [],
              },
            },
          ];

          let importedPaper = false;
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
              case 'background_tasks.list':
                data = { tasks: [], generated_at: new Date().toISOString() };
                break;
              case 'conversations.unread_counts':
                data = [];
                break;
              case 'agent_profiles.list':
                data = [
                  { id: 'prof-claude', name: 'Claude', provider: 'claude', node_id: 'local', created_at: now, updated_at: now },
                  { id: 'prof-minimax', name: 'MiniMax', provider: 'minimax', node_id: 'local', created_at: now, updated_at: now },
                ];
                break;
              case 'character_animations.catalogue':
                data = { packs: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 3 }] };
                break;
              case 'extensions.list':
                data = extensions;
                break;
              case 'extension_bindings.list':
                data = bindings;
                break;
              case 'extensions.probe_cache':
                data = {};
                break;
              case 'extensions.discover_local':
                data = {
                  skills: importedPaper
                    ? [
                        {
                          suggested_id: 'clean-skill',
                          name: 'clean-skill',
                          description: 'Clean local skill without skipped files',
                          version: 'local-clean',
                          source_path: 'C:/Users/test/.agents/skills/clean-skill',
                          source_app: 'agents',
                          source_label: '~/.agents/skills',
                          also_found_in: [],
                          file_count: 2,
                          total_bytes: 512,
                          skipped_files: [],
                          status: 'available',
                        },
                      ]
                    : [
                        {
                          suggested_id: 'paper-polish',
                          name: 'paper-polish',
                          description: 'Polish academic prose',
                          version: 'local-123456',
                          source_path: 'C:/Users/test/.agents/skills/paper-polish',
                          source_app: 'agents',
                          source_label: '~/.agents/skills',
                          also_found_in: ['Codex'],
                          file_count: 3,
                          total_bytes: 2048,
                          skipped_files: ['.env', 'token.json'],
                          status: 'available',
                        },
                      ],
                  mcps: [],
                };
                break;
              case 'extensions.import_local': {
                const first = req.params.items[0];
                const isSkippedCase = first.id === 'paper-polish';
                if (isSkippedCase) importedPaper = true;
                data = {
                  imported: [
                    {
                      id: first.id,
                      name: first.name ?? first.id,
                      record: extensions[0],
                      warnings: isSkippedCase ? ['Skipped 2 excluded file(s): .env, token.json.'] : [],
                      ...(isSkippedCase ? { skipped_files: ['.env', 'token.json'] } : {}),
                    },
                  ],
                  failed: [],
                  providers: req.params.providers,
                };
                break;
              }
              case 'extensions.set_providers': {
                const extId = req.params.id;
                const wanted = new Set(req.params.providers);
                for (const p of ['claude', 'codex', 'dsh', 'antigravity', 'minimax']) {
                  const bid = 'provider-' + p;
                  let b = bindings.find((x) => x.definition.id === bid);
                  if (!b && wanted.has(p)) {
                    b = {
                      revision: 1,
                      created_at: now,
                      updated_at: now,
                      definition: { id: bid, enabled: true, scope: { type: 'provider', target_id: p }, allow: [], deny: [] },
                    };
                    bindings.push(b);
                  }
                  if (b) {
                    b.definition.allow = b.definition.allow.filter((id) => id !== extId);
                    b.definition.deny = b.definition.deny.filter((id) => id !== extId);
                    if (wanted.has(p)) b.definition.allow.push(extId);
                    else b.definition.deny.push(extId);
                  }
                }
                data = { extension: extensions.find((x) => x.definition.id === extId), bindings, providers: req.params.providers };
                break;
              }
              case 'extensions.probe':
                data = {
                  ready: true,
                  stale: false,
                  execution_location: 'remote_http_service',
                  service_origin: 'https://mcp.context7.com',
                  os_sandbox: false,
                  process_containment: 'remote_endpoint',
                  tools: [{ name: 'resolve-library-id' }, { name: 'get-library-docs' }],
                  missing_allowed_tools: [],
                };
                break;
              case 'extensions.history':
              case 'extension_bindings.history':
                data = [{ revision: 1, updated_at: now, definition_hash: extensions[0].definition_hash }];
                break;
              default:
                if (req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };

          location.hash = '#/p/work/extensions';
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

    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '/#/p/work/extensions');

    await page.getByRole('heading', { name: '扩展', exact: true }).waitFor();
    assert.equal(await page.locator('.ext-row').count(), 3);

    // Collapsed rows hide internal revocation_epoch clutter until expanded
    assert.equal(await page.getByText('撤销纪元').count(), 0);

    // Local discovery banner renders with Review & Import action and opens CC Switch-style modal
    await page.getByText('本机有 1 个未导入的 Skill').waitFor();
    await page.getByRole('button', { name: '查看并导入', exact: true }).click();
    await page.getByText('导入本机已有的 Skill').waitFor();
    await page.getByText('paper-polish').first().waitFor();
    await page.getByText('已跳过 2 个文件：.env、token.json').waitFor();
    await page.getByText('导入后在这些 Agent 里启用').waitFor();
    // Importing a Skill with skipped files keeps the dialog open so the user sees what was skipped.
    await page.getByRole('button', { name: '导入 1 个', exact: true }).click();
    await page.locator('.ext-import-result').getByText('已跳过 2 个文件：.env、token.json').waitFor();
    await page.locator('footer').getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByText('导入本机已有的 Skill').waitFor({ state: 'hidden' });

    // Importing a clean Skill with no warnings/skipped files still auto-closes as before.
    await page.getByRole('button', { name: '查看并导入', exact: true }).click();
    await page.getByText('clean-skill').first().waitFor();
    await page.getByRole('button', { name: '导入 1 个', exact: true }).click();
    await page.getByText('导入本机已有的 Skill').waitFor({ state: 'hidden' });

    // Header actions fit on one clean row and Register menu opens cleanly
    const headerTops = await page.locator('.ext-head-actions > button, .ext-head-actions > .ext-head-menu-wrap > button').evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().top)),
    );
    assert.ok(headerTops.length >= 3, 'Expected header action buttons');
    assert.ok(Math.max(...headerTops) - Math.min(...headerTops) <= 2, 'Header actions should stay on one row: ' + JSON.stringify(headerTops));

    await page.getByRole('button', { name: '手动登记', exact: true }).click();
    await page.getByRole('menuitem', { name: /登记 Skill/ }).waitFor();
    await page.getByRole('menuitem', { name: /登记 MCP/ }).waitFor();
    await page.getByRole('menuitem', { name: /粘贴 MCP JSON/ }).waitFor();
    await page.keyboard.press('Escape');

    // Agent matrix header + checkboxes render all 5 providers on a single horizontal row (no wrapping)
    assert.equal(await page.locator('.ext-matrix-agent-col').count(), 5);
    const headColTops = await page.locator('.ext-matrix-agent-col').evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().top)),
    );
    assert.ok(Math.max(...headColTops) - Math.min(...headColTops) <= 1, 'Matrix header icons must stay on one row: ' + JSON.stringify(headColTops));
    const rowCellTops = await page.locator('.ext-row').first().locator('.ext-agent-cell').evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().top)),
    );
    assert.equal(rowCellTops.length, 5);
    assert.ok(Math.max(...rowCellTops) - Math.min(...rowCellTops) <= 1, 'Matrix row checkboxes must stay on one row: ' + JSON.stringify(rowCellTops));

    // Verify pixel-perfect column alignment between header provider icons and row checkboxes
    const headCenterXs = await page.locator('.ext-matrix-agent-col').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return Math.round(r.left + r.width / 2);
      }),
    );
    const rowCenterXs = await page.locator('.ext-row').first().locator('.ext-agent-cell').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return Math.round(r.left + r.width / 2);
      }),
    );
    for (let i = 0; i < headCenterXs.length; i++) {
      assert.ok(
        Math.abs(headCenterXs[i]! - rowCenterXs[i]!) <= 1,
        `Column ${i} center mismatch: head=${headCenterXs[i]} row=${rowCenterXs[i]}`,
      );
    }

    // Toggle configured-only Agent scope when a subset of providers is configured
    const scopeBtn = page.locator('.ext-agent-scope-btn');
    await scopeBtn.waitFor();
    await scopeBtn.click();
    const configuredColCount = await page.locator('.ext-matrix-agent-col').count();
    assert.ok(configuredColCount < 5 && configuredColCount >= 2, 'Configured-only toggle should narrow provider columns: ' + configuredColCount);
    await scopeBtn.click();
    assert.equal(await page.locator('.ext-matrix-agent-col').count(), 5);

    const claudeBox = page.getByLabel('Context7 文档检索 · Claude Code', { exact: true });
    assert.equal(await claudeBox.isChecked(), false);
    await claudeBox.click();
    await page.waitForFunction(() => {
      const el = document.querySelector('input[aria-label="Context7 文档检索 · Claude Code"]') as HTMLInputElement | null;
      return Boolean(el?.checked);
    });

    const screenshotDir = process.env.SCREENSHOT_DIR;
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'extensions-list-light.png') });
    }

    // Expand Skill row #1 ("sound") and probe MCP row #2 ("Context7 文档检索")
    await page.locator('.ext-row').nth(0).locator('.node-expand-btn').click();
    await page.locator('.ext-row-drawer').getByText('SKILL.md').waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'extensions-expanded-light.png') });
    }

    await page.locator('.ext-row').nth(1).getByRole('button', { name: '探测连接', exact: true }).click();
    await page.locator('.ext-probe-box').getByText('探测就绪').waitFor();

    // Filter by Skill only
    await page.locator('.ext-filter-btn').filter({ hasText: 'Skill' }).click();
    assert.equal(await page.locator('.ext-row').count(), 1);
    await page.locator('.ext-filter-btn').filter({ hasText: '全部' }).click();
    assert.equal(await page.locator('.ext-row').count(), 3);

    // Switch to Assignment Rules tab (2 seeded rules + provider-claude created by matrix checkbox toggle)
    await page.getByRole('tab', { name: '分配规则', exact: true }).click();
    await page.locator('.ext-binding-card').first().waitFor();
    assert.equal(await page.locator('.ext-binding-card').count(), 3);
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'extensions-bindings-light.png') });
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark';
      });
      await page.waitForTimeout(120);
      await page.getByRole('tab', { name: 'Skill 与 MCP', exact: true }).click();
      await page.locator('.ext-row').first().waitFor();
      await page.screenshot({ path: path.join(screenshotDir, 'extensions-list-dark.png') });
    }

    // Narrow 390px layout check
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.locator('body').evaluate((el) => el.scrollWidth <= innerWidth + 1),
      true,
      'Extensions page fits 390px viewport without horizontal scroll',
    );

    assert.deepEqual(errors, []);
  },
);
