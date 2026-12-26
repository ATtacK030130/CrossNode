import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { createDshRuntime, dshGuardSourceForMode } from '../packages/agent-host/src/dsh.ts';
import { nativeUserInputBroker, type NativeUserInputHandler } from '../packages/agent-host/src/native-user-input.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import type { NativeProvider } from '../packages/agent-host/src/native-controls.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

// Local protocol fixtures only: no installed Agent, credentials, account or model is used.
const source = String.raw`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const provider=process.env.PROVIDER;
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
let count=0,seq=0,sessionId='native-question',waiter,done=false;
const event=(type,data)=>send({method:'session.event',params:{sessionId,event:{type,data,seq:++seq}}});
const questions=()=>[
 {id:'choice',header:'Choice',question:'Which features?',options:[{label:'A',description:'First'},{label:'B',description:'Second'}],multiSelect:provider!=='codex',isOther:true},
 {id:'text',header:'Answer',question:'What is the name?',options:provider==='claude'?[{label:'Known',description:'Existing'},{label:'New',description:'New'}]:null,isOther:true}
];
const finish=()=>{
 if(provider==='codex')send({method:'turn/completed',params:{threadId:sessionId,turn:{id:'turn-'+count,status:'completed'}}});
 if(provider==='claude')send({type:'result',subtype:'success',session_id:sessionId,uuid:'result-'+count});
 if(provider==='dsh'){
  done=true;event('turn/end',{reason:{kind:'completed'}});
  if(waiter){send({id:waiter,result:{}});waiter=undefined;}
 }
};
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);appendFileSync(process.env.LOG,line+'\n');
 if(provider==='codex'){
  if(m.method==='initialize')send({id:m.id,result:{}});
  if(m.method==='config/read')send({id:m.id,result:{config:{}}});
  if(m.method==='thread/start')send({id:m.id,result:{thread:{id:sessionId},model:'fixture-model'}});
  if(m.method==='turn/start'){
   count++;send({id:m.id,result:{turn:{id:'turn-'+count}}});
   send({method:'turn/started',params:{threadId:sessionId,turn:{id:'turn-'+count}}});
   send({id:'ask-'+count,method:'item/tool/requestUserInput',params:{threadId:process.env.STALE==='yes'?'other-thread':sessionId,turnId:'turn-'+count,itemId:'item-'+count,questions:questions(),isBlocking:false}});
   if(process.env.NATIVE_CANCEL==='yes')setTimeout(()=>{send({method:'serverRequest/resolved',params:{threadId:sessionId,requestId:'ask-'+count}});finish();},40);
  }
  if(m.method==='turn/interrupt')send({id:m.id,result:{}});
  if(String(m.id).startsWith('ask-'))finish();
 }
 if(provider==='claude'){
  if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
  if(m.type==='user'){
   count++;send({type:'system',subtype:'init',session_id:sessionId});send({...m,session_id:sessionId});
   send({type:'control_request',request_id:'ask-'+count,request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',input:{questions:questions()},requires_user_interaction:true}});
   if(process.env.NATIVE_CANCEL==='yes')setTimeout(()=>{send({type:'control_cancel_request',request_id:'ask-'+count});finish();},40);
  }
  if(m.type==='control_response')finish();
 }
 if(provider==='dsh'){
  if(m.method==='initialize'){
   send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info','ask_user_question']}});
   send({id:m.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'}}});
  }
  if(m.method==='session/prompt'){
   count++;done=false;sessionId=m.params.sessionId;
   send({id:m.id,result:{messageId:'input-'+count}});
   event('agent/inbox/spliced',{inserted:[{id:'input-'+count}]});
   send({id:'ask-'+count,method:process.env.DSH_NATIVE==='yes'?'user-question/ask':'crossnode/userInput',params:{requestId:'question-'+count,sessionId:process.env.STALE==='yes'?'other-session':sessionId,questions:questions()}});
   if(process.env.SIBLING_CANCEL==='yes'){
    send({method:'crossnode/subagent',params:{provider:'dsh',native_id:'sibling',parent_native_id:sessionId,root_native_id:sessionId,status:'running'}});
    send({method:'user-question.cancelled',params:{requestId:'question-'+count,sessionId:'sibling'}});
   }
   if(process.env.NATIVE_CANCEL==='yes')setTimeout(()=>{send({method:process.env.DSH_NATIVE==='yes'?'user-question.cancelled':'crossnode/userInputCancelled',params:{requestId:'question-'+count,sessionId}});finish();},40);
  }
  if(m.method==='session/wait'){if(done)send({id:m.id,result:{}});else waiter=m.id;}
  if(String(m.id).startsWith('ask-'))finish();
  if(m.method==='shutdown'){send({id:m.id,result:{}});process.exit();}
 }
});
`;

