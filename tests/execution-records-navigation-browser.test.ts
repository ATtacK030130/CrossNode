import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { createFixture } from '../scripts/fixture.ts';
import {
  clearWorkspaceTargetIfMatch,
  readManageView,
  readWorkspaceTarget,
  rememberManageView,
  resolveReturnToConversationTarget,
} from '../packages/workbench/src/lib-workspace-navigation.ts';
import {
  createEmptySplitWorkspaceState,
  readSplitWorkspaceState,
  SPLIT_WORKSPACE_STORAGE_KEY,
  writeSplitWorkspaceState,
} from '../packages/workbench/src/lib-split-workspace.ts';
import { ApiError } from '../packages/workbench/src/lib-api.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('view-shell workspace target, LAST_MANAGE, and return-to-conversation handle legacy and deleted targets', async () => {
  const storage = memoryStorage();
  // Legacy non-chat session item in lastWorkspace normalizes to item: null.
  storage.setItem('crossnode.lastWorkspace.proj-1', JSON.stringify({ view: 'sessions', item: 'session-old' }));
  assert.deepEqual(readWorkspaceTarget('proj-1', storage), { view: 'sessions', item: null });

  // executions must never overwrite LAST_MANAGE.
  assert.equal(rememberManageView('nodes', storage), true);
  assert.equal(readManageView(storage), 'nodes');
  assert.equal(rememberManageView('executions', storage), false);
  assert.equal(readManageView(storage), 'nodes');
  storage.setItem('crossnode.lastManage', 'executions');
  assert.equal(readManageView(storage), 'agents');

  // Valid conversation target returns directly.
  storage.setItem('crossnode.lastWorkspace.proj-1', JSON.stringify({ view: 'sessions', item: 'chat-ok' }));
  assert.deepEqual(
    await resolveReturnToConversationTarget({
      projectId: 'proj-1',
      storage,
      readConversation: async () => ({ deleted: false }),
    }),
    { project: 'proj-1', view: 'sessions', item: 'chat-ok' },
  );

  // Deleted conversation clears lastWorkspace and removes the deleted pane from stored split state.
  storage.setItem('crossnode.lastWorkspace.proj-1', JSON.stringify({ view: 'sessions', item: 'chat-deleted' }));
  writeSplitWorkspaceState(storage, {
    ...createEmptySplitWorkspaceState(),
    panes: [
      { id: 'p1', projectId: 'proj-1', conversationId: 'chat-deleted' },
      { id: 'p2', projectId: 'proj-1', conversationId: 'chat-alive' },
    ],
    focusedPaneId: 'p1',
  });
  assert.deepEqual(
    await resolveReturnToConversationTarget({
      projectId: 'proj-1',
      storage,
      readConversation: async () => ({ deleted: true }),
    }),
    { project: 'proj-1', view: 'sessions', item: null },
  );
  assert.deepEqual(readWorkspaceTarget('proj-1', storage), { view: 'sessions', item: null });
  const splitAfterDeleted = readSplitWorkspaceState(storage);
  assert.deepEqual(
    splitAfterDeleted.panes.map((pane) => pane.conversationId),
    ['chat-alive'],
  );

  // NOT_FOUND also prunes lastWorkspace and stored split state.
  storage.setItem('crossnode.lastWorkspace.proj-1', JSON.stringify({ view: 'sessions', item: 'chat-missing' }));
  writeSplitWorkspaceState(storage, {
    ...createEmptySplitWorkspaceState(),
    panes: [{ id: 'p1', projectId: 'proj-1', conversationId: 'chat-missing' }],
    focusedPaneId: 'p1',
  });
  assert.deepEqual(
    await resolveReturnToConversationTarget({
      projectId: 'proj-1',
      storage,
      readConversation: async () => {
        throw new ApiError('NOT_FOUND', 'Conversation not found.', null, false);
      },
    }),
    { project: 'proj-1', view: 'sessions', item: null },
  );
  assert.equal(readSplitWorkspaceState(storage).panes.length, 0);
  assert.ok(storage.getItem(SPLIT_WORKSPACE_STORAGE_KEY));

  // Timeout or transient network failure falls back to navigating to the original target without blocking.
  storage.setItem('crossnode.lastWorkspace.proj-1', JSON.stringify({ view: 'sessions', item: 'chat-slow' }));
  assert.deepEqual(
    await resolveReturnToConversationTarget({
      projectId: 'proj-1',
      storage,
      timeoutMs: 25,
      readConversation: (_id, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        }),
    }),
    { project: 'proj-1', view: 'sessions', item: 'chat-slow' },
  );

  assert.equal(clearWorkspaceTargetIfMatch('proj-1', 'chat-other', storage), false);
  assert.equal(clearWorkspaceTargetIfMatch('proj-1', 'chat-slow', storage), true);
  assert.deepEqual(readWorkspaceTarget('proj-1', storage), { view: 'sessions', item: null });
});

