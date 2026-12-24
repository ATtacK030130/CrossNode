import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { subagentTerminal } from '../../contracts/src/native-subagents-terminal.ts';
import type { NativeSubagentRecord } from '../../contracts/src/native-subagents.ts';
import { read, toApiError, type ApiError } from './lib-api.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { runningStep } from './lib-live-row.ts';
import { useLiveResource } from './lib-live-resource.ts';
import {
  createWorkKeys, mergeSubagentEvents, subagentAncestors, subagentElapsed, subagentModel, subagentPollIntervalMs,
  subagentStepEvents, subagentTranscript,
} from './lib-native-subagents.ts';
import { buildSteps } from './lib-steps.ts';
import { useSubagentItemTick } from './lib-store.ts';
import { timelineSegments, type TimelineSegment } from './lib-turn-timeline.ts';
import { AssistantMessagePart } from './ui-assistant-output.tsx';
import { useContextMenuState, type ContextMenuSpec } from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, Loading } from './ui-kit.tsx';
import { Markdown } from './ui-markdown.tsx';
import { copyItem, infoItem } from './ui-menu-items.tsx';
import {
  NativeSubagentEmbeddedSection, nativeSubagentStatus, observationNote, resolvedStopState, useProjectStreamSafe,
  type OverviewSubagentsState, type SubagentStopState,
} from './ui-native-subagents.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { SubagentLinkContext, useSubagentLinks } from './ui-subagent-link.tsx';
import { OpenRowsContext } from './ui-steps.tsx';
import { useLiveInsertions } from './lib-transcript-motion.ts';
import { messageMenu, useTranscriptMenu } from './ui-transcript-menu.tsx';
import { TurnWork } from './ui-turn-work.tsx';
import './styles-subagent-chat.css';

type EventRow = { sequence: number; kind: string; payload: unknown; created_at: string };

/** Within this distance of the top, the page before the loaded events is fetched. */
const OLDER_EDGE = 200;
/** Within this distance of the end, new output keeps the transcript at the end. */
const FOLLOW_EDGE = 48;

/** One subagent's record and events: the latest page kept fresh, earlier pages on demand. */
function useSubagentDetail(record: NativeSubagentRecord, projectId: string) {
  const projectStream = useProjectStreamSafe();
  const itemTick = useSubagentItemTick(record.id);
  const detail = useLiveResource('subagent-detail:' + projectId + ':' + record.id,
    signal => read('subagents.get', { project_id: projectId, subagent_id: record.id }, signal));
  const [events, setEvents] = useState<EventRow[]>([]);
  const [olderNext, setOlderNext] = useState<number | null | undefined>(undefined);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderError, setOlderError] = useState<ApiError>();
  const gapFetching = useRef(false);

  const finishedRecord = subagentTerminal(record.status);
  const pollMs = subagentPollIntervalMs({
    hidden: finishedRecord && !detail.error,
    hasActive: !finishedRecord,
    streamLive: projectStream === 'live',
    hasError: Boolean(detail.error),
  });
  useVisiblePoll(() => { if (pollMs !== null) detail.reload(false); }, pollMs ?? 60_000);
  useOnChange(() => detail.reload(false), [record.updated_at, itemTick]);

  // Monotonically retain every loaded event interval so refreshing the latest page never drops boundary rows (e.g. #201).
  useEffect(() => {
    const incoming = detail.data?.events;
    if (!incoming) return;
    let missingRange: { after: number; before: number } | null = null;
    setEvents(previous => {
      const merged = mergeSubagentEvents(previous, incoming);
      if (merged.gapAfter !== null && merged.gapBefore !== null) {
        missingRange = { after: merged.gapAfter, before: merged.gapBefore };
      }
      return merged.events;
    });
    setOlderNext(previous => {
      if (previous === null) return null;
      if (previous === undefined) return detail.data?.next_before ?? null;
      const latestBefore = detail.data?.next_before;
      return latestBefore != null ? Math.min(previous, latestBefore) : previous;
    });
    if (missingRange && !gapFetching.current) {
      const range: { after: number; before: number } = missingRange;
      gapFetching.current = true;
      void read('subagents.get', {
        project_id: projectId,
        subagent_id: record.id,
        after: range.after,
        limit: Math.min(1000, Math.max(200, range.before - range.after)),
      })
        .then(page => setEvents(previous => mergeSubagentEvents(previous, page.events).events))
        .catch(() => { /* Keep already-loaded events; next refresh or manual retry can bridge. */ })
        .finally(() => { gapFetching.current = false; });
    }
  }, [detail.data?.events, detail.data?.next_before, projectId, record.id]);

  const nextBefore = olderNext === undefined ? detail.data?.next_before : olderNext;
  const loadOlder = async () => {
    if (olderBusy || nextBefore == null) return;
    setOlderBusy(true); setOlderError(undefined);
    try {
      const page = await read('subagents.get', { project_id: projectId, subagent_id: record.id, before: nextBefore });
      setEvents(previous => mergeSubagentEvents(page.events, previous).events);
      setOlderNext(page.next_before);
    } catch (error) { setOlderError(toApiError(error)); }
    finally { setOlderBusy(false); }
  };
  const current: NativeSubagentRecord = {
    ...record,
    ...(detail.data && detail.data.updated_at >= record.updated_at ? detail.data : {}),
    task: detail.data?.task ?? record.task,
    output: detail.data?.output ?? record.output,
  };
  return { current, events, loaded: !!detail.data, error: detail.error, reload: detail.reload,
    hasOlder: nextBefore != null, olderBusy, olderError, loadOlder };
}

