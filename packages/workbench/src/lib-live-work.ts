import { useEffect, useRef, useSyncExternalStore } from 'react';
import { read } from './lib-api.ts';
import { phaseState, type LiveState } from './lib-live-row.ts';

/**
 * What each running turn is doing, for the glyph in the conversation list. An open transcript knows it to
 * the step and says so itself, so both glyphs always agree; the Host is asked about all the others.
 */
const POLL_MS = 1500;
/** Doubles with every failure. A Host that does not know the call yet is hardly bothered. */
const RETRY_MS = 5000, RETRY_MAX_MS = 120_000;
/** The Host takes this many at once. */
const BATCH = 100;

const shown = new Map<string, { owner: object; state: LiveState }>();
const reported = new Map<string, LiveState>();
const watched = new Map<string, number>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined, asking = false, failures = 0;

const notify = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const wanted = () => [...watched.keys()].filter((id) => !shown.has(id)).slice(0, BATCH);

async function ask() {
  timer = undefined;
  const ids = wanted();
  // Nothing to ask about, or nobody looking: the next row, or the return to the page, starts it again.
  if (asking || !ids.length || document.visibilityState === 'hidden') return;
  asking = true;
  try {
    const answer: unknown = await read('conversations.activity', { session_ids: ids });
    if (!Array.isArray(answer)) throw new Error('Unexpected answer');
    failures = 0;
    const states = new Map(answer.map((item) => [String(item?.session_id), phaseState(String(item?.phase))]));
    for (const id of ids) {
      const state = states.get(id);
      if (state && watched.has(id)) reported.set(id, state);
      else reported.delete(id);
    }
  } catch {
    // Without an answer the glyph only says that the agent works, never what it did a while ago.
    failures++;
    reported.clear();
  } finally {
    asking = false;
  }
  notify();
  schedule(failures ? Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (failures - 1)) : POLL_MS);
}

function schedule(ms: number) {
  if (!asking && timer === undefined && wanted().length) timer = setTimeout(() => void ask(), ms);
}

function onVisible() {
  if (document.visibilityState !== 'hidden') schedule(0);
}

function watch(id: string) {
  if (!watched.size) document.addEventListener('visibilitychange', onVisible);
  watched.set(id, (watched.get(id) ?? 0) + 1);
  schedule(0);
  return () => {
    const left = watched.get(id)! - 1;
    if (left) {
      watched.set(id, left);
      return;
    }
    watched.delete(id);
    reported.delete(id);
    if (watched.size) return;
    document.removeEventListener('visibilitychange', onVisible);
    clearTimeout(timer);
    timer = undefined;
  };
}

/** The state of a running turn, or undefined while nobody has said. */
export function useLiveWork(sessionId?: string | null): LiveState | undefined {
  useEffect(() => sessionId ? watch(sessionId) : undefined, [sessionId]);
  const get = () => sessionId ? shown.get(sessionId)?.state ?? reported.get(sessionId) : undefined;
  return useSyncExternalStore(subscribe, get, get);
}

/** The same without asking the Host: for what stands beside an open transcript. */
export function useOpenLiveWork(sessionId?: string | null): LiveState | undefined {
  const get = () => sessionId ? shown.get(sessionId)?.state : undefined;
  return useSyncExternalStore(subscribe, get, get);
}

/** The live row of a transcript says what it shows, for as long as it shows it. */
export function useShownLiveWork(sessionId: string | undefined, state: LiveState | undefined): void {
  const owner = useRef({}).current;
  useEffect(() => {
    if (!sessionId || !state) return;
    shown.set(sessionId, { owner, state });
    notify();
  }, [owner, sessionId, state]);
  const live = !!state;
  useEffect(() => {
    if (!sessionId || !live) return;
    return () => {
      const last = shown.get(sessionId);
      if (last?.owner !== owner) return;
      shown.delete(sessionId);
      // It stands until the Host has answered, so closing a transcript does not blink.
      if (watched.has(sessionId)) reported.set(sessionId, last.state);
      notify();
      schedule(0);
    };
  }, [owner, sessionId, live]);
}
