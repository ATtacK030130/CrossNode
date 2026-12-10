import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import { read } from './lib-api.ts';
import { useFeature } from './lib-caps.ts';
import { useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t as tr } from './lib-i18n.ts';
import {
  memberStateLabel,
  memberTone,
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
  type DashboardQuotaStatus,
} from './ui-dashboard-sections.tsx';
import { bumpQuotaSignal, useQuotaTick } from './lib-store.ts';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, Loading } from './ui-kit.tsx';
import './styles-swarm-member-telemetry.css';

/**
 * Live status for one Swarm member. The panel reads that member's own `dashboard.get` scope, so
 * context, speed and allowance belong to the member and never to the host conversation, and it
 * renders the very same three sections the bottom bar shows instead of a second copy.
 */

const PANEL_WIDTH = 320;
const ESTIMATED_HEIGHT = 420;
const VIEWPORT_MARGIN = 12;
/** A live panel, not a snapshot: a light refresh keeps context, speed and quota moving. */
const REFRESH_MS = 2000;

/** Keeps the whole panel inside the viewport; the anchor is where the user asked for it. */
function clampToViewport(x: number, y: number, width: number, height: number) {
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, x), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, y), maxTop),
  };
}

/** One open panel for the whole pane: the member is looked up fresh on every render. */
export interface SwarmMemberTelemetryControl {
  /** The member whose panel is open, or null. */
  openMemberName: string | null;
  open: (
    memberName: string,
    anchor: { x: number; y: number },
    origin: HTMLElement | null,
  ) => void;
  toggle: (
    memberName: string,
    anchor: { x: number; y: number },
    origin: HTMLElement | null,
  ) => void;
}

export interface SwarmMemberTelemetryProps {
  projectId: string;
  swarmId: string;
  swarmStatus: string;
  /** The name the panel was opened for; it survives the member leaving the snapshot. */
  memberName: string;
  /** The newest member object, or undefined once the snapshot no longer lists it. */
  member: SwarmMember | undefined;
  /** Viewport coordinates of the request that opened the panel. */
  anchor: { x: number; y: number };
  /** Focus returns here when the panel closes. */
  returnFocus?: HTMLElement | null;
  onClose: () => void;
  onOpenChat?: () => void;
}

