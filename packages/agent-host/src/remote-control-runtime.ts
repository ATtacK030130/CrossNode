import * as fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {readDurableBootstrap,durableLeaseDigest,durableOwnerFilename} from './durable-runtime.ts';
import {runtimeScanDiagnostic,scanLinuxRuntimeProcesses} from './runtime-recovery-probe.ts';
import {runtimeCgroupPopulated, tryLaunchRuntimeScope} from './runtime-cgroup.ts';
import {runtimeControlRequest,controlFilename} from './runtime-control.ts';
import {runtimeInterruptRequestSchema,runtimeInterruptFilename} from './runtime-interrupt.ts';
import {attachmentTransportLimits} from './image-input.ts';
import {controlError,validateControlRoot,validateRuntimeDirectory,samePlatformPath} from './remote-control-identity.ts';
import {requestRuntimeIdleStop,type IdleRetirementExpected} from './runtime-idle-retirement.ts';
import {atomicRenameSync,scanWindowsRuntimeProcesses,windowsPrivateAclCheck,windowsProcessAlive,windowsRealPathMatches} from './windows-control-platform.ts';
export {controlError} from './remote-control-identity.ts';

export interface ControlRuntimeRecord {runtime_directory:string;lease_sha256:string;runner:string;mcpScript?:string;project_id?:string}
export interface ControlStageFile {name:string;size:number}
export interface RuntimeStage {id:string;requestId:string;directory:string;record:ControlRuntimeRecord;bootstrapHash:string;files:Array<ControlStageFile&{temporary:string;destination:string;fd:number;written:number}>;finished:boolean;commandId?:string}
export const controlCommandLimit=Math.ceil(attachmentTransportLimits.imageTotalBytes/3)*4+4*1024*1024;
export const controlStageMaxChunkBytes=256*1024;
const fail=(code='RUNTIME_OWNER_UNVERIFIED'):never=>{throw controlError(code);};
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==='ENOENT';
const uid=()=>process.getuid?.();
const statSignature=(s:fs.Stats)=>`${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.mode}:${s.uid}`;
const fsyncAsync=(fd:number)=>new Promise<void>((resolve,reject)=>fs.fsync(fd,error=>error?reject(error):resolve()));
const closeAsync=(fd:number)=>new Promise<void>((resolve,reject)=>fs.close(fd,error=>error?reject(error):resolve()));
function privateStat(file:string,kind:'file'|'directory',max=Infinity){
  const s=fs.lstatSync(file);
  if(s.isSymbolicLink()||!(kind==='file'?s.isFile():s.isDirectory())||kind==='file'&&(s.nlink!==1||s.size>max)||
    process.platform!=='win32'&&((s.mode&0o077)||s.uid!==uid()))fail();
  return s;
}
function readPrivate(file:string,max=16384,optional=false):{bytes:Buffer;value:any}|null{
  try{privateStat(file,'file',max);const bytes=fs.readFileSync(file);if(bytes.length>max)fail();return{bytes,value:JSON.parse(bytes.toString('utf8'))};}
  catch(e){if(optional&&missing(e))return null;throw e;}
}
/** Read and parse a private JSON file without retaining its raw Buffer alongside
 * the parsed object (critical for large vision-image command files). */
