import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import {hash} from '../packages/p0-host/src/hash.ts';

async function until(predicate:()=>boolean) {
  const end=Date.now()+3000;
  while(!predicate()){if(Date.now()>end)throw Error('Coordinator fixture timed out');await delay(5);}
}
async function fixture(t:TestContext, supported=true, provider:'claude'|'codex'|'antigravity'='claude') {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-owned-interrupt-'));
  await fs.mkdir(path.join(directory,'capabilities'));
  const pool=new ConversationRuntimes({config:()=>({remote_platform:provider==='antigravity'?'windows':'linux',username:'root',execution_user:'dev',remote_root:provider==='antigravity'?'C:/owned':'/owned'})} as any);
  const internal=pool as any, entries:any[]=[], commands:any[]=[], stops:any[]=[], outputs:any[]=[], dispatches:boolean[]=[];
  internal.bundles={identity:async()=> 'fixture-bundle'};
  let closes=0, losePublishAck=false;
  const emit=(entry:any,frame:unknown)=>internal.receiver(entry)('stdout',Buffer.from(JSON.stringify(frame)+'\n'));
  internal.start=async(entry:any)=>{
    entries.push(entry);
    emit(entry,{type:'crossnode.runtime.ready',protocol_version:3,control_lease:entry.lease,native_interrupt:supported});
    return {endpoint:'http://127.0.0.1:1234',mcpCommand:'/bin/node',mcpScript:'/owned/mcp',remove:async()=>{},close:async()=>{closes++;},
      write:async(_name:string,bytes:string,_atomic:boolean,publish:()=>void)=>{
        publish();stops.push(JSON.parse(bytes));if(losePublishAck)throw Error('Simulated lost acknowledgement after publication');
      },
      prepareTurn:async(_files:any,command:any,prepare:()=>void,publish:()=>void)=>{
        prepare();publish();const parsed=JSON.parse(command.bytes);commands.push(parsed);
        emit(entry,{type:'crossnode.runtime.accepted',id:parsed.id});
        if(provider==='antigravity'){
          emit(entry,{type:'crossnode.runtime.event',id:parsed.id,event:{method:'crossnode/antigravity',params:{event:'session_started',sessionId:'confirmed-native'}}});
          emit(entry,{type:'crossnode.runtime.event',id:parsed.id,event:{method:'crossnode/antigravity',params:{event:'turn_started',sessionId:'confirmed-native',nativeInputId:'native-input-'+parsed.id}}});
        }else{
          emit(entry,{type:'crossnode.runtime.event',id:parsed.id,event:{type:'system',subtype:'init',session_id:'confirmed-native'}});
        }
        emit(entry,{type:'crossnode.runtime.event',id:parsed.id,event:{method:'crossnode/promptAnchor',params:{provider,native_session_id:'confirmed-native',...(provider==='codex'?{turn_id:'native-input-'+parsed.id}:{message_id:'native-input-'+parsed.id}),prompt_sha256:hash(parsed.input.prompt)}}});
      }};
  };
  const host={config:{state_dir:directory,workspace:{id:'project'}},shutdownHooks:new Set()};
  async function start(id:string){
    await fs.writeFile(path.join(directory,'capabilities',id+'.token'),'authority-'+id);
    const done=pool.run({conversationId:'chat',args:{id,node_id:'remote',provider,grant_id:id},host,
      profile:{provider,runtime_hash:'profile',runtime:{},executable:'/fixture/claude'},directory:provider==='antigravity'?'C:/owned/runtime':'/owned/runtime',
      prompt:id,images:[],resume:'confirmed-native',signal:new AbortController().signal,confirmedStop:()=>false,
      collect:(_stream:string,bytes:Buffer)=>outputs.push(JSON.parse(bytes.toString())),onDispatch:(value:boolean)=>dispatches.push(value)} as any);
    void done.catch(()=>{});await until(()=>commands.some(command=>command.id===id));
    return {done,entry:entries.at(-1)};
  }
  function complete(entry:any,id:string,request?:any,proofPatch?:Record<string,unknown>|null){
    if(provider==='antigravity'){
      emit(entry,{type:'crossnode.runtime.event',id,event:{method:'crossnode/antigravity',params:{event:'turn_finished',sessionId:'confirmed-native',status:request?'cancelled':'completed',stopReason:request?'cancelled':'end_turn'}}});
    }else{
      emit(entry,{type:'crossnode.runtime.event',id,event:{type:'result',session_id:'confirmed-native',subtype:request?'error_during_execution':'success',is_error:!!request}});
    }
    const proof=request?{request_id:request.id,native_session_id:'confirmed-native',...(provider==='codex'?{native_turn_id:'native-input-'+id,interrupted:true}:{native_input_id:'native-input-'+id,cancelled_message_ids:[]}),...proofPatch}:undefined;
    emit(entry,{type:'crossnode.runtime.done',id,status:request?'cancelled':'completed',reusable:true,model_started:true,
      ...(request&&proofPatch!==null?{[provider==='codex'?'codex_interrupt_receipt':'interrupt_receipt']:proof}:{})});
  }
  t.after(async()=>{
    await pool.close();const resolved=await fs.realpath(directory);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-owned-interrupt-'));
    await fs.rm(resolved,{recursive:true});
  });
  return {pool,internal,start,complete,emit,entries,commands,stops,outputs,dispatches,
    get closes(){return closes;}, loseAck(){losePublishAck=true;}};
}

