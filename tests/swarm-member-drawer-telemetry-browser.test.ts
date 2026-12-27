import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

const member = (name: string, role: string, provider: string, state: string) => ({
  id: 'mem_' + name,
  swarm_id: 'sw_1',
  name,
  role,
  depth: role === 'coordinator' ? 0 : 1,
  added_by: 'coordinator',
  agent_profile_id: 'prof_' + name,
  provider,
  node_id: 'local',
  model: provider === 'zcode' ? 'Kimi-K3.2-Flash' : 'gemini-helium',
  reasoning_effort: 'high',
  pending_model_switch: null,
  permission: 'full_access',
  workspace_mode: 'shared',
  checkout_id: 'primary',
  physical_checkout_key: 'primary',
  ephemeral_dsh_home: null,
  member_epoch: 1,
  conversation_id: 'conv_' + name,
  native_session_id: null,
  active_session_id: null,
  active_grant_id: null,
  member_state: state,
  runtime_state: 'cold_standby',
  delivered_seq: 1,
  acked_seq: 1,
  pending_wake_seq: null,
  verified_tree_oid: null,
  last_error: null,
  created_at: ago(900),
  updated_at: ago(5),
});

const snapshot = {
  swarm: {
    id: 'sw_1',
    project_id: 'p1',
    host_conversation_id: 'c1',
    title: 'Telemetry & Drawer Sync',
    goal: 'Verify member drawer stays responsive after closing member telemetry',
    status: 'active',
    epoch: 1,
    board_head_seq: 10,
    attention_reason: null,
    created_at: ago(900),
    updated_at: ago(5),
    overview: {
      summary: '',
      goal: 'Verify member drawer stays responsive after closing member telemetry',
      workstreams: [],
      decisions: [],
      screenshots: [],
      updated_at: ago(5),
    },
  },
  members: [
    member('coordinator', 'coordinator', 'antigravity', 'waiting'),
    member('zcode', 'worker', 'zcode', 'stopped'),
    member('impl-neon', 'worker', 'antigravity', 'stopped'),
  ],
  member_summaries: {},
  recent_messages: [],
  landings: [],
  active_loop_edges: [],
  oscillations: [],
  budget: {
    epoch: 1,
    used: 0,
    limit: 20,
    remaining: 20,
    wake_count: 0,
    wake_limit: 20,
    utilization_ratio: 0,
    warning_80pct: false,
    exhausted: false,
  },
};

const turn = (name: string, id: string, seconds: number) => ({
  session_id: id,
  swarm_id: 'sw_1',
  member_id: 'mem_' + name,
  member_name: name,
  conversation_id: 'conv_' + name,
  grant_id: 'g',
  status: 'succeeded',
  board_seq_at_settle: 76,
  created_at: ago(seconds),
  updated_at: ago(seconds),
  assistant_text: `reply of ${id}`,
});

const dashboardData = {
  provider: 'antigravity',
  model: 'gemini-helium',
  context_phase: 'ready',
  context: {
    used_tokens: 255600,
    max_tokens: 1048576,
    input_tokens: 174500,
    output_tokens: 19600,
    cache_read_tokens: 3160000,
    cache_write_tokens: 0,
    source: 'estimated',
  },
  cache: {
    stale: false,
    last_turn: {
      hit_rate_percent: 94,
      cache_read_tokens: 2740000,
      cache_write_tokens: 0,
      input_tokens: 185300,
      calls: 10,
    },
    session: {
      hit_rate_percent: 94,
      cache_read_tokens: 19710000,
      cache_write_tokens: 0,
      input_tokens: 1300000,
      calls: 148,
    },
  },
  quota: { status: 'ok', windows: [] },
  speed: {
    latest_tok_per_s: 152.2,
    avg_tok_per_s: 193.9,
    peak_tok_per_s: 509.9,
    output_tokens: 9500,
    samples: [100, 152.2],
  },
};

async function buildBundle() {
  const styles = [
    'styles',
    'styles-theme',
    'styles-chat',
    'styles-redesign',
    'styles-dashboard',
    'styles-context-breakdown',
    'styles-swarm',
    'styles-swarm-member-chat',
    'styles-swarm-member-telemetry',
    'styles-swarm-subagents',
  ];
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        ${styles.map((name) => `import '${source}/${name}.css';`).join('\n')}
        import { SwarmPane } from '${source}/ui-swarm-pane.tsx';
        createRoot(document.getElementById('root')!).render(
          <div style={{ display: 'flex', justifyContent: 'flex-end', width: '100vw', height: '100vh' }}>
            <div style={{ position: 'relative', width: 420, height: '100%' }}>
              <SwarmPane host={{ projectId: 'p1', conversationId: 'c1', swarmId: 'sw_1' }} />
            </div>
          </div>
        );
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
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
  return (ext: string) => bundle.outputFiles.find((file) => file.path.endsWith(ext))!.contents;
}

