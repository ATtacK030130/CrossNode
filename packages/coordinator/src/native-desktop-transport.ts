import { randomUUID } from 'node:crypto';
import { CrossnodeError } from '../../contracts/src/index.ts';

export type NativeWireEnvelope = {
  native_browser: 1;
  type: 'request';
  id: string;
  method: string;
  params: Record<string, unknown>;
};
export type NativeDesktopEvent = {
  native_browser: 1;
  type: 'event';
  browser_id?: string;
  event: string;
  params: Record<string, any>;
};

/** Inherited parent/child pipes only. Never attach this protocol to an HTTP route. */
export class NativeDesktopTransport {
  private readonly send: (envelope: NativeWireEnvelope) => void;
  private readonly pending = new Map<string, {
    resolve: (value: any) => void; reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private readonly listeners = new Set<(event: NativeDesktopEvent) => void>();
  private ready = false;
  ownerProfiles = false;
  private disposed = false;
  private readyWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  constructor(options: { send: (envelope: NativeWireEnvelope) => void }) { this.send = options.send; }

  waitReady(timeout = 15000): Promise<void> {
    if (this.disposed) return Promise.reject(new CrossnodeError('NATIVE_BROWSER_UNAVAILABLE', 'Desktop browser bridge is closed.'));
    if (this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const waiter = { resolve: () => { clearTimeout(timer); resolve(); },
        reject: (error: Error) => { clearTimeout(timer); reject(error); } };
      const timer = setTimeout(() => {
        this.readyWaiters.delete(waiter);
        reject(new CrossnodeError('NATIVE_BROWSER_UNAVAILABLE', 'Desktop browser bridge did not become ready.'));
      }, timeout);
      timer.unref();
      this.readyWaiters.add(waiter);
    });
  }

  request<T = any>(method: string, params: Record<string, unknown>, timeout = 30000): Promise<T> {
    if (this.disposed) return Promise.reject(new CrossnodeError('NATIVE_BROWSER_UNAVAILABLE', 'Desktop browser bridge is closed.'));
    if (this.pending.size >= 512) return Promise.reject(new CrossnodeError('BUSY', 'Desktop browser request queue is full.'));
    const id = 'native-' + randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CrossnodeError('NATIVE_BROWSER_TIMEOUT', 'Desktop browser request timed out: ' + method));
      }, timeout);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ native_browser: 1, type: 'request', id, method, params }); }
      catch (error) {
        clearTimeout(timer); this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  subscribe(listener: (event: NativeDesktopEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  handleLine(line: string): boolean {
    if (line.length > 24 * 1024 * 1024) { this.dispose('Desktop browser message exceeded its size limit.'); return false; }
    try { return this.receive(JSON.parse(line)); } catch { return false; }
  }

  receive(value: unknown): boolean {
    if (!value || typeof value !== 'object' || (value as any).native_browser !== 1) return false;
    const envelope = value as any;
    if (this.disposed) return true;
    if (envelope.type === 'response' && typeof envelope.id === 'string') {
      const pending = this.pending.get(envelope.id);
      if (!pending) return true;
      this.pending.delete(envelope.id); clearTimeout(pending.timer);
      if (envelope.ok === false || envelope.error) {
        const error = envelope.error;
        pending.reject(new CrossnodeError(typeof error?.code === 'string' ? error.code : 'NATIVE_BROWSER_ERROR',
          typeof error?.message === 'string' ? error.message : 'Native browser request failed.'));
      } else pending.resolve(envelope.result ?? envelope.data ?? {});
      return true;
    }
    if (envelope.type === 'event' && typeof envelope.event === 'string') {
      if (envelope.event === 'disconnected') {
        this.dispose(typeof envelope.params?.reason === 'string' ? envelope.params.reason : 'Native browser transport disconnected.');
        return true;
      }
      if (envelope.event === 'ready' && envelope.params?.protocol === 1) {
        this.ready = true;
        this.ownerProfiles = envelope.params.owner_profiles === true;
        for (const waiter of this.readyWaiters) waiter.resolve();
        this.readyWaiters.clear();
      }
      const event = { ...envelope, params: envelope.params ?? {} } as NativeDesktopEvent;
      for (const listener of this.listeners) listener(event);
      return true;
    }
    return false;
  }

  dispose(reason = 'Desktop browser bridge closed.') {
    if (this.disposed) return;
    this.disposed = true;
    this.ownerProfiles = false;
    const error = new CrossnodeError('NATIVE_BROWSER_UNAVAILABLE', reason);
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    for (const waiter of this.readyWaiters) waiter.reject(error);
    this.readyWaiters.clear();
    for (const listener of this.listeners) listener({ native_browser: 1, type: 'event', event: 'disconnected', params: {} });
    this.listeners.clear();
  }
}
