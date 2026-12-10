import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SPLIT_RATIOS,
  MAX_SPLIT_PANES,
  SPLIT_WORKSPACE_STORAGE_KEY,
  clampSplitRatio,
  closePane,
  createEmptySplitWorkspaceState,
  ensurePrimaryPane,
  focusPane,
  getEffectiveDockPane,
  getEffectiveDockPaneId,
  getFocusedPane,
  getMaxPanesForViewport,
  getSplitLayout,
  insertConversationAtDrop,
  openInSplitPane,
  pruneInvalidPanes,
  readSplitWorkspaceState,
  replacePaneConversation,
  resolveSplitDropTarget,
  selectSidebarConversation,
  setSplitRatios,
  swapPanes,
  toggleMaximizePane,
  togglePinDock,
  writeSplitWorkspaceState,
  type SplitPane,
  type SplitRect,
  type SplitWorkspaceState,
  type SplitWorkspaceStorage,
} from '../packages/workbench/src/lib-split-workspace.ts';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(initial: Record<string, string> = {}): SplitWorkspaceStorage & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      data.set(key, value);
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

function convKeys(state: SplitWorkspaceState): string[] {
  return state.panes.map((pane) => `${pane.projectId}:${pane.conversationId}`);
}

function assertRectClose(actual: SplitRect, expected: SplitRect, eps = 1e-6) {
  assert.ok(
    Math.abs(actual.left - expected.left) <= eps,
    `left: ${actual.left} vs ${expected.left}`,
  );
  assert.ok(
    Math.abs(actual.top - expected.top) <= eps,
    `top: ${actual.top} vs ${expected.top}`,
  );
  assert.ok(
    Math.abs(actual.width - expected.width) <= eps,
    `width: ${actual.width} vs ${expected.width}`,
  );
  assert.ok(
    Math.abs(actual.height - expected.height) <= eps,
    `height: ${actual.height} vs ${expected.height}`,
  );
}

test('layout slots and viewport pane guardrails', () => {
  assert.deepEqual(getSplitLayout(0), []);
  assert.deepEqual(getSplitLayout(-1), []);
  assert.deepEqual(getSplitLayout(Number.NaN), []);
  assert.deepEqual(getSplitLayout(1), ['single']);
  assert.deepEqual(getSplitLayout(2), ['left', 'right']);
  assert.deepEqual(getSplitLayout(3), ['top-left', 'top-right', 'bottom-wide']);
  assert.deepEqual(getSplitLayout(4), [
    'top-left',
    'top-right',
    'bottom-left',
    'bottom-right',
  ]);
  assert.deepEqual(getSplitLayout(8), [
    'top-left',
    'top-right',
    'bottom-left',
    'bottom-right',
  ]);

  assert.equal(getMaxPanesForViewport(899, 900), 1);
  assert.equal(getMaxPanesForViewport(900, 700), 2);
  assert.equal(getMaxPanesForViewport(1099, 900), 2);
  assert.equal(getMaxPanesForViewport(1100, 759), 2);
  assert.equal(getMaxPanesForViewport(1100, 760), 4);
  assert.equal(getMaxPanesForViewport(1600, 1000), 4);
  assert.equal(getMaxPanesForViewport(Number.NaN, 1000), 1);

  // Hysteresis: fewer panes immediately, more panes only with room to spare.
  assert.equal(getMaxPanesForViewport(1099, 900, 4), 2);
  assert.equal(getMaxPanesForViewport(1100, 900, 2), 2);
  assert.equal(getMaxPanesForViewport(1131, 900, 2), 2);
  assert.equal(getMaxPanesForViewport(1132, 900, 2), 4);
  assert.equal(getMaxPanesForViewport(1200, 770, 2), 2);
  assert.equal(getMaxPanesForViewport(910, 900, 1), 1);
  assert.equal(getMaxPanesForViewport(940, 900, 1), 2);
  assert.equal(getMaxPanesForViewport(1600, 1000, 1), 4);
});