function readPrivateJson(file:string,max=16384,optional=false):{stat:fs.Stats;value:any}|null{
  try{
    const stat=privateStat(file,'file',max);
    const text=fs.readFileSync(file,'utf8');
    if(Buffer.byteLength(text)>max)fail();
    return{stat,value:JSON.parse(text)};
  }catch(e){if(optional&&missing(e))return null;throw e;}
}
function atomic(file:string,value:unknown){
  const tmp=file+'.'+randomBytes(16).toString('hex')+'.tmp',fd=fs.openSync(tmp,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  let primaryError: unknown;
  try { atomicRenameSync(tmp, file); } catch (e) { primaryError = e; }
  try { fs.unlinkSync(tmp); } catch (e) { if (primaryError === undefined && !missing(e)) throw e; }
  if (primaryError !== undefined) throw primaryError;
}

/** No generic execution or file API: every entry is rooted in a private
 * runtime and its original worker lease. The daemon never changes cwd. */
export class RemoteControlRuntime {
  readonly root:string;
  /** Bounded stat-validated cache of already-verified claimed inbox files so
   * stage()+commit() do not re-read and re-stringify a multi-MiB prior image
   * command file twice when neither the command nor accepted receipt changed. */
  private verifiedInboxCache=new Map<string,{cmdSig:string;accPath:string;accSig:string}>();
  constructor(root:string){
    this.root=root;
    validateControlRoot(root);
  }
  directory(record:ControlRuntimeRecord,create=false){
    if(!record||typeof record.runtime_directory!=='string'||!/^[a-f0-9]{64}$/.test(record.lease_sha256))fail();
    return validateRuntimeDirectory(this.root,record.runtime_directory,create);
  }
  bootstrap(record:ControlRuntimeRecord){
    const directory=this.directory(record),file=path.join(directory,'runtime-bootstrap.json');
    const value=readDurableBootstrap(file,record.lease_sha256);
    if(!samePlatformPath(value.command_file,path.join(directory,'runtime-command-'+value.control_lease+'.json')))fail();
    return{value,hash:hash(fs.readFileSync(file))};
  }
  inspect(record:ControlRuntimeRecord){
    const directory=this.directory(record,true),b=readPrivate(path.join(directory,'runtime-bootstrap.json'),16384,true),o=readPrivate(path.join(directory,durableOwnerFilename),8192,true);
    if(o&&!b)fail();
    if(b&&(!samePlatformPath(b.value.runtime_directory,directory)||typeof b.value.control_lease!=='string'))fail();
    if(b?.value.durable===true&&(!o||o.value.lease_sha256!==durableLeaseDigest(b.value.control_lease)||!['running','closed'].includes(o.value.state)))fail();
    return{existing:!!b,bootstrap_sha256:b?hash(b.bytes):null,owner:o?.value??null,owner_sha256:o?hash(o.bytes):null};
  }
  owner(record:ControlRuntimeRecord){
    this.bootstrap(record);const saved=readPrivate(path.join(record.runtime_directory,durableOwnerFilename),8192,true);if(!saved)return{owner:null,alive:null};
    const owner=saved.value;if(owner.version!==1||owner.lease_sha256!==record.lease_sha256||!Number.isSafeInteger(owner.pid)||owner.pid<1||!['running','closed'].includes(owner.state))fail();
    let alive:boolean|null=null;
    if(process.platform==='linux'){
      try{const proc='/proc/'+owner.pid,s=fs.statSync(proc),stat=fs.readFileSync(proc+'/stat','utf8');alive=s.uid===uid()&&stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/)[19]===owner.start_ticks&&fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()===owner.boot_id;}
      catch(e){if(['ENOENT','ESRCH'].includes((e as NodeJS.ErrnoException).code??''))alive=false;else throw e;}
    }else if(process.platform==='win32'){
      alive=windowsProcessAlive(owner);
    }
    return{owner,alive};
  }
  async start(record:ControlRuntimeRecord,bootstrap:string,expected?:string|null,priorStopped?:boolean){
    return this.startInspected(record,bootstrap,this.inspect(record),expected,priorStopped);
  }
  async startChecked(record:ControlRuntimeRecord,bootstrap:string){
    const prior=this.inspect(record);
    // Existing ownership still requires the Host's independent stop proof.
    // The service lock spans this inspection and a fresh worker's spawn.
    if(prior.existing)return{status:'needs_verification' as const,bootstrap_sha256:prior.bootstrap_sha256};
    const result=await this.startInspected(record,bootstrap,prior);
    return{status:'spawned' as const,...result};
  }
  private async startInspected(record:ControlRuntimeRecord,bootstrap:string,prior:ReturnType<RemoteControlRuntime['inspect']>,expected?:string|null,priorStopped?:boolean){
    const directory=record.runtime_directory;
    if(prior.existing){
      if(expected!==prior.bootstrap_sha256||priorStopped!==true)fail('RUNTIME_RECOVERY_PENDING');
      const priorDshHome=typeof prior.owner?.dsh_home==='string'&&prior.owner.dsh_home?prior.owner.dsh_home:undefined;
      const priorProvider=typeof prior.owner?.provider==='string'&&prior.owner.provider?prior.owner.provider:'claude';
      if(process.platform==='linux'){
        const populated = runtimeCgroupPopulated(prior.owner, prior.owner?.lease_sha256, uid()!);
        let running = populated;
        if(running === undefined)try{
          running = await scanLinuxRuntimeProcesses({provider:priorProvider,runtime_directory:directory,
            ...(priorDshHome?{dsh_home:priorDshHome}:{})},{uid:uid()!,selfPid:process.pid});
        }catch(error){
          throw Object.assign(controlError('REMOTE_RUNTIME_UNCONFIRMED'),{diagnostic:runtimeScanDiagnostic(error,'proc_scan')});
        }
        if(running)throw Object.assign(controlError('RUNTIME_STILL_RUNNING'),populated === true ?
          {diagnostic:{stage:'cgroup_events',cgroup_checked:true,cgroup_isolated:true}} : {});
      }
      if(process.platform==='win32'&&await scanWindowsRuntimeProcesses({runtime_directory:directory,...(priorDshHome?{dsh_home:priorDshHome}:{})},process.pid))fail('RUNTIME_RECOVERY_PENDING');
      const current=this.inspect(record);if(current.bootstrap_sha256!==expected||current.owner_sha256!==prior.owner_sha256)fail();
    }else if(expected!==undefined&&expected!==null)fail();
    const b=JSON.parse(bootstrap);
    if(b.protocol_version!==3||b.durable!==true||b.parent_stdin!==false||!samePlatformPath(b.runtime_directory,directory)||
      typeof b.control_lease!=='string'||durableLeaseDigest(b.control_lease)!==record.lease_sha256||!samePlatformPath(b.command_file,path.join(directory,'runtime-command-'+b.control_lease+'.json')))fail();
    if(prior.owner?.lease_sha256===record.lease_sha256)fail('RUNTIME_RECOVERY_PENDING');
    this.codeFile(record.runner);
    atomic(path.join(directory,'runtime-bootstrap.json'),b);
    const claim=path.join(directory,'runtime-launch-'+record.lease_sha256+'.json');let fd:number;
    try{fd=fs.openSync(claim,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail('RUNTIME_RECOVERY_PENDING');throw e;}
    try{fs.writeFileSync(fd,JSON.stringify({version:1,lease_sha256:record.lease_sha256,...(prior.owner_sha256?{previous_owner_sha256:prior.owner_sha256}:{})}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    const args = [record.runner,path.join(directory,'runtime-bootstrap.json')];
    if(!await tryLaunchRuntimeScope(record.lease_sha256,directory,process.execPath,args)){
      await new Promise<void>((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd:directory,detached:true,stdio:'ignore',env:process.env,windowsHide:true});child.once('error',()=>reject(controlError('RUNTIME_COMMAND_FAILED')));child.once('spawn',()=>{child.unref();resolve();});});
    }
    return{spawned:true};
  }
  private codeFile(file:string){
    if(typeof file!=='string'||path.basename(file)!=='crossnode-persistent-session.mjs')fail();
    const relative=path.relative(this.root,file);
    if(!relative||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||(process.platform==='win32'?!windowsRealPathMatches(file):fs.realpathSync(file)!==file))fail();
    const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>32*1024*1024||process.platform!=='win32'&&(s.uid!==uid()||(s.mode&0o022)))fail();
  }
  bind(record:ControlRuntimeRecord,endpoint:string){
    this.bootstrap(record);if(typeof endpoint!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(endpoint)||Number(endpoint.split(':').at(-1))>65535)fail('RUNTIME_FILE_PREPARATION_FAILED');
    atomic(path.join(record.runtime_directory,'runtime-endpoint-'+record.lease_sha256.slice(0,32)+'.json'),{endpoint});return{bound:true};
  }
  revokeEndpoint(record:ControlRuntimeRecord){
    this.bootstrap(record);
    atomic(path.join(record.runtime_directory,'runtime-endpoint-'+record.lease_sha256.slice(0,32)+'.json'),{revoked:true,reason:'host_restarted'});
    return{revoked:true};
  }
  requestStop(record:ControlRuntimeRecord){
    const {value}=this.bootstrap(record);atomic(path.join(record.runtime_directory,'runtime-close-'+record.lease_sha256.slice(0,32)+'.json'),{version:1,lease:value.control_lease,action:'close'});return{published:true};
  }
  async requestIdleStop(record:ControlRuntimeRecord,expected:IdleRetirementExpected){
    const {value}=this.bootstrap(record),proof=this.owner(record);
    if(proof.alive===false||proof.owner?.state==='closed')return{status:'unknown' as const};
    return requestRuntimeIdleStop(record.runtime_directory,value.control_lease,expected);
  }
  stage(record:ControlRuntimeRecord,files:ControlStageFile[],requestId:string):RuntimeStage{
    const {value,hash:bootstrapHash}=this.bootstrap(record),directory=record.runtime_directory;
    this.assertNotStopped(record,value.control_lease);
    if(!Array.isArray(files)||files.length!==4)fail('INVALID_REQUEST');
    const names=new Set<string>();for(let i=0;i<files.length;i++){
      const f=files[i];if(!f||typeof f.name!=='string'||f.name.length>512||path.basename(f.name)!==f.name||/[\\\0]/.test(f.name)||names.has(f.name)||!Number.isSafeInteger(f.size)||f.size<0||f.size>(i===3?controlCommandLimit:1048576))fail('INVALID_REQUEST');names.add(f.name);
    }
    const token=files[0].name;
    if(!token.endsWith('.token')||files[1].name!==token.slice(0,-6)+'.bridge.json'||files[2].name!==token.slice(0,-6)+'.mcp.json'||!samePlatformPath(path.join(directory,files[3].name),value.command_file))fail('INVALID_REQUEST');
    this.assertInboxClaimed(record,value.command_file);
    const id=randomBytes(16).toString('hex'),stage:RuntimeStage={id,requestId,directory,record,bootstrapHash,files:[],finished:false};
    try{for(const f of files){const destination=path.join(directory,f.name),temporary=destination+'.control-'+id+'.tmp';stage.files.push({...f,destination,temporary,fd:fs.openSync(temporary,'wx',0o600),written:0});}}catch(e){this.discard(stage);throw e;}
    return stage;
  }
  chunk(stage:RuntimeStage,index:number,offset:number,bytes:Buffer){
    const file=stage.files[index];if(stage.finished||!file||!Number.isInteger(index)||offset!==file.written||bytes.length>controlStageMaxChunkBytes||offset+bytes.length>file.size||stage.files.slice(0,index).some(f=>f.written!==f.size)||stage.files.slice(index+1).some(f=>f.written!==0))fail('INVALID_REQUEST');
    let written=0;while(written<bytes.length)written+=fs.writeSync(file.fd,bytes,written,bytes.length-written);file.written+=written;
  }
  private finalizeStagedCommand(stage:RuntimeStage){
    const command=readPrivateJson(stage.files[3].temporary,controlCommandLimit)!.value;
    const {value}=this.bootstrap(stage.record);
    if(typeof command.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(command.id)||command.input?.dsh_lease_id!==value.control_lease)fail('INVALID_REQUEST');
    stage.commandId=command.id;stage.finished=true;return{stage_id:stage.id};
  }
  finishStage(stage:RuntimeStage){
    if(stage.finished||stage.files.some(f=>f.written!==f.size))fail('INVALID_REQUEST');
    for(const f of stage.files){fs.fsyncSync(f.fd);fs.closeSync(f.fd);f.fd=-1;}
    return this.finalizeStagedCommand(stage);
  }
  /** Flush and close all 4 staged files concurrently off the event loop so large
   * turn staging never blocks unrelated sessions on the shared control daemon. */
  async finishStageAsync(stage:RuntimeStage){
    if(this.finishStage!==defaultFinishStage)return this.finishStage(stage);
    if(stage.finished||stage.files.some(f=>f.written!==f.size))fail('INVALID_REQUEST');
    const results = await Promise.allSettled(stage.files.map(async f=>{
      const fd=f.fd;
      if(fd<0)return;
      try{await fsyncAsync(fd);}
      finally{f.fd=-1;await closeAsync(fd).catch(()=>{});}
    }));
    // Do not discard a file while a sibling flush is still using its descriptor.
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    return this.finalizeStagedCommand(stage);
  }
  commit(stage:RuntimeStage){
    if(!stage.finished||!stage.commandId)fail('INVALID_REQUEST');
    const {value,hash:current}=this.bootstrap(stage.record);if(current!==stage.bootstrapHash)fail();
    this.assertNotStopped(stage.record,value.control_lease);
    this.assertInboxClaimed(stage.record,value.command_file);
    const accepted=path.join(stage.directory,'runtime-accepted-'+stage.record.lease_sha256+'-'+hash(stage.commandId!)+'.json');
    if(fs.existsSync(accepted))fail('IDEMPOTENCY_CONFLICT');
    this.verifiedInboxCache.delete(value.command_file);
    for(const f of stage.files)atomicRenameSync(f.temporary,f.destination);
    return{committed:true};
  }
  discard(stage:RuntimeStage){for(const f of stage.files){if(f.fd>=0){try{fs.closeSync(f.fd);}catch{}f.fd=-1;}try{fs.unlinkSync(f.temporary);}catch(e){if(!missing(e))throw e;}}}
  private assertNotStopped(record:ControlRuntimeRecord,lease:string){
    const request=readPrivate(path.join(record.runtime_directory,'runtime-close-'+record.lease_sha256.slice(0,32)+'.json'),1024,true);
    if(request?.value.version===1&&request.value.action==='close'&&request.value.lease===lease)fail('CANCELLED');
  }
  private assertInboxClaimed(record:ControlRuntimeRecord,commandFile:string){
    let cmdStat:fs.Stats;
    try{cmdStat=privateStat(commandFile,'file',controlCommandLimit);}
    catch(e){if(missing(e)){this.verifiedInboxCache.delete(commandFile);return;}throw e;}
    const cmdSig=statSignature(cmdStat);
    const cached=this.verifiedInboxCache.get(commandFile);
    if(cached&&cached.cmdSig===cmdSig){
      try{
        const accStat=privateStat(cached.accPath,'file',16384);
        if(statSignature(accStat)===cached.accSig)return;
      }catch{/* Re-verify in full if accepted receipt disappeared or changed. */}
      this.verifiedInboxCache.delete(commandFile);
    }
    const prior=readPrivateJson(commandFile,controlCommandLimit,true);if(!prior)return;
    const id=prior.value.id;if(typeof id!=='string')fail();
    const accPath=path.join(record.runtime_directory,'runtime-accepted-'+record.lease_sha256+'-'+hash(id)+'.json');
    const accepted=readPrivateJson(accPath,16384,true);
    if(!accepted||accepted.value.id!==id||accepted.value.lease_sha256!==record.lease_sha256||accepted.value.request_sha256!==hash(JSON.stringify(prior.value)))throw controlError('BUSY');
    if(this.verifiedInboxCache.size>=64){
      const oldest=this.verifiedInboxCache.keys().next().value;
      if(oldest!==undefined)this.verifiedInboxCache.delete(oldest);
    }
    this.verifiedInboxCache.set(commandFile,{cmdSig:statSignature(prior.stat),accPath,accSig:statSignature(accepted.stat)});
  }
  write(record:ControlRuntimeRecord,name:string,bytes:Buffer){
    const {value}=this.bootstrap(record);if(bytes.length>1024*1024)fail('INVALID_REQUEST');
    if(name===runtimeInterruptFilename(value.control_lease)){
      const request=runtimeInterruptRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
      const command=readPrivateJson(value.command_file,controlCommandLimit,true);
      if(request.lease!==value.control_lease||command?.value.id!==request.session_id)fail('SCOPE_DENIED');
      atomic(path.join(record.runtime_directory,name),request);return{published:true};
    }
    const request=runtimeControlRequest.parse(JSON.parse(bytes.toString('utf8')));
    if(request.lease!==value.control_lease||name!==controlFilename(value.control_lease,request.id))fail('SCOPE_DENIED');
    atomic(path.join(record.runtime_directory,name),request);return{published:true};
  }
  remove(record:ControlRuntimeRecord,name:string,lastCommandId?:string){
    const {value}=this.bootstrap(record);
    if(typeof name!=='string'||path.basename(name)!==name||/[\\\0]/.test(name))fail('SCOPE_DENIED');
    const command=name===path.basename(value.command_file),control=name.startsWith('runtime-control-'+value.control_lease+'-')&&/^[a-f0-9]{64}\.json$/.test(name.slice(('runtime-control-'+value.control_lease+'-').length));
    if(!command&&!control&&name!==runtimeInterruptFilename(value.control_lease)&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(token|bridge\.json|mcp\.json)$/.test(name))fail('SCOPE_DENIED');
    if(command){const saved=readPrivateJson(value.command_file,controlCommandLimit,true);if(saved&&(!lastCommandId||saved.value.id!==lastCommandId))return{removed:false};}
    const file=path.join(record.runtime_directory,name);try{privateStat(file,'file',controlCommandLimit);fs.unlinkSync(file);if(command)this.verifiedInboxCache.delete(value.command_file);return{removed:true};}catch(e){if(missing(e))return{removed:false};throw e;}
  }
}
const defaultFinishStage=RemoteControlRuntime.prototype.finishStage;
