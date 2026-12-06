import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { nativeElicitationBroker, normalizeClaudeElicitation, type NativeElicitationHandler } from '../packages/agent-host/src/native-elicitation.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

const schema = { type: 'object', properties: { title: { type: 'string' }, count: { type: 'integer' }, enabled: { type: 'boolean' } }, required: ['title','count','enabled'] };
const form = { subtype: 'elicitation', mcp_server_name: 'fixture', message: 'Provide values', requested_schema: schema, property_order: ['enabled','count','title'] };

// A child process exercises the real stream protocol, without models or accounts.
async function fixture(t: TestContext, request: Record<string, unknown> = form, mode = '') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-elicitation-'));
  const script = path.join(dir, 'cli.mjs'), log = path.join(dir, 'wire.jsonl'), mcp = path.join(dir, 'mcp.json');
  await fs.writeFile(mcp, JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['fixture'],env:{CROSSNODE_BRIDGE_CONFIG:'fixture'}}}}));
  await fs.writeFile(script, `import fs from 'node:fs';import{createInterface}from'node:readline';
const send=v=>console.log(JSON.stringify(v)),caps=['interrupt_receipt_v1','interrupt_cancel_queued_v1'];let current,count=0;
const request=${JSON.stringify(request)},mode=${JSON.stringify(mode)};
const finish=()=>send({type:'result',subtype:'success',session_id:'context',uuid:'result-'+count});
createInterface({input:process.stdin}).on('line',line=>{let m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
if(m.type==='control_request'){
 if(m.request.subtype==='interrupt'){
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{still_queued:[],cancelled:[]}}});
  send({type:'result',subtype:'error_during_execution',is_error:true,session_id:'context',uuid:'stop-'+count,user_message_uuid:current,queued_turn_count:0});
  send({type:'command_lifecycle',session_id:'context',command_uuid:current,state:'cancelled'});return;
 }
 send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{capabilities:caps}}});return;
}
if(m.type==='user'){
 current=m.uuid;count++;send({type:'system',subtype:'init',session_id:'context',capabilities:caps});send({...m,session_id:'context'});
 if(count>1){finish();return;}
 if(mode==='subagent')send({type:'system',subtype:'task_started',task_id:'child',task_type:'local_agent',session_id:'context',description:'Child task'});
 const ask={type:'control_request',request_id:'ask-1',request};send(ask);if(mode==='duplicate')send(ask);
 if(mode==='cancel')setTimeout(()=>{send({type:'control_cancel_request',request_id:'ask-1'});finish();},100);
 if(mode==='dialog'||mode==='late')setTimeout(finish,100);
}
if(m.type==='control_response'&&m.response.request_id==='ask-1'){
 if(mode==='subagent')send({type:'system',subtype:'task_notification',task_id:'child',status:'completed',session_id:'context'});
 if(mode==='url-complete')send({type:'system',subtype:'elicitation_complete',mcp_server_name:request.mcp_server_name,elicitation_id:request.elicitation_id,session_id:'context',uuid:'complete-1'});
 finish();
}
});`);
  const runtime = await createClaudeRuntime({executable:process.execPath,executableArgs:[script],cwd:dir,mcpConfig:mcp,interruptTimeoutMs:1000});
  t.after(async()=>{await runtime.close();const resolved=await fs.realpath(dir);assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-elicitation-'));await fs.rm(resolved,{recursive:true});});
  const wire = async () => (await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const events:any[]=[];
  const run = (nativeElicitation?: NativeElicitationHandler) => runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(5000),emit:event=>events.push(event),nativeElicitation});
  return {runtime,wire,run,events};
}

for (const action of ['accept','decline','cancel'] as const) test('Claude elicitation returns native '+action+' without permission coercion',{timeout:10000},async t=>{
  const f=await fixture(t);let calls=0;
  const response=action==='accept'?{action,content:{title:'',count:0,enabled:false}}:{action};
  const result=await f.run(async request=>{calls++;assert.equal(request.elicitation.mode,'form');assert.equal(request.elicitation.server_name,'fixture');return response;});
  assert.equal(result.status,'completed');assert.equal(calls,1);
  assert.deepEqual((await f.wire()).find(m=>m.response?.request_id==='ask-1').response.response,response);
});

test('Claude URL elicitation preserves its identity and never opens the URL',{timeout:10000},async t=>{
  const request={subtype:'elicitation',mcp_server_name:'fixture',message:'Finish remotely',mode:'url',url:'https://example.test/private',elicitation_id:'url-1'};
  const f=await fixture(t,request,'url-complete');await f.run(async r=>{assert.deepEqual(r.elicitation,{server_name:'fixture',message:'Finish remotely',mode:'url',url:request.url,elicitation_id:'url-1'});return {action:'accept'};});
  assert.deepEqual((await f.wire()).find(m=>m.response?.request_id==='ask-1').response.response,{action:'accept'});
  assert.equal(f.events.find(event=>event.subtype==='elicitation_complete')?.elicitation_id,'url-1');
});

test('duplicate pending native request creates only one question',{timeout:10000},async t=>{
  const f=await fixture(t,form,'duplicate');let calls=0;
  await f.run(async()=>{calls++;await delay(30);return{action:'decline'};});
  assert.equal(calls,1);assert.equal((await f.wire()).filter(m=>m.response?.request_id==='ask-1').length,1);
});

