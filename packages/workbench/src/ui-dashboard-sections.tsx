import { Fragment, useMemo } from 'react';
import { getLocale, t as tr } from './lib-i18n.ts';
import type { DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import {
  quotaCompactSegments,
  quotaDisplayViews,
  quotaLevel,
  quotaResetPending,
} from './lib-quota-presentation.ts';
import { antigravityCompactQuotaSegments } from './lib-antigravity-quota.ts';
import { clawdMood, clawdRelativeSpeed, clawdStride, speedMascot } from './lib-clawd.ts';
import {
  describeQuotaRefreshOutcome,
  formatQuotaRetryAfter,
  resolveEffectiveContextLimit,
  summarizeDashboardCache,
  type DashboardCacheSummary,
  type DashboardReading,
  type QuotaRefreshFeedback,
} from './lib-dashboard-reading.ts';

export {
  describeQuotaRefreshOutcome,
  formatQuotaRetryAfter,
  summarizeDashboardCache,
  type DashboardCacheSummary,
  type QuotaRefreshFeedback,
};
import { ContextBreakdownPanel } from './ui-context-breakdown.tsx';
import { AntigravityQuota } from './ui-dashboard-antigravity.tsx';
import { QuotaRatioRow } from './ui-dashboard-quota-row.tsx';
import { MascotBadge, SpeedTrail } from './ui-dashboard-speed.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import './styles-dashboard.css';

/**
 * Shared status-panel display layer. The bottom bar and the Swarm member panel render the same
 * three sections from the same derived reading, so context, allowance and output speed have
 * exactly one presentation instead of a second copy that could drift.
 */

/** Completed model calls the status-bar speed averages over, weighted by their output tokens. */
const RECENT_SPEED_CALLS = 5;

export const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const temporaryQuotaReasons = new Set([
  'read_failed',
  'rate_limited',
  'node_disconnected',
  'reader_unavailable',
]);

export function quotaTemporarilyUnavailable(quota: DashboardSnapshot['quota']) {
  return (
    temporaryQuotaReasons.has(quota.reason ?? '') ||
    (quota.reason === 'not_reported' && !!quota.refreshing)
  );
}

export const number = (value: number, digits = 1) =>
  new Intl.NumberFormat(getLocale(), { maximumFractionDigits: digits }).format(value);

export const tokens = (value: number | null | undefined) =>
  finite(value)
    ? value >= 1000000
      ? `${number(value / 1000000, 2)}M`
      : `${number(value / 1000)}K`
    : '—';

/** Asks the session inspector to open and scroll to its context section. */
export function openContextInSidebar() {
  window.dispatchEvent(new CustomEvent('crossnode:open-overview-context'));
}

const CONTEXT_PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  dsh: 'DeepSeek',
  minimax: 'MiniMax',
};

/** Initial-context wording names the conversation's own agent instead of assuming Claude. */
export function initializingContextNote(provider: string | null | undefined): string {
  const name = provider ? CONTEXT_PROVIDER_NAMES[provider] : undefined;
  return name
    ? tr(`正在建立 ${name} 会话并读取初始上下文…`, `Initializing the ${name} session and reading its initial context…`)
    : tr('正在建立会话并读取初始上下文…', 'Initializing the session and reading its initial context…');
}

export function quotaMessage(quota: DashboardSnapshot['quota'] | undefined) {
  if (!quota) return tr('尚未读取额度', 'Quota not loaded');
  switch (quota.reason) {
    case 'unsupported_provider':
      return tr('暂未接入当前供应商的额度查询', 'Quota queries are not supported for this provider yet');
    case 'unsupported_auth':
      return tr('当前认证方式暂未接入额度查询', 'Quota queries are not supported for this authentication method yet');
    case 'auth_required':
      return tr('Agent 认证不可用，请检查其原生配置', 'Agent authentication unavailable. Check its native settings.');
    case 'permission_required':
      return tr('当前认证没有额度读取权限', 'Current credentials cannot read quota');
    case 'rate_limited':
      return tr('额度查询暂时受限', 'Quota query temporarily rate limited');
    case 'node_disconnected':
      return tr('节点未连接', 'Node disconnected');
    case 'reader_unavailable':
      return tr('额度读取组件暂不可用', 'Quota component unavailable');
    case 'read_failed':
      return '';
    case 'not_reported':
      return quota.observed_at
        ? tr('尚未获得额度数据', 'No quota data yet')
        : tr('尚未读取额度', 'Quota not loaded');
    default:
      return quota.status === 'error' || quota.windows.length
        ? ''
        : tr('尚未读取额度', 'Quota not loaded');
  }
}

