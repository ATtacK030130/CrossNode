import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test(
  'Sidebar conversation status indicators occupy the trailing menu slot at rest and yield to "..." on hover, open menu, or keyboard focus',
  { skip: process.platform !== 'win32', timeout: 60000 },
  async (t) => {
    const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { ConversationTree } from ${JSON.stringify(src + '/ui-conversation-tree.tsx')};
          import { ConversationStatus, type ConversationStatusState } from ${JSON.stringify(src + '/ui-conversation-status.tsx')};
          import { ProviderMark } from ${JSON.stringify(src + '/ui-provider-mark.tsx')};
          import { ScrollingTitle } from ${JSON.stringify(src + '/ui-scrolling-title.tsx')};
          import ${JSON.stringify(src + '/styles.css')};
          import ${JSON.stringify(src + '/styles-theme.css')};
          import ${JSON.stringify(src + '/styles-chat.css')};
          import ${JSON.stringify(src + '/styles-redesign.css')};
          import ${JSON.stringify(src + '/styles-project-folders.css')};
          import ${JSON.stringify(src + '/styles-conversation-lifecycle.css')};

          type Row = {
            id: string;
            kind: 'agent';
            created_at: string;
            value: {
              id: string;
              title: string;
              created_at: string;
              updated_at: string;
              fork_root_id?: string | null;
              fork_parent_id?: string | null;
              status: ConversationStatusState;
            };
          };

          const entries: Row[] = [
            {
              id: 'running-selected',
              kind: 'agent',
              created_at: '2026-11-22T05:05:00.000Z',
              value: {
                id: 'running-selected',
                title: '当前选中且正在运行的长标题对话用于检验无抖动对齐',
                created_at: '2026-11-22T05:05:00.000Z',
                updated_at: '2026-11-22T05:05:00.000Z',
                status: 'working',
              },
            },
            {
              id: 'running-unselected',
              kind: 'agent',
              created_at: '2026-11-22T05:04:00.000Z',
              value: {
                id: 'running-unselected',
                title: '在屏幕上打印 1-100',
                created_at: '2026-11-22T05:04:00.000Z',
                updated_at: '2026-11-22T05:04:00.000Z',
                status: 'working',
              },
            },
            {
              id: 'unread-row',
              kind: 'agent',
              created_at: '2026-11-22T05:03:00.000Z',
              value: {
                id: 'unread-row',
                title: '已完成未读对话',
                created_at: '2026-11-22T05:03:00.000Z',
                updated_at: '2026-11-22T05:03:00.000Z',
                status: 'unread',
              },
            },
            {
              id: 'attention-row',
              kind: 'agent',
              created_at: '2026-11-22T05:02:00.000Z',
              value: {
                id: 'attention-row',
                title: '需要审批的对话',
                created_at: '2026-11-22T05:02:00.000Z',
                updated_at: '2026-11-22T05:02:00.000Z',
                status: 'attention',
              },
            },
            {
              id: 'idle-row',
              kind: 'agent',
              created_at: '2026-11-22T05:01:00.000Z',
              value: {
                id: 'idle-row',
                title: '老5区 Claude CLI 重新登录',
                created_at: '2026-11-22T05:01:00.000Z',
                updated_at: '2026-11-22T05:01:00.000Z',
                status: 'idle',
              },
            },
            {
              id: 'parent-running',
              kind: 'agent',
              created_at: '2026-11-22T05:00:00.000Z',
              value: {
                id: 'parent-running',
                title: '带分支的运行中父会话标题测试',
                created_at: '2026-11-22T05:00:00.000Z',
                updated_at: '2026-11-22T05:00:00.000Z',
                status: 'working',
              },
            },
            {
              id: 'child-idle',
              kind: 'agent',
              created_at: '2026-11-22T05:00:30.000Z',
              value: {
                id: 'child-idle',
                title: '带分支的运行中父会话标题测试 (fork)',
                created_at: '2026-11-22T05:00:30.000Z',
                updated_at: '2026-11-22T05:00:30.000Z',
                fork_root_id: 'parent-running',
                fork_parent_id: 'parent-running',
                status: 'idle',
              },
            },
          ];

          function Harness() {
            const [selectedId, setSelectedId] = useState('running-selected');
            const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
            return (
              <div style={{ display: 'flex', gap: 24, padding: 20 }}>
                <div className="workspace-conversation-list" style={{ width: 248, marginTop: 0 }}>
                  <aside className="chat-list">
                    <div className="chat-list-body chat-folders">
                      <ConversationTree
                        entries={entries}
                        selectedId={selectedId}
                        sort="created"
                        menuOpenId={menuOpenId}
                        onOpenMenu={(entry) =>
                          setMenuOpenId((prev) => (prev === entry.id ? null : entry.id))
                        }
                      >
                        {(entry) => (
                          <button
                            key={entry.id}
                            type="button"
                            className="li"
                            aria-selected={selectedId === entry.id}
                            data-menu-open={menuOpenId === entry.id ? 'true' : undefined}
                            onClick={() => {
                              setSelectedId(entry.id);
                              setMenuOpenId(null);
                            }}
                          >
                            <span className="top">
                              <ProviderMark provider="claude" size={14} />
                              <ScrollingTitle text={entry.value.title}>{entry.value.title}</ScrollingTitle>
                              <ConversationStatus state={entry.value.status} />
                            </span>
                          </button>
                        )}
                      </ConversationTree>
                    </div>
                  </aside>
                </div>
                <button id="outside-target" type="button">Outside</button>
              </div>
            );
          }

          createRoot(document.getElementById('root')!).render(<Harness />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      format: 'esm',
      platform: 'browser',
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

    const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(js);
      } else if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html lang="zh-CN" data-locale="zh-CN" data-theme="light"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
        );
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    t.after(async () => {
      await browser.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });

    const page = await browser.newPage({ viewport: { width: 960, height: 700 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    await page.goto(baseUrl);
    await page.locator('.chat-tree-row').first().waitFor();

    const rowOf = (id: string) =>
      page.locator('.chat-tree-row', { has: page.locator(`[data-conversation-id="${id}"]`) });

    const inspectRow = async (id: string) =>
      rowOf(id).evaluate((row) => {
        const more = row.querySelector<HTMLElement>('.chat-row-more');
        const slot = row.querySelector<HTMLElement>('.cs-slot');
        const toggle = row.querySelector<HTMLElement>('.chat-tree-toggle');
        const title = row.querySelector<HTMLElement>('.chat-title');
        const rect = (el: HTMLElement | null) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, cx: r.x + r.width / 2 };
        };
        const style = (el: HTMLElement | null) => {
          if (!el) return null;
          const s = getComputedStyle(el);
          return { opacity: Number(s.opacity), pointerEvents: s.pointerEvents };
        };
        return {
          more: style(more),
          moreRect: rect(more),
          slot: style(slot),
          slotRect: rect(slot),
          toggleRect: rect(toggle),
          titleWidth: title?.getBoundingClientRect().width ?? 0,
        };
      });

    // Wait for initial transition settle
    await page.waitForTimeout(200);

    // 1. Selected running row at rest: status visible, "..." hidden, exact same slot box
    const runningSelectedRest = await inspectRow('running-selected');
    assert.equal(runningSelectedRest.slot?.opacity, 1);
    assert.equal(runningSelectedRest.more?.opacity, 0);
    assert.equal(runningSelectedRest.more?.pointerEvents, 'none');
    assert.ok(runningSelectedRest.slotRect && runningSelectedRest.moreRect);
    assert.ok(Math.abs(runningSelectedRest.slotRect.x - runningSelectedRest.moreRect.x) <= 0.5);
    assert.ok(Math.abs(runningSelectedRest.slotRect.y - runningSelectedRest.moreRect.y) <= 0.5);
    assert.ok(Math.abs(runningSelectedRest.slotRect.width - runningSelectedRest.moreRect.width) <= 0.5);

    // 2. Unselected working, unread, attention rows align their status slots on the exact same X axis
    const runningUnselectedRest = await inspectRow('running-unselected');
    const unreadRest = await inspectRow('unread-row');
    const attentionRest = await inspectRow('attention-row');
    for (const [label, state] of [
      ['running-unselected', runningUnselectedRest],
      ['unread-row', unreadRest],
      ['attention-row', attentionRest],
    ] as const) {
      assert.equal(state.slot?.opacity, 1, `${label} shows status at rest`);
      assert.equal(state.more?.opacity, 0, `${label} hides "..." at rest`);
      assert.ok(
        Math.abs((state.slotRect?.cx ?? 0) - runningSelectedRest.moreRect.cx) <= 0.5,
        `${label} status aligns with "..." center X`,
      );
    }

    // 3. Hovering selected running row swaps status -> "..." in place with zero title width shift
    await rowOf('running-selected').hover();
    await page.waitForTimeout(220);
    const runningSelectedHover = await inspectRow('running-selected');
    assert.equal(runningSelectedHover.slot?.opacity, 0);
    assert.equal(runningSelectedHover.more?.opacity, 1);
    assert.equal(runningSelectedHover.more?.pointerEvents, 'auto');
    assert.ok(
      Math.abs(runningSelectedHover.titleWidth - runningSelectedRest.titleWidth) <= 0.5,
      'title width does not shift on hover',
    );

    // 4. Opening menu via "..." keeps "..." visible and status hidden even after mouse leaves row
    await rowOf('running-selected').locator('.chat-row-more').click();
    await page.locator('#outside-target').hover();
    await page.waitForTimeout(220);
    const runningMenuOpen = await inspectRow('running-selected');
    assert.equal(runningMenuOpen.slot?.opacity, 0);
    assert.equal(runningMenuOpen.more?.opacity, 1);

    // Clicking the running row (giving <button class="li"> DOM focus) and moving cursor away still shows status, not "..."
    await rowOf('running-selected').locator('.li').click();
    await page.locator('#outside-target').hover();
    await page.waitForTimeout(220);
    const runningClickedFocused = await inspectRow('running-selected');
    assert.equal(runningClickedFocused.slot?.opacity, 1, 'focused selected running row shows status after mouse leaves');
    assert.equal(runningClickedFocused.more?.opacity, 0, 'focused selected running row hides "..." after mouse leaves');

    // 5. Clicking idle row selects it: idle selected row still displays "..." at rest aligned on the same X axis
    await rowOf('idle-row').locator('.li').click();
    await page.locator('#outside-target').click();
    await page.waitForTimeout(220);
    const idleSelectedRest = await inspectRow('idle-row');
    assert.equal(idleSelectedRest.slot, null);
    assert.ok((idleSelectedRest.more?.opacity ?? 0) >= 0.7);
    assert.equal(idleSelectedRest.more?.pointerEvents, 'auto');
    assert.ok(Math.abs((idleSelectedRest.moreRect?.cx ?? 0) - runningSelectedRest.moreRect.cx) <= 0.5);

    // 6. Parent row with fork children + running status: toggle chevron stays clear of status and never jumps on hover
    const parentRest = await inspectRow('parent-running');
    assert.equal(parentRest.slot?.opacity, 1);
    assert.equal(parentRest.more?.opacity, 0);
    assert.ok(parentRest.toggleRect && parentRest.slotRect);
    assert.ok(
      parentRest.toggleRect.right <= parentRest.slotRect.x + 0.5,
      'fork chevron does not overlap status slot',
    );
    await rowOf('parent-running').hover();
    await page.waitForTimeout(220);
    const parentHover = await inspectRow('parent-running');
    assert.equal(parentHover.slot?.opacity, 0);
    assert.equal(parentHover.more?.opacity, 1);
    assert.ok(
      Math.abs((parentHover.toggleRect?.x ?? 0) - parentRest.toggleRect.x) <= 0.5,
      'fork chevron stays steady on hover',
    );
    assert.ok(
      Math.abs(parentHover.titleWidth - parentRest.titleWidth) <= 0.5,
      'fork parent title width stays steady on hover',
    );

    // 7. Keyboard focus (:focus-visible) on "..." of a running row reveals "..." and hides status
    await page.locator('#outside-target').hover();
    await rowOf('running-unselected').locator('.li').focus();
    await page.keyboard.press('Tab');
    await page.waitForTimeout(220);
    const keyboardMore = await inspectRow('running-unselected');
    assert.equal(keyboardMore.slot?.opacity, 0, 'keyboard focus on "..." hides status');
    assert.equal(keyboardMore.more?.opacity, 1, 'keyboard focus on "..." reveals "..."');

    assert.deepEqual(errors, []);
  },
);
