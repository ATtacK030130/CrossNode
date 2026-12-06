import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { testBrowser } from './helpers/browser.ts';

test('AGY-style turn navigator shows single-turn peek card on dots and merges long chats into short bars with grouped time lists', { timeout: 45000 }, async (t) => {
  const browser = await testBrowser(t);
  if (!browser) return;

  const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TurnNavigator, scrollTurnIntoView, useTurnNavActiveId } from ${JSON.stringify(source + '/ui-turn-navigator.tsx')};
        import { formatTurnNavPreview, formatTurnNavReplyPreview } from ${JSON.stringify(source + '/lib-turn-navigator.ts')};
        import ${JSON.stringify(source + '/styles.css')};
        import ${JSON.stringify(source + '/styles-theme.css')};
        import ${JSON.stringify(source + '/styles-chat.css')};
        import ${JSON.stringify(source + '/styles-redesign.css')};

        const makeTurns = (count) =>
          Array.from({ length: count }, (_, i) => ({
            id: 'turn-' + (i + 1),
            text: i === 1
              ? 'A，开始实施吧，做完直接更新到我本地，我先试验一版'
              : '第 ' + (i + 1) + ' 轮提问：检查会话快速定位卡片与长会话短条分组效果',
            reply: i === 1
              ? '已完成方案 A 的实现，并已直接安装更新到你本机（C:\\\\Users\\\\demo\\\\plugins\\\\antigravity-pulse），sidecar 后台已在 15:57:22 自动重启生效。'
              : '这是第 ' + (i + 1) + ' 轮回复摘要内容，用于验证悬停卡片展示与点击定位。',
            createdAt: new Date(2026, 10, 21, 13, 24 + i * 2).toISOString(),
            running: i === count - 1 && count === 3,
          }));

        function Harness() {
          const [count, setCount] = useState(3);
          const [hasEarlier, setHasEarlier] = useState(false);
          const [earlierLoads, setEarlierLoads] = useState(0);
          const turns = useMemo(() => makeTurns(count), [count]);
          const chatPane = useRef(null);
          const messageLog = useRef(null);
          const highlightCleanupRef = useRef(null);

          const navItems = useMemo(
            () =>
              turns.map((turn, idx) => ({
                id: turn.id,
                index: idx + 1,
                preview: formatTurnNavPreview(turn.text, 0, {
                  attachment: (n) => '[' + n + ' 个附件]',
                  empty: '（空消息）',
                }),
                replyPreview: formatTurnNavReplyPreview(turn.reply),
                createdAt: turn.createdAt,
                running: turn.running,
              })),
            [turns],
          );

          const resolveEl = useCallback((container, id) => {
            return container.querySelector('[data-turn-id="' + id + '"]');
          }, []);

          const { activeId, lockActive } = useTurnNavActiveId({
            containerRef: messageLog,
            paneRef: chatPane,
            items: navItems,
            resolveElement: resolveEl,
            scopeKey: 'conv:' + count,
          });

          const onSelect = useCallback((id) => {
            const log = messageLog.current;
            if (!log) return;
            const target = resolveEl(log, id);
            if (!target) return;
            lockActive(id);
            scrollTurnIntoView({
              container: log,
              target,
              headInset: 72,
              highlightCleanupRef,
            });
          }, [lockActive, resolveEl]);

          useEffect(() => {
            window.__setTurnCount = (n) => setCount(n);
            window.__setHasEarlier = (v) => setHasEarlier(v);
            window.__earlierLoads = () => earlierLoads;
          }, [earlierLoads]);

          return (
            <div className="page chat-page" style={{ height: '100vh', background: 'var(--bg)' }}>
              <section
                ref={chatPane}
                className="panel chat-pane"
                style={{ '--chat-head-h': '72px', '--chat-foot-h': '116px', height: '100%' }}
              >
                <header className="solo-chat-header" style={{ height: 72 }}>
                  <div className="panel-head"><span className="h2">Turn Navigator Test</span></div>
                </header>
                <div ref={messageLog} className="chat-log" style={{ height: '100%' }}>
                  <div className="chat-column stack">
                    <div className="stack" role="log">
                      {turns.map((turn) => (
                        <div className="chat-turn" key={turn.id} data-turn-id={turn.id}>
                          <div className="msg-user">
                            <div className="msg-user-bubble">{turn.text}</div>
                          </div>
                          <div className="msg-agent" style={{ minHeight: 420, padding: '12px 16px', background: 'var(--paper)', border: '1px solid var(--line)', borderRadius: 12 }}>
                            <p>{turn.reply}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                <TurnNavigator
                  items={navItems}
                  activeId={activeId}
                  onSelect={onSelect}
                  hasEarlier={hasEarlier}
                  onLoadEarlier={() => setEarlierLoads((v) => v + 1)}
                />
                <div className="chat-foot" style={{ height: 116 }}>
                  <div className="chat-column" style={{ height: 76, borderRadius: 12, background: 'var(--paper)', border: '1px solid var(--line)' }} />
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

  const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
  const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
  const server = createServer((req, res) => {
    if (req.url === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (req.url === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else {
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(
          '<html data-locale="zh-CN" data-theme="light"><head><link rel="stylesheet" href="/app.css"><style>html,body,#root{height:100%;margin:0;overflow:hidden}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );

  const page = await browser.newPage({ viewport: { width: 1180, height: 720 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

  // 1. 3 turns -> 3 bare vertical dots on the left edge, 0 merged bars.
  const rail = page.locator('.turn-nav-rail');
  await rail.waitFor();
  assert.equal(await page.locator('.turn-nav-dot-btn').count(), 3);
  assert.equal(await page.locator('.turn-nav-bar-btn').count(), 0);

  // 2. Hovering dot-2 shows the single AGY-style preview card with user prompt, reply snippet, "2 of 3", and timestamp.
  await page.locator('[data-turn-nav-dot="turn-2"]').hover();
  const card = page.locator('.turn-nav-card');
  await card.waitFor();
  assert.equal(await card.getAttribute('data-kind'), 'dot');
  assert.match(await card.locator('.turn-nav-card-user').innerText(), /开始实施吧/);
  assert.match(await card.locator('.turn-nav-card-reply').innerText(), /已完成方案 A 的实现/);
  assert.equal((await card.locator('.turn-nav-card-count').innerText()).trim(), '2 of 3');
  assert.match(await card.locator('.turn-nav-card-time').innerText(), /2026年11月21日 13:26/);

  // Clicking the card jumps to turn-2 cleanly below header and dismisses the card.
  await card.click();
  await page.waitForFunction(() => document.querySelectorAll('.turn-nav-card').length === 0);
  const turn2Geom = await page.evaluate(() => {
    const log = document.querySelector('.chat-log')!;
    const turn2 = document.querySelector('[data-turn-id="turn-2"]')!;
    return {
      relTop: turn2.getBoundingClientRect().top - log.getBoundingClientRect().top,
      highlighted: turn2.classList.contains('turn-nav-highlight'),
      activeDot: document.querySelector('[data-turn-nav-dot="turn-2"]')?.getAttribute('data-active'),
    };
  });
  assert.ok(turn2Geom.relTop >= 68 && turn2Geom.relTop <= 115, `turn-2 landed cleanly below header (got ${turn2Geom.relTop})`);
  assert.equal(turn2Geom.highlighted, true);
  assert.equal(turn2Geom.activeDot, '1');

  // 3. Global Escape dismisses a hover-opened card immediately.
  await page.locator('[data-turn-nav-dot="turn-1"]').hover();
  await card.waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('.turn-nav-card').length === 0);
  await page.mouse.move(500, 360);

  // 4. Single turn hides rail unless hasEarlier is true.
  await page.evaluate(() => (window as unknown as { __setTurnCount: (n: number) => void }).__setTurnCount(1));
  await page.waitForFunction(() => document.querySelectorAll('.turn-nav-anchor').length === 0);

  await page.evaluate(() => (window as unknown as { __setHasEarlier: (v: boolean) => void }).__setHasEarlier(true));
  await page.locator('[data-turn-nav-earlier="1"]').hover();
  await card.waitFor();
  await card.click();
  assert.equal(
    await page.evaluate(() => (window as unknown as { __earlierLoads: () => number }).__earlierLoads()),
    1,
  );

  // 5. Long 46-turn chat partitions into 3 balanced groups [16, 15, 15].
  // Initially scrolled at the top -> group 1 is expanded (16 dots) and groups 2 & 3 are bars below!
  await page.evaluate(() => {
    (window as unknown as { __setHasEarlier: (v: boolean) => void }).__setHasEarlier(false);
    (window as unknown as { __setTurnCount: (n: number) => void }).__setTurnCount(46);
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.turn-nav-bar-btn').length === 2 &&
      document.querySelectorAll('.turn-nav-dot-btn').length >= 15,
  );

  // Scroll to bottom -> group 3 (turns 32..46) expands at bottom, groups 1 & 2 fold into 2 bars at top.
  await page.evaluate(() => {
    const log = document.querySelector('.chat-log')!;
    log.scrollTop = log.scrollHeight;
  });
  await page.waitForFunction(() => {
    const railChildren = [...document.querySelectorAll('.turn-nav-rail > button')];
    return (
      railChildren.length === 17 &&
      railChildren[0]?.classList.contains('turn-nav-bar-btn') &&
      railChildren[1]?.classList.contains('turn-nav-bar-btn') &&
      railChildren[2]?.classList.contains('turn-nav-dot-btn')
    );
  });

  // Hovering the 2nd bar shows its grouped card ("15 轮"), and CLICKING the 2nd bar expands its 15 dots
  // right in the middle while folding group 3 into a short bar at the bottom!
  const secondBar = page.locator('.turn-nav-bar-btn').nth(1);
  await secondBar.hover();
  const barCard = page.locator('.turn-nav-card[data-kind="bar"]');
  await barCard.waitFor();
  assert.match(await barCard.locator('.turn-nav-bar-title').innerText(), /11月21日周六/);
  assert.equal((await barCard.locator('.turn-nav-bar-sub').innerText()).trim(), '15 轮');
  assert.equal(await barCard.locator('.turn-nav-bar-row').count(), 15);

  // Clicking the 2nd bar expands its 15 dots in the middle, folds group 3 into a bottom bar,
  // AND automatically jumps to the first turn (turn-17) of that group!
  await secondBar.click();
  await page.waitForFunction(() => {
    const railChildren = [...document.querySelectorAll('.turn-nav-rail > button')];
    return (
      document.querySelectorAll('.turn-nav-card[data-kind="bar"]').length === 0 &&
      railChildren[0]?.classList.contains('turn-nav-bar-btn') &&
      railChildren[1]?.classList.contains('turn-nav-dot-btn') &&
      railChildren[railChildren.length - 1]?.classList.contains('turn-nav-bar-btn') &&
      document.querySelector('[data-turn-nav-dot="turn-17"]')?.getAttribute('data-active') === '1'
    );
  });
  const firstInBarJump = await page.evaluate(() => {
    const log = document.querySelector('.chat-log')!;
    const turn17 = document.querySelector('[data-turn-id="turn-17"]')!;
    return {
      relTop: turn17.getBoundingClientRect().top - log.getBoundingClientRect().top,
      highlighted: turn17.classList.contains('turn-nav-highlight'),
    };
  });
  assert.ok(firstInBarJump.relTop >= 68 && firstInBarJump.relTop <= 115, `clicking bar jumps to its first turn turn-17 (got ${firstInBarJump.relTop})`);
  assert.equal(firstInBarJump.highlighted, true);

  // Now hovering & clicking a dot inside the freshly expanded middle group jumps cleanly to that turn!
  const midDot = page.locator('[data-turn-nav-dot="turn-20"]');
  await midDot.hover();
  await page.locator('.turn-nav-card[data-kind="dot"]').waitFor();
  await midDot.click();
  const midJump = await page.evaluate(() => {
    const log = document.querySelector('.chat-log')!;
    const turn20 = document.querySelector('[data-turn-id="turn-20"]')!;
    return {
      relTop: turn20.getBoundingClientRect().top - log.getBoundingClientRect().top,
      highlighted: turn20.classList.contains('turn-nav-highlight'),
      dotActive: document.querySelector('[data-turn-nav-dot="turn-20"]')?.getAttribute('data-active'),
    };
  });
  assert.ok(midJump.relTop >= 68 && midJump.relTop <= 115, `turn-20 landed cleanly below header (got ${midJump.relTop})`);
  assert.equal(midJump.highlighted, true);
  assert.equal(midJump.dotActive, '1');

  // Clicking a row inside the first bar's hover card also jumps straight to turn-5 AND expands group 1 into dots!
  await page.locator('.turn-nav-bar-btn').first().hover();
  await barCard.waitFor();
  await barCard.locator('[data-turn-nav-bar-row="turn-5"]').click();
  await page.waitForFunction(() => document.querySelector('[data-turn-nav-dot="turn-5"]')?.getAttribute('data-active') === '1');

  // 6. Narrow split chat pane (440px inside a wide 1440px window, e.g. with Swarm panel open) keeps clear gap
  // between the dot/bar rail and the message column so dots never overlap message text.
  await page.setViewportSize({ width: 1440, height: 780 });
  const clearance = await page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.chat-pane')!;
    pane.style.width = '440px';
    const dot = document.querySelector<HTMLElement>('.turn-nav-dot')!.getBoundingClientRect();
    const col = document.querySelector<HTMLElement>('.chat-log .chat-column')!.getBoundingClientRect();
    return {
      dotRight: dot.right,
      colLeft: col.left,
      gap: Math.round(col.left - dot.right),
    };
  });
  assert.ok(clearance.gap >= 16, `expected >= 16px visual gap between dot and message column in 440px split pane (got ${clearance.gap}px)`);

  assert.deepEqual(errors, [], 'no uncaught page errors');
});