export function RefreshIcon() {
  return (
    <svg width='14' height='14' viewBox='0 0 24 24' fill='none' aria-hidden='true'>
      <path
        d='M20 11a8 8 0 0 0-14.6-4.4M4 4v4h4m-4 5a8 8 0 0 0 14.6 4.4M20 20v-4h-4'
        stroke='currentColor'
        strokeWidth='1.7'
        strokeLinecap='round'
        strokeLinejoin='round'
      />
    </svg>
  );
}

export interface DashboardQuotaStatus {
  busy: boolean;
  quota?: DashboardSnapshot['quota'];
  error?: string;
}

export interface DashboardDerivedInput {
  /** Known conversation provider before the first snapshot arrives (or while switching Swarm members). */
  provider?: string;
  /** Known conversation model before the first snapshot arrives (keeps Antigravity family matched). */
  model?: string | null;
  /** Conversation-level auto-compact setting (null when viewing another Swarm worker). */
  autoCompact?: { mode: 'default' | 'off' | 'window'; window_tokens?: number | null } | null;
  /** The conversation view knows whether the current turn is still active. */
  active?: boolean;
  /** Reference clock for relative ages, reset countdowns and the mascot mood. */
  now?: number;
  /** The surface is hidden, off screen, or its last read failed. */
  stale?: boolean;
  /** The first snapshot for this scope has not arrived yet. */
  loading?: boolean;
  /** Last read failure, kept for the settled quota note. */
  error?: string;
  /** There is no request scope at all, so nothing can ever load. */
  unscoped?: boolean;
  /** Manual quota refresh state for this scope. */
  quotaStatus?: DashboardQuotaStatus;
  /** Off-screen surfaces rest the mascot instead of animating it. */
  onScreen?: boolean;
}

/**
 * Every number the status surfaces show, derived once from one reading. Nothing here rounds a
 * missing value into a fake zero: an unreported metric stays `null` and renders as an em dash.
 */
