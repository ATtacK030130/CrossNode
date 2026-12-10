import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
} from 'react';
import { createPortal } from 'react-dom';
import type { DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import { read, toApiError } from './lib-api.ts';
import { useFeature } from './lib-caps.ts';
import {
  dashboardQuotaScopeChanged,
  mergeDashboardReading,
  staleDashboardReading,
  type DashboardReading,
} from './lib-dashboard-reading.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  memberStateLabel,
  memberTone,
  runtimeStateLabel,
  swarmMemberPresence,
  type SwarmMember,
} from './lib-swarm.ts';
import { Avatar } from './ui-avatar.tsx';
import {
  DashboardCacheSection,
  DashboardContextSection,
  DashboardQuotaSection,
  DashboardSpeedSection,
  useDashboardDerived,
} from './ui-dashboard-sections.tsx';
import { Icon } from './ui-icons.tsx';
import './styles-dashboard.css';
import './styles-context-breakdown.css';
import './styles-swarm-member-telemetry.css';

// --- swarm-member-telemetry-helpers:start ---
/** Display names for all 7 supported Swarm agent providers. */
export const SWARM_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  dsh: 'DeepSeek',
  minimax: 'MiniMax',
  grok: 'Grok',
  zcode: 'ZCode',
};

/** Human-readable label covering all 7 supported providers with safe fallback. */
export function swarmProviderLabel(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (normalized && Object.prototype.hasOwnProperty.call(SWARM_PROVIDER_LABELS, normalized)) {
    return SWARM_PROVIDER_LABELS[normalized]!;
  }
  return provider.trim() || 'Unknown';
}

/** Quota refresh timeout: preserves Antigravity's slower 52000ms probe budget. */
export function swarmQuotaRefreshTimeoutMs(provider: string | null | undefined): number {
  return provider?.trim().toLowerCase() === 'antigravity' ? 52000 : 30000;
}

/** Compact model + reasoning effort label for the popover header. */
export function formatSwarmMemberModelEffort(
  model: string | null | undefined,
  effort: string | null | undefined,
): string | null {
  const m = typeof model === 'string' ? model.trim() : '';
  const e = typeof effort === 'string' ? effort.trim() : '';
  if (m && e) return `${m} · ${e}`;
  return m || e || null;
}

export interface PopoverRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PopoverPlacement {
  left: number;
  top?: number;
  bottom?: number;
}

export const POPOVER_VIEWPORT_MARGIN = 8;
export const POPOVER_ANCHOR_GAP = 8;
export const WORKING_POLL_INTERVAL_MS = 2500;

/**
 * Computes fixed-viewport coordinates anchored near `anchor` while clamping safely
 * inside `[margin, viewport - margin]` so the popover never overflows SplitWorkspace panes.
 */
export function computeSwarmTelemetryPopoverPosition(input: {
  anchor: PopoverRect;
  panel: { width: number; height: number };
  viewport: { width: number; height: number };
  margin?: number;
  gap?: number;
}): PopoverPlacement {
  const margin = input.margin ?? POPOVER_VIEWPORT_MARGIN;
  const gap = input.gap ?? POPOVER_ANCHOR_GAP;
  const { anchor, panel, viewport } = input;

  const maxLeft = Math.max(margin, viewport.width - panel.width - margin);
  const preferredLeft =
    anchor.left + panel.width + margin <= viewport.width
      ? anchor.left
      : anchor.right - panel.width;
  const left = Math.max(margin, Math.min(maxLeft, preferredLeft));

  const spaceBelow = viewport.height - anchor.bottom - gap - margin;
  const spaceAbove = anchor.top - gap - margin;

  if (spaceBelow >= panel.height) {
    const maxTop = Math.max(margin, viewport.height - panel.height - margin);
    const top = Math.max(margin, Math.min(maxTop, anchor.bottom + gap));
    return { left, top };
  }

  if (spaceAbove >= panel.height) {
    const maxBottom = Math.max(margin, viewport.height - panel.height - margin);
    const bottom = Math.max(margin, Math.min(maxBottom, viewport.height - anchor.top + gap));
    return { left, bottom };
  }

  const maxTop = Math.max(margin, viewport.height - panel.height - margin);
  if (spaceAbove > spaceBelow) {
    const desiredTop = anchor.top - gap - panel.height;
    return { left, top: Math.max(margin, Math.min(maxTop, desiredTop)) };
  }
  const desiredTop = anchor.bottom + gap;
  return { left, top: Math.max(margin, Math.min(maxTop, desiredTop)) };
}
// --- swarm-member-telemetry-helpers:end ---

