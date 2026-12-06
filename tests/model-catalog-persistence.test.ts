import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ModelCatalogCache } from '../packages/coordinator/src/model-catalog-cache.ts';
import { emptyModelCatalog, modelCatalogSchema, type ModelCatalog } from '../packages/agent-host/src/model-catalog.ts';

const start = Date.parse('2026-11-10T00:00:00.000Z');
const hour = 60 * 60 * 1000;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function catalog(id: string, at = start): ModelCatalog {
  return {
    ...emptyModelCatalog('claude'), checked_at: new Date(at).toISOString(),
    current_model: id,
    models: [{ id, name: id, reasoning_efforts: [{ id: 'high', name: 'High' }],
      default_reasoning_effort: 'high', is_default: true }],
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('A persisted successful catalog is immediately available after Host and database reopen', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-catalog-cache-'));
  const filename = path.join(directory, 'catalogue.sqlite');
  let db = new DatabaseSync(filename);
  let now = start;
  let notifications = 0;
  let cache = new ModelCatalogCache({ db, now: () => now, onChange: () => { notifications++; } });
  t.after(async () => {
    await cache.close(); db.close();
    const resolved = await fs.realpath(directory), temporary = await fs.realpath(os.tmpdir());
    assert.equal(path.dirname(resolved), temporary);
    assert(path.basename(resolved).startsWith('crossnode-model-catalog-cache-'));
    await fs.rm(resolved, { recursive: true });
  });
  db.exec("CREATE TABLE user_notes(text TEXT); INSERT INTO user_notes VALUES('untouched');");
  cache.seed('same-node-and-account', catalog('opus'));
  const before = cache.peek('same-node-and-account')!;
  assert.match(before.cache!.identity!, /^[a-f0-9]{64}$/);
  assert.match(before.cache!.content_version!, /^[a-f0-9]{64}$/);
  assert.equal(notifications, 1);
  await cache.close(); db.close();
  now += 2 * hour;
  db = new DatabaseSync(filename);
  cache = new ModelCatalogCache({ db, now: () => now, onChange: () => { notifications++; } });
  const restored = cache.peek('same-node-and-account')!;
  assert.equal(restored.current_model, 'opus');
  assert.equal(restored.checked_at, before.checked_at);
  assert.equal(restored.cache!.age_ms, 2 * hour);
  assert.equal(restored.cache!.content_version, before.cache!.content_version);
  assert.equal(restored.cache!.last_checked_at, before.cache!.last_checked_at);
  assert.equal(restored.cache!.status, 'hit');
  assert.equal(notifications, 1, 'loading saved metadata is not a catalog change');
  const read = await cache.read('same-node-and-account', async () => { throw new Error('No remote read expected'); });
  assert.equal(read.current_model, 'opus');
  assert.equal(db.prepare('SELECT text FROM user_notes').get()!.text, 'untouched');
  assert(modelCatalogSchema.safeParse(read).success);
});

test('An unchanged collection updates check time without replacing list order or emitting a change', async t => {
  let now = start;
  const changes: { key: string; value: ModelCatalog }[] = [];
  const cache = new ModelCatalogCache({ now: () => now, onChange: (key, value) => changes.push({ key, value }) });
  t.after(() => cache.close());
  const first = catalog('opus');
  first.models.push({ ...first.models[0], id: 'sonnet', name: 'Sonnet', is_default: false });
  first.models[0].reasoning_efforts.push({ id: 'low', name: 'Low' });
  cache.seed('original-key', first);
  const before = cache.peek('original-key')!;
  now += hour;
  const same = structuredClone(first);
  same.checked_at = new Date(now).toISOString();
  same.models.reverse(); same.models[1].reasoning_efforts.reverse();
  same.timings = { connection_ms: 5, runner_ms: 10, total_ms: 15, transport: 'local' };
  const refreshed = await cache.read('original-key', async () => same, { refresh: true });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].key, 'original-key');
  assert.equal(refreshed.cache!.content_version, before.cache!.content_version);
  assert.equal(refreshed.cache!.changed_at, before.cache!.changed_at);
  assert.equal(refreshed.cache!.last_checked_at, new Date(now).toISOString());
  assert.equal(refreshed.checked_at, same.checked_at);
  assert.deepEqual(refreshed.models, first.models);
  now++;
  const changed = structuredClone(same);
  changed.checked_at = new Date(now).toISOString();
  changed.models[0].reasoning_efforts.push({ id: 'medium', name: 'Medium' });
  cache.seed('original-key', changed);
  assert.equal(changes.length, 2);
  assert.notEqual(changes[1].value.cache!.content_version, before.cache!.content_version);
});