export function useDashboardDerived(
  data: DashboardReading | undefined,
  input: DashboardDerivedInput = {},
) {
  const {
    provider,
    model: fallbackModel,
    autoCompact = null,
    active = false,
    now = Date.now(),
    stale = false,
    loading = false,
    error,
    unscoped = false,
    quotaStatus,
    onScreen = true,
  } = input;
  const context = data?.context;
  const speed = data?.speed;
  const quota = data?.quota ?? quotaStatus?.quota;
  const effectiveModel = data?.model ?? fallbackModel ?? null;

  const contextKnown = context?.quality !== 'unavailable';
  const { modelWindow, effectiveLimit, thresholdApplied } = resolveEffectiveContextLimit(
    context?.window_tokens,
    autoCompact,
    context?.breakdown?.auto_compact ?? null,
  );
  const reportedPercent = contextKnown && finite(context?.used_percent) ? context.used_percent : null;
  const thresholdPercent =
    thresholdApplied &&
    contextKnown &&
    finite(context?.used_tokens) &&
    effectiveLimit !== null &&
    effectiveLimit > 0
      ? Math.min(100, (context.used_tokens / effectiveLimit) * 100)
      : null;
  const derivedPercent =
    contextKnown &&
    reportedPercent === null &&
    finite(context?.used_tokens) &&
    finite(context?.window_tokens) &&
    context.window_tokens > 0
      ? Math.min(100, (context.used_tokens / context.window_tokens) * 100)
      : null;
  const contextPercent = thresholdPercent ?? reportedPercent ?? derivedPercent;
  const contextPercentText = contextPercent !== null ? `${number(contextPercent)}%` : '—';
  const contextUsedText =
    contextKnown && finite(context?.used_tokens) ? tokens(context.used_tokens) : '—';
  const contextCapacityValue = thresholdApplied && effectiveLimit !== null ? effectiveLimit : modelWindow;
  const contextCapacityText = finite(contextCapacityValue) ? tokens(contextCapacityValue) : '—';
  const contextTokenText =
    (contextKnown && finite(context?.used_tokens)) || finite(contextCapacityValue)
      ? `${contextUsedText} / ${contextCapacityText}`
      : '';
  const contextTokenTitle =
    thresholdApplied && effectiveLimit !== null && modelWindow !== null
      ? tr(
          `按压缩门槛 ${tokens(effectiveLimit)} 计（模型窗口 ${tokens(modelWindow)}）`,
          `Scaled to ${tokens(effectiveLimit)} compact threshold (model window ${tokens(modelWindow)})`,
        )
      : undefined;
  const contextLevel = contextPercent === null ? 'unknown' : quotaLevel(contextPercent);
  const contextStale = stale || !!context?.stale;
  const contextHasValue = contextKnown && (contextPercent !== null || finite(context?.used_tokens));
  const initialContextPhase = data?.context_phase;
  const contextCompaction = !contextHasValue &&
    (context?.reason === 'compacting' || context?.reason === 'compacted') ? context.reason : null;
  const contextCompactText = contextCompaction === 'compacted' ? tr('已压缩', 'Compacted')
    : contextCompaction === 'compacting' ? tr('压缩中', 'Compacting')
    : !contextHasValue && initialContextPhase === 'initializing' ? tr('初始化中', 'Initializing')
    : !contextHasValue && initialContextPhase === 'unavailable' ? tr('待初始化', 'Not initialized')
    : contextPercentText;
  const contextNote = initialContextPhase === 'initial' && contextHasValue
    ? null
    : initialContextPhase === 'initializing' && !contextHasValue
      ? initializingContextNote(data?.provider ?? provider)
      : initialContextPhase === 'unavailable' && !contextHasValue
        ? tr('初始上下文尚未就绪，可以继续发送消息。', 'Initial context is not ready. You can still send a message.')
        : contextCompaction === 'compacted'
          ? tr('已压缩，等待更新用量', 'Compacted; waiting for updated usage')
          : contextCompaction === 'compacting'
            ? tr('正在压缩上下文', 'Compacting context')
            : !contextHasValue
              ? loading
                ? tr('读取中', 'Loading')
                : context?.reason === 'model_changed'
                  ? tr('已切换模型，发送下一条消息后更新', 'Model changed; updates on the next message')
                  : unscoped || data?.session_id === null
                    ? tr('尚未开始', 'Not started')
                    : active
                      ? tr('正在等待本轮用量', `Waiting for this turn's usage`)
                      : tr('暂不可用', 'Unavailable')
              : contextStale
                ? tr('上次读数，等待新用量', 'Last reading; waiting for new usage')
                : null;

  const effectiveProvider = data?.provider ?? provider;
  const isAntigravity = effectiveProvider === 'antigravity';
  const isCodex = effectiveProvider === 'codex';
  const speedKnown = speed?.quality !== 'unavailable' && finite(speed?.tokens_per_second);
  // A completed sample marked stale is the previous output, kept visible while
  // context maintenance has no generation speed of its own.
  const previousSpeed = speedKnown && (!!speed?.stale || stale);
  const speedSamples = (speed?.samples ?? [])
    .map((sample) => sample.tokens_per_second)
    .filter((value) => finite(value));
  // The newest measured call leads. Older Hosts may only supply a single speed reading.
  const latestSpeed = speedSamples.at(-1) ?? (speedKnown ? speed!.tokens_per_second! : null);
  // Antigravity emits live per-step estimates during a turn and calibrates them at turn end;
  // show the rolling recent-sample mean to contrast with latest/peak.
  const recentAverageSpeed = speedSamples.length
    ? speedSamples.reduce((sum, value) => sum + value, 0) / speedSamples.length
    : speedKnown
      ? speed!.tokens_per_second!
      : null;
  const speedAverageLabel = isAntigravity
    ? tr('近期平均', 'Recent average')
    : isCodex && previousSpeed ? tr('上次平均', 'Last measured turn average') : tr('本轮平均', 'Turn average');
  const speedAverageValue = isAntigravity
    ? recentAverageSpeed
    : speedKnown && (!isCodex || speedSamples.length > 0)
      ? speed!.tokens_per_second!
      : null;
  // Older Codex snapshots only contain one response rate. It supplies the headline,
  // but carries neither the per-call history nor a verified aggregate for the turn.
  const peakSpeed = speedSamples.length ? Math.max(...speedSamples) : isCodex ? null : latestSpeed;
  // The status bar shows the recent calls weighted by their tokens (their tokens over their time):
  // a single short tool call measures in a fraction of a second, so its speed swings with network
  // timing and made the bar jump. The panel still shows every call as it was measured.
  // Antigravity's samples are live per-step estimates refreshed while a turn streams, so its bar
  // keeps following the latest one.
  const recentCalls = (isAntigravity ? [] : speed?.samples ?? [])
    .filter((sample) => finite(sample.tokens_per_second) && sample.tokens_per_second > 0 &&
      finite(sample.output_tokens) && sample.output_tokens > 0)
    .slice(-RECENT_SPEED_CALLS);
  const recentSeconds = recentCalls.reduce((sum, sample) => sum + sample.output_tokens / sample.tokens_per_second, 0);
  const recentWeightedSpeed = recentSeconds > 0
    ? recentCalls.reduce((sum, sample) => sum + sample.output_tokens, 0) / recentSeconds
    : null;
  const barSpeed = recentWeightedSpeed ?? latestSpeed;
  const speedEstimate = isCodex && (speed?.quality === 'estimated' || speedSamples.length > 0) ? '≈' : '';
  const formatSpeed = (value: number) => speedEstimate + number(value);
  const speedCompact = barSpeed !== null ? `${formatSpeed(barSpeed)} tok/s` : '—';
  const speedTitle = speedSamples.length && !(isCodex && previousSpeed)
    ? tr('最新速度', 'Latest speed')
    : tr('上次输出速度', 'Last output speed');
  const lastCall = speed?.samples?.at(-1);
  const latestTokens = lastCall?.output_tokens ?? speed?.output_tokens;
  const latestSeconds = lastCall && lastCall.tokens_per_second > 0
    ? lastCall.output_tokens / lastCall.tokens_per_second
    : finite(speed?.duration_ms) ? speed.duration_ms / 1000 : null;
  const speedDetail = isCodex && latestSpeed !== null && finite(latestTokens) && finite(latestSeconds)
    ? tr('可测文本输出 {0} tok ÷ 计速时长 {1} s', '{0} measured text tokens over {1} s',
      { 0: number(latestTokens, 0), 1: number(latestSeconds, 3) })
    : undefined;
  const recentSpeedDetail = isCodex && recentWeightedSpeed !== null
    ? tr('最近 {0} 次可测调用的非推理文本输出总量 ÷ 对应计速总时长', 'Non-reasoning text output divided by measured time over the last {0} calls',
      { 0: recentCalls.length })
    : speedDetail;

  const rawQuotaWindows = useMemo(() => quota?.windows ?? [], [quota?.windows]);
  const views = quotaDisplayViews(rawQuotaWindows);
  // Antigravity reports a 5-hour + weekly pair per model family; it gets a grouped layout.
  const antigravityQuota = isAntigravity && views.some((view) => view.kind === 'ratio');
  const quotaSegments = antigravityQuota
    ? antigravityCompactQuotaSegments(rawQuotaWindows, effectiveModel, now)
    : quotaCompactSegments(rawQuotaWindows, now, data?.provider);
  const quotaStale = stale || !!quota?.stale || !!quotaStatus?.error;
  const quotaTemporary =
    !!quota && (quotaTemporarilyUnavailable(quota) || quota.status === 'error');
  // Claude and DSH keep their quota surface while the next reading is pending.
  // Codex can use an API/proxy configuration with no readable account quota.
  const showQuota =
    views.length > 0 || data?.provider === 'claude' || data?.provider === 'dsh' || quotaTemporary;
  const retryAt =
    quota?.reason === 'rate_limited' && quota.retry_after ? Date.parse(quota.retry_after) : NaN;
  const quotaRateLimited =
    (Number.isFinite(retryAt) && retryAt > now) || quota?.refresh_outcome === 'rate_limited';
  const quotaQueued = !!quota?.queued && !!quota?.refreshing;
  const quotaBusy = !!quotaStatus?.busy || !!quota?.refreshing;
  const quotaRefreshFeedback = describeQuotaRefreshOutcome(quota);
  const cacheSummary = summarizeDashboardCache(data?.cache);
  // A failed read with no data must keep its note visible, so it never counts as loading.
  const quotaLoading = quotaBusy || loading || (!data && !unscoped && !error);
  const allQuotaPending =
    quotaSegments.length === 0 || quotaSegments.every((segment) => segment.pending);
  const quotaCompactFallback =
    showQuota && allQuotaPending
      ? quota?.reason === 'auth_required'
        ? tr('额度 未登录', 'Quota signed out')
        : quota?.reason === 'permission_required'
          ? tr('额度 无权限', 'Quota no access')
          : quota?.reason === 'node_disconnected'
            ? tr('节点离线', 'Node offline')
            : null
      : null;
  const usageLabel = [
    tr('会话用量', 'Conversation usage'),
    `${tr('上下文', 'Context')} ${contextCompactText}`,
    ...(quotaCompactFallback
      ? [quotaCompactFallback]
      : quotaSegments.map((segment) => [segment.spoken, segment.reset].filter(Boolean).join(' · '))),
    ...(cacheSummary.compactLabel ? [cacheSummary.compactLabel] : []),
    `${tr('输出速度', 'Output speed')} ${speedCompact}`,
  ]
    .filter((part): part is string => !!part)
    .join(' · ');

  // Keep settled notes steady during background/hover refreshes so the panel height never jumps.
  const rawQuotaNote =
    quotaStatus?.error ??
    quotaRefreshFeedback.note ??
    error ??
    quotaMessage(quota);
  const quotaNoteText =
    quotaRefreshFeedback.note
      ? quotaRefreshFeedback.note
      : views.length > 0 && quota?.reason === 'rate_limited'
        ? ''
        : !views.length && quotaLoading
          ? ''
          : rawQuotaNote;
  const hasContextBarReading =
    contextPercent !== null ||
    contextCompaction !== null ||
    initialContextPhase === 'initializing' ||
    initialContextPhase === 'unavailable';
  const hasSpeedBarReading = latestSpeed !== null;
  const hasUrgentQuotaAlert =
    Boolean(quotaCompactFallback) || quotaSegments.some((segment) => segment.level === 'full');
  // When the toolbar is too narrow for quota numbers they collapse into this dot, so a nearly
  // exhausted or signed-out quota is never hidden by the compact layout.
  const quotaAlertLevel = hasUrgentQuotaAlert
    ? 'full'
    : quotaSegments.some((segment) => segment.level === 'high')
      ? 'high'
      : undefined;
  // Antigravity collapses to quiet icons until this conversation produces its first real reading
  // (or an urgent quota/auth warning needs attention), matching the Antigravity dashboard.
  const compactEmpty =
    isAntigravity && !hasContextBarReading && !hasSpeedBarReading && !hasUrgentQuotaAlert;
  // The mascot's gait follows the newest call against the recent window, and rests off screen.
  const speedRelative = clawdRelativeSpeed(speedSamples);
  const clawd = {
    mascot: speedMascot(data?.provider ?? provider),
    mood: onScreen
      ? clawdMood({ active, relative: speedRelative, observedAt: speed?.observed_at, now })
      : ('idle' as const),
    stride: clawdStride(speedRelative),
  };

  return {
    now,
    data,
    context,
    speed,
    quota,
    model: effectiveModel,
    snapshotProvider: data?.provider,
    effectiveProvider,
    isAntigravity,
    isCodex,
    contextPercent,
    contextPercentText,
    contextTokenText,
    contextTokenTitle,
    contextLevel,
    contextStale,
    contextNote,
    contextCompactText,
    hasContextBarReading,
    speedKnown,
    previousSpeed,
    speedSamples,
    latestSpeed,
    recentAverageSpeed,
    peakSpeed,
    speedAverageLabel,
    speedAverageValue,
    barSpeed,
    speedCompact,
    speedTitle,
    speedDetail,
    recentSpeedDetail,
    formatSpeed,
    hasSpeedBarReading,
    clawd,
    rawQuotaWindows,
    views,
    antigravityQuota,
    quotaSegments,
    quotaStale,
    showQuota,
    retryAt,
    quotaRateLimited,
    quotaQueued,
    quotaRefreshFeedback,
    quotaBusy,
    quotaLoading,
    allQuotaPending,
    quotaCompactFallback,
    quotaNoteText,
    cacheSummary,
    hasUrgentQuotaAlert,
    quotaAlertLevel,
    compactEmpty,
    usageLabel,
  };
}

