import { t as tr } from './lib-i18n.ts';
import {
  compactSegment,
  quotaCompactSegments,
  quotaDisplayViews,
  quotaResetCompactText,
  quotaResetPending,
  quotaResetText,
  type QuotaRatioView,
  type QuotaWindow,
} from './lib-quota-presentation.ts';

/**
 * Antigravity reports one allowance pair (5 hours + weekly) per model family,
 * so the panel groups its rows under a heading per family.
 */
export type AntigravityFamily = 'gemini' | 'thirdParty' | 'other';
export type AntigravityOutlook = 'idle' | 'ok' | 'tight' | 'exhaust';

export interface AntigravityQuotaGroup {
  id: string;
  /** Full provider scope, e.g. "Claude and GPT models". Never truncated in data. */
  name: string;
  family: AntigravityFamily;
  views: QuotaRatioView[];
}

export interface AntigravityForecast {
  /** 0..1 */
  remaining: number;
  used: number;
  timeRemaining: number;
  forecastReady: boolean;
  warmingUp: boolean;
  projectedRemaining: number | null;
  willExhaust: boolean;
  exhaustInMs: number | null;
  earlyByMs: number | null;
  outlook: AntigravityOutlook | null;
}

export function antigravityFamily(text: string | null | undefined): AntigravityFamily | null {
  const value = (text ?? '').toLowerCase();
  if (!value) return null;
  if (/gemini|\bargon\b|\bcarbon\b|\bhydrogen\b|\bneon\b/.test(value)) return 'gemini';
  if (/claude|gpt|openai|anthropic|sonnet|opus|haiku|fable|\b3p\b|third[-_\s]?party/.test(value))
    return 'thirdParty';
  return null;
}

export function antigravityQuotaGroups(windows: readonly QuotaWindow[]): AntigravityQuotaGroup[] {
  const groups = new Map<string, AntigravityQuotaGroup>();
  for (const view of quotaDisplayViews(windows)) {
    if (view.kind !== 'ratio') continue;
    const name = view.window.scope?.trim() || 'Antigravity';
    const id = name.toLowerCase();
    let group = groups.get(id);
    if (!group) {
      group = { id, name, family: antigravityFamily(name) ?? 'other', views: [] };
      groups.set(id, group);
    }
    group.views.push(view);
  }
  return [...groups.values()];
}

/** The family serving the current model, if the model names one. */
export function currentAntigravityGroup(
  groups: readonly AntigravityQuotaGroup[],
  model: string | null | undefined,
): AntigravityQuotaGroup | null {
  const family = antigravityFamily(model);
  return (family && groups.find((group) => group.family === family)) || null;
}

/** The current model's family leads; the provider order is kept otherwise. */
export function orderAntigravityGroups(
  groups: readonly AntigravityQuotaGroup[],
  model: string | null | undefined,
): AntigravityQuotaGroup[] {
  const current = currentAntigravityGroup(groups, model);
  return current ? [current, ...groups.filter((group) => group !== current)] : [...groups];
}

/**
 * Compact bar segments for Antigravity: always keep the currently active model family's
 * 5-hour + weekly pair when the active model maps to a family; only fall back to another
 * exhausted/limited family when no active model family is known.
 */
export function antigravityCompactQuotaSegments(
  windows: readonly QuotaWindow[],
  model: string | null | undefined,
  now = Date.now(),
) {
  const groups = antigravityQuotaGroups(windows);
  const matchedCurrent = currentAntigravityGroup(groups, model);
  const ordered = orderAntigravityGroups(groups, model);
  if (!ordered.length) return quotaCompactSegments(windows, now);
  const current = ordered[0]!;
  const isUrgent = (view: QuotaRatioView) =>
    !quotaResetPending(view, now) && (view.limited || view.usedPercent >= 100);
  const target = matchedCurrent
    ? matchedCurrent
    : current.views.some(isUrgent)
      ? current
      : (ordered.find((group) => group.views.some(isUrgent)) ?? current);
  const picked: QuotaRatioView[] = [];
  for (const view of target.views) {
    if (picked.length >= 2) break;
    if (picked.some((item) => item.window.window_minutes === view.window.window_minutes)) continue;
    picked.push(view);
  }
  return picked.map((view) => {
    const pending = quotaResetPending(view, now);
    const exhausted = view.usedPercent >= 100;
    const showReset = (exhausted || view.limited) && !pending;
    return compactSegment(
      view,
      pending,
      exhausted,
      showReset ? quotaResetText(view, now) : '',
      showReset ? quotaResetCompactText(view, now) : '',
    );
  });
}

/**
 * Window period label. `full` names the allowance (tooltips, alerts), `column`
 * heads a matrix column, `short` fits a compact chip.
 */
