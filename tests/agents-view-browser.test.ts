import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR ?? '.scratch/agents-view-browser');

test(
  'AgentsView renders Claude Code roster/inspector studio, collapses snapshot JSON by default, switches tabs cleanly, and fits mobile viewports',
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
          import { agentControlCapabilities } from ${JSON.stringify(path.resolve('packages/agent-host/src/native-controls.ts').replaceAll('\\', '/'))};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-extra.css')};
          import ${JSON.stringify(src + '/styles-feedback.css')};
          import ${JSON.stringify(src + '/styles-onboarding.css')};
          import ${JSON.stringify(src + '/styles-connections.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};

          const now = new Date().toISOString();
          const earlier = new Date(Date.now() - 86400_000).toISOString();

          const profiles = [
            {
              id: 'codex-local',
              name: 'Codex',
              provider: 'codex',
              node_id: 'local',
              executable: 'C:\\\\Users\\\\11410\\\\AppData\\\\Local\\\\OpenAI\\\\Codex\\\\bin\\\\2993767bd1dfb009\\\\codex.exe',
              executable_args: [],
              model: null,
              model_provider: null,
              reasoning_effort: 'high',
              web_search: 'live',
              environment_keys: [],
              revision: 1,
              updated_at: earlier,
              archived_at: null,
            },
            {
              id: 'dsh-local',
              name: 'DeepSeek Harness',
              provider: 'dsh',
              node_id: 'local',
              executable: 'C:\\\\Program Files\\\\nodejs\\\\node.exe',
              executable_args: ['C:\\\\Users\\\\11410\\\\AppData\\\\Roaming\\\\npm\\\\node_modules\\\\@deepseek\\\\harness\\\\cli.js'],
              model: 'deepseek-reasoner',
              model_provider: 'deepseek-official',
              reasoning_effort: 'medium',
              web_search: 'disabled',
              environment_keys: ['DEEPSEEK_API_KEY'],
              revision: 2,
              updated_at: now,
              archived_at: null,
            },
            {
              id: 'claude-us',
              name: 'Claude Code',
              provider: 'claude',
              node_id: 'us-server',
              executable: '/usr/local/bin/claude',
              executable_args: [],
              model: 'claude-sonnet-4-6',
              model_provider: null,
              reasoning_effort: 'high',
              web_search: 'live',
              max_turns: 40,
              environment_keys: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK'],
              revision: 3,
              updated_at: now,
              archived_at: null,
            },
            {
              id: 'claude-us8',
              name: '美8-Claude Code',
              provider: 'claude',
              node_id: 'us8',
              executable: '/usr/local/bin/claude',
              executable_args: [],
              model: null,
              model_provider: null,
              reasoning_effort: null,
              web_search: 'disabled',
              environment_keys: [],
              revision: 1,
              updated_at: earlier,
              archived_at: null,
            },
          ];

          const defaultPermissions = {};
          window.__calls = [];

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
              case 'nodes.list':
                data = [
                  { id: 'us-server', name: '美国服务器 · Claude', connected: true, ssh_host: '203.0.113.10', ssh_port: 22 },
                  { id: 'us8', name: '美8区', connected: false, ssh_host: '198.51.100.20', ssh_port: 22 },
                ];
                break;
              case 'agent_profiles.list':
                data = profiles;
                break;
              case 'agent_updates.inventory':
                data = { installations: [], checked_at: now };
                break;
              case 'agent_profiles.codex_network.get':
                data = { supported: true, mode: 'auto', effective: 'system', revision: 0, checking:false,
                  result:{standard:{http:true,websocket:false,ms:180},system:{http:true,websocket:true,ms:1135},checked_at:Date.parse(now)} };
                break;
              case 'agent_profiles.controls': {
                const p = profiles.find((item) => item.id === req.params.agent_profile_id) ?? profiles[0];
                data = agentControlCapabilities(p.provider, undefined, undefined, defaultPermissions[p.id] ?? null);
                break;
              }
              case 'agent_profiles.permission_default.set':
                window.__calls.push({ method: req.method, params: req.params });
                defaultPermissions[req.params.agent_profile_id] = req.params.permission_id;
                data = { agent_profile_id: req.params.agent_profile_id, permission_id: req.params.permission_id };
                break;
              case 'agent_profiles.update': {
                window.__calls.push({ method: req.method, params: req.params });
                const index = profiles.findIndex((item) => item.id === req.params.id);
                profiles[index] = { ...req.params.profile, revision: profiles[index].revision + 1, updated_at: new Date().toISOString(), archived_at: null };
                data = profiles[index];
                break;
              }
              case 'agent_profiles.models':
                data = {
                  provider: req.params.profile.provider,
                  models: [{ id: 'gpt-5.5', name: 'GPT-5.5', is_default: true, default_reasoning_effort: 'medium',
                    reasoning_efforts: ['low', 'medium', 'high', 'xhigh'].map((id) => ({ id, name: id })) }],
                  current_model: 'gpt-5.5', current_reasoning_effort: 'medium',
                  source: 'agent', reason: null, model_called: false, checked_at: now,
                };
                break;
              case 'agent_profiles.preview': {
                const p = profiles.find((item) => item.id === req.params.id) ?? profiles[0];
                data = {
                  profile_id: p.id,
                  profile_revision: p.revision,
                  provider: p.provider,
                  node_id: p.node_id,
                  node_runtime_hash: null,
                  executable: p.executable,
                  executable_args: p.executable_args,
                  model: p.model,
                  runtime: {
                    web_search: p.web_search,
                    reasoning_effort: p.reasoning_effort,
                    environment_keys: p.environment_keys,
                  },
                  runtime_hash: 'sha256:2e84fdf5a87f27abbeda3b1a6db4a22d852afb91fa8c8ab61488bc79e5662ce3',
                  configuration_applies_to: 'new_session',
                };
                break;
              }
              case 'agent_profiles.diagnose':
                data = {
                  stale: false,
                  model_called: false,
                  model_verified: false,
                  tool_roundtrip_verified: false,
                  executable: { ok: true, version: 'codex-cli 0.42.0', path: profiles[0].executable },
                  execution: { user: '11410', home: 'C:\\\\Users\\\\11410' },
                  authentication: { mode: 'oauth_session' },
                };
                break;
              case 'agent_profiles.history': {
                const p = profiles.find((item) => item.id === req.params.id) ?? profiles[0];
                data = [
                  { revision: p.revision, name: p.name, provider: p.provider, node_id: p.node_id, updated_at: p.updated_at },
                  { revision: 0, name: p.name, provider: p.provider, node_id: p.node_id, updated_at: earlier },
                ];
                break;
              }
              case 'appearances.list':
                data = [];
                break;
              case 'appearances.get':
                data = { agent_profile_id: req.params.agent_profile_id, revision: 1, appearance: { flavor: { enabled: false, lines: [] } } };
                break;
              case 'appearances.history':
                data = [];
                break;
              case 'character_animations.catalogue':
                data = { packs: [], pack_versions: [], media: [], bindings: [] };
                break;
              case 'pending.summary':
                data = { projects: [{ project_id: 'work', approvals: 0, questions: 0, reconciliation: 3 }] };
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
              default:
                if (req.method.endsWith('.list')) data = [];
                break;
            }
            return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), {
              headers: { 'Content-Type': 'application/json' },
            });
          };

          location.hash = '#/p/work/agents';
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
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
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

    await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}/`);
    await page.getByRole('heading', { name: '成员档案', exact: true }).waitFor();

    // 1. Overview tab: verify roster renders 4 items, spec strip has 4 cells, and runtime snapshot JSON is collapsed by default
    assert.equal(await page.locator('.agents-roster-item').count(), 4);
    assert.equal(await page.locator('.agents-defaults-field').count(), 4);
    await page.locator('.codex-network', {hasText:'WebSocket 1135 ms'}).waitFor();
    await page.locator('.agents-defaults-title', { hasText: '新会话默认值' }).waitFor();
    // Editable fields read as selects without hovering: bordered with a visible chevron.
    const firstField = page.locator('.agents-spec-trigger').first();
    assert.notEqual(await firstField.evaluate((el) => getComputedStyle(el).borderTopStyle), 'none');
    assert.equal(await firstField.locator('.menu-trigger-chev').evaluate((el) => getComputedStyle(el).opacity), '1');
    await page.locator('.agents-kv-key', { hasText: '运行位置' }).waitFor();
    const snapshotDetails = page.locator('details.agents-disclosure', { hasText: '运行快照预览' });
    await snapshotDetails.waitFor({ state: 'visible' });
    assert.equal(await snapshotDetails.evaluate((el) => (el as HTMLDetailsElement).open), false);

    // Verify 24px generous horizontal padding on the detail card
    const headPadLeft = await page.locator('.agents-detail-head').evaluate((el) => getComputedStyle(el).paddingLeft);
    assert.equal(headPadLeft, '24px');

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'agents-1-overview-light.png') });

    // Model, effort, permission and delegation defaults remain separate from networking.
    const triggers = page.locator('.agents-defaults-grid .agents-spec-trigger');
    assert.equal(await triggers.count(), 4);
    // Unset defaults show what a new conversation would use; no separate "default" entries.
    await triggers.nth(0).filter({ hasText: 'GPT-5.5' }).waitFor();
    await triggers.nth(2).filter({ hasText: '工作区·原生' }).waitFor();
    let unexpectedDialogs = 0;
    const onDialog = (dialog: { dismiss: () => Promise<void> }) => {
      unexpectedDialogs += 1;
      void dialog.dismiss();
    };
    page.on('dialog', onDialog);
    await triggers.nth(2).click();
    assert.equal(await page.locator('[role="menuitemradio"]', { hasText: '内置默认' }).count(), 0);
    await page.locator('[role="menuitemradio"]', { hasText: 'Full access' }).click();
    await triggers.filter({ hasText: '完全访问' }).waitFor();
    page.off('dialog', onDialog);
    assert.equal(unexpectedDialogs, 0, 'Selecting full access as default must not open window.confirm');
    let calls = await page.evaluate(() => (window as any).__calls);
    assert.deepEqual(calls.at(-1), {
      method: 'agent_profiles.permission_default.set',
      params: { agent_profile_id: 'codex-local', permission_id: 'danger-full-access' },
    });

    await triggers.filter({ hasText: /^high/ }).click();
    await page.locator('[role="menuitemradio"]', { hasText: 'xhigh' }).click();
    await page.locator('.agents-spec-trigger', { hasText: 'xhigh' }).waitFor();
    calls = await page.evaluate(() => (window as any).__calls);
    const update = calls.at(-1);
    assert.equal(update.method, 'agent_profiles.update');
    assert.equal(update.params.expected_revision, 1);
    assert.equal(update.params.profile.reasoning_effort, 'xhigh');
    assert.equal(update.params.profile.web_search, 'live');
    assert.equal('model' in update.params.profile, false);
    // The permission preset survives the profile revision.
    await page.locator('.agents-spec-trigger', { hasText: '完全访问' }).waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'agents-1-overview-defaults.png') });

    // Toggle snapshot open & closed to verify it expands cleanly
    await snapshotDetails.locator('summary').click();
    assert.equal(await snapshotDetails.evaluate((el) => (el as HTMLDetailsElement).open), true);
    await snapshotDetails.locator('summary').click();
    assert.equal(await snapshotDetails.evaluate((el) => (el as HTMLDetailsElement).open), false);

    // Switch member to Claude Code (remote connected node + env chips + max_turns + inline web search toggle)
    await page.locator('.agents-roster-item', { hasText: 'Claude Code' }).first().click();
    await page.getByRole('heading', { name: 'Claude Code', exact: true }).waitFor();
    assert.equal(await page.locator('.agents-env-chip').count(), 2);
    const claudeWebSearch = page.getByRole('radiogroup', { name: '联网搜索' });
    assert.equal(await claudeWebSearch.getByRole('radio').count(), 2);
    assert.equal(await claudeWebSearch.getByRole('radio', { name: '关闭' }).getAttribute('aria-checked'), 'true');
    await claudeWebSearch.getByRole('radio', { name: '实时搜索' }).click();
    await claudeWebSearch.getByRole('radio', { name: '实时搜索', checked: true }).waitFor();
    calls = await page.evaluate(() => (window as any).__calls);
    assert.equal(calls.at(-1).method, 'agent_profiles.update');
    assert.equal(calls.at(-1).params.profile.web_search, 'live');

    // Switch back to Codex for clean light/dark consistency and inspect Dark mode (3 web search modes)
    await page.locator('.agents-roster-item', { hasText: 'Codex' }).first().click();
    await page.getByRole('heading', { name: 'Codex', exact: true }).waitFor();
    assert.equal(await page.getByRole('radiogroup', { name: '联网搜索' }).getByRole('radio').count(), 3);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'agents-1-overview-dark.png') });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });

    // 2. Diagnostics tab
    await page.getByRole('tab', { name: '诊断', exact: true }).click();
    await page.getByRole('button', { name: '运行非推理诊断', exact: true }).click();
    await page.getByText('诊断报告').waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'agents-2-diagnose-light.png') });

    // 3. Character tab
    await page.getByRole('tab', { name: '角色形象', exact: true }).click();
    await page.getByText('编辑角色与动画').waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'agents-3-character-light.png') });

    // 4. Revision history tab
    await page.getByRole('tab', { name: '修订历史', exact: true }).click();
    await page.locator('.agents-history-tag', { hasText: '当前版本' }).waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'agents-4-history-light.png') });

    // 5. Mobile 390x844 viewport check across all 4 tabs
    await page.setViewportSize({ width: 390, height: 844 });
    for (const tabName of ['概况', '诊断', '角色形象', '修订历史']) {
      await page.getByRole('tab', { name: tabName, exact: true }).click();
      await page.waitForTimeout(80);
      assert.equal(
        await page.locator('body').evaluate((el) => el.scrollWidth <= innerWidth + 1),
        true,
        `Tab ${tabName} fits 390px viewport without horizontal overflow`,
      );
    }

    assert.deepEqual(errors, []);
  },
);
