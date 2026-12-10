import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

interface Snapshot {
  ticks: Record<string, number>;
  pendingReads: number;
  unreadReads: number;
  swarmTick: number;
}

interface Fixture {
  emit(projectId: string, kind: string): void;
  hasStream(projectId: string): boolean;
  snapshot(): Snapshot;
}

declare global {
  interface Window { splitEventsFixture: Fixture }
}

test('split project events refresh global snapshots and retain their source across a focus change', {
  skip: process.platform !== 'win32',
  timeout: 30000,
}, async (t) => {
  const { outputFiles: [script] } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: String.raw`
        import { createRoot } from 'react-dom/client';
        import { App } from './packages/workbench/src/view-shell.tsx';
        import { setWebSocketTransportCheck } from './packages/workbench/src/lib-event-transport.ts';
        import { workbenchLiveStore } from './packages/workbench/src/lib-store.ts';
        import { writeSplitWorkspaceState, createEmptySplitWorkspaceState, ensurePrimaryPane, openInSplitPane } from './packages/workbench/src/lib-split-workspace.ts';

        // Keep the real SDK SSE parser, but don't make the mock streams compete for HTTP slots.
        setWebSocketTransportCheck(() => true);
        const first = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'a', 'chat-a');
        const both = openInSplitPane(first, 'b', 'chat-b');
        writeSplitWorkspaceState(localStorage, ensurePrimaryPane(both, 'a', 'chat-a'));

        const streams = new Map();
        let pendingReads = 0, unreadReads = 0, sequence = 0, approvalPending = false;
        window.splitEventsFixture = {
          emit(projectId, kind) {
            if (kind === 'approval.requested' && projectId === 'b') approvalPending = true;
            const event = { sequence: ++sequence, kind, payload: { project_id: projectId, tool: 'agent_native_approval' } };
            streams.get(projectId).enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
          },
          hasStream: (projectId) => streams.has(projectId),
          snapshot() {
            const store = workbenchLiveStore.get();
            return { ticks: store.projectTicks, pendingReads, unreadReads, swarmTick: store.swarmTicks.b ?? 0 };
          },
        };
        const now = new Date().toISOString();
        const projects = ['a', 'b'].map(id => ({ id, name: 'Project ' + id, root: '/fixture/' + id, node_id: 'local', open: true, created_at: now }));
        const chats = projects.map(project => ({
          id: 'chat-' + project.id, project_id: project.id, checkout_id: 'primary', title: 'Chat ' + project.id,
          agent_profile_id: 'fixture-agent', status: 'idle', revision: 1, created_at: now, updated_at: now,
          turn_count: 0, runtime_options: {}, settings: { authorization: {} },
        }));
        window.fetch = async (input, init) => {
          const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
          if (url.pathname.endsWith('/events') || url.pathname.endsWith('/system-events')) {
            const id = url.searchParams.get('project_id') ?? 'system';
            const body = new ReadableStream({ start(controller) {
              streams.set(id, controller);
              init.signal.addEventListener('abort', () => {
                if (streams.get(id) === controller) streams.delete(id);
                controller.close();
              }, { once: true });
            } });
            return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
          }
          if (!init?.body) return Response.json({});
          const req = JSON.parse(init.body);
          let data;
          switch (req.method) {
            case 'projects.list': data = projects; break;
            case 'system.preferences.get': data = { locale: 'en', notify_mode: 'background' }; break;
            case 'pending.summary':
              pendingReads++;
              data = { projects: [{ project_id: 'b', open: true, approvals: Number(approvalPending), questions: 0, reconciliation: 0, error: null }] };
              break;
            case 'conversations.unread_counts':
              unreadReads++;
              data = approvalPending ? [{ project_id: 'b', unread: 0, attention: 1 }] : [];
              break;
            case 'conversations.get': data = chats.find(chat => chat.id === req.params.conversation_id); break;
            case 'conversations.list': data = chats.filter(chat => chat.project_id === req.params.project_id); break;
            case 'conversations.calls.list': data = { seats: [], calls: [] }; break;
            case 'conversations.changes_summary': data = { files: [], additions: 0, deletions: 0 }; break;
            case 'conversations.side_questions.list': data = { items: [] }; break;
            case 'conversations.messages':
            case 'conversations.interjections': data = []; break;
            case 'task_browsers.list': data = { tabs: [], services: [] }; break;
            case 'character_animations.catalogue': data = { packs: [], pack_versions: [], media: [], bindings: [] }; break;
            default: data = req.method.endsWith('.list') ? [] : {};
          }
          return Response.json({ api_version: '1', ok: true, request_id: req.request_id, data });
        };
        createRoot(document.getElementById('root'), {
          onCaughtError(error) { console.error(error.stack); },
        }).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty' },
  });
  const server = createServer((req, res) => {
    const js = req.url === '/app.js';
    res.setHeader('Content-Type', js ? 'text/javascript' : 'text/html');
    res.end(js ? script.contents : '<!doctype html><html lang="en" data-locale="en"><div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '/#/p/a/sessions/chat-a');
  await page.waitForFunction(() => {
    const fixture = window.splitEventsFixture;
    return fixture?.hasStream('a') && fixture.hasStream('b') && fixture.snapshot().unreadReads > 0 && fixture.snapshot().pendingReads > 0;
  }).catch(error => { throw new Error(errors.join('\n') || String(error), { cause: error }); });
  const snapshot = () => page.evaluate(() => window.splitEventsFixture.snapshot());

  const beforeApproval = await snapshot();
  await page.evaluate(() => {
    window.splitEventsFixture.emit('b', 'approval.requested');
    window.splitEventsFixture.emit('b', 'approval.requested');
  });
  await page.waitForFunction(() => document.title === '(1) Crossnode');
  assert.match(page.url(), /#\/p\/a\/sessions\/chat-a$/);
  const afterApproval = await snapshot();
  assert.equal(afterApproval.pendingReads, beforeApproval.pendingReads + 1);
  assert.equal(afterApproval.unreadReads, beforeApproval.unreadReads + 1);
  assert.equal(afterApproval.ticks.b, (beforeApproval.ticks.b ?? 0) + 1);
  // Lifecycle events refresh the snapshots; board-only events update only the Swarm store.
  await page.clock.install();
  await page.evaluate(() => window.splitEventsFixture.emit('b', 'swarm.member.state_changed'));
  await page.waitForFunction(({ pendingReads, unreadReads }) => {
    const current = window.splitEventsFixture.snapshot();
    return current.pendingReads > pendingReads && current.unreadReads > unreadReads;
  }, afterApproval);
  const afterLifecycle = await snapshot();
  assert.equal(afterLifecycle.ticks.b, afterApproval.ticks.b + 1);
  assert.equal(afterLifecycle.pendingReads, afterApproval.pendingReads + 1);
  assert.equal(afterLifecycle.unreadReads, afterApproval.unreadReads + 1);
  assert.equal(afterLifecycle.swarmTick, afterApproval.swarmTick + 1);

  await page.evaluate(() => window.splitEventsFixture.emit('b', 'swarm.board.posted'));
  await page.waitForFunction(tick => window.splitEventsFixture.snapshot().swarmTick > tick, afterLifecycle.swarmTick);
  await page.clock.runFor(350);
  assert.deepEqual(await snapshot(), { ...afterLifecycle, swarmTick: afterLifecycle.swarmTick + 1 });

  // Freeze the app clock, deliver an A event, process the hash change, then let the batch flush.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.evaluate(() => window.splitEventsFixture.emit('a', 'approval.requested'));
  await page.clock.runFor(275); // includes the event cursor checkpoint, but not the 300ms refresh
  const baseline = await snapshot();
  const sourceTick = baseline.ticks.a ?? 0;
  const focusTick = baseline.ticks.b;
  assert.equal((await snapshot()).ticks.a ?? 0, sourceTick);
  await page.evaluate(() => { location.hash = '#/p/b/sessions/chat-b'; });
  await page.locator('.split-pane-cell[data-pane-index="2"][data-focused="1"]').waitFor();
  await page.clock.runFor(100);
  const afterFocus = await snapshot();
  assert.equal(afterFocus.ticks.a, sourceTick + 1);
  assert.equal(afterFocus.ticks.b, focusTick);
  assert.deepEqual(errors, []);
});
