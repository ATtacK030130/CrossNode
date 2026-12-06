import {CrossnodeError} from '../../contracts/src/error.ts';
import {nodeRuntimeHash as currentNodeHash,type Nodes} from './nodes.ts';
import type {SshTransportClose} from './runtime-transport-loss.ts';

export type RemoteToolForward = {remotePort:number;close():Promise<void>};
export type RemoteToolForwardOptions = {
  nodes:Nodes;nodeId:string;nodeRuntimeHash:string;projectId:string;hostPort:number;
  signal:AbortSignal;onDisconnect?:(reason:SshTransportClose)=>void;
};
type Borrower = {
  settled:boolean;released:boolean;
  resolve:(forward:RemoteToolForward)=>void;reject:(error:unknown)=>void;
  detach:()=>void;onDisconnect?:RemoteToolForwardOptions['onDisconnect'];
};
type Shared = {
  key:string;pool:Map<string,Shared>;abort:AbortController;borrowers:Set<Borrower>;
  retired:boolean;opening:Promise<RemoteToolForward>;transport?:RemoteToolForward;closing?:Promise<void>;
};
const pools=new WeakMap<Nodes,Map<string,Shared>>();
const cancelled=()=>new CrossnodeError('CANCELLED','Tool tunnel acquisition was cancelled.');
const disconnected=()=>new CrossnodeError('DISCONNECTED','The shared project tool tunnel disconnected.');
const assertNode=(options:RemoteToolForwardOptions)=>{
  if(currentNodeHash(options.nodes.config(options.nodeId))!==options.nodeRuntimeHash)
    throw new CrossnodeError('NODE_CONFIG_CHANGED','Tool tunnel node changed; existing session ownership is retained.');
};
function remove(shared:Shared){
  shared.retired=true;
  if(shared.pool.get(shared.key)===shared)shared.pool.delete(shared.key);
}
function closeTransport(shared:Shared):Promise<void>{
  if(!shared.closing){
    shared.abort.abort();
    // Nodes also retires a late forwarding acknowledgment after abort. Keep
    // this guard for an opener that resolves after its last borrower leaves.
    shared.closing=shared.opening.then(transport=>transport.close(),()=>{});
  }
  return shared.closing;
}
function retire(shared:Shared,error:unknown,reason?:SshTransportClose){
  if(shared.retired)return;
  remove(shared);
  const borrowers=[...shared.borrowers];shared.borrowers.clear();
  for(const borrower of borrowers){
    borrower.released=true;borrower.detach();
    if(!borrower.settled){borrower.settled=true;borrower.reject(error);}
    if(reason)try{borrower.onDisconnect?.(reason);}catch{/* One session cannot suppress another session's notification. */}
  }
  void closeTransport(shared).catch(()=>{});
}
function release(shared:Shared,borrower:Borrower):Promise<void>{
  if(borrower.released)return shared.closing??Promise.resolve();
  borrower.released=true;borrower.detach();shared.borrowers.delete(borrower);
  if(!borrower.settled){borrower.settled=true;borrower.reject(cancelled());}
  if(shared.borrowers.size)return Promise.resolve();
  remove(shared);return closeTransport(shared);
}
function deliver(shared:Shared,borrower:Borrower){
  if(shared.retired||borrower.released||borrower.settled||!shared.transport)return;
  borrower.settled=true;
  borrower.resolve({remotePort:shared.transport.remotePort,close:()=>release(shared,borrower)});
}

/** Share only the TCP route to one project Host. Grants, worker leases,
 * endpoint files and observers stay owned by their original conversations.
 * The caller retains ensureConnected and manual-disconnect policy; this pool
 * neither connects a node nor retries a failed forwarding request. */
export async function acquireRemoteToolForward(options:RemoteToolForwardOptions):Promise<RemoteToolForward>{
  if(options.signal.aborted)throw cancelled();
  assertNode(options);
  if(!Number.isInteger(options.hostPort)||options.hostPort<1||options.hostPort>65535||!options.projectId)
    throw new CrossnodeError('INVALID_REQUEST','A project Host and valid local port are required for the tool tunnel.');
  let pool=pools.get(options.nodes);if(!pool){pool=new Map();pools.set(options.nodes,pool);}
  const key=JSON.stringify([options.nodeId,options.nodeRuntimeHash,options.projectId,options.hostPort]);
  let shared=pool.get(key),created=false;
  if(!shared){
    shared={key,pool,abort:new AbortController(),borrowers:new Set(),retired:false,opening:undefined as any};
    pool.set(key,shared);created=true;
  }
  const entry=shared;
  if(created){
    entry.opening=Promise.resolve().then(()=>{
      if(entry.abort.signal.aborted)throw cancelled();
      assertNode(options);
      return options.nodes.forward(options.nodeId,options.hostPort,0,{project_id:options.projectId,signal:entry.abort.signal,
        on_disconnect:reason=>retire(entry,disconnected(),reason)});
    });
    void entry.opening.then(transport=>{
      entry.transport=transport;
      if(entry.retired){void closeTransport(entry).catch(()=>{});return;}
      try{assertNode(options);}catch(error){retire(entry,error);return;}
      for(const borrower of entry.borrowers)deliver(entry,borrower);
    },error=>retire(entry,error));
  }
  return new Promise<RemoteToolForward>((resolve,reject)=>{
    const borrower:Borrower={settled:false,released:false,resolve,reject,detach:()=>{},onDisconnect:options.onDisconnect};
    const abort=()=>{void release(entry,borrower).catch(()=>{});};
    borrower.detach=()=>options.signal.removeEventListener('abort',abort);
    entry.borrowers.add(borrower);options.signal.addEventListener('abort',abort,{once:true});
    if(options.signal.aborted)abort();else deliver(entry,borrower);
  });
}