export function SwarmMemberTelemetryPopover({
  projectId,
  swarmId,
  swarmStatus,
  memberName,
  member,
  anchor,
  returnFocus,
  onClose,
  onOpenChat,
}: SwarmMemberTelemetryProps) {
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const dashboardCapability = useFeature('agent_dashboard');
  const quotaRefreshCapability = useFeature('dashboard_quota_refresh');
  const supported = dashboardCapability.flag === true;
  const enabled = supported && !!member;
  const [position, setPosition] = useState(() =>
    clampToViewport(anchor.x, anchor.y, PANEL_WIDTH, ESTIMATED_HEIGHT),
  );
  const [now, setNow] = useState(() => Date.now());
  const [quotaBusy, setQuotaBusy] = useState(false);
  const [quotaError, setQuotaError] = useState<string | undefined>(undefined);
  const [quotaOverride, setQuotaOverride] = useState<DashboardSnapshot['quota'] | undefined>(undefined);
  const quotaTick = useQuotaTick(projectId);
  const openedOnceRef = useRef(false);

  const params = { project_id: projectId, swarm_id: swarmId, swarm_member_name: memberName };
  const snapshot = useResource<DashboardSnapshot>(
    enabled ? `swarm-member-telemetry:${projectId}:${swarmId}:${memberName}` : null,
    (signal) => {
      const firstOpen = !openedOnceRef.current;
      openedOnceRef.current = true;
      return read(
        'dashboard.get',
        firstOpen ? { ...params, trigger: 'popover_open' } : params,
        signal,
      );
    },
  );
  const data = snapshot.data
    ? quotaOverride
      ? { ...snapshot.data, quota: quotaOverride }
      : snapshot.data
    : undefined;

  useEffect(() => {
    if (snapshot.data && !snapshot.data.quota.refreshing) {
      setQuotaOverride(undefined);
    }
  }, [snapshot.data]);

  const lastQuotaTickRef = useRef(quotaTick);
  useEffect(() => {
    if (quotaTick === lastQuotaTickRef.current) return;
    lastQuotaTickRef.current = quotaTick;
    if (enabled) snapshot.reload();
  }, [quotaTick, enabled, snapshot]);

  // A tick that lands while a read is still in flight would only queue work behind it.
  const loadingRef = useRef(false);
  loadingRef.current = !!snapshot.loading;
  useVisiblePoll(() => {
    if (!enabled || loadingRef.current) return;
    setNow(Date.now());
    snapshot.reload();
  }, REFRESH_MS);

  // Measure once the real panel exists: the estimate only keeps the first paint on screen.
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const clamp = () => {
      const rect = node.getBoundingClientRect();
      setPosition(
        clampToViewport(anchor.x, anchor.y, rect.width || PANEL_WIDTH, rect.height || ESTIMATED_HEIGHT),
      );
    };
    clamp();
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, [anchor.x, anchor.y]);

  // The close button takes focus on open; Esc and the close button restore focus, while
  // clicking outside leaves focus wherever the pointer landed.
  const callbacks = useRef({ onClose, returnFocus });
  callbacks.current = { onClose, returnFocus };
  const restoreFocusOnClose = useCallback(() => {
    const target = callbacks.current.returnFocus;
    callbacks.current.onClose();
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      restoreFocusOnClose();
    };
    const onPointerDown = (event: MouseEvent) => {
      const node = panel.current;
      if (node && event.target instanceof Node && !node.contains(event.target)) callbacks.current.onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [restoreFocusOnClose]);

  const quotaStatus: DashboardQuotaStatus | undefined =
    quotaBusy || quotaError ? { busy: quotaBusy, quota: data?.quota, error: quotaError } : undefined;

  const derived = useDashboardDerived(data, {
    provider: member?.provider,
    active: member?.member_state === 'working' || member?.member_state === 'queued',
    now,
    stale: !!snapshot.error,
    loading: !!snapshot.loading,
    unscoped: !enabled,
    quotaStatus,
    onScreen: true,
  });

  const refreshQuota = () => {
    if (!enabled || quotaBusy) return;
    setQuotaBusy(true);
    setQuotaError(undefined);
    void (async () => {
      try {
        const refreshed = await read('dashboard.quota.refresh', params);
        setQuotaOverride(refreshed.quota);
        if (
          refreshed.quota.refresh_outcome === 'refreshed' ||
          refreshed.quota.refresh_outcome === 'joined' ||
          (!refreshed.quota.refresh_outcome && refreshed.quota.status === 'available')
        ) {
          bumpQuotaSignal(projectId);
        }
        snapshot.reload();
      } catch {
        setQuotaError(tr('刷新额度失败', 'Could not refresh the allowance'));
      } finally {
        setQuotaBusy(false);
      }
    })();
  };

  const removed = !member || member.member_state === 'killed';
  const tone = member ? memberTone(member) : 'off';
  const stateLabel = member ? memberStateLabel(member.member_state) : tr('已移除', 'Removed');
  const modelLine = member ? [member.model, member.reasoning_effort].filter(Boolean).join(' · ') : '';
  const presence = member ? swarmMemberPresence(member, swarmStatus) : null;
  const transformOrigin = `${position.left >= anchor.x ? 'left' : 'right'} ${
    position.top >= anchor.y ? 'top' : 'bottom'
  }`;

  return createPortal(
    <div
      ref={panel}
      className='smt dashboard-popover'
      role='dialog'
      aria-modal='false'
      aria-label={tr(`@${memberName} 的实时状态`, `Live status of @${memberName}`)}
      style={{ left: position.left, top: position.top, transformOrigin }}
    >
      <header className='smt-head'>
        {member && presence ? (
          <span className='smt-avatar'>
            <Avatar
              seedId={member.agent_profile_id}
              provider={member.provider}
              size={22}
              framing='portrait'
              surface='board'
              animated
              label={member.name}
              state={presence}
              waitingForUser={member.member_state === 'waiting_for_user'}
            />
          </span>
        ) : null}
        <b className='smt-name'>@{memberName}</b>
        <span className='smt-state' data-tone={tone}>
          <i aria-hidden='true' />
          {stateLabel}
        </span>
        {modelLine ? (
          <small className='smt-model' title={modelLine}>
            {modelLine}
          </small>
        ) : null}
        <button
          ref={closeButton}
          type='button'
          className='smt-close'
          onClick={restoreFocusOnClose}
          aria-label={tr('关闭', 'Close')}
        >
          <Icon name='close' size={14} />
        </button>
      </header>

      <div className='smt-body'>
        {!member ? (
          <p className='smt-note'>
            {tr(
              '这个成员已不在编队里，实时状态不再更新。',
              'This member is no longer in the swarm, so its live status stopped updating.',
            )}
          </p>
        ) : !supported ? (
          <p className='smt-note'>
            {tr(
              '当前节点没有开启用量面板，读不到这个成员的实时状态。',
              'This node has no usage dashboard, so the live status of this member is unavailable.',
            )}
          </p>
        ) : (
          <>
            {snapshot.error ? <ErrorNote error={snapshot.error} onRetry={snapshot.reload} /> : null}
            {snapshot.loading && !data ? (
              <Loading label={tr('读取实时状态', 'Loading live status')} />
            ) : null}
            {data ? (
              <div className='dashboard-panel-body'>
                <DashboardContextSection derived={derived} compactOnly />
                {derived.showQuota ? (
                  <DashboardQuotaSection
                    derived={derived}
                    canRefresh={quotaRefreshCapability.flag === true}
                    onRefresh={refreshQuota}
                  />
                ) : null}
                <DashboardCacheSection derived={derived} />
                <DashboardSpeedSection derived={derived} />
              </div>
            ) : null}
          </>
        )}
      </div>

      <footer className='smt-foot'>
        <span className='smt-live' aria-live='polite'>
          {tr('每 2 秒自动更新', 'Updates every 2s')}
        </span>
        {onOpenChat ? (
          <Button small variant='quiet' icon='agents' disabled={removed} onClick={onOpenChat}>
            {tr('打开对话', 'Open conversation')}
          </Button>
        ) : null}
      </footer>
    </div>,
    document.body,
  );
}

/**
 * Quiet telemetry button for member rows and the chat header: a right-click is not available on
 * every pointer, so the same panel is reachable with one click. It toggles, and it keeps the
 * outside-press close from firing before the click lands.
 */
export function SwarmMemberTelemetryButton({
  onToggle,
  label,
  open = false,
}: {
  onToggle: (anchor: { x: number; y: number }, origin: HTMLElement | null) => void;
  label: string;
  open?: boolean;
}) {
  return (
    <button
      type='button'
      className='smt-trigger'
      aria-label={label}
      title={label}
      aria-expanded={open}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onToggle({ x: rect.left, y: rect.bottom + 6 }, event.currentTarget);
      }}
    >
      <Icon name='usage' size={14} />
    </button>
  );
}
