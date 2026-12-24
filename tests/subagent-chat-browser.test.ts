import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const TASK = ['# 排查侧栏', '', '只读检查 `ui-task-browser.tsx`，确认：', ...Array.from({ length: 16 }, (_, i) => `- 第 ${i + 1} 项要求`)].join('\n');
const at = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const base = { project_id: 'proj', session_id: 'sess', conversation_id: 'conv', team_id: null, member_id: null, owner_name: 'Claude Code',
  parent_native_id: 'root', root_native_id: 'root', activity: '', task: '', output: '', execution_node: 'local-node', aliases: [], attempt_seq: 1 };
const records = [
  { ...base, id: 'live', provider: 'claude', native_id: 'toolu_live', title: '检查侧栏布局', model: null, status: 'running', started_at: at(75), updated_at: at(1), ended_at: null, can_stop: true, observation_state: 'live' },
  { ...base, id: 'done', provider: 'claude', native_id: 'toolu_done', title: '核对接口定义', model: null, status: 'completed', started_at: at(300), updated_at: at(200), ended_at: at(200), can_stop: false, observation_state: 'ended' },
  { ...base, id: 'ag', provider: 'antigravity', native_id: 'call_ag', title: '统计测试文件', model: 'gemini-4-neon', status: 'cancelled', started_at: at(300), updated_at: at(200), ended_at: at(200), can_stop: false, observation_state: 'ended' },
];

const wrap = (sequence: number, event: unknown) => ({ sequence, kind: 'native.event', created_at: at(0), payload: { native: { method: 'crossnode/subagentEvent', params: { event } } } });
const claude = (type: string, block: unknown) => ({ type, message: { model: 'claude-opus-5-6', content: [block] } });
const say = (sequence: number, text: string) => wrap(sequence, claude('assistant', { type: 'text', text }));
const call = (sequence: number, id: string, name: string, input: unknown) => wrap(sequence, claude('assistant', { type: 'tool_use', id, name, input }));
const result = (sequence: number, id: string) => wrap(sequence, claude('user', { type: 'tool_result', tool_use_id: id, content: 'ok' }));

const latest = [
  say(300, '先读入口文件。'), call(301, 'r1', 'Read', { file_path: 'src/ui-task-browser.tsx' }), result(302, 'r1'),
  call(303, 'g1', 'Grep', { pattern: 'selectTool' }), result(304, 'g1'), say(305, '入口已经**找到**，继续看宽度计算。'),
];
const earlier = Array.from({ length: 30 }, (_, i) => say(100 + i, `较早的第 ${i + 1} 段说明。\n\n第二行补充。`));

