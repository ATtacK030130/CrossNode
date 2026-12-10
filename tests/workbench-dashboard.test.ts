import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  quotaLevel,
  quotaSummary,
  quotaUsedPercent,
  quotaViews,
  quotaDisplayViews,
  quotaCompactSegments,
  quotaResetText,
  quotaResetShortText,
  quotaResetPending,
  quotaEffectiveReset,
  readingAge,
  type QuotaWindow,
} from '../packages/workbench/src/lib-quota-presentation.ts';
import { antigravityCompactQuotaSegments } from '../packages/workbench/src/lib-antigravity-quota.ts';

const ratio = (
  id: string,
  used: number,
  resets_at: string | null = null,
  extra: Partial<QuotaWindow> = {},
): QuotaWindow => ({
  id,
  used_percent: used,
  unit: 'percent',
  resets_at,
  window_minutes: id === 'five-hour' ? 300 : 10080,
  ...extra,
});

test('compact control keeps both exhausted short allowance and weekly usage, with reset countdown', () => {
  const now = Date.parse('2026-11-03T05:00:00Z');
  const windows = [
    ratio('five-hour', 100, '2026-11-03T07:40:00Z'),
    ratio('weekly', 53, '2026-11-05T02:00:00Z'),
  ];
  const segments = quotaCompactSegments(windows, now);
  assert.deepEqual(
    segments.map((segment) => segment.text),
    ['5h', '周 53%'],
    'exhausted drops the state word; red level and countdown carry it',
  );
  assert.equal(segments[0].spoken, '5h 已用尽');
  assert.equal(segments[0].reset, '2小时40分后重置');
  assert.equal(segments[0].resetShort, '2h40m');
  assert.equal(segments[0].narrowState, '100%', 'narrow toolbars swap the hidden countdown for the percentage');
  assert.equal(segments[1].narrowState, '');
  assert.equal(segments[0].level, 'full');
  assert.equal(segments[1].reset, '');
  assert.equal(segments[1].resetShort, '');
  // Without a known reset time the chip still says how much is used.
  assert.equal(quotaCompactSegments([ratio('five-hour', 100, null)], now)[0].text, '5h 100%');
  // Compact countdown stays Latin and drops zero tails.
  assert.equal(
    quotaCompactSegments([ratio('weekly', 100, '2026-11-09T05:00:00Z')], now)[0].resetShort,
    '6d',
  );
  assert.equal(
    quotaCompactSegments([ratio('five-hour', 100, '2026-11-03T05:30:00Z')], now)[0].resetShort,
    '30m',
  );
  const view = quotaViews(windows)[0];
  assert.equal(view.kind === 'ratio' && view.usedPercent, 100);
  assert.equal(view.kind === 'ratio' && view.remainingPercent, 0);
});

test('compact chip follows the same rules for Codex, OpenCode Go and DeepSeek readings', () => {
  const now = Date.parse('2026-11-03T05:00:00Z');
  // Codex: primary/secondary windows keyed by limit id, no `limited` flag.
  const codex = quotaCompactSegments([
    ratio('codex:primary', 100, '2026-11-03T07:40:00Z', { label: '5 小时', window_minutes: 300 }),
    ratio('codex:secondary', 40, '2026-11-08T05:00:00Z', { label: '每周', window_minutes: 10080 }),
  ], now, 'codex');
  assert.deepEqual(codex.map((s) => [s.text, s.resetShort, s.narrowState]), [['5h', '2h40m', '100%'], ['周 40%', '', '']]);
  // Codex after the deadline: plain 0%, no projected countdown (only Claude projects lazily).
  const codexReset = quotaCompactSegments([
    ratio('codex:primary', 100, '2026-11-03T04:00:00Z', { window_minutes: 300 }),
  ], now, 'codex');
  assert.deepEqual(codexReset.map((s) => [s.text, s.resetShort]), [['5h 0%', '']]);
  // OpenCode Go: rate-limited below 100% keeps its state word and gets the countdown.
  const go = quotaCompactSegments([
    ratio('opencode-go-rolling', 80, '2026-11-03T07:40:00Z', { window_minutes: 300, limited: true }),
    ratio('opencode-go-weekly', 30, '2026-11-08T05:00:00Z', { window_minutes: 10080 }),
    { id: 'opencode-go-monthly', unit: 'percent', used_percent: 50, calendar_period: 'month', resets_at: '2026-12-01T00:00:00Z' },
  ], now, 'dsh');
  assert.deepEqual(go.map((s) => [s.text, s.resetShort, s.narrowState]), [['5h 受限', '2h40m', ''], ['周 30%', '', '']]);
  // DeepSeek balance: an amount never gets a countdown or a percentage fallback.
  const [balance] = quotaCompactSegments([{ id: 'balance-CNY', unit: 'CNY', remaining: 0 }], now, 'dsh');
  assert.equal(balance.level, 'full');
  assert.equal(balance.resetShort, '');
  assert.equal(balance.narrowState, '');
  assert.match(balance.text, /¥0\.00/);
});

