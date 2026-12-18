import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { mutate, read, toApiError, type Data } from '../lib-api.ts';
import { t as tr, useLocale } from '../lib-i18n.ts';
import { Button, Dialog } from '../ui-kit.tsx';
import { Icon } from '../ui-icons.tsx';
import type { ConversationLifecycleChange } from '../ui-conversation-actions.tsx';

/** One picked row. Titles are read from the row at pick time for the delete confirmation. */
export type SelectedConversation = { projectId: string; title: string };
export type FolderSelectState = 'none' | 'some' | 'all';

const ROW = '[data-conversation-id][data-project-id]';

function rowTitle(row: Element) {
  return (row.querySelector('.top')?.textContent ?? '').trim();
}

/**
 * Multi-select for the conversation sidebar. Rows morph in place (provider mark -> checkbox of the
 * same size), so entering the mode never moves the list. Rows identify themselves with
 * data-conversation-id and data-project-id; the order for Shift ranges is the on-screen order.
 */
export function useSidebarSelection(container: () => HTMLElement | null) {
  const [active, setActive] = useState(false);
  const [picked, setPicked] = useState(() => new Map<string, SelectedConversation>());
  const anchor = useRef<string | null>(null);
  const enter = useCallback(() => setActive(true), []);
  const exit = useCallback(() => {
    setActive(false);
    setPicked(new Map());
    anchor.current = null;
  }, []);
  const rowsOnScreen = () => [...(container()?.querySelectorAll<HTMLElement>(ROW) ?? [])];
  const toggle = (id: string, projectId: string, title = '') => {
    setActive(true);
    anchor.current = id;
    setPicked((previous) => {
      const next = new Map(previous);
      if (next.has(id)) next.delete(id);
      else next.set(id, { projectId, title });
      return next;
    });
  };
  const range = (id: string, projectId: string, title = '') => {
    const rows = rowsOnScreen();
    const from = rows.findIndex((row) => row.dataset.conversationId === anchor.current);
    const to = rows.findIndex((row) => row.dataset.conversationId === id);
    if (from < 0 || to < 0) return toggle(id, projectId, title);
    setActive(true);
    setPicked((previous) => {
      const next = new Map(previous);
      for (const row of rows.slice(Math.min(from, to), Math.max(from, to) + 1))
        next.set(row.dataset.conversationId!, { projectId: row.dataset.projectId!, title: rowTitle(row) });
      return next;
    });
  };
  /** Handles a row click; returns true when the click was a selection gesture. */
  const click = (event: ReactMouseEvent<HTMLElement>, projectId: string, id: string) => {
    const gesture = event.ctrlKey || event.metaKey || event.shiftKey;
    if (!active && !gesture) return false;
    event.preventDefault();
    const title = rowTitle(event.currentTarget);
    if (event.shiftKey && anchor.current) range(id, projectId, title);
    else toggle(id, projectId, title);
    return true;
  };
  const setFolder = (projectId: string, on: boolean) => {
    const rows = rowsOnScreen().filter((row) => row.dataset.projectId === projectId);
    setPicked((previous) => {
      const next = new Map(previous);
      for (const row of rows) {
        if (on) next.set(row.dataset.conversationId!, { projectId, title: rowTitle(row) });
        else next.delete(row.dataset.conversationId!);
      }
      return next;
    });
  };
  const selectAllOnScreen = () => {
    setPicked((previous) => {
      const next = new Map(previous);
      for (const row of rowsOnScreen())
        next.set(row.dataset.conversationId!, { projectId: row.dataset.projectId!, title: rowTitle(row) });
      return next;
    });
  };
  const keep = (ids: Iterable<string>) => {
    const wanted = new Set(ids);
    setPicked((previous) => new Map([...previous].filter(([id]) => wanted.has(id))));
  };
  // Esc leaves the mode; Ctrl/Cmd+A picks every row on screen. Dialogs keep their own keys.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        exit();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest('input, textarea, [contenteditable="true"]')) return;
        event.preventDefault();
        selectAllOnScreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  /** Per-folder checkbox state and how many picked rows are still working, read from what is on screen. */
  const [screen, setScreen] = useState<{ folders: Record<string, FolderSelectState>; working: number }>({
    folders: {},
    working: 0,
  });
  useEffect(() => {
    if (!active) return;
    const rows = rowsOnScreen();
    const totals = new Map<string, { all: number; on: number }>();
    let working = 0;
    for (const row of rows) {
      const projectId = row.dataset.projectId!;
      const total = totals.get(projectId) ?? { all: 0, on: 0 };
      total.all++;
      if (picked.has(row.dataset.conversationId!)) {
        total.on++;
        if (row.querySelector('.cs-slot[data-state="working"], .cs-slot[data-state="finishing"]')) working++;
      }
      totals.set(projectId, total);
    }
    const folders: Record<string, FolderSelectState> = {};
    for (const [projectId, total] of totals)
      folders[projectId] = total.on === 0 ? 'none' : total.on === total.all ? 'all' : 'some';
    setScreen((previous) =>
      previous.working === working && JSON.stringify(previous.folders) === JSON.stringify(folders)
        ? previous
        : { folders, working },
    );
  });
  return {
    active,
    picked,
    isPicked: (id: string) => picked.has(id),
    enter,
    exit,
    toggle,
    click,
    setFolder,
    keep,
    folderState: (projectId: string): FolderSelectState => screen.folders[projectId] ?? 'none',
    workingCount: screen.working,
  };
}
export type SidebarSelection = ReturnType<typeof useSidebarSelection>;