export interface SwarmMemberTelemetryPopoverProps {
  projectId: string;
  conversationId: string;
  swarmId: string;
  member: SwarmMember;
  anchorEl: HTMLElement | null;
  onClose: () => void;
  onOpenChat?: (memberName: string) => void;
  onFilterBoard?: (memberName: string) => void;
}

type TelemetryReading = {
  key: string;
  data?: DashboardReading;
  error?: string;
  loading: boolean;
};

type TelemetryQuotaReading = {
  key: string;
  busy: boolean;
  quota?: DashboardSnapshot['quota'];
  error?: string;
};

const MAX_RETAINED_MEMBER_READINGS = 64;
const retainedMemberReadings = new Map<string, DashboardReading>();

function rememberMemberReading(key: string, data: DashboardReading) {
  retainedMemberReadings.delete(key);
  retainedMemberReadings.set(key, data);
  if (retainedMemberReadings.size > MAX_RETAINED_MEMBER_READINGS) {
    const oldest = retainedMemberReadings.keys().next().value;
    if (oldest !== undefined) retainedMemberReadings.delete(oldest);
  }
}

function memberRoleBadgeLabel(member: SwarmMember): string {
  if (member.role === 'coordinator') return tr('主控', 'Coordinator');
  if (member.depth === 2) return tr('助手', 'Helper');
  return tr('队员', 'Worker');
}

function worktreeBadgeInfo(member: SwarmMember): { label: string; title: string } | null {
  const checkoutId = member.checkout_id?.trim() ?? '';
  if (member.workspace_mode === 'worktree') {
    return {
      label: tr('独立工作树', 'Worktree'),
      title: checkoutId ? `${tr('独立工作树', 'Worktree')} · ${checkoutId}` : tr('独立工作树', 'Worktree'),
    };
  }
  if (member.workspace_mode === 'target_checkout') {
    return {
      label: tr('指定工作区', 'Checkout'),
      title: checkoutId ? `${tr('指定工作区', 'Target checkout')} · ${checkoutId}` : tr('指定工作区', 'Target checkout'),
    };
  }
  if (checkoutId && checkoutId !== 'primary') {
    return {
      label: checkoutId,
      title: `${tr('工作区', 'Checkout')}: ${checkoutId}`,
    };
  }
  return null;
}

