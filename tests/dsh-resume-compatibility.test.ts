import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { captureDshResumeEvidence, restoreLegacyDshResumeEvidence, dshResumeSnapshotHash, dshResumeEvidenceSchema } from '../packages/agent-host/src/dsh-resume-compatibility.ts';
import type { DshResumeSnapshot } from '../packages/agent-host/src/dsh-resume-compatibility.ts';
import { readDshProviderReference, readDshProviderCatalogue } from '../packages/agent-host/src/native-config.ts';
import type { DshProviderReference } from '../packages/agent-host/src/native-config.ts';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-resume-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-dsh-resume-'));
    await fs.rm(root, { recursive: true });
  });
  const home = path.join(root, 'native'), controlled = path.join(root, 'controlled');
  await fs.mkdir(path.join(home, 'profiles', 'web'), { recursive: true });
  await fs.mkdir(path.join(controlled, 'profiles'), { recursive: true });
  await fs.writeFile(path.join(controlled, '.crossnode-home'), 'crossnode-dsh-controlled-home-v1\n');
  const selected: DshProviderReference = {
    apiKeyEnv: 'ROUTE_KEY', api: 'openai-completions', baseURL: 'https://provider.example/api',
    displayName: 'Route', headers: { 'x-opencode-session': 'fixture-session' },
    models: [{ id: 'alpha', name: 'Alpha', contextWindow: 100000, maxTokens: 8192,
      reasoningEfforts: { high: 'high', max: 'high' } }, { id: 'beta', contextWindow: 50000 }],
  };
  const other = { ...selected, apiKeyEnv: 'OTHER_KEY', baseURL: 'https://other.example/api' };
  const write = async (provider = selected, effort = 'max', additional = false) => {
    await fs.writeFile(path.join(home, 'profiles', 'web', 'cordis.yml'), JSON.stringify([
      { id: 'route', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { route: provider, ...(additional ? { other } : {}) } } },
      { id: 'default', name: '@deepseek-ai/dsh-agent-default-model', config: { provider: 'route', model: 'alpha', reasoningEffort: effort } },
    ]));
  };
  await write();
  const snapshot = async (catalog = false): Promise<DshResumeSnapshot> => {
    const native = { kind: 'dsh' as const, home, profile: 'web', provider: 'route' };
    const pin = await readDshProviderReference(native, false);
    const catalogPin = catalog ? await readDshProviderCatalogue(native) : null;
    return { model: 'alpha', runtime: { web_search: 'disabled', reasoning_effort: 'max',
      environment_keys: catalog ? ['ROUTE_KEY', 'OTHER_KEY'] : ['ROUTE_KEY'],
      native_config: { ...native, provider_sha256: pin.contentHash, ...(catalogPin ? { catalog_sha256: catalogPin.contentHash } : {}) },
      model_provider: 'route', dsh: { home: controlled, profile: 'crossnode', provider: 'route', patches: [] } } };
  };
  const history = async (provider = selected, marker = true) => {
    const directory = path.join(controlled, 'profiles', 'crossnode-1234');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'cordis.patch.yml'), JSON.stringify([{ insert: [
      { id: 'llm-selected-provider', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { route: provider } } },
    ] }]));
    if (!marker) await fs.writeFile(path.join(controlled, '.crossnode-home'), 'not-owned');
    return directory;
  };
  return { root, home, controlled, selected, write, snapshot, history };
}

test('legacy explicit inference survives a changed default and newly configured unused route without reading credentials', async t => {
  const f = await fixture(t);
  const previous = await f.snapshot();
  await fs.writeFile(path.join(f.home, 'credentials.json'), 'private-credential-sentinel');
  await f.write(f.selected, 'high', true);
  const current = await f.snapshot(true);
  const before = await restoreLegacyDshResumeEvidence(previous);
  const after = await captureDshResumeEvidence(current);
  assert.ok(before);
  assert.equal(before.connection_hash, after.connection_hash);
  assert.equal(before.model_hash, after.model_hash);
  assert.equal(before.reasoning_effort, 'max');
  assert.deepEqual(before.effective_environment_keys, ['ROUTE_KEY']);
  assert.deepEqual(after.effective_environment_keys, ['ROUTE_KEY']);
  assert.notEqual(before.snapshot_hash, after.snapshot_hash);
  assert.ok(dshResumeEvidenceSchema.safeParse(before).success);
  assert.doesNotMatch(JSON.stringify({ before, after }), /private-credential-sentinel|provider\.example/);
  assert.equal(await fs.readFile(path.join(f.home, 'credentials.json'), 'utf8'), 'private-credential-sentinel');
});

