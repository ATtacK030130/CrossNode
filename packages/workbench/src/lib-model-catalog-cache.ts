import { t as tr } from './lib-i18n.ts';
type CatalogValue = {
  source: string;
  reason: string | null;
  checked_at: string;
  models: readonly unknown[];
  cache?: { identity?: string; last_checked_at?: string };
};
type Entry<T> = {
  value?: T;
  expires: number;
  generation: number;
  revision: number;
  invalidation: number;
  cached?: Promise<T>;
  normal?: Promise<T>;
  forced?: Promise<T>;
};
export type ModelCatalogScope = { node_id?: string; provider?: string };

export class ModelCatalogTimeoutError extends Error {
  constructor() {
    super(tr("模型列表读取超时，请重试。", "Loading models timed out. Try again."));
    this.name = "ModelCatalogTimeoutError";
  }
}

/** A metadata read may retry; a hung transport must not occupy its shared slot forever. */
export function readModelCatalogWithDeadline<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 50000,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ModelCatalogTimeoutError());
      controller.abort();
    }, timeoutMs);
  });
  return Promise.race([
    Promise.resolve().then(() => fetcher(controller.signal)),
    deadline,
  ]).finally(() => clearTimeout(timer));
}

export function modelCatalogKey(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
}

/** Keep option identities stable when only timestamps or refresh status change. */
export function retainModelCatalogOptions<T extends CatalogValue>(previous: T | undefined, next: T): T {
  if (!previous || previous.cache?.identity !== next.cache?.identity) return next;
  if (modelCatalogKey(previous.models) !== modelCatalogKey(next.models)) return next;
  return { ...next, models: previous.models };
}

