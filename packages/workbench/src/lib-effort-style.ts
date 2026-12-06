import { useSyncExternalStore } from 'react';

/**
 * Claude and Antigravity conversations have an effort panel of their own. A member can turn it off
 * and use the plain slider every other Agent has. It is a display choice kept on this computer,
 * like the theme: it takes effect at once and never changes the member's saved configuration.
 */
const KEY = 'crossnode.effort.plain';

/** Providers that have a panel of their own. */
export const hasAdvancedEffort = (provider: string) =>
  provider === 'claude' || provider === 'antigravity';

const listeners = new Set<() => void>();
/** Profile ids that turned the panel off: read once, then kept here. */
let off: Set<string> | null = null;

function turnedOff(): Set<string> {
  if (off) return off;
  let saved: unknown = [];
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    /* Unreadable or unavailable storage: every member keeps the default. */
  }
  const ids = Array.isArray(saved) ? saved : [];
  off = new Set(ids.filter((id): id is string => typeof id === 'string'));
  return off;
}

/** On unless this member turned it off. */
export const advancedEffort = (profileId: string) => !turnedOff().has(profileId);

export function setAdvancedEffort(profileId: string, on: boolean) {
  const next = new Set(turnedOff());
  if (on) next.delete(profileId);
  else next.add(profileId);
  off = next;
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch {
    /* The choice still holds until the page is reloaded. */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  // Another window changed it.
  const sync = (event: StorageEvent) => {
    if (event.key !== KEY && event.key !== null) return;
    off = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', sync);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', sync);
  };
}

export function useAdvancedEffort(profileId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => advancedEffort(profileId),
    () => true,
  );
}
