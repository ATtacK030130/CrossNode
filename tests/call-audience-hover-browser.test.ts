import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('collaborator rail hover card glides cleanly between seats, clamps in viewport, deduplicates provider label, and keeps avatar steady on dismiss hover', { timeout: 45000 }, async t => {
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
        import { CallAudience } from ${JSON.stringify(source + '/ui-call-audience.tsx')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-call-audience.css')};

        const members = [
          {
            seat: { id: 'seat-ag', agent_profile_id: 'prof-ag', in_audience: true, succeeded_calls: 1, dismissed: false },
            name: 'Antigravity',
            provider: 'antigravity',
            model: null,
            activeCall: null,
            lastStatus: 'succeeded',
            unread: 0,
            unreadFailed: false,
          },
          {
            seat: { id: 'seat-codex', agent_profile_id: 'prof-codex', in_audience: true, succeeded_calls: 3, dismissed: false },
            name: 'Codex Reviewer',
            provider: 'codex',
            model: 'gpt-5.4',
            activeCall: { id: 'call-live', seat_id: 'seat-codex', status: 'running' },
            lastStatus: 'running',
            unread: 0,
            unreadFailed: false,
          },
          {
            seat: { id: 'seat-dsh', agent_profile_id: 'prof-dsh', in_audience: false, succeeded_calls: 0, dismissed: false },
            name: 'DeepSeek',
            provider: 'dsh',
            model: null,
            activeCall: null,
            lastStatus: 'failed',
            unread: 1,
            unreadFailed: true,
          },
        ];
        window.opened = [];

        createRoot(document.getElementById('root')).render(
          <div style={{ display: 'flex', justifyContent: 'flex-end', height: '100vh', background: 'var(--bg)' }}>
            <div style={{ flex: 1 }} />
            <CallAudience
              members={members}
              calls={[]}
              conversationId="conv-1"
              theme="claude-code"
              onOpenSeat={(member) => window.opened.push(member.seat.id)}
              onDismiss={() => {}}
              onOpenCall={() => {}}
            />
          </div>
        );
      `,
    },
    plugins: [{
      name: 'stub-avatar',
      setup(b) {
        b.onResolve({ filter: /ui-avatar\.tsx$/ }, () => ({ path: 'avatar-stub', namespace: 'stub' }));
        b.onLoad({ filter: /^avatar-stub$/, namespace: 'stub' }, () => ({
          contents: 'export function Avatar({ size, label }) { return <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: size, height: size, borderRadius: "50%", background: "#8f72ff", color: "#fff", fontSize: 12 }}>{label.slice(0, 2)}</span>; }',
          loader: 'jsx',
          resolveDir: process.cwd(),
        }));
        b.onResolve({ filter: /ui-task-browser\.tsx$/ }, () => ({ path: 'tb-stub', namespace: 'stub' }));
        b.onLoad({ filter: /^tb-stub$/, namespace: 'stub' }, () => ({
          contents: 'export function useReservedChatWidth() {}',
          loader: 'js',
          resolveDir: process.cwd(),
        }));
      },
    }],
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
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (req.url === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  const seat1 = page.locator('[data-seat-id="seat-ag"]');
  const seat2 = page.locator('[data-seat-id="seat-codex"]');
  await seat1.waitFor();

  // 1. Hovering seat 1 opens a single portaled hover card after settle delay, without duplicating "Antigravity".
  await seat1.locator('.call-audience-figure').hover();
  const card = page.locator('.call-audience-card[data-open="1"]');
  await card.waitFor();
  assert.equal(await page.locator('.call-audience-card').count(), 1, 'only one shared card is ever rendered');
  const seat1Lines = await card.locator('.call-audience-card-line').allInnerTexts();
  assert.equal(seat1Lines.length, 1, 'redundant provider line matching agent name is omitted');
  assert.match(seat1Lines[0], /已完成 1 次协作/);

  // 2. Dismiss button animates via opacity/transform (never display: none) and hovering it keeps avatar elevated.
  const dismissDisplay = await seat1.locator('.call-audience-dismiss').evaluate(el => getComputedStyle(el).display);
  assert.notEqual(dismissDisplay, 'none');
  await seat1.locator('.call-audience-dismiss').hover();
  const visualTransform = await seat1.locator('.call-audience-figure-visual').evaluate(el => getComputedStyle(el).transform);
  assert.notEqual(visualTransform, 'none', 'moving pointer onto dismiss keeps avatar visual elevated without snapping');

  // 3. Sweeping immediately from seat 1 to seat 2 hands off instantly (warm) with zero overlapping second card.
  const topBefore = await card.evaluate(el => el.getBoundingClientRect().top);
  await seat2.locator('.call-audience-figure').hover();
  await page.waitForFunction(() => document.querySelector('.call-audience-card[data-open="1"]')?.textContent?.includes('Codex Reviewer'));
  assert.equal(await page.locator('.call-audience-card').count(), 1, 'sweeping between seats never creates overlapping cards');
  assert.match(await card.innerText(), /gpt-5\.4/);
  assert.match(await card.innerText(), /协作中/);
  await page.waitForTimeout(220);
  const geom2 = await card.evaluate(el => {
    const r = el.getBoundingClientRect();
    const s = document.querySelector('[data-seat-id="seat-codex"] .call-audience-figure')!.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, right: r.right, left: r.left, seatLeft: s.left, vh: window.innerHeight };
  });
  assert.ok(geom2.top > topBefore, 'card glides downward to follow seat 2');
  assert.ok(geom2.right < geom2.seatLeft && geom2.top >= 10 && geom2.bottom <= geom2.vh - 10, 'card stays cleanly left of rail and inside viewport');

  // 4. Escape dismisses the hover card cleanly.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('.call-audience-card').length === 0);

  // 5. An unopened result marks the figure and the rail; pressing any figure asks to open it.
  const unopened = page.locator('[data-seat-id="seat-dsh"]');
  assert.equal(await unopened.getAttribute('data-unread'), 'bad');
  assert.equal(await unopened.locator('.call-audience-badge').innerText(), '!');
  assert.equal((await page.locator('.call-audience-unread').innerText()).trim(), '● 1');
  await unopened.locator('.call-audience-figure').click();
  await seat2.locator('.call-audience-figure').click();
  assert.deepEqual(await page.evaluate(() => (window as unknown as { opened: string[] }).opened), ['seat-dsh', 'seat-codex']);
  assert.deepEqual(errors, []);
});