test('a subagent opens beside the chat and reads like a conversation', { skip: process.platform !== 'win32', timeout: 90000 }, async (t) => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const from = (file: string) => JSON.stringify(src + '/' + file);
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, { useEffect, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { TaskBrowserWorkspace, TaskBrowserHeaderTools, useTaskBrowserTools } from ${from('ui-task-browser.tsx')};
      import { NativeSubagentLayout } from ${from('ui-native-subagents.tsx')};
      import { TurnWork } from ${from('ui-turn-work.tsx')};
      import { buildSteps } from ${from('lib-steps.ts')};
      import ${from('styles.css')};
      import ${from('styles-theme.css')};
      import ${from('styles-chat.css')};
      import ${from('styles-redesign.css')};
      import ${from('styles-conversation-motion.css')};
      const docked = !location.search.includes('plain');
      const project = { id: 'proj', name: 'work', root: 'D:/work', node_id: 'local-node', open: true, created_at: new Date().toISOString() };
      const use = (id, name, input) => ({ sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } } } });
      const steps = buildSteps('claude', [use('toolu_live', 'Agent', { description: '检查侧栏布局', prompt: 'x' }), use('toolu_unknown', 'Agent', { description: '没有记录', prompt: 'y' })], false);
      function Chat() {
        const register = useTaskBrowserTools()?.registerOverviewHost;
        const [open, setOpen] = useState(true);
        useEffect(() => {
          if (!register || !docked) return;
          register({ project, conversationId: 'conv', provider: 'claude', model: 'm', agentProfileId: 'a', active: false, readOnly: false, refreshKey: '1' });
          return () => register(null);
        }, [register]);
        return <NativeSubagentLayout projectId="proj" conversationId="conv">
          <section className="panel chat-pane" style={{ height: '100%', display: 'block' }}>
            <TaskBrowserHeaderTools />
            <textarea aria-label="main composer" style={{ height: 60 }} />
            <div className="turn-timeline" style={{ padding: 20 }}><TurnWork blockId="work:0" provider="claude" projectId="proj" steps={steps} live={null} open={open} onToggle={() => setOpen(!open)} /></div>
          </section>
        </NativeSubagentLayout>;
      }
      createRoot(document.getElementById('root')).render(<div className="chat-page" style={{ height: '100dvh', background: 'var(--bg)' }}>
        <TaskBrowserWorkspace projectId="proj" target={{ kind: 'conversation', id: 'conv' }}><Chat /></TaskBrowserWorkspace></div>);
    ` },
    bundle: true, write: false, outdir: 'memory', format: 'esm', platform: 'browser', jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const file = (suffix: string) => bundle.outputFiles.find(output => output.path.endsWith(suffix))!.contents;
  const stops: unknown[] = [];
  const reads: any[] = [];
  const live = { extra: [] as unknown[] };
  const server = createServer(async (req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(file('.js')); return; }
    if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(file('.css')); return; }
    if (req.method !== 'POST') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    let data: unknown = {};
    if (rpc.method === 'task_browsers.list') data = { enabled: true, web_enabled: false, auto_open: false, service_ids: [], tabs: [], services: [] };
    if (rpc.method === 'conversations.changes_summary') data = { additions: 0, deletions: 0, files: [] };
    if (rpc.method === 'subagents.list') data = records;
    if (rpc.method === 'subagents.stop') { stops.push(rpc.params); data = { status: 'accepted' }; }
    if (rpc.method === 'subagents.get') {
      reads.push(rpc.params);
      const record = records.find(item => item.id === rpc.params.subagent_id)!;
      const page = rpc.params.before ? { events: earlier, next_before: null } : rpc.params.after ? { events: [], next_before: null }
        : record.id === 'ag' ? { events: [], next_before: null } : { events: [...latest, ...(record.id === 'live' ? live.extra : [])], next_before: record.id === 'live' ? 300 : null };
      data = { ...record, task: TASK, output: record.id === 'ag' ? '共 **12** 个文件。' : '入口已经**找到**，继续看宽度计算。', attempts: [], ...page };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ api_version: '1', ok: true, request_id: rpc.request_id, data }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const shots = process.env.CAPTURE_SUBAGENT_SHOTS_DIR;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.stack || error.message); });
  page.on('console', message => { if (message.type() === 'error') console.error(message.text().slice(0, 1500)); });
  const shot = async (name: string) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
  await page.goto(url);
  await page.locator('.overview-subagent-row').first().waitFor();
  await shot('1-overview');

  // The row that launched it leads there; a call without a record still opens its own detail.
  const rows = page.locator('.chat-pane .step-line');
  await rows.filter({ hasText: '没有记录' }).click();
  assert.equal(await page.locator('.chat-pane .step-detail').count(), 1);
  await rows.filter({ hasText: '检查侧栏布局' }).click();
  const chat = page.locator('.task-browser-panel .subagent-chat');
  await chat.getByText('先读入口文件').waitFor();
  assert.equal(await page.locator('.task-browser-panel').getAttribute('data-active-tool'), 'subagents');
  assert.equal(await page.locator('dialog[open]').count(), 0, 'nothing modal covers the chat');
  await page.getByLabel('main composer').fill('still usable');

  // Task first, then text and folded work in recorded order, then the one live row.
  await chat.getByText('较早的第 1 段说明').waitFor();
  const order = await chat.locator('.subagent-chat-column').evaluate(column => [...column.querySelectorAll('.subagent-chat-task, .timeline-message, .turn-work')]
    .map(node => node.matches('.subagent-chat-task') ? 'task' : node.matches('.turn-work') ? (node.hasAttribute('data-live') ? 'live' : 'work') : node.textContent!.trim()));
  assert.equal(order[0], 'task');
  assert.ok(order[1]!.startsWith('较早的第 1 段'), order[1]);
  assert.deepEqual(order.slice(-4), ['先读入口文件。', 'work', '入口已经找到，继续看宽度计算。', 'live']);
  assert.equal(await chat.locator('.subagent-chat-task .md li').count(), 16, 'the task renders as Markdown');
  assert.equal(await chat.locator('.msg-user-bubble.is-clipped').count(), 1, 'a long task starts folded');
  assert.equal(await chat.locator('textarea, input').count(), 0, 'no message box until a runtime is verified to accept one');
  assert.equal(reads.filter(params => params.before === 300).length, 1);
  await shot('2-running');

  // New output is followed at the end, and left alone once the reader scrolls up.
  const log = chat.locator('.subagent-chat-log');
  const gap = () => log.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight);
  await page.waitForFunction(() => { const node = document.querySelector('.subagent-chat-log')!; return node.scrollHeight - node.scrollTop - node.clientHeight < 2; });
  live.extra = Array.from({ length: 6 }, (_, i) => say(400 + i, `新增第 ${i + 1} 段。`));
  records[0]!.updated_at = new Date().toISOString();
  await chat.getByText('新增第 6 段').waitFor({ timeout: 20000 });
  await page.waitForTimeout(200);
  assert.ok(await gap() < 2, 'the end stays in view');
  await log.hover();
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(200);
  const held = await log.evaluate(node => node.scrollTop);
  live.extra = [...live.extra, say(500, '最后一段。')];
  records[0]!.updated_at = new Date().toISOString();
  await chat.getByText('最后一段').waitFor({ state: 'attached', timeout: 20000 });
  await page.waitForTimeout(200);
  assert.ok(Math.abs(await log.evaluate(node => node.scrollTop) - held) < 2, 'reading further up is not interrupted');

  await log.evaluate(node => { node.scrollTop = 0; });
  await shot('2-task');
  assert.equal(await chat.locator('.steps-head').first().evaluate(node => getComputedStyle(node).borderTopWidth), '0px', 'operation rows read as in the main chat');

  // Details live in the menu, the same one for the button and a right-click.
  const labels = () => page.locator('.context-menu-label').allInnerTexts();
  await chat.getByRole('button', { name: '子任务信息' }).click();
  await page.locator('.context-menu').getByText('claude-opus-5-6').waitFor();
  const fromButton = await labels();
  await shot('3-info');
  await page.keyboard.press('Escape');
  await chat.locator('.subagent-chat-head').click({ button: 'right', position: { x: 160, y: 18 } });
  await page.locator('.context-menu').waitFor();
  assert.deepEqual(await labels(), fromButton);
  await page.keyboard.press('Escape');
  // A menu closes when its source scrolls, so the message is brought into view first.
  await chat.locator('.timeline-message').last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await chat.locator('.timeline-message').last().click({ button: 'right' });
  await page.locator('.context-menu').waitFor();
  assert.deepEqual(await labels(), ['复制']);
  await page.keyboard.press('Escape');

  await chat.getByRole('button', { name: '停止此任务' }).click();
  await chat.locator('.subagent-chat-note').waitFor();
  assert.equal(stops.length, 1);

  // Back is the list; a finished subagent has neither a stop button nor a live row.
  await chat.getByRole('button', { name: '返回子任务列表' }).click();
  const list = page.locator('.subagent-pane-list');
  await list.locator('.overview-subagent-finished').click();
  await page.waitForTimeout(300);
  await shot('4-list');
  assert.equal(await list.locator('.overview-subagent-stop').evaluate(node => getComputedStyle(node).opacity), '0', 'the stop icon does not sit on "stopping"');
  await list.locator('.overview-subagent-open').filter({ hasText: '核对接口定义' }).click();
  await chat.getByText('先读入口文件').waitFor();
  assert.equal(await chat.getByRole('button', { name: '停止此任务' }).count(), 0);
  assert.equal(await chat.locator('.turn-work[data-live]').count(), 0);
  assert.equal(await chat.locator('.timeline-message').count(), 2, 'the recorded output does not repeat the last text');
  await shot('5-finished');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await shot('6-finished-dark');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // A runtime that reports only its output still ends in a reply, and a stop says so.
  await chat.getByRole('button', { name: '返回子任务列表' }).click();
  await list.locator('.overview-subagent-open').filter({ hasText: '统计测试文件' }).click();
  await chat.locator('.timeline-message strong').getByText('12').waitFor();
  assert.equal(await chat.locator('.subagent-chat-ending').innerText(), '已停止');

  // Without a dock host the same transcript opens in a drawer.
  await page.goto(url + '/?plain');
  await page.locator('.chat-pane .step-line').filter({ hasText: '检查侧栏布局' }).click();
  const drawer = page.locator('dialog.subagent-chat-dialog[open]');
  await drawer.getByText('先读入口文件').waitFor();
  assert.equal(await drawer.getByRole('button', { name: '返回子任务列表' }).count(), 0);
  const fits = await drawer.locator('.subagent-chat-log').evaluate(node => node.clientHeight > 300 && node.clientHeight < innerHeight && node.scrollWidth <= node.clientWidth);
  assert.ok(fits, 'the drawer transcript scrolls inside the drawer');
  await shot('7-drawer');
  assert.deepEqual(errors, []);
});
