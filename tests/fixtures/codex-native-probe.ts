// Real installed Codex app-server against a loopback Responses fixture. No provider credentials or user threads.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import {createCodexRuntime} from '../../packages/agent-host/src/codex.ts';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';
const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const directory=await fs.mkdtemp(path.resolve('.scratch/codex-sdk-review-20261113/runtime-'));
const home=path.join(directory,'home');await fs.mkdir(home);
let calls=0;let firstStarted!:()=>void;const started=new Promise<void>(resolve=>firstStarted=resolve);
const server=createServer(async(req,res)=>{
 if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
 let bytes='';for await(const chunk of req)bytes+=chunk;const input=JSON.parse(bytes);assert.ok(Array.isArray(input.input));calls++;
 if(calls===3)assert.match(JSON.stringify(input.input),/Fixture completed\./,'cold resume must retain the preceding assistant context');
 res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
 let sequence=0;const send=(event:any)=>res.write('data: '+JSON.stringify({...event,sequence_number:sequence++})+'\n\n');
 const response={id:'resp_fixture_'+calls,object:'response',created_at:1,model:'fixture-model',status:'in_progress',output:[]};
 send({type:'response.created',response});
 if(calls===1){firstStarted();return;}
 const item={id:'msg_fixture_'+calls,type:'message',role:'assistant',status:'in_progress',content:[]};
 send({type:'response.output_item.added',output_index:0,item});
 send({type:'response.content_part.added',item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
 send({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'Fixture completed.'});
 const complete={...item,status:'completed',content:[{type:'output_text',text:'Fixture completed.',annotations:[]}]};
 send({type:'response.output_text.done',item_id:item.id,output_index:0,content_index:0,text:'Fixture completed.'});
 send({type:'response.content_part.done',item_id:item.id,output_index:0,content_index:0,part:complete.content[0]});
 send({type:'response.output_item.done',output_index:0,item:complete});
 send({type:'response.completed',response:{...response,status:'completed',output:[complete],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=(server.address() as {port:number}).port;
const options={executable,cwd:directory,model:'fixture-model',env:{...agentEnvironment([]),CODEX_HOME:home},
 executableArgs:['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Local fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false}`,'-c','model_context_window=32768'],
 signal:AbortSignal.timeout(60000),stderr:(b:Buffer)=>{if(process.env.CROSSNODE_FIXTURE_STDERR)process.stderr.write(b);}};
let runtime:Awaited<ReturnType<typeof createCodexRuntime>>|undefined;
const frames:any[]=[];const prompt={prompt:'Return fixture text.',signal:options.signal,emit:(e:any)=>frames.push(e)};
try {
 runtime=await createCodexRuntime(options);const id=runtime.sessionId;
 const turn=runtime.prompt(prompt);void turn.catch(()=>{});await started;
 const stop=await runtime.interruptCurrent(options.signal);const cancelled=await turn;
 assert.equal(stop.status,'stopped');assert.equal(stop.reusable,true);assert.equal(cancelled.status,'cancelled');assert.equal(runtime.alive,true);
 assert.equal((await runtime.prompt(prompt)).status,'completed');assert.equal(runtime.sessionId,id);
 await runtime.close();runtime=await createCodexRuntime({...options,resume:id});
 assert.equal((await runtime.prompt(prompt)).status,'completed');assert.equal(runtime.sessionId,id);assert.equal(calls,3);
 const report={installed_binary:executable,model_calls_external:0,loopback_requests:calls,interrupt_reusable:stop.reusable,same_native_thread:true,resume_verified:true,frames:frames.length};
 await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,directory}));
} finally {await runtime?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
