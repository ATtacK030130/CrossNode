export const SPLIT_WORKSPACE_STORAGE_KEY = 'crossnode.split-workspace.v1';

export const MAX_SPLIT_PANES = 4;
export const MIN_SPLIT_RATIO = 0.25;
export const MAX_SPLIT_RATIO = 0.75;
export const SPLIT_SIDE_EDGE_THRESHOLD = 0.28;
export const SPLIT_BOTTOM_EDGE_THRESHOLD = 0.24;

export interface SplitPane {
  id: string;
  projectId: string;
  conversationId: string;
}

export interface SplitRatios {
  colRatio: number;
  rowRatio: number;
  bottomColRatio: number;
}

export type ThreePaneVariant = 'bottom-wide' | 'top-wide';

export interface SplitWorkspaceState {
  panes: SplitPane[];
  focusedPaneId: string | null;
  pinnedDockPaneId: string | null;
  maximizedPaneId: string | null;
  threePaneVariant: ThreePaneVariant;
  ratios: SplitRatios;
}

export type SplitSlotKind =
  | 'single'
  | 'left'
  | 'right'
  | 'top-wide'
  | 'top-left'
  | 'top-right'
  | 'bottom-wide'
  | 'bottom-left'
  | 'bottom-right';

export interface SplitRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SplitPaneRect {
  paneId: string;
  rect: SplitRect;
}

export interface SplitPoint {
  x: number;
  y: number;
}

export type SplitDropKind =
  | 'replace'
  | 'split-left'
  | 'split-right'
  | 'split-top'
  | 'split-bottom'
  | 'split-top-left'
  | 'split-top-right'
  | 'split-bottom-left'
  | 'split-bottom-right';

export interface SplitDropTarget {
  kind: SplitDropKind;
  paneId?: string;
  previewRect: SplitRect;
}

export interface ResolveSplitDropTargetInput {
  panes: readonly SplitPane[];
  containerRect: SplitRect;
  paneRects: readonly SplitPaneRect[];
  point: SplitPoint;
  maxPanes?: number;
  threePaneVariant?: ThreePaneVariant;
}

export interface SplitWorkspaceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const DEFAULT_SPLIT_RATIOS: Readonly<SplitRatios> = Object.freeze({
  colRatio: 0.5,
  rowRatio: 0.5,
  bottomColRatio: 0.5,
});

export function clampSplitRatio(value: number, fallback = 0.5): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const safeFallback =
      typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : 0.5;
    return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, safeFallback));
  }
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value));
}

function clampMaxPanes(maxPanes: number | undefined): number {
  if (typeof maxPanes !== 'number' || !Number.isFinite(maxPanes)) {
    return MAX_SPLIT_PANES;
  }
  return Math.min(MAX_SPLIT_PANES, Math.max(1, Math.floor(maxPanes)));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function nextPaneId(existingPanes: readonly Pick<SplitPane, 'id'>[]): string {
  const used = new Set<string>();
  let maxNumber = 0;
  for (const pane of existingPanes) {
    used.add(pane.id);
    const match = /^pane-(\d+)$/.exec(pane.id);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(parsed) && parsed > maxNumber) {
        maxNumber = parsed;
      }
    }
  }
  let candidate = maxNumber + 1;
  while (used.has(`pane-${candidate}`)) {
    candidate += 1;
  }
  return `pane-${candidate}`;
}

export function createEmptySplitWorkspaceState(): SplitWorkspaceState {
  return {
    panes: [],
    focusedPaneId: null,
    pinnedDockPaneId: null,
    maximizedPaneId: null,
    threePaneVariant: 'bottom-wide',
    ratios: { ...DEFAULT_SPLIT_RATIOS },
  };
}

export function isSameConversation(
  a: Pick<SplitPane, 'projectId' | 'conversationId'>,
  b: Pick<SplitPane, 'projectId' | 'conversationId'>,
): boolean {
  return a.projectId === b.projectId && a.conversationId === b.conversationId;
}

