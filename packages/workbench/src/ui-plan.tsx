import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  isPlanFinished,
  planActiveItems,
  planUnresolvedBlockers,
  type Plan,
  type PlanStatus,
} from './lib-plan.ts';
import { Icon } from './ui-icons.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import './styles-plan.css';

type PlanDisplayStatus = PlanStatus | 'interrupted';

/** One circle per item: dashed while waiting, a turning arc while worked on, paused when stopped mid-step, slash when skipped, cross when failed, filled with a tick when done. */
export function PlanMark({ provider }: { provider?: string }) {
  const id = 'plan-blend' + useId().replace(/[^a-zA-Z0-9]/g, '');
  // Antigravity's progress runs from blue to violet; every other agent has one plain colour.
  const blend = provider === 'antigravity';
  return (
    <svg
      className="turn-plan-mark"
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={blend ? ({ '--plan-paint': `url(#${id}) var(--agent-dot)` } as CSSProperties) : undefined}
    >
      {blend ? (
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="2.5" y1="13.5" x2="13.5" y2="2.5">
          <stop className="turn-plan-blend-from" offset="0.1" />
          <stop className="turn-plan-blend-to" offset="0.9" />
        </linearGradient>
      ) : null}
      <circle className="turn-plan-ring" cx="8" cy="8" r="6.25" />
      <path className="turn-plan-check" d="M5.1 8.3 7.1 10.2 10.9 6" pathLength="1" />
      <path className="turn-plan-pause" d="M6.4 5.5v5M9.6 5.5v5" />
      <path className="turn-plan-skip" d="M5.4 8h5.2" />
      <path className="turn-plan-fail" d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" />
    </svg>
  );
}

/**
 * The agent's task checklist.
 * When `docked` above the composer (main chat), it behaves like Claude Code / Antigravity's
 * live task tray: open while actively running, auto-collapsed to a compact 1-line summary once
 * idle (whether finished, incomplete, failed, or interrupted), with optional controlled open
 * preference and idle dismiss.
 * When rendered inline (`!docked`, e.g. standalone execution/worker drawers), it stays open
 * while unfinished and auto-folds once every item is settled.
 * `provider` is the agent that wrote the list: progress wears its colour.
 */