test('selected model semantics exclude display labels and unselected model catalogue entries', async t => {
  const f = await fixture(t);
  const previous = await f.snapshot();
  await f.history();
  await f.write({ ...f.selected, displayName: 'New Label', models: [
    { ...f.selected.models[0], name: 'Renamed' }, { id: 'gamma', contextWindow: 200000 },
  ] });
  const before = await restoreLegacyDshResumeEvidence(previous);
  const after = await captureDshResumeEvidence(await f.snapshot());
  assert.ok(before);
  assert.equal(before.connection_hash, after.connection_hash);
  assert.equal(before.model_hash, after.model_hash);
});

test('changed endpoint, credential reference, protocol and routing headers remain incompatible', async t => {
  const f = await fixture(t);
  const previous = await captureDshResumeEvidence(await f.snapshot());
  for (const next of [
    { ...f.selected, baseURL: 'https://different.example/api' },
    { ...f.selected, api: 'anthropic-messages' as const },
    { ...f.selected, headers: { 'x-opencode-session': 'different-session' } },
    { ...f.selected, apiKeyEnv: 'OTHER_KEY' },
  ]) {
    await f.write(next);
    const snapshot = await f.snapshot();
    snapshot.runtime.environment_keys = [next.apiKeyEnv];
    const evidence = await captureDshResumeEvidence(snapshot);
    assert.notEqual(evidence.connection_hash, previous.connection_hash);
  }
});

test('selected model capability changes stay visible while unrelated ordinary environment references are retained', async t => {
  const f = await fixture(t);
  const previous = await captureDshResumeEvidence(await f.snapshot());
  await f.write({ ...f.selected, models: [{ ...f.selected.models[0], contextWindow: 50000 }, f.selected.models[1]] }, 'max', true);
  const snapshot = await f.snapshot(true);
  snapshot.runtime.environment_keys.push('CUSTOM_AGENT_SETTING');
  const current = await captureDshResumeEvidence(snapshot);
  assert.equal(current.connection_hash, previous.connection_hash);
  assert.notEqual(current.model_hash, previous.model_hash);
  assert.deepEqual(current.effective_environment_keys, ['CUSTOM_AGENT_SETTING', 'ROUTE_KEY']);
});

test('legacy recovery requires the exact historical pin and an owned history directory', async t => {
  const f = await fixture(t);
  const previous = await f.snapshot();
  await f.write({ ...f.selected, baseURL: 'https://changed.example/api' });
  assert.equal(await restoreLegacyDshResumeEvidence(previous), null);
  await f.history(f.selected, false);
  assert.equal(await restoreLegacyDshResumeEvidence(previous), null);
  await fs.writeFile(path.join(f.controlled, '.crossnode-home'), 'crossnode-dsh-controlled-home-v1\n');
  assert.ok(await restoreLegacyDshResumeEvidence(previous));
  if (previous.runtime.native_config?.kind === 'dsh') previous.runtime.native_config.provider_sha256 = 'sha256:' + 'f'.repeat(64);
  assert.equal(await restoreLegacyDshResumeEvidence(previous), null);
});

test('current pin validation cannot be bypassed and snapshots bind evidence to current runtime settings', async t => {
  const f = await fixture(t);
  const snapshot = await f.snapshot();
  const evidence = await captureDshResumeEvidence(snapshot);
  assert.equal(evidence.snapshot_hash, dshResumeSnapshotHash(JSON.parse(JSON.stringify(snapshot))));
  await f.write({ ...f.selected, apiKeyEnv: 'OTHER_KEY' });
  await assert.rejects(captureDshResumeEvidence(snapshot), { code: 'NATIVE_CONFIG_CHANGED' });
  snapshot.runtime.environment_keys = ['OTHER_KEY'];
  assert.notEqual(evidence.snapshot_hash, dshResumeSnapshotHash(snapshot));
});

