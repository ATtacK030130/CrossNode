/** Production adapter goal input preparation with a real Codex CLI and local
 * simulated Responses. Credentials/history belong only to this fixture. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createCodexRuntime,type CodexRuntime} from '../../packages/agent-host/src/codex.ts';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';
import {testPng} from './png.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const root=path.resolve('.scratch/codex-native-goal-adapter-input-20261113');await fs.mkdir(root,{recursive:true});
const directory=await fs.mkdtemp(path.join(root,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n');
const objective='Inspect the isolated fixture image.',prompt=objective+'\nCROSSNODE_COMPILED_PERMISSION_AND_EXTENSION_CONTEXT';
const png=testPng(),imageUrl='data:image/png;base64,'+png.toString('base64');
const report:Record<string,any>={directory,external_model_calls:0,user_credentials_used:false,passed:false};
const requests:any[]=[],events:Record<string,any>[]=[];
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
  let raw='';for await(const bytes of req)raw+=bytes;const input=JSON.parse(raw),index=requests.length;requests.push(input);
  res.writeHead(200,{'content-type':'text/event-stream'});let sequence=0;
  const send=(value:any)=>res.write('data: '+JSON.stringify({...value,sequence_number:sequence++})+'\n\n');
  const base={id:'resp_adapter_input_'+index,object:'response',created_at:1,model:input.model,status:'in_progress',output:[]};send({type:'response.created',response:base});
  const item=index===0?{id:'fc_adapter_input',type:'function_call',call_id:'call_adapter_input',name:'update_goal',arguments:JSON.stringify({status:'complete'}),status:'completed'}:
    {id:'msg_adapter_input',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Fixture input and image retained.',annotations:[]}]};
  send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});
  send({type:'response.completed',response:{...base,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as {port:number}).port;
let runtime:CodexRuntime|undefined;
try{
  report.version=(await promisify(execFile)(executable,['--version'],{windowsHide:true,env:agentEnvironment([])})).stdout.trim();
  const signal=AbortSignal.timeout(30000);
  runtime=await createCodexRuntime({executable,cwd:directory,model:'fixture-model',env:{...agentEnvironment([]),CODEX_HOME:home},signal,
    nativeControls:{provider:'codex',permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'},
    executableArgs:['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Loopback",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,'-c','features.remote_plugin=false']});
  const nativeId=runtime.sessionId;let submissions=0;
  const result=await runtime.prompt({nativeGoal:objective,nativeGoalId:'host-input-goal',nativeInputId:'host-input-execution',prompt,signal,
    images:[{mime_type:'image/png',image_base64:png.toString('base64'),bytes:png.length,sha256:'sha256:'+createHash('sha256').update(png).digest('hex')}],onSubmissionStarted:()=>submissions++,emit:event=>events.push(event)});
  assert.equal(result.status,'completed');assert.equal(result.native_goal_result?.goal_status,'complete');assert.equal(runtime.sessionId,nativeId);
  assert.equal(requests.length,2);assert.equal(submissions,1);
  const items=requests[0].input.filter((item:any)=>Array.isArray(item.content)&&item.content.some((part:any)=>part.type==='input_text'&&part.text===prompt));
  assert.equal(items.length,1);assert.equal(items[0].content.filter((part:any)=>part.type==='input_image'&&part.image_url===imageUrl).length,1);
  assert.equal(items[0].id,'msg_crossnode_host-input-execution');
  assert.ok(JSON.stringify(requests[0].input).includes('Native tools operate on the machine hosting this Agent.'));
  assert.ok(events.some(event=>event.method==='item/completed'&&event.params?.item?.text==='Fixture input and image retained.'));
  report.first_request={compiled_context_count:items.length,image_count:1,raw_item_id:items[0].id??null,developer_marker:true};
  report.submission_callbacks=submissions;report.same_thread=true;report.native_goal_result=result.native_goal_result;report.passed=true;
}catch(error){report.error=error instanceof Error?{message:error.message,stack:error.stack}:String(error);process.exitCode=1;}
finally{
  await runtime?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  report.loopback_requests=requests.length;await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(directory,'events.json'),JSON.stringify(events,null,2));await fs.writeFile(path.join(directory,'requests.json'),JSON.stringify(requests,null,2));console.log(JSON.stringify(report));
}
