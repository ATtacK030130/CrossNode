/** Production Codex runtime against actual official CLI, isolated home and
 * loopback-only Responses. No user account/history or external model calls. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer,type ServerResponse} from 'node:http';
import {createCodexRuntime,type CodexRuntime,type CodexTurnResult} from '../../packages/agent-host/src/codex.ts';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';
import type {BridgeClient} from '../../packages/mcp-bridge/src/client.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const root=path.resolve('.scratch/codex-native-goal-adapter-20261113');await fs.mkdir(root,{recursive:true});
const directory=await fs.mkdtemp(path.join(root,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n');
const report:Record<string,any>={directory,external_model_calls:0,user_credentials_used:false,passed:false};
const progress:Array<{stage:string;at:string;requests:number}>=[];
const mark=(stage:string)=>{progress.push({stage,at:new Date().toISOString(),requests:calls.length});writeFileSync(path.join(directory,'progress.json'),JSON.stringify(progress,null,2));};
const events:Array<{owner:string;event:Record<string,any>}>=[],bridgeCalls:Array<{tool:string;input:unknown;aborted:boolean}>=[];
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(predicate:()=>boolean,label:string,timeout=9000){const end=Date.now()+timeout;while(!predicate()){if(Date.now()>end)throw Error('Fixture timeout: '+label);await delay(15);}}
const calls:Array<{input:any;response:ServerResponse;complete(value:{text?:string;tool?:{name:string;arguments:unknown}}):void}>=[];
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
  let raw='';for await(const bytes of req)raw+=bytes;const input=JSON.parse(raw),index=calls.length;
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});let sequence=0;
  const send=(event:any)=>res.write('data: '+JSON.stringify({...event,sequence_number:sequence++})+'\n\n');
  const base={id:'resp_goal_adapter_'+index,object:'response',created_at:1,model:input.model,status:'in_progress',output:[]};send({type:'response.created',response:base});
  calls.push({input,response:res,complete(value){
    const item=value.tool?{id:'fc_goal_adapter_'+index,type:'function_call',call_id:'call_goal_adapter_'+index,name:value.tool.name,arguments:JSON.stringify(value.tool.arguments),status:'completed'}:
      {id:'msg_goal_adapter_'+index,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:value.text??'Fixture reply.',annotations:[]}]};
    send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});
    send({type:'response.completed',response:{...base,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
  }});
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port;
const flags=['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Loopback fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,
  '-c','model_context_window=32768','-c','model="fixture-a"','-c','model_reasoning_effort="medium"','-c','features.remote_plugin=false'];
const env={...agentEnvironment([]),CODEX_HOME:home};
const nativeControls={provider:'codex' as const,permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'};
const bridge={call:async(tool:string,input:unknown,options?:{signal?:AbortSignal})=>{bridgeCalls.push({tool,input,aborted:!!options?.signal?.aborted});return{workspace_id:'fixture',root:directory,execution_node:'local-fixture',status:'ready'};}} as unknown as BridgeClient;
const signal=AbortSignal.timeout(90000);
let runtime:CodexRuntime|undefined;
const create=(resume?:string)=>createCodexRuntime({executable,executableArgs:flags,cwd:directory,model:'fixture-a',reasoningEffort:'medium',nativeControls,env,bridge,signal,...(resume?{resume}:{}),
  stderr:b=>{if(process.env.CROSSNODE_FIXTURE_STDERR)process.stderr.write(b);}});
const emit=(owner:string)=>(event:Record<string,any>)=>events.push({owner,event});
const ownerEvents=(owner:string)=>events.filter(row=>row.owner===owner).map(row=>row.event);
async function ordinary(owner:string,mode:'default'|'plan'='default'){
  mark(owner+':start');
  const before=calls.length;const work=runtime!.prompt({prompt:'Explicit ordinary fixture '+owner,mode,signal,emit:emit(owner)});void work.catch(()=>{});
  await until(()=>calls.length>before,owner+' request');calls[before].complete({text:'Persistent adapter marker '+owner});const result=await work;
  assert.equal(result.status,'completed');await delay(250);assert.equal(calls.length-before,1);mark(owner+':settled');return result;
}
async function createRawActive(thread:string){
  const child=spawn(executable,[...flags,'app-server','--listen','stdio://'],{cwd:directory,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));let buffer='',sequence=0;
  const pending=new Map<number,{resolve(value:any):void;reject(error:Error):void;timer:NodeJS.Timeout}>();child.stderr.on('data',()=>{});
  child.stdout.on('data',bytes=>{buffer+=bytes;for(;;){const end=buffer.indexOf('\n');if(end<0)break;const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);const wait=pending.get(message.id);
    if(wait){pending.delete(message.id);clearTimeout(wait.timer);message.error?wait.reject(Error(message.error.message)):wait.resolve(message.result);}
    else if(message.id!==undefined&&message.method)child.stdin.write(JSON.stringify({id:message.id,error:{code:-32601,message:'Fixture unsupported request'}})+'\n');
  }});
  const rpc=(method:string,params:unknown)=>new Promise<any>((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('Raw fixture timeout '+method));},9000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
  try{
    await rpc('initialize',{clientInfo:{name:'crossnode_goal_crash_fixture',version:'1'},capabilities:{experimentalApi:true}});child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
    await rpc('thread/resume',{threadId:thread,excludeTurns:true,model:'fixture-a',cwd:directory,approvalPolicy:'never',sandbox:'read-only'});
    const before=calls.length;await rpc('thread/goal/set',{threadId:thread,objective:'Previously active fixture goal for cold restore.',status:'active',origin:'user'});
    await until(()=>calls.length>before,'raw active goal request');
    assert.equal((await rpc('thread/goal/get',{threadId:thread})).goal.status,'active');
  }finally{
    child.kill();await exited;for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Raw fixture closed'));}pending.clear();child.stdout.destroy();child.stderr.destroy();child.stdin.destroy();
  }
}
try{
  report.version=(await promisify(execFile)(executable,['--version'],{windowsHide:true,env:agentEnvironment([])})).stdout.trim();
  mark('runtime:create');runtime=await create();mark('runtime:ready');const thread=runtime.sessionId!;report.thread=thread;
  if(process.argv.includes('--stop-only')){
    report.mode='stop-only';let before=calls.length,settled=false;
    const run:Promise<CodexTurnResult>=runtime.prompt({nativeGoal:'Pause only automatic continuation.',nativeGoalId:'host-goal-pause-false',prompt:'Pause only automatic continuation.',signal,emit:emit('pause-false')});
    void run.then(()=>{settled=true;},()=>{settled=true;});await until(()=>calls.length>before,'pause without interrupt request');
    mark('pause-false:control-enter');await runtime.controlGoal('pause',signal,false);mark('pause-false:control-exit');
    await delay(100);assert.equal(settled,false,'Disabling automatic continuation must not cancel the in-flight reply');
    assert.equal(calls[before].response.writableEnded,false);
    calls[before].complete({text:'Current response completed after automatic continuation was paused.'});
    const paused:CodexTurnResult=await run;assert.equal(paused.native_goal_result?.goal_status,'paused');
    assert.ok(ownerEvents('pause-false').some(e=>e.method==='turn/completed'&&e.params.turn.status==='completed'));
    report.pause_without_interrupt={control_ack_before_reply:true,native_turn_completed:true,aggregate_status:paused.status};
    before=calls.length;
    const active:Promise<CodexTurnResult>=runtime.prompt({nativeGoal:'Persist paused on owned close.',nativeGoalId:'host-goal-close',prompt:'Persist paused on owned close.',signal,emit:emit('close-active')});
    let closeRejected=false;void active.catch(()=>{closeRejected=true;});await until(()=>calls.length>before,'active goal to close');
    mark('active-close:enter');const start=performance.now();await runtime.close();report.close_elapsed_ms=performance.now()-start;mark('active-close:exit');
    await active.catch(()=>{});assert.equal(closeRejected,true);runtime=undefined;
    const stoppedCalls=calls.length;runtime=await create(thread);await delay(350);assert.equal(calls.length,stoppedCalls,'Normal close disarms the goal before the next cold restore');
    await ordinary('ordinary-after-close');assert.equal(runtime.sessionId,thread);report.normal_close={active_goal_rejected:true,same_thread:true,automatic_restore_requests:0};
    report.loopback_requests=calls.length;report.passed=true;
  }else{
  await ordinary('plan-seed','plan');
  assert.equal(await runtime.configureTurn({model:'fixture-b',reasoningEffort:'high'},signal),true);
  let before=calls.length,settled=false;
  const goal=runtime.prompt({nativeGoal:'Finish the isolated adapter goal.',nativeGoalId:'host-goal-complete',prompt:'Finish the isolated adapter goal.',signal,emit:emit('complete-goal')});
  void goal.then(()=>{settled=true;},()=>{settled=true;});
  await until(()=>calls.length>before,'native goal first request');
  const first=calls[before].input;
  assert.equal(first.model,'fixture-b');assert.equal(first.reasoning?.effort,'high');
  assert.ok(JSON.stringify(first.input).includes('Native tools operate on the machine hosting this Agent.'),'Production developer instructions remain in the automatic goal request');
  const tool=first.tools.find((row:any)=>row.name==='crossnode_workspace_info');assert.ok(tool,'Crossnode dynamic tools remain bound to the goal runtime');
  calls[before].complete({tool:{name:tool.name,arguments:{}}});
  await until(()=>calls.length>before+1,'tool response continuation');assert.equal(bridgeCalls.length,1);assert.equal(bridgeCalls[0].tool,'workspace_info');assert.equal(bridgeCalls[0].aborted,false);
  calls[before+1].complete({text:'First native goal iteration completed.'});
  await until(()=>calls.length>before+2,'next automatic goal iteration');assert.equal(settled,false);
  calls[before+2].complete({tool:{name:'update_goal',arguments:{status:'complete'}}});
  await until(()=>calls.length>before+3,'last response after native completion');
  await until(()=>ownerEvents('complete-goal').some(e=>e.method==='crossnode/nativeGoalState'&&e.params.goal?.status==='complete'),'goal completion metadata');
  assert.equal(settled,false,'Goal metadata cannot finish the Host while its last model response is active');
  calls[before+3].complete({text:'Final goal reply after completion marker.'});
  const finished=await goal;mark('goal:completed');assert.equal(finished.status,'completed');assert.equal(finished.native_goal_result?.goal_status,'complete');assert.equal(finished.native_goal_result?.iterations,2);assert.equal(runtime.sessionId,thread);assert.equal(runtime.alive,true);
  const completedEvents=ownerEvents('complete-goal');const results=completedEvents.filter(e=>e.method==='crossnode/nativeGoalResult');assert.equal(results.length,1);
  assert.ok(completedEvents.some(e=>e.params?.item?.text==='Final goal reply after completion marker.'));
  report.completion={iterations:finished.native_goal_result?.iterations,model_calls:calls.length-before,same_thread:true,bridge_calls:bridgeCalls.length,developer_marker:true,final_reply_retained:true,terminal_after_last_reply:completedEvents.findIndex(e=>e.method==='crossnode/nativeGoalResult')>completedEvents.findIndex(e=>e.params?.item?.text==='Final goal reply after completion marker.'),inference:{model:first.model,effort:first.reasoning?.effort}};
  for(const action of ['pause','clear'] as const){
    before=calls.length;const goalId='host-goal-'+action,objective='Isolated '+action+' lifecycle.';
    const run:Promise<CodexTurnResult>=runtime.prompt({nativeGoal:objective,nativeGoalId:goalId,prompt:objective,signal,emit:emit(action)});void run.catch(()=>{});
    await until(()=>calls.length>before,action+' request');mark(action+':control-start');await runtime.controlGoal(action,signal);mark(action+':control-settled');const result:CodexTurnResult=await run;mark(action+':goal-settled');
    assert.equal(result.status,'cancelled');assert.equal(result.native_goal_result?.goal_status,action==='pause'?'paused':'cleared');assert.equal(runtime.sessionId,thread);assert.equal(runtime.alive,true);
    assert.ok(ownerEvents(action).some(e=>e.method==='turn/completed'&&e.params.turn.status==='interrupted'));
    report[action]={result:result.native_goal_result,same_thread:true,requests:calls.length-before};
    if(action==='pause'){
      const resumeStart=calls.length;
      const resumed:Promise<CodexTurnResult>=runtime.prompt({nativeGoal:objective,nativeGoalId:goalId,nativeGoalAction:'resume',prompt:objective,signal,emit:emit('resume')});void resumed.catch(()=>{});
      await until(()=>calls.length>resumeStart,'resumed goal request');calls[resumeStart].complete({tool:{name:'update_goal',arguments:{status:'complete'}}});
      await until(()=>calls.length>resumeStart+1,'resumed goal final');calls[resumeStart+1].complete({text:'Resumed goal final reply.'});
      const resumedResult:CodexTurnResult=await resumed;assert.equal(resumedResult.status,'completed');assert.equal(resumedResult.native_goal_result?.goal_id,goalId);assert.equal(runtime.sessionId,thread);
      const initial=ownerEvents('pause').find(e=>e.method==='crossnode/nativeGoalState'&&e.params.goal)?.params.goal;
      const resumedState=ownerEvents('resume').find(e=>e.method==='crossnode/nativeGoalState'&&e.params.source==='resume')?.params.goal;
      assert.equal(resumedState?.createdAt,initial?.createdAt);report.resume={same_thread:true,same_goal_creation:true,requests:calls.length-resumeStart};mark('resume:goal-settled');
    }
    await ordinary('ordinary-after-'+action);assert.equal(runtime.sessionId,thread);
  }
  mark('runtime:close-enter');await runtime.close();mark('runtime:close-exit');runtime=undefined;
  mark('raw-active:create');await createRawActive(thread);mark('raw-active:killed');before=calls.length;
  mark('cold:restore-enter');runtime=await create(thread);mark('cold:restore-exit');assert.equal(runtime.sessionId,thread);await delay(400);assert.equal(calls.length,before,'Cold restore disarms a stored active goal before native resume');
  const cold=runtime.prompt({prompt:'Explicit ordinary input after cold restore.',signal,emit:emit('cold')});void cold.catch(()=>{});
  await until(()=>calls.length>before,'cold explicit input');assert.ok(JSON.stringify(calls[before].input.input).includes('Final goal reply after completion marker.'));
  calls[before].complete({text:'Cold ordinary continuation completed.'});assert.equal((await cold).status,'completed');mark('cold:ordinary-settled');await delay(350);assert.equal(calls.length-before,1);
  report.cold_restore={same_thread:true,automatic_requests:0,retained_context_marker:true,ordinary_requests:1};
  const closeBefore=calls.length;
  const closingGoal=runtime.prompt({nativeGoal:'Persist paused on owned close.',nativeGoalId:'host-goal-close',prompt:'Persist paused on owned close.',signal,emit:emit('close-active')});
  let closeRejected=false;void closingGoal.catch(()=>{closeRejected=true;});
  await until(()=>calls.length>closeBefore,'active goal to close');mark('active-close:enter');await runtime.close();mark('active-close:exit');await closingGoal.catch(()=>{});assert.equal(closeRejected,true);runtime=undefined;
  const stoppedCalls=calls.length;runtime=await create(thread);await delay(350);assert.equal(calls.length,stoppedCalls,'Normal close disarms the goal before the next cold restore');
  await ordinary('ordinary-after-close');assert.equal(runtime.sessionId,thread);report.normal_close={active_goal_rejected:true,same_thread:true,automatic_restore_requests:0};
  report.loopback_requests=calls.length;report.passed=true;
  }
}catch(error){report.error=error instanceof Error?{message:error.message,stack:error.stack}:String(error);process.exitCode=1;}
finally{
  mark('finally:runtime-close-enter');await runtime?.close();mark('finally:runtime-close-exit');server.closeAllConnections();mark('finally:server-close-enter');await new Promise<void>(resolve=>server.close(()=>resolve()));mark('finally:server-close-exit');
  report.loopback_requests=calls.length;await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));
  await fs.writeFile(path.join(directory,'events.json'),JSON.stringify(events,null,2));await fs.writeFile(path.join(directory,'requests.json'),JSON.stringify(calls.map(c=>c.input),null,2));
  console.log(JSON.stringify(report));
}
