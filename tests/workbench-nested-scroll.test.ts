import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  applyWheelScrollPlan,
  classifyWheelNode,
  isForwardableWheelGesture,
  resolveWheelScroll,
  WHEEL_SCROLL_BEHAVIOR,
  type WheelNodeMetrics,
} from '../packages/workbench/src/lib-wheel-scroll.ts';

const source = (name: string) =>
  readFileSync(new URL(`../packages/workbench/src/${name}`, import.meta.url), 'utf8');

function metrics(overrides: Partial<WheelNodeMetrics> = {}): WheelNodeMetrics {
  return {
    overflowY: 'visible',
    overscrollBehaviorY: 'auto',
    scrollHeight: 100,
    clientHeight: 100,
    scrollWidth: 100,
    clientWidth: 100,
    scrollTop: 0,
    ...overrides,
  };
}

function cssRules(css: string): Array<{ selector: string; body: string }> {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Array<{ selector: string; body: string }> = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selector: match[1].replace(/\s+/g, ' ').trim(),
      body: match[2].replace(/\s+/g, ' ').trim(),
    });
  }
  return rules;
}

function ruleBodies(css: string, selector: string): string[] {
  const target = selector.replace(/\s+/g, ' ').trim();
  return cssRules(css)
    .filter((rule) => rule.selector.split(',').map((part) => part.trim()).includes(target))
    .map((rule) => rule.body);
}

function declaration(body: string, property: string): string | null {
  const match = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(body);
  return match ? match[1].trim() : null;
}