test('ensurePrimaryPane and selectSidebarConversation manage focus, replacement, cross-project identity, and maximize', () => {
  let state = deepFreeze(createEmptySplitWorkspaceState());
  state = deepFreeze(ensurePrimaryPane(state, 'proj-a', 'conv-1'));
  assert.deepEqual(convKeys(state), ['proj-a:conv-1']);
  assert.equal(state.focusedPaneId, 'pane-1');
  assert.equal(getFocusedPane(state)?.id, 'pane-1');

  // Same conversationId in another project is a distinct conversation.
  state = deepFreeze(openInSplitPane(state, 'proj-b', 'conv-1'));
  assert.deepEqual(convKeys(state), ['proj-a:conv-1', 'proj-b:conv-1']);
  assert.equal(state.focusedPaneId, 'pane-2');

  // Selecting an already-open conversation focuses it without duplicating.
  state = deepFreeze(toggleMaximizePane(state, 'pane-2'));
  assert.equal(state.maximizedPaneId, 'pane-2');
  state = deepFreeze(selectSidebarConversation(state, 'proj-a', 'conv-1'));
  assert.deepEqual(convKeys(state), ['proj-a:conv-1', 'proj-b:conv-1']);
  assert.equal(state.focusedPaneId, 'pane-1');
  assert.equal(state.maximizedPaneId, 'pane-1');

  // Selecting an unopened conversation replaces the focused pane keeping its stable id.
  state = deepFreeze(selectSidebarConversation(state, 'proj-a', 'conv-2'));
  assert.deepEqual(convKeys(state), ['proj-a:conv-2', 'proj-b:conv-1']);
  assert.equal(state.panes[0].id, 'pane-1');
  assert.equal(state.focusedPaneId, 'pane-1');

  // Invalid focusedPaneId falls back to panes[0].
  const brokenFocus: SplitWorkspaceState = {
    ...state,
    focusedPaneId: 'pane-missing',
  };
  const repaired = ensurePrimaryPane(brokenFocus, 'proj-c', 'conv-9');
  assert.deepEqual(convKeys(repaired), ['proj-c:conv-9', 'proj-b:conv-1']);
  assert.equal(repaired.focusedPaneId, 'pane-1');
});

test('openInSplitPane grows 1->2->3->4, clears maximize, deduplicates, and replaces last non-focused when full', () => {
  let state = deepFreeze(createEmptySplitWorkspaceState());
  state = deepFreeze(openInSplitPane(state, 'p1', 'c1'));
  state = deepFreeze(openInSplitPane(state, 'p1', 'c2'));
  state = deepFreeze(openInSplitPane(state, 'p2', 'c3'));
  state = deepFreeze(openInSplitPane(state, 'p2', 'c4'));
  assert.equal(state.panes.length, MAX_SPLIT_PANES);
  assert.deepEqual(convKeys(state), ['p1:c1', 'p1:c2', 'p2:c3', 'p2:c4']);
  assert.equal(state.focusedPaneId, 'pane-4');

  // Opening an existing conversation focuses it and clears maximize so split is visible.
  state = deepFreeze(toggleMaximizePane(state, 'pane-4'));
  state = deepFreeze(openInSplitPane(state, 'p1', 'c2'));
  assert.equal(state.focusedPaneId, 'pane-2');
  assert.equal(state.maximizedPaneId, null);

  // Full (4 panes) with pane-2 focused -> replaces last non-focused (pane-4).
  state = deepFreeze(openInSplitPane(state, 'p3', 'c5'));
  assert.deepEqual(convKeys(state), ['p1:c1', 'p1:c2', 'p2:c3', 'p3:c5']);
  assert.equal(state.focusedPaneId, 'pane-4');

  // Full (4 panes) with last pane (pane-4) focused -> replaces pane-3 (last non-focused).
  state = deepFreeze(openInSplitPane(state, 'p3', 'c6'));
  assert.deepEqual(convKeys(state), ['p1:c1', 'p1:c2', 'p3:c6', 'p3:c5']);
  assert.equal(state.focusedPaneId, 'pane-3');

  // Respects smaller maxPanes (e.g. maxPanes = 1 replaces the single pane).
  let single = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  single = openInSplitPane(single, 'p1', 'c2', 1);
  assert.deepEqual(convKeys(single), ['p1:c2']);
  assert.equal(single.panes.length, 1);
});

