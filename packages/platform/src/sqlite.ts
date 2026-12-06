import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type SqliteProfile = 'ledger' | 'catalogue' | 'cache' | 'readonly';

export const DEFAULT_WAL_CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;
const STARTUP_COMPACTION_FREELIST_PAGES = 16384;
const STARTUP_INCREMENTAL_VACUUM_PAGES = 8192;
const PERIODIC_VACUUM_FREELIST_PAGES = 4096;
const PERIODIC_INCREMENTAL_VACUUM_PAGES = 1024;

export interface OpenSqliteOptions {
  profile?: SqliteProfile;
  busyTimeoutMs?: number;
  cacheSizeKiB?: number;
  foreignKeys?: boolean;
  /** Periodic PRAGMA wal_checkpoint(PASSIVE) interval for writable on-disk WAL databases.
   * Defaults to 5 minutes; set to 0 to disable. */
  walCheckpointIntervalMs?: number;
  /** Skip the O(1) startup freelist compaction check on catalogue/ledger databases. */
  skipStartupCompaction?: boolean;
}

export interface SqliteMigration {
  version: number;
  name: string;
  sql?: string;
  up?: (db: DatabaseSync) => void;
}

function attachPeriodicWalCheckpoint(db: DatabaseSync, intervalMs: number): void {
  const ref = new WeakRef(db);
  let closed = false;
  const timer = setInterval(() => {
    const target = ref.deref();
    if (closed || !target || !target.isOpen) {
      clearInterval(timer);
      return;
    }
    if (target.isTransaction) return;
    try {
      const autoVacuum = Number(target.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum ?? 0);
      if (autoVacuum === 2) {
        const freelist = Number(target.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0);
        if (freelist >= PERIODIC_VACUUM_FREELIST_PAGES) {
          target.exec(`PRAGMA incremental_vacuum(${PERIODIC_INCREMENTAL_VACUUM_PAGES});`);
        }
      }
    } catch {
      /* Ignore transient busy/closed errors during opportunistic incremental vacuum. */
    }
    try {
      target.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch {
      /* Ignore transient busy/closed errors; passive checkpoint never blocks readers or writers. */
    }
  }, intervalMs);
  timer.unref();

  const stop = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
  };

  const originalClose = db.close.bind(db);
  db.close = () => {
    stop();
    return originalClose();
  };

  const disposable = db as DatabaseSync & { [Symbol.dispose]?: () => void };
  if (typeof disposable[Symbol.dispose] === 'function') {
    const originalDispose = disposable[Symbol.dispose].bind(db);
    disposable[Symbol.dispose] = () => {
      stop();
      return originalDispose();
    };
  }
}

/** Centralized SQLite factory ensuring consistent WAL, busy_timeout, page cache,
 * and durability semantics across catalogue, ledger, backup, and cache databases. */