export function SwarmMemberTelemetryPopover(
  props: SwarmMemberTelemetryPopoverProps,
): JSX.Element | null {
  const {
    projectId,
    conversationId,
    swarmId,
    member,
    anchorEl,
    onClose,
    onOpenChat,
    onFilterBoard,
  } = props;

  useLocale();
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const quotaRefreshCapability = useFeature('dashboard_quota_refresh');

  const requestKey =
    projectId && swarmId && member.name
      ? JSON.stringify({
          project_id: projectId,
          ...(conversationId ? { conversation_id: conversationId } : {}),
          swarm_id: swarmId,
          swarm_member_name: member.name,
        })
      : '';

  const [visible, setVisible] = useState(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );
  const [position, setPosition] = useState<PopoverPlacement | null>(null);
  const [reading, setReading] = useState<TelemetryReading>(() => {
    const cached = requestKey ? retainedMemberReadings.get(requestKey) : undefined;
    return cached
      ? { key: requestKey, data: staleDashboardReading(cached), loading: true }
      : { key: requestKey, loading: Boolean(requestKey) };
  });
  const [quotaReading, setQuotaReading] = useState<TelemetryQuotaReading>({
    key: requestKey,
    busy: false,
  });
  const [, bumpClock] = useState(0);

  const latestSnapshotRef = useRef<{ key: string; data: DashboardReading } | null>(null);
  const latestQuotaRef = useRef<{ key: string; quota: DashboardSnapshot['quota'] } | null>(null);
  const quotaGenerationRef = useRef(0);
  const quotaRequestRef = useRef<{ key: string; controller: AbortController } | null>(null);
  const activeScopeRef = useRef({ key: requestKey, open: Boolean(anchorEl), visible });
  activeScopeRef.current = { key: requestKey, open: Boolean(anchorEl), visible };

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isWorking =
    member.member_state === 'working' ||
    member.member_state === 'spawning' ||
    member.member_state === 'queued';
  const shouldPollWhileOpen = member.member_state === 'working';

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Reset in-flight quota state when switching members or closing.
  useEffect(() => {
    quotaGenerationRef.current += 1;
    if (latestQuotaRef.current?.key !== requestKey) latestQuotaRef.current = null;
    setQuotaReading((previous) =>
      previous.key === requestKey ? { ...previous, busy: false } : { key: requestKey, busy: false },
    );
    return () => {
      quotaRequestRef.current?.controller.abort();
      quotaRequestRef.current = null;
      quotaGenerationRef.current += 1;
    };
  }, [requestKey, anchorEl]);

  // Fetch telemetry on open with `trigger: 'popover_open'`, and poll gently while `working`.
  useEffect(() => {
    if (!anchorEl || !requestKey) return;

    const retained = retainedMemberReadings.get(requestKey);
    const initialSnapshot = retained ? staleDashboardReading(retained) : undefined;
    latestSnapshotRef.current = initialSnapshot
      ? { key: requestKey, data: initialSnapshot }
      : null;
    setReading(
      initialSnapshot
        ? { key: requestKey, data: initialSnapshot, loading: true }
        : { key: requestKey, loading: true },
    );

    if (!visible) return;

    let disposed = false;
    let timer: number | undefined;
    let inFlight: AbortController | null = null;
    let lastSnapshot: DashboardReading | undefined = initialSnapshot;

    const scheduleNext = () => {
      if (disposed || inFlight) return;
      const needsRefreshPoll =
        shouldPollWhileOpen ||
        lastSnapshot?.context_phase === 'initializing' ||
        Boolean(lastSnapshot?.quota.refreshing);
      if (!needsRefreshPoll) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void fetchSnapshot(false);
      }, WORKING_POLL_INTERVAL_MS);
    };

    const fetchSnapshot = async (isOpenTrigger: boolean) => {
      if (disposed) return;
      const controller = new AbortController();
      inFlight = controller;
      const quotaVersion = quotaGenerationRef.current;

      try {
        const params = {
          project_id: projectId,
          ...(conversationId ? { conversation_id: conversationId } : {}),
          swarm_id: swarmId,
          swarm_member_name: member.name,
          ...(isOpenTrigger ? { trigger: 'popover_open' as const } : {}),
        };
        const snapshot = await read('dashboard.get', params, controller.signal);
        if (disposed) return;

        const previousData =
          latestSnapshotRef.current?.key === requestKey
            ? latestSnapshotRef.current.data
            : undefined;
        let merged = mergeDashboardReading(previousData, snapshot);
        if (
          quotaVersion === quotaGenerationRef.current ||
          latestQuotaRef.current?.key !== requestKey
        ) {
          latestQuotaRef.current = { key: requestKey, quota: merged.quota };
        }
        const receivedQuota =
          latestQuotaRef.current?.key === requestKey
            ? latestQuotaRef.current.quota
            : merged.quota;
        merged = { ...merged, quota: receivedQuota };

        lastSnapshot = merged;
        latestSnapshotRef.current = { key: requestKey, data: merged };
        rememberMemberReading(requestKey, merged);
        setReading({ key: requestKey, data: merged, loading: false });
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        const failure = toApiError(error);
        const message =
          failure.httpStatus === 401
            ? tr('需要重新登录 Crossnode', 'Sign in to Crossnode again')
            : failure.httpStatus === 403
              ? tr('没有读取该成员状态权限', 'Access denied for member telemetry')
              : failure.message;
        setReading((previous) => ({
          key: requestKey,
          data: previous.key === requestKey && previous.data ? staleDashboardReading(previous.data) : undefined,
          error: message,
          loading: false,
        }));
      } finally {
        if (inFlight === controller) inFlight = null;
        scheduleNext();
      }
    };

    void fetchSnapshot(true);

    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      inFlight?.abort();
      inFlight = null;
    };
  }, [anchorEl, requestKey, projectId, conversationId, swarmId, member.name, shouldPollWhileOpen, visible]);

  // Dismiss on Escape, outside pointerdown, or another dashboard popover opening.
  useEffect(() => {
    if (!anchorEl) return;
    document.dispatchEvent(new CustomEvent('crossnode:dashboard-popover', { detail: id }));

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || anchorEl.contains(target)) return;
      onCloseRef.current();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        if (anchorEl.isConnected) anchorEl.focus();
      }
    };

    const handleOtherPopover = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) onCloseRef.current();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('crossnode:dashboard-popover', handleOtherPopover);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('crossnode:dashboard-popover', handleOtherPopover);
    };
  }, [anchorEl, id]);

  // Position near anchorEl and clamp safely inside viewport.
  useLayoutEffect(() => {
    if (!anchorEl) {
      setPosition(null);
      return;
    }

    const place = () => {
      if (!anchorEl.isConnected || !panelRef.current) return;
      const box = anchorEl.getBoundingClientRect();
      const panelBox = panelRef.current.getBoundingClientRect();
      const next = computeSwarmTelemetryPopoverPosition({
        anchor: {
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.bottom,
          width: box.width,
          height: box.height,
        },
        panel: { width: panelBox.width, height: panelBox.height },
        viewport: { width: window.innerWidth, height: window.innerHeight },
      });
      setPosition((previous) =>
        previous &&
        previous.left === next.left &&
        previous.top === next.top &&
        previous.bottom === next.bottom
          ? previous
          : next,
      );
    };

    place();
    const observer = new ResizeObserver(place);
    if (panelRef.current) observer.observe(panelRef.current);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchorEl, member.name]);

  const retained = requestKey ? retainedMemberReadings.get(requestKey) : undefined;
  const current =
    reading.key === requestKey
      ? reading
      : retained
        ? { key: requestKey, data: staleDashboardReading(retained), loading: true }
        : undefined;
  const data = current?.data;
  const quotaStatus = quotaReading.key === requestKey ? quotaReading : undefined;
  const quota = data?.quota ?? quotaStatus?.quota;
  const stale = Boolean(current?.error) || !visible;

  const now = Date.now();
  const derived = useDashboardDerived(data, {
    provider: member.provider,
    active: isWorking,
    now,
    stale,
    loading: Boolean(current?.loading && !data),
    error: current?.error,
    unscoped: !requestKey,
    quotaStatus,
    onScreen: Boolean(anchorEl) && visible,
  });

  // Keep relative reset countdowns fresh while popover is open.
  useEffect(() => {
    if (!anchorEl || !visible) return;
    const futureResets = derived.rawQuotaWindows
      .map((windowItem) => Date.parse(windowItem.resets_at ?? '') - Date.now())
      .filter((ms) => ms > 0);
    const delay = Math.min(30000, ...futureResets.map((ms) => ms + 20));
    const timer = window.setTimeout(() => bumpClock((v) => v + 1), delay);
    return () => window.clearTimeout(timer);
  }, [anchorEl, visible, now, derived.rawQuotaWindows]);

  const refreshQuota = useCallback(async () => {
    if (
      !requestKey ||
      !anchorEl ||
      !visible ||
      quotaRefreshCapability.flag !== true ||
      quotaRequestRef.current ||
      derived.quotaBusy
    ) {
      return;
    }

    const key = requestKey;
    const requestedSnapshot =
      latestSnapshotRef.current?.key === key ? latestSnapshotRef.current.data : undefined;
    const controller = new AbortController();
    quotaRequestRef.current = { key, controller };
    quotaGenerationRef.current += 1;
    setQuotaReading({ key, busy: true, quota });

    // Preserve Antigravity's 52000ms quota probe timeout (30000ms for other providers).
    const timeoutMs = swarmQuotaRefreshTimeoutMs(derived.effectiveProvider ?? member.provider);
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);

    const isCurrent = () =>
      quotaRequestRef.current?.controller === controller &&
      activeScopeRef.current.key === key &&
      activeScopeRef.current.open;

    try {
      const refreshed = await read(
        'dashboard.quota.refresh',
        {
          project_id: projectId,
          swarm_id: swarmId,
          swarm_member_name: member.name,
        },
        controller.signal,
      );
      if (!isCurrent()) return;
      quotaGenerationRef.current += 1;
      const previousData =
        latestSnapshotRef.current?.key === key ? latestSnapshotRef.current.data : undefined;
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
      latestQuotaRef.current = { key, quota: receivedQuota };
      setReading((previous) =>
        previous.key === key && previous.data
          ? { ...previous, data: { ...previous.data, quota: receivedQuota } }
          : previous,
      );
      if (previousData) {
        const updated = { ...previousData, quota: receivedQuota };
        latestSnapshotRef.current = { key, data: updated };
        rememberMemberReading(key, updated);
      }
      setQuotaReading({ key, busy: false, quota: receivedQuota });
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
      if (quotaRequestRef.current?.controller === controller) quotaRequestRef.current = null;
    }
  }, [
    requestKey,
    anchorEl,
    visible,
    quotaRefreshCapability.flag,
    derived.quotaBusy,
    derived.effectiveProvider,
    quota,
    member.provider,
    member.name,
    projectId,
    swarmId,
  ]);

  const refreshQuotaRef = useRef(refreshQuota);
  refreshQuotaRef.current = refreshQuota;

  if (!anchorEl || typeof document === 'undefined') return null;

  const tone = memberTone(member);
  const roleLabel = memberRoleBadgeLabel(member);
  const providerDisplay = swarmProviderLabel(derived.effectiveProvider ?? member.provider);
  const modelEffort = formatSwarmMemberModelEffort(
    derived.model ?? member.model,
    member.reasoning_effort,
  );
  const worktreeBadge = worktreeBadgeInfo(member);
  const runtimeLabel = member.runtime_state ? runtimeStateLabel(member.runtime_state) : null;
  const hasFooterActions = Boolean(onOpenChat || onFilterBoard);

  return createPortal(
    <div
      id={id}
      ref={panelRef}
      role="dialog"
      aria-label={tr(`@${member.name} 成员遥测`, `@${member.name} member telemetry`)}
      className="dashboard-popover swarm-telemetry-popover"
      style={{
        left: position?.left ?? 0,
        ...(position?.bottom !== undefined
          ? { bottom: position.bottom }
          : { top: position?.top ?? 0 }),
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <header className="swarm-telemetry-header">
        <span className="swarm-telemetry-avatar" data-tone={tone}>
          <Avatar
            seedId={member.agent_profile_id}
            provider={member.provider}
            size={40}
            framing="portrait"
            surface="board"
            animated
            label={member.name}
            state={swarmMemberPresence(member, 'active')}
            waitingForUser={member.member_state === 'waiting_for_user'}
          />
        </span>

        <div className="swarm-telemetry-identity">
          <div className="swarm-telemetry-title-row">
            <strong className="swarm-telemetry-name" title={`@${member.name}`}>
              @{member.name}
            </strong>
            <span className="swarm-telemetry-role" data-role={member.role}>
              {roleLabel}
            </span>
          </div>

          <div className="swarm-telemetry-status-row">
            <span
              className="swarm-telemetry-state-pill"
              data-tone={tone}
              title={`${member.member_state} · ${member.runtime_state}`}
            >
              <i className="swarm-telemetry-state-dot" aria-hidden="true" />
              <span>{memberStateLabel(member.member_state)}</span>
            </span>
            {runtimeLabel && (
              <span
                className="swarm-telemetry-runtime"
                data-reconnecting={member.runtime_state === 'reconnecting' ? 'true' : undefined}
              >
                {runtimeLabel}
              </span>
            )}
          </div>

          <div className="swarm-telemetry-meta">
            <span className="swarm-telemetry-chip swarm-telemetry-provider">{providerDisplay}</span>
            {modelEffort && (
              <span className="swarm-telemetry-chip swarm-telemetry-model" title={modelEffort}>
                {modelEffort}
              </span>
            )}
            {worktreeBadge && (
              <span
                className="swarm-telemetry-chip swarm-telemetry-worktree"
                title={worktreeBadge.title}
              >
                <Icon name="branch" size={11} />
                <span>{worktreeBadge.label}</span>
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="dashboard-icon-button swarm-telemetry-close"
          aria-label={tr('关闭成员遥测', 'Close member telemetry')}
          title={tr('关闭', 'Close')}
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </header>

      <div className="swarm-telemetry-body">
        <div className="dashboard-usage-panel">
          <div className="dashboard-panel-body">
            <DashboardContextSection derived={derived} />
            {derived.showQuota && (
              <DashboardQuotaSection
                derived={derived}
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
      </div>

      {hasFooterActions && (
        <footer className="swarm-telemetry-footer">
          {onOpenChat && (
            <button
              type="button"
              className="swarm-telemetry-action"
              onClick={() => {
                onOpenChat(member.name);
                onClose();
              }}
            >
              <Icon name="sideQuestion" size={13} />
              <span>{tr('查看对话', 'Inspect chat')}</span>
            </button>
          )}
          {onFilterBoard && (
            <button
              type="button"
              className="swarm-telemetry-action"
              onClick={() => {
                onFilterBoard(member.name);
                onClose();
              }}
            >
              <Icon name="records" size={13} />
              <span>{tr('筛选看板', 'Board')}</span>
            </button>
          )}
        </footer>
      )}
    </div>,
    document.body,
  );
}
