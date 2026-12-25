import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {agentProfileSchema} from '../packages/agent-host/src/profile.ts';
import {agentControlCapabilities,defaultNativeControls,nativeRequiresFullAccess,resolveNativeControls,nativeBridgePermission} from '../packages/agent-host/src/native-controls.ts';
import {readLocalModelCatalog} from '../packages/agent-host/src/model-catalog.ts';
import {loadLocalAgent} from '../packages/agent-host/src/agent-loader.ts';
import {readQuotaProfile} from '../packages/agent-host/src/quota-reader.ts';
import {readRemoteQuota} from '../packages/coordinator/src/remote-quota-reader.ts';
import {discoverLocalAgents} from '../packages/coordinator/src/agent-discovery.ts';
import {discoverySeeds} from '../packages/coordinator/src/agent-discovery-sources.ts';
import {prepareAntigravityChildEnvironment} from '../packages/agent-host/src/antigravity-runtime.ts';
import {ExtensionRegistry} from '../packages/extensions/src/registry.ts';
import {ManagedExtensions} from '../packages/coordinator/src/extensions.ts';
import {ALL_EXTENSION_PROVIDERS,skillDefinitionSchema} from '../packages/extensions/src/contracts.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';

const profile=agentProfileSchema.parse({id:'agy-fixture',name:'Antigravity fixture',node_id:'local',provider:'antigravity',executable:'agy'});
test('Antigravity profile keeps native namespaces separate and rejects unvalidated controls',()=>{
  assert.equal(agentProfileSchema.safeParse({...profile,node_id:'server'}).success,true);
  assert.equal(agentProfileSchema.safeParse({...profile,native_config:{kind:'antigravity',app_data_dir:'crossnode'}}).success,true);
  for(const app of ['../outside','a/b','C:\\absolute','.','..']) assert.equal(agentProfileSchema.safeParse({...profile,native_config:{kind:'antigravity',app_data_dir:app}}).success,false);
  assert.equal(agentProfileSchema.safeParse({...profile,web_search:'disabled'}).success,true);
  assert.equal(agentProfileSchema.safeParse({...profile,web_search:'live'}).success,true);
  assert.equal(agentProfileSchema.safeParse({...profile,web_search:'cached'}).success,false);
  // thought_level is negotiated per model by the runtime, so the profile may carry it.
  assert.equal(agentProfileSchema.safeParse({...profile,reasoning_effort:'xhigh'}).success,true);
  const caps=agentControlCapabilities('antigravity');
  assert.deepEqual(caps.permissions.map(p=>p.id),['read_only','default','plan','full_access']);
  assert.equal(new Set(caps.permissions.map(p=>JSON.stringify(p.controls))).size,caps.permissions.length);
  assert.equal(nativeBridgePermission(caps.default_controls),'ask');
  assert.deepEqual(caps.functions.plan,{supported:true,implementation:'native'});
  assert.deepEqual(caps.functions.goal,{supported:true,implementation:'crossnode',max_input_chars:20000});
  assert.equal(caps.functions.compact.supported,false);
  assert.deepEqual(resolveNativeControls('antigravity',undefined,'full_access'),{provider:'antigravity',permission_mode:'full_access'});
  assert.equal(nativeRequiresFullAccess(defaultNativeControls('antigravity','full_access')),true);
  assert.deepEqual(resolveNativeControls('antigravity',undefined,'read_only'),{provider:'antigravity',permission_mode:'read_only'});
  assert.equal(nativeBridgePermission(defaultNativeControls('antigravity','read_only')),'read_only');
  const autoScoped=resolveNativeControls('antigravity',undefined,'auto');
  assert.deepEqual(autoScoped,{provider:'antigravity',permission_mode:'default'});
  assert.equal(nativeBridgePermission(autoScoped,'auto'),'auto');
  for(const bad of [
    {provider:'antigravity',permission_mode:'danger-full-access'},
    {provider:'antigravity',permission_mode:'accept-edits'},
    {provider:'antigravity',permission_mode:'auto'},
    {provider:'antigravity',permission_mode:'default',sandbox_mode:'workspace-write'},
    {provider:'antigravity',permission_mode:'default',approval_policy:'ask'},
  ] as const)assert.throws(()=>resolveNativeControls('antigravity',bad),{code:'NATIVE_PERMISSION_UNAVAILABLE'});
});
test('Antigravity model and quota metadata cannot fall through to another CLI or remote connection',async()=>{
  const catalogue=await readLocalModelCatalog({...profile,executable:'must-not-execute-anything'});
  assert.equal(catalogue.provider,'antigravity');assert.equal(catalogue.source,'unavailable');assert.equal(catalogue.models.length,0);assert.equal(catalogue.model_called,false);
  const quota=await readQuotaProfile({...profile,executable:'must-not-execute-anything'});assert.equal(quota.update.provider,'antigravity');assert.equal(quota.model_called,false);
  assert.equal(quota.update.quota.reason,'reader_unavailable');
  const remoteWinQuota=await readQuotaProfile({...profile,node_id:'remote-win',executable:'must-not-execute-anything'});
  assert.equal(remoteWinQuota.update.quota.reason,'reader_unavailable');
  const nodes={config:()=>({remote_platform:'linux'})} as unknown as Nodes;
  assert.equal((await readRemoteQuota({...profile,node_id:'linux-node'},nodes,new AbortController().signal)).update.quota.reason,'node_disconnected');
});
test('Antigravity extension preview resolves skills and provider-scoped bindings alongside other providers',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const registry=new ExtensionRegistry(db);const extensions=new ManagedExtensions(db,registry);
    const context={project_id:'fixture-project',session_id:'fixture-session',provider:'antigravity' as const};
    const preview=extensions.preview(context);assert.equal(preview.blocking_issues.length,0);assert.ok(preview.effective_hash);
    const snapshot=extensions.prepare(context,preview.effective_hash!);assert.equal(snapshot.extensions.length,0);registry.validateSnapshot(snapshot);
    const skill=skillDefinitionSchema.parse({id:'fixture-skill',kind:'skill',metadata:{name:'Fixture',description:'Synthetic',version:'1'},files:[{path:'SKILL.md',content:'Synthetic',encoding:'utf8'}]});
    assert.deepEqual(skill.metadata.providers,[...ALL_EXTENSION_PROVIDERS]);
    registry.create(skill);
    registry.setExtensionProviders('fixture-skill',['antigravity']);
    const agPreview=extensions.preview(context);assert.equal(agPreview.blocking_issues.length,0);
    const agSnapshot=extensions.prepare(context,agPreview.effective_hash!);
    assert.deepEqual(agSnapshot.extensions.map(e=>e.definition.id),['fixture-skill']);
    registry.validateSnapshot(agSnapshot);
    assert.equal(extensions.preview({...context,provider:'claude'}).snapshot!.extensions.length,0);
  }finally{db.close();}
});
test('Discovery recognizes agy CLI independently of the Antigravity IDE and gates unsupported nodes',async(t)=>{
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'crossnode-agy-discovery-'));
  t.after(async()=>{assert.equal(await fs.realpath(dir),path.resolve(dir));assert.equal(path.dirname(dir),await fs.realpath(os.tmpdir()));assert.ok(path.basename(dir).startsWith('crossnode-agy-discovery-'));await fs.rm(dir,{recursive:true});});
  await fs.writeFile(path.join(dir,'agy.exe'),'MZsynthetic-never-executed');
  await fs.writeFile(path.join(dir,'Antigravity.exe'),'MZsynthetic-IDE-never-executed');
  const context={platform:'win32' as const,environment:{PATH:dir},home:dir,include_default_directories:false};
  const report=await discoverLocalAgents({providers:['antigravity']},context);
  assert.equal(report.candidates.length,1);assert.equal(report.candidates[0].executable,path.join(dir,'agy.exe'));assert.equal(report.candidates[0].supported,true);
  if(process.platform==='win32') {
    const loaded=await loadLocalAgent({profile:{...profile,executable:path.join(dir,'agy.exe')},include_catalog:false});
    assert.deepEqual(loaded.profile.native_config,{kind:'antigravity',app_data_dir:'crossnode'});
    assert.equal(loaded.configuration_ready,true);
  }
  const remoteWin=await discoverLocalAgents({providers:['antigravity'],node_id:'remote'},context);
  assert.equal(remoteWin.candidates[0].supported,true);assert.equal(remoteWin.candidates[0].profile_draft?.node_id,'remote');
  const remoteLinux=await discoverLocalAgents({providers:['antigravity'],node_id:'remote'},{...context,platform:'linux'});
  assert.equal(remoteLinux.providers[0].provider,'antigravity');
  assert.notEqual(remoteLinux.providers[0].manual_reason,'UNSUPPORTED_PLATFORM');
  const linuxSeeds=discoverySeeds({
    platform:'linux',environment:{PATH:'/usr/bin'},home:'/home/crossnode',
    defaults:true,expanded:false,additional:[],projects:[],providers:new Set(['antigravity']),
  }).map(seed=>seed.directory.replace(/\\/g,'/'));
  assert.equal(linuxSeeds.includes('/home/crossnode/.local/bin'),true);
  assert.equal(linuxSeeds.includes('/home/crossnode/.local/share/agy/bin'),true);
  assert.equal(linuxSeeds.includes('/home/crossnode/.agy/bin'),true);
});

