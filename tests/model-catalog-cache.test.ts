import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelCatalogCache } from '../packages/coordinator/src/model-catalog-cache.ts';
import { emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import type { ModelCatalog } from '../packages/agent-host/src/model-catalog.ts';

function catalog(id: string): ModelCatalog {
  return {
    ...emptyModelCatalog('claude'),
    current_model: id,
    models: [
      { id, name: id, reasoning_efforts: [], default_reasoning_effort: null, is_default: true },
    ],
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('Antigravity command announcements round-trip through the catalog and invalidate capability metadata', () => {
  const changes: ModelCatalog[] = [];
  const cache = new ModelCatalogCache({ onChange: (_key, value) => changes.push(value) });
  const key = 'node-one/antigravity/native-a';
  const value: ModelCatalog = { ...catalog('neon'), provider: 'antigravity' };
  const commands = [{ name: 'compact', description: 'Compact context' }];
  cache.seed(key, { ...value, slash_commands: commands });
  assert.deepEqual(cache.peek(key)?.slash_commands, commands);
  cache.seed(key, { ...value, slash_commands: [] });
  assert.deepEqual(cache.peek(key)?.slash_commands, []);
  assert.deepEqual(changes.map(change => change.slash_commands), [commands, []]);
  cache.close();
});

test('Cold concurrent model requests share one reader and later reads reuse its successful result', async () => {
  const cache = new ModelCatalogCache();
  const reply = deferred<ModelCatalog>();
  let calls = 0;
  const loader = () => {
    calls++;
    return reply.promise;
  };
  const first = cache.read('node-one/claude/native-a', loader);
  const second = cache.read('node-one/claude/native-a', loader);
  reply.resolve(catalog('first-model'));
  assert.equal((await first).current_model, 'first-model');
  assert.equal((await second).current_model, 'first-model');
  assert.equal((await cache.read('node-one/claude/native-a', loader)).current_model, 'first-model');
  assert.equal(calls, 1);
});

test('A forced model refresh bypasses fresh cache and concurrent refreshes share one new result', async () => {
  const cache = new ModelCatalogCache();
  cache.seed('same-agent', catalog('old-model'));
  const reply = deferred<ModelCatalog>();
  let calls = 0;
  const loader = () => {
    calls++;
    return reply.promise;
  };
  const first = cache.read('same-agent', loader, { refresh: true });
  const second = cache.read('same-agent', loader, { refresh: true });
  reply.resolve(catalog('new-model'));
  assert.equal((await first).current_model, 'new-model');
  assert.equal((await second).current_model, 'new-model');
  assert.equal(calls, 1);
  assert.equal((await cache.read('same-agent', loader)).current_model, 'new-model');
});

test(
  'An expired model catalog stays available while one background refresh updates it',
  { timeout: 2000 },
  async (t) => {
    let now = 100;
    const cache = new ModelCatalogCache({ ttlMs: 50, now: () => now });
    cache.seed('agent', catalog('cached-model'));
    now += 51;
    const reply = deferred<ModelCatalog>();
    t.after(() => reply.resolve(catalog('refreshed-model')));
    let calls = 0;
    const loader = () => {
      calls++;
      return reply.promise;
    };
    assert.equal((await cache.read('agent', loader)).current_model, 'cached-model');
    assert.equal((await cache.read('agent', loader)).current_model, 'cached-model');
    await tick();
    assert.equal(calls, 1);
    reply.resolve(catalog('refreshed-model'));
    await tick();
    assert.equal((await cache.read('agent', loader)).current_model, 'refreshed-model');
  },
);

test('An unavailable refresh cannot overwrite a previously successful model catalog', async () => {
  const cache = new ModelCatalogCache();
  cache.seed('agent', catalog('last-good-model'));
  const failed = await cache.read(
    'agent',
    async () => emptyModelCatalog('claude', 'MODEL_CATALOG_TIMEOUT'),
    { refresh: true },
  );
  assert.equal(failed.reason, 'MODEL_CATALOG_TIMEOUT');
  let reads = 0;
  const good = await cache.read('agent', async () => {
    reads++;
    return catalog('unexpected');
  });
  assert.equal(good.current_model, 'last-good-model');
  assert.equal(reads, 0);
});

test('A failed cold lookup is not retained as a successful catalog and can be retried', async () => {
  const cache = new ModelCatalogCache();
  let calls = 0;
  const loader = async () =>
    ++calls === 1
      ? emptyModelCatalog('claude', 'MODEL_CATALOG_TIMEOUT')
      : catalog('recovered-model');
  assert.equal((await cache.read('agent', loader)).reason, 'MODEL_CATALOG_TIMEOUT');
  assert.equal((await cache.read('agent', loader)).current_model, 'recovered-model');
  assert.equal(calls, 2);
});

test('Node and native configuration identities never share cached model lists', async () => {
  const cache = new ModelCatalogCache();
  const identities = [
    'node-one/r1/claude/native-a',
    'node-one/r2/claude/native-a',
    'node-two/r1/claude/native-a',
    'node-one/r1/claude/native-b',
  ];
  let calls = 0;
  for (const [index, identity] of identities.entries()) {
    assert.equal(
      (
        await cache.read(identity, async () => {
          calls++;
          return catalog('model-' + index);
        })
      ).current_model,
      'model-' + index,
    );
  }
  for (const [index, identity] of identities.entries()) {
    assert.equal(
      (
        await cache.read(identity, async () => {
          throw new Error('Unexpected cache miss');
        })
      ).current_model,
      'model-' + index,
    );
  }
  assert.equal(calls, identities.length);
});

test('Catalog entries are bounded and recently used identities survive least-recent eviction', async () => {
  const cache = new ModelCatalogCache({ maxEntries: 2 });
  cache.seed('a', catalog('model-a'));
  cache.seed('b', catalog('model-b'));
  await cache.read('a', async () => {
    throw new Error('Unexpected cache miss');
  });
  cache.seed('c', catalog('model-c'));
  assert.equal(
    (
      await cache.read('a', async () => {
        throw new Error('Recently used entry was evicted');
      })
    ).current_model,
    'model-a',
  );
  assert.equal(
    (await cache.read('b', async () => catalog('model-b-reloaded'))).current_model,
    'model-b-reloaded',
  );
});

test('A background failure retains the last good list and retries only after backoff or explicit refresh', async () => {
  let now = 100;
  const cache = new ModelCatalogCache({ ttlMs: 50, retryMs: 5000, now: () => now });
  cache.seed('agent', catalog('last-good-model'));
  now += 51;
  let calls = 0;
  const loader = async () => {
    calls++;
    return emptyModelCatalog('claude', 'MODEL_CATALOG_TIMEOUT');
  };
  assert.equal((await cache.read('agent', loader)).current_model, 'last-good-model');
  await tick();
  assert.equal(calls, 1);
  assert.equal((await cache.read('agent', loader)).current_model, 'last-good-model');
  await tick();
  assert.equal(calls, 1, 'polling must not restart a failed reader on every render');
  await cache.read('agent', loader, { refresh: true });
  assert.equal(calls, 2, 'explicit refresh bypasses failure backoff');
  now += 5001;
  assert.equal((await cache.read('agent', loader)).current_model, 'last-good-model');
  await tick();
  assert.equal(calls, 3);
});

test(
  'Closing a catalog cache aborts and awaits its owned reader instead of leaving background work',
  { timeout: 2000 },
  async () => {
    const cache = new ModelCatalogCache();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let aborted = false;
    let stopped = false;
    const read = cache.read('agent', async (signal) => {
      started();
      try {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
          if (signal.aborted) {
            aborted = true;
            reject(signal.reason);
          }
        });
        return catalog('late-model');
      } finally {
        stopped = true;
      }
    });
    const rejected = assert.rejects(read);
    await ready;
    await cache.close();
    await rejected;
    assert.equal(aborted, true);
    assert.equal(stopped, true);
  },
);

test('A newer seeded catalog wins a race with an older in-progress refresh', async () => {
  const cache = new ModelCatalogCache();
  cache.seed('agent', catalog('first-model'));
  const reply = deferred<ModelCatalog>();
  const refreshing = cache.read('agent', () => reply.promise, { refresh: true });
  cache.seed('agent', catalog('newer-loaded-model'));
  reply.resolve(catalog('older-refresh-model'));
  await refreshing;
  assert.equal(
    (
      await cache.read('agent', async () => {
        throw new Error('Seeded result was lost');
      })
    ).current_model,
    'newer-loaded-model',
  );
});

test('Unavailable seeded metadata cannot replace a good catalog or manufacture a cache hit', async () => {
  const cache = new ModelCatalogCache();
  cache.seed('good', catalog('good-model'));
  cache.seed('good', emptyModelCatalog('claude', 'MODEL_CATALOG_UNAVAILABLE'));
  cache.seed('empty', emptyModelCatalog('claude', 'MODEL_CATALOG_UNAVAILABLE'));
  assert.equal(
    (
      await cache.read('good', async () => {
        throw new Error('Good seed was replaced');
      })
    ).current_model,
    'good-model',
  );
  let calls = 0;
  assert.equal(
    (
      await cache.read('empty', async () => {
        calls++;
        return catalog('fresh-model');
      })
    ).current_model,
    'fresh-model',
  );
  assert.equal(calls, 1);
});

test('Cache metadata preserves the actual read time and reports stale refresh errors without presenting fresh success', async () => {
  let now = 100;
  const cache = new ModelCatalogCache({ ttlMs: 50, now: () => now });
  const original = catalog('old-model');
  original.checked_at = '2026-10-27T00:00:00.000Z';
  cache.seed('agent', original);
  const fresh = await cache.read('agent', async () => {
    throw new Error('Unexpected refresh');
  });
  assert.equal(fresh.cache?.status, 'hit');
  assert.equal(fresh.cache?.age_ms, 0);
  now += 60;
  const reply = deferred<ModelCatalog>();
  const stale = await cache.read('agent', () => reply.promise);
  assert.equal(stale.checked_at, original.checked_at);
  assert.equal(stale.cache?.status, 'stale');
  assert.equal(stale.cache?.refreshing, true);
  assert.equal(stale.cache?.age_ms, 60);
  reply.resolve(emptyModelCatalog('claude', 'MODEL_CATALOG_TIMEOUT'));
  await tick();
  const failedRefresh = await cache.read('agent', async () => {
    throw new Error('Backoff bypassed');
  });
  assert.equal(failedRefresh.checked_at, original.checked_at);
  assert.equal(failedRefresh.current_model, 'old-model');
  assert.equal(failedRefresh.cache?.status, 'stale');
  assert.equal(failedRefresh.cache?.refreshing, false);
  assert.equal(failedRefresh.cache?.refresh_error, 'MODEL_CATALOG_TIMEOUT');
  await cache.close();
  await assert.rejects(cache.read('agent', async () => catalog('should-not-run')));
});