export function findPaneByConversation(
  panes: readonly SplitPane[],
  projectId: string,
  conversationId: string,
): SplitPane | undefined {
  return panes.find(
    (pane) => pane.projectId === projectId && pane.conversationId === conversationId,
  );
}

export function findPaneById(
  panes: readonly SplitPane[],
  paneId: string | null | undefined,
): SplitPane | undefined {
  if (!paneId) return undefined;
  return panes.find((pane) => pane.id === paneId);
}

export function getSplitLayout(
  paneCount: number,
  threePaneVariant: ThreePaneVariant = 'bottom-wide',
): SplitSlotKind[] {
  if (!Number.isFinite(paneCount) || paneCount <= 0) return [];
  const count = Math.min(MAX_SPLIT_PANES, Math.floor(paneCount));
  if (count === 1) return ['single'];
  if (count === 2) return ['left', 'right'];
  if (count === 3) {
    return threePaneVariant === 'top-wide'
      ? ['top-wide', 'bottom-left', 'bottom-right']
      : ['top-left', 'top-right', 'bottom-wide'];
  }
  return ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
}

/** Extra room a stage needs before it may show more panes than it does now. */
export const SPLIT_MAX_PANES_HYSTERESIS = 32;

function maxPanesForSize(width: number, height: number): 1 | 2 | 4 {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 900) {
    return 1;
  }
  if (width < 1100 || height < 760) {
    return 2;
  }
  return 4;
}

/**
 * With `previous`, dropping to fewer panes is immediate but going back up needs
 * {@link SPLIT_MAX_PANES_HYSTERESIS} px of extra room, so a stage that settles right on a
 * threshold cannot flip between auto-maximized and tiled on every measurement.
 */
export function getMaxPanesForViewport(
  width: number,
  height: number,
  previous?: 1 | 2 | 4,
): 1 | 2 | 4 {
  const raw = maxPanesForSize(width, height);
  if (!previous || raw <= previous) return raw;
  const guarded = maxPanesForSize(width - SPLIT_MAX_PANES_HYSTERESIS, height - SPLIT_MAX_PANES_HYSTERESIS);
  return guarded > previous ? guarded : previous;
}

export function getFocusedPane(state: SplitWorkspaceState): SplitPane | null {
  return findPaneById(state.panes, state.focusedPaneId) ?? state.panes[0] ?? null;
}

export function getEffectiveDockPaneId(state: SplitWorkspaceState): string | null {
  if (findPaneById(state.panes, state.pinnedDockPaneId)) {
    return state.pinnedDockPaneId;
  }
  if (findPaneById(state.panes, state.focusedPaneId)) {
    return state.focusedPaneId;
  }
  return state.panes[0]?.id ?? null;
}

export function getEffectiveDockPane(state: SplitWorkspaceState): SplitPane | null {
  return findPaneById(state.panes, getEffectiveDockPaneId(state)) ?? null;
}

