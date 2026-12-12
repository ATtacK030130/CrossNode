import type { DurableCursor } from '../../agent-host/src/durable-runtime.ts';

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
