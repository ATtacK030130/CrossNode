import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {CodexAccountReader,projectCodexAccount,readCodexAccount,unavailableCodexAccount} from '../packages/agent-host/src/codex-account.ts';
import {AgentAccounts,agentAccountScope,ACCOUNT_CHECK_INTERVAL_MS} from '../packages/coordinator/src/agent-account.ts';
import {agentProfileSchema} from '../packages/agent-host/src/profile.ts';
import {catalogProfileSchema} from '../packages/agent-host/src/model-catalog.ts';

const wire=(email='one@example.invalid',plan='pro',workspace='Workspace')=>({account:{type:'chatgpt',email,planType:plan,workspaceName:workspace,accessToken:'PRIVATE'},requiresOpenaiAuth:true,workspaceRouting:{token:'PRIVATE'}});
function deferred<T>(){let resolve!:(value:T)=>void;let reject!:(error:Error)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}

test('Codex account projection keeps only public account fields and distinguishes provider authentication',()=>{
 const result=projectCodexAccount(wire());assert.equal(result.source,'codex_account_read');assert.equal(result.status,'available');assert.equal(result.email,'one@example.invalid');assert.equal(result.subscription,'pro');assert.equal(result.workspace_name,'Workspace');assert.equal(result.requires_openai_auth,true);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|accessToken|workspaceRouting/);
 const external=projectCodexAccount({...wire(),requiresOpenaiAuth:false});assert.equal(external.auth_method,'external_provider');assert.equal(external.email,null);assert.equal(external.subscription,null);assert.equal(external.workspace_name,null);
 for(const type of ['apiKey','amazonBedrock','gcp']){const value=projectCodexAccount({account:{type,email:'old@example.invalid',planType:'old'},requiresOpenaiAuth:type==='apiKey'});assert.equal(value.auth_method,type);assert.equal(value.email,null);assert.equal(value.subscription,null);}
 assert.equal(projectCodexAccount({account:null,requiresOpenaiAuth:true}).status,'unauthenticated');assert.equal(projectCodexAccount({account:null,requiresOpenaiAuth:false}).status,'available');
 assert.equal(projectCodexAccount({account:{type:'future'},requiresOpenaiAuth:true}).status,'unavailable');assert.equal(projectCodexAccount({account:null}).status,'unavailable');assert.equal(projectCodexAccount(wire('bad\nmail')).email,null);
});

test('resident account reads share one native RPC and never initialize, refresh tokens or mutate a thread',async()=>{
 const pending=deferred<unknown>();const calls:any[]=[];const reader=new CodexAccountReader({rpc:async(method,params)=>{calls.push({method,params});return pending.promise;}});
 const first=reader.read(),second=reader.read();await Promise.resolve();assert.deepEqual(calls,[{method:'account/read',params:{refreshToken:false}}]);pending.resolve(wire());const [a,b]=await Promise.all([first,second]);assert.equal(a.email,'one@example.invalid');assert.deepEqual(a,b);a.email='local change';assert.equal(b.email,'one@example.invalid');assert.equal(reader.snapshot()?.email,'one@example.invalid');reader.close();
});

test('account updated invalidates details and fences the old result without guessing a new email',async()=>{
 const old=deferred<unknown>(),fresh=deferred<unknown>();let calls=0;const reader=new CodexAccountReader({rpc:async()=>++calls===1?wire():calls===2?old.promise:fresh.promise});
 await reader.read();const pending=reader.read();await Promise.resolve();assert.equal(reader.observe({method:'account/updated',params:{authMode:'chatgpt',planType:'plus'}}),true);assert.equal(reader.snapshot()?.status,'unavailable');assert.equal(reader.snapshot()?.stale,true);
 const latest=reader.read();await Promise.resolve();fresh.resolve(wire('new@example.invalid','plus','New workspace'));assert.equal((await latest).email,'new@example.invalid');old.resolve(wire('old@example.invalid'));assert.equal((await pending).reason,'ACCOUNT_LOGIN_CHANGED');assert.equal(reader.snapshot()?.email,'new@example.invalid');reader.close();
});

test('cancelling one account waiter does not cancel a sibling; close releases remaining waits',async()=>{
 const pending=deferred<unknown>(),abort=new AbortController();const reader=new CodexAccountReader({rpc:()=>pending.promise});const a=reader.read(abort.signal),b=reader.read();abort.abort();assert.equal((await a).reason,'ACCOUNT_READ_CANCELLED');pending.resolve(wire());assert.equal((await b).status,'available');
 const other=new CodexAccountReader({rpc:()=>new Promise(()=>{})});const waiting=other.read();other.close();assert.equal((await waiting).reason,'ACCOUNT_RUNTIME_CLOSED');assert.equal((await other.read()).reason,'ACCOUNT_RUNTIME_CLOSED');reader.close();
});

