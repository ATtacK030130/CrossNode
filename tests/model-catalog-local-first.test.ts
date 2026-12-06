import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { readAgentModels, seedAgentModelCatalog, closeAgentModelCatalogs,
  observeAgentModelCatalogs } from '../packages/coordinator/src/agent-models.ts';
import { emptyModelCatalog, catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';

const good = (id: string) => ({ ...emptyModelCatalog('claude'), models: [
  { id, name: id, reasoning_efforts: [{ id: 'high', name: 'high' }], default_reasoning_effort: null, is_default: true },
] });
const node = { id: 'remote', name: 'Server', host: '127.0.0.1', username: 'fixture',
  host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/fixture', remote_claude: '/bin/claude' };

test('reopened Host reads persisted directory without lifecycle, resident, SSH or subprocess work', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-local-first-'));
  const filename = path.join(root, 'catalogue.sqlite');
  const profile = catalogProfileSchema.parse({ node_id: node.id, provider: 'claude' });
  let db = new DatabaseSync(filename), nodes = new Nodes(db);
  t.after(async () => { await closeAgentModelCatalogs(nodes); await nodes.close(); db.close(); await fs.rm(root, { recursive: true }); });
  nodes.register(node); await seedAgentModelCatalog(profile, good('persisted'), nodes);
  await closeAgentModelCatalogs(nodes); await nodes.close(); db.close();
  db = new DatabaseSync(filename); nodes = new Nodes(db);
  let calls = 0;
  nodes.beforeAutomaticConnect = async () => { calls++; throw new Error('must remain local'); };
  nodes.ensureConnected = async () => { calls++; throw new Error('must remain local'); };
  const result = await readAgentModels({ profile, cached_only: true }, nodes, {
    readResident: async () => { calls++; throw new Error('must remain local'); },
  });
  assert.equal(result.models[0].id, 'persisted');
  assert.equal(result.models[0].reasoning_efforts[0].id, 'high');
  assert.equal(result.cache?.status, 'hit'); assert.equal(calls, 0);
});

test('empty local lookup returns pending identity without beginning a connection', async t => {
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db); nodes.register(node);
  t.after(async () => { await closeAgentModelCatalogs(nodes); await nodes.close(); db.close(); });
  let calls = 0; nodes.ensureConnected = async () => { calls++; throw new Error('must remain local'); };
  const result = await readAgentModels({ profile: { node_id: node.id, provider: 'claude' }, cached_only: true }, nodes);
  assert.equal(result.reason, 'MODEL_CATALOG_PENDING');
  assert.match(result.cache!.identity!, /^[a-f0-9]{64}$/); assert.equal(calls, 0);
});

test('explicit refresh bypasses a resident startup snapshot; same new contents emit no repeated change', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-refresh-'));
  const script = path.join(root, 'metadata.mjs'), started = path.join(root, 'starts');
  await fs.writeFile(script, `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(started)}, '1');
    process.stdin.once('data', () => { console.log(JSON.stringify({type:'control_response',
      response:{request_id:'crossnode-models',subtype:'success',response:{models:[
        {value:'new-model',displayName:'New model',supportedEffortLevels:['high']}]}}})); });`);
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db);
  t.after(async () => { await closeAgentModelCatalogs(nodes); await nodes.close(); db.close(); await fs.rm(root, { recursive: true }); });
  const profile = catalogProfileSchema.parse({ node_id: 'local', provider: 'claude', executable: process.execPath, executable_args: [script] });
  let residentCalls = 0, updates = 0;
  observeAgentModelCatalogs(nodes, () => { updates++; });
  const options = { readResident: async () => { residentCalls++; return good('old-initializer'); } };
  const first = await readAgentModels({ profile }, nodes, options);
  assert.equal(first.models[0].id, 'old-initializer'); assert.equal(residentCalls, 1);
  const replies = await Promise.all(Array.from({ length: 5 }, () => readAgentModels({ profile, refresh: true }, nodes, options)));
  assert(replies.every(value => value.models[0].id === 'new-model'));
  assert.equal(residentCalls, 1, 'a genuine check cannot return the old initializer');
  assert.equal(await fs.readFile(started, 'utf8'), '1'); assert.equal(updates, 2);
  const before = replies[0].cache!.changed_at;
  const again = await readAgentModels({ profile, refresh: true }, nodes, options);
  assert.equal(again.cache!.changed_at, before); assert.equal(updates, 2);
});

test('a startup credential renewal is recollected once under the new identity and survives local lookup', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-renewal-'));
  const script = path.join(root, 'metadata.mjs'), starts = path.join(root, 'starts');
  const credentials = path.join(root, '.credentials.json');
  await fs.writeFile(script, `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(starts)},'1');
    if(!fs.existsSync(${JSON.stringify(credentials)})) fs.writeFileSync(${JSON.stringify(credentials)},'synthetic-renewed-credential');
    process.stdin.once('data',()=>console.log(JSON.stringify({type:'control_response',response:{
      request_id:'crossnode-models',subtype:'success',response:{models:[{value:'renewed',displayName:'Renewed'}]}}})));`);
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db);
  t.after(async () => { await closeAgentModelCatalogs(nodes); await nodes.close(); db.close(); await fs.rm(root, { recursive: true }); });
  const profile = catalogProfileSchema.parse({ node_id: 'local', provider: 'claude', executable: process.execPath,
    executable_args: [script], native_config: { kind: 'claude', config_dir: root } });
  const result = await readAgentModels({ profile, refresh: true }, nodes);
  assert.equal(result.models[0].id, 'renewed');
  assert.equal(await fs.readFile(starts, 'utf8'), '11');
  const cached = await readAgentModels({ profile, cached_only: true }, nodes);
  assert.equal(cached.cache?.identity, result.cache?.identity);
  assert.equal(cached.models[0].id, 'renewed');
  assert.equal(await fs.readFile(starts, 'utf8'), '11');
});
