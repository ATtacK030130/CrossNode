/**
 * Click-to-visible timing for project-file previews in the task browser panel.
 * Records only stage names and milliseconds (no paths or URLs). The last 20
 * completed opens are kept in memory and exposed for diagnosis as
 * `window.__crossnodeBrowserOpenTimings`; nothing is persisted or sent.
 */
export interface BrowserOpenTimingEntry {
  browser_id: string;
  /** Milliseconds since the click for each frontend stage, first occurrence only. */
  marks: Record<string, number>;
  /** Host-reported stage timing returned by `task_browsers.open`. */
  backend?: unknown;
  outcome?: 'visible' | 'cancelled' | 'failed';
  at: string;
}

const LIMIT = 20;
const MAX_ACTIVE = 16;
const active = new Map<string, { started: number; entry: BrowserOpenTimingEntry }>();
const recent: BrowserOpenTimingEntry[] = [];
const round = (value: number) => Math.round(value * 10) / 10;

function publish() {
  try {
    (window as unknown as { __crossnodeBrowserOpenTimings?: BrowserOpenTimingEntry[] }).__crossnodeBrowserOpenTimings = recent;
  } catch {
    /* Non-browser test environments have no window. */
  }
}

export function startBrowserOpenTiming(browserId: string) {
  if (active.size >= MAX_ACTIVE) active.delete(active.keys().next().value!);
  active.set(browserId, {
    started: performance.now(),
    entry: { browser_id: browserId, marks: {}, at: new Date().toISOString() },
  });
}

export function markBrowserOpenTiming(browserId: string, stage: string) {
  const current = active.get(browserId);
  if (current && !(stage in current.entry.marks)) current.entry.marks[stage] = round(performance.now() - current.started);
}

export function attachBrowserOpenBackendTiming(browserId: string, timing: unknown) {
  const current = active.get(browserId);
  if (current && timing && typeof timing === 'object') current.entry.backend = timing;
}

export function finishBrowserOpenTiming(browserId: string, outcome: NonNullable<BrowserOpenTimingEntry['outcome']>) {
  const current = active.get(browserId);
  if (!current) return;
  active.delete(browserId);
  current.entry.marks[outcome] = round(performance.now() - current.started);
  current.entry.outcome = outcome;
  recent.push(current.entry);
  if (recent.length > LIMIT) recent.splice(0, recent.length - LIMIT);
  publish();
  if (outcome === 'visible') console.debug('[crossnode] browser open timing', current.entry);
}

export function recentBrowserOpenTimings(): readonly BrowserOpenTimingEntry[] {
  return recent;
}
