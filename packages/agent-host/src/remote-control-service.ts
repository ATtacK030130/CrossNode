import * as fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {ControlFrameDecoder,writeControlFrame,controlProtocolVersion,singleTurnPayloadLimit,type ControlFrame} from './remote-control-protocol.ts';
import {RemoteControlRuntime,controlError,type ControlRuntimeRecord,type RuntimeStage} from './remote-control-runtime.ts';
import {streamDurableRuntime} from './durable-runtime-observer.ts';
import {verifyControlBundle} from './remote-control-bundles.ts';
import {remoteControlPaths,ensureControlDirectory,currentControlIdentity,controlOwnerAlive,samePlatformPath} from './remote-control-identity.ts';
import {sanitizeControlFailure,type ControlRuntimeCode,type ControlRuntimePhase} from './remote-control-diagnostic.ts';
import type {RuntimeStopDiagnostic} from '../../contracts/src/runtime-stop-diagnostic.ts';
export {controlEnvironmentHash,remoteControlPaths,ensureControlDirectory,currentControlIdentity,controlOwnerAlive} from './remote-control-identity.ts';

export const controlCapabilities=['idle_retirement','request_idle_stop','start_bundle_verified','inspect','start','start_checked','verify_bundle','attach','revoke_endpoint','stage','stage_chunk_256k','publish_turn','commit','discard','request_stop','owner','write','remove','unsubscribe','bounded_request_window','isolated_runtime_scheduling','control_response_priority','diagnostics'] as const;
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id);
const failure=(error:unknown,phase?:ControlRuntimePhase)=>sanitizeControlFailure(error,phase);
const diagnosticLimit=64;
const rejectedStageLimit=1024;

export interface ControlServiceDiagnostic {
  at: string;
  method: string;
  phase: ControlRuntimePhase;
  code: ControlRuntimeCode;
  diagnostic?:RuntimeStopDiagnostic;
  queue_ms?: number;
  server_ms?: number;
}
export interface RemoteControlServiceOptions {
  root: string;
  version: string;
  binding: string;
  idleMs?: number;
  /** Bounded FIFO window of recently completed request IDs per connection. */
  completedRequestWindow?: number;
  /** Maximum concurrent in-flight requests per connection. */
  maxInFlightRequests?: number;
  /** Maximum concurrent heavy async operations (verify_bundle / start / start_checked) per connection. */
  maxConcurrentOps?: number;
}

const runtimeLaneKey=(record:unknown):string=>{
  if(record&&typeof record==='object'&&!Array.isArray(record)){
    const dir=(record as Record<string,unknown>).runtime_directory;
    if(typeof dir==='string'&&dir.length>0)return 'runtime:'+(process.platform==='win32'?dir.toLowerCase():dir);
  }
  return 'control';
};

const methodPhase=(method:string):ControlRuntimePhase=>{
  switch(method){
    case 'verify_bundle':return 'verify_bundle';
    case 'inspect':return 'inspect';
    case 'owner':return 'owner';
    case 'start':case 'start_checked':return 'start';
    case 'attach':return 'attach';
    case 'unsubscribe':return 'unsubscribe';
    case 'stage':return 'stage';
    case 'publish_turn':return 'publish_turn';
    case 'commit':return 'commit';
    case 'discard':return 'discard';
    case 'request_stop':return 'request_stop';
    case 'request_idle_stop':return 'request_idle_stop';
    case 'write':return 'write';
    case 'remove':return 'remove';
    case 'diagnostics':return 'diagnostics';
    default:return 'validation';
  }
};