export function normalizeSplitWorkspaceState(
  raw: Partial<SplitWorkspaceState> | null | undefined,
): SplitWorkspaceState {
  if (!raw || typeof raw !== 'object') {
    return createEmptySplitWorkspaceState();
  }

  const panes: SplitPane[] = [];
  const seenIds = new Set<string>();
  const seenConversations = new Set<string>();

  if (Array.isArray(raw.panes)) {
    for (const candidate of raw.panes) {
      if (panes.length >= MAX_SPLIT_PANES) break;
      if (!candidate || typeof candidate !== 'object') continue;
      const { id, projectId, conversationId } = candidate as Partial<SplitPane>;
      if (!isNonEmptyString(projectId) || !isNonEmptyString(conversationId)) continue;
      const convoKey = `${projectId}\u0000${conversationId}`;
      if (seenConversations.has(convoKey)) continue;
      seenConversations.add(convoKey);
      const paneId =
        isNonEmptyString(id) && !seenIds.has(id) ? id : nextPaneId(panes);
      seenIds.add(paneId);
      panes.push({ id: paneId, projectId, conversationId });
    }
  }

  const rawRatios =
    raw.ratios && typeof raw.ratios === 'object' ? raw.ratios : DEFAULT_SPLIT_RATIOS;
  const ratios: SplitRatios = {
    colRatio: clampSplitRatio(rawRatios.colRatio as number, DEFAULT_SPLIT_RATIOS.colRatio),
    rowRatio: clampSplitRatio(rawRatios.rowRatio as number, DEFAULT_SPLIT_RATIOS.rowRatio),
    bottomColRatio: clampSplitRatio(
      rawRatios.bottomColRatio as number,
      DEFAULT_SPLIT_RATIOS.bottomColRatio,
    ),
  };

  const threePaneVariant: ThreePaneVariant =
    raw.threePaneVariant === 'top-wide' ? 'top-wide' : 'bottom-wide';

  if (panes.length === 0) {
    return {
      panes: [],
      focusedPaneId: null,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
      threePaneVariant,
      ratios,
    };
  }

  const focusedPaneId =
    isNonEmptyString(raw.focusedPaneId) && seenIds.has(raw.focusedPaneId)
      ? raw.focusedPaneId
      : panes[0].id;

  if (panes.length === 1) {
    return {
      panes,
      focusedPaneId,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
      threePaneVariant,
      ratios,
    };
  }

  const pinnedDockPaneId =
    isNonEmptyString(raw.pinnedDockPaneId) && seenIds.has(raw.pinnedDockPaneId)
      ? raw.pinnedDockPaneId
      : null;
  const maximizedPaneId =
    isNonEmptyString(raw.maximizedPaneId) && seenIds.has(raw.maximizedPaneId)
      ? raw.maximizedPaneId
      : null;

  return {
    panes,
    focusedPaneId,
    pinnedDockPaneId,
    maximizedPaneId,
    threePaneVariant,
    ratios,
  };
}

export function ensurePrimaryPane(
  state: SplitWorkspaceState,
  projectId: string,
  conversationId: string,
): SplitWorkspaceState {
  if (!isNonEmptyString(projectId) || !isNonEmptyString(conversationId)) {
    return state;
  }

  const existing = findPaneByConversation(state.panes, projectId, conversationId);
  if (existing) {
    const nextMaximized =
      state.maximizedPaneId && state.panes.length > 1
        ? existing.id
        : null;
    if (
      state.focusedPaneId === existing.id &&
      state.maximizedPaneId === nextMaximized
    ) {
      return state;
    }
    return {
      ...state,
      focusedPaneId: existing.id,
      maximizedPaneId: nextMaximized,
    };
  }

  if (state.panes.length === 0) {
    const pane: SplitPane = {
      id: nextPaneId([]),
      projectId,
      conversationId,
    };
    return {
      ...state,
      panes: [pane],
      focusedPaneId: pane.id,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
    };
  }

  const focusedIndex = state.panes.findIndex((pane) => pane.id === state.focusedPaneId);
  const targetIndex = focusedIndex >= 0 ? focusedIndex : 0;
  const targetPane = state.panes[targetIndex];
  const panes = state.panes.map((pane, index) =>
    index === targetIndex ? { ...pane, projectId, conversationId } : pane,
  );
  const nextMaximized =
    state.maximizedPaneId && panes.length > 1
      ? targetPane.id
      : null;

  return {
    ...state,
    panes,
    focusedPaneId: targetPane.id,
    pinnedDockPaneId: panes.length > 1 ? state.pinnedDockPaneId : null,
    maximizedPaneId: nextMaximized,
  };
}

export function selectSidebarConversation(
  state: SplitWorkspaceState,
  projectId: string,
  conversationId: string,
): SplitWorkspaceState {
  return ensurePrimaryPane(state, projectId, conversationId);
}

