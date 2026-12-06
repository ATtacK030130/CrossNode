import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TURN_NAV_MAX_GROUPS,
  TURN_NAV_MERGE_THRESHOLD,
  buildTurnNavRailSlots,
  formatTurnNavBarHeading,
  formatTurnNavPreview,
  formatTurnNavReplyPreview,
  formatTurnNavShortTime,
  formatTurnNavTimestamp,
  resolveActiveTurnId,
  type TurnNavItem,
} from '../packages/workbench/src/lib-turn-navigator.ts';

const labels = {
  attachment: (count: number) => `[${count} 个附件]`,
  empty: '（空消息）',
};

test('formatTurnNavPreview normalizes whitespace, truncates long text, and handles attachment/empty fallbacks', () => {
  assert.equal(formatTurnNavPreview('  第一行\n\n  第二行\t内容  ', 0, labels), '第一行 第二行 内容');
  assert.equal(formatTurnNavPreview('   ', 2, labels), '[2 个附件]');
  assert.equal(formatTurnNavPreview('', 0, labels), '（空消息）');

  const longText = 'a'.repeat(200);
  const preview = formatTurnNavPreview(longText, 0, labels);
  assert.equal(preview.length, 140);
  assert.ok(preview.endsWith('…'));
});

test('formatTurnNavReplyPreview strips markdown syntax, HTML tags, and table rules cleanly in O(1) bounded time', () => {
  const md = '### 已完成方案 A\n\n| 列A | 列B |\n|---|---|\n- 更新了 **[antigravity-pulse](https://example.com)** 与 <details>`sidecar`</details> 后台\n```ts\nconst x = 1;\n```';
  const cleaned = formatTurnNavReplyPreview(md);
  assert.equal(cleaned, '已完成方案 A | 列A | 列B | 更新了 antigravity-pulse 与 sidecar 后台 const x = 1;');
  assert.equal(formatTurnNavReplyPreview(''), '');

  const huge = '内容 '.repeat(20_000);
  const bounded = formatTurnNavReplyPreview(huge);
  assert.equal(bounded.length, 200);
  assert.ok(bounded.endsWith('…'));
});

test('formatTurnNavTimestamp, short time, and merged bar headings match AGY formatting', () => {
  const start = new Date(2026, 10, 21, 13, 24, 0).toISOString(); // 2026-11-21 Sat 13:24
  const end = new Date(2026, 10, 21, 17, 21, 0).toISOString();   // 2026-11-21 Sat 17:21
  const nextDay = new Date(2026, 10, 22, 9, 5, 0).toISOString();

  assert.equal(formatTurnNavTimestamp(start, 'zh-CN'), '2026年11月21日 13:24');
  assert.equal(formatTurnNavTimestamp(start, 'en'), 'Nov 21, 2026 13:24');
  assert.equal(formatTurnNavShortTime(start, 1), '13:24');
  assert.equal(formatTurnNavShortTime(null, 4), '#4');

  const sameDayItems: TurnNavItem[] = [
    { id: 't-1', index: 1, preview: 'A', createdAt: start },
    { id: 't-2', index: 2, preview: 'B', createdAt: end },
  ];
  assert.equal(formatTurnNavBarHeading(sameDayItems, 'zh-CN'), '11月21日周六, 13:24 - 17:21');
  assert.equal(formatTurnNavBarHeading(sameDayItems, 'en'), 'Sat, Nov 21, 13:24 – 17:21');

  const multiDayItems: TurnNavItem[] = [
    { id: 't-1', index: 1, preview: 'A', createdAt: start },
    { id: 't-2', index: 2, preview: 'B', createdAt: nextDay },
  ];
  assert.equal(formatTurnNavBarHeading(multiDayItems, 'zh-CN'), '11月21日 - 11月22日');
  assert.equal(formatTurnNavBarHeading(multiDayItems, 'en'), 'Nov 21 – Nov 22');

  const noDateItems: TurnNavItem[] = [
    { id: 't-1', index: 1, preview: 'A' },
    { id: 't-5', index: 5, preview: 'B' },
  ];
  assert.equal(formatTurnNavBarHeading(noDateItems, 'zh-CN'), '第 1 - 5 轮');
  assert.equal(formatTurnNavBarHeading(noDateItems, 'en'), 'Turns 1–5');
});

