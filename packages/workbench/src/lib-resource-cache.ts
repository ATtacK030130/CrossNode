export interface ReadSnapshot<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
}

/** One explicitly scoped read, with one loader. No global string-key collisions,
 * persistence, polling, or mutation/permission caching. */
export class SharedReadResource<T> {
  private snapshot: ReadSnapshot<T> = { data: undefined, error: undefined, loading: true };
  private readonly empty: ReadSnapshot<T> = this.snapshot;
  private listeners = new Set<() => void>();
  private request: AbortController | undefined;
  private dirty = false;
  private updatedAt = 0;
  private seededUntil = 0;
  private readonly load: (signal: AbortSignal) => Promise<T>;
  private readonly maxIdleAgeMs: number;
  private readonly now: () => number;

  constructor(
    load: (signal: AbortSignal) => Promise<T>,
    maxIdleAgeMs = 60_000,
    now = Date.now,
    initialData?: T,
  ) {
    this.load = load;
    this.maxIdleAgeMs = maxIdleAgeMs;
    this.now = now;
    if (initialData !== undefined) {
      this.snapshot = { data: initialData, error: undefined, loading: false };
      this.updatedAt = now();
      this.seededUntil = this.updatedAt + Math.min(maxIdleAgeMs, 5_000);
    }
  }

  getSnapshot = (): ReadSnapshot<T> =>
    !this.listeners.size && this.now() - this.updatedAt > this.maxIdleAgeMs
      ? this.empty
      : this.snapshot;

  subscribe = (listener: () => void) => {
    if (!this.listeners.size && this.now() - this.updatedAt > this.maxIdleAgeMs) {
      this.snapshot = this.empty;
      this.seededUntil = 0;
    }
    this.listeners.add(listener);
    if (this.seededUntil && this.now() <= this.seededUntil) {
      // Fresh server-inlined bootstrap covers initial sibling mounts without redundant RPCs.
    } else {
      this.seededUntil = 0;
      this.refresh();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.request?.abort();
        this.request = undefined;
        this.dirty = false;
      }
    };
  };

  /** Apply a confirmed mutation result in place without triggering a loading flash. */
  patch = (updater: (current: T) => T) => {
    if (this.snapshot.data === undefined) return;
    const next = updater(this.snapshot.data);
    if (next === this.snapshot.data) return;
    this.updatedAt = this.now();
    this.publish({ ...this.snapshot, data: next });
  };

  /** A mutation/event during a read requires one trailing read, not its old reply. */
  reload = () => {
    this.seededUntil = 0;
    if (!this.listeners.size) {
      this.updatedAt = 0;
      this.snapshot = this.empty;
      return;
    }
    this.refresh(true);
  };

  private publish(snapshot: ReadSnapshot<T>) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }

  private refresh(invalidate = false) {
    if (this.request) {
      this.dirty ||= invalidate;
      return;
    }
    const request = new AbortController();
    this.request = request;
    this.publish({ ...this.snapshot, loading: true });
    void Promise.resolve()
      .then(() => this.load(request.signal))
      .then(
        (data) => {
          if (this.request !== request || request.signal.aborted || this.dirty) return;
          this.updatedAt = this.now();
          this.publish({ data, error: undefined, loading: false });
        },
        (error) => {
          if (this.request !== request || request.signal.aborted || this.dirty) return;
          const status =
            error && typeof error === 'object' && 'httpStatus' in error
              ? error.httpStatus
              : undefined;
          // Authentication failures must never leave previous-owner data visible.
          this.publish({
            data: status === 401 || status === 403 ? undefined : this.snapshot.data,
            error,
            loading: false,
          });
        },
      )
      .finally(() => {
        if (this.request !== request) return;
        this.request = undefined;
        if (this.dirty) {
          this.dirty = false;
          this.refresh();
        }
      });
  }
}
