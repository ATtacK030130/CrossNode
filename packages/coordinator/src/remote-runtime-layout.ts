import path from 'node:path';
import {fixedAdminDirectoryCommand} from './fixed-admin-directory.ts';
import {asUser} from './onboarding-remote.ts';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {executionRuntimeRoot} from '../../agent-host/src/runtime-layout.ts';
import {nodeRuntimeHash,shellQuote,type Nodes,type NodeConfig} from './nodes.ts';

export type RemoteRuntimeLayout={directory:string;user:string;uid:number|null;gid:number|null;home:string|null;reused:boolean};
export type RemoteRuntimeLayoutOptions={nodes:Nodes;nodeId:string;signal:AbortSignal;configuration?:NodeConfig;force?:boolean};
const messages:Record<string,string>={
  RUNTIME_LAYOUT_ACCOUNT_INVALID:'The execution account could not be verified.',
  RUNTIME_LAYOUT_LOGIN_MISMATCH:'The SSH login identity does not match its configuration.',
  RUNTIME_LAYOUT_ROOT_REQUIRED:'Changing the execution account requires a root SSH login.',
  RUNTIME_LAYOUT_BASE_UNSAFE:'The existing runtime base must be a real directory owned by root or the execution account and not writable by other users.',
  RUNTIME_LAYOUT_OWNER_MISMATCH:'The existing execution directory has another owner or permissions. It was not changed; choose a new runtime location or correct that exact directory explicitly.',
  RUNTIME_LAYOUT_EXECUTION_MISMATCH:'The execution account, UID, GID or HOME does not match the verified operating-system account.',
  RUNTIME_LAYOUT_EXECUTION_FAILED:'The execution account could not access and verify its private runtime directory.',
  RUNTIME_LAYOUT_PREPARATION_FAILED:'The private execution directory could not be prepared.',
};
const cancelled=()=>new CrossnodeError('CANCELLED','Runtime directory preparation was cancelled.');
const changed=()=>new CrossnodeError('NODE_CONFIG_CHANGED','Runtime directory preparation belongs to an older node configuration.');

/** This program runs only after switching to the execution account. It cannot
 * create or change ownership of a root-owned installation or existing child. */
export function remoteRuntimeLayoutScript(config:Pick<NodeConfig,'remote_root'|'username'|'execution_user'|'remote_node'>):string{
  const user=config.execution_user??config.username,directory=executionRuntimeRoot(config.remote_root,user);
  return String.raw`
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),crypto=require('crypto');
const input=${JSON.stringify({base:config.remote_root,directory,user})};
const fail=code=>{throw Object.assign(Error(code),{code})};
try{
 let account;try{account=cp.execFileSync('/usr/bin/getent',['passwd',input.user],{encoding:'utf8',maxBuffer:8192,timeout:5000});}catch{fail('RUNTIME_LAYOUT_ACCOUNT_INVALID');}
 const records=account.trim().split('\n');if(records.length!==1)fail('RUNTIME_LAYOUT_ACCOUNT_INVALID');
 const fields=records[0].split(':'),uid=Number(fields[2]),gid=Number(fields[3]),home=fields[5];
 if(fields.length!==7||fields[0]!==input.user||!/^\d+$/.test(fields[2])||!/^\d+$/.test(fields[3])||!Number.isSafeInteger(uid)||!Number.isSafeInteger(gid)||!path.isAbsolute(home)||path.resolve(home)!==home)fail('RUNTIME_LAYOUT_ACCOUNT_INVALID');
 const user=os.userInfo();
 if(process.platform!=='linux'||user.username!==input.user||process.getuid()!==uid||process.getgid()!==gid||user.homedir!==home||process.env.HOME!==home)fail('RUNTIME_LAYOUT_EXECUTION_MISMATCH');
 const stat=fs.lstatSync(input.directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(input.directory)!==input.directory||stat.uid!==uid||(stat.mode&0o7777)!==0o700)fail('RUNTIME_LAYOUT_OWNER_MISMATCH');
 const name=path.join(input.directory,'.layout-probe-'+crypto.randomBytes(16).toString('hex')),renamed=name+'.done',bytes=Buffer.from('crossnode-runtime-layout');
 try{fs.writeFileSync(name,bytes,{flag:'wx',mode:0o600});fs.renameSync(name,renamed);if(!fs.readFileSync(renamed).equals(bytes))fail('RUNTIME_LAYOUT_EXECUTION_FAILED');fs.unlinkSync(renamed);}
 finally{for(const file of [name,renamed])try{fs.unlinkSync(file)}catch(error){if(error.code!=='ENOENT')throw error}}
 console.log(JSON.stringify({ok:true,directory:input.directory,user:input.user,uid,gid,home}));
}catch(error){console.log(JSON.stringify({ok:false,code:/^RUNTIME_LAYOUT_[A-Z_]+$/.test(error.code??'')?error.code:'RUNTIME_LAYOUT_EXECUTION_FAILED'}));}
`;
}

type Flight={promise:Promise<RemoteRuntimeLayout>;abort:AbortController;users:number;generation:number};
type Pool={success:Map<string,RemoteRuntimeLayout>;flights:Map<string,Flight>;generation:number};
const pools=new WeakMap<Nodes,Pool>();
function poolFor(nodes:Nodes){let pool=pools.get(nodes);if(!pool){pool={success:new Map(),flights:new Map(),generation:0};pools.set(nodes,pool);}return pool;}
export function invalidateRemoteRuntimeLayout(nodes:Nodes,nodeId?:string){
  const pool=pools.get(nodes);if(!pool)return;pool.generation++;
  for(const key of pool.success.keys())if(nodeId===undefined||JSON.parse(key)[0]===nodeId)pool.success.delete(key);
}
const identity=(config:NodeConfig)=>JSON.stringify([config.host.toLowerCase(),config.port,config.username,config.execution_user??config.username,
  config.host_key_sha256,config.private_key_file??null,config.remote_platform??'linux']);

