import { useEffect, useRef, useState } from 'react';
import { t as tr, useLocale } from './lib-i18n.ts';
import type { Plan, PlanStatus } from './lib-plan.ts';
import { Icon } from './ui-icons.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import './styles-plan.css';

type PlanDisplayStatus = PlanStatus | 'interrupted';

/** One circle per item: dashed while waiting, a turning arc while worked on, paused when stopped mid-step, filled with a tick when done. */
function Mark() {
  return <svg className="turn-plan-mark" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="turn-plan-ring" cx="8" cy="8" r="6.25" />
    <path className="turn-plan-check" d="M5.1 8.3 7.1 10.2 10.9 6" pathLength="1" />
    <path className="turn-plan-pause" d="M6.4 5.5v5M9.6 5.5v5" />
  </svg>;
}

/**
 * The agent's checklist for this turn. It stays open while there is work left and folds to
 * its count once every item is done; each update changes the rows in place.
 * When `docked`, it sits pinned above the composer with a bounded scrollable list.
 * Once `live` is false, any item still marked `in_progress` renders as paused/interrupted
 * rather than a frozen spinner.
 */
export function PlanCard({
  plan,
  live,
  docked = false,
  interrupted = false,
}: {
  plan: Plan;
  live: boolean;
  docked?: boolean;
  interrupted?: boolean;
}) {
  useLocale();
  const done = plan.items.filter(item => item.status === 'completed').length;
  const finished = done === plan.items.length;
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? !finished;
  const current = plan.items.find(item => item.status === 'in_progress');
  const currentKey = current?.key;
  const stoppedMidStep = !live && !!current;
  const stopped = !live && !finished && (interrupted || stoppedMidStep);
  const incomplete = !live && !finished && !stopped;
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

  return <section className="turn-plan" data-live={live ? '1' : undefined} data-open={open ? '1' : '0'}
    data-docked={docked ? '1' : undefined}
    data-state={live ? 'live' : finished ? 'done' : stopped ? 'interrupted' : 'incomplete'}
    aria-label={tr('执行计划', 'Plan')}>
    <button type="button" className="turn-plan-head" aria-expanded={open} onClick={() => setToggled(!open)}>
      <Icon name="chev" size={13} className="turn-plan-chev" />
      {!open && (current || finished) ? (
        <span className="turn-plan-head-mark" data-status={current ? displayStatus(current.status) : 'completed'}>
          <Mark />
        </span>
      ) : null}
      <span className="turn-plan-title" key={open || !current ? 'title' : current.key}>
        {!open && current ? (live && current.activeText) || current.text : tr('执行计划', 'Plan')}
      </span>
      {stopped ? (
        <span className="turn-plan-state" data-tone="interrupted">{stoppedLabel}</span>
      ) : incomplete ? (
        <span className="turn-plan-state" data-tone="incomplete">{tr('未完成', 'Incomplete')}</span>
      ) : null}
      <span className="turn-plan-count" role="status"
        aria-label={
          stopped
            ? tr('{status}，已完成 {0} / {1} 项', '{status}, {0} of {1} done', { status: stoppedLabel, 0: done, 1: plan.items.length })
            : tr('已完成 {0} / {1} 项', '{0} of {1} done', { 0: done, 1: plan.items.length })
        }>
        {done}/{plan.items.length}
      </span>
    </button>
    <SmoothHeight>
      {open ? <div className="turn-plan-body">
        {plan.explanation ? <p className="turn-plan-note">{plan.explanation}</p> : null}
        <ol ref={listRef} className="turn-plan-list">
          {plan.items.map(item => {
            const status = displayStatus(item.status);
            return <li key={item.key} ref={item.key === current?.key ? activeItemRef : undefined}
              className="turn-plan-item" data-status={status}>
              <Mark />
              <span className="turn-plan-text">
                {status === 'in_progress' && live && item.activeText ? item.activeText : item.text}
                {status === 'interrupted' ? (
                  <span className="turn-plan-item-tag">{stoppedLabel}</span>
                ) : null}
              </span>
            </li>;
          })}
        </ol>
      </div> : null}
    </SmoothHeight>
  </section>;
}
