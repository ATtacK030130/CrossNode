/** Actual App Server inject_items -> goal/set with text/image input. Isolated
 * home and loopback model; no user credentials or original conversations. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer,type ServerResponse} from 'node:http';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';
import {terminateOwned} from '../../packages/agent-host/src/owned-process.ts';
import {testPng} from './png.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const base=path.resolve('.scratch/codex-native-goal-input-20261113');await fs.mkdir(base,{recursive:true});
const directory=await fs.mkdtemp(path.join(base,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n');
const marker='CROSSNODE_FIXTURE_COMPILED_CONTEXT: project fixture; read-only permission; extension fixture; image attached.';
const image='data:image/png;base64,'+testPng().toString('base64');
const report:Record<string,any>={directory,external_model_calls:0,user_credentials_used:false,passed:false};
const events:any[]=[],wire:any[]=[],calls:Array<{input:any;response:ServerResponse;complete(tool?:boolean):void}>=[];
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(check:()=>boolean,label:string){const end=Date.now()+8000;while(!check()){if(Date.now()>end)throw Error('Fixture timeout '+label);await delay(15);}}
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
  let raw='';for await(const bytes of req)raw+=bytes;const input=JSON.parse(raw),index=calls.length;
  res.writeHead(200,{'content-type':'text/event-stream'});let sequence=0;
  const send=(v:any)=>res.write('data: '+JSON.stringify({...v,sequence_number:sequence++})+'\n\n');
  const response={id:'resp_goal_input_'+index,object:'response',created_at:1,model:input.model,status:'in_progress',output:[]};send({type:'response.created',response});
  calls.push({input,response:res,complete(tool){
    const item=tool?{id:'fc_goal_input_'+index,type:'function_call',call_id:'call_goal_input_'+index,name:'update_goal',arguments:JSON.stringify({status:'complete'}),status:'completed'}:
      {id:'msg_goal_input_'+index,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Fixture image and input checked.',annotations:[]}]};
    send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});
    send({type:'response.completed',response:{...response,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
  }});
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port;
const args=['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Loopback",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,
  '-c','model="fixture-model"','-c','features.remote_plugin=false','app-server','--listen','stdio://'];
const wrapper=process.platform==='win32'?path.resolve('dist/native/crossnode-agent-process.exe'):undefined;
const child=spawn(wrapper??executable,wrapper?['--stdio-agent',executable,...args]:args,{cwd:directory,env:{...agentEnvironment([]),CODEX_HOME:home},windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});
const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));let buffer='',sequence=0;
const pending=new Map<number,{resolve(v:any):void;reject(e:Error):void;timer:NodeJS.Timeout}>();child.stderr.on('data',()=>{});
child.stdout.on('data',bytes=>{buffer+=bytes;for(;;){const end=buffer.indexOf('\n');if(end<0)break;const frame=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);events.push(frame);const p=pending.get(frame.id);
  if(p){pending.delete(frame.id);clearTimeout(p.timer);frame.error?p.reject(Object.assign(Error(frame.error.message),{rpcError:frame.error})):p.resolve(frame.result);}
  else if(frame.id!==undefined&&frame.method)child.stdin.write(JSON.stringify({id:frame.id,error:{code:-32601,message:'Fixture does not handle this request'}})+'\n');
}});
const rpc=(method:string,params:unknown)=>new Promise<any>((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('Fixture RPC timeout '+method));},9000);pending.set(id,{resolve,reject,timer});wire.push({id,method,params});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
const attempt=async(method:string,params:unknown)=>{try{return{ok:true,result:await rpc(method,params)};}catch(e){return{ok:false,error:(e as any).rpcError??{message:String(e)}};}};
try{
  report.version=(await promisify(execFile)(executable,['--version'],{windowsHide:true,env:agentEnvironment([])})).stdout.trim();
  await rpc('initialize',{clientInfo:{name:'crossnode_goal_input_probe',version:'1'},capabilities:{experimentalApi:true}});child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');
  const thread=(await rpc('thread/start',{cwd:directory,model:'fixture-model',approvalPolicy:'never',sandbox:'read-only',developerInstructions:'GOAL_INPUT_DEVELOPER_MARKER'})).thread.id;
  report.thread=thread;
  const rawItem={type:'message',id:'msg_crossnode_fixture_goal_input',role:'user',content:[{type:'input_text',text:marker},{type:'input_image',image_url:image}]};
  report.inject=await rpc('thread/inject_items',{threadId:thread,items:[rawItem]});
  await delay(200);report.requests_before_goal=calls.length;assert.equal(calls.length,0);
  report.items_before_goal=await attempt('thread/items/list',{threadId:thread,limit:20,sortDirection:'desc'});
  report.read_state_before=await attempt('thread/read',{threadId:thread,includeTurns:false});
  await rpc('thread/goal/set',{threadId:thread,objective:'Review the injected fixture image and context.',status:'active',origin:'user'});
  await until(()=>calls.length===1,'first goal request');
  const matching=calls[0].input.input.filter((item:any)=>Array.isArray(item.content)&&item.content.some((v:any)=>v.type==='input_text'&&v.text===marker));
  assert.equal(matching.length,1);assert.equal(matching[0].content.filter((v:any)=>v.type==='input_image'&&v.image_url===image).length,1);
  assert.ok(JSON.stringify(calls[0].input.input).includes('GOAL_INPUT_DEVELOPER_MARKER'));
  report.first_request={compiled_context_count:matching.length,image_count:1,requested_item_id:rawItem.id,actual_item_id:matching[0].id??null,developer_marker:true};
  report.items_during_goal=await attempt('thread/items/list',{threadId:thread,limit:20,sortDirection:'desc'});
  calls[0].complete(true);await until(()=>calls.length===2,'goal final request');calls[1].complete();
  await until(()=>events.some(e=>e.method==='turn/completed'&&e.params.threadId===thread),'goal terminal');
  report.items_after_goal=await attempt('thread/items/list',{threadId:thread,limit:20,sortDirection:'desc'});
  report.goal=await rpc('thread/goal/get',{threadId:thread});assert.equal(report.goal.goal.status,'complete');
  report.inject_calls=wire.filter(r=>r.method==='thread/inject_items').length;report.goal_calls=wire.filter(r=>r.method==='thread/goal/set').length;
  report.native_user_items=events.filter(e=>e.params?.item?.type==='userMessage').map(e=>({method:e.method,turnId:e.params.turnId,item:e.params.item}));
  report.passed=true;
}catch(e){report.error=(e as any).rpcError??(e instanceof Error?{message:e.message,stack:e.stack}:String(e));process.exitCode=1;}
finally{
  await terminateOwned(child);await closed;for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Fixture closed'));}pending.clear();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  report.loopback_requests=calls.length;await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(directory,'events.json'),JSON.stringify(events,null,2));await fs.writeFile(path.join(directory,'wire.json'),JSON.stringify(wire,null,2));await fs.writeFile(path.join(directory,'requests.json'),JSON.stringify(calls.map(c=>c.input),null,2));
  const history=(v:any)=>({ok:v?.ok,items:v?.result?.data?.map((i:any)=>({turnId:i.turnId,type:i.item?.type,id:i.item?.id,has_marker:JSON.stringify(i).includes(marker)})),error:v?.error});
  console.log(JSON.stringify({directory,version:report.version,passed:report.passed,error:report.error,inject:report.inject,requests_before_goal:report.requests_before_goal,first_request:report.first_request,items_before:history(report.items_before_goal),items_after:history(report.items_after_goal),native_user_items:report.native_user_items,loopback_requests:report.loopback_requests}));
}