async function fixture(t: TestContext, provider: NativeProvider, extra: Record<string,string> = {}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-question-'));
  const script=path.join(root,'fixture.mjs'), log=path.join(root,'log.jsonl'),mcpConfig=path.join(root,'mcp.json');
  await fs.writeFile(script,source);
  await fs.writeFile(mcpConfig,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  const env={...process.env,PROVIDER:provider,LOG:log,...extra};
  const base={executable:process.execPath,executableArgs:[script],cwd:root,model:'fixture-model',mcpConfig,env,stderr:()=>{}};
  const runtime=provider==='codex'?await createCodexRuntime(base):provider==='claude'?await createClaudeRuntime(base):await createDshRuntime({...base,environment:env,signal:AbortSignal.timeout(10_000),dsh:{home:path.join(root,'dsh'),profile:'crossnode',provider:'deepseek-official',patches:[]}});
  t.after(async()=>{
    await runtime.close();
    assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-question-'));
    await fs.rm(root,{recursive:true});
  });
  return {runtime,read:async()=>(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

for (const provider of ['codex','claude','dsh'] as const) {
  test(`${provider} returns native choices and typed answers without execution approval`,{timeout:15_000},async t=>{
    const f=await fixture(t,provider);let calls=0;
    const nativeUserInput:NativeUserInputHandler=async request=>{
      calls++;assert.equal(request.questions.length,2);
      assert.equal(request.questions[0].multi_select,provider!=='codex');
      return [{id:request.questions[0].id,selected:provider==='codex'?['A']:['A','B']},{id:request.questions[1].id,selected:[],custom:'My name'}];
    };
    // The same callback must work in a reused process, without a native permission handler.
    for(let i=0;i<2;i++)assert.equal((await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput})).status,'completed');
    assert.equal(calls,2);
    const log=await f.read();
    const answers=provider==='claude'?log.filter(m=>m.type==='control_response').map(m=>m.response.response):log.filter(m=>String(m.id).startsWith('ask-')).map(m=>m.result);
    assert.equal(answers.length,2);
    if(provider==='codex'){
      assert.deepEqual(answers[0],{answers:{choice:{answers:['A']},text:{answers:['My name']}}});
      assert.equal(log.find(m=>m.method==='thread/start').params.config['features.default_mode_request_user_input'],true);
    }
    if(provider==='claude'){
      assert.equal(answers[0].behavior,'allow');
      assert.deepEqual(answers[0].updatedInput.answers,{'Which features?':'A, B','What is the name?':'My name'});
      assert.equal(answers[0].updatedInput.questions.length,2);
    }
    if(provider==='dsh')assert.deepEqual(answers[0],{answers:[{id:'choice',selected:['A','B']},{id:'text',selected:[],custom:'My name'}]});
  });

  test(`${provider} turn cancellation aborts its question without fabricating an answer`,{timeout:15_000},async t=>{
    const f=await fixture(t,provider),abort=new AbortController();
    let ready!:()=>void,questionSignal:AbortSignal|undefined;
    const asked=new Promise<void>(resolve=>{ready=resolve;});
    const nativeUserInput:NativeUserInputHandler=async (_request,signal)=>{
      questionSignal=signal;ready();
      return await new Promise((_,reject)=>signal!.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));
    };
    const pending=f.runtime.prompt({prompt:'ask',signal:abort.signal,emit:()=>{},nativeUserInput});
    const failed=assert.rejects(pending);
    await asked;abort.abort();await failed;
    assert.equal(questionSignal?.aborted,true);
    assert.equal((await f.read()).some(m=>String(m.id).startsWith('ask-')&&m.result?.answers),false);
  });
}

for (const provider of ['codex','claude','dsh'] as const) {
  test(`${provider} native question cancellation releases the handler while the turn finishes`,{timeout:10_000},async t=>{
    const f=await fixture(t,provider,{NATIVE_CANCEL:'yes'});let signal:AbortSignal|undefined;
    await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async (_request,value)=>{
      signal=value;
      return await new Promise((_,reject)=>value!.addEventListener('abort',()=>reject(new Error('native cancelled')),{once:true}));
    }});
    assert.equal(signal?.aborted,true);
    assert.equal((await f.read()).some(m=>m.result?.answers || m.response?.response?.behavior==='allow'),false);
  });
}

test('Codex rejects a request from another thread before showing a question',async t=>{
  const f=await fixture(t,'codex',{STALE:'yes'});let calls=0;
  await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async()=>{calls++;return [];}});
  assert.equal(calls,0);assert.ok((await f.read()).find(m=>m.id==='ask-1').error);
});