test('replacePaneConversation replaces target or swaps positions if conversation is open elsewhere', () => {
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  state = openInSplitPane(state, 'p2', 'c2');
  state = openInSplitPane(state, 'p3', 'c3');
  state = togglePinDock(state, 'pane-2');
  state = deepFreeze(state);

  // Replace with new conversation.
  const replaced = replacePaneConversation(state, 'pane-1', 'p4', 'c4');
  assert.deepEqual(convKeys(replaced), ['p4:c4', 'p2:c2', 'p3:c3']);
  assert.equal(replaced.focusedPaneId, 'pane-1');
  assert.equal(replaced.pinnedDockPaneId, 'pane-2');

  // Drop existing conversation (p2:c2 in pane-2) onto pane-1 -> swaps slots, focuses pane-1, keeps dock pinned to p2:c2.
  const swapped = replacePaneConversation(replaced, 'pane-1', 'p2', 'c2');
  assert.deepEqual(convKeys(swapped), ['p2:c2', 'p4:c4', 'p3:c3']);
  assert.equal(swapped.focusedPaneId, 'pane-1');
  assert.equal(getFocusedPane(swapped)?.conversationId, 'c2');
  assert.equal(swapped.pinnedDockPaneId, 'pane-1');
  assert.equal(getEffectiveDockPane(swapped)?.conversationId, 'c2');

  // Unknown pane is a no-op.
  assert.equal(replacePaneConversation(swapped, 'pane-99', 'p5', 'c5'), swapped);
});

test('insertConversationAtDrop handles all drop targets and deduplicates already-open conversations', () => {
  const dummyPreview: SplitRect = { left: 0, top: 0, width: 0.5, height: 1 };

  // 1 pane -> split-left places new at index 0.
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  state = insertConversationAtDrop(
    state,
    { kind: 'split-left', previewRect: dummyPreview },
    'p1',
    'c2',
  );
  assert.deepEqual(convKeys(state), ['p1:c2', 'p1:c1']);
  assert.equal(state.focusedPaneId, state.panes[0].id);

  // 1 pane -> split-right places new at index 1.
  let rightState = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  rightState = insertConversationAtDrop(
    rightState,
    { kind: 'split-right', previewRect: dummyPreview },
    'p1',
    'c2',
  );
  assert.deepEqual(convKeys(rightState), ['p1:c1', 'p1:c2']);
  assert.equal(rightState.focusedPaneId, rightState.panes[1].id);

  // 2 panes -> split-bottom places new at index 2 (bottom-wide).
  state = insertConversationAtDrop(
    rightState,
    { kind: 'split-bottom', previewRect: dummyPreview },
    'p2',
    'c3',
  );
  assert.deepEqual(convKeys(state), ['p1:c1', 'p1:c2', 'p2:c3']);
  assert.equal(state.focusedPaneId, state.panes[2].id);

  // 3 panes -> split-bottom-left shifts old bottom-wide to index 3 and puts new at index 2.
  const fourLeft = insertConversationAtDrop(
    state,
    { kind: 'split-bottom-left', previewRect: dummyPreview },
    'p2',
    'c4',
  );
  assert.deepEqual(convKeys(fourLeft), ['p1:c1', 'p1:c2', 'p2:c4', 'p2:c3']);
  assert.equal(fourLeft.focusedPaneId, fourLeft.panes[2].id);

  // 3 panes -> split-bottom-right keeps old bottom-wide at index 2 and puts new at index 3.
  const fourRight = insertConversationAtDrop(
    state,
    { kind: 'split-bottom-right', previewRect: dummyPreview },
    'p2',
    'c4',
  );
  assert.deepEqual(convKeys(fourRight), ['p1:c1', 'p1:c2', 'p2:c3', 'p2:c4']);
  assert.equal(fourRight.focusedPaneId, fourRight.panes[3].id);

  // Dragging an already-open conversation into a split zone never duplicates and reorders cleanly.
  const reorderedFrom3 = insertConversationAtDrop(
    state,
    { kind: 'split-bottom-left', previewRect: dummyPreview },
    'p1',
    'c1',
  );
  assert.deepEqual(convKeys(reorderedFrom3), ['p1:c2', 'p2:c3', 'p1:c1']);
  assert.equal(new Set(convKeys(reorderedFrom3)).size, 3);
  assert.equal(reorderedFrom3.focusedPaneId, reorderedFrom3.panes[2].id);

  // Dragging the only conversation onto split-left stays 1 pane without duplicating.
  const single = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  const singleAfter = insertConversationAtDrop(
    single,
    { kind: 'split-left', previewRect: dummyPreview },
    'p1',
    'c1',
  );
  assert.deepEqual(convKeys(singleAfter), ['p1:c1']);
  assert.equal(singleAfter.panes.length, 1);

  // Replace target delegates cleanly (including empty workspace).
  const fromEmpty = insertConversationAtDrop(
    createEmptySplitWorkspaceState(),
    { kind: 'replace', previewRect: { left: 0, top: 0, width: 1, height: 1 } },
    'p9',
    'c9',
  );
  assert.deepEqual(convKeys(fromEmpty), ['p9:c9']);
});