/** UI snapshot of the Host's persistent directory. Scheduling belongs to the Host. */
export class ModelCatalogCache<T extends CatalogValue> {
  private entries = new Map<string, Entry<T>>();
  private listeners = new Set<() => void>();
  private now: () => number;
  private ttl: number;
  private limit: number;
  private timeoutMs: number;
  constructor(now = Date.now, ttl = 5 * 60 * 60 * 1000, limit = 128, timeoutMs = 50000) {
    this.now = now;
    this.ttl = ttl;
    this.limit = limit;
    this.timeoutMs = timeoutMs;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = (key: string) => this.entries.get(key)?.revision ?? 0;
  invalidation = (key: string) => this.entries.get(key)?.invalidation ?? 0;
  private notify() {
    for (const listener of this.listeners) listener();
  }
  invalidate = (scope?: ModelCatalogScope, drop = false) => {
    let changed = false;
    for (const [key, entry] of this.entries) {
      if (scope) {
        let profile: ModelCatalogScope;
        try { profile = JSON.parse(key); } catch { continue; }
        if (scope.node_id && profile.node_id !== scope.node_id) continue;
        if (scope.provider && profile.provider !== scope.provider) continue;
      }
      entry.expires = 0;
      entry.generation++;
      entry.invalidation++;
      entry.revision++;
      // Do not let a response admitted before an identity change refill this entry.
      entry.cached = entry.normal = entry.forced = undefined;
      if (drop) entry.value = undefined;
      changed = true;
    }
    if (changed) this.notify();
  };
  private entry(key: string) {
    let entry = this.entries.get(key);
    if (!entry) {
      while (this.entries.size >= this.limit) {
        const candidate = [...this.entries].find(
          ([, value]) => !value.cached && !value.normal && !value.forced,
        );
        if (!candidate)
          throw new Error("Model catalog reader capacity reached.");
        this.entries.delete(candidate[0]);
      }
      entry = { expires: 0, generation: 0, revision: 0, invalidation: 0 };
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }
  peek(key: string) {
    const entry = this.entries.get(key);
    if (!entry?.value) return null;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { value: entry.value, stale: entry.expires <= this.now() };
  }
  private successful(value: T) {
    return value.source !== "unavailable" && value.reason === null;
  }
  private store(entry: Entry<T>, value: T) {
    const checked = Date.parse(value.cache?.last_checked_at ?? value.checked_at);
    const previousChecked = entry.value && Date.parse(entry.value.cache?.last_checked_at ?? entry.value.checked_at);
    if (entry.value && entry.value.cache?.identity === value.cache?.identity &&
      Number.isFinite(previousChecked) && Number.isFinite(checked) && previousChecked! > checked)
      return entry.value;
    if (entry.value && entry.value.cache?.identity !== value.cache?.identity)
      entry.generation++;
    const next = retainModelCatalogOptions(entry.value, value);
    entry.value = next;
    entry.expires = Math.min(this.now(), Number.isFinite(checked) ? checked : this.now()) + this.ttl;
    entry.revision++;
    this.notify();
    return next;
  }
  seed(key: string, value: T) {
    if (!this.successful(value)) return;
    const entry = this.entry(key);
    if (
      entry.value &&
      Date.parse(entry.value.checked_at) >= Date.parse(value.checked_at)
    )
      return;
    entry.generation++;
    this.store(entry, value);
  }
  load(
    key: string,
    fetcher: (force: boolean, signal: AbortSignal) => Promise<T>,
    force = false,
    cachedOnly = false,
  ): Promise<T> {
    const entry = this.entry(key);
    if (cachedOnly && entry.cached) return entry.cached;
    if (!cachedOnly && entry.forced) return entry.forced;
    if (!cachedOnly && !force && entry.normal) return entry.normal;
    if (!cachedOnly && !force && entry.value && entry.expires > this.now())
      return Promise.resolve(entry.value);
    // Local snapshot reads never wait for a remote refresh already in flight.
    const generation = cachedOnly ? entry.generation : ++entry.generation;
    const slot = cachedOnly ? "cached" : force ? "forced" : "normal";
    const task = Promise.resolve()
      .then(() => readModelCatalogWithDeadline(
        signal => fetcher(force, signal), this.timeoutMs,
      ))
      .then((value) => {
        if (
          this.entries.get(key) === entry &&
          entry.generation === generation
        ) {
          if (this.successful(value)) return this.store(entry, value);
          const identityChanged = value.cache?.identity !== undefined &&
            value.cache.identity !== entry.value?.cache?.identity;
          if (entry.value && (identityChanged || (cachedOnly && value.reason === 'MODEL_CATALOG_PENDING'))) {
            if (identityChanged) entry.generation++;
            entry.value = undefined;
            entry.invalidation++;
            entry.revision++;
            this.notify();
          }
        }
        return value;
      })
      .finally(() => {
        if (entry[slot] === task) entry[slot] = undefined;
      });
    entry[slot] = task;
    return task;
  }
}

/** Shared model catalog cache singleton kept independent of UI components so the
 * shell event stream does not pull model-picker UI into the initial bundle. */
export const sharedModelCatalogCache = new ModelCatalogCache<CatalogValue>();

let catalogEventRevision = 0;
const catalogEventListeners = new Set<() => void>();
export const subscribeModelCatalogEvents = (listener: () => void) => {
  catalogEventListeners.add(listener);
  return () => {
    catalogEventListeners.delete(listener);
  };
};
export const modelCatalogEventRevision = () => catalogEventRevision;
function notifyModelCatalogEvent() {
  catalogEventRevision++;
  for (const listener of catalogEventListeners) listener();
}

export const invalidateModelCatalogs = (scope?: ModelCatalogScope, drop = false) => {
  sharedModelCatalogCache.invalidate(scope, drop);
  notifyModelCatalogEvent();
};

export function handleModelCatalogEvent(event: { kind: string; payload?: unknown }) {
  const payload =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : {};
  if (typeof payload.node_id !== 'string') return;
  if (event.kind === 'model_catalog.updated') {
    invalidateModelCatalogs({
      node_id: payload.node_id,
      ...(typeof payload.provider === 'string' ? { provider: payload.provider } : {}),
    });
  } else if (['nodes.update', 'nodes.remove', 'nodes.onboarding.finish', 'nodes.share.import'].includes(event.kind)) {
    if (event.kind === 'nodes.update' && payload.connection_changed === false) return;
    invalidateModelCatalogs({ node_id: payload.node_id }, true);
  }
}
