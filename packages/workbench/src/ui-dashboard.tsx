import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import { read, toApiError } from './lib-api.ts';
import {
  bumpQuotaSignal,
  createStore,
  useEventCallback,
  useQuotaTick,
  useStoreSelector,
} from './lib-store.ts';
import { useFeature } from './lib-caps.ts';
import { quotaLevel } from './lib-quota-presentation.ts';
import { speedMascot } from './lib-clawd.ts';
import { MascotBadge } from './ui-dashboard-speed.tsx';
import {
  DashboardCacheSection,
  DashboardContextSection,
  DashboardQuotaSection,
  DashboardSpeedSection,
  finite,
  initializingContextNote,
  number,
  tokens,
  useDashboardDerived,
} from './ui-dashboard-sections.tsx';
import {
  dashboardQuotaScopeChanged,
  mergeDashboardReading,
  staleDashboardReading,
  type DashboardReading,
} from './lib-dashboard-reading.ts';
import './styles-dashboard.css';

export interface DashboardMember {
  profileId: string;
  name: string;
  sessionId?: string | null;
}
interface DashboardProps {
  projectId: string;
  contextRequest?: number;
  conversationId?: string;
  teamConversationId?: string;
  sessionId?: string;
  /** Keeps old team runs without a conversation ID isolated from one another. */
  scopeKey?: string;
  members?: DashboardMember[];
  defaultProfileId?: string;
  /** Known conversation provider before the first snapshot arrives. */
  provider?: string;
  /** Known conversation model before the first snapshot arrives. */
  model?: string | null;
  /** Per-conversation auto-compact setting so the status bar matches the sidebar threshold. */
  autoCompact?: { mode: 'default' | 'off' | 'window'; window_tokens?: number | null } | null;
  /** The conversation view knows whether the current turn is still active. */
  active?: boolean;
}
type DashboardRequest = { project_id: string; swarm_member_name?: string } & (
  | { conversation_id: string }
  | { team_conversation_id: string; agent_profile_id?: string }
  | { session_id: string }
);
type Reading = { key: string; data?: DashboardReading; error?: string; loading: boolean };
type QuotaReading = {
  key: string;
  busy: boolean;
  quota?: DashboardSnapshot['quota'];
  error?: string;
};
// Switching conversations or team members must not replace another scope's last sample.
// Keep a small in-memory history; nothing is persisted or shared across scopes.
const retainedReadings = new Map<string, DashboardReading>();
const dashboardSnapshots = createStore<Record<string, DashboardReading>>({});
const MAX_SHARED_SNAPSHOTS = 64;

function rememberReading(key: string, data: DashboardReading) {
  retainedReadings.delete(key);
  retainedReadings.set(key, data);
  if (retainedReadings.size > 128) retainedReadings.delete(retainedReadings.keys().next().value!);
  const current = dashboardSnapshots.get();
  const kept = Object.keys(current).filter((existing) => existing !== key);
  const start = Math.max(0, kept.length - (MAX_SHARED_SNAPSHOTS - 1));
  const next: Record<string, DashboardReading> = {};
  for (let i = start; i < kept.length; i += 1) {
    const existingKey = kept[i]!;
    next[existingKey] = current[existingKey]!;
  }
  next[key] = data;
  dashboardSnapshots.set(next);
}

/**
 * Swarm member state on the same tone scale the Swarm panel uses. The dashboard payload
 * carries no runtime state, so a reconnecting member reads as attention.
 */
function memberStateTone(state: string | undefined): 'live' | 'ready' | 'idle' | 'attention' | 'bad' | 'off' {
  switch (state) {
    case 'working':
    case 'spawning':
    case 'queued':
      return 'live';
    case 'waiting_for_user':
    case 'unknown':
      return 'attention';
    case 'failed':
      return 'bad';
    case 'killed':
    case 'killing':
      return 'off';
    default:
      return 'idle';
  }
}

/** Canonical request key shared between SessionDashboard and right-sidebar Overview. */
export function dashboardRequestKeyFor(input: {
  projectId: string;
  conversationId?: string | null;
  teamConversationId?: string | null;
  sessionId?: string | null;
  agentProfileId?: string | null;
  swarmMemberName?: string | null;
}): string | null {
  if (!input.projectId) return null;
  const member = input.swarmMemberName ? { swarm_member_name: input.swarmMemberName } : {};
  const params: DashboardRequest | null = input.conversationId
    ? { project_id: input.projectId, conversation_id: input.conversationId, ...member }
    : input.teamConversationId
      ? {
          project_id: input.projectId,
          team_conversation_id: input.teamConversationId,
          ...(input.agentProfileId ? { agent_profile_id: input.agentProfileId } : {}),
          ...member,
        }
      : input.sessionId
        ? { project_id: input.projectId, session_id: input.sessionId, ...member }
        : null;
  return params ? JSON.stringify(params) : null;
}

/** Subscribes to live readings published by SessionDashboard without opening a duplicate poller. */
export function useSharedDashboardSnapshot(requestKey: string | null): DashboardReading | undefined {
  const live = useStoreSelector(dashboardSnapshots, (snapshots) =>
    requestKey ? snapshots[requestKey] : undefined,
  );
  if (live) return live;
  return requestKey ? retainedReadings.get(requestKey) : undefined;
}

