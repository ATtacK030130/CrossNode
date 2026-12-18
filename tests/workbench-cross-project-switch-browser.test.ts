import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

interface FixtureSnapshot {
  openCalls: string[];
  projectsOpen: Record<string, boolean>;
}

declare global {
  interface Window {
    crossProjectFixture: {
      snapshot(): FixtureSnapshot;
    };
  }
}

test('clicking a conversation in an unopened project opens it once and navigates on the first click', {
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

        setWebSocketTransportCheck(() => true);
        localStorage.setItem('crossnode.sidebar.folders', JSON.stringify({ work: true, test: true, third: true }));

        const now = new Date().toISOString();
        const projects = [
          { id: 'work', name: 'work', root: '/fixture/work', node_id: 'local', open: true, created_at: now },
          { id: 'test', name: '测试项目', root: '/fixture/test', node_id: 'local', open: false, created_at: now },
          { id: 'third', name: 'Third', root: '/fixture/third', node_id: 'local', open: false, created_at: now },
        ];
        const chats = [
          {
            id: 'chat-work', project_id: 'work', checkout_id: 'primary', title: 'Work Chat',
            agent_profile_id: 'fixture-agent', status: 'idle', revision: 1, created_at: now, updated_at: now,
            turn_count: 1, runtime_options: {}, settings: { authorization: {} },
          },
          {
            id: 'chat-test', project_id: 'test', checkout_id: 'primary', title: 'Test Chat',
            agent_profile_id: 'fixture-agent', status: 'idle', revision: 1, created_at: now, updated_at: now,
            turn_count: 1, runtime_options: {}, settings: { authorization: {} },
          },
          {
            id: 'chat-third', project_id: 'third', checkout_id: 'primary', title: 'Third Chat',
            agent_profile_id: 'fixture-agent', status: 'idle', revision: 1, created_at: now, updated_at: now,
            turn_count: 1, runtime_options: {}, settings: { authorization: {} },
          },
        ];
        const openCalls = [];
        window.crossProjectFixture = {
          snapshot() {
            return {
              openCalls: [...openCalls],
              projectsOpen: Object.fromEntries(projects.map((item) => [item.id, item.open])),
            };
          },
        };

        window.fetch = async (input, init) => {
          const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
          if (url.pathname.endsWith('/events') || url.pathname.endsWith('/system-events')) {
            const body = new ReadableStream({
              start(controller) {
                init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
              },
            });
            return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
          }
          if (!init?.body) return Response.json({});
          const req = JSON.parse(init.body);
          let data;
          switch (req.method) {
            case 'projects.list':
              data = projects.map((item) => ({ ...item }));
              break;
            case 'projects.open': {
              const targetId = req.params.project_id;
              openCalls.push(targetId);
              await new Promise((resolve) => setTimeout(resolve, 25));
              const target = projects.find((item) => item.id === targetId);
              if (target) target.open = true;
              data = target ? { ...target } : {};
              break;
            }
            case 'system.preferences.get':
              data = { locale: 'en', notify_mode: 'background' };
              break;
            case 'pending.summary':
              data = {
                projects: projects.map((item) => ({
                  project_id: item.id, open: item.open, approvals: 0, questions: 0, reconciliation: 0, error: null,
                })),
              };
              break;
            case 'conversations.unread_counts':
              data = [];
              break;
            case 'conversations.get':
              data = chats.find((chat) => chat.id === req.params.conversation_id);
              break;
            case 'conversations.list':
              data = chats.filter((chat) => chat.project_id === req.params.project_id);
              break;
            case 'conversations.calls.list':
              data = { seats: [], calls: [] };
              break;
            case 'conversations.changes_summary':
              data = { files: [], additions: 0, deletions: 0 };
              break;
            case 'conversations.side_questions.list':
              data = { items: [] };
              break;
            case 'conversations.messages':
            case 'conversations.interjections':
              data = [];
              break;
            case 'task_browsers.list':
              data = { tabs: [], services: [] };
              break;
            case 'background_tasks.list':
              data = { tasks: [] };
              break;
            case 'character_animations.catalogue':
              data = { packs: [], pack_versions: [], media: [], bindings: [] };
              break;
            default:
              data = req.method.endsWith('.list') ? [] : {};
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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port + '/#/p/work/sessions/chat-work');

  // Wait until sidebar renders both Work Chat and the closed project's Test Chat.
  const testChatLink = page.locator('a.li', { hasText: 'Test Chat' });
  await testChatLink.waitFor().catch(async (error) => {
    const text = await page.evaluate(() => document.body.innerText);
    const html = await page.evaluate(() => document.body.innerHTML.slice(0, 1500));
    throw new Error(`waitFor Test Chat failed. errors=${JSON.stringify(errors)} text=${JSON.stringify(text)} html=${html}`, { cause: error });
  });
  assert.match(page.url(), /#\/p\/work\/sessions\/chat-work$/);

  // First click on a conversation in an unopened project must navigate immediately after opening once.
  await testChatLink.click();
  await page.waitForFunction(() => location.hash === '#/p/test/sessions/chat-test', undefined, { timeout: 3000 });
  // Ensure the navigation sticks and does not snap back after projects.reload() settles.
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => location.hash), '#/p/test/sessions/chat-test');

  const afterFirstSwitch = await page.evaluate(() => window.crossProjectFixture.snapshot());
  assert.deepEqual(afterFirstSwitch.openCalls, ['test'], 'projects.open should only be called once for test');
  assert.equal(afterFirstSwitch.projectsOpen.test, true);

  // Also verify opening a second unopened project via split-pane button works on the first try.
  const thirdChatLink = page.locator('a.li', { hasText: 'Third Chat' });
  await thirdChatLink.waitFor();
  await thirdChatLink.click();
  await page.waitForFunction(() => location.hash === '#/p/third/sessions/chat-third', undefined, { timeout: 3000 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => location.hash), '#/p/third/sessions/chat-third');

  const afterSecondSwitch = await page.evaluate(() => window.crossProjectFixture.snapshot());
  assert.deepEqual(afterSecondSwitch.openCalls, ['test', 'third']);
  assert.deepEqual(errors, []);
});