async function prepare(options:RemoteRuntimeLayoutOptions,config:NodeConfig,originalHash:string,signal:AbortSignal):Promise<RemoteRuntimeLayout>{
  const assertCurrent=()=>{if(nodeRuntimeHash(options.nodes.config(options.nodeId))!==originalHash)throw changed();};
  assertCurrent();if(signal.aborted)throw cancelled();
  const command=fixedAdminDirectoryCommand(config,'runtime-'+(config.execution_user??config.username))+' && '+
    asUser(config.username,config.execution_user,'exec '+shellQuote(config.remote_node)+' --input-type=commonjs --eval '+shellQuote(remoteRuntimeLayoutScript(config)));
  const channel=await options.nodes.exec(options.nodeId,command,{project_id:'runtime-layout',signal});
  const output=await new Promise<string>((resolve,reject)=>{
    let done=false,text='',diagnostic='',size=0;
    const finish=(error?:unknown)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
      if(error){try{channel.signal('TERM');}catch{}channel.close();reject(error);}else resolve(text);};
    const abort=()=>finish(cancelled()),timer=setTimeout(()=>finish(new CrossnodeError('RUNTIME_LAYOUT_TIMEOUT','Private runtime preparation timed out.')),20000);
    channel.on('data',(bytes:Buffer)=>{size+=bytes.length;if(size>8192)finish(new CrossnodeError('RUNTIME_LAYOUT_INVALID_RESPONSE','Runtime preparation returned excessive output.'));else text+=bytes.toString('utf8');});
    channel.stderr.on('data',(bytes:Buffer)=>{diagnostic+=bytes.toString('utf8');size+=bytes.length;if(size>8192)finish(new CrossnodeError('RUNTIME_LAYOUT_INVALID_RESPONSE','Runtime preparation returned excessive output.'));});
    channel.once('error',()=>finish(new CrossnodeError('DISCONNECTED','Runtime preparation channel failed.')));
    channel.once('close',(code?:number)=>{const failure=diagnostic.trim();finish(code===0?undefined:new CrossnodeError(messages[failure]?failure:'RUNTIME_LAYOUT_PREPARATION_FAILED',messages[failure]??messages.RUNTIME_LAYOUT_PREPARATION_FAILED));});
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  });
  assertCurrent();if(signal.aborted)throw cancelled();
  let value:any;try{value=JSON.parse(output.trim());}catch{throw new CrossnodeError('RUNTIME_LAYOUT_INVALID_RESPONSE','Runtime preparation did not return its verification result.');}
  if(value?.ok===false&&typeof value.code==='string'&&messages[value.code])throw new CrossnodeError(value.code,messages[value.code]);
  const directory=executionRuntimeRoot(config.remote_root,config.execution_user??config.username);
  if(value?.ok!==true||value.directory!==directory||value.user!==(config.execution_user??config.username)||!Number.isSafeInteger(value.uid)||value.uid<0||!Number.isSafeInteger(value.gid)||value.gid<0||typeof value.home!=='string'||!value.home.startsWith('/'))
    throw new CrossnodeError('RUNTIME_LAYOUT_INVALID_RESPONSE','Runtime preparation identity did not match the requested account and directory.');
  return{directory,user:value.user,uid:value.uid,gid:value.gid,home:value.home,reused:false};
}

export async function ensureRemoteRuntimeLayout(options:RemoteRuntimeLayoutOptions):Promise<RemoteRuntimeLayout>{
  if(options.signal.aborted)throw cancelled();
  const original=options.nodes.config(options.nodeId),originalHash=nodeRuntimeHash(original),config=options.configuration??original;
  if(identity(original)!==identity(config))throw changed();
  if(config.remote_platform==='windows'||path.posix.resolve(config.remote_root)!==config.remote_root)return{directory:config.remote_root,user:config.execution_user??config.username,uid:null,gid:null,home:null,reused:true};
  const pool=poolFor(options.nodes),key=JSON.stringify([options.nodeId,originalHash,nodeRuntimeHash(config)]);
  if(options.force)invalidateRemoteRuntimeLayout(options.nodes,options.nodeId);
  const cached=pool.success.get(key);if(cached)return{...cached,reused:true};
  let flight=pool.flights.get(key);
  if(!flight){
    const task:Flight={abort:new AbortController(),users:0,generation:pool.generation,promise:undefined as any};
    task.promise=Promise.resolve().then(()=>prepare(options,config,originalHash,task.abort.signal)).then(result=>{
      if(!task.abort.signal.aborted&&task.generation===pool.generation)pool.success.set(key,{...result});return result;
    });
    pool.flights.set(key,task);flight=task;
    void task.promise.finally(()=>{if(pool.flights.get(key)===task)pool.flights.delete(key);}).catch(()=>{});
  }
  const task=flight;task.users++;
  return new Promise((resolve,reject)=>{
    let done=false;
    const finish=(error?:unknown,result?:RemoteRuntimeLayout)=>{if(done)return;done=true;options.signal.removeEventListener('abort',abort);
      if(--task.users===0){task.abort.abort();if(pool.flights.get(key)===task)pool.flights.delete(key);}error?reject(error):resolve(result!);};
    const abort=()=>finish(cancelled());options.signal.addEventListener('abort',abort,{once:true});if(options.signal.aborted)abort();
    void task.promise.then(result=>finish(undefined,result),error=>finish(error));
  });
}