test('five-hour then weekly display order stays fixed when provider order or urgency changes', () => {
  const fiveHour = ratio('five-hour', 20);
  const weekly = ratio('weekly', 97);
  for (const windows of [[weekly, fiveHour], [fiveHour, weekly]]) {
    assert.equal(quotaSummary(windows).view?.id, 'weekly', 'urgency still identifies the limiting allowance');
    assert.deepEqual(quotaDisplayViews(windows).map(view => view.id), ['five-hour', 'weekly']);
    assert.deepEqual(quotaCompactSegments(windows).map(segment => segment.id), ['five-hour', 'weekly']);
  }
  assert.deepEqual(quotaDisplayViews([
    { id: 'monthly', unit: 'percent', used_percent: 10, calendar_period: 'month' },
    weekly,
    { id: 'daily', unit: 'percent', used_percent: 10, calendar_period: 'day' },
    fiveHour,
  ]).map(view => view.id), ['five-hour', 'daily', 'weekly', 'monthly']);
});

test('passing the reset deadline converts displayed usage directly to 0% while keeping raw window intact', () => {
  const window = ratio('five-hour', 100, '2026-11-03T07:40:00Z', { limited: true });
  const view = quotaViews([window])[0];
  const now = Date.parse('2026-11-03T07:40:00Z');
  assert.equal(quotaResetPending(view, now - 1), false);
  assert.equal(quotaResetPending(view, now), true);
  assert.equal(quotaResetText(view, now), '');
  assert.equal(quotaResetShortText(view, now), '');
  assert.deepEqual(quotaCompactSegments([window], now), [
    { id: 'five-hour', text: '5h 0%', narrowState: '', spoken: '5h 0%', reset: '', resetShort: '', level: 'normal', pending: true },
  ]);
  assert.equal(view.kind === 'ratio' && view.value, '0%');
  assert.equal(window.used_percent, 100);
  const idleReset = quotaViews([ratio('five-hour', 0, null)])[0];
  assert.equal(quotaResetShortText(idleReset, now), '待激活');
  assert.equal(quotaResetText(idleReset, now), '下次使用后开始计时');
});

test('limited is distinct from exhausted and amount or unknown summaries stay truthful', () => {
  assert.equal(
    quotaCompactSegments([ratio('five-hour', 52, null, { limited: true })])[0].text,
    '5h 受限',
  );
  assert.deepEqual(
    quotaCompactSegments([{ id: 'unknown', unit: 'percent', used_percent: null }]),
    [],
  );
  assert.equal(
    quotaCompactSegments([{ id: 'usd', unit: 'USD', remaining: 3.2 }])[0].text,
    '美元 $3.20',
  );
  assert.equal(quotaResetText(quotaViews([ratio('five-hour', 10)])[0]), '');
});

test('aligned usage rows read in one direction with short labels and reset columns', () => {
  const now = Date.parse('2026-11-03T05:00:00Z');
  const [fiveHour, fable] = quotaViews([
    ratio('five-hour', 12.04, '2026-11-03T09:50:00Z'),
    ratio('weekly', 0.04, '2026-11-09T02:00:00Z', { scope: 'Fable' }),
  ]);
  assert.equal(fiveHour.kind === 'ratio' && fiveHour.used, '12%');
  assert.equal(fiveHour.kind === 'ratio' && fiveHour.value, '88%', 'other surfaces keep the remaining value');
  assert.equal(fable.kind === 'ratio' && fable.used, '<0.1%');
  assert.deepEqual([fiveHour.rowLabel, fable.rowLabel], ['5 小时', 'Fable · 每周']);
  assert.equal(quotaResetShortText(fiveHour, now), '4时50分后');
  assert.equal(quotaResetShortText(fable, now), '5天21时后');
  assert.equal(quotaResetShortText(fiveHour, Date.parse('2026-11-03T09:50:00Z')), '');
  const [paid] = quotaViews([{ id: 'extra_usage', unit: 'USD', used: 9, limit: 100, enabled: true, calendar_period: 'month' }]);
  assert.equal(paid.rowLabel, '额外用量');
  assert.equal(quotaResetShortText(paid, now), '');
});

