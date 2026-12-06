import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const initializedEpochTables = new WeakSet<DatabaseSync>();

/** Persistent per-database identity; normal restarts retain it, restores rotate it. */
export function eventEpoch(db: DatabaseSync, rotate = false): string {
  if (rotate || !initializedEpochTables.has(db)) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS event_source_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)',
    );
    if (rotate) db.prepare("DELETE FROM event_source_metadata WHERE key='epoch'").run();
    db.prepare("INSERT OR IGNORE INTO event_source_metadata VALUES('epoch',?)").run(randomUUID());
    initializedEpochTables.add(db);
  }
  const row = db.prepare("SELECT value FROM event_source_metadata WHERE key='epoch'").get();
  if (row) return String(row.value);
  db.prepare("INSERT OR IGNORE INTO event_source_metadata VALUES('epoch',?)").run(randomUUID());
  return String(
    db.prepare("SELECT value FROM event_source_metadata WHERE key='epoch'").get()!.value,
  );
}
export function eventState(
  db: DatabaseSync,
  table: 'events' | 'management_events' | 'team_events' | 'session_events',
  target?: string,
) {
  const column = table === 'team_events' ? 'sequence' : 'seq';
  const where =
    target === undefined
      ? ''
      : table === 'team_events'
        ? ' WHERE team_id=?'
        : ' WHERE session_id=?';
  // Separate aggregates let SQLite seek each end of the index. Combining MIN
  // and MAX in one aggregate scans every retained event on each stream open.
  // Keep both seeks in one statement so they observe the same read snapshot.
  const statement = db.prepare(
    `SELECT (SELECT MIN(${column}) FROM ${table}${where}) AS first,` +
      `(SELECT MAX(${column}) FROM ${table}${where}) AS last`,
  );
  const row = target === undefined ? statement.get()! : statement.get(target, target)!;
  return {
    epoch: eventEpoch(db),
    first_sequence: Number(row.first ?? 0),
    last_sequence: Number(row.last ?? 0),
  };
}
