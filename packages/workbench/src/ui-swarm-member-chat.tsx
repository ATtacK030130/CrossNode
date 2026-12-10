import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SessionEvent } from '../../client/src/index.ts';
import { client, mutate, newId, read, toApiError, type ApiError } from './lib-api.ts';
import { useEventStream, useResource } from './lib-hooks.ts';
import { getLocale, t as tr, useLocale } from './lib-i18n.ts';
import {
  subscribeSharedSessionStream,
  useHasSharedSessionStream,
} from './lib-live-stream.ts';
import { buildSteps } from './lib-steps.ts';
import {
  boardKindLabel,
  memberStateLabel,
  memberTone,
  swarmMemberPresence,
  type SwarmBoardMessage,
  type SwarmMember,
  type SwarmMemberSummary,
} from './lib-swarm.ts';
import {
  createMemberReplyAccumulator,
  filterMemberBoardReplies,
  filterMemberInterjections,
  foldMemberReplyEvent,
  parseTurnInputPrompt,
  resolveMemberReplyText,
  resolveSelectedMemberSessionId,
  summarizeMemberLiveActivity,
  type MemberTurnInput,
} from './lib-swarm-member-chat.ts';
import { Avatar } from './ui-avatar.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, Dialog, ErrorNote, Loading, useAction } from './ui-kit.tsx';
import { Markdown } from './ui-markdown.tsx';
import { Select } from './ui-select.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { StepGroup, useStepEvents } from './ui-steps.tsx';
import './styles-swarm-member-chat.css';

/**
 * Antigravity-subagent-style inspector & direct interjection drawer for one Swarm member:
 * shows instructions given (brief + parsed per-turn directives), live thinking & tool execution
 * steps, live-streaming assistant reply + formal board posts, owner interjection history, and
 * a sticky composer posting via `swarm.member_message` (always mirrored on the board).
 */

/* `swarm.member_sessions` and `swarm.member_message` are absent from the client's
   `KnownResults`, so `Data<M>` is `never` and their results are annotated locally. */
interface MemberSessionRow {
  session_id: string;
  swarm_id: string;
  member_id: string;
  member_name: string;
  role: string;
  provider: string;
  model: string | null;
  reasoning_effort: string | null;
  conversation_id: string;
  grant_id: string;
  status: string;
  native_session_id: string | null;
  board_seq_at_settle: number | null;
  attached_to_main: boolean;
  created_at: string;
  updated_at: string;
}

interface MemberSessionsResult {
  swarm_id: string;
  member: SwarmMember;
  full_brief: string | null;
  brief_seq: number | null;
  sessions: MemberSessionRow[];
}

interface UrgentReceipt {
  target_name: string;
  delivery: 'mid_turn_steer' | 'queued_next_turn' | 'cancelled_and_requeued' | 'unknown_fenced';
  status: 'accepted' | 'rejected' | 'unknown' | 'cancelled_requeued';
  native_steer?: 'supported' | 'unsupported_by_provider';
  reason?: string;
}

interface MemberMessageResult {
  replayed: boolean;
  post: SwarmBoardMessage;
  urgent_receipts: UrgentReceipt[];
}

interface TranscriptState {
  prompt: MemberTurnInput | null;
  text: string;
  truncated: boolean;
  loaded: boolean;
  error: ApiError | null;
}

const BRIEF_PREVIEW_CHARS = 360;
const TRANSCRIPT_PAGE = 200;
const TRANSCRIPT_MAX_PAGES = 20;

const PROVIDER_LABELS: Record<string, string> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  dsh: 'DeepSeek',
  minimax: 'MiniMax',
};

/**
 * Reads and live-streams one member session's `swarm.turn_input` and assistant reply.
 * Unlike `useStepEvents` (which filters out `message.delta` / `stream.event`), this hook
 * follows the live session event stream directly so replies stream in real time without
 * stalling between tool calls.
 */
