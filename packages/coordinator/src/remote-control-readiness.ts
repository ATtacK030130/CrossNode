import path from 'node:path';
import {createHash} from 'node:crypto';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {Nodes,cnsControlBinding,nodeControlBinding,nodeRuntimeHash,nodeTransportIdentity,remoteCommand,type NodeConfig} from './nodes.ts';
import {RemoteControlClient,type RemoteControlHello,type RemoteControlTimingListener} from './remote-control-client.ts';
import {remoteControlClientFor,supportsRemoteControl} from './remote-controlled-runtime.ts';
import {ensureWindowsCnsWithLogon} from './windows-logon-exec.ts';

export type RemoteControlReadinessOptions={
  nodes:Nodes;nodeId:string;bundleDirectory:string;controlBytes:Buffer;controlVersion?:string;signal:AbortSignal;
  executionUid?:number;configuration?:NodeConfig;clientInstanceId?:string;onTiming?:RemoteControlTimingListener;
  retainClient?:(client:RemoteControlClient,hello:RemoteControlHello)=>void;
};

/** A real, read-only hello under the same execution identity used by workers.
 * Normal nodes retain their shared proxy. Onboarding can probe final executable
 * paths through its temporary SSH node without publishing that node or binding
 * any project tools, runtime lease, or model command. */
export async function ensureRemoteControlConnection(options:RemoteControlReadinessOptions):Promise<RemoteControlHello|undefined>{
  const {nodes,nodeId,signal}=options;signal.throwIfAborted();
  const registered={...nodes.config(nodeId)},registeredHash=nodeRuntimeHash(registered);
  const config=options.configuration?{...options.configuration}:registered;
  if(options.configuration&&(nodeTransportIdentity(registered)!==nodeTransportIdentity(config)||
    registered.remote_platform!==config.remote_platform))
    throw new CrossnodeError('NODE_CONFIG_CHANGED','Control readiness cannot change the SSH or execution identity.');
  // An omitted platform is the existing Linux-node convention. Saved
  // noncanonical roots keep their supported legacy preparation path.
  if(!supportsRemoteControl(config.remote_root,config.remote_root,options.controlBytes,config.remote_platform))return;
  const directory=options.bundleDirectory;
  const validBundle=config.remote_platform==='windows'
    ?supportsRemoteControl(config.remote_root,directory,options.controlBytes,'windows')
    :path.posix.isAbsolute(directory)&&path.posix.normalize(directory)===directory&&
      (directory===config.remote_root||directory.startsWith(config.remote_root+'/'));
  if(!validBundle)
    throw new CrossnodeError('INVALID_CONFIG','Cloud control bundle is outside the installation root.');
  if(options.executionUid!==undefined&&(!Number.isSafeInteger(options.executionUid)||options.executionUid<0))
    throw new CrossnodeError('INVALID_CONFIG','Execution UID is invalid.');
  const assertRegistered=()=>{
    if(nodeRuntimeHash(nodes.config(nodeId))!==registeredHash)
      throw new CrossnodeError('NODE_CONFIG_CHANGED','Node configuration changed during control readiness.');
  };
  const version=options.controlVersion&&/^[a-f0-9]{64}$/.test(options.controlVersion)?options.controlVersion:createHash('sha256').update(options.controlBytes).digest('hex');
  const runtimeHash=nodeRuntimeHash(config);
  const controlBinding=options.clientInstanceId?cnsControlBinding(config,options.clientInstanceId):nodeControlBinding(nodes,config);
  const script=directory+'/crossnode-control-service.mjs';
  const temporary=options.configuration!==undefined;
  const client=temporary?new RemoteControlClient({expectedRoot:config.remote_root,expectedVersion:version,expectedBinding:controlBinding,
    connectTimeoutMs:config.remote_platform==='windows'?35000:20000,
    open:async requestSignal=>{
      assertRegistered();await nodes.ensureConnected(nodeId,requestSignal);assertRegistered();
      await ensureWindowsCnsWithLogon(nodes,nodeId,script,config.remote_root,version,controlBinding,requestSignal);
      assertRegistered();
      const channel=await nodes.exec(nodeId,remoteCommand(config,[script,'--connect',config.remote_root,version,controlBinding]),{project_id:'cloud-control-readiness',signal:requestSignal});
      try{assertRegistered();return channel;}catch(error){channel.close();throw error;}
    },
  }):remoteControlClientFor(nodes,{node_id:nodeId,node_runtime_hash:runtimeHash,control_script:script,control_version:version});
  let retained=false;
  try{
    assertRegistered();const hello=await client.connect(signal,options.onTiming);signal.throwIfAborted();assertRegistered();
    if(options.executionUid!==undefined&&hello.uid!==options.executionUid){
      client.disconnect();
      throw new CrossnodeError('EXECUTION_USER_MISMATCH','Cloud control is running under a different execution user.');
    }
    if(options.retainClient){options.retainClient(client,hello);retained=true;}
    return hello;
  }finally{if(temporary&&!retained)client.close();}
}
