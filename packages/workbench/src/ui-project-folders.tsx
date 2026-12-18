import { useCallback, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useApp } from './view-shell.tsx';
import { read } from './lib-api.ts';
import { href, useCoalesced, useLocal } from './lib-hooks.ts';
import { prefetchList, useCachedList } from './lib-list-cache.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';
import { useSwarmTick } from './lib-store.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import type { ConversationSort } from './lib-conversation-tree.ts';
import {
  conversationForkTitle,
  ensureFolderExpanded,
  FOLDER_CONVERSATION_LIMIT,
  isFolderExpanded,
  toggleFolderExpanded,
} from './lib-conversation-tree.ts';
import type { Profile, Project } from './lib-types.ts';
import { ContextMenu, type ContextMenuItem } from './ui-context-menu.tsx';
import type { ConversationLifecycleChange } from './ui-conversation-actions.tsx';
import { ConversationTree } from './ui-conversation-tree.tsx';
import { effectivePinnedAt, usePinnedConversations, usePinVersion } from './lib-conversation-pins.ts';
import type { DropPosition } from './lib-project-order.ts';
import { SelectBox, type FolderSelectState, type SidebarSelection } from './sessions/SidebarSelection.tsx';
import { ConversationStatus } from './ui-conversation-status.tsx';
import { Icon } from './ui-icons.tsx';
import { ErrorNote, Loading } from './ui-kit.tsx';
import { ProjectRowMenu, type ProjectAction } from './ui-project-actions.tsx';
import { ProviderMark } from './ui-provider-mark.tsx';
import { ScrollingTitle } from './ui-scrolling-title.tsx';
import './styles-project-folders.css';

const SORTS: ConversationSort[] = ['updated', 'created', 'title'];
/** Same keys and parameters as the current project's list in view-sessions, so both share one cache entry. */
const PAGE = 100;
const agentList = (projectId: string) => ({
  key: 'conversations:' + projectId,
  load: (signal: AbortSignal) => read('conversations.list', { project_id: projectId, limit: PAGE }, signal),
});
function prefetchFolder(project: Project) {
  const agents = agentList(project.id);
  prefetchList(agents.key, agents.load);
}
const sortLabel = (sort: ConversationSort) =>
  sort === 'updated' ? tr('最近更新', 'Last updated') : sort === 'created' ? tr('创建时间', 'Created') : tr('名称', 'Name');

/** Sidebar preferences shared by every project folder: conversation order, folder expansion and See all/See less. */
export function useFolderPreferences(currentProjectId: string) {
  const [storedSort, setSort] = useLocal<ConversationSort>('crossnode.sidebar.sort', 'updated');
  const sort = SORTS.includes(storedSort) ? storedSort : 'updated';
  const [stored, setStored] = useLocal<Record<string, boolean>>('crossnode.sidebar.folders', {});
  const [expandedLists, setExpandedLists] = useState<Record<string, boolean>>({});
  const expanded = (id: string) => isFolderExpanded(stored, id, currentProjectId);
  const toggle = useCallback(
    (id: string) => setStored((previous) => toggleFolderExpanded(previous, id, currentProjectId)),
    [setStored, currentProjectId],
  );
  const expand = useCallback(
    (id: string) => setStored((previous) => ensureFolderExpanded(previous, id)),
    [setStored],
  );
  const showingAll = (id: string) => !!expandedLists[id];
  const setShowingAll = (id: string, next: boolean) =>
    setExpandedLists((previous) => (previous[id] === next ? previous : { ...previous, [id]: next }));
  return { sort, setSort, expanded, toggle, expand, showingAll, setShowingAll };
}

/** Saved folder order (ids only). Kept on this device, like the other sidebar preferences. */
export function useProjectOrder() {
  return useLocal<string[]>('crossnode.sidebar.projectOrder', []);
}

function SortGlyph() {
  return <Icon name="sort" size={14} />;
}

