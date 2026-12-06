import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {createFixture} from '../scripts/fixture.ts';
import type {NativeMcpOAuthResult} from '../packages/contracts/src/native-mcp-oauth.ts';
import {McpOAuthCallbacks} from '../packages/coordinator/src/mcp-oauth-callback.ts';

const nativeId='11111111-1111-4111-8111-111111111111';
const url='https://provider.example/authorize?state=exact%2Fstate&redirect_uri='+encodeURIComponent('http://127.0.0.1:49152/callback/owned');
const pending:NativeMcpOAuthResult={status:'pending',native_session_id:nativeId,server_name:'fixture',authorization_url:url,login_id:'native-login'};
async function fixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-mcp-oauth-'));
  const f=await createFixture(path.join(directory,'fixture'));
  let host=await Host.open(f.config),backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'no-service')});
  let logins=0,reads=0,answer=pending,before:(()=>void)|undefined;
  const bind=()=>{
    backend.teamService.scheduler.ports.availableSlots=()=>0;
    backend.teamService.scheduler.tick=async()=>{};
    backend.conversations.ports.launch=()=>{throw Error('OAuth must not start a model or grant.');};
    const pool=backend.sessions.conversationRuntimes;
    pool.readNativeMcp=async()=>({status:'available',native_session_id:nativeId,observed_at:new Date().toISOString(),reconnect_allowed:false,oauth_login_allowed:true,servers:[{name:'fixture',status:'needs-auth',source:'user'}]});
    pool.startNativeMcpOAuth=async(...args)=>{before?.();args[5]();logins++;return answer;};
    pool.readNativeMcpOAuth=async()=>{reads++;return answer;};
  };
  bind();
  const call=async(method:string,params:Record<string,unknown>)=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  await call('agent_profiles.create',{id:'oauth-profile',name:'OAuth fixture',node_id:'local',provider:'codex',executable:process.execPath,web_search:'disabled'});
  const conversation=await call('conversations.create',{id:'oauth-chat',project_id:host.config.workspace.id,agent_profile_id:'oauth-profile',expected_profile_revision:1});
  const grant=host.config.grants[0],now=new Date().toISOString();
  backend.db.prepare('INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(grant.session_id,host.config.workspace.id,'local',grant.id,'codex','oauth-turn','synthetic','{}','succeeded',nativeId,now,now);
  backend.db.prepare('INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(grant.session_id,conversation.id,'oauth-turn','synthetic','Fixture retained conversation','succeeded',grant.id,now,now);
  const params=(id=randomUUID())=>({conversation_id:conversation.id,id,expected_revision:conversation.revision,expected_session_id:grant.session_id,expected_native_session_id:nativeId,server_name:'fixture'});
  t.after(async()=>{await backend.close();await host.close();const actual=await fs.realpath(directory);assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));assert.ok(path.basename(actual).startsWith('crossnode-mcp-oauth-'));await fs.rm(actual,{recursive:true});});
  return{call,params,conversation,grant,get host(){return host;},get backend(){return backend;},setAnswer:(v:NativeMcpOAuthResult)=>{answer=v;},before:(v:()=>void)=>{before=v;},counts:()=>({logins,reads}),
    async reopen(){await backend.close();await host.close();host=await Host.open(f.config);backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'no-service')});bind();}};
}

test('OAuth login is one explicit saved intent and does not mutate original history or grants',async t=>{
  const f=await fixture(t),p=f.params();const grants=JSON.stringify(f.host.config.grants),turns=f.backend.db.prepare('SELECT count(*) n FROM conversation_turns').get()!.n;
  const started=await f.call('conversations.mcp.oauth.login',p);
  assert.equal(started.status,'pending');assert.equal(started.browser_ready,true);assert.equal(started.authorization_url,url);
  assert.deepEqual(await f.call('conversations.mcp.oauth.login',p),started);assert.equal(f.counts().logins,1);
  await assert.rejects(f.call('conversations.mcp.oauth.login',{...p,server_name:'different'}));
  await assert.rejects(f.call('conversations.mcp.oauth.login',f.params()));
  const status=await f.call('conversations.mcp.status',{conversation_id:f.conversation.id});
  assert.deepEqual(status.pending_oauth_ids,[p.id]);assert.equal(status.oauth_login_allowed,true,'pending authorization does not block all services or ordinary conversations');
  assert.equal(JSON.stringify(f.host.config.grants),grants);assert.equal(f.backend.db.prepare('SELECT count(*) n FROM conversation_turns').get()!.n,turns);assert.equal(f.host.store.operationCount(),0);
});

