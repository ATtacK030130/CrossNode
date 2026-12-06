type ExtensionEntry = { id: string; name?: unknown; definition_hash?: unknown };
type RecordedExtensionChanges = {
  added?: readonly ExtensionEntry[];
  removed?: readonly ExtensionEntry[];
  updated?: readonly ExtensionEntry[];
  skipped?: readonly ExtensionEntry[];
};
/** The part of a turn's session that records the extensions and changes it ran with. */
type SessionExtensions =
  | {
      native_session_id?: string | null;
      result?: { model_started?: boolean } | null;
      extensions?: {
        extensions?: readonly ExtensionEntry[];
        changes?: RecordedExtensionChanges | null;
      } | null;
    }
  | null
  | undefined;

export type TurnExtensionChanges = {
  added: string[];
  removed: string[];
  updated: string[];
  skipped: string[];
};

const nameOf = (entry: ExtensionEntry) =>
  typeof entry.name === 'string' && entry.name.trim() ? entry.name : entry.id;

/**
 * Authoritative extension changes computed by the Host for a turn, including extensions that
 * were skipped because they were not ready yet. Suppressed on turns that failed before the
 * model started (those changes never entered the native context and will be reported on the
 * next turn against the true resumed baseline).
 */
export function sessionExtensionChanges(session: SessionExtensions): TurnExtensionChanges | null {
  if (!session) return null;
  if (session.result?.model_started === false && !session.native_session_id) return null;
  const recorded = session.extensions?.changes;
  if (!recorded) return null;
  const changes: TurnExtensionChanges = {
    added: (recorded.added ?? []).map(nameOf),
    removed: (recorded.removed ?? []).map(nameOf),
    updated: (recorded.updated ?? []).map(nameOf),
    skipped: (recorded.skipped ?? []).map(nameOf),
  };
  return changes.added.length ||
    changes.removed.length ||
    changes.updated.length ||
    changes.skipped.length
    ? changes
    : null;
}

/**
 * How a turn's extensions differ from the turn its context continued from: extension changes
 * apply from the next turn on, so the conversation marks where they took effect.
 */
export function turnExtensionChanges(previous: SessionExtensions, current: SessionExtensions): TurnExtensionChanges | null {
  const before = previous?.extensions?.extensions;
  const after = current?.extensions?.extensions;
  if (!before || !after) return null;
  const earlier = new Map(before.map((entry) => [entry.id, entry]));
  const later = new Map(after.map((entry) => [entry.id, entry]));
  const changes: TurnExtensionChanges = { added: [], removed: [], updated: [], skipped: [] };
  for (const [id, entry] of later) {
    const prior = earlier.get(id);
    if (!prior) changes.added.push(nameOf(entry));
    else if (prior.definition_hash !== entry.definition_hash) changes.updated.push(nameOf(entry));
  }
  for (const [id, entry] of earlier) if (!later.has(id)) changes.removed.push(nameOf(entry));
  return changes.added.length || changes.removed.length || changes.updated.length ? changes : null;
}
