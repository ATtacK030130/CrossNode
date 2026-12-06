import { watch, type FSWatcher } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

export function runtimeShutdownFilename(lease: string): string {
  if (!/^[a-f0-9]{48}$/.test(lease)) throw new Error('Invalid runtime shutdown lease.');
  // Ownership changes may name this path in an OS command. The capability
  // itself stays inside the private request bytes, never command arguments.
  return 'runtime-close-' + createHash('sha256').update(lease).digest('hex').slice(0,32) + '.json';
}

/** An explicit, lease-bound close request. This is not a heartbeat or a timer
 * that terminates a busy runtime when its network happens to be slow. */
export class RuntimeShutdownInbox {
  private watcher?: FSWatcher;
  private poll?: ReturnType<typeof setInterval>;
  private closed = false;
  private checking = false;
  private changed = false;
  private consumed = false;
  private readonlyFile: string;
  private lease: string;
  private stop: () => void;
  private constructor(file: string, lease: string, stop: () => void) {
    this.readonlyFile=file; this.lease=lease; this.stop=stop;
  }

  static async open(directory: string, lease: string, stop: () => void): Promise<RuntimeShutdownInbox> {
    const name = runtimeShutdownFilename(lease);
    const inbox = new RuntimeShutdownInbox(path.join(directory, name), lease, stop);
    // Watch before the initial read so a close published during startup is not lost.
    try {
      inbox.watcher = watch(directory, (_event, filename) => {
        if (filename === null || filename.toString() === name) void inbox.check();
      });
      inbox.watcher.on('error', () => inbox.watcher?.close());
    } catch {
      // Exhausted or unsupported OS watchers must not remove the explicit
      // stop channel. The same validated inbox is read below and by the poll.
    }
    // Filesystem notifications can be dropped or the watch can fail. A user
    // close request must remain deliverable while this owned runtime is busy.
    // This only checks the existing lease-bound inbox; it never stops on age.
    inbox.poll = setInterval(() => void inbox.check(), 1000);
    inbox.poll.unref?.();
    await inbox.check();
    return inbox;
  }

  close(): void { this.closed = true; this.watcher?.close(); clearInterval(this.poll); }

  private async check(): Promise<void> {
    if (this.closed || this.consumed) return;
    if (this.checking) { this.changed = true; return; }
    this.checking = true;
    try {
      do {
        this.changed = false;
        try {
          const stat = await fs.lstat(this.readonlyFile);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024 ||
              (process.getuid && stat.uid !== process.getuid())) continue;
          const request = JSON.parse(await fs.readFile(this.readonlyFile, 'utf8'));
          if (!this.closed && request?.version === 1 && request.lease === this.lease && request.action === 'close') {
            this.consumed = true;
            this.close();
            this.stop();
          }
        } catch { /* A missing, partial or invalid request never selects a runtime to stop. */ }
      } while (this.changed && !this.closed && !this.consumed);
    } finally { this.checking = false; }
  }
}