export function openInSplitPane(
  state: SplitWorkspaceState,
  projectId: string,
  conversationId: string,
  maxPanes = MAX_SPLIT_PANES,
): SplitWorkspaceState {
  if (!isNonEmptyString(projectId) || !isNonEmptyString(conversationId)) {
    return state;
  }

  const existing = findPaneByConversation(state.panes, projectId, conversationId);
  if (existing) {
    if (state.focusedPaneId === existing.id && state.maximizedPaneId === null) {
      return state;
    }
    return {
      ...state,
      focusedPaneId: existing.id,
      maximizedPaneId: null,
    };
  }

  const limit = clampMaxPanes(maxPanes);
  if (state.panes.length < limit) {
    const newPane: SplitPane = {
      id: nextPaneId(state.panes),
      projectId,
      conversationId,
    };
    const panes = [...state.panes, newPane];
    return {
      ...state,
      panes,
      focusedPaneId: newPane.id,
      pinnedDockPaneId: panes.length > 1 ? state.pinnedDockPaneId : null,
      maximizedPaneId: null,
    };
  }

  if (state.panes.length === 1) {
    const targetPane = state.panes[0];
    return {
      ...state,
      panes: [{ ...targetPane, projectId, conversationId }],
      focusedPaneId: targetPane.id,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
    };
  }

  let targetIndex = state.panes.length - 1;
  for (let i = state.panes.length - 1; i >= 0; i -= 1) {
    if (state.panes[i].id !== state.focusedPaneId) {
      targetIndex = i;
      break;
    }
  }
  const targetPane = state.panes[targetIndex];
  const panes = state.panes.map((pane, index) =>
    index === targetIndex ? { ...pane, projectId, conversationId } : pane,
  );
  return {
    ...state,
    panes,
    focusedPaneId: targetPane.id,
    maximizedPaneId: null,
  };
}

export function replacePaneConversation(
  state: SplitWorkspaceState,
  paneId: string,
  projectId: string,
  conversationId: string,
): SplitWorkspaceState {
  if (!isNonEmptyString(projectId) || !isNonEmptyString(conversationId)) {
    return state;
  }

  const targetIndex = state.panes.findIndex((pane) => pane.id === paneId);
  if (targetIndex === -1) {
    return state;
  }

  const targetPane = state.panes[targetIndex];
  if (
    targetPane.projectId === projectId &&
    targetPane.conversationId === conversationId
  ) {
    if (state.focusedPaneId === paneId) {
      return state;
    }
    return {
      ...state,
      focusedPaneId: paneId,
    };
  }

  const otherIndex = state.panes.findIndex(
    (pane, index) =>
      index !== targetIndex &&
      pane.projectId === projectId &&
      pane.conversationId === conversationId,
  );

  if (otherIndex !== -1) {
    const otherPane = state.panes[otherIndex];
    const panes = state.panes.map((pane, index) => {
      if (index === targetIndex) {
        return {
          ...pane,
          projectId: otherPane.projectId,
          conversationId: otherPane.conversationId,
        };
      }
      if (index === otherIndex) {
        return {
          ...pane,
          projectId: targetPane.projectId,
          conversationId: targetPane.conversationId,
        };
      }
      return pane;
    });

    let pinnedDockPaneId = state.pinnedDockPaneId;
    if (pinnedDockPaneId === targetPane.id) {
      pinnedDockPaneId = otherPane.id;
    } else if (pinnedDockPaneId === otherPane.id) {
      pinnedDockPaneId = targetPane.id;
    }

    const maximizedPaneId =
      state.maximizedPaneId && panes.length > 1 ? targetPane.id : null;

    return {
      ...state,
      panes,
      focusedPaneId: targetPane.id,
      pinnedDockPaneId,
      maximizedPaneId,
    };
  }

  const panes = state.panes.map((pane, index) =>
    index === targetIndex ? { ...pane, projectId, conversationId } : pane,
  );
  const maximizedPaneId =
    state.maximizedPaneId && panes.length > 1 ? targetPane.id : null;

  return {
    ...state,
    panes,
    focusedPaneId: targetPane.id,
    maximizedPaneId,
  };
}