test('Alias target changes are preserved, versioned and available after cache reopen', async t => {
  const db = new DatabaseSync(':memory:');
  let now = start, changes = 0;
  let cache = new ModelCatalogCache({ db, now: () => now, onChange: () => { changes++; } });
  t.after(async () => { await cache.close(); db.close(); });
  const first = catalog('opus'); first.models[0].resolved_model = 'claude-opus-5-5';
  cache.seed('alias', first);
  const version = cache.peek('alias')!.cache!.content_version;
  now += hour;
  const next = catalog('opus', now); next.models[0].resolved_model = 'claude-opus-5-6';
  cache.seed('alias', next);
  assert.equal(changes, 2);
  assert.notEqual(cache.peek('alias')!.cache!.content_version, version);
  await cache.close();
  cache = new ModelCatalogCache({ db, now: () => now });
  assert.equal(cache.peek('alias')!.models[0].resolved_model, 'claude-opus-5-6');
});

test('Codex Fast capability and configured speed survive caching and independently update the picker', async t => {
  const db = new DatabaseSync(':memory:');
  let cache = new ModelCatalogCache({ db, now: () => start });
  t.after(async () => { await cache.close(); db.close(); });
  const base = catalog('astra');
  const [model] = base.models;
  const value: ModelCatalog = {
    ...base, provider: 'codex', current_fast_mode: true,
    models: [
      { ...model, supports_fast_mode: true },
      { ...model, id: 'standard', is_default: false, supports_fast_mode: false },
      { ...model, id: 'unreported', is_default: false },
    ],
  };
  cache.seed('codex', value);
  const before = cache.peek('codex')!;
  assert.deepEqual(before.models.map(model => model.supports_fast_mode), [true, false, undefined]);
  assert.equal(before.current_fast_mode, true);
  await cache.close();
  cache = new ModelCatalogCache({ db, now: () => start });
  assert.deepEqual(cache.peek('codex')!.models, before.models);
  assert.equal(cache.peek('codex')!.current_fast_mode, true);
  cache.seed('codex', { ...value, current_fast_mode: false });
  const standard = cache.peek('codex')!;
  assert.equal(standard.current_fast_mode, false);
  assert.notEqual(standard.cache!.content_version, before.cache!.content_version);
  standard.models[0].supports_fast_mode = false;
  cache.seed('codex', standard);
  const restricted = cache.peek('codex')!;
  assert.equal(restricted.models[0].supports_fast_mode, false);
  assert.notEqual(restricted.cache!.content_version, standard.cache!.content_version);
});

test('The default five-hour freshness uses collection time, not receipt of an old initializer', async t => {
  let now = start;
  const cache = new ModelCatalogCache({ now: () => now });
  t.after(() => cache.close());
  const initializer = catalog('opus');
  cache.seed('agent', initializer);
  now += 4 * hour;
  cache.seed('agent', initializer);
  assert.equal(cache.peek('agent')!.cache!.last_checked_at, new Date(now).toISOString());
  assert.equal(cache.peek('agent')!.cache!.age_ms, 4 * hour);
  now += hour - 1;
  let calls = 0;
  const fresh = await cache.read('agent', async () => { calls++; return catalog('new', now); });
  assert.equal(fresh.cache!.status, 'hit'); assert.equal(calls, 0);
  now++;
  const reply = deferred<ModelCatalog>();
  const stale = await cache.read('agent', () => { calls++; return reply.promise; });
  assert.equal(stale.cache!.status, 'stale');
  assert.equal(stale.current_model, 'opus');
  assert.equal(stale.cache!.refreshing, true);
  assert.equal(calls, 1);
  reply.resolve(catalog('new', now)); await tick();
  assert.equal(cache.peek('agent')!.current_model, 'new');
});

