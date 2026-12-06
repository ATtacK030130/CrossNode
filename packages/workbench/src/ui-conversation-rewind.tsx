import { useEffect, useRef, useState } from 'react';
import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { ApiError, intents, mutate, newId, ownerToolMutation, read, replayIntent, toApiError, type Data, type Intent } from './lib-api.ts';
import { pendingRestoreIntent } from './lib-changes-card.ts';
import { useResource } from './lib-hooks.ts';
import { Button, Dialog, ErrorNote, Notice } from './ui-kit.tsx';
import { Select } from './ui-select.tsx';
import { DiffStats } from './ui-steps.tsx';
import './styles-conversation-rewind.css';

type Conversation = Data<'conversations.get'>;
type Turn = Data<'conversations.messages'>[number];
export type RewindMode = 'both' | 'conversation' | 'code';

/** An unconfirmed rewind of this message, kept so a retry replays the exact original request. */
export function pendingRewindIntent(saved: readonly Intent[], conversationId: string, turnId: string) {
  return saved.find(intent => intent.method === 'conversations.rewind'
    && (intent.params as { conversation_id?: string; turn_id?: string }).conversation_id === conversationId
    && (intent.params as { turn_id?: string }).turn_id === turnId);
}

/**
 * Rewind, as in Claude Code: take a message and everything after it out of the
 * conversation, optionally undoing the file writes those turns made.
 *
 * - Conversation: a new version ending before the message (the original stays under
 *   Versions; the next message cuts the native context at the same point as an edit).
 * - Code: undo each recorded Crossnode write, newest first. Edits made by shell
 *   commands or provider-native tools are not tracked as undoable writes.
 *
 * Code is restored first, so a failed undo leaves the conversation untouched.
 */
