/** Stable ledger marker: failure to confirm browser resource cleanup must
 * continue to block new work. Keep this fixed across display/localization;
 * Host persistence and recovery classify the exact marker. */
export const BROWSER_CLEANUP_UNCONFIRMED = 'Browser cleanup could not be confirmed.';

/** Trusted, bounded observations attached only to browser preflight rejections. */
export interface BrowserRecovery {
  action_executed: false;
  expected_revision: number | null;
  current_revision: number;
  next_action: 'review_snapshot' | 'read_snapshot' | 'wait_for_owner';
  snapshot?: Record<string, unknown>;
}

const recoveries = new WeakMap<object, BrowserRecovery>();

export function setBrowserRecovery(error: object, recovery: BrowserRecovery) {
  recoveries.set(error, recovery);
}

export function browserRecovery(error: object) {
  return recoveries.get(error);
}
