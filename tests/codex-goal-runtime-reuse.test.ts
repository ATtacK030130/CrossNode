import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {hash} from '../packages/p0-host/src/hash.ts';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';

const native='owned-native',objective='Finish the fixture goal';
async function fixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-goal-pool-'));await fs.mkdir(path.join(directory,'capabilities'));
  const node={remote_platform:'linux',remote_root:'/owned',username:'root',execution_user:'dev'};
  const pool=new ConversationRuntimes({config:()=>node} as any),internal=pool as any,entries:any[]=[],commands:any[]=[],grants:string[]=[];
  let closes=0,mutate:(frames:any[])=>void=()=>{};
  internal.bundles={identity:async()=>'bundle'};
  internal.start=async(entry:any)=>{
    entries.push(entry);const receive=internal.receiver(entry);
    receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.ready',protocol_version:3,control_lease:entry.lease,codex_live_settings:true,native_interrupt:true})+'\n'));
    return {endpoint:'http://127.0.0.1:1234',mcpCommand:'/bin/node',mcpScript:'/owned/mcp',remove:async()=>{},close:async()=>{closes++;},
      prepareTurn:async(files:any[],command:any,prepared:()=>void,publish:()=>void)=>{
        prepared();publish();const input=JSON.parse(command.bytes);commands.push(input);grants.push(files[0].bytes.toString());
        const event=(value:unknown)=>({type:'crossnode.runtime.event',id:input.id,event:value});
        const goal=input.input.native_goal,goalId=input.input.native_goal_id;
        const state={provider:'codex',native_session_id:native,goal_id:goalId,iterations:1,source:'set',goal:{threadId:native,createdAt:10,updatedAt:11,objective:goal,status:'active',tokensUsed:3,timeUsedSeconds:1}};
        const terminal={provider:'codex',native_session_id:native,goal_id:goalId,iterations:2,status:'cancelled',goal_status:'paused'};
        const anchor=(id:string)=>event({method:'crossnode/promptAnchor',params:{provider:'codex',native_session_id:native,turn_id:id,prompt_sha256:hash(goal?'/goal '+goal:input.input.prompt),...(goal?{goal_id:goalId}:{})}});
        const frames:any[]=[{type:'crossnode.runtime.accepted',id:input.id}];
        if(goal)frames.push(event({method:'crossnode/nativeGoalState',params:state}));
        frames.push(anchor('one'),event({method:'turn/completed',params:{threadId:native,turn:{id:'one',status:'completed'}}}));
        if(goal)frames.push(event({method:'crossnode/nativeGoalState',params:{...state,iterations:2,source:'update'}}),anchor('two'),
          event({method:'turn/completed',params:{threadId:native,turn:{id:'two',status:'interrupted'}}}),
          event({method:'crossnode/nativeGoalState',params:{...state,iterations:2,source:'control',goal:{...state.goal,status:'paused'}}}),
          event({method:'crossnode/nativeGoalResult',params:terminal}));
        frames.push({type:'crossnode.runtime.done',id:input.id,status:goal?'cancelled':'completed',reusable:true,model_started:true,...(goal?{native_goal_result:terminal}:{})});
        mutate(frames);for(const frame of frames)receive('stdout',Buffer.from(JSON.stringify(frame)+'\n'));
      }};
  };
  const host={config:{state_dir:directory,workspace:{id:'project'}},shutdownHooks:new Set()};
  const send=async(id:string,goal=true)=>{
    await fs.writeFile(path.join(directory,'capabilities',id+'.token'),'authority-'+id);
    return pool.run({conversationId:'chat',args:{id,node_id:'remote',provider:'codex',grant_id:id,...(goal?{native_goal:objective,native_goal_id:'goal-one'}:{})},
      host,profile:{provider:'codex',runtime_hash:'stable',executable:'/fixture/codex',runtime:{web_search:'disabled',environment_keys:[]}},
      directory:'/owned/chat',prompt:goal?objective:'Next explicit input',images:[],resume:id==='first'?undefined:native,
      signal:new AbortController().signal,confirmedStop:()=>false,onDispatch:()=>{},collect:()=>{}} as any);
  };
  t.after(async()=>{await pool.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  return{pool,internal,entries,commands,grants,send,mutate:(fn:typeof mutate)=>mutate=fn,closes:()=>closes};
}
test('a confirmed paused Codex goal reuses its process and original native context with a separately scoped next grant',async t=>{
  const f=await fixture(t);await f.send('first');assert.equal(f.entries[0].completedNativeId,native);assert.equal(f.closes(),0);
  await f.send('next',false);assert.equal(f.entries.length,1);assert.equal(f.closes(),0);
  assert.equal(f.commands[0].input.native_goal_id,'goal-one');assert.equal(f.commands[1].input.native_goal,undefined);assert.equal(f.commands[1].input.resume,native);
  assert.deepEqual(f.grants,['authority-first','authority-next']);
});
for(const fault of ['foreign-goal','foreign-context','unobserved-turn','different-done','ordinary-multiple-turns'] as const)
test('Codex native goal reuse rejects '+fault,async t=>{
  const f=await fixture(t);f.mutate(frames=>{
    if(fault==='foreign-goal')frames.find(frame=>frame.event?.method==='crossnode/promptAnchor').event.params.goal_id='other';
    if(fault==='foreign-context')frames.find(frame=>frame.event?.method==='crossnode/nativeGoalState').event.params.native_session_id='other';
    if(fault==='unobserved-turn')frames.splice(frames.findIndex(frame=>frame.event?.method==='turn/completed'&&frame.event.params.turn.id==='two'),1);
    if(fault==='different-done')frames.at(-1).native_goal_result={...frames.at(-1).native_goal_result,iterations:99};
    if(fault==='ordinary-multiple-turns')frames.splice(2,0,{type:'crossnode.runtime.event',id:'first',event:{method:'crossnode/promptAnchor',params:{provider:'codex',native_session_id:native,turn_id:'other',prompt_sha256:hash('Next explicit input')}}});
  });
  await assert.rejects(f.send('first',fault!=='ordinary-multiple-turns'),{code:'NATIVE_SESSION_MISMATCH'});
  assert.equal(f.entries[0].completedNativeId,undefined);assert.equal(f.commands.length,1);
});