test('observation ages distinguish unknown times and summaries localize to English', () => {
  const now = Date.parse('2026-11-03T05:00:00Z');
  assert.equal(readingAge(null, now), null);
  assert.equal(readingAge('invalid', now), null);
  assert.equal(readingAge('2026-11-03T05:02:00Z', now), null);
  assert.equal(readingAge('2026-11-03T04:57:00Z', now), '3分钟前');
  try {
    setLocale('en');
    assert.equal(readingAge('2026-11-03T04:57:00Z', now), '3m ago');
    const segments = quotaCompactSegments(
      [ratio('five-hour', 100, '2026-11-03T07:40:00Z'), ratio('weekly', 53)],
      now,
    );
    assert.equal(segments[0].text, '5h');
    assert.equal(segments[0].spoken, '5h exhausted');
    assert.equal(segments[0].reset, 'Resets in 2h 40m');
    assert.equal(segments[0].resetShort, '2h40m');
    assert.equal(segments[1].text, 'wk 53%');
  } finally {
    setLocale('zh-CN');
  }
});

test('compact quota control shows the tightest ratio instead of the soonest reset', () => {
  const summary = quotaSummary([
    ratio('five-hour', 10, '2099-01-01T00:00:00.000Z'),
    ratio('weekly', 97, '2099-01-08T00:00:00.000Z'),
  ]);
  assert.equal(summary.state, 'ratio');
  assert.equal(summary.label, '周');
  assert.equal(summary.value, '3%');
  assert.equal(summary.level, 'full');
  assert.equal(summary.view?.id, 'weekly');
  assert.equal(summary.view?.kind, 'ratio');
  assert.equal(summary.view?.kind === 'ratio' ? summary.view.remainingPercent : null, 3);
  assert.equal(summary.detail, '每周额度 · 剩余 3%');
  assert.doesNotMatch(summary.value, /\+/);
});

test('equal ratios keep the window that resets later', () => {
  const summary = quotaSummary([
    ratio('five-hour', 91, '2099-01-01T00:00:00.000Z'),
    ratio('weekly', 91, '2099-01-08T00:00:00.000Z'),
  ]);
  assert.equal(summary.view?.id, 'weekly');
});

test('an exhausted or provider-limited window wins over a merely high one', () => {
  const exhausted = quotaSummary([
    ratio('five-hour', 100, '2099-01-01T00:00:00.000Z'),
    ratio('weekly', 97, '2099-01-08T00:00:00.000Z'),
  ]);
  assert.equal(exhausted.view?.id, 'five-hour');
  assert.equal(exhausted.level, 'full');
  assert.equal(exhausted.value, '0%');

  const limited = quotaSummary([
    ratio('five-hour', 52, '2099-01-01T00:00:00.000Z', { limited: true }),
    ratio('weekly', 80, '2099-01-08T00:00:00.000Z'),
  ]);
  assert.equal(limited.view?.id, 'five-hour');
  assert.equal(limited.level, 'full');
  assert.equal(limited.value, '48%');
});

test('a ratio outranks balances, and only an all-zero balance set is exhausted', () => {
  const withRatio = quotaSummary([
    { id: 'CNY', unit: 'CNY', remaining: 12.5 },
    ratio('weekly', 31, '2099-01-08T00:00:00.000Z'),
  ]);
  assert.equal(withRatio.state, 'ratio');
  assert.equal(withRatio.value, '69%');

  const balances = quotaSummary([
    { id: 'CNY', unit: 'CNY', remaining: 12.5 },
    { id: 'USD', unit: 'USD', remaining: 3.2 },
  ]);
  assert.equal(balances.state, 'amount');
  assert.equal(balances.value, '¥12.50');
  assert.equal(balances.label, '人民币');
  assert.equal(balances.level, 'normal');

  const oneEmptyCurrency = quotaSummary([
    { id: 'CNY', unit: 'CNY', remaining: 0 },
    { id: 'USD', unit: 'USD', remaining: 9.25 },
  ]);
  assert.equal(oneEmptyCurrency.value, '$9.25');
  assert.equal(oneEmptyCurrency.level, 'normal');

  const allEmpty = quotaSummary([
    { id: 'CNY', unit: 'CNY', remaining: 0 },
    { id: 'USD', unit: 'USD', remaining: 0 },
  ]);
  assert.equal(allEmpty.value, '¥0.00');
  assert.equal(allEmpty.level, 'full');
});