test('native cancellation aborts the interaction without sending a stale answer',{timeout:10000},async t=>{
  const f=await fixture(t,form,'cancel');let signal:AbortSignal|undefined;
  await f.run(async(_request,s)=>{signal=s;return await new Promise((_,reject)=>s!.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));});
  assert.equal(signal?.aborted,true);assert.equal((await f.wire()).some(m=>m.response?.request_id==='ask-1'),false);
});

test('finished-turn answers cannot enter a reused native process next turn',{timeout:10000},async t=>{
  const f=await fixture(t,form,'late');let answer!:(value:any)=>void,signal:AbortSignal|undefined;
  await f.run(async(_request,s)=>{signal=s;return new Promise(resolve=>{answer=resolve;});});
  await f.run();answer({action:'accept',content:{title:'late',count:1,enabled:true}});await delay(30);
  assert.equal(signal?.aborted,true);assert.equal((await f.wire()).some(m=>m.response?.request_id==='ask-1'),false);
  assert.equal((await f.wire()).filter(m=>m.type==='user').length,2);
});

test('native stop cancels elicitation while preserving a reusable process',{timeout:10000},async t=>{
  const f=await fixture(t);let ready!:()=>void,signal:AbortSignal|undefined;
  const asked=new Promise<void>(resolve=>{ready=resolve;});
  const turn=f.run(async(_request,s)=>{signal=s;ready();return await new Promise((_,reject)=>s!.addEventListener('abort',()=>reject(new Error('stop')),{once:true}));});
  await asked;const stopped=await f.runtime.interruptCurrent();assert.equal(stopped.reusable,true);assert.equal((await turn).status,'cancelled');
  assert.equal(signal?.aborted,true);assert.equal((await f.run()).sessionId,'context');
  assert.equal((await f.wire()).some(m=>m.response?.request_id==='ask-1'),false);
});

test('known subagent ownership is attached; unknown ownership never reaches the user',{timeout:10000},async t=>{
  const f=await fixture(t,{...form,agent_id:'child'},'subagent');await f.run(async r=>{assert.equal(r.source?.native_id,'child');assert.equal(r.source?.parent_native_id,'context');return{action:'decline'};});
  const unknown=await fixture(t,{...form,agent_id:'unregistered'});let calls=0;await unknown.run(async()=>{calls++;return{action:'accept'};});assert.equal(calls,0);
  assert.deepEqual((await unknown.wire()).find(m=>m.response?.request_id==='ask-1').response.response,{action:'decline'});
});

test('unavailable or unsupported elicitation is declined using the native action',{timeout:10000},async t=>{
  const absent=await fixture(t);await absent.run();assert.deepEqual((await absent.wire()).find(m=>m.response?.request_id==='ask-1').response.response,{action:'decline'});
  const malformed=await fixture(t,{...form,requested_schema:{type:'object',properties:{nested:{type:'object'}}}});let calls=0;
  await malformed.run(async()=>{calls++;return{action:'accept'};});assert.equal(calls,0);
  assert.deepEqual((await malformed.wire()).find(m=>m.response?.request_id==='ask-1').response.response,{action:'decline'});
});

test('undeclared request_user_dialog is not falsely cancelled or permission-denied',{timeout:10000},async t=>{
  const f=await fixture(t,{subtype:'request_user_dialog',dialog_kind:'unknown-official-kind',payload:{opaque:true}},'dialog');
  await f.run(async()=>{assert.fail('Dialog is not an elicitation.');});
  const wire=await f.wire();assert.equal(wire.some(m=>m.response?.request_id==='ask-1'),false);
  assert.equal(wire.find(m=>m.request?.subtype==='initialize').request.supportedDialogKinds,undefined);
});

test('invalid form answer is not silently accepted by the native adapter',{timeout:10000},async t=>{
  const f=await fixture(t);await f.run(async()=>({action:'accept',content:{count:1}}));
  assert.deepEqual((await f.wire()).find(m=>m.response?.request_id==='ask-1').response.response,{action:'decline'});
});

test('elicitation broker binds typed responses to one grant-bound operation and abort signal',async()=>{
  const calls:any[]=[];let cancelled=false;
  const response={action:'accept',content:{title:'',count:0,enabled:false}};
  const bridge={call:async(...args:any[])=>{calls.push(args);return{data:cancelled?{status:'cancelled'}:{status:'succeeded',result:{elicitation_response:response}}};}} as unknown as BridgeClient;
  const owner=new AbortController(),question=new AbortController();
  const ask=nativeElicitationBroker(bridge,'dev-node',owner.signal);
  const request={request_id:'native-1',elicitation:normalizeClaudeElicitation(form)};
  assert.deepEqual(await ask(request,question.signal),response);await ask(request,question.signal);
  assert.equal(calls[0][0],'agent_user_input');assert.equal(calls[0][1].execution_node,'dev-node');assert.deepEqual(calls[0][1].questions,[]);
  assert.equal(calls[0][1].idempotency_key,calls[1][1].idempotency_key);assert.equal(calls[0][1].native_tool,'mcp_elicitation');
  question.abort();assert.equal(calls[0][2].signal.aborted,true);
  cancelled=true;assert.deepEqual(await ask(request),{action:'cancel'});
});
