import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const bridge = await readFile(new URL('../native/desktop/protected-bridge.js', import.meta.url), 'utf8');
const at = '2026-12-10T10:00:00.000Z';

const member = (name: string, role: string, state: string) => ({
  id: 'mem_' + name, swarm_id: 'sw_1', name, role, depth: role === 'coordinator' ? 0 : 1, added_by: 'coordinator',
  agent_profile_id: 'prof_' + name, provider: 'claude', node_id: 'local', model: 'claude-opus-4-7', reasoning_effort: 'high',
  pending_model_switch: null, permission: 'full_access', workspace_mode: 'shared', checkout_id: 'primary',
  physical_checkout_key: 'primary', ephemeral_dsh_home: null, member_epoch: 1, conversation_id: 'conv_' + name,
  native_session_id: null, active_session_id: null, active_grant_id: null, member_state: state, runtime_state: 'idle',
  delivered_seq: 1, acked_seq: 1, pending_wake_seq: null, verified_tree_oid: null, last_error: null, created_at: at, updated_at: at,
});
const snapshot = {
  swarm: {
    id: 'sw_1', project_id: 'p1', host_conversation_id: 'c1', title: 'Menus', goal: 'Check the member menus', status: 'active',
    epoch: 1, board_head_seq: 1, attention_reason: null,
    overview: { summary: '', goal: 'Check the member menus', workstreams: [], decisions: [], screenshots: [], updated_at: at }, created_at: at, updated_at: at,
  },
  members: [member('lead', 'coordinator', 'working'), member('worker-a', 'worker', 'waiting'), member('worker-old', 'worker', 'killed')],
  member_summaries: {},
  recent_messages: [{
    swarm_id: 'sw_1', seq: 1, id: 'msg_1', idempotency_key: 'k', request_hash: 'h', epoch: 1, sender_name: null, sender_provider: null,
    sender_depth: null, kind: 'directive', priority: 'urgent', mentions: ['worker-a'], reply_to_seq: null, body: 'Please check the menus.',
    artifact_ids: [], attested_evidence: null, delivery_receipts: null, created_at: at,
  }],
  landings: [], active_loop_edges: [], oscillations: [],
  budget: { epoch: 1, used: 0, limit: 20, remaining: 20, wake_count: 0, wake_limit: 20, utilization_ratio: 0, warning_80pct: false, exhausted: false },
};
const browserTab = {
  browser_id: 'b1', service_id: '', source: 'web', title: 'Example', url: 'https://example.com/docs', active: true, status: 'running', state: null,
};

