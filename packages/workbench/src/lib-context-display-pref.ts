/**
 * Where the session inspector shows the context breakdown and the quota ring, plus which
 * inspector sections start folded. Pure parsing plus a localStorage-backed store: nothing here
 * touches the DOM at import time, and no backend is involved.
 */
import { createStore, shallowEqual, useStore, useStoreSelector } from './lib-store.ts';

export type ContextDisplayLocation = 'sidebar' | 'popover' | 'both';

/**
 * What Enter does while a reply is still running:
 * - `auto`: steer when the runtime can do it losslessly, otherwise queue — never kills the running turn;
 * - `steer`: always jump the queue, interrupting the running turn when steering is impossible;
 * - `queue`: always wait for the turn to end.
 */
export type ActiveSendBehavior = 'auto' | 'steer' | 'queue';

export type OverviewSectionId =
  | 'environment'
  | 'context'
  | 'connectors'
  | 'outputs'
  | 'background'
  | 'changes';

export interface ContextDisplayPref {
  contextDisplayLocation: ContextDisplayLocation;
  quotaDisplayLocation: ContextDisplayLocation;
  activeSendBehavior: ActiveSendBehavior;
  overviewCollapsedSections: OverviewSectionId[];
}

export const CONTEXT_DISPLAY_PREF_KEY = 'crossnode.contextDisplayPref.v1';

export const OVERVIEW_SECTION_IDS: readonly OverviewSectionId[] = [
  'environment',
  'context',
  'connectors',
  'outputs',
  'background',
  'changes',
];

const VALID_LOCATIONS: ReadonlySet<string> = new Set<ContextDisplayLocation>(['sidebar', 'popover', 'both']);
const VALID_SECTIONS: ReadonlySet<string> = new Set<OverviewSectionId>(OVERVIEW_SECTION_IDS);
const VALID_SEND_BEHAVIORS: ReadonlySet<string> = new Set<ActiveSendBehavior>(['auto', 'steer', 'queue']);

export function defaultContextDisplayPref(): ContextDisplayPref {
  return {
    contextDisplayLocation: 'both',
    quotaDisplayLocation: 'both',
    // Native Claude Code feel: Enter never kills the running reply — it steers when the runtime can do that
    // losslessly and queues otherwise. Interrupting stays an explicit action (Alt+Enter / the split button).
    activeSendBehavior: 'auto',
    // Connectors start folded; every other section starts open.
    overviewCollapsedSections: ['connectors'],
  };
}

function parseLocation(value: unknown, fallback: ContextDisplayLocation): ContextDisplayLocation {
  return typeof value === 'string' && VALID_LOCATIONS.has(value)
    ? (value as ContextDisplayLocation)
    : fallback;
}

function parseSendBehavior(value: unknown, fallback: ActiveSendBehavior): ActiveSendBehavior {
  return typeof value === 'string' && VALID_SEND_BEHAVIORS.has(value)
    ? (value as ActiveSendBehavior)
    : fallback;
}

/** Safe JSON parsing: anything unreadable or shaped wrong falls back to the defaults. */
export function parseContextDisplayPref(raw: string | null | undefined): ContextDisplayPref {
  const defaults = defaultContextDisplayPref();
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const saved = parsed as Record<string, unknown>;
    const collapsed = Array.isArray(saved.overviewCollapsedSections)
      ? saved.overviewCollapsedSections.filter(
          (id: unknown): id is OverviewSectionId => typeof id === 'string' && VALID_SECTIONS.has(id),
        )
      : defaults.overviewCollapsedSections;
    return {
      contextDisplayLocation: parseLocation(saved.contextDisplayLocation, defaults.contextDisplayLocation),
      quotaDisplayLocation: parseLocation(saved.quotaDisplayLocation, defaults.quotaDisplayLocation),
      activeSendBehavior: parseSendBehavior(saved.activeSendBehavior, defaults.activeSendBehavior),
      // Unknown ids and duplicates are dropped; the canonical section order is kept.
      overviewCollapsedSections: OVERVIEW_SECTION_IDS.filter((id) => collapsed.includes(id)),
    };
  } catch {
    return defaults;
  }
}

export function readStoredContextDisplayPref(): ContextDisplayPref {
  try {
    if (typeof localStorage === 'undefined') return defaultContextDisplayPref();
    return parseContextDisplayPref(localStorage.getItem(CONTEXT_DISPLAY_PREF_KEY));
  } catch {
    return defaultContextDisplayPref();
  }
}

export const contextDisplayPrefStore = createStore<ContextDisplayPref>(readStoredContextDisplayPref());

function persist(pref: ContextDisplayPref): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CONTEXT_DISPLAY_PREF_KEY, JSON.stringify(pref));
    }
  } catch {
    /* storage full or disabled: the preference stays in memory for this tab */
  }
}

function commit(updater: (current: ContextDisplayPref) => ContextDisplayPref): void {
  const current = contextDisplayPrefStore.get();
  const next = updater(current);
  if (next === current) return;
  contextDisplayPrefStore.set(next);
  persist(next);
}

export function getContextDisplayPref(): ContextDisplayPref {
  return contextDisplayPrefStore.get();
}

export function setContextDisplayLocation(location: ContextDisplayLocation): void {
  commit((current) =>
    current.contextDisplayLocation === location ? current : { ...current, contextDisplayLocation: location },
  );
}

export function setQuotaDisplayLocation(location: ContextDisplayLocation): void {
  commit((current) =>
    current.quotaDisplayLocation === location ? current : { ...current, quotaDisplayLocation: location },
  );
}

export function setActiveSendBehavior(behavior: ActiveSendBehavior): void {
  commit((current) =>
    current.activeSendBehavior === behavior ? current : { ...current, activeSendBehavior: behavior },
  );
}

export function setOverviewSectionCollapsed(id: OverviewSectionId, collapsed: boolean): void {
  commit((current) => {
    const has = current.overviewCollapsedSections.includes(id);
    if (has === collapsed) return current;
    const overviewCollapsedSections = collapsed
      ? OVERVIEW_SECTION_IDS.filter(
          (section) => section === id || current.overviewCollapsedSections.includes(section),
        )
      : current.overviewCollapsedSections.filter((section) => section !== id);
    return { ...current, overviewCollapsedSections: [...overviewCollapsedSections] };
  });
}

export function resetContextDisplayPref(): void {
  const defaults = defaultContextDisplayPref();
  contextDisplayPrefStore.set(defaults);
  persist(defaults);
}

export function useContextDisplayPref(): ContextDisplayPref {
  return useStore(contextDisplayPrefStore);
}

export interface OverviewCollapsedController {
  collapsed: readonly OverviewSectionId[];
  isCollapsed: (id: OverviewSectionId) => boolean;
  setCollapsed: (id: OverviewSectionId, collapsed: boolean) => void;
  toggle: (id: OverviewSectionId) => void;
}

/** Folded sections of the session inspector; the array identity only changes when it must. */
export function useOverviewCollapsed(): OverviewCollapsedController {
  const collapsed = useStoreSelector(
    contextDisplayPrefStore,
    (pref) => pref.overviewCollapsedSections,
    shallowEqual,
  );
  return {
    collapsed,
    isCollapsed: (id) => collapsed.includes(id),
    setCollapsed: setOverviewSectionCollapsed,
    toggle: (id) => setOverviewSectionCollapsed(id, !collapsed.includes(id)),
  };
}
