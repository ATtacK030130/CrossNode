import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  BackgroundTaskCategory,
  BackgroundTaskItem,
} from '../../client/src/index.ts';
import { client, read, toApiError } from './lib-api.ts';
import { hasOpenModal } from './lib-composer-keys.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  createStore,
  requestDockToolOpen,
  toast,
  useBackgroundActivityTick,
  useStore,
} from './lib-store.ts';
import { useOptionalApp } from './view-shell.tsx';
import {
  categoryGlyphKind,
  formatBackgroundTasksHeaderSummary,
  formatBackgroundTasksPillLabel,
  formatResidentBreakdown,
  formatTaskStatusBadge,
  formatTaskTimingLabel,
  formatTierHeading,
  groupBackgroundTasks,
  summarizeBackgroundTasks,
  type BackgroundTasksSummary,
  type CategoryGlyphType,
} from './lib-background-tasks.ts';
import './styles-background-tasks.css';

export {
  categoryGlyphKind,
  formatBackgroundTasksHeaderSummary,
  formatBackgroundTasksPillLabel,
  formatResidentBreakdown,
  formatTaskStatusBadge,
  formatTaskTimingLabel,
  formatTierHeading,
  groupBackgroundTasks,
  summarizeBackgroundTasks,
  type BackgroundTasksSummary,
  type CategoryGlyphType,
};

function CategoryGlyph({ kind }: { kind: BackgroundTaskCategory }) {
  const glyph = categoryGlyphKind(kind);
  return (
    <span className="bg-tasks-glyph" data-category={kind} aria-hidden="true">
      {glyph === 'terminal' ? (
        '>_'
      ) : glyph === 'spark' ? (
        '✦'
      ) : glyph === 'diamond' ? (
        '◈'
      ) : glyph === 'transfer' ? (
        '⇄'
      ) : glyph === 'hourglass' ? (
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 2.5h7M4.5 13.5h7M5.5 2.5v2.4c0 1.2 2.5 2.1 2.5 3.1s-2.5 1.9-2.5 3.1v2.4M10.5 2.5v2.4c0 1.2-2.5 2.1-2.5 3.1s2.5 1.9 2.5 3.1v2.4" />
        </svg>
      ) : (
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="6" />
          <path d="M2.2 8h11.6" />
          <path d="M8 2c1.7 1.7 2.6 3.7 2.6 6S9.7 12.3 8 14c-1.7-1.7-2.6-3.7-2.6-6S6.3 3.7 8 2Z" />
        </svg>
      )}
    </span>
  );
}

interface SharedTasksState {
  tasks: BackgroundTaskItem[];
  loaded: boolean;
  error: string | null;
}

const backgroundTasksStore = createStore<SharedTasksState>({
  tasks: [],
  loaded: false,
  error: null,
});

let inFlightFetch: Promise<void> | null = null;
let lastFetchCompletedAt = 0;

/** Test / visual-verification helper to seed tasks deterministically without waiting for a round-trip. */
export function seedBackgroundTasksSnapshot(tasks: BackgroundTaskItem[]): void {
  backgroundTasksStore.set({ tasks: [...tasks], loaded: true, error: null });
}

async function fetchBackgroundTasksNow(): Promise<void> {
  if (inFlightFetch) return inFlightFetch;
  const run = (async () => {
    try {
      const result = await read('background_tasks.list', {});
      backgroundTasksStore.set({
        tasks: result.tasks,
        loaded: true,
        error: null,
      });
    } catch (error) {
      const apiErr = toApiError(error);
      const current = backgroundTasksStore.get();
      backgroundTasksStore.set({
        ...current,
        loaded: true,
        error: apiErr.message || tr('刷新后台活动失败', 'Failed to refresh background activities'),
      });
    } finally {
      lastFetchCompletedAt = Date.now();
      inFlightFetch = null;
    }
  })();
  inFlightFetch = run;
  return run;
}

