import * as fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {remoteControlPaths,ensureControlDirectory,currentControlIdentity,controlOwnerAlive,controlEnvironmentHash,validateControlRoot,controlError,samePlatformPath} from './remote-control-identity.ts';
import {controlStartupDiagnostic,mapControlRuntimeErrorCode,parseControlStartupDiagnostic,type ControlStartupDiagnostic} from './remote-control-diagnostic.ts';
import {
  atomicRenameSync,
  spawnWindowsDetachedDaemon,
  windowsCurrentProcessIdentity,
  windowsPrivateAclCheck,
  type WindowsDaemonLogon,
} from './windows-control-platform.ts';

const readyMessage={type:'crossnode.control.ready',version:1,provider:'crossnode-control',phase:'daemon_bootstrap'} as const;
function ready(value:unknown){return !!value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===4&&Object.entries(readyMessage).every(([key,want])=>(value as Record<string,unknown>)[key]===want);}

/** The private IPC channel belongs to exactly this spawned child. It is
 * discarded once initialization settles; a detached, ready service no longer
 * depends on its launcher, and neither timeout nor proxy loss kills workers. */
export function spawnControlDaemon(options:{executable:string;root:string;version:string;binding:string;directory:string;deadline:number}):Promise<void>{
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[options.executable,'--serve',options.root,options.version,options.binding],
      {cwd:options.directory,detached:true,stdio:['ignore','ignore','ignore','ipc'],env:process.env,windowsHide:true});
    let settled=false;
    const finish=(error?:Error)=>{
      if(settled)return;settled=true;clearTimeout(timer);
      child.removeListener('message',message);child.removeListener('exit',exited);child.removeListener('disconnect',disconnected);
      // Keep an error listener for a racing IPC closure; it carries no data.
      if(child.connected)try{child.disconnect();}catch{}
      child.unref();error?reject(error):resolve();
    };
    const message=(value:unknown)=>{
      const failure=parseControlStartupDiagnostic(value);
      if(failure?.phase==='daemon_bootstrap'){
        const error=controlError(failure.code);Object.assign(error,{startupDiagnostic:failure});finish(error);
      }else if(ready(value))finish();else finish(controlError('CONTROL_START_FAILED'));
    };
    const exited=()=>finish(controlError('CONTROL_START_FAILED'));
    const disconnected=()=>finish(controlError('CONTROL_START_FAILED'));
    const timer=setTimeout(()=>finish(controlError('CONTROL_CONNECT_TIMEOUT')),Math.max(1,options.deadline-Date.now()));
    child.on('error',error=>finish(controlError((error as NodeJS.ErrnoException).code==='EACCES'?'CONTROL_START_PERMISSION_DENIED':'CONTROL_START_FAILED')));
    child.on('message',message);child.once('exit',exited);child.once('disconnect',disconnected);
  });
}

async function sendToLauncher(message:typeof readyMessage|ControlStartupDiagnostic){
  if(!process.send||!process.connected)return;
  await new Promise<void>(resolve=>{
    const done=()=>{if(process.connected)try{process.disconnect?.();}catch{}resolve();};
    try{process.send!(message,done);}catch{done();}
  });
}

