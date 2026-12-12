import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {createFixture} from '../scripts/fixture.ts';

async function setup(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-profiles-api-'));
  const fixture=await createFixture(path.join(root,'fixture'));
  const host=await Host.open(fixture.config),backend=new Backend(host,{connectionServiceDirectory:path.join(root,'no-service')});
  backend.teamService.scheduler.ports.availableSlots=()=>0;backend.teamService.scheduler.tick=async()=>{};
  t.after(async()=>{await backend.close();await host.close();assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));await fs.rm(root,{recursive:true});});
  const call=async(method:string,params:Record<string,unknown>)=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  const never=path.join(root,'never.mjs');await fs.writeFile(never,'throw Error("A permissions selection must not start a model");');
  await call('agent_profiles.create',{id:'native-codex',name:'Fixture',provider:'codex',node_id:'local',executable:process.execPath,executable_args:[never],web_search:'disabled'});
  const create=(id:string,settings:Record<string,unknown>)=>call('conversations.create',{id,project_id:host.config.workspace.id,agent_profile_id:'native-codex',expected_profile_revision:1,settings});
  return{root,host,backend,call,create};
}
test('Codex profile selections preserve project authorization, including legacy scopes without a permission mode',async t=>{
  const f=await setup(t);
  for(const authorization of [{permission_mode:'read_only',modes:['read'],ttl_seconds:900},{modes:['read'],command_profiles:[],approval_tools:['changes_apply'],ttl_seconds:900}]){
    let c=await f.create('chat-'+randomUUID(),{authorization});const before=structuredClone(c.settings.authorization);
    for(const selection of [{mode:'profile',id:'looks-read-only-but-not-a-grant'},{mode:'default'}]){
      c=await f.call('conversations.update',{conversation_id:c.id,expected_revision:c.revision,settings:{...c.settings,native_controls:{provider:'codex',codex_permissions:selection}}});
      assert.deepEqual(c.settings.authorization,before);assert.deepEqual(c.settings.native_controls,{provider:'codex',codex_permissions:selection});assert.equal(c.codex_permission_state.status,'pending');
    }
  }
  assert.equal(f.backend.db.prepare('SELECT count(*) n FROM agent_sessions').get()!.n,0);assert.equal(f.host.store.operationCount(),0);
});
test('changing project tool authorization does not silently replace a saved Codex profile with legacy sandbox settings',async t=>{
  const f=await setup(t),controls={provider:'codex',codex_permissions:{mode:'profile',id:'research'}};
  let c=await f.create('chat',{native_controls:controls,authorization:{permission_mode:'read_only'}});
  c=await f.call('conversations.update',{conversation_id:c.id,expected_revision:c.revision,settings:{...c.settings,authorization:{...c.settings.authorization,permission_mode:'ask'}}});
  assert.deepEqual(c.settings.native_controls,controls);assert.equal(c.settings.authorization.permission_mode,'ask');
  await assert.rejects(f.call('conversations.update',{conversation_id:c.id,expected_revision:c.revision,settings:{...c.settings,native_controls:{...controls,sandbox_mode:'danger-full-access'}}}));
  assert.equal((await f.call('conversations.get',{conversation_id:c.id})).settings.authorization.full_access_confirmed,undefined);
});
test('standby rejects changed checkout, later hidden history and non-successful sources',async t=>{
  const f=await setup(t);
  const conversation=await f.create('standby-chat',{});
  const p=f.backend.agentProfiles.get('native-codex');
  const {previewAgentProfile}=await import('../packages/coordinator/src/agent-runtime.ts');
  const profile=previewAgentProfile(p,f.backend.nodes);
  const db=f.backend.db,project=f.host.config.workspace.id;
  const add=(id:string)=>{
    const now=new Date().toISOString();
    db.prepare('INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,agent_profile_json,runtime_directory) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,project,'local','grant1','codex',id,'fixture','{}','succeeded','native-thread',now,now,JSON.stringify(profile),f.root);
    db.prepare('INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,context_reset,created_at,updated_at,checkout_generation) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,conversation.id,id,'fixture','fixture','succeeded','grant1',0,now,now,1);
  };
  add('turn1');
  const read=()=>f.backend.sessions.codexStandbyTarget(conversation.id,project,profile,'turn1');
  assert.equal(read()?.native,'native-thread');
  db.exec("UPDATE conversation_turns SET checkout_generation=2 WHERE id='turn1'");
  assert.equal(read(),undefined);
  db.exec("UPDATE conversation_turns SET checkout_generation=1 WHERE id='turn1'; UPDATE agent_sessions SET status='failed' WHERE id='turn1'");
  assert.equal(read(),undefined);
  db.exec("UPDATE agent_sessions SET status='succeeded' WHERE id='turn1'");
  add('turn2');assert.equal(read(),undefined);
});
test('Codex selection is confirmed only by the same native context, profile execution revision, mode and actual receipt',async t=>{
  const f=await setup(t),controls={provider:'codex',codex_permissions:{mode:'profile',id:'research'}};
  let c=await f.create('receipt-chat',{native_controls:controls,authorization:{permission_mode:'read_only'}});
  const now=new Date().toISOString(),grant=f.host.config.grants[0];
  f.backend.db.prepare('INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('receipt-turn',f.host.config.workspace.id,'local',grant.id,'codex','receipt-key','fixture','{}','succeeded','original-native',now,now,JSON.stringify({profile_id:'native-codex',profile_revision:1}));
  f.backend.db.prepare('INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,context_reset,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('receipt-turn',c.id,'receipt-key','fixture','fixture','succeeded',grant.id,0,now,now);
  const event=(params:Record<string,unknown>)=>f.backend.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
    .run('receipt-turn','native.event',JSON.stringify({native:{method:'crossnode/nativePermissionsApplied',params}}),now);
  const receipt={provider:'codex',native_session_id:'original-native',selection:controls,active_permission_profile:{id:'research',extends:':workspace'},sandbox_mode:'workspace-write',approval_policy:{granular:{rules:true,sandbox_approval:true,mcp_elicitations:true}},mode:'default'};
  event({...receipt,native_session_id:'foreign'});assert.equal((await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.status,'pending');
  event(receipt);c=await f.call('conversations.get',{conversation_id:c.id});assert.equal(c.codex_permission_state.status,'confirmed');assert.equal(c.codex_permission_state.receipt.active_permission_profile.id,'research');
  event({...receipt,active_permission_profile:{id:'different-profile'}});assert.equal((await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.status,'pending');
  event(receipt);
  f.backend.db.prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?').run(JSON.stringify({profile_id:'foreign-profile',profile_revision:1}),'receipt-turn');
  assert.equal((await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.status,'pending');
  f.backend.db.prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?').run(JSON.stringify({profile_id:'native-codex',profile_revision:999}),'receipt-turn');
  assert.equal((await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.status,'pending');
  f.backend.db.prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?').run(JSON.stringify({profile_id:'native-codex',profile_revision:1}),'receipt-turn');
  const state=async()=>(await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.status;
  assert.equal(await state(),'confirmed');
  const unrelated=f.backend.db.prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES('receipt-turn','stream.event','{}',?)");
  for(let i=0;i<100;i++) unrelated.run(now);
  assert.equal(await state(),'confirmed');
  event({...receipt,mode:'plan'});
  const seq=f.backend.db.prepare("SELECT MAX(seq) n FROM session_events WHERE session_id='receipt-turn'").get()!.n;
  unrelated.run(now);
  assert.equal(await state(),'pending');
  f.backend.db.prepare('DELETE FROM session_events WHERE seq=?').run(seq);
  assert.equal(await state(),'confirmed','pruning the cached row must rediscover the preceding evidence');
  f.backend.db.prepare("DELETE FROM session_events WHERE session_id='receipt-turn' AND kind='stream.event'").run();
  assert.equal(await state(),'confirmed');
  const rowsBefore=f.backend.db.prepare('SELECT * FROM session_events').all();
  c=await f.call('conversations.update',{conversation_id:c.id,expected_revision:c.revision,settings:{...c.settings,native_controls:{provider:'codex',codex_permissions:{mode:'default'}}}});
  assert.equal(c.codex_permission_state.status,'pending');assert.equal(c.codex_permission_state.receipt.active_permission_profile.id,'research');assert.deepEqual(f.backend.db.prepare('SELECT * FROM session_events').all(),rowsBefore);
  event({...receipt,selection:c.settings.native_controls,mode:'plan'});assert.equal((await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.status,'pending');
  f.backend.db.prepare('UPDATE agent_sessions SET native_session_id=? WHERE id=?').run('another-native','receipt-turn');
  assert.equal((await f.call('conversations.get',{conversation_id:c.id})).codex_permission_state.receipt,undefined);
});
