import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SessionEvent } from '../../client/src/index.ts';
import { mutate, newId, read, toApiError, type ApiError } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { extractLiveTextDelta } from './lib-live-stream.ts';
import { buildSteps } from './lib-steps.ts';
import {
  memberStateLabel,
  memberTone,
  swarmMemberPresence,
  type SwarmBoardMessage,
  type SwarmMember,
  type SwarmMemberSummary,
} from './lib-swarm.ts';
import { Avatar } from './ui-avatar.tsx';
import { Icon } from './ui-icons.tsx';
import { Button, ErrorNote, Loading, useAction } from './ui-kit.tsx';
import { Markdown } from './ui-markdown.tsx';
import { Select } from './ui-select.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import { StepGroup, useStepEvents } from './ui-steps.tsx';
import {
  SwarmMemberTelemetryButton,
  type SwarmMemberTelemetryControl,
} from './ui-swarm-member-telemetry.tsx';
import { statusAnchorFrom, useSwarmMemberMenu } from './ui-swarm-member-menu.tsx';
import './styles-swarm-member-chat.css';

/**
 * Member conversation pushed into the Swarm panel: the member's own turn (the fully
 * assembled instruction, its execution steps and its reply) plus a side-channel composer
 * that posts through `swarm.member_message`, which always mirrors the message on the board.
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

interface TurnInput {
  board_from_seq: number;
  board_to_seq: number;
  prompt_text: string;
  truncated: boolean;
}

interface TranscriptState {
  prompt: TurnInput | null;
  text: string;
  truncated: boolean;
  loaded: boolean;
  error: ApiError | null;
}

const PROMPT_PREVIEW_CHARS = 420;
const BRIEF_PREVIEW_CHARS = 420;
const TRANSCRIPT_PAGE = 200;
const TRANSCRIPT_MAX_PAGES = 20;
const TRANSCRIPT_MAX_CHARS = 200_000;

function parseTurnInput(payload: unknown): TurnInput | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as Record<string, unknown>;
  const text = typeof raw.prompt_text === 'string' ? raw.prompt_text : '';
  if (!text) return null;
  return {
    board_from_seq: typeof raw.board_from_seq === 'number' ? raw.board_from_seq : 0,
    board_to_seq: typeof raw.board_to_seq === 'number' ? raw.board_to_seq : 0,
    prompt_text: text,
    truncated: raw.truncated === true,
  };
}

/**
 * The turn's assembled instruction and the assistant text of one member session.
 * `useStepEvents` drops text deltas as noise, so this reads the same stream without
 * `exclude_kinds` and folds it incrementally from a committed cursor.
 */
