/**
 * Pending milestone celebrations. The source is always an explicit Owner judgment
 * (a 👍 on a reply or call); this queue only delivers it to an animated avatar.
 * Entries wait until a matching avatar is on screen, so a celebration triggered
 * while the character strip is unmounted or the tab is hidden is not lost, and
 * expire so a stale one does not play long after the click.
 */
export const CELEBRATION_TTL_MS = 2 * 60 * 1000;

export interface CelebrationEntry {
  id: string;
  profileId: string;
  /** Conversation (or other surface) the celebration belongs to; null matches any avatar. */
  scope: string | null;
  expiresAt: number;
}

let entries: CelebrationEntry[] = [];
const listeners = new Set<() => void>();
let sequence = 0;

function prune(now: number) {
  entries = entries.filter((entry) => entry.expiresAt > now);
}

export function queueCelebration(profileIds: readonly string[], scope: string | null = null, now = Date.now()) {
  prune(now);
  for (const profileId of new Set(profileIds)) {
    // One pending celebration per avatar and scope; a newer click only extends it.
    entries = entries.filter((entry) => !(entry.profileId === profileId && entry.scope === scope));
    entries.push({ id: 'celebration-' + ++sequence, profileId, scope, expiresAt: now + CELEBRATION_TTL_MS });
  }
  listeners.forEach((listener) => listener());
}

/** Removes and returns the oldest live celebration this avatar may play. */
export function takeCelebration(profileId: string, scope: string | null, now = Date.now()): CelebrationEntry | null {
  prune(now);
  const entry = entries.find((item) => item.profileId === profileId && (item.scope === null || item.scope === scope));
  if (!entry) return null;
  entries = entries.filter((item) => item !== entry);
  return entry;
}

export function subscribeCelebrations(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test hook. */
export function resetCelebrations() {
  entries = [];
  listeners.clear();
}
