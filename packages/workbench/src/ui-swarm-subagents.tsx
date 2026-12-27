import { useEffect, useMemo, useRef, useState } from 'react';
import { subagentTerminal } from '../../contracts/src/native-subagents-terminal.ts';
import type {
  NativeSubagentRecord, SwarmSubagentOverview, TurnSubagentCounts, TurnSubagentFilter, TurnSubagents,
} from '../../contracts/src/native-subagents.ts';
import { read, type ApiError } from './lib-api.ts';
import { useNow } from './lib-hooks.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { useLiveResource } from './lib-live-resource.ts';
import { indexSubagents, orderedSubagents, subagentElapsed, subagentPollIntervalMs } from './lib-native-subagents.ts';
import { useSwarmSubagentTick } from './lib-store.ts';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, Loading } from './ui-kit.tsx';
import {
  nativeSubagentStatus, resolvedStopState, SubagentMark, useProjectStreamSafe, useSubagentStops, type SubagentStopState,
} from './ui-native-subagents.tsx';
import { SubagentChat } from './ui-subagent-chat.tsx';
import type { SubagentLinks } from './ui-subagent-link.tsx';
import './styles-overview.css';
import './styles-swarm-subagents.css';

type Turn = SwarmSubagentOverview['turns'][number];
type Member = SwarmSubagentOverview['members'][number];

/** What the workers of one Swarm launched: numbers for every turn, rows only for what is on screen. */
export interface SwarmSubagents {
  projectId: string;
  swarmId: string;
  turns: ReadonlyMap<string, Turn>;
  members: ReadonlyMap<string, Member>;
  /** The last row seen of each subagent, so its transcript opens without waiting. */
  known: Map<string, NativeSubagentRecord>;
  stopStates: Record<string, SubagentStopState>;
  stop: (record: NativeSubagentRecord) => void;
}

export const NO_SUBAGENTS: SwarmSubagents = {
  projectId: '', swarmId: '', turns: new Map(), members: new Map(), known: new Map(), stopStates: {}, stop: () => {},
};
const ROW_LIMIT = 5;
/** How many more rows one press adds, so a turn with thousands never renders them all at once. */
const ROW_PAGE = 50;
const ROW_MAX = 1000;
/** From this many on, a list can be narrowed to what is running or went wrong. */
const FILTER_FROM = 20;

/** Follows the project stream, and polls only while it is down or something runs. */
function useSubagentRefresh(source: { reload: (immediate?: boolean) => void; error?: ApiError }, projectId: string, swarmId: string,
  { active, enabled = true }: { active: boolean; enabled?: boolean }) {
  const tick = useSwarmSubagentTick(projectId, swarmId);
  const stream = useProjectStreamSafe();
  useOnChange(() => source.reload(false), [tick]);
  const every = subagentPollIntervalMs({ hidden: !enabled, hasActive: active, streamLive: stream === 'live', hasError: !!source.error });
  useVisiblePoll(() => { if (every !== null) source.reload(false); }, every ?? 60_000);
}

export function useSwarmSubagents(projectId: string, swarmId: string): SwarmSubagents {
  const source = useLiveResource('swarm-subagents:' + projectId + ':' + swarmId, signal =>
    read('subagents.swarm.get', { project_id: projectId, swarm_id: swarmId }, signal));
  const data = source.data;
  useSubagentRefresh(source, projectId, swarmId, { active: !!data?.members.length });
  const known = useRef(new Map<string, NativeSubagentRecord>()).current;
  const { stopStates, stop } = useSubagentStops({ projectId, onSettled: () => source.reload(true) });
  return useMemo(() => {
    for (const member of data?.members ?? []) for (const record of member.recent) known.set(record.id, record);
    return {
      projectId, swarmId, known, stopStates, stop: record => void stop(record),
      turns: new Map(data?.turns.map(turn => [turn.session_id, turn])),
      members: new Map(data?.members.map(member => [member.member_name, member])),
    };
  }, [data, projectId, swarmId, known, stopStates, stop]);
}

/** Three parallel strokes, the mark subagents already carry in the composer. */
export function SubagentGlyph({ size = 12 }: { size?: number }) {
  return <svg className="swarm-sub-glyph" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2.2 12.9 4.8 3.1M6.7 12.9 9.3 3.1M11.2 12.9 13.8 3.1" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
  </svg>;
}

