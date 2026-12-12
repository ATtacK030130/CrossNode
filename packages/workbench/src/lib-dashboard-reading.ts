import type { DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import { normalizeClaudeQuota } from '../../contracts/src/claude-quota.ts';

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
  return { ...incoming,
    provider: incoming.provider ?? previous.provider,
    agent_profile_id: incoming.agent_profile_id ?? previous.agent_profile_id,
    model: incoming.model ?? previous.model,
    context, speed, quota, metric_sources: sources,
  };
}

export function staleDashboardReading(value: DashboardReading): DashboardReading {
  return { ...value, context: { ...value.context, stale: true }, speed: { ...value.speed, stale: true }, quota: { ...value.quota, stale: true } };
}