test('prepareAntigravityChildEnvironment preserves headless Linux auth, proxy, and stages oauth token',async(t)=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-agy-linux-env-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const ownerHome=path.join(root,'owner-home');
  const geminiDir=path.join(ownerHome,'.gemini');
  const cliDir=path.join(geminiDir,'antigravity-cli');
  const policyDir=path.join(geminiDir,'crossnode');
  const cwd=path.join(root,'run-cwd');
  await fs.mkdir(cliDir,{recursive:true});
  await fs.mkdir(policyDir,{recursive:true});
  await fs.mkdir(cwd,{recursive:true});
  await fs.writeFile(path.join(cliDir,'antigravity-oauth-token'),'synthetic-oauth-token-payload');
  const env=await prepareAntigravityChildEnvironment(
    cwd,
    {PATH:'/usr/bin'},
    {},
    {
      platform:'linux',
      policy:{geminiDir,appDataDir:'crossnode'},
      hostEnv:{HOME:ownerHome,HTTPS_PROXY:'http://127.0.0.1:7890',DBUS_SESSION_BUS_ADDRESS:'disabled:'},
    },
  );
  assert.equal(env.SSH_CONNECTION,'crossnode-file-token');
  assert.equal(env.HTTPS_PROXY,'http://127.0.0.1:7890');
  const staged=await fs.readFile(path.join(env.HOME,'.gemini','antigravity-cli','antigravity-oauth-token'),'utf8');
  assert.equal(staged,'synthetic-oauth-token-payload');
  const seededPolicy=await fs.readFile(path.join(policyDir,'antigravity-oauth-token'),'utf8');
  assert.equal(seededPolicy,'synthetic-oauth-token-payload');
});