test('swapPanes exchanges positions while keeping focus on the dragged pane', () => {
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  state = openInSplitPane(state, 'p1', 'c2');
  state = openInSplitPane(state, 'p1', 'c3');
  state = togglePinDock(state, 'pane-1');
  state = deepFreeze(state);

  const swapped = swapPanes(state, 'pane-1', 'pane-3');
  assert.deepEqual(
    swapped.panes.map((p) => p.id),
    ['pane-3', 'pane-2', 'pane-1'],
  );
  assert.deepEqual(convKeys(swapped), ['p1:c3', 'p1:c2', 'p1:c1']);
  assert.equal(swapped.focusedPaneId, 'pane-1');
  assert.equal(swapped.pinnedDockPaneId, 'pane-1');
  assert.equal(swapped.maximizedPaneId, null);

  assert.equal(swapPanes(swapped, 'pane-1', 'pane-missing'), swapped);
});

test('closePane collapses 4->3->2->1, updates focus to neighbor, and clears pin/maximize appropriately', () => {
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  state = openInSplitPane(state, 'p1', 'c2');
  state = openInSplitPane(state, 'p1', 'c3');
  state = openInSplitPane(state, 'p1', 'c4');
  state = togglePinDock(state, 'pane-2');
  state = toggleMaximizePane(state, 'pane-2');
  assert.equal(state.focusedPaneId, 'pane-2');

  // Close focused/pinned/maximized pane-2 -> focus moves to same index (pane-3), pin & maximize cleared.
  state = closePane(state, 'pane-2');
  assert.deepEqual(
    state.panes.map((p) => p.id),
    ['pane-1', 'pane-3', 'pane-4'],
  );
  assert.equal(state.focusedPaneId, 'pane-3');
  assert.equal(state.pinnedDockPaneId, null);
  assert.equal(state.maximizedPaneId, null);

  // Focus last pane (pane-4) and close it -> focus moves to previous (pane-3).
  state = focusPane(state, 'pane-4');
  state = togglePinDock(state, 'pane-1');
  state = closePane(state, 'pane-4');
  assert.deepEqual(
    state.panes.map((p) => p.id),
    ['pane-1', 'pane-3'],
  );
  assert.equal(state.focusedPaneId, 'pane-3');
  assert.equal(state.pinnedDockPaneId, 'pane-1');

  // Collapse 2->1 -> forces pinnedDockPaneId and maximizedPaneId to null even though pane-1 survived.
  state = toggleMaximizePane(state, 'pane-1');
  state = closePane(state, 'pane-3');
  assert.deepEqual(
    state.panes.map((p) => p.id),
    ['pane-1'],
  );
  assert.equal(state.focusedPaneId, 'pane-1');
  assert.equal(state.pinnedDockPaneId, null);
  assert.equal(state.maximizedPaneId, null);

  // Closing the last remaining pane is a no-op.
  assert.equal(closePane(state, 'pane-1'), state);
});

