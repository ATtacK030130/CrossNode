import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { loadLocalAgent } from '../packages/agent-host/src/agent-loader.ts';
import {
  readDshProviderReference,
  nativeAgentEnvironment,
} from '../packages/agent-host/src/native-config.ts';
import { runtimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { readDshNativeProfile } from '../packages/agent-host/src/dsh-native.ts';
import { discoverLocalAgents } from '../packages/coordinator/src/agent-discovery.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';
import { randomUUID } from 'node:crypto';
import { runDsh } from '../packages/agent-host/src/dsh.ts';

async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agent-loading-'));
  const closers: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const close of closers) await close();
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-agent-loading-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const install = path.join(root, 'installation'),
    home = path.join(root, 'native');
  const cli = path.join(install, 'apps', 'cli'),
    web = path.join(home, 'profiles', 'web');
  await fs.mkdir(path.join(cli, 'lib'), { recursive: true });
  await fs.mkdir(web, { recursive: true });
  await fs.writeFile(
    path.join(cli, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } }),
  );
  const sentinel = path.join(root, 'MUST-NOT-RUN');
  await fs.writeFile(
    path.join(cli, 'lib', 'bin.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'executed');`,
  );
  const provider = {
    api: 'openai-completions',
    apiKeyEnv: 'DSH_NATIVE_TEST_KEY',
    baseURL: 'https://gateway.example/v1',
    headers: { 'x-opencode-session': 'fixture-session' },
    models: [
      {
        id: 'flash-test',
        name: 'Flash',
        input: ['text'],
        reasoningEfforts: { low: 'low', high: 'high', max: 'max' },
      },
      { id: 'pro-test', reasoningEfforts: { high: 'high', max: 'max' } },
    ],
  };
  const rows: any[] = [
    {
      name: '@deepseek-ai/dsh-agent-default-model',
      config: { provider: 'test-route', model: 'flash-test', reasoningEffort: 'max' },
    },
    { name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { 'test-route': provider } } },
    { name: 'untrusted-plugin', config: { command: 'MUST-NOT-EXECUTE' } },
  ];
  const file = path.join(web, 'cordis.patch.yml');
  await fs.writeFile(file, stringify(rows));
  const credentialFile = path.join(home, '.credentials.yaml');
  const credential = 'selected-synthetic-secret',
    unused = 'unrelated-synthetic-secret';
  await fs.writeFile(
    credentialFile,
    stringify({ version: 1, refs: { DSH_NATIVE_TEST_KEY: credential, UNUSED_SECRET: unused } }),
  );
  const input = {
    location: install,
    profile: {
      node_id: 'local',
      provider: 'dsh',
      native_config: { kind: 'dsh', home, profile: 'web', provider: 'test-route' },
    },
  };
  return {
    root,
    install,
    home,
    cli,
    file,
    rows,
    provider,
    input,
    sentinel,
    credentialFile,
    credential,
    unused,
    closers,
  };
}

test('Selecting a DSH installation loads models/defaults with no CLI, credential disclosure, profile writes or model selection', async (t) => {
  const f = await fixture(t),
    before = await fs.readFile(f.file, 'utf8');
  const result = await loadLocalAgent(f.input);
  assert.equal(result.loaded, true);
  assert.equal(result.configuration_ready, true);
  assert.equal(result.model_called, false);
  assert.equal(result.registered, false);
  assert.equal(result.profile.model, undefined);
  assert.equal(result.profile.reasoning_effort, undefined);
  assert.equal(result.catalog.current_model, 'flash-test');
  assert.equal(result.catalog.current_reasoning_effort, 'max');
  assert.deepEqual(
    result.catalog.models[0].reasoning_efforts.map((e) => e.id),
    ['low', 'high', 'max'],
  );
  assert.equal(result.profile.executable, process.execPath);
  assert.equal(result.profile.executable_args[0], path.join(f.cli, 'lib', 'bin.js'));
  assert.deepEqual(result.profile.environment_keys, ['DSH_NATIVE_TEST_KEY']);
  assert.ok(!JSON.stringify(result).includes(f.credential));
  assert.ok(!JSON.stringify(result).includes(f.unused));
  assert.ok(!JSON.stringify(result).includes('untrusted-plugin'));
  assert.equal(await fs.stat(f.sentinel).catch(() => null), null);
  assert.equal(await fs.stat(result.profile.dsh!.home).catch(() => null), null);
  assert.equal(await fs.readFile(f.file, 'utf8'), before);
  const profile = agentProfileSchema.parse({
    ...result.profile,
    id: 'loaded-dsh',
    name: 'Loaded DSH',
  });
  assert.equal(profile.model, undefined, 'Registration no longer requires a task model.');
});

