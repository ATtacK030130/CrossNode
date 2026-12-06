import { subagentTerminal } from '../../contracts/src/native-subagents-terminal.ts';
import type { NativeSubagentRecord } from '../../contracts/src/native-subagents.ts';

export type SubagentFilter = 'all' | 'running' | 'attention' | 'ended';
export const subagentNeedsAttention = (item: NativeSubagentRecord) =>
  item.status === 'waiting_input' || item.status === 'waiting_approval';

export function subagentStopKey(
  item: Pick<NativeSubagentRecord, 'id' | 'attempt_seq' | 'attempt_id' | 'started_at'>,
): string {
  return `${item.id}:${item.attempt_seq ?? 1}:${item.attempt_id ?? ''}`;
}

export function subagentPollIntervalMs(input: {
  hidden: boolean;
  hasActive: boolean;
  streamLive: boolean;
  hasError?: boolean;
}): number | null {
  if (input.hidden) return null;
  if (input.hasError) return 5000;
  if (!input.streamLive) return 5000;
  return input.hasActive ? 15000 : null;
}

export function subagentRefreshErrorCode(
  error?: { code?: string; httpStatus?: number | null } | null,
): string {
  const code = error?.code?.trim();
  if (!code) return '';
  return error?.httpStatus ? `${code} ${error.httpStatus}` : code;
}

/** Monotonically merge detail events by sequence without dropping previously loaded intervals. */
export function mergeSubagentEvents<T extends { sequence: number }>(
  existing: readonly T[],
  incoming: readonly T[],
): { events: T[]; gapAfter: number | null; gapBefore: number | null } {
  const previousMax = existing.length ? existing[existing.length - 1]!.sequence : null;
  const incomingMin = incoming.length ? Math.min(...incoming.map(event => event.sequence)) : null;
  const map = new Map<number, T>();
  for (const event of existing) map.set(event.sequence, event);
  for (const event of incoming) map.set(event.sequence, event);
  const events = [...map.values()].sort((a, b) => a.sequence - b.sequence);
  const hasGap = previousMax !== null && incomingMin !== null && incomingMin > previousMax + 1;
  return {
    events,
    gapAfter: hasGap ? previousMax : null,
    gapBefore: hasGap ? incomingMin : null,
  };
}

export function subagentCounts(records: NativeSubagentRecord[]) {
  return records.reduce((counts, item) => {
    counts.total++;
    if (subagentTerminal(item.status)) counts.ended++;
    else counts.active++;
    if (subagentNeedsAttention(item)) counts.attention++;
    return counts;
  }, {total: 0, active: 0, ended: 0, attention: 0});
}

/** Updated timestamps do not reorder a list while the user is reading it. */
export function orderedSubagents(records: NativeSubagentRecord[]) {
  return [...records].sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id));
}

export function filterSubagents(records: NativeSubagentRecord[], filter: SubagentFilter, query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return orderedSubagents(records).filter(item => {
    if (filter === 'running' && subagentTerminal(item.status)) return false;
    if (filter === 'attention' && !subagentNeedsAttention(item)) return false;
    if (filter === 'ended' && !subagentTerminal(item.status)) return false;
    const text = [item.title, item.task, item.owner_name, item.model ?? '', item.provider].join(' ').toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  });
}

