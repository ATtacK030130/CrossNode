import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { ApiError, intents, mutate, read, replayIntent, toApiError, type Data, type Intent } from './lib-api.ts';
import { toast, useStore } from './lib-store.ts';
import { Button, Dialog, ErrorNote, Field, Notice, useAction } from './ui-kit.tsx';
import './styles-conversation-lifecycle.css';

export interface ConversationLifecycleChange {
  conversationId: string;
  kind: 'agent';
  revision: number;
  deleted: boolean;
  title?: string;
  archived?: boolean;
}
export interface ConversationActionTarget {
  kind: 'agent';
  routeId: string;
  conversationId: string;
  projectId?: string;
  checkoutId?: string | null;
  title: string;
  archived?: boolean;
}
export type ConversationActionChoice = 'rename' | 'archive' | 'delete';
type Conversation = Data<'conversations.get'>;

export function ConversationActionDialog({ target, choice, onChanged, onClose }: {
  target: ConversationActionTarget;
  choice: ConversationActionChoice;
  onChanged: (change: ConversationLifecycleChange) => void;
  onClose: () => void;
}) {
  useChatLocale();
  const { conversationId, archived = false, checkoutId } = target;
  const [draft, setDraft] = useState(target.title.slice(0, 200));
  const [removeWorktree, setRemoveWorktree] = useState(false);
  const hasBoundWorktree =
    !!checkoutId &&
    checkoutId !== 'primary' &&
    (choice === 'delete' || (choice === 'archive' && !archived));
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (choice === 'rename') {
      nameInput.current?.focus();
      nameInput.current?.select();
    }
  }, [choice]);
  const working = useRef(false);
  const action = useAction();
  const saved = useStore(intents);
  const name = draft.trim();
  const validName = name.length > 0 && name.length <= 200 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name);
  const relevant = saved.filter((intent) => {
    const params = intent.params as { conversation_id?: string };
    return ['conversations.delete', 'conversations.update', 'conversations.archive'].includes(intent.method)
      && params.conversation_id === conversationId;
  });
  const unresolved = relevant.filter((intent) => intent.error);
  const busy = !!action.busy || relevant.some((intent) => !intent.error);
  const actionError = action.error;
  const clearAction = action.clear;
  useEffect(() => {
    if (actionError?.uncertain && actionError.requestId
      && !saved.some(intent => intent.requestId === actionError.requestId)) clearAction();
  }, [saved, actionError, clearAction]);

  const finish = (chat: Conversation, message: string) => {
    onChanged({ conversationId: chat.id, kind: 'agent', revision: chat.revision,
      deleted: chat.deleted, title: chat.title, archived: chat.archived });
    toast(message, 'ok');
    onClose();
  };
  const close = () => { if (!working.current && !busy) onClose(); };
  const confirm = async () => {
    if (working.current || busy || unresolved.length || action.error?.uncertain || (choice === 'rename' && !validName)) return;
    working.current = true;
    try {
      const result = await action.run(choice, async () => {
        const chat = await read('conversations.get', { conversation_id: conversationId });
        if (chat.deleted && choice !== 'delete') throw new ApiError('CONVERSATION_DELETED', tr("会话已被删除。", "This conversation was deleted."), null, false);
        if (choice === 'rename') return mutate('conversations.update',
          { conversation_id: chat.id, expected_revision: chat.revision, title: name }, tr("重命名会话", "Rename conversation"), { project_id: chat.project_id });
        if (chat.deleted) return chat;
        if (choice === 'archive')
          return mutate('conversations.archive', {
            conversation_id: chat.id,
            expected_revision: chat.revision,
            archived: !archived,
          }, archived ? tr("取消归档", "Unarchive conversation") : tr("归档会话", "Archive conversation"), {
            project_id: chat.project_id,
          });
        return mutate('conversations.delete', { conversation_id: chat.id, expected_revision: chat.revision },
          tr("移入回收站", "Move to trash"), { project_id: chat.project_id });
      });
      if (result) {
        if (
          hasBoundWorktree &&
          removeWorktree &&
          checkoutId &&
          checkoutId !== 'primary'
        ) {
          const projectId = result.project_id;
          const cleanup = async (force: boolean): Promise<boolean> => {
            try {
              await mutate(
                'workspaces.remove',
                { project_id: projectId, workspace_id: checkoutId, force, delete_branch: true },
                tr('清理关联工作树', 'Remove linked worktree'),
                { project_id: projectId },
              );
              return true;
            } catch (err) {
              const apiErr = toApiError(err);
              if (!force && apiErr.code === 'VERSION_CONFLICT' && /uncommitted changes/i.test(apiErr.message)) {
                if (
                  window.confirm(
                    tr(
                      '关联的工作树仍有未提交的改动，确认强制删除并丢弃未提交内容吗？',
                      'The linked worktree has uncommitted changes. Force remove and discard them?',
                    ),
                  )
                ) {
                  return cleanup(true);
                }
                return false;
              }
              if (apiErr.code !== 'NOT_FOUND') {
                toast(
                  tr(
                    `会话操作已完成，但工作树暂未删除（${apiErr.message}），可稍后在「环境 → 工作区」手动清理。`,
                    `Conversation updated, but worktree was not removed (${apiErr.message}). Clean it up under Environment → Workspaces.`,
                  ),
                  'bad',
                );
              }
              return false;
            }
          };
          const cleaned = await cleanup(false);
          finish(
            result,
            result.deleted
              ? cleaned
                ? tr('已移入回收站并清理工作树', 'Moved to trash and removed worktree')
                : tr('已移入回收站', 'Moved to trash')
              : cleaned
                ? tr('会话已归档并清理工作树', 'Conversation archived and worktree removed')
                : tr('会话已归档', 'Conversation archived'),
          );
          return;
        }
        finish(result, choice === 'rename' ? tr("会话已重命名", "Conversation renamed") : result.deleted ? tr("已移入回收站", "Moved to trash") : archived ? tr("会话已恢复", "Conversation restored") : tr("会话已归档", "Conversation archived"));
      }
    } finally { working.current = false; }
  };
  const reconcile = async (intent: Intent) => {
    if (working.current || busy) return;
    working.current = true;
    try {
      const result = await action.run('reconcile', () => replayIntent(intent));
      if (!result) return;
      finish(result as Conversation, tr("操作结果已确认", "Operation outcome confirmed"));
    } finally { working.current = false; }
  };
  const label = choice === 'rename' ? tr("重命名", "Rename") : choice === 'delete' ? tr("删除会话", "Delete conversation") : archived ? tr("取消归档", "Unarchive conversation") : tr("归档会话", "Archive conversation");
  return <Dialog open title={choice === 'delete' ? tr("移入回收站？", "Move to trash?") : label} onClose={close} onSubmit={() => void confirm()} footer={<>
    <Button disabled={busy} onClick={close}>{tr("取消", "Cancel")}</Button>
    <Button variant="primary" className={choice === 'delete' ? 'conversation-confirm-delete' : undefined}
      disabled={busy || !!unresolved.length || !!action.error?.uncertain || (choice === 'rename' && !validName)}
      busy={busy} onClick={() => void confirm()}>{choice === 'rename' ? tr("保存", "Save") : choice === 'delete' ? tr("移入回收站", "Move to trash") : label}</Button>
  </>}>
    {choice === 'rename' ? <Field label={tr("会话名称", "Conversation name")}>
      <input ref={nameInput} className="input" autoFocus value={draft} maxLength={200} disabled={busy}
        onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)} />
    </Field> : <>
      <p className="conversation-action-target">{target.title || tr("新会话", "New conversation")}</p>
      <p>{choice === 'delete'
        ? tr("可在回收站中恢复。正在进行的回复会停止，消息和执行记录都会保留。", "You can restore it from Trash. Active replies will stop; messages and execution records are kept.")
        : archived ? tr("恢复后可以继续对话。", "Restore to continue the conversation.") : tr("会话将收进归档列表，之后可以恢复。", "The conversation will be archived and can be restored later.")}</p>
      {hasBoundWorktree ? (
        <label className="nc-worktree-row" style={{ marginTop: 10 }}>
          <input
            type="checkbox"
            checked={removeWorktree}
            disabled={busy}
            onChange={(event) => setRemoveWorktree(event.target.checked)}
          />
          <span className="stack tight" style={{ gap: 2 }}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>
              {tr('同时清理关联的工作树目录与托管分支', 'Also remove linked worktree directory and branch')}
            </span>
            <span className="muted" style={{ fontSize: 12 }}>
              {tr(
                '已带回主目录的改动不受影响；若工作树中仍有未提交改动将再次确认。',
                'Changes already applied to primary are kept; uncommitted worktree edits will ask for confirmation.',
              )}
            </span>
          </span>
        </label>
      ) : null}
    </>}
    {unresolved.length ? <Notice tone="unknown" title={tr("上次操作结果尚未确认", "Previous operation outcome unconfirmed")}>
      {unresolved.map((intent) => <Button key={intent.requestId} small disabled={busy}
        busy={action.busy === 'reconcile'} onClick={() => void reconcile(intent)}>{tr("按原请求核对", "Check original request")}</Button>)}
    </Notice> : null}
    {choice !== 'delete' && action.error?.code === 'CONVERSATION_BUSY' ? <Notice tone="wait" title={tr("会话正在使用中", "Conversation in use")}>
      {tr("请先停止正在进行的回复，或处理尚未确认的结果。", "Stop the current reply or resolve unconfirmed outcomes first.")}</Notice> : action.error?.code === 'VERSION_CONFLICT' ? <Notice tone="wait" title={tr("会话刚有更新", "Conversation updated")}>
      {tr("请确认后再操作一次。", "Review the update and try again.")}</Notice> : <ErrorNote error={action.error} />}
  </Dialog>;
}