export type DashboardDerived = ReturnType<typeof useDashboardDerived>;

/** Where the full context breakdown lives; `sidebar` keeps only the compact row here. */
export type DashboardDisplayLocation = 'sidebar' | 'popover' | 'both';

export interface DashboardContextSectionProps {
  derived: DashboardDerived;
  location?: DashboardDisplayLocation;
  /** Compact original single-row mode for the status-bar popover (breakdown lives in the right sidebar). */
  compactOnly?: boolean;
  onOpenSidebar?: () => void;
}

/** Context progress, percentage, used/window and (optionally) the full breakdown. */
export function DashboardContextSection({
  derived,
  location = 'both',
  compactOnly = false,
  onOpenSidebar = openContextInSidebar,
}: DashboardContextSectionProps) {
  const {
    context,
    contextPercent,
    contextPercentText,
    contextTokenText,
    contextTokenTitle,
    contextLevel,
    contextStale,
    contextNote,
  } = derived;
  const compact = compactOnly || location === 'sidebar';
  return (
    <section className='dashboard-section' aria-label={tr('当前上下文', 'Current context')}>
      {compact ? (
        <>
          <div className='dashboard-usage-row'>
            <span className='dashboard-usage-row-label'>{tr('上下文', 'Context')}</span>
            {contextPercent !== null ? (
              <div
                className='dashboard-track'
                data-level={contextLevel}
                data-stale={contextStale ? 'true' : undefined}
                aria-hidden='true'
              >
                <i style={{ width: `${contextPercent}%` }} />
              </div>
            ) : (
              <span className='dashboard-track-empty' aria-hidden='true' />
            )}
            <strong
              className='dashboard-usage-row-value'
              data-level={contextLevel === 'unknown' ? undefined : contextLevel}
              title={contextTokenTitle ?? tr('已用', 'Used')}
            >
              {contextPercentText}
            </strong>
            <span className='dashboard-usage-row-meta' title={contextTokenTitle}>
              {contextTokenText}
            </span>
          </div>
          {contextNote && <p className='dashboard-note'>{contextNote}</p>}
          {!compactOnly ? (
            <button type='button' className='dashboard-link-btn' onClick={onOpenSidebar}>
              {tr('在右侧栏查看完整明细', 'Open the full breakdown in the inspector')}
            </button>
          ) : null}
        </>
      ) : (
        <>
          <ContextBreakdownPanel
            variant='popover'
            breakdown={context?.breakdown ?? null}
            usedTokens={context?.used_tokens ?? null}
            windowTokens={context?.window_tokens ?? null}
          />
          {contextNote && <p className='dashboard-note'>{contextNote}</p>}
        </>
      )}
    </section>
  );
}