export function readRemoteControlOwner(file:string,root:string,version:string,binding:string){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8192||(process.platform!=='win32'&&(stat.uid!==process.getuid?.()||(stat.mode&0o077))))throw controlError('RUNTIME_OWNER_UNVERIFIED');
  const owner=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!samePlatformPath(owner.root,root)||owner.version!==version||owner.binding!==binding||owner.node_executable!==process.execPath||owner.node_version!==process.versions.node||owner.environment_sha256!==controlEnvironmentHash())throw controlError('RUNTIME_OWNER_UNVERIFIED');
  if(process.platform==='win32'&&owner.user_sid!==undefined&&owner.user_sid!==windowsCurrentProcessIdentity().user_sid)throw controlError('RUNTIME_OWNER_UNVERIFIED');
  if(stat.nlink!==1){
    // A killed publisher may have linked its complete record but not removed
    // its exact temporary link yet. Recover only that provably dead publisher,
    // never accept an arbitrary multiply linked ownership file.
    if(stat.nlink!==2||path.basename(file)!=='owner.json'||!/^[a-f0-9]{32}$/.test(owner.epoch)||controlOwnerAlive(owner))throw controlError('RUNTIME_OWNER_UNVERIFIED');
    const temporary=file+'.'+owner.epoch+'.tmp';
    try{
      const temp=fs.lstatSync(temporary);
      if(!temp.isFile()||temp.isSymbolicLink()||temp.nlink!==2||temp.dev!==stat.dev||temp.ino!==stat.ino||(process.platform!=='win32'&&(temp.uid!==stat.uid||(temp.mode&0o077))))throw controlError('RUNTIME_OWNER_UNVERIFIED');
      if(controlOwnerAlive(owner))throw controlError('RUNTIME_OWNER_UNVERIFIED');
      fs.unlinkSync(temporary);
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const recovered=fs.lstatSync(file);
    if(!recovered.isFile()||recovered.isSymbolicLink()||recovered.dev!==stat.dev||recovered.ino!==stat.ino||recovered.nlink!==1||(process.platform!=='win32'&&(recovered.uid!==stat.uid||(recovered.mode&0o077))))throw controlError('RUNTIME_OWNER_UNVERIFIED');
  }
  return owner;
}
const readOwner=readRemoteControlOwner;
const connect=(socketPath:string)=>new Promise<net.Socket>((resolve,reject)=>{
  const socket=net.connect(socketPath);const timer=setTimeout(()=>socket.destroy(controlError('CONTROL_CONNECT_TIMEOUT')),5000);
  const failed=(error:Error)=>{clearTimeout(timer);reject(error);};socket.once('error',failed);
  socket.once('connect',()=>{clearTimeout(timer);socket.removeListener('error',failed);socket.on('error',()=>{});socket.setNoDelay(true);resolve(socket);});
});
const absent=(error:unknown)=>['ENOENT','ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code??'');

/** Creation retries apply only to the empty control service. Worker starts and
 * model commands never pass through this bootstrap and are never replayed. */
export async function connectRemoteControlService(root:string,version:string,binding:string,executable:string,options?:{directWindowsSpawn?:boolean;logon?:WindowsDaemonLogon}){
  if(process.platform!=='linux'&&process.platform!=='win32')throw controlError('REMOTE_PLATFORM_UNSUPPORTED');
  validateControlRoot(root);
  const paths=remoteControlPaths(root,version,binding);ensureControlDirectory(paths.directory);
  const lock=path.join(paths.directory,'launch.json'),deadline=Date.now()+(process.platform==='win32'?30000:15000);
  let ownLock=false;
  try{
    while(Date.now()<deadline){
      try{
        const socket=await connect(paths.socket);
        try{const owner=readOwner(paths.owner,root,version,binding);if(!controlOwnerAlive(owner))throw controlError('RUNTIME_OWNER_UNVERIFIED');return socket;}
        catch(error){socket.destroy();if(!absent(error))throw error;}
      }catch(error){if(!absent(error))throw error;}
      if(!ownLock){
        try{const fd=fs.openSync(lock,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({...currentControlIdentity(),root,version,binding}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}ownLock=true;}
        catch(error){
          if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
          // An incompletely written claim belongs to an in-flight launcher.
          // Never remove it merely because its owner is not yet readable.
          try{const saved=readOwner(lock,root,version,binding);if(!controlOwnerAlive(saved)){const before=fs.lstatSync(lock);const again=readOwner(lock,root,version,binding);const after=fs.lstatSync(lock);if(before.ino===after.ino&&before.dev===after.dev&&saved.pid===again.pid&&!controlOwnerAlive(again))fs.unlinkSync(lock);}}catch{}
          await delay(50);continue;
        }
        // Only an exact, dead owner permits retiring a stale socket. A live
        // daemon with temporarily unavailable accept must not be duplicated.
        let owner:any;
        try{owner=readOwner(paths.owner,root,version,binding);}catch(error){if(!absent(error))throw error;}
        if(owner&&controlOwnerAlive(owner)){fs.unlinkSync(lock);ownLock=false;await delay(50);continue;}
        if(process.platform!=='win32'){
          try{
            const s=fs.lstatSync(paths.socket);if(!s.isSocket()||s.uid!==process.getuid?.()||(s.mode&0o077)||!owner)throw controlError('RUNTIME_OWNER_UNVERIFIED');fs.unlinkSync(paths.socket);
          }catch(error){if(!absent(error))throw error;}
        }
        if(owner)fs.unlinkSync(paths.owner);
        if(process.platform==='win32'&&!options?.directWindowsSpawn){
          await spawnWindowsDetachedDaemon({
            executable,root,version,binding,directory:paths.directory,deadline,
            logon:options?.logon,
            parseReady:ready,
            parseFailure:parseControlStartupDiagnostic,
            controlError,
            fallbackSpawn:()=>spawnControlDaemon({executable,root,version,binding,directory:paths.directory,deadline}),
          });
        }else{
          await spawnControlDaemon({executable,root,version,binding,directory:paths.directory,deadline});
        }
      }
      await delay(25);
    }
    throw controlError('CONTROL_CONNECT_TIMEOUT');
  }finally{if(ownLock)try{const owner=readOwner(lock,root,version,binding);if(owner.pid===process.pid)fs.unlinkSync(lock);}catch{}}
}

let launchReceiptFile:string|undefined;
function writeLaunchReceipt(message:typeof readyMessage|ControlStartupDiagnostic){
  if(!launchReceiptFile)return;
  const target=launchReceiptFile;launchReceiptFile=undefined;
  const tmp=target+'.tmp';
  try{
    const fd=fs.openSync(tmp,'wx',0o600);
    try{fs.writeFileSync(fd,JSON.stringify(message));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    atomicRenameSync(tmp,target);
  }catch{try{fs.unlinkSync(tmp);}catch{}}
}

function applyForwardedWindowsEnv(env:Record<string,unknown>){
  for(const key of Object.keys(process.env))delete process.env[key];
  for(const [key,value] of Object.entries(env))if(typeof value==='string')process.env[key]=value;
  // SSH_CLIENT/SSH_CONNECTION/SSH_TTY are ignored by controlEnvironmentHash(); strip them
  // so child CLIs like `agy` running inside a Windows LOGON_WITH_PROFILE daemon check
  // Windows Credential Manager instead of assuming an SSH session.
  delete process.env.SSH_CLIENT;
  delete process.env.SSH_CONNECTION;
  delete process.env.SSH_TTY;
}

async function readStdinLine(
  stream: AsyncIterable<Buffer | string> & { destroy?: () => void } = process.stdin,
  maxBytes = 262144,
): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      const nl = buf.indexOf(0x0a);
      const slice = nl >= 0 ? buf.subarray(0, nl) : buf;
      totalBytes += slice.length;
      if (totalBytes > maxBytes) return undefined;
      if (slice.length) chunks.push(slice);
      if (nl >= 0) break;
    }
  } finally {
    try { stream.destroy?.(); } catch {}
  }
  const line = Buffer.concat(chunks, totalBytes).toString('utf8').replace(/\r$/, '').trim();
  return line || undefined;
}

