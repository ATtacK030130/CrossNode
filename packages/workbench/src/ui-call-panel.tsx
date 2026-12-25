import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { UserInputRecord } from '../../contracts/src/user-input.ts';
import { mutate, newId, read, toApiError } from './lib-api.ts';
import type { AudienceMember } from './lib-call-audience.ts';
import { isActiveCall, type CallRun } from './lib-call-view.ts';
import { createComposerKeys } from './lib-composer-keys.ts';
import { clock } from './lib-format.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import {
  renderedInterjectionIds,
  replyTimelineParts,
  type Interjection,
  type ReplyTimelinePart,
} from './lib-interjection-transcript.ts';
import { useLiveResource } from './lib-live-resource.ts';
import { keepsUnsent } from './lib-unsent.ts';
import { Avatar } from './ui-avatar.tsx';
import type { CallSeatDraft } from './ui-agent-call.tsx';
import { callSettingsLabel } from './ui-call-entry.tsx';
import { CallFollowBox } from './ui-call-follow-box.tsx';
import type { CallSeatMenuPatch } from './ui-call-seat-menu.tsx';
import { MessageAttachments } from './ui-chat-attachments.tsx';
import { AssistantActions, ChatMessage, ReplyTiming, type ReplyFeedbackControl } from './ui-conversation.tsx';
import {
  ConversationInterjections,
  type QueuedActionOutcome,
  type QueuedEditInput,
} from './ui-conversation-interjections.tsx';
import {
  ExternalWriteApprovalEntries,
  type ExternalWriteApprovalRecord,
} from './ui-external-approvals.tsx';
import { Icon } from './ui-icons.tsx';
import { InterleavedReply } from './ui-interleaved-reply.tsx';
import { Button, ErrorNote, Notice, useAction } from './ui-kit.tsx';
import { Tip } from './ui-tip.tsx';
import { UserQuestionEntries } from './ui-user-questions.tsx';
import './styles-call-panel.css';

/** Follow-ups typed but not sent survive closing the panel or looking at another collaborator. */
const drafts = new Map<string, string>();
keepsUnsent(() => drafts.size > 0);
/**
 * Settings changed for the next follow-up; a message into a running call leaves them waiting. Once sent they
 * stay until that call is listed (`sentAfter` names the one before it) and speaks for itself.
 */
const settingsDrafts = new Map<string, { patch: CallSeatMenuPatch; sentAfter?: string }>();
const EMPTY_QUESTIONS: UserInputRecord[] = [];
const EMPTY_APPROVALS: ExternalWriteApprovalRecord[] = [];
const EMPTY_INTERJECTIONS: Interjection[] = [];
const QUEUE_STATUSES = new Set<Interjection['status']>(['queued', 'dispatching', 'paused', 'unknown', 'rejected']);

function statusText(call: CallRun, waitingInput: boolean, waitingApproval: boolean) {
  if (call.status === 'cancelling') return tr('停止中', 'Stopping');
  if (waitingInput) return tr('等待回答', 'Waiting for answer');
  if (waitingApproval) return tr('等待审批', 'Waiting for approval');
  if (isActiveCall(call)) return tr('协作中', 'Working');
  if (call.status === 'succeeded') return tr('已完成', 'Completed');
  if (call.status === 'cancelled') return tr('已停止', 'Stopped');
  if (call.status === 'unknown') return tr('结果未确认', 'Unconfirmed');
  return tr('失败', 'Failed');
}