export function ConversationRewindDialog({ conversation, turn, projectId, onClose, onDone }: {
  conversation: Conversation;
  turn: Turn;
  projectId: string;
  onClose: () => void;
  onDone: (result: { mode: RewindMode; conversation: Conversation | null }) => void;
}) {
  useChatLocale();
  const preview = useResource('rewind-preview:' + conversation.id + ':' + turn.id,
    signal => read('conversations.rewind_preview', { conversation_id: conversation.id, turn_id: turn.id }, signal));
  const data = preview.data;
  const restorable = data?.restore_operation_ids ?? [];
  const files = data?.changes?.files ?? [];
  const openFiles = files.filter(file => !file.restored);
  const untracked = openFiles.filter(file => !file.restorable);
  const [chosen, setChosen] = useState<RewindMode | null>(null);
  const conversationAllowed = !data || data.allowed;
  const defaultMode: RewindMode = restorable.length
    ? (conversationAllowed ? 'both' : 'code')
    : 'conversation';
  const mode: RewindMode = chosen ?? defaultMode;
  const withCode = mode !== 'conversation';
  const withConversation = mode !== 'code';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [undone, setUndone] = useState<Set<string>>(() => new Set());
  const lock = useRef(false);
  const conversationBlocked = withConversation && !!data && !data.allowed;
  const nothingToRestore = mode === 'code' && !restorable.length;
  // Open once the preview is in, so the dialog appears at its final size instead of
  // growing (and re-centring) a moment later. A slow preview still opens after a short
  // wait, with a placeholder of the same height.
  const [shown, setShown] = useState(false);
  const settled = !!data || !!preview.error;
  useEffect(() => {
    if (shown) return;
    if (settled) { setShown(true); return; }
    const timer = window.setTimeout(() => setShown(true), 260);
    return () => window.clearTimeout(timer);
  }, [settled, shown]);

  const run = async () => {
    if (lock.current || !data || conversationBlocked || nothingToRestore) return;
    lock.current = true; setBusy(true); setError(undefined);
    try {
      if (withCode) {
        for (const operationId of restorable) {
          if (undone.has(operationId)) continue;
          // An unconfirmed undo is replayed with its original idempotency key, never re-issued.
          const pending = pendingRestoreIntent(intents.get(), projectId, operationId);
          const result = pending ? await replayIntent(pending)
            : await ownerToolMutation(projectId, 'changes_restore', { operation_id: operationId, idempotency_key: newId('restore-change') },
              tr('回退时撤销文件写入', 'Undo file write while rewinding'));
          const operation = (result as { data?: { status?: string; result?: { error?: { code?: string; message?: string } } } }).data;
          if (operation?.status !== 'succeeded') {
            const failure = operation?.result?.error;
            throw new ApiError(failure?.code ?? 'RESTORE_FAILED', failure?.code === 'VERSION_CONFLICT'
              ? tr('有文件在之后又被修改过，已保留当前内容，对话没有回退。', 'A file was edited again later. Its current content was kept and the conversation was not rewound.')
              : failure?.message ?? tr('文件撤销未完成，对话没有回退。请查看操作记录。', 'File undo did not finish, so the conversation was not rewound. Check the operation record.'), null, false);
          }
          setUndone(current => new Set(current).add(operationId));
        }
      }
      let chat: Conversation | null = null;
      if (withConversation) {
        const pending = pendingRewindIntent(intents.get(), conversation.id, turn.id);
        if (pending) {
          await replayIntent(pending);
          chat = await read('conversations.get', { conversation_id: conversation.id });
        } else {
          const latest = await read('conversations.get', { conversation_id: conversation.id });
          chat = await mutate('conversations.rewind', { conversation_id: latest.id, turn_id: turn.id,
            expected_revision: latest.revision }, tr('回退到此消息', 'Rewind to this message'), { project_id: projectId });
        }
      }
      onDone({ mode, conversation: chat });
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : toApiError(caught, null, true));
      preview.reload();
    } finally { lock.current = false; setBusy(false); }
  };

  const text = turn.text.trim();
  return <Dialog open={shown} lockMinHeight title={tr('回退到这条消息？', 'Rewind to this message?')} onClose={() => { if (!busy) onClose(); }}
    className="rewind-dialog"
    footer={<>
      <Button variant="quiet" disabled={busy} onClick={onClose}>{tr('取消', 'Cancel')}</Button>
      <Button variant="primary" busy={busy} disabled={!data || conversationBlocked || nothingToRestore}
        onClick={() => void run()}>{error?.uncertain ? tr('按原请求核对', 'Check original request') : tr('回退', 'Rewind')}</Button>
    </>}>
    <div className="rewind-quote">{text
      ? <p>{text.length > 280 ? text.slice(0, 280) + '…' : text}</p>
      : <p className="rewind-quote-muted">{tr('（仅附件）', '(Attachments only)')}</p>}
      {turn.attachments.length > 0 && <small>{turn.attachments.length} {tr('个附件', turn.attachments.length === 1 ? ' attachment' : ' attachments')}</small>}
    </div>
    <label className="rewind-field">
      <span>{tr('还原', 'Restore')}</span>
      <Select
        value={mode}
        disabled={busy || !data || (!conversationAllowed && !restorable.length)}
        onChange={event => setChosen(event.target.value as RewindMode)}
      >
        <option value="both" disabled={!restorable.length || !conversationAllowed}>{tr('代码和对话', 'Code and conversation')}</option>
        <option value="conversation" disabled={!conversationAllowed && restorable.length > 0}>{tr('仅对话', 'Conversation only')}</option>
        <option value="code" disabled={!restorable.length}>{tr('仅代码', 'Code only')}</option>
      </Select>
    </label>
    <div className="rewind-dynamic">
    {!data && !preview.error ? <div className="rewind-summary" aria-busy="true">
      <p className="rewind-files"><span className="rewind-skeleton" style={{ width: '42%' }} /></p>
      <p className="rewind-note"><span className="rewind-skeleton" style={{ width: '88%' }} /></p>
    </div> : null}
    {data && <div className="rewind-summary">
      {openFiles.length ? <p className="rewind-files">
        <span>{openFiles.length} {tr('个文件', openFiles.length === 1 ? ' file' : ' files')}</span>
        <span aria-hidden="true">·</span>
        <DiffStats additions={data.changes?.additions ?? null} deletions={data.changes?.deletions ?? null} />
      </p> : <p className="rewind-files rewind-quote-muted">{tr('这些消息没有记录到文件修改。', 'No file changes were recorded for these messages.')}</p>}
      {!conversationBlocked && <p className="rewind-note">{withCode
        ? tr('通过 shell 命令所做的修改不会还原，Git 提交保持不变。', 'Changes made through shell commands aren’t reverted. Commits stay in place.')
        : tr('文件保持当前内容，只回退对话。', 'Files keep their current content; only the conversation rewinds.')}
        {withCode && untracked.length > 0 ? ' ' + tr('其中 ', 'Of these, ') + untracked.length
          + tr(' 个文件由 Agent 原生工具修改，无法自动还原。', untracked.length === 1 ? ' file was edited by the agent’s native tools and can’t be restored automatically.' : ' files were edited by the agent’s native tools and can’t be restored automatically.') : null}
        {withConversation ? ' ' + tr('原对话可在「会话版本」中找回。', 'The original stays under Versions.') : null}</p>}
      {data.changes_error ? <p className="rewind-note">{tr('暂时读不到文件改动：', 'File changes are unavailable: ') + data.changes_error}</p> : null}
    </div>}
    {data && !data.allowed && <Notice tone="wait" title={data.message ?? tr('这条消息暂时无法回退。', 'This message cannot be rewound right now.')} />}
    {undone.size > 0 && error && <Notice tone="wait" title={tr('已撤销 ', 'Undid ') + undone.size + tr(' 次写入，其余未完成。', undone.size === 1 ? ' write; the rest did not finish.' : ' writes; the rest did not finish.')} />}
    <ErrorNote error={preview.error} onRetry={preview.reload} />
    <ErrorNote error={error} />
    </div>
  </Dialog>;
}
