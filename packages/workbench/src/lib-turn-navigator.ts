export interface TurnNavItem {
  id: string;
  index: number;
  preview: string;
  replyPreview?: string;
  createdAt?: string | null;
  running?: boolean;
  failed?: boolean;
}

export interface TurnNavGroup {
  id: string;
  items: TurnNavItem[];
  startIndex: number;
  endIndex: number;
}

export type TurnNavRailSlot =
  | {
      kind: 'dot';
      id: string;
      groupId: string;
      item: TurnNavItem;
      active: boolean;
    }
  | {
      kind: 'bar';
      id: string;
      groupId: string;
      items: TurnNavItem[];
      active: boolean;
      running: boolean;
      failed: boolean;
      startIndex: number;
      endIndex: number;
    };

export interface TurnOffsetSample {
  id: string;
  top: number;
  bottom: number;
}

export interface ActiveTurnInput {
  samples: readonly TurnOffsetSample[];
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  headInset: number;
}

/** Up to this many turns render 1:1 as individual dots; beyond it, turns group into expandable short bars. */
export const TURN_NAV_MERGE_THRESHOLD = 16;
/** Target maximum turns per group before splitting a busy day into multiple bars. */
export const TURN_NAV_MAX_TURNS_PER_GROUP = 16;
/** Hard cap on total groups so the rail stays compact even for 150+ turn conversations. */
export const TURN_NAV_MAX_GROUPS = 10;

export const TURN_NAV_PREVIEW_MAX_CHARS = 140;
export const TURN_NAV_REPLY_MAX_CHARS = 200;
const TURN_NAV_PREVIEW_SLICE_LIMIT = 600;
const TURN_NAV_REPLY_SLICE_LIMIT = 1000;
const TURN_NAV_EDGE_EPSILON = 4;

const ZH_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const ZH_TW_WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'] as const;
const isTraditionalZhLocale = (locale: string) => /^zh-(?:tw|hk|mo|hant)(?:$|[-_])/i.test(locale);
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const EN_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatTurnNavPreview(
  rawText: string | null | undefined,
  attachmentCount: number,
  labels: {
    attachment: (count: number) => string;
    empty: string;
  },
): string {
  const head = rawText ? rawText.slice(0, TURN_NAV_PREVIEW_SLICE_LIMIT) : '';
  const normalized = head.replace(/\s+/g, ' ').trim();
  if (normalized.length > 0) {
    if (normalized.length <= TURN_NAV_PREVIEW_MAX_CHARS) return normalized;
    return normalized.slice(0, TURN_NAV_PREVIEW_MAX_CHARS - 1).trimEnd() + '…';
  }
  if (attachmentCount > 0) return labels.attachment(attachmentCount);
  return labels.empty;
}

