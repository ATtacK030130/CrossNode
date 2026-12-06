import { useResource, type Resource } from './lib-hooks.ts';

/**
 * In-memory stale-while-revalidate cache for the sidebar conversation lists. A remounted
 * list (folder expanded again, project switched) shows its last good data immediately while
 * the normal keyed load refreshes it. Keys are project-scoped list keys; data never crosses keys.
 * A failed load without fresh data drops the entry, so errors (including auth) never show stale rows.
 */
export const MAX_LIST_CACHE_ENTRIES = 128;

const cache = new Map<string, unknown>();
const inflight = new Set<string>();

function touchCachedList(key: string): unknown {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function setCachedList(key: string, value: unknown): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_LIST_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function useCachedList<T>(
  key: string | null,
  loader: (signal: AbortSignal) => Promise<T>,
  initialData?: T,
): Resource<T> {
  if (key !== null && initialData !== undefined && !cache.has(key)) {
    setCachedList(key, initialData);
  }
  const resource = useResource(key, loader, initialData);
  if (key !== null) {
    if (resource.data !== undefined) setCachedList(key, resource.data);
    else if (resource.error) cache.delete(key);
  }
  const cached =
    key !== null && !resource.error && resource.data === undefined
      ? (touchCachedList(key) as T | undefined)
      : undefined;
  return { ...resource, data: resource.data ?? cached };
}

/** Warms a list (e.g. on folder hover) without rendering; failures are ignored. */
export function prefetchList<T>(key: string, loader: (signal: AbortSignal) => Promise<T>) {
  if (cache.has(key)) {
    touchCachedList(key);
    return;
  }
  if (inflight.has(key)) return;
  inflight.add(key);
  void loader(new AbortController().signal)
    .then((data) => {
      if (!cache.has(key)) setCachedList(key, data);
    })
    .catch(() => {})
    .finally(() => inflight.delete(key));
}

/** Drop cached values whose key starts with `prefix`, so the next mount shows fresh data only. */
export function forgetCachedLists(prefix: string) {
  for (const key of [...cache.keys()]) if (key.startsWith(prefix)) cache.delete(key);
}

/** Snapshot cached list values whose key starts with `prefix` (read-only). */
export function cachedListsByPrefix<T>(prefix: string): T[] {
  const results: T[] = [];
  for (const [key, value] of cache) {
    if (key.startsWith(prefix)) results.push(value as T);
  }
  return results;
}
