import { useCallback, useEffect, useState } from 'react';
import { hasCallResult, type CallRun } from './lib-call-view.ts';

/**
 * Which collaborator results the Owner has opened, per conversation, on this device.
 * The first time a conversation is seen, everything already finished counts as read, so
 * history never lights up; later results stay unread until opened.
 */
const storageKey = (conversationId: string) => 'crossnode.callRead.v1:' + conversationId;

function load(conversationId: string): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(storageKey(conversationId));
    const ids = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(ids) ? new Set(ids.filter((id): id is string => typeof id === 'string')) : null;
  } catch {
    return null;
  }
}

function save(conversationId: string, ids: ReadonlySet<string>) {
  try {
    window.localStorage.setItem(storageKey(conversationId), JSON.stringify([...ids]));
  } catch {
    /* Storage full or disabled: unread marks only last for this view. */
  }
}

export function useReadCalls(conversationId: string, calls: readonly CallRun[] | undefined) {
  const [state, setState] = useState(() => ({ conversationId, ids: load(conversationId) }));
  const current = state.conversationId === conversationId ? state : { conversationId, ids: load(conversationId) };
  useEffect(() => {
    if (state.conversationId !== conversationId) setState({ conversationId, ids: load(conversationId) });
  }, [conversationId, state.conversationId]);
  useEffect(() => {
    if (!calls || current.ids) return;
    const ids = new Set(calls.filter(hasCallResult).map((call) => call.id));
    save(conversationId, ids);
    setState({ conversationId, ids });
  }, [calls, conversationId, current.ids]);
  const markRead = useCallback(
    (ids: readonly string[]) => {
      setState((previous) => {
        const base = previous.conversationId === conversationId ? previous.ids : load(conversationId);
        if (!base || ids.every((id) => base.has(id))) return previous;
        const next = new Set([...base, ...ids]);
        save(conversationId, next);
        return { conversationId, ids: next };
      });
    },
    [conversationId],
  );
  return { read: current.ids, markRead };
}