export async function readEnsureEnv(
  stream: AsyncIterable<Buffer | string> & { destroy?: () => void } = process.stdin,
): Promise<Record<string,unknown>|undefined>{
  const line = await readStdinLine(stream);
  if(!line)return undefined;
  try{
    const parsed=JSON.parse(line) as {env?:unknown};
    if(parsed.env&&typeof parsed.env==='object'&&!Array.isArray(parsed.env)&&Object.keys(parsed.env).length>0){
      return parsed.env as Record<string,unknown>;
    }
  }catch{}
  return undefined;
}

type EnsureInput =
  | { kind: 'logon'; logon: WindowsDaemonLogon }
  | { kind: 'env'; env: Record<string, unknown> };

async function readEnsureInput(
  stream: AsyncIterable<Buffer | string> & { destroy?: () => void } = process.stdin,
): Promise<EnsureInput | undefined> {
  const line = await readStdinLine(stream);
  if (!line) return undefined;
  try {
    const parsed = JSON.parse(line) as {
      u?: unknown;
      d?: unknown;
      p?: unknown;
      hash?: unknown;
      compile_b64?: unknown;
      env?: unknown;
    };
    if (
      typeof parsed.u === 'string' && parsed.u.length > 0 &&
      typeof parsed.p === 'string' && parsed.p.length > 0 &&
      typeof parsed.hash === 'string' && /^[a-f0-9]{16}$/.test(parsed.hash) &&
      typeof parsed.compile_b64 === 'string' && parsed.compile_b64.length > 0
    ) {
      return {
        kind: 'logon',
        logon: {
          username: parsed.u,
          domain: typeof parsed.d === 'string' ? parsed.d : null,
          password: parsed.p,
          helperHash: parsed.hash,
          compileB64: parsed.compile_b64,
        },
      };
    }
    if (parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env) && Object.keys(parsed.env).length > 0) {
      return { kind: 'env', env: parsed.env as Record<string, unknown> };
    }
  } catch {}
  return undefined;
}