export type ContextMeterSummary = {
  percent: number | null;
  percentText: string;
  tokenText: string;
  usedText: string;
  capacityText: string;
  level: 'ok' | 'warn' | 'full' | 'unknown';
  note: string | null;
  stale: boolean;
  hasValue: boolean;
  compactText: string;
};

/** Pure context-meter projection aligned with DashboardSurface calculations and bilingual wording. */
export function summarizeDashboardContext(
  data: DashboardReading | undefined,
  opts?: { active?: boolean; loading?: boolean },
): ContextMeterSummary {
  const context = data?.context;
  const contextKnown = context?.quality !== 'unavailable';
  const reportedPercent =
    contextKnown && finite(context?.used_percent) ? context.used_percent : null;
  const derivedPercent =
    contextKnown &&
    reportedPercent === null &&
    finite(context?.used_tokens) &&
    finite(context?.window_tokens) &&
    context.window_tokens > 0
      ? Math.min(100, (context.used_tokens / context.window_tokens) * 100)
      : null;
  const percent = reportedPercent ?? derivedPercent;
  const percentText = percent !== null ? `${number(percent)}%` : '—';
  const usedText = contextKnown && finite(context?.used_tokens) ? tokens(context.used_tokens) : '—';
  const capacityText = finite(context?.window_tokens) ? tokens(context.window_tokens) : '—';
  const tokenText =
    (contextKnown && finite(context?.used_tokens)) || finite(context?.window_tokens)
      ? `${usedText} / ${capacityText}`
      : '';
  const level: ContextMeterSummary['level'] =
    percent === null ? 'unknown' : percent >= 90 ? 'full' : percent >= 70 ? 'warn' : 'ok';
  const stale = Boolean(context?.stale);
  const hasValue = Boolean(contextKnown && (percent !== null || finite(context?.used_tokens)));
  const initialContextPhase = data?.context_phase;
  const contextCompaction =
    !hasValue && (context?.reason === 'compacting' || context?.reason === 'compacted')
      ? context.reason
      : null;
  const compactText =
    contextCompaction === 'compacted'
      ? tr('已压缩', 'Compacted')
      : contextCompaction === 'compacting'
        ? tr('压缩中', 'Compacting')
        : !hasValue && initialContextPhase === 'initializing'
          ? tr('初始化中', 'Initializing')
          : !hasValue && initialContextPhase === 'unavailable'
            ? tr('待初始化', 'Not initialized')
            : percentText;
  const note =
    initialContextPhase === 'initial' && hasValue
      ? null
      : initialContextPhase === 'initializing' && !hasValue
        ? initializingContextNote(data?.provider)
        : initialContextPhase === 'unavailable' && !hasValue
          ? tr(
              '初始上下文尚未就绪，可以继续发送消息。',
              'Initial context is not ready. You can still send a message.',
            )
          : contextCompaction === 'compacted'
            ? tr('已压缩，等待更新用量', 'Compacted; waiting for updated usage')
            : contextCompaction === 'compacting'
              ? tr('正在压缩上下文', 'Compacting context')
              : !hasValue
                ? opts?.loading
                  ? tr('读取中', 'Loading')
                  : context?.reason === 'model_changed'
                    ? tr('已切换模型，发送下一条消息后更新', 'Model changed; updates on the next message')
                    : data?.session_id === null
                      ? tr('尚未开始', 'Not started')
                      : opts?.active
                        ? tr('正在等待本轮用量', "Waiting for this turn's usage")
                        : tr('暂不可用', 'Unavailable')
                : stale
                  ? tr('上次读数，等待新用量', 'Last reading; waiting for new usage')
                  : null;
  return {
    percent,
    percentText,
    tokenText,
    usedText,
    capacityText,
    level,
    note,
    stale,
    hasValue,
    compactText,
  };
}

/** Metrics and member selection stay in memory. */
export function SessionDashboard(props: DashboardProps) {
  useChatLocale();
  const capability = useFeature('agent_dashboard');
  if (capability.flag !== true) return null;
  const key = `${props.projectId}/${props.conversationId ?? props.teamConversationId ?? props.scopeKey ?? props.sessionId ?? 'empty'}`;
  return <DashboardSurface key={key} {...props} />;
}

