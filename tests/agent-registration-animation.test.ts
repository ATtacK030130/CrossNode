import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-register-animation-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  const backend = new Backend(host, { allowQuotaReads: false, connectionServiceDirectory: path.join(directory, 'connections') });
  t.after(async () => {
    await backend.close(); await host.close();
    const real = await fs.realpath(directory);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-register-animation-'));
    await fs.rm(real, { recursive: true });
  });
  const rpc = async (method: string, params: unknown, requestId = randomUUID()) => {
    const result = await backend.invoke({ api_version: '1', request_id: requestId, method, params }) as { data: any };
    return result.data;
  };
  for (const id of ['a', 'b']) await rpc('character_packs.save', { id, expected_revision: 0,
    definition: { name: '动画 ' + id, base: 'builtin', builtin_provider: 'dsh' } });
  const profile = (id: string) => ({ id, name: id, provider: 'codex', node_id: 'local',
    executable: path.join(directory, id + '.exe'), executable_args: [], environment_keys: [] });
  return { backend, rpc, profile };
}

test('registration atomically binds a selected pack with a pinned version without changing runtime settings', async t => {
  const f = await setup(t), input = f.profile('new-codex');
  const request = randomUUID();
  const params = { ...input, animation: { pack_id: 'a', pack_revision: 1 } };
  const created = await f.rpc('agent_profiles.create', params, request);
  const binding = f.backend.characterAnimations.resolve(created.id, 'codex');
  assert.equal(binding.pack?.id, 'a');
  assert.equal(binding.binding?.scope, 'profile');
  assert.equal(binding.binding?.pack_revision, 1);
  assert.equal(created.animation, undefined);
  const preview = previewAgentProfile(created, f.backend.nodes);
  await f.rpc('character_packs.save', { id: 'a', expected_revision: 1,
    definition: { name: '新版动画', base: 'builtin', builtin_provider: 'claude' } });
  assert.equal(f.backend.characterAnimations.resolve(created.id, 'codex').pack?.revision, 1);
  assert.equal(previewAgentProfile(f.backend.agentProfiles.get(created.id), f.backend.nodes).runtime_hash, preview.runtime_hash);
  assert.deepEqual(await f.rpc('agent_profiles.create', params, request), created);
  assert.equal(f.backend.characterAnimations.catalogue().bindings.filter(b => b.scope === 'profile').length, 1);
  assert.equal(f.backend.agentProfiles.history(created.id).length, 1);
});

test('default registration inherits provider or global appearance without writing a profile override', async t => {
  const f = await setup(t);
  await f.rpc('character_bindings.set', { scope: 'global', target: '*', expected_revision: 0, pack_id: 'a', pack_revision: 1 });
  const created = await f.rpc('agent_profiles.create', f.profile('inherited'));
  const result = f.backend.characterAnimations.resolve(created.id, 'codex');
  assert.equal(result.binding?.scope, 'global');
  assert.equal(result.pack?.id, 'a');
  assert.equal(f.backend.characterAnimations.catalogue().bindings.some(b => b.scope === 'profile'), false);
});

test('unavailable and archived selections roll back profile, profile history and binding events', async t => {
  const f = await setup(t);
  await f.rpc('character_packs.archive', { id: 'b', expected_revision: 1 });
  for (const [id, pack] of [['missing-profile', 'missing'], ['archived-profile', 'b']]) {
    const before = f.backend.db.prepare('SELECT count(*) n FROM management_events WHERE kind=?').get('character_bindings.changed')!.n;
    await assert.rejects(f.rpc('agent_profiles.create', { ...f.profile(id), animation: { pack_id: pack, pack_revision: 1 } }));
    assert.equal(f.backend.db.prepare('SELECT count(*) n FROM agent_profiles WHERE id=?').get(id)!.n, 0);
    assert.equal(f.backend.db.prepare('SELECT count(*) n FROM agent_profile_revisions WHERE profile_id=?').get(id)!.n, 0);
    assert.equal(f.backend.characterAnimations.catalogue().bindings.length, 0);
    assert.equal(f.backend.db.prepare('SELECT count(*) n FROM management_events WHERE kind=?').get('character_bindings.changed')!.n, before);
  }
});

test('rediscovering an existing Agent never overwrites its appearance with a new registration draft', async t => {
  const f = await setup(t), input = f.profile('existing');
  const original = await f.rpc('agent_profiles.create', { ...input, animation: { pack_id: 'a', pack_revision: 1 } });
  const duplicate = await f.rpc('agent_profiles.create', { ...input, id: 'other-id', name: 'Renamed', animation: { pack_id: 'b', pack_revision: 1 } });
  assert.equal(duplicate.id, original.id);
  assert.equal(f.backend.agentProfiles.list().length, 1);
  assert.equal(f.backend.characterAnimations.resolve(original.id, 'codex').pack?.id, 'a');
  assert.equal(f.backend.characterAnimations.resolve('other-id', 'codex').binding, null);
});

test('animation registration cannot bypass provider validation or accept external asset paths', async t => {
  const f = await setup(t);
  await assert.rejects(f.rpc('agent_profiles.create', { ...f.profile('bad-provider'), provider: 'dsh',
    animation: { pack_id: 'a', pack_revision: 1 } }));
  await assert.rejects(f.rpc('agent_profiles.create', { ...f.profile('bad-path'),
    animation: { pack_id: '../outside', pack_revision: 1 } }));
  await assert.rejects(f.rpc('agent_profiles.create', { ...f.profile('bad-extra'),
    animation: { pack_id: 'a', pack_revision: 1, path: 'D:/arbitrary.mp4' } }));
  assert.equal(f.backend.agentProfiles.list().length, 0);
});
