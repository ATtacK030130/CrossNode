import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModelCatalogRefreshLoop, MODEL_CATALOG_CHECK_INTERVAL_MS } from '../packages/coordinator/src/model-catalog-refresh.ts';
import { catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';

const profile = (node_id = 'local', executable = '/fixture/claude') =>
  catalogProfileSchema.parse({ node_id, executable, provider: 'claude' });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('Host startup is nonblocking and background checks repeat every five hours without menu activity', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const loop = new ModelCatalogRefreshLoop({ profiles: () => [profile()],
    identity: async p => p.node_id, eligible: () => true,
    refresh: async p => { calls.push(p.node_id); } });
  t.after(() => loop.stop());
  loop.start();
  assert.deepEqual(calls, [], 'starting the Host must not synchronously collect metadata');
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual(calls, ['local']);
  assert.equal(MODEL_CATALOG_CHECK_INTERVAL_MS, 18_000_000);
  t.mock.timers.tick(MODEL_CATALOG_CHECK_INTERVAL_MS - 1); await settle();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1); await settle();
  assert.equal(calls.length, 2);
  loop.stop();
  t.mock.timers.tick(MODEL_CATALOG_CHECK_INTERVAL_MS); await settle();
  assert.equal(calls.length, 2);
});

test('disconnected nodes stay due until normal connection; equivalent profiles and renames do not recollect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let connected = false;
  let saved = [profile('remote'), { ...profile('remote'), name: 'Second display name' }];
  const calls: string[] = [];
  const loop = new ModelCatalogRefreshLoop({ profiles: () => saved,
    identity: async p => p.node_id + p.executable, eligible: () => connected,
    refresh: async p => { calls.push(p.executable!); } });
  t.after(() => loop.stop()); loop.start();
  t.mock.timers.tick(1500); await settle(); assert.equal(calls.length, 0);
  connected = true; loop.notify();
  t.mock.timers.tick(1); await settle(); assert.equal(calls.length, 1);
  loop.notify(); t.mock.timers.tick(1); await settle(); assert.equal(calls.length, 1);
  saved = [profile('remote', '/new/claude')]; loop.notify();
  t.mock.timers.tick(1); await settle(); assert.equal(calls.length, 2);
  connected = false; t.mock.timers.tick(MODEL_CATALOG_CHECK_INTERVAL_MS); await settle();
  assert.equal(calls.length, 2, 'periodic collection must not connect a disabled node');
});

test('pending checks are sequential, coalesced, and shutdown never starts the next profile', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  const calls: string[] = [];
  const loop = new ModelCatalogRefreshLoop({ profiles: () => [profile('a'), profile('b')],
    identity: async p => p.node_id, eligible: () => true,
    refresh: async p => { calls.push(p.node_id); await new Promise<void>(resolve => { release = resolve; }); } });
  t.after(() => loop.stop()); loop.start();
  t.mock.timers.tick(1500); await settle();
  loop.notify(); loop.notify(); await settle();
  assert.deepEqual(calls, ['a']);
  loop.stop(); release(); await loop.settled();
  assert.deepEqual(calls, ['a']);
});

test('restarting the refresh service checks again even when a previous process already checked', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const options = { profiles: () => [profile()], identity: async () => 'same-account',
    eligible: () => true, refresh: async () => { calls++; } };
  const first = new ModelCatalogRefreshLoop(options); first.start();
  t.mock.timers.tick(1500); await settle(); first.stop();
  const second = new ModelCatalogRefreshLoop(options); t.after(() => second.stop()); second.start();
  t.mock.timers.tick(1500); await settle(); assert.equal(calls, 2);
});
