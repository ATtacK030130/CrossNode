import {createHash,randomUUID} from 'node:crypto';
import { readRuntimeOwnerContext } from '../../agent-host/src/runtime-context-receipt.ts';
import type { RuntimeContextReceipt } from '../../agent-host/src/runtime-context-receipt.ts';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {parseDurableFrame,durableMaxFrameBytes} from '../../agent-host/src/durable-runtime.ts';
import {Nodes,nodeControlBinding,nodeRuntimeHash,remoteCommand} from './nodes.ts';
import {ensureWindowsCnsWithLogon} from './windows-logon-exec.ts';
import {RemoteControlClient,RemoteControlRequestError,type RemoteControlDiagnosticListener,type RemoteControlTimingListener} from './remote-control-client.ts';
import type {RuntimeBundleVerification} from './remote-runtime-bundles.ts';
import {acquireRemoteToolForward} from './remote-tool-forwards.ts';
import {RemoteRuntimeFileError} from './remote-runtime-files.ts';
import type {RemoteDurableRuntimeOptions,RemoteDurableRuntimeRecord} from './remote-durable-runtime.ts';
import {retirementBackoffMs, RuntimeStopVerificationError, waitForRemoteRuntimeStop} from './remote-runtime-stop-verification.ts';
import {durableObserverProgress, observerRetry} from './durable-observer-progress.ts';
import type {IdleRetirementExpected} from '../../agent-host/src/runtime-idle-retirement.ts';