export interface DashboardQuotaSectionProps {
  derived: DashboardDerived;
  /** `sidebar` hides only the allowance rows; the heading and the refresh button stay. */
  location?: DashboardDisplayLocation;
  /** The Host allows a manual quota refresh. */
  canRefresh?: boolean;
  onRefresh?: () => void;
  onOpenSidebar?: () => void;
}

/** Account allowance: grouped Antigravity families or the ordinary ratio/amount rows. */
export function DashboardQuotaSection({
  derived,
  location = 'both',
  canRefresh = false,
  onRefresh,
  onOpenSidebar = openContextInSidebar,
}: DashboardQuotaSectionProps) {
  const {
    antigravityQuota,
    rawQuotaWindows,
    views,
    now,
    model,
    snapshotProvider,
    quotaStale,
    quotaBusy,
    quotaQueued,
    quotaRateLimited,
    quotaRefreshFeedback,
    allQuotaPending,
    quotaNoteText,
    quota,
  } = derived;
  const showStatusBadge =
    quotaBusy ||
    Boolean(quotaRefreshFeedback.badge) ||
    (quotaRateLimited && allQuotaPending);
  const retryTitle =
    typeof quota?.retry_after_ms === 'number' && quota.retry_after_ms > 0
      ? tr(
          `刷新账号额度（约 ${formatQuotaRetryAfter(quota.retry_after_ms)} 后可连接口）`,
          `Refresh account quota (provider cooldown ~${formatQuotaRetryAfter(quota.retry_after_ms)})`,
        )
      : tr('刷新账号额度', 'Refresh account quota');
  return (
    <section className='dashboard-section' aria-label={tr('账号额度', 'Account allowance')}>
      <div className='dashboard-section-head'>
        <h4>{tr('账号额度', 'Account allowance')}</h4>
        <div className='dashboard-panel-actions' style={{ gap: '4px' }}>
          <span
            className='dashboard-quota-status'
            data-visible={showStatusBadge ? 'true' : undefined}
            data-busy={quotaBusy ? 'true' : undefined}
            aria-live='polite'
            aria-hidden={!showStatusBadge || undefined}
          >
            {quotaQueued ? (
              <>
                {!canRefresh && <RefreshIcon />}
                <span>{tr('排队中', 'Queued')}</span>
              </>
            ) : quotaBusy ? (
              <>
                {!canRefresh && <RefreshIcon />}
                <span>{quotaRefreshFeedback.badge ?? tr('更新中', 'Updating')}</span>
              </>
            ) : quotaRefreshFeedback.badge ? (
              <span>{quotaRefreshFeedback.badge}</span>
            ) : quotaRateLimited && allQuotaPending ? (
              <span>{tr('查询受限', 'Rate limited')}</span>
            ) : null}
          </span>
          {canRefresh && (
            <button
              type='button'
              className='dashboard-icon-button'
              aria-label={tr('刷新账号额度', 'Refresh account quota')}
              title={retryTitle}
              aria-busy={quotaBusy || undefined}
              disabled={quotaBusy}
              onClick={onRefresh}
            >
              <RefreshIcon />
            </button>
          )}
        </div>
      </div>
      {location === 'sidebar' ? (
        <>
          <p className='dashboard-note'>
            {tr('完整额度在右侧栏「背景资讯」里显示。', 'The full allowance is shown in the inspector.')}
          </p>
          <button type='button' className='dashboard-link-btn' onClick={onOpenSidebar}>
            {tr('打开右侧栏', 'Open the inspector')}
          </button>
        </>
      ) : (
        <SmoothHeight className='dashboard-quota-rows'>
          {antigravityQuota ? (
            <AntigravityQuota
              windows={rawQuotaWindows}
              model={model}
              now={now}
              stale={quotaStale}
            />
          ) : (
            <>
              {views.length === 0 && <p className='dashboard-empty-value'>—</p>}
              {views.map((view) => {
                const pendingReset = quotaResetPending(view, now);
                const level = pendingReset ? 'normal' : view.level;
                const valueLevel = level === 'normal' ? undefined : level;
                if (view.kind === 'amount')
                  return (
                    <div
                      className='dashboard-usage-row dashboard-quota-row dashboard-amount-row'
                      key={view.id}
                      data-quota-id={view.id}
                      data-level={level}
                    >
                      <span className='dashboard-usage-row-label' title={view.label}>
                        {view.rowLabel}
                      </span>
                      <strong
                        className='dashboard-usage-row-value'
                        data-level={valueLevel}
                      >
                        {view.text}
                      </strong>
                      {view.detail && (
                        <p className='dashboard-quota-detail'>{view.detail}</p>
                      )}
                    </div>
                  );
                return (
                  <QuotaRatioRow
                    key={view.id}
                    view={view}
                    now={now}
                    stale={quotaStale}
                    provider={snapshotProvider}
                  />
                );
              })}
            </>
          )}
        </SmoothHeight>
      )}
      {quotaNoteText && (
        <p className='dashboard-note' role='status'>
          {quotaNoteText}
        </p>
      )}
    </section>
  );
}