test('browser: execution records back button, deleted chat placeholder, and recovery-blocked new-context fallback', { timeout: 25000 }, async (t) => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundled = await build({
    stdin: {
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ContextContinuation } from ${JSON.stringify(src + '/ui-context-continuation.tsx')};
        import { contextContinuationState, isRecoveryFallbackError } from ${JSON.stringify(src + '/lib-context-continuation.ts')};
        import { ErrorNote, Button } from ${JSON.stringify(src + '/ui-kit.tsx')};
        import { ApiError } from ${JSON.stringify(src + '/lib-api.ts')};

        function RecoveryHarness() {
          const [draft, setDraft] = useState('继续处理刚才的问题');
          const [newContext, setNewContext] = useState(false);
          const [actionError, setActionError] = useState<ApiError | null>(null);
          const [recoveryBlockedCode, setRecoveryBlockedCode] = useState<string | undefined>(undefined);
          const [sends, setSends] = useState<Array<{ text: string; new_context?: boolean }>>([]);
          const [attempt, setAttempt] = useState(0);

          const state = contextContinuationState({
            status: 'unknown',
            unavailable: false,
            errorCode: actionError?.code,
            contextRecovery: { available: true },
            recoveryBlockedCode,
          });
          // Mirrors ConversationDetail.tsx:4991 fix: error without requestId must still render when unconfirmedSend is absent.
          const unconfirmedSend = undefined;
          const sendError = unconfirmedSend && actionError?.requestId && actionError.requestId === unconfirmedSend.requestId ? null : actionError;

          const submit = () => {
            const nextAttempt = attempt + 1;
            setAttempt(nextAttempt);
            setSends((prev) => [...prev, { text: draft, ...(newContext ? { new_context: true } : {}) }]);
            if (!newContext) {
              const code = nextAttempt === 1 ? 'SESSION_RECOVERY_PENDING' : 'SESSION_RECOVERY_REQUIRES_REVIEW';
              const err = new ApiError(code, code === 'SESSION_RECOVERY_PENDING' ? '仍在确认上次 Agent 运行是否已结束，请稍后继续。' : '上次运行仍有未核实状态，请核对后继续。', null, false);
              setActionError(err);
              if (isRecoveryFallbackError(err.code)) setRecoveryBlockedCode(err.code);
              return;
            }
            setActionError(null);
            setRecoveryBlockedCode(undefined);
            setNewContext(false);
            setDraft('');
          };

          return (
            <div>
              <ErrorNote error={sendError} />
              {!state.needsNewContext && !state.recoveryFallback ? (
                <ContextContinuation selected={newContext} resultUnknown onChange={setNewContext} title="上一轮已中断，原上下文仍保留">
                  发送时会先核对上次运行已结束，再续接原上下文。不会自动重发上一条消息或重做已执行的操作。
                </ContextContinuation>
              ) : null}
              {state.needsNewContext || state.retryableConfiguration || state.recoveryFallback ? (
                <ContextContinuation
                  selected={newContext}
                  resultUnknown={true}
                  retryableConfiguration={state.retryableConfiguration}
                  recoveryFallback={!!state.recoveryFallback}
                  onChange={setNewContext}
                />
              ) : null}
              <textarea aria-label="消息" value={draft} onChange={(e) => setDraft(e.target.value)} />
              <button type="button" disabled={state.needsNewContext && !newContext} onClick={submit}>发送</button>
              <output data-testid="sends">{JSON.stringify(sends)}</output>
            </div>
          );
        }

        createRoot(document.getElementById('root')!).render(<RecoveryHarness />);
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty' },
  });

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/app.js' ? bundled.outputFiles[0].contents : '<div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  await page.goto(url);

  // Initial interrupted copy says sending verifies previous run first, not "直接发送下一条即可恢复".
  await page.getByText(/发送时会先核对上次运行已结束/).waitFor();
  assert.equal(await page.getByText(/直接发送下一条消息即可恢复续聊/).count(), 0);
  // The original context is the default; starting over is offered, never preselected.
  await page.getByText('上一轮已中断，原上下文仍保留').waitFor();
  assert.equal(await page.getByRole('checkbox', { name: '下一条消息使用新上下文' }).isChecked(), false);

  // First send blocked by SESSION_RECOVERY_PENDING (no requestId): shows backend reason, keeps draft, shows unchecked new-context option, retry stays enabled.
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByText(/仍在确认上次 Agent 运行是否已结束/).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '消息' }).inputValue(), '继续处理刚才的问题');
  const checkbox = page.getByRole('checkbox', { name: '下一条消息使用新上下文' });
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await page.getByRole('button', { name: '发送', exact: true }).isEnabled(), true);

  // Unchecked retry sends without new_context and handles SESSION_RECOVERY_REQUIRES_REVIEW while keeping draft.
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByText(/上次运行仍有未核实状态/).waitFor();
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await page.getByRole('textbox', { name: '消息' }).inputValue(), '继续处理刚才的问题');

  // Checking new-context and sending includes new_context: true and clears draft/state.
  await checkbox.check();
  await page.getByRole('button', { name: '发送', exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: '消息' }).inputValue(), '');
  assert.deepEqual(JSON.parse(await page.getByTestId('sends').innerText()), [
    { text: '继续处理刚才的问题' },
    { text: '继续处理刚才的问题' },
    { text: '继续处理刚才的问题', new_context: true },
  ]);
  assert.deepEqual(errors, []);
});