test('horizontal-only box with a classic 15px scrollbar is a trap and forwards to the outer scroller', () => {
  // Windows keeps a 15px horizontal scrollbar inside the content box, so an
  // overflow-x:auto / overflow-y:visible table computes overflow-y:auto with a
  // 15px vertical scroll range even though it shows no vertical content.
  const table = metrics({
    overflowY: 'auto',
    clientHeight: 200,
    scrollHeight: 215,
    clientWidth: 400,
    scrollWidth: 900,
  });
  assert.equal(classifyWheelNode(table), 'trap');

  const page = metrics({
    overflowY: 'auto',
    clientHeight: 600,
    scrollHeight: 1600,
    scrollWidth: 600,
    clientWidth: 600,
    scrollTop: 100,
  });
  const plan = resolveWheelScroll({
    chain: [metrics(), table, metrics(), page],
    deltaY: 120,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.deepEqual(plan, {
    handled: true,
    trapped: true,
    moves: [{ index: 3, top: 220 }],
    preventDefault: true,
  });
});

test('forwarded moves always use instant scrolling rather than the smooth page animation', () => {
  assert.equal(WHEEL_SCROLL_BEHAVIOR, 'instant');
  const calls: Array<{ top: number; behavior: string }> = [];
  const targets = [0, 1, 2, 3].map(() => ({
    scrollTo(options: { top: number; behavior: typeof WHEEL_SCROLL_BEHAVIOR }) {
      calls.push(options);
    },
  }));
  applyWheelScrollPlan(targets, { moves: [{ index: 3, top: 220 }] });
  assert.deepEqual(calls, [{ top: 220, behavior: 'instant' }]);
});

test('a genuine inner vertical scroller keeps native scrolling instead of being hijacked', () => {
  const pre = metrics({
    overflowY: 'auto',
    clientHeight: 200,
    scrollHeight: 800,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 50,
  });
  const page = metrics({
    overflowY: 'auto',
    clientHeight: 600,
    scrollHeight: 1600,
    scrollWidth: 600,
    clientWidth: 600,
    scrollTop: 100,
  });
  assert.equal(classifyWheelNode(pre), 'vertical-scroller');
  const plan = resolveWheelScroll({
    chain: [metrics(), pre, metrics(), page],
    deltaY: 120,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.deepEqual(plan, { handled: false, trapped: false, moves: [], preventDefault: false });

  // A genuine two-dimensional code viewport is also a real vertical scroller.
  const twoDimensional = metrics({
    overflowY: 'auto',
    clientHeight: 200,
    scrollHeight: 800,
    scrollWidth: 900,
    clientWidth: 400,
    scrollTop: 0,
  });
  assert.equal(classifyWheelNode(twoDimensional), 'vertical-scroller');
  assert.equal(
    resolveWheelScroll({
      chain: [twoDimensional, page],
      deltaY: 100,
      deltaMode: 0,
      pageHeight: 900,
    }).handled,
    false,
  );
});

test('nested trap inside a real inner scroller scrolls that scroller first and chains the remainder', () => {
  const trap = metrics({
    overflowY: 'auto',
    clientHeight: 100,
    scrollHeight: 115,
    clientWidth: 300,
    scrollWidth: 700,
  });
  const inner = metrics({
    overflowY: 'auto',
    clientHeight: 300,
    scrollHeight: 700,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 380,
  });
  const outer = metrics({
    overflowY: 'auto',
    clientHeight: 600,
    scrollHeight: 1600,
    scrollWidth: 600,
    clientWidth: 600,
    scrollTop: 200,
  });
  const plan = resolveWheelScroll({
    chain: [metrics(), trap, inner, metrics(), outer],
    deltaY: 150,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.deepEqual(plan, {
    handled: true,
    trapped: true,
    moves: [
      { index: 2, top: 400 },
      { index: 4, top: 330 },
    ],
    preventDefault: true,
  });
});

test('trap at a scroller boundary still suppresses native latch; traps with no scroller pass through', () => {
  const trap = metrics({
    overflowY: 'auto',
    clientHeight: 100,
    scrollHeight: 100,
    clientWidth: 300,
    scrollWidth: 700,
  });
  const atEnd = metrics({
    overflowY: 'auto',
    clientHeight: 300,
    scrollHeight: 700,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 400,
  });
  assert.deepEqual(
    resolveWheelScroll({
      chain: [trap, atEnd],
      deltaY: 80,
      deltaMode: 0,
      pageHeight: 900,
    }),
    { handled: true, trapped: true, moves: [], preventDefault: true },
  );
  assert.deepEqual(
    resolveWheelScroll({
      chain: [metrics(), trap, metrics()],
      deltaY: 80,
      deltaMode: 0,
      pageHeight: 900,
    }),
    { handled: false, trapped: true, moves: [], preventDefault: false },
  );
});

test('overscroll-behavior-y contain and none stop the remainder at that scroller boundary', () => {
  const trap = metrics({
    overflowY: 'auto',
    clientHeight: 100,
    scrollHeight: 115,
    clientWidth: 300,
    scrollWidth: 700,
  });
  const inner = metrics({
    overflowY: 'auto',
    clientHeight: 300,
    scrollHeight: 700,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 380,
  });
  const outer = metrics({
    overflowY: 'auto',
    clientHeight: 600,
    scrollHeight: 1600,
    scrollWidth: 600,
    clientWidth: 600,
    scrollTop: 200,
  });
  for (const boundary of ['contain', 'none'] as const) {
    const plan = resolveWheelScroll({
      chain: [trap, { ...inner, overscrollBehaviorY: boundary }, outer],
      deltaY: 150,
      deltaMode: 0,
      pageHeight: 900,
    });
    assert.deepEqual(plan, {
      handled: true,
      trapped: true,
      moves: [{ index: 1, top: 400 }],
      preventDefault: true,
    });
  }
  // Default/auto still chains the remaining 130px into the outer page scroller.
  const chained = resolveWheelScroll({
    chain: [trap, { ...inner, overscrollBehaviorY: 'auto' }, outer],
    deltaY: 150,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.deepEqual(chained.moves, [
    { index: 1, top: 400 },
    { index: 2, top: 330 },
  ]);
  assert.equal(chained.preventDefault, true);
});

test('diagonal wheel at a vertical scroll boundary releases native horizontal scrolling', () => {
  const trap = metrics({
    overflowY: 'auto',
    clientHeight: 100,
    scrollHeight: 115,
    clientWidth: 300,
    scrollWidth: 700,
  });
  const scroller = metrics({
    overflowY: 'auto',
    clientHeight: 300,
    scrollHeight: 700,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 400,
  });
  const atBottom = resolveWheelScroll({
    chain: [trap, scroller],
    deltaX: 18,
    deltaY: 80,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.deepEqual(atBottom, {
    handled: true,
    trapped: true,
    moves: [],
    preventDefault: false,
  });
  const atTop = resolveWheelScroll({
    chain: [trap, { ...scroller, scrollTop: 0 }],
    deltaX: -12,
    deltaY: -80,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.deepEqual(atTop, {
    handled: true,
    trapped: true,
    moves: [],
    preventDefault: false,
  });
  // Once the vertical scroller can actually move, the forwarded move owns the event.
  const moving = resolveWheelScroll({
    chain: [trap, scroller],
    deltaX: 12,
    deltaY: -80,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.equal(moving.preventDefault, true);
  assert.deepEqual(moving.moves, [{ index: 1, top: 320 }]);
  // Purely vertical wheel at the boundary still suppresses the native latch.
  const pureVertical = resolveWheelScroll({
    chain: [trap, scroller],
    deltaY: 80,
    deltaMode: 0,
    pageHeight: 900,
  });
  assert.equal(pureVertical.preventDefault, true);
  assert.deepEqual(pureVertical.moves, []);
});

test('clamps negative and positive deltas at scroll boundaries', () => {
  const trap = metrics({
    overflowY: 'auto',
    clientHeight: 100,
    scrollHeight: 100,
    clientWidth: 300,
    scrollWidth: 700,
  });
  const topScroller = metrics({
    overflowY: 'auto',
    clientHeight: 300,
    scrollHeight: 900,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 30,
  });
  assert.deepEqual(
    resolveWheelScroll({
      chain: [trap, topScroller],
      deltaY: -100,
      deltaMode: 0,
      pageHeight: 900,
    }).moves,
    [{ index: 1, top: 0 }],
  );
  const bottomScroller = { ...topScroller, scrollTop: 570 };
  assert.deepEqual(
    resolveWheelScroll({
      chain: [trap, bottomScroller],
      deltaY: 100,
      deltaMode: 0,
      pageHeight: 900,
    }).moves,
    [{ index: 1, top: 600 }],
  );
});

test('deltaMode converts lines and pages to pixels before forwarding', () => {
  const trap = metrics({
    overflowY: 'auto',
    clientHeight: 100,
    scrollHeight: 100,
    clientWidth: 300,
    scrollWidth: 700,
  });
  const scroller = metrics({
    overflowY: 'auto',
    clientHeight: 300,
    scrollHeight: 2000,
    scrollWidth: 300,
    clientWidth: 300,
    scrollTop: 100,
  });
  assert.deepEqual(
    resolveWheelScroll({ chain: [trap, scroller], deltaY: 3, deltaMode: 1, pageHeight: 900 }).moves,
    [{ index: 1, top: 148 }],
  );
  assert.deepEqual(
    resolveWheelScroll({ chain: [trap, scroller], deltaY: 1, deltaMode: 2, pageHeight: 900 }).moves,
    [{ index: 1, top: 400 }],
  );
  assert.deepEqual(
    resolveWheelScroll({
      chain: [trap, { ...scroller, clientHeight: 0 }],
      deltaY: 1,
      deltaMode: 2,
      pageHeight: 900,
    }).moves,
    [{ index: 1, top: 1000 }],
  );
});

test('horizontal, Shift+wheel, pinch and modified gestures stay native', () => {
  assert.equal(isForwardableWheelGesture({ deltaX: 0, deltaY: 120 }), true);
  assert.equal(isForwardableWheelGesture({ deltaX: 20, deltaY: 20 }), true);
  assert.equal(isForwardableWheelGesture({ deltaX: -120, deltaY: 8 }), false);
  assert.equal(isForwardableWheelGesture({ deltaX: 120, deltaY: 8, shiftKey: true }), false);
  assert.equal(isForwardableWheelGesture({ deltaY: 120, shiftKey: true }), false);
  assert.equal(isForwardableWheelGesture({ deltaY: 120, ctrlKey: true }), false);
  assert.equal(isForwardableWheelGesture({ deltaY: 120, metaKey: true }), false);
  assert.equal(isForwardableWheelGesture({ deltaY: 120, defaultPrevented: true }), false);
  assert.equal(isForwardableWheelGesture({ deltaX: 30, deltaY: 0 }), false);
});

test('horizontal-only wrappers cannot compute overflow-y:auto in the workbench stylesheets', () => {
  const expectations: Array<[string, string, boolean?]> = [
    ['styles.css', '.tabs'],
    ['styles.css', '.track'],
    ['styles.css', '.nav'],
    ['styles-extensions.css', '.ext-matrix-scroll'],
    ['styles-usage.css', '.usage-table-scroll'],
    ['styles-usage-mono.css', '.um-scroll'],
    ['styles-chat.css', '.md-table'],
    ['styles-chat.css', '.md-math-inline-display'],
    ['styles-chat.css', '.md-math-block'],
    ['styles-chat.css', '.md-pre pre'],
    ['styles-swarm.css', '.swarm-roster-strip'],
    ['styles-swarm.css', '.swarm-post-body .md-table'],
    ['styles-swarm.css', '.swarm-graph-wrap', true],
    ['styles-extra.css', '.seg'],
    ['styles-terminal.css', '.terminal-tabs'],
    ['styles-task-browser.css', '.task-browser-dock-bar-tools'],
    ['styles-task-browser.css', '.task-browser-panel-head .conversation-tool-tabs'],
    ['styles-task-browser.css', '.task-browser-pills'],
    ['styles-task-browser.css', '.task-browser-tabs'],
    ['styles-task-browser.css', '.task-browser-viewport-presets'],
  ];
  for (const [file, selector, allowHidden = false] of expectations) {
    const bodies = ruleBodies(source(file), selector);
    assert.ok(bodies.length > 0, `${selector} missing from ${file}`);
    assert.ok(
      bodies.some((body) => {
        const x = declaration(body, 'overflow-x');
        const y = declaration(body, 'overflow-y');
        return (
          (x === 'auto' || x === 'scroll') &&
          (y === 'clip' || (allowHidden && y === 'hidden')) &&
          declaration(body, 'overscroll-behavior-x') === 'contain'
        );
      }),
      `${selector} in ${file} must pair overflow-x:auto with overflow-y:clip (or hidden where noted) and overscroll-behavior-x:contain`,
    );
  }

  const matrix = ruleBodies(source('styles-extensions.css'), '.ext-matrix-scroll');
  const narrowMatrix = matrix.find((body) => declaration(body, 'overflow-x') === 'visible');
  assert.ok(narrowMatrix, 'narrow-screen .ext-matrix-scroll override missing');
  assert.equal(declaration(narrowMatrix, 'overflow-y'), 'visible');

  const chart = ruleBodies(source('styles-usage-mono.css'), '.um-chart');
  assert.ok(chart.some((body) => declaration(body, 'overflow') === 'hidden'));
  assert.ok(chart.some((body) => declaration(body, 'min-width') === '600px'));
});

test('extension import list relies on the single dialog-body scroller', () => {
  const extensionCss = source('styles-extensions.css');
  const importList = ruleBodies(extensionCss, '.ext-import-list');
  assert.ok(importList.length > 0);
  for (const body of importList) {
    assert.equal(declaration(body, 'max-height'), null);
    assert.equal(declaration(body, 'overflow-y'), null);
  }
  const dialogBody = ruleBodies(source('styles.css'), '.dlg .dlg-body');
  assert.ok(dialogBody.length > 0);
  assert.equal(declaration(dialogBody[0], 'overflow-y'), 'auto');
  assert.equal(declaration(dialogBody[0], 'overscroll-behavior'), 'contain');
});

test('composer attachments keep their intended vertical scroll instead of being clipped', () => {
  const body = ruleBodies(source('styles-chat-attachments.css'), '.chat-attachments')[0];
  assert.ok(body);
  assert.equal(declaration(body, 'max-height'), '210px');
  assert.equal(declaration(body, 'overflow-x'), 'hidden');
  assert.equal(declaration(body, 'overflow-y'), 'auto', 'flex-wrap attachment tray is a real vertical scroller, not horizontal-only');
  assert.equal(declaration(body, 'overscroll-behavior-x'), 'contain');
});

test('shell page scroll is instant and the wheel listener no longer uses a class whitelist', () => {
  const main = ruleBodies(source('styles.css'), '.main')[0];
  assert.ok(main);
  assert.equal(declaration(main, 'overflow'), 'auto');
  assert.equal(declaration(main, 'scroll-behavior'), null);

  const shell = source('view-shell.tsx');
  assert.match(shell, /isForwardableWheelGesture\(event\)/);
  assert.match(shell, /resolveWheelScroll\(/);
  assert.match(shell, /overflowX: style\.overflowX/);
  assert.match(shell, /overscrollBehaviorY: style\.overscrollBehaviorY/);
  assert.match(shell, /deltaX: event\.deltaX/);
  assert.match(shell, /if \(!resolution\.handled\) return;\s*applyWheelScrollPlan\(nodes, resolution\);\s*if \(resolution\.preventDefault\) event\.preventDefault\(\);/);
  assert.doesNotMatch(shell, /\.matches\('\.md-table/);
  assert.match(shell, /addEventListener\('wheel', forwardWheel, \{ passive: false \}\)/);
});

test('horizontal-only overflow-x:auto with overflow-y:hidden (e.g. .md-table) forwards vertical wheel and is not blocked by overscroll-behavior:contain', () => {
  const mdTable = metrics({ overflowX: 'auto', overflowY: 'hidden', scrollWidth: 900, clientWidth: 500, scrollHeight: 240, clientHeight: 240 });
  const chatScroll = metrics({ overflowY: 'auto', scrollHeight: 2400, clientHeight: 700, scrollTop: 300 });
  assert.equal(classifyWheelNode(mdTable), 'trap');
  const res = resolveWheelScroll({
    chain: [metrics({ overflowY: 'visible' }), mdTable, chatScroll],
    deltaX: 0,
    deltaY: 90,
    deltaMode: 0,
    pageHeight: 700,
  });
  assert.deepEqual(res, {
    handled: true,
    trapped: true,
    moves: [{ index: 2, top: 390 }],
    preventDefault: true,
  });

  const redesign = source('styles-redesign.css');
  for (const selector of ['.md-table', '.md-math-block', '.md-pre pre']) {
    const bodies = ruleBodies(redesign, selector);
    assert.ok(bodies.length > 0, `${selector} rule missing from styles-redesign.css`);
    for (const body of bodies) {
      assert.notEqual(
        declaration(body, 'overscroll-behavior'),
        'contain',
        `${selector} in styles-redesign.css must not set vertical overscroll-behavior:contain`,
      );
    }
    assert.ok(
      bodies.some((body) => declaration(body, 'overscroll-behavior-y') === 'auto'),
      `${selector} in styles-redesign.css must keep overscroll-behavior-y:auto`,
    );
  }
});
