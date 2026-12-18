export interface ConversationTreeEntry {
  id: string;
  created_at: string;
  kind: string;
  value: {
    title?: string;
    goal?: string;
    updated_at?: string;
    last_activity_at?: string;
    fork_parent_id?: string | null;
    fork_root_id?: string | null;
  };
}

export interface ConversationTreeNode<T> {
  entry: T;
  parentId: string | null;
  children: ConversationTreeNode<T>[];
  latest: string;
  /** Pin time of this group (the root or any of its forks); pinned groups lead the folder. */
  pinnedAt: string | null;
}

/** Sidebar order inside a project folder. */
export type ConversationSort = 'updated' | 'created' | 'title';

const entryTitle = (entry: ConversationTreeEntry) => (entry.value.title ?? entry.value.goal ?? '').trim();
/** "Last updated" follows the owner's activity (sending a message), like Claude desktop: a
 * streaming reply bumps updated_at constantly, which made concurrent runs swap places. */
const entryStamp = (entry: ConversationTreeEntry, sort: ConversationSort) =>
  sort === 'updated'
    ? (entry.value.last_activity_at ?? entry.value.updated_at ?? entry.created_at)
    : entry.created_at;

/** Claude-style groups: one original conversation and one flat row for each fork. */
export function conversationTree<T extends ConversationTreeEntry>(
  entries: T[],
  sort: ConversationSort = 'created',
  pinnedAt?: (entry: T) => string | null,
) {
  const nodes = new Map(entries.map(entry => [entry.id, {
    entry, parentId: null, children: [], latest: entryStamp(entry, sort), pinnedAt: pinnedAt?.(entry) ?? null,
  } as ConversationTreeNode<T>]));
  for (const node of nodes.values()) {
    const root = node.entry.kind === 'agent' && node.entry.value.fork_root_id
      ? nodes.get(node.entry.value.fork_root_id) : undefined;
    if (root?.entry.kind !== 'agent' || root === node) continue;
    node.parentId = root.entry.id;
    root.children.push(node);
    if (node.latest > root.latest) root.latest = node.latest;
    if (node.pinnedAt && (!root.pinnedAt || node.pinnedAt > root.pinnedAt)) root.pinnedAt = node.pinnedAt;
  }
  const roots = [...nodes.values()].filter(node => !node.parentId);
  // Keep the existing newest-first conversation order inside each group.
  for (const root of roots) root.children.sort((a, b) =>
    b.entry.created_at.localeCompare(a.entry.created_at) || b.entry.id.localeCompare(a.entry.id));
  // Pinned groups keep a fixed order (newest pin first) so a main thread never moves with activity.
  const byPin = (a: ConversationTreeNode<T>, b: ConversationTreeNode<T>) =>
    Number(!!b.pinnedAt) - Number(!!a.pinnedAt) || (a.pinnedAt && b.pinnedAt ? b.pinnedAt.localeCompare(a.pinnedAt) : 0);
  if (sort === 'title')
    roots.sort((a, b) => byPin(a, b)
      || entryTitle(a.entry).localeCompare(entryTitle(b.entry), undefined, { numeric: true, sensitivity: 'base' })
      || b.entry.id.localeCompare(a.entry.id));
  else roots.sort((a, b) => byPin(a, b) || b.latest.localeCompare(a.latest) || b.entry.id.localeCompare(a.entry.id));
  return { roots, nodes };
}

/** Default visible top-level conversations per project folder before "See all (N)" (aligned with CCD). */
export const FOLDER_CONVERSATION_LIMIT = 6;

export interface FoldedConversationRoots<T> {
  shown: ConversationTreeNode<T>[];
  hiddenCount: number;
  totalCount: number;
  canCollapse: boolean;
}

/**
 * Fold a project folder's top-level conversation roots to CCD's compact default (6 items),
 * while always keeping the currently selected root and priority (running / attention) roots visible.
 */
