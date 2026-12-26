import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';
import type { DashboardSnapshot } from '../packages/contracts/src/dashboard.ts';

function sample(used: number): DashboardSnapshot {
  const category = (id: string, tokens: number, kind: 'used' | 'buffer' | 'free' = 'used') =>
    ({ id, tokens, kind, quality: 'reported' as const });
  return {
    schema_version: 1, project_id: 'project', conversation_id: 'c', team_conversation_id: null, session_id: 's',
    agent_profile_id: 'claude', provider: 'claude', model: 'model-a', revision: 1, members: [],
    context: {
      used_tokens: used, window_tokens: 500_000, used_percent: used / 5000, quality: 'reported', observed_at: '2026-11-11T00:00:00Z', stale: false,
      breakdown: {
        basis: 'native',
        categories: [category('messages', used - 9000), category('system_tools', 9000),
          category('autocompact_buffer', 33_000, 'buffer'), category('free', 467_000 - used, 'free')],
      },
    },
    speed: { tokens_per_second: null, output_tokens: null, duration_ms: null, quality: 'unavailable', phase: 'idle', basis: 'generation', observed_at: null, stale: false },
    quota: { status: 'unavailable', windows: [], observed_at: null, stale: false, shared: false },
  } as DashboardSnapshot;
}

test('the context panel says that it is being compacted, then its bar falls to the new reading', { timeout: 60000 }, async t => {
  const browser = await testBrowser(t);
  if (!browser) return;
  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { SessionDashboard } from ${JSON.stringify(source + '/ui-dashboard.tsx')};
        import { OverviewContextSection } from ${JSON.stringify(source + '/ui-overview-context.tsx')};
        import { useShownLiveWork } from ${JSON.stringify(source + '/lib-live-work.ts')};
        import { setLocale } from ${JSON.stringify(source + '/lib-i18n.ts')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-overview.css')};
        setLocale('zh-CN');
        localStorage.setItem('crossnode.overview.context.expanded.v1', '1');
        window.sample = ${JSON.stringify(sample(460_000))};
        window.calls = [];
        window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe() { this.cb([{ isIntersecting: true }]); } disconnect() {} };
        window.fetch = async (_url, init) => {
          const req = JSON.parse(init.body);
          window.calls.push(req.method);
          const data = req.method === 'system.capabilities' ? { features: { agent_dashboard: true } } : window.sample;
          return new Response(JSON.stringify({ api_version: '1', ok: true, request_id: req.request_id, data }), { headers: { 'Content-Type': 'application/json' } });
        };
        const host = { project: { id: 'project' }, conversationId: 'c', provider: 'claude', active: true, compact: { disabled: false, run() {} } };
        // Stands for the open transcript, whose live row publishes what it shows.
        function Transcript() {
          const [state, setState] = useState('think');
          window.work = setState;
          useShownLiveWork('s', state);
          return null;
        }
        createRoot(document.getElementById('root')).render(<>
          <Transcript />
          <aside id="overview" style={{ width: 340, padding: 16 }}><OverviewContextSection host={host} projectId="project" /></aside>
          <SessionDashboard projectId="project" conversationId="c" active />
        </>);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.contents ?? '';
  const server = createServer((req, res) => {
    const [type, body] = req.url === '/app.js' ? ['text/javascript', js] : req.url === '/app.css' ? ['text/css', css]
      : ['text/html', '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>'];
    res.setHeader('Content-Type', type);
    res.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 700, height: 460 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  const section = page.locator('.overview-section-context');
  const footer = section.locator('.ctx-footer-text');
  const fill = section.locator('.overview-context-mini > i');

  await section.getByText('距自动压缩还剩 7K', { exact: true }).waitFor();
  assert.equal(await section.getAttribute('data-packing'), null);
  assert.equal(await footer.getAttribute('data-level'), 'full');
  const bar = section.locator('.ctx-bar');
  assert.equal(await bar.evaluate(node => getComputedStyle(node).animationName), 'none');

  // Compacting: the number left is no longer true, so it is not shown, and not in red.
  await page.evaluate(() => (window as any).work('pack'));
  await section.getByText('正在压缩…', { exact: true }).waitFor();
  assert.equal(await section.getAttribute('data-packing'), '1');
  assert.equal(await footer.getAttribute('data-level'), null);
  assert.equal(await bar.evaluate(node => getComputedStyle(node).animationName), 'overview-context-packing');

  // Done: the same bar moves to the reading that the agent reports.
  await fill.evaluate(node => { (window as any).fill = node; });
  await page.evaluate(value => { (window as any).sample = value; (window as any).work('think'); }, sample(22_333));
  await page.waitForFunction(() => document.querySelector('.overview-context-summary-pct')?.textContent === '4%');
  assert.equal(await section.getAttribute('data-packing'), null);
  assert.equal(await fill.evaluate(node => node === (window as any).fill), true, 'the bar moves, it is not replaced');
  assert.ok(parseFloat(await fill.evaluate(node => getComputedStyle(node).transitionDuration)) >= 0.5);
  assert.ok(!(await page.evaluate(() => (window as any).calls)).includes('conversations.activity'), 'the panel asks the Host for nothing');
  assert.deepEqual(errors, []);
});