test('buildTurnNavRailSlots expands one active or clicked group into dots and folds all other groups into short bars', () => {
  const makeSameDay = (count: number): TurnNavItem[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `t-${i + 1}`,
      index: i + 1,
      preview: `Turn ${i + 1}`,
      createdAt: new Date(2026, 10, 21, 10, i).toISOString(),
    }));

  // 16 turns (<= threshold): all individual dots, zero bars.
  const shortRes = buildTurnNavRailSlots(makeSameDay(TURN_NAV_MERGE_THRESHOLD), 't-2');
  assert.equal(shortRes.slots.length, TURN_NAV_MERGE_THRESHOLD);
  assert.equal(shortRes.slots.every((s) => s.kind === 'dot'), true);
  assert.equal(shortRes.slots.find((s) => s.active)?.id, 't-2');

  // 62 turns on one day -> 4 balanced groups [16, 16, 15, 15].
  // When active turn is at the bottom (t-62): [bar 1, bar 2, bar 3, 15 dots].
  const items62 = makeSameDay(62);
  const bottomRes = buildTurnNavRailSlots(items62, 't-62');
  assert.equal(bottomRes.groups.length, 4);
  assert.equal(bottomRes.slots.slice(0, 3).every((s) => s.kind === 'bar'), true);
  assert.equal(bottomRes.slots.slice(3).every((s) => s.kind === 'dot'), true);
  assert.equal(bottomRes.slots.filter((s) => s.kind === 'dot').length, 15);

  // Clicking bar #3 expands group 3 into its dots while folding group 4 into a bottom bar!
  const group3Id = bottomRes.groups[2]!.id;
  const expandedMid = buildTurnNavRailSlots(items62, 't-62', { expandedGroupId: group3Id });
  assert.equal(expandedMid.slots[0]!.kind, 'bar');
  assert.equal(expandedMid.slots[1]!.kind, 'bar');
  const midDots = expandedMid.slots.filter((s) => s.kind === 'dot');
  assert.equal(midDots.length, bottomRes.groups[2]!.items.length);
  assert.equal(expandedMid.slots[expandedMid.slots.length - 1]!.kind, 'bar');
  // Bottom bar (group 4) still carries active=true since activeId is t-62.
  assert.equal(expandedMid.slots[expandedMid.slots.length - 1]!.active, true);

  // 180 turns across 15 days -> strictly capped at TURN_NAV_MAX_GROUPS, every turn covered.
  const multiDayLong: TurnNavItem[] = Array.from({ length: 180 }, (_, i) => ({
    id: `m-${i + 1}`,
    index: i + 1,
    preview: `Turn ${i + 1}`,
    createdAt: new Date(2026, 10, 1 + Math.floor(i / 12), 10, i % 12).toISOString(),
  }));
  const capped = buildTurnNavRailSlots(multiDayLong, 'm-180');
  assert.ok(capped.groups.length <= TURN_NAV_MAX_GROUPS);
  const totalCovered = capped.groups.reduce((sum, g) => sum + g.items.length, 0);
  assert.equal(totalCovered, 180, 'every single turn remains reachable across groups');
});

test('resolveActiveTurnId handles fits-viewport, top edge, bottom edge, and mid-scroll reading line', () => {
  const samples = [
    { id: 't-1', top: -620, bottom: -120 },
    { id: 't-2', top: 60, bottom: 520 },
    { id: 't-3', top: 560, bottom: 980 },
  ];

  assert.equal(
    resolveActiveTurnId({
      samples,
      scrollTop: 0,
      scrollHeight: 600,
      clientHeight: 700,
      headInset: 80,
    }),
    't-3',
  );

  assert.equal(
    resolveActiveTurnId({
      samples,
      scrollTop: 900,
      scrollHeight: 1600,
      clientHeight: 700,
      headInset: 80,
    }),
    't-3',
  );

  assert.equal(
    resolveActiveTurnId({
      samples,
      scrollTop: 0,
      scrollHeight: 1600,
      clientHeight: 700,
      headInset: 80,
    }),
    't-1',
  );

  assert.equal(
    resolveActiveTurnId({
      samples,
      scrollTop: 420,
      scrollHeight: 1600,
      clientHeight: 700,
      headInset: 80,
    }),
    't-2',
  );
});
