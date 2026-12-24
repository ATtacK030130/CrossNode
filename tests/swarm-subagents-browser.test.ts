import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import { swarmSubagentFixture } from './helpers/swarm-subagents.ts';

const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const member = (name: string, role: string, state: string, active: string | null = null) => ({
  id: 'mem_' + name, swarm_id: 'sw_1', name, role, depth: role === 'coordinator' ? 0 : 1, added_by: 'coordinator',
  agent_profile_id: 'prof_' + name, provider: 'claude', node_id: 'local', model: 'claude-opus-5-6', reasoning_effort: 'high',
  pending_model_switch: null, permission: 'full_access', workspace_mode: 'shared', checkout_id: 'primary',
  physical_checkout_key: 'primary', ephemeral_dsh_home: null, member_epoch: 1, conversation_id: 'conv_' + name,
  native_session_id: null, active_session_id: active, active_grant_id: null, member_state: state, runtime_state: 'active',
  delivered_seq: 1, acked_seq: 1, pending_wake_seq: null, verified_tree_oid: null, last_error: null, created_at: ago(900), updated_at: ago(5),
});
const snapshot = {
  swarm: {
    id: 'sw_1', project_id: 'p1', host_conversation_id: 'c1', title: 'Subagents', goal: 'Check the panel', status: 'active',
    epoch: 1, board_head_seq: 1, attention_reason: null, created_at: ago(900), updated_at: ago(5),
    overview: { summary: '', goal: 'Check the panel', workstreams: [], decisions: [], screenshots: [], updated_at: ago(5) },
  },
  members: [member('coordinator', 'coordinator', 'waiting'), member('worker-a', 'worker', 'working', 'a2'), member('worker-b', 'worker', 'working', 'b1')],
  member_summaries: {}, recent_messages: [], landings: [], active_loop_edges: [], oscillations: [],
  budget: { epoch: 1, used: 0, limit: 20, remaining: 20, wake_count: 0, wake_limit: 20, utilization_ratio: 0, warning_80pct: false, exhausted: false },
};
const turn = (name: string, id: string, status: string, seconds: number) => ({
  session_id: id, swarm_id: 'sw_1', member_id: 'mem_' + name, member_name: name, conversation_id: 'conv_' + name, grant_id: 'g',
  status, board_seq_at_settle: null, created_at: ago(seconds), updated_at: ago(seconds), assistant_text: `reply of ${id}`,
});
const turns: Record<string, unknown[]> = {
  'worker-a': [turn('worker-a', 'a1', 'succeeded', 600), turn('worker-a', 'a2', 'running', 100)],
  'worker-b': [turn('worker-b', 'b1', 'running', 100)],
};
const launch = (sequence: number, id: string, description: string) => ({ sequence, kind: 'native.event', created_at: ago(500),
  payload: { native: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description, prompt: 'x' } }] } } } });
const steps: Record<string, unknown[]> = { a1: [launch(1, 'call-schema', '核对字段'), launch(2, 'call-callers', '查找调用')] };

