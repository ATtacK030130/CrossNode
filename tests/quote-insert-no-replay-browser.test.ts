import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('Consumed quoteInsertRequest never replays into composer after edit-and-resend or rewind', { timeout: 60000 }, async (t) => {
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
        import { TaskBrowserWorkspace } from ${JSON.stringify(source + '/ui-task-browser.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};

        const time = '2026-12-28T06:00:00.000Z';
        const settings = { work_mode: 'default', authorization: { modes: ['read', 'edit', 'execute'], command_profiles: [], browser_ids: [], visual_origins: [], artifact_ids: [], approval_tools: [], ttl_seconds: 3600 }, disabled_extension_ids: [], timeout_ms: null, auto_renew_grant: true, idle_warning_ms: 900000 };
        const quotedReply = '余额不够时，才顺延扣「付款与配送」里的卡 如果余额足够就只扣余额。';

        const makeTurn = (id, conversationId, text, reply, provider) => ({
          id, session_id: id, conversation_id: conversationId, text, assistant_text: reply,
          attachments: [], input_anchors: [], status: 'succeeded', created_at: time, updated_at: time, kind: 'message',
          context_reset: false, error: null, output_truncated: false,
          changes_summary: { files: [], additions: 0, deletions: 0 },
          timing: { accepted_at: time, started_at: time, finished_at: time, response_completed_at: time, cleanup_pending: false, elapsed_ms: 300 },
          session: { id, project_id: 'project', provider, status: 'succeeded', native_session_id: 'native-' + conversationId, created_at: time, updated_at: time, result: {}, agent_profile: { profile_id: 'agent-' + provider }, runtime: {} },
          assistant_output: { version: 1, messages: [{ id: id + '-msg', text: reply, channel: 'answer', status: 'complete', basis: 'protocol' }], final_message_id: id + '-msg', status: 'completed', truncated: false },
        });

        const chats = {
          'chat-agc': {
            provider: 'antigravity',
            branchId: null,
            revision: 2,
            turns: [
              makeTurn('agc-1', 'chat-agc', '请问扣款顺序是什么？', quotedReply, 'antigravity'),
              makeTurn('agc-2', 'chat-agc', '那如果我今日变更套餐的话，下次续费日是下月的今天么', '是的，从今天起算一个月。', 'antigravity'),
            ],
          },
          'chat-claude': {
            provider: 'claude',
            branchId: null,
            revision: 2,
            turns: [
              makeTurn('cl-1', 'chat-claude', '说明扣款规则', quotedReply, 'claude'),
              makeTurn('cl-2', 'chat-claude', '帮我把这段改成英文', 'Done.', 'claude'),
            ],
          },
        };

        const makeChat = (cid) => {
          const state = chats[cid];
          const p = state.provider;
          const model = p === 'antigravity' ? 'gemini-4-neon' : 'claude-opus-4-7';
          return {
            id: cid, project_id: 'project', agent_profile_id: 'agent-' + p,
            agent_profile: { id: 'agent-' + p, name: p === 'antigravity' ? 'Antigravity' : 'Claude Code', provider: p, revision: 1, node_id: 'local', archived_at: null, model },
            expected_profile_revision: 1, title: cid, title_source: 'manual', revision: state.revision,
            runtime_options: { model }, settings, created_at: time, updated_at: time,
            turn_count: state.turns.length, last_session_id: state.turns.at(-1)?.id ?? null, active_session_id: null,
            status: 'idle', cleanup_pending: false, unread: false, attention: 'none', archived: false, deleted: false,
            forked: false, native_fork_pending: false, branch_id: state.branchId, branch_count: state.branchId ? 2 : 0,
          };
        };

        window.fetch = async (url, init = {}) => {
          if (String(url).includes('/session-events?')) {
            return new Response(new ReadableStream({ start() {} }), { headers: { 'Content-Type': 'text/event-stream' } });
          }
          const req = JSON.parse(init.body);
          let data = [];
          if (req.method === 'conversations.get') {
            data = makeChat(req.params.conversation_id);
          } else if (req.method === 'conversations.messages') {
            data = [...(chats[req.params.conversation_id]?.turns ?? [])];
          } else if (req.method === 'conversations.send') {
            const state = chats[req.params.conversation_id];
            const turn = makeTurn(req.params.id, req.params.conversation_id, req.params.text, '收到', state.provider);
            state.turns.push(turn);
            state.revision += 1;
            data = { conversation: makeChat(req.params.conversation_id), turn };
          } else if (req.method === 'conversations.edit_preview') {
            const state = chats[req.params.conversation_id];
            data = {
              allowed: true,
              branch_id: state.branchId,
              strategy: state.provider === 'antigravity' ? 'in_place' : 'fork',
              turn_id: req.params.turn_id,
            };
          } else if (req.method === 'conversations.resend') {
            const state = chats[req.params.conversation_id];
            const idx = state.turns.findIndex((t) => t.id === req.params.turn_id);
            const turn = makeTurn(req.params.id, req.params.conversation_id, req.params.text, '已重新回答', state.provider);
            state.turns = [...(idx >= 0 ? state.turns.slice(0, idx) : state.turns), turn];
            state.branchId = 'branch-resend-' + state.revision;
            state.revision += 1;
            data = { conversation: makeChat(req.params.conversation_id), turn };
          } else if (req.method === 'conversations.rewind_preview') {
            data = {
              allowed: true,
              turn_id: req.params.turn_id,
              changes: { files: [], additions: 0, deletions: 0 },
              restore_operation_ids: [],
            };
          } else if (req.method === 'conversations.rewind') {
            const state = chats[req.params.conversation_id];
            const idx = state.turns.findIndex((t) => t.id === req.params.turn_id);
            if (idx >= 0) state.turns = state.turns.slice(0, idx);
            state.branchId = 'branch-rewind-' + state.revision;
            state.revision += 1;
            data = makeChat(req.params.conversation_id);
          } else if (req.method === 'extensions.preview') data = { blocking_issues: [], effective_hash: 'sha256:' + '0'.repeat(64) };
          else if (req.method === 'conversations.interjections') data = [];
          else if (req.method === 'conversations.changes_summary') data = { files: [], additions: 0, deletions: 0 };
          else if (req.method === 'conversations.calls.list') data = { calls: [], seats: [] };
          else if (req.method === 'conversations.feedback.list') data = { feedback: [] };
          else if (req.method === 'conversations.side_questions.list') data = { items: [] };
          else if (req.method === 'task_browsers.list') data = { tabs: [], services: [], web_enabled: true, auto_open: false };
          else if (req.method === 'files.external_capabilities') data = { editors: [], open_in_folder: false };
          else if (req.method === 'agent_profiles.controls') data = { provider: req.params?.provider ?? 'antigravity', permissions: [], functions: { compact: { supported: true }, plan: { supported: true }, goal: { supported: true, implementation: 'crossnode' } } };
          else if (req.method === 'agent_profiles.list') data = [makeChat('chat-agc').agent_profile, makeChat('chat-claude').agent_profile];
          else if (req.method === 'subagents.list') data = [];
          else if (req.method === 'questions.list') data = [];
          else if (req.method === 'approvals.list') data = [];
          else if (req.method === 'agent_profiles.antigravity_account') data = { status: 'unknown' };
          else if (req.method === 'system.capabilities') data = { features: {} };
          else if (req.method === 'agents.models' || req.method === 'agent_profiles.models') data = { models: [] };
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };

        const project = { id: 'project', name: 'work', root: 'D:/PythonCode/Agent/work', open: true, node_id: 'local' };
        window.appState = { projectTick: 0, systemTick: 0, go: () => {}, project, projects: [project], route: { project: 'project', view: 'sessions', item: 'chat-agc' } };
        const root = createRoot(document.getElementById('root'));
        window.mountChat = (cid) => {
          window.appState = { ...window.appState, route: { project: 'project', view: 'sessions', item: cid } };
          root.render(
            <div className="page chat-page" style={{ height: '100vh', width: '100vw' }}>
              <TaskBrowserWorkspace key={cid} projectId="project" target={{ kind: 'conversation', id: cid }}>
                <ConversationDetail
                  key={cid}
                  project={project}
                  conversationId={cid}
                  initialConversation={makeChat(cid)}
                  listToggle={null}
                  onChanged={() => {}}
                  managementTick={0}
                />
              </TaskBrowserWorkspace>
            </div>
          );
        };
        window.mountChat('chat-agc');
      `,
    },
    plugins: [{
      name: 'quote-replay-fixture',
      setup(b) {
        b.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useApp = () => window.appState; export const Beacon = () => null;', loader: 'js' }));
        b.onResolve({ filter: /ui-dashboard\.tsx$/ }, () => ({ path: 'dashboard', namespace: 'fixture-chrome' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture-chrome' }, () => ({ contents: 'export const SessionDashboard = () => null;', loader: 'js' }));
      },
    }],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    outdir: 'out',
    loader: { '.woff': 'empty', '.woff2': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });

  const files = new Map(bundle.outputFiles.map((file) => ['/' + path.basename(file.path), file.text]));
  const entryJs = '/' + path.basename(bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.path);
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.text;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="${entryJs}"></script></body></html>`;

  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (files.has(pathname)) {
      res.writeHead(200, { 'Content-Type': pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8' });
      res.end(files.get(pathname));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } });
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.setDefaultTimeout(8000);
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.waitForSelector('.chat-turn .md p');

  const quoteFirstAssistantParagraph = async () => {
    await page.evaluate(() => {
      const target = document.querySelector('.chat-turn .md p');
      if (!target || !target.firstChild) throw new Error('missing assistant text node');
      target.scrollIntoView({ block: 'center' });
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const popover = page.locator('.quote-selection-popover');
    await popover.waitFor({ state: 'visible' });
    await popover.locator('.quote-selection-btn').first().click();
    await page.locator('.composer-rich-input .composer-quote-inline').first().waitFor({ state: 'visible' });
  };

  // --- Scenario 1: Antigravity quote -> send -> edit-and-resend ---
  await quoteFirstAssistantParagraph();
  const richInput = page.locator('.composer-rich-input');
  await richInput.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.composer-rich-input .composer-quote-inline').length === 0);

  // Trigger Edit & Resend on the last user turn
  const editButtons = page.locator('.msg-user .msg-edit');
  await editButtons.last().click();
  const editTextarea = page.locator('textarea.chat-input');
  await editTextarea.waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const hint = document.querySelector('.conversation-edit-hint')?.textContent ?? '';
    return hint.includes('重新发送') || hint.includes('resends');
  });
  await editTextarea.fill('那如果我今日变更套餐的话，下次续费日是下月的今天么（更新）');
  await editTextarea.press('Enter');

  // Composer remounts back into rich-quote mode after edit-and-resend completes.
  await richInput.waitFor({ state: 'visible' });
  await page.waitForTimeout(150);
  assert.equal(
    await page.locator('.composer-rich-input .composer-quote-inline').count(),
    0,
    'Stale quote must not replay into composer after edit-and-resend',
  );
  assert.equal(
    (await richInput.innerText()).trim(),
    '',
    'Composer must remain empty after edit-and-resend finishes',
  );

  // Fresh quote still works after edit-and-resend.
  await quoteFirstAssistantParagraph();
  assert.equal(await page.locator('.composer-rich-input .composer-quote-inline').count(), 1);

  // --- Scenario 2: Claude quote -> send -> rewind ---
  await page.evaluate(() => (window as unknown as { mountChat: (id: string) => void }).mountChat('chat-claude'));
  await page.waitForSelector('.chat-turn[data-turn-id="cl-2"]');

  await quoteFirstAssistantParagraph();
  await richInput.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.composer-rich-input .composer-quote-inline').length === 0);

  // Rewind the second user turn ("帮我把这段改成英文")
  await page.locator('.chat-turn[data-turn-id="cl-2"] .msg-rewind').click();
  const dialog = page.locator('dialog.rewind-dialog[open]');
  await dialog.waitFor({ state: 'visible' });
  await dialog.locator('button.btn.primary').click();
  await dialog.waitFor({ state: 'hidden' });

  // Composer remounts with the rewound turn's text seeded; stale quote must NOT appear.
  await page.waitForFunction(() => (document.querySelector('.composer-rich-input')?.textContent ?? '').includes('帮我把这段改成英文'));
  await page.waitForTimeout(150);
  assert.equal(
    await page.locator('.composer-rich-input .composer-quote-inline').count(),
    0,
    'Stale quote must not replay into composer after rewind',
  );
  assert.equal((await richInput.innerText()).trim(), '帮我把这段改成英文');
  assert.deepEqual(pageErrors, []);
});
