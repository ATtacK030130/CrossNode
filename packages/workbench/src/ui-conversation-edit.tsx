import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useEffect, useRef } from 'react';
import { ApiError, intents, mutate, newId, read, replayIntent, type Data, type Intent, type Params } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { useStore } from './lib-store.ts';
import { type ChatAttachment } from './lib-chat-attachments.ts';
import { Button, Dialog, ErrorNote, Loading, Notice, useAction } from './ui-kit.tsx';
import { requiresNewContextForError } from './lib-context-continuation.ts';
import { hasOpenModal } from './lib-composer-keys.ts';
import './styles-conversation-edit.css';
import { clock } from './lib-format.ts';

type Conversation = Data<'conversations.get'>;
type Turn = Data<'conversations.messages'>[number];
type ConversationBranch = Data<'conversations.branches'>[number];

/**
 * The coordinator keeps the original path as a normal branch row after the first
 * edit.  Do not let timestamp ordering make a newly created branch look like the
 * original conversation: that makes it too easy to lose track of which history is
 * the untouched one.  The backend also orders this way, but keeping the invariant
 * at the rendering boundary makes the UI safe against older coordinators and
 * proxies that return rows in insertion order.
 */
function orderBranches(branches: ConversationBranch[]) {
  return [...branches].sort((left, right) => {
    const originalLeft = left.parent_branch_id == null && left.source_turn_id == null;
    const originalRight = right.parent_branch_id == null && right.source_turn_id == null;
    if (originalLeft !== originalRight) return originalLeft ? -1 : 1;
    // Preserve the server's durable insertion order so version numbers stay
    // stable when selecting a different version or timestamps are identical.
    return 0;
  });
}

export function conversationEditIntents(saved: Intent[], conversationId: string) {
  return saved.filter(intent => ['conversations.resend', 'conversations.branch.select', 'conversations.rewind'].includes(intent.method)
    && (intent.params as {conversation_id?: string}).conversation_id === conversationId);
}

export type ConversationEditController = { send: (text: string, uploadIds: string[]) => Promise<boolean> };

/** The main composer keeps a separate draft while editing, so the ordinary draft survives a cancelled edit. */
export const conversationEditDraftKey = (conversationId: string, turnId: string) =>
  'conversation:' + conversationId + ':edit:' + turnId;

function retainedResend(saved: Intent[], conversationId: string, turnId: string) {
  return conversationEditIntents(saved, conversationId).find(intent => intent.method === 'conversations.resend'
    && (intent.params as {turn_id: string}).turn_id === turnId && intent.error)?.params as Params<'conversations.resend'> | undefined;
}

/**
 * Attachments loaded into the composer's attachment tray, so the original files and
 * images come back exactly as they were before sending (thumbnail, name, size).
 */
export function conversationEditSeedAttachments(saved: Intent[], conversationId: string, turn: Turn): ChatAttachment[] {
  const retained = retainedResend(saved, conversationId, turn.id);
  if (!retained) return turn.attachments;
  return (retained.attachments ?? []).map(item =>
    turn.attachments.find(attachment => attachment.artifact_id === item.artifact_id)
      ?? {artifact_id: item.artifact_id, name: tr("已保留的附件", "Retained attachments"), path: item.artifact_id});
}

/** Text loaded into the composer: an earlier resend that failed before it was recorded wins over the original. */
export function conversationEditSeedText(saved: Intent[], conversationId: string, turn: Turn) {
  return retainedResend(saved, conversationId, turn.id)?.text ?? turn.text;
}

function strategyNote(strategy: Data<'conversations.edit_preview'>['strategy']) {
  return strategy === 'in_place'
    ? tr("Antigravity 不支持回退：将在原会话中重新发送，原消息仍留在模型上下文中。",
      "Antigravity cannot rewind: this resends in the same session, and the original message stays in its context.")
    : tr("发送后生成新版本，原版本可在「会话版本」中查看。已完成的文件修改不会撤销。",
      "Sending creates a new version; the original stays under Versions. Completed file changes are not undone.");
}

/**
 * Edit-and-resend happens in the main composer, as in Claude Code: the composer holds the
 * text and new uploads, and this strip above it names the edit, keeps the original
 * attachments and owns the resend request through `controller`.
 */