// File names and lookup directories measured on agy 1.6.4 over SSH: `agy login` writes the pair to
// antigravity-cli, `agy acp` reads it only from <gemini_dir>/<app_data_dir>.
test('agy login over SSH reaches the ACP app directory and later sign-ins replace it',async(t)=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-agy-file-login-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const ownerHome=path.join(root,'owner-home'),geminiDir=path.join(ownerHome,'.gemini');
  const cliDir=path.join(geminiDir,'antigravity-cli'),policyDir=path.join(geminiDir,'crossnode'),cwd=path.join(root,'run-cwd');
  const token='antigravity-oauth-token-unified',marker='antigravity-oauth-token-unified-session';
  await fs.mkdir(cliDir,{recursive:true});await fs.mkdir(policyDir,{recursive:true});await fs.mkdir(cwd,{recursive:true});
  const prepare=(gemini=geminiDir,hostEnv:NodeJS.ProcessEnv={HOME:ownerHome,SSH_CONNECTION:'1'})=>prepareAntigravityChildEnvironment(
    cwd,{PATH:'/usr/bin'},false,{platform:'linux',policy:{geminiDir:gemini,appDataDir:'crossnode'},hostEnv});

  // A token without its marker is not a finished sign-in.
  await fs.writeFile(path.join(cliDir,token),'account-a');
  await prepare();
  await assert.rejects(fs.access(path.join(policyDir,token)));

  // The login wins over a plain token left behind by an older agy.
  await fs.writeFile(path.join(cliDir,marker),'');
  await fs.writeFile(path.join(policyDir,'antigravity-oauth-token'),'old-plain-token');
  const env=await prepare();
  for(const directory of [policyDir,path.join(env.HOME,'.gemini','antigravity-cli')]){
    assert.equal(await fs.readFile(path.join(directory,token),'utf8'),'account-a');
    assert.equal(await fs.readFile(path.join(directory,marker),'utf8'),'');
  }
  assert.deepEqual((await fs.readdir(policyDir)).sort(),['antigravity-oauth-token',token,marker].sort());

  // Signing in as someone else replaces the copy even if agy refreshed the copy afterwards.
  await fs.writeFile(path.join(cliDir,token),'account-b');
  const past=new Date(Date.now()-60_000);
  await fs.utimes(path.join(cliDir,token),past,past);
  await prepare();
  assert.equal(await fs.readFile(path.join(policyDir,token),'utf8'),'account-b');

  // A custom gemini_dir with its own account keeps it; an empty one uses the default login.
  const separate=path.join(root,'separate'),empty=path.join(root,'empty');
  await fs.mkdir(path.join(separate,'crossnode'),{recursive:true});
  await fs.writeFile(path.join(separate,'crossnode','antigravity-oauth-token'),'account-c');
  await prepare(separate);
  assert.deepEqual(await fs.readdir(path.join(separate,'crossnode')),['antigravity-oauth-token']);
  await prepare(empty);
  assert.equal(await fs.readFile(path.join(empty,'crossnode',token),'utf8'),'account-b');
  // After signing in again, the older copy there is replaced too.
  await fs.writeFile(path.join(cliDir,token),'account-d');
  const later=new Date(Date.now()+60_000);
  await fs.utimes(path.join(cliDir,token),later,later);
  await prepare(empty);
  assert.equal(await fs.readFile(path.join(empty,'crossnode',token),'utf8'),'account-d');
});

