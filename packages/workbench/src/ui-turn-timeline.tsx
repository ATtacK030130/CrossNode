import { Fragment, cloneElement, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import type { SpinnerActivityLike } from './lib-agent-activity.ts';
import { buildPlanState, getCachedPlan, setCachedPlan, type Plan } from './lib-plan.ts';
import { compactions } from './lib-compaction.ts';
import { buildSteps } from './lib-steps.ts';
import { partsThrough, timelineSegments, type TimelineSegment } from './lib-turn-timeline.ts';
import { t as tr, opT, useLocale } from './lib-i18n.ts';
import { href } from './lib-hooks.ts';
import type { Interjection, ReplyTimelinePart } from './lib-interjection-transcript.ts';
import { AssistantMessagePart } from './ui-assistant-output.tsx';
import { ReplyImageContext } from './ui-reply-image.tsx';
import type { ReplyImageSnapshot } from '../../contracts/src/assistant-output.ts';
import type { ChatMessage } from './ui-conversation.tsx';
import { CompactMark } from './ui-compact-mark.tsx';
import { ErrorNote } from './ui-kit.tsx';
import { PlanCard } from './ui-plan.tsx';
import { OpenRowsContext, useStepEvents } from './ui-steps.tsx';
import { getClaudeLiveStreamUsage, useClaudeLiveUsageTick } from './lib-claude-spinner.ts';
import { AsyncQuestionCard, UserQuestionEntries } from './ui-user-questions.tsx';
import { runningStep, turnTokens } from './lib-live-row.ts';
import { TurnWork } from './ui-turn-work.tsx';
import { useLiveInsertions } from './lib-transcript-motion.ts';

export type TurnExecution = {
  provider: string;
  sessionId: string;
  live: boolean;
  /** Sent, but not confirmed by the Host yet: the live row shows, and there is no session to read. */
  starting?: boolean;
  interrupted?: boolean;
  startedAt?: string | null;
  activity?: SpinnerActivityLike | null;
  /** When true, lift the plan card into the composer dock instead of rendering it inline. */
  dockPlan?: boolean;
  initialPlan?: Plan | null;
  /** Prior session-scoped task list carried into this turn for incremental Claude Task* updates. */
  seedPlan?: Plan | null;
  onPlanChange?: (sessionId: string, plan: Plan | null, meta?: { clearedSession?: boolean }) => void;
  /** The reply text is what was remembered from the last visit; a fresh read is on its way. */
  refreshing?: boolean;
  /** Hide the live spinner's elapsed time when a surrounding header already shows it. */
  hideElapsed?: boolean;
};
export type ReplyElement = ReactElement<ComponentProps<typeof ChatMessage>>;

function LegacyTimelineText({ scopeKey, snapshots, children }: {
  scopeKey: string;
  snapshots?: ReadonlyArray<ReplyImageSnapshot>;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ scopeKey, snapshots }), [scopeKey, snapshots]);
  return <ReplyImageContext.Provider value={value}>{children}</ReplyImageContext.Provider>;
}

/** Where the live row stands while the turn has no operations at the end: a block with nothing in it yet. */
const EMPTY_WORK: TimelineSegment = { kind: 'steps', id: 'live', steps: [] };

/** A turn being opened waits this long for its operations, then shows the text it has. */
const OPENING_LIMIT_MS = 3000;