/** What the subagent was asked to do, shown as the message that opened its conversation. */
function TaskBubble({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 60)), 0) > 12;
  return <article className="msg-user subagent-chat-task" aria-label={tr('任务要求', 'Task')}>
    <div className="msg-user-row">
      <SmoothHeight enabled={long}>
        <div className={'msg-user-bubble' + (long && !expanded ? ' is-clipped' : '')}><Markdown text={text} /></div>
      </SmoothHeight>
    </div>
    {long ? <button type="button" className="msg-expand msg-user-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? tr('收起', 'Collapse') : tr('展开', 'Show more')}
    </button> : null}
  </article>;
}

/** How a subagent that did not simply complete came to an end. */
function endNote(record: NativeSubagentRecord, hasText: boolean): string | null {
  if (!subagentTerminal(record.status)) return null;
  if (record.status === 'completed') return hasText ? null : tr('原生运行时未返回文本结果。', 'The native runtime did not return a text result.');
  return observationNote(record) ?? nativeSubagentStatus(record.status);
}

const EMPTY_WORK: TimelineSegment = { kind: 'steps', id: 'live', steps: [] };

/** A subagent read as a conversation: its task, then its text and folded operations in order. */
export function SubagentChat({ record, records, projectId, onOpen, onBack, backLabel = tr('返回子任务列表', 'Back to subtasks'), onStop, stopState }: {
  record: NativeSubagentRecord;
  records: NativeSubagentRecord[];
  projectId: string;
  onOpen: (record: NativeSubagentRecord) => void;
  /** Absent where a dialog already carries the title and the way out. */
  onBack?: () => void;
  backLabel?: string;
  onStop?: () => void;
  stopState?: SubagentStopState;
}) {
  const locale = useLocale();
  const { current, events, loaded, error, reload, hasOlder, olderBusy, olderError, loadOlder } = useSubagentDetail(record, projectId);
  const finished = subagentTerminal(current.status);
  const stepEvents = useMemo(() => subagentStepEvents(events), [events]);
  const steps = useMemo(() => {
    void locale;
    return buildSteps(record.provider, stepEvents, finished);
  }, [record.provider, stepEvents, finished, locale]);
  const output = useMemo(() => subagentTranscript(stepEvents, { output: current.output, finished }), [stepEvents, current.output, finished]);
  const segments = useMemo(() => {
    const list = timelineSegments([{ kind: 'reply', text: '', output }], steps);
    return !finished && list.at(-1)?.kind !== 'steps' ? [...list, EMPTY_WORK] : list;
  }, [output, steps, finished]);
  const [workKeys] = useState(createWorkKeys);
  const keys = useMemo(() => workKeys(segments), [workKeys, segments]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const links = useSubagentLinks(records, onOpen);
  // The live row is one element for the whole run, as in the main conversation.
  const liveKey = useRef<string | null>(null);
  if (!finished) liveKey.current = keys[segments.length - 1] ?? null;
  const openRows = useRef(new Set<string>());
  const timeline = useRef<HTMLDivElement>(null);
  useLiveInsertions(timeline, !finished, loaded);

  const log = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const older = useRef(() => {});
  older.current = () => {
    if (hasOlder && !olderBusy && !olderError && log.current && log.current.scrollTop < OLDER_EDGE) void loadOlder();
  };
  useEffect(() => older.current(), [events, hasOlder]);
  const onScroll = () => {
    const element = log.current;
    if (!element) return;
    // Only the reader scrolling up leaves the end; growth and scroll anchoring move the offset down.
    if (element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_EDGE) follow.current = true;
    else if (element.scrollTop < lastTop.current) follow.current = false;
    lastTop.current = element.scrollTop;
    older.current();
  };
  useEffect(() => {
    const element = log.current;
    if (!element || !column.current) return;
    const observer = new ResizeObserver(() => { if (follow.current) element.scrollTop = element.scrollHeight; });
    observer.observe(element);
    observer.observe(column.current);
    return () => observer.disconnect();
  }, []);

  const title = current.title || (current.kind === 'workflow' ? tr('工作流', 'Workflow') : tr('子任务', 'Subagent'));
  const status = nativeSubagentStatus(current.status);
  const finalText = output.messages.at(-1)?.text ?? '';
  const infoMenu = useContextMenuState();
  const infoSpec = (): ContextMenuSpec => {
    const owners = [record.owner_name, ...subagentAncestors(record, records).map(item => item.title)].filter(Boolean).join(' → ');
    const model = current.model || subagentModel(stepEvents);
    return {
      label: tr('子任务', 'Subagent'),
      header: { title: current.kind === 'workflow' ? tr('工作流', 'Workflow') : tr('子任务', 'Subagent'), meta: status, preview: title },
      groups: [
        [
          ...(current.task ? [copyItem(current.task, { id: 'copy-task', label: tr('复制任务要求', 'Copy task') })] : []),
          ...(finalText ? [copyItem(finalText, { id: 'copy-output', label: tr('复制最后回复', 'Copy last reply') })] : []),
        ],
        [
          ...(model ? [infoItem('model', tr('模型', 'Model'), model)] : []),
          infoItem('elapsed', tr('耗时', 'Elapsed'), subagentElapsed(current, Date.now())),
          ...((current.attempt_seq ?? 1) > 1 ? [infoItem('attempt', tr('轮次', 'Attempt'), String(current.attempt_seq))] : []),
          ...(current.workflow_name ? [infoItem('workflow', tr('工作流', 'Workflow'), current.workflow_name)] : []),
          ...(owners ? [infoItem('owner', tr('所属 Agent', 'Parent Agent'), owners)] : []),
          infoItem('node', tr('执行节点', 'Execution node'), record.execution_node),
        ],
      ],
    };
  };
  const menu = useTranscriptMenu({
    message: target => {
      const task = current.task ? target.closest<HTMLElement>('.subagent-chat-task') : null;
      if (task) return { element: task, spec: messageMenu({ title: tr('任务要求', 'Task'), text: current.task }) };
      const element = target.closest<HTMLElement>('.timeline-message');
      const id = element?.querySelector<HTMLElement>('[data-message-id]')?.dataset.messageId;
      const message = output.messages.find(item => item.id === id);
      return element && message ? { element, spec: messageMenu({ title: tr('回复', 'Reply'), text: message.text }) } : null;
    },
  });

  const stopping = stopState?.state === 'sending' || stopState?.state === 'accepted';
  const stopLabel = stopping ? tr('停止中…', 'Stopping…')
    : current.kind === 'workflow' ? tr('停止此工作流', 'Stop workflow') : tr('停止此任务', 'Stop task');
  const note = finished ? null : stopState ? stopState.message ?? tr('正在发送停止请求…', 'Sending stop request…') : observationNote(current);
  const ending = loaded ? endNote(current, output.messages.length > 0) : null;
  const live = finished ? null : {
    provider: record.provider, seed: record.id, startedAt: current.started_at,
    activity: current.status === 'running' ? null : { phase: current.status },
  };
  const running = live ? runningStep(steps) : undefined;

  return <SubagentLinkContext.Provider value={links}>
    <section className="subagent-chat" data-status={current.status} aria-label={title}>
      <div className="subagent-chat-head" onContextMenu={(event: ReactMouseEvent<HTMLElement>) => { infoMenu.show(event, infoSpec()); }}>
        {onBack ? <Button small variant="quiet" iconOnly icon="back" title={backLabel} onClick={onBack}>
          {backLabel}
        </Button> : null}
        <span className="subagent-chat-title" title={onBack ? title : undefined}>{onBack ? title : status}</span>
        {onStop && current.can_stop && !finished ? <Button small variant="quiet" iconOnly icon="stop" title={stopLabel}
          disabled={!!stopState && stopState.state !== 'rejected'} onClick={onStop}>{stopLabel}</Button> : null}
        <Button small variant="quiet" iconOnly icon="more" title={tr('子任务信息', 'Subtask info')} aria-haspopup="menu" aria-expanded={infoMenu.isOpen}
          onClick={event => infoMenu.openFrom(event.currentTarget, infoSpec(), 'end')}>{tr('子任务信息', 'Subtask info')}</Button>
        {infoMenu.element}
      </div>
      {note ? <p className="subagent-chat-note" role="status">{note}
        {stopState?.state === 'unknown' ? <button type="button" onClick={() => reload(true)}>{tr('核对最新状态', 'Check latest state')}</button> : null}
      </p> : null}
      <div ref={log} className="subagent-chat-log" role="log" tabIndex={0} aria-label={title} onScroll={onScroll} onContextMenu={menu.onContextMenu}
        // Opening a row is reading it: hold still instead of following the end.
        onClickCapture={event => { if (event.target instanceof Element && event.target.closest('[aria-expanded]')) follow.current = false; }}>
        {menu.element}
        <div ref={column} className="subagent-chat-column">
          {current.task ? <TaskBubble text={current.task} /> : null}
          {hasOlder && olderBusy ? <p className="subagent-chat-older" role="status">{tr('正在加载更早记录…', 'Loading earlier events…')}</p> : null}
          <ErrorNote error={olderError} onRetry={() => void loadOlder()} />
          {!loaded && !error ? <Loading /> : <OpenRowsContext.Provider value={openRows.current}><div ref={timeline} className="turn-timeline" data-live={live ? '1' : undefined} data-provider={record.provider}>
            {segments.map((segment, index) => {
              if (segment.kind === 'steps') {
                const key = keys[index]!;
                return <TurnWork key={key === liveKey.current ? 'live' : key} blockId={key} provider={record.provider} projectId={projectId} steps={segment.steps} current={running}
                  live={index === segments.length - 1 ? live : null} open={expanded[key] ?? false}
                  onToggle={() => {
                    if (expanded[key]) openRows.current.clear();
                    setExpanded(previous => ({ ...previous, [key]: !previous[key] }));
                  }} />;
              }
              if (segment.kind !== 'message') return null;
              return <div key={segment.id} className="timeline-message" data-progress={segment.progress ? '1' : undefined}
                data-final={segment.progress ? undefined : '1'}>
                <AssistantMessagePart message={segment.message} streaming={!finished} provider={record.provider}
                  imageScopeKey={`${record.id}:${segment.message.id}`} />
              </div>;
            })}
          </div></OpenRowsContext.Provider>}
          {ending ? <p className="subagent-chat-ending" data-status={current.status}>{ending}</p> : null}
          <ErrorNote error={error} onRetry={() => reload(true)} />
        </div>
      </div>
    </section>
  </SubagentLinkContext.Provider>;
}

/** The dock's subtasks tool: the list, or the subagent picked from it. */
export function SubagentPane({ host, projectId, selectedId, onSelect }: {
  host: OverviewSubagentsState;
  projectId: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const record = selectedId ? host.records.find(item => item.id === selectedId) : undefined;
  const open = useCallback((item: NativeSubagentRecord) => onSelect(item.id), [onSelect]);
  if (!record) return <div className="subagent-pane-list overview-pane-body"><NativeSubagentEmbeddedSection state={host} /></div>;
  return <SubagentChat key={record.id} record={record} records={host.records} projectId={projectId} onOpen={open}
    onBack={() => onSelect(null)} onStop={host.onStop ? () => host.onStop?.(record) : undefined}
    stopState={resolvedStopState(record, host.stopStates)} />;
}
