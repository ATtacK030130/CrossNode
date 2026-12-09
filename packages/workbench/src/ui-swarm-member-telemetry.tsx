import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DashboardSnapshot } from '../../contracts/src/dashboard.ts';
import { read } from './lib-api.ts';
import { useFeature } from './lib-caps.ts';
import { useResource } from './lib-hooks.ts';
import { useVisiblePoll } from './lib-hooks2.ts';
import { t as tr } from './lib-i18n.ts';
import { quotaDisplayViews, quotaResetText } from './lib-quota-presentation.ts';
import { memberStateLabel, memberTone, type SwarmMember } from './lib-swarm.ts';
import { ContextBreakdownPanel } from './ui-context-breakdown.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, Loading, useAction } from './ui-kit.tsx';
import './styles-swarm-member-telemetry.css';

/**
 * Live status for one Swarm member, opened from a right-click or from the small telemetry
 * button on a member row. It reads that member's own `dashboard.get` scope, so context,
 * speed and quota belong to the member and never to the host conversation.
 */

const PANEL_WIDTH = 340;
const ESTIMATED_HEIGHT = 420;
const VIEWPORT_MARGIN = 12;
/** A live panel, not a snapshot: a light refresh keeps context, speed and quota moving. */
const REFRESH_MS = 2000;

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Keeps the whole panel inside the viewport; the anchor is where the user clicked. */
function clampToViewport(x: number, y: number, width: number, height: number) {
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, x), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, y), maxTop),
  };
}

export interface SwarmMemberTelemetryProps {
  projectId: string;
  swarmId: string;
  member: SwarmMember;
  /** Viewport coordinates of the right-click (or button) that opened the panel. */
  anchor: { x: number; y: number };
  onClose: () => void;
  onOpenChat?: () => void;
}