async function metadataCliFixture(t: any, provider: 'codex' | 'claude') {
  const f = await fixture(t);
  const install = path.join(f.root, provider + '-metadata'),
    home = path.join(f.root, provider + '-account'),
    entry = path.join(install, 'cli.cjs'),
    launched = path.join(f.root, provider + '-metadata-launched');
  await fs.mkdir(install); await fs.mkdir(home);
  await fs.writeFile(path.join(install, 'package.json'), JSON.stringify({
    name: provider === 'codex' ? '@openai/codex' : '@anthropic-ai/claude-code',
    bin: { [provider]: 'cli.cjs' },
  }));
  await fs.writeFile(entry, `
const fs=require('node:fs'),readline=require('node:readline');
fs.appendFileSync(${JSON.stringify(launched)},'metadata\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request')console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{models:[{value:'claude-fixture',supportedEffortLevels:['high']}]}}}));
 else if(m.id)console.log(JSON.stringify({id:m.id,result:m.method==='config/read'?{config:{model:'codex-fixture'}}:m.method==='model/list'?{data:[{model:'codex-fixture',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}:{}}));
});`);
  return { launched, entry, input: { location: entry,
    profile: { provider, node_id: 'local', native_config: provider === 'codex'
      ? { kind: 'codex', home } : { kind: 'claude', config_dir: home } } } };
}

for (const provider of ['codex', 'claude'] as const) {
  test(`${provider} fast loading resolves a savable profile without launching metadata CLI`, async t => {
    const f = await metadataCliFixture(t, provider);
    const result = await loadLocalAgent({ ...f.input, include_catalog: false });
    assert.equal(result.loaded, true);
    assert.equal(result.model_called, false);
    assert.equal(result.registered, false);
    assert.equal(result.profile.executable, process.execPath);
    assert.deepEqual(result.profile.executable_args, [f.entry]);
    assert.equal(agentProfileSchema.safeParse({ ...result.profile, id: 'fast-' + provider, name: 'Fast Agent' }).success, true);
    assert.equal(result.catalog.source, 'unavailable');
    assert.equal(result.catalog.reason, 'MODEL_CATALOG_DEFERRED');
    assert.deepEqual(result.catalog.models, []);
    assert.equal(await fs.stat(f.launched).catch(() => null), null,
      'fast loading must not start app-server, initialize or any other metadata process');
  });

  test(`${provider} model metadata keeps its existing default and explicit enabled behavior`, async t => {
    const f = await metadataCliFixture(t, provider);
    for (const extra of [{}, { include_catalog: true }]) {
      const result = await loadLocalAgent({ ...f.input, ...extra });
      assert.equal(result.catalog.reason, null);
      assert.equal(result.catalog.models[0].id, provider + '-fixture');
      assert.equal(result.model_called, false);
    }
    assert.equal((await fs.readFile(f.launched, 'utf8')).trim().split('\n').length, 2,
      'omitting the flag and explicitly enabling it both perform the normal metadata read');
  });
}

test('Native DSH credentials resolve only for the selected route at runtime, without persisting/forwarding unrelated secrets', async (t) => {
  const f = await fixture(t),
    result = await loadLocalAgent(f.input);
  const profile = agentProfileSchema.parse({ ...result.profile, id: 'runtime', name: 'Runtime' });
  const environment = await nativeAgentEnvironment('dsh', runtimeSettings(profile), {});
  assert.equal(environment.DSH_NATIVE_TEST_KEY, f.credential);
  assert.equal(environment.UNUSED_SECRET, undefined);
  assert.equal(profile.environment_keys.includes('UNUSED_SECRET'), false);
  const override = await nativeAgentEnvironment('dsh', runtimeSettings(profile), {
    DSH_NATIVE_TEST_KEY: 'explicit-environment',
  });
  assert.equal(override.DSH_NATIVE_TEST_KEY, 'explicit-environment');
  await fs.unlink(f.credentialFile);
  await assert.rejects(nativeAgentEnvironment('dsh', runtimeSettings(profile), {}), {
    code: 'ENVIRONMENT_UNAVAILABLE',
  });
});

