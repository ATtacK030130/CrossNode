// Read-only native permission-selection investigation. Only isolated homes and
// loopback canned Responses are used; no native command/file tool is invoked.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';

const executable=process.argv[2]; assert.ok(executable&&path.isAbsolute(executable));
const root=path.resolve('.scratch/codex-permissions-selection-20261113');
await fs.mkdir(root,{recursive:true});
const directory=await fs.mkdtemp(path.join(root,'fixture-')),home=path.join(directory,'home');
await fs.mkdir(home);
await fs.writeFile(path.join(home,'config.toml'),`cli_auth_credentials_store="file"
default_permissions="read-looking-name"
[permissions.read-looking-name]
extends=":workspace"
description="Fixture name is not an authority description"
`);
const report:any={directory,external_model_calls:0,user_tasks:0};
const requests:any[]=[],events:any[]=[];
const wait=async(condition:()=>boolean)=>{const end=Date.now()+8000;while(!condition()){if(Date.now()>end)throw Error('Fixture wait expired');await new Promise(r=>setTimeout(r,10));}};
const server=createServer(async(req,res)=>{
 if(req.method!=='POST'||!req.url?.endsWith('/responses')){res.writeHead(404);res.end();return;}
 let raw='';for await(const b of req)raw+=b;const input=JSON.parse(raw);requests.push(input);
 res.writeHead(200,{'content-type':'text/event-stream'});let seq=0;
 const send=(e:any)=>res.write('data: '+JSON.stringify({...e,sequence_number:seq++})+'\n\n');
 const base={id:'resp_profile_'+requests.length,object:'response',created_at:1,status:'in_progress',model:input.model,output:[]};
 const item={id:'msg_profile_'+requests.length,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Isolated permission fixture marker.',annotations:[]}]};
 send({type:'response.created',response:base});send({type:'response.output_item.added',output_index:0,item});send({type:'response.output_item.done',output_index:0,item});send({type:'response.completed',response:{...base,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});res.end();
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const port=(server.address() as {port:number}).port;
let instance=0;
async function client(extraArgs:string[]=[],extraEnv:Record<string,string>={}){
 const current=++instance;
 const args=['-c','model_provider="fixture"','-c',`model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false}`,'-c','model="fixture-model"','-c','model_context_window=32768',...extraArgs,'app-server','--listen','stdio://'];
 const child=spawn(executable,args,{cwd:directory,env:{...agentEnvironment([]),CODEX_HOME:home,...extraEnv},windowsHide:true,stdio:['pipe','pipe','pipe']});
 let sequence=0,buffer='';const pending=new Map<number,{resolve(v:any):void;reject(e:any):void;timer:NodeJS.Timeout}>();
 const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));
 child.stderr.resume();
 const send=(m:any)=>child.stdin.write(JSON.stringify(m)+'\n');
 child.stdout.on('data',b=>{buffer+=b;for(;;){const end=buffer.indexOf('\n');if(end<0)break;let m:any;try{m=JSON.parse(buffer.slice(0,end));}catch{}buffer=buffer.slice(end+1);if(!m)continue;events.push({instance:current,...m});if(pending.has(m.id)){const p=pending.get(m.id)!;clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}else if(m.id!==undefined&&m.method){if(m.method==='currentTime/read')send({id:m.id,result:{currentTimeAt:Math.floor(Date.now()/1000)}});else send({id:m.id,error:{code:-32601,message:'Fixture request unsupported'}});}}});
 const rpc=(method:string,params:any):Promise<any>=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' deadline'));},12000);pending.set(id,{resolve,reject,timer});send({id,method,params});});
 await rpc('initialize',{clientInfo:{name:'crossnode_permissions_fixture',version:'1'},capabilities:{experimentalApi:true}});send({method:'initialized'});
 return{instance:current,rpc,close:async()=>{child.stdin.end();const timer=setTimeout(()=>child.kill(),500);try{await exited;}finally{clearTimeout(timer);for(const p of pending.values())clearTimeout(p.timer);child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();}}};
}
let cli:Awaited<ReturnType<typeof client>>|undefined;
const project=(r:any)=>({thread_id:r.thread?.id,activePermissionProfile:r.activePermissionProfile,sandbox:r.sandbox,approvalPolicy:r.approvalPolicy});
const rejected=async(method:string,params:any)=>{try{return{accepted:true,result:await cli!.rpc(method,params)};}catch(e:any){return{accepted:false,code:e.code,message:e.message};}};
const latestSettings=(threadId:string)=>[...events].reverse().find(e=>e.instance===cli!.instance&&e.method==='thread/settings/updated'&&e.params.threadId===threadId)?.params.threadSettings;
try{
 report.version=(await promisify(execFile)(executable,['--version'],{windowsHide:true})).stdout.trim();
 cli=await client();
 report.list=await cli.rpc('permissionProfile/list',{cwd:directory});
 const start=await cli.rpc('thread/start',{cwd:directory});const thread=start.thread.id;
 report.implicit_default=project(start);
 assert.equal(start.activePermissionProfile?.id,'read-looking-name');
 report.explicit_named=project(await cli.rpc('thread/start',{cwd:directory,permissions:':read-only'}));
 report.explicit_legacy=project(await cli.rpc('thread/start',{cwd:directory,sandbox:'read-only'}));
 report.start_conflict=await rejected('thread/start',{cwd:directory,permissions:':workspace',sandbox:'read-only'});
 report.unknown_profile=await rejected('thread/start',{cwd:directory,permissions:'no-such-fixture-profile'});
 await cli.rpc('thread/settings/update',{threadId:thread,permissions:':read-only'});
 await wait(()=>latestSettings(thread)?.activePermissionProfile?.id===':read-only');
 report.settings_selected=latestSettings(thread);
 await cli.rpc('thread/settings/update',{threadId:thread,permissions:null,effort:'medium'});
 await wait(()=>latestSettings(thread)?.effort==='medium');
 report.null_settings_retains_profile=latestSettings(thread)?.activePermissionProfile;
 report.settings_conflict=await rejected('thread/settings/update',{threadId:thread,permissions:':workspace',sandboxPolicy:{type:'readOnly'}});
 await cli.rpc('thread/settings/update',{threadId:thread,sandboxPolicy:{type:'readOnly'}});
 await wait(()=>latestSettings(thread)?.activePermissionProfile===null);
 report.settings_legacy=latestSettings(thread);
 const turn=await cli.rpc('turn/start',{threadId:thread,input:[{type:'text',text:'Isolated permission selection fixture.',text_elements:[]}],permissions:':workspace'});
 await wait(()=>events.some(e=>e.instance===cli!.instance&&e.method==='turn/completed'&&e.params.turn.id===turn.turn.id));
 report.turn_profile=latestSettings(thread);
 report.turn_conflict=await rejected('turn/start',{threadId:thread,input:[{type:'text',text:'Must not dispatch this invalid fixture turn.',text_elements:[]}],permissions:':read-only',sandboxPolicy:{type:'readOnly'}});
 const before=requests.length;
 await cli.close();cli=await client();
 report.resume_implicit=project(await cli.rpc('thread/resume',{threadId:thread,excludeTurns:true}));
 report.resume_named=project(await cli.rpc('thread/resume',{threadId:thread,excludeTurns:true,permissions:':read-only'}));
 report.resume_conflict=await rejected('thread/resume',{threadId:thread,permissions:':workspace',sandbox:'read-only',excludeTurns:true});
 await cli.close();cli=await client();
 report.resume_cold_named=project(await cli.rpc('thread/resume',{threadId:thread,excludeTurns:true,permissions:':read-only'}));
 report.fork_named=project(await cli.rpc('thread/fork',{threadId:thread,excludeTurns:true,deferGoalContinuation:true,permissions:':workspace'}));
 report.resume_model_calls=requests.length-before;
 await cli.close();cli=await client(['-c','sandbox_mode="read-only"']);
 report.legacy_config_override=project(await cli.rpc('thread/start',{cwd:directory}));
 await cli.close();cli=undefined;

 // Process-local Windows policy path override only; this never writes the
 // machine's ProgramData policy. Claim enforcement only if native read proves it.
 const programData=path.join(directory,'program-data');const policy=path.join(programData,'OpenAI','Codex');await fs.mkdir(policy,{recursive:true});
 await fs.writeFile(path.join(policy,'requirements.toml'),'default_permissions=":read-only"\n[allowed_permission_profiles]\n":read-only"=true\n":workspace"=false\n');
 cli=await client([],{ProgramData:programData,PROGRAMDATA:programData,ALLUSERSPROFILE:programData});
 report.isolated_managed_requirements=await cli.rpc('configRequirements/read',{});
 report.isolated_managed_profiles=await cli.rpc('permissionProfile/list',{cwd:directory});
 report.isolated_managed_selection=await rejected('thread/start',{cwd:directory,permissions:':workspace'});
 report.current_time_requests=events.filter(e=>e.method==='currentTime/read').map(e=>({instance:e.instance,params:e.params}));
 report.loopback_requests=requests.length;
 report.passed=true;
}catch(e:any){report.error=e.message??String(e);report.code=e.code;process.exitCode=1;}
finally{
 await cli?.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
 await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));
 await fs.writeFile(path.join(directory,'events.json'),JSON.stringify(events,null,2));
 await fs.writeFile(path.join(directory,'requests.json'),JSON.stringify(requests,null,2));
 console.log(JSON.stringify({directory,passed:report.passed,error:report.error}));
}