export function ConversationEditBanner({ conversation, turn, projectId, controller, onSent, onCancel, onContextUnavailable, onStartNewContext, active = true }: {
  conversation: Conversation;
  turn: Turn;
  projectId: string;
  controller: { current: ConversationEditController | null };
  onSent: (conversation: Conversation) => void;
  onCancel: () => void;
  onContextUnavailable?: (code: string) => void;
  onStartNewContext?: () => void;
  active?: boolean;
}) {
  useChatLocale();
  const saved = useStore(intents);
  const relevant = conversationEditIntents(saved, conversation.id).filter(intent =>
    intent.method === 'conversations.resend' && (intent.params as {turn_id: string}).turn_id === turn.id);
  const working = useRef(false);
  const action = useAction();
  const preview = useResource('edit-preview:' + conversation.id + ':' + turn.id,
    signal => read('conversations.edit_preview', {conversation_id: conversation.id, turn_id: turn.id}, signal));
  const unresolved = relevant.filter(intent => intent.error);
  const busy = !!action.busy || relevant.some(intent => !intent.error);
  const frozen = busy || !!unresolved.length || !!action.error?.uncertain;
  const actionError = action.error;
  const clearAction = action.clear;
  const reloadPreview = preview.reload;
  const previewReason = preview.data && !preview.data.allowed ? (preview.data.reason ?? undefined) : undefined;
  const unavailableReason = requiresNewContextForError(previewReason)
    ? previewReason
    : requiresNewContextForError(actionError?.code)
      ? actionError?.code
      : undefined;
  useEffect(() => {
    if (unavailableReason) onContextUnavailable?.(unavailableReason);
  }, [unavailableReason, onContextUnavailable]);
  useEffect(() => {
    if (actionError?.uncertain && actionError.requestId && !saved.some(intent => intent.requestId === actionError.requestId)) {
      clearAction(); reloadPreview();
    }
  }, [saved, actionError, clearAction, reloadPreview]);
  const cancel = () => { if (!working.current && !busy) onCancel(); };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !hasOpenModal() && !document.querySelector('[role="dialog"]')) {
        event.preventDefault();
        cancelRef.current();
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [active]);
  // The composer's attachment tray already holds the original attachments (seeded on edit)
  // plus any new uploads, so its ids are the complete attachment list.
  const send = async (text: string, uploadIds: string[]) => {
    const attachmentIds = [...new Set(uploadIds)];
    if (working.current || frozen || !preview.data?.allowed || (!text.trim() && !attachmentIds.length)) return false;
    working.current = true;
    try {
      const sent = await action.run('resend', async () => {
        const latest = await read('conversations.get', {conversation_id: conversation.id});
        if ((latest.branch_id ?? null) !== preview.data!.branch_id)
          throw new ApiError('VERSION_CONFLICT', tr("当前会话版本已切换，请关闭编辑后重新选择消息。", "The conversation version changed. Close the editor and select the message again."), null, false);
        const availability = await read('conversations.edit_preview', {conversation_id: conversation.id, turn_id: turn.id});
        if (!availability.allowed)
          throw new ApiError(availability.reason ?? 'EDIT_UNAVAILABLE', availability.message ?? tr("这条消息暂时无法重新发送。", "This message cannot be resent right now."), null, false);
        if (latest.project_id !== projectId || !latest.agent_profile || latest.agent_profile.archived_at)
          throw new ApiError('AGENT_PROFILE_ARCHIVED', tr("当前会话的 Agent 档案不可用。", "This conversation's agent profile is unavailable."), null, false);
        const id = newId('session');
        // The Host resolves this turn's extensions itself, skipping unready ones rather than
        // blocking edit-and-resend, matching normal sending.
        return mutate('conversations.resend', {conversation_id: latest.id, turn_id: turn.id, id,
          expected_revision: latest.revision, text: text.trim(), idempotency_key: newId('resend'),
          attachments: attachmentIds.map(artifact_id => ({artifact_id})),
          settings: latest.settings},
        tr("编辑并重发消息", "Edit and resend message"), {project_id: projectId});
      });
      if (!sent) return false;
      onSent(sent.conversation);
      return true;
    } finally { working.current = false; }
  };
  controller.current = { send };
  useEffect(() => () => { controller.current = null; }, [controller]);
  const reconcile = async (intent: Intent) => {
    if (working.current || busy) return;
    working.current = true;
    try {
      const chat = await action.run('reconcile', async () => {
        await replayIntent(intent);
        return read('conversations.get', {conversation_id: conversation.id});
      });
      if (chat) onSent(chat);
    } finally { working.current = false; }
  };
  return <div className="conversation-edit-banner" role="status">
    <div className="conversation-edit-head">
      <b>{tr("编辑消息", "Editing message")}</b>
      <span className="conversation-edit-hint">{preview.data?.allowed ? strategyNote(preview.data.strategy)
        : !preview.data && preview.loading ? tr("正在检查这条消息…", "Checking this message…") : null}</span>
      <Button small variant="quiet" disabled={busy} onClick={cancel}>{tr("取消", "Cancel")}<kbd>Esc</kbd></Button>
    </div>
    {preview.data && !preview.data.allowed && (
      <Notice
        tone="wait"
        title={preview.data.message ?? tr("这条消息暂时无法重新发送。", "This message cannot be resent right now.")}
        action={
          unavailableReason && onStartNewContext ? (
            <Button small disabled={busy} onClick={onStartNewContext}>
              {tr("退出编辑并开启新上下文", "Exit edit & start new context")}
            </Button>
          ) : undefined
        }
      />
    )}
    <ErrorNote error={preview.error} onRetry={preview.reload} />
    <ErrorNote
      error={action.error}
      onRetry={action.error?.uncertain ? undefined : () => { clearAction(); reloadPreview(); }}
    />
    {action.error && requiresNewContextForError(action.error.code) && onStartNewContext && (!preview.data || preview.data.allowed) ? (
      <Notice
        tone="wait"
        title={tr("原会话上下文不可用", "Previous session context unavailable")}
        action={
          <Button small disabled={busy} onClick={onStartNewContext}>
            {tr("退出编辑并开启新上下文", "Exit edit & start new context")}
          </Button>
        }
      >
        {tr("原会话缺少可续接的原生上下文，可退出编辑并以新上下文继续发送。", "This conversation has no resumable native context. Exit editing to continue in a new context.")}
      </Notice>
    ) : null}
    {unresolved.length > 0 && <Notice tone="unknown" title={tr("重发结果尚未确认", "Resend outcome unconfirmed")}>{unresolved.map(intent =>
      <Button key={intent.requestId} small disabled={busy} onClick={() => void reconcile(intent)}>{tr("按原编号核对", "Check original request ID")}</Button>)}</Notice>}
  </div>;
}

