import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CrossnodeApiError } from '../../client/src/index.ts';
import type { StreamMetadata, StreamOptions } from '../../client/src/index.ts';
import { toApiError } from './lib-api.ts';
import type { ApiError } from './lib-api.ts';
import { eventStreamTransport } from './lib-event-transport.ts';
import { sharedClock, noClockSubscription, serverClockSnapshot } from './lib-clock.ts';
import { isAppClosing, onAppClosing } from './lib-closing.ts';
import { takeBootstrapStreamCursor } from './lib-bootstrap.ts';

export interface Resource<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  reload: () => void;
}

/**
 * Keyed loader. Data from a previous key is never shown under a new key; a failed
 * refresh keeps the last good data and exposes the error separately.
 */
export function useResource<T>(
  key: string | null,
  loader: (signal: AbortSignal) => Promise<T>,
  initialData?: T,
): Resource<T> {
  type State = { key: string | null; data?: T; error?: ApiError; loading: boolean };
  const seeded = useRef(key !== null && initialData !== undefined);
  const seededKey = useRef<string | null>(seeded.current ? key : null);
  const [state, setState] = useState<State>(() =>
    seeded.current ? { key, data: initialData, loading: false } : { key, loading: key !== null },
  );
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  useEffect(() => {
    if (seeded.current && tick === 0 && key === seededKey.current) {
      return;
    }
    seeded.current = false;
    if (key === null) {
      setState({ key, loading: false });
      return;
    }
    if (isAppClosing()) {
      return () => {};
    }
    const controller = new AbortController();
    const offClosing = onAppClosing(() => controller.abort());
    setState((s) => (s.key === key ? { ...s, loading: true } : { key, loading: true }));
    loaderRef.current(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted && !isAppClosing()) setState({ key, data, loading: false });
      },
      (error) => {
        if (!controller.signal.aborted && !isAppClosing())
          setState((s) => ({
            key,
            data: s.key === key ? s.data : undefined,
            error: toApiError(error),
            loading: false,
          }));
      },
    );
    return () => {
      offClosing();
      controller.abort();
    };
  }, [key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const current: State = state.key === key ? state : { key, loading: key !== null };
  return { data: current.data, error: current.error, loading: current.loading, reload };
}

/** Coalesces bursts (e.g. presence events) into one refresh. */
export function useCoalesced(fn: () => void, ms = 250) {
  const ref = useRef(fn);
  ref.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      ref.current();
    }, ms);
  }, [ms]);
}

export type StreamStatus = 'off' | 'connecting' | 'live' | 'retrying';