test('dock pinning, maximize toggle, ratios clamping, and pruneInvalidPanes', () => {
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  // Single pane cannot pin or maximize.
  assert.equal(togglePinDock(state, 'pane-1').pinnedDockPaneId, null);
  assert.equal(toggleMaximizePane(state, 'pane-1').maximizedPaneId, null);
  assert.equal(getEffectiveDockPaneId(state), 'pane-1');

  state = openInSplitPane(state, 'p1', 'c2');
  state = openInSplitPane(state, 'p2', 'c3');
  assert.equal(getEffectiveDockPaneId(state), 'pane-3');

  // Toggle pin without paneId pins focused pane; calling again unpins even if focus moved.
  state = togglePinDock(state);
  assert.equal(state.pinnedDockPaneId, 'pane-3');
  state = focusPane(state, 'pane-1');
  assert.equal(getEffectiveDockPaneId(state), 'pane-3');
  state = togglePinDock(state);
  assert.equal(state.pinnedDockPaneId, null);
  assert.equal(getEffectiveDockPaneId(state), 'pane-1');

  // Toggle pin with explicit paneId.
  state = togglePinDock(state, 'pane-2');
  assert.equal(state.pinnedDockPaneId, 'pane-2');
  state = togglePinDock(state, 'pane-2');
  assert.equal(state.pinnedDockPaneId, null);

  // Ratios clamp [0.25, 0.75] and ignore NaN/Infinity.
  state = setSplitRatios(state, { colRatio: 0.1, rowRatio: 0.95, bottomColRatio: Number.NaN });
  assert.deepEqual(state.ratios, { colRatio: 0.25, rowRatio: 0.75, bottomColRatio: 0.5 });
  assert.equal(clampSplitRatio(Number.NaN, Number.NaN), 0.5);
  assert.equal(setSplitRatios(state, { colRatio: 0.25 }), state);

  // pruneInvalidPanes removes deleted/closed project panes and repairs focus/pin/maximize.
  state = togglePinDock(state, 'pane-3');
  state = toggleMaximizePane(state, 'pane-3');
  assert.equal(
    pruneInvalidPanes(state, () => true),
    state,
  );
  const pruned = pruneInvalidPanes(state, (pane) => pane.projectId === 'p1');
  assert.deepEqual(convKeys(pruned), ['p1:c1', 'p1:c2']);
  assert.equal(pruned.focusedPaneId, 'pane-2');
  assert.equal(pruned.pinnedDockPaneId, null);
  assert.equal(pruned.maximizedPaneId, null);

  const prunedToOne = pruneInvalidPanes(
    togglePinDock(pruned, 'pane-1'),
    (pane) => pane.conversationId === 'c1',
  );
  assert.deepEqual(convKeys(prunedToOne), ['p1:c1']);
  assert.equal(prunedToOne.pinnedDockPaneId, null);

  const prunedToEmpty = pruneInvalidPanes(prunedToOne, () => false);
  assert.deepEqual(prunedToEmpty.panes, []);
  assert.equal(prunedToEmpty.focusedPaneId, null);
  assert.equal(getEffectiveDockPaneId(prunedToEmpty), null);
});