export const TurnTimeline = memo(function TurnTimeline({ element, parts, projectId, execution: { provider, sessionId, live, starting = false, interrupted, startedAt, activity, dockPlan, initialPlan, seedPlan, onPlanChange, refreshing = false, hideElapsed },
  renderInput, onQuestionChanged, onAsyncQuestionReply, memberName, renderCall }: {
  element: ReplyElement;
  parts: ReplyTimelinePart[];
  projectId: string;
  execution: TurnExecution;
  renderInput: (item: Interjection) => ReactNode;
  /** Collaborator calls sent while this reply was being written. */
  renderCall?: (batchId: string) => ReactNode;
  onQuestionChanged: () => void;
  onAsyncQuestionReply?: (text: string, mode: 'steer' | 'send') => Promise<boolean>;
  memberName?: (memberId: string) => string | undefined;
}) {
  const locale = useLocale();
  const { events, truncated, error, root, retry, historyLoaded, lastSequence, opening, caughtUp, addArrivals } = useStepEvents(sessionId, live, provider, undefined, starting);
  const liveUsageTick = useClaudeLiveUsageTick(
    sessionId,
    live && (provider === 'claude' || provider === 'dsh' || provider === 'minimax' || provider === 'grok'),
  );
  // New text never shows ahead of the operations that came before it, which would then push it down.
  useLayoutEffect(addArrivals, [parts, addArrivals]);
  // Text and operations come from separate reads. Until both are up to date the turn stays as the last
  // visit left it (or shows only its live row), and then takes everything it missed in one step.
  const [waited, setWaited] = useState(false);
  const opened = useRef(!opening);
  if (waited || caughtUp && !refreshing) opened.current = true;
  const before = opened.current ? null : opening;
  const waiting = !!before;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaited(true), OPENING_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const shownEvents = before ? before.events : events;
  const steps = useMemo(() => {
    void locale;
    return shownEvents ? buildSteps(provider, shownEvents, !live) : [];
  }, [shownEvents, live, provider, locale]);
  const compacted = useMemo(() => compactions(provider, shownEvents ?? []), [provider, shownEvents]);
  const cachedPlan = getCachedPlan(sessionId);
  const fallbackPlan = initialPlan ?? cachedPlan ?? null;
  const eventsPlanState = useMemo(
    () => (events ? buildPlanState(provider, events, seedPlan) : { plan: null, clearedSession: false }),
    [events, provider, seedPlan],
  );
  const eventsPlan = eventsPlanState.plan;
  const clearedSession = eventsPlanState.clearedSession;
  const plan = clearedSession
    ? null
    : (eventsPlan ??
      (!historyLoaded || truncated || (fallbackPlan !== null && lastSequence < fallbackPlan.sequence)
        ? fallbackPlan
        : null));
  useEffect(() => {
    if (plan) {
      setCachedPlan(sessionId, plan);
    } else if (clearedSession || (historyLoaded && !truncated && !initialPlan)) {
      setCachedPlan(sessionId, null);
    }
  }, [sessionId, plan, clearedSession, historyLoaded, truncated, initialPlan]);
  // Do not splice the plan between tool steps or thinking blocks: keep contiguous operations
  // intact, dock the live plan above the composer when supported, and place non-docked plans
  // right before the final answer (or at the bottom of the turn's work).
  // A turn always ends in a block of work while it runs: that block is its one live row.
  const segments = useMemo(() => {
    const shown = !before ? parts : before.events ? partsThrough(parts, before.through) : [];
    const list = timelineSegments(shown, steps, null, compacted);
    return live && list.at(-1)?.kind !== 'steps' ? [...list, EMPTY_WORK] : list;
  }, [parts, steps, compacted, live, before]);
  useEffect(() => {
    if (!dockPlan || !onPlanChange) return;
    if (!plan && !clearedSession && !historyLoaded) return;
    onPlanChange(sessionId, plan, clearedSession ? { clearedSession: true } : undefined);
  }, [dockPlan, onPlanChange, sessionId, plan, clearedSession, historyLoaded]);
  useEffect(() => {
    if (!dockPlan || !onPlanChange) return;
    return () => onPlanChange(sessionId, null);
  }, [dockPlan, onPlanChange, sessionId]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const { assistantOutput, streaming, pending, text } = element.props;
  const tokens = useMemo(() => {
    void liveUsageTick;
    return live ? turnTokens(provider, sessionId, events ?? [], getClaudeLiveStreamUsage(sessionId)) : undefined;
  }, [live, provider, sessionId, events, liveUsageTick]);
  const streamText = !!streaming && assistantOutput?.status === 'streaming' && !assistantOutput.rebuilding;
  const lastGroup = segments.findLastIndex(segment => segment.kind === 'steps' && segment.steps.length > 0);
  const current = useMemo(() => (live ? runningStep(steps) : undefined), [live, steps]);
  // The live row is one element for the whole turn: its glyph, clock and tokens run on while text is
  // inserted above it. Settled blocks are keyed by their place in the turn. They count from the block that
  // was live once history was in, so loading the earlier ones does not rename them.
  const workIndex = (at: number) => segments.reduce((count, segment, index) => count + (index < at && segment.kind === 'steps' ? 1 : 0), 0);
  const origin = useRef({ fixed: false, at: 0 });
  if (!origin.current.fixed) origin.current = { fixed: historyLoaded, at: live ? workIndex(segments.length - 1) : 0 };
  const liveBlock = useRef<number | null>(null);
  if (live) liveBlock.current = workIndex(segments.length - 1) - origin.current.at;
  const openRows = useRef(new Set<string>());
  // A turn sent from here has no history to wait for.
  const startedHere = useRef(starting);
  const ready = !waiting && (historyLoaded || startedHere.current);
  useLiveInsertions(root, live, ready);
  // As there: what comes in with the history of the turn is not news.
  const following = useRef(false);
  useLayoutEffect(() => { following.current = live && ready; });
  const showInlinePlan = !!plan && !dockPlan;
  const answerIndex = showInlinePlan
    ? segments.findLastIndex(
        segment =>
          (segment.kind === 'message' && !segment.progress && !segment.original) ||
          segment.kind === 'text',
      )
    : -1;
  // Without an answer yet the plan closes the turn, but never below the live row.
  const inlinePlanBeforeIndex = showInlinePlan && live && answerIndex === -1 ? segments.length - 1 : answerIndex;
  const recordHref = href({ project: projectId, view: 'executions', item: sessionId });
  return <OpenRowsContext.Provider value={openRows.current}><div ref={root} className="turn-timeline" data-live={live ? '1' : undefined} data-provider={provider}>
    {error ? <ErrorNote error={error} onRetry={retry} /> : null}
    {segments.map((segment, index) => {
      const planBefore = showInlinePlan && index === inlinePlanBeforeIndex && plan
        ? <PlanCard key={'plan:' + plan.id} plan={plan} provider={provider} live={live} interrupted={interrupted} />
        : null;
      let node: ReactNode = null;
      switch (segment.kind) {
        case 'input': node = <Fragment key={'input:' + segment.item.id}>{renderInput(segment.item)}</Fragment>; break;
        case 'call': node = <Fragment key={'call:' + segment.item.id}>{renderCall?.(segment.item.id)}</Fragment>; break;
        case 'question': node = <UserQuestionEntries key={'question:' + segment.item.id}
          records={[segment.item]} onChanged={onQuestionChanged} memberName={memberName} />; break;
        case 'plan': node = plan ? <PlanCard key={segment.id} plan={plan} provider={provider} live={live} interrupted={interrupted} /> : null; break;
        case 'compaction': node = <CompactMark key={segment.id} before={segment.compaction.before} after={segment.compaction.after} fresh={following.current} />; break;
        case 'steps': {
          const block = workIndex(index) - origin.current.at;
          const id = 'work:' + block;
          // Folded by default, live or not: the row names the current action; the list opens on demand.
          node = <TurnWork key={block === liveBlock.current ? 'live' : id} blockId={id} provider={provider} projectId={projectId} steps={segment.steps} current={current}
            live={live && index === segments.length - 1
              ? { provider, seed: sessionId, startedAt, tokens, activity, hideElapsed } : null}
            open={expanded[id] ?? false}
            onToggle={() => {
              if (expanded[id]) openRows.current.clear();
              setExpanded(previous => ({ ...previous, [id]: !previous[id] }));
            }}
            foot={truncated && index === lastGroup ? <div className="steps-foot">
              {opT('步骤较多，这里只列出前一部分，完整内容见', 'Only the first steps are shown. See all in')}{' '}
              <a className="steps-link" href={recordHref}>{opT('执行记录', 'Execution records')}</a>.
            </div> : null} />;
          break;
        }
        case 'message': {
          if (segment.message.questions?.length) {
            const answeredAfter = segments.slice(index + 1).some((later) => later.kind === 'input');
            node = (
              <AsyncQuestionCard
                key={'async-question:' + segment.id}
                id={`${sessionId}:${segment.message.id}`}
                questions={segment.message.questions}
                provider={provider}
                live={live}
                answered={answeredAfter}
                onReply={onAsyncQuestionReply}
              />
            );
            break;
          }
          node = <div
            key={'message:' + segment.id}
            className="timeline-message"
            data-progress={segment.progress ? '1' : undefined}
            data-final={!segment.progress && !segment.original ? '1' : undefined}
          >
            <AssistantMessagePart
              message={segment.message}
              streaming={streamText}
              original={segment.original}
              provider={provider}
              sessionId={live && streamText && segment.message.status === 'streaming' ? sessionId : undefined}
              snapshots={assistantOutput?.reply_images}
              imageScopeKey={`${sessionId}:${segment.message.id}`}
            />
          </div>;
          break;
        }
        case 'text': node = (
          <LegacyTimelineText
            key={'text:' + segment.id}
            scopeKey={`${sessionId}:${segment.id}`}
            snapshots={assistantOutput?.reply_images}
          >
            {cloneElement(element, {
              text: segment.text, before: null, hideHeader: true,
              pending: false, meta: null, timing: undefined, children: null, footer: null, footerPersistent: false,
              imageScopeKey: undefined,
            })}
          </LegacyTimelineText>
        ); break;
      }
      return planBefore ? <Fragment key={'plan-wrap:' + index}>{planBefore}{node}</Fragment> : node;
    })}
    {showInlinePlan && inlinePlanBeforeIndex === -1 && plan ? (
      <PlanCard key={'plan:' + plan.id} plan={plan} provider={provider} live={live} interrupted={interrupted} />
    ) : null}
    {cloneElement(element, {
      key: 'tail',
      text: '',
      textInTimeline: true,
      before: null,
      pending: !live && pending && (!!assistantOutput || !text),
    })}
  </div></OpenRowsContext.Provider>;
});
