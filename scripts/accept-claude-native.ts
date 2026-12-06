/** Opt-in real CLI compatibility acceptance. Only synthetic prompts and loopback
 * provider responses; never reads the user's Claude config or history. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createClaudeRuntime,type ClaudeRuntime} from '../packages/agent-host/src/claude-runtime.ts';

const entrySha256=createHash('sha256').update(await fs.readFile(new URL(import.meta.url))).digest('hex');
const arg=(name:string)=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
if(!process.argv.includes('--execute'))throw Error('Use --execute --executable <absolute CLI path> [--output <report.json>] for isolated real CLI acceptance.');
const executable=arg('--executable');if(!executable||!path.isAbsolute(executable))throw Error('An absolute CLI executable is required. No installation or account configuration is performed.');
const output=path.resolve(arg('--output')??'.scratch/claude-compatibility/report.json');
await fs.mkdir(path.dirname(output),{recursive:true});
// Keep the fixture outside this checkout: Claude walks ancestors for project
// settings and instructions, so an output/.scratch child is not a clean project.
const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-native-accept-'));
for(const dir of ['home','config','project','temp'])await fs.mkdir(path.join(directory,dir));
const cwd=path.join(directory,'project'),config=path.join(directory,'config'),mcp=path.join(cwd,'mcp.json');
const deniedFile=path.join(cwd,'permission-must-not-execute.txt');
await fs.writeFile(mcp,'{"mcpServers":{}}');
await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({disableAllHooks:true}));
const env:NodeJS.ProcessEnv={};
for(const name of ['PATH','SystemRoot','WINDIR','COMSPEC','PATHEXT','LANG','SHELL','CLAUDE_CODE_GIT_BASH_PATH'])if(process.env[name])env[name]=process.env[name];
Object.assign(env,{HOME:path.join(directory,'home'),USERPROFILE:path.join(directory,'home'),
  APPDATA:path.join(directory,'home','AppData'),LOCALAPPDATA:path.join(directory,'home','LocalAppData'),
  TEMP:path.join(directory,'temp'),TMP:path.join(directory,'temp'),TMPDIR:path.join(directory,'temp'),
  CLAUDE_CONFIG_DIR:config,ANTHROPIC_API_KEY:'crossnode-synthetic-key',DISABLE_TELEMETRY:'1',
  DISABLE_ERROR_REPORTING:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'});
const report:any={started_at:new Date().toISOString(),platform:process.platform,arch:process.arch,
  node:process.version,sdk:JSON.parse(await fs.readFile('node_modules/@anthropic-ai/claude-agent-sdk/package.json','utf8')).version,
  scope:'Production createClaudeRuntime, exact CLI, private HOME/config/project, loopback synthetic provider; not SSH or full Host acceptance',
  fork_strategy:'sdk_fallback_due_to_isolation_args',
  fixture:directory,external_model_requests:0,cases:[],requests:[],passed:false};
let stage='startup',runtime:ClaudeRuntime|undefined,heldResponse:any,heldResolve:(()=>void)|undefined;
const requests:any[]=[],events:any[]=[],approvals:any[]=[];
const server=createServer(async(req,res)=>{
  try{
    let text='';for await(const bytes of req){text+=bytes;if(text.length>8*1024*1024)throw Error('Fixture request limit');}
    if(req.url?.includes('count_tokens')){res.end('{"input_tokens":100}');return;}
    if(!req.url?.includes('/v1/messages')){res.writeHead(404).end();return;}
    const body=JSON.parse(text),messages=JSON.stringify(body.messages),last=body.messages.at(-1);
    const result=last?.role==='user'&&Array.isArray(last.content)&&last.content.some((b:any)=>b.type==='tool_result');
    const toolResults=result?last.content.filter((b:any)=>b.type==='tool_result'):[];
    const info={stage,model:body.model,markers:['ACCEPT_START','ACCEPT_PERMISSION','ACCEPT_STOP','ACCEPT_FOLLOW','ACCEPT_RESUME','ACCEPT_BRANCH'].filter(x=>messages.includes(x)),tool_result:!!result,
      denied_result:toolResults.some((b:any)=>b.is_error===true&&JSON.stringify(b.content).includes('Synthetic test denial'))};requests.push(info);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=(type:string,value:any)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...value})+'\n\n');
    send('message_start',{message:{id:'msg_'+randomUUID(),type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:100,output_tokens:1}}});
    if(stage==='permission'&&!result){
      send('content_block_start',{index:0,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:'Write',input:{}}});
      send('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({file_path:deniedFile,content:'This file must never be written by the denied tool.'})}});
      send('content_block_stop',{index:0});send('message_delta',{delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:10}});send('message_stop',{});res.end();return;
    }
    send('content_block_start',{index:0,content_block:{type:'text',text:''}});
    send('content_block_delta',{index:0,delta:{type:'text_delta',text:'SYNTHETIC_ACCEPT_OK'}});
    if(stage==='stop'){heldResponse=res;heldResolve?.();return;}
    send('content_block_stop',{index:0});send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:5}});send('message_stop',{});res.end();
  }catch(e){res.destroy(e as Error);}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));env.ANTHROPIC_BASE_URL='http://127.0.0.1:'+(server.address()as any).port;
const signal=AbortSignal.timeout(180000);
const launch=async(extra:any={})=>createClaudeRuntime({executable,cwd,mcpConfig:mcp,env,
  executableArgs:['--setting-sources','','--settings',JSON.stringify({disableAllHooks:true})],
  nativeConfig:{kind:'claude',config_dir:config},nativeControls:{provider:'claude',permission_mode:'default'},
  webSearch:'disabled',model:'claude-sonnet-4-6',signal,
  nativeApproval:async(request)=>{approvals.push({tool:request.tool_name,id:request.request_id});return{behavior:'deny',message:'Synthetic test denial: do not execute.'};},...extra});
async function prompt(name:string,text:string){stage=name;const start=performance.now();const value=await runtime!.prompt({prompt:text,signal,emit:e=>events.push(e)});report.cases.push({name,status:value.status,native_id:value.sessionId,elapsed_ms:Math.round(performance.now()-start)});assert.equal(value.status,'completed');return value.sessionId;}
try{
  report.cli=(await promisify(execFile)(executable,['--version'],{env,cwd,windowsHide:true,timeout:15000})).stdout.trim();
  runtime=await launch();const nativeId=await prompt('startup','ACCEPT_START');assert(nativeId);
  await prompt('permission','ACCEPT_PERMISSION');assert(approvals.some(x=>x.tool==='Write'));assert(requests.some(x=>x.stage==='permission'&&x.denied_result));
  assert.equal(await fs.stat(deniedFile).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}),false);
  report.permission_denied=true;report.denied_tool_wrote_file=false;
  stage='stop';const held=new Promise<void>(r=>{heldResolve=r;});const stopped=runtime.prompt({prompt:'ACCEPT_STOP',signal,emit:e=>events.push(e)}).then(value=>({value,error:undefined}),error=>({value:undefined,error}));
  await Promise.race([held,new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))]);
  const receipt=await runtime.interruptCurrent(signal);report.interrupt=receipt;
  if(!receipt.reusable){await runtime.close();heldResponse?.destroy();runtime=await launch({resume:nativeId});}
  const stoppedResult=await stopped;
  report.cases.push({name:'stop',status:stoppedResult.value?.status??'closed_after_unconfirmed_interrupt',native_id:stoppedResult.value?.sessionId??nativeId,reusable:receipt.reusable,
    ...(stoppedResult.error?{error_code:stoppedResult.error.code??'UNKNOWN'}:{})});
  assert.notEqual(stoppedResult.value?.status,'completed');
  if(receipt.reusable){assert.equal(stoppedResult.value?.status,'cancelled');assert.equal(stoppedResult.value?.sessionId,nativeId);}
  assert.equal(await prompt('followup','ACCEPT_FOLLOW'),nativeId);
  await runtime.close();runtime=await launch({resume:nativeId});assert.equal(await prompt('resume','ACCEPT_RESUME'),nativeId);
  const anchor=events.filter(e=>e.method==='crossnode/promptAnchor').at(-1)?.params?.message_id;assert(anchor);await runtime.close();
  runtime=await launch({fork:{source_native_session_id:nativeId,before_message_id:anchor}});
  const branch=await prompt('branch','ACCEPT_BRANCH');assert(branch&&branch!==nativeId);
  const body=requests.filter(x=>x.stage==='branch').at(-1);assert(body.markers.includes('ACCEPT_START'));assert(body.markers.includes('ACCEPT_FOLLOW'));assert(!body.markers.includes('ACCEPT_RESUME'));
  await runtime.close();runtime=await launch({resume:branch});assert.equal(await prompt('branch_reopen','ACCEPT_BRANCH reopen'),branch);
  const reopened=requests.filter(x=>x.stage==='branch_reopen').at(-1);assert(reopened.markers.includes('ACCEPT_START'));assert(reopened.markers.includes('ACCEPT_FOLLOW'));assert(!reopened.markers.includes('ACCEPT_RESUME'));
  report.source_native_id=nativeId;report.child_native_id=branch;report.passed=true;
}catch(e:any){report.error={name:e.name,code:e.code,message:e.message};process.exitCode=1;}
finally{
  await runtime?.close().catch(()=>{});heldResponse?.destroy();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  report.requests=requests;report.approvals=approvals;report.finished_at=new Date().toISOString();
  report.entry_sha256=entrySha256;
  await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({passed:report.passed,cli:report.cli,platform:report.platform,cases:report.cases,error:report.error,report:output}));
}