function getSplitInsertIndex(kind: Exclude<SplitDropKind, 'replace'>, length: number): number {
  switch (kind) {
    case 'split-left':
    case 'split-top':
    case 'split-top-left':
      return 0;
    case 'split-top-right':
      return Math.min(1, length);
    case 'split-right':
      return length;
    case 'split-bottom':
    case 'split-bottom-left':
      return Math.min(2, length);
    case 'split-bottom-right':
      return Math.min(3, length);
  }
}

function nextThreePaneVariantForDrop(
  current: ThreePaneVariant,
  kind: Exclude<SplitDropKind, 'replace'>,
): ThreePaneVariant {
  if (kind === 'split-top') return 'top-wide';
  if (kind === 'split-bottom') return 'bottom-wide';
  return current;
}

export function insertConversationAtDrop(
  state: SplitWorkspaceState,
  target: SplitDropTarget,
  projectId: string,
  conversationId: string,
  maxPanes = MAX_SPLIT_PANES,
): SplitWorkspaceState {
  if (!isNonEmptyString(projectId) || !isNonEmptyString(conversationId)) {
    return state;
  }

  if (target.kind === 'replace') {
    const targetPaneId =
      target.paneId ?? state.focusedPaneId ?? state.panes[0]?.id ?? null;
    if (!targetPaneId) {
      return ensurePrimaryPane(state, projectId, conversationId);
    }
    return replacePaneConversation(state, targetPaneId, projectId, conversationId);
  }

  const limit = clampMaxPanes(maxPanes);
  const existingIndex = state.panes.findIndex(
    (pane) => pane.projectId === projectId && pane.conversationId === conversationId,
  );

  if (existingIndex !== -1) {
    const existingPane = state.panes[existingIndex];
    if (state.panes.length <= 1) {
      if (state.focusedPaneId === existingPane.id && state.maximizedPaneId === null) {
        return state;
      }
      return {
        ...state,
        focusedPaneId: existingPane.id,
        maximizedPaneId: null,
      };
    }

    const remaining = [
      ...state.panes.slice(0, existingIndex),
      ...state.panes.slice(existingIndex + 1),
    ];
    const insertIndex = getSplitInsertIndex(target.kind, remaining.length);
    const panes = [
      ...remaining.slice(0, insertIndex),
      existingPane,
      ...remaining.slice(insertIndex),
    ];

    return {
      ...state,
      panes,
      focusedPaneId: existingPane.id,
      maximizedPaneId: null,
      threePaneVariant: nextThreePaneVariantForDrop(state.threePaneVariant, target.kind),
    };
  }

  if (state.panes.length === 0) {
    return ensurePrimaryPane(state, projectId, conversationId);
  }

  if (state.panes.length >= limit) {
    if (target.paneId && findPaneById(state.panes, target.paneId)) {
      return replacePaneConversation(state, target.paneId, projectId, conversationId);
    }
    return openInSplitPane(state, projectId, conversationId, limit);
  }

  const newPane: SplitPane = {
    id: nextPaneId(state.panes),
    projectId,
    conversationId,
  };
  const insertIndex = getSplitInsertIndex(target.kind, state.panes.length);
  const panes = [
    ...state.panes.slice(0, insertIndex),
    newPane,
    ...state.panes.slice(insertIndex),
  ];

  return {
    ...state,
    panes,
    focusedPaneId: newPane.id,
    pinnedDockPaneId: panes.length > 1 ? state.pinnedDockPaneId : null,
    maximizedPaneId: null,
    threePaneVariant: nextThreePaneVariantForDrop(state.threePaneVariant, target.kind),
  };
}

export function swapPanes(
  state: SplitWorkspaceState,
  sourcePaneId: string,
  targetPaneId: string,
): SplitWorkspaceState {
  const sourceIndex = state.panes.findIndex((pane) => pane.id === sourcePaneId);
  const targetIndex = state.panes.findIndex((pane) => pane.id === targetPaneId);
  if (sourceIndex === -1 || targetIndex === -1) {
    return state;
  }
  if (sourceIndex === targetIndex) {
    return state.focusedPaneId === sourcePaneId
      ? state
      : { ...state, focusedPaneId: sourcePaneId };
  }

  const panes = [...state.panes];
  const sourcePane = panes[sourceIndex];
  panes[sourceIndex] = panes[targetIndex];
  panes[targetIndex] = sourcePane;

  return {
    ...state,
    panes,
    focusedPaneId: sourcePaneId,
    maximizedPaneId: null,
  };
}