test('DSH public SDK questions use the original question ids and explicitly opt in at initialize',async t=>{
  const f=await fixture(t,'dsh',{DSH_NATIVE:'yes'});let calls=0;
  for(let i=0;i<2;i++)await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async request=>{
    calls++;return request.questions.map(q=>({id:q.id,selected:[],custom:'native answer'}));
  }});
  const log=await f.read();
  assert.deepEqual(log.find(row=>row.method==='initialize').params.capabilities,{userQuestions:true});
  assert.equal(calls,2);
  assert.deepEqual(log.filter(row=>String(row.id).startsWith('ask-')).map(row=>row.result),[
    {answers:[{id:'choice',selected:[],custom:'native answer'},{id:'text',selected:[],custom:'native answer'}]},
    {answers:[{id:'choice',selected:[],custom:'native answer'},{id:'text',selected:[],custom:'native answer'}]},
  ]);
});

test('DSH public SDK dismissal returns cancelled without inventing an answer',async t=>{
  const f=await fixture(t,'dsh',{DSH_NATIVE:'yes'});
  await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async()=>{
    throw Object.assign(new Error('dismissed'),{code:'CANCELLED'});
  }});
  assert.deepEqual((await f.read()).find(row=>row.id==='ask-1').result,{cancelled:true});
});

test('DSH public SDK cancellation abandons the handler and never submits a late answer',async t=>{
  const f=await fixture(t,'dsh',{DSH_NATIVE:'yes',NATIVE_CANCEL:'yes'});let signal:AbortSignal|undefined;
  await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async(_request,value)=>{
    signal=value;
    return await new Promise(resolve=>value!.addEventListener('abort',()=>resolve([{id:'choice',selected:['A']}]),{once:true}));
  }});
  assert.equal(signal?.aborted,true);
  assert.equal((await f.read()).some(row=>row.id==='ask-1'),false);
});

test('DSH public SDK foreign question is rejected before displaying it',async t=>{
  const f=await fixture(t,'dsh',{DSH_NATIVE:'yes',STALE:'yes'});let calls=0;
  await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async()=>{calls++;return [];}});
  assert.equal(calls,0);assert.ok((await f.read()).find(row=>row.id==='ask-1').error);
});

test('DSH question cancellation belongs to its original session even when request ids match',async t=>{
  const f=await fixture(t,'dsh',{DSH_NATIVE:'yes',SIBLING_CANCEL:'yes'});let aborted=false;
  await f.runtime.prompt({prompt:'ask',signal:AbortSignal.timeout(5000),emit:()=>{},nativeUserInput:async(request,signal)=>{
    await new Promise(resolve=>setTimeout(resolve,50));aborted=signal!.aborted;
    return request.questions.map(q=>({id:q.id,selected:[],custom:'answer'}));
  }});
  assert.equal(aborted,false);assert.equal((await f.read()).filter(row=>row.id==='ask-1'&&row.result?.answers).length,1);
});

test('question broker preserves answers and cancellation and uses a separate hidden tool',async()=>{
  const requests:any[]=[];let cancelled=false;
  const bridge={call:async(...args:any[])=>{requests.push(args);return {data:cancelled?{status:'cancelled'}:{status:'succeeded',result:{answers:[{id:'x',selected:[],custom:'typed'}]}}};}} as unknown as BridgeClient;
  const ask=nativeUserInputBroker(bridge,'claude','local',new AbortController().signal);
  const request={request_id:'wire-1',tool_name:'AskUserQuestion',questions:[{id:'x',question:'Name?',multi_select:false,allow_custom:true,secret:false}]};
  assert.deepEqual(await ask(request),[{id:'x',selected:[],custom:'typed'}]);
  assert.equal(requests[0][0],'agent_user_input');
  cancelled=true;await assert.rejects(ask(request),{code:'CANCELLED'});
});

test('restricted Claude and DSH keep native question tools available without filesystem permissions',async()=>{
  const args=claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),webSearch:'disabled',nativeControls:{provider:'claude',permission_mode:'crossnode_read_only'}}).args;
  assert.equal(args[args.indexOf('--tools')+1],'AskUserQuestion,TodoWrite,TaskCreate,TaskUpdate,TaskList,TaskGet,ToolSearch');
  assert.ok(args.includes('--permission-prompt-tool=stdio'));
  const listeners:any={},tools={guard(fn:any){this.check=fn;},check:undefined as any,schemas:()=>[{name:'mcp__crossnode__workspace_info'},{name:'ask_user_question'}]};
  // The executor guard itself, rather than a text assertion, permits only the added information tool.
  const plugin=await import('data:text/javascript,'+encodeURIComponent(dshGuardSourceForMode(false)));
  plugin.apply({get:(name:string)=>name==='tools'?tools:name==='loader'?{await:()=>new Promise(()=>{})}:undefined,on:(name:string,listener:any)=>{listeners[name]=listener;},provide:()=>{}});
  assert.equal(tools.check({name:'ask_user_question'}),undefined);
  assert.equal(typeof tools.check({name:'bash'}),'string');
  assert.equal(await listeners['agent/pre-step']({},async()=> 'continued'),'continued');
});