export interface BackgroundTasksIndicatorProps {
  /** Optional project context fallback when navigating to project-relative views. */
  projectId?: string | null;
  /** Optional custom navigation handler (used by standalone visual harnesses & unit tests). */
  onNavigateTask?: (task: BackgroundTaskItem) => void;
  /** Open the popover immediately on mount (used by visual capture harnesses). */
  defaultOpen?: boolean;
  /** Preferred popover direction relative to the trigger pill ('auto' opens downward from top bars, upward from bottom bars). */
  placement?: 'auto' | 'top' | 'bottom';
}

export function BackgroundTasksIndicator({
  projectId,
  onNavigateTask,
  defaultOpen = false,
  placement = 'auto',
}: BackgroundTasksIndicatorProps = {}) {
  useLocale();
  const app = useOptionalApp();
  const state = useStore(backgroundTasksStore);
  const activityTick = useBackgroundActivityTick();
  const [open, setOpen] = useState(defaultOpen);
  const [residentExpanded, setResidentExpanded] = useState(false);
  const [busyTaskIds, setBusyTaskIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);
  const [popoverPlacement, setPopoverPlacement] = useState<'top' | 'bottom'>(
    placement === 'top' ? 'top' : 'bottom',
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();

  const tasks = state.tasks;
  const hasTasks = tasks.length > 0;
  const summary = useMemo(() => summarizeBackgroundTasks(tasks), [tasks]);
  const grouped = useMemo(() => groupBackgroundTasks(tasks), [tasks]);
  const showResidentItems =
    residentExpanded || (grouped.running.length === 0 && grouped.waiting.length === 0);

  // Initial fetch on first mount (shared across all indicator instances via module-level cache).
  useEffect(() => {
    if (Date.now() - lastFetchCompletedAt < 1500 && state.loaded) return;
    void fetchBackgroundTasksNow();
  }, [state.loaded]);

  // Event-driven refresh debounced at 400ms whenever SSE reports live activity changes.
  useEffect(() => {
    if (activityTick === 0) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const timer = window.setTimeout(() => {
      void fetchBackgroundTasksNow();
    }, 400);
    return () => window.clearTimeout(timer);
  }, [activityTick]);

  // Lightweight 10s fallback poll while tasks exist and tab is visible; also refresh on tab return.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => {
      if (!document.hidden) void fetchBackgroundTasksNow();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (!hasTasks && !state.error) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchBackgroundTasksNow();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [hasTasks, state.error]);

  // Refresh immediately when popover opens and tick elapsed timers every 1s while open.
  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    void fetchBackgroundTasksNow();
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  // Close automatically if the last task finishes while the popover is open and no error remains.
  useEffect(() => {
    if (open && !hasTasks && !state.error) setOpen(false);
  }, [open, hasTasks, state.error]);

  // Compute floating sheet coordinates anchored to the trigger pill (downward from top bars, upward from bottom bars).
  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const sheetWidth = Math.min(392, window.innerWidth - 16);
    const preferRightAlign = rect.left + rect.width / 2 > window.innerWidth / 2;
    const desiredLeft = preferRightAlign ? rect.right - sheetWidth : rect.left;
    const left = Math.max(8, Math.min(Math.round(desiredLeft), window.innerWidth - sheetWidth - 8));
    const openBelow =
      placement === 'bottom' || (placement === 'auto' && rect.top < window.innerHeight / 2);
    if (openBelow) {
      const top = Math.max(8, Math.round(rect.bottom + 8));
      const maxHeight = Math.max(160, Math.min(420, window.innerHeight - top - 12));
      setPopoverPlacement('bottom');
      setPopoverStyle({ left, top, width: sheetWidth, maxHeight });
    } else {
      const bottom = Math.max(8, Math.round(window.innerHeight - rect.top + 8));
      const maxHeight = Math.max(160, Math.min(420, rect.top - 20));
      setPopoverPlacement('top');
      setPopoverStyle({ left, bottom, width: sheetWidth, maxHeight });
    }
  }, [placement]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const handle = () => updatePosition();
    window.addEventListener('resize', handle);
    window.addEventListener('scroll', handle, true);
    return () => {
      window.removeEventListener('resize', handle);
      window.removeEventListener('scroll', handle, true);
    };
  }, [open, updatePosition, tasks.length, showResidentItems]);

  // Dismiss on outside pointerdown or Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const target = event.target;
        if (event.defaultPrevented || hasOpenModal() || (target instanceof Element && target.closest('[role="menu"]'))) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const navigateToTask = useCallback(
    (task: BackgroundTaskItem) => {
      setOpen(false);
      if (onNavigateTask) {
        onNavigateTask(task);
        return;
      }
      if (!app) return;
      const nav = task.navigation;
      if (!nav) return;
      const targetProject = nav.project_id ?? task.project_id ?? projectId ?? app.route.project;

      switch (nav.kind) {
        case 'conversation': {
          if (targetProject && nav.conversation_id) {
            if (nav.subagent_id) {
              requestDockToolOpen({
                projectId: targetProject,
                conversationId: nav.conversation_id,
                tool: 'overview',
                subagentId: nav.subagent_id,
              });
            }
            app.go({ project: targetProject, view: 'sessions', item: nav.conversation_id });
          }
          break;
        }
        case 'team_conversation': {
          if (targetProject && nav.team_conversation_id) {
            app.go({ project: targetProject, view: 'team', item: nav.team_conversation_id });
          }
          break;
        }
        case 'swarm': {
          if (targetProject && nav.conversation_id) {
            requestDockToolOpen({
              projectId: targetProject,
              conversationId: nav.conversation_id,
              tool: 'swarm',
              swarmId: nav.swarm_id ?? task.swarm_id ?? null,
              memberName: nav.member_name ?? task.member_name ?? null,
              subagentId: nav.subagent_id ?? null,
              runningSubagents: nav.running_subagents ?? false,
            });
            app.go({ project: targetProject, view: 'sessions', item: nav.conversation_id });
          }
          break;
        }
        case 'browser': {
          if (targetProject && nav.conversation_id) {
            requestDockToolOpen({
              projectId: targetProject,
              conversationId: nav.conversation_id,
              tool: 'browser',
              browserId: nav.browser_id ?? task.browser?.browser_id ?? null,
            });
            app.go({ project: targetProject, view: 'sessions', item: nav.conversation_id });
          } else if (targetProject && nav.team_conversation_id) {
            app.go({ project: targetProject, view: 'team', item: nav.team_conversation_id });
          } else if (targetProject) {
            app.go({ project: targetProject, view: 'sessions' });
          }
          break;
        }
        case 'terminal': {
          if (targetProject && nav.conversation_id) {
            requestDockToolOpen({
              projectId: targetProject,
              conversationId: nav.conversation_id,
              tool: 'terminal',
              terminalId: nav.terminal_id ?? null,
              nodeId: nav.node_id ?? task.node_id ?? null,
            });
            app.go({ project: targetProject, view: 'sessions', item: nav.conversation_id });
          } else if (targetProject && nav.team_conversation_id) {
            app.go({ project: targetProject, view: 'team', item: nav.team_conversation_id });
          } else if (targetProject) {
            app.go({ project: targetProject, view: 'sessions' });
          }
          break;
        }
        case 'services': {
          if (targetProject) app.go({ project: targetProject, view: 'lab' });
          break;
        }
        case 'agents': {
          app.go({ project: targetProject, view: 'agents' });
          break;
        }
        case 'nodes': {
          app.go({ project: targetProject, view: 'nodes' });
          break;
        }
        case 'extensions': {
          app.go({ project: targetProject, view: 'extensions' });
          break;
        }
      }
    },
    [app, onNavigateTask, projectId],
  );

  const performStop = useCallback(async (task: BackgroundTaskItem) => {
    setBusyTaskIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      const res = await client.call('background_tasks.stop', {
        task_id: task.id,
        action: 'stop',
        ...(task.project_id ? { project_id: task.project_id } : {}),
        ...(task.kind === 'swarm_member' && task.session_id
          ? { expected_session_id: task.session_id }
          : {}),
        ...(task.kind === 'subagent' && task.attempt_id
          ? { attempt_id: task.attempt_id }
          : {}),
        ...(task.kind === 'subagent' && typeof task.attempt_seq === 'number'
          ? { attempt_seq: task.attempt_seq }
          : {}),
      });
      const current = backgroundTasksStore.get();
      if (res.outcome === 'stopped') {
        backgroundTasksStore.set({
          ...current,
          tasks: current.tasks.filter((item) => item.id !== task.id),
        });
        window.setTimeout(() => {
          void fetchBackgroundTasksNow();
        }, 350);
      } else if (res.outcome === 'accepted') {
        backgroundTasksStore.set({
          ...current,
          tasks: current.tasks.map((item) =>
            item.id === task.id
              ? { ...item, status: 'cancelling', can_stop: false }
              : item,
          ),
        });
        window.setTimeout(() => {
          void fetchBackgroundTasksNow();
        }, 350);
      } else {
        toast(
          res.reason
            ? tr(`未能停止任务：${res.reason}`, `Could not stop task: ${res.reason}`)
            : tr('当前任务状态已变化或无法停止', 'Task state changed or could not be stopped'),
          'bad',
        );
        void fetchBackgroundTasksNow();
      }
    } catch (error) {
      const apiErr = toApiError(error);
      toast(
        apiErr.message || tr('操作后台任务失败', 'Background task action failed'),
        'bad',
      );
      void fetchBackgroundTasksNow();
    } finally {
      setBusyTaskIds((prev) => {
        const next = { ...prev };
        delete next[task.id];
        return next;
      });
    }
  }, []);

  // Zero-footprint when idle and healthy; stay visible if an error needs retry.
  if (!hasTasks && !state.error) return null;

  const pillLabel = hasTasks
    ? formatBackgroundTasksPillLabel(tasks)
    : tr('后台监控异常', 'Monitor error');
  const shortCount = hasTasks
    ? summary.primaryCount > 0
      ? summary.primaryCount
      : summary.residentCount
    : '!';
  const dotTone =
    !hasTasks && state.error
      ? 'error'
      : summary.runningCount > 0
        ? 'running'
        : summary.waitingCount > 0
          ? 'waiting'
          : 'resident';
  const headerSummary = formatBackgroundTasksHeaderSummary(tasks);
  const residentBreakdown = formatResidentBreakdown(grouped.resident);
  const presentIds = new Set(tasks.map((t) => t.id));

  const renderTaskRow = (task: BackgroundTaskItem) => {
    const busy = Boolean(busyTaskIds[task.id]);
    const timing = formatTaskTimingLabel(task, nowMs);
    const statusBadge = formatTaskStatusBadge(task.status);
    const isOfflineRemote = Boolean(
      task.node_id &&
        task.node_id !== 'local' &&
        !task.node_id.startsWith('local-') &&
        task.node_connected === false,
    );
    const isChild = Boolean(task.parent_task_id && presentIds.has(task.parent_task_id));
    const stopLabel =
      task.kind === 'browser'
        ? tr('关闭浏览器页面', 'Close browser tab')
        : task.kind === 'terminal'
          ? tr('关闭终端', 'Close terminal')
          : task.kind === 'background_wait'
            ? tr('取消等待续接', 'Cancel continuation wait')
            : tr('停止后台任务', 'Stop background task');

    return (
      <div
        key={task.id}
        className="bg-tasks-row"
        data-kind={task.kind}
        data-status={task.status}
        data-child={isChild ? 'true' : undefined}
        role="button"
        tabIndex={0}
        onClick={() => navigateToTask(task)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            navigateToTask(task);
          }
        }}
      >
        <CategoryGlyph kind={task.kind} />
        <div className="bg-tasks-main">
          <div className="bg-tasks-title" title={task.title}>
            {task.title}
          </div>
          {task.subtitle ? (
            <div className="bg-tasks-sub" title={task.subtitle}>
              {task.subtitle}
            </div>
          ) : null}
        </div>
        <div className="bg-tasks-end">
          {isOfflineRemote ? (
            <span className="bg-tasks-status" data-status="offline">
              {tr('节点离线', 'Offline')}
            </span>
          ) : null}
          {statusBadge ? (
            <span className="bg-tasks-status" data-status={task.status}>
              {statusBadge}
            </span>
          ) : null}
          {timing ? <span className="bg-tasks-time">{timing}</span> : null}
          {task.can_stop ? (
            <span className="bg-tasks-actions" data-busy={busy ? 'true' : undefined}>
              <button
                type="button"
                className="bg-tasks-action-btn"
                data-danger="true"
                disabled={busy}
                aria-label={stopLabel}
                title={stopLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  void performStop(task);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.stopPropagation();
                  }
                }}
              >
                {busy ? (
                  <span className="bg-tasks-spinner" aria-hidden="true" />
                ) : task.kind === 'browser' || task.kind === 'background_wait' ? (
                  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <path d="M2.8 2.8l6.4 6.4M9.2 2.8l-6.4 6.4" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
                    <rect x="1.8" y="1.8" width="6.4" height="6.4" rx="1.3" />
                  </svg>
                )}
              </button>
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="bg-tasks-pill"
        data-tone={dotTone}
        data-no-drag="true"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={pillLabel}
        title={headerSummary || pillLabel}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className="bg-tasks-dot"
          data-tone={dotTone}
          data-pulsing={summary.runningCount > 0 ? 'true' : undefined}
          aria-hidden="true"
        />
        <span className="bg-tasks-pill-full">{pillLabel}</span>
        <span className="bg-tasks-pill-short">{shortCount}</span>
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              id={popoverId}
              className="bg-tasks-popover"
              data-placement={popoverPlacement}
              role="dialog"
              aria-label={tr('后台活动', 'Background activities')}
              style={popoverStyle ?? undefined}
            >
              <div className="bg-tasks-head">
                <span className="bg-tasks-heading">
                  {tr('后台活动', 'Background activities')}
                </span>
                <span className="bg-tasks-head-end">
                  {headerSummary ? (
                    <span className="bg-tasks-summary">{headerSummary}</span>
                  ) : null}
                  <button
                    type="button"
                    className="bg-tasks-close"
                    aria-label={tr('关闭', 'Close')}
                    onClick={() => setOpen(false)}
                  >
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                      <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
                    </svg>
                  </button>
                </span>
              </div>

              <div className="bg-tasks-list">
                {state.error ? (
                  <div className="bg-tasks-error" role="alert">
                    <span>{state.error}</span>
                    <button
                      type="button"
                      className="bg-tasks-retry"
                      onClick={() => void fetchBackgroundTasksNow()}
                    >
                      {tr('重试', 'Retry')}
                    </button>
                  </div>
                ) : null}
                {grouped.running.length > 0 ? (
                  <div className="bg-tasks-section" data-tier="running">
                    <div className="bg-tasks-section-head">
                      <span>{formatTierHeading('running')}</span>
                      <span>{summary.runningCount}</span>
                    </div>
                    {grouped.running.map(renderTaskRow)}
                  </div>
                ) : null}

                {grouped.waiting.length > 0 ? (
                  <div className="bg-tasks-section" data-tier="waiting">
                    <div className="bg-tasks-section-head">
                      <span>{formatTierHeading('waiting')}</span>
                      <span>{summary.waitingCount}</span>
                    </div>
                    {grouped.waiting.map(renderTaskRow)}
                  </div>
                ) : null}

                {grouped.resident.length > 0 ? (
                  <div className="bg-tasks-section" data-tier="resident">
                    {grouped.running.length > 0 || grouped.waiting.length > 0 ? (
                      <button
                        type="button"
                        className="bg-tasks-resident-toggle"
                        aria-expanded={showResidentItems}
                        onClick={() => setResidentExpanded((prev) => !prev)}
                      >
                        <span className="bg-tasks-resident-label">
                          <span className="bg-tasks-resident-chevron" aria-hidden="true">
                            {showResidentItems ? '▾' : '▸'}
                          </span>
                          <span>{formatTierHeading('resident')}</span>
                        </span>
                        <span className="bg-tasks-resident-breakdown">
                          {residentBreakdown}
                        </span>
                      </button>
                    ) : (
                      <div className="bg-tasks-section-head">
                        <span>{formatTierHeading('resident')}</span>
                        <span>{residentBreakdown}</span>
                      </div>
                    )}
                    {showResidentItems ? grouped.resident.map(renderTaskRow) : null}
                  </div>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
