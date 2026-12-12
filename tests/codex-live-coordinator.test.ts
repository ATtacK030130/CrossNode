import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import {agentProfileSchema} from '../packages/agent-host/src/profile.ts';
import {previewAgentProfile,codexLiveRuntimeHash,claudeLiveRuntimeHash} from '../packages/coordinator/src/agent-runtime.ts';
import {hash} from '../packages/p0-host/src/hash.ts';
async function fixture(t:TestContext,notice?:Record<string,any>){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-hot-pool-'));await fs.mkdir(path.join(dir,'capabilities'));
 const node={id:'remote',remote_platform:'linux',remote_root:'/owned',username:'root',execution_user:'dev',host:'fixture',port:22};
 const nodes={config:()=>node} as any;const pool=new ConversationRuntimes(nodes),internal=pool as any;
 const entries:any[]=[],commands:any[]=[],dispatches:boolean[]=[];let closes=0,invalid=false;
 internal.bundles={identity:async()=> 'bundle'};
 internal.start=async(entry:any)=>{entries.push(entry);const receive=internal.receiver(entry);
  receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.ready',protocol_version:3,control_lease:entry.lease,codex_live_settings:true})+'\n'));
  return{endpoint:'http://127.0.0.1:1',mcpCommand:'/bin/node',mcpScript:'/owned/mcp',close:async()=>{closes++;},remove:async()=>{},
   prepareTurn:async(_files:any,command:any,prepare:()=>void,publish:()=>void)=>{prepare();publish();const value=JSON.parse(command.bytes);commands.push(value);const native=value.input.fork?'fork-child':value.input.resume??'thread-root';
    const frames=[{type:'crossnode.runtime.accepted',id:value.id},
     {type:'crossnode.runtime.event',id:value.id,event:{method:'crossnode/promptAnchor',params:{provider:'codex',native_session_id:native,turn_id:'native-'+value.id,prompt_sha256:hash(value.input.prompt)}}},
     ...(notice?[{type:'crossnode.runtime.event',id:value.id,event:notice}]:[]),
     {type:'crossnode.runtime.event',id:value.id,event:{method:'turn/completed',params:{threadId:native,turn:{id:invalid?'foreign-turn':'native-'+value.id,status:'completed'}}}},
     {type:'crossnode.runtime.done',id:value.id,status:'completed',reusable:true,model_started:true}];
    for(const frame of frames)receive('stdout',Buffer.from(JSON.stringify(frame)+'\n'));
   }};
 };
 const profile=(model='a',effort='high',change={})=>previewAgentProfile({...agentProfileSchema.parse({id:'agent',name:'Codex',provider:'codex',node_id:'remote',executable:'/bin/codex',model,reasoning_effort:effort,...change}),revision:1,archived_at:null,created_at:'',updated_at:''},nodes);
 const send=async(id:string,model='a',effort='high',extra:any={})=>{await fs.writeFile(path.join(dir,'capabilities',id+'.token'),'fixture-authority-'+id);return pool.run({conversationId:'chat',args:{id,node_id:'remote',provider:'codex',grant_id:id},host:{config:{state_dir:dir,workspace:{id:'project'}},shutdownHooks:new Set()},profile:profile(model,effort,extra.profile),directory:'/owned/runtime',prompt:id,images:[],resume:extra.resume??'thread-root',...(extra.fork?{fork:extra.fork,resume:undefined}:{}),signal:new AbortController().signal,confirmedStop:()=>false,onDispatch:(used:boolean)=>dispatches.push(used),collect:()=>{}} as any);};
 t.after(async()=>{await pool.close();assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));await fs.rm(dir,{recursive:true});});
 return{pool,entries,commands,profile,send,dispatches,invalid:()=>invalid=true,get closes(){return closes;}};
}
test('only completed parent HTTPS fallback evidence influences remote retention',async t=>{
 const params={threadId:'thread-root',message:'Falling back from WebSockets to HTTPS transport. test'};
 for(const [i,notice] of [{method:'warning',params},{method:'warning',params:{...params,threadId:'child'}},
    {method:'warning',params,crossnode:{replay:true}},{method:'warning',params,agent_id:'child'},
    {method:'warning',params:{...params,turnId:'foreign'}},{method:'warning',params}].entries()){
   const f=await fixture(t,notice);
   let seen=0;
   f.pool.onCodexFallback=(id,node,binding,revision)=>{
     assert.equal(id,'agent');assert.equal(node,'remote');assert.ok(binding);assert.equal(revision,1);seen++;return true;
   };
   if(i===5)f.invalid();
   await f.send('input');
   assert.equal(seen,i===0?1:0);
   if(!i){
     const pool=f.pool as any,entry=f.entries[0];
     assert.equal(pool.retention(entry,Date.now()),1.5);
     assert.equal(pool.retention(entry,Date.now()+601000),1);
   }
 }
});

test('Codex inference identity removes only model/effort and reuses confirmed thread with fresh turn authority',async t=>{
 const f=await fixture(t);assert.equal(codexLiveRuntimeHash(f.profile('a','high')),codexLiveRuntimeHash(f.profile('b','low')));assert.equal(claudeLiveRuntimeHash(f.profile()),undefined);
 assert.notEqual(codexLiveRuntimeHash(f.profile()),codexLiveRuntimeHash(f.profile('a','high',{web_search:'live'})));
 await f.send('one');await f.send('two','b','low');assert.equal(f.entries.length,1);assert.deepEqual(f.dispatches,[false,true]);assert.notEqual(f.commands[0].input.mcp_config,f.commands[1].input.mcp_config);
 await f.send('three','b','low',{profile:{web_search:'live'}});assert.equal(f.entries.length,2);
});
test('Codex fork result promotes the exact new thread for its subsequent inference changes',async t=>{
 const f=await fixture(t);await f.send('fork','a','high',{fork:{source_native_session_id:'thread-root',before_turn_id:'boundary'}});
 await f.send('follow','b','low',{resume:'fork-child'});assert.equal(f.entries.length,1);assert.equal(f.commands[1].input.resume,'fork-child');assert.equal(f.commands[1].input.fork,undefined);
});
test('a foreign Codex terminal cannot authorize inference reuse',async t=>{
 const f=await fixture(t);f.invalid();await f.send('first');await f.send('next','b','low');assert.equal(f.entries.length,2);assert.deepEqual(f.dispatches,[false,false]);
});
