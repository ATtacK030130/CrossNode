import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createCodexRuntime, type CodexRuntime } from '../packages/agent-host/src/codex.ts';

const fake = String.raw`
import {createInterface} from 'node:readline';import {appendFileSync,mkdirSync,writeFileSync}from'node:fs';
if(process.argv.includes('generate-json-schema')){
 const out=process.argv[process.argv.indexOf('--out')+1];mkdirSync(out+'/v2',{recursive:true});
 writeFileSync(out+'/ClientRequest.json',JSON.stringify({method:'thread/resume'}));
 writeFileSync(out+'/v2/ThreadResumeParams.json',JSON.stringify({properties:{excludeTurns:{},threadId:{}}}));process.exit(0);
}
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');let count=0;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);appendFileSync(process.env.FIXTURE_LOG,JSON.stringify(m)+'\n');
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'thread-owned'},model:'fixture',sandbox:m.params.sandbox,approvalPolicy:m.params.approvalPolicy}});
 if(m.method==='thread/settings/update'){send({id:m.id,result:{}});send({method:'thread/settings/updated',params:{threadId:'thread-owned',threadSettings:{sandboxPolicy:m.params.sandboxPolicy,approvalPolicy:m.params.approvalPolicy}}});}
 if(m.method==='turn/start'){
  const id='turn-'+(++count);send({id:m.id,result:{turn:{id}}});send({method:'turn/started',params:{threadId:'thread-owned',turn:{id}}});
  if(process.env.FIXTURE_MODE==='stderr')process.stderr.write('fixture diagnostic');
  else if(process.env.FIXTURE_MODE==='close-consumer'){
   send({method:'thread/started',params:{thread:{id:'child-owned',parentThreadId:'thread-owned'}}});
   setTimeout(()=>process.exit(23),25);
  }else if(process.env.FIXTURE_MODE==='approval-resolved'){
   send({id:'approval-1',method:'item/commandExecution/requestApproval',params:{threadId:'thread-owned',turnId:id,command:'fixture'}});
   setTimeout(()=>{send({method:'serverRequest/resolved',params:{threadId:'thread-owned',requestId:'approval-1'}});setTimeout(()=>send({method:'turn/completed',params:{threadId:'thread-owned',turn:{id,status:'completed'}}}),20);},30);
  }else if(process.env.FIXTURE_MODE==='slow-tool')send({id:800,method:'item/tool/call',params:{threadId:'thread-owned',turnId:id,callId:'tool-1',tool:'crossnode_workspace_info',arguments:{}}});
  else if(count>1||process.env.FIXTURE_MODE==='permission-reconfigure')send({method:'turn/completed',params:{threadId:'thread-owned',turn:{id,status:'completed'}}});
 }
 if(m.method==='turn/interrupt'){
  if(process.env.FIXTURE_MODE==='missing-terminal'){send({id:m.id,result:{}});return;}
  if(process.env.FIXTURE_MODE==='unsupported'){send({id:m.id,error:{code:-32601,message:'method unavailable'}});return;}
  const end=()=>send({method:'turn/completed',params:{threadId:m.params.threadId,turn:{id:m.params.turnId,status:'interrupted'}}});
  if(process.env.FIXTURE_MODE==='early-terminal'){end();setTimeout(()=>send({id:m.id,result:{}}),35);}
  else {send({id:m.id,result:{}});setTimeout(end,35);}
 }
 if(m.method==='turn/steer')send({id:m.id,result:{turnId:m.params.expectedTurnId}});
});
`;

