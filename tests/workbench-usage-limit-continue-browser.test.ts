import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

/**
 * Usage-limit auto-continue UI in a real browser with a mocked owner API:
 * countdown + minute/second ticking under a fake clock, live management events, cancel,
 * manual continue (success and CONFLICT), enabling auto-continue from the card, reset-time
 * hydration, the sidebar hint, and the global switch on the Settings page.
 */
const HOUR = 3_600_000;

test('usage-limit auto-continue card, sidebar hint and settings switch', async (t) => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const T0 = new Date(2026, 11, 3, 10, 0, 0).getTime();
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import ${JSON.stringify(src + '/styles.css')};
        import ${JSON.stringify(src + '/styles-theme.css')};
        import ${JSON.stringify(src + '/styles-redesign.css')};
        import { UsageLimitContinueDock, UsageLimitAwareStatus, UsageLimitSidebarHint } from ${JSON.stringify(src + '/ui-usage-limit-continue.tsx')};
        import { applyUsageLimitEvent } from ${JSON.stringify(src + '/lib-usage-limit-continue.ts')};
        import { Toasts } from ${JSON.stringify(src + '/ui-kit.tsx')};
        import { SystemView } from ${JSON.stringify(src + '/view-system.tsx')};
        const T0 = ${T0};
        const iso = (ms) => new Date(ms).toISOString();
        const st = (over = {}) => ({
          source_session_id: 'session-a', provider: 'claude', state: 'scheduled', window: 'session',
          resets_at: iso(T0 + 2 * ${HOUR}), continue_at: iso(T0 + 2 * ${HOUR} + 15000),
          auto_continue_enabled: true, chain_count: 1, max_chain: 5, attempt_count: 0, max_attempts: 5,
          reason: null, error_message: "You've hit your session limit \u00b7 resets 12pm (local)",
          updated_at: iso(T0 - 1000), ...over,
        });
        const conv = (id, state) => ({ id, updated_at: iso(T0 - 2000), usage_limit_continue_state: state });
        window.__st = st;
        window.__applyEvent = applyUsageLimitEvent;
        window.__changed = 0;
        const convs = {
          s1: conv('conv-1', st()),
          s2: conv('conv-2', st({ state: 'manual_only', reason: 'DISABLED', continue_at: null, auto_continue_enabled: false })),
          s3: conv('conv-3', st({ state: 'failed', reason: 'CHAIN_LIMIT', chain_count: 5 })),
          s4: conv('conv-4', st()),
          s5: conv('conv-5', st({ state: 'manual_only', reason: 'UNKNOWN_RESET', resets_at: null, continue_at: null })),
        };
        function Slot({ id }) {
          const [resumed, setResumed] = useState(null);
          return (
            <div id={id} className="chat-column stack" style={{ width: 720, margin: '12px auto' }}>
              <UsageLimitContinueDock
                conversation={convs[id]}
                projectId="p1"
                settingsHref="#/p1/system/preferences"
                onResumed={(sent) => setResumed(sent.conversation.active_session_id)}
                onChanged={() => { window.__changed += 1; }}
              />
              {resumed ? <output className="resumed">resumed:{resumed}</output> : null}
            </div>
          );
        }
        window.__app = { route: { view: 'system', item: 'preferences' }, theme: 'light', setTheme() {},
          lightPalette: 'ivory', setLightPalette() {}, project: null };
        function App() {
          return (
            <main>
              {['s1', 's2', 's3', 's4', 's5'].map((id) => <Slot key={id} id={id} />)}
              <ul id="sidebar" className="chat-list"><li className="li">
                <span className="top"><b>Refactor</b><UsageLimitAwareStatus conversation={convs.s1} fallback="failed" /></span>
                <span className="sub">Claude · <UsageLimitSidebarHint conversation={convs.s1} fallback="just now" /></span>
              </li></ul>
              <section id="settings"><SystemView /></section>
              <Toasts />
            </main>
          );
        }
        createRoot(document.getElementById('root')).render(<App />);
      `,
    },
    bundle: true,
    write: false,
    outdir: 'memory',
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    logLevel: 'silent',
    plugins: [
      {
        // SystemView reads route/theme from the shell context; give it a fixed stand-in.
        name: 'stub-shell',
        setup(builder) {
          builder.onResolve({ filter: /view-shell\.tsx$/ }, () => ({ path: 'view-shell', namespace: 'stub' }));
          builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export function useApp() { return window.__app; }',
            loader: 'js',
          }));
        },
      },
    ],
    loader: { '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty', '.svg': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.contents ?? new Uint8Array();
  const server = createServer((req, res) => {
    if (req.url === '/app.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
    else if (req.url === '/app.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
    else {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><html data-theme="light" data-locale="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.install({ time: T0 });

  const iso = (ms: number) => new Date(ms).toISOString();
  const base = (over: Record<string, unknown> = {}) => ({
    source_session_id: 'session-a', provider: 'claude', state: 'scheduled', window: 'session',
    resets_at: iso(T0 + 2 * HOUR), continue_at: iso(T0 + 2 * HOUR + 15_000), auto_continue_enabled: true,
    chain_count: 1, max_chain: 5, attempt_count: 0, max_attempts: 5, reason: null,
    error_message: 'limit', updated_at: iso(T0 + 60_000), ...over,
  });
  let autoContinue = false;
  const calls: Array<{ method: string; params: any }> = [];
  const unexpected: string[] = [];
  await page.route('**/api/v1/rpc', async (route) => {
    const request = route.request().postDataJSON();
    calls.push({ method: request.method, params: request.params });
    const ok = (data: unknown) => route.fulfill({ json: { api_version: '1', request_id: request.request_id, ok: true, data } });
    const prefs = () => ({ locale: 'zh-CN', notify_mode: 'background', notify_approvals: true, memory_enabled: true,
      usage_limit_auto_continue: autoContinue, last_route: null });
    switch (request.method) {
      case 'system.preferences.get': return ok(prefs());
      case 'system.preferences.set':
        if (typeof request.params.usage_limit_auto_continue === 'boolean') autoContinue = request.params.usage_limit_auto_continue;
        return ok(prefs());
      case 'conversations.usage_limit_continue.get':
        if (request.params.conversation_id === 'conv-5')
          return ok(base({ resets_at: iso(T0 + 3 * HOUR), continue_at: iso(T0 + 3 * HOUR + 15_000), chain_count: 0, updated_at: iso(T0 + 1000) }));
        if (request.params.conversation_id === 'conv-2')
          return ok(base({ resets_at: iso(T0 + 5 * HOUR), continue_at: iso(T0 + 5 * HOUR + 15_000), chain_count: 0, updated_at: iso(T0 + 2 * HOUR + 60_000) }));
        return ok(null);
      case 'conversations.usage_limit_continue.cancel':
        return ok(base({ state: 'cancelled', reason: 'USER_CANCELLED', continue_at: null, updated_at: iso(T0 + 3 * HOUR) }));
      case 'conversations.usage_limit_continue.resume_now':
        if (request.params.conversation_id === 'conv-3')
          return route.fulfill({ status: 409, json: { api_version: '1', request_id: request.request_id, ok: false,
            error: { code: 'CONFLICT', message: 'The conversation has already moved past this usage-limit turn.', outcome: 'rejected' } } });
        return ok({ conversation: { id: request.params.conversation_id, active_session_id: 'session-new', usage_limit_continue_state: null },
          turn: { id: 'session-new', status: 'accepted' } });
      default:
        unexpected.push(request.method);
        return ok(null);
    }
  });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
  // From here on, time only moves when the test says so.
  await page.clock.pauseAt(T0 + 5_000);

  const s1 = page.locator('#s1 .usage-limit-card');
  // Scheduled: title, countdown, meta chips and collapsed raw error.
  await s1.locator('.usage-limit-card-title', { hasText: '额度已用尽，重置后自动继续' }).waitFor();
  assert.equal(await s1.getAttribute('data-kind'), 'scheduled');
  assert.equal((await s1.locator('.usage-limit-card-countdown b').textContent())?.trim(), '2 小时 00 分');
  assert.deepEqual(await s1.locator('.usage-limit-card-meta li').allTextContents(), ['Claude · 5 小时额度', '12:00 重置', '已自动继续 1/5 次']);
  assert.equal(await s1.locator('.usage-limit-card-raw').isVisible(), false);
  await s1.getByRole('button', { name: '原始报错' }).click();
  await s1.locator('.usage-limit-card-raw', { hasText: "You've hit your session limit" }).waitFor({ state: 'visible' });
  assert.equal(await s1.getByRole('button', { name: '收起原始报错' }).getAttribute('aria-expanded'), 'true');

  // Sidebar: hourglass replaces the failed dot; the tail shows the resume time.
  await page.locator('#sidebar .usage-limit-slot').waitFor();
  assert.equal(await page.locator('#sidebar .cs-slot[data-state="failed"]').count(), 0);
  assert.equal((await page.locator('#sidebar .usage-limit-sidebar-hint').textContent())?.trim(), '12:00 自动继续');

  // Hydration: a cut with unknown reset asks the backend once, then counts down.
  const s5 = page.locator('#s5 .usage-limit-card');
  await s5.locator('.usage-limit-card-countdown b', { hasText: '3 小时 00 分' }).waitFor();
  assert.equal(calls.filter((call) => call.method === 'conversations.usage_limit_continue.get' && call.params.conversation_id === 'conv-5').length, 1);

  // Fake clock: within the last hour the countdown ticks per second; at the target it reads "due".
  await page.clock.fastForward(2 * HOUR - 80_000);
  await s1.locator('.usage-limit-card-countdown b', { hasText: '1 分 30 秒' }).waitFor();
  await page.clock.runFor(10_000);
  await s1.locator('.usage-limit-card-countdown b', { hasText: '1 分 20 秒' }).waitFor();
  await page.clock.runFor(81_000);
  await s1.locator('.usage-limit-card-title', { hasText: '额度已重置，即将自动继续' }).waitFor();
  assert.equal(await s1.getAttribute('data-kind'), 'due');
  assert.equal(await s1.locator('.usage-limit-card-countdown').count(), 0);

  // Live management event: backend reports it is still limited after the quota check.
  await page.evaluate((at) => {
    const w = window as any;
    w.__applyEvent({ kind: 'conversation.usage_limit_continue.updated', created_at: at,
      payload: { conversation_id: 'conv-1', state: w.__st({ state: 'ready', reason: 'STILL_LIMITED', updated_at: at }) } });
  }, iso(T0 + 2 * HOUR + 20_000));
  await s1.locator('.usage-limit-card-title', { hasText: '额度仍受限，等待下一次核验' }).waitFor();
  assert.equal((await page.locator('#sidebar .usage-limit-sidebar-hint').textContent())?.trim(), '即将自动继续');

  // Cancel: persisted via RPC with the source session; card switches to the cancelled state.
  await s1.getByRole('button', { name: '取消自动继续' }).click();
  await s1.locator('.usage-limit-card-title', { hasText: '已取消本次自动继续' }).waitFor();
  const cancel = calls.find((call) => call.method === 'conversations.usage_limit_continue.cancel');
  assert.deepEqual(cancel?.params, { conversation_id: 'conv-1', source_session_id: 'session-a' });
  assert.equal(await s1.getByRole('button', { name: '取消自动继续' }).count(), 0);
  assert.equal(await s1.getByRole('link', { name: '自动继续设置' }).getAttribute('href'), '#/p1/system/preferences');
  // Cancelled conversations no longer advertise auto-continue in the sidebar.
  await page.locator('#sidebar .cs-slot[data-state="failed"]').waitFor();
  assert.equal((await page.locator('#sidebar .sub').textContent())?.includes('just now'), true);

  // Manual continue (success): resume_now is sent and the parent adopts the new turn; card hides.
  const s4 = page.locator('#s4');
  await s4.getByRole('button', { name: '立即继续' }).click();
  await s4.locator('output.resumed', { hasText: 'resumed:session-new' }).waitFor();
  assert.equal(await s4.locator('.usage-limit-card').count(), 0);
  assert.deepEqual(calls.find((call) => call.method === 'conversations.usage_limit_continue.resume_now')?.params,
    { conversation_id: 'conv-4', source_session_id: 'session-a' });

  // Failed (chain limit): first click only arms; confirm sends; CONFLICT refreshes instead of erroring.
  const s3 = page.locator('#s3 .usage-limit-card');
  await s3.locator('.usage-limit-card-title', { hasText: '已连续自动继续 5 次，已暂停' }).waitFor();
  const before = calls.filter((call) => call.method === 'conversations.usage_limit_continue.resume_now').length;
  await s3.getByRole('button', { name: '立即继续' }).click();
  await s3.getByRole('button', { name: '确认继续' }).waitFor();
  assert.equal(calls.filter((call) => call.method === 'conversations.usage_limit_continue.resume_now').length, before);
  await s3.getByRole('button', { name: '确认继续' }).click();
  await page.locator('.toast', { hasText: '会话已经有新的进展' }).waitFor();
  assert.equal(await page.evaluate(() => (window as any).__changed), 1);
  assert.equal(await s3.locator('.notice[data-tone="bad"]').count(), 0);

  // Disabled globally: enabling from the card flips the preference and re-reads the state.
  const s2 = page.locator('#s2 .usage-limit-card');
  await s2.locator('.usage-limit-card-title', { hasText: '自动继续已关闭' }).waitFor();
  await s2.getByRole('button', { name: '开启自动继续' }).click();
  await page.locator('#s2 .usage-limit-card[data-kind="scheduled"]').waitFor();
  assert.deepEqual(calls.find((call) => call.method === 'system.preferences.set')?.params, { usage_limit_auto_continue: true });

  // Settings page: the switch reflects and toggles the global preference.
  const settingsSwitch = page.getByRole('switch', { name: '额度用尽后自动继续' });
  await page.locator('#usage-limit-auto-continue').waitFor();
  // The card's preference change notified the page; the switch re-reads it.
  await page.waitForFunction(() => document.querySelector('#usage-limit-auto-continue [role="switch"]')?.getAttribute('aria-checked') === 'true');
  await settingsSwitch.click();
  await page.waitForFunction(() => document.querySelector('#usage-limit-auto-continue [role="switch"]')?.getAttribute('aria-checked') === 'false');
  assert.deepEqual(calls.filter((call) => call.method === 'system.preferences.set').at(-1)?.params, { usage_limit_auto_continue: false });
  assert.match((await page.locator('#usage-limit-auto-continue').textContent()) ?? '', /Continue where you left off\./);

  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
});