export function subagentElapsed(item: NativeSubagentRecord, now: number) {
  const start = Date.parse(item.started_at);
  const end = item.ended_at ? Date.parse(item.ended_at) : subagentTerminal(item.status) ? Date.parse(item.updated_at) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '—';
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}m`;
}

export function subagentAncestors(item: NativeSubagentRecord, records: NativeSubagentRecord[]) {
  const ancestors: NativeSubagentRecord[] = [];
  const byNative = new Map<string, NativeSubagentRecord>();
  for (const row of records) {
    if (row.session_id !== item.session_id) continue;
    byNative.set(row.native_id, row);
    for (const alias of row.aliases ?? []) byNative.set(alias, row);
  }
  const seen = new Set([item.native_id, ...(item.aliases ?? [])]);
  let parent = item.parent_native_id;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const row = byNative.get(parent);
    if (!row) break;
    ancestors.unshift(row);
    parent = row.parent_native_id;
  }
  return ancestors;
}

/** Build once per server refresh, not once per elapsed-time tick or visible row. */
export function indexSubagents(records: NativeSubagentRecord[]) {
  const sessions = new Map<string, Map<string, NativeSubagentRecord>>();
  const children = new Map<string, number>();
  const ancestors = new Map<string, NativeSubagentRecord[]>();
  for (const item of records) {
    let session = sessions.get(item.session_id);
    if (!session) sessions.set(item.session_id, session = new Map());
    session.set(item.native_id, item);
    for (const alias of item.aliases ?? []) session.set(alias, item);
  }
  for (const item of records) {
    const session = sessions.get(item.session_id)!;
    const parent = item.parent_native_id ? session.get(item.parent_native_id) : undefined;
    if (parent && parent.id !== item.id) children.set(parent.id, (children.get(parent.id) ?? 0) + 1);
    const branch: NativeSubagentRecord[] = [], seen = new Set([item.native_id, ...(item.aliases ?? [])]);
    let next = parent && parent.id !== item.id ? parent : undefined;
    while (next && !seen.has(next.native_id)) {
      seen.add(next.native_id);
      for (const alias of next.aliases ?? []) seen.add(alias);
      branch.unshift(next);
      next = next.parent_native_id ? session.get(next.parent_native_id) : undefined;
    }
    ancestors.set(item.id, branch);
  }
  return {children, ancestors};
}

export function subagentStepEvents<T extends {sequence: number; kind: string; payload: unknown}>(events: T[]) {
  const object = (value: unknown): Record<string, unknown> | null => typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
  return events.map(event => {
    const payload = object(event.payload);
    const native = object(payload?.native) ?? payload;
    const nested = native?.method === 'crossnode/subagentEvent' ? object(native.params)?.event : undefined;
    const child = object(nested);
    // DSH emits its session event directly inside the child envelope.
    const normalized = child && typeof child.type === 'string' && child.type.includes('/') && child.data
      ? {method:'session.event', params:{event:child}} : nested ?? native;
    return {...event, payload: {native: normalized}};
  });
}

export function subagentGroups(records: NativeSubagentRecord[], team: boolean) {
  const groups = new Map<string, {id: string; name: string; records: NativeSubagentRecord[]}>();
  for (const item of records) {
    const id = team ? item.member_id ?? item.owner_name + ':' + item.provider : 'single';
    let group = groups.get(id);
    if (!group) groups.set(id, group = {id, name: item.owner_name, records: []});
    group.records.push(item);
  }
  return [...groups.values()];
}

export const SUBAGENT_COMPACT_MAX_WIDTH = 960;
export const SUBAGENT_CHAT_COLUMN_WIDTH = 760;
export const SUBAGENT_RAIL_WIDTH = 260;
export const SUBAGENT_RAIL_GAP = 24;
export const SUBAGENT_RAIL_EDGE = 14;

export interface SubagentRailLayoutMetrics {
  compact: boolean;
  reserve: number;
  railLeft: number | null;
}

/**
 * Continuous anchored-rail geometry:
 * - Keeps the centered chat column stationary when the right gutter already fits
 *   [gap + railWidth + edge].
 * - Smoothly adds only the minimum right reserve as the layout narrows, capping at
 *   [gap + railWidth + edge - chatPad] once the chat column reaches its left padding.
 * - Anchors the rail at a constant `gap` to the right of the rendered chat column.
 */
export function resolveSubagentRailLayout(input: {
  width: number;
  hasTasks: boolean;
  chatPad?: number;
  scrollbar?: number;
  columnWidth?: number;
  railWidth?: number;
  gap?: number;
  edge?: number;
  compactMaxWidth?: number;
}): SubagentRailLayoutMetrics {
  const compactMaxWidth = input.compactMaxWidth ?? SUBAGENT_COMPACT_MAX_WIDTH;
  const width = Math.max(0, input.width);
  const compact = width <= compactMaxWidth;
  if (compact || !input.hasTasks) {
    return { compact, reserve: 0, railLeft: null };
  }
  const chatPad = Math.max(0, input.chatPad ?? 24);
  const scrollbar = Math.max(0, input.scrollbar ?? 12);
  const columnWidth = Math.max(0, input.columnWidth ?? SUBAGENT_CHAT_COLUMN_WIDTH);
  const railWidth = Math.max(0, input.railWidth ?? SUBAGENT_RAIL_WIDTH);
  const gap = Math.max(0, input.gap ?? SUBAGENT_RAIL_GAP);
  const edge = Math.max(0, input.edge ?? SUBAGENT_RAIL_EDGE);

  const usable = Math.max(0, width - scrollbar);
  const neededRight = gap + railWidth + edge;
  const maxReserve = Math.max(0, neededRight - chatPad);
  const rawReserve = 2 * neededRight - (usable - columnWidth);
  const reserve = Math.round(Math.max(0, Math.min(maxReserve, rawReserve)) * 100) / 100;

  const available = Math.max(0, usable - 2 * chatPad - reserve);
  const actualColumn = Math.min(columnWidth, available);
  const colRight = chatPad + (available + actualColumn) / 2;
  const railLeft = Math.round((colRight + gap) * 100) / 100;
  return { compact: false, reserve, railLeft };
}
