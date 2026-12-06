import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('running turn hides changes card and docks queued interjections above composer; finished turn places changes card last', { timeout: 45000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ConversationDetail } from ${JSON.stringify(source + '/view-sessions.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};

        const time = '2026-11-21T06:00:00.000Z';
        const profile = { id: 'agent', name: 'Claude Code', provider: 'claude', revision: 1, node_id: 'local', archived_at: null, model: 'claude-opus-4-7' };
        const settings = { work_mode: 'default', authorization: { modes: ['read', 'edit', 'execute'], command_profiles: [], browser_ids: [], visual_origins: [], artifact_ids: [], approval_tools: [], ttl_seconds: 3600 }, disabled_extension_ids: [], timeout_ms: null, auto_renew_grant: true, idle_warning_ms: 900000 };
        const changesSummary = {
          files: [{ id: 'f1', path: 'packages/workbench/src/ui-pixel-mascot.tsx', node_id: 'local', additions: 10, deletions: 7, restored: false }],
          additions: 10,
          deletions: 7,
        };
        const makeTurn = (id, text, reply, status, withChanges = true) => {
          const running = status === 'running';
          return {
            id, session_id: id, conversation_id: 'chat', text, assistant_text: reply,
            attachments: [], input_anchors: [], status, created_at: time, updated_at: time, kind: 'message',
            context_reset: false, error: null, output_truncated: false,
            changes_summary: withChanges ? changesSummary : { files: [], additions: 0, deletions: 0 },
            timing: { accepted_at: time, started_at: time, finished_at: running ? null : time, response_completed_at: running ? null : time, cleanup_pending: false, elapsed_ms: 1000 },
            session: { id, project_id: 'project', provider: 'claude', status, native_session_id: 'native', created_at: time, updated_at: time, result: {}, agent_profile: { profile_id: 'agent' }, runtime: {} },
            assistant_output: { version: 1, messages: [{ id: id + '-msg', text: reply, channel: 'answer', status: running ? 'streaming' : 'complete', basis: 'protocol' }], final_message_id: id + '-msg', status: running ? 'streaming' : 'completed', truncated: false },
          };
        };

        window.stage = 'running';
        window.streams = [];
        let seq = 0;

        const currentTurns = () => {
          if (window.stage === 'running') {
            return [makeTurn('turn-1', '改一下像素头像', '用方案 A 改源码：', 'running', true)];
          }
          if (window.stage === 'finished') {
            return [makeTurn('turn-1', '改一下像素头像', '已经按方案 A 改完。', 'succeeded', true)];
          }
          return [
            makeTurn('turn-1', '改一下像素头像', '已经按方案 A 改完。', 'succeeded', true),
            makeTurn('turn-2', '这个好', '收到，继续下一步。', 'succeeded', false),
          ];
        };

        const currentInterjections = () => {
          if (window.stage === 'running') {
            return [{
              id: 'ij-1', conversation_id: 'chat', branch_id: null, target_session_id: 'turn-1',
              delivered_session_id: null, native_message_id: null, status: 'queued', delivery: 'next_turn',
              text: '这个好', attachments: [], created_at: time, updated_at: time, error: null, sequence: 1,
            }];
          }
          if (window.stage === 'finished') {
            return [{
              id: 'ij-1', conversation_id: 'chat', branch_id: null, target_session_id: 'turn-1',
              delivered_session_id: null, native_message_id: null, status: 'rejected', delivery: null,
              text: '一条未送达记录', attachments: [], created_at: time, updated_at: time,
              error: { code: 'REJECTED', message: '未送达' }, sequence: 1,
            }];
          }
          return [{
            id: 'ij-1', conversation_id: 'chat', branch_id: null, target_session_id: 'turn-1',
            delivered_session_id: 'turn-2', native_message_id: null, status: 'accepted', delivery: 'next_turn',
            text: '这个好', attachments: [], created_at: time, updated_at: time, error: null, sequence: 1,
          }];
        };

        const currentChat = () => ({
          id: 'chat', project_id: 'project', agent_profile_id: 'agent', agent_profile: profile,
          expected_profile_revision: 1, title: '协作者内联输入像素头像', title_source: 'manual', revision: window.stage === 'running' ? 1 : 2,
          runtime_options: {}, settings, created_at: time, updated_at: time,
          turn_count: currentTurns().length,
          last_session_id: currentTurns().at(-1).id,
          active_session_id: window.stage === 'running' ? 'turn-1' : null,
          status: window.stage === 'running' ? 'running' : 'idle',
          cleanup_pending: false, unread: false, attention: 'none', archived: false, deleted: false,
          forked: false, native_fork_pending: false, branch_id: null, branch_count: 0,
        });

        window.fetch = async (url, init = {}) => {
          if (String(url).includes('/session-events?')) {
            let controller;
            const body = new ReadableStream({ start(c) { controller = c; } });
            const sessionId = new URL(String(url), location.origin).searchParams.get('session_id');
            window.streams.push({
              sessionId,
              emit: (kind) => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ sequence: ++seq, session_id: sessionId, kind, payload: {} }) + '\\n\\n')),
            });
            init.signal?.addEventListener('abort', () => { try { controller.close(); } catch {} });
            return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
          }
          const req = JSON.parse(init.body);
          let data = [];
          if (req.method === 'conversations.get') data = currentChat();
          else if (req.method === 'conversations.messages') data = currentTurns();
          else if (req.method === 'conversations.interjections') data = currentInterjections();
          else if (req.method === 'conversations.changes_summary') data = changesSummary;
          else if (req.method === 'conversations.calls.list') data = { calls: [], seats: [] };
          else if (req.method === 'conversations.feedback.list') data = { feedback: [] };
          else if (req.method === 'agent_profiles.controls') data = { provider: 'claude', permissions: [], functions: { compact: { supported: false }, plan: { supported: false }, goal: { supported: false } } };
          else if (req.method === 'system.capabilities') data = { features: {} };
          else if (req.method === 'agents.models' || req.method === 'agent_profiles.models') data = { models: [] };
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };

        const project = { id: 'project', name: 'work', root: 'D:/PythonCode/Agent/work', open: true };
        window.appState = { projectTick: 0, systemTick: 0, go: () => {}, project, projects: [], route: { project: 'project', view: 'sessions', item: 'chat' } };
        const root = createRoot(document.getElementById('root'));
        window.mountStage = (tick) => {
          root.render(
            <div className="page chat-page" style={{ height: '100vh' }}>
              <ConversationDetail project={project} conversationId="chat" managementTick={tick} onChanged={() => {}} listToggle={null} />
            </div>,
          );
        };
        window.mountStage(0);
      `,
    },
    plugins: [{
      name: 'layout-fixture',
      setup(b) {
        b.onLoad({ filter: /view-sessions\.tsx$/ }, async (args) => ({
          contents: (await fs.readFile(args.path, 'utf8')).replace('function ConversationDetail(', 'export function ConversationDetail('),
          loader: 'tsx',
          resolveDir: path.dirname(args.path),
        }));
        b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp = () => window.appState; export const Beacon = () => null;', loader: 'js' }));
        b.onResolve({ filter: /ui-dashboard\.tsx$/ }, () => ({ path: 'dashboard', namespace: 'fixture-chrome' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture-chrome' }, () => ({ contents: 'export const SessionDashboard = () => null;', loader: 'js' }));
      },
    }],
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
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
      res.setHeader('Content-Type', 'text/html');
      res.end('<link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.getByText('用方案 A 改源码：').waitFor();
  await page.locator('.chat-foot .chat-queue').getByText('这个好').waitFor();

  // Stage 1 (running): changes card is NOT in the turn; queued interjection is docked in .chat-foot .chat-queue above composer.
  const runningState = await page.evaluate(() => {
    const queue = document.querySelector('.chat-foot .chat-queue');
    const composer = document.querySelector('.chat-foot .chat-composer');
    return {
      changesInLog: document.querySelectorAll('.chat-log .conversation-changes-card').length,
      interjectionsInLog: document.querySelectorAll('.chat-log .conversation-interjection').length,
      interjectionsInQueue: document.querySelectorAll('.chat-foot .chat-queue .interjection-queue-item').length,
      queueAboveComposer: !!(queue && composer && queue.getBoundingClientRect().bottom <= composer.getBoundingClientRect().top + 1),
    };
  });
  assert.deepEqual(runningState, {
    changesInLog: 0,
    interjectionsInLog: 0,
    interjectionsInQueue: 1,
    queueAboveComposer: true,
  });

  // Stage 2 (finished with a settled non-queued interjection): changes card appears as the LAST element inside .chat-turn.
  await page.evaluate(() => {
    (window as any).stage = 'finished';
    (window as any).mountStage(1);
    (window as any).streams.forEach((s: any) => s.emit('session.succeeded'));
  });
  await page.locator('.chat-turn .conversation-changes-card').waitFor();
  const finishedState = await page.evaluate(() => {
    const turn = document.querySelector('.chat-turn');
    const card = turn?.querySelector('.conversation-changes-card');
    const settledIj = turn?.querySelector('.conversation-interjections');
    return {
      queueCount: document.querySelectorAll('.chat-foot .chat-queue').length,
      cardIsLastChild: turn?.lastElementChild === card,
      cardAfterSettledInterjection: !!(settledIj && card && (settledIj.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)),
    };
  });
  assert.deepEqual(finishedState, {
    queueCount: 0,
    cardIsLastChild: true,
    cardAfterSettledInterjection: true,
  });

  // Stage 3 (next_turn started): turn-1's changes card stays at bottom of turn-1, and turn-2 follows cleanly below it.
  await page.evaluate(() => {
    (window as any).stage = 'next_turn';
    (window as any).mountStage(2);
  });
  await page.getByText('收到，继续下一步。').waitFor();
  const nextTurnState = await page.evaluate(() => {
    const turns = [...document.querySelectorAll('.chat-turn')];
    const card = turns[0]?.querySelector('.conversation-changes-card');
    return {
      turnCount: turns.length,
      queueCount: document.querySelectorAll('.chat-foot .chat-queue').length,
      turn1EndsWithCard: turns[0]?.lastElementChild === card,
      turn2HasNoCard: turns[1]?.querySelectorAll('.conversation-changes-card').length === 0,
    };
  });
  assert.deepEqual(nextTurnState, {
    turnCount: 2,
    queueCount: 0,
    turn1EndsWithCard: true,
    turn2HasNoCard: true,
  });
  assert.deepEqual(errors, []);
});
