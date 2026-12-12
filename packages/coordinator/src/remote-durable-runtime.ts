import {createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {setTimeout as delay} from 'node:timers/promises';
import type {ClientChannel,SFTPWrapper} from 'ssh2';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {Nodes,nodeRuntimeHash,remoteCommand,shellQuote} from './nodes.ts';
import {writeRemoteRuntimeFile,RemoteRuntimeFileError} from './remote-runtime-files.ts';
import {parseDurableFrame,durableMaxFrameBytes} from '../../agent-host/src/durable-runtime.ts';
import type {DurableCursor} from '../../agent-host/src/durable-runtime.ts';
import {remoteDurableConfigPublication} from './remote-durable-config.ts';
import {publishRemoteDurableTurn,remoteDurableTurnScript} from './remote-durable-turn.ts';
import {remoteDurableObserverScript} from './remote-durable-observer.ts';
import {openControlledRuntime} from './remote-controlled-runtime.ts';
import {durableObserverProgress, observerRetry} from './durable-observer-progress.ts';
import type {RemoteControlDiagnosticListener,RemoteControlTimingListener} from './remote-control-client.ts';
import { readRuntimeOwnerContext } from '../../agent-host/src/runtime-context-receipt.ts';
import type { RuntimeContextReceipt } from '../../agent-host/src/runtime-context-receipt.ts';
import {retirementBackoffMs, RuntimeStopVerificationError, waitForRemoteRuntimeStop, type VerifyRemoteRuntimeStop} from './remote-runtime-stop-verification.ts';
export {retireRemoteDurableRuntime,RETIREMENT_POLL_BACKOFF_MS,retirementBackoffMs} from './remote-durable-retirement.ts';

export interface RemoteDurableRuntimeRecord {
  node_id:string;node_runtime_hash:string;project_id:string;runtime_directory:string;
  lease_sha256:string;runner:string;mcpScript:string;
  control_script?:string;control_version?:string;
}
export interface RemoteDurableRuntimeOptions {
  expected_execution_uid?: number;
  nodes:Nodes;record:RemoteDurableRuntimeRecord;hostPort?:number;bootstrap?:string;signal:AbortSignal;
  revokeEndpoint?:boolean;
  bundleVerification?:{roots:string[];hashes:Record<string,string>;sizes:Record<string,number>};
  cursor?:DurableCursor;
  onFrame:(frame:Record<string,any>,seq:number,offset:number)=>void;
  onConnection?:(connected:boolean,synchronized?:boolean)=>void;
  onTerminal?:(error:Error)=>void;
  verifyStopped?:VerifyRemoteRuntimeStop;
  onObserverStalled?:(channel:ClientChannel)=>void;
  onTiming?:RemoteControlTimingListener;
  onDiagnostic?:RemoteControlDiagnosticListener;
  onClientReleased?:()=>void;
}
type Transport={
  endpointFile:string;record:RemoteDurableRuntimeRecord;verifiesStop:true;
  mcpCommand:string;mcpScript:string;endpoint:string;
  cursor():DurableCursor;
  wakeObserver?(): boolean;
  write(name:string,bytes:string|Buffer,atomic?:boolean,beforePublish?:()=>void):Promise<void>;
  remove(name:string):Promise<void>;
  prepareTurn(files:Array<{name:string;bytes:string|Buffer}>,command:{name:string;bytes:string|Buffer},onPrepared:()=>void,beforePublish:()=>void,allowSingle?:boolean):Promise<void>;
  close():Promise<{context?:RuntimeContextReceipt}|void>;
  closeIfIdle?(expected:import('../../agent-host/src/runtime-idle-retirement.ts').IdleRetirementExpected):Promise<boolean>;
};
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64');
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const durableCommandErrors:Record<string,[string,string]>={
  'Prior durable runtime is not confirmed closed':['RUNTIME_RECOVERY_PENDING','旧云端会话仍在运行，尚未完成接管或关闭；原上下文已保留。'],
  'This durable launch already has an owned bootstrap; attach instead':['RUNTIME_RECOVERY_PENDING','该云端运行已存在，请接回原运行；不会重复启动。'],
  'Prior durable ownership is incomplete':['RUNTIME_OWNER_UNVERIFIED','旧云端会话的归属记录不完整，尚不能替换运行进程。'],
  'Prior durable binding changed':['RUNTIME_OWNER_UNVERIFIED','旧云端会话的运行绑定发生变化，尚不能替换。'],
  'Invalid prior durable file':['RUNTIME_OWNER_UNVERIFIED','旧云端会话的私有文件校验未通过。'],
  'Invalid durable directory':['RUNTIME_OWNER_UNVERIFIED','云端会话目录的归属或权限校验未通过。'],
  'Invalid durable bootstrap':['RUNTIME_OWNER_UNVERIFIED','云端会话启动配置的归属或权限校验未通过。'],
  'Invalid durable owner':['RUNTIME_OWNER_UNVERIFIED','云端会话进程的归属记录校验未通过。'],
  'Durable owner changed':['RUNTIME_OWNER_UNVERIFIED','云端会话的运行归属已变化；原运行不会被覆盖。'],
  'Durable bootstrap preparation failed':['RUNTIME_FILE_PREPARATION_FAILED','云端启动配置准备失败，尚未启动会话进程。'],
  'Observer endpoint preparation failed':['RUNTIME_FILE_PREPARATION_FAILED','云端工具连接配置未确认，尚未开放会话工具。'],
  'Invalid observer endpoint':['RUNTIME_FILE_PREPARATION_FAILED','云端工具连接地址校验未通过。'],
  'Invalid observer cursor':['RUNTIME_OWNER_UNVERIFIED','云端会话读取位置校验未通过。'],
  'Durable observer reader failed':['RUNTIME_COMMAND_FAILED','云端会话观察进程未能启动，原会话不会被重放。'],
};
/** Remote stderr is diagnostic input, never a user-facing string: Node can
 * include source lines and arbitrary filesystem values in its error output. */
function durableCommandFailure(stderr:string,phase:string):CrossnodeError {
  for(const line of stderr.split(/\r?\n/)){
    if(!line.startsWith('Error: '))continue;
    const known=durableCommandErrors[line.slice(7)];
    if(known)return new CrossnodeError(...known);
  }
  return new CrossnodeError('RUNTIME_COMMAND_FAILED',`云端会话${phase}未通过，原消息未自动重发。`);
}
const inspectLaunchScript=String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString()),root=q.runtime_directory;
const ds=fs.lstatSync(root);if(!ds.isDirectory()||ds.isSymbolicLink()||(ds.mode&0o077)||ds.uid!==process.getuid())throw Error('Invalid durable directory');
const read=name=>{try{const file=path.join(root,name),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid prior durable file');return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const bootstrap=read('runtime-bootstrap.json'),owner=read('runtime-durable-owner.json');
if(owner&&!bootstrap)throw Error('Prior durable ownership is incomplete');
if(bootstrap){
 if(bootstrap.runtime_directory!==root||typeof bootstrap.control_lease!=='string')throw Error('Prior durable binding changed');
 const hash=crypto.createHash('sha256').update(bootstrap.control_lease).digest('hex');
 if(hash===q.lease_sha256)throw Error('This durable launch already has an owned bootstrap; attach instead');
 if(bootstrap.durable===true&&(!owner||owner.lease_sha256!==hash||!['running','closed'].includes(owner.state)))throw Error('Prior durable ownership is incomplete');
}
console.log(JSON.stringify({existing:!!bootstrap}));
`;
const launchScript=String.raw`
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString()),f=path.join(q.runtime_directory,'runtime-bootstrap.json');
const s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid durable bootstrap');
const b=JSON.parse(fs.readFileSync(f,'utf8'));
if(b.durable!==true||b.parent_stdin!==false||b.runtime_directory!==q.runtime_directory||crypto.createHash('sha256').update(b.control_lease).digest('hex')!==q.lease_sha256)throw Error('Durable owner changed');
// An uncertain launch is never retried. An exclusive claim also fences a
// second observer/Host that accidentally attempts to launch this same lease.
const claim=fs.openSync(path.join(q.runtime_directory,'runtime-launch-'+q.lease_sha256+'.json'),'wx',0o600);
try{fs.writeFileSync(claim,JSON.stringify({version:1,lease_sha256:q.lease_sha256}));fs.fsyncSync(claim);}finally{fs.closeSync(claim);}
const child=cp.spawn(process.execPath,[q.runner,f],{cwd:q.runtime_directory,detached:true,stdio:'ignore',env:process.env});
child.once('error',()=>{process.exitCode=1;});child.once('spawn',()=>{child.unref();console.log(JSON.stringify({spawned:true}));});
`;
// Configuration and launch share one execution-user process. A definite
// configuration rejection is distinguishable from an uncertain launch;
// transport loss at either step still cannot justify launching again.
export const durableBootstrapLaunchScript=String.raw`
const prepared=(()=>{try{
${remoteDurableConfigPublication}
if(name!=='runtime-bootstrap.json')throw Error('Invalid durable bootstrap');
return true;
}catch{process.stderr.write('Error: Durable bootstrap preparation failed\n');process.exitCode=1;return false;}})();
if(prepared){${launchScript}}
`;
const ownerScript=String.raw`
const fs=require('fs'),path=require('path');const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString());
let owner=null,alive=null;try{const f=path.join(q.runtime_directory,'runtime-durable-owner.json'),s=fs.lstatSync(f);
if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8192||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid durable owner');
owner=JSON.parse(fs.readFileSync(f,'utf8'));if(owner.lease_sha256!==q.lease_sha256)throw Error('Durable owner changed');
try{const p='/proc/'+owner.pid,s=fs.statSync(p),v=fs.readFileSync(p+'/stat','utf8');alive=s.uid===process.getuid()&&v.slice(v.lastIndexOf(')')+2).trim().split(/\s+/)[19]===owner.start_ticks&&fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()===owner.boot_id;}catch(e){if(['ENOENT','ESRCH'].includes(e.code))alive=false;else throw e;}
}catch(e){if(e.code!=='ENOENT')throw e;}console.log(JSON.stringify({owner,alive}));
`;
const closeScript=String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString());
const f=path.join(q.runtime_directory,'runtime-bootstrap.json'),s=fs.lstatSync(f);
if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid durable bootstrap');
const b=JSON.parse(fs.readFileSync(f,'utf8'));
if(b.runtime_directory!==q.runtime_directory||crypto.createHash('sha256').update(b.control_lease).digest('hex')!==q.lease_sha256)throw Error('Durable owner changed');
const target=path.join(q.runtime_directory,'runtime-close-'+q.lease_sha256.slice(0,32)+'.json'),temp=target+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({version:1,lease:b.control_lease,action:'close'}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
try{fs.renameSync(temp,target);}finally{try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}console.log(JSON.stringify({published:true}));
`;