test('Swarm member chat drawer closes cleanly via ×, Board, and Escape after opening and closing member telemetry', { timeout: 60000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const file = await buildBundle();
  const server = createServer(async (request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    if (request.method !== 'POST') {
      if (/event/.test(request.url!)) return void response.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
      return void response
        .setHeader('Content-Type', 'text/html')
        .end('<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { method, params, request_id } = JSON.parse(body);
    const data =
      method === 'subagents.swarm.get'
        ? { swarm_id: 'sw_1', members: [], turns: [] }
        : method === 'swarm.member_sessions'
          ? { swarm_id: 'sw_1', member: null, full_brief: 'brief', brief_seq: 7, sessions: [turn(params.member_name, 's1', 600)] }
          : method === 'swarm.board_read'
            ? { messages: [], next_before_seq: null, has_more: false }
            : method === 'dashboard.get'
              ? dashboardData
              : method.startsWith('swarm.')
                ? snapshot
                : method === 'sessions.events'
                  ? []
                  : method === 'sessions.get'
                    ? { id: params.session_id, result: null }
                    : /models$/.test(method)
                      ? { models: [] }
                      : [];
    response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ api_version: '1', ok: true, request_id, data }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));

  const page = await browser.newPage({ viewport: { width: 1088, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.stack ?? err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. Open @zcode drawer -> open 状态 -> close telemetry × -> close drawer × (must unmount cleanly, never orphan a duplicate drawer)
  await page.locator('.swarm-roster-tile', { hasText: 'zcode' }).click();
  await page.locator('.swarm-spotlight-action', { hasText: '对话' }).click();
  await page.locator('.swarm-member-chat[data-member="zcode"]').waitFor();

  await page.locator('.swarm-mc-actions button', { hasText: '状态' }).click();
  await page.locator('.swarm-telemetry-popover[data-revealed="true"]').waitFor();
  assert.equal(await page.locator('.swarm-member-chat').count(), 1);

  await page.locator('.swarm-telemetry-close').click();
  await page.locator('.swarm-telemetry-popover').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.swarm-member-chat').count(), 1, 'closing telemetry must not duplicate or orphan the drawer');

  await page.locator('.swarm-mc-actions button[aria-label="关闭成员对话"]').click();
  await page.locator('.swarm-member-chat').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.swarm-member-chat').count(), 0);

  // 2. Open @impl-neon drawer -> open 状态 -> close telemetry × -> click 看板 (must close drawer and reveal Board tab)
  await page.locator('.swarm-roster-tile', { hasText: 'impl-neon' }).click();
  await page.locator('.swarm-spotlight-action', { hasText: '对话' }).click();
  await page.locator('.swarm-member-chat[data-member="impl-neon"]').waitFor();

  await page.locator('.swarm-mc-actions button', { hasText: '状态' }).click();
  await page.locator('.swarm-telemetry-popover[data-revealed="true"]').waitFor();
  await page.locator('.swarm-telemetry-close').click();
  await page.locator('.swarm-telemetry-popover').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.swarm-member-chat').count(), 1);

  await page.locator('.swarm-mc-actions button', { hasText: '看板' }).click();
  await page.locator('.swarm-member-chat').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.swarm-member-chat').count(), 0);
  assert.match(await page.locator('.swarm-tabs button[aria-selected="true"]').innerText(), /看板/);

  // 3. Return to overview -> open @zcode drawer -> open 状态 -> Escape closes telemetry first, second Escape closes drawer
  await page.locator('.swarm-tabs button', { hasText: '概览' }).click();
  await page.locator('.swarm-roster-tile', { hasText: 'zcode' }).click();
  await page.locator('.swarm-spotlight-action', { hasText: '对话' }).click();
  await page.locator('.swarm-member-chat[data-member="zcode"]').waitFor();

  await page.locator('.swarm-mc-actions button', { hasText: '状态' }).click();
  await page.locator('.swarm-telemetry-popover[data-revealed="true"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.swarm-telemetry-popover').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.swarm-member-chat').count(), 1);

  await page.keyboard.press('Escape');
  await page.locator('.swarm-member-chat').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.swarm-member-chat').count(), 0);

  assert.deepEqual(errors, [], 'expected zero pageerror or React duplicate-key console errors');
});
