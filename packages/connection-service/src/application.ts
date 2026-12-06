import { randomUUID } from 'node:crypto';
import { serviceCall, defaultServiceDirectory } from './control.ts';

/** The desktop holds a liveness lease instead of a permanent remote grant. */
export class ApplicationConnectionLease {
  private id = randomUUID();
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;
  private pendingRecovery?: Promise<void>;
  private recoveryRequested = false;
  private attached = false;
  private closed = false;
  private closing?: Promise<void>;
  private abort = new AbortController();
  private directory: string;
  private onAttach?: (signal: AbortSignal) => Promise<void>;
  constructor(
    directory = defaultServiceDirectory(),
    onAttach?: (signal: AbortSignal) => Promise<void>,
  ) {
    this.directory = directory;
    this.onAttach = onAttach;
  }
  async open() {
    this.start();
    await this.beat();
    await this.pendingRecovery;
    return this;
  }
  /** Attachment and saved-login recovery must not delay the local desktop window. */
  start() {
    if (!this.closed && !this.timer) {
      void this.beat();
      this.timer = setInterval(() => void this.beat(), 5000);
    }
    return this;
  }
  private beat(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.pending) return this.pending;
    this.pending = (async () => {
      try {
        const attaching = !this.attached;
        await serviceCall(
          this.directory,
          this.attached ? 'application.heartbeat' : 'application.attach',
          { id: this.id },
          4000,
          this.abort.signal,
        );
        this.attached = true;
        if (attaching && !this.closed) this.recover();
      } catch {
        this.attached = false;
      }
    })().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  /** Saved-login recovery can outlive a lease interval; heartbeat independently. */
  private recover() {
    if (this.closed || !this.onAttach) return;
    this.recoveryRequested = true;
    if (this.pendingRecovery) return;
    this.pendingRecovery = (async () => {
      do {
        this.recoveryRequested = false;
        try {
          await this.onAttach!(this.abort.signal);
        } catch {
          // Recovery errors must not invalidate an otherwise healthy lease.
        }
      } while (this.recoveryRequested && !this.closed);
    })().finally(() => {
      this.pendingRecovery = undefined;
      // An attach may arrive between recovery completion and this finalizer.
      if (this.recoveryRequested && !this.closed) this.recover();
    });
  }
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      this.closed = true;
      clearInterval(this.timer);
      this.abort.abort();
      // A timed-out attach may already have reached the supervisor. Always send
      // release, and wait for its acknowledgement before reporting shutdown.
      await this.pending;
      await this.pendingRecovery;
      try {
        await serviceCall(this.directory, 'application.release', { id: this.id }, 12000);
      } catch (error) {
        // An absent supervisor owns no live connections. Other failures are
        // material: the lease may live until its expiry and must be reported.
        if (!['ENOENT', 'ECONNREFUSED'].includes(String((error as NodeJS.ErrnoException).code)))
          throw error;
      }
      this.attached = false;
    })());
  }
}
