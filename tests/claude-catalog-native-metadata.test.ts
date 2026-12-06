import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { claudeModels, modelCatalogSchema } from '../packages/agent-host/src/model-catalog.ts';
import { ModelCatalogCache } from '../packages/coordinator/src/model-catalog-cache.ts';

test('native extended-context model metadata survives projection, cache restart and description changes', async () => {
  const db = new DatabaseSync(':memory:');
  let cache = new ModelCatalogCache({ db });
  try {
    const native = { models: [{ value: 'claude-fable-5-1[1m]', displayName: 'Fable',
      resolvedModel: 'claude-fable-5-1', description: 'Fable 5.1 · Long-running tasks', supportedEffortLevels: ['high', 'max'] }] };
    const catalog = modelCatalogSchema.parse(claudeModels(native));
    assert.equal(catalog.models.length, 1);
    assert.equal(catalog.models[0].id, native.models[0].value);
    assert.equal(catalog.models[0].description, native.models[0].description);
    cache.seed('native-model', catalog);
    const version = cache.peek('native-model')!.cache!.content_version;
    await cache.close();
    cache = new ModelCatalogCache({ db });
    assert.deepEqual(cache.peek('native-model')!.models, catalog.models);
    cache.seed('native-model', { ...catalog, models: [{ ...catalog.models[0], description: 'Updated native description' }] });
    assert.notEqual(cache.peek('native-model')!.cache!.content_version, version);
    assert.equal(claudeModels({ models: [{ ...native.models[0], value: 'opus[unsafe]' }] }).models.length, 0);
    assert.equal(claudeModels({ models: [{ ...native.models[0], description: 'bad\u0000text' }] }).models[0].description, undefined);
  } finally { await cache.close(); db.close(); }
});
