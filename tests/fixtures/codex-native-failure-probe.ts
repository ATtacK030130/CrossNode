/** Official CLI + production adapter, independent home and loopback Responses.
 * No user credentials or external model calls. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createCodexRuntime,normalizeCodexEvent} from '../../packages/agent-host/src/codex.ts';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const baseDirectory=path.resolve('.scratch/codex-native-failure-20261113');await fs.mkdir(baseDirectory,{recursive:true});
const directory=await fs.mkdtemp(path.join(baseDirectory,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n');
const version=(await promisify(execFile)(executable,['--version'],{windowsHide:true,env:agentEnvironment([])})).stdout.trim();
let scenario:'unauthorized'|'bad-request'|'success'='unauthorized',calls=0;
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
  let bytes='';for await(const chunk of req)bytes+=chunk;
  const input=JSON.parse(bytes);calls++;
  if(scenario!=='success'){
    res.writeHead(scenario==='unauthorized'?401:400,{'content-type':'application/json'});
    res.end(JSON.stringify({error:{message:scenario==='unauthorized'?'Fixture authentication expired.':'Fixture model parameter rejected.',type:scenario==='unauthorized'?'authentication_error':'invalid_request_error',code:scenario==='unauthorized'?'invalid_api_key':'invalid_model'}}));return;
  }
  res.writeHead(200,{'content-type':'text/event-stream'});
  let sequence=0;const send=(event:unknown)=>res.write('data: '+JSON.stringify({...event as object,sequence_number:sequence++})+'\n\n');
  const response={id:'resp_fixture',object:'response',created_at:1,model:input.model,status:'in_progress',output:[]};
  const item={id:'msg_fixture',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Recovered fixture reply.',annotations:[]}]};
  send({type:'response.created',response});
  send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});
  send({type:'response.completed',response:{...response,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=(server.address() as {port:number}).port;
const frames:any[]=[],observations:any[]=[];
const signal=AbortSignal.timeout(45000);
let runtime:Awaited<ReturnType<typeof createCodexRuntime>>|undefined;
try{
  runtime=await createCodexRuntime({executable,cwd:directory,model:'fixture',env:{...agentEnvironment([]),CODEX_HOME:home},signal,
    executableArgs:['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,'-c','model_context_window=32768']});
  const nativeId=runtime.sessionId;
  for(const mode of ['unauthorized','bad-request','success'] as const){
    scenario=mode;frames.length=0;const count=calls,start=performance.now();
    const result=await runtime.prompt({prompt:'Isolated fixture input '+mode,signal,emit:frame=>frames.push(frame)});
    assert.equal(result.status,mode==='success'?'completed':'failed');assert.equal(runtime.sessionId,nativeId);
    const terminal=frames.findLast(frame=>frame.method==='turn/completed');assert.ok(terminal);
    const projected=normalizeCodexEvent(terminal);
    if(mode!=='success'){assert.ok('error' in projected&&projected.error);assert.match(projected.error.message,mode==='unauthorized'?/Fixture authentication expired/:/Fixture model parameter rejected/);assert.equal(projected.error.code,mode==='unauthorized'?'CODEX_AUTHENTICATION_FAILED':'CODEX_REQUEST_REJECTED');}
    else assert.ok(!('error' in projected)||!projected.error);
    observations.push({mode,native_status:terminal.params.turn.status,native_error_info:terminal.params.turn.error?.codexErrorInfo??null,
      projected_error:'error' in projected?projected.error??null:null,loopback_calls:calls-count,elapsed_ms:performance.now()-start});
  }
  const report={version,executable,directory,external_model_calls:0,user_credentials_used:false,same_native_thread:true,observations};
  await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await runtime?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
