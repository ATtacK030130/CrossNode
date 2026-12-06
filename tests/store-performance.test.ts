import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../packages/p0-host/src/store.ts';

test('grant event paging seeks within its own history and keeps cursor order and scope', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const expected: number[] = [];
  store.transaction(() => {
    for (let i = 0; i < 2500; i++) {
      const target = i % 500 === 0;
      const sequence = Number(store.event(target ? 'target' : 'other', null, 'activity', { i }));
      if (target) expected.push(sequence);
    }
  });
  const first = store.events('target', 0, 2);
  const rest = store.events('target', Number(first.at(-1)!.sequence), 10);
  assert.deepEqual(
    [...first, ...rest].map((event) => event.sequence),
    expected,
  );
  assert.deepEqual(
    [...first, ...rest].map((event) => event.payload),
    [0, 500, 1000, 1500, 2000].map((i) => ({ i })),
  );
  assert.deepEqual(store.events('missing', 0, 10), []);
  const plan = store.db
    .prepare(
      'EXPLAIN QUERY PLAN SELECT * FROM events WHERE grant_id=? AND seq>? ORDER BY seq LIMIT ?',
    )
    .all('target', 0, 2)
    .map((row) => String(row.detail))
    .join('\n');
  assert.match(plan, /SEARCH events USING INDEX .*\(grant_id=\? AND seq>\?\)/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test('opening an existing event database adds the seek index without changing history', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'crossnode-store-performance-'));
  t.after(async () => {
    const actual = await realpath(directory);
    assert.equal(path.dirname(actual), await realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-store-performance-'));
    await rm(actual, { recursive: true });
  });
  const filename = path.join(directory, 'operations.sqlite');
  const original = new Store(filename);
  let before: ReturnType<Store['localEvents']>;
  try {
    original.db.exec('DROP INDEX events_grant_seq');
    original.event('a', null, 'first', { value: 1 });
    original.event('b', null, 'second', { value: 2 });
    original.event('a', null, 'third', { value: 3 });
    before = original.localEvents();
  } finally {
    original.close();
  }
  const reopened = new Store(filename);
  try {
    assert.deepEqual(reopened.localEvents(), before);
    assert.deepEqual(
      reopened.events('a', 0, 100).map((event) => event.kind),
      ['first', 'third'],
    );
    assert.ok(
      reopened.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='events_grant_seq'")
        .get(),
    );
    assert.equal(reopened.event('a', null, 'fourth', {}), 4);
  } finally {
    reopened.close();
  }
});

test('non-browser operation pages use one query and preserve results, grant filters and pagination', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const grant = i === 2 ? 'other' : 'target';
    const { operation } = store.create(grant, 'commands_start', 'key_' + i, {});
    store.finish(operation.id, 'succeeded', { index: i, output: ['unchanged'] });
    ids.push(operation.id);
  }
  const prepare = store.db.prepare.bind(store.db);
  const queries: string[] = [];
  t.mock.method(store.db, 'prepare', (sql: string) => {
    queries.push(sql);
    return prepare(sql);
  });
  const first = store.page(undefined, 2, ['target']);
  assert.equal(queries.length, 1);
  assert.deepEqual(
    first.operations.map((operation) => operation.id),
    [ids[3], ids[1]],
  );
  assert.deepEqual(
    first.operations.map((operation) => operation.result),
    [3, 1].map((index) => ({ index, output: ['unchanged'] })),
  );
  assert.notEqual(first.next_cursor, null);
  const last = store.page(first.next_cursor!, 2, ['target']);
  assert.equal(queries.length, 2);
  assert.deepEqual(
    last.operations.map((operation) => operation.id),
    [ids[0]],
  );
  assert.equal(last.next_cursor, null);
});

test('browser operation reads still redact nested input values, including legacy stored results', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { operation } = store.create('g', 'browser_action', 'browser', { value: 'PRIVATE_INPUT' });
  const original = { text: 'echo PRIVATE_INPUT', nested: [{ value: 'PRIVATE_INPUT' }], ok: true };
  const expected = { text: 'echo [REDACTED]', nested: [{ value: '[REDACTED]' }], ok: true };
  // Legacy rows may contain unmasked results; reading them must remain safe.
  store.db
    .prepare("UPDATE operations SET status='succeeded',result_json=? WHERE id=?")
    .run(JSON.stringify(original), operation.id);
  for (const read of [
    () => store.get(operation.id, 'g'),
    () => store.localGet(operation.id),
    () => store.lookup('g', 'browser')!,
    () => store.page(undefined, 1).operations[0],
    () => store.localList(1)[0],
  ])
    assert.deepEqual(read().result, expected);
  store.finish(operation.id, 'succeeded', original);
  assert.deepEqual(
    JSON.parse(
      String(
        store.db.prepare('SELECT result_json FROM operations WHERE id=?').get(operation.id)
          ?.result_json,
      ),
    ),
    expected,
  );
});

test('nested Store.transaction uses savepoints so batch revoke commits atomically and rolls back cleanly', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());

  store.transaction(() => {
    store.revoke('grant-a', 'session_lost');
    store.revoke('grant-b', 'owner_revoked');
    assert.throws(() => {
      store.transaction(() => {
        store.revoke('grant-rolled-back', 'session_lost');
        throw new Error('inner failure');
      });
    }, /inner failure/);
  });

  assert.equal(store.revocationReason('grant-a'), 'session_lost');
  assert.equal(store.revocationReason('grant-b'), 'owner_revoked');
  assert.equal(store.revocationReason('grant-rolled-back'), null);

  assert.throws(() => {
    store.transaction(() => {
      store.revoke('grant-outer-rollback', 'session_lost');
      throw new Error('outer failure');
    });
  }, /outer failure/);

  assert.equal(store.revocationReason('grant-outer-rollback'), null);
});
