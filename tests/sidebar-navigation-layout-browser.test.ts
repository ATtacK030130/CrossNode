import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Workspace sidebar omits fixed squads and preserves Settings, Executions and mobile navigation',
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
          const earlier = new Date(Date.now() - 60_000).toISOString();
          const sessions = [
            {
              id: 'sess-1',
              project_id: 'work',
              provider: 'claude',
              node_id: 'local',
              status: 'succeeded',
              created_at: now,
              updated_at: now,
              grant_id: 'grant-1',
              native_session_id: 'native-1',
              runtime: { inactivity_warning: false, last_activity_at: now },
              run_policy: { timeout_ms: null, idle_warning_ms: null },
              agent_profile: { profile_id: 'claude-opus', name: 'Claude Code', provider: 'claude', profile_revision: 1, runtime_hash: 'sha256:1111111111111111', model: 'claude-sonnet-4-6', runtime: { model_provider: undefined, reasoning_effort: null } },
            },
            {
              id: 'sess-2',
              project_id: 'work',
              provider: 'claude',
              node_id: 'local',
              status: 'failed',
              created_at: earlier,
              updated_at: earlier,
              grant_id: 'grant-2',
              native_session_id: 'native-2',
              runtime: { inactivity_warning: false, last_activity_at: earlier },
              run_policy: { timeout_ms: null, idle_warning_ms: null },
              agent_profile: { profile_id: 'claude-opus', name: 'Claude Code', provider: 'claude', profile_revision: 1, runtime_hash: 'sha256:1111111111111111', model: 'claude-sonnet-4-6', runtime: { model_provider: undefined, reasoning_effort: null } },
            },
          ];

          window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            if (url.includes('events')) {
              return new Response('event: open\\ndata: {"epoch":"1","last_sequence":0}\\n\\n', {
                headers: { 'Content-Type': 'text/event-stream' },
              });
            }
            const req = JSON.parse(init?.body ? String(init.body) : '{}');
            let data: unknown = {};
            switch (req.method) {
              case 'projects.list':
                data = [{ id: 'work', name: 'work', root: 'D:/PythonCode/Agent/work', node_id: 'local', open: true, created_at: now }];
                break;
              case 'system.preferences.get':
                data = { locale: 'zh-CN', notify_mode: 'background', last_project_id: 'work' };
                break;
               case 'conversations.unread_counts':
               case 'conversations.list':
                 data = [];
                 break;
               case 'team_conversations.list':
               case 'squads.runs.list':
                 throw new Error('The conversation workspace must not fetch retired teams');
              case 'commands.list':
              case 'browsers.list':
              case 'tasks.list':
              case 'sessions.events':
                data = [];
                break;
              case 'sessions.list':
                data = sessions;
                break;
              case 'sessions.get':
                data = sessions.find((s) => s.id === req.params.session_id) ?? sessions[0];
                break;
              case 'agent_profiles.list':
                data = [{ id: 'claude-opus', name: 'Claude Code', provider: 'claude', node_id: 'local', model: 'claude-sonnet-4-6', archived_at: null }];
                break;
              case 'agent_models.catalogue':
                data = { items: [] };
                break;
              case 'character_animations.catalogue':
                data = { packs: [], pack_versions: [], media: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 0 }] };
                break;
              case 'conversations.get':
                data = { id: req.params.conversation_id, project_id: 'work', title: 'Test chat', messages: [] };
                break;
              case 'conversations.messages':
              case 'conversations.interjections':
              case 'conversations.calls.list':
              case 'conversations.feedback.list':
                data = [];
                break;
              case 'system.info':
              case 'system.capabilities':
                data = { version: '0.1.0', features: {} };
                break;
              default:
                if (typeof req.method === 'string' && req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };

          location.hash = '#/p/work/sessions';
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
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
      } else if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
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

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

    // 1. Settings and the adjacent workbench actions are still available.
    await page.goto(baseUrl + '/#/p/work/sessions');
    const settings = page.locator('.rail-workspace-foot').getByRole('button', { name: '设置', exact: true });
    await settings.waitFor();
    assert.equal(await page.locator('.rail-workspace-foot').getByRole('button', { name: '搜索历史' }).count(), 1);
    assert.equal(await page.locator('.rail-workspace-foot').getByRole('button', { name: '长期记忆' }).count(), 1);
    assert.equal(await page.locator('.rail nav.nav a').count(), 0, 'workspace rail hides redundant 会话/执行记录 links on sessions view');

    // 2. Click "设置" -> Management nav shows "执行记录" and "操作记录" under "项目"
    await settings.click();
    const manageNav = page.locator('.rail nav.nav.nav-manage-list');
    await manageNav.waitFor();
     const navItems = await manageNav.locator('a, .grp').allInnerTexts();
     assert.ok(!navItems.includes('编队'), 'fixed squads are absent from management navigation');
    const projIndex = navItems.indexOf('项目');
    assert.ok(projIndex >= 0, '项目 group exists in management nav');
    assert.equal(navItems[projIndex + 1], '执行记录');
    assert.equal(navItems[projIndex + 2], '操作记录');

    // 3. Click "执行记录" -> navigates to #/p/work/executions without .sessions-toolbar
    await manageNav.getByRole('link', { name: '执行记录' }).click();
    await page.locator('.execution-sessions-page').waitFor();
    assert.match(page.url(), /#\/p\/work\/executions$/);
    assert.equal(await page.locator('.sessions-toolbar').count(), 0, 'executions route omits redundant sessions-toolbar');

    // 4. Click an execution session row -> stays in management mode (返回会话 stays visible)
    await page.locator('.execution-sessions-page .list .li').nth(1).click();
    assert.match(page.url(), /#\/p\/work\/executions\/sess-2$/);
    await page.locator('.rail .nav-back').waitFor();
    assert.equal(await page.locator('.rail .nav-back').innerText(), '返回会话');

    // 5. Click "返回会话" -> returns cleanly to #/p/work/sessions
    await page.locator('.rail .nav-back').click();
    await settings.waitFor();
    assert.match(page.url(), /#\/p\/work\/sessions$/);

    // 6. Mobile 390px viewport fits without horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    for (const hash of ['#/p/work/sessions', '#/p/work/executions']) {
      await page.goto(baseUrl + '/' + hash);
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator('body').evaluate((el) => el.scrollWidth <= window.innerWidth + 1),
        true,
        `${hash} fits 390px viewport without horizontal overflow`,
      );
    }

    assert.deepEqual(errors, []);
  },
);
