import { useMemo, useState, type RefObject } from 'react';
import type { UserInputRecord } from '../../contracts/src/user-input.ts';
import { opT, t as tr, useLocale } from './lib-i18n.ts';
import { providerLabel } from './lib-labels.ts';
import { clock } from './lib-format.ts';
import { buildSteps } from './lib-steps.ts';
import { callSummary, isActiveCall, type CallRun } from './lib-call-view.ts';
import { Avatar } from './ui-avatar.tsx';
import { ChatMessage, ReplyTiming } from './ui-conversation.tsx';
import { MessageAttachments } from './ui-chat-attachments.tsx';
import { UserMentionChip } from './ui-quote-composer.tsx';
import { useStepEvents } from './ui-steps.tsx';
import './styles-call-entry.css';

/** Model and effort a call ran with, e.g. "gpt-5.5 · high" (effort shown as the Agent reports it). */
export function callSettingsLabel(call: Pick<CallRun, 'runtime_options'>) {
  const { model, reasoning_effort: effort } = call.runtime_options;
  return [model, effort || null].filter(Boolean).join(' · ');
}

/** What a capsule line needs; a message being sent shows it before the call is listed. */
export type CallSegmentSource = Pick<CallRun, 'id' | 'agent_name' | 'provider' | 'text' | 'attachments' | 'runtime_options'>;

function CallSegment({ call, projectId }: { call: CallSegmentSource; projectId: string }) {
  const [open, setOpen] = useState(false);
  const text = call.text || tr('（仅附带文件）', '(Attachments only)');
  const long = text.length > 400 || text.split('\n').length > 6;
  const tip = [tr('协作者', 'Collaborator'), providerLabel[call.provider] ?? call.provider, callSettingsLabel(call)]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="call-segment" data-clamped={long && !open ? '1' : undefined}>
      <div className="call-segment-text">
        <UserMentionChip mention={{ label: call.agent_name, provider: call.provider }} tip={tip} /> {text}
      </div>
      {long ? (
        <button type="button" className="call-segment-toggle" onClick={() => setOpen((value) => !value)}>
          {open ? tr('收起', 'Collapse') : tr('展开全部', 'Show all')}
        </button>
      ) : null}
      {call.attachments.length ? <MessageAttachments projectId={projectId} attachments={call.attachments} /> : null}
    </div>
  );
}

/** What was written to each collaborator, each led by its capsule; lives inside a user bubble. */
export function CallSegments({ calls, projectId }: { calls: CallSegmentSource[]; projectId: string }) {
  useLocale();
  return (
    <div className="call-segments">
      {calls.map((call) => <CallSegment key={call.id} call={call} projectId={projectId} />)}
    </div>
  );
}

/** A message made only of collaborator capsules (nothing for the main Agent). */
export function CallMessage({ calls, projectId, agentName }: { calls: CallRun[]; projectId: string; agentName: string }) {
  return (
    <ChatMessage role="user" text="" agentName={agentName} at={clock(calls[0]?.created_at)}>
      <CallSegments calls={calls} projectId={projectId} />
    </ChatMessage>
  );
}

/** What the running collaborator is doing right now, in the same words as the step headings. */
function SessionStep({ sessionId, provider }: { sessionId: string; provider: string }) {
  const { events, root } = useStepEvents(sessionId, true, provider);
  const steps = useMemo(() => (events ? buildSteps(provider, events, false) : []), [events, provider]);
  const actions = steps.filter((step) => step.kind !== 'thinking');
  const running = actions.findLast((step) => step.status === 'running');
  const current = running ?? actions.at(-1);
  let label = opT('正在处理…', 'Working…');
  if (!running && steps.at(-1)?.kind === 'thinking') label = opT('思考中…', 'Thinking…');
  else if (current) {
    const described = current.kind === 'command' && current.input && typeof current.input === 'object'
      ? String((current.input as { description?: unknown }).description ?? '').trim()
      : '';
    label = described || [current.verb, current.target?.split('\n')[0]?.trim()].filter(Boolean).join(' ') || label;
  }
  return <span ref={root as unknown as RefObject<HTMLSpanElement>}>{label}</span>;
}

