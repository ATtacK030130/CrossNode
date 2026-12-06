/** Production permission helpers against an official isolated App Server.
 * No model request, shell tool, user configuration or credential is used. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';
import {codexPermissionPlan,codexPermissionThreadParams,codexPermissionTurnParams,confirmCodexPermissions,readCodexPermissionDefault} from '../../packages/agent-host/src/codex-native-permissions.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const output=path.resolve('.scratch/codex-permission-helper-20261113');await fs.mkdir(output,{recursive:true});
const directory=await fs.mkdtemp(path.join(output,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
const config='cli_auth_credentials_store="file"\napproval_policy="on-request"\ndefault_permissions="fixture-policy"\n[permissions.fixture-policy]\nextends=":workspace"\ndescription="Fixture policy name is not a scope"\n';
await fs.writeFile(path.join(home,'config.toml'),config);
let modelCalls=0;
const server=createServer((_req,res)=>{modelCalls++;res.writeHead(500);res.end('No model should be called');});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=(server.address() as {port:number}).port,env={...agentEnvironment([]),CODEX_HOME:home};
const version=(await promisify(execFile)(executable,['--version'],{env,windowsHide:true})).stdout.trim();
const child=spawn(executable,['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false}`,'-c','model="fixture"','app-server','--listen','stdio://'],
  {cwd:directory,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));
const events:any[]=[],methods:string[]=[],pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}>();
let sequence=0,buffer='';
child.stderr.on('data',()=>{});
child.stdout.on('data',bytes=>{buffer+=bytes;for(;;){const end=buffer.indexOf('\n');if(end<0)break;const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);events.push(message);const waiter=pending.get(message.id);if(waiter){clearTimeout(waiter.timer);pending.delete(message.id);message.error?waiter.reject(Object.assign(Error(message.error.message),{rpcCode:message.error.code})):waiter.resolve(message.result);}else if(message.id!==undefined&&message.method)child.stdin.write(JSON.stringify({id:message.id,error:{code:-32601,message:'Fixture request unsupported'}})+'\n');}});
const rpc=(method:string,params:Record<string,unknown>)=>new Promise<any>((resolve,reject)=>{methods.push(method);const id=++sequence;
  const timer=setTimeout(()=>{pending.delete(id);reject(Error('Fixture timeout: '+method));},12000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
const wait=async(predicate:()=>boolean)=>{const end=Date.now()+6000;while(!predicate()){if(Date.now()>end)throw Error('Fixture notification timeout');await new Promise(resolve=>setTimeout(resolve,10));}};
try{
  await rpc('initialize',{clientInfo:{name:'crossnode_permissions_helper_fixture',version:'1'},capabilities:{experimentalApi:true}});
  child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
  const start=performance.now(),baseline=await readCodexPermissionDefault(rpc,{cwd:directory,model:'fixture'}),defaultReadMs=performance.now()-start;
  assert.equal(baseline.activePermissionProfile?.id,'fixture-policy');assert.equal(baseline.approvalPolicy,'on-request');
  const selected=codexPermissionPlan({provider:'codex',codex_permissions:{mode:'profile',id:':read-only'}},'plan',baseline);
  const created=await rpc('thread/start',{cwd:directory,model:'fixture',...codexPermissionThreadParams(selected)});
  const nativeId=created.thread.id;assert.equal(confirmCodexPermissions(selected,created).activePermissionProfile?.id,':read-only');
  const reset=codexPermissionPlan({provider:'codex',codex_permissions:{mode:'default'}},'default',baseline);
  const after=events.length;
  await rpc('thread/settings/update',{threadId:nativeId,...codexPermissionTurnParams(reset)});
  await wait(()=>events.slice(after).some(event=>event.method==='thread/settings/updated'&&event.params.threadId===nativeId));
  const state=events.slice(after).findLast(event=>event.method==='thread/settings/updated'&&event.params.threadId===nativeId).params.threadSettings;
  assert.equal(confirmCodexPermissions(reset,state).activePermissionProfile?.id,'fixture-policy');
  await assert.rejects(rpc('thread/settings/update',{threadId:nativeId,...codexPermissionTurnParams(codexPermissionPlan({provider:'codex',codex_permissions:{mode:'profile',id:'missing-profile'}},'default',baseline))}),{rpcCode:-32600});
  const afterRejection=events.length;
  await rpc('thread/settings/update',{threadId:nativeId,approvalPolicy:'never'});
  await wait(()=>events.slice(afterRejection).some(event=>event.method==='thread/settings/updated'&&event.params.threadId===nativeId));
  const unchanged=events.slice(afterRejection).findLast(event=>event.method==='thread/settings/updated'&&event.params.threadId===nativeId).params.threadSettings;
  assert.equal(confirmCodexPermissions({...reset,approvalPolicy:'never'},unchanged).activePermissionProfile?.id,'fixture-policy');
  await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\napproval_policy="on-request"\nsandbox_mode="workspace-write"\n[sandbox_workspace_write]\nnetwork_access=true\nexclude_tmpdir_env_var=true\nexclude_slash_tmp=true\nwritable_roots=['+JSON.stringify(directory)+']\n[projects.'+JSON.stringify(directory)+']\ntrust_level="trusted"\n');
  const legacyBaseline=await readCodexPermissionDefault(rpc,{cwd:directory,model:'fixture'});
  assert.equal(legacyBaseline.activePermissionProfile,null);
  assert.ok(['readOnly','workspaceWrite'].includes(legacyBaseline.sandboxPolicy.type));
  const legacyDefault=codexPermissionPlan({provider:'codex',codex_permissions:{mode:'default'}},'default',legacyBaseline);
  const beforeLegacy=events.length;
  await rpc('thread/settings/update',{threadId:nativeId,...codexPermissionTurnParams(legacyDefault)});
  await wait(()=>events.slice(beforeLegacy).some(event=>event.method==='thread/settings/updated'&&event.params.threadId===nativeId));
  const legacyState=events.slice(beforeLegacy).findLast(event=>event.method==='thread/settings/updated'&&event.params.threadId===nativeId).params.threadSettings;
  assert.deepEqual(confirmCodexPermissions(legacyDefault,legacyState),legacyBaseline);
  await rpc('thread/unsubscribe',{threadId:nativeId});
  assert.equal(modelCalls,0);assert.equal(methods.includes('turn/start'),false);
  const report={version,directory,external_model_calls:0,loopback_model_calls:modelCalls,user_credentials_used:false,
    baseline:{active_profile:baseline.activePermissionProfile,approval:baseline.approvalPolicy},selected_profile:':read-only',restored_profile:state.activePermissionProfile,
    legacy_default:legacyBaseline,same_thread:true,unknown_profile_rejected:true,default_probe_ms:defaultReadMs,default_probe_unsubscribed:methods.filter(value=>value==='thread/unsubscribe').length===3,methods};
  await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{
  child.stdin.end();const timer=setTimeout(()=>child.kill(),500);try{await exited;}finally{clearTimeout(timer);child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();}
  for(const waiter of pending.values()){clearTimeout(waiter.timer);waiter.reject(Error('Fixture closed'));}pending.clear();
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
}