test('browser: ExecutionSessionsView header back button, deleted session detail, and deleted conversation placeholder (single & split)', { timeout: 45000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-exec-nav-'));
  let cleanup = async () => {};
  t.after(async () => {
    await cleanup();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const assetsRoot = path.join(directory, 'assets');
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const project = { ...fixture.config.workspace, name: 'Fixture Project', open: true };
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ExecutionSessionsView, ConversationDetail } from ${JSON.stringify(source + '/view-sessions.tsx')};
        import { closePane, createEmptySplitWorkspaceState, replacePaneConversation } from ${JSON.stringify(source + '/lib-split-workspace.ts')};
        const project = ${JSON.stringify(project)};
        const params = new URLSearchParams(location.search);
        const mode = params.get('mode') ?? 'exec';
        const navLog: unknown[] = [];
        (window as any).__navLog = navLog;
        (window as any).appState = {
          go: (next: unknown) => { navLog.push(next); },
          returnToConversation: async (projectId?: string | null) => { navLog.push({ returned: projectId }); },
          project,
          projectTick: 0,
          systemTick: 0,
          projects: [project],
          route: { project: project.id, view: mode === 'exec' ? 'executions' : 'sessions', item: params.get('item') },
        };
        function DeletedPaneHarness() {
          const initialSplit = params.get('split') === '1';
          const hasPeer = params.get('peer') === '1';
          const [splitState, setSplitState] = useState(() =>
            initialSplit
              ? {
                  ...createEmptySplitWorkspaceState(),
                  panes: [
                    { id: 'pane-del', projectId: project.id, conversationId: 'chat-deleted' },
                    { id: 'pane-ok', projectId: project.id, conversationId: 'chat-alive' },
                  ],
                  focusedPaneId: 'pane-del',
                }
              : {
                  ...createEmptySplitWorkspaceState(),
                  panes: [{ id: 'pane-del', projectId: project.id, conversationId: 'chat-deleted' }],
                  focusedPaneId: 'pane-del',
                },
          );
          const leaveDeleted = (paneId: string) => {
            if (splitState.panes.length > 1) {
              const next = closePane(splitState, paneId);
              setSplitState(next);
              navLog.push({ splitAfter: next.panes.map((p) => p.conversationId), focused: next.focusedPaneId });
              return;
            }
            if (hasPeer) {
              const next = replacePaneConversation(splitState, paneId, project.id, 'chat-alive');
              setSplitState(next);
              navLog.push({ replaced: next.panes.map((p) => p.conversationId) });
              return;
            }
            const empty = createEmptySplitWorkspaceState();
            setSplitState(empty);
            navLog.push({ empty: true });
          };
          return (
            <div>
              <output data-testid="panes">{JSON.stringify(splitState.panes.map((p) => p.conversationId))}</output>
              {splitState.panes.map((pane) => (
                <ConversationDetail
                  key={pane.id + ':' + pane.conversationId}
                  project={project}
                  conversationId={pane.conversationId}
                  managementTick={0}
                  onChanged={() => {}}
                  listToggle={null}
                  paneMode={splitState.panes.length > 1 ? 'split' : 'single'}
                  onLeaveDeleted={() => leaveDeleted(pane.id)}
                />
              ))}
            </div>
          );
        }
        createRoot(document.getElementById('root')!).render(
          mode === 'exec'
            ? <ExecutionSessionsView project={project} focus={params.get('item')} onNew={() => {}} />
            : <DeletedPaneHarness />,
        );
      `,
    },
    plugins: [
      {
        name: 'exec-nav-fixture',
        setup(builder) {
          builder.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'app-context', namespace: 'fixture' }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const useApp=()=>window.appState;export const Beacon=()=>null;',
          }));
        },
      },
    ],
    bundle: true,
    outdir: assetsRoot,
    entryNames: 'app',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  await fs.writeFile(
    path.join(assetsRoot, 'index.html'),
    '<html><head></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
  );

  const host = await Host.open(fixture.config);
  const server = new WorkbenchServer(host, {
    assetsRoot,
    connectionServiceDirectory: path.join(directory, 'service'),
    allowQuotaReads: false,
    allowWsTransport: false,
  });
  cleanup = async () => {
    await server.close();
    await host.close();
  };
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
  });
  cleanup = async () => {
    await browser.close();
    await server.close();
    await host.close();
  };
  await host.listen();
  const launch = await server.listen();
  const invoke = (method: string, params: object) =>
    server.backend.invoke({ api_version: '1', request_id: randomUUID(), method, params });

  await invoke('agent_profiles.create', {
    id: 'profile',
    name: 'Synthetic Agent',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    model: 'synthetic',
    web_search: 'disabled',
  });
  await invoke('conversations.create', {
    id: 'chat-alive',
    project_id: project.id,
    agent_profile_id: 'profile',
    expected_profile_revision: 1,
  });
  await invoke('conversations.create', {
    id: 'chat-deleted',
    project_id: project.id,
    agent_profile_id: 'profile',
    expected_profile_revision: 1,
  });

  // Seed one execution session bound to chat-alive and one bound to chat-deleted.
  const now = new Date().toISOString();
  const insertSession = (sessionId: string, chatId: string) => {
    server.backend.db
      .prepare(
        `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,result_json,created_at,updated_at)
         VALUES(?,?,?,?,?,?,'fixture',?,'succeeded','{}',?,?)`,
      )
      .run(sessionId, project.id, 'local', 'grant-' + sessionId, 'codex', sessionId, JSON.stringify({ prompt: 'hi' }), now, now);
    server.backend.db
      .prepare(
        `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,assistant_text,created_at,updated_at)
         VALUES(?,?,?,'fixture','hi','succeeded','ok',?,?)`,
      )
      .run(sessionId, chatId, sessionId, now, now);
  };
  insertSession('session-alive', 'chat-alive');
  insertSession('session-deleted', 'chat-deleted');
  server.backend.db.prepare('UPDATE conversations SET deleted_at=? WHERE id=?').run(now, 'chat-deleted');

  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // Authenticate once via launch_url.
  await page.goto(launch.launch_url);
  const origin = new URL(launch.launch_url).origin;

  // 1) Execution records page: deleted conversation's session shows "原对话已删除" and no bad link; header "返回对话" is always clickable.
  await page.goto(`${origin}/?mode=exec&item=session-deleted`);
  await page.getByText('原对话已删除', { exact: true }).waitFor();
  assert.equal(await page.locator('a', { hasText: '返回对话' }).count(), 0);
  const headerBack = page.locator('.page-head button', { hasText: '返回对话' });
  assert.equal(await headerBack.isVisible(), true);
  await headerBack.click();
  assert.deepEqual(await page.evaluate(() => (window as any).__navLog), [{ returned: project.id }]);

  // 2) Execution records page: live conversation's session keeps its "返回对话" link.
  await page.goto(`${origin}/?mode=exec&item=session-alive`);
  await page.locator('a', { hasText: '返回对话' }).waitFor();
  assert.equal(await page.getByText('原对话已删除', { exact: true }).count(), 0);

  // 3) Deleted conversation placeholder in split view closes the deleted pane without looping back.
  await page.goto(`${origin}/?mode=deleted&split=1`);
  await page.getByText('会话已删除', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回最近的对话' }).click();
  assert.equal(await page.getByTestId('panes').innerText(), '["chat-alive"]');

  // 4) Deleted conversation placeholder in single-pane empty project clears panes cleanly.
  await page.goto(`${origin}/?mode=deleted&split=0&peer=0`);
  await page.getByText('会话已删除', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回最近的对话' }).click();
  assert.equal(await page.getByTestId('panes').innerText(), '[]');

  assert.deepEqual(errors, []);
});