export interface DashboardCacheSectionProps {
  derived: DashboardDerived;
}

/** Prompt-cache hit rate for the latest turn and the current continuous native context. */
export function DashboardCacheSection({ derived }: DashboardCacheSectionProps) {
  const { cacheSummary } = derived;
  const reading = cacheSummary.reading;
  if (!cacheSummary.hasValue || !reading) return null;

  const rows: Array<{
    id: string;
    label: string;
    percent: number | null;
    read: number;
    write: number;
    fresh: number;
    calls?: number;
  }> = [
    ...(cacheSummary.lastTurnPercent !== null
      ? [
          {
            id: 'last_turn',
            label: tr('本轮命中', 'This turn'),
            percent: cacheSummary.lastTurnPercent,
            read: reading.last_turn.cache_read_tokens,
            write: reading.last_turn.cache_write_tokens,
            fresh: reading.last_turn.input_tokens,
          },
        ]
      : []),
    ...(cacheSummary.sessionPercent !== null
      ? [
          {
            id: 'session',
            label: tr('本段累计', 'Session'),
            percent: cacheSummary.sessionPercent,
            read: reading.session.cache_read_tokens,
            write: reading.session.cache_write_tokens,
            fresh: reading.session.input_tokens,
            calls: reading.session.calls,
          },
        ]
      : []),
  ];

  if (rows.length === 0) return null;

  return (
    <section
      className='dashboard-section dashboard-cache-section'
      aria-label={tr('提示词缓存命中率', 'Prompt cache hit rate')}
    >
      <div className='dashboard-section-head'>
        <h4>{tr('缓存命中率', 'Prompt cache')}</h4>
        {reading.session.calls > 0 ? (
          <span className='dashboard-cache-calls'>
            {tr(`${reading.session.calls} 次调用`, `${reading.session.calls} calls`)}
          </span>
        ) : null}
      </div>
      {rows.map((row) => {
        const pct = row.percent ?? 0;
        const level = pct >= 70 ? 'ok' : pct >= 30 ? 'warn' : 'high';
        return (
          <Fragment key={row.id}>
            <div
              className='dashboard-usage-row'
              title={tr(
                `${row.label}：读 ${tokens(row.read)} · 写 ${tokens(row.write)} · 新 ${tokens(row.fresh)}`,
                `${row.label}: read ${tokens(row.read)} · write ${tokens(row.write)} · new ${tokens(row.fresh)}`,
              )}
            >
              <span className='dashboard-usage-row-label'>{row.label}</span>
              <div
                className='dashboard-track'
                data-level={level}
                data-stale={cacheSummary.stale ? 'true' : undefined}
                aria-hidden='true'
              >
                <i style={{ width: `${pct}%` }} />
              </div>
              <strong
                className='dashboard-usage-row-value'
                data-cache-level={pct >= 70 ? 'good' : pct < 30 ? 'low' : undefined}
              >
                {`${number(pct, 0)}%`}
              </strong>
              <span className='dashboard-usage-row-meta'>
                {tr(`读 ${tokens(row.read)}`, `R ${tokens(row.read)}`)}
              </span>
            </div>
            <div className='dashboard-cache-tokens'>
              <span>{tr(`读 ${tokens(row.read)}`, `Read ${tokens(row.read)}`)}</span>
              <span>{tr(`写 ${tokens(row.write)}`, `Write ${tokens(row.write)}`)}</span>
              <span>{tr(`新 ${tokens(row.fresh)}`, `New ${tokens(row.fresh)}`)}</span>
            </div>
          </Fragment>
        );
      })}
    </section>
  );
}