export function openSqliteDatabase(
  filename: string,
  options: OpenSqliteOptions = {},
): DatabaseSync {
  const profile = options.profile ?? 'catalogue';
  const busyTimeout = Math.max(0, Math.trunc(options.busyTimeoutMs ?? 5000));
  if (profile === 'readonly') {
    const db = new DatabaseSync(filename, { readOnly: true });
    const readonlyCacheKiB = Math.max(1024, Math.trunc(options.cacheSizeKiB ?? 16384));
    const readonlyPragmas = [`PRAGMA cache_size=-${readonlyCacheKiB};`];
    if (busyTimeout > 0) {
      readonlyPragmas.unshift(`PRAGMA busy_timeout=${busyTimeout};`);
    }
    db.exec(readonlyPragmas.join(' '));
    return db;
  }

  const db = new DatabaseSync(filename);
  const syncMode = profile === 'ledger' ? 'FULL' : 'NORMAL';
  const cacheKiB = Math.max(
    1024,
    Math.trunc(options.cacheSizeKiB ?? (profile === 'cache' ? 8192 : 65536)),
  );
  const pragmas = [
    'PRAGMA journal_mode=WAL;',
    `PRAGMA synchronous=${syncMode};`,
    `PRAGMA busy_timeout=${busyTimeout};`,
    'PRAGMA temp_store=MEMORY;',
    `PRAGMA cache_size=-${cacheKiB};`,
  ];
  if (options.foreignKeys === true) {
    pragmas.push('PRAGMA foreign_keys=ON;');
  }
  db.exec(pragmas.join(' '));

  const trimmedFilename = filename.trim();
  const isOnDiskDatabase = trimmedFilename.length > 0 && !trimmedFilename.includes(':memory:');
  if (
    (profile === 'catalogue' || profile === 'ledger') &&
    !options.skipStartupCompaction &&
    isOnDiskDatabase
  ) {
    try {
      const freelist = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0);
      if (freelist >= STARTUP_COMPACTION_FREELIST_PAGES) {
        const autoVacuum = Number(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum ?? 0);
        if (autoVacuum !== 2) {
          db.exec('PRAGMA auto_vacuum=INCREMENTAL; VACUUM;');
        } else {
          db.exec(`PRAGMA incremental_vacuum(${STARTUP_INCREMENTAL_VACUUM_PAGES});`);
        }
      }
    } catch {
      /* Ignore transient SQLITE_BUSY / readonly errors so startup never fails. */
    }
  }

  const checkpointIntervalMs =
    options.walCheckpointIntervalMs === undefined
      ? DEFAULT_WAL_CHECKPOINT_INTERVAL_MS
      : Math.max(0, Math.trunc(options.walCheckpointIntervalMs));
  if (checkpointIntervalMs > 0 && isOnDiskDatabase) {
    attachPeriodicWalCheckpoint(db, checkpointIntervalMs);
  }
  return db;
}

export function ensureSqliteMigrationsTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(
    namespace TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY(namespace, version)
  );`);
}

function migrationChecksum(migration: SqliteMigration): string {
  const body = migration.sql ?? migration.up?.toString() ?? '';
  return createHash('sha256')
    .update(`${migration.version}:${migration.name}:${body}`)
    .digest('hex');
}

/** Apply ordered, idempotent versioned schema migrations with checksum verification. */
export function applySqliteMigrations(
  db: DatabaseSync,
  namespace: string,
  migrations: readonly SqliteMigration[],
): { applied: number[]; currentVersion: number } {
  ensureSqliteMigrationsTable(db);
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    if (!Number.isInteger(item.version) || item.version < 1) {
      throw new Error(`Invalid SQLite migration version: ${item.version}`);
    }
    if (i > 0 && ordered[i - 1].version === item.version) {
      throw new Error(`Duplicate SQLite migration version ${item.version} in ${namespace}`);
    }
  }

  const existingRows = db
    .prepare('SELECT version, checksum FROM schema_migrations WHERE namespace=? ORDER BY version')
    .all(namespace) as Array<{ version: number; checksum: string }>;
  const existing = new Map(existingRows.map((row) => [Number(row.version), String(row.checksum)]));

  const applied: number[] = [];
  for (const migration of ordered) {
    const checksum = migrationChecksum(migration);
    const recorded = existing.get(migration.version);
    if (recorded !== undefined) {
      if (recorded !== checksum) {
        throw new Error(
          `SQLite migration checksum mismatch for ${namespace} v${migration.version} (${migration.name}).`,
        );
      }
      continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      if (migration.sql) db.exec(migration.sql);
      if (migration.up) migration.up(db);
      db.prepare(
        'INSERT INTO schema_migrations(namespace, version, name, checksum, applied_at) VALUES(?,?,?,?,?)',
      ).run(namespace, migration.version, migration.name, checksum, new Date().toISOString());
      db.exec('COMMIT');
      applied.push(migration.version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const maxExisting = existingRows.length ? Number(existingRows[existingRows.length - 1].version) : 0;
  const maxApplied = applied.length ? applied[applied.length - 1] : 0;
  return { applied, currentVersion: Math.max(maxExisting, maxApplied) };
}
