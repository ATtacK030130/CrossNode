import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { nativeContentHash, dshProviderReferenceSchema, nativeAgentEnvironment,
  resolveDshRuntimeReference, readDshProviderReference } from '../packages/agent-host/src/native-config.ts';
import { prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import { readDshQuota } from '../packages/agent-host/src/quota-dsh.ts';
import type { NativeConfig } from '../packages/agent-host/src/profile.ts';

test('Switching from Go to native DeepSeek preserves Messages options and queries only its API balance', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-official-native-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-official-native-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const nativeModels = [{id:'native-image-model', name:'Native model', inputModalities:['text','image'],
    contextWindow:123456, systemPromptUpdate:'in-history', toolUpdate:'addition-only'}];
  const official = {adapter:'deepseek-native', apiKeyEnv:'OFFICIAL_FIXTURE_KEY',
    baseURL:'https://api.deepseek.com/anthropic', displayName:'DeepSeek API',
    models:[{id:'native-image-model', input:['text','image']}],
    native_options:{baseURL:'https://api.deepseek.com/anthropic', apiKeyEnv:'OFFICIAL_FIXTURE_KEY',
      models:nativeModels, thinking:'enabled', reasoningEffort:'high', maxTokens:12345}};
  const document = {providers:{'deepseek-official':official,
    go:{apiKeyEnv:'GO_FIXTURE_KEY',baseURL:'https://opencode.ai/zen/go/v1',api:'openai-completions',models:[{id:'go-only'}]}}};
  dshProviderReferenceSchema.parse(document);
  const bytes = JSON.stringify(document), filename = path.join(root,'providers.json');
  await fs.writeFile(filename,bytes);
  const native: Extract<NativeConfig,{kind:'dsh'}> = {kind:'dsh',provider_file:filename,provider:'go',
    provider_sha256:nativeContentHash(bytes),catalog_sha256:nativeContentHash(bytes)};
  const selected = await resolveDshRuntimeReference(native,'deepseek-official');
  assert.equal(selected.provider,'deepseek-official');
  const runtime = {web_search:'disabled' as const, native_config:native,model_provider:'deepseek-official',
    environment_keys:['GO_FIXTURE_KEY','OFFICIAL_FIXTURE_KEY']};
  const environment = {GO_FIXTURE_KEY:'synthetic-go-'+randomUUID(), OFFICIAL_FIXTURE_KEY:'synthetic-official-'+randomUUID()};
  const selectedEnv = await nativeAgentEnvironment('dsh',runtime,environment);
  assert.equal(selectedEnv.GO_FIXTURE_KEY,undefined);
  assert.equal(selectedEnv.OFFICIAL_FIXTURE_KEY,environment.OFFICIAL_FIXTURE_KEY);
  const mcp = path.join(root,'mcp.json');
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],
    env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  const prepared = await prepareDshProfile({cwd:root,mcpConfig:mcp,nativeConfig:selected,
    dsh:{home:path.join(root,'controlled'),profile:'crossnode',provider:'deepseek-official',patches:[]}});
  try {
    const text = await fs.readFile(path.join(prepared.home,'profiles',prepared.profile,'cordis.patch.yml'),'utf8');
    const rows = JSON.parse(text)[0].insert;
    assert.equal(rows.some((row:any)=>row.name==='@deepseek-ai/dsh-llm-pi-ai'),false);
    const adapter = rows.find((row:any)=>row.name==='@deepseek-ai/dsh-llm-deepseek-api-key');
    assert.deepEqual(adapter.config,official.native_options);
    assert.deepEqual(adapter.config.models,nativeModels);
    assert.equal(text.includes(environment.OFFICIAL_FIXTURE_KEY),false);
  } finally { await prepared.release(); }
  const deepseekAuth=path.join(root,'deepseek-auth.mjs');
  await fs.writeFile(deepseekAuth,'export default class DeepSeekAuth {}');
  const preparedWithAuth = await prepareDshProfile({cwd:root,mcpConfig:mcp,nativeConfig:selected,
    controlModules:{server:deepseekAuth,protocol:deepseekAuth,tokenMeter:deepseekAuth,compaction:deepseekAuth,deepseekAuth},
    dsh:{home:path.join(root,'controlled-auth'),profile:'crossnode',provider:'deepseek-official',patches:[]}});
  try {
    const text = await fs.readFile(path.join(preparedWithAuth.home,'profiles',preparedWithAuth.profile,'cordis.patch.yml'),'utf8');
    const rows = JSON.parse(text)[0].insert;
    const authIndex = rows.findIndex((row:any)=>row.id==='deepseek-auth');
    const adapterIndex = rows.findIndex((row:any)=>row.name==='@deepseek-ai/dsh-llm-deepseek-api-key');
    assert.ok(authIndex >= 0 && authIndex < adapterIndex);
    assert.equal(rows[authIndex].name, pathToFileURL(deepseekAuth).href);
  } finally { await preparedWithAuth.release(); }
  let calls=0;
  const quota = await readDshQuota(runtime,undefined,{environment,force:true,fetcher:async (url,init)=>{
    calls++;
    assert.equal(url,'https://api.deepseek.com/user/balance');
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer '+environment.OFFICIAL_FIXTURE_KEY);
    return new Response(JSON.stringify({balance_infos:[{currency:'CNY',total_balance:'12.50'}]}));
  }});
  assert.equal(calls,1);
  assert.equal(quota.quota?.provider_label,'DeepSeek API');
  assert.equal(quota.quota?.windows[0].remaining,12.5);
  assert.equal(quota.quota?.windows[0].window_minutes,undefined);
  assert.equal(JSON.stringify(quota).includes(environment.OFFICIAL_FIXTURE_KEY),false);
});