test('token windows with a limit become ratios and share the same thresholds', () => {
  const window: QuotaWindow = {
    id: 'daily-tokens',
    unit: 'tokens',
    remaining: 25_000,
    limit: 100_000,
    calendar_period: 'day',
  };
  assert.equal(quotaUsedPercent(window), 75);
  assert.equal(quotaLevel(75), 'normal');
  assert.equal(quotaLevel(80), 'high');
  assert.equal(quotaLevel(79.96), 'high');
  assert.equal(quotaLevel(95), 'full');
  const summary = quotaSummary([window]);
  assert.equal(summary.state, 'ratio');
  assert.equal(summary.label, '日');
  assert.equal(summary.value, '25%');
  assert.equal(summary.detail, '每日额度 · 剩余 25%');
});

test('unknown and invalid readings stay unavailable instead of becoming zero', () => {
  const summary = quotaSummary([]);
  assert.equal(summary.state, 'unavailable');
  assert.equal(summary.value, '—');
  assert.equal(summary.detail, '尚未读取额度');
  assert.deepEqual(
    quotaViews([{ id: 'unknown', unit: 'percent', used_percent: null, remaining: null }]),
    [],
  );
});

test('a model scope stays in the detailed row and never widens the compact control', () => {
  const scoped = ratio('weekly-scoped', 60, '2099-01-08T00:00:00.000Z', {
    scope: 'Model A',
    label: 'Model A · 每周额度',
  });
  assert.equal(quotaSummary([scoped]).label, '周');
  assert.equal(quotaViews([scoped])[0]?.label, 'Model A · 每周额度');
});

test('localized labels come from calendar period and duration, not provider text', () => {
  const monthly: QuotaWindow = {
    id: 'monthly',
    label: '每月',
    unit: 'percent',
    used_percent: 80,
    calendar_period: 'month',
  };
  try {
    setLocale('en');
    const summary = quotaSummary([monthly]);
    assert.equal(summary.label, 'mo');
    assert.equal(summary.value, '20%');
    assert.equal(summary.detail, 'Monthly quota · Left 20%');
    assert.equal(quotaViews([monthly])[0]?.label, 'Monthly quota');
    assert.equal(quotaViews([ratio('five-hour', 5)])[0]?.label, '5-hour quota');
  } finally {
    setLocale('zh-CN');
  }
});

test('paid usage displays reported spending and its monthly cap independently of plan allowances', () => {
  const paid: QuotaWindow = { id: 'extra_usage', unit: 'USD', used: 1.25, remaining: 8.75,
    limit: 10, used_percent: 12.5, enabled: true, calendar_period: 'month' };
  const views = quotaDisplayViews([ratio('fable', 12.5, null, {scope:'Fable'}), paid]);
  assert.equal(views.length, 2, 'equal percentages do not collapse independent quota scopes');
  const row = views.find(view=>view.id==='extra_usage')!;
  assert.equal(row.kind, 'amount');
  assert.equal(row.label, '额外付费用量');
  assert.equal(row.kind==='amount' && row.text, '已用 $1.25');
  assert.equal(row.kind==='amount' && row.detail, '月上限 $10.00');
  assert.equal(quotaSummary([ratio('weekly', 20), paid]).view?.id, 'weekly');
  assert.doesNotMatch(quotaSummary([paid]).detail, /余额|剩余/);
});

