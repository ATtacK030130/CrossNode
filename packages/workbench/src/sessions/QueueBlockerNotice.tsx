import { t as tr } from '../lib-i18n.ts';
import { mutate } from '../lib-api.ts';
import { href } from '../lib-hooks.ts';
import { describeQueueBlocker, queueWaitLabel, type QueueScheduling } from '../lib-connections.ts';
import { Button, ErrorNote, Notice, useAction } from '../ui-kit.tsx';

/**
 * Explains which conversation keeps a queued turn waiting and offers the
 * owner-level escape hatches: open it, stop it, or (only when its outcome is
 * unknown) explicitly release the workspace lease it still holds.
 */
export function QueueBlockerNotice({
  scheduling,
  projectId,
  currentConversationId,
  fallbackTitle,
  onChanged,
}: {
  scheduling: QueueScheduling;
  projectId: string;
  currentConversationId?: string | null;
  /** When set, a queued turn without a known blocker still renders this generic title. */
  fallbackTitle?: string;
  onChanged?: () => void;
}) {
  const action = useAction();
  if (scheduling?.state !== 'queued') return null;
  const view = describeQueueBlocker(scheduling);
  if (!view) return fallbackTitle ? <Notice tone="wait" title={queueWaitLabel(scheduling, fallbackTitle)} /> : null;
  const blocker = scheduling.blocker!;
  const openHref =
    blocker.conversation_id && blocker.conversation_id !== currentConversationId
      ? href({ project: projectId, view: 'sessions', item: blocker.conversation_id })
      : blocker.owner_kind === 'session' && !blocker.conversation_id
        ? href({ project: projectId, view: 'executions', item: blocker.owner_id })
        : null;
  const stop = () => {
    void action
      .run(
        'stop',
        (): Promise<unknown> =>
          blocker.conversation_id
            ? mutate(
                'conversations.cancel',
                { conversation_id: blocker.conversation_id },
                tr('停止占用工作区的会话', 'Stop the conversation holding the workspace'),
                { project_id: projectId },
              )
            : mutate(
                'sessions.cancel',
                { session_id: blocker.owner_id },
                tr('停止占用工作区的会话', 'Stop the conversation holding the workspace'),
                { project_id: projectId },
              ),
        tr('已请求停止，对方结束后这里会自动开始', 'Stop requested; this turn starts once it ends'),
      )
      .then(() => onChanged?.());
  };
  const reconcile = () => {
    if (
      !confirm(
        tr(
          '确认占用工作区的进程已经停止，并手动释放工作区？如果它仍在写文件，可能与新的会话冲突。',
          'Confirm the process holding this workspace has stopped and release it? If it is still writing files it may conflict with the new turn.',
        ),
      )
    )
      return;
    void action
      .run(
        'reconcile',
        () =>
          mutate(
            'workspaces.leases.reconcile',
            {
              project_id: projectId,
              checkout_id: blocker.checkout_id!,
              note: 'Owner released the workspace from the queued conversation (holder ' + blocker.owner_id + ').',
            },
            tr('释放工作区', 'Release workspace'),
            { project_id: projectId },
          ),
        tr('工作区已释放', 'Workspace released'),
      )
      .then(() => onChanged?.());
  };
  return (
    <div className="stack" data-queue-blocker={blocker.owner_id}>
      <Notice
        tone="wait"
        title={queueWaitLabel(scheduling, fallbackTitle ?? tr('等待资源', 'Waiting for resources'))}
        detail={view.detail}
        action={
          <div className="row wrap-row">
            {openHref ? (
              <a className="btn sm" href={openHref}>
                {tr('查看对方', 'Open it')}
              </a>
            ) : null}
            {view.canStop ? (
              <Button small variant="danger" icon="stop" busy={action.busy === 'stop'} onClick={stop}>
                {tr('停止对方', 'Stop it')}
              </Button>
            ) : null}
            {view.canReconcile ? (
              <Button small variant="danger" busy={action.busy === 'reconcile'} onClick={reconcile}>
                {tr('确认并释放', 'Confirm and release')}
              </Button>
            ) : null}
          </div>
        }
      />
      <ErrorNote error={action.error} />
    </div>
  );
}
