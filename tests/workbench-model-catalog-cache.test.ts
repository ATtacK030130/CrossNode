import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelCatalogCache, modelCatalogKey } from '../packages/workbench/src/lib-model-catalog-cache.ts';

const key = (node_id: string, provider = 'claude') => modelCatalogKey({ node_id, provider });
const catalog = (name = 'Alpha', identity = 'account-a', checked_at = '2026-11-10T01:00:00.000Z') => ({
  source: 'agent', reason: null as string | null, checked_at,
  models: [{ id: 'model-a', name, reasoning_efforts: [{ id: 'high', name: 'High' }] }],
  cache: { identity, last_checked_at: checked_at },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
};

test('local snapshots do not wait for a remote refresh and share unchanged model options', async () => {
  const cache = new ModelCatalogCache<ReturnType<typeof catalog>>();
  const profile = key('node-a');
  cache.seed(profile, catalog());
  const original = cache.peek(profile)!.value.models;
  const remote = deferred<ReturnType<typeof catalog>>();
  const refreshing = cache.load(profile, async () => remote.promise, true);
  let reads = 0;
  const fetchLocal = async () => { reads++; return catalog('Alpha', 'account-a', '2026-11-10T02:00:00.000Z'); };
  const [first, second] = await Promise.all([
    cache.load(profile, fetchLocal, false, true), cache.load(profile, fetchLocal, false, true),
  ]);
  assert.equal(reads, 1);
  assert.equal(first.models, original);
  assert.equal(second.models, original);
  remote.resolve(catalog('Updated', 'account-a', '2026-11-10T03:00:00.000Z'));
  await refreshing;
  assert.equal(cache.peek(profile)!.value.models[0].name, 'Updated');
  assert.notEqual(cache.peek(profile)!.value.models, original);
});

test('soft invalidation retains choices and targets only the affected node and provider', () => {
  const cache = new ModelCatalogCache<ReturnType<typeof catalog>>();
  const a = key('node-a'), b = key('node-b'), otherProvider = key('node-a', 'codex');
  for (const profile of [a, b, otherProvider]) cache.seed(profile, catalog());
  const versions = [cache.snapshot(a), cache.snapshot(b), cache.snapshot(otherProvider)];
  const original = cache.peek(a)!.value;
  cache.invalidate({ node_id: 'node-a', provider: 'claude' });
  assert.equal(cache.peek(a)!.value, original);
  assert.equal(cache.peek(a)!.stale, true);
  assert.equal(cache.snapshot(a), versions[0] + 1);
  assert.equal(cache.snapshot(b), versions[1]);
  assert.equal(cache.snapshot(otherProvider), versions[2]);
});

test('node identity invalidation removes only its directory and rejects old in-flight completion', async () => {
  const cache = new ModelCatalogCache<ReturnType<typeof catalog>>();
  const a = key('node-a'), b = key('node-b');
  cache.seed(a, catalog()); cache.seed(b, catalog('Other node'));
  const remote = deferred<ReturnType<typeof catalog>>();
  const refresh = cache.load(a, async () => remote.promise, true);
  cache.invalidate({ node_id: 'node-a' }, true);
  assert.equal(cache.peek(a), null);
  assert.equal(cache.peek(b)!.value.models[0].name, 'Other node');
  remote.resolve(catalog('Late old identity'));
  await refresh;
  assert.equal(cache.peek(a), null);
});

test('a locally verified new identity cannot reuse or be overwritten by the previous account', async () => {
  const cache = new ModelCatalogCache<ReturnType<typeof catalog>>();
  const profile = key('node-a');
  cache.seed(profile, catalog());
  const oldRefresh = deferred<ReturnType<typeof catalog>>();
  const refreshing = cache.load(profile, async () => oldRefresh.promise, true);
  const before = cache.invalidation(profile);
  const pending = { ...catalog('', 'account-b'), models: [], source: 'unavailable', reason: 'MODEL_CATALOG_PENDING' };
  await cache.load(profile, async () => pending, false, true);
  assert.equal(cache.peek(profile), null);
  assert.equal(cache.invalidation(profile), before + 1, 'Mounted consumers must also discard their previous successful state');
  oldRefresh.resolve(catalog('Old account response', 'account-a', '2026-11-10T04:00:00.000Z'));
  await refreshing;
  assert.equal(cache.peek(profile), null);
  const next = await cache.load(profile, async () => catalog('New account', 'account-b'), false, true);
  assert.equal(next.cache.identity, 'account-b');
});

test('late local snapshots cannot roll back a newer directory, and failed refresh retains good choices', async () => {
  const cache = new ModelCatalogCache<ReturnType<typeof catalog>>();
  const profile = key('node-a');
  cache.seed(profile, catalog('Latest', 'account-a', '2026-11-10T04:00:00.000Z'));
  const models = cache.peek(profile)!.value.models;
  await cache.load(profile, async () => catalog('Old'), false, true);
  assert.equal(cache.peek(profile)!.value.models, models);
  await cache.load(profile, async () => ({ ...catalog(), source: 'unavailable', reason: 'MODEL_CATALOG_TIMEOUT', models: [] }), true);
  assert.equal(cache.peek(profile)!.value.models, models);
});
