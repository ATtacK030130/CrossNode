import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('execution plan renders immediately from initialPlan/planCache on remount, commits progressively across slow pages, and finishes resume catch-up despite SSE open', { timeout: 45000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useCallback, useEffect, useRef, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TurnTimeline } from ${JSON.stringify(source + '/ui-turn-timeline.tsx')};
        import { PlanCard } from ${JSON.stringify(source + '/ui-plan.tsx')};
        import { ChatMessage } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import { clearPlanCache, getCachedPlan, samePlan } from ${JSON.stringify(source + '/lib-plan.ts')};
        import { registerSharedSessionStream, setSharedSessionStreamStatus } from ${JSON.stringify(source + '/lib-live-stream.ts')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-plan.css')};

        clearPlanCache();
        window.page2DelayMs = 0;
        window.page2Released = false;
        window.catchUpAborted = 0;
        window.eventsBySession = {};
        window.excludeKindsSeen = [];

        window.fetch = async (_url, init = {}) => {
          const req = JSON.parse(init.body);
          if (req.method === 'sessions.events') {
            window.excludeKindsSeen.push({ sessionId: req.params.session_id, exclude: req.params.exclude_kinds ?? null, after: req.params.after ?? 0 });
            const all = window.eventsBySession[req.params.session_id] ?? [];
            const after = req.params.after ?? 0;
            const limit = req.params.limit ?? 200;
            const batch = all.filter(e => e.sequence > after).slice(0, limit);
            if (after > 0 && window.page2DelayMs > 0) {
              await new Promise((resolve, reject) => {
                const timer = setTimeout(() => { window.page2Released = true; resolve(); }, window.page2DelayMs);
                init.signal?.addEventListener('abort', () => {
                  clearTimeout(timer);
                  window.catchUpAborted += 1;
                  reject(new DOMException('Aborted', 'AbortError'));
                }, { once: true });
              });
            }
            return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data: batch }),
              { headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data: {} }),
            { headers: { 'Content-Type': 'application/json' } });
        };

        // Scenario harness mirroring ConversationDetail's messageScope + dockedPlan + PlanCard dock.
        function ConversationPane({ scope, sessionId, initialPlan }) {
          const [dockedPlan, setDockedPlan] = useState(null);
          const prevScope = useRef(scope);
          const handlePlanChange = useCallback((sid, plan) => {
            setDockedPlan((previous) => {
              if (!plan) {
                if (previous?.sessionId === sid && previous.plan === null) return previous;
                return previous?.sessionId === sid || previous === null ? { sessionId: sid, plan: null } : previous;
              }
              if (previous && previous.sessionId === sid && samePlan(previous.plan, plan)) return previous;
              return { sessionId: sid, plan };
            });
          }, []);
          useEffect(() => {
            if (prevScope.current === scope) return;
            prevScope.current = scope;
            setDockedPlan((previous) => (previous?.sessionId === sessionId ? previous : null));
          }, [scope, sessionId]);

          const cached = getCachedPlan(sessionId);
          const resolvedPlan =
            dockedPlan?.sessionId === sessionId
              ? dockedPlan.plan
              : (initialPlan ?? cached ?? null);

          const output = { version: 1, messages: [], final_message_id: null, status: 'streaming', truncated: false };
          const parts = [{ kind: 'reply', text: '', output }];
          return (
            <div>
              <TurnTimeline
                element={<ChatMessage role="assistant" text="" assistantOutput={output} streaming pending={false} agentName="Claude" hideHeader />}
                parts={parts}
                projectId="p1"
                execution={{
                  provider: 'claude',
                  sessionId,
                  live: true,
                  dockPlan: true,
                  initialPlan,
                  onPlanChange: handlePlanChange,
                }}
                renderInput={() => null}
                onQuestionChanged={() => {}}
              />
              {resolvedPlan ? (
                <div className="chat-plan-dock">
                  <PlanCard key={sessionId} plan={resolvedPlan} live docked />
                </div>
              ) : null}
            </div>
          );
        }

        function Root() {
          const [view, setView] = useState({ mountKey: 0, scope: 'conv-a:root:0', sessionId: 'sess-initial', initialPlan: null, hidden: false });
          window.setView = (next) => setView((prev) => ({ ...prev, ...next }));
          if (view.hidden) return <div id="other-conv">Other conversation</div>;
          return <ConversationPane key={view.mountKey} scope={view.scope} sessionId={view.sessionId} initialPlan={view.initialPlan} />;
        }

        createRoot(document.getElementById('app')).render(<Root />);
        window.registerSharedStream = (sessionId) => {
          const unregister = registerSharedSessionStream(sessionId);
          return {
            setStatus: (status) => setSharedSessionStreamStatus(sessionId, status),
            unregister,
          };
        };
      `,
    },
    bundle: true,
    write: false,
    format: 'esm',
    outdir: 'out',
    jsx: 'automatic',
    loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.webp': 'dataurl', '.mp4': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  });

  const js = bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(f => f.path.endsWith('.css'))?.text ?? '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="app"></div><script type="module" src="/app.js"></script></body></html>`;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'application/javascript' : 'text/html');
    res.end(req.url === '/app.js' ? js : html);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };

  const context = await browser.newContext({ viewport: { width: 960, height: 700 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));

  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => typeof (window as any).setView === 'function');

  // 1. Progressive multi-page load: page 1 has TodoWrite (200 events total on page 1), page 2 is delayed by 1500ms.
  //    The docked plan must appear BEFORE page 2 finishes!
  await page.evaluate(() => {
    const page1 = [
      {
        sequence: 1,
        kind: 'native.event',
        payload: {
          native: {
            type: 'assistant',
            message: {
              id: 'm1',
              content: [{
                type: 'tool_use',
                id: 'todo-1',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Progressive step A', activeForm: 'Working on A', status: 'in_progress' },
                    { content: 'Progressive step B', status: 'pending' },
                  ],
                },
              }],
            },
          },
        },
      },
    ];
    for (let seq = 2; seq <= 200; seq++) {
      page1.push({ sequence: seq, kind: 'tool.call', payload: { tool: 'Read', seq } } as any);
    }
    const page2 = [
      {
        sequence: 201,
        kind: 'native.event',
        payload: {
          native: {
            type: 'assistant',
            message: {
              id: 'm2',
              content: [{
                type: 'tool_use',
                id: 'todo-2',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Progressive step A', status: 'completed' },
                    { content: 'Progressive step B', activeForm: 'Working on B', status: 'in_progress' },
                  ],
                },
              }],
            },
          },
        },
      },
    ];
    (window as any).eventsBySession['sess-prog'] = [...page1, ...page2];
    (window as any).page2DelayMs = 1500;
    (window as any).page2Released = false;
    (window as any).setView({ mountKey: 1, scope: 'conv-prog:root:0', sessionId: 'sess-prog', initialPlan: null, hidden: false });
  });

  await page.locator('.chat-plan-dock .turn-plan').waitFor({ timeout: 1200 }).catch(async (err) => {
    const debug = await page.evaluate(() => ({
      html: document.getElementById('app')?.innerHTML?.slice(0, 500),
      excludeKindsSeen: (window as any).excludeKindsSeen,
      page2Released: (window as any).page2Released,
    }));
    throw new Error(`${err.message}\npageErrors=${JSON.stringify(errors)}\ndebug=${JSON.stringify(debug)}`);
  });
  const beforePage2 = await page.evaluate(() => ({
    page2Released: (window as any).page2Released,
    text: document.querySelector('.chat-plan-dock .turn-plan')?.textContent ?? '',
  }));
  assert.equal(beforePage2.page2Released, false, 'docked plan rendered immediately after page 1 without waiting for slow page 2');
  assert.match(beforePage2.text, /Working on A/);

  // Wait for page 2 to land and update the plan to step B.
  await page.waitForFunction(() => document.querySelector('.chat-plan-dock .turn-plan')?.textContent?.includes('Working on B'));

  // Verify live Claude excluded message.delta and session.activity while keeping stream.event.
  const excludeUsed = await page.evaluate(() => (window as any).excludeKindsSeen.find((e: any) => e.sessionId === 'sess-prog')?.exclude);
  assert.deepEqual(excludeUsed, ['message.delta', 'session.activity']);

  // 2. Switch away to another conversation, add a newer TodoWrite while away, then switch back (remount + SSE open during resume catch-up).
  await page.evaluate(() => {
    (window as any).setView({ hidden: true });
  });
  await page.locator('#other-conv').waitFor();

  await page.evaluate(() => {
    (window as any).eventsBySession['sess-prog'].push({
      sequence: 202,
      kind: 'native.event',
      payload: {
        native: {
          type: 'assistant',
          message: {
            id: 'm3',
            content: [{
              type: 'tool_use',
              id: 'todo-3',
              name: 'TodoWrite',
              input: {
                todos: [
                  { content: 'Progressive step A', status: 'completed' },
                  { content: 'Progressive step B', status: 'completed' },
                  { content: 'Fresh step C after switch-back', activeForm: 'Finishing C', status: 'in_progress' },
                ],
              },
            }],
          },
        },
      },
    });
    (window as any).page2DelayMs = 200;
    (window as any).catchUpAborted = 0;
    const stream = (window as any).registerSharedStream('sess-prog');
    (window as any)._sharedHandle = stream;
    (window as any).setView({ mountKey: 2, scope: 'conv-prog:root:0', sessionId: 'sess-prog', initialPlan: null, hidden: false });
    // Simulate SSE opening 40ms later while resume catch-up (200ms) is in flight.
    setTimeout(() => stream.setStatus('live'), 40);
  });

  // Must remain visible immediately on remount (not wiped by parent useEffect race).
  await page.locator('.chat-plan-dock .turn-plan').waitFor({ timeout: 500 });
  const immediateText = await page.locator('.chat-plan-dock .turn-plan').innerText();
  assert.match(immediateText, /Working on B|Finishing C/);

  // Resume catch-up must NOT be aborted by SSE onOpen and must deliver step C.
  await page.waitForFunction(() => document.querySelector('.chat-plan-dock .turn-plan')?.textContent?.includes('Finishing C'));
  const abortedCount = await page.evaluate(() => {
    (window as any)._sharedHandle?.unregister();
    return (window as any).catchUpAborted;
  });
  assert.equal(abortedCount, 0, 'SSE transition to live must not abort in-flight resume catch-up');

  // 3. Cold session with backend-materialized initialPlan renders immediately even when sessions.events is slow/empty.
  await page.evaluate(() => {
    (window as any).eventsBySession['sess-cold'] = [];
    (window as any).page2DelayMs = 0;
    (window as any).setView({
      mountKey: 3,
      scope: 'conv-cold:root:0',
      sessionId: 'sess-cold',
      hidden: false,
      initialPlan: {
        id: 'plan:9999',
        sequence: 9999,
        items: [
          { key: 'Materialized task', text: 'Materialized task', activeText: 'Running materialized task', status: 'in_progress' },
        ],
      },
    });
  });
  await page.locator('.chat-plan-dock .turn-plan').waitFor({ timeout: 200 });
  assert.match(await page.locator('.chat-plan-dock .turn-plan').innerText(), /Running materialized task/);

  assert.deepEqual(errors, []);
});