test('unknown OAuth delivery survives Host reopen and lookup never starts a second login',async t=>{
  const f=await fixture(t),p=f.params();f.setAnswer({status:'unknown',native_session_id:nativeId,server_name:'fixture',reason:'NATIVE_MCP_OAUTH_UNCONFIRMED'});
  assert.equal((await f.call('conversations.mcp.oauth.login',p)).status,'unknown');await f.reopen();
  f.setAnswer(pending);
  const recovered=await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:p.id});
  assert.equal(recovered.status,'pending');assert.equal(recovered.authorization_url,url);assert.equal(recovered.browser_ready,true);assert.equal(f.counts().logins,1);assert.equal(f.counts().reads,1);
  await assert.rejects(f.call('conversations.mcp.oauth.get',{conversation_id:'other-chat',id:p.id}));
});

test('native OAuth completion is scoped, persists and wins over a late pending initial response',async t=>{
  const f=await fixture(t),p=f.params();const pool=f.backend.sessions.conversationRuntimes;
  pool.startNativeMcpOAuth=async(...args)=>{
    args[5]();
    pool.onMcpOAuthUpdate?.({conversationId:'foreign',sessionId:f.grant.session_id,id:p.id},{...pending,status:'succeeded',authorization_url:undefined});
    assert.equal(f.backend.db.prepare('SELECT status FROM conversation_mcp_oauth_requests WHERE id=?').get(p.id)!.status,'pending');
    pool.onMcpOAuthUpdate?.({conversationId:f.conversation.id,sessionId:f.grant.session_id,id:p.id},{status:'succeeded',native_session_id:nativeId,server_name:'fixture',login_id:'native-login'});
    return pending;
  };
  const result=await f.call('conversations.mcp.oauth.login',p);assert.equal(result.status,'succeeded');assert.equal(result.authorization_url,undefined);
  await f.reopen();
  const restored=await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:p.id});assert.equal(restored.status,'succeeded');assert.equal(f.counts().reads,0);
});

test('a persisted unknown OAuth attempt permits an explicit new intent without replaying the old one',async t=>{
  const f=await fixture(t),original=f.params();
  f.setAnswer({status:'unknown',native_session_id:nativeId,server_name:'fixture',reason:'NATIVE_MCP_OAUTH_RUNTIME_CLOSED'});
  assert.equal((await f.call('conversations.mcp.oauth.login',original)).restart_allowed,true);
  await f.reopen();
  const old=await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:original.id});
  assert.equal(old.status,'unknown');assert.equal(old.restart_allowed,true);assert.equal(f.counts().logins,1);
  f.setAnswer(pending);
  const fresh=await f.call('conversations.mcp.oauth.login',f.params());assert.equal(fresh.status,'pending');assert.equal(f.counts().logins,2);
  assert.equal(f.backend.db.prepare('SELECT status FROM conversation_mcp_oauth_requests WHERE id=?').get(original.id)!.status,'unknown');
});

test('OAuth preserves exact session/revision admission and an old context never receives a new login',async t=>{
  const f=await fixture(t);
  for(const change of [{expected_revision:999},{expected_native_session_id:'foreign'},{expected_session_id:'foreign'}])await assert.rejects(f.call('conversations.mcp.oauth.login',{...f.params(),...change}));
  assert.equal(f.counts().logins,0);
  f.before(()=>f.backend.db.prepare('UPDATE conversations SET archived_at=?,revision=revision+1 WHERE id=?').run(new Date().toISOString(),f.conversation.id));
  const result=await f.call('conversations.mcp.oauth.login',f.params());assert.equal(result.status,'unknown');assert.equal(f.counts().logins,0);assert.equal(result.browser_ready,false);
});