test('resolveSplitDropTarget computes hit zones and normalized preview rects for 1, 2, 3, and 4 panes', () => {
  const containerRect: SplitRect = { left: 200, top: 100, width: 1000, height: 800 };
  const p1: SplitPane = { id: 'pane-1', projectId: 'p', conversationId: 'c1' };
  const p2: SplitPane = { id: 'pane-2', projectId: 'p', conversationId: 'c2' };
  const p3: SplitPane = { id: 'pane-3', projectId: 'p', conversationId: 'c3' };
  const p4: SplitPane = { id: 'pane-4', projectId: 'p', conversationId: 'c4' };

  // Outside container returns null.
  assert.equal(
    resolveSplitDropTarget({
      panes: [p1],
      containerRect,
      paneRects: [{ paneId: 'pane-1', rect: containerRect }],
      point: { x: 199, y: 200 },
      maxPanes: 4,
    }),
    null,
  );

  // 1 pane: left 28%, right 28%, middle replace, and maxPanes=1 fallback.
  const hit1Left = resolveSplitDropTarget({
    panes: [p1],
    containerRect,
    paneRects: [{ paneId: 'pane-1', rect: containerRect }],
    point: { x: 200 + 280, y: 500 },
    maxPanes: 4,
  });
  assert.equal(hit1Left?.kind, 'split-left');
  assertRectClose(hit1Left!.previewRect, { left: 0, top: 0, width: 0.5, height: 1 });

  const hit1Right = resolveSplitDropTarget({
    panes: [p1],
    containerRect,
    paneRects: [{ paneId: 'pane-1', rect: containerRect }],
    point: { x: 200 + 720, y: 500 },
    maxPanes: 4,
  });
  assert.equal(hit1Right?.kind, 'split-right');
  assertRectClose(hit1Right!.previewRect, { left: 0.5, top: 0, width: 0.5, height: 1 });

  const hit1Mid = resolveSplitDropTarget({
    panes: [p1],
    containerRect,
    paneRects: [{ paneId: 'pane-1', rect: containerRect }],
    point: { x: 200 + 500, y: 500 },
    maxPanes: 4,
  });
  assert.equal(hit1Mid?.kind, 'replace');
  assert.equal(hit1Mid?.paneId, 'pane-1');
  assertRectClose(hit1Mid!.previewRect, { left: 0, top: 0, width: 1, height: 1 });

  const hit1Capped = resolveSplitDropTarget({
    panes: [p1],
    containerRect,
    paneRects: [{ paneId: 'pane-1', rect: containerRect }],
    point: { x: 200 + 50, y: 500 },
    maxPanes: 1,
  });
  assert.equal(hit1Capped?.kind, 'replace');
  assert.equal(hit1Capped?.paneId, 'pane-1');

  // 2 panes: bottom 24% -> split-bottom; upper -> replace hit pane; maxPanes=2 disables split-bottom.
  const twoPaneRects = [
    { paneId: 'pane-1', rect: { left: 200, top: 100, width: 500, height: 800 } },
    { paneId: 'pane-2', rect: { left: 700, top: 100, width: 500, height: 800 } },
  ];
  const hit2Bottom = resolveSplitDropTarget({
    panes: [p1, p2],
    containerRect,
    paneRects: twoPaneRects,
    point: { x: 400, y: 100 + 800 * 0.76 },
    maxPanes: 4,
  });
  assert.equal(hit2Bottom?.kind, 'split-bottom');
  assertRectClose(hit2Bottom!.previewRect, { left: 0, top: 0.5, width: 1, height: 0.5 });

  const hit2RightReplace = resolveSplitDropTarget({
    panes: [p1, p2],
    containerRect,
    paneRects: twoPaneRects,
    point: { x: 900, y: 100 + 300 },
    maxPanes: 4,
  });
  assert.equal(hit2RightReplace?.kind, 'replace');
  assert.equal(hit2RightReplace?.paneId, 'pane-2');
  assertRectClose(hit2RightReplace!.previewRect, { left: 0.5, top: 0, width: 0.5, height: 1 });

  const hit2Capped = resolveSplitDropTarget({
    panes: [p1, p2],
    containerRect,
    paneRects: twoPaneRects,
    point: { x: 400, y: 100 + 750 },
    maxPanes: 2,
  });
  assert.equal(hit2Capped?.kind, 'replace');
  assert.equal(hit2Capped?.paneId, 'pane-1');

  // 3 panes: bottom-wide left/right 28% -> split-bottom-left / split-bottom-right; middle or top -> replace.
  const threePaneRects = [
    { paneId: 'pane-1', rect: { left: 200, top: 100, width: 500, height: 400 } },
    { paneId: 'pane-2', rect: { left: 700, top: 100, width: 500, height: 400 } },
    { paneId: 'pane-3', rect: { left: 200, top: 500, width: 1000, height: 400 } },
  ];
  const hit3BotLeft = resolveSplitDropTarget({
    panes: [p1, p2, p3],
    containerRect,
    paneRects: threePaneRects,
    point: { x: 200 + 200, y: 700 },
    maxPanes: 4,
  });
  assert.equal(hit3BotLeft?.kind, 'split-bottom-left');
  assertRectClose(hit3BotLeft!.previewRect, { left: 0, top: 0.5, width: 0.5, height: 0.5 });

  const hit3BotRight = resolveSplitDropTarget({
    panes: [p1, p2, p3],
    containerRect,
    paneRects: threePaneRects,
    point: { x: 200 + 800, y: 700 },
    maxPanes: 4,
  });
  assert.equal(hit3BotRight?.kind, 'split-bottom-right');
  assertRectClose(hit3BotRight!.previewRect, { left: 0.5, top: 0.5, width: 0.5, height: 0.5 });

  const hit3BotMid = resolveSplitDropTarget({
    panes: [p1, p2, p3],
    containerRect,
    paneRects: threePaneRects,
    point: { x: 200 + 500, y: 700 },
    maxPanes: 4,
  });
  assert.equal(hit3BotMid?.kind, 'replace');
  assert.equal(hit3BotMid?.paneId, 'pane-3');
  assertRectClose(hit3BotMid!.previewRect, { left: 0, top: 0.5, width: 1, height: 0.5 });

  const hit3TopLeft = resolveSplitDropTarget({
    panes: [p1, p2, p3],
    containerRect,
    paneRects: threePaneRects,
    point: { x: 250, y: 200 },
    maxPanes: 4,
  });
  assert.equal(hit3TopLeft?.kind, 'replace');
  assert.equal(hit3TopLeft?.paneId, 'pane-1');
  assertRectClose(hit3TopLeft!.previewRect, { left: 0, top: 0, width: 0.5, height: 0.5 });

  // 4 panes: every pane resolves to replace with its normalized bounds.
  const fourPaneRects = [
    { paneId: 'pane-1', rect: { left: 200, top: 100, width: 500, height: 400 } },
    { paneId: 'pane-2', rect: { left: 700, top: 100, width: 500, height: 400 } },
    { paneId: 'pane-3', rect: { left: 200, top: 500, width: 500, height: 400 } },
    { paneId: 'pane-4', rect: { left: 700, top: 500, width: 500, height: 400 } },
  ];
  const hit4 = resolveSplitDropTarget({
    panes: [p1, p2, p3, p4],
    containerRect,
    paneRects: fourPaneRects,
    point: { x: 800, y: 700 },
    maxPanes: 4,
  });
  assert.equal(hit4?.kind, 'replace');
  assert.equal(hit4?.paneId, 'pane-4');
  assertRectClose(hit4!.previewRect, { left: 0.5, top: 0.5, width: 0.5, height: 0.5 });
});

