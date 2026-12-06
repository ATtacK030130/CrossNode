import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {CodexMcpControl,projectCodexMcpServer} from '../packages/agent-host/src/codex-mcp-control.ts';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';
const row=(name:string,status:unknown='connected')=>({name,runtimeStatus:status,authStatus:'oAuth',pluginId:null,tools:{private:{token:'secret'}},serverInfo:{token:'secret'},httpOrigin:'https://secret.invalid',toolsError:'secret'});

test('Codex status uses thread runtime facts and omits auth/config/tool payloads',()=>{
 for(const [raw,expected] of [['connected','connected'],['starting','pending'],['notStarted','pending'],['authenticationRequired','needs-auth'],['failed','failed'],['cancelled','unknown'],['disabled','disabled'],[null,'unknown'],['future','unknown']] as const){
  const projected=projectCodexMcpServer(row('native',raw),'connected');assert.equal(projected.status,expected);assert.equal(JSON.stringify(projected).includes('secret'),false);
 }
 assert.equal(projectCodexMcpServer({...row('native'),runtimeStatus:null,serverCapabilities:{tools:{}},authStatus:'oAuth'}).status,'unknown');
 const legacy=row('old');delete legacy.runtimeStatus;assert.equal(projectCodexMcpServer(legacy,'failed').status,'failed');
 assert.equal(projectCodexMcpServer({...row('plugin'),pluginId:'some-plugin'}).source,'plugin');
});

test('full discovery paginates once then each server reads its existing thread connection',async()=>{
 const calls:any[]=[];const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:async(method,params:any)=>{
  calls.push({method,params});return params.serverName?{data:[row(params.serverName)],nextCursor:null}:params.cursor?{data:[row('second')],nextCursor:null}:{data:[row('first')],nextCursor:'page2'};
 }});
 const first=await control.read();assert.deepEqual(first.servers.map(s=>s.name),['first','second']);assert.equal(first.reconnect_allowed,false);assert.equal(first.reload_allowed,true);assert.equal(first.reload_scope,'all');
 await control.read();assert.deepEqual(calls.map(c=>c.params.serverName??c.params.cursor??'discover'),['discover','page2','first','second']);assert.ok(calls.every(c=>c.params.threadId==='thread'&&c.params.detail==='toolsAndAuthOnly'));
 control.close();
});

test('startup observations refresh discovered names without confusing global notifications or cached catalogs with connection',async()=>{
 const calls:any[]=[];const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:async(_method,p:any)=>{calls.push(p);return{data:[row(p.serverName??'one')],nextCursor:null};}});
 await control.read();control.observe({method:'mcpServer/startupStatus/updated',params:{threadId:'foreign',name:'unrelated',status:'ready'}});control.observe({method:'mcpServer/startupStatus/updated',params:{threadId:'thread',name:'two',status:'ready'}});await control.read();assert.deepEqual(calls.slice(1).map(c=>c.serverName),['one','two']);control.close();
});

test('malformed or cyclic inventory pages do not publish a partial successful directory',async()=>{
 let count=0;const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:async()=>({data:[row('server'+ ++count)],nextCursor:'same'})});
 const result=await control.read();assert.equal(result.status,'unavailable');assert.deepEqual(result.servers,[]);assert.equal(count,2);control.close();
});

test('reload is one global null-parameter request, only ACKed as accepted and never a reconnect',async()=>{
 const calls:any[]=[];let resolve!:()=>void;const wait=new Promise<void>(yes=>resolve=yes);
 const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:async(method,params)=>{calls.push({method,params});if(method==='config/mcpServer/reload'){await wait;return{};}return{data:[row('native')],nextCursor:null};}});
 await control.read();const first=control.reload(),second=control.reload();assert.equal(control.pending,true);resolve();assert.deepEqual(await first,{status:'accepted',native_session_id:'thread'});assert.deepEqual(await second,await first);
 assert.deepEqual(calls.filter(c=>c.method==='config/mcpServer/reload'),[{method:'config/mcpServer/reload',params:null}]);await control.read();assert.equal(calls.filter(c=>c.method==='mcpServerStatus/list'&&!c.params.serverName).length,2,'explicit reload invalidates discovery');control.close();
});

test('reload cancellation after publication is unknown and never repeats the native mutation',async()=>{
 let calls=0;let resolve!:(value:unknown)=>void;const wait=new Promise(yes=>resolve=yes),abort=new AbortController();
 const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:()=>{calls++;return wait;}});
 const pending=control.reload(abort.signal);abort.abort();assert.equal((await pending).status,'unknown');assert.equal(calls,1);resolve({});await Promise.resolve();control.close();
});

test('active work can be observed but not reloaded; disabled native MCP never launches discovery',async()=>{
 let calls=0,blocked='NATIVE_MCP_RUNTIME_BUSY';const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>blocked,rpc:async()=>{calls++;return{data:[],nextCursor:null};}});
 assert.equal((await control.read()).status,'available');assert.equal((await control.reload()).status,'rejected');assert.equal(calls,1);blocked='NATIVE_MCP_DISABLED';assert.equal((await control.read()).status,'unavailable');assert.equal(calls,1);control.close();
});

test('one cancelled reader does not cancel a shared inventory read and returned arrays are independent',async()=>{
 let resolve!:(value:unknown)=>void;const wait=new Promise(yes=>resolve=yes),abort=new AbortController();let count=0;
 const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:()=>{count++;return wait;}});
 const a=control.read(abort.signal),b=control.read();abort.abort();assert.equal((await a).status,'unavailable');resolve({data:[row('x')],nextCursor:null});const value=await b;assert.equal(value.status,'available');assert.equal(count,1);control.close();
});