export function CallEntry({ call, unread, busy, pendingQuestion, pendingApproval, onOpen, onStop }: {
  call: CallRun;
  unread: boolean;
  busy: boolean;
  pendingQuestion?: UserInputRecord | null;
  pendingApproval?: boolean;
  onOpen: (call: CallRun) => void;
  onStop: (call: CallRun) => void;
}) {
  useLocale();
  const running = isActiveCall(call);
  const waitingInput = Boolean(pendingQuestion || (running && call.session?.runtime?.waiting_for_input));
  const waitingApproval = Boolean(pendingApproval || (running && call.session?.runtime?.waiting_for_approval));
  const waiting = waitingInput || waitingApproval;
  const firstQuestion = pendingQuestion?.questions[0]?.question || pendingQuestion?.questions[0]?.header || pendingQuestion?.elicitation?.message || '';
  const state = running ? 'running' : call.status === 'succeeded' ? 'done' : call.status === 'cancelled' ? 'stopped' : 'failed';
  const outcome = state === 'stopped' ? tr('已停止', 'Stopped')
    : state === 'failed' ? (call.status === 'unknown' ? tr('结果未确认', 'Unconfirmed') : tr('失败', 'Failed'))
      : null;
  const line = state === 'done' ? callSummary(call) || tr('已完成，没有文字回复', 'Finished without a text reply')
    : state === 'stopped' ? tr('你停止了这次协作', 'You stopped this call')
      : state === 'failed' ? call.error?.message ?? (call.status === 'unknown' ? tr('结果未确认，点开核对', 'Outcome unconfirmed; open to check') : tr('执行失败', 'The call failed'))
        : '';
  const sync = state !== 'done' ? null : call.synced_to_turn_id ? tr('已带入', 'Shared') : call.included ? tr('下一轮带入', 'Next turn') : tr('不带入', 'Not shared');
  return (
    <div className="call-entry" data-call-id={call.id} data-state={state} data-waiting={waiting ? '1' : undefined}>
      <button
        type="button"
        className="call-entry-open"
        aria-label={tr('查看协作：', 'Open collaborator: ') + call.agent_name
          + (waitingInput ? tr('（等待回答）', ' (needs answer)') : waitingApproval ? tr('（等待审批）', ' (needs approval)') : '')
          + (unread ? tr('（未查看）', ' (unread)') : '')}
        onClick={() => onOpen(call)}
      >
        <Avatar seedId={call.agent_profile_id} provider={call.provider} size={28} surface="board" label={call.agent_name}
          state={running ? 'working' : state === 'failed' ? 'failed' : 'standby'} />
        <span className="call-entry-text">
          <span className="call-entry-head">
            <b>{call.agent_name}</b>
            <span className="call-entry-meta">
              {waitingInput ? tr('等待回答', 'Waiting for answer') : waitingApproval ? tr('等待审批', 'Waiting for approval') : outcome}
              {(waiting || outcome) && call.timing?.accepted_at ? ' · ' : null}
              {call.timing?.accepted_at ? <ReplyTiming timing={{ ...call.timing, status: call.status }} /> : null}
              {sync ? <span className="call-entry-sync"> · {sync}</span> : null}
            </span>
            {waiting ? (
              <i className="call-entry-dot" data-tone="warn" title={waitingInput ? tr('等待回答', 'Waiting for answer') : tr('等待审批', 'Waiting for approval')} />
            ) : unread ? <i className="call-entry-dot" data-tone={state === 'done' ? 'ok' : 'bad'} title={tr('未查看', 'Unread')} /> : null}
          </span>
          <span className="call-entry-line">
            {waitingInput ? (
              <>
                <i className="call-entry-pulse" data-tone="warn" aria-hidden="true" />
                <span>{firstQuestion ? tr('等待你回答：{0}', 'Waiting for your answer: {0}', { 0: firstQuestion }) : tr('协作者提出问题，点击打开面板回答', 'Waiting for your answer — open to reply')}</span>
              </>
            ) : waitingApproval ? (
              <>
                <i className="call-entry-pulse" data-tone="warn" aria-hidden="true" />
                <span>{tr('有外部写入等待审批，点击查看', 'External write approval required — open to review')}</span>
              </>
            ) : running ? (
              <>
                <i className="call-entry-pulse" aria-hidden="true" />
                {call.session ? <SessionStep sessionId={call.session.id} provider={call.provider} /> : opT('正在启动…', 'Starting…')}
              </>
            ) : line}
          </span>
        </span>
        <span className="call-entry-more" aria-hidden="true">
          {waitingInput ? tr('去回答', 'Answer') : waitingApproval ? tr('去审批', 'Review') : tr('查看', 'Open')} ›
        </span>
      </button>
      {running ? (
        <button type="button" className="call-entry-stop" disabled={busy || call.status === 'cancelling'} onClick={() => onStop(call)}>
          {tr('停止', 'Stop')}
        </button>
      ) : null}
    </div>
  );
}