test('disabled, unconfirmed, and uncapped paid readings never claim available credit or unlimited spending', () => {
  const disabled: QuotaWindow = { id:'extra_usage',unit:'USD',used:4,remaining:96,limit:100,enabled:false };
  const unconfirmed: QuotaWindow = { id:'extra_usage',unit:'percent',used_percent:0 };
  assert.deepEqual(quotaViews([disabled]), [], 'disabled paid usage is omitted from quota rows');
  assert.deepEqual(quotaDisplayViews([disabled, unconfirmed]), [], 'disabled or unconfirmed paid usage never flashes a row');
  assert.equal(quotaSummary([disabled]).state, 'unavailable');
  assert.equal(quotaSummary([unconfirmed]).state, 'unavailable');
  assert.deepEqual(quotaCompactSegments([disabled]), []);
  assert.deepEqual(quotaCompactSegments([unconfirmed]), []);
  const missing: QuotaWindow = {id:'extra_usage',unit:'CNY',used:2.5,limit:null,enabled:true};
  const value = quotaViews([missing])[0];
  assert.equal(value.kind==='amount' && value.text,'已用 ¥2.50');
  assert.equal(value.kind==='amount' && value.detail,'月上限未提供');
  const percentOnly = quotaViews([{id:'extra_usage',unit:'percent',used_percent:40,enabled:true}])[0];
  assert.equal(percentOnly.kind==='amount' && percentOnly.text,'已用 40%');
  assert.doesNotMatch(percentOnly.kind==='amount'?percentOnly.text:'',/\$|¥/);
  const zeroCap = quotaViews([{id:'extra_usage',unit:'USD',used:0,limit:0,enabled:true}])[0];
  assert.equal(zeroCap.kind==='amount' && zeroCap.detail,'月上限 $0.00');
  assert.equal(zeroCap.level,'full','a reported zero spending cap is distinct from a missing cap');
  try {
    setLocale('en');
    const english = quotaViews([missing])[0];
    assert.equal(english.label,'Extra usage');
    assert.equal(english.kind==='amount' && english.text,'Spent ¥2.50');
    assert.equal(english.kind==='amount' && english.detail,'Monthly cap not reported');
  } finally { setLocale('zh-CN'); }
});

test('antigravityCompactQuotaSegments keeps the current model family 5h + weekly pair and never hijacks to another exhausted family', () => {
  const now = Date.parse('2026-11-03T05:00:00Z');
  const windows: QuotaWindow[] = [
    ratio('gemini_5h', 2, '2026-11-03T08:30:00Z', { scope: 'Gemini Models', window_minutes: 300 }),
    ratio('gemini_wk', 78, '2026-11-07T05:00:00Z', { scope: 'Gemini Models', window_minutes: 10080 }),
    ratio('3p_5h', 15, '2026-11-03T08:00:00Z', { scope: 'Claude and GPT models', window_minutes: 300 }),
    ratio('3p_wk', 90, '2026-11-07T05:00:00Z', { scope: 'Claude and GPT models', window_minutes: 10080 }),
  ];
  assert.deepEqual(
    antigravityCompactQuotaSegments(windows, 'gemini-4-neon', now).map((s) => s.text),
    ['5h 2%', '周 78%'],
  );
  assert.deepEqual(
    antigravityCompactQuotaSegments(windows, 'claude-opus-5-5', now).map((s) => s.text),
    ['5h 15%', '周 90%'],
  );
  const exhausted = windows.map((w) => (w.id === '3p_5h' ? { ...w, used_percent: 100 } : w));
  // Active Gemini session keeps Gemini's own windows/reset cycle instead of being hijacked by exhausted Claude/GPT.
  assert.deepEqual(
    antigravityCompactQuotaSegments(exhausted, 'gemini-4-neon', now).map((s) => s.text),
    ['5h 2%', '周 78%'],
  );
  // Active Claude session shows Claude/GPT's own exhausted 5h countdown + weekly window.
  assert.deepEqual(
    antigravityCompactQuotaSegments(exhausted, 'claude-opus-5-5', now).map((s) => s.text),
    ['5h', '周 90%'],
  );
  assert.deepEqual(
    antigravityCompactQuotaSegments(exhausted, 'claude-opus-5-5', now).map((s) => [s.spoken, s.resetShort]),
    [['5h 已用尽', '3h'], ['周 90%', '']],
  );
  // Only when the current model is unknown/unmatched does it fall back to an exhausted family.
  assert.deepEqual(
    antigravityCompactQuotaSegments(exhausted, null, now).map((s) => [s.spoken, s.resetShort]),
    [['5h 已用尽', '3h'], ['周 90%', '']],
  );
});

