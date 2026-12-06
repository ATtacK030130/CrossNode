// Installed official SDK + Cordis middleware acceptance; fake Agent/LLM services,
// no model calls or user's persisted sessions. Pass an absolute installed CLI bin.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PassThrough } from 'node:stream';
import { dshControlsPluginSource, resolveDshControlModules } from '../../packages/agent-host/src/dsh-session-controls.ts';

const bin=path.resolve(process.argv[2]);
const require=createRequire(bin), modules=resolveDshControlModules(process.execPath,[bin]);
assert.ok(modules?.nativePermissions);
const {Context}=await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
const {JsonRpcLineTransport}=await import(pathToFileURL(modules.protocol).href);
const directory=await fs.mkdtemp(path.resolve('.scratch/dsh-public-interactions-'));
const ctx=new Context();
const input=new PassThrough(),output=new PassThrough();
const client=new JsonRpcLineTransport(output,input);
const calls:Array<{method:string;params:any}>=[],events:any[]=[];
let questionMode='answer', cancelled=false;
client.onRequest(async(method:string,params:any)=>{
  calls.push({method,params});
  if(method==='approval/request')return{outcome:'allowed-once'};
  if(method==='user-question/ask'||method==='crossnode/userInput'){
    if(questionMode==='cancel')return{cancelled:true};
    if(questionMode==='wait')return await new Promise(resolve=>setTimeout(()=>resolve({answers:[{id:'q',selected:['A']}]}),100));
    return{answers:[{id:'q',selected:['A']}]};
  }
  throw Error('unexpected:'+method);
});
client.onNotification((method:string,params:any)=>{events.push({method,params});if(method==='user-question.cancelled')cancelled=true;});
client.start();
const agents=new Map<string,any>();
const makeAgent=(id:string)=>({id,session:{id,header:{origin:'root'} as {origin:string;parentSession?:string},seq:0,append(){}},status:'idle',followup(){},model:{current:()=>({}),select(){}},ctx,options:{}});
const agentService={get:(id:string)=>agents.get(id),create:async(params:any)=>{const agent=makeAgent(params.sessionId);agents.set(params.sessionId,agent);return{agent,dispose:async()=>{}};}};
ctx.provide('agents',agentService);
ctx.provide('llm',{listProviders:()=>[{id:'fixture'}],resolveCallConfig:async()=>({})});
ctx.provide('systemPrompt',{section(){}});
ctx.provide('compaction',{compactNow:async()=>null});
ctx.provide('workingDirectory',{});
ctx.provide('subagents',{waitForChildren:async()=>false,interrupt:async()=>{},drainDescendants:async()=>{}});
const plugin=path.join(directory,'controls.mjs');
await fs.writeFile(plugin,dshControlsPluginSource(modules,true));
const questions=[{id:'q',question:'Choose',options:[{label:'A'}]}];
try{
  (await import(pathToFileURL(plugin).href)).apply(ctx,{input,output,exit:()=>{}});
  await client.request('initialize',{cwd:directory,provider:'fixture',model:'fixture',approvalRequests:true,capabilities:{userQuestions:true}});
  await client.request('crossnode/setMode',{sessionId:'root',mode:'default'});
  await client.request('crossnode/setPermissions',{sessionId:'root',sandbox_mode:'workspace-write',approval_policy:'ask'});
  await client.request('session/prompt',{sessionId:'root',contentBlocks:[{type:'text',text:'fixture'}]});
  const agent=agents.get('root');
  const question=()=>ctx.waterfall('user-questions/request',{agent,questions},()=>{throw Error('unanswered');});
  assert.deepEqual(await question(),{answers:[{id:'q',selected:['A']}]});
  assert.equal(calls.length,1);assert.equal(calls[0].method,'user-question/ask');
  questionMode='cancel';await assert.rejects(question(),{code:'ASK_CANCELLED'});
  const abort=new AbortController();questionMode='wait';
  const pending=ctx.waterfall('user-questions/request',{agent,questions,signal:abort.signal},()=>{throw Error('unanswered');});
  const aborted=assert.rejects(pending,{code:'ASK_ABORTED'});
  await new Promise(resolve=>setTimeout(resolve,10));abort.abort();await aborted;
  await new Promise(resolve=>setImmediate(resolve));assert.equal(cancelled,true);
  questionMode='answer';
  // The public server sees root ownership after its own prompt path, and the
  // adapter preserves tool details without replacing its approval middleware.
  ctx.emit('session/event',agent.session,{type:'tool/call',data:{callId:'call-1',name:'pwsh',arguments:'{"command":"fixture"}'}});
  assert.equal(await ctx.waterfall('approval/request',{agent,toolName:'pwsh',callId:'call-1',reason:'requested'},()=> 'unavailable'),'allowed-once');
  const approval=calls.find(call=>call.method==='approval/request')!;
  assert.deepEqual(approval.params.crossnodeToolCall,{name:'pwsh',arguments:'{"command":"fixture"}'});
  assert.equal(calls.filter(call=>call.method==='crossnode/nativeApproval').length,0);
  // This SDK does not directly own child question agents; middleware falls
  // through to the existing bridge rather than swallowing the question.
  const child=makeAgent('child');child.session.header={origin:'subagent',parentSession:'root'};agents.set('child',child);
  ctx.emit('session/event',child.session,{type:'turn/start',data:{}});
  assert.deepEqual(await ctx.waterfall('user-questions/request',{agent:child,questions},()=>{throw Error('unanswered');}),{answers:[{id:'q',selected:['A']}]});
  assert.equal(calls.filter(call=>call.method==='crossnode/userInput').length,1);
  assert.ok(events.some(event=>event.method==='crossnode/subagent'&&event.params.status==='waiting_input'));
  console.log(JSON.stringify({official_server:modules.server,model_calls:0,root_native_question:true,native_dismissal:true,native_cancellation:true,
    native_approval_once:true,approval_details_preserved:true,child_fallback_once:true,question_requests:calls.filter(call=>call.method==='user-question/ask').length}));
}finally{client.close();await ctx.fiber.dispose();input.destroy();output.destroy();}