test('provider JSON legacy pin must match the source document, and cancelled reads stop before probing', async t => {
  const f = await fixture(t);
  const providerFile = path.join(f.root, 'providers.json');
  await fs.writeFile(providerFile, JSON.stringify({ providers: { route: f.selected } }));
  const snapshot = await f.snapshot();
  const native = { kind: 'dsh' as const, provider_file: providerFile, provider: 'route' };
  snapshot.runtime.native_config = { ...native, provider_sha256: (await readDshProviderReference(native, false)).contentHash };
  assert.ok(await restoreLegacyDshResumeEvidence(snapshot));
  await fs.writeFile(providerFile, JSON.stringify({ providers: { route: { ...f.selected, displayName: 'Changed' } } }));
  assert.equal(await restoreLegacyDshResumeEvidence(snapshot), null);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(captureDshResumeEvidence(snapshot, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(restoreLegacyDshResumeEvidence(snapshot, { signal: controller.signal }), { name: 'AbortError' });
});

test('implicit inference follows its actual default and a missing selected model cannot produce evidence', async t => {
  const f = await fixture(t);
  const snapshot = await f.snapshot(); delete snapshot.model; delete snapshot.runtime.reasoning_effort;
  const evidence = await captureDshResumeEvidence(snapshot);
  assert.equal(evidence.model, 'alpha'); assert.equal(evidence.reasoning_effort, 'max');
  await f.write(f.selected, 'high');
  const next = await f.snapshot(); delete next.model; delete next.runtime.reasoning_effort;
  assert.equal((await captureDshResumeEvidence(next)).reasoning_effort, 'high');
  next.model = 'not-configured';
  await assert.rejects(captureDshResumeEvidence(next), { code: 'NATIVE_PROVIDER_UNAVAILABLE' });
});

test('native DeepSeek evidence retains execution settings while ignoring unselected native models and display text', async t => {
  const f = await fixture(t);
  const file = path.join(f.root, 'official.json');
  const provider = {
    adapter: 'deepseek-native', apiKeyEnv: 'OFFICIAL_KEY', baseURL: 'https://api.deepseek.com/anthropic',
    models: [{ id: 'alpha', name: 'A', input: ['text', 'image'] }],
    native_options: { models: [{ id: 'alpha', name: 'Native A', description: 'label', contextWindow: 123456 }],
      thinking: 'enabled', reasoningEffort: 'high', maxTokens: 12000 },
  };
  const write = async (value: unknown): Promise<DshResumeSnapshot> => {
    await fs.writeFile(file, JSON.stringify({ providers: { 'deepseek-official': value } }));
    const native = { kind: 'dsh' as const, provider_file: file, provider: 'deepseek-official' };
    return { model: 'alpha', runtime: { web_search: 'disabled', reasoning_effort: 'max', environment_keys: ['OFFICIAL_KEY'],
      native_config: { ...native, provider_sha256: (await readDshProviderReference(native, false)).contentHash } } };
  };
  const first = await captureDshResumeEvidence(await write(provider));
  const renamed = { ...provider, models: [{ ...provider.models[0], name: 'Renamed' }, { id: 'beta' }],
    native_options: { ...provider.native_options, models: [{ ...provider.native_options.models[0], name: 'New', description: 'new label' }, { id: 'beta' }] } };
  const after = await captureDshResumeEvidence(await write(renamed));
  assert.equal(first.connection_hash, after.connection_hash);
  assert.equal(first.model_hash, after.model_hash);
  const changed = await captureDshResumeEvidence(await write({ ...provider,
    native_options: { ...provider.native_options, maxTokens: 24000 } }));
  assert.notEqual(first.connection_hash, changed.connection_hash);
});
