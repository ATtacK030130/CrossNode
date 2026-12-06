// Actual official Codex subagent events, with only synthetic loopback model
// replies. This file never asks a real model or touches user conversations.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type ServerResponse } from 'node:http';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const root=path.resolve('.scratch/codex-subagent-activity-20261113');await fs.mkdir(root,{recursive:true});
const directory=await fs.mkdtemp(path.join(root,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n');
const report:any={directory,external_model_calls:0,user_tasks:0},events:any[]=[],requests:any[]=[];
const held:Array<{input:any,response:ServerResponse,complete:(text?:string,tool?:{name:string,args:any})=>void}>=[];
const wait=async(test:()=>boolean,label:string)=>{const end=Date.now()+10000;while(!test()){if(Date.now()>end)throw Error('Fixture wait: '+label);await new Promise(r=>setTimeout(r,10));}};
const server=createServer(async(req,res)=>{
 if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
 let raw='';for await(const b of req)raw+=b;const input=JSON.parse(raw);requests.push(input);
 res.writeHead(200,{'content-type':'text/event-stream'});let sequence=0;const number=requests.length;
 const send=(e:any)=>res.write('data: '+JSON.stringify({...e,sequence_number:sequence++})+'\n\n');
 const base={id:'resp_child_'+number,object:'response',created_at:1,status:'in_progress',model:input.model,output:[]};send({type:'response.created',response:base});
 held.push({input,response:res,complete(text='Fixture text.',tool){
   const item=tool?{id:'fc_child_'+number,type:'function_call',namespace:'multi_agent_v1',name:tool.name,arguments:JSON.stringify(tool.args),call_id:'call_child_'+number,status:'completed'}:{id:'msg_child_'+number,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};
   send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});send({type:'response.completed',response:{...base,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});res.end();
 }});
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
const child=spawn(executable,['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false}`,'-c','model="fixture-model"','-c','model_context_window=32768','app-server','--listen','stdio://'],{cwd:directory,env:{...agentEnvironment([]),CODEX_HOME:home},windowsHide:true,stdio:['pipe','pipe','pipe']});
const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.stderr.resume();
const send=(m:any)=>child.stdin.write(JSON.stringify(m)+'\n');let sequence=0,buffer='';const pending=new Map<number,{resolve(v:any):void;reject(e:any):void;timer:NodeJS.Timeout}>();
child.stdout.on('data',b=>{buffer+=b;for(;;){const end=buffer.indexOf('\n');if(end<0)break;let m:any;try{m=JSON.parse(buffer.slice(0,end));}catch{}buffer=buffer.slice(end+1);if(!m)continue;events.push(m);if(pending.has(m.id)){const p=pending.get(m.id)!;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(m.error):p.resolve(m.result);}else if(m.id!==undefined&&m.method){if(m.method==='currentTime/read')send({id:m.id,result:{currentTimeAt:Math.floor(Date.now()/1000)}});else send({id:m.id,error:{code:-32601,message:'Fixture request unsupported'}});}}});
const rpc=(method:string,params:any):Promise<any>=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' deadline'));},12000);pending.set(id,{resolve,reject,timer});send({id,method,params});});
const terminal=(id:string,turn:string)=>events.find(e=>e.method==='turn/completed'&&e.params.threadId===id&&e.params.turn.id===turn);
const text=(input:any)=>JSON.stringify(input.input);
let thread='',childThread='';
async function startTurn(prompt:string){return rpc('turn/start',{threadId:thread,input:[{type:'text',text:prompt,text_elements:[]}]});}
async function respondParentAfterTool(prior:number,marker:string){await wait(()=>held.slice(prior).some(h=>text(h.input).includes(marker)&&h.input.input.some((i:any)=>i.type==='function_call_output')),'parent tool result');const found=held.slice(prior).find(h=>text(h.input).includes(marker)&&h.input.input.some((i:any)=>i.type==='function_call_output'))!;found.complete('Parent fixture turn complete.');}
try{
 report.version=(await promisify(execFile)(executable,['--version'],{windowsHide:true})).stdout.trim();
 await rpc('initialize',{clientInfo:{name:'crossnode_subagent_fixture',version:'1'},capabilities:{experimentalApi:true}});send({method:'initialized'});
 thread=(await rpc('thread/start',{cwd:directory,model:'fixture-model',sandbox:'read-only',approvalPolicy:'never'})).thread.id;report.root_thread=thread;
 const first=await startTurn('ROOT_FIXTURE_SPAWN: use one isolated native child.');
 await wait(()=>held.length===1,'first loopback input');
 report.tool_namespace=held[0].input.tools.find((t:any)=>t.name==='multi_agent_v1');
 held[0].complete(undefined,{name:'spawn_agent',args:{message:'CHILD_FIXTURE_TASK: wait for fixture response.',fork_context:false}});
 await wait(()=>events.some(e=>e.params?.item?.type==='collabAgentToolCall'&&e.params.item.tool==='spawnAgent'&&e.params.item.receiverThreadIds.length),'native spawn receipt');
 const spawned=events.find(e=>e.params?.item?.type==='collabAgentToolCall'&&e.params.item.tool==='spawnAgent'&&e.params.item.receiverThreadIds.length);childThread=spawned.params.item.receiverThreadIds[0];report.child_thread=childThread;
 report.child_thread_started_observed=events.some(e=>e.method==='thread/started'&&e.params.thread.id===childThread);
 await wait(()=>held.some(h=>text(h.input).includes('CHILD_FIXTURE_TASK')&&!text(h.input).includes('ROOT_FIXTURE_SPAWN')),'native child model input');
 const childFirst=held.find(h=>text(h.input).includes('CHILD_FIXTURE_TASK')&&!text(h.input).includes('ROOT_FIXTURE_SPAWN'))!;assert.ok(childFirst);
 await respondParentAfterTool(1,'ROOT_FIXTURE_SPAWN');await wait(()=>!!terminal(thread,first.turn.id),'parent completed with child running');
 report.child_active_after_parent_completed=!events.some(e=>e.method==='turn/completed'&&e.params.threadId===childThread);
 childFirst.complete('CHILD_FIXTURE_DONE');await wait(()=>events.some(e=>e.method==='turn/completed'&&e.params.threadId===childThread),'child completed');
 const secondBefore=held.length;const second=await startTurn('ROOT_FIXTURE_INTERACT: reuse child.');
 await wait(()=>held.length>secondBefore,'root interaction request');held[secondBefore].complete(undefined,{name:'send_input',args:{target:childThread,message:'CHILD_FIXTURE_SECOND: isolated continuation.'}});
 await wait(()=>held.slice(secondBefore+1).some(h=>text(h.input).includes('CHILD_FIXTURE_SECOND')&&!text(h.input).includes('ROOT_FIXTURE_INTERACT')),'child second input');
 const childSecond=held.slice(secondBefore+1).find(h=>text(h.input).includes('CHILD_FIXTURE_SECOND')&&!text(h.input).includes('ROOT_FIXTURE_INTERACT'))!;
 await respondParentAfterTool(secondBefore+1,'ROOT_FIXTURE_INTERACT');await wait(()=>!!terminal(thread,second.turn.id),'parent interaction completed');
 const thirdBefore=held.length;const third=await startTurn('ROOT_FIXTURE_INTERRUPT: stop child work by native close.');
 await wait(()=>held.length>thirdBefore,'root close request');held[thirdBefore].complete(undefined,{name:'close_agent',args:{target:childThread}});
 await respondParentAfterTool(thirdBefore+1,'ROOT_FIXTURE_INTERRUPT');await wait(()=>!!terminal(thread,third.turn.id),'root close completed');
 report.child_second_stream_closed=childSecond.response.destroyed||childSecond.response.writableEnded;
 report.activities=events.filter(e=>['item/started','item/completed'].includes(e.method)&&e.params.item?.type==='subAgentActivity').map(e=>({method:e.method,threadId:e.params.threadId,turnId:e.params.turnId,item:e.params.item}));
 report.collab_events=events.filter(e=>['item/started','item/completed'].includes(e.method)&&e.params.item?.type==='collabAgentToolCall').map(e=>({method:e.method,threadId:e.params.threadId,item:e.params.item}));
 report.child_lifecycle=events.filter(e=>e.method==='thread/started'&&e.params.thread.id===childThread||['turn/started','turn/completed','thread/status/changed'].includes(e.method)&&e.params.threadId===childThread).map(e=>({method:e.method,source:e.params.thread?.source,parentThreadId:e.params.thread?.parentThreadId,turn:e.params.turn,status:e.params.status}));
 report.current_time_requests=events.filter(e=>e.method==='currentTime/read').map(e=>e.params);
 report.loopback_requests=requests.length;report.passed=true;
}catch(e:any){report.error=e.message??String(e);report.code=e.code;process.exitCode=1;}
finally{
 child.stdin.end();const timer=setTimeout(()=>child.kill(),500);await exited;clearTimeout(timer);for(const p of pending.values())clearTimeout(p.timer);child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();
 server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
 await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(directory,'events.json'),JSON.stringify(events,null,2));await fs.writeFile(path.join(directory,'requests.json'),JSON.stringify(requests,null,2));
 console.log(JSON.stringify({directory,passed:report.passed,error:report.error}));
}