export function antigravityWindowLabel(
  view: QuotaRatioView,
  form: 'full' | 'column' | 'short' = 'full',
): string {
  const minutes = view.window.window_minutes;
  if (minutes === 10080)
    return form === 'short' ? tr('周', 'Wk') : form === 'column' ? tr('每周', 'Weekly') : tr('每周额度', 'Weekly quota');
  if (minutes === 1440)
    return form === 'short' ? tr('日', 'Day') : form === 'column' ? tr('每日', 'Daily') : tr('每日额度', 'Daily quota');
  if (typeof minutes === 'number' && minutes > 0 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return form === 'short'
      ? `${hours}h`
      : form === 'column'
        ? tr('{0} 小时', '{0} hours', { 0: hours })
        : tr('{0} 小时额度', '{0}-hour quota', { 0: hours });
  }
  return view.window.label?.trim() || view.shortLabel;
}

/** Compact ETA used inside the forecast sentence: 42m, 3h 5m, 2d 4h. */
export function shortEta(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalMin = Math.max(1, Math.round(ms / 60000));
  if (totalMin < 60) return tr('{0}分钟', '{0}m', { 0: totalMin });
  if (totalMin < 1440) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m ? tr('{0}时{1}分', '{0}h {1}m', { 0: h, 1: m }) : tr('{0}小时', '{0}h', { 0: h });
  }
  const totalH = Math.round(ms / 3600000);
  const d = Math.floor(totalH / 24);
  const h = totalH % 24;
  return h ? tr('{0}天{1}时', '{0}d {1}h', { 0: d, 1: h }) : tr('{0}天', '{0}d', { 0: d });
}

/**
 * Linear projection from the average consumption of the current window. The
 * reading itself is evidence; the projection is only a hint and is labelled so.
 */
export function antigravityForecast(
  view: QuotaRatioView,
  now = Date.now(),
): AntigravityForecast | null {
  const minutes = view.window.window_minutes;
  const resetMs = Date.parse(view.resetsAt ?? '');
  if (typeof minutes !== 'number' || minutes <= 0 || !Number.isFinite(resetMs) || resetMs <= now)
    return null;
  const remaining = Math.max(0, Math.min(1, view.remainingPercent / 100));
  const used = 1 - remaining;
  const durationMs = minutes * 60000;
  const leftMs = Math.max(0, Math.min(durationMs, resetMs - now));
  const elapsedMs = durationMs - leftMs;
  const timeRemaining = leftMs / durationMs;
  const elapsed = elapsedMs / durationMs;
  const minSampleMs = minutes <= 300 ? 300000 : 3600000;
  let forecastReady = false;
  let warmingUp = false;
  let projectedRemaining: number | null = null;
  let willExhaust = false;
  let exhaustInMs: number | null = null;
  if (used < 0.0005) {
    forecastReady = true;
    projectedRemaining = 1;
  } else if (elapsedMs < minSampleMs && used < 0.1) {
    warmingUp = true;
  } else {
    const projectedUsed = elapsed > 0 ? used / elapsed : Infinity;
    projectedRemaining = Math.max(0, 1 - projectedUsed);
    willExhaust = projectedUsed > 1.005 && remaining > 0;
    exhaustInMs =
      willExhaust && used > 0 ? Math.max(60000, Math.round(elapsedMs * (remaining / used))) : null;
    forecastReady = true;
  }
  const earlyByMs =
    willExhaust && exhaustInMs !== null ? Math.max(60000, leftMs - exhaustInMs) : null;
  const outlook: AntigravityOutlook | null =
    used < 0.0005
      ? 'idle'
      : !forecastReady
        ? null
        : willExhaust
          ? 'exhaust'
          : (projectedRemaining ?? 1) < 0.2
            ? 'tight'
            : 'ok';
  return {
    remaining,
    used,
    timeRemaining,
    forecastReady,
    warmingUp,
    projectedRemaining,
    willExhaust,
    exhaustInMs,
    earlyByMs,
    outlook,
  };
}

export function antigravityForecastText(forecast: AntigravityForecast): string {
  const pct = (value: number) => `${Math.round(value * 100)}%`;
  if (forecast.willExhaust)
    return tr('按当前速度约 {0} 后耗尽，比重置早 {1}', 'Runs out in ~{0} at this pace, {1} before reset', {
      0: shortEta(forecast.exhaustInMs),
      1: shortEta(forecast.earlyByMs),
    });
  if (forecast.warmingUp)
    return tr('已用 {0} · 采样预热中', 'Used {0} · warming up', { 0: pct(forecast.used) });
  return tr('按当前速度，重置时约剩 {0}', '~{0} left at reset at this pace', {
    0: pct(forecast.projectedRemaining ?? forecast.remaining),
  });
}