test('Codex snapshots survive restart, retain five-hour expiry and notify workspace changes',async()=>{
 const db=new DatabaseSync(':memory:');let now=1794528000000,calls=0,changed=0;const cache=new AgentAccounts(db,()=>changed++,()=>now);const reader=async()=>{calls++;return projectCodexAccount(wire());};
 try{assert.equal(cache.snapshot('a','codex','codex').source,'codex_account_read');await cache.read('a','codex',()=> 'codex',reader,true,'codex');const restored=new AgentAccounts(db,()=>changed++,()=>now);assert.equal(restored.snapshot('b','codex','codex').email,'one@example.invalid');await restored.read('b','codex',()=> 'codex',reader,false,'codex');assert.equal(calls,1);now+=ACCOUNT_CHECK_INTERVAL_MS;assert.equal(restored.needsRefresh('codex'),true);await restored.read('b','codex',()=> 'codex',reader,false,'codex');assert.equal(calls,2);assert.equal(changed,1);await restored.read('b','codex',()=> 'codex',async()=>projectCodexAccount(wire('one@example.invalid','pro','Other workspace')),true,'codex');assert.equal(changed,2);assert.equal(restored.snapshot('b','codex','codex').source,'codex_account_read');assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_account_snapshots').all()),/PRIVATE/);assert.equal(restored.snapshot('b','codex','claude').email,null);}finally{db.close();}
});

test('Codex logout clears old identity and failed reads preserve only same-source stale details',async()=>{
 const cache=new AgentAccounts();await cache.read('a','scope',()=> 'scope',async()=>projectCodexAccount(wire()),true,'codex');const failed=await cache.read('a','scope',()=> 'scope',async()=>unavailableCodexAccount('ACCOUNT_READ_FAILED'),true,'codex');assert.equal(failed.stale,true);assert.equal(failed.email,'one@example.invalid');assert.equal(failed.source,'codex_account_read');if(failed.source==='codex_account_read')assert.equal(failed.workspace_name,'Workspace');
 const loggedOut=await cache.read('a','scope',()=> 'scope',async()=>projectCodexAccount({account:null,requiresOpenaiAuth:true}),true,'codex');assert.equal(loggedOut.email,null);assert.equal(loggedOut.subscription,null);assert.equal(loggedOut.stale,false);
});

test('Codex login scopes distinguish homes, selected config routes and provider without model churn',()=>{
 const nodes={config:()=>({host:'host',port:22,remote_platform:'linux',username:'root',execution_user:'dev',remote_codex:'/bin/codex',remote_claude:'/bin/claude',host_key_sha256:'fixture'})} as any;
 const profile=catalogProfileSchema.parse({provider:'codex',node_id:'remote',native_config:{kind:'codex',home:'/home/dev/.codex',profile:'route-a',config_sha256:'sha256:'+'a'.repeat(64)}});
 const scope=agentAccountScope(profile,nodes);assert.equal(scope,agentAccountScope({...profile,model:'another',reasoning_effort:'high'},nodes));assert.notEqual(scope,agentAccountScope({...profile,native_config:{kind:'codex',home:'/home/other/.codex'}},nodes));assert.notEqual(scope,agentAccountScope({...profile,native_config:{...profile.native_config,kind:'codex',profile:'route-b'}},nodes));assert.notEqual(scope,agentAccountScope({...profile,provider:'claude',native_config:undefined},nodes));
});

test('cold fallback sends only initialize and non-refresh account/read and omits raw account output',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-account-'));t.after(async()=>{assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));await fs.rm(dir,{recursive:true});});const cli=path.join(dir,'cli.mjs'),log=path.join(dir,'calls.jsonl');
 await fs.writeFile(cli,`import fs from'node:fs';import{createInterface}from'node:readline';const send=m=>console.log(JSON.stringify(m));createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(m)+'\\n');if(m.method==='initialize')send({id:m.id,result:{}});else if(m.method==='account/read')send({id:m.id,result:${JSON.stringify(wire())}});else if(m.method!=='initialized')throw Error('Unexpected operation');});`);
 const profile=agentProfileSchema.parse({id:'codex-account',name:'Fixture',provider:'codex',node_id:'local',executable:process.execPath,executable_args:[cli]});const account=await readCodexAccount(profile);assert.equal(account.email,'one@example.invalid');assert.doesNotMatch(JSON.stringify(account),/PRIVATE/);const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(v=>JSON.parse(v));assert.deepEqual(calls.map(c=>c.method),['initialize','initialized','account/read']);assert.equal(calls[2].params.refreshToken,false);
});
