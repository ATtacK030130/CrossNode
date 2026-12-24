import { toApiError } from './lib-api.ts';
import { isConversationItemId, type Route, type View } from './lib-hooks.ts';
import {
  pruneInvalidPanes,
  readSplitWorkspaceState,
  writeSplitWorkspaceState,
  type SplitWorkspaceStorage,
} from './lib-split-workspace.ts';

export const LAST_MANAGE = 'crossnode.lastManage';
export const lastWorkspaceKey = (projectId: string) => `crossnode.lastWorkspace.${projectId}`;

const WORKSPACE_VIEWS = new Set<string>(['sessions']);
const REMEMBERED_MANAGE_VIEWS = new Set<string>([
  'records',
  'memories',
  'lab',
  'agents',
  'nodes',
  'connections',
  'extensions',
  'plugins',
  'usage',
  'system',
]);

export type WorkspaceTarget = { view: View; item: string | null };

export function readWorkspaceTarget(
  projectId: string | null | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null,
): WorkspaceTarget | null {
  if (!projectId || !storage) return null;
  try {
    const value = JSON.parse(storage.getItem(lastWorkspaceKey(projectId)) ?? 'null');
    if (
      value &&
      typeof value === 'object' &&
      WORKSPACE_VIEWS.has(String(value.view)) &&
      (value.item == null || typeof value.item === 'string')
    ) {
      const rawItem = (value.item as string | null | undefined) ?? null;
      return {
        view: value.view as View,
        item: value.view === 'sessions' && !isConversationItemId(rawItem) ? null : rawItem,
      };
    }
  } catch {
    /* ignored malformed local state */
  }
  return null;
}

export function clearWorkspaceTargetIfMatch(
  projectId: string | null | undefined,
  conversationId: string | null | undefined,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null,
): boolean {
  if (!projectId || !conversationId || !storage) return false;
  try {
    const value = JSON.parse(storage.getItem(lastWorkspaceKey(projectId)) ?? 'null');
    if (value && typeof value === 'object' && value.item === conversationId) {
      storage.setItem(lastWorkspaceKey(projectId), JSON.stringify({ view: 'sessions', item: null }));
      return true;
    }
  } catch {
    /* ignored malformed local state */
  }
  return false;
}

export function removeConversationFromStoredSplit(
  projectId: string,
  conversationId: string,
  storage: SplitWorkspaceStorage | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null,
): boolean {
  if (!projectId || !conversationId || !storage) return false;
  const current = readSplitWorkspaceState(storage);
  const next = pruneInvalidPanes(
    current,
    (pane) => !(pane.projectId === projectId && pane.conversationId === conversationId),
  );
  if (next === current) return false;
  return writeSplitWorkspaceState(storage, next);
}

export async function resolveReturnToConversationTarget({
  projectId,
  readConversation,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  timeoutMs = 1500,
}: {
  projectId: string | null | undefined;
  readConversation: (conversationId: string, signal: AbortSignal) => Promise<{ deleted?: boolean }>;
  storage?: (Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>) | null;
  timeoutMs?: number;
}): Promise<Partial<Route>> {
  if (!projectId) return { view: 'sessions', item: null };
  const target = readWorkspaceTarget(projectId, storage);
  if (!target?.item) return { project: projectId, view: 'sessions', item: null };
  const conversationId = target.item;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const conversation = await readConversation(conversationId, controller.signal);
    if (conversation?.deleted) {
      clearWorkspaceTargetIfMatch(projectId, conversationId, storage);
      removeConversationFromStoredSplit(projectId, conversationId, storage);
      return { project: projectId, view: 'sessions', item: null };
    }
    return { project: projectId, view: 'sessions', item: conversationId };
  } catch (error) {
    if (toApiError(error).code === 'NOT_FOUND') {
      clearWorkspaceTargetIfMatch(projectId, conversationId, storage);
      removeConversationFromStoredSplit(projectId, conversationId, storage);
      return { project: projectId, view: 'sessions', item: null };
    }
    return { project: projectId, view: 'sessions', item: conversationId };
  } finally {
    clearTimeout(timer);
  }
}

export function rememberManageView(
  view: View,
  storage: Pick<Storage, 'setItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null,
): boolean {
  if (!storage || !REMEMBERED_MANAGE_VIEWS.has(view)) return false;
  try {
    storage.setItem(LAST_MANAGE, view);
    return true;
  } catch {
    return false;
  }
}

export function readManageView(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined' ? localStorage : null,
): View {
  if (!storage) return 'agents';
  try {
    const value = storage.getItem(LAST_MANAGE);
    if (value && REMEMBERED_MANAGE_VIEWS.has(value)) return value as View;
  } catch {
    /* ignored malformed local state */
  }
  return 'agents';
}
