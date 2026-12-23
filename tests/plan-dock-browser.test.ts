import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('live execution plan docks above composer while thinking joins its operations, then folds before final answer on finish', { timeout: 45000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TurnTimeline } from ${JSON.stringify(source + '/ui-turn-timeline.tsx')};
        import { PlanCard } from ${JSON.stringify(source + '/ui-plan.tsx')};
        import { ChatMessage } from ${JSON.stringify(source + '/ui-conversation.tsx')};
        import { samePlan } from ${JSON.stringify(source + '/lib-plan.ts')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};
        import ${JSON.stringify(source + '/styles-conversation-motion.css')};
        import ${JSON.stringify(source + '/styles-plan.css')};

        const longThinking = 'First I will inspect the composer and plan dock geometry carefully. '.repeat(8);
        const baseEvents = [
          { sequence: 1, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm1', content: [
            { type: 'thinking', thinking: longThinking },
            { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'packages/workbench/src/ui-plan.tsx' } },
          ] } } } },
          { sequence: 2, kind: 'native.event', payload: { native: { type: 'user', message: { content: [
            { type: 'tool_result', tool_use_id: 'read-1', content: 'ok' },
          ] } } } },
          { sequence: 3, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm2', content: [
            { type: 'tool_use', id: 'todo-1', name: 'TodoWrite', input: { todos: [
              { content: 'Inspect timeline and thinking', activeForm: 'Inspecting timeline and thinking', status: 'in_progress' },
              { content: 'Dock plan above composer', activeForm: 'Docking plan above composer', status: 'pending' },
              { content: 'Verify scroll and finish transition', activeForm: 'Verifying scroll and finish transition', status: 'pending' },
            ] } },
          ] } } } },
          { sequence: 4, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm3', content: [
            { type: 'tool_use', id: 'read-2', name: 'Read', input: { file_path: 'packages/workbench/src/styles-plan.css' } },
          ] } } } },
          { sequence: 5, kind: 'native.event', payload: { native: { type: 'user', message: { content: [
            { type: 'tool_result', tool_use_id: 'read-2', content: 'ok' },
          ] } } } },
        ];
        window.sessionEvents = [...baseEvents];
        window.fetch = async (_url, init = {}) => {
          const req = JSON.parse(init.body);
          if (req.method === 'sessions.events') {
            const after = req.params.after ?? 0;
            const batch = window.sessionEvents.filter(e => e.sequence > after);
            return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data: batch }),
              { headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({ ok: true, api_version: '1', request_id: req.request_id, data: {} }),
            { headers: { 'Content-Type': 'application/json' } });
        };

        function Harness() {
          const [sessionId, setSessionId] = useState('sess-1');
          const [live, setLive] = useState(true);
          const [interrupted, setInterrupted] = useState(false);
          const [phase, setPhase] = useState('running');
          const [dockedPlan, setDockedPlan] = useState(null);
          const paneRef = useRef(null);
          const footRef = useRef(null);
          const onPlanChange = useCallback((sid, next) => {
            setDockedPlan(prev => {
              if (!next) return prev?.sid === sid ? null : prev;
              if (prev && prev.sid === sid && samePlan(prev.plan, next)) return prev;
              return { sid, plan: next };
            });
          }, []);
          window.interruptTurn = () => {
            setInterrupted(true);
            setPhase('interrupted');
            setLive(false);
          };
          window.finishTurn = () => {
            window.sessionEvents = [
              ...baseEvents,
              { sequence: 6, kind: 'native.event', payload: { native: { type: 'assistant', message: { id: 'm4', content: [
                { type: 'tool_use', id: 'todo-2', name: 'TodoWrite', input: { todos: [
                  { content: 'Inspect timeline and thinking', activeForm: 'Inspecting timeline and thinking', status: 'completed' },
                  { content: 'Dock plan above composer', activeForm: 'Docking plan above composer', status: 'completed' },
                  { content: 'Verify scroll and finish transition', activeForm: 'Verifying scroll and finish transition', status: 'completed' },
                ] } },
              ] } } } },
            ];
            setSessionId('sess-2');
            setInterrupted(false);
            setPhase('done');
            setLive(false);
          };
          useLayoutEffect(() => {
            const foot = footRef.current, pane = paneRef.current;
            if (!foot || !pane) return;
            const sync = () => pane.style.setProperty('--chat-foot-h', foot.offsetHeight + 'px');
            sync();
            const obs = new ResizeObserver(sync);
            obs.observe(foot);
            return () => obs.disconnect();
          }, []);

          const messages = phase === 'done'
            ? [
                { id: 'p1', text: 'Checking files first.\\n\\n' + 'Spacer line.\\n\\n'.repeat(18), channel: 'progress', status: 'complete', basis: 'protocol', event_sequence: 5 },
                { id: 'final', text: 'Final answer delivered cleanly.', channel: 'answer', status: 'complete', basis: 'protocol', event_sequence: 7 },
              ]
            : [
                { id: 'p1', text: 'Checking files first.\\n\\n' + 'Spacer line.\\n\\n'.repeat(18), channel: 'progress', status: 'complete', basis: 'protocol', event_sequence: 5 },
              ];
          const output = { version: 1, messages, final_message_id: phase === 'done' ? 'final' : null, status: phase === 'done' ? 'completed' : 'streaming', truncated: false };
          const parts = [{ kind: 'reply', text: '', output }];
          const element = <ChatMessage role="assistant" text="" assistantOutput={output} streaming={live} pending={live} agentName="Claude" hideHeader />;
          return (
            <div className="chat-page" style={{ height: '100vh' }}>
              <section ref={paneRef} className="chat-pane" style={{ height: '100%', display: 'grid' }}>
                <div className="chat-log" style={{ overflowY: 'auto' }}>
                  <div className="chat-column stack">
                    <TurnTimeline
                      key={sessionId}
                      element={element}
                      parts={parts}
                      projectId="proj"
                      execution={{ provider: 'claude', sessionId, live, interrupted, dockPlan: live, onPlanChange }}
                      renderInput={() => null}
                      onQuestionChanged={() => {}}
                    />
                  </div>
                </div>
                <button type="button" className="chat-jump" data-running={live ? '1' : '0'}>↓</button>
                <div ref={footRef} className="chat-foot">
                  <div className="chat-column stack">
                    {live && dockedPlan?.sid === sessionId ? (
                      <div className="chat-plan-dock">
                        <PlanCard key={sessionId} plan={dockedPlan.plan} live docked />
                      </div>
                    ) : null}
                    <div id="composer-box" style={{ height: 52, border: '1px solid var(--line)', borderRadius: 12, background: 'var(--paper)' }}>Composer</div>
                  </div>
                </div>
              </section>
            </div>
          );
        }
        createRoot(document.getElementById('root')).render(<Harness />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.svg': 'empty', '.mp4': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js); }
    else if (req.url === '/app.css') { res.writeHead(200, { 'Content-Type': 'text/css' }).end(css); }
    else { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN"><head><link rel="stylesheet" href="/app.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. Live turn: plan is docked above composer, NOT duplicated inside timeline, and contiguous Read steps merge into 1 group.
  await page.locator('.chat-plan-dock .turn-plan[data-docked="1"]').waitFor();
  assert.equal(await page.locator('.turn-timeline .turn-plan').count(), 0, 'live plan is not duplicated inside timeline');
  assert.equal(await page.locator('.turn-timeline .turn-steps:not([data-live])').count(), 1, 'contiguous steps around TodoWrite stay merged in one group');
  assert.equal(await page.locator('.turn-timeline .turn-steps[data-live="1"]').count(), 1, 'the live row follows the text');
  assert.equal(await page.locator('.turn-timeline .timeline-thinking').count(), 0, 'the thought joins its operations in one work block');

  // 2. Geometry: docked plan sits above composer and below jump button; opening the work block
  // (its thought and operations) does not move/break docked plan.
  await page.locator('.turn-timeline .turn-steps:not([data-live]) .steps-head').click();
  await page.locator('.turn-timeline .step[data-kind="thinking"]').waitFor();
  await page.locator('.chat-log').evaluate(log => { log.scrollTop = 0; });
  await page.waitForTimeout(50);
  const liveGeom = await page.evaluate(() => {
    const dock = document.querySelector('.chat-plan-dock .turn-plan')!.getBoundingClientRect();
    const composer = document.getElementById('composer-box')!.getBoundingClientRect();
    const jump = document.querySelector('.chat-jump')!.getBoundingClientRect();
    return { dockTop: dock.top, dockBottom: dock.bottom, composerTop: composer.top, jumpBottom: jump.bottom, viewportH: window.innerHeight };
  });
  assert.ok(liveGeom.dockBottom <= liveGeom.composerTop + 1, 'docked plan sits directly above composer');
  assert.ok(liveGeom.dockBottom < liveGeom.viewportH && liveGeom.dockTop > 0, 'docked plan remains visible while scrolled up reading thinking');
  assert.ok(liveGeom.jumpBottom <= liveGeom.dockTop + 1, 'jump button stays cleanly above docked plan without overlapping');

  // 3. Collapsing docked plan shows active task text and live mark in header.
  await page.locator('.chat-plan-dock .turn-plan-head').click();
  assert.equal(await page.locator('.chat-plan-dock .turn-plan').getAttribute('data-open'), '0');
  assert.match(await page.locator('.chat-plan-dock .turn-plan-title').innerText(), /Inspecting timeline and thinking/);
  assert.equal(await page.locator('.chat-plan-dock .turn-plan-head-mark[data-status="in_progress"]').count(), 1);

  // 4. Stopping mid-turn (e.g. quota exhausted) converts the in-progress item to interrupted instead of a stuck spinner.
  await page.evaluate(() => (window as any).interruptTurn());
  await page.waitForFunction(() => document.querySelectorAll('.chat-plan-dock').length === 0);
  const stoppedPlan = page.locator('.turn-timeline .turn-plan');
  await stoppedPlan.waitFor();
  assert.equal(await stoppedPlan.getAttribute('data-state'), 'interrupted');
  assert.equal(await stoppedPlan.getAttribute('data-open'), '1', 'interrupted plan stays open so remaining work is visible');
  assert.equal(await stoppedPlan.locator('.turn-plan-item[data-status="in_progress"]').count(), 0, 'no frozen in_progress spinner remains after stop');
  assert.equal(await stoppedPlan.locator('.turn-plan-item[data-status="interrupted"]').count(), 1, 'stopped step renders with interrupted mark');
  assert.match(await stoppedPlan.locator('.turn-plan-state').innerText(), /已中断/);
  assert.match(await stoppedPlan.locator('.turn-plan-item[data-status="interrupted"] .turn-plan-item-tag').innerText(), /已中断/);
  await stoppedPlan.locator('.turn-plan-head').click();
  assert.equal(await stoppedPlan.locator('.turn-plan-head-mark[data-status="interrupted"]').count(), 1, 'collapsed header shows paused mark instead of spinner');

  // 5. Finishing the turn removes the composer dock and places the auto-folded plan right before the final answer.
  await page.evaluate(() => (window as any).finishTurn());
  await page.waitForFunction(() => document.querySelector('.turn-timeline .turn-plan')?.getAttribute('data-state') === 'done');
  assert.equal(await stoppedPlan.getAttribute('data-open'), '0', 'completed plan auto-folds');
  const order = await page.evaluate(() => {
    const children = [...document.querySelector('.turn-timeline')!.children];
    const planIdx = children.findIndex(el => el.classList.contains('turn-plan'));
    const finalIdx = children.findIndex(el => el.textContent?.includes('Final answer delivered cleanly.'));
    return { planIdx, finalIdx };
  });
  assert.ok(order.planIdx >= 0 && order.finalIdx === order.planIdx + 1, `completed plan sits right before final answer (${JSON.stringify(order)})`);
  assert.deepEqual(errors, []);
});
