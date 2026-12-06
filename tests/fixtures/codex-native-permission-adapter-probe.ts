/** Production runtime permission switching, official new/old CLI, isolated home
 * and loopback Responses. Test prompts only; no account or external model. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {createCodexRuntime} from '../../packages/agent-host/src/codex.ts';
import {agentEnvironment} from '../../packages/agent-host/src/runtime-settings.ts';
import type {NativeControls} from '../../packages/agent-host/src/native-controls.ts';

const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const output=path.resolve('.scratch/codex-permission-adapter-20261113');await fs.mkdir(output,{recursive:true});
const directory=await fs.mkdtemp(path.join(output,'fixture-')),home=path.join(directory,'home');await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\napproval_policy="on-request"\ndefault_permissions="fixture-policy"\n[windows]\nsandbox="unelevated"\n[permissions.fixture-policy]\nextends=":workspace"\ndescription="Fixture policy name is not a scope"\n');
const environment={...agentEnvironment([]),CODEX_HOME:home};
const version=(await promisify(execFile)(executable,['--version'],{env:environment,windowsHide:true})).stdout.trim();
const calls:any[]=[],events:any[]=[],results:any[]=[];
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
  let bytes='';for await(const chunk of req)bytes+=chunk;const input=JSON.parse(bytes);calls.push(input);
  const index=calls.length,text='Permission fixture reply '+index;
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
  let sequence=0;const send=(event:any)=>res.write('data: '+JSON.stringify({...event,sequence_number:sequence++})+'\n\n');
  const response={id:'resp_permissions_'+index,object:'response',created_at:1,model:input.model,status:'in_progress',output:[]};
  const item={id:'msg_permissions_'+index,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};
  send({type:'response.created',response});send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});
  send({type:'response.completed',response:{...response,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}});res.end();
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=(server.address() as {port:number}).port,signal=AbortSignal.timeout(60000);
const legacy:NativeControls={provider:'codex',permission_mode:'workspace-write',sandbox_mode:'workspace-write',approval_policy:'on-request'};
const options={executable,cwd:directory,model:'fixture',nativeControls:legacy,env:environment,signal,
  executableArgs:['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false}`,'-c','model_context_window=32768']};
let runtime:Awaited<ReturnType<typeof createCodexRuntime>>|undefined;
try{
  runtime=await createCodexRuntime(options);const original=runtime.sessionId;
  const matrix:Array<{selection:NativeControls;mode:'default'|'plan';profile:string|null}>=[
    {selection:legacy,mode:'default',profile:null},
    {selection:{provider:'codex',codex_permissions:{mode:'profile',id:':read-only'}},mode:'default',profile:':read-only'},
    {selection:{provider:'codex',codex_permissions:{mode:'default'}},mode:'default',profile:'fixture-policy'},
    {selection:{provider:'codex',codex_permissions:{mode:'default'}},mode:'plan',profile:'fixture-policy'},
    {selection:{provider:'codex',codex_permissions:{mode:'default'}},mode:'default',profile:'fixture-policy'},
  ];
  for(const[index,entry]of matrix.entries()){
    const first=events.length,started=performance.now();
    const result=await runtime.prompt({prompt:'Permission fixture input '+(index+1),signal,nativeControls:entry.selection,mode:entry.mode,emit:value=>events.push(value)});
    assert.equal(result.status,'completed');assert.equal(runtime.sessionId,original);assert.equal(calls.length,index+1,'Default probes and permission settings cannot call the model');
    const emitted=events.slice(first),applied=emitted.findLast(value=>value.method==='crossnode/nativePermissionsApplied')?.params;
    assert.ok(applied);assert.equal(applied.native_session_id,original);assert.equal(applied.active_permission_profile?.id??null,entry.profile);assert.equal(applied.mode,entry.mode);
    assert.deepEqual(applied.selection,entry.selection);
    assert.ok(emitted.filter(value=>value.method==='crossnode/promptAnchor').every(value=>value.params.native_session_id===original));
    if(index===3)assert.match(JSON.stringify(calls[index].input),/Plan Mode/);
    results.push({index:index+1,mode:entry.mode,active_profile:applied.active_permission_profile,sandbox:applied.sandbox_mode,approval:applied.approval_policy,elapsed_ms:performance.now()-started});
  }
  assert.match(JSON.stringify(calls.at(-1).input),/Permission fixture reply 1/);
  assert.match(JSON.stringify(calls.at(-1).input),/Permission fixture reply 4/);
  const modelCalls=calls.length;
  await assert.rejects(runtime.prompt({prompt:'Must not reach model',signal,nativeControls:{provider:'codex',codex_permissions:{mode:'profile',id:'unknown-profile'}},emit:value=>events.push(value)}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.equal(calls.length,modelCalls);assert.equal(runtime.sessionId,original);
  const report={version,directory,external_model_calls:0,loopback_model_calls:calls.length,user_credentials_used:false,same_native_thread:true,earlier_context_in_model_input:true,unknown_profile_prompt_not_sent:true,results};
  await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}catch(error){await fs.writeFile(path.join(directory,'failed.json'),JSON.stringify({version,error:String(error),calls:calls.length,events:events.slice(-6)},null,2));throw error;}
finally{await runtime?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
