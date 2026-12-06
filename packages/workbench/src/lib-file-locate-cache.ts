import { read } from './lib-api.ts';
import { fileName } from './lib-file-refs.ts';

export type FileLocateScope = {
  projectId: string;
  workspaceId?: string | null;
};

export type FileLocateBatchResponse = {
  items: Array<{ name: string; matches: string[] }>;
  stale?: boolean;
};

export type FileLocateTransport = {
  locateBatch: (scope: FileLocateScope, names: string[]) => Promise<FileLocateBatchResponse>;
  locateSingle?: (scope: FileLocateScope, name: string) => Promise<string[]>;
};

export type FileLocateCacheOptions = {
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  maxScopes?: number;
  maxEntriesPerScope?: number;
  maxBatchSize?: number;
  now?: () => number;
  scheduleFlush?: (fn: () => void) => void;
};

type CacheEntry = {
  matches: string[];
  expiresAt: number;
};

type PendingItem = {
  promise: Promise<string[]>;
  resolve: (matches: string[]) => void;
  reject: (error: unknown) => void;
};

type ScopeBucket = {
  scope: { projectId: string; workspaceId: string | null };
  entries: Map<string, CacheEntry>;
  inFlight: Map<string, Promise<string[]>>;
  pending: Map<string, PendingItem>;
  flushScheduled: boolean;
  missEpoch: number;
};

const DEFAULT_POSITIVE_TTL_MS = 120_000;
const DEFAULT_NEGATIVE_TTL_MS = 5_000;
const DEFAULT_MAX_SCOPES = 16;
const DEFAULT_MAX_ENTRIES_PER_SCOPE = 500;
const DEFAULT_MAX_BATCH_SIZE = 100;

function scopeKey(scope: FileLocateScope): string {
  return `${scope.projectId}\0${scope.workspaceId || 'primary'}`;
}

function isBatchUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'NOT_FOUND' || code === 'INVALID_REQUEST';
}

export class FileLocateCache {
  private readonly transport: FileLocateTransport;
  private readonly positiveTtlMs: number;
  private readonly negativeTtlMs: number;
  private readonly maxScopes: number;
  private readonly maxEntriesPerScope: number;
  private readonly maxBatchSize: number;
  private readonly now: () => number;
  private readonly scheduleFlush: (fn: () => void) => void;
  private readonly scopes = new Map<string, ScopeBucket>();
  private clearEpoch = 0;
  private batchUnsupported = false;

  constructor(transport: FileLocateTransport, options: FileLocateCacheOptions = {}) {
    this.transport = transport;
    this.positiveTtlMs = options.positiveTtlMs ?? DEFAULT_POSITIVE_TTL_MS;
    this.negativeTtlMs = options.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS;
    this.maxScopes = Math.max(1, options.maxScopes ?? DEFAULT_MAX_SCOPES);
    this.maxEntriesPerScope = Math.max(1, options.maxEntriesPerScope ?? DEFAULT_MAX_ENTRIES_PER_SCOPE);
    this.maxBatchSize = Math.max(1, options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE);
    this.now = options.now ?? Date.now;
    this.scheduleFlush = options.scheduleFlush ?? ((fn) => queueMicrotask(fn));
  }

  /**
   * 100% pure synchronous lookup safe during React render and StrictMode:
   * never mutates internal Maps or schedules work.
   */
  peek(scope: FileLocateScope, name: string): string[] | undefined {
    const bucket = this.scopes.get(scopeKey(scope));
    if (!bucket) return undefined;
    const entry = bucket.entries.get(name);
    if (!entry) return undefined;
    return this.now() < entry.expiresAt ? entry.matches : undefined;
  }

  locate(scope: FileLocateScope, name: string): Promise<string[]> {
    const { key, bucket } = this.getOrCreateScope(scope);
    const existing = bucket.entries.get(name);
    if (existing) {
      if (this.now() < existing.expiresAt) {
        bucket.entries.delete(name);
        bucket.entries.set(name, existing);
        return Promise.resolve(existing.matches);
      }
      bucket.entries.delete(name);
    }

    const active = bucket.inFlight.get(name);
    if (active) return active;

    let resolve!: (matches: string[]) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<string[]>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    bucket.inFlight.set(name, promise);
    bucket.pending.set(name, { promise, resolve, reject });
    if (!bucket.flushScheduled) {
      bucket.flushScheduled = true;
      this.scheduleFlush(() => {
        void this.flushScope(key, bucket);
      });
    }
    return promise;
  }