test('remote callback readiness retries forwarding without modifying OAuth URL or starting another native login',async t=>{
  const f=await fixture(t),p=f.params();
  await f.call('conversations.mcp.oauth.login',p);
  // Keep the existing session and context; only substitute the node transport for this fixture.
  const mcp=(f.backend as any).nativeMcp(),context=mcp.context.bind(mcp);mcp.context=(id:string)=>{const value=context(id);return{...value,session:{...value.session,node_id:'remote'}};};
  let forwards=0,closed=0;
  f.backend.nodes.forwardToRemote=async(_id,port,options)=>{forwards++;assert.equal(port,49152);assert.equal(options?.local_port,49152);assert.equal(options?.host,'127.0.0.1');if(forwards===1)throw Error('Port occupied');return{localPort:port,close:async()=>{closed++;}};};
  const failed=await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:p.id});assert.equal(failed.status,'pending');assert.equal(failed.browser_ready,false);assert.equal(failed.authorization_url,url);
  const ready=await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:p.id});assert.equal(ready.browser_ready,true);assert.equal(ready.authorization_url,url);assert.equal(f.counts().logins,1);assert.equal(forwards,2);
  f.setAnswer({status:'succeeded',native_session_id:nativeId,server_name:'fixture'});
  assert.equal((await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:p.id})).authorization_url,undefined);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,1);
});

test('callback forwarding preserves IPv6 loopback and terminal draining can be forced closed on Host exit',async()=>{
  const seen:any[]=[],release:Array<()=>void>=[];
  const callbacks=new McpOAuthCallbacks({forwardToRemote:async(node:string,port:number,options?:{host?:string;local_port?:number})=>{seen.push({node,port,options});return{localPort:port,close:async(value?:{drain?:boolean})=>{seen.push(value);if(value?.drain)await new Promise<void>(resolve=>release.push(resolve));else release.splice(0).forEach(resolve=>resolve());}};}} as any);
  const address='https://provider.example/?redirect_uri='+encodeURIComponent('http://[::1]:43210/callback');
  assert.equal((await callbacks.ready('one','remote','project',address)).browser_ready,true);assert.equal(seen[0].options.host,'::1');assert.equal(seen[0].options.local_port,43210);
  const draining=callbacks.close('one',true);await new Promise(resolve=>setImmediate(resolve));
  await callbacks.closeAll();await draining;assert.ok(seen.some(v=>v?.drain===true));assert.ok(seen.some(v=>v?.drain===false));
});

test('Host restart recovers an OAuth completion only from the original durable worker lease',async t=>{
 const f=await fixture(t),p=f.params();await f.call('conversations.mcp.oauth.login',p);
 const lease='a'.repeat(48);const {createHash}=await import('node:crypto');
 const record={session_id:'next-turn',conversation_id:f.conversation.id,project_id:f.host.config.workspace.id,node_id:'remote',node_runtime_hash:'sha256:'+'f'.repeat(64),runtime_directory:'/owned/fixture',lease_sha256:createHash('sha256').update(lease).digest('hex'),runner:'/owned/worker.mjs',mcpScript:'/owned/mcp.mjs',created_at:new Date().toISOString()};
 f.backend.db.prepare("INSERT INTO session_durable_turns(session_id,node_id,record_json,binding_json,cursor_seq,cursor_offset,state,updated_at) VALUES(?,?,?,'{}',0,0,'settled',?)").run(f.grant.session_id,'remote',JSON.stringify({...record,session_id:f.grant.session_id}),new Date().toISOString());
 await f.reopen();const controls=(f.backend as any).nativeMcp();
 const frame={type:'crossnode.runtime.mcp_oauth',id:p.id,session_id:f.grant.session_id,lease,result:{status:'succeeded',native_session_id:nativeId,server_name:'fixture',login_id:'native-login'}};
 for(const wrong of [{lease:'b'.repeat(48)},{session_id:'foreign'},{id:'foreign'},{result:{...frame.result,native_session_id:'foreign'}},{result:{...frame.result,server_name:'foreign'}}])controls.reconcileOAuthFrame(record,{...frame,...wrong});
 assert.equal(f.backend.db.prepare('SELECT status FROM conversation_mcp_oauth_requests WHERE id=?').get(p.id)!.status,'pending');
 controls.reconcileOAuthFrame(record,frame);
 const restored=await f.call('conversations.mcp.oauth.get',{conversation_id:f.conversation.id,id:p.id});assert.equal(restored.status,'succeeded');assert.equal(restored.authorization_url,undefined);assert.equal(f.counts().logins,1);assert.equal(f.counts().reads,0);
});