async function app() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import '${source}/styles.css';
        import '${source}/styles-theme.css';
        import '${source}/styles-redesign.css';
        import { SwarmPane } from '${source}/ui-swarm-pane.tsx';
        import { TaskBrowserHeaderTools, TaskBrowserWorkspace } from '${source}/ui-task-browser.tsx';
        import { ContextMenuPolicy } from '${source}/ui-context-menu-policy.tsx';

        window.rpcs = [];
        window.fetch = async (_url, init) => {
          const request = JSON.parse(init.body);
          window.rpcs.push(request.method);
          const data = request.method === 'task_browsers.list'
            ? { tabs: [${JSON.stringify(browserTab)}], services: [], service_ids: [], auto_open: false, web_enabled: true }
            : request.method === 'swarm.board_read' ? { messages: [], next_before_seq: null, has_more: false }
            : request.method === 'subagents.swarm.get' ? { turns: [], members: [] }
            : request.method.startsWith('swarm.') ? ${JSON.stringify(snapshot)}
            : request.method === 'conversations.changes_summary' ? { files: [], additions: 0, deletions: 0 }
            : request.method === 'conversations.side_questions.list' ? { items: [] }
            : request.method === 'conversations.calls.list' ? { calls: [], seats: [] }
            : request.method === 'files.external_capabilities' ? { editors: [], open_in_folder: false }
            : request.method === 'agents.models' || request.method === 'agent_profiles.models' ? { models: [] }
            : [];
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: request.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };
        createRoot(document.getElementById('root')).render(<>
          <div id="swarm" style={{ position: 'relative', width: 460, height: 760 }}>
            <SwarmPane host={{ projectId: 'p1', conversationId: 'c1', swarmId: 'sw_1' }} />
          </div>
          <div id="dock" style={{ width: 900, height: 760 }}>
            <TaskBrowserWorkspace projectId="p1" target={{ kind: 'conversation', id: 'c1' }} ><TaskBrowserHeaderTools /></TaskBrowserWorkspace>
          </div>
          <ContextMenuPolicy />
        </>);
      `,
    },
    plugins: [{
      name: 'stub-live-panes',
      setup(builder) {
        builder.onLoad({ filter: /ui-browser-live\.tsx$/ }, () => ({ loader: 'tsx', resolveDir: process.cwd(), contents: 'export function LiveBrowser() { return null; }' }));
        builder.onLoad({ filter: /ui-terminal\.tsx$/ }, () => ({ loader: 'tsx', resolveDir: process.cwd(), contents: 'export function TerminalPane() { return null; }' }));
      },
    }],
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return (extension: string) => bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents;
}

test('Swarm members, their chat and browser tabs each have one menu, in release builds too', { timeout: 90000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const file = await app();
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    response.setHeader('Content-Type', 'text/html').end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root" style="display:flex"></div><script type="module" src="/app.js"></script></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  for (const release of [false, true]) {
    const page: Page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    if (release) await page.addInitScript(bridge);
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    const name = release ? 'release build: ' : 'normal build: ';
    const menu = page.locator('.context-menu');
    const open = async (target: ReturnType<typeof page.locator>) => {
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      await target.click({ button: 'right' });
      await menu.waitFor();
      assert.equal(await menu.count(), 1, name + 'one menu at a time');
      return page.locator('.context-menu-label').allInnerTexts();
    };
    const choose = (label: string) => page.getByRole('menuitem', { name: label }).click();
    const dismiss = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' }); };
    const all = ['对话', '状态', '切换模型', '查看消息'];
    const swarm = page.locator('#swarm');

    // Overview: the card and its portrait give the same menu; a roster tile acts without being selected.
    await swarm.locator('.swarm-spotlight').waitFor();
    assert.deepEqual(await open(swarm.locator('.swarm-spotlight .swarm-figure')), all, name + 'portrait');
    await dismiss();
    const tile = swarm.locator('.swarm-roster-tile[aria-pressed="false"]').first();
    assert.deepEqual(await open(tile), all, name + 'roster tile');
    assert.equal(await tile.getAttribute('aria-pressed'), 'false', name + 'right-click does not select');
    await dismiss();

    // Members: every item does its job.
    await swarm.getByRole('tab', { name: /成员/ }).click();
    const worker = swarm.locator('.swarm-member', { hasText: 'worker-a' }).first();
    assert.deepEqual(await open(worker.locator('.swarm-member-copy')), all, name + 'member card');
    await choose('切换模型');
    await page.locator('dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await open(worker.locator('.swarm-member-copy'));
    await choose('对话');
    const chat = page.locator('[data-member="worker-a"]').filter({ has: page.locator('.swarm-mc-body') });
    await chat.waitFor();
    assert.deepEqual(await open(chat.locator('.swarm-mc-directive')), ['复制'], name + 'directive');
    await dismiss();

    // A web tab (its panel floats over the page): open outside, copy its address, close it.
    const pill = page.locator('.task-browser-pill', { hasText: 'Example' });
    assert.deepEqual(await open(pill), ['在默认浏览器中打开', '复制链接', '关闭标签页'], name + 'browser tab');
    await choose('关闭标签页');
    await page.waitForFunction(() => (window as any).rpcs.includes('task_browsers.close'));
    assert.deepEqual(errors, [], name + 'page errors');
    await page.close();
  }
});