export async function startRemoteControlService(options:RemoteControlServiceOptions){
  const runtime=new RemoteControlRuntime(options.root),paths=remoteControlPaths(options.root,options.version,options.binding);
  ensureControlDirectory(paths.directory);
  const completedRequestWindow=Math.max(1,Math.floor(options.completedRequestWindow??65536));
  const maxInFlightRequests=Math.max(1,Math.floor(options.maxInFlightRequests??256));
  const maxConcurrentOps=Math.max(1,Math.floor(options.maxConcurrentOps??16));
  const maxBacklog=Math.max(64,maxInFlightRequests);
  const lowWaterBacklog=Math.floor(maxBacklog/2);
  const epoch=randomBytes(16).toString('hex'),identity=currentControlIdentity(),connections=new Set<net.Socket>(),locks=new Map<string,object>();
  const diagnostics:ControlServiceDiagnostic[]=[];
  const recordDiagnostic=(method:string,phase:ControlRuntimePhase,code:ControlRuntimeCode,timing?:{server_ms:number;queue_ms:number},diagnostic?:RuntimeStopDiagnostic)=>{
    const safeMethod=method==='hello'||(controlCapabilities as readonly string[]).includes(method)?method:'other';
    diagnostics.push({at:new Date().toISOString(),method:safeMethod,phase,code,...(diagnostic?{diagnostic}:{}),...(timing?{queue_ms:timing.queue_ms,server_ms:timing.server_ms}:{})});
    if(diagnostics.length>diagnosticLimit)diagnostics.splice(0,diagnostics.length-diagnosticLimit);
  };
  let lastActive=Date.now(),closing=false;
  const server=net.createServer(socket=>{
    connections.add(socket);lastActive=Date.now();socket.setNoDelay(true);
    const decoder=new ControlFrameDecoder();
    // Three-layer request lifecycle: active in-flight IDs prevent concurrent
    // confusion; bounded FIFO completed IDs preserve recent protocol dedup
    // without terminating long-lived shared connections; durable launch/accept
    // files on disk enforce permanent side-effect idempotency.
    const activeRequests=new Set<string>(),completedRequests=new Set<string>();
    const rejectedStages=new Set<string>(),stages=new Map<string,RuntimeStage>(),stageRequests=new Map<string,RuntimeStage>();
    const stageRequestLanes=new Map<string,string>(),stageIdLanes=new Map<string,string>();
    const subscriptions=new Map<string,AbortController>(),lastCommands=new Map<string,string>();
    const connection={},pendingMethods=new Set<string>();
    const publishing=new Set<string>();
    const lanes=new Map<string,Promise<void>>(),floatingTasks=new Set<Promise<void>>();
    let ended=false,pendingFrames=0,paused=false,heavyActive=0;
    const heavyWaiters:Array<()=>void>=[];
    type Timing={server_ms:number;queue_ms:number;started?:number};
    const timings=new Map<string,Timing>();
    const timingDuration=(value:number)=>Math.round(Math.min(86400000,Math.max(0,value))*1000)/1000;
    const takeTiming=(id:string)=>{
      const timing=timings.get(id);if(!timing)return;
      timings.delete(id);
      return{server_ms:timingDuration(timing.server_ms+(timing.started===undefined?0:performance.now()-timing.started)),queue_ms:timingDuration(timing.queue_ms)};
    };
    const recordCompletedRequest=(id:string)=>{
      activeRequests.delete(id);
      if(completedRequests.has(id))completedRequests.delete(id);
      completedRequests.add(id);
      while(completedRequests.size>completedRequestWindow){
        const oldest=completedRequests.values().next().value;
        if(oldest===undefined)break;
        completedRequests.delete(oldest);
      }
    };
    const markRejectedStage=(id:string)=>{
      if(rejectedStages.has(id))rejectedStages.delete(id);
      rejectedStages.add(id);
      while(rejectedStages.size>rejectedStageLimit){
        const oldest=rejectedStages.values().next().value;
        if(oldest===undefined)break;
        rejectedStages.delete(oldest);
      }
    };
    const checkBackpressure=()=>{
      if(ended)return;
      if(!paused&&pendingFrames>=maxBacklog){paused=true;socket.pause();}
      else if(paused&&pendingFrames<=lowWaterBacklog){paused=false;socket.resume();}
    };
    const withHeavySlot=async<T>(work:()=>Promise<T>):Promise<T|undefined>=>{
      if(ended)return;
      if(heavyActive>=maxConcurrentOps){
        await new Promise<void>(resolve=>heavyWaiters.push(resolve));
        if(ended)return;
      }
      heavyActive++;
      try{return await work();}
      finally{
        heavyActive--;
        const next=heavyWaiters.shift();
        if(next)next();
      }
    };
    // Two-tier priority outbound queue: RPC responses always preempt queued
    // streaming events when the socket is backpressured by a slow consumer,
    // while per-subscription event FIFO order (data -> end/error) stays exact.
    type OutboundFrame={meta:Record<string,unknown>;payload?:Buffer;resolve:()=>void;reject:(error:unknown)=>void};
    const highOutbound:OutboundFrame[]=[],normalOutbound:OutboundFrame[]=[];
    const outboundIdleWaiters:Array<()=>void>=[];
    let waitingDrain=false,pumpingOutbound=false;
    const notifyOutboundIdle=()=>{
      if(highOutbound.length||normalOutbound.length||waitingDrain)return;
      while(outboundIdleWaiters.length){const next=outboundIdleWaiters.shift();if(next)next();}
    };
    const onDrain=()=>{waitingDrain=false;pumpOutbound();};
    const pumpOutbound=()=>{
      if(pumpingOutbound)return;
      pumpingOutbound=true;
      try{
        while(!ended&&!socket.destroyed&&!waitingDrain){
          const entry=highOutbound.shift()??normalOutbound.shift();
          if(!entry){notifyOutboundIdle();break;}
          let ok:boolean;
          try{
            ok=writeControlFrame(socket,entry.meta,entry.payload,error=>error?entry.reject(error):entry.resolve());
          }catch(error){
            entry.reject(error);
            continue;
          }
          if(!ok){
            waitingDrain=true;
            socket.once('drain',onDrain);
            break;
          }
        }
      }finally{
        pumpingOutbound=false;
      }
    };
    const enqueueOutbound=(priority:'high'|'normal',meta:Record<string,unknown>,payload?:Buffer)=>new Promise<void>((resolve,reject)=>{
      if(ended||socket.destroyed){reject(controlError('CANCELLED'));return;}
      (priority==='high'?highOutbound:normalOutbound).push({meta,payload,resolve,reject});
      pumpOutbound();
    });
    const sendResponse=(meta:Record<string,unknown>,payload?:Buffer)=>enqueueOutbound('high',meta,payload);
    const sendEvent=(meta:Record<string,unknown>,payload?:Buffer)=>enqueueOutbound('normal',meta,payload);
    const waitOutboundIdle=()=>!highOutbound.length&&!normalOutbound.length&&!waitingDrain
      ?Promise.resolve()
      :new Promise<void>(resolve=>{outboundIdleWaiters.push(resolve);});
    const response=(id:string,result:unknown)=>{const timing=takeTiming(id);return sendResponse({type:'response',id,ok:true,result,...(timing?{timing}:{})});};
    const reject=(id:string,error:unknown,phase:ControlRuntimePhase='validation',method='other')=>{
      const timing=takeTiming(id),sanitized=failure(error,phase);
      recordDiagnostic(method,phase,sanitized.code,timing,sanitized.diagnostic);
      return sendResponse({type:'response',id,ok:false,error:sanitized,...(timing?{timing}:{})}).catch(()=>{});
    };
    const releaseStage=(stage:RuntimeStage,drainPendingStream=false)=>{
      try{runtime.discard(stage);}finally{
        stages.delete(stage.id);stageRequests.delete(stage.requestId);stageIdLanes.delete(stage.id);
        if(drainPendingStream){markRejectedStage(stage.requestId);}
        else{stageRequestLanes.delete(stage.requestId);}
        if(activeRequests.has(stage.requestId))recordCompletedRequest(stage.requestId);
        if(locks.get(stage.directory)===stage)locks.delete(stage.directory);
      }
    };
    const cleanup=()=>{
      if(ended)return;ended=true;connections.delete(socket);lastActive=Date.now();timings.clear();
      socket.removeListener('drain',onDrain);waitingDrain=false;
      for(const queue of [highOutbound,normalOutbound]){
        while(queue.length){const item=queue.shift()!;item.reject(controlError('CANCELLED'));}
      }
      while(outboundIdleWaiters.length){const next=outboundIdleWaiters.shift();if(next)next();}
      while(heavyWaiters.length){const next=heavyWaiters.shift();if(next)next();}
      for(const abort of subscriptions.values())abort.abort();subscriptions.clear();
      for(const stage of [...stages.values()])try{releaseStage(stage,false);}catch{}
      stageRequestLanes.clear();stageIdLanes.clear();activeRequests.clear();
      // start has a short async spawn acknowledgment. It releases its own lock
      // after that acknowledgment even if this connection disappears meanwhile.
    };
    socket.on('error',cleanup);socket.once('close',cleanup);
    const locked=async<T>(record:ControlRuntimeRecord,work:()=>Promise<T>|T,create=true)=>{
      const directory=runtime.directory(record,create);if(locks.has(directory))throw controlError('BUSY');locks.set(directory,connection);
      try{return await work();}finally{if(locks.get(directory)===connection)locks.delete(directory);}
    };
    async function handleFrame({meta,payload}:ControlFrame){
      lastActive=Date.now();if(ended)return;
      if(meta.type==='chunk'||meta.type==='finish'){
        // The client pipelines bytes before it can receive a stage refusal.
        // Drain that bounded stream without taking down unrelated sessions.
        if(rejectedStages.has(meta.id)){
          if(meta.type==='finish'){rejectedStages.delete(meta.id);stageRequestLanes.delete(meta.id);}
          return;
        }
        const stage=stageRequests.get(meta.id);if(!stage)throw controlError('INVALID_REQUEST');
        const stagePhase:ControlRuntimePhase=meta.type==='chunk'?'stage_chunk':'stage_finish';
        try{
          if(meta.type==='chunk'){runtime.chunk(stage,meta.index,meta.offset,payload);return;}
          if(payload.length)throw controlError('INVALID_REQUEST');
          const result=await runtime.finishStageAsync(stage);
          const lane=stageRequestLanes.get(stage.requestId);
          if(lane)stageIdLanes.set(stage.id,lane);
          stageRequestLanes.delete(stage.requestId);
          recordCompletedRequest(stage.requestId);
          await response(stage.requestId,result);return;
        }catch(error){releaseStage(stage,meta.type!=='finish');await reject(meta.id,error,stagePhase,'stage');return;}
      }
      if(meta.type!=='request'||!validId(meta.id)||typeof meta.method!=='string'||!meta.params||typeof meta.params!=='object'||Array.isArray(meta.params))throw controlError('INVALID_REQUEST');
      const {id,method,params}=meta;
      if(activeRequests.has(id)||completedRequests.has(id)){
        if(method==='stage')markRejectedStage(id);
        await reject(id,controlError('IDEMPOTENCY_CONFLICT'),'validation',method);
        return;
      }
      if(activeRequests.size>=maxInFlightRequests){
        if(method==='stage')markRejectedStage(id);
        await reject(id,controlError('BUSY'),'validation',method);
        return;
      }
      activeRequests.add(id);
      let deferredCompletion=false;
      const phase=methodPhase(method);
      try{
        if(method!=='write'&&method!=='publish_turn'&&payload.length)throw controlError('INVALID_REQUEST');
        if(method==='hello'){await response(id,{protocol:controlProtocolVersion,root:options.root,version:options.version,binding:options.binding,epoch,...identity,capabilities:controlCapabilities});return;}
        if(method==='diagnostics'){
          await response(id,{epoch,version:options.version,connections:connections.size,locks:locks.size,active_requests:activeRequests.size,completed_window:completedRequestWindow,max_concurrent_ops:maxConcurrentOps,recent_errors:[...diagnostics]});
          return;
        }
        if(method==='verify_bundle'){await response(id,await verifyControlBundle(options.root,params));return;}
        if(method==='inspect'){await response(id,runtime.inspect(params.record));return;}
        if(method==='owner'){await response(id,runtime.owner(params.record));return;}
        if(method==='start'||method==='start_checked'){
          if(typeof params.bootstrap!=='string'||Buffer.byteLength(params.bootstrap)>16384)throw controlError('INVALID_REQUEST');
          pendingMethods.add(id);try{const result=await locked(params.record,async()=>{if(params.bundle!==undefined){const verified=await verifyControlBundle(options.root,params.bundle);if(!verified.directory||!samePlatformPath(verified.directory,path.dirname(params.record.runner))||params.record.mcpScript&&!samePlatformPath(path.dirname(params.record.mcpScript),verified.directory))throw controlError('RUNTIME_BUNDLE_CHANGED');}return method==='start_checked'?runtime.startChecked(params.record,params.bootstrap):runtime.start(params.record,params.bootstrap,params.expected_bootstrap_sha256,params.prior_stopped)});await response(id,result);}finally{pendingMethods.delete(id);}return;
        }
        if(method==='attach'){
          if(!validId(params.subscription)||subscriptions.has(params.subscription)||subscriptions.size>=128||!params.cursor)throw controlError('INVALID_REQUEST');
          const {seq,offset}=params.cursor;if(!Number.isSafeInteger(seq)||seq<0||!Number.isSafeInteger(offset)||offset<0||(seq===0)!==(offset===0))throw controlError('INVALID_REQUEST');
          if(params.endpoint!==undefined)runtime.bind(params.record,params.endpoint);
          else if(params.revoke_endpoint===true)runtime.revokeEndpoint(params.record);
          else runtime.bootstrap(params.record);
          const abort=new AbortController();subscriptions.set(params.subscription,abort);await response(id,{bound:true});
          void streamDurableRuntime({filename:path.join(params.record.runtime_directory,'runtime-bootstrap.json'),digest:params.record.lease_sha256,seq,offset,signal:abort.signal,reportProgress:true,
            writeBuffer:frame=>sendEvent({type:'event',subscription:params.subscription,event:'data'},frame),
          }).then(()=>{if(!abort.signal.aborted)return sendEvent({type:'event',subscription:params.subscription,event:'end'});},error=>{
            if(!abort.signal.aborted){
              const sanitized=failure(error,'stream');
              recordDiagnostic('attach','stream',sanitized.code);
              return sendEvent({type:'event',subscription:params.subscription,event:'error',error:sanitized});
            }
          }).catch(()=>{}).finally(()=>{if(subscriptions.get(params.subscription)===abort)subscriptions.delete(params.subscription);});return;
        }
        if(method==='unsubscribe'){subscriptions.get(params.subscription)?.abort();subscriptions.delete(params.subscription);await response(id,{detached:true});return;}
        if(method==='publish_turn'){
          // The caller has already authorized publication. Keep this stage private
          // to this task so socket cleanup cannot race an outstanding flush.
          const files = params.files;
          if (!Array.isArray(files) || files.length !== 4 || payload.length > singleTurnPayloadLimit ||
              files.some(file => !Number.isSafeInteger(file?.size) || file.size < 0 || file.size > singleTurnPayloadLimit) ||
              files.reduce((sum, file) => sum + file.size, 0) !== payload.length)
            throw controlError('INVALID_REQUEST');
          const committed = await locked(params.record,async()=>{
            const stage = runtime.stage(params.record,files,id);
            const lane = runtimeLaneKey(params.record);
            publishing.add(lane);
            try {
              let offset = 0;
              for (const [index, file] of files.entries()) {
                runtime.chunk(stage,index,0,payload.subarray(offset, offset + file.size));
                offset += file.size;
              }
              await runtime.finishStageAsync(stage);
              if (files[0].name !== stage.commandId+'.token') throw controlError('INVALID_REQUEST');
              // A complete, admitted request survives the loss of its reply
              // channel. Only an explicit stop or failed owner check cancels it.
              // commit rechecks the owner, stop marker, inbox and prior receipt.
              // The command rename is last. No negative ACK after this point.
              const result = runtime.commit(stage);
              lastCommands.set(stage.directory,stage.commandId!);
              return result;
            } catch (error) {
              runtime.discard(stage);
              throw error;
            } finally { publishing.delete(lane); }
          },false);
          await response(id,committed).catch(()=>socket.destroy());
          return;
        }
        if(method==='stage'){
          const directory=runtime.directory(params.record);if(locks.has(directory)||stages.size>=16)throw controlError('BUSY');
          const stage=runtime.stage(params.record,params.files,id);locks.set(directory,stage);stages.set(stage.id,stage);stageRequests.set(id,stage);
          deferredCompletion=true;return;
        }
        if(method==='commit'){
          const stage=stages.get(params.stage_id);if(!stage)throw controlError('INVALID_REQUEST');
          try{const result=runtime.commit(stage);lastCommands.set(stage.directory,stage.commandId!);await response(id,result);}finally{releaseStage(stage,false);}return;
        }
        if(method==='discard'){
          const stage=stages.get(params.stage_id)??stageRequests.get(params.request_id);if(stage)releaseStage(stage,!stage.finished);await response(id,{discarded:true});return;
        }
        if(method==='request_stop'){await response(id,runtime.requestStop(params.record));return;}
        if(method==='request_idle_stop'){
          pendingMethods.add(id);deferredCompletion=true;
          // One worker's idle decision must not stall this shared connection.
          const task=locked(params.record,()=>runtime.requestIdleStop(params.record,params.expected))
            .then(result=>response(id,result),error=>reject(id,error,'request_idle_stop','request_idle_stop')).catch(()=>{})
            .finally(()=>{pendingMethods.delete(id);floatingTasks.delete(task);recordCompletedRequest(id);});
          floatingTasks.add(task);return;
        }
        if(method==='write'){await response(id,runtime.write(params.record,params.name,payload));return;}
        if(method==='remove'){await response(id,runtime.remove(params.record,params.name,lastCommands.get(params.record?.runtime_directory)));return;}
        throw controlError('INVALID_REQUEST');
      }catch(error){
        if(method==='stage')markRejectedStage(id);
        await reject(id,error,phase,method);
      }finally{
        if(!deferredCompletion)recordCompletedRequest(id);
      }
    }
    async function handle(frame:ControlFrame,queuedAt:number){
      if(ended)return;
      const {meta}=frame,now=performance.now();
      // Request queueing is separate from handler wall time. For streamed
      // stages, accumulate only active chunk/finish work, never network gaps
      // waiting for the next chunk. Queue time is the initial request queue.
      if(meta.type==='request'&&validId(meta.id)&&
         (meta.method==='hello'||(controlCapabilities as readonly string[]).includes(meta.method))&&!timings.has(meta.id))
        timings.set(meta.id,{server_ms:0,queue_ms:now-queuedAt});
      const timing=timings.get(meta.id);if(timing)timing.started=now;
      try{await handleFrame(frame);}finally{
        if(timing&&timings.get(meta.id)===timing){timing.server_ms+=performance.now()-now;timing.started=undefined;}
      }
    }
    const enqueueLane=(laneKey:string,work:()=>Promise<void>)=>{
      pendingFrames++;checkBackpressure();
      const previous=lanes.get(laneKey)??Promise.resolve();
      const next=previous
        .then(()=>ended?undefined:work())
        .catch(()=>{socket.destroy();})
        .finally(()=>{
          pendingFrames--;
          if(lanes.get(laneKey)===next)lanes.delete(laneKey);
          checkBackpressure();
        });
      lanes.set(laneKey,next);
    };
    const launchFloating=(work:()=>Promise<void>)=>{
      pendingFrames++;checkBackpressure();
      const task=Promise.resolve()
        .then(()=>ended?undefined:work())
        .catch(()=>{socket.destroy();})
        .finally(()=>{
          pendingFrames--;
          floatingTasks.delete(task);
          checkBackpressure();
        });
      floatingTasks.add(task);
    };
    socket.on('data',(chunk:Buffer)=>{
      let frames:ControlFrame[];try{frames=decoder.push(chunk);}catch{socket.destroy();return;}
      for(const frame of frames){
        const queuedAt=performance.now(),{meta}=frame;
        if(meta.type==='chunk'||meta.type==='finish'){
          const laneKey=typeof meta.id==='string'?(stageRequestLanes.get(meta.id)??'control'):'control';
          enqueueLane(laneKey,()=>handle(frame,queuedAt));
          continue;
        }
        if(meta.type==='request'&&meta.method==='verify_bundle'){
          // Pure read-only bundle verification runs in the bounded concurrency
          // pool so slow disk hashing cannot stall unrelated sessions' controls.
          launchFloating(async()=>{await withHeavySlot(()=>handle(frame,queuedAt));});
          continue;
        }
        if(meta.type==='request'&&(meta.method==='start'||meta.method==='start_checked'||meta.method==='publish_turn')){
          const laneKey=runtimeLaneKey(meta.params?.record);
          enqueueLane(laneKey,async()=>{await withHeavySlot(()=>handle(frame,queuedAt));});
          continue;
        }
        if(meta.type==='request'&&meta.method==='stage'){
          const laneKey=runtimeLaneKey(meta.params?.record);
          if(validId(meta.id))stageRequestLanes.set(meta.id,laneKey);
          enqueueLane(laneKey,()=>handle(frame,queuedAt));
          continue;
        }
        if(meta.type==='request'&&(meta.method==='commit'||meta.method==='discard')){
          const p=meta.params&&typeof meta.params==='object'&&!Array.isArray(meta.params)?meta.params as Record<string,unknown>:undefined;
          const laneKey=(typeof p?.stage_id==='string'&&stageIdLanes.get(p.stage_id))||
            (typeof p?.request_id==='string'&&stageRequestLanes.get(p.request_id))||'control';
          enqueueLane(laneKey,()=>handle(frame,queuedAt));
          continue;
        }
        const laneKey=meta.type==='request'?runtimeLaneKey(meta.params?.record):'control';
        // A stop received during fsync must be visible to the final lease
        // check, even when it arrived over the same proxy. requestStop itself
        // validates the exact bootstrap before atomically writing the marker.
        const fence = meta.type==='request' && meta.method==='request_stop' && publishing.has(laneKey);
        enqueueLane(fence ? 'stop:'+laneKey : laneKey,()=>handle(frame,queuedAt));
      }
    });
    socket.once('end',()=>{
      const drain=async()=>{
        while(lanes.size||floatingTasks.size){
          const batch=[...lanes.values(),...floatingTasks];
          if(!batch.length)break;
          await Promise.allSettled(batch);
        }
        await waitOutboundIdle();
        socket.end();
      };
      void drain();
    });
  });
  const owner={protocol:1,root:options.root,version:options.version,binding:options.binding,epoch,...identity};
  let ownerPublished=false;
  const removeOwner=()=>{
    if(!ownerPublished)return;
    try{const saved=JSON.parse(fs.readFileSync(paths.owner,'utf8'));if(saved.epoch===epoch)fs.unlinkSync(paths.owner);}catch{}
    ownerPublished=false;
  };
  // Publish a complete, exclusive owner before binding the socket. If the
  // process dies after bind, reconnect can now verify its exact dead PID rather
  // than encountering an ownerless socket that must not be deleted blindly.
  // link is atomic and fails if another instance already owns this identity.
  const temp=paths.owner+'.'+epoch+'.tmp';
  try{
    const fd=fs.openSync(temp,'wx',0o600);
    try{fs.writeFileSync(fd,JSON.stringify(owner));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    try{fs.linkSync(temp,paths.owner);ownerPublished=true;}finally{fs.unlinkSync(temp);}
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(paths.socket,()=>{server.removeListener('error',reject);resolve();});});
    if(process.platform!=='win32')fs.chmodSync(paths.socket,0o600);
  }catch(error){
    // Startup rejection must not leave a live, inaccessible listener behind.
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
    removeOwner();try{fs.unlinkSync(temp);}catch{}
    throw error;
  }
  const close=async()=>{
    if(closing)return;closing=true;clearInterval(idle);
    for(const socket of connections)socket.destroy();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    removeOwner();
    // net.Server closes its own Unix socket. No runtime process is signalled.
  };
  const idle=setInterval(()=>{if(!connections.size&&!locks.size&&Date.now()-lastActive>(options.idleMs??300000))void close();},Math.min(options.idleMs??300000,5000));idle.unref();
  const recentDiagnostics=():ReadonlyArray<Readonly<ControlServiceDiagnostic>>=>diagnostics.map(item=>Object.freeze({...item}));
  return{server,paths,owner,close,recentDiagnostics};
}
