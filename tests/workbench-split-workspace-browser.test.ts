import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import {
  ensurePrimaryPane,
  insertConversationAtDrop,
  openInSplitPane,
  resolveSplitDropTarget,
  createEmptySplitWorkspaceState,
} from '../packages/workbench/src/lib-split-workspace.ts';

test(
  'Option A paper cards: 50px 2-tier header, 8px card gaps, floating focus shadow, ghost unfocused input, and 3-pane top-wide/bottom-wide layouts',
  { timeout: 30000 },
  async (t) => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-chat.css')};
          import ${JSON.stringify(source + '/styles-team-strip.css')};
          import ${JSON.stringify(source + '/styles-claude-account.css')};
          import ${JSON.stringify(source + '/styles-conversation-tree.css')};
          import ${JSON.stringify(source + '/styles-turn-navigator.css')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          import ${JSON.stringify(source + '/styles-split-workspace.css')};
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      platform: 'browser',
      format: 'esm',
    });

    const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body style="margin:0"><div id="root"></div></body></html>',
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

    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(() => browser.close());

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);

    // Render 3-pane top-wide (1 over 2) with Option A Paper Cards inside real .chat-page cascade
    await page.evaluate(() => {
      const renderPane = (
        index: number,
        focused: boolean,
        style: string,
        title: string,
        agent: string,
      ) => `
        <div class="split-pane-cell" data-pane-id="pane-${index}" data-split="1" data-focused="${focused ? '1' : '0'}" style="${style}">
          <div class="call-audience-layout" data-split-pane="1" data-split-focused="${focused ? '1' : '0'}">
            <section class="panel chat-pane" style="height:100%;">
              <header class="solo-chat-header" data-split-header="1" data-titlebar-hosted="true">
                <section class="team-strip solo-agent-strip solo-agent-strip-compact" data-compact="1">
                  <div class="ts-track"><div class="ts-members">
                    <div class="ts-seat solo-agent-seat" data-state="working">
                      <span class="ts-avatar"><span class="ts-figure"><svg viewBox="0 0 32 32" width="32" height="32"></svg></span></span>
                      <span class="ts-seat-copy">
                        <span class="ts-name"><b>${title}</b></span>
                        <span class="split-pane-meta"><span class="split-pane-agent-sub">${agent}</span><span class="split-pane-meta-sep">·</span><span class="split-pane-model-sub">Opus</span></span>
                      </span>
                      <span class="ts-state" data-tone="active"><i></i><span class="ts-state-text">工作中</span></span>
                      <span class="solo-agent-pane-actions">
                        <span class="split-pane-kbd">⌃${index}</span>
                        <button type="button" class="split-pane-action-btn split-pane-hover-action">⤢</button>
                        <button type="button" class="split-pane-action-btn split-pane-hover-action">×</button>
                      </span>
                    </div>
                  </div></div>
                </section>
              </header>
              <div class="chat-log"><div class="chat-column stack"><p>Message stream ${index}</p></div></div>
              <div class="turn-nav-anchor"><div class="turn-nav-shell">•</div></div>
              <button type="button" class="chat-jump">↓</button>
              <div class="chat-foot">
                <form class="chat-composer chat-composer-split" data-unfocused-hidden="${focused ? '' : '1'}">
                  ${focused ? '' : '<div class="chat-composer-ghost"><span class="chat-composer-ghost-text">继续对话…</span><span class="chat-composer-ghost-key">↵</span></div>'}
                  <div class="chat-composer-full" ${focused ? '' : 'hidden'}>
                    <textarea class="chat-input">draft ${index}</textarea>
                  </div>
                </form>
              </div>
            </section>
          </div>
        </div>
      `;

      document.getElementById('root')!.innerHTML = `
        <div class="chat-page" style="display:flex;width:1440px;height:900px;">
          <aside class="chat-list" style="width:240px;flex:0 0 240px;border-right:1px solid var(--line);">
            <div class="chat-conversation-tree">
              <div class="chat-tree-row" data-row="open" data-has-menu="1" data-has-split="1" data-selected="1">
                <div class="list chat-tree-row-content">
                  <button type="button" class="li" aria-selected="true" data-split-open="1">
                    <span class="top"><b>Review PR</b><span class="chat-split-badge" data-focused="1">1</span></span>
                  </button>
                </div>
                <div class="chat-row-actions">
                  <button type="button" class="chat-row-split-btn" tabindex="-1">S</button>
                  <button type="button" class="chat-row-more">…</button>
                </div>
              </div>
              <div class="chat-tree-row" data-row="closed" data-has-menu="1" data-has-split="1">
                <div class="list chat-tree-row-content">
                  <button type="button" class="li">
                    <span class="top"><b>Another chat</b></span>
                  </button>
                </div>
                <div class="chat-row-actions">
                  <button type="button" class="chat-row-split-btn" tabindex="-1">S</button>
                  <button type="button" class="chat-row-more">…</button>
                </div>
              </div>
            </div>
          </aside>
          <div class="split-workspace-shell" data-split="1" data-pane-count="3" data-three-variant="top-wide" style="flex:1 1 0;">
            <div class="split-workspace-stage" style="--split-col:50%;--split-row:50%;--split-bottom-col:50%;">
              ${renderPane(1, true, 'left:0%;top:0%;width:100%;height:calc(var(--split-row) - var(--split-gap) / 2);', 'Review PR', 'Antigravity')}
              ${renderPane(2, false, 'left:0%;top:calc(var(--split-row) + var(--split-gap) / 2);width:calc(var(--split-bottom-col) - var(--split-gap) / 2);height:calc(100% - var(--split-row) - var(--split-gap) / 2);', 'Fix auth', 'Codex')}
              ${renderPane(3, false, 'left:calc(var(--split-bottom-col) + var(--split-gap) / 2);top:calc(var(--split-row) + var(--split-gap) / 2);width:calc(100% - var(--split-bottom-col) - var(--split-gap) / 2);height:calc(100% - var(--split-row) - var(--split-gap) / 2);', 'Design UI', 'Claude')}
              <div class="split-resizer split-resizer-row" style="left:0%;top:var(--split-row);width:100%;"></div>
              <div class="split-resizer split-resizer-col" style="left:var(--split-bottom-col);top:calc(var(--split-row) + var(--split-gap) / 2);height:calc(100% - var(--split-row) - var(--split-gap) / 2);"></div>
            </div>
          </div>
        </div>
      `;
    });

    const metrics = await page.evaluate(() => {
      const stage = document.querySelector('.split-workspace-stage')!.getBoundingClientRect();
      const panes = Array.from(document.querySelectorAll('.split-pane-cell')).map((el) => {
        const rect = el.getBoundingClientRect();
        const cellStyle = getComputedStyle(el);
        const headerEl = el.querySelector('.solo-chat-header')!;
        const headerRect = headerEl.getBoundingClientRect();
        const headerStyle = getComputedStyle(headerEl);
        const logRect = el.querySelector('.chat-log')!.getBoundingClientRect();
        const avatar = el.querySelector('.ts-avatar')!.getBoundingClientRect();
        const ghost = el.querySelector('.chat-composer-ghost');
        const ghostRect = ghost?.getBoundingClientRect() ?? null;
        const turnNavStyle = getComputedStyle(el.querySelector('.turn-nav-anchor')!);
        const textareaPresent = Boolean(el.querySelector('textarea.chat-input'));
        return {
          left: Math.round(rect.left - stage.left),
          top: Math.round(rect.top - stage.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          borderRadius: cellStyle.borderRadius,
          boxShadow: cellStyle.boxShadow,
          headerWidth: Math.round(headerRect.width),
          headerHeight: Math.round(headerRect.height),
          headerPosition: headerStyle.position,
          headerBottom: Math.round(headerRect.bottom),
          logTop: Math.round(logRect.top),
          avatarWidth: Math.round(avatar.width),
          avatarHeight: Math.round(avatar.height),
          ghostHeight: ghostRect ? Math.round(ghostRect.height) : 0,
          turnNavOpacity: Number(turnNavStyle.opacity),
          textareaPresent,
        };
      });
      return { stageWidth: Math.round(stage.width), stageHeight: Math.round(stage.height), panes };
    });

    assert.equal(metrics.panes.length, 3);
    // Top-wide geometry (1 over 2) with 8px gap
    assert.ok(Math.abs(metrics.panes[0].width - metrics.stageWidth) <= 2);
    const rowGap = metrics.panes[1].top - (metrics.panes[0].top + metrics.panes[0].height);
    const colGap = metrics.panes[2].left - (metrics.panes[1].left + metrics.panes[1].width);
    assert.equal(rowGap, 8);
    assert.equal(colGap, 8);

    // Paper card styling: 12px radius, 50px 2-tier docked header, 32px avatar, no bleed-through
    for (const p of metrics.panes) {
      assert.equal(p.borderRadius, '12px');
      assert.equal(p.headerPosition, 'relative');
      assert.equal(p.headerHeight, 50);
      assert.ok(Math.abs(p.headerWidth - p.width) <= 2);
      assert.ok(p.logTop >= p.headerBottom - 1);
      assert.equal(p.avatarWidth, 32);
      assert.equal(p.avatarHeight, 32);
      assert.equal(p.textareaPresent, true);
    }

    // Focused card has distinct elevation shadow vs flat unfocused cards
    assert.notEqual(metrics.panes[0].boxShadow, metrics.panes[1].boxShadow);
    // Unfocused cards render 34px ghost composer & hide turn-nav
    assert.equal(metrics.panes[0].ghostHeight, 0);
    assert.equal(metrics.panes[0].turnNavOpacity, 1);
    assert.equal(metrics.panes[1].ghostHeight, 34);
    assert.equal(metrics.panes[1].turnNavOpacity, 0);
    assert.equal(metrics.panes[2].ghostHeight, 34);
    assert.equal(metrics.panes[2].turnNavOpacity, 0);

    // Verify top-wide 3 -> 4 split-top-left drop target against real DOM geometry
    const stageRect = await page.evaluate(() => {
      const r = document.querySelector('.split-workspace-stage')!.getBoundingClientRect();
      const paneRects = Array.from(document.querySelectorAll('.split-pane-cell')).map((el) => {
        const pr = el.getBoundingClientRect();
        return {
          paneId: el.getAttribute('data-pane-id')!,
          rect: { left: pr.left, top: pr.top, width: pr.width, height: pr.height },
        };
      });
      return {
        containerRect: { left: r.left, top: r.top, width: r.width, height: r.height },
        paneRects,
      };
    });
    let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'proj-a', 'c1');
    state = openInSplitPane(state, 'proj-a', 'c2', 4);
    state = insertConversationAtDrop(
      state,
      { kind: 'split-top', previewRect: { left: 0, top: 0, width: 1, height: 0.5 } },
      'proj-b',
      'c3',
      4,
    );
    assert.equal(state.threePaneVariant, 'top-wide');
    const dropTopLeft = resolveSplitDropTarget({
      panes: [
        { ...state.panes[0], id: 'pane-1' },
        { ...state.panes[1], id: 'pane-2' },
        { ...state.panes[2], id: 'pane-3' },
      ],
      containerRect: stageRect.containerRect,
      paneRects: stageRect.paneRects,
      point: {
        x: stageRect.containerRect.left + stageRect.containerRect.width * 0.1,
        y: stageRect.containerRect.top + stageRect.containerRect.height * 0.25,
      },
      maxPanes: 4,
      threePaneVariant: 'top-wide',
    });
    assert.equal(dropTopLeft?.kind, 'split-top-left');
  },
);