test('DSH configuration pins routing and defaults, ignores theme changes and rejects changed providers before credential resolution', async (t) => {
  const f = await fixture(t),
    result = await loadLocalAgent(f.input);
  const native = result.profile.native_config;
  assert.equal(native?.kind, 'dsh');
  if (native?.kind !== 'dsh') throw new Error();
  const original = await readDshProviderReference(native);
  f.rows.push({ name: 'theme', config: { preference: 'dark' } });
  await fs.writeFile(f.file, stringify(f.rows));
  assert.equal((await readDshProviderReference(native)).contentHash, original.contentHash);
  f.provider.baseURL = 'https://changed.example/v1';
  await fs.writeFile(f.file, stringify(f.rows));
  await assert.rejects(readDshProviderReference(native), { code: 'NATIVE_CONFIG_CHANGED' });
  const unpinned = { ...native, provider_sha256: undefined };
  await assert.rejects(readDshProviderReference(unpinned), { code: 'NATIVE_CONFIG_UNPINNED' });
});

test('Native DSH loading rejects inline credentials, arbitrary authentication headers, malformed YAML and traversal', async (t) => {
  const f = await fixture(t);
  (f.provider as any).apiKey = 'must-not-leak';
  await fs.writeFile(f.file, stringify(f.rows));
  await assert.rejects(loadLocalAgent(f.input), { code: 'NATIVE_CONFIG_UNSUPPORTED' });
  delete (f.provider as any).apiKey;
  (f.provider.headers as any).Authorization = 'Bearer must-not-leak';
  await fs.writeFile(f.file, stringify(f.rows));
  await assert.rejects(loadLocalAgent(f.input), { code: 'NATIVE_CONFIG_UNSUPPORTED' });
  await fs.writeFile(f.file, 'a: 1\na: must-not-leak');
  await assert.rejects(
    readDshNativeProfile(f.home),
    (e: any) => e.code === 'NATIVE_CONFIG_INVALID' && !e.message.includes('must-not-leak'),
  );
  await assert.rejects(readDshNativeProfile(f.home, '../outside'), { code: 'INVALID_CONFIG' });
});

test('Discovery recognizes DSH package metadata and explicit installation directories without executing the CLI', async (t) => {
  const f = await fixture(t);
  const discovered = await discoverLocalAgents(
    { providers: ['dsh'], additional_directories: [f.install] },
    { include_default_directories: false, environment: {} },
  );
  assert.equal(discovered.providers[0].found, true);
  assert.equal(discovered.candidates[0].executable_args[0], path.join(f.cli, 'lib', 'bin.js'));
  assert.equal(await fs.stat(f.sentinel).catch(() => null), null);
  await assert.rejects(loadLocalAgent({ ...f.input, location: path.join(f.root, 'missing') }), {
    code: 'AGENT_LOCATION_UNSUPPORTED',
  });
});