async function main(){
  const [mode,root,version,binding,extraFlag,extraPath]=process.argv.slice(2),executable=path.resolve(process.argv[1]);
  const validWinLaunch=process.platform==='win32'&&mode==='--serve'&&process.argv.length===8&&extraFlag==='--launch-file'&&typeof extraPath==='string'&&extraPath.length>0;
  if((process.argv.length!==6&&!validWinLaunch)||!['--serve','--connect','--ensure-logon'].includes(mode)||(process.platform!=='linux'&&process.platform!=='win32')||!/^sha256:[a-f0-9]{64}$/.test(binding))throw controlError('INVALID_REQUEST');
  if(validWinLaunch){
    const specRaw=fs.readFileSync(extraPath,'utf8');
    try{fs.unlinkSync(extraPath);}catch{}
    const spec=JSON.parse(specRaw) as {env?:Record<string,string>;receipt?:string};
    if(typeof spec.receipt==='string'&&spec.receipt.length>0)launchReceiptFile=spec.receipt;
    if(spec.env&&typeof spec.env==='object'){
      applyForwardedWindowsEnv(spec.env);
    }
  }
  if(process.platform==='win32'&&mode==='--serve'){
    delete process.env.SSH_CLIENT;
    delete process.env.SSH_CONNECTION;
    delete process.env.SSH_TTY;
  }
  if(createHash('sha256').update(fs.readFileSync(executable)).digest('hex')!==version)throw controlError('CONTROL_VERSION_MISMATCH');
  if(mode==='--serve'){
    const {startRemoteControlService}=await import('./remote-control-service.ts');
    const service=await startRemoteControlService({root,version,binding});
    const recordFatal=(error:unknown)=>{
      const target=path.join(service.paths.directory,'last-diagnostic.json'),tmp=target+'.tmp';
      try{
        const record={type:'crossnode.control.daemon_error',version:1,phase:'daemon_runtime',epoch:service.owner.epoch,code:mapControlRuntimeErrorCode(error),at:new Date().toISOString()};
        const fd=fs.openSync(tmp,'wx',0o600);
        try{fs.writeFileSync(fd,JSON.stringify(record));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        atomicRenameSync(tmp,target);
      }catch{try{fs.unlinkSync(tmp);}catch{}}
    };
    const close=()=>{void service.close();};process.once('SIGTERM',close);process.once('SIGINT',close);
    process.once('uncaughtException',error=>{recordFatal(error);void service.close().finally(()=>process.exit(1));});
    process.once('unhandledRejection',reason=>{recordFatal(reason);});
    if(process.platform==='win32')process.once('SIGBREAK',close);
    writeLaunchReceipt(readyMessage);
    await sendToLauncher(readyMessage);return;
  }
  if(mode==='--ensure-logon'){
    let connectOptions:{directWindowsSpawn?:boolean;logon?:WindowsDaemonLogon}={};
    if(process.platform==='win32'){
      const input=await readEnsureInput();
      if(!input)throw controlError('INVALID_REQUEST');
      if(input.kind==='logon'){
        connectOptions={logon:input.logon};
      }else{
        applyForwardedWindowsEnv(input.env);
        connectOptions={directWindowsSpawn:true};
      }
    }
    const socket=await connectRemoteControlService(root,version,binding,executable,connectOptions);
    socket.destroy();
    return;
  }
  const socket=await connectRemoteControlService(root,version,binding,executable);
  await new Promise<void>(resolve=>{
    const done=()=>{process.stdin.unpipe(socket);socket.unpipe(process.stdout);process.stdin.pause();socket.destroy();resolve();};
    socket.once('close',done);socket.once('error',done);process.stdout.once('error',done);process.stdin.once('error',done);
    process.stdin.pipe(socket);socket.pipe(process.stdout);
  });
}
const isDirectEntry=!!process.argv[1]&&(process.platform==='win32'
  ?path.resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()
  :path.resolve(process.argv[1])===fileURLToPath(import.meta.url));
if(isDirectEntry)void main().catch(async error=>{
  const inherited=parseControlStartupDiagnostic((error as {startupDiagnostic?:unknown})?.startupDiagnostic);
  const diagnostic=inherited??controlStartupDiagnostic(error,process.argv[2]==='--serve'?'daemon_bootstrap':'proxy_bootstrap');
  process.stderr.write(JSON.stringify(diagnostic)+'\n');
  writeLaunchReceipt(diagnostic);
  await sendToLauncher(diagnostic);process.exitCode=1;
});
