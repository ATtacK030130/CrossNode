import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { modelCatalogKey, seedAgentModelCatalog, readAgentModels, closeAgentModelCatalogs } from '../packages/coordinator/src/agent-models.ts';
import { catalogProfileSchema, emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';

test('Catalog identities survive display revisions but isolate executable, account and native configuration', async () => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  try {
    const config = { id: 'server', name: 'Server', host: '127.0.0.1', username: 'fixture', host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/fixture', remote_claude: '/bin/claude' };
    nodes.register(config);
    const profile = catalogProfileSchema.parse({ provider: 'claude', node_id: config.id });
    const key = await modelCatalogKey(profile, nodes);
    assert.equal(await modelCatalogKey({ ...profile, name: 'Renamed', model: 'chosen', reasoning_effort: 'high' }, nodes), key);
    assert.notEqual(await modelCatalogKey({ ...profile, executable: '/other/claude' }, nodes), key);
    assert.notEqual(await modelCatalogKey({ ...profile, native_config: { kind: 'claude', config_dir: '/other-home' } }, nodes), key);
    const catalog = { ...emptyModelCatalog('claude'), models: [{ id: 'fixture', name: 'Fixture', reasoning_efforts: [], default_reasoning_effort: null, is_default: true }] };
    await seedAgentModelCatalog(profile, catalog, nodes);
    const hit = await readAgentModels({ profile }, nodes);
    assert.equal(hit.cache?.status, 'hit');
    assert.equal(nodes.live.size, 0, 'a cached catalogue must not start SSH');
    nodes.disconnect(config.id, true);
    assert.equal((await readAgentModels({ profile, cached_only: true }, nodes)).models[0].id, 'fixture');
    assert.equal((await readAgentModels({ profile, refresh: true }, nodes)).reason, 'NODE_STOPPED');
    const { id, ...fields } = config;
    nodes.update({ ...fields, node_id: id, name: 'Revised', expected_revision: 1 });
    assert.equal(await modelCatalogKey(profile, nodes), key, 'renaming must not discard a saved catalogue');
    nodes.update({ ...fields, node_id: id, execution_user: 'another-user', expected_revision: 2, confirm_identity_change: true });
    assert.notEqual(await modelCatalogKey(profile, nodes), key);
    assert.equal((await readAgentModels({ profile, cached_only: true }, nodes)).reason, 'MODEL_CATALOG_PENDING');
  } finally { await closeAgentModelCatalogs(nodes); nodes.close(); db.close(); }
});
