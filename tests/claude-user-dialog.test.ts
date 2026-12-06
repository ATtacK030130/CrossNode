import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createClaudeRuntime,type ClaudeRuntimeOptions} from '../packages/agent-host/src/claude-runtime.ts';
import type {NativeUserDialogHandler} from '../packages/agent-host/src/native-user-dialog.ts';

const dialog={subtype:'request_user_dialog',dialog_kind:'refusal_fallback_prompt',payload:{
  originalModel:'claude-opus-5-5',fallbackModel:'claude-opus-4-8',apiRefusalCategory:'cyber',
  guidanceText:'Synthetic isolated choice',retractedMessageUuids:['assistant-refused']}};

async function fixture(t:TestContext, mode='retry', request:Record<string,unknown>=dialog, supported=true) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-user-dialog-'));
  const file=path.join(dir,'cli.mjs'),wireFile=path.join(dir,'wire.jsonl'),mcp=path.join(dir,'mcp.json');
  await fs.writeFile(mcp,'{"mcpServers":{}}');
  await fs.writeFile(file,`import fs from 'node:fs';import{createInterface}from'node:readline';
const mode=${JSON.stringify(mode)},request=${JSON.stringify(request)},send=x=>console.log(JSON.stringify(x));let current,turns=0,replied=false;
const ask=()=>send({type:'control_request',request_id:'dialog-1',request});
const finish=(error=false)=>send({type:'result',subtype:'success',is_error:error,session_id:'same-context',uuid:current+'-result',user_message_uuid:current,user_message_uuids:[current],queued_turn_count:0});
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(wireFile)},line+'\\n');
 if(m.type==='control_request'){
  if(m.request.subtype==='initialize'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{capabilities:['interrupt_receipt_v1','interrupt_cancel_queued_v1']},...(mode==='inherited'?{pending_user_dialog_requests:[{type:'control_request',request_id:'dialog-1',request}]}:{})}});return;}
  if(m.request.subtype==='interrupt'){send({type:'control_cancel_request',request_id:'dialog-1'});send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{still_queued:[],cancelled:[]}}});send({type:'result',subtype:'error_during_execution',is_error:true,session_id:'same-context',uuid:current+'-stop',user_message_uuid:current,user_message_uuids:[current],queued_turn_count:0});send({type:'command_lifecycle',state:'cancelled',command_uuid:current,session_id:'same-context'});return;}
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});return;
 }
 if(m.type==='user'){
  current=m.uuid;turns++;send({type:'system',subtype:'init',session_id:'same-context'});send({...m,session_id:'same-context'});
  if(turns>1){if(mode==='duplicate')ask();if(mode==='late-withdraw')send({type:'control_cancel_request',request_id:'dialog-1'});finish();return;}
  send({type:'assistant',uuid:'assistant-refused',session_id:'same-context',message:{id:'provider-refused',role:'assistant',content:[{type:'text',text:'Synthetic refused output'}]}});
  ask();if(mode==='duplicate')ask();
  if(['native-cancel','foreign-withdraw','wrong-withdraw'].includes(mode))setTimeout(()=>{send({type:'control_cancel_request',request_id:mode==='wrong-withdraw'?'other-dialog':'dialog-1',...(mode==='foreign-withdraw'?{session_id:'foreign-context'}:{})});finish(true);},25);
  if(['late','late-withdraw','unsupported','inherited'].includes(mode))setTimeout(()=>finish(),50);
  return;
 }
 if(m.type==='control_response'&&m.response.request_id==='dialog-1'){
  if(replied)return;replied=true;
  if(m.response.subtype==='error'){finish(true);return;}
  const response=m.response.response,choice=response.behavior==='cancelled'?'cancelled':response.result;
  if(choice==='retry_fallback'){
   if(mode==='duplicate')ask();
   send({type:'system',subtype:'model_refusal_fallback',session_id:'same-context',retracted_message_uuids:['assistant-refused']});finish();return;
  }
  const result={type:'result',subtype:'success',is_error:choice==='cancelled',result:'',stop_reason:'refusal',terminal_reason:choice==='edit_prompt'?'aborted_streaming':'api_error',session_id:'same-context',uuid:current+'-retired',user_message_uuid:mode==='foreign-result'?'foreign':current,user_message_uuids:[mode==='foreign-result'?'foreign':current],queued_turn_count:0};
  const lifecycle={type:'command_lifecycle',state:'cancelled',command_uuid:mode==='foreign-lifecycle'?'foreign':current,session_id:'same-context'};
  if(mode==='lifecycle-first')send(lifecycle);send(result);
  if(!['lifecycle-first','missing-lifecycle'].includes(mode))setTimeout(()=>send(lifecycle),10);
 }
});`);
  const runtime=await createClaudeRuntime({executable:process.execPath,executableArgs:[file],cwd:dir,mcpConfig:mcp,
    nativeUserDialogSupported:supported,interruptTimeoutMs:250} as ClaudeRuntimeOptions);
  const events:any[]=[];
  t.after(async()=>{await runtime.close();const real=await fs.realpath(dir);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert(path.basename(real).startsWith('crossnode-user-dialog-'));await fs.rm(real,{recursive:true});});
  const wire=async()=>(await fs.readFile(wireFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const run=(handler?:NativeUserDialogHandler)=>runtime.prompt({prompt:'Synthetic dialog input',signal:AbortSignal.timeout(5000),emit:e=>events.push(e),nativeUserDialog:handler});
  return{runtime,events,wire,run};
}

test('declares only compiled dialog support and returns the exact chosen native result',async t=>{
  const f=await fixture(t);let calls=0;
  const result=await f.run(async r=>{calls++;assert.equal(r.request_id,'dialog-1');assert.equal(r.dialog_kind,'refusal_fallback_prompt');assert.equal(r.native_session_id,'same-context');assert.deepEqual(r.payload,dialog.payload);return{behavior:'completed',result:'retry_fallback'};});
  assert.equal(result.status,'completed');assert.equal(result.sessionId,'same-context');assert.equal(calls,1);
  const wire=await f.wire();assert.deepEqual(wire.find(x=>x.request?.subtype==='initialize').request.supportedDialogKinds,['refusal_fallback_prompt']);
  assert.deepEqual(wire.find(x=>x.response?.request_id==='dialog-1').response.response,{behavior:'completed',result:'retry_fallback'});
  assert.equal(wire.filter(x=>x.type==='user').length,1,'Native retry must not resend a user frame');
});

test('duplicate live and later-turn replay cannot obtain a second owner answer',async t=>{
  const f=await fixture(t,'duplicate');let calls=0;
  const answer:NativeUserDialogHandler=async()=>{calls++;await delay(25);return{behavior:'completed',result:'retry_fallback'};};
  await f.run(answer);await f.run(answer);
  assert.equal(calls,1);assert.equal((await f.wire()).filter(x=>x.response?.request_id==='dialog-1').length,1);
});

for(const [name,request,supported] of [
  ['not advertised',dialog,false],['unknown kind',{...dialog,dialog_kind:'not-supported'},true],
] as const)test('unsupported dialog remains unanswered: '+name,async t=>{
  const f=await fixture(t,'unsupported',request,supported);await f.run(async()=>{assert.fail('No owner interaction for an undeclared kind');});
  assert.equal((await f.wire()).some(x=>x.response?.request_id==='dialog-1'),false);
});

test('a pending dialog inherited by initialize cannot borrow the newly admitted turn',async t=>{
  const f=await fixture(t,'inherited');let calls=0;await f.run(async()=>{calls++;return{behavior:'completed',result:'retry_fallback'};});
  assert.equal(calls,0);assert.equal((await f.wire()).some(x=>x.response?.request_id==='dialog-1'),false);
});

for(const reason of ['payload','answer','bridge','absent'])test('invalid or unavailable dialog is an error response, never a fake owner cancellation: '+reason,async t=>{
  const f=await fixture(t,'error',reason==='payload'?{...dialog,payload:{originalModel:'missing target'}}:dialog);
  let calls=0;await assert.rejects(f.run(reason==='absent'?undefined:async()=>{calls++;if(reason==='bridge')throw Error('transport lost');return{behavior:'completed',result:'not-a-choice'} as any;}),
    {code:reason==='payload'?'NATIVE_DIALOG_INVALID_REQUEST':reason==='absent'?'NATIVE_DIALOG_UNAVAILABLE':'NATIVE_DIALOG_ANSWER_UNCONFIRMED'});
  assert.equal(f.runtime.alive,false);
  assert.equal((await f.wire()).some(x=>x.response?.request_id==='dialog-1'&&x.response.subtype==='success'),false);
  if(reason==='payload')assert.equal(calls,0);
});

test('native cancellation aborts the original renderer and sends no stale answer',async t=>{
  const f=await fixture(t,'native-cancel');let signal:AbortSignal|undefined;
  await f.run(async(_r,s)=>{signal=s;return new Promise((_,reject)=>s!.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));});
  assert.equal(signal?.aborted,true);assert.equal((await f.wire()).some(x=>x.response?.request_id==='dialog-1'),false);
  const withdrawn=f.events.find(e=>e.method==='crossnode/nativeDialogSettled');
  assert.equal(withdrawn.params.decision,'withdrawn');assert.equal(withdrawn.params.native_input_id,(await f.wire()).find(x=>x.type==='user').uuid);
  assert.deepEqual(withdrawn.params.retracted_message_uuids,['assistant-refused']);
});