/** Strips noisy markdown syntax in O(1) bounded time so assistant reply excerpts read cleanly. */
export function formatTurnNavReplyPreview(rawText: string | null | undefined): string {
  if (!rawText) return '';
  const head = rawText.slice(0, TURN_NAV_REPLY_SLICE_LIMIT);
  const cleaned = head
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*$/gm, ' ')
    .replace(/<\/?[a-zA-Z][^>\n]{0,40}>/g, ' ')
    .replace(/^[ \t]*(?:#{1,6}\s+|>\s+|[-*+]\s+)/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= TURN_NAV_REPLY_MAX_CHARS) return cleaned;
  return cleaned.slice(0, TURN_NAV_REPLY_MAX_CHARS - 1).trimEnd() + '…';
}

function parseValidDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function localDayKey(date: Date | null): string {
  if (!date) return 'unknown';
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function formatHM(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Formats turn timestamp in AGY's compact local date+time style (e.g. "2026年12月4日 15:44"). */
export function formatTurnNavTimestamp(
  iso: string | null | undefined,
  locale: string = 'zh',
): string {
  const date = parseValidDate(iso);
  if (!date) return '';
  const hm = formatHM(date);
  if (locale.startsWith('en')) {
    return `${EN_MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} ${hm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

/** Formats short row time ("13:24") inside a merged short-bar cluster card. */
export function formatTurnNavShortTime(
  iso: string | null | undefined,
  fallbackIndex: number,
): string {
  const date = parseValidDate(iso);
  return date ? formatHM(date) : `#${fallbackIndex}`;
}

/** Formats a merged bar's heading in AGY's style (e.g. "11月21日周六, 13:24 - 17:21"). */
export function formatTurnNavBarHeading(
  items: readonly TurnNavItem[],
  locale: string = 'zh',
): string {
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return '';

  const startDate = parseValidDate(first.createdAt);
  const endDate = parseValidDate(last.createdAt);
  const isEn = locale.startsWith('en');
  const isZhTw = isTraditionalZhLocale(locale);

  if (!startDate || !endDate) {
    return isEn
      ? `Turns ${first.index}–${last.index}`
      : isZhTw
        ? `第 ${first.index} - ${last.index} 輪`
        : `第 ${first.index} - ${last.index} 轮`;
  }

  const sameDay = localDayKey(startDate) === localDayKey(endDate);
  if (sameDay) {
    const startHM = formatHM(startDate);
    const endHM = formatHM(endDate);
    const range = startHM === endHM ? startHM : `${startHM} - ${endHM}`;
    if (isEn) {
      const enRange = startHM === endHM ? startHM : `${startHM} – ${endHM}`;
      return `${EN_WEEKDAYS[startDate.getDay()]}, ${EN_MONTHS[startDate.getMonth()]} ${startDate.getDate()}, ${enRange}`;
    }
    const weekdays = isZhTw ? ZH_TW_WEEKDAYS : ZH_WEEKDAYS;
    return `${startDate.getMonth() + 1}月${startDate.getDate()}日${weekdays[startDate.getDay()]}, ${range}`;
  }

  const sameYear = startDate.getFullYear() === endDate.getFullYear();
  if (isEn) {
    const left = sameYear
      ? `${EN_MONTHS[startDate.getMonth()]} ${startDate.getDate()}`
      : `${EN_MONTHS[startDate.getMonth()]} ${startDate.getDate()}, ${startDate.getFullYear()}`;
    const right = sameYear
      ? `${EN_MONTHS[endDate.getMonth()]} ${endDate.getDate()}`
      : `${EN_MONTHS[endDate.getMonth()]} ${endDate.getDate()}, ${endDate.getFullYear()}`;
    return `${left} – ${right}`;
  }
  const left = sameYear
    ? `${startDate.getMonth() + 1}月${startDate.getDate()}日`
    : `${startDate.getFullYear()}年${startDate.getMonth() + 1}月${startDate.getDate()}日`;
  const right = sameYear
    ? `${endDate.getMonth() + 1}月${endDate.getDate()}日`
    : `${endDate.getFullYear()}年${endDate.getMonth() + 1}月${endDate.getDate()}日`;
  return `${left} - ${right}`;
}

/**
 * Partitions turns into balanced day/session groups for AGY's expandable short-bar rail.
 * Short chats (<= mergeThreshold) stay as one unmerged group.
 */
export function partitionTurnNavGroups(
  items: readonly TurnNavItem[],
  options?: {
    mergeThreshold?: number;
    maxTurnsPerGroup?: number;
    maxGroups?: number;
  },
): TurnNavGroup[] {
  if (items.length === 0) return [];
  const mergeThreshold = Math.max(4, options?.mergeThreshold ?? TURN_NAV_MERGE_THRESHOLD);
  const maxTurnsPerGroup = Math.max(4, options?.maxTurnsPerGroup ?? TURN_NAV_MAX_TURNS_PER_GROUP);
  const maxGroups = Math.max(2, options?.maxGroups ?? TURN_NAV_MAX_GROUPS);

  if (items.length <= mergeThreshold) {
    const first = items[0]!;
    const last = items[items.length - 1]!;
    return [
      {
        id: `group:${first.id}:${last.id}`,
        items: [...items],
        startIndex: first.index,
        endIndex: last.index,
      },
    ];
  }

  // 1. Group turns by contiguous local calendar day.
  const dayRuns: TurnNavItem[][] = [];
  let currentKey = '';
  for (const item of items) {
    const key = localDayKey(parseValidDate(item.createdAt));
    if (dayRuns.length === 0 || key !== currentKey) {
      dayRuns.push([item]);
      currentKey = key;
    } else {
      dayRuns[dayRuns.length - 1]!.push(item);
    }
  }

  // 2. Split busy days into balanced chunks of <= maxTurnsPerGroup.
  const rawGroups: TurnNavItem[][] = [];
  for (const run of dayRuns) {
    if (run.length <= maxTurnsPerGroup) {
      rawGroups.push(run);
      continue;
    }
    const chunkCount = Math.ceil(run.length / maxTurnsPerGroup);
    const baseSize = Math.floor(run.length / chunkCount);
    const extra = run.length % chunkCount;
    let offset = 0;
    for (let c = 0; c < chunkCount; c++) {
      const size = baseSize + (c < extra ? 1 : 0);
      rawGroups.push(run.slice(offset, offset + size));
      offset += size;
    }
  }

  // 3. Cap total group count by merging the smallest adjacent pair.
  while (rawGroups.length > maxGroups) {
    let bestIdx = 0;
    let bestSum = Infinity;
    for (let i = 0; i < rawGroups.length - 1; i++) {
      const sum = rawGroups[i]!.length + rawGroups[i + 1]!.length;
      if (sum < bestSum) {
        bestSum = sum;
        bestIdx = i;
      }
    }
    const merged = [...rawGroups[bestIdx]!, ...rawGroups[bestIdx + 1]!];
    rawGroups.splice(bestIdx, 2, merged);
  }

  return rawGroups.map((group) => {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    return {
      id: `group:${first.id}:${last.id}`,
      items: group,
      startIndex: first.index,
      endIndex: last.index,
    };
  });
}

/**
 * Builds AGY's accordion rail slots:
 * - Exactly one group is expanded into individual round dots at a time (either `expandedGroupId`
 *   chosen by clicking a short bar, or the group containing `activeId`, defaulting to the latest group).
 * - All other multi-turn groups — both above and below the expanded group — fold into short vertical bars.
 */
export function buildTurnNavRailSlots(
  items: readonly TurnNavItem[],
  activeId: string | null,
  options?: {
    expandedGroupId?: string | null;
    mergeThreshold?: number;
    maxTurnsPerGroup?: number;
    maxGroups?: number;
  },
): {
  slots: TurnNavRailSlot[];
  groups: TurnNavGroup[];
  expandedGroupId: string | null;
  activeGroupId: string | null;
} {
  const groups = partitionTurnNavGroups(items, options);
  if (groups.length === 0) {
    return { slots: [], groups: [], expandedGroupId: null, activeGroupId: null };
  }

  const activeGroup = activeId
    ? (groups.find((group) => group.items.some((item) => item.id === activeId)) ?? null)
    : null;
  const activeGroupId = activeGroup?.id ?? groups[groups.length - 1]!.id;

  const requestedExpanded =
    options?.expandedGroupId && groups.some((group) => group.id === options.expandedGroupId)
      ? options.expandedGroupId
      : null;
  const expandedGroupId = requestedExpanded ?? activeGroupId;

  const slots: TurnNavRailSlot[] = [];
  for (const group of groups) {
    if (group.id === expandedGroupId || group.items.length === 1) {
      for (const item of group.items) {
        slots.push({
          kind: 'dot',
          id: item.id,
          groupId: group.id,
          item,
          active: item.id === activeId,
        });
      }
    } else {
      slots.push({
        kind: 'bar',
        id: group.id,
        groupId: group.id,
        items: group.items,
        active: group.items.some((item) => item.id === activeId),
        running: group.items.some((item) => item.running),
        failed: group.items.some((item) => item.failed),
        startIndex: group.startIndex,
        endIndex: group.endIndex,
      });
    }
  }

  return { slots, groups, expandedGroupId, activeGroupId };
}

export function resolveActiveTurnId(input: ActiveTurnInput): string | null {
  const { samples, scrollTop, scrollHeight, clientHeight, headInset } = input;
  if (samples.length === 0) return null;

  // When the entire conversation fits without scrolling, highlight the latest turn.
  if (scrollHeight <= clientHeight + TURN_NAV_EDGE_EPSILON) {
    return samples[samples.length - 1]!.id;
  }

  // When scrolled to the bottom, always anchor to the latest turn even if it is short.
  if (scrollHeight - scrollTop - clientHeight <= TURN_NAV_EDGE_EPSILON) {
    return samples[samples.length - 1]!.id;
  }

  // When scrolled to the very top, anchor to the first turn.
  if (scrollTop <= TURN_NAV_EDGE_EPSILON) {
    return samples[0]!.id;
  }

  const safeHead = Math.max(0, headInset);
  const visibleHeight = Math.max(120, clientHeight - safeHead);
  const readingLine = safeHead + Math.min(96, Math.max(32, visibleHeight * 0.18));

  let active = samples[0]!.id;
  for (const sample of samples) {
    if (sample.top <= readingLine) {
      active = sample.id;
    } else {
      break;
    }
  }
  return active;
}
