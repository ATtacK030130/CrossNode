import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocale } from './lib-i18n.ts';
import { liveLine, type LiveInfo } from './lib-live-row.ts';
import { useShownLiveWork } from './lib-live-work.ts';
import { stepImageIdentity } from './lib-media-tools.ts';
import { ambiguousNames } from './lib-step-presentation.ts';
import { summarizeSteps, type Step } from './lib-steps.ts';
import { Icon } from './ui-icons.tsx';
import { AgentIcon, LiveMeta, LiveStatus, LiveWords } from './ui-live-row.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { StepImages } from './ui-step-images.tsx';
import { DiffStats, PresentationContext, StepCluster, StepRow, clusterSteps } from './ui-steps.tsx';
import { Thinking } from './ui-thinking.tsx';

/** How long the glyph takes to leave once the work has settled; matches live-settle. */
const LEAVE_MS = 260;

function Rows({ items, projectId }: { items: Step[][]; projectId: string }) {
  return items.map((item) => item.length === 1
    ? <StepRow key={item[0].id} step={item[0]} projectId={projectId} />
    : <StepCluster key={'cluster:' + item[0].id} steps={item} projectId={projectId} />);
}

/** What a finished block did, in one sentence, then its line counts. */
function Summary({ steps }: { steps: Step[] }) {
  const locale = useLocale();
  const summary = useMemo(() => {
    void locale;
    return summarizeSteps(steps, true);
  }, [steps, locale]);
  const running = useMemo(() => steps.filter((step) => step.status === 'running').length, [steps]);
  return <>
    <span className="steps-summary">{summary.text || (steps.length === 1 ? 'View 1 action' : `View ${steps.length} actions`)}</span>
    {running ? <span className="steps-badge" data-tone="rest">, {running} still running</span> : null}
    {summary.failed ? <span className="steps-badge" data-tone="bad">, {summary.failed} failed</span> : null}
    {summary.incomplete ? <span className="steps-badge" data-tone="rest">, {summary.incomplete} incomplete</span> : null}
    {summary.stats ? <DiffStats additions={summary.stats.additions} deletions={summary.stats.deletions} /> : null}
  </>;
}

/**
 * One block of an agent's work. The block at the foot of a running turn is the live row (`live`): its glyph,
 * the running operation, the time and the tokens. It stays that one element for the whole turn: when text
 * follows, what it did so far moves into a block of its own above the text, as a one-line summary, a single
 * row, or the thoughts it was made of. Only a turn that ends right here settles the live row itself.
 */
export function TurnWork({ blockId, provider, projectId, steps, live, current, open, onToggle, foot }: {
  /** Which block of the turn this is; the live row keeps its element while this changes. */
  blockId: string;
  provider: string;
  projectId: string;
  steps: Step[];
  live: LiveInfo | null;
  /** The operation running anywhere in the turn, which may have started in an earlier block. */
  current?: Step;
  open: boolean;
  onToggle: () => void;
  foot?: ReactNode;
}) {
  const isLive = !!live;
  const [wasLive, setWasLive] = useState(isLive);
  const [leaving, setLeaving] = useState(false);
  // A block that arrives open was open under the live row a moment ago: it goes on instead of fading in.
  const [carried] = useState(!isLive && open);
  if (wasLive !== isLive) {
    setWasLive(isLive);
    setLeaving(wasLive);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(false), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  const ambiguous = useMemo(() => ambiguousNames(steps), [steps]);
  const context = useMemo(() => ({ mode: 'concise' as const, ambiguous }), [ambiguous]);
  const items = useMemo(() => clusterSteps(steps), [steps]);
  const images = useMemo(() => [...new Map(steps.filter((step) => step.status === 'ok')
    .flatMap((step) => step.images ?? []).map((image) => [stepImageIdentity(image), image])).values()], [steps]);
  const line = live ? liveLine(live, current, ambiguous) : null;
  useShownLiveWork(live?.seed, line?.state);
  const thoughts = !live && steps.every((step) => step.kind === 'thinking');
  // One row under a heading that says the same thing would only repeat it.
  const single = !live && !thoughts && items.length === 1;
  const shown = open && steps.length > 0;
  return <PresentationContext.Provider value={context}>
    <div className="turn-steps turn-work" data-provider={provider} data-presentation="concise" data-live={live ? '1' : undefined}
      data-leaving={leaving ? '1' : undefined} data-carried={carried ? '1' : undefined} data-single={single ? '1' : undefined} data-open={single || thoughts ? undefined : shown ? '1' : '0'}>
      {line || leaving ? <AgentIcon key="icon" provider={provider} state={line?.state ?? 'gone'} activity={live?.activity} /> : null}
      {thoughts ? steps.map((step) => <Thinking key={step.id} text={step.detail ?? ''} />)
        : single ? <ol className="steps-list steps-single"><Rows items={items} projectId={projectId} /></ol>
        : <>
          <div className="steps-heading">
            <button type="button" className="steps-head" aria-expanded={steps.length ? shown : undefined} disabled={!steps.length} onClick={onToggle}>
              {live && line ? <><LiveWords line={line} /><LiveMeta {...live} /></> : <Summary steps={steps} />}
              {steps.length ? <Icon name="chev" size={13} className="steps-chev" /> : null}
            </button>
            {!live && !shown && images.length > 0 ? <StepImages projectId={projectId} images={images} /> : null}
          </div>
          <SmoothHeight key={blockId}>
            {shown ? <div className="steps-body">
              <ol className="steps-list"><Rows items={items} projectId={projectId} /></ol>
              {foot}
            </div> : null}
          </SmoothHeight>
        </>}
      {single ? foot : null}
      {line ? <LiveStatus line={line} /> : null}
    </div>
  </PresentationContext.Provider>;
}
