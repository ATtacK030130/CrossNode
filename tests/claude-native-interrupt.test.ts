import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createClaudeRuntime} from '../packages/agent-host/src/claude-runtime.ts';

async function fixture(t: TestContext, mode = 'normal') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-stop-'));
  const script = path.join(directory, 'cli.mjs'), log = path.join(directory, 'wire.jsonl'), mcp = path.join(directory, 'mcp.json');
  await fs.writeFile(mcp, JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['fixture'],env:{CROSSNODE_BRIDGE_CONFIG:'fixture'}}}}));
  await fs.writeFile(script, `import fs from 'node:fs'; import {createInterface} from 'node:readline';
const mode=process.env.STOP_FIXTURE_MODE,session='native-context',queued=[]; let main,turns=0;
const send=v=>console.log(JSON.stringify(v)),log=v=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
log({type:'boot',pid:process.pid});
const caps=mode==='old'?[]:['interrupt_receipt_v1','interrupt_cancel_queued_v1'];
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
 if(m.type==='control_request'){
  if(m.request.subtype==='initialize'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{capabilities:caps,commands:[{name:'goal',builtin:true}]}}});return;}
  if(m.request.subtype==='interrupt'){
   const result=()=>send({type:'result',subtype:'error_during_execution',is_error:true,uuid:main+'-result',session_id:session,user_message_uuid:mode==='foreign-result'?'foreign':main,user_message_uuids:[mode==='foreign-result'?'foreign':main],queued_turn_count:0});
   for(const id of queued)send({type:'command_lifecycle',session_id:session,command_uuid:id,state:'cancelled'});
   if(['started-receipt','init-receipt'].includes(mode))send({type:'user',uuid:main,session_id:session,message:{role:'user',content:'original'}});
   if(mode==='result-first')result();
   send({type:'control_response',response:{subtype:mode==='refused'?'error':'success',request_id:m.request_id,response:mode==='empty-ack'?{}:{still_queued:mode==='survivors'?['unowned-input']:[],cancelled:queued}}});
   if(mode==='ack-only')return;
   if(mode!=='result-first')result();
   if(mode!=='no-lifecycle')send({type:'command_lifecycle',session_id:session,command_uuid:main,state:'cancelled'});
   if(mode==='idle-state')send({type:'system',subtype:'session_state_changed',session_id:session,state:'idle'});
   return;
  }
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});return;
 }
 if(m.type==='user'){
  if(m.priority==='now'){queued.push(m.uuid);send({type:'command_lifecycle',session_id:session,command_uuid:m.uuid,state:'queued'});return;}
  main=m.uuid;turns++;
  send({type:'command_lifecycle',session_id:session,command_uuid:'historical-input',state:'started'});
  if(mode==='started-receipt')send({type:'command_lifecycle',session_id:session,command_uuid:main,state:'started'});
  send({type:'system',subtype:'init',session_id:session,capabilities:caps,...(mode==='init-receipt'?{user_message_uuids:[main]}:{})});
  if(!['started-receipt','init-receipt'].includes(mode)||turns>1)send({...m,session_id:session});
  if(turns>1){send({type:'result',subtype:'success',session_id:session,uuid:main+'-result'});return;}
  if(['idle-state','state-stuck'].includes(mode))send({type:'system',subtype:'session_state_changed',session_id:session,state:'running'});
  if(mode==='unsettled-tool')send({type:'assistant',session_id:session,message:{content:[{type:'tool_use',id:'pending-tool',name:'Read',input:{}}]}});
  if(mode==='background')send({type:'system',subtype:'task_started',task_id:'shell-task',task_type:'local_bash',run_id:'run-2',session_id:session});
  if(mode==='cron'){send({type:'assistant',session_id:session,message:{content:[{type:'tool_use',id:'cron',name:'CronCreate',input:{}}]}});send({type:'user',session_id:session,message:{content:[{type:'tool_result',tool_use_id:'cron',content:[]}]}});}
 }
});`);
  const runtime = await createClaudeRuntime({executable:process.execPath,executableArgs:[script],cwd:directory,mcpConfig:mcp,
    env:{...process.env,STOP_FIXTURE_MODE:mode},interruptTimeoutMs:250});
  const abort = new AbortController(), events:any[]=[];
  let ready!:()=>void; const started=new Promise<void>(resolve=>{ready=resolve;});
  const turn=runtime.prompt({prompt:'original',...(mode==='goal'?{nativeGoal:'continue goal'}:{}),signal:abort.signal,
    emit:e=>{events.push(e);if(e.method==='crossnode/promptAnchor')ready();}});
  void turn.catch(()=>{});
  t.after(async()=>{abort.abort();await runtime.close();await turn.catch(()=>{});
    const resolved=await fs.realpath(directory);assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-native-stop-'));await fs.rm(resolved,{recursive:true});});
  await started; await delay(15);
  return {runtime,turn,events,log:async()=>(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

for(const mode of ['normal','result-first','idle-state','started-receipt','init-receipt']) test('native interrupt retires exact input and retains CLI: '+mode,{timeout:10000},async t=>{
  const f=await fixture(t,mode),stop=await f.runtime.interruptCurrent();
  assert.equal(stop.status,'stopped');assert.equal(stop.reusable,true);assert.equal(stop.sessionId,'native-context');
  const ended=await f.turn;assert.equal(ended.status,'cancelled');assert.equal(ended.reusable,true);assert.ok(ended.interrupt_receipt?.native_input_id);
  const next=await f.runtime.prompt({prompt:'explicit next input',signal:new AbortController().signal,emit:()=>{}});
  assert.equal(next.status,'completed');assert.equal(next.sessionId,stop.sessionId);
  const wire=await f.log();assert.equal(wire.filter(e=>e.type==='boot').length,1);
  assert.equal(wire.filter(e=>e.type==='user').length,2);
  assert.equal(f.events.filter(e=>e.method==='crossnode/promptAnchor').length,1,'late echo does not duplicate the original receipt');
  assert.deepEqual(wire.find(e=>e.request?.subtype==='interrupt').request,{subtype:'interrupt',cancel_queued:true});
});

test('queued interjections are cancelled once and cannot escape into the next explicit turn',{timeout:10000},async t=>{
  const f=await fixture(t);
  const input=await f.runtime.interject({id:'extra',text:'queued old instruction',signal:new AbortController().signal});
  assert.equal(input.status,'accepted');
  const stopping=f.runtime.interruptCurrent();
  assert.equal((await f.runtime.interject({id:'too-late',text:'must not enqueue',signal:new AbortController().signal})).status,'rejected');
  const stop=await stopping;assert.equal(stop.reusable,true);assert.deepEqual(stop.cancelledMessageIds,[input.native_message_id]);
  await f.turn;
  await f.runtime.prompt({prompt:'new explicit input',signal:new AbortController().signal,emit:()=>{}});
  const wire=await f.log();assert.equal(wire.filter(e=>e.type==='user').length,3);
  assert.equal(wire.filter(e=>e.request?.subtype==='interrupt').length,1);
});

for(const mode of ['old','goal','cron','ack-only','no-lifecycle','empty-ack','survivors','foreign-result','state-stuck','unsettled-tool','background','refused'])
test('incomplete native stop evidence cannot claim reusable completion: '+mode,{timeout:10000},async t=>{
  const f=await fixture(t,mode);let ended=false;void f.turn.then(()=>{ended=true;},()=>{ended=true;});
  const stop=await f.runtime.interruptCurrent();assert.equal(stop.reusable,false);
  assert.equal(stop.status,['old','goal','cron'].includes(mode)?'unsupported':'unconfirmed');
  assert.equal(ended,false);
  assert.equal((await f.log()).filter(e=>e.type==='user').length,1);
  if(['old','goal','cron'].includes(mode))assert.equal((await f.log()).filter(e=>e.request?.subtype==='interrupt').length,0);
});