export function closePane(
  state: SplitWorkspaceState,
  paneId: string,
): SplitWorkspaceState {
  if (state.panes.length <= 1) {
    return state;
  }

  const index = state.panes.findIndex((pane) => pane.id === paneId);
  if (index === -1) {
    return state;
  }

  const panes = [
    ...state.panes.slice(0, index),
    ...state.panes.slice(index + 1),
  ];

  let focusedPaneId = state.focusedPaneId;
  if (focusedPaneId === paneId || !findPaneById(panes, focusedPaneId)) {
    const nextFocusIndex = Math.min(index, panes.length - 1);
    focusedPaneId = panes[nextFocusIndex].id;
  }

  if (panes.length === 1) {
    return {
      ...state,
      panes,
      focusedPaneId,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
    };
  }

  // When collapsing 4 -> 3 panes, expand whichever row lost a pane so the untouched row stays put.
  const nextThreePaneVariant: ThreePaneVariant =
    state.panes.length === 4 && panes.length === 3
      ? index < 2
        ? 'top-wide'
        : 'bottom-wide'
      : state.threePaneVariant;

  return {
    ...state,
    panes,
    focusedPaneId,
    pinnedDockPaneId: state.pinnedDockPaneId === paneId ? null : state.pinnedDockPaneId,
    maximizedPaneId: state.maximizedPaneId === paneId ? null : state.maximizedPaneId,
    threePaneVariant: nextThreePaneVariant,
  };
}

export function focusPane(
  state: SplitWorkspaceState,
  paneId: string,
): SplitWorkspaceState {
  if (!findPaneById(state.panes, paneId)) {
    return state;
  }
  if (state.focusedPaneId === paneId) {
    return state;
  }
  return {
    ...state,
    focusedPaneId: paneId,
  };
}

export function togglePinDock(
  state: SplitWorkspaceState,
  paneId?: string,
): SplitWorkspaceState {
  if (state.panes.length <= 1) {
    if (state.pinnedDockPaneId === null) return state;
    return { ...state, pinnedDockPaneId: null };
  }

  if (paneId === undefined) {
    if (state.pinnedDockPaneId !== null) {
      return { ...state, pinnedDockPaneId: null };
    }
    const targetId = getEffectiveDockPaneId(state);
    return targetId ? { ...state, pinnedDockPaneId: targetId } : state;
  }

  if (!findPaneById(state.panes, paneId)) {
    return state;
  }

  return {
    ...state,
    pinnedDockPaneId: state.pinnedDockPaneId === paneId ? null : paneId,
  };
}

export function toggleMaximizePane(
  state: SplitWorkspaceState,
  paneId?: string,
): SplitWorkspaceState {
  if (state.panes.length <= 1) {
    if (state.maximizedPaneId === null) return state;
    return { ...state, maximizedPaneId: null };
  }

  const targetId = paneId ?? state.focusedPaneId;
  if (!targetId || !findPaneById(state.panes, targetId)) {
    return state;
  }

  if (state.maximizedPaneId === targetId) {
    return {
      ...state,
      maximizedPaneId: null,
    };
  }

  return {
    ...state,
    focusedPaneId: targetId,
    maximizedPaneId: targetId,
  };
}

