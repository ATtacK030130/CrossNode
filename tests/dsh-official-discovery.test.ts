import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readDshNativeProfile } from '../packages/agent-host/src/dsh-native.ts';
import { readDshProviderCatalogue } from '../packages/agent-host/src/native-config.ts';
import { dshModels } from '../packages/agent-host/src/model-catalog.ts';
import { staticConstant } from '../packages/agent-host/src/dsh-static-metadata.ts';

async function fixture(t: any) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-official-discovery-'));
  t.after(async () => {
    assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
    assert.ok(path.basename(home).startsWith('crossnode-official-discovery-'));
    await fs.rm(home, { recursive: true, force: true });
  });
  const profile = path.join(home, 'profiles', 'web');
  const modules = path.join(profile, 'node_modules', '@deepseek-ai');
  const base = path.join(modules, 'dsh-base');
  const protocol = path.join(modules, 'dsh-llm-deepseek');
  const api = path.join(modules, 'dsh-llm-deepseek-api-key');
  for (const dir of [base, protocol, api]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(profile, 'package.json'),
    JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }),
  );
  await fs.writeFile(path.join(profile, 'cordis.yml'), '[]');
  await fs.writeFile(
    path.join(base, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh-base',
      dsh: { bundle: { patch: ['one.yml', 'two.yml'] } },
    }),
  );
  await fs.writeFile(
    path.join(base, 'one.yml'),
    JSON.stringify([
      {
        insert: [
          { id: 'official', name: '@deepseek-ai/dsh-llm-deepseek-api-key' },
          {
            id: 'default',
            name: '@deepseek-ai/dsh-agent-default-model',
            config: { provider: 'deepseek-official', model: 'installed-a' },
          },
        ],
      },
    ]),
  );
  await fs.writeFile(
    path.join(base, 'two.yml'),
    JSON.stringify([
      {
        insert: [
          {
            id: 'pi',
            name: '@deepseek-ai/dsh-llm-pi-ai',
            config: {
              providers: {
                custom: {
                  apiKeyEnv: 'CUSTOM_KEY',
                  baseURL: 'https://fixture.invalid/v1',
                  models: [{ id: 'custom-model' }],
                },
              },
            },
          },
        ],
      },
    ]),
  );
  await fs.writeFile(
    path.join(api, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-deepseek-api-key' }),
  );
  await fs.writeFile(
    path.join(protocol, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-llm-deepseek', main: 'index.js' }),
  );
  const source = `throw new Error('must not execute');
const SIZE=4096; const DEFAULT_MODELS=[{id:'installed-a',name:'Installed A',contextWindow:SIZE,inputModalities:['text','image'],toolUpdate:'addition-only'},{id:'installed-b'}];
const PUBLIC_BASE_URL='https://api.deepseek.com/anthropic';
const schema={reasoningEffort:z.union(['off','high','max'])};`;
  await fs.writeFile(path.join(protocol, 'index.js'), source);
  return { home, profile, base, protocol, source };
}

test('DSH composes installed bundle models without executing modules or reading imported backups', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.home, 'settings.yaml.imported'), 'not: [valid');
  const before = await fs.readFile(path.join(f.profile, 'cordis.yml'), 'utf8');
  const x = await readDshProviderCatalogue({
    kind: 'dsh',
    home: f.home,
    profile: 'web',
    provider: 'deepseek-official',
  });
  const catalog = dshModels(x);
  assert.deepEqual(
    catalog.models.map((m) => [m.provider, m.id]),
    [
      ['deepseek-official', 'installed-a'],
      ['deepseek-official', 'installed-b'],
      ['custom', 'custom-model'],
    ],
  );
  assert.equal(catalog.current_model, 'installed-a');
  assert.deepEqual(
    catalog.models[0].reasoning_efforts.map((e) => e.id),
    ['off', 'high', 'max'],
  );
  assert.equal(x.providers['deepseek-official'].adapter, 'deepseek-native');
  assert.equal(x.providers['deepseek-official'].baseURL, 'https://api.deepseek.com/anthropic');
  assert.equal(
    x.providers['deepseek-official'].native_options?.models[0].toolUpdate,
    'addition-only',
  );
  assert.equal(await fs.readFile(path.join(f.profile, 'cordis.yml'), 'utf8'), before);
});

test('DSH id-only disable and home overrides follow bundle precedence and replace config', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([{ id: 'official', disabled: true }]),
  );
  let x = await readDshNativeProfile(f.home);
  assert.equal(x.providers['deepseek-official'], undefined);
  await fs.writeFile(
    path.join(f.home, 'cordis.patch.yml'),
    JSON.stringify([
      {
        id: 'official',
        disabled: false,
        config: { thinking: 'disabled', apiKeyEnv: 'OFFICIAL_KEY' },
      },
      { id: 'default', config: { provider: 'custom', model: 'custom-model' } },
    ]),
  );
  x = await readDshNativeProfile(f.home);
  assert.equal(x.providers['deepseek-official'].apiKeyEnv, 'OFFICIAL_KEY');
  assert.deepEqual(Object.keys(x.providers['deepseek-official'].models[0].reasoningEfforts), [
    'off',
  ]);
  assert.equal(x.defaults.provider, 'custom');
});

test('DSH installed metadata edits invalidate the fingerprint and do not use a fixed model list', async (t) => {
  const f = await fixture(t);
  const first = await readDshNativeProfile(f.home);
  await fs.writeFile(
    path.join(f.protocol, 'index.js'),
    f.source.replace('installed-b', 'future-model'),
  );
  const second = await readDshNativeProfile(f.home);
  assert.notEqual(first.source_hash, second.source_hash);
  assert.equal(second.providers['deepseek-official'].models[1].id, 'future-model');
});

test('DSH refuses executable catalog expressions and unsupported renamed patches', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(
    path.join(f.profile, 'cordis.patch.yml'),
    JSON.stringify([{ id: 'official', name: 'unexpected-plugin', disabled: true }]),
  );
  assert.ok((await readDshNativeProfile(f.home)).providers['deepseek-official']);
  await fs.writeFile(
    path.join(f.protocol, 'index.js'),
    f.source.replace("[{id:'installed-a'", "[process.exit(),{id:'installed-a'"),
  );
  await assert.rejects(readDshNativeProfile(f.home), { code: 'NATIVE_CONFIG_UNSUPPORTED' });
  assert.throws(() =>
    staticConstant('const DEFAULT_MODELS = ([]).map(()=>process.exit());', 'DEFAULT_MODELS'),
  );
  assert.throws(() =>
    staticConstant(
      'const DEFAULT_MODELS = ' + '['.repeat(30) + '0' + ']'.repeat(30) + ';',
      'DEFAULT_MODELS',
    ),
  );
});