test('native stop requires terminal proof, coalesces duplicate requests and retains exact context',async t=>{
  const f=await fixture(t), first=await f.start('first');
  assert.equal(f.pool.canInterruptSession('first'),true);
  const stop=f.pool.interruptSession('first'),again=f.pool.interruptSession('first');await until(()=>f.stops.length===1);
  const request=f.stops[0];let settled=false;void stop.then(()=>{settled=true;});
  f.emit(first.entry,{type:'crossnode.runtime.interrupt_receipt',lease:first.entry.lease,session_id:'first',id:request.id,result:{status:'stopped',reusable:true,native_session_id:'confirmed-native'}});
  await delay(10);assert.equal(settled,false,'ACK alone cannot retire a turn');assert.equal(first.entry.active.id,'first');
  f.complete(first.entry,'first',request);await first.done;
  assert.deepEqual(await Promise.all([stop,again]),[true,true]);assert.equal(f.closes,0);
  const next=await f.start('next');f.complete(next.entry,'next');await next.done;
  assert.equal(f.entries.length,1);assert.deepEqual(f.dispatches,[false,true]);
  assert.equal(f.commands[1].input.resume,'confirmed-native');
  assert.equal(f.outputs.find(frame=>frame.native_interrupt_confirmed)?.runtime_retained,true);
});

for(const scenario of ['missing proof','wrong request','wrong native id','wrong input id','invalid cancelled ids'] as const){
  test('cancelled reusable worker is retired when proof is '+scenario,async t=>{
    const f=await fixture(t),first=await f.start('first');const stop=f.pool.interruptSession('first');await until(()=>f.stops.length===1);
    const proof=scenario==='missing proof'?null:scenario==='wrong request'?{request_id:'old-request'}:
      scenario==='wrong native id'?{native_session_id:'another-context'}:scenario==='wrong input id'?{native_input_id:'other-input'}:{cancelled_message_ids:[17]};
    f.complete(first.entry,'first',f.stops[0],proof);await first.done;await stop;
    assert.equal(first.entry.alive,false);assert.equal(f.closes,1);
    assert.equal(f.outputs.some(frame=>frame.runtime_retained===true),false);
    const next=await f.start('next');f.complete(next.entry,'next');await next.done;
    assert.equal(f.entries.length,2);
  });
}

test('foreign request, lease and turn receipts cannot select or finish the current stop',async t=>{
  const f=await fixture(t),first=await f.start('first');const stopping=f.pool.interruptSession('first');await until(()=>f.stops.length===1);
  let settled=false;void stopping.then(()=>{settled=true;});const request=f.stops[0];
  const receipt={type:'crossnode.runtime.interrupt_receipt',lease:first.entry.lease,session_id:'first',id:request.id,result:{status:'rejected',reusable:false}};
  for(const mutation of [{lease:'0'.repeat(48)},{session_id:'old-turn'},{id:'old-request'}])f.emit(first.entry,{...receipt,...mutation});
  await delay(10);assert.equal(settled,false);
  f.complete(first.entry,'first',request);await first.done;assert.equal(await stopping,true);
});

test('a lost stop-publication acknowledgement observes the original terminal without retransmission',async t=>{
  const f=await fixture(t),first=await f.start('first');f.loseAck();
  const stopping=f.pool.interruptSession('first');await until(()=>f.stops.length===1);await delay(10);
  f.complete(first.entry,'first',f.stops[0]);await first.done;
  assert.equal(await stopping,true);assert.equal(f.stops.length,1);assert.equal(f.closes,0);
});

test('old workers and mismatched target sessions cannot publish a native interruption',async t=>{
  const f=await fixture(t,false),first=await f.start('first');
  assert.equal(f.pool.canInterruptSession('first'),false);
  assert.equal(await f.pool.interruptSession('first'),false);assert.equal(await f.pool.interruptSession('other'),false);
  assert.equal(f.stops.length,0);f.complete(first.entry,'first');await first.done;
});

test('a stale terminal command cannot retain or complete a newer native turn',async t=>{
  const f=await fixture(t),first=await f.start('first');const stopping=f.pool.interruptSession('first');await until(()=>f.stops.length===1);
  f.complete(first.entry,'older-turn',f.stops[0]);await assert.rejects(first.done);
  assert.equal(await stopping,false);assert.equal(first.entry.alive,false);
});