export function SwarmMemberTelemetryPopover({
  projectId,
  swarmId,
  member,
  anchor,
  onClose,
  onOpenChat,
}: SwarmMemberTelemetryProps) {
  const panel = useRef<HTMLDivElement>(null);
  const action = useAction();
  const dashboardCapability = useFeature('agent_dashboard');
  const quotaRefreshCapability = useFeature('dashboard_quota_refresh');
  const enabled = dashboardCapability.flag === true;
  const [position, setPosition] = useState(() =>
    clampToViewport(anchor.x, anchor.y, PANEL_WIDTH, ESTIMATED_HEIGHT),
  );
  const [now, setNow] = useState(() => Date.now());

  const params = { project_id: projectId, swarm_id: swarmId, swarm_member_name: member.name };
  const snapshot = useResource<DashboardSnapshot>(
    enabled ? `swarm-member-telemetry:${projectId}:${swarmId}:${member.name}` : null,
    (signal) => read('dashboard.get', params, signal),
  );

  // `useVisiblePoll` stops the work while the tab is hidden, so a parked panel costs nothing.
  useVisiblePoll(() => {
    snapshot.reload();
    setNow(Date.now());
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointerDown = (event: MouseEvent) => {
      const node = panel.current;
      if (node && event.target instanceof Node && !node.contains(event.target)) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [onClose]);

  const data = snapshot.data;
  const context = data?.context;
  const speed = data?.speed;
  const quota = data?.quota;
  const tone = memberTone(member);
  const modelLine = [member.model, member.reasoning_effort].filter(Boolean).join(' · ');
  const views = quotaDisplayViews(quota?.windows ?? []);
  const speedValue = finite(speed?.tokens_per_second) ? speed!.tokens_per_second! : null;
  const speedPhase = speed?.phase ?? 'idle';

  const refreshQuota = () => {
    void action.run(
      'quota',
      async () => {
        await read('dashboard.quota.refresh', params);
        snapshot.reload();
      },
      tr('额度已刷新', 'Quota refreshed'),
    );
  };

  return createPortal(
    <div
      ref={panel}
      className='smt'
      role='dialog'
      aria-modal='false'
      aria-label={tr(`@${member.name} 的实时状态`, `Live status of @${member.name}`)}
      style={{ left: position.left, top: position.top }}
    >
      <header className='smt-head'>
        <span className='smt-state' data-tone={tone}>
          <i aria-hidden='true' />
          {memberStateLabel(member.member_state)}
        </span>
        <b className='smt-name'>@{member.name}</b>
        <small className='smt-role'>
          {member.role === 'coordinator' ? tr('主控', 'Coordinator') : tr('成员', 'Worker')}
        </small>
        {modelLine ? (
          <small className='smt-model' title={modelLine}>
            {modelLine}
          </small>
        ) : null}
        <button type='button' className='smt-close' onClick={onClose} aria-label={tr('关闭', 'Close')}>
          <Icon name='close' size={14} />
        </button>
      </header>

      <div className='smt-body'>
        {!enabled ? (
          <p className='smt-note'>
            {tr(
              '当前节点没有开启用量面板，读不到这个成员的实时状态。',
              'This node has no usage dashboard, so the live status of this member is unavailable.',
            )}
          </p>
        ) : null}
        {enabled && snapshot.error ? <ErrorNote error={snapshot.error} onRetry={snapshot.reload} /> : null}
        {enabled && snapshot.loading && !data ? (
          <Loading label={tr('读取实时状态', 'Loading live status')} />
        ) : null}

        {data ? (
          <>
            <ContextBreakdownPanel
              variant='popover'
              breakdown={context?.breakdown ?? null}
              usedTokens={context?.used_tokens ?? null}
              windowTokens={context?.window_tokens ?? null}
            />

            <section className='smt-block'>
              <h4>{tr('生成速率', 'Generation speed')}</h4>
              <p className='smt-speed' data-phase={speedPhase}>
                <b>{speedValue === null ? '—' : `${speedValue.toFixed(1)} tok/s`}</b>
                <span>
                  {speedPhase === 'streaming'
                    ? tr('输出中', 'Streaming')
                    : speedPhase === 'complete'
                      ? tr('本轮完成', 'Turn complete')
                      : tr('空闲', 'Idle')}
                </span>
              </p>
            </section>

            <section className='smt-block'>
              <h4>{tr('账号额度', 'Account allowance')}</h4>
              {views.length ? (
                <ul className='smt-quota'>
                  {views.map((view) => (
                    <li key={view.id} data-level={view.level}>
                      <span className='smt-quota-label' title={view.label}>
                        {view.rowLabel}
                      </span>
                      {view.kind === 'ratio' ? (
                        <>
                          <span className='smt-quota-value'>{view.used}</span>
                          <span className='smt-quota-bar' aria-hidden='true'>
                            <i style={{ width: `${Math.max(0, Math.min(100, view.usedPercent)).toFixed(1)}%` }} />
                          </span>
                          <span className='smt-quota-reset'>{quotaResetText(view, now, data.provider)}</span>
                        </>
                      ) : (
                        <span className='smt-quota-value'>{view.text}</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className='smt-note'>
                  {tr('这个成员还没有上报额度。', 'This member has not reported quota yet.')}
                </p>
              )}
              {quotaRefreshCapability.flag === true ? (
                <Button
                  small
                  variant='quiet'
                  icon='refresh'
                  busy={action.busy === 'quota'}
                  onClick={refreshQuota}
                >
                  {tr('刷新额度', 'Refresh quota')}
                </Button>
              ) : null}
              <ErrorNote error={action.error} />
            </section>
          </>
        ) : null}
      </div>

      <footer className='smt-foot'>
        <span className='smt-live' aria-live='polite'>
          {tr('每 2 秒自动更新', 'Updates every 2s')}
        </span>
        {onOpenChat ? (
          <Button small variant='quiet' icon='agents' onClick={onOpenChat}>
            {tr('打开对话', 'Open conversation')}
          </Button>
        ) : null}
      </footer>
    </div>,
    document.body,
  );
}

/**
 * Quiet telemetry button for member rows and the chat header: a right-click is not
 * available on every pointer, so the same panel is reachable with one click.
 */
export function SwarmMemberTelemetryButton({
  onOpen,
  label,
}: {
  onOpen: (anchor: { x: number; y: number }) => void;
  label: string;
}) {
  return (
    <button
      type='button'
      className='smt-trigger'
      aria-label={label}
      title={label}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onOpen({ x: rect.left, y: rect.bottom + 6 });
      }}
    >
      <Icon name='usage' size={14} />
    </button>
  );
}