export function ConversationVersionsDialog({conversation, projectId, onClose, onSelected}: {
  conversation: Conversation;
  projectId: string;
  onClose: () => void;
  onSelected: (conversation: Conversation) => void;
}) {
  useChatLocale();
  const versions = useResource('conversation-versions:' + conversation.id,
    signal => read('conversations.branches', {conversation_id: conversation.id}, signal));
  const action = useAction();
  const working = useRef(false);
  const saved = useStore(intents);
  const relevant = conversationEditIntents(saved, conversation.id);
  const unresolved = relevant.filter(intent => intent.error);
  const busy = !!action.busy || relevant.some(intent => !intent.error);
  const actionError = action.error;
  const clearAction = action.clear;
  const reloadVersions = versions.reload;
  useEffect(() => {
    if (actionError?.uncertain && actionError.requestId && !saved.some(intent => intent.requestId === actionError.requestId)) {
      clearAction(); reloadVersions();
    }
  }, [saved, actionError, clearAction, reloadVersions]);
  const close = () => {if (!working.current && !busy) onClose();};
  const finish = (chat: Conversation) => {onSelected(chat); onClose();};
  const select = async (branchId: string) => {
    if (working.current || busy || unresolved.length || action.error?.uncertain) return;
    working.current = true;
    try {
      const chat = await action.run(branchId, async () => {
        const latest = await read('conversations.get', {conversation_id: conversation.id});
        if (latest.branch_id === branchId) return latest;
        return mutate('conversations.branch.select', {conversation_id: latest.id, branch_id: branchId,
          expected_revision: latest.revision}, tr("切换会话版本", "Switch conversation version"), {project_id: projectId});
      });
      if (chat) finish(chat);
    } finally {working.current = false;}
  };
  const reconcile = async (intent: Intent) => {
    if (working.current || busy) return;
    working.current = true;
    try {
      const chat = await action.run('reconcile', async () => {
        await replayIntent(intent);
        return read('conversations.get', {conversation_id: conversation.id});
      });
      if (chat) finish(chat);
    } finally {working.current = false;}
  };
  return <Dialog open lockMinHeight title={tr("会话版本", "Conversation versions")} onClose={close} footer={<Button disabled={busy} onClick={close}>{tr("关闭", "Close")}</Button>}>
    <ErrorNote error={versions.error} onRetry={versions.reload} />
    <ErrorNote error={action.error} onRetry={action.error?.uncertain ? undefined : versions.reload} />
    {versions.loading && !versions.data ? <Loading label={tr("读取版本", "Loading versions")} /> : null}
    <ul className="conversation-version-list" aria-label={tr("会话版本", "Conversation versions")}>{versions.data && orderBranches(versions.data).map((version, index) => {
      const original = version.parent_branch_id == null && version.source_turn_id == null;
      return <li key={version.id}><div className="version-copy"><b>{original ? tr("原始版本", "Original version") : tr("版本 ", "Version ") + (index + 1)}{version.title && !original ? ' · ' + version.title : ''}</b>
        <small>{clock(version.created_at)} · {version.turn_count} {tr("轮", " turns")}</small></div>
        <Button small variant={version.current ? 'quiet' : undefined} busy={action.busy === version.id}
          disabled={version.current || busy || !!unresolved.length || !!action.error?.uncertain}
          onClick={() => void select(version.id)}>{version.current ? tr("当前版本", "Current version") : tr("查看", "View")}</Button></li>;
    })}</ul>
    {unresolved.length > 0 && <Notice tone="unknown" title={tr("版本操作尚未确认", "Version operation unconfirmed")}>{unresolved.map(intent =>
      <Button key={intent.requestId} small disabled={busy} onClick={() => void reconcile(intent)}>{tr("按原编号核对", "Check original request ID")}</Button>)}</Notice>}
  </Dialog>;
}
