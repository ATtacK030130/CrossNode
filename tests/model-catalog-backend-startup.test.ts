import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { seedAgentModelCatalog } from '../packages/coordinator/src/agent-models.ts';
import { emptyModelCatalog, catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

test('actual Backend restart serves saved choices before its automatic background collection', { timeout: 20000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-backend-startup-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const cli = path.join(directory, 'metadata.mjs'), starts = path.join(directory, 'starts');
  await fs.writeFile(cli, `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(starts)},'1');
    process.stdin.once('data',()=>setTimeout(()=>console.log(JSON.stringify({type:'control_response',
      response:{request_id:'crossnode-models',subtype:'success',response:{models:[
        {value:'fresh',displayName:'Fresh',supportedEffortLevels:['high']}]}}})),100));`);
  let host = await Host.open(fixture.config);
  await host.listen();
  let backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  t.after(async () => { await backend.close(); await host.close(); await fs.rm(directory, { recursive: true }); });
  const profile = catalogProfileSchema.parse({ node_id: 'local', provider: 'claude', executable: process.execPath, executable_args: [cli] });
  backend.agentProfiles.create({ ...profile, id: 'fixture-models', name: 'Models fixture' });
  await seedAgentModelCatalog(profile, { ...emptyModelCatalog('claude'), models: [
    { id: 'saved', name: 'Saved', reasoning_efforts: [{ id: 'high', name: 'high' }], default_reasoning_effort: null, is_default: true },
  ] }, backend.nodes);
  await backend.close(); await host.close();
  host = await Host.open(fixture.config); await host.listen();
  backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  const call = async (method: string, params: unknown) => (await backend.invoke({
    api_version: '1', request_id: randomUUID(), method, params,
  } as any) as any).data;
  const initial = await call('agent_profiles.models', { profile, cached_only: true });
  assert.equal(initial.models[0].id, 'saved');
  assert.equal(await fs.readFile(starts, 'utf8').catch(() => ''), '', 'the menu did not launch the CLI');
  const deadline = Date.now() + 7000;
  let current = initial;
  while (current.models[0]?.id !== 'fresh' && Date.now() < deadline) {
    await delay(30);
    current = await call('agent_profiles.models', { profile, cached_only: true });
  }
  assert.equal(current.models[0].id, 'fresh', 'Host refresh works without opening a menu');
  assert.equal(await fs.readFile(starts, 'utf8'), '1');
  assert.equal(backend.managementEvents(0, 100).filter(e => e.kind === 'model_catalog.updated').length, 2);
  assert.equal(backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
});

test('startup checks enabled idle servers through normal lifecycle but never wakes a manually stopped server', { timeout: 15000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-model-startup-node-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config); await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  t.after(async () => { await backend.close(); await host.close(); await fs.rm(directory, { recursive: true }); });
  for (const id of ['enabled', 'stopped']) {
    backend.nodes.register({ id, name: id, host: '127.0.0.1', username: 'fixture',
      host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/fixture', remote_claude: '/fixture/claude' });
    backend.agentProfiles.create({ id: 'profile-' + id, name: id, node_id: id, provider: 'claude' });
  }
  backend.nodes.disconnect('stopped', true);
  const calls: string[] = [];
  backend.nodes.beforeAutomaticConnect = async id => { calls.push(id); throw new CrossnodeError('NODE_STOPPED', 'Synthetic service-level stop'); };
  backend.nodes.ensureConnected = async () => { throw new Error('Service stop must prevent SSH'); };
  const deadline = Date.now() + 5000;
  while (!calls.length && Date.now() < deadline) await delay(20);
  assert.deepEqual(calls, ['enabled']);
  assert.equal(backend.nodes.live.size, 0);
  assert.equal(backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
});
