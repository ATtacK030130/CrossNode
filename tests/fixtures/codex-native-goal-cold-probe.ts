/** Real Codex App Server goal lifecycle with an isolated home and loopback
 * Responses. Does not inspect user history/credentials or call a real model. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer,type ServerResponse} from 'node:http';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const root=path.resolve('.scratch/codex-native-goal-cold-20261113');await fs.mkdir(root,{recursive:true});
const directory=await fs.mkdtemp(path.join(root,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n');
const events:any[]=[],requests:any[]=[],report:Record<string,any>={directory,external_model_calls:0,user_credentials_used:false};
const calls:Array<{input:any;response:ServerResponse;complete(value:{text?:string;tool?:{name:string;arguments:unknown}}):void}>=[];
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(predicate:()=>boolean,label:string,ms=8000){const end=Date.now()+ms;while(!predicate()){if(Date.now()>end)throw Error('Fixture timeout: '+label);await delay(15);}}
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
  let text='';for await(const chunk of req)text+=chunk;const input=JSON.parse(text);const index=calls.length;
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});let sequence=0;
  const send=(event:any)=>res.write('data: '+JSON.stringify({...event,sequence_number:sequence++})+'\n\n');
  const base={id:'resp_cold_'+index,object:'response',created_at:1,model:input.model,status:'in_progress',output:[]};
  send({type:'response.created',response:base});
  calls.push({input,response:res,complete(value){
    const item=value.tool?{id:'fc_cold_'+index,type:'function_call',call_id:'call_cold_'+index,name:value.tool.name,arguments:JSON.stringify(value.tool.arguments),status:'completed'}:
      {id:'msg_cold_'+index,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:value.text??'Fixture completed.',annotations:[]}]};
    send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});
    send({type:'response.completed',response:{...base,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
  }});
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port;
const args=['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Loopback fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,
  '-c','model_context_window=32768','-c','model="fixture-model"','app-server','--listen','stdio://'];
let count=0;
async function client(){
  const instance=++count,child=spawn(executable,args,{cwd:directory,env:{...agentEnvironment([]),CODEX_HOME:home},windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('exit',()=>resolve()));let sequence=0,buffer='';
  const pending=new Map<number,{yes(value:any):void;no(reason:Error):void;timer:NodeJS.Timeout}>();
  child.stderr.on('data',()=>{});
  child.stdout.on('data',bytes=>{buffer+=bytes;for(;;){const end=buffer.indexOf('\n');if(end<0)break;const frame=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
    events.push({index:events.length,instance,at:Date.now(),...frame});const entry=pending.get(frame.id);
    if(entry){pending.delete(frame.id);clearTimeout(entry.timer);if(frame.error)entry.no(Object.assign(Error(frame.error.message),{rpcError:frame.error}));else entry.yes(frame.result);}
    else if(frame.id!==undefined&&frame.method)child.stdin.write(JSON.stringify(frame.method==='currentTime/read'?{id:frame.id,result:{currentTimeAt:Math.floor(Date.now()/1000)}}:{id:frame.id,error:{code:-32601,message:'Fixture request is unsupported'}})+'\n');
  }});
  child.once('exit',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.no(Error('Fixture exited'));}pending.clear();});
  const request=(method:string,params:unknown)=>new Promise<any>((yes,no)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);no(Error('Fixture RPC timeout: '+method));},10000);pending.set(id,{yes,no,timer});requests.push({instance,id,method,params});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
  await request('initialize',{clientInfo:{name:'crossnode_goal_cold_probe',version:'1'},capabilities:{experimentalApi:true}});child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
  return{instance,request,close:async()=>{child.stdin.end();const timer=setTimeout(()=>child.kill(),800);try{await closed;}finally{clearTimeout(timer);child.stdout.destroy();child.stderr.destroy();child.stdin.destroy();}}};
}
let cli:Awaited<ReturnType<typeof client>>|undefined;
const lastTurn=(thread:string)=>events.findLast(e=>e.instance===cli!.instance&&e.method==='turn/started'&&e.params?.threadId===thread)?.params.turn.id;
const terminal=(thread:string,turn:string)=>events.findLast(e=>e.instance===cli!.instance&&e.method==='turn/completed'&&e.params?.threadId===thread&&e.params.turn.id===turn);
async function interrupt(thread:string){const turn=lastTurn(thread);assert.ok(turn);await cli!.request('turn/interrupt',{threadId:thread,turnId:turn});await until(()=>!!terminal(thread,turn),'interrupted turn');assert.equal(terminal(thread,turn)?.params.turn.status,'interrupted');}
async function attempt(method:string,params:unknown){try{return{ok:true,result:await cli!.request(method,params)};}catch(error){return{ok:false,error:(error as any).rpcError??{message:String(error)}};}}
async function startThread(){return(await cli!.request('thread/start',{model:'fixture-model',cwd:directory,approvalPolicy:'never',sandbox:'read-only'})).thread.id as string;}
async function seed(thread:string,text:string){const before=calls.length;const result=await cli!.request('turn/start',{threadId:thread,input:[{type:'text',text,text_elements:[]}]});await until(()=>calls.length>before,'seed request');calls[before].complete({text:'Retained context marker '+text});await until(()=>!!terminal(thread,result.turn.id),'seed terminal');}
try{
  report.version=(await promisify(execFile)(executable,['--version'],{windowsHide:true,env:agentEnvironment([])})).stdout.trim();
  cli=await client();const stored:Array<{thread:string;origin:'automatic'|'user'}>=[];
  for(const origin of ['automatic','user'] as const){
    const thread=await startThread();await seed(thread,'seed-'+origin);const before=calls.length,eventStart=events.length;
    const active=await cli.request('thread/goal/set',{threadId:thread,objective:'Complete isolated '+origin+' goal.',status:'active',origin:'user',tokenBudget:1000});
    await until(()=>calls.length>before,'goal automatic first turn');const turn=lastTurn(thread);
    stored.push({thread,origin});
    report.first_goal_inputs??=[];report.first_goal_inputs.push({origin,thread,turn,goal:active.goal,
      user_items:events.slice(eventStart).filter(e=>e.params?.item?.type==='userMessage').map(e=>({method:e.method,item:e.params.item,turnId:e.params.turnId})),
      input_excerpt:calls[before].input.input.filter((item:any)=>item.role==='user').map((item:any)=>item.content),
      event_methods:events.slice(eventStart).filter(e=>e.method).map(e=>({method:e.method,turnId:e.params?.turnId??e.params?.turn?.id??null}))});
    await interrupt(thread);assert.equal((await cli.request('thread/goal/get',{threadId:thread})).goal.status,'active');
  }
  await cli.close();cli=undefined;
  const coldBefore=calls.length;cli=await client();report.cold_loaded_before=await cli.request('thread/loaded/list',{});report.cold=[];
  for(const {thread,origin} of stored){
    const before=calls.length,eventStart=events.length;
    const get=await attempt('thread/goal/get',{threadId:thread});
    const paused=await attempt('thread/goal/set',{threadId:thread,status:'paused',origin});
    const after=await attempt('thread/goal/get',{threadId:thread});await delay(400);
    report.cold.push({thread,origin,get,paused,after,model_requests:calls.length-before,
      methods:events.slice(eventStart).filter(e=>e.method).map(e=>e.method)});
  }
  report.cold_loaded_after=await cli.request('thread/loaded/list',{});report.cold_model_requests=calls.length-coldBefore;
  // Only resume if cold paused succeeded; a failed cold method must not be
  // turned into an accidental execution while investigating this boundary.
  const resumable=report.cold.find((row:any)=>row.paused.ok&&row.after.result?.goal?.status==='paused');
  if(resumable){
    const before=calls.length;const reply=await cli.request('thread/resume',{threadId:resumable.thread,excludeTurns:true,cwd:directory,model:'fixture-model',approvalPolicy:'never',sandbox:'read-only'});await delay(400);
    report.paused_resume={same_thread:reply.thread.id===resumable.thread,model_requests:calls.length-before};assert.equal(calls.length,before);
    const result=await cli.request('turn/start',{threadId:resumable.thread,input:[{type:'text',text:'Ordinary explicit input after paused recovery.',text_elements:[]}]});
    await until(()=>calls.length>before,'ordinary input');report.paused_resume.retained_context=JSON.stringify(calls[before].input.input).includes('Retained context marker');calls[before].complete({text:'Ordinary input completed.'});
    await until(()=>!!terminal(resumable.thread,result.turn.id),'ordinary terminal');await delay(400);report.paused_resume.ordinary_requests=calls.length-before;
  }
  const completedThread=await startThread();const before=calls.length,eventStart=events.length;
  await cli.request('thread/goal/set',{threadId:completedThread,objective:'Complete the final isolated fixture.',status:'active',origin:'user'});
  await until(()=>calls.length>before,'completion model request');const goalTurn=lastTurn(completedThread);
  const updateTool=calls[before].input.tools.find((tool:any)=>tool.name==='update_goal');assert.ok(updateTool);report.update_goal_tool=updateTool;
  calls[before].complete({tool:{name:'update_goal',arguments:{status:'complete'}}});
  await until(()=>calls.length>before+1,'post goal-tool assistant reply');
  report.complete_before_final=await cli.request('thread/goal/get',{threadId:completedThread});assert.equal(report.complete_before_final.goal.status,'complete');
  report.complete_tool_output=calls[before+1].input.input.filter((item:any)=>item.type==='function_call_output');
  calls[before+1].complete({text:'The fixture goal is complete.'});await until(()=>!!terminal(completedThread,goalTurn),'completed goal turn');await delay(400);
  report.native_completion={thread:completedThread,turn:goalTurn,model_requests:calls.length-before,goal:await cli.request('thread/goal/get',{threadId:completedThread}),
    events:events.slice(eventStart).filter(e=>e.method).map(e=>({index:e.index,method:e.method,turnId:e.params?.turnId??e.params?.turn?.id??null,status:e.params?.goal?.status??e.params?.turn?.status??null,itemType:e.params?.item?.type??null}))};
  assert.equal(report.native_completion.model_requests,2);assert.equal(terminal(completedThread,goalTurn)?.params.turn.status,'completed');
  const boundaryThread=await startThread();const maxBefore=calls.length;
  report.objective_4001=await attempt('thread/goal/set',{threadId:boundaryThread,objective:'x'.repeat(4001),status:'paused',origin:'user'});report.objective_limit_requests=calls.length-maxBefore;
  report.passed=true;
}catch(error){report.error=error instanceof Error?error.message:String(error);process.exitCode=1;}
finally{
  await cli?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  report.loopback_requests=calls.length;
  await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));
  await fs.writeFile(path.join(directory,'events.json'),JSON.stringify(events,null,2));
  await fs.writeFile(path.join(directory,'wire.json'),JSON.stringify(requests,null,2));
  await fs.writeFile(path.join(directory,'requests.json'),JSON.stringify(calls.map(call=>call.input),null,2));
  console.log(JSON.stringify({directory,version:report.version,passed:report.passed,error:report.error,cold:report.cold?.map((row:any)=>({origin:row.origin,get:row.get,paused:row.paused,after:row.after,model_requests:row.model_requests})),cold_model_requests:report.cold_model_requests,paused_resume:report.paused_resume,native_completion:report.native_completion,objective_4001:report.objective_4001}));
}
