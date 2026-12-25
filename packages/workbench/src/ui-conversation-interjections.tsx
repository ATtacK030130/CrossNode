import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import type { Data } from './lib-api.ts';
import { ChatMessage } from './ui-conversation.tsx';
import { MessageAttachments } from './ui-chat-attachments.tsx';
import { useContextMenuState } from './ui-context-menu.tsx';
import { copyItem, menuIcon } from './ui-menu-items.tsx';
import { Button, Pill } from './ui-kit.tsx';
import { clock } from './lib-format.ts';
import { href, useReducedMotion } from './lib-hooks.ts';
import { parseQuotedMessageSegments } from './lib-quote.ts';
import { directoryBaseName, splitDirectoryRefs } from './lib-directory-refs.ts';
import { attachmentUrl } from './lib-chat-attachments.ts';
import { Icon } from './ui-icons.tsx';
import { SmoothHeight } from './ui-smooth-height.tsx';
import './styles-conversation-interjections.css';

export type Interjection = Data<'conversations.interject'>;

const PENDING = new Set<Interjection['status']>(['queued', 'dispatching', 'paused']);
/** A message still in the queue can be paused, edited, sent now, or cancelled. */
const EDITABLE = new Set<Interjection['status']>(['queued', 'paused']);

/** True when a queued item is paused specifically for inline editing (`code === 'EDITING'`). */
export function isEditPausedInterjection(
  item: Pick<Interjection, 'status' | 'error'>,
): boolean {
  return item.status === 'paused' && item.error?.code === 'EDITING';
}

export function isInterjectionEditable(item: Pick<Interjection, 'status'>): boolean {
  return EDITABLE.has(item.status);
}

/** Withdrawn into the composer before delivery, so the transcript has nothing to show for it. */
export function isTakenBackInterjection(item: Pick<Interjection, 'status' | 'error'>): boolean {
  return item.status === 'cancelled' && item.error?.code === 'TAKEN_BACK';
}

export function interjectionLabel(
  item: Pick<Interjection, 'status' | 'delivery' | 'error' | 'delivered_session_id'>,
): string {
  if (item.status === 'accepted') {
    if (item.delivery === 'next_turn' && !item.delivered_session_id) {
      return tr('已排队，等待主控', 'Queued for coordinator');
    }
    return item.delivery === 'current_turn'
      ? tr('已送入当前回合', 'Delivered to current turn')
      : item.delivery === 'native_queue'
        ? tr('已加入 Agent 队列', 'Added to agent queue')
        : tr('已开始下一回合', 'Next turn started');
  }
  if (isEditPausedInterjection(item)) {
    return tr('正在编辑', 'Editing');
  }
  return {
    queued: tr('等待当前回复结束', 'Waiting for current reply'),
    dispatching: tr('正在送达', 'Delivering'),
    rejected: tr('未送达', 'Not delivered'),
    unknown: tr('送达情况未确认', 'Delivery unconfirmed'),
    cancelled: tr('已取消', 'Cancelled'),
    paused: tr('已暂停', 'Paused'),
  }[item.status];
}

/** Suppresses the internal EDITING marker message since the status label already says "Editing". */
export function interjectionErrorText(
  item: Pick<Interjection, 'status' | 'error'>,
): string {
  if (!item.error || isEditPausedInterjection(item)) return '';
  return item.error.message;
}

/**
 * First status this page saw per input. The bubble moves from the transcript tail into
 * the reply once it is read, which remounts it; this keeps that move from replaying the
 * entrance and tells a delivery watched live apart from one loaded from history.
 */
const firstSeen = new Map<string, Interjection['status']>();
const deliveredAt = new Map<string, number>();
/** How long a fresh delivery may still play its gray-to-ink change, including after a remount. */
const READ_MS = 600;
const TRAY_FOLD_MS = 200;
/** "Send now" plays a short leave animation before dispatching. */
const LEAVE_MS = 140;