/** Start once, observe many times. No reconnect path invokes the launcher or
 * republishes a model command. The event cursor advances only after onFrame
 * returns, allowing the coordinator to durably commit before acknowledgement. */
export async function openRemoteDurableRuntime(options:RemoteDurableRuntimeOptions):Promise<Transport>{
  if(options.record.control_script!==undefined||options.record.control_version!==undefined)
    return openControlledRuntime(options);
  const {nodes,record}=options,config=nodes.config(record.node_id);
  if(config.remote_platform==='windows'||!path.posix.isAbsolute(record.runtime_directory)||!/^[a-f0-9]{64}$/.test(record.lease_sha256))throw new Error('Invalid remote durable runtime.');
  const endpointName='runtime-endpoint-'+record.lease_sha256.slice(0,32)+'.json',endpointFile=record.runtime_directory+'/'+endpointName;
  let cursor={...(options.cursor??{seq:0,offset:0})},closed=false,closing:Promise<{context?:RuntimeContextReceipt}|void>|undefined;
  let forward:Awaited<ReturnType<Nodes['forward']>>|undefined,sftp:SFTPWrapper|undefined,opening:Promise<SFTPWrapper>|undefined;
  let observer:ClientChannel|undefined,loop:Promise<void>|undefined,readySeen=options.bootstrap===undefined;
  let initialBinding:Promise<void>|undefined;
  let forwardGeneration=0,bridgeUnavailable=false;
  const lifetime=new AbortController();
  // Caller cancellation stops observation. Explicit close owns remote shutdown;
  // an unexpected SSH disconnect never aborts this signal.
  const signal=AbortSignal.any([options.signal,lifetime.signal]);
  const assertNode=()=>{if(nodeRuntimeHash(nodes.config(record.node_id))!==record.node_runtime_hash)throw new CrossnodeError('NODE_CONFIG_CHANGED','The durable runtime node changed; prior ownership is retained.');};
  const command=async(script:string,commandSignal:AbortSignal=signal,input?:string)=>{
    const deadline=new AbortController(),combined=AbortSignal.any([commandSignal,deadline.signal]);
    let channel:ClientChannel|undefined;
    const timer=setTimeout(()=>{deadline.abort();channel?.close();},12000);
    try{
      assertNode();await nodes.ensureConnected(record.node_id,combined);assertNode();
      channel=await nodes.exec(record.node_id,remoteCommand(config,['-e',script,encode(record)]),{project_id:record.project_id,signal:combined});
      const current=channel;
      return await new Promise<string>((resolve,reject)=>{
        let output='',stderr='',settled=false;
        const cancel=()=>{current.close();done(new CrossnodeError(commandSignal.aborted?'CANCELLED':'DISCONNECTED','Durable observation cancelled or timed out.'));};
        const done=(error?:Error)=>{if(settled)return;settled=true;combined.removeEventListener('abort',cancel);error?reject(error):resolve(output);};
        combined.addEventListener('abort',cancel,{once:true});
        current.on('data',(bytes:Buffer)=>{output+=bytes;if(Buffer.byteLength(output)>16384)done(new Error('Durable observation exceeds bound.'));});
        current.stderr.on('data',(bytes:Buffer)=>{if(Buffer.byteLength(stderr)<8192)stderr+=bytes.toString('utf8').slice(0,8192-stderr.length);});
        current.once('error',()=>done(new CrossnodeError('DISCONNECTED','Durable observer disconnected.')));
        current.once('close',(code?:number)=>done(code===0?undefined:code===undefined||code===null
          ?new CrossnodeError('DISCONNECTED','Durable observer channel closed before its result was confirmed.')
          :durableCommandFailure(stderr,script===inspectLaunchScript?'启动前检查':script===ownerScript?'进程检查':script===durableBootstrapLaunchScript?'启动':'停止请求')));
        if(combined.aborted)cancel();else current.end(input);
      });
    }catch(error){if(deadline.signal.aborted&&!commandSignal.aborted)throw new CrossnodeError('DISCONNECTED','Durable observation timed out.');throw error;}
    finally{clearTimeout(timer);deadline.abort();channel?.close();}
  };
  const getSftp=async()=>{
    if(sftp)return sftp;if(opening)return opening;
    opening=(async()=>{
      await nodes.ensureConnected(record.node_id,signal);assertNode();
      const current=await nodes.sftp(record.node_id,{project_id:record.project_id,signal});
      const invalidate=()=>{if(sftp===current)sftp=undefined;};current.on('error',invalidate);current.on('close',invalidate);current.on('end',invalidate);
      sftp=current;return current;
    })();try{return await opening;}finally{opening=undefined;}
  };
  const owner=async(files:string[])=>{
    if(config.execution_user&&config.execution_user!==config.username){
      const script='chown -- '+shellQuote(config.execution_user)+' '+files.map(shellQuote).join(' ');
      const ch=await nodes.exec(record.node_id,script,{project_id:record.project_id,signal});
      await new Promise<void>((yes,no)=>{ch.resume();ch.stderr.resume();ch.once('error',no);ch.once('close',(c?:number)=>c===0?yes():no(new Error('Durable file ownership failed.')));});
    }
  };
  const withSftp=async<T>(work:(files:SFTPWrapper,markPublishing:()=>void)=>Promise<T>):Promise<T>=>{
    const files=await getSftp();signal.throwIfAborted();
    return await new Promise<T>((yes,no)=>{
      let publishing=false;
      let failure:Error|undefined;
      const pending=new Set<(error?:Error)=>void>();
      const detach=()=>{files.off('close',lost);files.off('error',lost);signal.removeEventListener('abort',abort);};
      const fail=(error:Error)=>{if(failure)return;failure=error;for(const done of [...pending])done(error);detach();no(error);};
      const lost=()=>fail(new RemoteRuntimeFileError(publishing?'publish':'prepare',new CrossnodeError('DISCONNECTED','Durable file transport closed.')));
      const abort=()=>fail(new CrossnodeError('CANCELLED','Durable file transport cancelled.'));
      files.once('close',lost);files.once('error',lost);signal.addEventListener('abort',abort,{once:true});
      const method=(name:'writeFile'|'unlink'|'rename')=>(...args:any[])=>{
        const callback=args.pop() as (error?:Error)=>void;let settled=false;
        const done=(error?:Error)=>{if(settled)return;settled=true;pending.delete(done);callback(error);};
        if(failure){done(failure);return;}pending.add(done);
        try{(files[name] as (...values:any[])=>void).call(files,...args,done);}catch(error){done(error as Error);}
      };
      const guarded={writeFile:method('writeFile'),unlink:method('unlink'),rename:method('rename')} as unknown as SFTPWrapper;
      work(guarded,()=>{signal.throwIfAborted();if(failure)throw failure;publishing=true;}).then(yes,no).finally(detach);
    });
  };
  const write=async(name:string,bytes:string|Buffer,atomic=false,beforePublish?:()=>void)=>{
    if(path.posix.basename(name)!==name)throw new Error('Invalid durable file name.');
    await withSftp((files,markPublishing)=>writeRemoteRuntimeFile({sftp:files,file:record.runtime_directory+'/'+name,bytes,atomic,prepareOwner:file=>owner([file]),beforePublish:()=>{beforePublish?.();markPublishing();}}));
  };
  const remove=async(name:string)=>{
    if(path.posix.basename(name)!==name)throw new Error('Invalid durable file name.');
    await withSftp(files=>new Promise<void>((yes,no)=>files.unlink(record.runtime_directory+'/'+name,error=>!error||(error as {code?:number}).code===2?yes():no(error))));
  };
  const bind=async(bindSignal:AbortSignal=signal)=>{
    if(options.hostPort===undefined)return;
    const generation=++forwardGeneration;bridgeUnavailable=false;
    const next=await nodes.forward(record.node_id,options.hostPort,0,{project_id:record.project_id,signal:bindSignal,
      on_disconnect:()=>{if(generation===forwardGeneration){bridgeUnavailable=true;observer?.close();}}});
    try{bindSignal.throwIfAborted();
      if(bridgeUnavailable)throw new CrossnodeError('DISCONNECTED','The tool tunnel closed before observer attachment.');
      const old=forward;forward=next;await old?.close().catch(()=>{});
    }catch(error){await next.close().catch(()=>{});throw error;}
  };
  const retry = observerRetry(signal);
  const connectObserver=async()=>{
    assertNode();await nodes.ensureConnected(record.node_id,signal);assertNode();
    const prepared=initialBinding;initialBinding=undefined;await(prepared??bind());
    signal.throwIfAborted();assertNode();
    if(options.hostPort===undefined&&options.revokeEndpoint===true){
      await write(endpointName,JSON.stringify({revoked:true,reason:'host_restarted'}),true).catch(()=>{});
    }
    // A wrapper enters the old --observe entry point after publishing the
    // endpoint. It works with already persisted old runner versions, without
    // assuming support for a new flag or consuming the reader's stdin.
    const args=options.hostPort===undefined
      ?[record.runner,'--observe',record.runtime_directory+'/runtime-bootstrap.json',record.lease_sha256,String(cursor.seq),String(cursor.offset)]
      :['-e',remoteDurableObserverScript,encode({...record,seq:cursor.seq,offset:cursor.offset,endpoint:'http://127.0.0.1:'+forward!.remotePort})];
    const channel=await nodes.exec(record.node_id,remoteCommand(config,args),{project_id:record.project_id,signal});
    if(bridgeUnavailable||signal.aborted){channel.close();throw new CrossnodeError('DISCONNECTED','The tool tunnel closed while attaching its observer.');}
    observer=channel;
    await new Promise<void>((resolve,reject)=>{
      let pending='',stderr='',settled=false,last=performance.now(),bound=options.hostPort===undefined;
      const decoder=new StringDecoder('utf8');
      const done=(error?:Error)=>{if(settled)return;settled=true;clearInterval(check);signal.removeEventListener('abort',abort);channel.close();error?reject(error):resolve();};
      const abort=()=>done(new CrossnodeError('CANCELLED','Durable observer cancelled.'));
      const check=setInterval(()=>{if(performance.now()-last>8000){
        const retire=(nodes as Nodes&{retireUnresponsiveChannel?:(id:string,channel:ClientChannel)=>void}).retireUnresponsiveChannel;
        retire?.call(nodes,record.node_id,channel);options.onObserverStalled?.(channel);
        done(new CrossnodeError('DISCONNECTED','Durable observer heartbeat was lost.'));
      }},1000);
      signal.addEventListener('abort',abort,{once:true});
      channel.on('data',(bytes:Buffer)=>{
        if(settled)return;
        last=performance.now();pending+=decoder.write(bytes);
        if(Buffer.byteLength(pending)>durableMaxFrameBytes+512*1024){done(new Error('Durable observer frame exceeds its bound.'));return;}
        let nl:number;try{while(!settled&&(nl=pending.indexOf('\n'))>=0){const line=pending.slice(0,nl);pending=pending.slice(nl+1);if(!line)continue;
          const raw=JSON.parse(line);
          if(raw.durable_observer_bound===1){
            if(bound||raw.lease_sha256!==record.lease_sha256)throw new CrossnodeError('RUNTIME_OWNER_UNVERIFIED','The observer tool binding was not confirmed.');
            if(bridgeUnavailable||signal.aborted)throw new CrossnodeError('DISCONNECTED','The tool tunnel closed during observer attachment.');
            bound=true;retry.attached();options.onConnection?.(true);
            if(bridgeUnavailable||signal.aborted){done(new CrossnodeError('DISCONNECTED','The tool tunnel ended during observer attachment.'));return;}
            continue;
          }
          if(!bound)throw new CrossnodeError('RUNTIME_FILE_PREPARATION_FAILED','The observer emitted data before its tool binding was confirmed.');
          if(raw.durable_heartbeat===1){
            const caughtUp=durableObserverProgress(raw,record.lease_sha256,cursor);
            if(caughtUp!==undefined)options.onConnection?.(true,caughtUp);
            continue;
          }
          const value=parseDurableFrame(line,record.lease_sha256,cursor);options.onFrame(value.frame,value.seq,value.offset);cursor={seq:value.seq,offset:value.offset};
          if(value.frame.type==='crossnode.runtime.ready')readySeen=true;
        }}catch(error){done(error instanceof Error?error:new Error('Invalid durable runtime frame.'));}
      });
      channel.stderr.on('data',(bytes:Buffer)=>{if(Buffer.byteLength(stderr)<8192)stderr+=bytes.toString('utf8').slice(0,8192-stderr.length);});
      channel.once('error',()=>done(new CrossnodeError('DISCONNECTED','Durable observer transport closed.')));
      channel.once('close',(code?:number)=>done(!bound
        ?bridgeUnavailable||code===undefined||code===null?new CrossnodeError('DISCONNECTED','The observer tool binding was not acknowledged.')
          :durableCommandFailure(stderr,'观察通道准备')
        :stderr.split(/\r?\n/).includes('Error: Durable observer reader failed')?durableCommandFailure(stderr,'观察通道启动'):undefined));
      if(bound){retry.attached();options.onConnection?.(true);}
      if(signal.aborted)abort();
    });
    if(observer===channel)observer=undefined;
  };
  if(options.bootstrap!==undefined){
    const b=JSON.parse(options.bootstrap);
    if(b.durable!==true||b.parent_stdin!==false||b.protocol_version!==3||b.runtime_directory!==record.runtime_directory||digest(b.control_lease)!==record.lease_sha256)throw new Error('Invalid durable launch bootstrap.');
    // Opening a loopback forward does not publish an endpoint or admit tools.
    // Overlap this independent network acquisition with owner verification and
    // launch, but retain it until every late acquisition can be cleaned up.
    const prepareBinding=new AbortController();assertNode();await nodes.ensureConnected(record.node_id,signal);assertNode();
    initialBinding=bind(AbortSignal.any([signal,prepareBinding.signal]));void initialBinding.catch(()=>{});
    try{
      const prior=JSON.parse(await command(inspectLaunchScript));
      if(prior.existing){
        const stopped=await options.verifyStopped?.(signal);
        signal.throwIfAborted();
        if(!stopped?.stopped){
          const detail=new RuntimeStopVerificationError(stopped);
          throw Object.assign(new CrossnodeError('RUNTIME_RECOVERY_PENDING',detail.message),
            {reason:detail.reason,diagnostic:detail.diagnostic});
        }
      }
    // Mark publication at the coordinator before this call. A lost launch
    // response is ambiguous; recovery below can only attach, never launch again.
    // From this boundary a launcher may have reached the server even when the
    // local abort wins. Return the owned handle below so the caller can deliver
    // an independent lease-bound stop instead of losing this runtime's identity.
      try{await command(durableBootstrapLaunchScript,signal,JSON.stringify({name:'runtime-bootstrap.json',value:b}));}
      catch(error){
        if((error as {code?:string}).code==='RUNTIME_FILE_PREPARATION_FAILED')throw error;
        /* Only attach or explicitly close after an uncertain launch; never re-launch. */
      }
    }catch(error){
      prepareBinding.abort();await initialBinding.catch(()=>{});initialBinding=undefined;
      await forward?.close().catch(()=>{});forward=undefined;throw error;
    }
  }
  const run=async()=>{
    while(!closed&&!signal.aborted){
      try{
        await connectObserver();
        if(closed||signal.aborted)return;
        const proof=JSON.parse(await command(ownerScript));
        if(proof.owner?.lease_sha256!==record.lease_sha256||proof.owner?.state==='closed'||proof.alive===false){
          options.onTerminal?.(new CrossnodeError('RUNTIME_TRANSPORT_LOST','The owned durable worker has stopped; accepted work was not replayed.'));return;
        }
      }catch(error){
        if(closed||signal.aborted)return;
        if(!['DISCONNECTED','NODE_DISCONNECTED','ECONNRESET','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','TRANSPORT_UNKNOWN',
          'SSH_TIMEOUT','SSH_CONNECTION_REFUSED','SSH_CONNECTION_RESET','SSH_NETWORK_UNREACHABLE','SSH_CONNECT_FAILED','POOL_TIMEOUT'].includes((error as {code?:string}).code??'')){
          options.onTerminal?.(error instanceof Error?error:new Error('Durable runtime identity changed.'));return;
        }
      }
      options.onConnection?.(false);
      sftp?.end();sftp=undefined;
      await forward?.close().catch(()=>{});forward=undefined;
      await retry.wait();
    }
  };
  const startupAbort=()=>{if(!readySeen&&!closed)options.onTerminal?.(new CrossnodeError('CANCELLED','Durable runtime startup was cancelled.'));};
  signal.addEventListener('abort',startupAbort,{once:true});
  if(signal.aborted)startupAbort();
  loop=run().finally(async()=>{
    await initialBinding?.catch(()=>{});initialBinding=undefined;
    observer?.close();sftp?.end();sftp=undefined;await forward?.close().catch(()=>{});forward=undefined;
  });void loop.catch(error=>options.onTerminal?.(error));
  const close=()=>closing??=(async()=>{
    // Stop the owned worker, not merely its SSH reader, then verify provider
    // cleanup. The raw lease is read only inside its private remote bootstrap.
    const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),20000);
    try{
      // Readers share the runtime cwd/bootstrap and are included in the
      // absence probe. Stop this disposable reader before verifying owned
      // execution; this does not send a signal to the detached worker.
      closed=true;lifetime.abort();observer?.close();await loop?.catch(()=>{});
      await command(closeScript,stop.signal);
      let ownerPollAttempt=0;
      while(!stop.signal.aborted){
        const proof=JSON.parse(await command(ownerScript,stop.signal));
        if(proof.owner?.lease_sha256!==record.lease_sha256)throw new Error('Durable runtime ownership changed.');
        if(proof.owner.state==='closed'){
          if(options.verifyStopped)await waitForRemoteRuntimeStop(options.verifyStopped,stop.signal,10);
          const context = readRuntimeOwnerContext(proof.owner,record.lease_sha256);
          return context ? {context} : undefined;
        }
        if(proof.alive===false){
          if(!options.verifyStopped)throw new Error('Durable runtime cleanup is unconfirmed.');
          await waitForRemoteRuntimeStop(options.verifyStopped,stop.signal,10);
          const context = readRuntimeOwnerContext(proof.owner,record.lease_sha256);
          return context ? {context} : undefined;
        }
        await delay(retirementBackoffMs(ownerPollAttempt++),undefined,{signal:stop.signal});
      }
      stop.signal.throwIfAborted();
    }catch(error){closing=undefined;if(error instanceof CrossnodeError&&(error.code==='NODE_CONFIG_CHANGED'||error instanceof RuntimeStopVerificationError))throw error;throw new CrossnodeError('RUNTIME_TERMINATION_UNCONFIRMED','The durable runtime stop could not be verified. Its ownership is retained.');}
    finally{clearTimeout(timer);closed=true;signal.removeEventListener('abort',startupAbort);lifetime.abort();observer?.close();sftp?.end();await forward?.close().catch(()=>{});await loop?.catch(()=>{});}
  })();
  return {wakeObserver:retry.wake,endpointFile,record,verifiesStop:true,mcpCommand:config.remote_node,mcpScript:record.mcpScript,endpoint:'',cursor:()=>({...cursor}),write,remove,
    prepareTurn:(files,commandFile,onPrepared,beforePublish)=>publishRemoteDurableTurn({
      open:async()=>{assertNode();await nodes.ensureConnected(record.node_id,signal);assertNode();return nodes.exec(record.node_id,remoteCommand(config,['-e',remoteDurableTurnScript,encode(record)]),{project_id:record.project_id,signal});},
      signal,files,command:commandFile,onPrepared,beforePublish,
    }),close};
}