async function runtimeFixture(t:TestContext,store='file',accountChanged?:()=>void,managedStore?:string,profileFailure=false){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-mcp-')),script=path.join(dir,'codex.mjs'),log=path.join(dir,'calls.jsonl');
 await fs.writeFile(script,`import fs from'node:fs';import{createInterface}from'node:readline';const send=m=>console.log(JSON.stringify(m));createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(m)+'\\n');if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='config/read')send({id:m.id,result:{config:{cli_auth_credentials_store:${JSON.stringify(store)}}}});if(m.method==='configRequirements/read')send({id:m.id,result:{requirements:${managedStore?JSON.stringify({cliAuthCredentialsStore:managedStore}):'null'}}});if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'},model:'fixture',sandbox:'read-only',approvalPolicy:'on-request'}});if(m.method==='mcpServerStatus/list'&&${accountChanged!==undefined})send({method:'account/updated',params:{authMode:'chatgpt'}});if(m.method==='mcpServerStatus/list')send({id:m.id,result:{data:[${JSON.stringify(row('fixture'))}],nextCursor:null}});if(m.method==='permissionProfile/list')send(${profileFailure?"{id:m.id,error:{code:-32601,message:'fixture old method'}}":"{id:m.id,result:{data:[{id:'workspace',description:'Workspace profile',allowed:true}],nextCursor:null}}"});if(m.method==='config/mcpServer/reload')setTimeout(()=>send({id:m.id,result:{}}),50);if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn'}}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});}});`);
 const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:dir,nativeControls:{provider:'codex',sandbox_mode:'read-only',approval_policy:'on-request'},model:'fixture',accountChanged,signal:AbortSignal.timeout(7000)});
 t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));await fs.rm(dir,{recursive:true});});return{runtime,calls:async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

test('runtime maintenance serializes reload and preserves thread without submitting a prompt',{timeout:10000},async t=>{
 const f=await runtimeFixture(t);const status=await f.runtime.readMcpStatus();assert.equal(status.servers[0].status,'connected');assert.deepEqual(status.permission_profiles,{status:'available',profiles:[{id:'workspace',description:'Workspace profile',allowed:true}]});const pending=f.runtime.reloadMcpServers();
 await assert.rejects(f.runtime.prompt({prompt:'should not submit during maintenance',signal:AbortSignal.timeout(1000),emit(){}}),/active turn or settings change/);
 assert.equal(await f.runtime.configureTurn({model:'other'},AbortSignal.timeout(1000)),false);assert.equal((await pending).status,'accepted');assert.equal(f.runtime.sessionId,'thread');assert.equal((await f.calls()).filter(c=>c.method==='turn/start').length,0);
 assert.equal((await f.runtime.prompt({prompt:'explicit next input',signal:AbortSignal.timeout(3000),emit(){}})).status,'completed');assert.equal(f.runtime.sessionId,'thread');
});

test('reload discards legacy startup evidence until a new same-thread observation arrives',async()=>{
 const legacy={name:'fixture',pluginId:null};
 const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:async(method)=>method==='config/mcpServer/reload'?{}:{data:[legacy],nextCursor:null}});
 control.observe({method:'mcpServer/startupStatus/updated',params:{threadId:'thread',name:'fixture',status:'ready'}});
 assert.equal((await control.read()).servers[0].status,'connected');assert.equal((await control.reload()).status,'accepted');assert.equal((await control.read()).servers[0].status,'unknown');
 control.observe({method:'mcpServer/startupStatus/updated',params:{threadId:'thread',name:'fixture',status:'ready'}});assert.equal((await control.read()).servers[0].status,'connected');control.close();
});

for(const store of ['keyring','auto','ephemeral'])test('profile account reads do not reuse unverifiable '+store+' identity',async t=>{
 const f=await runtimeFixture(t,store);const result=await f.runtime.readAccount();
 assert.equal(result.status,'unavailable');assert.equal(result.reason,store==='ephemeral'?'ACCOUNT_RUNTIME_SCOPED':'ACCOUNT_FRESH_PROCESS_REQUIRED');
 assert.equal((await f.calls()).some(call=>call.method==='account/read'),false);
});

test('idle account changes reach the owner invalidation callback without an active model turn',async t=>{
 let changed=0;const f=await runtimeFixture(t,'file',()=>{changed++;});
 await f.runtime.readMcpStatus();assert.equal(changed,1);assert.equal((await f.calls()).some(call=>call.method==='turn/start'),false);
});

test('managed credential storage takes precedence over a user file preference',async t=>{
 const f=await runtimeFixture(t,'file',undefined,'keyring');assert.equal((await f.runtime.readAccount()).reason,'ACCOUNT_FRESH_PROCESS_REQUIRED');
 assert.equal((await f.calls()).some(call=>call.method==='account/read'),false);
});

test('unavailable permission metadata does not discard confirmed MCP connection state',async t=>{
 const f=await runtimeFixture(t,'file',undefined,undefined,true);const result=await f.runtime.readMcpStatus();
 assert.equal(result.status,'available');assert.equal(result.servers[0].status,'connected');assert.equal(result.permission_profiles?.status,'unavailable');
 assert.equal((await f.calls()).some(call=>call.method==='turn/start'),false);
});

test('MCP pagination does not impose an unrelated 256-server display cap',async()=>{
 let page=0;const control=new CodexMcpControl({session:()=> 'thread',blocked:()=>undefined,rpc:async()=>{
  const start=page++*100;return{data:Array.from({length:100},(_,i)=>row('server-'+(start+i))),nextCursor:page<3?String(page):null};
 }});
 const result=await control.read();assert.equal(result.status,'available');assert.equal(result.servers.length,300);assert.equal(page,3);control.close();
});