export function setSplitRatios(
  state: SplitWorkspaceState,
  patch: Partial<SplitRatios>,
): SplitWorkspaceState {
  const nextRatios: SplitRatios = {
    colRatio:
      patch.colRatio !== undefined
        ? clampSplitRatio(patch.colRatio, state.ratios.colRatio)
        : state.ratios.colRatio,
    rowRatio:
      patch.rowRatio !== undefined
        ? clampSplitRatio(patch.rowRatio, state.ratios.rowRatio)
        : state.ratios.rowRatio,
    bottomColRatio:
      patch.bottomColRatio !== undefined
        ? clampSplitRatio(patch.bottomColRatio, state.ratios.bottomColRatio)
        : state.ratios.bottomColRatio,
  };

  if (
    nextRatios.colRatio === state.ratios.colRatio &&
    nextRatios.rowRatio === state.ratios.rowRatio &&
    nextRatios.bottomColRatio === state.ratios.bottomColRatio
  ) {
    return state;
  }

  return {
    ...state,
    ratios: nextRatios,
  };
}

export function pruneInvalidPanes(
  state: SplitWorkspaceState,
  isValid: (pane: SplitPane) => boolean,
): SplitWorkspaceState {
  const panes = state.panes.filter(isValid);
  if (panes.length === state.panes.length) {
    return state;
  }

  if (panes.length === 0) {
    return {
      ...state,
      panes: [],
      focusedPaneId: null,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
    };
  }

  if (panes.length === 1) {
    return {
      ...state,
      panes,
      focusedPaneId: panes[0].id,
      pinnedDockPaneId: null,
      maximizedPaneId: null,
    };
  }

  let focusedPaneId = state.focusedPaneId;
  if (!findPaneById(panes, focusedPaneId)) {
    const oldFocusedIndex = state.panes.findIndex(
      (pane) => pane.id === state.focusedPaneId,
    );
    let keptBefore = 0;
    if (oldFocusedIndex > 0) {
      const validIds = new Set(panes.map((pane) => pane.id));
      for (let i = 0; i < oldFocusedIndex; i += 1) {
        if (validIds.has(state.panes[i].id)) {
          keptBefore += 1;
        }
      }
    }
    focusedPaneId = panes[Math.min(keptBefore, panes.length - 1)].id;
  }

  const pinnedDockPaneId = findPaneById(panes, state.pinnedDockPaneId)
    ? state.pinnedDockPaneId
    : null;
  const maximizedPaneId = findPaneById(panes, state.maximizedPaneId)
    ? state.maximizedPaneId
    : null;

  return {
    ...state,
    panes,
    focusedPaneId,
    pinnedDockPaneId,
    maximizedPaneId,
  };
}

function isPointInsideRect(point: SplitPoint, rect: SplitRect): boolean {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return false;
  }
  return (
    point.x >= rect.left &&
    point.x <= rect.left + rect.width &&
    point.y >= rect.top &&
    point.y <= rect.top + rect.height
  );
}

