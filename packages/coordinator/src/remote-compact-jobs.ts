import {createHash, randomBytes} from 'node:crypto';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {ClientChannel} from 'ssh2';
import {CrossnodeError, fail} from '../../contracts/src/index.ts';
import {compactReceiptSchema, compactReceiptMaxBytes, compactReceiptDashboardUpdate} from '../../agent-host/src/compact-receipt.ts';
import type {CompactReceipt} from '../../agent-host/src/compact-receipt.ts';
import {compactJobInputFilename, compactJobStatusFilename, compactJobOwnerFilename,
  compactJobStatusSchema, compactJobOwnerSchema, compactJobStatusMaxBytes} from '../../agent-host/src/compact-job.ts';
import {Nodes, nodeRuntimeHash, remoteCommand, shellQuote} from './nodes.ts';
import {RemoteRuntimeBundles} from './remote-runtime-bundles.ts';
import type {RuntimeBundleProgress} from './remote-runtime-bundles.ts';
import type {SessionInput} from './sessions.ts';
import type {AgentRuntimeSnapshot} from './agent-runtime.ts';
import type {Host} from '../../p0-host/src/host.ts';

export interface RemoteCompactJobRecord {
  session_id:string; node_id:string; node_runtime_hash:string; runtime_directory:string;
  native_session_id:string; lease_sha256:string; created_at:string;
}
export interface RemoteCompactRun {
  conversationId:string; args:SessionInput; host:Host; profile:AgentRuntimeSnapshot; directory:string;
  resume?:string; signal:AbortSignal; confirmedStop:()=>boolean;
  collect:(stream:'stdout'|'stderr',bytes:Buffer)=>void;
  onDispatch:(reused:boolean)=>void;
  onPreparation?:(stage:string,elapsedMs:number,progress?:RuntimeBundleProgress)=>void;
}
export interface RemoteCompactObservation {
  state:'completed'|'pending'|'failed'|'cancelled'|'unknown'|'unconfirmed';
  receipt?:CompactReceipt; phase?:string; model_started?:boolean; error_code?:string;
}
const jobBundle='crossnode-compact-job.mjs';
const launchOwnerFilename='compact-job-launch.json';
const digest=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64');
const bindingMatches=(value:{session_id:string;native_session_id:string;lease_sha256:string},record:RemoteCompactJobRecord)=>
  value.session_id===record.session_id && value.native_session_id===record.native_session_id && value.lease_sha256===record.lease_sha256;

/** Scripts carry only public job paths and identity digests in argv. Private
 * configuration and the shutdown capability stay in owned files or stdin. */
const privateFilesScript=String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const input=JSON.parse(Buffer.from(process.argv[1],'base64').toString());
const root=input.runtime_directory;
const ds=fs.lstatSync(root);
if(!ds.isDirectory()||ds.isSymbolicLink()||(ds.mode&0o077)||ds.uid!==process.getuid())throw Error('Invalid owned job directory');
const read=(name,max)=>{
 if(path.basename(name)!==name)throw Error('Invalid job filename');
 try{const p=path.join(root,name),s=fs.lstatSync(p);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>max||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid owned job file');
 const b=fs.readFileSync(p);if(b.length>max)throw Error('Job file exceeds bound');return JSON.parse(b.toString());
 }catch(e){if(e.code==='ENOENT')return null;throw e;}
};
const bound=v=>v&&v.session_id===input.session_id&&v.native_session_id===input.native_session_id&&v.lease_sha256===input.lease_sha256;
`;

export const remoteCompactProbeScript=privateFilesScript+String.raw`
const status=read('compact-job-status.json',8192);
const owner=read('compact-job-owner.json',8192)||read('compact-job-launch.json',8192);
if(status&&!bound(status))throw Error('Job status identity changed');
if(owner&&!bound(owner))throw Error('Job owner identity changed');
let alive=null;
if(owner&&Number.isSafeInteger(owner.pid)&&owner.pid>0&&typeof owner.start_ticks==='string'&&typeof owner.boot_id==='string'){
 try{const p='/proc/'+owner.pid,s=fs.statSync(p),v=fs.readFileSync(p+'/stat','utf8');
 const fields=v.slice(v.lastIndexOf(')')+2).trim().split(/\s+/);
 alive=s.uid===process.getuid()&&fields[19]===owner.start_ticks&&fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()===owner.boot_id;
 }catch(e){if(e.code==='ENOENT'||e.code==='ESRCH')alive=false;else throw e;}
}
const receipt=status&&status.state==='completed'&&typeof status.receipt_filename==='string'?read(status.receipt_filename,65536):null;
console.log(JSON.stringify({status,owner,alive,receipt}));
`;

export const remoteCompactCancelScript=privateFilesScript+String.raw`
const command=read('compact-job-input.json',262144);
if(!command||typeof command.lease!=='string'||crypto.createHash('sha256').update(command.lease).digest('hex')!==input.lease_sha256||
 command.session_id!==input.session_id||command.native_session_id!==input.native_session_id)throw Error('Job shutdown ownership changed');