async function fixture(t: TestContext, mode = '') {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-lifecycle-'));
  const script=path.join(directory,'fake.mjs'), log=path.join(directory,'rpc.jsonl');
  await fs.writeFile(script,fake);
  const owned:CodexRuntime[]=[];
  t.after(async()=>{
    await Promise.all(owned.map(runtime=>runtime.close()));
    assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-codex-lifecycle-'));
    await fs.rm(directory,{recursive:true,force:true});
  });
  return {directory,script,log,own:(runtime:CodexRuntime)=>{owned.push(runtime);return runtime;},
    base:{executable:process.execPath,executableArgs:[script],cwd:directory,
      env:{...process.env,FIXTURE_MODE:mode,FIXTURE_LOG:log}},
    calls:async()=>String(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

for(const mode of ['stderr','close-consumer'])test('Codex '+mode+' callback failure stays inside its owned runtime', {timeout:10000}, async t=>{
  const f=await fixture(t,mode);
  const runner=path.join(f.directory,'runner.mjs');
  await fs.writeFile(runner,`import assert from'node:assert/strict';import{createCodexRuntime}from${JSON.stringify(pathToFileURL(path.resolve('packages/agent-host/src/codex.ts')).href)};
 const runtime=await createCodexRuntime({...${JSON.stringify(f.base)},stderr:()=>{throw Error('private consumer exception');}});
 try{await assert.rejects(runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(3000),emit:e=>{if(e.method==='crossnode/subagent'&&e.params.status==='unknown')throw Error('private close consumer');}}));}
 finally{await runtime.close();}assert.equal(runtime.alive,false);console.log('settled');`);
  const result=await promisify(execFile)(process.execPath,[runner],{windowsHide:true,timeout:7000});
  assert.match(result.stdout,/settled/);
  assert.doesNotMatch(result.stderr,/Uncaught|private consumer|private close/);
});

async function running(f:Awaited<ReturnType<typeof fixture>>, options:Partial<Parameters<typeof createCodexRuntime>[0]>={}) {
  const runtime=f.own(await createCodexRuntime({...f.base,interruptTimeoutMs:150,...options}));
  let ready!:()=>void;
  const observed=new Promise<void>(yes=>{ready=yes;});
  const events:any[]=[];
  const turn=runtime.prompt({prompt:'synthetic fixture only',signal:AbortSignal.timeout(3000),emit:event=>{
    events.push(event);if(event.method==='crossnode/promptAnchor')ready();
  }});
  void turn.catch(()=>{});
  await observed;
  return {runtime,turn,events};
}

for(const mode of ['', 'early-terminal'])test('native interrupt waits for both acknowledgement and interrupted terminal, then reuses same thread: '+(mode||'late-terminal'),{timeout:7000},async t=>{
  const f=await fixture(t,mode), r=await running(f);
  const first=r.runtime.interruptCurrent();
  const second=r.runtime.interruptCurrent();
  const stop=await first;
  assert.deepEqual(await second,stop);
  assert.deepEqual(stop,{status:'stopped',reusable:true,sessionId:'thread-owned',cancelledMessageIds:[]});
  assert.deepEqual(await r.turn,{status:'cancelled',sessionId:'thread-owned',reusable:true,codex_interrupt_receipt:{native_turn_id:'turn-1',interrupted:true}});
  assert.equal(r.runtime.alive,true);
  const next=await r.runtime.prompt({prompt:'second fixture',signal:AbortSignal.timeout(2000),emit:()=>{}});
  assert.equal(next.status,'completed');assert.equal(next.sessionId,'thread-owned');
  const calls=await f.calls();
  assert.equal(calls.filter(call=>call.method==='turn/interrupt').length,1);
  assert.equal(calls.filter(call=>call.method==='initialize').length,1);
  assert.equal(calls.filter(call=>call.method==='thread/start').length,1);
  assert.equal(calls.filter(call=>call.method==='turn/start').length,2);
});

for(const mode of ['missing-terminal','unsupported'])test('native interrupt cannot invent completion from RPC acknowledgement: '+mode,{timeout:6000},async t=>{
  const f=await fixture(t,mode), r=await running(f);
  const stop=await r.runtime.interruptCurrent();
  assert.equal(stop.status,mode==='unsupported'?'unsupported':'unconfirmed');
  assert.equal(stop.reusable,false);
  assert.equal(r.events.some(event=>event.method==='turn/completed'),false);
  await r.runtime.close();await assert.rejects(r.turn);
  assert.equal((await f.calls()).filter(call=>call.method==='turn/start').length,1);
});

test('native interrupt keeps owned-close fallback for steer queue without a cancellation receipt',{timeout:6000},async t=>{
  const f=await fixture(t),r=await running(f);
  const steered=await r.runtime.interject({id:'input-extra',text:'fixture correction',signal:AbortSignal.timeout(1000)});
  assert.equal(steered.status,'accepted');
  assert.equal((await r.runtime.interruptCurrent()).reusable,false);
  assert.equal((await f.calls()).some(call=>call.method==='turn/interrupt'),false);
  await r.runtime.close();await assert.rejects(r.turn);
});

test('hard lifetime cancellation still closes its owned runtime rather than claiming a native stop',{timeout:6000},async t=>{
  const f=await fixture(t), runtime=f.own(await createCodexRuntime(f.base)),abort=new AbortController();
  let submitted!:()=>void;const ready=new Promise<void>(yes=>{submitted=yes;});
  const turn=runtime.prompt({prompt:'fixture',signal:abort.signal,onSubmissionStarted:submitted,emit:()=>{}});
  void turn.catch(()=>{});await ready;abort.abort();await assert.rejects(turn);
  assert.equal(runtime.alive,false);
});

test('native resolved approval aborts its UI waiter and cannot send a late acceptance',{timeout:6000},async t=>{
  const f=await fixture(t,'approval-resolved');let called=0,abandoned=0;
  const runtime=f.own(await createCodexRuntime({...f.base,nativeControls:{provider:'codex',sandbox_mode:'workspace-write',approval_policy:'on-request'},
    nativeApproval:async(_request,signal)=>{called++;return new Promise(resolve=>signal!.addEventListener('abort',()=>{abandoned++;resolve({behavior:'allow'});},{once:true}));}}));
  const result=await runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(3000),emit:()=>{}});
  assert.equal(result.status,'completed');assert.equal(called,1);assert.equal(abandoned,1);
  assert.equal((await f.calls()).some(call=>call.id==='approval-1'),false);
});

test('native interruption waits for the captured tool handler to settle before claiming reuse',{timeout:6000},async t=>{
  const f=await fixture(t,'slow-tool');let release!:()=>void,entered!:()=>void;
  const called=new Promise<void>(yes=>{entered=yes;});
  const bridge={call:async()=>{entered();await new Promise<void>(yes=>{release=yes;});return {data:{value:'fixture'}};}};
  const r=await running(f,{interruptTimeoutMs:1000,bridge:bridge as any});
  await called;
  let settled=false;const stopped=r.runtime.interruptCurrent().then(value=>{settled=true;return value;});
  await new Promise(resolve=>setTimeout(resolve,80));assert.equal(settled,false);
  release();assert.equal((await stopped).reusable,true);assert.equal((await r.turn).status,'cancelled');
  assert.equal((await f.calls()).find(call=>call.id===800)?.result.success,false);
});

test('resume avoids full history without inventing a fork-only goal-continuation field',async t=>{
  const f=await fixture(t,'permission-reconfigure');
  const runtime=f.own(await createCodexRuntime({...f.base,resume:'thread-owned',nativeControls:{provider:'codex',sandbox_mode:'read-only',approval_policy:'never'}}));
  await runtime.prompt({prompt:'fixture',nativeControls:{provider:'codex',sandbox_mode:'workspace-write',approval_policy:'on-request'},signal:AbortSignal.timeout(3000),emit:()=>{}});
  const resumes=(await f.calls()).filter(call=>call.method==='thread/resume');
  assert.equal(resumes.length,1);
  for(const call of resumes){assert.equal(call.params.threadId,'thread-owned');assert.equal(call.params.excludeTurns,true);assert.equal(Object.hasOwn(call.params,'deferGoalContinuation'),false);}
  const settings=(await f.calls()).filter(call=>call.method==='thread/settings/update');
  assert.equal(settings.length,1);assert.equal(settings[0].params.threadId,'thread-owned');assert.equal(settings[0].params.sandboxPolicy.type,'workspaceWrite');
});