test(
  'DSH SDK launch follows the pinned native default and accepts a different model for one task',
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t),
      loaded = await loadLocalAgent(f.input);
    const source = await fs.readFile(path.resolve('tests/fixtures/fake-dsh.mjs'), 'utf8');
    const mcp = path.join(f.root, 'mcp.json');
    await fs.writeFile(
      mcp,
      JSON.stringify({
        mcpServers: {
          crossnode: {
            command: process.execPath,
            args: ['fixture-bridge.mjs'],
            env: { CROSSNODE_BRIDGE_CONFIG: path.join(f.root, 'bridge.json') },
          },
        },
      }),
    );
    for (const explicit of [false, true]) {
      const cli = path.join(f.root, explicit ? 'explicit.mjs' : 'default.mjs');
      await fs.writeFile(
        cli,
        source
          .replaceAll("'deepseek-official'", "'test-route'")
          .replaceAll("'fixture-model'", explicit ? "'pro-test'" : "'flash-test'")
          .replace(
            "message.params.reasoningEffort, 'high'",
            explicit
              ? "message.params.reasoningEffort, 'high'"
              : "message.params.reasoningEffort, 'max'",
          ),
      );
      const result = await runDsh({
        executable: process.execPath,
        executableArgs: [cli],
        cwd: f.root,
        prompt: 'Synthetic SDK fixture, no real inference.',
        ...(explicit ? { model: 'pro-test', reasoningEffort: 'high' } : {}),
        dsh: {
          ...loaded.profile.dsh!,
          home: path.join(f.root, explicit ? 'task-runtime' : 'default-runtime'),
        },
        nativeConfig: loaded.profile.native_config,
        mcpConfig: mcp,
        environment: { ...process.env, DSH_NATIVE_TEST_KEY: f.credential },
        signal: AbortSignal.timeout(6000),
        emit: () => {},
        stderr: () => {},
      });
      assert.equal(result.status, 'completed');
    }
    assert.equal(
      loaded.profile.model,
      undefined,
      'Task selections must not rewrite the connection.',
    );
    delete f.rows[0].config.model;
    await fs.writeFile(f.file, stringify(f.rows));
    const noDefault = await loadLocalAgent(f.input);
    await assert.rejects(
      runDsh({
        executable: process.execPath,
        cwd: f.root,
        prompt: 'Must not start',
        dsh: { ...noDefault.profile.dsh!, home: path.join(f.root, 'must-not-start') },
        nativeConfig: noDefault.profile.native_config,
        mcpConfig: mcp,
        signal: AbortSignal.timeout(1000),
        emit: () => {},
        stderr: () => {},
      }),
      { code: 'MODEL_REQUIRED' },
    );
    assert.equal(await fs.stat(path.join(f.root, 'must-not-start')).catch(() => null), null);
  },
);

test('Load RPC is Owner-only, excluded from Agent previews, returns metadata and never registers a connection', async (t) => {
  const f = await fixture(t),
    setup = await createFixture(path.join(f.root, 'workspace'));
  const host = await Host.open(setup.config);
  await host.listen();
  const server = new WorkbenchServer(host),
    launch = await server.listen();
  f.closers.push(async () => {
    await server.close();
    await host.close();
  });
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = async (auth: boolean) => {
    const response = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        cookie: auth ? cookie : '',
        origin: launch.endpoint,
        'X-Crossnode-Control': '1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        api_version: '1',
        request_id: randomUUID(),
        method: 'agent_profiles.load',
        params: f.input,
      }),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await call(false)).status, 401);
  assert.throws(() => previewRpcGuard(setup.config.workspace.id, 'agent_profiles.load', f.input), {
    code: 'SCOPE_DENIED',
  });
  const response = await call(true);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.data.loaded, true);
  assert.equal(response.body.data.model_called, false);
  assert.equal(server.backend.agentProfiles.list().length, 0);
  const kept = server.backend.agentProfiles.create({
    ...response.body.data.profile,
    id: 'existing-connection',
    name: 'Existing connection',
    model: 'flash-test',
  });
  const matched = await call(true);
  assert.equal(matched.body.data.existing_profile.id, kept.id);
  const copies = await Promise.all(
    ['first-copy', 'second-copy'].map(async (id) => {
      const reply = await fetch(launch.endpoint + '/api/v1/rpc', {
        method: 'POST',
        headers: {
          cookie,
          origin: launch.endpoint,
          'X-Crossnode-Control': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          api_version: '1',
          request_id: randomUUID(),
          method: 'agent_profiles.create',
          params: {
            ...response.body.data.profile,
            id,
            name: 'Duplicate attempt',
            model: 'pro-test',
          },
        }),
      });
      return reply.json();
    }),
  );
  assert.ok(copies.every((reply) => reply.ok && reply.data.id === kept.id));
  assert.equal(server.backend.agentProfiles.list().length, 1);
  assert.equal(server.backend.agentProfiles.history(kept.id).length, 1);
  assert.equal(server.backend.agentProfiles.get(kept.id).model, 'flash-test');
});

