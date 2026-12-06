import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ClaudeLiveSettings } from '../packages/agent-host/src/claude-live-settings.ts';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { claudeCatalogScopeStamp } from '../packages/agent-host/src/resident-model-catalog.ts';

test('inference settings use one session overlay and await the exact acknowledgement', async () => {
  const frames: any[] = [];
  const settings = new ClaudeLiveSettings({model:'opus',reasoningEffort:'high'}, frame=>frames.push(frame));
  let completed = false;
  const result=settings.apply({model:'sonnet',reasoningEffort:'low'},new AbortController().signal).then(r=>{completed=true;return r;});
  assert.equal(frames.length,1);
  assert.deepEqual(frames[0].request,{subtype:'apply_flag_settings',settings:{model:'sonnet',effortLevel:'low'}});
  assert.equal(settings.receive({type:'control_response',response:{request_id:'foreign',subtype:'success'}}),false);
  await Promise.resolve();assert.equal(completed,false);
  settings.receive({type:'control_response',response:{request_id:frames[0].request_id,subtype:'success'}});
  assert.equal(await result,true);
  assert.equal(await settings.apply({model:'sonnet',reasoningEffort:'low'},new AbortController().signal),true);
  assert.equal(frames.length,1);
});

test('clearing explicit selections preserves startup defaults by requesting cold fallback', async () => {
  const frames:unknown[]=[];
  const settings=new ClaudeLiveSettings({model:'opus',reasoningEffort:'high'},f=>frames.push(f));
  assert.equal(await settings.apply({model:'opus'},new AbortController().signal),false);
  assert.equal(await settings.apply({reasoningEffort:'high'},new AbortController().signal),false);
  assert.equal(await settings.apply({model:'opus',reasoningEffort:'future-level'},new AbortController().signal),false);
  assert.equal(frames.length,0);
});

test('rejected, missing and cancelled receipts cannot claim that settings were applied', async () => {
  for(const outcome of ['rejected','missing','cancelled','closed']) {
    const frames:any[]=[],abort=new AbortController();
    const settings=new ClaudeLiveSettings({model:'opus'},f=>frames.push(f),20);
    const pending=settings.apply({model:'sonnet'},abort.signal);
    if(outcome==='rejected')settings.receive({type:'control_response',response:{request_id:frames[0].request_id,subtype:'error',error:'PRIVATE'}});
    if(outcome==='cancelled')abort.abort();
    if(outcome==='closed')settings.close();
    assert.equal(await pending,false);
  }
});

test('inference invariant excludes supported live model and effort choices while retaining credentials and tool surface', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-inference-stamp-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));await fs.rm(dir,{recursive:true});});
  const input={provider:'claude' as const,executable:process.execPath,model:'opus',native_cwd:dir,
    native_controls:{permission_mode:'default'},runtime:{web_search:'disabled' as const,reasoning_effort:'high',environment_keys:[],native_config:{kind:'claude' as const,config_dir:dir}}};
  const old=await runtimeConfigurationSnapshot(input);
  const next=await runtimeConfigurationSnapshot({...input,model:'sonnet',runtime:{...input.runtime,reasoning_effort:'low'}});
  assert.notEqual(old.stamp,next.stamp);assert.equal(old.inferenceInvariantStamp,next.inferenceInvariantStamp);
  const tools=await runtimeConfigurationSnapshot({...input,native_controls:{permission_mode:'crossnode_read_only'}});
  assert.notEqual(old.inferenceInvariantStamp,tools.inferenceInvariantStamp);
  await fs.writeFile(path.join(dir,'.credentials.json'),'synthetic-new-identity');
  assert.notEqual(old.inferenceInvariantStamp,(await runtimeConfigurationSnapshot(input)).inferenceInvariantStamp);
  await fs.mkdir(path.join(dir,'.claude'));
  await fs.writeFile(path.join(dir,'.claude/settings.json'),'{}');
  assert.equal(await claudeCatalogScopeStamp(input),null,'global picker cannot use project settings');
  const sameProject=await claudeCatalogScopeStamp(input,{includeProjectSettings:true});
  assert.ok(sameProject,'hot update has the exact original cwd');
  await fs.writeFile(path.join(dir,'.claude/settings.json'),'{"model":"sonnet"}');
  assert.notEqual(await claudeCatalogScopeStamp(input,{includeProjectSettings:true}),sameProject);
  const codex={...input,provider:'codex' as const,runtime:{web_search:'disabled' as const,environment_keys:[]}};
  assert.equal((await runtimeConfigurationSnapshot(codex)).inferenceInvariantStamp,
    (await runtimeConfigurationSnapshot({...codex,model:'different'})).inferenceInvariantStamp);
  assert.notEqual((await runtimeConfigurationSnapshot(codex)).stamp,
    (await runtimeConfigurationSnapshot({...codex,model:'different'})).stamp);
});