const cursorKey = (name: string) => 'crossnode.cursor.' + name;
const epochKey = (name: string) => 'crossnode.epoch.' + name;
export function readCursor(name: string) {
  try {
    const value = Number(localStorage.getItem(cursorKey(name)));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}
function writeCursor(name: string, sequence: number) {
  try {
    localStorage.setItem(cursorKey(name), String(sequence));
  } catch {
    /* cursor stays in memory */
  }
}
function readEpoch(name: string) {
  try {
    return localStorage.getItem(epochKey(name)) || undefined;
  } catch {
    return undefined;
  }
}
function writeEpoch(name: string, epoch: string | null) {
  try {
    if (epoch) localStorage.setItem(epochKey(name), epoch);
    else localStorage.removeItem(epochKey(name));
  } catch {
    /* epoch stays unknown; the server falls back to after-only validation */
  }
}

export type StreamOpen<T> = (
  after: number,
  signal: AbortSignal,
  onOpen: (metadata?: StreamMetadata) => void,
  options: StreamOptions,
) => AsyncGenerator<T>;

/**
 * SSE through the SDK. The last *processed* sequence is checkpointed every 250ms and
 * when leaving the view; reconnects use the current in-memory cursor. The source epoch
 * is persisted per stream so a reconnect does not replay from zero. When the
 * source was rebuilt or restored the server sends `stream.reset`: the saved cursor is
 * cleared and `onReset` lets the view reload its state (never replaying writes).
 * Backoff 0.8s → 15s; the browser 'online' event wakes a pending retry immediately.
 */
export function useEventStream<T extends { sequence: number }>(
  name: string | null,
  open: StreamOpen<T>,
  onEvent: (event: T) => void,
  onOpen?: (reconnected: boolean) => void,
  onReset?: () => void,
  streamOptions?: { trackLastAt?: boolean },
) {
  const [status, setStatus] = useState<StreamStatus>('off');
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [failures, setFailures] = useState(0);
  const [resets, setResets] = useState(0);
  const trackLastAtRef = useRef(streamOptions?.trackLastAt ?? false);
  trackLastAtRef.current = streamOptions?.trackLastAt ?? false;
  const refs = useRef({ open, onEvent, onOpen, onReset });
  refs.current = { open, onEvent, onOpen, onReset };
  useEffect(() => {
    if (!name) {
      setStatus('off');
      return;
    }
    if (isAppClosing()) {
      setStatus('off');
      return;
    }
    const controller = new AbortController();
    let attempt = 0;
    // Other tabs may persist newer positions. Reconnect from this consumer's
    // last processed event, not from another tab's progress.
    let cursor = readCursor(name);
    let streamEpoch = readEpoch(name);
    const bootCursor = takeBootstrapStreamCursor(name);
    if (
      bootCursor &&
      (!streamEpoch || streamEpoch !== bootCursor.epoch || bootCursor.last_sequence > cursor)
    ) {
      cursor = bootCursor.last_sequence;
      streamEpoch = bootCursor.epoch;
      writeCursor(name, cursor);
      writeEpoch(name, streamEpoch);
    }
    let checkpoint: ReturnType<typeof setTimeout> | undefined;
    let dirty = false;
    let receivedAt = 0;
    // Keep the per-event delivery/cursor in memory. Synchronous storage writes
    // and the activity beacon need only one update per burst.
    const flush = (render = true) => {
      clearTimeout(checkpoint);
      checkpoint = undefined;
      if (!dirty) return;
      dirty = false;
      writeCursor(name, cursor);
      if (render && trackLastAtRef.current && !isAppClosing()) setLastAt(receivedAt);
    };
    const offClosing = onAppClosing(() => {
      flush(false);
      controller.abort();
    });
    const pagehide = () => flush(false);
    window.addEventListener('pagehide', pagehide);
    let wake: (() => void) | null = null;
    const online = () => wake?.();
    window.addEventListener('online', online);
    const reset = (epoch: string | null) => {
      clearTimeout(checkpoint);
      checkpoint = undefined;
      dirty = false;
      cursor = 0;
      streamEpoch = epoch ?? undefined;
      writeCursor(name, 0);
      writeEpoch(name, epoch);
      setResets((n) => n + 1);
      try {
        refs.current.onReset?.();
      } catch {
        /* view refresh failures surface through their own resources */
      }
    };
    void (async () => {
      let rotated = false;
      let openedOnce = false;
      while (!controller.signal.aborted && !isAppClosing()) {
        if (!rotated) setStatus(attempt ? 'retrying' : 'connecting');
        let immediate = false;
        try {
          const stream = eventStreamTransport<T>(
            name,
            (...args) => refs.current.open(...args),
            cursor,
            controller.signal,
            (metadata) => {
              if (metadata?.epoch) {
                streamEpoch = metadata.epoch;
                writeEpoch(name, metadata.epoch);
              }
              const resumed = rotated;
              const reconnected = openedOnce || attempt > 0;
              openedOnce = true;
              rotated = false;
              attempt = 0;
              setFailures(0);
              setStatus('live');
              // A scheduled lease rotation resumes from the cursor; it is not a
              // reconnect that should refresh snapshots.
              if (!resumed) refs.current.onOpen?.(reconnected);
            },
            {
              epoch: streamEpoch,
              onReset: (event) => {
                cursor = 0;
                reset(event.epoch);
              },
              onRotate: () => {
                rotated = true;
              },
            },
            (state) => {
              if (!rotated && !isAppClosing()) setStatus(state);
            },
          );
          for await (const event of stream) {
            if (controller.signal.aborted || isAppClosing()) break;
            if (event.sequence <= cursor) continue;
            try {
              refs.current.onEvent(event);
            } catch {
              /* a rendering bug must not kill the stream */
            }
            // Advance only after the event was handed to the view.
            cursor = event.sequence;
            receivedAt = Date.now();
            dirty = true;
            checkpoint ??= setTimeout(flush, 250);
          }
        } catch (error) {
          rotated = false;
          // Callers that did not forward StreamOptions get the reset as an error instead.
          if (error instanceof CrossnodeApiError && error.code === 'EVENT_STREAM_RESET') {
            reset(null);
            immediate = true;
          }
        }
        if (controller.signal.aborted || isAppClosing()) break;
        if (rotated) {
          continue;
        }
        if (immediate) continue;
        attempt += 1;
        setFailures(attempt);
        setStatus('retrying');
        const delay = Math.min(15000, 800 * 2 ** Math.min(attempt - 1, 5));
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, delay);
          wake = finish;
          controller.signal.addEventListener('abort', finish, { once: true });
        });
        wake = null;
      }
    })();
    return () => {
      offClosing();
      flush(false);
      controller.abort();
      window.removeEventListener('online', online);
      window.removeEventListener('pagehide', pagehide);
    };
  }, [name]);
  return { status, lastAt, failures, resets };
}