type Shared={
  key:string;
  nodeId:string;
  nodeRuntimeHash:string;
  controlScript:string;
  controlVersion:string;
  client:RemoteControlClient;
  consumers:Set<object>;
  lastUsedAt:number;
};
export interface RemoteControlClientSnapshot {
  key: string;
  node_id: string;
  node_runtime_hash: string;
  control_script: string;
  control_version: string;
  connected: boolean;
  service_epoch?: string;
  connection_generation: number;
  attempt_id: string | null;
  consumers: number;
  has_active_work: boolean;
  last_used_at: number;
  last_activity_at: number;
}
export interface RetiredControlClientSummary {
  retired: Array<{ node_id: string; control_script: string; control_version: string }>;
  retained: Array<{ node_id: string; control_script: string; control_version: string; reasons: string[] }>;
}
const canonicalWindowsWirePath=(value:string)=>{
  if(typeof value!=='string'||value.length<3||value.length>1024)return false;
  if(!/^[A-Za-z]:\/(?:[^<>:"\\|?*\x00-\x1f/]+\/)*[^<>:"\\|?*\x00-\x1f/]+$/.test(value))return false;
  return !value.split('/').slice(1).some(part=>part==='.'||part==='..'||/[ .]$/.test(part));
};
/** Existing noncanonical POSIX spellings are part of saved bootstrap/session
 * identities. Keep their proven legacy transport instead of rewriting them. */
export function supportsRemoteControl(root:string,directory:string,bytes:Buffer|undefined,platform?:'linux'|'windows'):boolean{
  if(!bytes)return false;
  if(platform==='windows'||canonicalWindowsWirePath(root))
    return canonicalWindowsWirePath(root)&&canonicalWindowsWirePath(directory)&&
      (directory.toLowerCase()===root.toLowerCase()||directory.toLowerCase().startsWith(root.toLowerCase()+'/'));
  return path.posix.isAbsolute(root)&&path.posix.normalize(root)===root&&path.posix.normalize(directory)===directory;
}
export function remoteControlIdentity(root:string,directory:string,bundle:string,bytes:Buffer|undefined,platform?:'linux'|'windows',controlVersion?:string):Pick<RemoteDurableRuntimeRecord,'control_script'|'control_version'>{
  if(!supportsRemoteControl(root,directory,bytes,platform))return{};
  return{control_script:bundle+'/crossnode-control-service.mjs',control_version:controlVersion&&/^[a-f0-9]{64}$/.test(controlVersion)?controlVersion:createHash('sha256').update(bytes!).digest('hex')};
}
const clients=new WeakMap<Nodes,Map<string,Shared>>();
export function adoptRemoteControlClient(nodes:Nodes,nodeId:string,bundleDirectory:string,controlVersion:string,client:RemoteControlClient){
  const config=nodes.config(nodeId),runtimeHash=nodeRuntimeHash(config),controlBinding=nodeControlBinding(nodes,config),script=bundleDirectory+'/crossnode-control-service.mjs';
  const hello=client.currentHello;
  if(!client.connected||hello?.root!==config.remote_root||hello.version!==controlVersion||hello.binding!==controlBinding)
    throw new CrossnodeError('NODE_CONFIG_CHANGED','Registered CNS identity does not match the verified connection.');
  client.rebindOpen(async signal=>{
    if(nodeRuntimeHash(nodes.config(nodeId))!==runtimeHash)throw new CrossnodeError('NODE_CONFIG_CHANGED','CNS node changed.');
    await nodes.ensureConnected(nodeId,signal);
    if(nodeRuntimeHash(nodes.config(nodeId))!==runtimeHash)throw new CrossnodeError('NODE_CONFIG_CHANGED','CNS node changed.');
    await ensureWindowsCnsWithLogon(nodes,nodeId,script,config.remote_root,controlVersion,controlBinding,signal);
    if(nodeRuntimeHash(nodes.config(nodeId))!==runtimeHash)throw new CrossnodeError('NODE_CONFIG_CHANGED','CNS node changed.');
    return nodes.exec(nodeId,remoteCommand(config,[script,'--connect',config.remote_root,controlVersion,controlBinding]),{project_id:'cloud-control',signal,transport:'controller'});
  });
  let pool=clients.get(nodes);if(!pool){pool=new Map();clients.set(nodes,pool);}
  const key=JSON.stringify([nodeId,runtimeHash,script,controlVersion]);
  const previous=pool.get(key);
  if(previous&&previous.client!==client){
    if(previous.client.connected){previous.lastUsedAt=Date.now();client.close();return previous.client.currentHello!;}
    previous.client.close();
  }
  pool.set(key,{key,nodeId,nodeRuntimeHash:runtimeHash,controlScript:script,controlVersion,client,consumers:new Set(),lastUsedAt:Date.now()});
  return hello;
}
export function closeRemoteControlClients(nodes:Nodes,nodeId?:string){
  const pool=clients.get(nodes);if(!pool)return;
  for(const [key,item] of pool)if(nodeId===undefined||item.nodeId===nodeId){item.client.close();pool.delete(key);}
}
export type RemoteControlIdentityRecord=Pick<RemoteDurableRuntimeRecord,'node_id'|'node_runtime_hash'|'control_script'|'control_version'>;
export function remoteControlClientKey(record:RemoteControlIdentityRecord):string{
  return JSON.stringify([record.node_id,record.node_runtime_hash,record.control_script,record.control_version]);
}
export function listRemoteControlClients(nodes:Nodes,nodeId?:string):RemoteControlClientSnapshot[]{
  const pool=clients.get(nodes);if(!pool)return[];
  const out:RemoteControlClientSnapshot[]=[];
  for(const item of pool.values()){
    if(nodeId!==undefined&&item.nodeId!==nodeId)continue;
    out.push({
      key:item.key,node_id:item.nodeId,node_runtime_hash:item.nodeRuntimeHash,
      control_script:item.controlScript,control_version:item.controlVersion,
      connected:item.client.connected,service_epoch:item.client.currentHello?.epoch,
      connection_generation:item.client.connectionGeneration,attempt_id:item.client.currentAttemptId??null,
      consumers:item.consumers.size,has_active_work:item.client.hasActiveWork,
      last_used_at:item.lastUsedAt,last_activity_at:item.client.lastActivityAt,
    });
  }
  return out;
}
/** Retire cached control clients that are superseded/unreferenced and have no
 * active consumers, subscriptions, staged turns, in-flight requests, or
 * recovery dependencies. Closing them lets idle remote daemons exit cleanly. */
export function retireUnusedRemoteControlClients(
  nodes:Nodes,
  options:{nodeId?:string;keepKeys?:ReadonlySet<string>;protectedScripts?:ReadonlySet<string>;minIdleMs?:number}={},
):RetiredControlClientSummary{
  const pool=clients.get(nodes);
  const retired:RetiredControlClientSummary['retired']=[];
  const retained:RetiredControlClientSummary['retained']=[];
  if(!pool)return{retired,retained};
  const now=Date.now();
  for(const [key,item] of [...pool.entries()]){
    if(options.nodeId!==undefined&&item.nodeId!==options.nodeId)continue;
    const reasons:string[]=[];
    if(options.keepKeys?.has(key))reasons.push('current_preparation');
    if(options.protectedScripts?.has(item.controlScript))reasons.push('protected_reference');
    if(item.consumers.size>0)reasons.push('active_consumers');
    if(item.client.hasActiveWork)reasons.push('active_work');
    if(options.minIdleMs!==undefined&&now-Math.max(item.lastUsedAt,item.client.lastActivityAt)<options.minIdleMs)
      reasons.push('recently_used');
    if(reasons.length){
      retained.push({node_id:item.nodeId,control_script:item.controlScript,control_version:item.controlVersion,reasons});
      continue;
    }
    item.client.close();
    pool.delete(key);
    retired.push({node_id:item.nodeId,control_script:item.controlScript,control_version:item.controlVersion});
  }
  return{retired,retained};
}
function remoteControlSharedFor(nodes:Nodes,record:RemoteControlIdentityRecord):Shared{
  const config=nodes.config(record.node_id);
  if(!record.control_script||!/^[a-f0-9]{64}$/.test(record.control_version??''))throw new CrossnodeError('INVALID_CONFIG','Cloud control identity is incomplete.');
  const key=remoteControlClientKey(record);
  let pool=clients.get(nodes);if(!pool){pool=new Map();clients.set(nodes,pool);}
  let shared=pool.get(key);
  if(!shared){
    const assertNode=()=>{if(nodeRuntimeHash(nodes.config(record.node_id))!==record.node_runtime_hash)throw new CrossnodeError('NODE_CONFIG_CHANGED','Cloud control node changed.');};
    const controlBinding=nodeControlBinding(nodes,config);
    shared={key,nodeId:record.node_id,nodeRuntimeHash:record.node_runtime_hash,controlScript:record.control_script,controlVersion:record.control_version!,
      consumers:new Set(),lastUsedAt:Date.now(),
      client:new RemoteControlClient({expectedRoot:config.remote_root,expectedVersion:record.control_version!,expectedBinding:controlBinding,
      connectTimeoutMs:config.remote_platform==='windows'?35000:20000,
      open:async signal=>{assertNode();await nodes.ensureConnected(record.node_id,signal);assertNode();
        await ensureWindowsCnsWithLogon(nodes,record.node_id,record.control_script!,config.remote_root,record.control_version!,controlBinding,signal);assertNode();
        return nodes.exec(record.node_id,remoteCommand(config,[record.control_script!,'--connect',config.remote_root,record.control_version!,controlBinding]),{project_id:'cloud-control',signal,transport:'controller'});},
    })};pool.set(key,shared);
  }
  shared.lastUsedAt=Date.now();
  return shared;
}
export function remoteControlClientFor(nodes:Nodes,record:RemoteControlIdentityRecord){
  return remoteControlSharedFor(nodes,record).client;
}
const transient=(e:unknown)=>['DISCONNECTED','NODE_DISCONNECTED','ECONNRESET','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','TRANSPORT_UNKNOWN',
  'SSH_TIMEOUT','SSH_CONNECTION_REFUSED','SSH_CONNECTION_RESET','SSH_NETWORK_UNREACHABLE','SSH_CONNECT_FAILED','POOL_TIMEOUT',
  'CONTROL_PROXY_EXITED','CONTROL_START_FAILED','CONTROL_CONNECT_TIMEOUT'].includes(String((e as {code?:string})?.code));

/** Reuse only an existing, identity-checked service. A cached local path is
 * never sufficient evidence that remote components are still intact. */
export async function verifyAvailableRemoteBundle(nodes:Nodes,nodeId:string,request:RuntimeBundleVerification,
  signal:AbortSignal,onTiming?:RemoteControlTimingListener):Promise<{directory:string|null}|undefined>{
  signal.throwIfAborted();
  const config=nodes.config(nodeId),runtimeHash=nodeRuntimeHash(config),controlBinding=nodeControlBinding(nodes,config),version=request.hashes['crossnode-control-service.mjs'];
  const shared=[...(clients.get(nodes)?.values()??[])].find(item=>{
    const hello=item.client.currentHello;
    return item.nodeId===nodeId&&item.client.connected&&hello?.binding===controlBinding&&
      hello.root===config.remote_root&&hello.version===version&&hello.capabilities.includes('verify_bundle');
  });
  if(!shared)return;
  const assertNode=()=>{if(nodeRuntimeHash(nodes.config(nodeId))!==runtimeHash)throw new CrossnodeError('NODE_CONFIG_CHANGED','Cloud component verification node changed.');};
  try{
    const result=await shared.client.verifyBundle(request,signal,onTiming);
    signal.throwIfAborted();assertNode();
    if(result!==undefined&&(!result||typeof result!=='object'||
      result.directory!==null&&(typeof result.directory!=='string'||!request.roots.includes(result.directory))))
      throw new CrossnodeError('REMOTE_CONTROL_PROTOCOL_ERROR','Cloud component verification response was invalid.');
    return result;
  }catch(error){signal.throwIfAborted();assertNode();if(transient(error))return;throw error;}
}

/** The control service replaces only remote preparation and observation. Each
 * original worker, journal, command claim and per-turn grant remains unchanged. */
export async function openControlledRuntime(options:RemoteDurableRuntimeOptions){
  const {nodes,record}=options,config=nodes.config(record.node_id),shared=remoteControlSharedFor(nodes,record),client=shared.client;
  const consumer={};shared.consumers.add(consumer);
  const offDiagnostic=options.onDiagnostic?client.onDiagnostic(options.onDiagnostic):undefined;
  let consumerReleased=false,loopDone=false;
  const releaseConsumer=()=>{
    if(consumerReleased)return;
    consumerReleased=true;
    shared.consumers.delete(consumer);
    shared.lastUsedAt=Date.now();
    offDiagnostic?.();
    try{options.onClientReleased?.();}catch{/* Cleanup observer cannot break runtime teardown. */}
  };
  let cursor={...(options.cursor??{seq:0,offset:0})},closed=false,readySeen=options.bootstrap===undefined;
  let forward:Awaited<ReturnType<Nodes['forward']>>|undefined,forwardGeneration=0,bridgeLost=false;
  let detachObserver:(()=>void)|undefined,loop:Promise<void>|undefined,closing:Promise<{context?:RuntimeContextReceipt}|void>|undefined;
  let retiring:Promise<boolean>|undefined;
  const terminal=async(error:Error)=>{if(retiring)await retiring.catch(()=>false);if(!closed)options.onTerminal?.(error);};
  const lifetime=new AbortController(),signal=AbortSignal.any([options.signal,lifetime.signal]);
  const assertNode=()=>{if(nodeRuntimeHash(nodes.config(record.node_id))!==record.node_runtime_hash)throw new CrossnodeError('NODE_CONFIG_CHANGED','The durable runtime node changed; ownership is retained.');};
  const assertExecutionUid=(uid:number)=>{
    if(options.expected_execution_uid!==undefined&&uid!==options.expected_execution_uid)
      throw new CrossnodeError('EXECUTION_USER_MISMATCH','Cloud control is running under a different execution user.');
  };
  const request=async<T=any>(method:string,params:Record<string,unknown>,requestSignal:AbortSignal=signal)=>{assertNode();return client.request<T>(method,params,requestSignal,undefined,options.onTiming);};
  const bind=async()=>{
    if(options.hostPort===undefined)return;
    const generation=++forwardGeneration;bridgeLost=false;
    await nodes.ensureConnected(record.node_id,signal);assertNode();
    const next=await acquireRemoteToolForward({nodes,nodeId:record.node_id,nodeRuntimeHash:record.node_runtime_hash,
      hostPort:options.hostPort,projectId:record.project_id,signal,onDisconnect:()=>{
      if(generation===forwardGeneration){bridgeLost=true;detachObserver?.();}
    }});
    try{signal.throwIfAborted();if(bridgeLost)throw new CrossnodeError('DISCONNECTED','Tool tunnel closed during binding.');
      const old=forward;forward=next;await old?.close().catch(()=>{});
    }catch(error){await next.close().catch(()=>{});throw error;}
  };
  // Acquire independent channels together, but expose no tools or events until
  // the exact endpoint has been published by the lease-checked attach RPC.
  const binding=bind();void binding.catch(()=>{});
  const startOnce=async(method:'start'|'start_checked',params:Record<string,unknown>)=>{
    try{return{known:true as const,result:await request(method,params)};}
    catch(error){
      // A confirmed rejection is actionable; a missing response may have
      // followed spawn, so keep the owned handle and only observe or stop.
      if(error instanceof RemoteControlRequestError&&error.delivery==='rejected')throw error;
      if(!transient(error)&&!signal.aborted)throw error;
      return{known:false as const};
    }
  };
  const requirePriorStop=async()=>{
    const result=await options.verifyStopped?.(signal);
    signal.throwIfAborted();
    if(!result?.stopped){
      const detail=new RuntimeStopVerificationError(result);
      throw Object.assign(new CrossnodeError('RUNTIME_RECOVERY_PENDING',detail.message),
        {reason:detail.reason,diagnostic:detail.diagnostic});
    }
  };
  try{
    const hello=await client.connect(signal,options.onTiming);assertNode();assertExecutionUid(hello.uid);
    if(options.bootstrap!==undefined){
      const fused=hello.capabilities.includes('start_bundle_verified');
      if(options.bundleVerification&&!fused){
        const verified=await client.verifyBundle(options.bundleVerification,signal,options.onTiming);
        const expectedDirectory=path.posix.dirname(record.runner);
        const directoryMatches=config.remote_platform==='windows'
          ?typeof verified?.directory==='string'&&verified.directory.toLowerCase()===expectedDirectory.toLowerCase()
          :verified?.directory===expectedDirectory;
        if(!directoryMatches)throw new CrossnodeError('RUNTIME_BUNDLE_CHANGED','CNS launch components changed.');
      }
      const integrity=options.bundleVerification&&fused?{bundle:options.bundleVerification}:{};
      if(hello.capabilities.includes('start_checked')){
        const checked=await startOnce('start_checked',{record,...integrity,bootstrap:options.bootstrap});
        if(checked.known){
          const result=checked.result;
          if(result?.status==='needs_verification'&&/^[a-f0-9]{64}$/.test(result.bootstrap_sha256??'')){
            await requirePriorStop();
            await startOnce('start',{record,...integrity,bootstrap:options.bootstrap,expected_bootstrap_sha256:result.bootstrap_sha256,prior_stopped:true});
          }else if(result?.status!=='spawned'||result.spawned!==true){
            throw new CrossnodeError('CONTROL_PROTOCOL_INVALID','Cloud control start response was invalid; startup was not replayed.');
          }
        }
      }else{
        const prior=await request('inspect',{record});
        if(prior.existing)await requirePriorStop();
        await startOnce('start',{record,...integrity,bootstrap:options.bootstrap,expected_bootstrap_sha256:prior.bootstrap_sha256,prior_stopped:!!prior.existing});
      }
    }
  }catch(error){await binding.catch(()=>{});await forward?.close().catch(()=>{});releaseConsumer();throw error;}
  const retry = observerRetry(signal);
  let initial=true;
  const observe=async()=>{
    assertNode();const hello=await client.connect(signal,options.onTiming);assertNode();assertExecutionUid(hello.uid);
    if(initial){initial=false;await binding;}else await bind();
    signal.throwIfAborted();if(bridgeLost)throw new CrossnodeError('DISCONNECTED','Tool tunnel disconnected.');
    const subscription=randomUUID();
    let settle!:(error?:Error)=>void,dispose=()=>{},off=()=>{},settled=false;
    const done=new Promise<void>((yes,no)=>{settle=(error?:Error)=>{if(settled)return;settled=true;error?no(error):yes();};});void done.catch(()=>{});
    const abort=()=>settle();let last=performance.now();
    let bound=false,bufferedBytes=0;
    const beforeBound:Array<()=>void>=[];
    const deliver=(action:()=>void,bytes=0)=>{
      if(settled||signal.aborted)return;
      if(bound){action();return;}
      bufferedBytes+=bytes;
      if(bufferedBytes>2*durableMaxFrameBytes||beforeBound.length>=4096){settle(new Error('Cloud control attachment output exceeded its bound.'));return;}
      beforeBound.push(action);
    };
    detachObserver=()=>settle(new CrossnodeError('DISCONNECTED','Tool tunnel was interrupted.'));
    dispose=client.subscribe(subscription,{
      data:bytes=>deliver(()=>{if(settled||signal.aborted)return;try{
        last=performance.now();const line=bytes.toString('utf8').trim(),raw=JSON.parse(line);
        if(raw.durable_heartbeat===1){
          const caughtUp=durableObserverProgress(raw,record.lease_sha256,cursor);
          if(caughtUp!==undefined)options.onConnection?.(true,caughtUp);
          return;
        }
        const value=parseDurableFrame(line,record.lease_sha256,cursor);
        options.onFrame(value.frame,value.seq,value.offset);
        cursor={seq:value.seq,offset:value.offset};
        if(value.frame.type==='crossnode.runtime.ready')readySeen=true;
      }catch(error){settle(error instanceof Error?error:new Error('Invalid durable frame.'));}},bytes.length),
      end:()=>deliver(()=>settle()),error:err=>deliver(()=>settle(err)),
    });
    off=client.onDisconnect(error=>settle(error));signal.addEventListener('abort',abort,{once:true});
    const watchdog=setInterval(()=>{if(performance.now()-Math.max(last,client.lastReceivedAt)>25000){
      const channel=client.currentChannel;
      if(channel){const retire=(nodes as any).retireUnresponsiveChannel;retire?.call(nodes,record.node_id,channel);options.onObserverStalled?.(channel);}
      client.disconnect();settle(new CrossnodeError('DISCONNECTED','Cloud control heartbeat was lost.'));
    }},1000);
    try{
      const revokeEndpoint=!forward&&options.revokeEndpoint===true&&client.currentHello?.capabilities.includes('revoke_endpoint');
      await request('attach',{record,cursor,subscription,...(forward?{endpoint:'http://127.0.0.1:'+forward.remotePort}:revokeEndpoint?{revoke_endpoint:true}:{})});
      if(bridgeLost)throw new CrossnodeError('DISCONNECTED','Tool tunnel changed before attachment.');
      retry.attached();options.onConnection?.(true);if(signal.aborted)abort();
      bound=true;for(const action of beforeBound){if(settled||signal.aborted)break;action();}beforeBound.length=0;
      await done;
    }finally{clearInterval(watchdog);dispose();off();signal.removeEventListener('abort',abort);detachObserver=undefined;}
  };
  const run=async()=>{
    while(!closed&&!signal.aborted){
      try{
        await observe();if(closed||signal.aborted)return;
        const proof=await request('owner',{record});
        if(proof.owner?.lease_sha256!==record.lease_sha256||proof.owner?.state==='closed'||proof.alive===false){
          await terminal(new CrossnodeError('RUNTIME_TRANSPORT_LOST','The owned durable worker stopped; accepted work was not replayed.'));return;
        }
      }catch(error){if(closed||signal.aborted)return;if(!transient(error)){await terminal(error instanceof Error?error:new Error('Cloud control failed.'));return;}}
      // Losing a data tunnel does not imply that the independent control
      // connection or the cloud worker was lost. Rebind it without a false
      // cloud-disconnected state; the tool bridge reports its own wait.
      options.onConnection?.(bridgeLost&&client.connected);await forward?.close().catch(()=>{});forward=undefined;
      await retry.wait();
    }
  };
  const startupAbort=()=>{if(!readySeen&&!closed)options.onTerminal?.(new CrossnodeError('CANCELLED','Durable runtime startup was cancelled.'));};
  signal.addEventListener('abort',startupAbort,{once:true});if(signal.aborted)startupAbort();
  loop=run().finally(async()=>{await binding.catch(()=>{});detachObserver?.();await forward?.close().catch(()=>{});forward=undefined;loopDone=true;if(!closing)releaseConsumer();});
  void loop.catch(error=>terminal(error));
  const closeIfIdle=(expected:IdleRetirementExpected):Promise<boolean>=>{
    if(closed||closing||!client.connected||!client.currentHello?.capabilities.includes('idle_retirement'))return Promise.resolve(false);
    if(retiring)return retiring;
    retiring=(async()=>{
      const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),10000);
      let accepted=false;
      const began=performance.now();
      try{
        const result=await request('request_idle_stop',{record,expected},stop.signal);
        if(result?.status!=='stopped')return false;
        accepted=true;
        let idlePollAttempt=0;
        while(!stop.signal.aborted){
          const proof=await request('owner',{record},stop.signal);
          if(proof.owner?.lease_sha256!==record.lease_sha256)return false;
          if(proof.alive===false&&proof.owner?.state==='closed'){
            if(options.verifyStopped)await waitForRemoteRuntimeStop(options.verifyStopped,stop.signal);
            closed=true;signal.removeEventListener('abort',startupAbort);lifetime.abort();detachObserver?.();
            await forward?.close().catch(()=>{});return true;
          }
          await delay(retirementBackoffMs(idlePollAttempt++),undefined,{signal:stop.signal});
        }
      }catch(error){
        if(accepted)try{options.onDiagnostic?.({recorded_at:new Date().toISOString(),
          method:'request_idle_stop',phase:'verify_stopped',outcome:'rejected',elapsed_ms:performance.now()-began,
          ...(error instanceof RuntimeStopVerificationError ? {code:error.reason,diagnostic:error.diagnostic} :
            {code:'RUNTIME_TERMINATION_UNCONFIRMED'})});}catch{/* Diagnostic observers cannot change the stop result. */}
      }
      finally{clearTimeout(timer);}
      return false;
    })();
    void retiring.finally(()=>{retiring=undefined;});return retiring;
  };
  const close=()=>closing??=(async()=>{
    const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),20000);
    try{
      closed=true;lifetime.abort();detachObserver?.();await loop?.catch(()=>{});
      await request('request_stop',{record},stop.signal);
      let closePollAttempt=0;
      while(!stop.signal.aborted){
        const proof=await request('owner',{record},stop.signal);
        if(proof.owner?.lease_sha256!==record.lease_sha256)throw new Error('Durable owner changed.');
        if(proof.owner.state==='closed'||proof.alive===false){
          if(options.verifyStopped)await waitForRemoteRuntimeStop(options.verifyStopped,stop.signal,10);
          else if(proof.alive===false&&proof.owner.state!=='closed')throw new Error('Owned cleanup unconfirmed.');
          const context = readRuntimeOwnerContext(proof.owner,record.lease_sha256);
          return context ? {context} : undefined;
        }
        await delay(retirementBackoffMs(closePollAttempt++),undefined,{signal:stop.signal});
      }
      stop.signal.throwIfAborted();
    }catch(error){closing=undefined;if(error instanceof CrossnodeError&&(error.code==='NODE_CONFIG_CHANGED'||error instanceof RuntimeStopVerificationError))throw error;throw new CrossnodeError('RUNTIME_TERMINATION_UNCONFIRMED','The durable stop could not be verified; ownership is retained.');}
    finally{clearTimeout(timer);closed=true;signal.removeEventListener('abort',startupAbort);lifetime.abort();await forward?.close().catch(()=>{});if(loopDone)releaseConsumer();}
  })();
  return{wakeObserver:retry.wake,endpointFile:record.runtime_directory+'/runtime-endpoint-'+record.lease_sha256.slice(0,32)+'.json',record,verifiesStop:true as const,
    mcpCommand:config.remote_node,mcpScript:record.mcpScript,endpoint:'',cursor:()=>({...cursor}),
    async write(name:string,bytes:string|Buffer,_atomic=false,beforePublish?:()=>void){
      if(path.posix.basename(name)!==name)throw new Error('Invalid durable file name.');
      signal.throwIfAborted();beforePublish?.();signal.throwIfAborted();
      assertNode();await client.request('write',{record,name},signal,Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes),options.onTiming);
    },
    async remove(name:string){await request('remove',{record,name});},
    async prepareTurn(files:Array<{name:string;bytes:string|Buffer}>,command:{name:string;bytes:string|Buffer},onPrepared:()=>void,beforePublish:()=>void,allowSingle=false){
      let stageId:string|undefined,publishing=false, single=false;
      try{
        assertNode();
        const batch = [...files,command];
        if (allowSingle && await client.publishSmallTurn(record,batch,uid=>{
          assertNode();assertExecutionUid(uid);
          onPrepared();signal.throwIfAborted();
          assertNode();beforePublish();signal.throwIfAborted();
          single=true;publishing=true;
        },signal,options.onTiming)) return;
        assertNode();
        const staged=await client.stage(record,batch,signal,options.onTiming);stageId=staged.stage_id;
        signal.throwIfAborted();onPrepared();signal.throwIfAborted();
        await client.commitStage(stageId,()=>{assertNode();beforePublish();signal.throwIfAborted();publishing=true;},signal,options.onTiming);
      }catch(error){if(stageId&&!publishing)void client.request('discard',{stage_id:stageId}).catch(()=>{});
        // Explicit pre-commit refusal is conclusive. A duplicate ID may refer
        // to an earlier acceptance, and a lost response is never a refusal.
        const notSent = error instanceof RemoteControlRequestError && (error.delivery==='not_sent' ||
          (single && error.delivery==='rejected' && error.code!=='IDEMPOTENCY_CONFLICT' &&
            (error.phase==='publish_turn'||error.phase==='validation')));
        throw new RemoteRuntimeFileError(publishing&&!notSent?'publish':'prepare',error);
      }
    },close,closeIfIdle};
}