test('An old initializer cannot overwrite a newer collection or undo exact-identity invalidation', async t => {
  let now = start + 6 * hour;
  const cache = new ModelCatalogCache({ now: () => now });
  t.after(() => cache.close());
  cache.seed('agent', catalog('old', start));
  assert.equal(cache.peek('agent')!.cache!.status, 'stale');
  assert.equal(cache.peek('agent')!.cache!.refreshing, false, 'peek alone never refreshes');
  cache.seed('agent', catalog('new', now));
  const current = cache.peek('agent')!;
  now += hour;
  cache.seed('agent', catalog('old', start));
  assert.equal(cache.peek('agent')!.current_model, 'new');
  assert.equal(cache.peek('agent')!.cache!.last_checked_at, current.cache!.last_checked_at);
  cache.invalidate('agent');
  cache.seed('agent', current);
  assert.equal(cache.peek('agent')!.cache!.status, 'stale');
  assert.equal(cache.peek('different-account'), undefined);
});

test('Failed refreshes preserve the persisted catalog and respect a five-minute retry delay', async t => {
  const db = new DatabaseSync(':memory:');
  let now = start + 6 * hour, calls = 0;
  let cache = new ModelCatalogCache({ db, now: () => now });
  t.after(async () => { await cache.close(); db.close(); });
  cache.seed('agent', catalog('known-good'));
  const failure = async () => { calls++; return emptyModelCatalog('claude', 'MODEL_CATALOG_TIMEOUT'); };
  assert.equal((await cache.read('agent', failure)).current_model, 'known-good');
  await tick(); assert.equal(calls, 1);
  await cache.close();
  cache = new ModelCatalogCache({ db, now: () => now });
  assert.equal(cache.peek('agent')!.cache!.refresh_error, 'MODEL_CATALOG_TIMEOUT');
  now += 5 * 60 * 1000 - 1;
  await cache.read('agent', failure); await tick(); assert.equal(calls, 1);
  now++;
  await cache.read('agent', failure); await tick(); assert.equal(calls, 2);
  assert.equal(cache.peek('agent')!.current_model, 'known-good');
  await cache.read('agent', failure, { refresh: true }); assert.equal(calls, 3);
  const persisted = JSON.parse(db.prepare('SELECT catalog_json FROM agent_model_catalogs').get()!.catalog_json as string);
  assert.equal(persisted.current_model, 'known-good');
  assert.equal(persisted.reason, null);
});

test('Only whitelisted model metadata and hashed identities are persisted', async t => {
  const db = new DatabaseSync(':memory:');
  const cache = new ModelCatalogCache({ db, now: () => start });
  t.after(async () => { await cache.close(); db.close(); });
  const value = catalog('opus') as ModelCatalog & Record<string, unknown>;
  // `account` may hold only a sign-in flag and tier name; anything else is dropped.
  Object.assign(value, { account: { signed_in: true, token: 'SYNTHETIC_SECRET' } });
  value.profile = { password: 'SYNTHETIC_SECRET' };
  Object.assign(value.models[0], { private_response: 'SYNTHETIC_SECRET' });
  Object.assign(value.models[0].reasoning_efforts[0], { credentials: 'SYNTHETIC_SECRET' });
  value.timings = { connection_ms: 1, runner_ms: 2, total_ms: 3, transport: 'local' };
  cache.seed('SYNTHETIC_SECRET_IN_CALLER_KEY', value);
  const row = db.prepare('SELECT * FROM agent_model_catalogs').get()!;
  assert.match(row.identity as string, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(row), /SYNTHETIC_SECRET|password|private_response|credentials|timings/);
  assert.equal(cache.peek('SYNTHETIC_SECRET_IN_CALLER_KEY')!.current_model, 'opus');
});

