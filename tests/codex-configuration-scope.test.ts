import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {codexConfigurationEvidence, codexConfigurationScopeSnapshot} from '../packages/agent-host/src/codex-config-scope.ts';
import {runtimeConfigurationSnapshot} from '../packages/agent-host/src/runtime-config-stamp.ts';
import {codexCatalogScopeStamp,readResidentCodexCatalog} from '../packages/agent-host/src/resident-model-catalog.ts';
import {emptyModelCatalog} from '../packages/agent-host/src/model-catalog.ts';

async function fixture(t:{after:(cleanup:()=>Promise<void>)=>void}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-config-'));
 t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-codex-config-'));await fs.rm(root,{recursive:true});});
 const home=path.join(root,'home'),project=path.join(root,'project'),cwd=path.join(project,'sub');await fs.mkdir(home);await fs.mkdir(cwd,{recursive:true});
 const input={provider:'codex' as const,executable:process.execPath,native_controls:{permission_mode:'workspace-write'},native_cwd:cwd,
   model:'first-model',runtime:{web_search:'disabled' as const,environment_keys:[],reasoning_effort:'medium',native_config:{kind:'codex' as const,home}}};
 return{root,home,project,cwd,input};
}
const evidence=(home:string,config:Record<string,unknown>={}, requirements:unknown=null)=>codexConfigurationEvidence({config,origins:{},layers:[{name:{type:'user',file:path.join(home,'config.toml')},version:'version-1',config}]},{requirements})!;

test('Codex native scope retains exact layer/requirements evidence without retaining secrets',()=>{
 const home=path.resolve('fixture-home');const a=evidence(home,{model_provider:'one',api_key:'PRIVATE_VALUE'},{allowedApprovalPolicies:['on-request']});
 assert.ok(a);assert.doesNotMatch(JSON.stringify(a),/PRIVATE_VALUE|allowedApprovalPolicies|model_provider/);
 assert.notEqual(evidence(home,{model_provider:'two',api_key:'PRIVATE_VALUE'},{allowedApprovalPolicies:['on-request']}).stamp,a.stamp);
 assert.notEqual(evidence(home,{model_provider:'one',api_key:'PRIVATE_VALUE'},{allowedApprovalPolicies:['never']}).stamp,a.stamp);
 assert.equal(evidence(home,{api_key:'PRIVATE_VALUE',model_provider:'one'},{allowedApprovalPolicies:['on-request']}).stamp,a.stamp,'object order is not a configuration change');
 assert.equal(codexConfigurationEvidence({config:{},origins:{}},{requirements:null}),undefined,'older missing layers cannot prove reuse scope');
 assert.equal(codexConfigurationEvidence({config:{},origins:{},layers:[]},{}),undefined,'absent requirements response is not an empty policy');
});

test('all public layer variants participate, including non-file enterprise and MDM changes',()=>{
 const home=path.resolve('fixture-home'),project=path.resolve('fixture-project/.codex');
 const response={config:{},origins:{},layers:[{name:{type:'enterpriseManaged',id:'policy',name:'Workspace'},version:'a',config:{}},{name:{type:'mdm',domain:'com.openai.codex',key:'requirements'},version:'b',config:{}},{name:{type:'project',dotCodexFolder:project},version:'c',config:{}}]};
 const a=codexConfigurationEvidence(response,{requirements:null})!;assert.equal(a.hasProjectSettings,true);assert.ok(a.files.includes(path.join(project,'config.toml')));
 response.layers[0].version='changed';assert.notEqual(codexConfigurationEvidence(response,{requirements:null})!.stamp,a.stamp);
 response.layers[0].version='a';response.layers[1].version='changed';assert.notEqual(codexConfigurationEvidence(response,{requirements:null})!.stamp,a.stamp);
 const disabled=codexConfigurationEvidence({...response,layers:[{name:{type:'project',dotCodexFolder:project},version:'c',config:{},disabledReason:'untrusted'}]},{requirements:null})!;
 assert.equal(disabled.hasProjectSettings,false);assert.ok(disabled.files.includes(path.join(project,'config.toml')));
});

test('ordinary Codex stamp includes project ancestors, user settings, profile and credential changes',async t=>{
 const f=await fixture(t);const input={...f.input,runtime:{...f.input.runtime,native_config:{...f.input.runtime.native_config,profile:'selected'}}};
 const files=[path.join(f.project,'.codex/config.toml'),path.join(f.cwd,'.codex/config.toml'),path.join(f.home,'config.toml'),path.join(f.home,'selected.config.toml'),path.join(f.home,'auth.json')];
 let previous=await runtimeConfigurationSnapshot(input);
 for(const file of files){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'synthetic content');const next=await runtimeConfigurationSnapshot(input);assert.notEqual(next.stamp,previous.stamp,file);assert.notEqual(next.inferenceInvariantStamp,previous.inferenceInvariantStamp,file);previous=next;}
 const changed={...input,model:'second-model',runtime:{...input.runtime,reasoning_effort:'high'}};
 assert.notEqual((await runtimeConfigurationSnapshot(changed)).stamp,previous.stamp);
 assert.equal((await runtimeConfigurationSnapshot(changed)).inferenceInvariantStamp,previous.inferenceInvariantStamp,'only model/effort may reuse the same configured process');
 assert.notEqual((await runtimeConfigurationSnapshot({...changed,runtime:{...changed.runtime,model_provider:'other-provider'}})).inferenceInvariantStamp,previous.inferenceInvariantStamp);
 assert.equal(await codexCatalogScopeStamp(input),null,'global picker has no project scope');
 assert.ok(await codexCatalogScopeStamp(input,{includeProjectSettings:true}));
});