export function foldConversationRoots<T extends ConversationTreeEntry>(
  roots: ConversationTreeNode<T>[],
  options: {
    limit?: number;
    expanded: boolean;
    selectedRootId?: string | null;
    isPriority?: (node: ConversationTreeNode<T>) => boolean;
  },
): FoldedConversationRoots<T> {
  const limit = options.limit ?? FOLDER_CONVERSATION_LIMIT;
  const totalCount = roots.length;
  // Pinned groups are always shown and never use the compact limit.
  const pinnedCount = roots.filter((root) => root.pinnedAt).length;
  if (limit <= 0 || totalCount - pinnedCount <= limit) {
    return { shown: roots, hiddenCount: 0, totalCount, canCollapse: false };
  }
  if (options.expanded) {
    return { shown: roots, hiddenCount: 0, totalCount, canCollapse: true };
  }
  const shown: ConversationTreeNode<T>[] = [];
  let unpinned = 0;
  for (let index = 0; index < roots.length; index++) {
    const root = roots[index];
    const position = root.pinnedAt ? -1 : unpinned++;
    if (
      root.pinnedAt ||
      position < limit ||
      (options.selectedRootId && root.entry.id === options.selectedRootId) ||
      options.isPriority?.(root)
    ) {
      shown.push(root);
    }
  }
  const hiddenCount = totalCount - shown.length;
  return { shown, hiddenCount, totalCount, canCollapse: false };
}

export function visibleConversationRows<T extends {id:string}>(roots: ConversationTreeNode<T>[], collapsed: ReadonlySet<string>) {
  return roots.flatMap(root => [
    { node: root, depth: 0, last: true },
    ...(collapsed.has(root.entry.id) ? [] : root.children.map((node, index) => ({
      node, depth: 1, last: index === root.children.length - 1,
    }))),
  ]);
}

export function conversationAncestors<T>(nodes: Map<string, ConversationTreeNode<T>>, id?: string | null) {
  const ancestors: string[] = [], seen = new Set<string>();
  let current = id ? nodes.get(id) : undefined;
  while (current?.parentId && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    ancestors.push(current.parentId);
    current = nodes.get(current.parentId);
  }
  return ancestors;
}

/** Keep the numbered suffix readable when the main title is ellipsized. */
export function conversationForkTitle(title: string) {
  const suffix = title.match(/\s+\(fork(?: \d+)?\)$/)?.[0] ?? '';
  return suffix ? { title: title.slice(0, -suffix.length), suffix } : { title, suffix: '' };
}

/** Read only missing roots. These extra rows never become pagination cursors. */
export async function loadConversationRoots<T extends {
  id: string; project_id: string; fork_root_id?: string | null; archived?: boolean; deleted?: boolean;
}>(projectId: string, conversations: T[], get: (id: string) => Promise<T>) {
  const known = new Set(conversations.map(item => item.id));
  const missing = [...new Set(conversations.flatMap(item => item.fork_root_id ? [item.fork_root_id] : []))]
    .filter(id => !known.has(id));
  const results = await Promise.allSettled(missing.map(get));
  return results.flatMap(result => result.status === 'fulfilled' &&
    result.value.project_id === projectId && !result.value.deleted && !result.value.archived ? [result.value] : []);
}

/** Folder expansion helpers. Current project is persisted as expanded so switching away keeps it open. */
export function isFolderExpanded(stored: Record<string, boolean>, id: string, currentProjectId: string): boolean {
  return stored[id] ?? id === currentProjectId;
}
export function ensureFolderExpanded(stored: Record<string, boolean>, id: string): Record<string, boolean> {
  return stored[id] === true ? stored : { ...stored, [id]: true };
}
export function toggleFolderExpanded(stored: Record<string, boolean>, id: string, currentProjectId: string): Record<string, boolean> {
  return { ...stored, [id]: !isFolderExpanded(stored, id, currentProjectId) };
}