/** Same 14px footprint as the provider mark it replaces. */
export function SelectBox({ state }: { state: FolderSelectState | boolean }) {
  const on = state === true || state === 'all';
  const mixed = state === 'some';
  return (
    <span className="chat-select-box" data-on={on ? '1' : mixed ? 'mixed' : undefined} aria-hidden="true">
      {on ? (
        <svg viewBox="0 0 10 10"><path d="M2.2 5.3 4.2 7.3 7.9 3" /></svg>
      ) : mixed ? (
        <svg viewBox="0 0 10 10"><path d="M2.5 5h5" /></svg>
      ) : null}
    </span>
  );
}

type Outcome = { done: string[]; skipped: number; failed: Map<string, string> };

async function runEach(
  ids: [string, SelectedConversation][],
  apply: (chat: Data<'conversations.get'>) => Promise<unknown>,
  report: (change: ConversationLifecycleChange) => void,
  progress: (count: number) => void,
): Promise<Outcome> {
  const outcome: Outcome = { done: [], skipped: 0, failed: new Map() };
  let count = 0;
  for (const [id] of ids) {
    try {
      // Read each item right before acting: its own revision and run state, never a stale list copy.
      const chat = await read('conversations.get', { conversation_id: id });
      if (chat.deleted) {
        outcome.done.push(id);
        continue;
      }
      if (chat.active_session_id && !chat.response_completed_at) {
        outcome.skipped++;
        continue;
      }
      const result = (await apply(chat)) as typeof chat;
      report({
        conversationId: result.id,
        kind: 'agent',
        revision: result.revision,
        deleted: result.deleted,
        title: result.title,
        archived: result.archived,
      });
      outcome.done.push(id);
    } catch (error) {
      outcome.failed.set(id, toApiError(error).message);
    } finally {
      progress(++count);
    }
  }
  return outcome;
}

/**
 * The action bar takes the place of the rail footer while picking. After archiving it turns into
 * a result bar with Undo for a few seconds; delete keeps a confirmation and is restorable from Trash.
 */
