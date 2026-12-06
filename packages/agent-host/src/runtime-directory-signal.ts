import { watch, type FSWatcher } from 'node:fs';

/** One reader watches before inspecting files. The revision retains changes
 * received during asynchronous reads or stdout backpressure, before wait(). */
export class RuntimeDirectorySignal {
  revision = 0;
  private watcher?: FSWatcher;
  private wake?: () => void;
  private closed = false;

  constructor(directory: string, names: readonly string[]) {
    const changed = () => { ++this.revision; this.wake?.(); };
    try {
      this.watcher = watch(directory, (_event, filename) => {
        if (filename === null || names.includes(filename.toString())) changed();
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = undefined;
        changed();
      });
    } catch {
      // File reads retain validation/error reporting. A filesystem without
      // watch support still receives bounded polling, never a busy loop.
    }
  }

  async wait(observedRevision: number, signal?: AbortSignal): Promise<void> {
    if (this.closed || signal?.aborted || this.revision !== observedRevision) return;
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        this.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, 1000);
      this.wake = done;
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.wake?.();
  }
}
