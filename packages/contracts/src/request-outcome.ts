const outcomes = new WeakMap<object, 'rejected' | 'unknown'>();

/** Execution evidence shared by the coordinator and database-only registries.
 * Use only before effects or after successful rollback of a database-only transaction.
 */
export function markRequestRejected(error: unknown) {
  if (error !== null && typeof error === 'object') outcomes.set(error, 'rejected');
}

export function requestErrorOutcome(error: unknown): 'rejected' | 'unknown' {
  return error !== null && typeof error === 'object'
    ? (outcomes.get(error) ?? 'unknown')
    : 'unknown';
}

export function recordRequestOutcome(error: unknown, outcome: 'rejected' | 'unknown') {
  if (error !== null && typeof error === 'object') outcomes.set(error, outcome);
}