export function SelectionBar({
  selection,
  onChanged,
  onSettled,
}: {
  selection: SidebarSelection;
  onChanged: (change: ConversationLifecycleChange) => void;
  onSettled: () => void;
}) {
  useLocale();
  const [busy, setBusy] = useState<null | { verb: 'archive' | 'delete' | 'undo'; done: number; total: number }>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [result, setResult] = useState<null | { text: string; undo?: [string, SelectedConversation][] }>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 6000);
    return () => clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (selection.active) setResult(null);
  }, [selection.active]);
  const count = selection.picked.size;
  const run = async (verb: 'archive' | 'delete') => {
    const items = [...selection.picked];
    if (!items.length || busy) return;
    setNote(null);
    setBusy({ verb, done: 0, total: items.length });
    const outcome = await runEach(
      items,
      (chat) =>
        verb === 'archive'
          ? mutate('conversations.archive', { conversation_id: chat.id, expected_revision: chat.revision, archived: true },
              tr('归档会话', 'Archive conversation'), { project_id: chat.project_id })
          : mutate('conversations.delete', { conversation_id: chat.id, expected_revision: chat.revision },
              tr('移入回收站', 'Move to trash'), { project_id: chat.project_id }),
      onChanged,
      (done) => setBusy({ verb, done, total: items.length }),
    );
    setBusy(null);
    onSettled();
    const doneSet = new Set(outcome.done);
    const verbText = verb === 'archive' ? tr('已归档', 'Archived') : tr('已移入回收站', 'Moved to trash');
    const parts = [tr('{0} {1} 个会话', '{0} {1}', { 0: verbText, 1: outcome.done.length })];
    if (outcome.skipped) parts.push(tr('跳过 {0} 个进行中', 'skipped {0} running', { 0: outcome.skipped }));
    if (outcome.failed.size) {
      // Failed rows stay picked so they can be retried; the reason is shown in the bar.
      selection.keep(outcome.failed.keys());
      const reason = [...outcome.failed.values()][0];
      setNote(tr('{0} 个没有处理：{1}', '{0} not done: {1}', { 0: outcome.failed.size, 1: reason }));
      return;
    }
    selection.exit();
    setResult({
      text: parts.join(' · '),
      undo: verb === 'archive' && outcome.done.length ? items.filter(([id]) => doneSet.has(id)) : undefined,
    });
  };
  const undo = async () => {
    const items = result?.undo;
    if (!items || busy) return;
    setBusy({ verb: 'undo', done: 0, total: items.length });
    const outcome = await runEach(
      items,
      (chat) =>
        mutate('conversations.archive', { conversation_id: chat.id, expected_revision: chat.revision, archived: false },
          tr('取消归档', 'Unarchive conversation'), { project_id: chat.project_id }),
      onChanged,
      (done) => setBusy({ verb: 'undo', done, total: items.length }),
    );
    setBusy(null);
    onSettled();
    setResult({
      text: outcome.failed.size
        ? tr('{0} 个没能撤销，可在「已归档」里恢复', '{0} could not be undone; restore them from Archived', { 0: outcome.failed.size })
        : tr('已撤销归档', 'Archive undone'),
    });
  };

  if (!selection.active && !result) return null;
  if (!selection.active && result)
    return (
      <div className="chat-select-bar" data-kind="result" role="status">
        <span className="chat-select-result">{busy ? tr('正在撤销…', 'Undoing…') : result.text}</span>
        {result.undo && !busy ? (
          <button type="button" className="chat-select-undo" onClick={() => void undo()}>
            {tr('撤销', 'Undo')}
          </button>
        ) : null}
      </div>
    );
  const progress = busy
    ? tr('{0} {1}/{2}', '{0} {1}/{2}', {
        0: busy.verb === 'archive' ? tr('正在归档', 'Archiving') : tr('正在删除', 'Deleting'),
        1: busy.done,
        2: busy.total,
      })
    : null;
  const titles = [...selection.picked.values()].map((item) => item.title).filter(Boolean);
  return (
    <div className="chat-select-bar" role="toolbar" aria-label={tr('批量操作', 'Bulk actions')}>
      <div className="chat-select-info" aria-live="polite">
        <b>{progress ?? (count ? tr('已选 {0} 个', '{0} selected', { 0: count }) : tr('选择会话', 'Select conversations'))}</b>
        <small>
          {note ??
            (busy
              ? ''
              : count
                ? selection.workingCount
                  ? tr('· {0} 个进行中，将跳过', '· {0} running, will be skipped', { 0: selection.workingCount })
                  : ''
                : tr('点击会话来选择', 'Click conversations to pick them'))}
        </small>
      </div>
      <button type="button" className="chat-select-btn" disabled={!count || !!busy} onClick={() => void run('archive')}>
        <Icon name="archive" size={14} />
        {tr('归档', 'Archive')}
      </button>
      <button
        type="button"
        className="chat-select-btn"
        data-danger="1"
        disabled={!count || !!busy}
        onClick={() => setConfirmDelete(true)}
      >
        <Icon name="trash" size={14} />
        {tr('删除', 'Delete')}
      </button>
      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={tr('删除 {0} 个会话？', 'Delete {0} conversations?', { 0: count })}
        description={tr('会话会移入回收站，之后仍可恢复。进行中的会话会跳过。', 'They move to Trash and can still be restored. Running conversations are skipped.')}
        footer={
          <>
            <Button variant="quiet" onClick={() => setConfirmDelete(false)}>
              {tr('取消', 'Cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                void run('delete');
              }}
            >
              {tr('移入回收站', 'Move to trash')}
            </Button>
          </>
        }
      >
        <ul className="chat-select-titles">
          {titles.slice(0, 5).map((title, index) => (
            <li key={index}>{title}</li>
          ))}
          {titles.length > 5 ? <li>{tr('等 {0} 个', 'and {0} more', { 0: titles.length - 5 })}</li> : null}
        </ul>
      </Dialog>
    </div>
  );
}