/** One call in full: what was asked, the work, the reply, its questions/approvals, file changes and carry-over. */
function PanelCall({
  call, projectId, busy, readOnly, parts, unplacedQuestions, approvals, recordsHref, feedback, changes,
  onStop, onToggleIncluded, onQuestionChanged, onApprovalChanged, onAsyncQuestionReply,
}: {
  call: CallRun;
  projectId: string;
  busy: boolean;
  readOnly: boolean;
  parts: ReplyTimelinePart[];
  unplacedQuestions: UserInputRecord[];
  approvals: ExternalWriteApprovalRecord[];
  recordsHref?: string;
  feedback?: ReplyFeedbackControl;
  changes: ReactNode;
  onStop: () => void;
  onToggleIncluded: (included: boolean) => void;
  onQuestionChanged: () => void;
  onApprovalChanged: () => void;
  onAsyncQuestionReply?: (text: string, mode: 'steer' | 'send') => Promise<boolean>;
}) {
  const running = isActiveCall(call);
  const output = call.assistant_output?.version === 1 ? call.assistant_output : undefined;
  const text = call.assistant_text ?? '';
  const streaming = running && !call.timing?.response_completed_at;
  const timing = call.timing ? { ...call.timing, status: call.status } : undefined;
  const synced = !!call.synced_to_turn_id;
  const hasReplyTimeline = Boolean(call.session || output || text || streaming || parts.some((part) => part.kind !== 'reply'));
  return (
    <section className="call-panel-call" data-panel-call-id={call.id}>
      <ChatMessage
        role="user"
        text={call.text || tr('（仅附带文件）', '(Attachments only)')}
        agentName={call.agent_name}
        at={clock(call.created_at)}
        attachments={call.attachments.length ? <MessageAttachments projectId={projectId} attachments={call.attachments} /> : undefined}
      />
      {hasReplyTimeline ? (
        <InterleavedReply
          projectId={projectId}
          parts={parts}
          execution={call.session ? {
            provider: call.provider,
            sessionId: call.session.id,
            live: running,
            interrupted: !running && call.status !== 'succeeded',
            hideElapsed: true,
          } : undefined}
          onQuestionChanged={onQuestionChanged}
          onAsyncQuestionReply={onAsyncQuestionReply}
          element={<ChatMessage role="assistant" agentName={call.agent_name} provider={call.provider} hideHeader text={text}
            assistantOutput={output} imageScopeKey={call.id} streaming={streaming} pending={streaming && !text} pendingLabel="Working" />}
        />
      ) : null}
      {unplacedQuestions.length > 0 ? (
        <UserQuestionEntries records={unplacedQuestions} onChanged={onQuestionChanged} />
      ) : null}
      {approvals.length > 0 ? (
        <ExternalWriteApprovalEntries projectId={projectId} records={approvals} onChanged={onApprovalChanged} />
      ) : null}
      {call.error ? (
        <Notice tone={call.status === 'unknown' ? 'unknown' : 'bad'} title={call.error.message} detail={call.error.code} />
      ) : call.status === 'cancelled' ? <Notice title={tr('这次协作已停止', 'This call was stopped')} /> : null}
      {changes}
      <div className="call-panel-call-foot">
        <label
          className="call-panel-include"
          data-disabled={busy || readOnly || synced ? '1' : undefined}
          title={synced
            ? tr('这次协作的结果已写入主会话上下文', 'This call result is already in the main chat context')
            : tr('开启时，结果会在主会话下一轮开始时带入', 'When on, the result is carried into the next main turn')}
        >
          <input
            type="checkbox"
            checked={synced || call.included}
            disabled={busy || readOnly || synced}
            onChange={(event) => onToggleIncluded(event.target.checked)}
          />
          <span>{synced ? tr('已带入主会话', 'Shared with main chat') : tr('带入主会话', 'Share with main chat')}</span>
        </label>
        {running ? (
          <Button small variant="quiet" icon="stop" disabled={busy || call.status === 'cancelling'} onClick={onStop}>
            {tr('停止', 'Stop')}
          </Button>
        ) : text ? (
          <AssistantActions text={text} timing={timing} recordsHref={recordsHref} feedback={feedback} />
        ) : (
          <div className="msg-actions">
            {recordsHref ? (
              <Tip label={tr('执行记录', 'Execution records')}>
                <a className="msg-action" href={recordsHref} aria-label={tr('执行记录', 'Execution records')}>
                  <Icon name="records" size={16} />
                </a>
              </Tip>
            ) : null}
            {timing ? <ReplyTiming timing={timing} /> : null}
          </div>
        )}
      </div>
    </section>
  );
}

type PanelView = { kind: 'bottom' } | { kind: 'call'; id: string } | { kind: 'free' };