export function PlanCard({
  plan,
  provider,
  live,
  docked = false,
  interrupted = false,
  open: controlledOpen,
  onOpenChange,
  onDismiss,
}: {
  plan: Plan;
  provider?: string;
  live: boolean;
  docked?: boolean;
  interrupted?: boolean;
  open?: boolean | null;
  onOpenChange?: (open: boolean) => void;
  onDismiss?: () => void;
}) {
  useLocale();
  const done = plan.items.filter((item) => item.status === 'completed').length;
  const skippedCount = plan.items.filter((item) => item.status === 'skipped').length;
  const failedCount = plan.items.filter((item) => item.status === 'failed').length;
  const settled = done + skippedCount;
  const finished = isPlanFinished(plan);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const defaultOpen = docked ? live && !finished : !finished;
  const open =
    controlledOpen !== undefined && controlledOpen !== null
      ? controlledOpen
      : (toggled ?? defaultOpen);

  const activeItems = planActiveItems(plan);
  const current = activeItems[0];
  const extraActiveCount = Math.max(0, activeItems.length - 1);
  const currentKey = current?.key;
  const stoppedMidStep = !live && activeItems.length > 0;
  const hasFailed = !live && failedCount > 0;
  const stopped = !live && !finished && !hasFailed && (interrupted || stoppedMidStep);
  const incomplete = !live && !finished && !stopped && !hasFailed;
  const stoppedLabel = interrupted ? tr('已中断', 'Interrupted') : tr('已停止', 'Stopped');
  const displayStatus = (status: PlanStatus): PlanDisplayStatus =>
    !live && status === 'in_progress' ? 'interrupted' : status;
  const listRef = useRef<HTMLOListElement>(null);
  const activeItemRef = useRef<HTMLLIElement>(null);

  // Keep the active step visible inside a docked scrollable list without ever scrolling the outer chat log.
  useEffect(() => {
    if (!docked || !open || !currentKey) return;
    const list = listRef.current;
    const activeEl = activeItemRef.current;
    if (!list || !activeEl || list.scrollHeight <= list.clientHeight + 1) return;
    const top = activeEl.offsetTop;
    const bottom = top + activeEl.offsetHeight;
    if (top < list.scrollTop) {
      list.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTo({ top: bottom - list.clientHeight + 8, behavior: 'smooth' });
    }
  }, [docked, open, currentKey]);

  const handleToggle = () => {
    const next = !open;
    if (onOpenChange) onOpenChange(next);
    else setToggled(next);
  };

  const headStatus: PlanDisplayStatus | null = current
    ? displayStatus(current.status)
    : hasFailed
      ? 'failed'
      : finished
        ? 'completed'
        : null;

  const currentTitle = current
    ? ((live && current.activeText) || current.text) +
      (extraActiveCount > 0 ? ` (+${extraActiveCount})` : '')
    : tr('执行计划', 'Plan');

  const countNumerator = skippedCount > 0 ? settled : done;
  const stateAttr = live
    ? 'live'
    : hasFailed
      ? 'failed'
      : finished
        ? 'done'
        : stopped
          ? 'interrupted'
          : 'incomplete';

  return (
    <section
      className="turn-plan"
      data-provider={provider}
      data-live={live ? '1' : undefined}
      data-open={open ? '1' : '0'}
      data-docked={docked ? '1' : undefined}
      data-state={stateAttr}
      aria-label={tr('执行计划', 'Plan')}
    >
      <div className="turn-plan-head-row">
        <button
          type="button"
          className="turn-plan-head"
          aria-expanded={open}
          onClick={handleToggle}
        >
          <Icon name="chev" size={13} className="turn-plan-chev" />
          {!open && headStatus ? (
            <span className="turn-plan-head-mark" data-status={headStatus}>
              <PlanMark provider={provider} />
            </span>
          ) : null}
          <span className="turn-plan-title" key={open || !current ? 'title' : current.key}>
            {!open && current ? currentTitle : tr('执行计划', 'Plan')}
          </span>
          {hasFailed ? (
            <span className="turn-plan-state" data-tone="failed">
              {tr('有失败', 'Failed')}
            </span>
          ) : stopped ? (
            <span className="turn-plan-state" data-tone="interrupted">
              {stoppedLabel}
            </span>
          ) : incomplete ? (
            <span className="turn-plan-state" data-tone="incomplete">
              {tr('未完成', 'Incomplete')}
            </span>
          ) : null}
          <span
            className="turn-plan-count"
            role="status"
            aria-label={
              hasFailed
                ? tr('有 {failed} 项失败，已完成 {0} / {1} 项', '{failed} failed, {0} of {1} done', {
                    failed: failedCount,
                    0: countNumerator,
                    1: plan.items.length,
                  })
                : stopped
                  ? tr('{status}，已完成 {0} / {1} 项', '{status}, {0} of {1} done', {
                      status: stoppedLabel,
                      0: countNumerator,
                      1: plan.items.length,
                    })
                  : skippedCount > 0
                    ? tr('已处理 {0} / {1} 项（跳过 {skipped} 项）', '{0} of {1} settled ({skipped} skipped)', {
                        0: countNumerator,
                        1: plan.items.length,
                        skipped: skippedCount,
                      })
                    : tr('已完成 {0} / {1} 项', '{0} of {1} done', {
                        0: countNumerator,
                        1: plan.items.length,
                      })
            }
          >
            {countNumerator}/{plan.items.length}
          </span>
        </button>
        {docked && !live && onDismiss ? (
          <button
            type="button"
            className="turn-plan-dismiss"
            onClick={onDismiss}
            title={tr('隐藏任务清单', 'Dismiss task list')}
            aria-label={tr('隐藏任务清单', 'Dismiss task list')}
          >
            <Icon name="close" size={12} />
          </button>
        ) : null}
      </div>
      <SmoothHeight>
        {open ? (
          <div className="turn-plan-body">
            {plan.explanation ? <p className="turn-plan-note">{plan.explanation}</p> : null}
            <ol ref={listRef} className="turn-plan-list">
              {plan.items.map((item) => {
                const status = displayStatus(item.status);
                const blockers =
                  status === 'pending' ? planUnresolvedBlockers(plan, item) : [];
                return (
                  <li
                    key={item.key}
                    ref={item.key === current?.key ? activeItemRef : undefined}
                    className="turn-plan-item"
                    data-status={status}
                    data-blocked={blockers.length > 0 ? '1' : undefined}
                  >
                    <PlanMark provider={provider} />
                    <span className="turn-plan-text">
                      {status === 'in_progress' && live && item.activeText
                        ? item.activeText
                        : item.text}
                      {status === 'interrupted' ? (
                        <span className="turn-plan-item-tag" data-tone="interrupted">
                          {stoppedLabel}
                        </span>
                      ) : status === 'skipped' ? (
                        <span className="turn-plan-item-tag" data-tone="skipped">
                          {tr('已跳过', 'Skipped')}
                        </span>
                      ) : status === 'failed' ? (
                        <span className="turn-plan-item-tag" data-tone="failed">
                          {tr('失败', 'Failed')}
                        </span>
                      ) : blockers.length > 0 ? (
                        <span className="turn-plan-item-tag" data-tone="blocked">
                          {tr('等待 #{0}', 'Blocked by #{0}', { 0: blockers.join(', #') })}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : null}
      </SmoothHeight>
    </section>
  );
}
