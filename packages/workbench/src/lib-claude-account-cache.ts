import { read, type Data } from './lib-api.ts';

type Account = Data<'agent_profiles.account'> & { scope_key?: string };
export interface AccountSnapshot { data?: Account; error?: unknown; loading: boolean }
type Request = { force: boolean; promise: Promise<void>; controller: AbortController };
type Entry = {
  scope?: string; loaded: boolean; generation: number; applied: number;
  snapshot: AccountSnapshot; listeners: Set<() => void>; request?: Request;
};
type Loader = (id: string, refresh: boolean, signal: AbortSignal) => Promise<Account>;

/** Display snapshots only. The Host owns persistence, expiry and cloud collection.
 * Remounting a known profile does not read again; no timer or credential is stored here. */
export class ClaudeAccountSnapshots {
  private entries = new Map<string, Entry>();
  private sequence = 0;
  private load: Loader;
  constructor(load: Loader) { this.load = load; }
  private entry(id: string): Entry {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { loaded: false, generation: 0, applied: 0, snapshot: { loading: true }, listeners: new Set() };
      this.entries.set(id, entry);
    }
    return entry;
  }
  snapshot = (id: string): AccountSnapshot => this.entry(id).snapshot;
  subscribe = (id: string, listener: () => void) => {
    const entry = this.entry(id);
    entry.listeners.add(listener);
    if (!entry.loaded && !entry.request) void this.read(id);
    return () => { entry.listeners.delete(listener); };
  };
  private publish(entry: Entry, snapshot: AccountSnapshot) {
    entry.snapshot = snapshot;
    for (const listener of entry.listeners) listener();
  }
  private accepts(entry: Entry, data: Account, sequence: number) {
    const previous = Date.parse(entry.snapshot.data?.checked_at ?? entry.snapshot.data?.observed_at ?? '');
    const incoming = Date.parse(data.checked_at ?? data.observed_at ?? '');
    return Number.isFinite(previous) && Number.isFinite(incoming) && previous !== incoming
      ? incoming > previous : sequence >= entry.applied;
  }
  async read(id: string, force = false): Promise<void> {
    const entry = this.entry(id);
    const pending = entry.request ?? (entry.scope
      ? [...this.entries.values()].find(other => other.scope === entry.scope && other.request)?.request : undefined);
    if (pending) {
      if (force && !pending.force) { await pending.promise; return this.read(id, true); }
      return pending.promise;
    }
    const generation = entry.generation, sequence = ++this.sequence;
    const request: Request = { force, controller: new AbortController(), promise: Promise.resolve() };
    entry.request = request;
    this.publish(entry, { ...entry.snapshot, loading: true });
    request.promise = Promise.resolve().then(() => this.load(id, force, request.controller.signal)).then(data => {
      if (entry.generation !== generation || entry.request !== request) return;
      const scope = data.scope_key;
      entry.scope = scope;
      const newer = scope ? [...this.entries.values()].find(target => target !== entry && target.scope === scope
        && target.snapshot.data && !this.accepts(target, data, sequence)) : undefined;
      if (newer) {
        entry.loaded = true;
        entry.applied = newer.applied;
        this.publish(entry, newer.snapshot);
        return;
      }
      for (const [profileId, target] of this.entries) {
        if (profileId !== id && (!scope || target.scope !== scope)) continue;
        if (!this.accepts(target, data, sequence)) continue;
        target.loaded = true;
        target.applied = sequence;
        this.publish(target, { data, loading: false });
      }
    }, error => {
      if (entry.generation !== generation || entry.request !== request) return;
      const httpStatus = error && typeof error === 'object' && 'httpStatus' in error ? error.httpStatus : null;
      const denied = httpStatus === 401 || httpStatus === 403;
      for (const [profileId, target] of this.entries) {
        if (profileId !== id && (!entry.scope || target.scope !== entry.scope)) continue;
        if (target.applied > sequence) continue;
        target.loaded = true;
        target.applied = sequence;
        this.publish(target, { data: denied ? undefined : target.snapshot.data, error, loading: false });
      }
    }).finally(() => { if (entry.request === request) entry.request = undefined; });
    return request.promise;
  }
  /** The event carries no PII. Fetch one local snapshot and share it with aliases. */
  updated(scope: string, profiles: string[] = []) {
    const ids = new Set(profiles);
    const targets: string[] = [];
    for (const [id, entry] of this.entries) {
      if (entry.scope !== scope && !ids.has(id)) continue;
      const changedScope = !!entry.scope && entry.scope !== scope;
      entry.generation++;
      entry.request?.controller.abort();
      entry.request = undefined;
      entry.scope = scope;
      entry.loaded = false;
      this.publish(entry, changedScope ? { loading: true } : { ...entry.snapshot, error: undefined });
      targets.push(id);
    }
    if (targets.length) void this.read(targets[0]!);
  }
  reset() {
    const scopes = new Set<string>();
    const refresh:string[]=[];
    for (const [id, entry] of this.entries) {
      entry.generation++;
      entry.request?.controller.abort();
      entry.request = undefined;
      entry.loaded = false;
      // A stream reset is not evidence of logout. Keep the last display while
      // mounted profiles obtain the Host's current local snapshot.
      if (entry.listeners.size && !scopes.has(entry.scope ?? id)) {
        scopes.add(entry.scope ?? id);
        refresh.push(id);
      }
    }
    for(const id of refresh)void this.read(id);
  }
}

export const claudeAccountSnapshots = new ClaudeAccountSnapshots((id, refresh, signal) =>
  read('agent_profiles.account', { id, refresh }, signal));

export function handleClaudeAccountEvent(event: { kind: string; payload?: unknown }) {
  if (event.kind !== 'agent_account.updated' || !event.payload || typeof event.payload !== 'object') return;
  const payload = event.payload as Record<string, unknown>;
  if (typeof payload.scope_key !== 'string') return;
  claudeAccountSnapshots.updated(payload.scope_key, Array.isArray(payload.profile_ids)
    ? payload.profile_ids.filter((id): id is string => typeof id === 'string') : []);
}
