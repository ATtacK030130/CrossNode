import { useEffect, useSyncExternalStore } from 'react';
import { client, read, type Data } from './lib-api.ts';
import { useCachedList } from './lib-list-cache.ts';
import { useOnChange, useVisiblePoll } from './lib-hooks2.ts';

/**
 * Sidebar pins. A pin is UI metadata (like read state): it never bumps a conversation's
 * revision, and pinned rows are read through their own list so they show even when they
 * fall on a page the sidebar has not loaded.
 */
type Pinned = Data<'conversations.list_pinned'>;

/** Optimistic local answers; they only bridge the gap until the next list read. */
const OVERRIDE_MS = 15_000;
const overrides = new Map<string, { pinnedAt: string | null; at: number }>();
/** Authoritative pinned ids per project, from the last successful list_pinned read. */
const pinnedByProject = new Map<string, Map<string, string>>();
const listeners = new Set<() => void>();
/** Bumps on any change the sidebar should redraw for. */
let version = 0;
/** Bumps only on local pin writes; lists reload on this, never on each other's reads. */
let writes = 0;

function notify(write = false) {
  version++;
  if (write) writes++;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Changes whenever a pin changes locally or a pinned list arrives; use it as a render/reload key. */
export function usePinVersion() {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

/** Changes only when this window pins or unpins something; use it to reload lists. */
export function usePinWrites() {
  return useSyncExternalStore(subscribe, () => writes, () => writes);
}

/** The pin time the sidebar should show for a conversation row, or null. */
export function effectivePinnedAt(item: { id: string; project_id?: string; pinned_at?: string | null }): string | null {
  const override = overrides.get(item.id);
  if (override && Date.now() - override.at < OVERRIDE_MS) return override.pinnedAt;
  const known = item.project_id ? pinnedByProject.get(item.project_id) : undefined;
  if (known) return known.get(item.id) ?? null;
  return item.pinned_at ?? null;
}

export async function setConversationPinned(conversationId: string, pinned: boolean) {
  const previous = overrides.get(conversationId);
  overrides.set(conversationId, { pinnedAt: pinned ? new Date().toISOString() : null, at: Date.now() });
  notify();
  try {
    const result = await client.call('conversations.pin', { conversation_id: conversationId, pinned });
    overrides.set(conversationId, { pinnedAt: result.pinned_at, at: Date.now() });
    notify(true);
  } catch (error) {
    if (previous) overrides.set(conversationId, previous);
    else overrides.delete(conversationId);
    notify();
    throw error;
  }
}

/** Every pinned conversation of a project, independent of list pagination. */
export function usePinnedConversations(projectId: string, enabled = true): Pinned {
  const pinWrites = usePinWrites();
  const list = useCachedList<Pinned>(
    enabled ? 'conversations-pinned:' + projectId : null,
    (signal) => read('conversations.list_pinned', { project_id: projectId }, signal),
  );
  useOnChange(list.reload, [pinWrites]);
  useVisiblePoll(list.reload, 30000);
  const data = list.error ? undefined : list.data;
  useEffect(() => {
    if (!data) return;
    const next = new Map(
      data.flatMap((item) => (item.pinned_at ? [[item.id, item.pinned_at] as const] : [])),
    );
    const current = pinnedByProject.get(projectId);
    if (current && current.size === next.size && [...next].every(([id, at]) => current.get(id) === at)) return;
    pinnedByProject.set(projectId, next);
    notify();
  }, [data, projectId]);
  return data ?? [];
}