const name='runtime-close-'+input.lease_sha256.slice(0,32)+'.json';
const temporary=path.join(root,'.compact-stop-'+crypto.randomBytes(12).toString('hex')+'.tmp');
const fd=fs.openSync(temporary,'wx',0o600);
try{fs.writeFileSync(fd,JSON.stringify({version:1,lease:command.lease,action:'close'}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
try{fs.renameSync(temporary,path.join(root,name));}finally{try{fs.unlinkSync(temporary);}catch(e){if(e.code!=='ENOENT')throw e;}}
console.log(JSON.stringify({published:true}));
`;

export const remoteCompactLaunchScript=String.raw`
const fs=require('fs'),path=require('path'),cp=require('child_process');
const input=JSON.parse(Buffer.from(process.argv[1],'base64').toString());
const root=input.runtime_directory,s=fs.lstatSync(root);
if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid owned job directory');
// The exclusive claim in the worker is the execution barrier. The launcher is
// never retried by the coordinator, including after a lost SSH acknowledgement.
const out=fs.openSync(path.join(root,'compact-job.stdout'),'ax',0o600),err=fs.openSync(path.join(root,'compact-job.stderr'),'ax',0o600);
const child=cp.spawn(process.execPath,[input.runner,path.join(root,'compact-job-input.json')],
 {cwd:root,detached:true,stdio:['ignore',out,err],env:process.env});
child.once('error',()=>{process.exitCode=1;});
child.once('spawn',()=>{
 const stat=fs.readFileSync('/proc/'+child.pid+'/stat','utf8');
 const fields=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
 const owner={version:1,session_id:input.session_id,native_session_id:input.native_session_id,lease_sha256:input.lease_sha256,
 pid:child.pid,start_ticks:fields[19],boot_id:fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),created_at:new Date().toISOString()};
 const p=path.join(root,'compact-job-launch.json'),fd=fs.openSync(p,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(owner));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 child.unref();console.log(JSON.stringify({spawned:true}));
});
fs.closeSync(out);fs.closeSync(err);
`;

/** Validates a small observer response, never a native conversation body. */
export function validateRemoteCompactObservation(value:unknown,record:RemoteCompactJobRecord):RemoteCompactObservation {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid compact observation.');
  const data=value as {status?:unknown;owner?:unknown;alive?:unknown;receipt?:unknown};
  const status=data.status==null?null:compactJobStatusSchema.parse(data.status);
  const owner=data.owner==null?null:compactJobOwnerSchema.parse(data.owner);
  if((status&&!bindingMatches(status,record))||(owner&&!bindingMatches(owner,record)))throw new Error('Compact job identity changed.');
  if(data.alive!==null&&typeof data.alive!=='boolean')throw new Error('Invalid compact process evidence.');
  if(status?.state==='completed'){
    const receipt=compactReceiptSchema.parse(data.receipt);
    if(!bindingMatches(receipt,record)||status.receipt_filename!==
      'runtime-compact-'+record.lease_sha256.slice(0,32)+'-'+digest(record.session_id).slice(0,32)+'.json')
      throw new Error('Compact receipt identity changed.');
    // The worker writes completed only after awaiting its owned CLI's close.
    return {state:'completed',receipt,phase:status.phase,model_started:true};
  }
  if(status&&['failed','cancelled','unknown'].includes(status.state))
    return {state:status.state as 'failed'|'cancelled'|'unknown',phase:status.phase,model_started:status.model_started,error_code:status.error_code};
  if(data.alive===false)return {state:'unknown',phase:status?.phase,model_started:status?.model_started??true,error_code:'COMPACT_JOB_EXITED_WITHOUT_RESULT'};
  return {state:'pending',phase:status?.phase,model_started:status?.model_started};
}

type Running={record:RemoteCompactJobRecord;conversationId:string;abort:AbortController;published:boolean;done:Promise<void>};

/** A compact is a one-shot remote job; SSH channels only observe it. */
export class RemoteCompactJobs {
  private nodes:Nodes;
  private loadBundleFiles:()=>Promise<Record<string,Buffer>>;
  private bundles=new RemoteRuntimeBundles();
  private running=new Map<string,Running>();
  private closing=false;
  constructor(nodes:Nodes,loadBundleFiles:()=>Promise<Record<string,Buffer>>) {
    this.nodes=nodes;this.loadBundleFiles=loadBundleFiles;
  }
  hasSession(id:string){return this.running.get(id)?.published===true;}
  private assertNode(record:RemoteCompactJobRecord){
    if(nodeRuntimeHash(this.nodes.config(record.node_id))!==record.node_runtime_hash)
      fail('NODE_CONFIG_CHANGED','The compact job node changed. Its prior ownership is retained.');
  }
  private async command(record:RemoteCompactJobRecord,script:string,signal:AbortSignal,extra:Record<string,unknown>={},stdin?:string):Promise<string>{
    this.assertNode(record);signal.throwIfAborted();
    const abort=new AbortController(),combined=AbortSignal.any([signal,abort.signal]);
    let channel:ClientChannel|undefined,timer:ReturnType<typeof setTimeout>|undefined,detach=()=>{};
    const deadline=new Promise<never>((_yes,no)=>{timer=setTimeout(()=>{abort.abort();channel?.close();no(new Error('Compact observation timed out.'));},12000);});
    const work=(async()=>{
      await this.nodes.ensureConnected(record.node_id,combined);this.assertNode(record);
      channel=await this.nodes.exec(record.node_id,remoteCommand(this.nodes.config(record.node_id),['-e',script,encode({...record,...extra})]),{project_id:'compact:'+record.session_id,signal:combined});
      const current=channel;
      const result=new Promise<string>((yes,no)=>{
        let output='',size=0;
        const cancelled=()=>{current.close();no(new CrossnodeError('CANCELLED','Compact observation was cancelled.'));};
        combined.addEventListener('abort',cancelled,{once:true});detach=()=>combined.removeEventListener('abort',cancelled);
        if(combined.aborted){cancelled();return;}
        current.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>compactReceiptMaxBytes+compactJobStatusMaxBytes*3){current.close();no(new Error('Compact observation exceeded its bound.'));}else output+=chunk.toString('utf8');});
        current.stderr.resume();current.once('error',()=>no(new Error('Compact observer channel failed.')));
        current.once('close',(code?:number)=>code===0?yes(output):no(new Error('Compact observer channel closed.')));
      });
      if(stdin!==undefined)current.end(stdin);else current.end();
      return await result;
    })();
    try{return await Promise.race([work,deadline]);}
    finally{clearTimeout(timer);detach();abort.abort();channel?.close();}
  }
  async readReceipt(record:RemoteCompactJobRecord,signal:AbortSignal=new AbortController().signal):Promise<RemoteCompactObservation>{
    const output=await this.command(record,remoteCompactProbeScript,signal);
    return validateRemoteCompactObservation(JSON.parse(output),record);
  }
  async cancel(record:RemoteCompactJobRecord):Promise<void>{
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),20000);
    try{
      await this.command(record,remoteCompactCancelScript,abort.signal);
      while(!abort.signal.aborted){
        const observation=await this.readReceipt(record,abort.signal);
        if(['completed','failed','cancelled'].includes(observation.state))return;
        if(observation.state==='unknown')break;
        await delay(250,undefined,{signal:abort.signal});
      }
    }catch { /* Unreachable or unverified ownership must remain retained. */ }
    finally{clearTimeout(timer);}
    fail('RUNTIME_TERMINATION_UNCONFIRMED','The compact job stop could not be verified. Its ownership is retained.');
  }
  async closeNode(nodeId:string,options:{preserveDurableCompacts?:boolean}={}){
    const jobs=[...this.running.values()].filter(job=>job.record.node_id===nodeId&&!(options.preserveDurableCompacts&&job.published));
    for(const job of jobs)job.abort.abort();
    await Promise.allSettled(jobs.map(job=>job.done));
  }
  async closeAll(){this.closing=true;for(const job of this.running.values())job.abort.abort();await Promise.allSettled([...this.running.values()].map(job=>job.done));}
  async run(options:RemoteCompactRun,onRegistered:(record:RemoteCompactJobRecord)=>void):Promise<void>{
    if(this.closing||options.signal.aborted)fail('CANCELLED','Compact launch was cancelled.');
    if(this.running.has(options.args.id))fail('BUSY','This compact already has an owned job.');
    const config=this.nodes.config(options.args.node_id);
    if(options.args.provider!=='claude'||options.args.control!=='compact'||config.remote_platform==='windows'||!options.resume)
      fail('INVALID_REQUEST','Durable compact requires a resumed Claude session on Linux.');
    const lease=randomBytes(24).toString('hex'),directory=path.posix.join(options.directory,'compact-jobs',options.args.id+'-'+randomBytes(8).toString('hex'));
    const record:RemoteCompactJobRecord={session_id:options.args.id,node_id:options.args.node_id,node_runtime_hash:nodeRuntimeHash(config),
      runtime_directory:directory,native_session_id:options.resume,lease_sha256:digest(lease),created_at:new Date().toISOString()};
    const abort=new AbortController(),signal=AbortSignal.any([options.signal,abort.signal]);
    let resolveDone!:()=>void;const done=new Promise<void>(resolve=>{resolveDone=resolve;});
    const running:Running={record,conversationId:options.conversationId,abort,published:false,done};this.running.set(record.session_id,running);
    const shutdown=async()=>{abort.abort();await done;};options.host.shutdownHooks.add(shutdown);
    const emit=(value:unknown)=>options.collect('stdout',Buffer.from(JSON.stringify(value)+'\n'));
    let lastPhase:string|undefined;
    const recovering=()=>{
      options.onPreparation?.('reconnecting_compact',0);
      lastPhase=undefined;
      emit({method:'crossnode/runtimeProgress',params:{phase:'recovering_compact',provider:'claude'}});
    };
    try{
      options.onPreparation?.('checking_components',0);
      const files=await this.loadBundleFiles();
      const bundle=await this.bundles.ensure({nodes:this.nodes,nodeId:record.node_id,projectId:options.host.config.workspace.id,
        files:{'crossnode-mcp.mjs':files['crossnode-mcp.mjs'],[jobBundle]:files[jobBundle]},signal});
      const parent=path.posix.dirname(directory),owner=config.execution_user&&config.execution_user!==config.username
        ?' && chown -- '+shellQuote(config.execution_user)+' '+[parent,directory].map(shellQuote).join(' '):'';
      await this.nodes.ensureConnected(record.node_id,signal);
      const mkdir=await this.nodes.exec(record.node_id,'mkdir -p -- '+shellQuote(parent)+' && mkdir -m 700 -- '+shellQuote(directory)+owner,{project_id:options.host.config.workspace.id,signal});
      await new Promise<void>((yes,no)=>{mkdir.resume();mkdir.stderr.resume();mkdir.once('error',no);mkdir.once('close',(code?:number)=>code===0?yes():no(new Error('Owned compact directory preparation failed.')));});
      const token=directory+'/compact.token',bridge=directory+'/compact.bridge.json',mcp=directory+'/compact.mcp.json';
      const input={version:1,lease,session_id:record.session_id,native_session_id:record.native_session_id,runtime_directory:directory,
        native_cwd:options.directory,executable:options.profile.executable,executable_args:options.profile.executable_args??[],mcp_config:mcp,
        model:options.args.model,native_controls:options.args.native_controls,runtime:options.profile.runtime,
        ...(options.args.compact_instructions?{compact_instructions:options.args.compact_instructions}:{})};
      const staged=[{file:token,bytes:randomBytes(32).toString('hex')},
        {file:bridge,bytes:JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token})},
        {file:mcp,bytes:JSON.stringify({mcpServers:{crossnode:{command:config.remote_node,args:[bundle.directory+'/crossnode-mcp.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}})},
        {file:directory+'/'+compactJobInputFilename,bytes:JSON.stringify(input)}];
      // Stage under the login account, then transfer all private files to the
      // execution user. No command exists until the single launch below.
      const sftp=await this.nodes.sftp(record.node_id,{project_id:options.host.config.workspace.id,signal});
      let detachPreparation=()=>{};
      try{
        const results=await new Promise<PromiseSettledResult<void>[]>((yes,no)=>{
          const lost=()=>no(new CrossnodeError('DISCONNECTED','Compact preparation file channel closed.'));
          const cancel=()=>no(new CrossnodeError('CANCELLED','Compact preparation was cancelled.'));
          sftp.once('error',lost);sftp.once('close',lost);signal.addEventListener('abort',cancel,{once:true});
          const detach=()=>{sftp.off('error',lost);sftp.off('close',lost);signal.removeEventListener('abort',cancel);};
          detachPreparation=detach;
          if(signal.aborted){detach();cancel();return;}
          void Promise.allSettled(staged.map(item=>new Promise<void>((resolve,reject)=>sftp.writeFile(item.file,item.bytes,{flag:'wx',mode:0o600},error=>error?reject(error):resolve()))))
            .then(value=>{detach();yes(value);},error=>{detach();no(error);});
        });
        const failure=results.find(result=>result.status==='rejected');if(failure?.status==='rejected')throw failure.reason;
      }finally{detachPreparation();sftp.end();}
      if(config.execution_user&&config.execution_user!==config.username){
        const chown=await this.nodes.exec(record.node_id,'chown -- '+shellQuote(config.execution_user)+' '+staged.map(item=>shellQuote(item.file)).join(' '),{project_id:options.host.config.workspace.id,signal});
        await new Promise<void>((yes,no)=>{chown.resume();chown.stderr.resume();chown.once('error',no);chown.once('close',(code?:number)=>code===0?yes():no(new Error('Owned compact permissions failed.')));});
      }
      signal.throwIfAborted();this.assertNode(record);onRegistered(record);
      options.onDispatch(false);running.published=true;
      // Never retry this launch, even if its acknowledgement is lost.
      try{await this.command(record,remoteCompactLaunchScript,signal,{runner:bundle.directory+'/'+jobBundle});}
      catch(error){if(signal.aborted)throw error;recovering();}
      let attempt=0;
      while(true){
        signal.throwIfAborted();
        let observation:RemoteCompactObservation;
        try{observation=await this.readReceipt(record,signal);attempt=0;}
        catch(error){
          if(signal.aborted)throw error;this.assertNode(record);
          recovering();
          await delay([250,1000,2000,5000][Math.min(attempt++,3)],undefined,{signal});continue;
        }
        if(observation.phase&&observation.phase!==lastPhase&&!['accepted','shutting_down','settled'].includes(observation.phase)){
          lastPhase=observation.phase;
          const phase=['submitting_message','waiting_model'].includes(observation.phase)?'compacting_context':observation.phase;
          emit({method:'crossnode/runtimeProgress',params:{phase,provider:'claude'}});
        }
        if(observation.state==='completed'){
          for(const event of observation.receipt!.events)emit(event);
          emit({method:'crossnode/dashboard',params:compactReceiptDashboardUpdate(observation.receipt!)});
          emit({type:'crossnode.compact_receipt_recovered',diagnostic_version:1,source:'owned_terminal_receipt',
            completed_at:observation.receipt!.completed_at,native_session_id:record.native_session_id});
          emit({type:'crossnode.exit',exit_code:0,model_started:true});return;
        }
        if(['failed','cancelled','unknown'].includes(observation.state)){
          emit({type:'crossnode.error',code:observation.error_code??'COMPACT_JOB_FAILED',message:'The owned compact job ended without a confirmed success.'});
          emit({type:'crossnode.exit',exit_code:observation.state==='unknown'?null:1,model_started:observation.model_started??true});return;
        }
        await delay(750,undefined,{signal});
      }
    }catch(error){
      if(running.published&&signal.aborted)await this.cancel(record);
      throw error;
    }finally{
      options.host.shutdownHooks.delete(shutdown);this.running.delete(record.session_id);resolveDone();
    }
  }
}