function useMemberTranscript(sessionId: string, cursor: number): TranscriptState {
  const acc = useRef({ prompt: null as TurnInput | null, text: '', truncated: false, after: 0 });
  const [state, setState] = useState<TranscriptState>({
    prompt: null,
    text: '',
    truncated: false,
    loaded: false,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        for (let page = 0; page < TRANSCRIPT_MAX_PAGES; page++) {
          const batch: SessionEvent[] = await read(
            'sessions.events',
            { session_id: sessionId, after: acc.current.after, limit: TRANSCRIPT_PAGE },
            controller.signal,
          );
          if (cancelled) return;
          for (const event of batch) {
            if (event.kind === 'swarm.turn_input') {
              const parsed = parseTurnInput(event.payload);
              if (parsed && !acc.current.prompt) acc.current.prompt = parsed;
            } else {
              const delta = extractLiveTextDelta(sessionId, event);
              if (delta.kind === 'delta') {
                if (acc.current.text.length >= TRANSCRIPT_MAX_CHARS) acc.current.truncated = true;
                else acc.current.text += delta.text;
              }
            }
            // Committed per event, so an aborted read resumes exactly where it stopped.
            acc.current.after = event.sequence;
          }
          if (cancelled) return;
          setState({
            prompt: acc.current.prompt,
            text: acc.current.text,
            truncated: acc.current.truncated,
            loaded: true,
            error: null,
          });
          if (batch.length < TRANSCRIPT_PAGE) break;
        }
      } catch (failure) {
        if (!cancelled) setState((previous) => ({ ...previous, error: toApiError(failure) }));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [sessionId, cursor]);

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

function MemberSessionBody({
  projectId,
  sessionId,
  provider,
  live,
}: {
  projectId: string;
  sessionId: string;
  provider: string;
  live: boolean;
}) {
  const locale = useLocale();
  const { events, truncated, error, root, lastSequence, retry } = useStepEvents(sessionId, live, provider);
  const transcript = useMemberTranscript(sessionId, lastSequence);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);

  const steps = useMemo(() => {
    void locale;
    return events ? buildSteps(provider, events, !live) : [];
  }, [events, live, provider, locale]);

  const prompt = transcript.prompt;
  const promptLong = !!prompt && prompt.prompt_text.length > PROMPT_PREVIEW_CHARS;

  return (
    <div className='smc-session'>
      {prompt ? (
        <section className='smc-block' data-kind='prompt'>
          <button
            type='button'
            className='smc-block-head'
            aria-expanded={promptOpen}
            onClick={() => setPromptOpen((value) => !value)}
          >
            <Icon name='chev' size={13} className='smc-chev' data-open={promptOpen ? 'true' : undefined} />
            <b>{tr('本轮收到的完整指令', 'Full instruction this turn')}</b>
            <small>
              {tr(`看板 #${prompt.board_from_seq}–#${prompt.board_to_seq}`, `Board #${prompt.board_from_seq}–#${prompt.board_to_seq}`)}
            </small>
          </button>
          <SmoothHeight>
            {promptOpen ? (
              <div className='smc-prompt'>
                <pre className='smc-prompt-text'>{prompt.prompt_text}</pre>
                {prompt.truncated ? (
                  <p className='smc-note'>
                    {tr('指令过长，这里只保留了开头部分。', 'The instruction was too long; only its beginning is kept here.')}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className='smc-prompt-preview'>
                {promptLong ? prompt.prompt_text.slice(0, PROMPT_PREVIEW_CHARS) + '…' : prompt.prompt_text}
              </p>
            )}
          </SmoothHeight>
        </section>
      ) : null}

      <section className='smc-block' data-kind='steps'>
        <h4>{tr('执行步骤', 'Execution steps')}</h4>
        {error ? <ErrorNote error={error} onRetry={retry} /> : null}
        {!events && !error ? <Loading label={tr('读取执行步骤', 'Loading execution steps')} /> : null}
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
            {tr('这一轮还没有工具调用或思考记录。', 'No tool calls or thinking recorded for this turn yet.')}
          </p>
        ) : null}
      </section>

      <section className='smc-block' data-kind='reply'>
        <h4>{tr('助手回复', 'Reply')}</h4>
        {transcript.error ? <ErrorNote error={transcript.error} /> : null}
        {!transcript.loaded && !transcript.error ? <Loading label={tr('读取回复', 'Loading reply')} /> : null}
        {transcript.loaded && transcript.text ? (
          <div className='smc-reply'>
            <Markdown text={transcript.text} />
          </div>
        ) : null}
        {transcript.loaded && !transcript.text && !transcript.error ? (
          <p className='smc-note'>
            {tr('这一轮还没有文字回复。', 'No text reply for this turn yet.')}
          </p>
        ) : null}
        {transcript.truncated ? (
          <p className='smc-note'>
            {tr('回复过长，这里只保留了开头部分。', 'The reply was too long; only its beginning is kept here.')}
          </p>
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
  summary: SwarmMemberSummary | undefined;
  /** The swarm still accepts member actions. */
  swarmOpen: boolean;
  telemetry: SwarmMemberTelemetryControl;
  onBack: () => void;
  onChanged: () => void;
}

export function SwarmMemberChat({
  projectId,
  swarmId,
  swarmStatus,
  member,
  summary,
  swarmOpen,
  telemetry,
  onBack,
  onChanged,
}: SwarmMemberChatProps) {
  const action = useAction();
  const [briefOpen, setBriefOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const scope = { project_id: projectId };
  const memberMenu = useSwarmMemberMenu((target) => ({
    member: target,
    open: swarmOpen,
    task: summary?.active_workstream_title ?? null,
    onOpenStatus: (origin) => telemetry.open(target.name, statusAnchorFrom(origin), origin),
    onInterrupt: () =>
      void action
        .run(
          'cancel',
          () =>
            mutate(
              'swarm.member_cancel',
              { swarm_id: swarmId, target_name: target.name, idempotency_key: newId('swcan') },
              tr('停止成员本轮', 'Stop member turn'),
              scope,
            ),
          tr('已停止本轮', 'Turn stopped'),
        )
        .then(onChanged),
  }));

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

  const data = sessions.data;
  const rows = data?.sessions ?? [];

  useEffect(() => {
    const list = data?.sessions ?? [];
    if (!list.length) {
      setSessionId(null);
      return;
    }
    const active = member.active_session_id;
    setSessionId((current) => {
      if (current && list.some((row) => row.session_id === current)) return current;
      if (active && list.some((row) => row.session_id === active)) return active;
      return list[0].session_id;
    });
  }, [data, member.active_session_id]);

  const running =
    member.member_state === 'working' || member.member_state === 'queued' || member.member_state === 'spawning';
  const blocked =
    member.member_state === 'killed' || member.member_state === 'killing' || member.member_state === 'unknown';
  const activeSessionId = member.active_session_id ?? rows[0]?.session_id ?? null;
  const live = running && sessionId !== null && sessionId === activeSessionId;

  const presence = swarmMemberPresence(member, swarmStatus);
  const tone = memberTone(member);
  const modelLine = [member.model, member.reasoning_effort].filter(Boolean).join(' · ');
  const brief = data?.full_brief ?? null;
  const briefSeq = data?.brief_seq ?? null;
  const blockedReason =
    member.member_state === 'unknown'
      ? tr(
          '成员状态未知，已被单独隔离；先在概览里确认它已经停下。',
          'This member is quarantined; confirm it stopped in Overview first.',
        )
      : tr('成员已移除，收不到消息。', 'This member was removed and cannot receive messages.');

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
            priority: running ? 'urgent' : 'normal',
            interrupt_if_unsteerable: running,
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
    setReceipt(receiptText(result));
    onChanged();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };

  return (
    <section className='smc' aria-label={tr(`@${member.name} 的对话`, `@${member.name} conversation`)}>
      <header className='smc-head'>
        <button type='button' className='smc-back' onClick={onBack}>
          <Icon name='chev' size={14} className='smc-back-chev' />
          <span>{tr('返回', 'Back')}</span>
        </button>
        <div
          className='smc-id'
          onContextMenu={(event) => memberMenu.openFor(member, event)}
          onKeyDown={(event) => memberMenu.openForKeyboard(member, event)}
        >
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
              {modelLine ? (
                <small className='smc-model' title={modelLine}>
                  {modelLine}
                </small>
              ) : null}
            </span>
            <span className='smc-state' data-tone={tone}>
              <i aria-hidden='true' />
              {memberStateLabel(member.member_state)}
            </span>
            {summary?.active_workstream_title ? (
              <span className='smc-task'>{summary.active_workstream_title}</span>
            ) : null}
          </div>
        </div>
        <SwarmMemberTelemetryButton
          label={tr(`查看 @${member.name} 的实时状态`, `Live status of @${member.name}`)}
          open={telemetry.openMemberName === member.name}
          onToggle={(anchor, origin) => telemetry.toggle(member.name, anchor, origin)}
        />
      </header>

      <div className='smc-body'>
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
              <b>{tr('完整任务简报', 'Full brief')}</b>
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

        {rows.length > 1 ? (
          <div className='smc-sessions'>
            <span className='smc-sessions-label'>{tr('会话', 'Sessions')}</span>
            <Select
              value={sessionId ?? ''}
              onChange={(event) => setSessionId(event.target.value)}
              aria-label={tr('选择会话', 'Choose a session')}
            >
              {rows.map((row, index) => (
                <option key={row.session_id} value={row.session_id}>
                  {`${index === 0 ? tr('最新', 'Latest') : '#' + (rows.length - index)} · ${row.status} · ${row.created_at.slice(0, 19).replace('T', ' ')}`}
                </option>
              ))}
            </Select>
          </div>
        ) : null}

        {sessionId ? (
          <MemberSessionBody
            key={sessionId}
            projectId={projectId}
            sessionId={sessionId}
            provider={member.provider}
            live={live}
          />
        ) : !sessions.loading && !sessions.error ? (
          <p className='smc-empty'>{tr('这个成员还没有会话记录。', 'This member has no session yet.')}</p>
        ) : null}
      </div>

      <footer className='smc-composer'>
        <ErrorNote error={action.error} />
        {receipt ? (
          <p className='smc-receipt' role='status'>
            {receipt}
          </p>
        ) : null}
        <textarea
          className='smc-input'
          value={draft}
          rows={3}
          disabled={blocked}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label={tr('给成员插话', 'Message this member')}
          placeholder={
            blocked
              ? blockedReason
              : running
                ? tr('运行中：发送后会即时插话。', 'Running: your message is delivered mid-turn.')
                : tr('空闲：发送后排队给下一轮。', 'Idle: your message is queued for the next turn.')
          }
        />
        <div className='smc-composer-foot'>
          <span className='smc-hint'>
            {blocked
              ? blockedReason
              : running
                ? tr('即时插话 · 同时写入看板', 'Mid-turn · also posted to the board')
                : tr('排队给下一轮 · 同时写入看板', 'Queued for the next turn · also posted to the board')}
          </span>
          <Button
            small
            variant='primary'
            icon='send'
            busy={action.busy === 'send'}
            disabled={!!action.busy || blocked || !draft.trim()}
            onClick={() => void send()}
          >
            {running ? tr('即时插话', 'Send now') : tr('排队发送', 'Queue')}
          </Button>
        </div>
      </footer>
      {memberMenu.element}
    </section>
  );
}
