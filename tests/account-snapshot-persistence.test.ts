import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AgentAccounts,ACCOUNT_CHECK_INTERVAL_MS,localAccountCredentialStamp} from '../packages/coordinator/src/agent-account.ts';
import {ModelCatalogRefreshLoop} from '../packages/coordinator/src/model-catalog-refresh.ts';
import {catalogProfileSchema} from '../packages/agent-host/src/model-catalog.ts';
const value=(now:number)=>({status:'available' as const,email:'fixture@example.invalid',subscription:'pro',auth_method:'claude.ai',observed_at:new Date(now).toISOString(),checked_at:new Date(now).toISOString(),stale:false,source:'claude_auth_status' as const});

test('persisted snapshot has five-hour expiry, aliases share it, and identical checks do not notify',async()=>{
 const db=new DatabaseSync(':memory:');let now=1794000000000,calls=0,events=0;
 try{
  const first=new AgentAccounts(db,()=>events++,()=>now);
  await first.read('a','scope',()=> 'scope',async()=>{calls++;return {...value(now),accessToken:'SECRET'};},true);
  assert.equal(events,1);
  const second=new AgentAccounts(db,()=>events++,()=>now);
  now+=ACCOUNT_CHECK_INTERVAL_MS-1;
  assert.equal(second.snapshot('b','scope').email,'fixture@example.invalid');
  await second.read('b','scope',()=> 'scope',async()=>{calls++;return value(now);});
  assert.equal(calls,1);assert.equal(second.needsRefresh('scope'),false);
  now++;assert.equal(second.needsRefresh('scope'),true);
  await second.read('b','scope',()=> 'scope',async()=>{calls++;return value(now);});
  assert.equal(calls,2);assert.equal(events,1);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_account_snapshots').all()),/SECRET/);
  assert.equal(second.invalidate('scope','ACCOUNT_AUTHENTICATION_UNCONFIRMED',now-1),false,'old failures cannot invalidate a newer check');
  assert.equal(second.snapshot('a','other').email,null);
 }finally{db.close();}
});

test('expiry sweep after restart or manual refresh waits until due and does not connect offline nodes',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=1794000000000,calls=0,connected=true;
 const cache=new AgentAccounts(undefined,undefined,()=>now);
 const reader=async()=>{calls++;return value(now);};
 await cache.read('a','scope',()=> 'scope',reader,true);
 now+=ACCOUNT_CHECK_INTERVAL_MS-60000;
 const profile=catalogProfileSchema.parse({provider:'claude',node_id:'remote',executable:'/fixture/claude'});
 const loop=new ModelCatalogRefreshLoop({profiles:()=>[profile],identity:async()=> 'scope',intervalMs:60000,
  eligible:()=>connected&&cache.needsRefresh('scope'),refresh:()=>cache.read('a','scope',()=> 'scope',reader)});
 t.after(()=>loop.stop());loop.start();t.mock.timers.tick(1500);await new Promise(setImmediate);assert.equal(calls,1);
 now+=60000;t.mock.timers.tick(60000);await new Promise(setImmediate);assert.equal(calls,2);
 connected=false;now+=ACCOUNT_CHECK_INTERVAL_MS;t.mock.timers.tick(60000);await new Promise(setImmediate);assert.equal(calls,2);
 connected=true;loop.notify();t.mock.timers.tick(1);await new Promise(setImmediate);assert.equal(calls,3);
 loop.stop();
});

test('invalidating an in-flight reading prevents it overwriting the new login state',async()=>{
 let release!:(v:ReturnType<typeof value>)=>void;let now=1794000000000;
 const cache=new AgentAccounts(undefined,undefined,()=>now);
 const pending=cache.read('a','scope',()=> 'scope',()=>new Promise(r=>release=r),true);
 await Promise.resolve();now++;cache.invalidate('scope');release(value(now));
 assert.equal((await pending).reason,'ACCOUNT_SCOPE_CHANGED');assert.equal(cache.snapshot('a','scope').email,null);
 await cache.read('a','scope',()=> 'scope',async()=>value(now),true);
 assert.equal(cache.snapshot('a','scope').status,'available');
});

test('local credential file changes invalidate persisted snapshots immediately across restarts',async(t)=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-account-stamp-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const auth=path.join(dir,'auth.json');
 await fs.writeFile(auth,JSON.stringify({auth_mode:'chatgpt',account:'first'}));
 const profile=catalogProfileSchema.parse({id:'codex-local',name:'Codex',provider:'codex',node_id:'local',
  executable:process.execPath,executable_args:[],native_config:{kind:'codex',home:dir}});
 const db=new DatabaseSync(':memory:');let now=1794000000000;
 try{
  const first=new AgentAccounts(db,undefined,()=>now);
  await first.read('codex-local','scope',()=> 'scope',async()=>({
   status:'available' as const,email:'old@example.invalid',subscription:'free',auth_method:'chatgpt',
   workspace_name:null,requires_openai_auth:true,observed_at:new Date(now).toISOString(),
   checked_at:new Date(now).toISOString(),stale:false,source:'codex_account_read' as const,
  }),true,'codex',()=>localAccountCredentialStamp(profile));
  const reopened=new AgentAccounts(db,undefined,()=>now);
  const unchanged=await localAccountCredentialStamp(profile);
  assert.ok(unchanged);
  assert.equal(reopened.syncCredentialStamp('scope',unchanged),false);
  assert.equal(reopened.needsRefresh('scope'),false);
  await fs.writeFile(auth,JSON.stringify({auth_mode:'chatgpt',account:'second-switched-account'}));
  const updated=await localAccountCredentialStamp(profile);
  assert.notEqual(updated,unchanged);
  assert.equal(reopened.syncCredentialStamp('scope',updated),true);
  assert.equal(reopened.needsRefresh('scope'),true);
  assert.equal(reopened.snapshot('codex-local','scope','codex').stale,true);
  // Repeated sync while already invalidated does not emit duplicate invalidations.
  assert.equal(reopened.syncCredentialStamp('scope',updated),false);
 } finally { db.close(); }
});
