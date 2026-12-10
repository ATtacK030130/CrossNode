import type { DashboardCacheReading, DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import { normalizeClaudeQuota } from '../../contracts/src/claude-quota.ts';
import { getLocale, t as tr } from './lib-i18n.ts';

type MetricSource = Pick<DashboardSnapshot, 'session_id' | 'context_continuity' | 'model'>;
/** Provenance stays beside the displayed sample, including while metadata is temporarily absent. */
export type DashboardReading = DashboardSnapshot & {
  metric_sources?: { context: MetricSource; speed: MetricSource };
};
export const validDashboardNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const finite = validDashboardNumber;
const changed = (before: string | null | undefined, after: string | null | undefined) =>
  !!before && !!after && before !== after;
export function dashboardQuotaScopeChanged(before: DashboardSnapshot, after: DashboardSnapshot) {
  return changed(before.provider, after.provider) || changed(before.agent_profile_id, after.agent_profile_id) ||
    changed(before.quota.source_identity, after.quota.source_identity) || changed(before.quota.account_identity, after.quota.account_identity);
}
const source = (value: DashboardSnapshot, old?: MetricSource): MetricSource => ({
  model: value.model ?? old?.model ?? null,
  session_id: value.session_id ?? old?.session_id ?? null,
  context_continuity: value.context_continuity ??
    (value.session_id === old?.session_id || !value.session_id ? old?.context_continuity : null),
});
function sameContext(before: MetricSource, after: DashboardSnapshot) {
  if (before.context_continuity && after.context_continuity)
    return before.context_continuity === after.context_continuity;
  return !after.session_id || before.session_id === after.session_id;
}
function quotaValue(window: DashboardSnapshot['quota']['windows'][number]) {
  return (finite(window.used_percent) && window.used_percent <= 100) || finite(window.remaining) ||
    window.id === 'extra_usage' && (finite(window.used) || typeof window.enabled === 'boolean');
}

/** A confirmed Codex auth/provider mode without quota replaces a subscription reading. */
function codexQuotaUnsupported(snapshot: DashboardSnapshot) {
  return snapshot.provider === 'codex' && snapshot.quota.unsupported_confirmed === true && snapshot.quota.windows.length === 0 &&
    (snapshot.quota.reason === 'unsupported_auth' || snapshot.quota.reason === 'unsupported_provider');
}

/** Accept fresh fields without turning a temporary gap into a destructive reset. */
export function mergeDashboardReading(previous: DashboardReading | undefined, incoming: DashboardSnapshot): DashboardReading {
  if (previous?.provider === 'claude') previous = { ...previous, quota: normalizeClaudeQuota(previous.quota) };
  if (incoming.provider === 'claude' || !incoming.provider && previous?.provider === 'claude')
    incoming = { ...incoming, quota: normalizeClaudeQuota(incoming.quota) };
  const compactBoundary = incoming.context.reason === 'compacting' || incoming.context.reason === 'compacted';
  // Older Hosts retained a reported pre-compaction count with stale=true. It
  // cannot describe the compacted window, even on the first read after mounting.
  const waitingForCompactedUsage = compactBoundary && (incoming.context.stale ||
    incoming.context.quality === 'unavailable' ||
    (!finite(incoming.context.used_tokens) && !finite(incoming.context.used_percent)));
  if (waitingForCompactedUsage) incoming = { ...incoming, context: { ...incoming.context,
    used_tokens: null, used_percent: null, quality: 'unavailable', observed_at: null } };
  const sources = { context: source(incoming), speed: source(incoming) };
  // A new or invalidated initial binding has no history to inherit. In
  // particular, a matching model name does not prove the same account or config.
  const initialContextInvalidated = !!incoming.context_phase && incoming.context.quality === 'unavailable';
  if (!previous || previous.project_id !== incoming.project_id ||
    previous.conversation_id !== incoming.conversation_id || previous.team_conversation_id !== incoming.team_conversation_id ||
    changed(previous.provider, incoming.provider) || changed(previous.agent_profile_id, incoming.agent_profile_id))
    return { ...incoming, metric_sources: sources };

  const oldContextSource = previous.metric_sources?.context ?? source(previous);
  const oldSpeedSource = previous.metric_sources?.speed ?? source(previous);
  const sourceChanged = changed(previous.quota.source_identity, incoming.quota.source_identity) ||
    changed(previous.quota.account_identity, incoming.quota.account_identity);
  let context = incoming.context;
  let speed = incoming.speed;
  if (sameContext(oldContextSource, incoming) && !initialContextInvalidated) {
    const old = previous.context, next = incoming.context;
    const used = next.quality !== 'unavailable' && finite(next.used_tokens);
    const percent = next.quality !== 'unavailable' && finite(next.used_percent);
    const capacity = finite(next.window_tokens) && next.window_tokens > 0;
    const modelChanged = changed(oldContextSource.model, incoming.model);
    if (waitingForCompactedUsage) {
      context = { ...next, window_tokens: capacity ? next.window_tokens : modelChanged ? null : old.window_tokens };
      sources.context = source(incoming, oldContextSource);
    } else if (modelChanged) {
      if (!used && !percent && old.quality !== 'unavailable') {
        context = { ...old, stale: true };
        sources.context = oldContextSource;
      }
    } else {
      const inherited = (!used && finite(old.used_tokens)) || (!percent && !used && finite(old.used_percent)) ||
        (!capacity && finite(old.window_tokens));
      const usedTokens = used ? next.used_tokens : old.used_tokens;
      const windowTokens = capacity ? next.window_tokens : old.window_tokens;
      context = {
        ...next, used_tokens: usedTokens, window_tokens: windowTokens,
        ...(!used && !percent && next.reason === 'not_reported' &&
          (old.reason === 'compacting' || old.reason === 'compacted') ? { reason: old.reason } : {}),
        // Recalculate a missing percentage after either underlying count changes.
        used_percent: percent ? next.used_percent : used || capacity ? null : old.used_percent,
        quality: used || percent ? next.quality : old.quality,
        observed_at: used || percent ? next.observed_at : old.observed_at,
        stale: next.stale || inherited,
      };
      sources.context = used || percent ? source(incoming, oldContextSource) : oldContextSource;
    }
  }
  const codexSpeed = (incoming.provider ?? previous.provider) === 'codex';
  const codexSpeedReset = codexSpeed &&
    (incoming.context.reason === 'model_changed' || changed(oldSpeedSource.model, incoming.model));
  if (sameContext(oldSpeedSource, incoming) && !codexSpeedReset) {
    const old = previous.speed, next = incoming.speed;
    if (next.quality === 'unavailable' || !finite(next.tokens_per_second)) {
      if (old.quality !== 'unavailable' && finite(old.tokens_per_second)) {
        // The retained turn reading still accepts newer per-call samples.
        speed = { ...old, stale: true, ...(next.samples ? { samples: next.samples } : {}) };
        sources.speed = oldSpeedSource;
      }
    } else if (!codexSpeed && !changed(oldSpeedSource.model, incoming.model) && oldSpeedSource.session_id === incoming.session_id) {
      const inherited = (!finite(next.output_tokens) && finite(old.output_tokens)) ||
        (!finite(next.duration_ms) && finite(old.duration_ms));
      const samples = next.samples ?? old.samples;
      speed = { ...next,
        ...(samples ? { samples } : {}),
        output_tokens: finite(next.output_tokens) ? next.output_tokens : old.output_tokens,
        duration_ms: finite(next.duration_ms) ? next.duration_ms : old.duration_ms,
        stale: next.stale || inherited,
      };
      sources.speed = source(incoming, oldSpeedSource);
    }
  }

  let quota = incoming.quota;
  if (!sourceChanged && !codexQuotaUnsupported(incoming)) {
    const old = previous.quota, next = incoming.quota;
    const oldWindows = new Map(old.windows.map(window => [window.id, window]));
    let inherited = false;
    const windows = next.windows.map(window => {
      const prior = oldWindows.get(window.id);
      oldWindows.delete(window.id);
      if (!prior) return window;
      const retainEnabled = window.id === 'extra_usage' && window.enabled === undefined && typeof prior.enabled === 'boolean';
      if (prior.unit !== window.unit || (prior.scope ?? '') !== (window.scope ?? ''))
        return retainEnabled ? { ...window, enabled: prior.enabled } : window;
      if (!quotaValue(window)) {
        if (quotaValue(prior)) { inherited = true; return { ...prior }; }
        return window;
      }
      const retainLimit = !finite(window.limit) && finite(prior.limit) &&
        !(window.id === 'extra_usage' && window.limit === null);
      const retainRemaining = !finite(window.remaining) && !finite(window.used_percent) && !finite(window.used) &&
        window.enabled !== false && finite(prior.remaining);
      inherited ||= retainLimit || retainRemaining;
      return { ...window,
        ...(retainLimit ? { limit: prior.limit } : {}),
        ...(retainRemaining ? { remaining: prior.remaining } : {}),
        ...(retainEnabled ? { enabled: prior.enabled } : {}),
      };
    });
    const freshNext = next.status === 'available' && next.windows.some(quotaValue);
    const now = Date.now();
    for (const window of oldWindows.values()) if (quotaValue(window)) {
      const reset = window.resets_at ? Date.parse(window.resets_at) : NaN;
      if (freshNext && Number.isFinite(reset) && reset <= now) continue;
      windows.push({ ...window }); inherited = true;
    }
    quota = { ...next, windows,
      source_identity: next.source_identity ?? old.source_identity,
      account_identity: next.account_identity ?? old.account_identity,
      provider_label: next.provider_label ?? old.provider_label,
      observed_at: next.windows.some(quotaValue) ? next.observed_at : old.observed_at,
      stale: next.stale || inherited,
    };
  }
  let cache = incoming.cache;
  const incomingHasCache =
    cache !== undefined &&
    (finite(cache.last_turn.hit_rate_percent) || finite(cache.session.hit_rate_percent));
  const previousHasCache =
    previous.cache !== undefined &&
    (finite(previous.cache.last_turn.hit_rate_percent) || finite(previous.cache.session.hit_rate_percent));
  if (
    !incomingHasCache &&
    previousHasCache &&
    sameContext(oldContextSource, incoming) &&
    incoming.context.reason !== 'model_changed' &&
    incoming.context.reason !== 'compacted'
  ) {
    cache = { ...previous.cache!, stale: true };
  }

  return { ...incoming,
    provider: incoming.provider ?? previous.provider,
    agent_profile_id: incoming.agent_profile_id ?? previous.agent_profile_id,
    model: incoming.model ?? previous.model,
    ...(cache !== undefined ? { cache } : {}),
    context, speed, quota, metric_sources: sources,
  };
}

export function staleDashboardReading(value: DashboardReading): DashboardReading {
  return {
    ...value,
    context: { ...value.context, stale: true },
    speed: { ...value.speed, stale: true },
    quota: { ...value.quota, stale: true },
    ...(value.cache ? { cache: { ...value.cache, stale: true } } : {}),
  };
}

function fmtNumber(value: number, digits = 1): string {
  return new Intl.NumberFormat(getLocale(), { maximumFractionDigits: digits }).format(value);
}

function fmtTokens(value: number | null | undefined): string {
  if (!finite(value)) return '—';
  return value >= 1_000_000
    ? `${fmtNumber(value / 1_000_000, 2)}M`
    : `${fmtNumber(value / 1000)}K`;
}

export function formatQuotaRetryAfter(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return tr(`${seconds} 秒`, `${seconds}s`);
  const minutes = Math.ceil(seconds / 60);
  return tr(`${minutes} 分钟`, `${minutes}m`);
}

export interface QuotaRefreshFeedback {
  tone: 'busy' | 'warn' | 'bad' | 'idle';
  badge?: string;
  note?: string;
}

export function describeQuotaRefreshOutcome(
  quota: DashboardSnapshot['quota'] | undefined,
): QuotaRefreshFeedback {
  if (!quota) return { tone: 'idle' };
  const queued = !!quota.queued && !!quota.refreshing;
  const retryMs =
    typeof quota.retry_after_ms === 'number' &&
    Number.isFinite(quota.retry_after_ms) &&
    quota.retry_after_ms > 0
      ? quota.retry_after_ms
      : null;
  if (queued) {
    return {
      tone: 'busy',
      badge: tr('排队中', 'Queued'),
      note: tr(
        '正在排队等待同节点额度探针，完成后自动更新。',
        'Queued behind another probe on this node; updates automatically.',
      ),
    };
  }
  switch (quota.refresh_outcome) {
    case 'pending':
      return {
        tone: 'busy',
        badge: tr('后台更新中', 'Updating'),
        note: tr(
          '刷新耗时较长，正在后台继续获取，完成后自动更新。',
          'Refresh is still running in the background; updates automatically.',
        ),
      };
    case 'cooldown':
      return {
        tone: 'warn',
        badge: tr('冷却中', 'Cooldown'),
        note: retryMs
          ? tr(
              `刷新冷却中，约 ${formatQuotaRetryAfter(retryMs)} 后可再次刷新。`,
              `On refresh cooldown; try again in about ${formatQuotaRetryAfter(retryMs)}.`,
            )
          : tr('刚刚已刷新过，请稍后再试。', 'Refreshed moments ago; try again shortly.'),
      };
    case 'rate_limited':
      return {
        tone: 'warn',
        badge: tr('查询受限', 'Rate limited'),
        note: retryMs
          ? tr(
              `额度查询受限，约 ${formatQuotaRetryAfter(retryMs)} 后重试。`,
              `Quota lookup rate-limited; retry in about ${formatQuotaRetryAfter(retryMs)}.`,
            )
          : tr('额度查询暂时受限，请稍后再试。', 'Quota lookup is temporarily rate-limited.'),
      };
    case 'failed':
      return {
        tone: 'bad',
        note: tr('本次额度刷新失败，已保留上次读数。', 'Quota refresh failed; keeping the last reading.'),
      };
    default:
      return { tone: 'idle' };
  }
}

export interface DashboardCacheSummary {
  hasValue: boolean;
  lastTurnPercent: number | null;
  sessionPercent: number | null;
  displayPercent: number | null;
  compactText: string;
  compactLabel: string;
  level: 'good' | 'mid' | 'low' | 'unknown';
  tooltip: string;
  stale: boolean;
  reading?: DashboardCacheReading;
}

export function summarizeDashboardCache(
  cache: DashboardCacheReading | undefined,
): DashboardCacheSummary {
  const lastTurnPercent = finite(cache?.last_turn.hit_rate_percent)
    ? Math.min(100, Math.max(0, cache!.last_turn.hit_rate_percent!))
    : null;
  const sessionPercent = finite(cache?.session.hit_rate_percent)
    ? Math.min(100, Math.max(0, cache!.session.hit_rate_percent!))
    : null;
  const displayPercent = lastTurnPercent ?? sessionPercent;
  const hasValue = displayPercent !== null;
  const compactText = hasValue ? `${fmtNumber(displayPercent, 0)}%` : '—';
  const compactLabel = hasValue ? tr(`缓存 ${compactText}`, `Cache ${compactText}`) : '';
  const level: DashboardCacheSummary['level'] =
    displayPercent === null
      ? 'unknown'
      : displayPercent >= 70
        ? 'good'
        : displayPercent >= 30
          ? 'mid'
          : 'low';
  const parts: string[] = [];
  if (cache && lastTurnPercent !== null) {
    parts.push(
      tr(
        `本轮缓存命中 ${fmtNumber(lastTurnPercent, 0)}%（读 ${fmtTokens(cache.last_turn.cache_read_tokens)} / 写 ${fmtTokens(cache.last_turn.cache_write_tokens)} / 新 ${fmtTokens(cache.last_turn.input_tokens)}）`,
        `This turn ${fmtNumber(lastTurnPercent, 0)}% (read ${fmtTokens(cache.last_turn.cache_read_tokens)} / write ${fmtTokens(cache.last_turn.cache_write_tokens)} / new ${fmtTokens(cache.last_turn.input_tokens)})`,
      ),
    );
  }
  if (cache && sessionPercent !== null) {
    parts.push(
      tr(
        `本段上下文累计 ${fmtNumber(sessionPercent, 0)}%（${cache.session.calls} 次调用）`,
        `Session ${fmtNumber(sessionPercent, 0)}% (${cache.session.calls} calls)`,
      ),
    );
  }
  return {
    hasValue,
    lastTurnPercent,
    sessionPercent,
    displayPercent,
    compactText,
    compactLabel,
    level,
    tooltip: parts.join(' · '),
    stale: Boolean(cache?.stale),
    reading: cache,
  };
}

/**
 * Effective denominator for context usage percentages: when an auto-compact threshold smaller
 * than the raw model window is active (e.g. 600K on a 1M model), percentages and bars measure
 * progress against that active threshold so the user sees how close compaction is.
 */
export function resolveEffectiveContextLimit(
  windowTokens: number | null | undefined,
  autoCompact?: { mode: 'default' | 'off' | 'window'; window_tokens?: number | null } | null,
  breakdownAutoCompact?: { enabled: boolean; threshold_tokens: number | null; source: 'native' | 'host' } | null,
): { modelWindow: number | null; effectiveLimit: number | null; thresholdApplied: boolean } {
  const modelWindow =
    typeof windowTokens === 'number' && Number.isFinite(windowTokens) && windowTokens > 0
      ? Math.floor(windowTokens)
      : null;
  let candidateThreshold: number | null = null;
  if (autoCompact?.mode === 'off' || autoCompact?.mode === 'default') {
    candidateThreshold = null;
  } else if (
    autoCompact?.mode === 'window' &&
    typeof autoCompact.window_tokens === 'number' &&
    Number.isFinite(autoCompact.window_tokens) &&
    autoCompact.window_tokens > 0
  ) {
    candidateThreshold = Math.floor(autoCompact.window_tokens);
  } else if (
    breakdownAutoCompact?.enabled &&
    typeof breakdownAutoCompact.threshold_tokens === 'number' &&
    Number.isFinite(breakdownAutoCompact.threshold_tokens) &&
    breakdownAutoCompact.threshold_tokens > 0
  ) {
    candidateThreshold = Math.floor(breakdownAutoCompact.threshold_tokens);
  }
  if (candidateThreshold !== null && (modelWindow === null || candidateThreshold < modelWindow)) {
    return { modelWindow, effectiveLimit: candidateThreshold, thresholdApplied: true };
  }
  return { modelWindow, effectiveLimit: modelWindow, thresholdApplied: false };
}