test('prepareAntigravityChildEnvironment links user-owned Library/Keychains on macOS without exposing HOME dotfiles',async(t)=>{
  if(process.platform==='win32') return;
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-agy-darwin-env-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const ownerHome=path.join(root,'owner-home');
  const keychainsDir=path.join(ownerHome,'Library','Keychains');
  const dotGemini=path.join(ownerHome,'.gemini');
  const cwd=path.join(root,'run-cwd');
  await fs.mkdir(keychainsDir,{recursive:true});
  await fs.mkdir(dotGemini,{recursive:true});
  await fs.mkdir(cwd,{recursive:true});
  await fs.writeFile(path.join(dotGemini,'sentinel'),'isolated');
  const env=await prepareAntigravityChildEnvironment(
    cwd,
    {PATH:'/usr/bin'},
    false,
    {platform:'darwin',hostEnv:{HOME:ownerHome}},
  );
  const linkedKeychains=path.join(env.HOME,'Library','Keychains');
  assert.equal((await fs.lstat(linkedKeychains)).isSymbolicLink(),true);
  assert.equal(await fs.readlink(linkedKeychains),keychainsDir);
  await assert.rejects(fs.access(path.join(env.HOME,'.gemini','sentinel')));

  // Calling again on the same cwd is idempotent.
  await prepareAntigravityChildEnvironment(cwd,{PATH:'/usr/bin'},false,{platform:'darwin',hostEnv:{HOME:ownerHome}});
  assert.equal(await fs.readlink(linkedKeychains),keychainsDir);

  // Concurrent stale symlink replacement atomically restores the link.
  await fs.unlink(linkedKeychains);
  await fs.symlink(path.join(root,'removed-owner','Keychains'),linkedKeychains);
  await Promise.all([
    prepareAntigravityChildEnvironment(cwd,{PATH:'/usr/bin'},false,{platform:'darwin',hostEnv:{HOME:ownerHome}}),
    prepareAntigravityChildEnvironment(cwd,{PATH:'/usr/bin'},false,{platform:'darwin',hostEnv:{HOME:ownerHome}}),
  ]);
  assert.equal(await fs.readlink(linkedKeychains),keychainsDir);

  // Pre-existing non-symlink files are preserved safely without failing.
  await fs.unlink(linkedKeychains);
  await fs.writeFile(linkedKeychains,'keep this file');
  await prepareAntigravityChildEnvironment(cwd,{PATH:'/usr/bin'},false,{platform:'darwin',hostEnv:{HOME:ownerHome}});
  assert.equal(await fs.readFile(linkedKeychains,'utf8'),'keep this file');

  // Symlinked Keychains source directories are rejected rather than chained.
  const badOwnerHome=path.join(root,'bad-owner-home');
  const badCwd=path.join(root,'bad-cwd');
  await fs.mkdir(path.join(badOwnerHome,'Library'),{recursive:true});
  await fs.mkdir(badCwd,{recursive:true});
  await fs.symlink(keychainsDir,path.join(badOwnerHome,'Library','Keychains'),'dir');
  const badEnv=await prepareAntigravityChildEnvironment(
    badCwd,
    {PATH:'/usr/bin'},
    false,
    {platform:'darwin',hostEnv:{HOME:badOwnerHome}},
  );
  await assert.rejects(fs.lstat(path.join(badEnv.HOME,'Library','Keychains')));

  // Symlinked parent Library directories are also rejected.
  const linkedLibHome=path.join(root,'linked-lib-home');
  const linkedLibCwd=path.join(root,'linked-lib-cwd');
  await fs.mkdir(linkedLibHome,{recursive:true});
  await fs.mkdir(linkedLibCwd,{recursive:true});
  await fs.symlink(path.join(ownerHome,'Library'),path.join(linkedLibHome,'Library'),'dir');
  const linkedLibEnv=await prepareAntigravityChildEnvironment(
    linkedLibCwd,
    {PATH:'/usr/bin'},
    false,
    {platform:'darwin',hostEnv:{HOME:linkedLibHome}},
  );
  await assert.rejects(fs.lstat(path.join(linkedLibEnv.HOME,'Library','Keychains')));
});

