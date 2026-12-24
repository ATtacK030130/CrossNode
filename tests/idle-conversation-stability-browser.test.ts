import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('idle finished turns and unchanged live resources do not poll-drip or churn renders', { timeout: 30000 }, async (t) => {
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
        import { TurnSteps } from ${JSON.stringify(source + '/ui-steps.tsx')};
        import { useLiveResource } from ${JSON.stringify(source + '/lib-live-resource.ts')};

        window.stepPolls = new Map();
        window.requests = [];
        window.liveRenders = 0;
        window.liveDataRefs = [];
        let nextPoll = 100000;
        const origSetInterval = window.setInterval.bind(window);
        const origClearInterval = window.clearInterval.bind(window);
        window.setInterval = (cb, delay, ...args) => {
          if (delay !== 5000) return origSetInterval(cb, delay, ...args);
          const id = ++nextPoll;
          window.stepPolls.set(id, cb);
          return id;
        };
        window.clearInterval = (id) => {
          if (!window.stepPolls.delete(id)) origClearInterval(id);
        };
        window.IntersectionObserver = class {
          constructor(cb) { this.cb = cb; }
          observe() { this.cb([{ isIntersecting: true }]); }
          disconnect() {}
        };

        // Build a synthetic failed turn with 6,000 stream.event rows + 10 real step events.
        const allEvents = [];
        let seq = 0;
        for (let i = 0; i < 6000; i++) {
          seq += 1;
          allEvents.push({ sequence: seq, kind: 'stream.event', payload: { native: { type: 'stream_event' } } });
          if (i % 600 === 0) {
            seq += 1;
            allEvents.push({
              sequence: seq,
              kind: 'session.event',
              payload: {
                native: {
                  type: 'assistant',
                  message: { content: [{ type: 'tool_use', id: 'call-' + i, name: 'files_read', input: { paths: ['file-' + i + '.ts'] } }] },
                },
              },
            });
          }
        }

        window.rejectExcludeKinds = false;
        window.fetch = async (_url, init = {}) => {
          const req = JSON.parse(init.body);
          window.requests.push({ method: req.method, params: req.params });
          if (req.method === 'sessions.events') {
            const { after = 0, limit = 200, exclude_kinds } = req.params;
            if (window.rejectExcludeKinds && exclude_kinds) {
              return new Response(
                JSON.stringify({ api_version: '1', ok: false, request_id: req.request_id, error: { code: 'INVALID_PARAMS', message: 'Unrecognized key: exclude_kinds' } }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
              );
            }
            const excluded = new Set(exclude_kinds ?? []);
            const page = allEvents.filter((e) => e.sequence > after && !excluded.has(e.kind)).slice(0, limit);
            return new Response(
              JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: page }),
              { headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data: [] }),
            { headers: { 'Content-Type': 'application/json' } },
          );
        };

        function LiveProbe() {
          window.liveRenders += 1;
          const res = useLiveResource('probe:idle', async () => [{ id: 'q1', status: 'resolved' }]);
          window.reloadProbe = res.reload;
          if (res.data) window.liveDataRefs.push(res.data);
          return <div id="probe">{res.data?.length ?? 0}</div>;
        }

        const root = createRoot(document.getElementById('root'));
        window.renderStepTurn = (sessionId) => {
          root.render(
            <>
              <LiveProbe />
              <div id="steps-wrap">
                <TurnSteps key={sessionId} projectId="proj" provider="claude" sessionId={sessionId} live={false} />
              </div>
            </>,
          );
        };
        window.renderStepTurn('turn-large-filtered');
      `,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/app.js' ? bundle.outputFiles[0].contents : '<div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  await page.locator('#steps-wrap .steps-head').waitFor();
  await page.waitForTimeout(100);

  // 1. With exclude_kinds supported: all 10 real step events load in 1 page, 0 timers remain.
  const filteredResult = await page.evaluate(() => ({
    polls: (window as any).stepPolls.size,
    eventCalls: (window as any).requests.filter((r: any) => r.method === 'sessions.events').length,
    headText: document.querySelector('#steps-wrap .steps-head')?.textContent ?? '',
  }));
  assert.equal(filteredResult.polls, 0, 'filtered large finished turn leaves zero 5s poll timers');
  assert.ok(filteredResult.eventCalls <= 2, `expected <=2 RPC calls with exclude_kinds, got ${filteredResult.eventCalls}`);
  assert.match(filteredResult.headText, /10/);

  // 2. Repeated idle reloads on useLiveResource with identical payload cause ZERO re-renders & preserve reference identity.
  const beforeProbe = await page.evaluate(() => ({
    renders: (window as any).liveRenders,
    refs: (window as any).liveDataRefs.length,
  }));
  await page.evaluate(async () => {
    for (let i = 0; i < 5; i++) {
      (window as any).reloadProbe(true);
      await new Promise((r) => setTimeout(r, 25));
    }
  });
  const afterProbe = await page.evaluate(() => ({
    renders: (window as any).liveRenders,
    refs: (window as any).liveDataRefs.length,
    allSameRef: new Set((window as any).liveDataRefs).size === 1,
  }));
  assert.equal(afterProbe.renders, beforeProbe.renders, 'identical background polls trigger zero React re-renders');
  assert.equal(afterProbe.allSameRef, true, 'identical background polls keep exact array reference identity');

  // 3. Legacy host fallback (rejects exclude_kinds with INVALID_PARAMS): hits MAX_PAGES once and STILL retains 0 drip timers.
  await page.evaluate(() => {
    (window as any).rejectExcludeKinds = true;
    (window as any).requests = [];
    (window as any).renderStepTurn('turn-large-legacy');
  });
  await page.locator('#steps-wrap .steps-head').waitFor();
  await page.waitForTimeout(150);
  const legacyResult = await page.evaluate(() => ({
    polls: (window as any).stepPolls.size,
    eventCalls: (window as any).requests.filter((r: any) => r.method === 'sessions.events').length,
  }));
  assert.equal(legacyResult.polls, 0, 'legacy truncated finished turn does not start a 5s drip-poll timer');
  assert.equal(legacyResult.eventCalls, 27, '2 rejected probes + 25 capped pages, then stopped');
  assert.deepEqual(errors, []);
});