export function useMedia(query: string) {
  const subscribe = useCallback((listener: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, [query]);
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
export const useReducedMotion = () => useMedia('(prefers-reduced-motion: reduce)');

export function useNow(ms = 30000, enabled = true) {
  const clock = sharedClock(ms);
  return useSyncExternalStore(
    enabled ? clock.subscribe : noClockSubscription,
    clock.getSnapshot,
    serverClockSnapshot,
  );
}

export function useLocal<T>(key: string, initial: T): [T, (value: T | ((previous: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T | ((previous: T) => T)) => {
      setValue((previous) => {
        const resolved = typeof next === 'function' ? (next as (prev: T) => T)(previous) : next;
        try {
          localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          /* ignore */
        }
        return resolved;
      });
    },
    [key],
  );
  return [value, set];
}

/* ---------- hash routing ---------- */
export type View =
  | 'squads'
  | 'squad-run'
  | 'tasks'
  | 'team'
  | 'sessions'
  | 'executions'
  | 'records'
  | 'memories'
  | 'lab'
  | 'agents'
  | 'nodes'
  | 'connections'
  | 'usage'
  | 'extensions'
  | 'plugins'
  /** A page added by a plugin; the item is `<plugin>:<page>`. */
  | 'plugin'
  | 'projects'
  | 'system';
const views = new Set<View>([
  'squads',
  'squad-run',
  'tasks',
  'team',
  'sessions',
  'executions',
  'records',
  'memories',
  'lab',
  'agents',
  'nodes',
  'connections',
  'usage',
  'extensions',
  'plugins',
  'plugin',
  'projects',
  'system',
]);
export interface Route {
  project: string | null;
  view: View;
  item: string | null;
}
/** Single source of truth for conversation item IDs under the `sessions` view. */
export const isConversationItemId = (id: string | null | undefined): id is string =>
  !!id && id.startsWith('chat-');
export function conversationRoute(route: Route): Route {
  if (['squads', 'squad-run', 'team', 'tasks'].includes(route.view)) {
    return { ...route, view: 'sessions', item: null };
  }
  if (route.view === 'sessions' && /^(teamchat|teamrun)-/.test(route.item ?? '')) {
    return { ...route, item: null };
  }
  if (route.view === 'sessions' && route.item && !isConversationItemId(route.item)) {
    return { ...route, view: 'executions', item: route.item };
  }
  return route;
}
function parse(hash: string): Route {
  const [, p, project, requestedView, item] = hash.replace(/^#/, '').split('/');
  const resolvedProject = p === 'p' && project ? decodeURIComponent(project) : null;
  // Keep operation bookmarks when the old approval page is no longer available.
  const view = requestedView === 'approvals' ? 'records' : requestedView;
  const knownView = views.has(view as View);
  return conversationRoute({
    project: resolvedProject,
    view: knownView ? (view as View) : 'sessions',
    item: knownView && item ? decodeURIComponent(item) : null,
  });
}
export function href(route: Route) {
  const { view, item } = conversationRoute(route);
  return (
    '#/p/' +
    encodeURIComponent(route.project ?? '-') +
    '/' +
    view +
    (item ? '/' + encodeURIComponent(item) : '')
  );
}
const subscribeHash = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
};
export function readRoute(hash = location.hash): Route {
  const route = parse(hash);
  if (route.project === '-') route.project = null;
  return route;
}
export function navigate(next: Partial<Route>) {
  const target = href({ ...parse(location.hash), item: null, ...next });
  if (target !== location.hash) location.hash = target;
}
export function useRoute(): [Route, (next: Partial<Route>) => void] {
  const hash = useSyncExternalStore(subscribeHash, () => location.hash, () => '');
  return [readRoute(hash), navigate];
}