test('quotaSummary and quotaCompactSegments highlight an active high 7d window instead of letting an expired 5h window crowd it out', () => {
  const now = Date.parse('2026-11-03T08:00:00Z');
  const expiredFiveHour = ratio('five-hour', 100, '2026-11-03T07:40:00Z', { limited: true });
  const activeWeekly = ratio('weekly', 88, '2026-11-07T05:00:00Z');

  const [fiveHourView, weeklyView] = quotaViews([expiredFiveHour, activeWeekly]);
  assert.equal(quotaResetPending(fiveHourView, now), true);
  assert.equal(quotaResetPending(weeklyView, now), false);

  // Pair: expired 5h (pendingReset, raw 100% limited) + active 7d (88%).
  const pairSummary = quotaSummary([expiredFiveHour, activeWeekly], now);
  assert.equal(pairSummary.view?.id, 'weekly');
  assert.equal(pairSummary.level, 'high');
  assert.equal(pairSummary.value, '12%');
  assert.deepEqual(quotaCompactSegments([expiredFiveHour, activeWeekly], now), [
    { id: 'five-hour', text: '5h 0%', narrowState: '', spoken: '5h 0%', reset: '', resetShort: '', level: 'normal', pending: true },
    { id: 'weekly', text: '周 88%', narrowState: '', spoken: '周 88%', reset: '', resetShort: '', level: 'high', pending: false },
  ]);

  // Multi-window: expired 5h + low daily (10%) + high active 7d (88%).
  // Previously the expired 5h window won primary and paired with daily, crowding 7d out of the status bar.
  const lowDaily = ratio('daily', 10, '2026-11-04T00:00:00Z', { window_minutes: 1440 });
  const multiWindows = [expiredFiveHour, lowDaily, activeWeekly];
  const multiSummary = quotaSummary(multiWindows, now);
  assert.equal(multiSummary.view?.id, 'weekly');
  assert.equal(multiSummary.level, 'high');
  assert.deepEqual(
    quotaCompactSegments(multiWindows, now).map((segment) => ({
      id: segment.id,
      text: segment.text,
      level: segment.level,
      pending: segment.pending,
    })),
    [
      { id: 'five-hour', text: '5h 0%', level: 'normal', pending: true },
      { id: 'weekly', text: '周 88%', level: 'high', pending: false },
    ],
  );

  // Scoped 7d: expired 5h (100%) + low unscoped 7d (20%) + high active scoped 7d (88%).
  const lowWeekly = ratio('weekly', 20, '2026-11-07T05:00:00Z');
  const highScopedWeekly = ratio('seven_day_sonnet', 88, '2026-11-07T05:00:00Z', { scope: 'Sonnet' });
  const scopedWindows = [expiredFiveHour, lowWeekly, highScopedWeekly];
  assert.equal(quotaSummary(scopedWindows, now).view?.id, 'seven_day_sonnet');
  assert.deepEqual(
    quotaCompactSegments(scopedWindows, now).map((segment) => ({
      id: segment.id,
      text: segment.text,
      level: segment.level,
      pending: segment.pending,
    })),
    [
      { id: 'five-hour', text: '5h 0%', level: 'normal', pending: true },
      { id: 'seven_day_sonnet', text: '周 88%', level: 'high', pending: false },
    ],
  );
});

