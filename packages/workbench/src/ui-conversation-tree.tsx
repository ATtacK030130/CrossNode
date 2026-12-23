import { cloneElement, Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type HTMLAttributes } from 'react';
import {
  conversationAncestors,
  conversationTree,
  foldConversationRoots,
  visibleConversationRows,
  type ConversationSort,
  type ConversationTreeEntry,
} from './lib-conversation-tree.ts';
import { t as tr, useLocale } from './lib-i18n.ts';
import { claimContextMenu, menuAnchor } from './ui-context-menu.tsx';
import { Icon } from './ui-icons.tsx';
import './styles-conversation-tree.css';

/** The row renderer retains the existing navigation, status and context menu. */
export function ConversationTree<T extends ConversationTreeEntry>({
  entries,
  selectedId,
  sort,
  limit,
  expanded,
  onToggleExpand,
  hasMoreRemote = false,
  isPriority,
  menuOpenId,
  onOpenMenu,
  onRowMenu,
  onOpenInSplit,
  pinnedAt,
  children,
}: {
  entries: T[];
  selectedId?: string | null;
  sort?: ConversationSort;
  limit?: number;
  expanded?: boolean;
  onToggleExpand?: (expanded: boolean) => void;
  hasMoreRemote?: boolean;
  isPriority?: (entry: T) => boolean;
  menuOpenId?: string | null;
  onOpenMenu?: (entry: T, origin: HTMLButtonElement) => void;
  /** The same menu for a right-click anywhere on the row; `origin` is the row itself. */
  onRowMenu?: (entry: T, anchor: { x: number; y: number }, origin: HTMLElement) => void;
  onOpenInSplit?: (entry: T) => void;
  /** Pin time of a conversation; pinned groups lead the folder and skip the compact limit. */
  pinnedAt?: (entry: T) => string | null;
  children: (entry: T) => ReactElement<HTMLAttributes<HTMLElement>>;
}) {
  useLocale();
  const tree = conversationTree(entries, sort, pinnedAt);
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const [localExpanded, setLocalExpanded] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const foldButtonRef = useRef<HTMLButtonElement>(null);
  const isExpanded = expanded ?? localExpanded;
  const setExpanded = (next: boolean) => {
    if (onToggleExpand) onToggleExpand(next);
    else setLocalExpanded(next);
  };
  const ancestors = conversationAncestors(tree.nodes, selectedId);
  const selectedPath = JSON.stringify(ancestors);
  const selectedRootId = ancestors.at(-1) ?? (selectedId && tree.nodes.has(selectedId) ? selectedId : null);
  useEffect(() => {
    const ids = JSON.parse(selectedPath) as string[];
    setCollapsed(previous => {
      if (!ids.some(id => previous.has(id))) return previous;
      const next = new Set(previous);
      ids.forEach(id => next.delete(id));
      return next;
    });
  }, [selectedId, selectedPath]);
  const toggle = (id: string, close = !collapsed.has(id)) => setCollapsed(previous => {
    const next = new Set(previous);
    if (close) next.add(id); else next.delete(id);
    return next;
  });
  const folded = limit
    ? foldConversationRoots(tree.roots, {
        limit,
        expanded: isExpanded,
        selectedRootId,
        isPriority: isPriority
          ? (root) => isPriority(root.entry) || root.children.some((child) => isPriority(child.entry))
          : undefined,
      })
    : { shown: tree.roots, hiddenCount: 0, totalCount: tree.roots.length, canCollapse: false };
  const rows = visibleConversationRows(folded.shown, collapsed);
  const showFoldControl = !!limit && (folded.hiddenCount > 0 || folded.canCollapse);
  const totalBadge = hasMoreRemote ? `${folded.totalCount}+` : String(folded.totalCount);
  const tabStop = rows.find(row => row.node.entry.id === selectedId)?.node.entry.id
    ?? rows.find(row => ancestors.includes(row.node.entry.id))?.node.entry.id
    ?? rows[0]?.node.entry.id;
  const groupPinned = (node: (typeof rows)[number]['node']) =>
    !!(node.parentId ? tree.nodes.get(node.parentId)?.pinnedAt : node.pinnedAt);
  const ownPinned = (entry: T) => !!pinnedAt?.(entry);
  // FLIP: when a pin moves a group, every row glides to its new place instead of jumping.
  const previousTops = useRef(new Map<string, number>());
  const previousPins = useRef(new Map<string, boolean>());
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const tops = new Map<string, number>();
    const items = [...element.querySelectorAll<HTMLElement>(':scope > .chat-tree-row')];
    for (const item of items) tops.set(item.dataset.rowId ?? '', item.getBoundingClientRect().top);
    const pins = new Map(rows.map(({ node }) => [node.entry.id, ownPinned(node.entry)]));
    const moved = [...pins].some(([id, pinned]) => previousPins.current.has(id) && previousPins.current.get(id) !== pinned);
    if (moved && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const item of items) {
        const before = previousTops.current.get(item.dataset.rowId ?? '');
        const after = tops.get(item.dataset.rowId ?? '');
        if (before === undefined || after === undefined || Math.abs(before - after) < 1) continue;
        item.animate([{ transform: `translateY(${before - after}px)` }, { transform: 'none' }], {
          duration: 220,
          easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        });
      }
    }
    previousTops.current = tops;
    previousPins.current = pins;
  });
  const focus = (id: string) => {
    const item = [...(container.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])]
      .find(element => element.dataset.conversationId === id);
    item?.focus();
  };
  return <div className="chat-conversation-tree" role="tree" aria-label={tr('会话分支', 'Conversation branches')} ref={container}
    onKeyDown={event => {
      const item = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
      if (!item || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = rows.findIndex(row => row.node.entry.id === item.dataset.conversationId);
      if (index < 0) return;
      const node = rows[index].node;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); focus(rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].node.entry.id);
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault(); focus(rows[event.key === 'Home' ? 0 : rows.length - 1].node.entry.id);
      } else if (event.key === 'ArrowRight' && node.children.length) {
        event.preventDefault();
        if (collapsed.has(node.entry.id)) toggle(node.entry.id, false);
        else focus(node.children[0].entry.id);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (node.children.length && !collapsed.has(node.entry.id)) toggle(node.entry.id, true);
        else if (node.parentId) focus(node.parentId);
      }
    }}>
    {rows.map(({ node, depth, last }, index) => <Fragment key={node.entry.id}>
      {index > 0 && groupPinned(rows[index - 1].node) && !groupPinned(node)
        ? <div className="chat-tree-pin-sep" role="separator" aria-label={tr('以上为置顶会话', 'Pinned conversations above')} />
        : null}
      <div
      className="chat-tree-row"
      data-row-id={node.entry.id}
      data-pinned={ownPinned(node.entry) ? '1' : undefined}
      data-has-children={node.children.length ? '1' : undefined}
      data-has-menu={onOpenMenu ? '1' : undefined}
      data-has-split={onOpenInSplit ? '1' : undefined}
      data-selected={selectedId === node.entry.id ? '1' : undefined}
      data-menu-open={menuOpenId === node.entry.id ? '1' : undefined}
      onContextMenu={onRowMenu ? event => {
        // The pin, the branch guide and the hover buttons belong to the row as much as its name.
        const row = event.currentTarget.querySelector<HTMLElement>('[role="treeitem"]');
        if (row && claimContextMenu(event)) onRowMenu(node.entry, menuAnchor(event, row), row);
      } : undefined}
      style={depth ? { paddingInlineStart: depth * 14 } : undefined}>
      {depth ? <i aria-hidden="true" className="chat-tree-guide"
        data-continue={!last} data-branch="1" style={{ insetInlineStart: 14 }} /> : null}
      <div className="list chat-tree-row-content">
        {cloneElement(children(node.entry), {
          role: 'treeitem',
          'aria-level': depth + 1,
          'aria-selected': selectedId === node.entry.id,
          'aria-expanded': node.children.length ? !collapsed.has(node.entry.id) : undefined,
          tabIndex: tabStop === node.entry.id ? 0 : -1,
          ...{
            'data-conversation-id': node.entry.id,
            'aria-description': ownPinned(node.entry) ? tr('已置顶', 'Pinned') : undefined,
          },
        })}
      </div>
      {ownPinned(node.entry) ? (
        <span className="chat-row-pin" aria-hidden="true" title={tr('已置顶', 'Pinned')}>
          <Icon name="pin" size={12} />
        </span>
      ) : null}
      {node.children.length || onOpenMenu || onOpenInSplit ? (
        <div className="chat-row-actions">
          {node.children.length ? <button type="button" className="chat-tree-toggle"
            aria-label={(collapsed.has(node.entry.id) ? tr('展开分支：', 'Expand branches: ') : tr('收起分支：', 'Collapse branches: ')) + (node.entry.value.title ?? '')}
            title={collapsed.has(node.entry.id) ? tr('展开分支', 'Expand branches') : tr('收起分支', 'Collapse branches')}
            aria-expanded={!collapsed.has(node.entry.id)}
            onClick={(event) => {
              event.stopPropagation();
              toggle(node.entry.id);
            }}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d={collapsed.has(node.entry.id) ? 'm6 4 4 4-4 4' : 'm4 6 4 4 4-4'} /></svg>
          </button> : null}
          {onOpenInSplit ? <button type="button" className="chat-row-split-btn"
            tabIndex={-1}
            aria-label={tr('在分屏中打开：', 'Open in split pane: ') + (node.entry.value.title ?? '')}
            title={tr('在分屏中打开', 'Open in split pane')}
            onClick={(event) => {
              event.stopPropagation();
              onOpenInSplit(node.entry);
            }}>
            <Icon name="split" size={13} />
          </button> : null}
          {onOpenMenu ? <button type="button" className="chat-row-more"
            aria-label={tr('会话操作：', 'Conversation actions: ') + (node.entry.value.title ?? '')}
            title={tr('更多操作', 'More actions')}
            aria-haspopup="menu"
            aria-expanded={menuOpenId === node.entry.id}
            onClick={(event) => {
              event.stopPropagation();
              onOpenMenu(node.entry, event.currentTarget);
            }}>
            <Icon name="more" size={15} />
          </button> : null}
        </div>
      ) : null}
    </div>
    </Fragment>)}
    {showFoldControl ? (
      <button
        ref={foldButtonRef}
        type="button"
        className="chat-tree-fold-btn"
        aria-expanded={folded.canCollapse}
        onClick={() => {
          const next = !folded.canCollapse;
          setExpanded(next);
          if (!next) {
            requestAnimationFrame(() => foldButtonRef.current?.scrollIntoView({ block: 'nearest' }));
          }
        }}
      >
        {folded.canCollapse
          ? tr('收起', 'See less')
          : tr(`查看全部 (${totalBadge})`, `See all (${totalBadge})`)}
      </button>
    ) : null}
  </div>;
}
