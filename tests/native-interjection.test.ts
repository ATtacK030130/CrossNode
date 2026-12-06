import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { createDshRuntime } from '../packages/agent-host/src/dsh.ts';

const source = String.raw`
import fs from 'node:fs';import {createInterface} from 'node:readline';
const mode=process.env.MODE,provider=process.env.PROVIDER;
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
let original,sequence=0,waiter,extra=[];
const event=(type,data)=>send({method:'session.event',params:{sessionId:'native-dsh',event:{type,data,seq:++sequence}}});
const finishDsh=()=>{event('turn/end',{reason:{kind:'completed'}});if(waiter)send({id:waiter,result:{}});};
const result=(ids,id)=>send({type:'result',uuid:id,session_id:'native-claude',subtype:'success',is_error:false,user_message_uuid:ids.at(-1),user_message_uuids:ids,queued_turn_count:0,result:'fixture result'});
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync(process.env.LOG,JSON.stringify(m)+'\n');
 if(provider==='codex'){
  if(m.method==='initialize'||m.method==='config/read')send({id:m.id,result:m.method==='config/read'?{config:{}}:{}});
  if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'native-codex'}}});
  if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'native-turn'}}});send({method:'turn/started',params:{threadId:'native-codex',turn:{id:'native-turn'}}});}
  if(m.method==='turn/steer'){
   if(mode==='unsupported')send({id:m.id,error:{code:-32601,message:'unknown method'}});
   else if(mode==='uncertain')send({id:m.id,error:{code:-32603,message:'after dispatch error'}});
   else {send({id:m.id,result:{turnId:mode==='wrong-id'?'foreign':'native-turn'}});setTimeout(()=>send({method:'turn/completed',params:{threadId:'native-codex',turn:{id:'native-turn',status:'completed'}}}),80);}
  }
 } else if(provider==='claude'){
  if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{capabilities:mode==='unsupported'?[]:['interrupt_receipt_v1','interrupt_cancel_queued_v1']}}});
  if(m.type==='user'){
   if(!original){original=m.uuid;send({type:'system',subtype:'init',session_id:'native-claude'});send({...m,session_id:'native-claude'});return;}
   if(mode==='no-ack')return;
   send({type:'command_lifecycle',command_uuid:m.uuid,state:'queued',session_id:'native-claude'});
   send({...m,session_id:'native-claude'});
   extra.push(m.uuid);
   if(mode==='batch'){if(extra.length===2)setTimeout(()=>result([original,...extra],'batch-result'),80);return;}
   if(mode==='legacy-result'){send({type:'result',uuid:'legacy-result',session_id:'native-claude',subtype:'success',is_error:false,result:'not enough correlation'});return;}
   if(mode==='separate'){result([original],'first-result');setTimeout(()=>result([m.uuid],'second-result'),100);}
   else if(mode==='unmatched'){result(['foreign'],'foreign-result');}
   else if(mode==='cancelled'){send({type:'command_lifecycle',command_uuid:m.uuid,state:'cancelled',session_id:'native-claude'});}
   else setTimeout(()=>result([original,m.uuid],'folded-result'),80);
  }
 } else {
  if(m.method==='initialize'){
   send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
   send({id:m.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'},capabilities:{sessionSteer:mode!=='unsupported'}}});
  }
  if(m.method==='session/resume')send({id:m.id,result:{}});
  if(m.method==='session/prompt'){send({id:m.id,result:{messageId:'initial-message'}});event('agent/inbox/spliced',{inserted:[{id:'initial-message'}]});}
  if(m.method==='session/wait')waiter=m.id;
  if(m.method==='session/steer'){
   if(mode==='ended')send({id:m.id,result:{status:'rejected',reason:'NO_ACTIVE_TURN'}});
   else{event('agent/inbox/spliced',{inserted:[{id:'steering-message'}]});send({id:m.id,result:{status:'accepted',messageId:'steering-message'}});setTimeout(finishDsh,80);}
  }
  if(m.method==='shutdown'){send({id:m.id,result:{}});process.exit(0);}
 }
});
`;