export interface DashboardSpeedSectionProps {
  derived: DashboardDerived;
}

/** Pixel mascot, headline tok/s, the per-call trail and the recent average / output / peak stats. */
export function DashboardSpeedSection({ derived }: DashboardSpeedSectionProps) {
  const {
    clawd,
    speed,
    speedTitle,
    latestSpeed,
    formatSpeed,
    speedDetail,
    speedSamples,
    speedAverageLabel,
    speedAverageValue,
    isCodex,
    speedKnown,
    previousSpeed,
    peakSpeed,
  } = derived;
  return (
    <section
      className='dashboard-section dashboard-speed-section'
      aria-label={tr('上次输出速度', 'Last output speed')}
    >
      <div className='dashboard-speed'>
        <div className='dashboard-speed-main'>
          <div className='dashboard-section-head'>
            <h4 className='dashboard-speed-title'>
              <MascotBadge mascot={clawd.mascot} mood='idle' stride={clawd.stride} />
              {speedTitle}
            </h4>
          </div>
          <div
            className='dashboard-speed-value'
            data-empty={latestSpeed === null ? 'true' : undefined}
          >
            <strong title={speedDetail}>{latestSpeed !== null ? formatSpeed(latestSpeed) : '—'}</strong>{' '}
            <small>tok/s</small>
          </div>
        </div>
        <SpeedTrail samples={speedSamples} mascot={clawd.mascot} mood={clawd.mood} stride={clawd.stride} />
      </div>
      <dl className='dashboard-speed-stats'>
        <div>
          <dt title={isCodex ? tr('可测速响应的非推理输出总量 ÷ 对应文本计速总时长', 'Non-reasoning output across measured calls divided by their total measured text time') : undefined}>{speedAverageLabel}</dt>
          <dd>{speedAverageValue !== null ? <>{formatSpeed(speedAverageValue)}<small> tok/s</small></> : '—'}</dd>
        </div>
        <div>
          <dt>{isCodex && speedKnown
            ? previousSpeed ? tr('上次计速输出', 'Last measured output') : tr('计速输出', 'Measured output')
            : tr('输出', 'Output')}</dt>
          <dd title={isCodex && finite(speed?.output_tokens) ? number(speed.output_tokens, 0) + ' tok' : undefined}>
            {finite(speed?.output_tokens) ? <>{isCodex && speed.output_tokens < 1000 ? number(speed.output_tokens, 0) : tokens(speed.output_tokens)}<small> tok</small></> : '—'}
          </dd>
        </div>
        <div>
          <dt title={isCodex && speedSamples.length ? tr('最近 {0} 次可测调用中的最高均速', 'Highest call average among the last {0} measured calls', { 0: speedSamples.length }) : undefined}>
            {isCodex ? tr('近期峰值', 'Recent peak') : tr('峰值', 'Peak')}
          </dt>
          <dd>{peakSpeed !== null ? <>{formatSpeed(peakSpeed)}<small> tok/s</small></> : '—'}</dd>
        </div>
      </dl>
    </section>
  );
}