function DashboardSurface({
  projectId,
  conversationId,
  teamConversationId,
  sessionId,
  members = [],
  defaultProfileId,
  contextRequest = 0,
  provider,
  model,
  autoCompact,
  active = false,
}: DashboardProps) {
  useChatLocale();
  const quotaRefreshCapability = useFeature('dashboard_quota_refresh');
  const root = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(defaultProfileId ?? members[0]?.profileId ?? '');
  // Which Swarm member the status bar reads; null = the conversation's own aggregate.
  const [swarmMemberName, setSwarmMemberName] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [onScreen, setOnScreen] = useState(true);
  const [reading, setReading] = useState<Reading>({ key: '', loading: false });
  const [quotaReading, setQuotaReading] = useState<QuotaReading>({ key: '', busy: false });
  const [, updateRetryClock] = useState(0);
  const quotaRequest = useRef<{ key: string; controller: AbortController } | null>(null);
  const quotaGeneration = useRef(0);
  const latestQuota = useRef<{ key: string; quota: DashboardSnapshot['quota'] } | null>(null);
  const latestSnapshot = useRef<{ key: string; data: DashboardReading } | null>(null);
  const usageOpenRef = useRef(false);
  const idleWarmPollsRef = useRef(1);
  const reschedulePollRef = useRef<(() => void) | null>(null);
  const pollNowRef = useRef<(() => void) | null>(null);
  const quotaTick = useQuotaTick(projectId);
  const lastQuotaTickRef = useRef(quotaTick);
  const choices = [...new Map(members.map((member) => [member.profileId, member])).values()];
  const member =
    choices.find((item) => item.profileId === selected) ??
    choices.find((item) => item.profileId === defaultProfileId) ??
    choices[0];
  // One canonical key for the status bar and the right-sidebar inspector, so both read one snapshot.
  const requestKey =
    dashboardRequestKeyFor({
      projectId,
      conversationId,
      teamConversationId,
      agentProfileId: member?.profileId,
      sessionId: member?.sessionId ?? sessionId,
      swarmMemberName,
    }) ?? '';
  const activeScope = useRef({ key: requestKey, active: visible && onScreen });
  activeScope.current = { key: requestKey, active: visible && onScreen };

  useEffect(() => {
    const visibility = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    const observer = new IntersectionObserver((entries) =>
      setOnScreen(entries.some((entry) => entry.isIntersecting)),
    );
    if (root.current) observer.observe(root.current);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  const bumpQuotaGeneration = useCallback(() => {
    quotaGeneration.current += 1;
  }, []);

  useEffect(() => {
    bumpQuotaGeneration();
    if (latestQuota.current?.key !== requestKey) latestQuota.current = null;
    setQuotaReading((previous) =>
      previous.key === requestKey ? { ...previous, busy: false } : { key: requestKey, busy: false },
    );
    return () => {
      quotaRequest.current?.controller.abort();
      quotaRequest.current = null;
      bumpQuotaGeneration();
    };
  }, [requestKey, visible, onScreen, bumpQuotaGeneration]);

  useEffect(() => {
    if (!visible || !onScreen || !requestKey) {
      setReading((previous) =>
        previous.key === requestKey
          ? {
              ...previous,
              loading: false,
              ...(previous.data ? { data: staleDashboardReading(previous.data) } : {}),
            }
          : { key: requestKey, loading: false },
      );
      return;
    }
    if (latestSnapshot.current?.key !== requestKey) {
      const previous = retainedReadings.get(requestKey);
      const retained = previous ? staleDashboardReading(previous) : undefined;
      latestSnapshot.current = retained ? { key: requestKey, data: retained } : null;
      if (retained) setReading({ key: requestKey, data: retained, loading: false });
    }
    let disposed = false;
    let timer: number | undefined;
    let inFlight: AbortController | null = null;
    let lastPollCompletedAt = 0;
    let lastSnapshot: DashboardReading | undefined =
      latestSnapshot.current?.key === requestKey ? latestSnapshot.current.data : undefined;
    idleWarmPollsRef.current = 1;
    const query = JSON.parse(requestKey) as DashboardRequest;
    const resolveDelay = (consumeWarm: boolean) => {
      if (
        active ||
        usageOpenRef.current ||
        lastSnapshot?.context_phase === 'initializing' ||
        lastSnapshot?.quota.refreshing
      ) {
        return 2000;
      }
      if (idleWarmPollsRef.current > 0) {
        if (consumeWarm) idleWarmPollsRef.current -= 1;
        return 2000;
      }
      return 15000;
    };
    const scheduleNext = (fromCompletedAt: boolean, consumeWarm: boolean) => {
      if (disposed || inFlight) return;
      if (timer !== undefined) window.clearTimeout(timer);
      const targetDelay = resolveDelay(consumeWarm);
      const delay =
        fromCompletedAt && lastPollCompletedAt > 0
          ? Math.max(0, targetDelay - (Date.now() - lastPollCompletedAt))
          : targetDelay;
      timer = window.setTimeout(() => {
        timer = undefined;
        void poll();
      }, delay);
    };
    reschedulePollRef.current = () => {
      if (timer !== undefined) scheduleNext(true, false);
    };
    pollNowRef.current = () => {
      if (disposed) return;
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      if (!inFlight) void poll();
    };
    const poll = async () => {
      if (disposed || inFlight) return;
      const controller = new AbortController();
      const quotaVersion = quotaGeneration.current;
      inFlight = controller;
      setReading((previous) =>
        previous.key === requestKey
          ? previous.data && !previous.loading
            ? previous
            : { ...previous, loading: !previous.data }
          : {
              key: requestKey,
              data:
                latestSnapshot.current?.key === requestKey
                  ? latestSnapshot.current.data
                  : undefined,
              loading: true,
            },
      );
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      try {
        const data = await read('dashboard.get', query, controller.signal);
        if (!disposed) {
          const previousData =
            latestSnapshot.current?.key === requestKey ? latestSnapshot.current.data : undefined;
          let receivedData = mergeDashboardReading(previousData, data);
          // A snapshot already in flight must not undo a manual quota refresh.
          if (quotaVersion === quotaGeneration.current || latestQuota.current?.key !== requestKey)
            latestQuota.current = { key: requestKey, quota: receivedData.quota };
          const receivedQuota =
            latestQuota.current?.key === requestKey
              ? latestQuota.current.quota
              : receivedData.quota;
          const wasRefreshing = Boolean(previousData?.quota.refreshing);
          const previousObserved = previousData?.quota.observed_at ?? null;
          receivedData = { ...receivedData, quota: receivedQuota };
          lastSnapshot = receivedData;
          latestSnapshot.current = { key: requestKey, data: receivedData };
          rememberReading(requestKey, receivedData);
          setReading({ key: requestKey, data: receivedData, loading: false });
          if (
            (wasRefreshing && !receivedQuota.refreshing) ||
            (receivedQuota.observed_at &&
              previousObserved &&
              receivedQuota.observed_at !== previousObserved)
          ) {
            bumpQuotaSignal(projectId);
          }
          setQuotaReading((previous) =>
            previous.key === requestKey &&
            !previous.busy &&
            !receivedQuota.refreshing &&
            (previous.quota?.refreshing ||
              (previous.error &&
                receivedQuota.status === 'available' &&
                !receivedQuota.stale &&
                Date.parse(receivedQuota.observed_at ?? '') >
                  Date.parse(previous.quota?.observed_at ?? '1970-01-01T00:00:00Z')))
              ? { key: requestKey, busy: false, quota: receivedQuota }
              : previous,
          );
        }
      } catch (error) {
        const failure = toApiError(error);
        if (!disposed)
          setReading((previous) => ({
            key: requestKey,
            ...(previous.key === requestKey ? { data: previous.data } : {}),
            error: controller.signal.aborted
              ? tr('读取超时', 'Loading timed out')
              : failure.httpStatus === 401
                ? tr('需要重新登录', 'Sign in again')
                : failure.httpStatus === 403
                  ? tr('无权读取', 'Access denied')
                  : tr('暂时无法读取', 'Temporarily unavailable'),
            loading: false,
          }));
      } finally {
        window.clearTimeout(timeout);
        inFlight = null;
        lastPollCompletedAt = Date.now();
        scheduleNext(false, true);
      }
    };
    void poll();
    return () => {
      disposed = true;
      reschedulePollRef.current = null;
      pollNowRef.current = null;
      if (timer !== undefined) window.clearTimeout(timer);
      inFlight?.abort();
    };
  }, [requestKey, visible, onScreen, active, projectId]);

  // Synchronize immediately when another quota surface in this project refreshes an account.
  useEffect(() => {
    if (quotaTick === lastQuotaTickRef.current) return;
    lastQuotaTickRef.current = quotaTick;
    if (visible && onScreen && requestKey) pollNowRef.current?.();
  }, [quotaTick, visible, onScreen, requestKey]);

  const retained = retainedReadings.get(requestKey);
  const current =
    reading.key === requestKey
      ? reading
      : retained
        ? { key: requestKey, data: staleDashboardReading(retained), loading: true }
        : undefined;
  const data = current?.data;
  const context = data?.context;
  const speed = data?.speed;
  const quotaStatus = quotaReading.key === requestKey ? quotaReading : undefined;
  const quota = data?.quota ?? quotaStatus?.quota;
  const stale = !!current?.error || !visible || !onScreen;

  const lastSwarmMembersRef = useRef<{
    conversationKey: string;
    members: DashboardSnapshot['members'];
  }>({ conversationKey: '', members: [] });
  const conversationKey = conversationId ?? teamConversationId ?? sessionId ?? '';

  // A Swarm that ended must not keep the status bar pinned to a member that is gone.
  useEffect(() => {
    if (swarmMemberName && data && !data.swarm_id) setSwarmMemberName(null);
  }, [data, swarmMemberName]);

  const swarmMembers = useMemo(() => {
    if (data?.swarm_id) {
      const sorted = data.members
        .filter((item) => !!item.swarm_member_name)
        .sort((a, b) => Number(b.role === 'coordinator') - Number(a.role === 'coordinator'));
      lastSwarmMembersRef.current = { conversationKey, members: sorted };
      return sorted;
    }
    if (
      !data &&
      swarmMemberName &&
      lastSwarmMembersRef.current.conversationKey === conversationKey
    ) {
      return lastSwarmMembersRef.current.members;
    }
    if (data && !data.swarm_id && lastSwarmMembersRef.current.conversationKey === conversationKey) {
      lastSwarmMembersRef.current = { conversationKey, members: [] };
    }
    return [];
  }, [data, swarmMemberName, conversationKey]);
  const activeSwarmMember = swarmMemberName ?? data?.swarm_member_name ?? null;
  const selectedSwarmMember = useMemo(
    () =>
      activeSwarmMember
        ? swarmMembers.find((item) => item.swarm_member_name === activeSwarmMember) ?? null
        : null,
    [swarmMembers, activeSwarmMember],
  );

  const now = Date.now();
  const derived = useDashboardDerived(data, {
    provider: selectedSwarmMember?.provider ?? provider,
    model: selectedSwarmMember?.model ?? model,
    autoCompact: selectedSwarmMember && selectedSwarmMember.role === 'worker' ? null : (autoCompact ?? null),
    active:
      selectedSwarmMember && selectedSwarmMember.role === 'worker'
        ? selectedSwarmMember.member_state === 'working' ||
          selectedSwarmMember.member_state === 'spawning' ||
          selectedSwarmMember.member_state === 'queued'
        : active,
    now,
    stale,
    loading: !!current?.loading,
    error: current?.error,
    unscoped: !requestKey,
    quotaStatus,
    onScreen: visible && onScreen,
  });
  const {
    effectiveProvider,
    isAntigravity,
    contextPercent,
    contextLevel,
    contextStale,
    contextCompactText,
    hasContextBarReading,
    previousSpeed,
    speedCompact,
    recentSpeedDetail,
    clawd,
    hasSpeedBarReading,
    rawQuotaWindows,
    quotaSegments,
    quotaStale,
    showQuota,
    retryAt,
    quotaRateLimited,
    quotaBusy,
    quotaCompactFallback,
    quotaAlertLevel,
    cacheSummary,
    compactEmpty,
    usageLabel,
  } = derived;
  const [springExpanding, setSpringExpanding] = useState(false);
  const expandTracker = useRef({
    key: requestKey,
    seenEmpty: false,
    wasCompactEmpty: compactEmpty,
  });
  useEffect(() => {
    const tracker = expandTracker.current;
    if (tracker.key !== requestKey) {
      tracker.key = requestKey;
      tracker.seenEmpty = compactEmpty && (!!data || !requestKey);
      tracker.wasCompactEmpty = compactEmpty;
      setSpringExpanding(false);
      return;
    }
    if (compactEmpty) {
      if (data || !requestKey) tracker.seenEmpty = true;
      tracker.wasCompactEmpty = true;
      return;
    }
    const shouldSpring = tracker.wasCompactEmpty && tracker.seenEmpty;
    tracker.wasCompactEmpty = false;
    tracker.seenEmpty = false;
    if (!shouldSpring) return;
    setSpringExpanding(true);
    const timer = window.setTimeout(() => setSpringExpanding(false), 480);
    return () => window.clearTimeout(timer);
  }, [requestKey, compactEmpty, data]);

  // Relative ages and reset deadlines keep moving even without a fresh sample.
  useEffect(() => {
    if (!visible || !onScreen) return;
    const futureResets = rawQuotaWindows
      .map((window) => Date.parse(window.resets_at ?? '') - Date.now())
      .filter((ms) => ms > 0);
    const timer = window.setTimeout(
      () => updateRetryClock((value) => value + 1),
      Math.min(30000, ...futureResets.map((ms) => ms + 20)),
    );
    return () => window.clearTimeout(timer);
  }, [visible, onScreen, now, rawQuotaWindows]);

  useEffect(() => {
    if (!quotaRateLimited) return;
    const timer = window.setTimeout(
      () => updateRetryClock((value) => value + 1),
      Math.min(2147483647, Math.max(1, retryAt - Date.now() + 20)),
    );
    return () => window.clearTimeout(timer);
  }, [retryAt, quotaRateLimited]);

  const refreshQuota = async () => {
    if (
      !requestKey ||
      !visible ||
      !onScreen ||
      quotaRefreshCapability.flag !== true ||
      quotaRequest.current ||
      quotaBusy
    )
      return;
    const key = requestKey;
    const requestedSnapshot =
      latestSnapshot.current?.key === key ? latestSnapshot.current.data : undefined;
    const controller = new AbortController();
    quotaRequest.current = { key, controller };
    quotaGeneration.current++;
    setQuotaReading({ key, busy: true, quota });
    // Backend bounds explicit refresh wait to <=20s and returns refresh_outcome='pending' if slower.
    const timeout = window.setTimeout(() => controller.abort(), 28000);
    const isCurrent = () =>
      quotaRequest.current?.controller === controller &&
      activeScope.current.key === key &&
      activeScope.current.active;
    try {
      const refreshed = await read(
        'dashboard.quota.refresh',
        JSON.parse(key) as DashboardRequest,
        controller.signal,
      );
      if (!isCurrent()) return;
      quotaGeneration.current++;
      const previousData =
        latestSnapshot.current?.key === key ? latestSnapshot.current.data : undefined;
      // The same conversation can select another provider/account while this
      // refresh is pending. An old reply must not replace that newer source.
      if (
        previousData &&
        dashboardQuotaScopeChanged(refreshed, previousData) &&
        (!requestedSnapshot || dashboardQuotaScopeChanged(requestedSnapshot, previousData))
      ) {
        setQuotaReading({ key, busy: false, quota: previousData.quota });
        return;
      }
      const receivedQuota = previousData
        ? mergeDashboardReading(previousData, { ...previousData, quota: refreshed.quota }).quota
        : refreshed.quota;
      latestQuota.current = { key, quota: receivedQuota };
      // Keep newer context and speed values; this request refreshes only quota.
      setReading((previous) =>
        previous.key === key && previous.data
          ? { ...previous, data: { ...previous.data, quota: receivedQuota } }
          : previous,
      );
      if (previousData)
        latestSnapshot.current = { key, data: { ...previousData, quota: receivedQuota } };
      if (latestSnapshot.current?.key === key) rememberReading(key, latestSnapshot.current.data);
      setQuotaReading({ key, busy: false, quota: receivedQuota });
      if (
        receivedQuota.refresh_outcome === 'refreshed' ||
        receivedQuota.refresh_outcome === 'joined' ||
        (!receivedQuota.refresh_outcome && receivedQuota.status === 'available')
      ) {
        bumpQuotaSignal(projectId);
      } else if (receivedQuota.refresh_outcome === 'pending' || receivedQuota.refreshing) {
        reschedulePollRef.current?.();
      }
    } catch (error) {
      if (!isCurrent()) return;
      const failure = toApiError(error);
      const message =
        failure.httpStatus === 401
          ? tr('需要重新登录 Crossnode', 'Sign in to Crossnode again')
          : failure.httpStatus === 403
            ? tr('没有额度查询权限', 'Quota access denied')
            : undefined;
      setQuotaReading({ key, busy: false, quota, ...(message ? { error: message } : {}) });
    } finally {
      window.clearTimeout(timeout);
      if (quotaRequest.current?.controller === controller) quotaRequest.current = null;
    }
  };
  const refreshQuotaRef = useRef(refreshQuota);
  refreshQuotaRef.current = refreshQuota;
  const lastHoverRefresh = useRef(0);
  const previousActivity = useRef({ key: requestKey, active });
  const pendingQuotaRefresh = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousActivity.current;
    previousActivity.current = { key: requestKey, active };
    if (previous.key !== requestKey) {
      pendingQuotaRefresh.current = null;
      lastHoverRefresh.current = 0;
    } else if (previous.active && !active) pendingQuotaRefresh.current = requestKey;
  }, [active, requestKey]);
  const handleUsageOpenChange = (isOpen: boolean) => {
    usageOpenRef.current = isOpen;
    if (!isOpen) idleWarmPollsRef.current = 1;
    reschedulePollRef.current?.();
    if (
      !isOpen ||
      !requestKey ||
      !visible ||
      !onScreen ||
      quotaRequest.current ||
      quotaBusy
    )
      return;
    const nowMs = Date.now();
    if (nowMs - lastHoverRefresh.current < 5000) return;
    lastHoverRefresh.current = nowMs;
    const key = requestKey;
    const query = JSON.parse(key) as DashboardRequest;
    // Use rate-limit-safe `popover_open` trigger instead of forcing a provider call on hover/open.
    void read('dashboard.get', { ...query, trigger: 'popover_open' })
      .then((opened) => {
        if (activeScope.current.key !== key || !activeScope.current.active) return;
        const previousData =
          latestSnapshot.current?.key === key ? latestSnapshot.current.data : undefined;
        const merged = mergeDashboardReading(previousData, opened);
        latestQuota.current = { key, quota: merged.quota };
        latestSnapshot.current = { key, data: merged };
        rememberReading(key, merged);
        setReading({ key, data: merged, loading: false });
        if (
          merged.quota.refresh_outcome === 'refreshed' ||
          merged.quota.refresh_outcome === 'joined'
        ) {
          bumpQuotaSignal(projectId);
        }
        if (merged.quota.refreshing) reschedulePollRef.current?.();
      })
      .catch(() => {
        /* Regular poll keeps the popover current on transient open-trigger failure. */
      });
  };
  useEffect(() => {
    if (
      pendingQuotaRefresh.current !== requestKey ||
      active ||
      !requestKey ||
      !visible ||
      !onScreen ||
      quotaRefreshCapability.flag !== true ||
      quotaBusy ||
      quotaRateLimited ||
      quotaRequest.current
    )
      return;
    pendingQuotaRefresh.current = null;
    // Claude turns emit real-time rate_limit_event telemetry directly, and Antigravity
    // quota probes are heavier; skip a redundant post-turn refresh when a fresh reading
    // was just observed.
    const observedMs = Date.parse(quota?.observed_at ?? '');
    const nowMs = Date.now();
    const claudeAlreadyFresh =
      data?.provider === 'claude' &&
      quota?.status === 'available' &&
      !quota.stale &&
      rawQuotaWindows.length > 0 &&
      !rawQuotaWindows.some((w) => w.resets_at && Date.parse(w.resets_at) <= nowMs) &&
      Number.isFinite(observedMs) &&
      nowMs - observedMs < 30000;
    const antigravityAlreadyFresh =
      data?.provider === 'antigravity' &&
      quota?.status === 'available' &&
      !quota.stale &&
      rawQuotaWindows.length > 0 &&
      Number.isFinite(observedMs) &&
      nowMs - observedMs < 30000;
    if (claudeAlreadyFresh || antigravityAlreadyFresh) return;
    void refreshQuotaRef.current();
  }, [
    active,
    requestKey,
    visible,
    onScreen,
    quotaRefreshCapability.flag,
    quotaBusy,
    quotaRateLimited,
    data?.provider,
    quota?.status,
    quota?.stale,
    quota?.observed_at,
    rawQuotaWindows,
  ]);

  return (
    <div
      ref={root}
      className="session-dashboard"
      aria-label={tr('会话用量', 'Conversation usage')}
    >
        <>
          {choices.length > 1 && (
            <MetricPopover
              label={tr('查看 {0} 的用量', 'View usage for {0}', {
                0: member?.name ?? tr('成员', 'Member'),
              })}
              trigger={
                <>
                  <span className="dashboard-member-name">
                    {member?.name ?? tr('成员', 'Member')}
                  </span>
                  <Chevron />
                </>
              }
              className="dashboard-member"
            >
              {(close) => (
                <div
                  className="dashboard-members"
                  role="group"
                  aria-label={tr('查看成员', 'View member')}
                >
                  {choices.map((option) => (
                    <button
                      type="button"
                      key={option.profileId}
                      className="dashboard-member-option"
                      aria-pressed={option.profileId === member?.profileId}
                      onClick={() => {
                        setSelected(option.profileId);
                        close();
                      }}
                    >
                      <span>{option.name}</span>
                      <span aria-hidden="true">
                        {option.profileId === member?.profileId ? '✓' : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </MetricPopover>
          )}
          <MetricPopover
            label={usageLabel}
            className="dashboard-usage"
            openRequest={contextRequest}
            onOpenChange={handleUsageOpenChange}
            triggerProps={{
              'data-provider': effectiveProvider || undefined,
              'data-compact-empty': compactEmpty ? 'true' : undefined,
              'data-expanding': springExpanding ? 'spring' : undefined,
            }}
            trigger={
              compactEmpty ? (
                <>
                  <span className="dashboard-compact-context" title={tr('上下文', 'Context')}>
                    <ContextRing percent={null} stale={contextStale} minimal />
                  </span>
                  <span className="dashboard-usage-speed" data-empty="true">
                    <MascotBadge mascot={clawd.mascot} mood={clawd.mood} stride={clawd.stride} />
                  </span>
                </>
              ) : (
                <>
                  <span className="dashboard-compact-context" title={tr('上下文', 'Context')}>
                    <ContextRing
                      percent={contextPercent}
                      stale={contextStale}
                      minimal={isAntigravity}
                    />
                    {(!isAntigravity || hasContextBarReading) && (
                      <span
                        className="dashboard-usage-percent"
                        data-empty={contextPercent === null ? 'true' : undefined}
                        data-stale={contextStale ? 'true' : undefined}
                      >
                        {contextCompactText}
                      </span>
                    )}
                  </span>
                  {(quotaSegments.length > 0 || showQuota) && (
                    <span className="dashboard-usage-sep" data-after="context" aria-hidden="true" />
                  )}
                  {quotaCompactFallback ? (
                    <span className="dashboard-usage-quota" data-stale="true">
                      {quotaCompactFallback}
                    </span>
                  ) : (
                    <>
                      {quotaSegments.map((segment) => (
                        <span
                          className="dashboard-usage-quota"
                          key={segment.id}
                          data-level={segment.level}
                          data-stale={quotaStale ? 'true' : undefined}
                        >
                          <span>{segment.text}</span>
                          {segment.narrowState && (
                            <span className="dashboard-compact-narrow">{segment.narrowState}</span>
                          )}
                          {segment.resetShort && (
                            <span className="dashboard-compact-reset" title={segment.reset}>
                              <span aria-hidden="true">↻</span>
                              {segment.resetShort}
                            </span>
                          )}
                        </span>
                      ))}
                      {!quotaSegments.length && showQuota && (
                        <span className="dashboard-usage-quota">{tr('额度 —', 'Quota —')}</span>
                      )}
                    </>
                  )}
                  {quotaAlertLevel && (
                    <span
                      className="dashboard-quota-dot"
                      data-level={quotaAlertLevel}
                      aria-hidden="true"
                    />
                  )}
                  {cacheSummary.hasValue && (
                    <>
                      <span className="dashboard-usage-sep" data-after="cache" aria-hidden="true" />
                      <span
                        className="dashboard-usage-cache"
                        data-level={cacheSummary.level}
                        data-stale={cacheSummary.stale ? 'true' : undefined}
                        title={cacheSummary.tooltip}
                      >
                        {cacheSummary.compactLabel}
                      </span>
                    </>
                  )}
                  <span className="dashboard-usage-sep" data-after="quota" aria-hidden="true" />
                  <span
                    className="dashboard-usage-speed"
                    data-empty={speedCompact === '—' ? 'true' : undefined}
                    data-stale={previousSpeed ? 'true' : undefined}
                    title={recentSpeedDetail}
                  >
                    <MascotBadge mascot={clawd.mascot} mood={clawd.mood} stride={clawd.stride} />
                    {(!isAntigravity || hasSpeedBarReading) && (
                      <span className="dashboard-speed-value">{speedCompact}</span>
                    )}
                  </span>
                  <span className="dashboard-usage-chevron">
                    <Chevron />
                  </span>
                </>
              )
            }
          >
            {() => (
              <div className="dashboard-usage-panel">
                <div className="dashboard-panel-body">
                  {swarmMembers.length > 1 ? (
                    <div
                      className="dashboard-swarm-strip"
                      role="group"
                      aria-label={tr('切换 Swarm 成员', 'Switch Swarm member')}
                    >
                      {swarmMembers.map((item) => {
                        const name = item.swarm_member_name;
                        if (!name) return null;
                        const chipMascot = speedMascot(item.provider);
                        const isSelected = name === activeSwarmMember;
                        return (
                          <button
                            type="button"
                            key={name}
                            className="dashboard-swarm-chip"
                            aria-pressed={isSelected}
                            title={tr(
                              '点击切换查看该成员的上下文、额度、缓存与速度；再点一次回到主控',
                              'Switch to view this agent’s context, allowance, cache and speed; click again for coordinator',
                            )}
                            onClick={() =>
                              setSwarmMemberName(
                                isSelected && item.role !== 'coordinator' ? null : name,
                              )
                            }
                          >
                            <span className="dashboard-swarm-chip-mascot" aria-hidden="true">
                              <MascotBadge mascot={chipMascot} mood="idle" stride={1} />
                            </span>
                            <i
                              className="dashboard-swarm-dot"
                              data-tone={memberStateTone(item.member_state)}
                              aria-hidden="true"
                            />
                            <span>@{name}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  <DashboardContextSection derived={derived} compactOnly />
                  {showQuota && (
                    <DashboardQuotaSection
                      derived={derived}
                      location="both"
                      canRefresh={quotaRefreshCapability.flag === true}
                      onRefresh={() => {
                        void refreshQuotaRef.current();
                      }}
                    />
                  )}
                  <DashboardCacheSection derived={derived} />
                  <DashboardSpeedSection derived={derived} />
                </div>
              </div>
            )}
          </MetricPopover>
        </>
    </div>
  );
}

function ContextRing({
  percent,
  stale,
  minimal = false,
}: {
  percent: number | null;
  stale?: boolean;
  minimal?: boolean;
}) {
  return (
    <svg
      className="dashboard-ring"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-level={percent === null ? 'unknown' : quotaLevel(percent)}
      data-stale={stale ? 'true' : undefined}
    >
      <circle className="dashboard-ring-track" cx="12" cy="12" r="8.5" />
      {percent !== null ? (
        <circle
          className="dashboard-ring-value"
          cx="12"
          cy="12"
          r="8.5"
          pathLength="100"
          strokeDasharray={`${Math.max(0, Math.min(100, percent))} 100`}
          transform="rotate(-90 12 12)"
        />
      ) : minimal ? null : (
        <path d="M9 12h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      )}
    </svg>
  );
}
function Chevron() {
  return (
    <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="m2 4 3 3 3-3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Portalled so the composer's scrolling container never clips the small details. */
function MetricPopover({
  label,
  trigger,
  children,
  className = '',
  stale = false,
  openRequest = 0,
  onOpenChange,
  triggerProps,
}: {
  label: string;
  trigger: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  className?: string;
  stale?: boolean;
  openRequest?: number;
  onOpenChange?: (open: boolean) => void;
  triggerProps?: Record<string, string | undefined>;
}) {
  useChatLocale();
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pinned = useRef(false);
  const suppressFocus = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number } | null>(
    null,
  );
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    onOpenChangeRef.current?.(open);
  }, [open]);
  const cancelClose = () => {
    if (timer.current) window.clearTimeout(timer.current);
  };
  const show = useEventCallback(() => {
    cancelClose();
    document.dispatchEvent(new CustomEvent('crossnode:dashboard-popover', { detail: id }));
    setOpen(true);
  });
  const close = useEventCallback((restoreFocus = false) => {
    cancelClose();
    pinned.current = false;
    setOpen(false);
    if (restoreFocus) {
      suppressFocus.current = true;
      anchor.current?.focus();
      queueMicrotask(() => {
        suppressFocus.current = false;
      });
    }
  });
  const scheduleClose = () => {
    cancelClose();
    timer.current = window.setTimeout(() => {
      if (
        !pinned.current &&
        !anchor.current?.matches(':hover') &&
        !panel.current?.matches(':hover') &&
        document.activeElement !== anchor.current &&
        !panel.current?.contains(document.activeElement)
      )
        setOpen(false);
    }, 120);
  };
  useEffect(() => {
    if (!openRequest) return;
    pinned.current = true;
    show();
    anchor.current?.focus();
  }, [openRequest, show]);
  useEffect(() => () => cancelClose(), []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        !anchor.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        close();
    };
    const focusOutside = (event: FocusEvent) => {
      if (
        !anchor.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node)
      )
        close();
    };
    const another = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(true);
      }
    };
    const visibility = () => {
      if (document.hidden) close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('focusin', focusOutside, true);
    document.addEventListener('crossnode:dashboard-popover', another);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('focusin', focusOutside, true);
      document.removeEventListener('crossnode:dashboard-popover', another);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [open, close, id]);
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const place = () => {
      if (!anchor.current || !panel.current) return;
      const box = anchor.current.getBoundingClientRect();
      const { width, height } = panel.current.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, box.right - width));
      const above = box.top - height - 8;
      if (above >= 8) {
        const bottom = Math.max(8, window.innerHeight - box.top + 8);
        setPosition((previous) =>
          previous?.left === left && previous.bottom === bottom && previous.top === undefined
            ? previous
            : { left, bottom },
        );
      } else {
        const top = Math.max(8, Math.min(window.innerHeight - height - 8, box.bottom + 8));
        setPosition((previous) =>
          previous?.left === left && previous.top === top && previous.bottom === undefined
            ? previous
            : { left, top },
        );
      }
    };
    place();
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className={`dashboard-metric ${className}`}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-stale={stale ? 'true' : undefined}
        {...triggerProps}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') show();
        }}
        onPointerLeave={scheduleClose}
        onFocus={() => {
          if (!suppressFocus.current) show();
        }}
        onBlur={scheduleClose}
        onClick={() => {
          pinned.current = !pinned.current;
          if (pinned.current) show();
          else setOpen(false);
        }}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            id={id}
            ref={panel}
            role="dialog"
            aria-label={label}
            className={`dashboard-popover ${className ? `${className}-popover` : ''}`}
            style={{
              left: position?.left ?? 0,
              ...(position?.bottom !== undefined
                ? { bottom: position.bottom }
                : { top: position?.top ?? 0 }),
              visibility: position ? 'visible' : 'hidden',
            }}
            onPointerEnter={cancelClose}
            onPointerLeave={scheduleClose}
            onFocus={cancelClose}
            onBlur={scheduleClose}
          >
            {typeof children === 'function' ? children(() => close(true)) : children}
          </div>,
          document.body,
        )}
    </>
  );
}
