import { setTimeout as delay } from 'node:timers/promises';
import type { DurableCursor } from '../../agent-host/src/durable-runtime.ts';

/** Only interrupt the wait between observer attempts. Do not restart a worker,
 * open a second reader, retry a submission or bypass a manual disconnection. */
export function observerRetry(signal: AbortSignal) {
  let sleeping: AbortController | undefined;
  let attempt = 0, lastWake = -Infinity, connectedAt: number | undefined;
  return {
    attached() { connectedAt = performance.now(); },
    wake() {
      const now = performance.now();
      if (!sleeping || sleeping.signal.aborted || signal.aborted || now - lastWake < 2000) return false;
      lastWake = now;
      sleeping.abort();
      return true;
    },
    async wait() {
      // A long healthy connection breaks a streak of failed attempts.
      if (connectedAt !== undefined && performance.now() - connectedAt >= 10_000) attempt = 0;
      connectedAt = undefined;
      const ms = [0, 250, 1000, 2000, 5000][Math.min(attempt++, 4)];
      if (!ms) { await delay(0, undefined, {signal}).catch(() => {}); return; }
      sleeping = new AbortController();
      const combined = AbortSignal.any([signal, sleeping.signal]);
      try { await delay(ms, undefined, {signal:combined}); }
      catch (error) { if (!combined.aborted) throw error; }
      finally { sleeping = undefined; }
    },
  };
}

/** Liveness is compatible with old readers. Catch-up is accepted only at the
 * exact cursor already committed by this observer, never as a journal frame. */
export function durableObserverProgress(value: Record<string, unknown>, digest: string, cursor: DurableCursor): boolean | undefined {
  if (value.lease_sha256 !== digest) throw new Error('Durable heartbeat owner changed.');
  if (value.cursor === undefined && value.caught_up === undefined) return;
  const position = value.cursor as Partial<DurableCursor> | null;
  if (!position || typeof position !== 'object' ||
      !Number.isSafeInteger(position.seq) || !Number.isSafeInteger(position.offset) ||
      position.seq !== cursor.seq || position.offset !== cursor.offset ||
      typeof value.caught_up !== 'boolean') throw new Error('Durable heartbeat cursor changed.');
  return value.caught_up;
}