test('Native DeepSeek metadata rejects ambiguous route identity, secrets and mismatched credentials', () => {
  const route = {adapter:'deepseek-native',apiKeyEnv:'KEY',baseURL:'https://api.deepseek.com/anthropic',
    models:[{id:'m'}],native_options:{models:[{id:'m'}]}};
  for (const value of [
    {providers:{'deepseek-account':route}},
    {providers:{'deepseek-official':{...route,native_options:{...route.native_options,apiKey:'secret'}}}},
    {providers:{'deepseek-official':{...route,native_options:{...route.native_options,apiKeyEnv:'OTHER'}}}},
    {providers:{'deepseek-official':{...route,api:'openai-completions'}}},
    {providers:{'deepseek-official':{...route,adapter:undefined}}},
  ]) assert.equal(dshProviderReferenceSchema.safeParse(value).success,false);
});

test('Native DeepSeek credentials use the DSH managed reference before an inherited key', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-official-credential-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-official-credential-'));
    await fs.rm(root, {recursive:true, force:true});
  });
  await fs.mkdir(path.join(root,'profiles','web'), {recursive:true});
  await fs.writeFile(path.join(root,'profiles','web','cordis.yml'), JSON.stringify([
    {name:'@deepseek-ai/dsh-llm-deepseek-api-key',config:{apiKeyEnv:'OFFICIAL_KEY',
      baseURL:'https://api.deepseek.com/anthropic',models:[{id:'fixture-model'}]}},
  ]));
  const native: Extract<NativeConfig,{kind:'dsh'}> = {kind:'dsh', home:root, profile:'web', provider:'deepseek-official'};
  native.provider_sha256 = (await readDshProviderReference(native,false)).contentHash;
  const runtime = {web_search:'disabled' as const,native_config:native,environment_keys:['OFFICIAL_KEY']};
  const store = path.join(root,'.credentials.yaml');
  await fs.writeFile(store, JSON.stringify({version:1,refs:{OFFICIAL_KEY:'stored-synthetic',UNRELATED:'private'}}));
  assert.equal((await nativeAgentEnvironment('dsh',runtime,{OFFICIAL_KEY:'inherited-synthetic'})).OFFICIAL_KEY,'stored-synthetic');
  await fs.writeFile(store, JSON.stringify({version:1,refs:{}}));
  assert.equal((await nativeAgentEnvironment('dsh',runtime,{OFFICIAL_KEY:'inherited-synthetic'})).OFFICIAL_KEY,'inherited-synthetic');
  await fs.writeFile(store, JSON.stringify({version:1,refs:{OFFICIAL_KEY:{invalid:'entry'}}}));
  await assert.rejects(nativeAgentEnvironment('dsh',runtime,{OFFICIAL_KEY:'inherited-synthetic'}),{code:'ENVIRONMENT_UNAVAILABLE'});
  await fs.writeFile(store, JSON.stringify({version:2,refs:{}}));
  await assert.rejects(nativeAgentEnvironment('dsh',runtime,{OFFICIAL_KEY:'inherited-synthetic'}),{code:'NATIVE_CONFIG_INVALID'});
});
