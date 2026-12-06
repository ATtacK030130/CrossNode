import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import path from 'node:path';
import { testBrowser } from './helpers/browser.ts';

test(
  'native subagent rail stays anchored beside chat across widths, team chat, audience strip, and DPI scales',
  { timeout: 30000 },
  async (t) => {
    const browser = await testBrowser(t);
    if (!browser) return;
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useLayoutEffect, useRef, useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import {
            resolveSubagentRailLayout,
            SUBAGENT_RAIL_EDGE,
            SUBAGENT_RAIL_GAP,
            SUBAGENT_RAIL_WIDTH,
          } from ${JSON.stringify(source + '/lib-native-subagents.ts')};
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-chat.css')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          import ${JSON.stringify(source + '/styles-call-audience.css')};
          import ${JSON.stringify(source + '/styles-team-chat.css')};
          import ${JSON.stringify(source + '/styles-team-conversation-shell.css')};
          import ${JSON.stringify(source + '/styles-native-subagents.css')};

          function readPxVar(style: CSSStyleDeclaration, name: string, fallback: number): number {
            const raw = style.getPropertyValue(name).trim();
            if (!raw) return fallback;
            const parsed = Number.parseFloat(raw);
            return Number.isFinite(parsed) ? parsed : fallback;
          }

          function HarnessRailLayout({ hasTasks, children }: { hasTasks: boolean; children: React.ReactNode }) {
            const layout = useRef<HTMLDivElement>(null);
            const [compact, setCompact] = useState(true);
            useLayoutEffect(() => {
              const element = layout.current;
              if (!element) return;
              const teamShell =
                element.closest<HTMLElement>('.team-conversation-bound') ??
                element.closest<HTMLElement>('.team-run-embedded');
              const clearLayoutVars = () => {
                element.style.removeProperty('--native-subagent-reserve');
                element.style.removeProperty('--native-subagent-rail-left');
                teamShell?.style.removeProperty('--native-subagent-reserve');
              };
              const sync = (width: number) => {
                const layoutStyle = getComputedStyle(element);
                const surface = element.querySelector<HTMLElement>('.chat-pane, .tc-log') ?? element;
                const surfaceStyle = surface === element ? layoutStyle : getComputedStyle(surface);
                const metrics = resolveSubagentRailLayout({
                  width,
                  hasTasks,
                  chatPad: readPxVar(surfaceStyle, '--chat-pad', 20),
                  scrollbar: readPxVar(surfaceStyle, '--chat-scrollbar', 12),
                  railWidth: readPxVar(layoutStyle, '--native-subagent-rail-w', SUBAGENT_RAIL_WIDTH),
                  gap: readPxVar(layoutStyle, '--native-subagent-gap', SUBAGENT_RAIL_GAP),
                  edge: readPxVar(layoutStyle, '--native-subagent-edge', SUBAGENT_RAIL_EDGE),
                });
                setCompact(metrics.compact);
                if (!metrics.compact && hasTasks && metrics.railLeft !== null) {
                  const reservePx = metrics.reserve + 'px';
                  element.style.setProperty('--native-subagent-reserve', reservePx);
                  element.style.setProperty('--native-subagent-rail-left', metrics.railLeft + 'px');
                  teamShell?.style.setProperty('--native-subagent-reserve', reservePx);
                } else {
                  clearLayoutVars();
                }
              };
              const measure = () => element.getBoundingClientRect().width || element.clientWidth;
              sync(measure());
              const resize = new ResizeObserver(entries => sync(entries[0]?.contentRect.width ?? measure()));
              resize.observe(element);
              return () => {
                resize.disconnect();
                clearLayoutVars();
              };
            }, [hasTasks]);

            return (
              <div ref={layout} className="native-subagent-layout" data-compact={compact} data-has-tasks={hasTasks}>
                <div className="native-subagent-main">{children}</div>
                {hasTasks && (
                  <aside className="native-subagent-rail" hidden={compact} aria-label="子任务">
                    <div className="native-subagent-card">
                      <button type="button" className="native-subagent-heading" aria-expanded="false">
                        <span>子任务</span>
                        <span className="native-subagent-total">3</span>
                      </button>
                      <div className="native-subagent-list">
                        <div className="native-subagent-row">3 已结束</div>
                      </div>
                    </div>
                  </aside>
                )}
              </div>
            );
          }

          function App() {
            const params = new URLSearchParams(location.search);
            const mode = params.get('mode') ?? 'solo';
            const hasTasks = params.get('tasks') !== '0';
            const withAudience = params.get('audience') === '1';
            const empty = params.get('empty') === '1';
            const containerWidth = Number(params.get('width') ?? '1600');

            return (
              <div
                className="page chat-page"
                style={{ width: containerWidth + 'px', height: '820px', overflow: 'hidden' }}
              >
                {mode === 'team' ? (
                  <div className="team-conversation-bound">
                    <div className="team-chat-notices">
                      <div className="notice" data-testid="team-notice">团队提示条</div>
                    </div>
                    <div className="sr-page team-run-page team-run-embedded sr-chat-mode panel chat-pane">
                      <header className="solo-chat-header">
                        <div className="panel-head" data-testid="header-col">
                          <span className="h2">Team Conversation</span>
                        </div>
                      </header>
                      <section className="team-run-conversation" style={{ paddingTop: '54px' }}>
                        <HarnessRailLayout hasTasks={hasTasks}>
                          <section className="tc-panel">
                            <div className="tc-log" data-testid="scroll-log">
                              <div className="tc-column" data-testid="body-col" style={{ height: '1400px' }}>
                                Team transcript content
                              </div>
                            </div>
                            <div className="tc-compose-wrap">
                              <button type="button" className="chat-jump" data-testid="jump-btn">↓</button>
                              <div className="tc-compose-column" data-testid="foot-col" style={{ height: '64px' }}>
                                Composer
                              </div>
                            </div>
                          </section>
                        </HarnessRailLayout>
                      </section>
                    </div>
                  </div>
                ) : (
                  <div className="call-audience-layout" style={{ width: '100%', height: '100%' }}>
                    <HarnessRailLayout hasTasks={hasTasks}>
                      <section
                        className="panel chat-pane"
                        style={{ '--chat-head-h': '96px', '--chat-foot-h': '92px' } as React.CSSProperties}
                      >
                        <header className="solo-chat-header">
                          <div className="panel-head" data-testid="header-col">
                            <span className="h2">Message Send Delay Investigation</span>
                          </div>
                          <div className="solo-agent-strip" data-testid="strip-col" style={{ height: '42px' }}>
                            Agent strip
                          </div>
                        </header>
                        <div className="chat-log" data-testid="scroll-log">
                          <div className="chat-column stack" data-testid="body-col">
                            <div role="log">
                              {empty ? (
                                <div className="empty" style={{ height: '120px' }}>Empty greeting</div>
                              ) : (
                                <div style={{ height: '1600px' }}>Long conversation body</div>
                              )}
                            </div>
                          </div>
                        </div>
                        <button type="button" className="chat-jump" data-testid="jump-btn">↓</button>
                        <div className="chat-foot">
                          <div className="chat-column stack" data-testid="foot-col" style={{ height: '56px' }}>
                            Composer
                          </div>
                        </div>
                      </section>
                    </HarnessRailLayout>
                    {withAudience && (
                      <aside className="call-audience" aria-label="协作者">
                        <ul><li className="call-audience-seat">A</li></ul>
                      </aside>
                    )}
                  </div>
                )}
              </div>
            );
          }

          createRoot(document.getElementById('root')!).render(<App />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      jsx: 'automatic',
      loader: {
        '.png': 'empty',
        '.jpg': 'empty',
        '.webp': 'empty',
        '.mp4': 'empty',
        '.svg': 'empty',
        '.woff': 'empty',
        '.woff2': 'empty',
      },
    });

    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/app.js' || url.pathname === '/app.css') {
        const ext = url.pathname.endsWith('.js') ? '.js' : '.css';
        response.setHeader('Content-Type', ext === '.js' ? 'text/javascript' : 'text/css');
        response.end(bundle.outputFiles.find((file) => file.path.endsWith(ext))!.contents);
        return;
      }
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;

    for (const scale of [1, 1.25, 1.5]) {
      const context = await browser.newContext({
        viewport: { width: 1960, height: 900 },
        deviceScaleFactor: scale,
      });
      const page = await context.newPage();

      // 1. Solo chat across compact, tight, medium, threshold, and wide widths (with/without call-audience)
      for (const audience of [false, true]) {
        for (const layoutTargetWidth of [960, 961, 1094, 1100, 1364, 1600, 1920]) {
          const outerWidth = layoutTargetWidth + (audience ? 56 : 0);
          await page.goto(`${base}/?mode=solo&tasks=1&audience=${audience ? 1 : 0}&width=${outerWidth}`);
          await page.waitForSelector('.native-subagent-layout');

          const metrics = await page.evaluate(() => {
            const layout = document.querySelector<HTMLElement>('.native-subagent-layout')!;
            const rail = document.querySelector<HTMLElement>('.native-subagent-rail');
            const card = document.querySelector<HTMLElement>('.native-subagent-card');
            const body = document.querySelector<HTMLElement>('[data-testid="body-col"]')!;
            const head = document.querySelector<HTMLElement>('[data-testid="header-col"]')!;
            const foot = document.querySelector<HTMLElement>('[data-testid="foot-col"]')!;
            const jump = document.querySelector<HTMLElement>('[data-testid="jump-btn"]')!;
            const layoutRect = layout.getBoundingClientRect();
            const cardRect = card && !rail?.hidden ? card.getBoundingClientRect() : null;
            const hitBelowCard = cardRect
              ? document.elementFromPoint(cardRect.left + cardRect.width / 2, cardRect.bottom + 80)?.className ?? null
              : null;
            return {
              compact: layout.dataset.compact,
              layoutRect: { left: layoutRect.left, right: layoutRect.right, width: layoutRect.width },
              bodyRect: { left: body.getBoundingClientRect().left, right: body.getBoundingClientRect().right },
              headRect: { left: head.getBoundingClientRect().left, right: head.getBoundingClientRect().right },
              footRect: { left: foot.getBoundingClientRect().left, right: foot.getBoundingClientRect().right },
              jumpCenter: jump.getBoundingClientRect().left + jump.getBoundingClientRect().width / 2,
              cardRect: cardRect
                ? { left: cardRect.left, right: cardRect.right, width: cardRect.width, top: cardRect.top }
                : null,
              hitBelowCard,
            };
          });

          if (layoutTargetWidth <= 960) {
            assert.equal(metrics.compact, 'true');
            assert.equal(metrics.cardRect, null);
            continue;
          }

          assert.equal(metrics.compact, 'false', `scale=${scale} width=${layoutTargetWidth}`);
          assert.ok(metrics.cardRect, `card should be visible at width=${layoutTargetWidth}`);

          // Header, body, and composer align vertically on the exact same column.
          assert.ok(Math.abs(metrics.headRect.left - metrics.bodyRect.left) <= 1.2);
          assert.ok(Math.abs(metrics.footRect.left - metrics.bodyRect.left) <= 1.2);
          assert.ok(Math.abs(metrics.headRect.right - metrics.bodyRect.right) <= 1.2);
          assert.ok(Math.abs(metrics.footRect.right - metrics.bodyRect.right) <= 1.2);

          // Gap between chat column and subagent card is anchored at 24px.
          const gap = metrics.cardRect.left - metrics.bodyRect.right;
          assert.ok(Math.abs(gap - 24) <= 1.5, `expected ~24px gap at width=${layoutTargetWidth} (scale=${scale}), got ${gap}`);

          // Card never collides with the 12px scrollbar + 14px outer breathing space.
          const rightToEdge = metrics.layoutRect.right - metrics.cardRect.right;
          assert.ok(
            rightToEdge >= 12 + 14 - 1.5,
            `expected >=26px from card right to layout right at width=${layoutTargetWidth}, got ${rightToEdge}`,
          );

          // Jump-to-bottom button stays centered under the chat column.
          const bodyCenter = (metrics.bodyRect.left + metrics.bodyRect.right) / 2;
          assert.ok(
            Math.abs(metrics.jumpCenter - bodyCenter) <= 1.5,
            `jump button center ${metrics.jumpCenter} drifted from body center ${bodyCenter} at width=${layoutTargetWidth}`,
          );

          // Empty area below the card passes pointer/wheel events through to the chat log.
          assert.notEqual(metrics.hitBelowCard, 'native-subagent-rail');

          // Wide screens keep the chat column completely stationary compared to tasks=0.
          if (scale === 1 && !audience && layoutTargetWidth === 1600) {
            await page.goto(`${base}/?mode=solo&tasks=0&audience=0&width=1600`);
            const noTaskLeft = await page.evaluate(
              () => document.querySelector<HTMLElement>('[data-testid="body-col"]')!.getBoundingClientRect().left,
            );
            assert.ok(
              Math.abs(noTaskLeft - metrics.bodyRect.left) <= 1,
              `wide screen should have zero shift: tasks=0 left=${noTaskLeft}, tasks=1 left=${metrics.bodyRect.left}`,
            );
          }
        }
      }

      // 2. Empty solo conversation greeting stays vertically centered and aligned with rail.
      if (scale === 1) {
        await page.goto(`${base}/?mode=solo&tasks=1&empty=1&width=1600`);
        const emptyMetrics = await page.evaluate(() => {
          const log = document.querySelector<HTMLElement>('[data-testid="scroll-log"]')!.getBoundingClientRect();
          const body = document.querySelector<HTMLElement>('[data-testid="body-col"]')!.getBoundingClientRect();
          const card = document.querySelector<HTMLElement>('.native-subagent-card')!.getBoundingClientRect();
          return {
            bodyMidY: (body.top + body.bottom) / 2,
            logMidY: (log.top + log.bottom) / 2,
            gap: card.left - body.right,
          };
        });
        assert.ok(Math.abs(emptyMetrics.gap - 24) <= 1.5);
        assert.ok(Math.abs(emptyMetrics.bodyMidY - emptyMetrics.logMidY) < 80);
      }

      // 3. Team chat aligns header, notices, transcript, composer, jump button, and rail.
      for (const width of [961, 1100, 1364, 1600]) {
        await page.goto(`${base}/?mode=team&tasks=1&width=${width}`);
        await page.waitForSelector('.native-subagent-card');
        const teamMetrics = await page.evaluate(() => {
          const notice = document.querySelector<HTMLElement>('[data-testid="team-notice"]')!.getBoundingClientRect();
          const head = document.querySelector<HTMLElement>('[data-testid="header-col"]')!.getBoundingClientRect();
          const body = document.querySelector<HTMLElement>('[data-testid="body-col"]')!.getBoundingClientRect();
          const foot = document.querySelector<HTMLElement>('[data-testid="foot-col"]')!.getBoundingClientRect();
          const jump = document.querySelector<HTMLElement>('[data-testid="jump-btn"]')!.getBoundingClientRect();
          const card = document.querySelector<HTMLElement>('.native-subagent-card')!.getBoundingClientRect();
          return {
            noticeLeft: notice.left,
            headLeft: head.left,
            bodyLeft: body.left,
            bodyRight: body.right,
            footLeft: foot.left,
            jumpCenter: jump.left + jump.width / 2,
            cardLeft: card.left,
          };
        });
        assert.ok(Math.abs(teamMetrics.headLeft - teamMetrics.bodyLeft) <= 1.5, `team head mismatch at ${width}`);
        assert.ok(Math.abs(teamMetrics.noticeLeft - teamMetrics.bodyLeft) <= 1.5, `team notice mismatch at ${width}`);
        assert.ok(Math.abs(teamMetrics.footLeft - teamMetrics.bodyLeft) <= 1.5, `team composer mismatch at ${width}`);
        assert.ok(Math.abs((teamMetrics.cardLeft - teamMetrics.bodyRight) - 24) <= 1.5, `team rail gap mismatch at ${width}`);
        const teamCenter = (teamMetrics.bodyLeft + teamMetrics.bodyRight) / 2;
        assert.ok(Math.abs(teamMetrics.jumpCenter - teamCenter) <= 1.5, `team jump mismatch at ${width}`);
      }

      await context.close();
    }
  },
);