/** One project folder row: name, hover actions (sort, new conversation, project menu) and its conversations. */
export function ProjectFolder({ project, current, expanded, unread, sort, onToggle, onSort, onNew, onProjectAction, actionsBusy, selectState, onSelectAll, onHeadPointerDown, dragging = false, dropMark, onMove, children }: {
  project: Project;
  current: boolean;
  /** Starts a pointer drag of this folder (the sidebar owns the drag, the wheel keeps working). */
  onHeadPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  /** This folder is the one being dragged. */
  dragging?: boolean;
  /** Where the insertion line shows while another folder is dragged over the list. */
  dropMark?: DropPosition | null;
  /** Menu path for the same order: one step up or down; omitted at the ends. */
  onMove?: { up?: () => void; down?: () => void };
  /** Set while the sidebar is picking conversations: a three-state box picks every row shown here. */
  selectState?: FolderSelectState;
  onSelectAll?: (on: boolean) => void;
  expanded: boolean;
  unread?: number;
  sort: ConversationSort;
  onToggle: () => void;
  onSort: (sort: ConversationSort) => void;
  onNew: () => void;
  onProjectAction?: (project: Project, action: ProjectAction) => void;
  actionsBusy?: boolean;
  children: ReactNode;
}) {
  useLocale();
  const [menu, setMenu] = useState<{ anchor: { x: number; y: number }; origin: HTMLElement } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const moveItems: ContextMenuItem[] = [
    ...(onMove?.up ? [{ id: 'move-up', label: tr('上移项目', 'Move project up'), icon: <Icon name="back" size={15} className="chat-folder-move-up" />, onSelect: onMove.up }] : []),
    ...(onMove?.down ? [{ id: 'move-down', label: tr('下移项目', 'Move project down'), icon: <Icon name="back" size={15} className="chat-folder-move-down" />, onSelect: onMove.down }] : []),
  ];
  const groups: ContextMenuItem[][] = [
    SORTS.map((value) => ({
      id: 'sort-' + value,
      label: tr('排序：', 'Sort by: ') + sortLabel(value),
      icon: value === sort ? <Icon name="check" size={15} /> : null,
      onSelect: () => onSort(value),
    })),
    [{
      id: 'new',
      label: tr('在此项目新建会话', 'New conversation here'),
      icon: <Icon name="plus" size={15} />,
      onSelect: onNew,
    }],
    ...(moveItems.length ? [moveItems] : []),
  ];
  const bodyId = 'chat-folder-' + project.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return <section className="chat-folder" data-current={current ? '1' : undefined} data-project-id={project.id}
    data-expanded={expanded ? '1' : '0'} data-menu-open={menu || menuOpen ? '1' : undefined}
    data-drop={dropMark ?? undefined} data-dragging={dragging ? '1' : undefined}>
    <div className="chat-folder-head" onPointerEnter={() => { if (!current) prefetchFolder(project); }}
      title={onHeadPointerDown ? tr('拖动可调整项目顺序', 'Drag to reorder projects') : undefined}
      onPointerDown={selectState ? undefined : onHeadPointerDown}>
      {selectState ? (
        <button type="button" className="chat-folder-select" role="checkbox"
          aria-checked={selectState === 'all' ? true : selectState === 'some' ? 'mixed' : false}
          aria-label={tr('选择 {0} 中显示的会话', 'Select shown conversations in {0}', { 0: project.name })}
          onClick={() => onSelectAll?.(selectState !== 'all')}>
          <SelectBox state={selectState} />
        </button>
      ) : null}
      <button type="button" className="chat-folder-toggle" aria-expanded={expanded} aria-controls={bodyId}
        title={project.name + ' · ' + project.root} onClick={onToggle}>
        <span className="chat-folder-name">{project.name}</span>
        <Icon name="chev" size={12} className="chat-folder-chev" />
        {unread ? <span className="chat-folder-unread" aria-label={tr('未读', 'Unread')}>{unread}</span> : null}
      </button>
      <span className="chat-folder-actions">
        <button type="button" className="chat-folder-act" title={tr('排序', 'Sort')}
          aria-label={tr('排序：', 'Sort: ') + project.name} aria-haspopup="menu" aria-expanded={!!menu}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu(menu ? null : { anchor: { x: rect.left, y: rect.bottom + 4 }, origin: event.currentTarget });
          }}>
          <SortGlyph />
        </button>
        <button type="button" className="chat-folder-act"
          title={tr('新建会话', 'New conversation')}
          aria-label={tr('新建会话：', 'New conversation: ') + project.name} onClick={onNew}>
          <Icon name="plus" size={15} />
        </button>
        {onProjectAction ? <ProjectRowMenu project={project} disabled={actionsBusy} hideOpen
          onOpenChange={setMenuOpen} onAction={onProjectAction} /> : null}
      </span>
    </div>
    {expanded ? <div className="chat-folder-body" id={bodyId}>{children}</div> : null}
    {menu ? <ContextMenu anchor={menu.anchor} label={tr('排序与操作：', 'Sort and actions: ') + project.name}
      groups={groups} returnFocus={menu.origin} onClose={() => setMenu(null)} /> : null}
  </section>;
}