test('persistence round-trips, sanitizes corrupt payloads, deduplicates panes, and clamps ratios', () => {
  const storage = createMemoryStorage();
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'proj-a', 'c1');
  state = openInSplitPane(state, 'proj-b', 'c2');
  state = togglePinDock(state, 'pane-1');
  state = setSplitRatios(state, { colRatio: 0.62, rowRatio: 0.35, bottomColRatio: 0.45 });

  assert.equal(writeSplitWorkspaceState(storage, state), true);
  assert.ok(storage.data.has(SPLIT_WORKSPACE_STORAGE_KEY));
  assert.deepEqual(readSplitWorkspaceState(storage), state);

  // Corrupted JSON -> empty default state.
  storage.setItem(SPLIT_WORKSPACE_STORAGE_KEY, '{not valid json');
  assert.deepEqual(readSplitWorkspaceState(storage), createEmptySplitWorkspaceState());

  // Duplicate conversations, >4 panes, duplicate/missing ids, out-of-range ratios, stale focus/pin.
  storage.setItem(
    SPLIT_WORKSPACE_STORAGE_KEY,
    JSON.stringify({
      panes: [
        { id: 'pane-1', projectId: 'p1', conversationId: 'c1' },
        { id: 'pane-1', projectId: 'p1', conversationId: 'c1' }, // duplicate conv
        { id: '', projectId: 'p2', conversationId: 'c2' }, // missing id
        { id: 'pane-1', projectId: 'p3', conversationId: 'c3' }, // duplicate id
        { id: 'bad', projectId: '', conversationId: 'c4' }, // invalid
        { id: 'pane-4', projectId: 'p4', conversationId: 'c4' },
        { id: 'pane-5', projectId: 'p5', conversationId: 'c5' }, // exceeds 4
      ],
      focusedPaneId: 'pane-gone',
      pinnedDockPaneId: 'pane-gone',
      maximizedPaneId: 'pane-1',
      ratios: { colRatio: 5, rowRatio: -2, bottomColRatio: 'bad' },
    }),
  );
  const sanitized = readSplitWorkspaceState(storage);
  assert.deepEqual(convKeys(sanitized), ['p1:c1', 'p2:c2', 'p3:c3', 'p4:c4']);
  assert.equal(new Set(sanitized.panes.map((p) => p.id)).size, 4);
  assert.equal(sanitized.focusedPaneId, 'pane-1');
  assert.equal(sanitized.pinnedDockPaneId, null);
  assert.equal(sanitized.maximizedPaneId, 'pane-1');
  assert.deepEqual(sanitized.ratios, {
    colRatio: 0.75,
    rowRatio: 0.25,
    bottomColRatio: DEFAULT_SPLIT_RATIOS.bottomColRatio,
  });

  // Single pane persisted with pin/maximize -> cleared on read.
  storage.setItem(
    SPLIT_WORKSPACE_STORAGE_KEY,
    JSON.stringify({
      panes: [{ id: 'pane-1', projectId: 'p1', conversationId: 'c1' }],
      focusedPaneId: 'pane-1',
      pinnedDockPaneId: 'pane-1',
      maximizedPaneId: 'pane-1',
      ratios: DEFAULT_SPLIT_RATIOS,
    }),
  );
  const singleRead = readSplitWorkspaceState(storage);
  assert.equal(singleRead.pinnedDockPaneId, null);
  assert.equal(singleRead.maximizedPaneId, null);

  // Storage throwing errors never throws to callers.
  const throwingStorage: SplitWorkspaceStorage = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.deepEqual(readSplitWorkspaceState(throwingStorage), createEmptySplitWorkspaceState());
  assert.equal(writeSplitWorkspaceState(throwingStorage, state), false);
  assert.equal(writeSplitWorkspaceState(null, state), false);
  assert.deepEqual(readSplitWorkspaceState(null), createEmptySplitWorkspaceState());
});