const runningLabel = (count: number) => tr(`${count.toLocaleString()} 个子任务运行中`,
  `${count.toLocaleString()} ${count === 1 ? 'subagent' : 'subagents'} running`);

/** On a roster portrait: how many subagents that member has running. Nothing when there are none. */
export function RosterSubagentBadge({ subagents, memberName }: { subagents: SwarmSubagents; memberName: string }) {
  const count = subagents.members.get(memberName)?.running ?? 0;
  if (!count) return null;
  const label = runningLabel(count);
  return <span className="swarm-roster-subs" role="img" title={label} aria-label={label}><SubagentGlyph size={9} />{count > 99 ? '99+' : count}</span>;
}

/**
 * On the focused member's card: what its subagents are doing now. A single one opens directly; several
 * unfold here to pick from, and past the first few the member's chat has the whole list.
 */
export function SpotlightSubagents({ subagents, memberName, onOpen }: {
  subagents: SwarmSubagents;
  memberName: string;
  /** A subagent, or null for the running ones in the member's chat. */
  onOpen: (subagentId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const member = subagents.members.get(memberName);
  const latest = member?.recent[0];
  if (!member || !latest) return null;
  const direct = member.running === 1 && !open;
  return <div className="swarm-spotlight-subs-box" data-open={open ? 'true' : undefined}>
    <button type="button" className="swarm-spotlight-subs" aria-expanded={direct ? undefined : open}
      onClick={() => direct ? onOpen(latest.id) : setOpen(!open)}>
      <SubagentGlyph />
      <b>{runningLabel(member.running)}</b>
      <span>{open ? '' : latest.title}</span>
      <Icon name="chev" size={12} />
    </button>
    {open ? <>
      <div className="swarm-sub-list" role="list" aria-label={tr('运行中的子任务', 'Running subagents')}>
        <SubagentRows records={member.recent} subagents={subagents} onOpen={item => onOpen(item.id)} />
      </div>
      {member.running > member.recent.length ? <button type="button" className="swarm-sub-more" onClick={() => onOpen(null)}>
        {tr(`在对话中查看全部 ${member.running.toLocaleString()} 个`, `See all ${member.running.toLocaleString()} in the chat`)}
      </button> : null}
    </> : null}
  </div>;
}

/** Beside a turn's title, so a folded turn still says that something ran, or went wrong, inside it. */
export function TurnSubagentCount({ counts }: { counts?: TurnSubagentCounts }) {
  if (!counts?.total) return null;
  const { total, running, failed, unknown } = counts;
  return <span className="swarm-mc-turn-subs">
    <SubagentGlyph size={10} />
    {tr(`${total.toLocaleString()} 个子任务`, `${total.toLocaleString()} ${total === 1 ? 'subagent' : 'subagents'}`)}
    {running ? <em>· {tr(`${running.toLocaleString()} 个运行中`, `${running.toLocaleString()} running`)}</em> : null}
    {failed ? <em data-tone="bad">· {tr(`${failed.toLocaleString()} 个失败`, `${failed.toLocaleString()} failed`)}</em> : null}
    {unknown ? <em data-tone="warn">· {tr(`${unknown.toLocaleString()} 个待核对`, `${unknown.toLocaleString()} unconfirmed`)}</em> : null}
  </span>;
}

function SubagentRows({ records, subagents, onOpen }: {
  records: NativeSubagentRecord[];
  subagents: SwarmSubagents;
  onOpen: (record: NativeSubagentRecord) => void;
}) {
  const now = useNow(1000, records.some(item => !subagentTerminal(item.status)));
  const { ancestors } = useMemo(() => indexSubagents(records), [records]);
  return <>{records.map(item => {
    const ended = subagentTerminal(item.status);
    const stopState = resolvedStopState(item, subagents.stopStates);
    const stopping = !!stopState && stopState.state !== 'rejected';
    const canStop = item.can_stop && !ended;
    const depth = Math.min(ancestors.get(item.id)?.length ?? 0, 3);
    const plain = item.status === 'completed' || item.status === 'running';
    return <div key={item.id} role="listitem" className="overview-subagent-row" data-status={item.status} data-active={ended ? undefined : 'true'}
      data-ended={ended ? 'true' : undefined} data-stoppable={canStop ? 'true' : undefined} data-stopping={stopping ? 'true' : undefined}
      style={depth ? { paddingLeft: depth * 14 } : undefined}>
      <div className="overview-subagent-row-main">
        <button type="button" className="overview-subagent-open" data-subagent={item.id} title={item.title} onClick={() => onOpen(item)}>
          <SubagentMark status={item.status} provider={item.provider} />
          <span className="overview-subagent-label"><span className="overview-subagent-name-row">
            <span className="overview-subagent-name">{item.title}</span>
            {(item.attempt_seq ?? 1) > 1 ? <span className="swarm-sub-tag"
              title={tr('带着原来的上下文继续', 'Continued with its earlier context')}>{tr('续用', 'Continued')}</span> : null}
          </span></span>
          {plain ? null : <span className="swarm-sub-status" data-tone={item.status === 'failed' ? 'bad' : item.status === 'cancelled' ? undefined : 'warn'}>{nativeSubagentStatus(item.status)}</span>}
          <span className="overview-subagent-time">{stopping ? tr('停止中', 'Stopping') : subagentElapsed(item, now)}</span>
        </button>
        {canStop ? <button type="button" className="overview-subagent-stop" disabled={stopping} title={tr('停止此子任务', 'Stop this subagent')}
          aria-label={tr('停止子任务：', 'Stop subagent: ') + item.title} onClick={() => subagents.stop(item)}><Icon name="stop" size={12} /></button> : null}
      </div>
      {stopState?.state === 'rejected' ? <span className="overview-subagent-stop-error" role="status">{stopState.message}</span> : null}
    </div>;
  })}</>;
}

/** The rows of one open turn: a first few, then more on request, each read holding only what is shown. */
export function useTurnSubagents(subagents: SwarmSubagents, sessionId: string, showRunning: number) {
  const [filter, setFilter] = useState<TurnSubagentFilter>(showRunning ? 'running' : 'all');
  const [limit, setLimit] = useState(showRunning ? ROW_PAGE : ROW_LIMIT);
  // Each request is answered once, so subagents starting later never pull the reader off another filter.
  const answered = useRef(showRunning);
  useOnChange(() => {
    if (showRunning <= answered.current) return;
    answered.current = showRunning;
    setFilter('running');
    setLimit(ROW_PAGE);
  }, [showRunning]);
  const { projectId, swarmId, known } = subagents;
  // Keeps the rows in place while a longer or differently filtered list is read.
  const last = useRef<TurnSubagents | undefined>(undefined);
  // An earlier turn may hold operations whose subagents a later one continued, so any in the Swarm will do.
  const enabled = subagents.turns.size > 0;
  const source = useLiveResource(['turn-subagents', projectId, sessionId, filter, limit].join(':'), signal =>
    read('subagents.turn.get', { project_id: projectId, session_id: sessionId, filter, limit }, signal), last.current, { enabled });
  const data = source.data;
  useSubagentRefresh(source, projectId, swarmId, { active: !!data?.counts.running, enabled });
  useEffect(() => {
    last.current = data;
    for (const record of data?.records ?? []) known.set(record.id, record);
  }, [data, known]);
  return { data, error: source.error, reload: source.reload, filter, setFilter, limit, setLimit, unfolded: answered.current > 0 };
}

/** The turn's operations lead to the subagents they launched; one already listed below is not repeated above. */
export function useTurnLinks(launched: TurnSubagents['launched'] | undefined, onOpen: (subagentId: string) => void) {
  const latest = useRef(onOpen);
  latest.current = onOpen;
  const ids = JSON.stringify(launched ?? []);
  return useMemo(() => {
    const byLaunch = new Map<string, string>(), listed = new Set<string>();
    for (const item of JSON.parse(ids) as TurnSubagents['launched']) for (const id of item.launch_ids) {
      byLaunch.set(id, item.subagent_id);
      if (item.here) listed.add(id);
    }
    const links: SubagentLinks = {
      has: stepId => byLaunch.has(stepId),
      open: stepId => { const id = byLaunch.get(stepId); if (id) latest.current(id); },
    };
    return { links, listed };
  }, [ids]);
}

export function TurnSubagentList({ turn, subagents, onOpen }: {
  turn: ReturnType<typeof useTurnSubagents>;
  subagents: SwarmSubagents;
  onOpen: (subagentId: string) => void;
}) {
  useLocale();
  const { data, filter, setFilter, limit, setLimit } = turn;
  const records = useMemo(() => orderedSubagents(data?.records ?? []), [data?.records]);
  if (!data) return turn.error ? <ErrorNote error={turn.error} onRetry={() => turn.reload(true)} /> : null;
  const { counts } = data;
  if (!counts.total) return null;
  const rest = data.matching - records.length;
  const tabs = [['all', tr('全部', 'All'), counts.total], ['running', tr('运行中', 'Running'), counts.running],
    ['issue', tr('失败或待核对', 'Failed or unconfirmed'), counts.issue]] as const;
  return <div className="swarm-sub-list" role="list" aria-label={tr('子任务', 'Subagents')}>
    {counts.total >= FILTER_FROM || turn.unfolded ? <div className="overview-subagent-tabs swarm-sub-filter" role="group" aria-label={tr('筛选子任务', 'Filter subagents')}>
      {tabs.map(([id, label, count]) => count || id === filter ? <button key={id} type="button" className="overview-subagent-tab"
        data-selected={filter === id ? 'true' : undefined} aria-pressed={filter === id}
        onClick={() => { setFilter(id); setLimit(ROW_LIMIT); }}>{label}<span className="overview-subagent-tab-count">{count.toLocaleString()}</span></button> : null)}
    </div> : null}
    <SubagentRows records={records} subagents={subagents} onOpen={item => onOpen(item.id)} />
    {rest > 0 || limit > ROW_LIMIT ? <div className="swarm-sub-foot">
      {rest > 0 && limit < ROW_MAX ? <button type="button" className="swarm-sub-more" onClick={() => setLimit(limit === ROW_LIMIT ? ROW_PAGE : limit + ROW_PAGE)}>
        {rest > ROW_PAGE ? tr(`继续显示，还有 ${rest.toLocaleString()} 个`, `Show more, ${rest.toLocaleString()} left`) : tr(`再显示 ${rest} 个`, `Show ${rest} more`)}
      </button> : null}
      {limit > ROW_LIMIT ? <button type="button" className="swarm-sub-more" onClick={() => setLimit(ROW_LIMIT)}>{tr('收起', 'Show less')}</button> : null}
    </div> : null}
  </div>;
}

/** One subagent's transcript in the member's chat. It may be opened from anywhere, so it reads its own row. */
export function MemberSubagentChat({ subagents, subagentId, backLabel, onOpen, onBack }: {
  subagents: SwarmSubagents;
  subagentId: string;
  backLabel: string;
  onOpen: (subagentId: string) => void;
  onBack: () => void;
}) {
  const { projectId, swarmId, known } = subagents;
  const source = useLiveResource('subagent-family:' + projectId + ':' + subagentId, signal =>
    read('subagents.family.get', { project_id: projectId, subagent_id: subagentId }, signal));
  const record = source.data?.find(item => item.id === subagentId) ?? known.get(subagentId);
  useSubagentRefresh(source, projectId, swarmId, { active: !!record && !subagentTerminal(record.status) });
  const records = useMemo(() => source.data ?? (record ? [record] : []), [source.data, record]);
  if (!record) return <div className="swarm-mc-sub-wait">
    <Button small variant="quiet" icon="back" onClick={onBack}>{backLabel}</Button>
    {source.error ? <ErrorNote error={source.error} onRetry={() => source.reload(true)} /> : <Loading />}
  </div>;
  return <SubagentChat key={record.id} record={record} records={records} projectId={projectId} onOpen={item => onOpen(item.id)}
    onBack={onBack} backLabel={backLabel} onStop={() => subagents.stop(record)} stopState={resolvedStopState(record, subagents.stopStates)} />;
}

/** Puts focus back on the row a transcript was opened from. */
export function useReturnFocus() {
  const root = useRef<HTMLElement>(null);
  const back = (subagentId: string) => requestAnimationFrame(() =>
    root.current?.querySelector<HTMLElement>(`[data-subagent="${CSS.escape(subagentId)}"]`)?.focus());
  return { root, back };
}