async function app() {
  const styles = ['styles', 'styles-theme', 'styles-chat', 'styles-redesign', 'styles-swarm-member-chat'];
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      ${styles.map(name => `import '${source}/${name}.css';`).join('\n')}
      import { SwarmPane } from '${source}/ui-swarm-pane.tsx';
      import { requestDockToolOpen } from '${source}/lib-store.ts';
      window.jump = extra => requestDockToolOpen({ projectId: 'p1', conversationId: 'c1', tool: 'swarm', swarmId: 'sw_1', ...extra });
      createRoot(document.getElementById('root')).render(<div style={{ position: 'relative', width: 480, height: 860 }}>
        <SwarmPane host={{ projectId: 'p1', conversationId: 'c1', swarmId: 'sw_1' }} /></div>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  return (extension: string) => bundle.outputFiles.find(file => file.path.endsWith(extension))!.contents;
}

test('a member\'s subagents are counted on the overview and read inside its chat', { timeout: 120000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const f = swarmSubagentFixture(t);
  f.turn('a1', 'worker-a');
  f.turn('a2', 'worker-a');
  f.turn('b1', 'worker-b');
  const run = (session: string, native_id: string, title: string, seconds: number, extra: object = {}) =>
    f.service.update(session, { provider: 'claude', native_id, root_native_id: 'root_' + session[0], title, status: 'running', can_stop: true, started_at: ago(seconds), ...extra });
  run('a1', 'call-schema', '核对字段', 590, { status: 'failed' });
  run('a1', 'callers', '查找调用', 580, { status: 'completed', aliases: ['call-callers'], attempt_id: 'one' });
  run('a2', 'callers', '查找调用', 95, { aliases: ['call-callers'], attempt_id: 'two' });
  for (let index = 1; index <= 60; index++) run('a2', 'part-' + index, `检查第 ${index} 组`, 90 - index);
  run('b1', 'only', '核对提示', 40);

  const file = await app();
  const server = createServer(async (request, response) => {
    if (request.url === '/app.js') return void response.setHeader('Content-Type', 'text/javascript').end(file('.js'));
    if (request.url === '/app.css') return void response.setHeader('Content-Type', 'text/css').end(file('.css'));
    if (request.method !== 'POST') {
      if (/event/.test(request.url!)) return void response.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
      return void response.setHeader('Content-Type', 'text/html').end('<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>');
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { method, params, request_id } = JSON.parse(body);
    const data = method === 'subagents.swarm.get' ? f.service.swarmOverview(params)
      : method === 'subagents.turn.get' ? f.service.turn(params)
      : method === 'subagents.family.get' ? f.service.family(params)
      : method === 'subagents.get' ? f.service.get(params)
      : method === 'subagents.stop' ? await f.service.stop(params, 'stop')
      : method === 'swarm.member_sessions' ? { swarm_id: 'sw_1', member: null, full_brief: null, brief_seq: null, sessions: turns[params.member_name] ?? [] }
      : method === 'swarm.board_read' ? { messages: [], next_before_seq: null, has_more: false }
      : method.startsWith('swarm.') ? snapshot
      : method === 'sessions.events' ? (steps[params.session_id] ?? []).filter((item: any) => item.sequence > (params.after ?? 0))
      : method === 'sessions.get' ? { id: params.session_id, result: null }
      : /models$/.test(method) ? { models: [] } : [];
    response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ api_version: '1', ok: true, request_id, data }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));

  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  const shots = process.env.CAPTURE_SWARM_SUBAGENT_SHOTS_DIR;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const shot = async (name: string) => { if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // The overview: a count on each portrait that has some, none on the coordinator.
  const badge = (name: string) => page.locator('.swarm-roster-tile', { hasText: name }).locator('.swarm-roster-subs');
  await badge('worker-a').waitFor();
  assert.equal(await badge('worker-a').innerText(), '61');
  assert.equal(await badge('worker-b').innerText(), '1');
  assert.equal(await badge('coordinator').count(), 0);

  // One running subagent opens directly; Escape steps back once, then closes.
  const line = page.locator('.swarm-spotlight-subs');
  const chat = page.locator('.swarm-member-chat');
  const transcript = chat.locator('.subagent-chat');
  await page.locator('.swarm-roster-tile', { hasText: 'worker-b' }).click();
  await line.filter({ hasText: '1 个子任务运行中' }).click();
  await transcript.waitFor();
  assert.equal(await transcript.getAttribute('aria-label'), '核对提示');
  assert.equal(await chat.locator('.swarm-mc-composer').isVisible(), false, 'messages to the member are not mistaken for messages to the subagent');
  await page.keyboard.press('Escape');
  await transcript.waitFor({ state: 'detached' });
  await chat.locator('.swarm-mc-composer').waitFor();
  await page.keyboard.press('Escape');
  await chat.waitFor({ state: 'detached' });

  // Several unfold in place, the latest five, and the rest are a press away.
  await page.locator('.swarm-roster-tile', { hasText: 'worker-a' }).click();
  await line.filter({ hasText: '61 个子任务运行中' }).click();
  const box = page.locator('.swarm-spotlight-subs-box');
  assert.deepEqual(await box.locator('.overview-subagent-name').allInnerTexts(), [60, 59, 58, 57, 56].map(n => `检查第 ${n} 组`));
  await shot('1-overview');
  await box.getByRole('button', { name: '在对话中查看全部 61 个' }).click();
  const heads = chat.locator('.swarm-mc-turn');
  const live = heads.first();
  await live.locator('.swarm-sub-filter').waitFor();
  assert.match(await live.locator('.swarm-mc-turn-head').innerText(), /轮次 #2[\s\S]*61 个子任务[\s\S]*61 个运行中/, 'the newest turn is first');
  assert.equal(await live.locator('.swarm-sub-filter [aria-pressed="true"]').innerText().then(text => text.replace(/\s/g, '')), '运行中61');
  assert.equal(await live.locator('.overview-subagent-row').count(), 50);
  await live.getByRole('button', { name: '再显示 11 个' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.swarm-mc-turn .overview-subagent-row').length === 61);
  assert.equal(await live.locator('.overview-subagent-row', { hasText: '查找调用' }).locator('.swarm-sub-tag').innerText(), '续用');
  await shot('2-running');

  // Going back puts the reader on the row they came from.
  await live.locator('.overview-subagent-open', { hasText: '检查第 3 组' }).click();
  await transcript.waitFor();
  await shot('3-transcript');
  await chat.getByRole('button', { name: '返回 @worker-a 的对话' }).click();
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('检查第 3 组'));

  // One of them can be stopped by itself; the row keeps saying so until the runtime confirms.
  const third = live.locator('.overview-subagent-row').filter({ hasText: '检查第 3 组' });
  await third.hover();
  await third.getByRole('button', { name: '停止子任务：检查第 3 组' }).click();
  await third.getByText('停止中').waitFor();
  assert.deepEqual(f.stops, ['a2/part-3']);
  f.service.update('a2', { provider: 'claude', native_id: 'part-3', status: 'cancelled' });
  await live.locator('.swarm-mc-turn-head', { hasText: '60 个运行中' }).waitFor();
  await third.waitFor({ state: 'detached' });

  // The earlier turn: its failure shows while folded, a listed subagent is not repeated among the
  // operations, and one that moved on is still reached from the operation that launched it.
  const earlier = heads.nth(1);
  assert.match(await earlier.locator('.swarm-mc-turn-head').innerText(), /轮次 #1[\s\S]*1 个子任务[\s\S]*1 个失败/);
  await earlier.locator('.swarm-mc-turn-head').click();
  await earlier.locator('.overview-subagent-row', { hasText: '核对字段' }).waitFor();
  assert.equal(await earlier.locator('.overview-subagent-row').count(), 1);
  // Operations are read once the turn is scrolled into view.
  await earlier.locator('.overview-subagent-row').scrollIntoViewIfNeeded();
  const operation = earlier.locator('.step-line');
  await operation.first().waitFor();
  assert.equal(await operation.count(), 1);
  await shot('4-earlier');
  await operation.filter({ hasText: '查找调用' }).click();
  await transcript.waitFor();
  assert.equal(await transcript.getAttribute('aria-label'), '查找调用');
  await page.keyboard.press('Escape');
  await transcript.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');

  // From the background activity list: straight to one subagent, or to all that run.
  const id = f.service.list({ project_id: 'p1' }).find(item => item.native_id === 'part-9')!.id;
  await page.evaluate(subagentId => (window as any).jump({ memberName: 'worker-a', subagentId }), id);
  await transcript.waitFor();
  assert.equal(await transcript.getAttribute('aria-label'), '检查第 9 组');
  await page.evaluate(() => (window as any).jump({ memberName: 'worker-a', runningSubagents: true }));
  await live.locator('.swarm-sub-filter [aria-pressed="true"]', { hasText: '运行中' }).waitFor();
  await page.keyboard.press('Escape');

  // Past two digits the badge stops growing and its title still says how many.
  for (let index = 61; index <= 120; index++) run('a2', 'part-' + index, `检查第 ${index} 组`, 5);
  await badge('worker-a').getByText('99+').waitFor();
  assert.equal(await badge('worker-a').getAttribute('title'), '120 个子任务运行中');
  assert.deepEqual(errors, []);
});