function useMemberTranscript(sessionId: string, live: boolean): TranscriptState {
  const accRef = useRef(createMemberReplyAccumulator());
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [state, setState] = useState<TranscriptState>({
    prompt: null,
    text: '',
    truncated: false,
    loaded: false,
    error: null,
  });

  const publish = useCallback((loaded = true) => {
    const acc = accRef.current;
    const text = resolveMemberReplyText(acc);
    setState({
      prompt: acc.prompt,
      text,
      truncated: acc.truncated,
      loaded,
      error: null,
    });
  }, []);

  const catchUp = useCallback(
    async (signal: AbortSignal, maxPages: number) => {
      for (let page = 0; page < maxPages; page++) {
        const batch: SessionEvent[] = await read(
          'sessions.events',
          { session_id: sessionId, after: accRef.current.after, limit: TRANSCRIPT_PAGE },
          signal,
        );
        if (signal.aborted) return;
        for (const event of batch) {
          foldMemberReplyEvent(accRef.current, sessionId, event);
        }
        publish(true);
        if (batch.length < TRANSCRIPT_PAGE) break;
      }
    },
    [sessionId, publish],
  );

  // Initial load for this sessionId (resets accumulator when switching sessions).
  useEffect(() => {
    accRef.current = createMemberReplyAccumulator();
    setHistoryLoaded(false);
    setState({
      prompt: null,
      text: '',
      truncated: false,
      loaded: false,
      error: null,
    });
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      try {
        await catchUp(controller.signal, TRANSCRIPT_MAX_PAGES);
        if (!cancelled) setHistoryLoaded(true);
      } catch (failure) {
        if (!cancelled && !controller.signal.aborted) {
          setState((previous) => ({ ...previous, loaded: true, error: toApiError(failure) }));
          setHistoryLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [sessionId, catchUp]);

  // Final catch-up pass when a live session transitions to settled so no trailing chunk is missed.
  const prevLiveRef = useRef(live);
  useEffect(() => {
    const wasLive = prevLiveRef.current;
    prevLiveRef.current = live;
    if (!wasLive || live || !historyLoaded) return;
    const controller = new AbortController();
    void catchUp(controller.signal, 6).catch(() => {
      /* Preserve already-rendered text on transient refresh errors. */
    });
    return () => controller.abort();
  }, [live, historyLoaded, catchUp]);

  const handleLiveEvent = useCallback(
    (event: SessionEvent) => {
      if (foldMemberReplyEvent(accRef.current, sessionId, event)) {
        publish(true);
      }
    },
    [sessionId, publish],
  );

  const handleStreamReset = useCallback(() => {
    accRef.current = createMemberReplyAccumulator();
    const controller = new AbortController();
    void catchUp(controller.signal, TRANSCRIPT_MAX_PAGES).catch(() => {
      /* Next stream event or reopen recovers. */
    });
  }, [catchUp]);

  const sharedAvailable = useHasSharedSessionStream(live ? sessionId : null);
  const useShared = live && historyLoaded && sharedAvailable;

  useEffect(() => {
    if (!useShared) return;
    return subscribeSharedSessionStream(
      sessionId,
      handleLiveEvent,
      () => {},
      handleStreamReset,
    );
  }, [useShared, sessionId, handleLiveEvent, handleStreamReset]);

  useEventStream<SessionEvent>(
    live && historyLoaded && !useShared ? `smc-transcript:${sessionId}` : null,
    (after, signal, onOpen, options) =>
      client.sessionEvents(
        sessionId,
        Math.max(after, accRef.current.after),
        signal,
        onOpen,
        options,
      ),
    handleLiveEvent,
    undefined,
    handleStreamReset,
  );

  return state;
}

function receiptText(result: MemberMessageResult): string {
  if (result.replayed) {
    return tr('这条消息之前已经发过，没有重复投递。', 'This message was already sent; it was not delivered twice.');
  }
  const receipt = result.urgent_receipts[0];
  if (!receipt) {
    return tr('已写入看板，并排队给下一轮。', 'Posted to the board and queued for the next turn.');
  }
  switch (receipt.delivery) {
    case 'mid_turn_steer':
      return tr('已在本轮运行中即时插话。', 'Delivered mid-turn.');
    case 'cancelled_and_requeued':
      return tr('已打断本轮并重新排队。', 'The turn was interrupted and re-queued.');
    case 'unknown_fenced':
      return tr('投递结果未确认，成员已被单独隔离。', 'Delivery could not be confirmed; the member was isolated.');
    default:
      return tr('已写入看板，并排队给下一轮。', 'Posted to the board and queued for the next turn.');
  }
}

function formatStamp(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString(getLocale(), {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso.slice(11, 19);
  }
}

function MemberSessionBody({
  projectId,
  sessionId,
  provider,
  live,
  boardReplies,
}: {
  projectId: string;
  sessionId: string;
  provider: string;
  live: boolean;
  boardReplies: SwarmBoardMessage[];
}) {
  const locale = useLocale();
  const { events, truncated, error, root, retry } = useStepEvents(sessionId, live, provider);
  const transcript = useMemberTranscript(sessionId, live);
  // Default open so thinking and tool execution are immediately visible like Antigravity's subagent drawer.
  const [stepsOpen, setStepsOpen] = useState(true);
  const [rawPromptOpen, setRawPromptOpen] = useState(false);

  const steps = useMemo(() => {
    void locale;
    return events ? buildSteps(provider, events, !live) : [];
  }, [events, live, provider, locale]);

  const thinkingSteps = useMemo(() => steps.filter((step) => step.kind === 'thinking'), [steps]);
  const actionCount = steps.length - thinkingSteps.length;
  const liveActivity = useMemo(() => summarizeMemberLiveActivity(steps, live), [steps, live]);
  const latestThought = thinkingSteps.length > 0 ? thinkingSteps[thinkingSteps.length - 1] : null;

  const prompt = transcript.prompt;
  const parsedPrompt = useMemo(
    () => (prompt ? parseTurnInputPrompt(prompt.prompt_text) : null),
    [prompt],
  );

  return (
    <div className='smc-session'>
      {prompt && parsedPrompt ? (
        <section className='smc-block' data-kind='prompt'>
          <div className='smc-section-head'>
            <h4>{tr('本轮收到的指令', 'Instructions this turn')}</h4>
            {prompt.board_to_seq > 0 ? (
              <span className='smc-section-meta'>
                {tr(
                  `看板 #${prompt.board_from_seq}–#${prompt.board_to_seq}`,
                  `Board #${prompt.board_from_seq}–#${prompt.board_to_seq}`,
                )}
              </span>
            ) : null}
          </div>

          {parsedPrompt.directives.length > 0 ? (
            <div className='smc-directives'>
              {parsedPrompt.directives.map((item) => (
                <article
                  key={`${item.seq}:${item.sender}:${item.folded ? 'f' : 'v'}`}
                  className='smc-directive'
                  data-owner={item.isOwner ? 'true' : undefined}
                  data-folded={item.folded ? 'true' : undefined}
                >
                  <div className='smc-directive-meta'>
                    <b className='smc-directive-sender'>
                      {item.isOwner ? tr('你（用户）', 'You') : `@${item.sender}`}
                    </b>
                    <span className='smc-chip'>{boardKindLabel(item.kind)}</span>
                    {item.priority === 'urgent' ? (
                      <span className='smc-chip' data-tone='urgent'>
                        {tr('紧急', 'Urgent')}
                      </span>
                    ) : null}
                    {item.seq > 0 ? <small className='smc-seq'>#{item.seq}</small> : null}
                    {item.createdAt ? <small className='smc-time'>{formatStamp(item.createdAt)}</small> : null}
                  </div>
                  {item.folded ? (
                    <p className='smc-directive-folded'>{item.body || tr('（已折叠的历史看板帖）', '(Folded board post)')}</p>
                  ) : item.body ? (
                    <div className='smc-directive-body'>
                      <Markdown text={item.body} />
                    </div>
                  ) : null}
                  {item.truncated ? (
                    <p className='smc-note'>
                      {tr('该条指令较长，此处为截断展示。', 'This instruction was truncated at the turn-input limit.')}
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          ) : parsedPrompt.plainText ? (
            <div className='smc-directive-body'>
              <Markdown text={parsedPrompt.plainText} />
            </div>
          ) : null}

          <button
            type='button'
            className='smc-raw-toggle'
            aria-expanded={rawPromptOpen}
            onClick={() => setRawPromptOpen((value) => !value)}
          >
            <Icon name='chev' size={12} className='smc-chev' data-open={rawPromptOpen ? 'true' : undefined} />
            <span>
              {rawPromptOpen
                ? tr('收起原始完整 Prompt', 'Hide raw assembled prompt')
                : tr('查看原始完整 Prompt（含协议头）', 'Inspect raw assembled prompt')}
            </span>
          </button>
          <SmoothHeight>
            {rawPromptOpen ? (
              <div className='smc-prompt'>
                <pre className='smc-prompt-text'>{prompt.prompt_text}</pre>
                {prompt.truncated ? (
                  <p className='smc-note'>
                    {tr('指令过长，这里只保留了开头部分。', 'The instruction was too long; only its beginning is kept here.')}
                  </p>
                ) : null}
              </div>
            ) : null}
          </SmoothHeight>
        </section>
      ) : null}

      <section className='smc-block' data-kind='steps'>
        <div className='smc-section-head'>
          <h4>{tr('思考与执行过程', 'Thinking & execution')}</h4>
          <span className='smc-section-meta'>
            {thinkingSteps.length > 0
              ? tr(`思考 ${thinkingSteps.length} 段`, `${thinkingSteps.length} thought`)
              : null}
            {thinkingSteps.length > 0 && actionCount > 0 ? ' · ' : null}
            {actionCount > 0
              ? tr(`操作 ${actionCount} 步`, `${actionCount} actions`)
              : null}
            {live ? (
              <span className='smc-live-badge'>
                <i aria-hidden='true' />
                {tr('实时执行中', 'Live')}
              </span>
            ) : null}
          </span>
        </div>

        {liveActivity ? (
          <div className='smc-live-activity' data-kind={liveActivity.kind} role='status'>
            <i className='smc-live-dot' aria-hidden='true' />
            <div className='smc-live-copy'>
              <b>
                {liveActivity.kind === 'thinking'
                  ? tr('正在思考', 'Thinking')
                  : tr('正在执行', 'Running')}
              </b>
              <span>{liveActivity.label || tr('处理中…', 'Working…')}</span>
            </div>
          </div>
        ) : null}

        {live && liveActivity?.kind === 'thinking' && latestThought?.detail ? (
          <div className='smc-live-thought'>
            <pre>{latestThought.detail}</pre>
          </div>
        ) : null}

        {error ? <ErrorNote error={error} onRetry={retry} /> : null}
        {!events && !error ? <Loading label={tr('读取思考与执行过程', 'Loading thinking & steps')} /> : null}
        {events && steps.length ? (
          <StepGroup
            ref={root}
            projectId={projectId}
            steps={steps}
            live={live}
            open={stepsOpen}
            provider={provider}
            onToggle={() => setStepsOpen((value) => !value)}
            foot={
              truncated ? (
                <p className='smc-note'>
                  {tr('步骤较多，这里只列出前一部分。', 'Only the first steps are shown.')}
                </p>
              ) : null
            }
          />
        ) : null}
        {events && !steps.length && !error ? (
          <p className='smc-note'>
            {live
              ? tr('正在等待模型开始思考或调用工具…', 'Waiting for the model to start thinking or calling tools…')
              : tr('这一轮还没有工具调用或思考记录。', 'No tool calls or thinking recorded for this turn yet.')}
          </p>
        ) : null}
      </section>

      <section className='smc-block' data-kind='reply'>
        <div className='smc-section-head'>
          <h4>{tr('返回内容', 'Output')}</h4>
          {live ? (
            <span className='smc-section-meta'>{tr('流式输出中', 'Streaming')}</span>
          ) : null}
        </div>
        {transcript.error ? <ErrorNote error={transcript.error} /> : null}
        {!transcript.loaded && !transcript.error ? <Loading label={tr('读取返回内容', 'Loading output')} /> : null}
        {transcript.loaded && transcript.text ? (
          <div className='smc-reply'>
            <Markdown text={transcript.text} streaming={live} />
          </div>
        ) : null}
        {transcript.loaded && !transcript.text && !transcript.error ? (
          <p className='smc-note'>
            {live
              ? tr('等待模型输出文字回复…', 'Waiting for text output…')
              : boardReplies.length > 0
                ? tr('该成员本轮通过团队看板提交了回报（见下方）。', 'This member reported via the team board below.')
                : tr('这一轮还没有文字回复。', 'No text reply for this turn yet.')}
          </p>
        ) : null}
        {transcript.truncated ? (
          <p className='smc-note'>
            {tr('回复过长，这里只保留了开头部分。', 'The reply was too long; only its beginning is kept here.')}
          </p>
        ) : null}

        {boardReplies.length > 0 ? (
          <div className='smc-board-replies'>
            <div className='smc-subsection-label'>
              {tr(`看板正式汇报（${boardReplies.length} 条）`, `Board reports (${boardReplies.length})`)}
            </div>
            {boardReplies.slice(-3).map((post) => (
              <article key={post.id} className='smc-board-reply'>
                <div className='smc-directive-meta'>
                  <span className='smc-chip'>{boardKindLabel(post.kind)}</span>
                  <small className='smc-seq'>#{post.seq}</small>
                  {post.mentions.length > 0 ? (
                    <small className='smc-mentions'>
                      → {post.mentions.map((name) => `@${name}`).join(' ')}
                    </small>
                  ) : null}
                  <small className='smc-time'>{formatStamp(post.created_at)}</small>
                </div>
                <div className='smc-directive-body'>
                  <Markdown text={post.body} />
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

export interface SwarmMemberChatProps {
  projectId: string;
  swarmId: string;
  swarmStatus: string;
  member: SwarmMember;
  members?: SwarmMember[];
  summary: SwarmMemberSummary | undefined;
  recentMessages?: SwarmBoardMessage[];
  /** The swarm still accepts member actions. */
  swarmOpen: boolean;
  onBack: () => void;
  onChanged: () => void;
  onSelectMember?: (memberName: string) => void;
  onOpenBoard?: (memberName: string) => void;
  onSwitchModel?: (member: SwarmMember) => void;
}

export function SwarmMemberChat({
  projectId,
  swarmId,
  swarmStatus,
  member,
  members = [],
  summary,
  recentMessages = [],
  swarmOpen,
  onBack,
  onChanged,
  onSelectMember,
  onOpenBoard,
  onSwitchModel,
}: SwarmMemberChatProps) {
  const action = useAction();
  const [briefOpen, setBriefOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(member.active_session_id ?? null);
  const [pinnedSession, setPinnedSession] = useState(false);
  const [draft, setDraft] = useState('');
  const [sendMode, setSendMode] = useState<'steer' | 'queue'>('steer');
  const [receipt, setReceipt] = useState<string | null>(null);
  const scope = { project_id: projectId };

  const sessions = useResource<MemberSessionsResult>(
    `swarm-member-sessions:${swarmId}:${member.name}`,
    async (signal) => {
      const result: MemberSessionsResult = await read(
        'swarm.member_sessions',
        { swarm_id: swarmId, member_name: member.name, limit: 20 },
        signal,
      );
      return result;
    },
  );

  // Reload session history automatically whenever this member starts a new turn or transitions state.
  const reloadSessionsRef = useRef(sessions.reload);
  reloadSessionsRef.current = sessions.reload;
  const sessionTriggerRef = useRef(`${member.active_session_id ?? ''}:${member.member_state}`);
  useEffect(() => {
    const nextTrigger = `${member.active_session_id ?? ''}:${member.member_state}`;
    if (nextTrigger !== sessionTriggerRef.current) {
      sessionTriggerRef.current = nextTrigger;
      reloadSessionsRef.current();
    }
  }, [member.active_session_id, member.member_state]);

  const data = sessions.data;
  const rows = data?.sessions ?? [];

  useEffect(() => {
    const list = data?.sessions ?? [];
    setSessionId((current) =>
      resolveSelectedMemberSessionId(list, member.active_session_id, current, pinnedSession),
    );
  }, [data, member.active_session_id, pinnedSession]);

  const running =
    member.member_state === 'working' ||
    member.member_state === 'queued' ||
    member.member_state === 'spawning';
  const blocked =
    member.member_state === 'killed' ||
    member.member_state === 'killing' ||
    member.member_state === 'unknown';
  const activeSessionId = member.active_session_id ?? rows[0]?.session_id ?? null;
  const live = running && sessionId !== null && sessionId === activeSessionId;

  const presence = swarmMemberPresence(member, swarmStatus);
  const tone = memberTone(member);
  const modelLine = [member.model, member.reasoning_effort].filter(Boolean).join(' · ');
  const providerLabel = PROVIDER_LABELS[member.provider] ?? member.provider;
  const brief = data?.full_brief ?? null;
  const briefSeq = data?.brief_seq ?? null;

  const interjections = useMemo(
    () => filterMemberInterjections(recentMessages, member.name, member.delivered_seq),
    [recentMessages, member.name, member.delivered_seq],
  );
  const boardReplies = useMemo(
    () => filterMemberBoardReplies(recentMessages, member.name),
    [recentMessages, member.name],
  );

  const blockedReason =
    member.member_state === 'unknown'
      ? tr(
          '成员状态未知，已被单独隔离；先在概览里确认它已经停下。',
          'This member is quarantined; confirm it stopped in Overview first.',
        )
      : tr('成员已移除，收不到消息。', 'This member was removed and cannot receive messages.');

  const useUrgentSteer = running && sendMode === 'steer';

  const send = async () => {
    const text = draft.trim();
    if (!text || blocked) return;
    const result = await action.run(
      'send',
      async () => {
        const sent: MemberMessageResult = await mutate(
          'swarm.member_message',
          {
            swarm_id: swarmId,
            member_name: member.name,
            text,
            priority: useUrgentSteer ? 'urgent' : 'normal',
            interrupt_if_unsteerable: useUrgentSteer,
            idempotency_key: newId('swmsg'),
          },
          tr(`给 @${member.name} 插话`, `Message @${member.name}`),
          scope,
        );
        return sent;
      },
      tr('已发送', 'Sent'),
    );
    if (!result) return;
    setDraft('');
    setPinnedSession(false);
    setReceipt(receiptText(result));
    sessions.reload();
    onChanged();
  };

  const stopTurn = () => {
    void action
      .run(
        'cancel',
        () =>
          mutate(
            'swarm.member_cancel',
            { swarm_id: swarmId, target_name: member.name, idempotency_key: newId('swcan') },
            tr('停止成员本轮', 'Stop member turn'),
            scope,
          ),
        tr('已停止本轮', 'Turn stopped'),
      )
      .then(() => {
        sessions.reload();
        onChanged();
      });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };

  const workspaceLabel =
    member.workspace_mode === 'worktree'
      ? tr('独立工作树', 'Own worktree')
      : member.workspace_mode === 'target_checkout'
        ? tr('指定工作区', 'Target checkout')
        : tr('共用工作区', 'Shared workspace');

  const subHeader = (
    <div className='smc-subhead'>
      {members.length > 1 && onSelectMember ? (
        <div className='smc-switcher' role='tablist' aria-label={tr('切换查看成员', 'Switch member')}>
          {members.map((item) => {
            const active = item.name === member.name;
            const itemTone = memberTone(item);
            return (
              <button
                key={item.name}
                type='button'
                role='tab'
                className='smc-switch-pill'
                aria-selected={active}
                data-tone={itemTone}
                data-killed={item.member_state === 'killed' ? 'true' : undefined}
                onClick={() => onSelectMember(item.name)}
              >
                <i aria-hidden='true' />
                <span>@{item.name}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className='smc-identity-bar'>
        <div className='smc-id'>
          <Avatar
            seedId={member.agent_profile_id}
            provider={member.provider}
            size={44}
            framing='portrait'
            surface='board'
            animated
            label={member.name}
            state={presence}
            waitingForUser={member.member_state === 'waiting_for_user'}
          />
          <div className='smc-id-text'>
            <span className='smc-name'>
              <b>@{member.name}</b>
              <small>{member.role === 'coordinator' ? tr('主控', 'Coordinator') : tr('成员', 'Worker')}</small>
              <small className='smc-provider'>{providerLabel}</small>
              {modelLine ? (
                <small className='smc-model' title={modelLine}>
                  {modelLine}
                </small>
              ) : null}
            </span>
            <span className='smc-meta-line'>
              <span className='smc-state' data-tone={tone}>
                <i aria-hidden='true' />
                {memberStateLabel(member.member_state)}
              </span>
              <span className='smc-fact'>{workspaceLabel}</span>
              <span className='smc-fact'>
                {member.permission === 'read_only' ? tr('只读', 'Read-only') : tr('可写', 'Can write')}
              </span>
              {member.spawned_by ? (
                <span className='smc-fact'>
                  {tr('由', 'by')} @{member.spawned_by}
                </span>
              ) : null}
            </span>
            {summary?.active_workstream_title ? (
              <span className='smc-task' title={summary.active_workstream_title}>
                {summary.active_workstream_title}
              </span>
            ) : null}
          </div>
        </div>

        <div className='smc-head-actions'>
          {swarmOpen && !blocked && running ? (
            <Button
              small
              variant='quiet'
              icon='stop'
              busy={action.busy === 'cancel'}
              disabled={!!action.busy}
              onClick={stopTurn}
            >
              {tr('停止本轮', 'Stop')}
            </Button>
          ) : null}
          {swarmOpen && member.member_state !== 'killed' && onSwitchModel ? (
            <Button small variant='quiet' disabled={!!action.busy} onClick={() => onSwitchModel(member)}>
              {tr('切换模型', 'Model')}
            </Button>
          ) : null}
          {onOpenBoard ? (
            <Button small variant='quiet' onClick={() => onOpenBoard(member.name)}>
              {tr('看板', 'Board')}
            </Button>
          ) : null}
        </div>
      </div>

      {rows.length > 1 ? (
        <div className='smc-sessions'>
          <span className='smc-sessions-label'>{tr('执行轮次', 'Turn')}</span>
          <Select
            value={sessionId ?? ''}
            onChange={(event) => {
              const next = event.target.value;
              setSessionId(next);
              setPinnedSession(next !== (member.active_session_id ?? rows[0]?.session_id ?? ''));
            }}
            aria-label={tr('选择执行轮次', 'Choose a turn')}
          >
            {rows.map((row, index) => (
              <option key={row.session_id} value={row.session_id}>
                {`${index === 0 ? tr('最新', 'Latest') : '#' + (rows.length - index)} · ${row.status} · ${row.created_at.slice(0, 19).replace('T', ' ')}`}
              </option>
            ))}
          </Select>
          {pinnedSession && activeSessionId && sessionId !== activeSessionId ? (
            <Button
              small
              variant='quiet'
              onClick={() => {
                setPinnedSession(false);
                setSessionId(activeSessionId);
              }}
            >
              {tr('回到最新', 'Jump to latest')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const footer = (
    <div className='smc-composer'>
      <ErrorNote error={action.error} />
      {receipt ? (
        <p className='smc-receipt' role='status'>
          {receipt}
        </p>
      ) : null}
      {running && !blocked ? (
        <div className='smc-mode-bar' role='group' aria-label={tr('插话方式', 'Delivery mode')}>
          <button
            type='button'
            className='smc-mode-pill'
            aria-pressed={sendMode === 'steer'}
            onClick={() => setSendMode('steer')}
          >
            {tr('即时插话', 'Steer now')}
          </button>
          <button
            type='button'
            className='smc-mode-pill'
            aria-pressed={sendMode === 'queue'}
            onClick={() => setSendMode('queue')}
          >
            {tr('排队等本轮结束', 'Queue next turn')}
          </button>
          <span className='smc-mode-desc'>
            {sendMode === 'steer'
              ? tr('优先当轮注入，不支持原生插话时打断重排', 'Injects mid-turn, or interrupts & re-queues if unsupported')
              : tr('不打断当前执行，完成后自动喂给下一轮', 'Waits for this turn to finish, then delivers next')}
          </span>
        </div>
      ) : null}
      <textarea
        className='smc-input'
        value={draft}
        rows={3}
        disabled={blocked}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={tr(`给 @${member.name} 插话`, `Message @${member.name}`)}
        placeholder={
          blocked
            ? blockedReason
            : useUrgentSteer
              ? tr(`运行中：直接给 @${member.name} 即时插话（Enter 发送，Shift+Enter 换行）`, `Running: steer @${member.name} now (Enter to send)`)
              : running
                ? tr(`排队给 @${member.name} 的下一轮（不打断当前工作）`, `Queue for @${member.name}'s next turn…`)
                : tr(`给 @${member.name} 下达指令或插话（Enter 发送，Shift+Enter 换行）`, `Send an instruction to @${member.name} (Enter to send)`)
        }
      />
      <div className='smc-composer-foot'>
        <span className='smc-hint'>
          {blocked
            ? blockedReason
            : useUrgentSteer
              ? tr('即时插话 · 同时写入团队看板', 'Mid-turn · also posted to the board')
              : tr('排队投递 · 同时写入团队看板', 'Queued · also posted to the board')}
        </span>
        <Button
          small
          variant='primary'
          icon='send'
          busy={action.busy === 'send'}
          disabled={!!action.busy || blocked || !draft.trim()}
          onClick={() => void send()}
        >
          {useUrgentSteer ? tr('即时插话', 'Send now') : running ? tr('排队发送', 'Queue') : tr('发送', 'Send')}
        </Button>
      </div>
    </div>
  );

  return (
    <Dialog
      open
      layout='drawer'
      className='smc-drawer'
      onClose={onBack}
      title={tr(`@${member.name} · 运行与对话`, `@${member.name} · Inspect & chat`)}
      subHeader={subHeader}
      footer={footer}
    >
      <div className='smc-body' aria-label={tr(`@${member.name} 的运行过程与对话`, `@${member.name} execution and conversation`)}>
        {sessions.error ? <ErrorNote error={sessions.error} onRetry={sessions.reload} /> : null}
        {sessions.loading && !data ? <Loading label={tr('读取成员会话', 'Loading member sessions')} /> : null}

        {brief ? (
          <section className='smc-block' data-kind='brief'>
            <button
              type='button'
              className='smc-block-head'
              aria-expanded={briefOpen}
              onClick={() => setBriefOpen((value) => !value)}
            >
              <Icon name='chev' size={13} className='smc-chev' data-open={briefOpen ? 'true' : undefined} />
              <b>{tr('初始任务简报', 'Initial brief')}</b>
              {briefSeq != null ? <small>#{briefSeq}</small> : null}
            </button>
            <SmoothHeight>
              {briefOpen ? (
                <div className='smc-brief'>
                  <Markdown text={brief} />
                </div>
              ) : (
                <p className='smc-prompt-preview'>
                  {brief.length > BRIEF_PREVIEW_CHARS ? brief.slice(0, BRIEF_PREVIEW_CHARS) + '…' : brief}
                </p>
              )}
            </SmoothHeight>
          </section>
        ) : null}

        {sessionId ? (
          <MemberSessionBody
            key={sessionId}
            projectId={projectId}
            sessionId={sessionId}
            provider={member.provider}
            live={live}
            boardReplies={boardReplies}
          />
        ) : !sessions.loading && !sessions.error ? (
          <p className='smc-empty'>{tr('这个成员还没有执行记录。', 'This member has no turn yet.')}</p>
        ) : null}

        {interjections.length > 0 ? (
          <section className='smc-block' data-kind='interjections'>
            <div className='smc-section-head'>
              <h4>{tr('你的插话与指令记录', 'Your interjections')}</h4>
              <span className='smc-section-meta'>
                {tr(`共 ${interjections.length} 条`, `${interjections.length}`)}
              </span>
            </div>
            <div className='smc-interjections'>
              {interjections.map(({ message, delivered }) => (
                <article key={message.id} className='smc-interjection' data-delivered={delivered ? 'true' : 'false'}>
                  <div className='smc-directive-meta'>
                    <b className='smc-directive-sender'>{tr('你', 'You')}</b>
                    <span className='smc-chip' data-tone={delivered ? 'ok' : 'pending'}>
                      {delivered ? tr('已送达', 'Delivered') : tr('排队待读取', 'Queued')}
                    </span>
                    {message.priority === 'urgent' ? (
                      <span className='smc-chip' data-tone='urgent'>
                        {tr('即时', 'Urgent')}
                      </span>
                    ) : null}
                    <small className='smc-seq'>#{message.seq}</small>
                    <small className='smc-time'>{formatStamp(message.created_at)}</small>
                  </div>
                  <div className='smc-directive-body'>
                    <Markdown text={message.body} />
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </Dialog>
  );
}