function normalizeRectToContainer(rect: SplitRect, container: SplitRect): SplitRect {
  const left = clamp01((rect.left - container.left) / container.width);
  const top = clamp01((rect.top - container.top) / container.height);
  const right = clamp01((rect.left + rect.width - container.left) / container.width);
  const bottom = clamp01((rect.top + rect.height - container.top) / container.height);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function findHitPaneRect(
  paneRects: readonly SplitPaneRect[],
  panes: readonly SplitPane[],
  point: SplitPoint,
): SplitPaneRect | null {
  const validIds = new Set(panes.map((pane) => pane.id));
  for (const entry of paneRects) {
    if (validIds.has(entry.paneId) && isPointInsideRect(point, entry.rect)) {
      return entry;
    }
  }
  return null;
}

export function resolveSplitDropTarget(
  input: ResolveSplitDropTargetInput,
): SplitDropTarget | null {
  const { panes, containerRect, paneRects, point } = input;
  if (!isPointInsideRect(point, containerRect)) {
    return null;
  }

  const limit = clampMaxPanes(input.maxPanes);
  const relX = (point.x - containerRect.left) / containerRect.width;
  const relY = (point.y - containerRect.top) / containerRect.height;

  if (panes.length === 0) {
    return {
      kind: 'replace',
      previewRect: { left: 0, top: 0, width: 1, height: 1 },
    };
  }

  if (panes.length === 1) {
    if (limit >= 2) {
      if (relX <= SPLIT_SIDE_EDGE_THRESHOLD) {
        return {
          kind: 'split-left',
          previewRect: { left: 0, top: 0, width: 0.5, height: 1 },
        };
      }
      if (relX >= 1 - SPLIT_SIDE_EDGE_THRESHOLD) {
        return {
          kind: 'split-right',
          previewRect: { left: 0.5, top: 0, width: 0.5, height: 1 },
        };
      }
    }
    return {
      kind: 'replace',
      paneId: panes[0].id,
      previewRect: { left: 0, top: 0, width: 1, height: 1 },
    };
  }

  if (panes.length === 2) {
    if (limit >= 3) {
      if (relY <= SPLIT_BOTTOM_EDGE_THRESHOLD) {
        return {
          kind: 'split-top',
          previewRect: { left: 0, top: 0, width: 1, height: 0.5 },
        };
      }
      if (relY >= 1 - SPLIT_BOTTOM_EDGE_THRESHOLD) {
        return {
          kind: 'split-bottom',
          previewRect: { left: 0, top: 0.5, width: 1, height: 0.5 },
        };
      }
    }
    const hit = findHitPaneRect(paneRects, panes, point);
    if (!hit) return null;
    return {
      kind: 'replace',
      paneId: hit.paneId,
      previewRect: normalizeRectToContainer(hit.rect, containerRect),
    };
  }

  if (panes.length === 3) {
    const hit = findHitPaneRect(paneRects, panes, point);
    if (!hit) return null;
    const normRect = normalizeRectToContainer(hit.rect, containerRect);
    const variant: ThreePaneVariant = input.threePaneVariant === 'top-wide' ? 'top-wide' : 'bottom-wide';
    const widePane = variant === 'top-wide' ? panes[0] : panes[2];
    if (limit >= 4 && hit.paneId === widePane.id && hit.rect.width > 0) {
      const paneRelX = (point.x - hit.rect.left) / hit.rect.width;
      if (paneRelX <= SPLIT_SIDE_EDGE_THRESHOLD) {
        return {
          kind: variant === 'top-wide' ? 'split-top-left' : 'split-bottom-left',
          previewRect: {
            left: normRect.left,
            top: normRect.top,
            width: normRect.width * 0.5,
            height: normRect.height,
          },
        };
      }
      if (paneRelX >= 1 - SPLIT_SIDE_EDGE_THRESHOLD) {
        return {
          kind: variant === 'top-wide' ? 'split-top-right' : 'split-bottom-right',
          previewRect: {
            left: normRect.left + normRect.width * 0.5,
            top: normRect.top,
            width: normRect.width * 0.5,
            height: normRect.height,
          },
        };
      }
    }
    return {
      kind: 'replace',
      paneId: hit.paneId,
      previewRect: normRect,
    };
  }

  const hit = findHitPaneRect(paneRects, panes, point);
  if (!hit) return null;
  return {
    kind: 'replace',
    paneId: hit.paneId,
    previewRect: normalizeRectToContainer(hit.rect, containerRect),
  };
}

function getDefaultStorage(): SplitWorkspaceStorage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: SplitWorkspaceStorage }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function readSplitWorkspaceState(
  storage: SplitWorkspaceStorage | null | undefined = getDefaultStorage(),
): SplitWorkspaceState {
  if (!storage) {
    return createEmptySplitWorkspaceState();
  }
  try {
    const raw = storage.getItem(SPLIT_WORKSPACE_STORAGE_KEY);
    if (!raw) return createEmptySplitWorkspaceState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return createEmptySplitWorkspaceState();
    }
    return normalizeSplitWorkspaceState(parsed as Partial<SplitWorkspaceState>);
  } catch {
    return createEmptySplitWorkspaceState();
  }
}

export function writeSplitWorkspaceState(
  storage: SplitWorkspaceStorage | null | undefined,
  state: SplitWorkspaceState,
): boolean {
  if (!storage) {
    return false;
  }
  try {
    const normalized = normalizeSplitWorkspaceState(state);
    storage.setItem(SPLIT_WORKSPACE_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}