test('prepareAntigravityChildEnvironment mirrors unified Google session marker without exposing ~/.gemini files and cleans up after logout',async(t)=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-agy-unified-env-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const ownerHome=path.join(root,'owner-home');
  const dotGemini=path.join(ownerHome,'.gemini');
  const cwd=path.join(root,'run-cwd');
  await fs.mkdir(dotGemini,{recursive:true});
  await fs.mkdir(cwd,{recursive:true});
  const ownerFlag=path.join(dotGemini,'antigravity-unified-session');
  await fs.writeFile(ownerFlag,'1\n');
  await fs.writeFile(path.join(dotGemini,'sentinel'),'must-stay-isolated');

  // Windows path (USERPROFILE) copies marker file into isolated HOME/.gemini while keeping unrelated files out.
  const winEnv=await prepareAntigravityChildEnvironment(
    cwd,
    {PATH:'C:\\Windows\\System32'},
    false,
    {platform:'win32',hostEnv:{USERPROFILE:ownerHome}},
  );
  const stagedFlag=path.join(winEnv.USERPROFILE,'.gemini','antigravity-unified-session');
  assert.equal(await fs.readFile(stagedFlag,'utf8'),'1\n');
  await assert.rejects(fs.access(path.join(winEnv.USERPROFILE,'.gemini','sentinel')));

  // Removing owner's marker (e.g. `agy logout`) clears the stale staged marker on reused cwd.
  await fs.rm(ownerFlag);
  await prepareAntigravityChildEnvironment(
    cwd,
    {PATH:'C:\\Windows\\System32'},
    false,
    {platform:'win32',hostEnv:{USERPROFILE:ownerHome}},
  );
  await assert.rejects(fs.access(stagedFlag));

  // Empty 0-byte marker file is still accepted as an active unified session flag.
  await fs.writeFile(ownerFlag,'');
  await prepareAntigravityChildEnvironment(
    cwd,
    {PATH:'C:\\Windows\\System32'},
    false,
    {platform:'win32',hostEnv:{USERPROFILE:ownerHome}},
  );
  assert.equal(await fs.readFile(stagedFlag,'utf8'),'');

  // Headless Linux with unified session refreshes an older crossnode token from a newer agy-login token.
  const cliDir=path.join(dotGemini,'antigravity-cli');
  const policyDir=path.join(dotGemini,'crossnode');
  await fs.mkdir(cliDir,{recursive:true});
  await fs.mkdir(policyDir,{recursive:true});
  const oldPolicyToken=path.join(policyDir,'antigravity-oauth-token');
  const newCliToken=path.join(cliDir,'antigravity-oauth-token');
  await fs.writeFile(oldPolicyToken,'older-token');
  const past=new Date(Date.now()-60_000);
  await fs.utimes(oldPolicyToken,past,past);
  await fs.writeFile(newCliToken,'newer-unified-login-token');
  const linuxEnv=await prepareAntigravityChildEnvironment(
    cwd,
    {PATH:'/usr/bin'},
    false,
    {
      platform:'linux',
      policy:{geminiDir:dotGemini,appDataDir:'crossnode'},
      hostEnv:{HOME:ownerHome,DBUS_SESSION_BUS_ADDRESS:'disabled:'},
    },
  );
  assert.equal(await fs.readFile(path.join(linuxEnv.HOME,'.gemini','antigravity-unified-session'),'utf8'),'');
  assert.equal(await fs.readFile(oldPolicyToken,'utf8'),'newer-unified-login-token');
});
