import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  applySqliteMigrations,
  openSqliteDatabase,
  type SqliteMigration,
} from '../packages/platform/src/sqlite.ts';

test('openSqliteDatabase applies standardized WAL/busy_timeout/synchronous/cache profiles and readonly access', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-sqlite-mgr-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ledgerFile = path.join(dir, 'operations.sqlite');
  const ledger = openSqliteDatabase(ledgerFile, { profile: 'ledger' });
  try {
    assert.equal(String((ledger.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toLowerCase(), 'wal');
    assert.equal(Number((ledger.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous), 2); // FULL = 2
    assert.equal(Number((ledger.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout), 5000);
    assert.equal(Number((ledger.prepare('PRAGMA cache_size').get() as { cache_size: number }).cache_size), -65536);
  } finally {
    ledger.close();
  }

  const catFile = path.join(dir, 'catalogue.sqlite');
  const catalogue = openSqliteDatabase(catFile, { profile: 'catalogue' });
  try {
    catalogue.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT)');
    catalogue.prepare('INSERT INTO items VALUES(1, ?)').run('alpha');
    assert.equal(Number((catalogue.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous), 1); // NORMAL = 1
    assert.equal(Number((catalogue.prepare('PRAGMA cache_size').get() as { cache_size: number }).cache_size), -65536);
  } finally {
    catalogue.close();
  }

  const cacheFile = path.join(dir, 'cache.sqlite');
  const cacheDb = openSqliteDatabase(cacheFile, { profile: 'cache' });
  try {
    assert.equal(Number((cacheDb.prepare('PRAGMA cache_size').get() as { cache_size: number }).cache_size), -8192);
  } finally {
    cacheDb.close();
  }

  const ro = openSqliteDatabase(catFile, { profile: 'readonly' });
  try {
    assert.equal((ro.prepare('SELECT name FROM items WHERE id=1').get() as { name: string }).name, 'alpha');
    assert.equal(Number((ro.prepare('PRAGMA cache_size').get() as { cache_size: number }).cache_size), -16384);
    assert.throws(() => ro.exec("INSERT INTO items VALUES(2, 'denied')"));
  } finally {
    ro.close();
  }
});

test('openSqliteDatabase periodic PASSIVE WAL checkpoint runs safely, clears on close, and does not keep Node alive', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-sqlite-wal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const dbFile = path.join(dir, 'periodic.sqlite');
  const db = openSqliteDatabase(dbFile, {
    profile: 'catalogue',
    walCheckpointIntervalMs: 25,
  });
  let checkpointExecs = 0;
  const originalExec = db.exec.bind(db);
  db.exec = (sql: string) => {
    if (sql.includes('wal_checkpoint(PASSIVE)')) checkpointExecs++;
    return originalExec(sql);
  };

  db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, body TEXT)');
  db.prepare('INSERT INTO items VALUES(1, ?)').run('x'.repeat(8192));

  // Wait for at least one periodic passive checkpoint to run.
  const deadline = Date.now() + 2000;
  while (checkpointExecs === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(checkpointExecs >= 1, `Expected periodic passive checkpoint to run, got ${checkpointExecs}`);

  // Closing the database must stop the timer immediately with zero post-close ticks.
  db.close();
  const countAtClose = checkpointExecs;
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(checkpointExecs, countAtClose, 'Checkpoint timer must not fire after db.close()');

  // An open database with the periodic checkpoint timer enabled must NOT add a ref'd Timeout
  // handle that would keep Node's event loop alive.
  const probeFile = path.join(dir, 'unref-probe.sqlite');
  const timeoutsBefore = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const probeDb = openSqliteDatabase(probeFile, {
    profile: 'catalogue',
    walCheckpointIntervalMs: 50,
  });
  try {
    const timeoutsAfter = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
    assert.equal(
      timeoutsAfter,
      timeoutsBefore,
      'Periodic WAL checkpoint timer must be unref()d so it never keeps Node alive',
    );
  } finally {
    probeDb.close();
  }
});

test('applySqliteMigrations is idempotent, transactional on error, and rejects altered historical migrations', () => {
  const db = openSqliteDatabase(':memory:', { profile: 'catalogue' });
  const migrations: SqliteMigration[] = [
    { version: 1, name: 'init_items', sql: 'CREATE TABLE items(id INTEGER PRIMARY KEY, title TEXT NOT NULL)' },
    {
      version: 2,
      name: 'seed_default',
      up(conn) {
        conn.prepare('INSERT INTO items(id, title) VALUES(1, ?)').run('hello');
      },
    },
  ];
  const r1 = applySqliteMigrations(db, 'test_ns', migrations);
  assert.deepEqual(r1, { applied: [1, 2], currentVersion: 2 });

  // Second run is a clean no-op
  const r2 = applySqliteMigrations(db, 'test_ns', migrations);
  assert.deepEqual(r2, { applied: [], currentVersion: 2 });

  // Altered checksum fails fast
  assert.throws(
    () =>
      applySqliteMigrations(db, 'test_ns', [
        { version: 1, name: 'init_items', sql: 'CREATE TABLE items(id INTEGER PRIMARY KEY)' },
      ]),
    /checksum mismatch/i,
  );

  // Failed migration rolls back atomically
  assert.throws(() =>
    applySqliteMigrations(db, 'test_ns', [
      ...migrations,
      {
        version: 3,
        name: 'broken_step',
        sql: "INSERT INTO items(id, title) VALUES(2, 'partial'); SELECT * FROM nonexistent_table;",
      },
    ]),
  );
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n), 1);
  db.close();
});