test('DSH loads every native route, preserves duplicate model identities and resolves only the chosen credential', async (t) => {
  const f = await fixture(t);
  const providers = f.rows[1].config.providers;
  providers['second-route'] = {
    ...structuredClone(f.provider),
    api: 'openai-responses',
    apiKeyEnv: 'SECOND_ROUTE_KEY',
    models: [{ id: 'flash-test', reasoningEfforts: { medium: 'medium' } }],
  };
  providers.google = {
    apiKeyEnv: 'GOOGLE_KEY',
    baseURL: 'https://google.example/v1',
    models: [{ id: 'google-test', reasoningEfforts: false }],
  };
  await fs.writeFile(f.file, stringify(f.rows));
  // The default route's key is deliberately absent: selecting another route must not read it.
  await fs.writeFile(
    f.credentialFile,
    stringify({ version: 1, refs: { SECOND_ROUTE_KEY: 'second-synthetic-key' } }),
  );
  const loaded = await loadLocalAgent(f.input);
  assert.equal(loaded.catalog.models.length, 4);
  assert.deepEqual(
    loaded.catalog.models
      .filter((m) => m.id === 'flash-test')
      .map((m) => [m.provider, m.reasoning_efforts.map((e) => e.id)]),
    [
      ['test-route', ['low', 'high', 'max']],
      ['second-route', ['medium']],
    ],
  );
  assert.deepEqual(
    loaded.catalog.models.filter((m) => m.is_default).map((m) => m.provider),
    ['test-route'],
  );
  assert.equal(loaded.catalog.current_model_provider, 'test-route');
  assert.ok(
    loaded.profile.native_config?.kind === 'dsh' && loaded.profile.native_config.catalog_sha256,
  );
  const profile = agentProfileSchema.parse({
    ...loaded.profile,
    id: 'alternate-route',
    name: 'Route test',
    model: 'flash-test',
    model_provider: 'second-route',
    reasoning_effort: 'medium',
  });
  const env = await nativeAgentEnvironment('dsh', runtimeSettings(profile), {});
  assert.equal(env.SECOND_ROUTE_KEY, 'second-synthetic-key');
  assert.equal(env.DSH_NATIVE_TEST_KEY, undefined);
  assert.equal(env.GOOGLE_KEY, undefined);
  const source = await fs.readFile(path.resolve('tests/fixtures/fake-dsh.mjs'), 'utf8');
  const cli = path.join(f.root, 'route-sdk.mjs'),
    mcp = path.join(f.root, 'route-mcp.json');
  await fs.writeFile(
    mcp,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['fixture-bridge.mjs'],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(f.root, 'bridge.json') },
        },
      },
    }),
  );
  await fs.writeFile(
    cli,
    source
      .replaceAll("'deepseek-official'", "'second-route'")
      .replaceAll("'fixture-model'", "'flash-test'")
      .replace("message.params.reasoningEffort, 'high'", "message.params.reasoningEffort, 'medium'")
      .replace(
        'const send =',
        `const llm = patch[0].insert.find(row => row.id === 'llm-selected-provider');
assert.deepEqual(Object.keys(llm.config.providers), ['second-route']);
assert.equal(llm.config.providers['second-route'].api, 'openai-responses');
assert.equal(process.env.SECOND_ROUTE_KEY, 'second-synthetic-key');
assert.equal(process.env.DSH_NATIVE_TEST_KEY, undefined);
const send =`,
      ),
  );
  const result = await runDsh({
    executable: process.execPath,
    executableArgs: [cli],
    cwd: f.root,
    prompt: 'Synthetic route test, no provider call.',
    model: profile.model,
    modelProvider: profile.model_provider,
    reasoningEffort: profile.reasoning_effort,
    dsh: { ...loaded.profile.dsh!, home: path.join(f.root, 'route-runtime') },
    nativeConfig: loaded.profile.native_config,
    mcpConfig: mcp,
    environment: { ...env },
    signal: AbortSignal.timeout(6000),
    emit: () => {},
    stderr: () => {},
  });
  assert.equal(result.status, 'completed');
  const native = loaded.profile.native_config;
  if (native?.kind !== 'dsh') throw Error();
  const { resolveDshRuntimeReference } =
    await import('../packages/agent-host/src/native-config.ts');
  const google = await resolveDshRuntimeReference(native, 'google');
  assert.equal((await readDshProviderReference(google)).provider.api, undefined);
  await assert.rejects(
    resolveDshRuntimeReference({ ...native, catalog_sha256: undefined }, 'second-route'),
    { code: 'NATIVE_CONFIG_UNPINNED' },
  );
  providers.google.baseURL = 'https://changed.example/v1';
  await fs.writeFile(f.file, stringify(f.rows));
  await assert.rejects(nativeAgentEnvironment('dsh', runtimeSettings(profile), {}), {
    code: 'NATIVE_CONFIG_CHANGED',
  });
});

