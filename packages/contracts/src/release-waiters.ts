/** Lets callers wait briefly for a keyed owner to finish instead of failing at once.
 * It grants nothing: every woken caller must re-check the owner synchronously. */
export class ReleaseWaiters {
  private waiting = new Map<string, Set<() => void>>();
  wait(key: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const waiters = this.waiting.get(key) ?? new Set<() => void>();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        waiters.delete(done);
        if (!waiters.size && this.waiting.get(key) === waiters) this.waiting.delete(key);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      waiters.add(done);
      this.waiting.set(key, waiters);
      signal?.addEventListener('abort', done, { once: true });
      if (signal?.aborted) done();
    });
  }
  release(key: string) {
    for (const done of [...(this.waiting.get(key) ?? [])]) done();
  }
}
