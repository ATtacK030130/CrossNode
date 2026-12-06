type Slot<T> = { key: string; abort: AbortController; promise: Promise<T>; users: number; value?: T; done: boolean };

/** Node preparation is shared; cancelling one conversation cannot cancel another waiter. */
export class CnsPreparation<T> {
  private slots = new Map<string, Slot<T>>();
  async run(node: string, key: string, prepare: (signal: AbortSignal) => Promise<T>,
    valid: (value: T) => boolean, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    let slot = this.slots.get(node);
    if (slot && (slot.key !== key || slot.abort.signal.aborted || slot.done && (!slot.value || !valid(slot.value)))) {
      this.invalidate(node); slot = undefined;
    }
    if (!slot) {
      const created: Slot<T> = { key, abort: new AbortController(), users: 0, done: false, promise: undefined! };
      this.slots.set(node, created);
      created.promise = Promise.resolve().then(() => prepare(created.abort.signal)).then(value => {
        created.abort.signal.throwIfAborted();
        created.value = value; created.done = true; return value;
      }, error => { if (this.slots.get(node) === created) this.slots.delete(node); throw error; });
      void created.promise.catch(() => {});
      slot = created;
    }
    const current = slot; current.users++;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown, value?: T) => {
        if (settled) return; settled = true; signal?.removeEventListener('abort', cancel);
        current.users--;
        if (!current.users && !current.done) {
          current.abort.abort();
          if (this.slots.get(node) === current) this.slots.delete(node);
        }
        error ? reject(error) : resolve(value!);
      };
      const cancel = () => finish(signal?.reason ?? new Error('CNS preparation cancelled'));
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      void current.promise.then(value => finish(undefined, value), error => finish(error));
    });
  }
  seed(node: string, key: string, value: T) {
    this.invalidate(node);
    this.slots.set(node, { key, value, done: true, users: 0, abort: new AbortController(), promise: Promise.resolve(value) });
  }
  invalidate(node: string): Promise<void> {
    const slot=this.slots.get(node);slot?.abort.abort();this.slots.delete(node);
    return slot?slot.promise.then(()=>{},()=>{}):Promise.resolve();
  }
  snapshot(node?: string): Array<{ node: string; key: string; done: boolean; users: number; value?: T }> {
    const out: Array<{ node: string; key: string; done: boolean; users: number; value?: T }> = [];
    for (const [id, slot] of this.slots) {
      if (node !== undefined && id !== node) continue;
      out.push({ node: id, key: slot.key, done: slot.done, users: slot.users, value: slot.value });
    }
    return out;
  }
  async close() { await Promise.all([...this.slots.keys()].map(node=>this.invalidate(node))); }
}