type FolderConversation = {
  id: string;
  created_at: string;
  updated_at: string;
  title: string;
  revision: number;
  agent_profile_id: string;
  agent_profile?: { provider?: string; name?: string } | null;
  active_session_id?: string | null;
  last_session_id?: string | null;
  response_completed_at?: string | null;
  unread?: boolean;
  attention?: string;
  deleted?: boolean;
  archived?: boolean;
  pinned_at?: string | null;
  fork_root_id?: string | null;
  fork_parent_id?: string | null;
  swarm_activity?: {
    swarm_id: string;
    status: string;
    working_members: number;
    needs_attention: boolean;
  } | null;
  /** Collaborator Calls still running for this conversation. */
  call_activity?: { working_calls: number } | null;
};

export type FolderConversationEntry = {
  kind: 'agent';
  id: string;
  created_at: string;
  value: FolderConversation;
};

/** Conversations of a project that is not the current one. Selecting a row switches project. */
export function FolderConversations({
  project,
  profiles,
  sort,
  search,
  selection,
  showAll = false,
  onToggleShowAll,
  menuOpenId,
  onOpenMenu,
  visibilityChanges,
  refreshTick,
  splitBadges,
  onSelectConversation,
  onOpenInSplit,
  onDragStartConversation,
  onDragEndConversation,
}: {
  project: Project;
  profiles: Profile[] | undefined;
  sort: ConversationSort;
  search: string;
  selection?: SidebarSelection;
  showAll?: boolean;
  onToggleShowAll?: (expanded: boolean) => void;
  menuOpenId?: string | null;
  onOpenMenu?: (
    project: Project,
    entry: FolderConversationEntry,
    anchor: { x: number; y: number },
    origin: HTMLElement,
  ) => void;
  visibilityChanges?: ReadonlyMap<string, ConversationLifecycleChange>;
  refreshTick?: number;
  splitBadges?: ReadonlyMap<string, { index: number; focused: boolean }>;
  onSelectConversation?: (project: Project, conversationId: string) => void;
  onOpenInSplit?: (project: Project, conversationId: string) => void;
  onDragStartConversation?: (
    event: DragEvent<HTMLElement>,
    project: Project,
    entry: FolderConversationEntry,
  ) => void;
  onDragEndConversation?: () => void;
}) {
  useLocale();
  const { go, ensureProjectOpen } = useApp();
  const agentSource = agentList(project.id);
  const agents = useCachedList(agentSource.key, agentSource.load);
  // Pinned rows come from their own list so they show even beyond the first page.
  const pinned = usePinnedConversations(project.id) as unknown as FolderConversation[];
  usePinVersion();
  const swarmTick = useSwarmTick(project.id);
  const reload = () => agents.reload();
  const reloadForSwarm = useCoalesced(reload, 300);
  useOnChange(reload, [refreshTick]);
  useOnChange(reloadForSwarm, [swarmTick]);
  useVisiblePoll(reload, 30000);
  const enter = (id: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button === 0 && selection?.click(event, project.id, id)) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
    if (onSelectConversation) {
      event.preventDefault();
      onSelectConversation(project, id);
      return;
    }
    if (project.open) return;
    event.preventDefault();
    void (async () => {
      if (ensureProjectOpen && !(await ensureProjectOpen(project))) return;
      go({ project: project.id, view: 'sessions', item: id });
    })();
  };
  const rowMenuProps = (entry: FolderConversationEntry) =>
    onOpenMenu
      ? {
          'aria-haspopup': 'menu' as const,
          'aria-expanded': menuOpenId === entry.id,
          'data-menu-open': menuOpenId === entry.id ? 'true' : undefined,
          onContextMenu: (event: MouseEvent<HTMLAnchorElement>) => {
            event.preventDefault();
            event.stopPropagation();
            onOpenMenu(project, entry, { x: event.clientX, y: event.clientY }, event.currentTarget);
          },
          onKeyDown: (event: KeyboardEvent<HTMLAnchorElement>) => {
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            onOpenMenu(project, entry, { x: rect.left + 18, y: rect.top + 32 }, event.currentTarget);
          },
        }
      : {};
  const loaded = (agents.data ?? []) as unknown as FolderConversation[];
  const loadedIds = new Set(loaded.map((item) => item.id));
  const rows: FolderConversationEntry[] = [...loaded, ...pinned.filter((item) => !loadedIds.has(item.id))]
      .map((item) => {
        const change = visibilityChanges?.get(item.id);
        return change?.kind === 'agent' && change.revision >= item.revision
          ? { ...item, deleted: change.deleted, archived: change.archived ?? item.archived, title: change.title ?? item.title }
          : item;
      })
      .filter((item) => !item.deleted && !item.archived)
    .map((value) => ({ kind: 'agent' as const, id: value.id, created_at: value.created_at, value }))
    .filter((entry) => !search || (entry.value.title ?? '').toLowerCase().includes(search));
  if (!rows.length && agents.loading) return <Loading label={tr('读取会话', 'Loading conversations')} />;
  return <>
    <ErrorNote error={agents.error} onRetry={agents.reload} />
    {!rows.length ? <p className="chat-folder-none">{search ? tr('没有匹配的会话', 'No matching conversations') : tr('还没有会话', 'No conversations yet')}</p>
      : <ConversationTree
        entries={rows}
        sort={sort}
        limit={search ? undefined : FOLDER_CONVERSATION_LIMIT}
        expanded={showAll}
        onToggleExpand={onToggleShowAll}
        pinnedAt={(entry) => effectivePinnedAt({ ...entry.value, project_id: project.id })}
        menuOpenId={menuOpenId}
        onOpenMenu={
          onOpenMenu
            ? (entry, origin) => {
                const rect = origin.getBoundingClientRect();
                onOpenMenu(project, entry, { x: rect.left, y: rect.bottom + 4 }, origin);
              }
            : undefined
        }
        onOpenInSplit={
          onOpenInSplit
            ? (entry) => onOpenInSplit(project, entry.id)
            : undefined
        }
        isPriority={(entry) => {
          const item = entry.value;
          const swarmWorking = (item.swarm_activity?.working_members ?? 0) > 0 || (item.call_activity?.working_calls ?? 0) > 0;
          const swarmAttention = Boolean(item.swarm_activity?.needs_attention);
          return (
            (!!item.active_session_id && !item.response_completed_at) ||
            swarmWorking ||
            swarmAttention ||
            item.attention === 'input'
          );
        }}
      >
        {(entry) => {
          const target = href({ project: project.id, view: 'sessions', item: entry.id });
          const item = entry.value;
          const provider = item.agent_profile?.provider ?? profiles?.find((p) => p.id === item.agent_profile_id)?.provider;
          const fork = conversationForkTitle(item.title || tr('新会话', 'New conversation'));
          const swarmWorking = (item.swarm_activity?.working_members ?? 0) > 0 || (item.call_activity?.working_calls ?? 0) > 0;
          const swarmAttention = Boolean(item.swarm_activity?.needs_attention);
          const working = (!!item.active_session_id && !item.response_completed_at) || swarmWorking;
          const badge = splitBadges?.get(project.id + ':' + entry.id);
          return <a
            key={entry.id}
            className="li"
            href={target}
            draggable={Boolean(onDragStartConversation) && !selection?.active}
            data-split-open={badge ? '1' : undefined}
            data-project-id={project.id}
            data-picked={selection?.isPicked(entry.id) ? '1' : undefined}
            aria-checked={selection?.active ? selection.isPicked(entry.id) : undefined}
            {...rowMenuProps(entry)}
            onClick={enter(entry.id)}
            onDragStart={onDragStartConversation ? (event) => onDragStartConversation(event, project, entry) : undefined}
            onDragEnd={onDragEndConversation}
          >
            <span className="top">
              {selection?.active ? <SelectBox state={selection.isPicked(entry.id)} /> : <ProviderMark provider={provider} size={14} />}
              <ScrollingTitle text={item.title || tr('新会话', 'New conversation')}>
                {fork.title}{fork.suffix ? ' ' + fork.suffix : ''}
              </ScrollingTitle>
              {badge ? (
                <span className="chat-split-badge" data-focused={badge.focused ? '1' : '0'} title={tr('分屏 {0}', 'Pane {0}', { 0: badge.index })}>
                  {badge.index}
                </span>
              ) : null}
              <ConversationStatus state={item.attention === 'input' ? 'attention' : item.attention === 'failed' ? 'failed'
                : working ? 'working' : swarmAttention ? 'attention' : item.unread ? 'unread' : 'idle'} />
            </span>
          </a>;
        }}
      </ConversationTree>}
  </>;
}