async function fixture(t: TestContext, provider: 'codex'|'claude'|'dsh', mode='success') {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-native-interjection-'));
  const executable=path.join(root,'fixture.mjs'),log=path.join(root,'wire.jsonl'),mcpConfig=path.join(root,'mcp.json');
  await fs.writeFile(executable,source);
  await fs.writeFile(mcpConfig,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['fixture-mcp.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  const env={...process.env,MODE:mode,PROVIDER:provider,LOG:log};
  const base={executable:process.execPath,executableArgs:[executable],cwd:root,mcpConfig,env,stderr:()=>{}};
  const runtime=provider==='codex'?await createCodexRuntime(base):provider==='claude'?await createClaudeRuntime(base):await createDshRuntime({...base,environment:env,signal:new AbortController().signal,model:'fixture',resume:'native-dsh',dsh:{home:path.join(root,'dsh'),profile:'crossnode',provider:'deepseek-official',patches:[]}});
  const abort=new AbortController();
  let ready!:()=>void;
  const started=new Promise<void>(r=>ready=r);
  const events:Record<string,any>[]=[];
  const turn=runtime.prompt({prompt:'original',signal:abort.signal,emit:e=>{events.push(e);if(e.method==='crossnode/promptAnchor'||e.method==='turn/started')ready();}});
  void turn.catch(()=>{});
  t.after(async()=>{abort.abort();await runtime.close();await turn.catch(()=>{});assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-native-interjection-'));await fs.rm(root,{recursive:true,force:true});});
  await started;
  return {runtime,abort,turn,events,log:async()=>(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

test('Codex steers the exact native turn, acknowledges once and retains its process', {timeout:10000}, async t=>{
  const f=await fixture(t,'codex');
  assert.equal(f.runtime.interjectionCapability.supported,true);
  const input={id:'control-one',text:'Use a smaller change',signal:new AbortController().signal};
  const first=await f.runtime.interject(input);
  assert.deepEqual(first,{status:'accepted',delivery:'current_turn',native_message_id:'native-turn'});
  assert.deepEqual(await f.runtime.interject(input),first);
  assert.equal((await f.runtime.interject({...input,text:'different'})).reason,'IDEMPOTENCY_CONFLICT');
  assert.equal((await f.turn).status,'completed');
  const requests=(await f.log()).filter(m=>m.method==='turn/steer');
  assert.equal(requests.length,1);assert.equal(requests[0].params.expectedTurnId,'native-turn');assert.equal(requests[0].params.threadId,'native-codex');
  assert.equal(f.runtime.alive,true);
});
for(const [mode,status] of [['unsupported','rejected'],['uncertain','unknown'],['wrong-id','unknown']] as const) test('Codex classifies '+mode+' steering without replay',{timeout:10000},async t=>{
  const f=await fixture(t,'codex',mode);
  const result=await f.runtime.interject({id:'control',text:'Extra',signal:new AbortController().signal});
  assert.equal(result.status,status);
  if(mode==='unsupported')assert.equal(f.runtime.interjectionCapability.supported,false);
  assert.equal((await f.log()).filter(m=>m.method==='turn/steer').length,1);
});

for(const mode of ['success','separate']) test('Claude '+mode+' waits for all admitted UUID results before releasing the active turn',{timeout:10000},async t=>{
  const f=await fixture(t,'claude',mode);let settled=false;void f.turn.then(()=>settled=true,()=>settled=true);
  const input={id:'supplement',text:'Preserve the API',signal:new AbortController().signal};
  const receipt=await f.runtime.interject(input);
  assert.equal(receipt.status,'accepted');assert.equal(receipt.delivery,'native_queue');assert.ok(receipt.native_message_id);
  assert.deepEqual(await f.runtime.interject(input),receipt);
  assert.equal(settled,false,'native queue receipt and initial result are not execution completion');
  assert.equal((await f.turn).status,'completed');
  const users=(await f.log()).filter(m=>m.type==='user');assert.equal(users.length,2);assert.equal(users[1].priority,'now');
  assert.equal(f.events.filter(e=>e.type==='result').length,1,'only aggregate final result crosses the runtime boundary');
  if(mode==='separate')assert.equal(f.events.filter(e=>e.method==='crossnode/nativeResult').length,1);
});
test('Claude old protocol falls back without sending native input',{timeout:10000},async t=>{
  const f=await fixture(t,'claude','unsupported');assert.equal(f.runtime.interjectionCapability.supported,false);
  assert.equal((await f.runtime.interject({id:'old',text:'Extra',signal:new AbortController().signal})).status,'rejected');
  assert.equal((await f.log()).filter(m=>m.type==='user').length,1);
});
for(const mode of ['unmatched','cancelled','legacy-result']) test('Claude '+mode+' native result closes the runtime instead of freeing a live input queue',{timeout:10000},async t=>{
  const f=await fixture(t,'claude',mode);
  await f.runtime.interject({id:'extra',text:'Extra',signal:new AbortController().signal});
  await assert.rejects(f.turn);
  assert.equal(f.runtime.alive,false);
});
test('Claude coalesced results account for every concurrent supplementary UUID',{timeout:10000},async t=>{
  const f=await fixture(t,'claude','batch');
  const receipts=await Promise.all(['one','two'].map(id=>f.runtime.interject({id,text:id,signal:new AbortController().signal})));
  assert.ok(receipts.every(r=>r.status==='accepted'));
  assert.notEqual(receipts[0].native_message_id,receipts[1].native_message_id);
  assert.equal((await f.turn).status,'completed');
  const result=f.events.find(e=>e.type==='result');assert.equal(result?.user_message_uuids.length,3);
});
test('Claude missing receipt returns unknown, terminates its owned queue and never sends again',{timeout:10000},async t=>{
  const f=await fixture(t,'claude','no-ack');
  const input={id:'missing',text:'Extra',signal:AbortSignal.timeout(80)};
  const result=await f.runtime.interject(input);assert.equal(result.status,'unknown');
  await assert.rejects(f.turn);assert.equal(f.runtime.alive,false);
  assert.deepEqual(await f.runtime.interject({...input,signal:new AbortController().signal}),result);
  assert.equal((await f.log()).filter(m=>m.type==='user').length,2);
});
test('DSH negotiates steering and targets the admitted prompt without a new session',{timeout:10000},async t=>{
  const f=await fixture(t,'dsh');assert.equal(f.runtime.interjectionCapability.supported,true);
  const input={id:'extra',text:'Check the boundary',signal:new AbortController().signal};
  assert.equal((await f.runtime.interject(input)).status,'accepted');
  await f.runtime.interject(input);assert.equal((await f.turn).status,'completed');
  const wire=await f.log(),request=wire.find(m=>m.method==='session/steer');
  assert.equal(request.params.expectedMessageId,'initial-message');assert.equal(request.params.sessionId,'native-dsh');
  assert.equal(wire.filter(m=>m.method==='session/prompt').length,1);assert.equal(wire.filter(m=>m.method==='session/steer').length,1);
});
for(const mode of ['unsupported','ended']) test('DSH '+mode+' steering is an explicit no-effect rejection',{timeout:10000},async t=>{
  const f=await fixture(t,'dsh',mode);
  assert.equal((await f.runtime.interject({id:'extra',text:'Extra',signal:new AbortController().signal})).status,'rejected');
  assert.equal((await f.log()).filter(m=>m.method==='session/steer').length,mode==='unsupported'?0:1);
});