for (const format of ['native-home', 'provider-json'] as const) {
  for (const routeCount of [1, 3, 6]) {
    test(`Catalog discovery follows ${format} data at a custom location with ${routeCount} arbitrary routes and refreshes additions/removals`, async (t) => {
      const f = await fixture(t),
        prefix = randomUUID().slice(0, 8);
      const install = path.join(f.root, 'Portable Agents ' + prefix);
      const home = path.join(f.root, 'Account ' + prefix);
      const profileName = 'research-' + prefix;
      await fs.rename(f.install, install);
      await fs.rename(f.home, home);
      await fs.rename(path.join(home, 'profiles', 'web'), path.join(home, 'profiles', profileName));
      const providers: Record<string, any> = {};
      const routeNames = Array.from(
        { length: routeCount },
        (_, i) => 'private-' + prefix + '-' + i,
      );
      for (const [i, route] of routeNames.entries())
        providers[route] = {
          api: ['openai-completions', 'openai-responses', 'anthropic-messages'][i % 3],
          apiKeyEnv: 'CUSTOM_KEY_' + i,
          baseURL: 'https://gateway-' + i + '.example/v1',
          models: Array.from({ length: i + 1 }, (_, j) => ({
            id: j === 0 ? 'shared-model' : 'model-' + j,
            reasoningEfforts: i % 2 ? false : { balanced: 'medium', deep: 'high' },
          })),
        };
      const selected = routeNames.at(-1)!;
      const jsonFile = path.join(f.root, 'routes-' + prefix + '.json');
      const base = path.join(home, 'profiles', profileName, 'cordis.yml');
      const patch = path.join(home, 'profiles', profileName, 'cordis.patch.yml');
      const persist = async () => {
        if (format === 'provider-json') await fs.writeFile(jsonFile, JSON.stringify({ providers }));
        else {
          await fs.writeFile(
            base,
            stringify([
              { name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers } },
              { name: 'untrusted-plugin', config: { command: 'must-not-run' } },
            ]),
          );
          // The native patch may change the default independently of model storage.
          await fs.writeFile(
            patch,
            stringify([
              {
                name: '@deepseek-ai/dsh-agent-default-model',
                config: { provider: selected, model: 'shared-model', reasoningEffort: 'deep' },
              },
            ]),
          );
        }
      };
      await persist();
      // Neither the selected nor unrelated credentials exist. Loading needs no secrets.
      await fs.unlink(path.join(home, '.credentials.yaml'));
      const input = {
        location: install,
        profile: {
          provider: 'dsh',
          node_id: 'local',
          native_config:
            format === 'provider-json'
              ? { kind: 'dsh', provider_file: jsonFile, provider: selected }
              : { kind: 'dsh', home, profile: profileName, provider: selected },
        },
      };
      const first = await loadLocalAgent(input);
      assert.equal(first.configuration_ready, true);
      assert.equal(first.catalog.models.length, (routeCount * (routeCount + 1)) / 2);
      assert.deepEqual([...new Set(first.catalog.models.map((m) => m.provider))], routeNames);
      for (const [i, route] of routeNames.entries()) {
        const m = first.catalog.models.find(
          (m) => m.provider === route && m.id === 'shared-model',
        )!;
        assert.deepEqual(
          m.reasoning_efforts.map((e) => e.id),
          i % 2 ? [] : ['balanced', 'deep'],
        );
      }
      if (format === 'native-home') {
        assert.equal(first.catalog.current_model_provider, selected);
        assert.deepEqual(
          first.catalog.models.filter((m) => m.is_default).map((m) => m.provider),
          [selected],
        );
      }
      const native = first.profile.native_config;
      if (native?.kind !== 'dsh') throw Error();
      const previousHash = native.catalog_sha256;
      providers[selected].models.push({ id: 'added-model', reasoningEfforts: false });
      await persist();
      const refreshed = await loadLocalAgent({ ...input, profile: first.profile });
      assert.equal(refreshed.catalog.models.length, first.catalog.models.length + 1);
      assert.notEqual(
        refreshed.profile.native_config?.kind === 'dsh' &&
          refreshed.profile.native_config.catalog_sha256,
        previousHash,
      );
      assert.ok(
        refreshed.catalog.models.some((m) => m.provider === selected && m.id === 'added-model'),
      );
      providers[selected].models.pop();
      if (routeNames.length > 1) delete providers[routeNames[0]];
      await persist();
      const removed = await loadLocalAgent(input);
      assert.equal(
        removed.catalog.models.length,
        first.catalog.models.length - (routeNames.length > 1 ? 1 : 0),
      );
      assert.ok(!removed.catalog.models.some((m) => m.id === 'added-model'));
      assert.equal(removed.model_called, false);
      assert.equal(removed.registered, false);
      assert.equal(await fs.stat(f.sentinel).catch(() => null), null);
    });
  }
}