test(
  'split-pane model menu and effort popovers portal above cards, align to triggers across all panes, and clear the titlebar',
  { timeout: 30000 },
  async (t) => {
    const source = path.resolve('packages/workbench/src').replaceAll('\\', '/');
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import ${JSON.stringify(source + '/styles.css')};
          import ${JSON.stringify(source + '/styles-theme.css')};
          import ${JSON.stringify(source + '/styles-titlebar.css')};
          import ${JSON.stringify(source + '/styles-chat.css')};
          import ${JSON.stringify(source + '/styles-redesign.css')};
          import ${JSON.stringify(source + '/styles-split-workspace.css')};
          import { MenuButton } from ${JSON.stringify(source + '/ui-menu.tsx')};
          import { EffortControl } from ${JSON.stringify(source + '/ui-effort-slider.tsx')};
          import { AntigravityEffortControl } from ${JSON.stringify(source + '/ui-antigravity-effort.tsx')};
          import { ClaudeEffortControl } from ${JSON.stringify(source + '/ui-claude-effort.tsx')};

          const STOPS = [
            { id: 'low', label: 'Low', description: 'Quick' },
            { id: 'medium', label: 'Medium', description: 'Balanced' },
            { id: 'high', label: 'High', description: 'Deep' },
            { id: 'max', label: 'Max', description: 'Thorough' },
          ];

          function PaneComposer({ paneId, effortKind }: { paneId: string; effortKind: 'plain' | 'antigravity' | 'claude' }) {
            const [model, setModel] = useState('Gemini 4 Neon');
            const [effort, setEffort] = useState<string | null>('high');
            return (
              <div className="chat-composer-toolbar" data-test-pane={paneId} style={{ justifyContent: 'flex-end', width: '100%' }}>
                <div className="chat-composer-end">
                  <span className="model-effort-pair">
                    <MenuButton
                      title={'Model ' + paneId}
                      label={model}
                      align="end"
                      menuClassName="menu-pop-model"
                      sections={[
                        {
                          id: 'models',
                          items: [
                            { id: 'm1', label: 'Gemini 4 Neon', checked: model === 'Gemini 4 Neon', onSelect: () => setModel('Gemini 4 Neon') },
                            { id: 'm2', label: 'Gemini 4 Carbon', checked: model === 'Gemini 4 Carbon', onSelect: () => setModel('Gemini 4 Carbon') },
                            { id: 'm3', label: 'Claude Opus', checked: model === 'Claude Opus', onSelect: () => setModel('Claude Opus') },
                          ],
                        },
                      ]}
                    />
                    {effortKind === 'antigravity' ? (
                      <AntigravityEffortControl
                        stops={STOPS}
                        value={effort}
                        defaultEffort="high"
                        labelOf={(id) => id}
                        modelName={model}
                        onChange={setEffort}
                      />
                    ) : effortKind === 'claude' ? (
                      <ClaudeEffortControl
                        stops={STOPS}
                        value={effort}
                        defaultEffort="high"
                        labelOf={(id) => id}
                        modelName={model}
                        onChange={setEffort}
                      />
                    ) : (
                      <EffortControl
                        stops={STOPS}
                        value={effort}
                        defaultEffort="high"
                        labelOf={(id) => id}
                        modelName={model}
                        onChange={setEffort}
                      />
                    )}
                  </span>
                </div>
              </div>
            );
          }

          function App() {
            const [hiddenPane, setHiddenPane] = useState<string | null>(null);
            (window as unknown as { __hidePane?: (id: string | null) => void }).__hidePane = setHiddenPane;
            const panes = [
              { id: 'top', effortKind: 'antigravity' as const, style: { left: '0%', top: '0%', width: '100%', height: 'calc(var(--split-row) - var(--split-gap) / 2)' } },
              { id: 'bottom-left', effortKind: 'plain' as const, style: { left: '0%', top: 'calc(var(--split-row) + var(--split-gap) / 2)', width: 'calc(var(--split-bottom-col) - var(--split-gap) / 2)', height: 'calc(100% - var(--split-row) - var(--split-gap) / 2)' } },
              { id: 'bottom-right', effortKind: 'claude' as const, style: { left: 'calc(var(--split-bottom-col) + var(--split-gap) / 2)', top: 'calc(var(--split-row) + var(--split-gap) / 2)', width: 'calc(100% - var(--split-bottom-col) - var(--split-gap) / 2)', height: 'calc(100% - var(--split-row) - var(--split-gap) / 2)' } },
            ];
            return (
              <div className="app" style={{ display: 'grid', width: '1440px', height: '900px' }}>
                <header className="app-titlebar">Titlebar</header>
                <aside className="chat-list" style={{ width: '248px', borderRight: '1px solid var(--line)' }}>Sidebar</aside>
                <div className="split-workspace-shell" data-split="1" data-pane-count="3" data-three-variant="top-wide">
                  <div className="split-workspace-stage" style={{ '--split-col': '50%', '--split-row': '46%', '--split-bottom-col': '50%' } as React.CSSProperties}>
                    {panes.map((p) => (
                      <div key={p.id} className="split-pane-cell" data-pane-id={p.id} data-split="1" data-focused="1" style={p.style}>
                        <section className="panel chat-pane" style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: '12px' }}>
                          <div className="chat-composer-full" hidden={hiddenPane === p.id}>
                            <PaneComposer paneId={p.id} effortKind={p.effortKind} />
                          </div>
                        </section>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          }

          createRoot(document.getElementById('root')!).render(<App />);
        `,
      },
      bundle: true,
      write: false,
      outdir: 'memory',
      platform: 'browser',
      format: 'esm',
    });

    const js = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.contents;
    const css = bundle.outputFiles.find((file) => file.path.endsWith('.css'))!.contents;
    const server = createServer((req, res) => {
      if (req.url === '/app.css') {
        res.setHeader('Content-Type', 'text/css');
        res.end(css);
      } else if (req.url === '/app.js') {
        res.setHeader('Content-Type', 'application/javascript');
        res.end(js);
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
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

    const browser = await chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      headless: true,
    });
    t.after(() => browser.close());

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto('http://127.0.0.1:' + (server.address() as { port: number }).port);
    await page.waitForSelector('[data-test-pane="bottom-right"] .menu-trigger');

    // 1. Model menu in every split pane (top, bottom-left, bottom-right)
    for (const paneId of ['top', 'bottom-left', 'bottom-right']) {
      const trigger = page.locator(`[data-test-pane="${paneId}"] .menu-trigger`);
      await trigger.click();
      const pop = page.locator('body > .menu-pop');
      await pop.waitFor({ state: 'visible' });
      const geom = await page.evaluate((id) => {
        const tRect = document.querySelector(`[data-test-pane="${id}"] .menu-trigger`)!.getBoundingClientRect();
        const pEl = document.querySelector('body > .menu-pop')!;
        const pRect = pEl.getBoundingClientRect();
        const barRect = document.querySelector('.app-titlebar')!.getBoundingClientRect();
        const hit = document.elementFromPoint(pRect.left + pRect.width / 2, pRect.top + 20);
        return {
          inBody: pEl.parentElement === document.body,
          triggerRight: tRect.right,
          popLeft: pRect.left,
          popRight: pRect.right,
          popTop: pRect.top,
          popBottom: pRect.bottom,
          popWidth: pRect.width,
          barBottom: barRect.bottom,
          hitInsideMenu: Boolean(hit && pEl.contains(hit)),
        };
      }, paneId);
      assert.equal(geom.inBody, true, `${paneId}: menu-pop must be portaled to document.body`);
      assert.equal(geom.hitInsideMenu, true, `${paneId}: menu-pop must be clickable and unclipped`);
      assert.ok(geom.popWidth >= 200, `${paneId}: menu-pop must not be clipped horizontally`);
      assert.ok(geom.popLeft >= 8 && geom.popRight <= 1432, `${paneId}: menu-pop must stay in viewport`);
      assert.ok(geom.popTop >= geom.barBottom, `${paneId}: menu-pop must clear .app-titlebar`);
      assert.ok(
        Math.abs(geom.popRight - geom.triggerRight) <= 4,
        `${paneId}: menu-pop right edge (${geom.popRight}) should align with trigger (${geom.triggerRight})`,
      );
      // Select a model and verify trigger label updates
      await pop.getByRole('menuitemradio', { name: 'Gemini 4 Carbon' }).click();
      await page.waitForSelector('body > .menu-pop', { state: 'detached' });
      assert.equal(await trigger.textContent(), 'Gemini 4 Carbon');
    }

    // 2. Effort popovers (Antigravity in top, plain EffortControl in bottom-left, Claude in bottom-right)
    const effortCases = [
      { paneId: 'top', chipSel: '.ge-chip', popSel: 'body > .ge-pop' },
      { paneId: 'bottom-left', chipSel: '.effort-chip', popSel: 'body > .effort-pop' },
      { paneId: 'bottom-right', chipSel: '.ce-chip', popSel: 'body > .ce-pop' },
    ];
    for (const c of effortCases) {
      const chip = page.locator(`[data-test-pane="${c.paneId}"] ${c.chipSel}`);
      await chip.click();
      const pop = page.locator(c.popSel);
      await pop.waitFor({ state: 'visible' });
      // Wait one animation frame for entrance placement
      await page.waitForTimeout(50);
      const geom = await page.evaluate(({ paneId, chipSel, popSel }) => {
        const cRect = document.querySelector(`[data-test-pane="${paneId}"] ${chipSel}`)!.getBoundingClientRect();
        const pEl = document.querySelector(popSel)! as HTMLElement;
        const pRect = pEl.getBoundingClientRect();
        const barRect = document.querySelector('.app-titlebar')!.getBoundingClientRect();
        const hit = document.elementFromPoint(pRect.left + pRect.width / 2, pRect.top + 24);
        return {
          chipRight: cRect.right,
          popLeft: pRect.left,
          popRight: pRect.right,
          popTop: pRect.top,
          popBottom: pRect.bottom,
          popOffsetRight: parseFloat(pEl.style.left) + pEl.offsetWidth,
          barBottom: barRect.bottom,
          hitInsidePop: Boolean(hit && pEl.contains(hit)),
        };
      }, c);
      assert.equal(geom.hitInsidePop, true, `${c.paneId}: effort popover must be clickable`);
      assert.ok(geom.popLeft >= 8 && geom.popRight <= 1436, `${c.paneId}: effort popover must stay in viewport`);
      assert.ok(geom.popTop >= geom.barBottom - 2, `${c.paneId}: effort popover must clear .app-titlebar (top=${geom.popTop}, bar=${geom.barBottom})`);
      assert.ok(
        Math.abs(geom.popOffsetRight - geom.chipRight) <= 4,
        `${c.paneId}: effort popover right edge (${geom.popOffsetRight}) should align with chip (${geom.chipRight})`,
      );
      await page.keyboard.press('Escape');
      await page.waitForSelector(c.popSel, { state: 'detached' });
    }

    // 3. Hiding a pane while its menu is open closes the portaled menu instead of jumping to (8, 8)
    await page.locator('[data-test-pane="bottom-left"] .menu-trigger').click();
    await page.waitForSelector('body > .menu-pop', { state: 'visible' });
    await page.evaluate(() => {
      (window as unknown as { __hidePane?: (id: string | null) => void }).__hidePane?.('bottom-left');
    });
    await page.waitForSelector('body > .menu-pop', { state: 'detached' });
  },
);