test('3-pane supports both top-wide (1-over-2) and bottom-wide (2-over-1) with symmetric 3<->4 transitions', () => {
  const containerRect: SplitRect = { left: 0, top: 0, width: 1000, height: 800 };
  let state = ensurePrimaryPane(createEmptySplitWorkspaceState(), 'p1', 'c1');
  state = openInSplitPane(state, 'p1', 'c2');

  const paneRects2 = [
    { paneId: state.panes[0].id, rect: { left: 0, top: 0, width: 500, height: 800 } },
    { paneId: state.panes[1].id, rect: { left: 500, top: 0, width: 500, height: 800 } },
  ];

  // Drop near top edge on 2 panes -> split-top (top-wide: 1 over 2)
  const hitTop = resolveSplitDropTarget({
    panes: state.panes,
    containerRect,
    paneRects: paneRects2,
    point: { x: 500, y: 80 },
    maxPanes: 4,
  });
  assert.equal(hitTop?.kind, 'split-top');
  assertRectClose(hitTop!.previewRect, { left: 0, top: 0, width: 1, height: 0.5 });

  const threeTopWide = insertConversationAtDrop(state, hitTop!, 'p2', 'c3', 4);
  assert.equal(threeTopWide.threePaneVariant, 'top-wide');
  assert.deepEqual(getSplitLayout(3, threeTopWide.threePaneVariant), ['top-wide', 'bottom-left', 'bottom-right']);
  assert.deepEqual(convKeys(threeTopWide), ['p2:c3', 'p1:c1', 'p1:c2']);
  assert.equal(threeTopWide.focusedPaneId, threeTopWide.panes[0].id);

  // Drop on right side of the top-wide pane -> split-top-right into 4 panes
  const paneRects3Top = [
    { paneId: threeTopWide.panes[0].id, rect: { left: 0, top: 0, width: 1000, height: 400 } },
    { paneId: threeTopWide.panes[1].id, rect: { left: 0, top: 400, width: 500, height: 400 } },
    { paneId: threeTopWide.panes[2].id, rect: { left: 500, top: 400, width: 500, height: 400 } },
  ];
  const hitTopRight = resolveSplitDropTarget({
    panes: threeTopWide.panes,
    containerRect,
    paneRects: paneRects3Top,
    point: { x: 880, y: 200 },
    maxPanes: 4,
    threePaneVariant: 'top-wide',
  });
  assert.equal(hitTopRight?.kind, 'split-top-right');
  assertRectClose(hitTopRight!.previewRect, { left: 0.5, top: 0, width: 0.5, height: 0.5 });

  const fourPanes = insertConversationAtDrop(threeTopWide, hitTopRight!, 'p2', 'c4', 4);
  assert.deepEqual(convKeys(fourPanes), ['p2:c3', 'p2:c4', 'p1:c1', 'p1:c2']);

  // Closing a top-row pane from 4 -> collapses to top-wide (1 over 2); closing a bottom-row pane -> bottom-wide (2 over 1)
  const closedTop = closePane(fourPanes, fourPanes.panes[0].id);
  assert.equal(closedTop.threePaneVariant, 'top-wide');
  assert.deepEqual(convKeys(closedTop), ['p2:c4', 'p1:c1', 'p1:c2']);

  const closedBottom = closePane(fourPanes, fourPanes.panes[3].id);
  assert.equal(closedBottom.threePaneVariant, 'bottom-wide');
  assert.deepEqual(convKeys(closedBottom), ['p2:c3', 'p2:c4', 'p1:c1']);
});