test('local close and foreign or late withdrawals cannot manufacture a retraction receipt',async t=>{
  for(const mode of ['close','foreign-withdraw','wrong-withdraw','late-withdraw']){
    const f=await fixture(t,mode);let ready!:()=>void;
    const asked=new Promise<void>(r=>ready=r);
    const turn=f.run(async(_r,s)=>{ready();return new Promise((_,reject)=>s!.addEventListener('abort',()=>reject(Error('ended')),{once:true}));});
    void turn.catch(()=>{});await asked;
    if(mode==='close'){await f.runtime.close();await assert.rejects(turn);}
    else{await turn;if(mode==='late-withdraw')await f.run();}
    assert.equal(f.events.some(e=>e.method==='crossnode/nativeDialogSettled'),false,mode);
  }
});

test('a late answer after terminal completion cannot settle a later turn',async t=>{
  const f=await fixture(t,'late');let release!:(value:any)=>void;let signal:AbortSignal|undefined;
  await f.run(async(_r,s)=>{signal=s;return new Promise(r=>release=r);});await f.run();
  release({behavior:'completed',result:'retry_fallback'});await delay(20);
  assert.equal(signal?.aborted,true);assert.equal((await f.wire()).some(x=>x.response?.request_id==='dialog-1'),false);
});