for(const scenario of ['matched','wrong input','wrong context','missing'] as const)
test('dialog retirement is classified as owner cancellation only for an exact current receipt: '+scenario,async t=>{
  const f=await fixture(t),first=await f.start('first');
  if(scenario!=='missing')f.emit(first.entry,{type:'crossnode.runtime.event',id:'first',event:{method:'crossnode/nativeDialogSettled',params:{
    request_id:'dialog-first',decision:'edit_prompt',native_input_id:scenario==='wrong input'?'foreign-input':'native-input-first',
    native_session_id:scenario==='wrong context'?'foreign-context':'confirmed-native',retracted_message_uuids:[]}}});
  f.emit(first.entry,{type:'crossnode.runtime.done',id:'first',status:'cancelled',reusable:false,model_started:true});await first.done;
  const exit=f.outputs.find(frame=>frame.type==='crossnode.exit');
  assert.equal(exit.native_dialog_confirmed===true,scenario==='matched');
  assert.equal(exit.cancelled===true,scenario==='matched');
  assert.equal(exit.runtime_retained,undefined);assert.equal(f.closes,1);
  const next=await f.start('next');f.complete(next.entry,'next');await next.done;
  assert.equal(f.commands[1].input.resume,'confirmed-native');assert.equal(f.entries.length,2);
});


test('Codex retains native process only after the matching turn interruption and reuses its context',async t=>{
 const f=await fixture(t,true,'codex'),first=await f.start('codex-first');
 assert.equal(f.pool.canInterruptSession('codex-first'),true);
 const stopping=f.pool.interruptSession('codex-first');await until(()=>f.stops.length===1);
 f.complete(first.entry,'codex-first',f.stops[0]);await first.done;
 assert.equal(await stopping,true);assert.equal(f.closes,0);
 const next=await f.start('codex-next');f.complete(next.entry,'codex-next');await next.done;
 assert.equal(f.entries.length,1);assert.equal(f.commands[1].input.resume,'confirmed-native');
});
for(const patch of [{native_turn_id:'foreign'},{native_session_id:'foreign'},{interrupted:false}])
test('Codex mismatched interruption proof cannot retain its process '+JSON.stringify(patch),async t=>{
 const f=await fixture(t,true,'codex'),first=await f.start('codex-first');
 const stopping=f.pool.interruptSession('codex-first');await until(()=>f.stops.length===1);
 f.complete(first.entry,'codex-first',f.stops[0],patch);await first.done;await stopping;
 assert.equal(f.closes,1);assert.equal(f.outputs.some(frame=>frame.runtime_retained===true),false);
});

for(const provider of ['claude','codex','antigravity'] as const) test(provider+' cannot retain a worker with mixed provider interruption proofs',async t=>{
 const f=await fixture(t,true,provider), first=await f.start('mixed');const stopping=f.pool.interruptSession('mixed');await until(()=>f.stops.length===1);
 const base={request_id:f.stops[0].id,native_session_id:'confirmed-native'};
 f.emit(first.entry,{type:'crossnode.runtime.done',id:'mixed',status:'cancelled',reusable:true,model_started:true,
   interrupt_receipt:{...base,native_input_id:'native-input-mixed',cancelled_message_ids:[]},
   codex_interrupt_receipt:{...base,native_turn_id:'native-input-mixed',interrupted:true}});
 await first.done;await stopping;assert.equal(f.closes,1);assert.equal(f.outputs.some(frame=>frame.runtime_retained===true),false);
});

test('Antigravity retains native process after matching turn interruption and reuses its context',async t=>{
 const f=await fixture(t,true,'antigravity'),first=await f.start('agy-first');
 assert.equal(f.pool.canInterruptSession('agy-first'),true);
 const stopping=f.pool.interruptSession('agy-first');await until(()=>f.stops.length===1);
 f.complete(first.entry,'agy-first',f.stops[0]);await first.done;
 assert.equal(await stopping,true);assert.equal(f.closes,0);
 assert.equal(f.outputs.some(frame=>frame.type==='crossnode.exit'&&frame.cancelled===true&&frame.runtime_retained===true),true);
 const next=await f.start('agy-next');f.complete(next.entry,'agy-next');await next.done;
 assert.equal(f.entries.length,1);assert.equal(f.commands[1].input.resume,'confirmed-native');
});

for(const patch of [{native_input_id:'foreign'},{native_session_id:'foreign'}])
test('Antigravity mismatched interruption proof cannot retain its process '+JSON.stringify(patch),async t=>{
 const f=await fixture(t,true,'antigravity'),first=await f.start('agy-first');
 const stopping=f.pool.interruptSession('agy-first');await until(()=>f.stops.length===1);
 f.complete(first.entry,'agy-first',f.stops[0],patch);await first.done;await stopping;
 assert.equal(f.closes,1);assert.equal(f.outputs.some(frame=>frame.runtime_retained===true),false);
});
