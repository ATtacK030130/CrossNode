import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'All 6 Settings sub-pages render cohesive 12px cards, keep 40x40 animation avatar unstretched, and fit mobile viewports',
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
          const twoHoursAgo = new Date(Date.now() - 7200_000).toISOString();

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
              case 'system.preferences.set':
                data = { locale: req.params.locale ?? 'zh-CN', notify_mode: req.params.notify_mode ?? 'background', last_project_id: 'work' };
                break;
              case 'background_tasks.list':
                data = { tasks: [] };
                break;
              case 'system.fonts.list':
                data = { fonts: [], source: 'unavailable' };
                break;
              case 'conversations.unread_counts':
                data = [];
                break;
              case 'agent_profiles.list':
                data = [{ id: 'claude-opus', name: 'Claude Opus 4.7', provider: 'claude', node_id: 'local', archived_at: null }];
                break;
              case 'character_animations.catalogue':
                data = { packs: [], pack_versions: [], media: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 3 }] };
                break;
              case 'trash.count':
                data = { archived: 0, deleted: 2 };
                break;
              case 'trash.list':
                data = req.params.tab === 'deleted'
                  ? {
                      items: [
                        { id: 'c1', kind: 'agent', title: '重构前端设计语言与卡片间距', agent_name: 'Claude Opus 4.7', deleted_at: now, archived_at: null },
                        { id: 'c2', kind: 'agent', title: '排查 SSH 连接池超时策略', agent_name: 'Codex 5.4', deleted_at: twoHoursAgo, archived_at: null },
                      ],
                      next_cursor: null,
                    }
                  : { items: [], next_cursor: null };
                break;
              case 'backups.list':
                data = [
                  { id: 'backup-20261114-1930', created_at: twoHoursAgo, manifest_hash: 'sha256:88f1c9a20b34d56e78f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b94421' },
                ];
                break;
              case 'system.diagnostics':
                data = { platform: 'win32', node_version: 'v24.0.0', open_projects: 1 };
                break;
              case 'system.capabilities':
              case 'system.info':
                data = {
                  version: '0.1.0',
                  features: {
                    guided_node_onboarding: true,
                    character_animations: true,
                    saved_ssh_credentials: true,
                  },
                };
                break;
              case 'updates.status':
                data = {
                  phase: 'disabled',
                  reason: 'DEVELOPMENT_BUILD',
                  current_version: '0.1.0-dev',
                  version: null,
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

          location.hash = '#/p/work/system/preferences';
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

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, locale: 'zh-CN' });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const screenshotDir = process.env.SCREENSHOT_DIR;

    // 1. Preferences
    await page.goto(baseUrl + '/#/p/work/system/preferences');
    await page.getByRole('heading', { name: '外观', exact: true }).waitFor();
    const cardPadding = await page.locator('.settings-card-head').first().evaluate((el) => getComputedStyle(el).paddingLeft);
    assert.equal(cardPadding, '24px', 'Settings card header must have 24px horizontal breathing room');
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-1-preferences-light.png') });
    }

    // 2. Characters & Animations
    await page.getByRole('link', { name: '角色与动画', exact: true }).click();
    await page.getByText('动画包编辑', { exact: true }).waitFor();
    // Verify 40px list avatar preview is strictly 40x40 (never stretched into an oval!)
    const smallAvatarBox = await page.locator('.animation-small-preview .imported-character').boundingBox();
    assert.ok(smallAvatarBox);
    assert.equal(Math.round(smallAvatarBox.width), 40);
    assert.equal(Math.round(smallAvatarBox.height), 40);
    // Empty media library hides the redundant search input
    assert.equal(await page.locator('.animation-media-search').count(), 0);
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-2-animations-light.png') });
    }

    // 3. Archive (empty; chats deleted earlier keep their Trash tab)
    await page.locator('.settings-tabs').getByRole('link', { name: '归档', exact: true }).click();
    await page.getByText('还没有归档会话', { exact: true }).waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-3a-archive-empty-light.png') });
    }
    await page.locator('.archive-nav').getByText('回收站').click();
    await page.getByText('重构前端设计语言与卡片间距', { exact: true }).waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-3b-trash-list-light.png') });
    }

    // 4. Data & Backups
    await page.getByRole('link', { name: '数据与备份', exact: true }).click();
    await page.getByRole('heading', { name: '工作台备份', exact: true }).waitFor();
    await page.getByRole('button', { name: '恢复到新目录', exact: true }).waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-4-backups-light.png') });
    }

    // 5. Help & Diagnostics
    await page.getByRole('link', { name: '帮助与诊断', exact: true }).click();
    await page.getByRole('heading', { name: '快捷键', exact: true }).waitFor();
    await page.locator('.settings-advanced > summary').click();
    await page.getByRole('heading', { name: '后端功能声明', exact: true }).waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-5-help-light.png') });
    }

    // 6. About & Updates
    await page.getByRole('link', { name: '关于与更新', exact: true }).click();
    await page.getByText('当前版本', { exact: true }).waitFor();
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, 'settings-6-updates-light.png') });
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'dark';
      });
      await page.getByRole('link', { name: '偏好设置', exact: true }).click();
      await page.getByRole('heading', { name: '外观', exact: true }).waitFor();
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(screenshotDir, 'settings-1-preferences-dark.png') });
    }

    // Mobile 390px fit check across sections
    await page.setViewportSize({ width: 390, height: 844 });
    for (const sub of ['preferences', 'animations', 'archive', 'data', 'help', 'updates']) {
      await page.goto(baseUrl + '/#/p/work/system/' + sub);
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator('body').evaluate((el) => el.scrollWidth <= innerWidth + 1),
        true,
        'Settings subpage ' + sub + ' fits 390px viewport',
      );
    }

    assert.deepEqual(errors, []);
  },
);