test('Claude post-reset display separates lazy 5h activation from fixed 7-day rolling weekly schedule', () => {
  const fiveHour = ratio('five_hour', 45, '2026-12-03T00:00:00Z', { window_minutes: 300 });
  const weekly = ratio('seven_day', 39, '2026-12-03T02:00:00Z', { window_minutes: 10080 });
  const [fiveHourView, weeklyView] = quotaViews([fiveHour, weekly]);
  // 2026-12-03 11:15 +08:00 == 2026-12-03T03:15:00Z (after both 08:00 5h reset and 10:00 weekly reset).
  const now = Date.parse('2026-12-03T03:15:00Z');

  // 5h activates lazily on next message floored to the 10-minute boundary:
  // at 11:15 (+08:00 == 03:15Z), floor(03:15Z / 10m) = 03:10Z -> +5h = 08:10Z (4h 55m left).
  const eff5h = quotaEffectiveReset(fiveHourView, now, 'claude');
  assert.equal(eff5h.rolledForward, false);
  assert.equal(eff5h.projectedNow, true);
  assert.equal(eff5h.resetsAt, '2026-12-03T08:10:00.000Z');
  assert.equal(quotaResetShortText(fiveHourView, now, 'claude'), '4时55分后');
  assert.equal(quotaResetText(fiveHourView, now, 'claude'), '现在使用将于 4小时55分后重置');

  // Verify non-10-minute boundaries: 13:11 (+08:00 == 05:11Z) -> 05:10Z + 5h = 10:10Z (4h 59m);
  // 13:19:50 (+08:00 == 05:19:50Z) -> still 10:10Z (4h 51m); 13:20:00 -> 10:20Z (5h 0m).
  assert.equal(
    quotaEffectiveReset(fiveHourView, Date.parse('2026-12-03T05:11:00Z'), 'claude').resetsAt,
    '2026-12-03T10:10:00.000Z',
  );
  assert.equal(
    quotaResetShortText(fiveHourView, Date.parse('2026-12-03T05:11:00Z'), 'claude'),
    '4时59分后',
  );
  assert.equal(
    quotaEffectiveReset(fiveHourView, Date.parse('2026-12-03T05:19:50Z'), 'claude').resetsAt,
    '2026-12-03T10:10:00.000Z',
  );
  assert.equal(
    quotaResetShortText(fiveHourView, Date.parse('2026-12-03T05:19:50Z'), 'claude'),
    '4时51分后',
  );
  assert.equal(
    quotaEffectiveReset(fiveHourView, Date.parse('2026-12-03T05:20:00Z'), 'claude').resetsAt,
    '2026-12-03T10:20:00.000Z',
  );
  assert.equal(
    quotaResetShortText(fiveHourView, Date.parse('2026-12-03T05:20:00Z'), 'claude'),
    '5时0分后',
  );

  // Weekly rolls forward deterministically by exact 7-day multiples: 2026-12-03T02:00Z -> 2026-12-10T02:00Z.
  const eff7d = quotaEffectiveReset(weeklyView, now, 'claude');
  assert.equal(eff7d.rolledForward, true);
  assert.equal(eff7d.projectedNow, false);
  assert.equal(eff7d.resetsAt, '2026-12-10T02:00:00.000Z');
  assert.equal(quotaResetShortText(weeklyView, now, 'claude'), '6天22时后');
  assert.equal(quotaResetText(weeklyView, now, 'claude'), '6天22小时后重置');

  // Sub-second Anthropic jitter (e.g. 01:59:59.769Z) snaps to exact minute (02:00:00.000Z),
  // whereas genuine non-10-minute timestamps (e.g. 02:13:27.000Z) stay exact without rounding.
  const jitterWeekly = quotaViews([ratio('seven_day', 39, '2026-12-03T01:59:59.769Z', { window_minutes: 10080 })])[0];
  assert.equal(quotaEffectiveReset(jitterWeekly, now, 'claude').resetsAt, '2026-12-10T02:00:00.000Z');
  const nonRoundWeekly = quotaViews([ratio('seven_day', 39, '2026-12-03T02:13:27.000Z', { window_minutes: 10080 })])[0];
  assert.equal(quotaEffectiveReset(nonRoundWeekly, now, 'claude').resetsAt, '2026-12-10T02:13:27.000Z');

  // Exact reset boundary rolls straight into the next 7-day window; multi-week inactivity advances multiple weeks.
  assert.equal(
    quotaEffectiveReset(weeklyView, Date.parse('2026-12-03T02:00:00Z'), 'claude').resetsAt,
    '2026-12-10T02:00:00.000Z',
  );
  assert.equal(
    quotaEffectiveReset(weeklyView, Date.parse('2026-12-12T05:00:00Z'), 'claude').resetsAt,
    '2026-12-17T02:00:00.000Z',
  );

  // Compact segments keep pending=true and 0% with no countdown: a fresh window does
  // not block work, so its projected reset lives only in the popover rows above.
  assert.deepEqual(quotaCompactSegments([fiveHour, weekly], now, 'claude'), [
    {
      id: 'five_hour',
      text: '5h 0%',
      narrowState: '',
      spoken: '5h 0%',
      reset: '',
      resetShort: '',
      level: 'normal',
      pending: true,
    },
    {
      id: 'seven_day',
      text: '周 0%',
      narrowState: '',
      spoken: '周 0%',
      reset: '',
      resetShort: '',
      level: 'normal',
      pending: true,
    },
  ]);

  // Non-Claude providers do not assume fixed-schedule weekly rollover.
  assert.equal(quotaEffectiveReset(weeklyView, now, 'antigravity').rolledForward, false);
  assert.equal(quotaResetShortText(weeklyView, now, 'antigravity'), '');
});
