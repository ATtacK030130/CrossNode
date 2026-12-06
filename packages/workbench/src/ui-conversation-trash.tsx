import { t as tr, getLocale, useLocale as useChatLocale } from './lib-i18n.ts';
import { useEffect, useState } from 'react';
import { forgetIntent, intents, mutate, read, type Data } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { ago } from './lib-format.ts';
import { toast } from './lib-store.ts';
import { Button, Dialog, ErrorNote, Loading, Notice, useAction } from './ui-kit.tsx';
import { Icon } from './ui-icons.tsx';
import './styles-conversation-trash.css';

export type ArchiveTab = 'archived' | 'deleted';
type ArchiveItem = Data<'trash.list'>['items'][number];

const PAGE = 50;

function groupOf(value: string | null | undefined) {
  if (!value) return 'earlier';
  const date = new Date(value);
  const now = new Date();
  const start = (item: Date) => new Date(item.getFullYear(), item.getMonth(), item.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : 'earlier';
}

/** Archive and Trash for one project, with one source of truth: `trash.list`. */
export function ConversationArchive({
  projectId,
  projectName,
  tab,
  tabHref,
}: {
  projectId: string;
  projectName: string;
  tab: ArchiveTab;
  tabHref: (tab: ArchiveTab) => string;
}) {
  useChatLocale();
  const [shownTab, setShownTab] = useState(tab);
  const [older, setOlder] = useState<ArchiveItem[]>([]);
  const [end, setEnd] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<ArchiveItem | null>(null);
  const [preview, setPreview] = useState<ArchiveItem | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const action = useAction();
  const more = useAction();

  const counts = useResource('trash-count:' + projectId, (signal) =>
    read('trash.count', { project_id: projectId }, signal),
  );
  const list = useResource('trash:' + projectId + ':' + tab, (signal) =>
    read('trash.list', { project_id: projectId, tab, limit: PAGE }, signal),
  );
  const previewData = useResource(
    preview ? 'archive-preview:' + preview.kind + ':' + preview.id : null,
    (signal) =>
      preview?.kind === 'agent'
        ? read('conversations.messages', { conversation_id: preview.id, limit: 50 }, signal)
        : Promise.resolve([]),
  );
  const resetPaging = () => {
    setOlder([]);
    setCursor(null);
    setEnd(false);
  };
  if (shownTab !== tab) {
    setShownTab(tab);
    resetPaging();
    setPurgeTarget(null);
    setClearOpen(false);
    action.clear();
    more.clear();
  }
  const first = list.data?.items ?? [];
  const visible = [...first, ...older].filter(
    (item, index, items) => items.findIndex((other) => other.kind === item.kind && other.id === item.id) === index,
  );
  const loadMore = () => {
    const next = older.length ? cursor : list.data?.next_cursor ?? null;
    if (!next || more.busy) return;
    void more.run('more', async () => {
      const page = await read('trash.list', {
        project_id: projectId,
        tab,
        limit: PAGE,
        before: next,
      });
      setOlder((previous) => [...previous, ...page.items]);
      setCursor(page.next_cursor);
      if (!page.next_cursor || page.items.length < PAGE) setEnd(true);
    });
  };
  const clearPurgeIntents = (purgedId?: string) => {
    for (const intent of intents.get()) {
      if (purgedId) {
        if (
          intent.method === 'conversations.purge' &&
          (intent.params as { conversation_id?: string } | undefined)?.conversation_id === purgedId
        )
          forgetIntent(intent.requestId);
      } else if (
        (intent.method === 'conversations.purge' ||
          intent.method === 'trash.clear') &&
        (!intent.scope?.project_id || intent.scope.project_id === projectId)
      ) {
        forgetIntent(intent.requestId);
      }
    }
  };
  useEffect(() => {
    if (tab !== 'deleted' || !list.data || list.data.next_cursor) return;
    const activeIds = new Set(list.data.items.map((item) => item.id));
    for (const intent of intents.get()) {
      if (intent.scope?.project_id && intent.scope.project_id !== projectId) continue;
      if (intent.method === 'conversations.purge') {
        const targetId = (intent.params as { conversation_id?: string } | undefined)?.conversation_id;
        if ((targetId && !activeIds.has(targetId)) || intent.error?.code === 'CONVERSATION_BUSY')
          forgetIntent(intent.requestId);
      }
    }
  }, [tab, list.data, projectId]);
  const settled = (item: ArchiveItem) => {
    setOlder((previous) => previous.filter((other) => other.kind !== item.kind || other.id !== item.id));
    action.clear();
    counts.reload();
    list.reload();
  };

  const restore = async (item: ArchiveItem) => {
    const result = await action.run('restore:' + item.kind + ':' + item.id, async () => {
      const chat = await read('conversations.get', { conversation_id: item.id });
      return chat.deleted
        ? mutate(
            'conversations.restore',
            { conversation_id: item.id, expected_revision: chat.revision },
            tr('恢复会话 ', 'Restore conversation ') + chat.title,
            { project_id: projectId },
          )
        : chat;
    });
    if (!result) return;
    const archived = !!(result as { archived?: boolean }).archived;
    toast(archived ? tr('已恢复到归档', 'Restored to archive') : tr('已恢复', 'Restored'), 'ok');
    settled(item);
  };

  const unarchive = async (item: ArchiveItem) => {
    const result = await action.run('unarchive:' + item.kind + ':' + item.id, async () => {
      const chat = await read('conversations.get', { conversation_id: item.id });
      return mutate(
        'conversations.archive',
        { conversation_id: item.id, expected_revision: chat.revision, archived: false },
        tr('取消归档 ', 'Unarchive conversation ') + chat.title,
        { project_id: projectId },
      );
    });
    if (!result) return;
    toast(tr('已取消归档', 'Unarchived'), 'ok');
    settled(item);
  };

  const purge = async (item: ArchiveItem) => {
    const result = await action.run('purge:' + item.kind + ':' + item.id, async () => {
      const chat = await read('conversations.get', { conversation_id: item.id });
      return mutate(
        'conversations.purge',
        { conversation_id: item.id, expected_revision: chat.revision },
        tr('永久删除会话', 'Delete conversation permanently'),
        { project_id: projectId },
      );
    });
    if (!result) return;
    clearPurgeIntents(item.id);
    setPurgeTarget(null);
    toast(tr('已永久删除', 'Deleted permanently'), 'ok');
    settled(item);
  };

  const clearAll = async () => {
    const result = await action.run('clear', () =>
      mutate('trash.clear', { project_id: projectId }, tr('清空回收站', 'Empty Trash'), {
        project_id: projectId,
      }),
    );
    if (!result) return;
    setClearOpen(false);
    resetPaging();
    action.clear();
    counts.reload();
    list.reload();
    if (result.remaining === 0) {
      clearPurgeIntents();
      toast(tr('回收站已清空', 'Trash emptied'), 'ok');
    } else
      toast(
        tr('已删除 ', 'Deleted ') +
          result.deleted +
          tr(' 个，仍有 ', '; ') +
          result.remaining +
          tr(' 个未删除', ' remain'),
        'bad',
      );
  };

  const groups = { today: tr('今天', 'Today'), yesterday: tr('昨天', 'Yesterday'), earlier: tr('更早', 'Earlier') };
  const previewTurns = (previewData.data ?? []) as Data<'conversations.messages'>;
  const items = tab === 'deleted' ? visible : visible.filter((item) => !item.deleted_at);
  const busy = !!action.busy || !!more.busy;
  const stamp = (item: ArchiveItem) => (tab === 'deleted' ? item.deleted_at : item.archived_at);
  const tabs: Array<{ id: ArchiveTab; label: string; count: number | undefined }> = [
    { id: 'archived', label: tr('已归档', 'Archived'), count: counts.data?.archived },
    { id: 'deleted', label: tr('回收站', 'Trash'), count: counts.data?.deleted },
  ];

  return (
    <section className="archive-card" aria-label={tr('归档与回收站', 'Archive and Trash')}>
      <div className="archive-toolbar">
        <div className="archive-toolbar-left">
          <nav className="archive-nav" aria-label={tr('归档与回收站', 'Archive and Trash')}>
            {tabs.map((item) => (
              <a key={item.id} href={tabHref(item.id)} aria-current={tab === item.id ? 'page' : undefined}>
                <span>{item.label}</span>
                <span className="archive-count">{item.count ?? '–'}</span>
              </a>
            ))}
          </nav>
          <span className="archive-project-chip">{projectName}</span>
        </div>
        <div className="archive-toolbar-right">
          <span className="archive-note">
            {tab === 'deleted'
              ? tr('不会自动清除，永久删除不影响项目源码文件。', 'Not cleared automatically. Permanent deletion leaves project files untouched.')
              : tr('不在主会话列表显示，取消归档后可继续对话。', 'Hidden from the main list. Unarchive a chat to continue it.')}
          </span>
          {tab === 'deleted' && (counts.data?.deleted ?? 0) > 0 ? (
            <Button small variant="quiet" icon="trash" className="archive-clear-btn" disabled={busy} onClick={() => setClearOpen(true)}>
              {tr('清空回收站', 'Empty Trash')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="archive-main">
        <ErrorNote error={counts.error} onRetry={counts.reload} />
        <ErrorNote error={list.error} onRetry={list.reload} />
        <ErrorNote error={action.error} />
        {list.loading && !list.data ? (
          <div className="archive-pad">
            <Loading label={tr('读取归档与回收站', 'Loading archive and Trash')} />
          </div>
        ) : !items.length && !list.error ? (
          <div className="archive-empty">
            <span className="archive-empty-icon" aria-hidden="true">
              <Icon name={tab === 'deleted' ? 'trash' : 'archive'} size={20} />
            </span>
            <b>{tab === 'deleted' ? tr('回收站是空的', 'Trash is empty') : tr('还没有归档会话', 'No archived conversations')}</b>
            <span>
              {tab === 'deleted'
                ? tr('删除的对话会暂存在此，可随时恢复或彻底移除。', 'Deleted conversations appear here until restored or permanently removed.')
                : tr('在会话菜单中选择「归档」，即可把阶段性完成的对话收纳到这里。', 'Archive finished conversations from the chat menu to keep your sidebar tidy.')}
            </span>
          </div>
        ) : (
          <ul className="archive-list" aria-label={tab === 'deleted' ? tr('已删除的会话', 'Deleted conversations') : tr('已归档的会话', 'Archived conversations')}>
            {items.map((item, index) => {
              const when = stamp(item);
              const group = groupOf(when);
              const previous = index > 0 ? groupOf(stamp(items[index - 1])) : null;
              return (
                <li key={item.kind + ':' + item.id}>
                  {group !== previous ? <div className="archive-group">{groups[group]}</div> : null}
                  <div className="archive-row">
                    <button
                      type="button"
                      className="archive-title"
                      data-untitled={item.title ? undefined : 'true'}
                      title={item.title || undefined}
                      onClick={() => setPreview(item)}
                    >
                      {item.title || tr('新会话', 'New conversation')}
                    </button>
                    <span className="archive-meta">
                      <span className="archive-agent">{item.agent_name}</span>
                      <span className="archive-time" title={when ? new Date(when).toLocaleString(getLocale()) : undefined}>{ago(when)}</span>
                    </span>
                    <span className="archive-actions">
                      {tab === 'deleted' ? (
                        <>
                          <button type="button" className="archive-action" disabled={busy} onClick={() => void restore(item)}>
                            {tr('恢复', 'Restore')}
                          </button>
                          <button
                            type="button"
                            className="archive-delete"
                            disabled={busy}
                            aria-label={tr('永久删除', 'Delete permanently')}
                            title={tr('永久删除', 'Delete permanently')}
                            onClick={() => setPurgeTarget(item)}
                          >
                            <Icon name="trash" size={15} />
                          </button>
                        </>
                      ) : (
                        <button type="button" className="archive-action" disabled={busy} onClick={() => void unarchive(item)}>
                          {tr('取消归档', 'Unarchive')}
                        </button>
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {!end && (list.data?.next_cursor || older.length) ? (
          <div className="archive-more-wrap">
            <button type="button" className="archive-more" disabled={busy} onClick={loadMore}>
              {more.busy ? tr('正在读取…', 'Loading…') : tr('加载更早的会话', 'Load earlier conversations')}
            </button>
          </div>
        ) : null}
        {more.error?.code === 'INVALID_CURSOR' ? (
          <div className="archive-pad">
            <Notice tone="wait" title={tr('列表已变化', 'The list changed')}>
              <Button small onClick={() => { resetPaging(); more.clear(); list.reload(); }}>
                {tr('重新读取', 'Reload')}
              </Button>
            </Notice>
          </div>
        ) : (
          <ErrorNote error={more.error} onRetry={loadMore} />
        )}
      </div>

      <Dialog
        open={!!preview}
        layout="fixed"
        height="md"
        title={preview ? preview.title || tr('新会话', 'New conversation') : ''}
        onClose={() => { if (!action.busy) setPreview(null); }}
        footer={
          <>
            <Button disabled={!!action.busy} onClick={() => setPreview(null)}>{tr('关闭', 'Close')}</Button>
            {preview ? (
              <Button
                variant="primary"
                disabled={!!action.busy}
                onClick={() => {
                  if (tab === 'deleted') void restore(preview);
                  else void unarchive(preview);
                  setPreview(null);
                }}
              >
                {tab === 'deleted' ? tr('恢复', 'Restore') : tr('取消归档', 'Unarchive')}
              </Button>
            ) : null}
            {preview && tab === 'deleted' ? (
              <Button
                variant="danger"
                disabled={!!action.busy}
                onClick={() => {
                  setPurgeTarget(preview);
                  setPreview(null);
                }}
              >
                {tr('永久删除', 'Delete permanently')}
              </Button>
            ) : null}
          </>
        }
      >
        <p className="archive-preview-state">
          {tab === 'deleted' ? tr('此会话在回收站中。', 'This conversation is in Trash.') : tr('此会话已归档。', 'This conversation is archived.')}
        </p>
        {previewData.loading ? (
          <Loading label={tr('读取会话', 'Loading conversation')} />
        ) : previewData.error ? (
          <ErrorNote error={previewData.error} onRetry={previewData.reload} />
        ) : !previewTurns.length ? (
          <p className="archive-preview-empty">{tr('没有可显示的消息。', 'No messages to show.')}</p>
        ) : (
          <div className="archive-preview-log">
            {previewTurns.flatMap((turn) => [
              turn.text ? <div key={turn.id + ':user'} className="archive-preview-message" data-role="user">{turn.text}</div> : null,
              turn.assistant_text ? <div key={turn.id + ':agent'} className="archive-preview-message" data-role="agent">{turn.assistant_text}</div> : null,
            ])}
          </div>
        )}
      </Dialog>

      <Dialog
        open={!!purgeTarget}
        title={purgeTarget ? tr('永久删除“', 'Delete “') + (purgeTarget.title || tr('新会话', 'New conversation')) + tr('”？', '” permanently?') : ''}
        onClose={() => { if (!action.busy) setPurgeTarget(null); }}
        footer={
          <>
            <Button autoFocus disabled={!!action.busy} onClick={() => setPurgeTarget(null)}>{tr('取消', 'Cancel')}</Button>
            <Button variant="danger" busy={action.busy === 'purge:' + (purgeTarget ? purgeTarget.kind + ':' + purgeTarget.id : '')} disabled={!!action.busy} onClick={() => purgeTarget && void purge(purgeTarget)}>
              {tr('永久删除', 'Delete permanently')}
            </Button>
          </>
        }
      >
        <p className="archive-confirm">
          {tr('这个会话的消息和执行记录会被删除，无法恢复。项目文件、Agent 已执行的操作不受影响，基于它创建的分支也会保留。', 'This conversation’s messages and execution records will be deleted permanently. Project files and actions already taken by the Agent are not affected; conversations branched from it are kept.')}
        </p>
        <p className="archive-confirm">{tr('Agent 自身保存的原生会话文件不会被删除。', 'The Agent’s own native session files are not deleted.')}</p>
      </Dialog>

      <Dialog
        open={clearOpen}
        title={tr('永久删除回收站中的全部会话？', 'Delete every conversation in Trash?')}
        onClose={() => { if (!action.busy) setClearOpen(false); }}
        footer={
          <>
            <Button autoFocus disabled={!!action.busy} onClick={() => setClearOpen(false)}>{tr('取消', 'Cancel')}</Button>
            <Button variant="danger" busy={action.busy === 'clear'} disabled={!!action.busy} onClick={() => void clearAll()}>
              {tr('永久删除', 'Delete permanently')}
            </Button>
          </>
        }
      >
        <p className="archive-confirm">
          {tr('这些会话的消息和执行记录会被删除，无法恢复。正在使用的会话会被跳过，项目文件不受影响。', 'Their messages and execution records will be deleted permanently. Conversations in use are skipped, and project files are not affected.')}
        </p>
      </Dialog>
    </section>
  );
}