for(const decision of ['edit_prompt','cancelled'] as const)for(const mode of ['normal','lifecycle-first'])
test(`explicit ${decision} waits for native retirement and cannot project success (${mode})`,async t=>{
  const f=await fixture(t,mode);const result=await f.run(async()=>decision==='cancelled'?{behavior:'cancelled'}:{behavior:'completed',result:decision});
  assert.equal(result.status,'cancelled');assert.equal(result.reusable,false);assert.equal(result.sessionId,'same-context');
  assert.equal(f.events.some(e=>e.type==='result'),false);
  const settled=f.events.find(e=>e.method==='crossnode/nativeDialogSettled');assert.equal(settled.params.decision,decision);assert.deepEqual(settled.params.retracted_message_uuids,['assistant-refused']);assert.equal(settled.params.native_input_id,(await f.wire()).find(x=>x.type==='user').uuid);
  const native=f.events.find(e=>e.method==='crossnode/nativeDialogAborted').params.native_result;
  assert.equal(native.subtype,'success');assert.equal(native.is_error,decision==='cancelled');
});

for(const mode of ['foreign-result','foreign-lifecycle','missing-lifecycle'])test('unconfirmed edit retirement cannot complete the task: '+mode,async t=>{
  const f=await fixture(t,mode);
  await assert.rejects(f.run(async()=>({behavior:'completed',result:'edit_prompt'})),{code:'NATIVE_DIALOG_RETIREMENT_UNCONFIRMED'});
  assert.equal(f.events.some(e=>e.type==='result'||e.method==='crossnode/nativeDialogSettled'),false);
});

test('explicit stop while a dialog is pending keeps original native cancellation rules',async t=>{
  const f=await fixture(t,'interrupt');let ready!:()=>void,signal:AbortSignal|undefined;
  const asked=new Promise<void>(r=>ready=r);const turn=f.run(async(_r,s)=>{signal=s;ready();return new Promise((_,reject)=>s!.addEventListener('abort',()=>reject(Error('stop')),{once:true}));});
  await asked;const stopped=await f.runtime.interruptCurrent();assert.equal(stopped.reusable,true);assert.equal((await turn).status,'cancelled');
  assert.equal(signal?.aborted,true);assert.equal((await f.wire()).some(x=>x.response?.request_id==='dialog-1'),false);
  assert.equal(f.events.find(e=>e.method==='crossnode/nativeDialogSettled')?.params.decision,'withdrawn');
  assert.equal((await f.run()).sessionId,'same-context');
});