test('managed files and selected environment changes invalidate the same Codex scope',async t=>{
 const f=await fixture(t),envRoot=path.join(f.root,'managed');
 const environment:NodeJS.ProcessEnv={...process.env,ProgramData:envRoot,PROGRAMDATA:envRoot,CODEX_FIXTURE_CREDENTIAL:'first'};
 const context={environment,platform:'win32' as const,cwd:f.cwd};
 const input={...f.input,runtime:{...f.input.runtime,environment_keys:['CODEX_FIXTURE_CREDENTIAL']}};
 let before=await codexConfigurationScopeSnapshot(input,undefined,context);
 for(const name of ['config.toml','requirements.toml','managed_config.toml']){const file=path.join(envRoot,'OpenAI','Codex',name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'fixture');const after=await codexConfigurationScopeSnapshot(input,undefined,context);assert.notEqual(after.stamp,before.stamp);before=after;}
 environment.CODEX_FIXTURE_CREDENTIAL='changed';assert.notEqual((await codexConfigurationScopeSnapshot(input,undefined,context)).stamp,before.stamp);
  const selected=await codexConfigurationScopeSnapshot(input,undefined,context);
  environment.PATH=(environment.PATH??environment.Path??'')+path.delimiter+'fixture-bin';
  assert.notEqual((await codexConfigurationScopeSnapshot(input,undefined,context)).stamp,selected.stamp,'the reused process environment must match execution');
});

test('runtimeSettings ignore ambient CODEX_HOME just like the actual child environment',async t=>{
 const f=await fixture(t),ambient=path.join(f.root,'ambient');await fs.mkdir(ambient);
 const context={environment:{...process.env,CODEX_HOME:ambient},cwd:f.cwd};
 const before=await codexConfigurationScopeSnapshot(f.input,undefined,context);
 await fs.writeFile(path.join(ambient,'config.toml'),'not selected');assert.equal((await codexConfigurationScopeSnapshot(f.input,undefined,context)).stamp,before.stamp);
 await fs.writeFile(path.join(f.home,'config.toml'),'selected');assert.notEqual((await codexConfigurationScopeSnapshot(f.input,undefined,context)).stamp,before.stamp);
});

test('actual native layer files outside the guessed locations are watched',async t=>{
 const f=await fixture(t),extra=path.join(f.root,'package-defaults.toml');await fs.writeFile(extra,'a');
 const observed=codexConfigurationEvidence({config:{},origins:{},layers:[{name:{type:'packagedDefaults',file:extra},version:'native-version',config:{}}]},{requirements:null})!;
 const before=await codexConfigurationScopeSnapshot(f.input,observed);await fs.writeFile(extra,'b');
 assert.notEqual((await codexConfigurationScopeSnapshot(f.input,observed)).stamp,before.stamp);
});

test('resident Codex catalog compares native and filesystem scope before and after reading',async t=>{
 const f=await fixture(t),native=evidence(f.home),stamp=(await runtimeConfigurationSnapshot(f.input)).stamp,scopeStamp=(await codexCatalogScopeStamp(f.input,{evidence:native}))!;
 assert.ok(scopeStamp);let current=true,configuration=native,calls=0;
 const catalog={...emptyModelCatalog('codex'),models:[{id:'fixture',name:'Fixture',reasoning_efforts:[],default_reasoning_effort:null,is_default:true}]};
 const options={input:f.input,stamp,scopeStamp,configurationStamp:native.stamp,current:()=>current,configuration:async()=>configuration,catalog:async()=>{calls++;return catalog;}};
 assert.equal((await readResidentCodexCatalog(options))?.models[0].id,'fixture');assert.equal(calls,1);
 configuration=evidence(f.home,{}, {allowedSandboxModes:['read-only']});assert.equal(await readResidentCodexCatalog(options),null);assert.equal(calls,1);
 configuration=native;assert.equal(await readResidentCodexCatalog({...options,catalog:async()=>{configuration=evidence(f.home,{model_provider:'changed'});return catalog;}}),null,'changed during read cannot seed a stale catalog');
 configuration=native;assert.equal(await readResidentCodexCatalog({...options,catalog:async()=>{await fs.writeFile(path.join(f.home,'auth.json'),'changed credential');return catalog;}}),null);
 current=false;assert.equal(await readResidentCodexCatalog(options),null);
});