test('Persistent metadata is bounded to 64 identities and recent local reads survive eviction', async t => {
  const db = new DatabaseSync(':memory:');
  let cache = new ModelCatalogCache({ db, now: () => start });
  t.after(async () => { await cache.close(); db.close(); });
  for (let index = 0; index < 64; index++) cache.seed('agent-' + index, catalog('model-' + index));
  cache.peek('agent-0');
  cache.seed('agent-64', catalog('model-64'));
  assert.equal(cache.peek('agent-1'), undefined);
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM agent_model_catalogs').get()!).count, 64);
  await cache.close(); cache = new ModelCatalogCache({ db, now: () => start });
  assert.equal(cache.peek('agent-1'), undefined);
  assert.equal(cache.peek('agent-0')!.current_model, 'model-0');
  assert.equal(cache.peek('agent-64')!.current_model, 'model-64');
});

test('Soft invalidation survives reopen and fences an older pending refresh', async t => {
  const db = new DatabaseSync(':memory:');
  let now = start;
  let cache = new ModelCatalogCache({ db, now: () => now });
  t.after(async () => { await cache.close(); db.close(); });
  cache.seed('agent-a', catalog('a')); cache.seed('agent-b', catalog('b'));
  const reply = deferred<ModelCatalog>();
  const waiting = cache.read('agent-a', () => reply.promise, { refresh: true });
  cache.invalidate('agent-a'); now += hour;
  reply.resolve(catalog('older-pending-result', now));
  assert.equal((await waiting).current_model, 'a');
  assert.equal(cache.peek('agent-a')!.cache!.status, 'stale');
  assert.equal(cache.peek('agent-b')!.cache!.status, 'hit');
  await cache.close(); cache = new ModelCatalogCache({ db, now: () => now });
  assert.equal(cache.peek('agent-a')!.current_model, 'a');
  assert.equal(cache.peek('agent-a')!.cache!.status, 'stale');
  assert.equal((await cache.read('agent-a', async () => catalog('new', now), { refresh: true })).current_model, 'new');
  assert.equal(cache.peek('agent-a')!.cache!.status, 'hit');
});

test('A newer initialization also wins over an older refresh rejection', async t => {
  let now = start;
  const cache = new ModelCatalogCache({ now: () => now });
  t.after(() => cache.close());
  cache.seed('agent', catalog('old'));
  const reply = deferred<ModelCatalog>();
  const waiting = cache.read('agent', () => reply.promise, { refresh: true });
  now += hour; cache.seed('agent', catalog('new', now));
  reply.reject(new Error('obsolete transport failure'));
  assert.equal((await waiting).current_model, 'new');
  assert.equal(cache.peek('agent')!.cache!.refresh_error, undefined);
});

test('Closing aborts a refresh and a late ignored-abort reply cannot replace saved choices', async t => {
  const db = new DatabaseSync(':memory:');
  let notifications = 0;
  const cache = new ModelCatalogCache({ db, now: () => start, onChange: () => { notifications++; } });
  t.after(() => db.close());
  cache.seed('agent', catalog('retained'));
  const reply = deferred<ModelCatalog>();
  let signal!: AbortSignal;
  const waiting = cache.read('agent', input => { signal = input; return reply.promise; }, { refresh: true });
  const rejected = assert.rejects(waiting);
  await tick();
  await cache.close(); await rejected;
  assert(signal.aborted);
  reply.resolve(catalog('late', start + hour)); await tick();
  assert.equal(notifications, 1);
  assert.equal(cache.peek('agent'), undefined);
  const persisted = JSON.parse(db.prepare('SELECT catalog_json FROM agent_model_catalogs').get()!.catalog_json as string);
  assert.equal(persisted.current_model, 'retained');
});