/**
 * One collaborator's calls beside the conversation. Reading happens here, so the main transcript
 * never has to move: results stay put while the main reply keeps streaming.
 */
export function CallPanel({
  member, calls, projectId, focus, mainActive, readOnly, busy, unavailable, seat, draftKey, followError, onClearFollowError,
  recordsHref, feedback, renderChanges, onClose, onJump, onStop, onToggleIncluded, onContinue, onFollowUp,
  questions = EMPTY_QUESTIONS,
  approvals = EMPTY_APPROVALS,
  refreshKey,
  onQuestionChanged,
  onApprovalChanged,
  onCallsReload,
  active = true,
}: {
  member: AudienceMember;
  /** This collaborator's calls, oldest first. */
  calls: CallRun[];
  projectId: string;
  active?: boolean;
  /** The call to show first (from a transcript entry or the rail); a new nonce applies it again. */
  focus: { callId?: string; nonce: number };
  mainActive: boolean;
  readOnly: boolean;
  busy: boolean;
  /** Why this collaborator cannot be asked again at all, e.g. its profile is gone. */
  unavailable?: string;
  /** A new call with the settings of the last one, which a follow-up reuses. */
  seat: CallSeatDraft | null;
  draftKey: string;
  followError: Parameters<typeof ErrorNote>[0]['error'];
  onClearFollowError: () => void;
  recordsHref: (call: CallRun) => string | undefined;
  feedback: (call: CallRun) => ReplyFeedbackControl | undefined;
  renderChanges: (call: CallRun) => ReactNode;
  onClose: () => void;
  onJump: (call: CallRun) => void;
  onStop: (call: CallRun) => void;
  onToggleIncluded: (call: CallRun, included: boolean) => void;
  onContinue: () => void;
  onFollowUp: (text: string, extra?: { attachmentIds?: string[]; settings?: CallSeatMenuPatch }) => Promise<boolean>;
  questions?: UserInputRecord[];
  approvals?: ExternalWriteApprovalRecord[];
  refreshKey?: number;
  onQuestionChanged?: () => void;
  onApprovalChanged?: () => void;
  onCallsReload?: () => void;
}) {
  useLocale();
  const sidecarId = member.seat.sidecar_conversation_id;
  const running = calls.findLast(isActiveCall);
  const headline = running ?? calls.at(-1);
  const focused = calls.find((call) => call.id === focus.callId);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const view = useRef<PanelView>({ kind: 'bottom' });
  const interjectAction = useAction();
  const [interjectionReceipts, setInterjectionReceipts] = useState<Interjection[]>(EMPTY_INTERJECTIONS);
  const interjectionsSource = useLiveResource(
    'call-interjections:' + sidecarId,
    (signal) => read('conversations.interjections', { conversation_id: sidecarId }, signal),
  );
  const rememberInterjection = useCallback((item: Interjection) => {
    setInterjectionReceipts((previous) => {
      const rest = previous.filter((entry) => entry.id !== item.id);
      return [...rest, item];
    });
  }, []);
  const allInterjections = useMemo(() => {
    const server = interjectionsSource.data ?? EMPTY_INTERJECTIONS;
    if (!interjectionReceipts.length) return server;
    const byId = new Map(server.map((item) => [item.id, item]));
    for (const item of interjectionReceipts) {
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
    return [...byId.values()].sort(
      (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
  }, [interjectionsSource.data, interjectionReceipts]);
  const hasPendingInterjection = useMemo(
    () => allInterjections.some((item) => item.status === 'queued' || item.status === 'dispatching'),
    [allInterjections],
  );
  useOnChange(() => interjectionsSource.reload(true), [refreshKey, calls.length, running?.status]);
  useVisiblePoll(() => {
    if (running || hasPendingInterjection) interjectionsSource.reload(false);
  }, 2000);

  const visibleInterjections = useMemo(() => {
    const turnIds = new Set(calls.map((call) => call.sidecar_turn_id));
    return allInterjections.filter(
      (item) => !(item.delivery === 'next_turn' && item.delivered_session_id && turnIds.has(item.delivered_session_id)),
    );
  }, [calls, allInterjections]);

  const { partsByCall, unplacedQuestionsByCall, approvalsByCall, queuedInterjections } = useMemo(() => {
    const partsByCall = new Map<string, ReplyTimelinePart[]>();
    const unplacedQuestionsByCall = new Map<string, UserInputRecord[]>();
    const approvalsByCall = new Map<string, ExternalWriteApprovalRecord[]>();
    for (const call of calls) {
      const output = call.assistant_output?.version === 1 ? call.assistant_output : undefined;
      const text = call.assistant_text ?? '';
      const callQuestions = questions.filter(
        (q) => q.call_id === call.id || q.session_id === call.sidecar_turn_id,
      );
      const callApprovals = approvals.filter(
        (a) => a.call_id === call.id || a.session_id === call.sidecar_turn_id,
      );
      const parts = replyTimelineParts({
        text,
        output,
        anchors: [],
        items: visibleInterjections,
        sessionId: call.sidecar_turn_id,
        questions: callQuestions,
      });
      partsByCall.set(call.id, parts);
      const placedQuestionIds = new Set(
        parts.flatMap((part) => (part.kind === 'question' ? [part.item.id] : [])),
      );
      unplacedQuestionsByCall.set(
        call.id,
        callQuestions.filter((q) => q.status === 'pending' && !placedQuestionIds.has(q.id)),
      );
      approvalsByCall.set(call.id, callApprovals);
    }
    const inlinedIds = renderedInterjectionIds(partsByCall.values());
    const queuedInterjections = visibleInterjections.filter(
      (item) => !inlinedIds.has(item.id) && QUEUE_STATUSES.has(item.status),
    );
    return { partsByCall, unplacedQuestionsByCall, approvalsByCall, queuedInterjections };
  }, [calls, questions, approvals, visibleInterjections]);

  const hasPendingQuestion = useMemo(
    () => questions.some((q) => q.status === 'pending') || Boolean(member.waitingInput),
    [questions, member.waitingInput],
  );
  const hasPendingApproval = useMemo(
    () => approvals.some((a) => a.approval_state === 'pending') || Boolean(member.waitingApproval),
    [approvals, member.waitingApproval],
  );
  const waiting = hasPendingQuestion || hasPendingApproval;

  const place = useCallback(() => {
    const element = body.current;
    const target = view.current;
    if (!element || target.kind === 'free') return;
    if (target.kind === 'bottom') {
      element.scrollTop = element.scrollHeight;
      return;
    }
    const section = element.querySelector(`[data-panel-call-id="${CSS.escape(target.id)}"]`);
    if (section) element.scrollTop += section.getBoundingClientRect().top - element.getBoundingClientRect().top - 12;
  }, []);
  // A finished call is read from its start; one still working is followed at its end. Only a new
  // request moves the view, never an update to the calls.
  const shown = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (shown.current === focus.nonce) return;
    shown.current = focus.nonce;
    const target = calls.find((call) => call.id === focus.callId) ?? calls.at(-1);
    const targetWaiting = target
      ? questions.some((q) => q.status === 'pending' && (q.call_id === target.id || q.session_id === target.sidecar_turn_id)) ||
        approvals.some((a) => a.approval_state === 'pending' && (a.call_id === target.id || a.session_id === target.sidecar_turn_id))
      : false;
    view.current = !target || isActiveCall(target) || targetWaiting ? { kind: 'bottom' } : { kind: 'call', id: target.id };
    place();
  }, [focus.nonce, focus.callId, calls, questions, approvals, place]);
  // Steps, code blocks, question cards and change cards arrive after the first paint; hold the chosen spot.
  useEffect(() => {
    const observer = new ResizeObserver(place);
    if (body.current) observer.observe(body.current);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [place]);
  const takeOver = () => { view.current = { kind: 'free' }; };

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      // Escape in the main composer or in a dialog belongs to them.
      if (target && !target.closest('.call-panel') && target.closest('input, textarea, [contenteditable="true"]')) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      close.current();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [active]);

  const [draft, setDraft] = useState(() => drafts.get(draftKey) ?? '');
  const [sending, setSending] = useState(false);
  const [keys] = useState(() => createComposerKeys());
  const write = (value: string) => {
    if (value) drafts.set(draftKey, value);
    else drafts.delete(draftKey);
    setDraft(value);
  };
  const [settingsDraft, setSettingsDraft] = useState(() => settingsDrafts.get(draftKey));
  const lastCallId = calls.at(-1)?.id;
  const settingsPatch = settingsDraft && (!settingsDraft.sentAfter || settingsDraft.sentAfter === lastCallId) ? settingsDraft.patch : undefined;
  const saveSettings = (next: { patch: CallSeatMenuPatch; sentAfter?: string }) => {
    settingsDrafts.set(draftKey, next);
    setSettingsDraft(next);
  };
  const updateSettings = (patch: CallSeatMenuPatch) => saveSettings({ patch: { ...settingsPatch, ...patch } });
  const followSeat = seat && { ...seat, ...settingsPatch };
  const settingsChanged = !!seat && !!followSeat
    && (['model', 'modelProvider', 'effort', 'permissionMode'] as const).some((key) => seat[key] !== followSeat[key]);
  const sendSidecarInterjection = useCallback(
    async (text: string, mode: 'auto' | 'steer' = 'auto', attachmentIds: string[] = []): Promise<boolean> => {
      const submitOnce = async (expectedRevision: number) => {
        const id = newId('input');
        return mutate(
          'conversations.interject',
          {
            conversation_id: sidecarId,
            id,
            idempotency_key: id,
            expected_revision: expectedRevision,
            text,
            attachments: attachmentIds.map((artifact_id) => ({ artifact_id })),
            mode,
          },
          tr('向协作者插话', 'Send message to collaborator'),
          { project_id: projectId },
        );
      };
      const result = await interjectAction.run('send', async () => {
        try {
          return await submitOnce(member.seat.sidecar_revision);
        } catch (error) {
          if (toApiError(error).code === 'VERSION_CONFLICT') {
            const fresh = await read('conversations.get', { conversation_id: sidecarId });
            return submitOnce(fresh.revision);
          }
          throw error;
        }
      });
      if (!result) return false;
      rememberInterjection(result);
      interjectionsSource.reload(true);
      onCallsReload?.();
      return true;
    },
    [sidecarId, member.seat.sidecar_revision, projectId, interjectAction, rememberInterjection, interjectionsSource, onCallsReload],
  );
  const pauseInterjection = async (id: string): Promise<QueuedActionOutcome> => {
    let outcome: QueuedActionOutcome = 'ok';
    const result = await interjectAction.run(id + ':pause', async () => {
      try {
        return await mutate(
          'conversations.interjection.pause',
          { conversation_id: sidecarId, id },
          tr('暂停排队消息', 'Pause queued message'),
          { project_id: projectId },
        );
      } catch (error) {
        outcome = toApiError(error).code === 'BUSY' ? 'busy' : 'failed';
        if (outcome === 'busy') return null;
        throw error;
      }
    });
    if (result) rememberInterjection(result);
    interjectionsSource.reload(true);
    return result ? 'ok' : outcome;
  };
  const editInterjection = async (input: QueuedEditInput): Promise<QueuedActionOutcome> => {
    let outcome: QueuedActionOutcome = 'ok';
    const result = await interjectAction.run(input.id + ':edit', async () => {
      try {
        const edited = await mutate(
          'conversations.interjection.edit',
          {
            conversation_id: sidecarId,
            id: input.id,
            text: input.text,
            remove_attachment_ids: input.removeAttachmentIds,
            resume: input.sendNow ? false : input.resume,
          },
          tr('修改排队消息', 'Edit queued message'),
          { project_id: projectId },
        );
        if (input.sendNow) {
          return await mutate(
            'conversations.interjection.send_now',
            { conversation_id: sidecarId, id: input.id, interrupt_if_unsteerable: true },
            tr('立即发送插话', 'Send interjection now'),
            { project_id: projectId },
          );
        }
        return edited;
      } catch (error) {
        outcome = toApiError(error).code === 'BUSY' ? 'busy' : 'failed';
        if (outcome === 'busy') return null;
        throw error;
      }
    });
    if (result) rememberInterjection(result);
    interjectionsSource.reload(true);
    onCallsReload?.();
    return result ? 'ok' : outcome;
  };
  const cancelInterjection = (id: string) => {
    void interjectAction
      .run(id + ':cancel', () =>
        mutate(
          'conversations.interjection.cancel',
          { conversation_id: sidecarId, id },
          tr('取消排队消息', 'Cancel queued message'),
          { project_id: projectId },
        ),
      )
      .then((res) => {
        if (res) rememberInterjection(res);
        interjectionsSource.reload(true);
      });
  };
  const resumeInterjection = (id: string) => {
    void interjectAction
      .run(id + ':resume', () =>
        mutate(
          'conversations.interjection.resume',
          { conversation_id: sidecarId, id },
          tr('继续发送排队消息', 'Resume queued message'),
          { project_id: projectId },
        ),
      )
      .then((res) => {
        if (res) rememberInterjection(res);
        interjectionsSource.reload(true);
        onCallsReload?.();
      });
  };
  const sendNowInterjection = (id: string) => {
    void interjectAction
      .run(id + ':send_now', () =>
        mutate(
          'conversations.interjection.send_now',
          { conversation_id: sidecarId, id, interrupt_if_unsteerable: true },
          tr('立即发送插话', 'Send interjection now'),
          { project_id: projectId },
        ),
      )
      .then((res) => {
        if (res) rememberInterjection(res);
        interjectionsSource.reload(true);
        onCallsReload?.();
      });
  };

  const blocked = readOnly
    ? tr('会话已归档', 'This conversation is archived')
    : unavailable;
  const placeholder = blocked
    ?? (running
      ? hasPendingQuestion
        ? tr('请先回答上方问题，或在此输入排队补充…', 'Answer above, or queue a follow-up…')
        : member.seat.interjection_capability?.supported
          ? tr('协作中，随时插话或补充要求…', 'Working — interject or steer anytime…')
          : tr('协作中，输入后会排队在完成后发送…', 'Working — queues to send after this turn…')
      : tr('继续让 {0} 做…', 'Ask {0} for more…', { 0: member.name }));
  const submit = async (attachmentIds: string[]): Promise<boolean> => {
    const text = draft.trim();
    if ((!text && !attachmentIds.length) || blocked || sending || busy) return false;
    setSending(true);
    try {
      const ok = running
        ? await sendSidecarInterjection(text, 'auto', attachmentIds)
        : await onFollowUp(text, { attachmentIds, settings: settingsPatch });
      if (!ok) return false;
      if (!running && settingsPatch) saveSettings({ patch: settingsPatch, sentAfter: lastCallId });
      write('');
      view.current = { kind: 'bottom' };
      return true;
    } finally {
      setSending(false);
    }
  };

  // An unconfirmed outcome is not carried over until it is settled.
  const settled = calls.filter((call) => !isActiveCall(call) && call.status !== 'unknown');
  const pending = settled.some((call) => call.included && !call.synced_to_turn_id);
  const share = pending ? tr('结果会在下一轮带入主会话', 'Results go into the next main turn')
    : headline?.status === 'unknown' ? tr('结果未确认，暂不带入主会话', 'Unconfirmed outcome; not shared yet')
      : settled.some((call) => !call.included && !call.synced_to_turn_id) ? tr('有结果设为不带入主会话', 'Some results are not shared')
        : settled.some((call) => call.synced_to_turn_id) ? tr('结果已带入主会话', 'Results are in the main chat')
          : null;
  const target = focused ?? headline;
  const handleQuestionChanged = () => {
    onQuestionChanged?.();
    onCallsReload?.();
  };
  const handleApprovalChanged = () => {
    onApprovalChanged?.();
    onCallsReload?.();
  };

  return (
    <>
      <header className="call-panel-head">
        <Avatar seedId={member.seat.agent_profile_id} provider={member.provider} size={30} surface="board" label={member.name}
          state={running ? 'working' : headline?.status === 'failed' ? 'failed' : 'standby'} />
        <div className="call-panel-who">
          <b>{member.name}</b>
          {headline ? (
            <span data-waiting={waiting ? '1' : undefined}>
              {statusText(headline, hasPendingQuestion, hasPendingApproval)}
              {headline.timing?.accepted_at ? <> · <ReplyTiming timing={{ ...headline.timing, status: headline.status }} /></> : null}
              {callSettingsLabel(headline) ? ' · ' + callSettingsLabel(headline) : null}
            </span>
          ) : null}
        </div>
        {target ? (
          <button type="button" className="call-panel-link" onClick={() => onJump(target)}>{tr('回到发起处', 'Show in chat')}</button>
        ) : null}
        <button type="button" className="call-panel-close" aria-label={tr('关闭协作面板', 'Close collaborator panel')} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <div
        ref={body}
        className="call-panel-body"
        onWheel={takeOver}
        onPointerDown={takeOver}
        onKeyDown={takeOver}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (view.current.kind === 'free' && element.scrollHeight - element.scrollTop - element.clientHeight < 8) view.current = { kind: 'bottom' };
        }}
      >
        <div ref={content} className="call-panel-calls">
          {calls.map((call) => (
            <PanelCall
              key={call.id}
              call={call}
              projectId={projectId}
              busy={busy}
              readOnly={readOnly}
              parts={partsByCall.get(call.id) ?? [{ kind: 'reply', text: call.assistant_text ?? '', output: call.assistant_output?.version === 1 ? call.assistant_output : undefined }]}
              unplacedQuestions={unplacedQuestionsByCall.get(call.id) ?? EMPTY_QUESTIONS}
              approvals={approvalsByCall.get(call.id) ?? EMPTY_APPROVALS}
              recordsHref={recordsHref(call)}
              feedback={feedback(call)}
              changes={renderChanges(call)}
              onStop={() => onStop(call)}
              onToggleIncluded={(included) => onToggleIncluded(call, included)}
              onQuestionChanged={handleQuestionChanged}
              onApprovalChanged={handleApprovalChanged}
              onAsyncQuestionReply={
                blocked
                  ? undefined
                  : async (replyText, mode) =>
                      running
                        ? sendSidecarInterjection(replyText, mode === 'steer' ? 'steer' : 'auto')
                        : onFollowUp(replyText)
              }
            />
          ))}
        </div>
      </div>
      <footer className="call-panel-foot">
        {share ? (
          <div className="call-panel-share">
            <span>{share}</span>
            {pending && !readOnly ? (
              <Button small variant="quiet" icon="send" disabled={mainActive || busy}
                title={mainActive ? tr('主会话回复完才能继续', 'Available once the main reply finishes') : undefined} onClick={onContinue}>
                {tr('交给主会话继续', 'Continue in main chat')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {queuedInterjections.length > 0 ? (
          <ConversationInterjections
            compact
            items={queuedInterjections}
            projectId={projectId}
            provider={member.provider}
            busyId={interjectAction.busy}
            disabled={readOnly}
            onCancel={cancelInterjection}
            onResume={resumeInterjection}
            onReload={() => interjectionsSource.reload(true)}
            onPause={pauseInterjection}
            onEdit={editInterjection}
            onSendNow={sendNowInterjection}
            onReturnToComposer={(text) => {
              if (!draft.trim()) write(text);
            }}
          />
        ) : null}
        <ErrorNote error={followError} onDismiss={onClearFollowError} />
        <ErrorNote error={interjectAction.error} onDismiss={interjectAction.clear} />
        <CallFollowBox
          projectId={projectId}
          draftKey={draftKey}
          profile={{ id: member.seat.agent_profile_id, name: member.name, provider: member.provider ?? '' }}
          seat={followSeat}
          changed={settingsChanged}
          text={draft}
          onText={write}
          keys={keys}
          blocked={blocked}
          placeholder={placeholder}
          running={!!running}
          sending={sending}
          busy={busy}
          onUpdate={updateSettings}
          onSubmit={submit}
        />
      </footer>
    </>
  );
}