/** One-line plain reading of a message for the queue row; quotes keep their quote marks. */
export function interjectionPreview(text: string): string {
  // Referenced folders read as "📁 name" instead of the tagged block the Agent gets.
  const refs = splitDirectoryRefs(text);
  const body = refs.text
    ? parseQuotedMessageSegments(refs.text)
        .map((segment) => (segment.type === 'quote' ? '“' + segment.text + '”' : segment.text))
        .join(' ')
    : '';
  return [body, ...refs.paths.map((value) => '📁 ' + directoryBaseName(value))]
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `busy` means the message was already delivered, so it can no longer be paused or edited. */
export type QueuedActionOutcome = 'ok' | 'busy' | 'failed';

export type QueuedEditInput = {
  id: string;
  text: string;
  removeAttachmentIds: string[];
  /** Restore/resume the edited item back into the active queue (`resume: true`). */
  resume: boolean;
  /** Save the draft and dispatch it immediately (`send_now` with `interrupt_if_unsteerable: true`). */
  sendNow: boolean;
};

type Props = {
  items: Interjection[];
  projectId: string;
  provider?: string;
  busyId?: string | null;
  disabled?: boolean;
  /** Queue tray above the composer: one compact row per message instead of a full bubble. */
  compact?: boolean;
  onCancel: (id: string) => void;
  onResume: (id: string) => void;
  onReload: () => void;
  /** Pause a queued message (or lock it before inline editing). */
  onPause?: (id: string) => Promise<QueuedActionOutcome>;
  /** Save an edited draft; `sendNow` dispatches it immediately after saving. */
  onEdit?: (input: QueuedEditInput) => Promise<QueuedActionOutcome>;
  /** Immediately deliver a queued/paused message (interrupts running turn if unsteerable). */
  onSendNow?: (id: string) => void;
  /** Hand a draft back to the main composer when the message was already delivered. */
  onReturnToComposer?: (text: string) => void;
};

function actionsFor(
  item: Interjection,
  { projectId, busyId, disabled, onCancel, onResume, onReload }: Props,
  options: { hideCancel?: boolean; hideResume?: boolean } = {},
) {
  const { hideCancel = false, hideResume = false } = options;
  return (
    <>
      {!hideCancel && (item.status === 'queued' || item.status === 'paused') && (
        <Button
          small
          variant="quiet"
          disabled={disabled || !!busyId}
          busy={busyId === item.id + ':cancel'}
          onClick={() => onCancel(item.id)}
        >
          {tr('取消', 'Cancel')}
        </Button>
      )}
      {!hideResume && item.status === 'paused' && (
        <Button
          small
          variant="quiet"
          disabled={disabled || !!busyId}
          busy={busyId === item.id + ':resume'}
          onClick={() => onResume(item.id)}
        >
          {tr('继续发送', 'Continue sending')}
        </Button>
      )}
      {item.status === 'unknown' && (
        <Button small variant="quiet" disabled={!!busyId} onClick={onReload}>
          {tr('核对状态', 'Check status')}
        </Button>
      )}
      {item.status === 'accepted' &&
        item.delivery === 'next_turn' &&
        item.delivered_session_id && (
          <a
            className="btn quiet sm"
            href={href({ project: projectId, view: 'executions', item: item.delivered_session_id })}
          >
            {tr('执行记录', 'Execution records')}
          </a>
        )}
    </>
  );
}

/** In-place editor for one queued/paused message: text, attachment removal, save / save-and-send-now. */
function QueuedEditor({
  item,
  projectId,
  busy,
  onSave,
  onCancel,
}: {
  item: Interjection;
  projectId: string;
  busy: boolean;
  onSave: (input: Omit<QueuedEditInput, 'id' | 'resume'>) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(item.text);
  const [removed, setRemoved] = useState<string[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  const attachments = item.attachments ?? [];
  const kept = attachments.filter((attachment) => !removed.includes(attachment.artifact_id));
  const canSave = !!text.trim() || kept.length > 0;
  return (
    <div className="interjection-queue-editor">
      <textarea
        ref={area}
        className="interjection-queue-textarea"
        value={text}
        rows={3}
        aria-label={tr('编辑排队消息', 'Edit queued message')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            if (canSave && !busy) onSave({ text, removeAttachmentIds: removed, sendNow: false });
          }
        }}
      />
      {kept.length ? (
        <ul className="interjection-queue-attachments">
          {kept.map((attachment) => (
            <li key={attachment.artifact_id}>
              {attachment.kind === 'image' ? (
                <img
                  src={attachmentUrl(projectId, attachment.artifact_id)}
                  alt=""
                  aria-hidden="true"
                />
              ) : null}
              <span title={attachment.name ?? attachment.artifact_id}>
                {attachment.name ?? tr('附件', 'Attachment')}
              </span>
              <button
                type="button"
                aria-label={tr('移除附件 {0}', 'Remove attachment {0}', {
                  0: attachment.name ?? '',
                })}
                title={tr('移除这个附件', 'Remove this attachment')}
                onClick={() => setRemoved((current) => [...current, attachment.artifact_id])}
              >
                <Icon name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="interjection-queue-editor-actions">
        <span className="interjection-queue-editor-hint">
          {tr('Enter 保存并恢复排队 · Esc 取消', 'Enter saves and re-queues · Esc cancels')}
        </span>
        <Button small variant="quiet" disabled={busy} onClick={onCancel}>
          {tr('取消', 'Cancel')}
        </Button>
        <Button
          small
          variant="quiet"
          icon="bolt"
          disabled={busy || !canSave}
          title={tr(
            '保存并立即发送（若无法无损插话将中断当前回复）',
            'Save and send now (interrupts current reply if unsteerable)',
          )}
          onClick={() => onSave({ text, removeAttachmentIds: removed, sendNow: true })}
        >
          {tr('保存并立即发送', 'Save & send now')}
        </Button>
        <Button
          small
          variant="primary"
          disabled={busy || !canSave}
          onClick={() => onSave({ text, removeAttachmentIds: removed, sendNow: false })}
        >
          {tr('保存并排队', 'Save & re-queue')}
        </Button>
      </div>
    </div>
  );
}

/** Pending follow-ups as a slim tray: thumbnails, one line of text, state and actions. */
function InterjectionQueue(props: Props) {
  const { items, projectId } = props;
  const [editing, setEditing] = useState<{ id: string; wasQueued: boolean } | null>(null);
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const onResumeRef = useRef(props.onResume);
  onResumeRef.current = props.onResume;

  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
      // Release an edit lock if the tray unmounts (conversation switch / reply end) before save/cancel.
      if (editingRef.current?.wasQueued) onResumeRef.current(editingRef.current.id);
    },
    [],
  );

  const beginEdit = (item: Interjection) => {
    if (props.disabled || props.busyId || !props.onPause) return;
    setNote('');
    if (item.status === 'queued') {
      void props.onPause(item.id).then((outcome) => {
        if (outcome === 'busy') {
          setNote(
            tr(
              '已送达，无法编辑；原文已放回输入框。',
              'Already delivered, so it cannot be edited. The text is back in the composer.',
            ),
          );
          props.onReturnToComposer?.(item.text);
          return;
        }
        if (outcome === 'ok') setEditing({ id: item.id, wasQueued: true });
      });
      return;
    }
    setEditing({ id: item.id, wasQueued: false });
  };


  const pauseQueued = (item: Interjection) => {
    if (props.disabled || props.busyId || !props.onPause || item.status !== 'queued') return;
    setNote('');
    void props.onPause(item.id).then((outcome) => {
      if (outcome === 'busy') {
        setNote(tr('已送达，无法暂停。', 'Already delivered, so it cannot be paused.'));
      }
    });
  };

  const saveEdit = async (input: Omit<QueuedEditInput, 'id' | 'resume'>) => {
    const current = editing;
    if (!current || !props.onEdit) return;
    const outcome = await props.onEdit({ id: current.id, resume: true, ...input });
    if (outcome === 'busy') {
      setNote(
        tr(
          '已送达，无法编辑；草稿已放回输入框。',
          'Already delivered, so it cannot be edited. Your draft is back in the composer.',
        ),
      );
      props.onReturnToComposer?.(input.text);
      setEditing(null);
      return;
    }
    if (outcome === 'ok') setEditing(null);
  };

  const cancelEdit = () => {
    const current = editing;
    setEditing(null);
    // Editing locked a queued message; cancelling restores it cleanly back into the queue.
    if (current?.wasQueued) props.onResume(current.id);
  };

  const sendNow = (id: string) => {
    if (props.disabled || props.busyId || !props.onSendNow) return;
    setNote('');
    setLeavingId(id);
    leaveTimer.current = setTimeout(() => {
      setLeavingId(null);
      props.onSendNow?.(id);
    }, LEAVE_MS);
  };

  const menu = useContextMenuState();
  /** The row's buttons as a menu, each under the same conditions, plus Copy. */
  const openMenu = (event: ReactMouseEvent<HTMLLIElement>, item: Interjection) => {
    const editable = EDITABLE.has(item.status);
    const isEditing = editing?.id === item.id;
    const locked = props.disabled || !!props.busyId;
    const label = tr('排队消息', 'Queued message');
    menu.show(event, {
      label,
      header: { title: label, meta: interjectionLabel(item), preview: interjectionPreview(item.text) || undefined },
      groups: [
        editable ? [
          ...(props.onSendNow ? [{ id: 'send-now', label: tr('立即发送', 'Send now'), icon: menuIcon('bolt'),
            description: tr('若无法无损插话将中断当前回复', 'Interrupts the current reply if it cannot be steered'),
            disabled: locked || isEditing, onSelect: () => sendNow(item.id) }] : []),
          { id: 'edit', label: tr('编辑', 'Edit'), icon: menuIcon('rename'),
            disabled: locked || !props.onPause || isEditing, onSelect: () => beginEdit(item) },
          ...(item.status === 'queued' && !isEditing && props.onPause ? [{ id: 'pause', label: tr('暂停排队', 'Pause'),
            icon: menuIcon('pause'), disabled: locked, onSelect: () => pauseQueued(item) }] : []),
          ...(item.status === 'paused' && !isEditing ? [{ id: 'resume', label: tr('继续发送', 'Continue sending'),
            icon: menuIcon('play'), disabled: locked, onSelect: () => props.onResume(item.id) }] : []),
        ] : [],
        [copyItem(item.text, { disabled: !item.text.trim() })],
        editable ? [{ id: 'cancel', label: tr('取消这条消息', 'Cancel message'), icon: menuIcon('close'),
          danger: true, disabled: locked, onSelect: () => props.onCancel(item.id) }] : [],
      ],
    }, { highlight: event.currentTarget });
  };

  return (
    <div className="interjection-queue-wrap">
      <ul className="interjection-queue" aria-label={tr('补充消息', 'Follow-up message')}>
        {items.map((item) => {
          const seen = firstSeen.get(item.id);
          if (!seen) firstSeen.set(item.id, item.status);
          const text = interjectionPreview(item.text);
          const editable = EDITABLE.has(item.status);
          const isEditing = editing?.id === item.id;
          const isEditPaused = isEditing || isEditPausedInterjection(item);
          const locked = props.disabled || !!props.busyId;
          const errorText = interjectionErrorText(item);
          return (
            <li
              className="interjection-queue-item"
              key={item.id}
              data-status={item.status}
              data-editing={isEditPaused ? '1' : undefined}
              data-leaving={leavingId === item.id ? '1' : undefined}
              data-enter={!seen && PENDING.has(item.status) ? '1' : undefined}
              onContextMenu={(event) => openMenu(event, item)}
            >
              <div className="interjection-queue-row">
                <span className="interjection-queue-dot" aria-hidden="true" />
                {item.attachments?.length ? (
                  <MessageAttachments
                    compact
                    projectId={projectId}
                    attachments={item.attachments}
                  />
                ) : null}
                <div className="interjection-queue-main">
                  <p className="interjection-queue-text" title={item.text}>
                    {text || <i>{tr('（仅附件）', '(Attachments only)')}</i>}
                  </p>
                  <span
                    className="interjection-queue-state"
                    key={item.status + ':' + (item.error?.code ?? '')}
                  >
                    {interjectionLabel(item)}
                    {errorText ? ' · ' + errorText : ''}
                  </span>
                </div>
                {editable ? (
                  <div className="interjection-queue-quick">
                    {props.onSendNow ? (
                      <button
                        type="button"
                        className="interjection-queue-icon interjection-queue-icon-steer"
                        disabled={locked || isEditing}
                        title={tr(
                          '立即发送（若无法无损插话将中断当前回复）',
                          'Send now (interrupts current reply if unsteerable)',
                        )}
                        aria-label={tr(
                          '立即发送这条排队消息（可能中断当前回复）',
                          'Send this queued message now (may interrupt current reply)',
                        )}
                        onClick={() => sendNow(item.id)}
                      >
                        <Icon name="bolt" size={13} />
                      </button>
                    ) : null}
                    {item.status === 'queued' && !isEditing && props.onPause ? (
                      <button
                        type="button"
                        className="interjection-queue-icon"
                        disabled={locked}
                        title={tr('暂停排队', 'Pause')}
                        aria-label={tr('暂停这条排队消息', 'Pause this queued message')}
                        onClick={() => pauseQueued(item)}
                      >
                        <Icon name="pause" size={13} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="interjection-queue-icon"
                      disabled={locked || !props.onPause || isEditing}
                      title={tr('编辑', 'Edit')}
                      aria-label={tr('编辑这条排队消息', 'Edit this queued message')}
                      onClick={() => beginEdit(item)}
                    >
                      <Icon name="rename" size={13} />
                    </button>
                    <button
                      type="button"
                      className="interjection-queue-icon"
                      disabled={locked}
                      title={tr('取消', 'Cancel')}
                      aria-label={tr('取消这条排队消息', 'Cancel this queued message')}
                      onClick={() => props.onCancel(item.id)}
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                ) : null}
                <div className="interjection-queue-actions">
                  {actionsFor(item, props, { hideCancel: editable, hideResume: isEditing })}
                </div>
              </div>
              <SmoothHeight>
                {isEditing ? (
                  <QueuedEditor
                    item={item}
                    projectId={projectId}
                    busy={!!props.busyId}
                    onSave={(input) => void saveEdit(input)}
                    onCancel={cancelEdit}
                  />
                ) : null}
              </SmoothHeight>
            </li>
          );
        })}
      </ul>
      {note ? (
        <p className="interjection-queue-note" role="status">
          {note}
        </p>
      ) : null}
      {menu.element}
    </div>
  );
}

/**
 * Holds the queue tray above the composer. The last message leaving takes the tray with it, so the
 * space it held eases shut. Its spacing must live inside this box: a grid gap or a negative margin
 * outside it would remain after the height reaches zero and then disappear in one jump.
 */
export function QueueTrayFold({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  const open = !!children;
  const reducedMotion = useReducedMotion();
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    if (open) {
      const observer = new ResizeObserver(() => {
        height.current = element.offsetHeight;
      });
      observer.observe(element);
      return () => observer.disconnect();
    }
    const from = height.current;
    height.current = 0;
    if (!from || reducedMotion || !element.animate) return;
    // Hold the old height until the animation paints its first frame.
    element.style.height = from + 'px';
    const animation = element.animate([{ height: from + 'px' }, { height: '0px' }], {
      duration: TRAY_FOLD_MS,
      easing: 'cubic-bezier(.2, .8, .2, 1)',
    });
    const release = () => {
      element.style.height = '';
    };
    animation.onfinish = release;
    return () => {
      animation.onfinish = null;
      animation.cancel();
      release();
    };
  }, [open, reducedMotion]);
  return <div ref={box} className="chat-queue-fold">{children}</div>;
}

export function ConversationInterjections(props: Props) {
  const { items, projectId } = props;
  useChatLocale();
  if (!items.length) return null;
  if (props.compact) return <InterjectionQueue {...props} />;
  return (
    <div className="conversation-interjections" aria-label={tr('补充消息', 'Follow-up message')}>
      {items.map((item) => {
        const seen = firstSeen.get(item.id);
        if (!seen) firstSeen.set(item.id, item.status);
        // Only a message just sent from this page slides in; history and remounts stay put.
        const entering = !seen && PENDING.has(item.status);
        // Like Claude Code, the text itself shows delivery: gray until the message is read, then
        // normal ink. Neither state adds a row, so delivery never moves the transcript; the
        // wording joins the time line under the bubble, whose height is always reserved.
        const delivered = item.status === 'accepted' && item.delivery !== 'next_turn';
        if (delivered && seen && PENDING.has(seen) && !deliveredAt.has(item.id)) {
          deliveredAt.set(item.id, Date.now());
        }
        const justRead = delivered && Date.now() - (deliveredAt.get(item.id) ?? -Infinity) < READ_MS;
        const quiet = delivered || item.status === 'dispatching';
        const errorText = interjectionErrorText(item);
        return (
          <div
            className="conversation-interjection"
            key={item.id}
            data-status={item.status}
            data-enter={entering ? '1' : undefined}
            data-read={justRead ? '1' : undefined}
          >
            <ChatMessage
              role="user"
              text={item.text}
              agentName=""
              provider={props.provider}
              at={clock(item.created_at) + (quiet ? ' · ' + interjectionLabel(item) : '')}
              attachments={<MessageAttachments projectId={projectId} attachments={item.attachments} />}
            />
            {quiet ? null : (
              <div className="conversation-interjection-state">
                <span
                  className="conversation-interjection-pill"
                  key={item.status + ':' + (item.delivery ?? '') + ':' + (item.error?.code ?? '')}
                >
                  <Pill
                    tone={
                      item.status === 'unknown'
                        ? 'unknown'
                        : item.status === 'rejected'
                          ? 'bad'
                          : item.status === 'accepted'
                            ? 'ended'
                            : 'muted'
                    }
                  >
                    {interjectionLabel(item)}
                  </Pill>
                </span>
                {actionsFor(item, props)}
              </div>
            )}
            {errorText && <p className="conversation-interjection-error">{errorText}</p>}
          </div>
        );
      })}
    </div>
  );
}