  invalidateMisses(projectId: string, workspaceId?: string | null): void {
    if (workspaceId !== undefined) {
      const bucket = this.scopes.get(scopeKey({ projectId, workspaceId }));
      if (bucket) this.clearBucketMisses(bucket);
      return;
    }
    for (const bucket of this.scopes.values()) {
      if (bucket.scope.projectId === projectId) {
        this.clearBucketMisses(bucket);
      }
    }
  }

  invalidateFile(scope: FileLocateScope, pathOrName: string): void {
    const trimmed = pathOrName.trim();
    if (!trimmed) return;
    const bucket = this.scopes.get(scopeKey(scope));
    if (!bucket) return;
    const base = fileName(trimmed).toLowerCase();
    const normalized = trimmed.replaceAll('\\', '/').replace(/^\.\//, '');
    for (const [entryName, entry] of bucket.entries) {
      if (
        entryName.toLowerCase() === base ||
        entry.matches.some(
          (match) =>
            match === pathOrName ||
            match === trimmed ||
            match === normalized ||
            match.replaceAll('\\', '/').replace(/^\.\//, '') === normalized,
        )
      ) {
        bucket.entries.delete(entryName);
      }
    }
  }

  clear(): void {
    this.scopes.clear();
    this.clearEpoch += 1;
    this.batchUnsupported = false;
  }

  private clearBucketMisses(bucket: ScopeBucket): void {
    bucket.missEpoch += 1;
    for (const [name, entry] of bucket.entries) {
      if (entry.matches.length === 0) {
        bucket.entries.delete(name);
      }
    }
  }

  private getOrCreateScope(scope: FileLocateScope): { key: string; bucket: ScopeBucket } {
    const key = scopeKey(scope);
    const existing = this.scopes.get(key);
    if (existing) {
      this.touchScope(key, existing);
      return { key, bucket: existing };
    }
    const bucket: ScopeBucket = {
      scope: { projectId: scope.projectId, workspaceId: scope.workspaceId || null },
      entries: new Map(),
      inFlight: new Map(),
      pending: new Map(),
      flushScheduled: false,
      missEpoch: 0,
    };
    this.scopes.set(key, bucket);
    while (this.scopes.size > this.maxScopes) {
      const oldestKey = this.scopes.keys().next().value;
      if (oldestKey === undefined) break;
      this.scopes.delete(oldestKey);
    }
    return { key, bucket };
  }

  private touchScope(key: string, bucket: ScopeBucket): void {
    this.scopes.delete(key);
    this.scopes.set(key, bucket);
  }

  private storeEntry(bucket: ScopeBucket, name: string, matches: string[], ttlMs: number): void {
    if (ttlMs <= 0) return;
    bucket.entries.delete(name);
    bucket.entries.set(name, {
      matches,
      expiresAt: this.now() + ttlMs,
    });
    while (bucket.entries.size > this.maxEntriesPerScope) {
      const oldestName = bucket.entries.keys().next().value;
      if (oldestName === undefined) break;
      bucket.entries.delete(oldestName);
    }
  }

  private async flushScope(key: string, bucket: ScopeBucket): Promise<void> {
    bucket.flushScheduled = false;
    const drained = [...bucket.pending.entries()];
    bucket.pending.clear();
    if (drained.length === 0) return;

    const capturedClearEpoch = this.clearEpoch;
    const capturedMissEpoch = bucket.missEpoch;

    const chunks: Array<Array<[string, PendingItem]>> = [];
    for (let i = 0; i < drained.length; i += this.maxBatchSize) {
      chunks.push(drained.slice(i, i + this.maxBatchSize));
    }

    await Promise.all(
      chunks.map((chunk) =>
        this.flushChunk(key, bucket, chunk, capturedClearEpoch, capturedMissEpoch),
      ),
    );
  }

  private async flushChunk(
    key: string,
    bucket: ScopeBucket,
    chunk: Array<[string, PendingItem]>,
    capturedClearEpoch: number,
    capturedMissEpoch: number,
  ): Promise<void> {
    if (this.batchUnsupported && this.transport.locateSingle) {
      await this.flushChunkSingle(key, bucket, chunk, capturedClearEpoch, capturedMissEpoch);
      return;
    }

    try {
      const response = await this.transport.locateBatch(
        bucket.scope,
        chunk.map(([name]) => name),
      );
      const byName = new Map(response.items.map((item) => [item.name, item.matches]));
      const canWrite = this.clearEpoch === capturedClearEpoch && this.scopes.get(key) === bucket;
      if (canWrite) this.touchScope(key, bucket);
      for (const [name, pending] of chunk) {
        if (bucket.inFlight.get(name) === pending.promise) bucket.inFlight.delete(name);
        const matches = byName.get(name) ?? [];
        if (canWrite) {
          if (matches.length > 0) {
            this.storeEntry(bucket, name, matches, this.positiveTtlMs);
          } else if (!response.stale && bucket.missEpoch === capturedMissEpoch) {
            this.storeEntry(bucket, name, matches, this.negativeTtlMs);
          }
        }
        pending.resolve(matches);
      }
    } catch (error) {
      if (isBatchUnsupportedError(error) && this.transport.locateSingle) {
        const anyFulfilled = await this.flushChunkSingle(
          key,
          bucket,
          chunk,
          capturedClearEpoch,
          capturedMissEpoch,
        );
        // Only latch batchUnsupported when single locate succeeds for the same scope,
        // proving the server lacks files.locate_batch rather than rejecting a missing workspace.
        if (anyFulfilled) this.batchUnsupported = true;
        return;
      }
      for (const [name, pending] of chunk) {
        if (bucket.inFlight.get(name) === pending.promise) bucket.inFlight.delete(name);
        pending.reject(error);
      }
    }
  }

  private async flushChunkSingle(
    key: string,
    bucket: ScopeBucket,
    chunk: Array<[string, PendingItem]>,
    capturedClearEpoch: number,
    capturedMissEpoch: number,
  ): Promise<boolean> {
    const locateSingle = this.transport.locateSingle!;
    const settled = await Promise.allSettled(
      chunk.map(([name]) => Promise.resolve().then(() => locateSingle(bucket.scope, name))),
    );
    const canWrite = this.clearEpoch === capturedClearEpoch && this.scopes.get(key) === bucket;
    let touched = false;
    let anyFulfilled = false;
    for (let i = 0; i < chunk.length; i += 1) {
      const [name, pending] = chunk[i]!;
      const outcome = settled[i]!;
      if (bucket.inFlight.get(name) === pending.promise) bucket.inFlight.delete(name);
      if (outcome.status === 'fulfilled') {
        anyFulfilled = true;
        const matches = outcome.value;
        if (canWrite) {
          if (!touched) {
            this.touchScope(key, bucket);
            touched = true;
          }
          if (matches.length > 0) {
            this.storeEntry(bucket, name, matches, this.positiveTtlMs);
          } else if (bucket.missEpoch === capturedMissEpoch) {
            this.storeEntry(bucket, name, matches, this.negativeTtlMs);
          }
        }
        pending.resolve(matches);
      } else {
        pending.reject(outcome.reason);
      }
    }
    return anyFulfilled;
  }
}

export const sharedFileLocateCache = new FileLocateCache({
  locateBatch: (scope, names) =>
    read('files.locate_batch', {
      project_id: scope.projectId,
      ...(scope.workspaceId ? { workspace_id: scope.workspaceId } : {}),
      names,
      limit: 1,
    }),
  locateSingle: (scope, name) =>
    read('files.locate', {
      project_id: scope.projectId,
      ...(scope.workspaceId ? { workspace_id: scope.workspaceId } : {}),
      name,
    }).then((result) => result.matches),
});