test('Protocol omission is preserved for any native route and never rewritten to a guessed protocol', async (t) => {
  const f = await fixture(t),
    route = 'installed-' + randomUUID().slice(0, 8);
  const provider: any = structuredClone(f.provider);
  delete provider.api;
  f.rows[0].config.provider = route;
  f.rows[1].config.providers = { [route]: provider };
  await fs.writeFile(f.file, stringify(f.rows));
  const loaded = await loadLocalAgent({
    ...f.input,
    profile: {
      ...f.input.profile,
      native_config: { ...f.input.profile.native_config, provider: route },
    },
  });
  const native = loaded.profile.native_config;
  if (native?.kind !== 'dsh') throw Error();
  assert.equal((await readDshProviderReference(native)).provider.api, undefined);
  assert.equal(loaded.catalog.models.length, 2);
  assert.deepEqual([...new Set(loaded.catalog.models.map((m) => m.provider))], [route]);
  assert.equal(loaded.model_called, false);
});

test('Catalog diagnostics retain an unsupported format error without exposing config data', async (t) => {
  const f = await fixture(t),
    loaded = await loadLocalAgent(f.input);
  const { readLocalModelCatalog } = await import('../packages/agent-host/src/model-catalog.ts');
  (f.provider as any).apiKey = 'secret-must-not-be-returned';
  await fs.writeFile(f.file, stringify(f.rows));
  const result = await readLocalModelCatalog(loaded.profile);
  assert.equal(result.reason, 'NATIVE_CONFIG_UNSUPPORTED');
  assert.equal(result.models.length, 0);
  assert.ok(!JSON.stringify(result).includes('secret-must-not-be-returned'));
});

test(
  'The shipped remote catalog runner uses the same dynamic discovery as the local reader',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t),
      route = 'remote-' + randomUUID().slice(0, 8);
    f.rows[0].config.provider = route;
    f.rows[1].config.providers = {
      [route]: structuredClone(f.provider),
      ['extra-' + route]: {
        ...structuredClone(f.provider),
        api: 'anthropic-messages',
        models: [{ id: 'shared-model', reasoningEfforts: false }],
      },
    };
    await fs.writeFile(f.file, stringify(f.rows));
    const profile = {
      ...f.input.profile,
      executable: process.execPath,
      executable_args: [path.join(f.cli, 'lib', 'bin.js')],
      native_config: { ...f.input.profile.native_config, provider: route },
    };
    const { readLocalModelCatalog, modelCatalogSchema } =
      await import('../packages/agent-host/src/model-catalog.ts');
    const expected = await readLocalModelCatalog(profile as any);
    const { spawn } = await import('node:child_process');
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-',
        '--profile-base64',
        Buffer.from(JSON.stringify(profile)).toString('base64'),
      ],
      { cwd: f.root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let output = '',
      errors = '';
    child.stdout.on('data', (b) => (output += b));
    child.stderr.on('data', (b) => (errors += b));
    child.stdin.end(await fs.readFile(path.resolve('dist/remote/crossnode-agent-models.mjs')));
    const timer = setTimeout(() => child.kill(), 6000);
    const exit = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    }).finally(() => clearTimeout(timer));
    assert.equal(exit, 0);
    assert.equal(errors, '');
    const actual = modelCatalogSchema.parse(JSON.parse(output));
    const { checked_at: _a, ...a } = actual,
      { checked_at: _b, ...b } = expected;
    assert.deepEqual(a, b);
    assert.equal(actual.models.length, 3);
    assert.ok(!output.includes(f.credential));
    assert.equal(await fs.stat(f.sentinel).catch(() => null), null);
  },
);
