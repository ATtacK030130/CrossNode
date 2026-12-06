import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {executionRuntimeRoot} from './runtime-layout.ts';
import {
  isCanonicalWindowsPath,
  samePlatformPath,
  windowsCurrentProcessIdentity,
  windowsEnsurePrivateDirectory,
  windowsPrivateAclCheck,
  windowsProcessAlive,
  windowsRealPathMatches,
} from './windows-control-platform.ts';

/** The SSH proxy needs only identity and ownership checks. Keep these helpers
 * independent of the service's runtime schemas so a warm attach stays light. */
export function controlError(code:string,message='Remote runtime control was rejected.'):Error&{code:string}{return Object.assign(new Error(message),{code});}

export function validateControlRoot(root:string){
  if(process.platform==='win32'){
    if(!isCanonicalWindowsPath(root))throw controlError('RUNTIME_ROOT_UNSAFE');
    const resolved=path.win32.resolve(root);
    if(!windowsRealPathMatches(resolved))throw controlError('RUNTIME_ROOT_UNSAFE');
    const s=fs.lstatSync(resolved);
    if(!s.isDirectory()||s.isSymbolicLink())throw controlError('RUNTIME_ROOT_UNSAFE');
    return s;
  }
  if(!path.isAbsolute(root)||path.resolve(root)!==root||fs.realpathSync(root)!==root)throw controlError('RUNTIME_ROOT_UNSAFE');
  const s=fs.lstatSync(root);
  // The installation container may be administered by root. It is not the
  // private, writable runtime directory used by the execution account.
  if(!s.isDirectory()||s.isSymbolicLink()||
    ((s.uid!==0&&s.uid!==process.getuid?.())||(s.mode&0o022)))throw controlError('RUNTIME_ROOT_UNSAFE');
  return s;
}

export function validateRuntimeDirectory(root:string,directory:string,create=false):string{
  const base=validateControlRoot(root);
  if(process.platform==='win32'){
    if(!isCanonicalWindowsPath(directory))throw controlError('RUNTIME_OWNER_UNVERIFIED');
    const resolvedRoot=path.win32.resolve(root),resolvedDir=path.win32.resolve(directory),relative=path.win32.relative(resolvedRoot,resolvedDir);
    if(!relative||relative.startsWith('..'+path.win32.sep)||relative==='..'||path.win32.isAbsolute(relative))
      throw controlError('RUNTIME_OWNER_UNVERIFIED');
    let current=resolvedRoot;
    for(const part of relative.split(path.win32.sep)){
      current=path.win32.join(current,part);
      let stat:fs.Stats;
      try{stat=fs.lstatSync(current);}
      catch(error){
        if(!create||(error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
        if(!windowsEnsurePrivateDirectory(current))throw controlError('RUNTIME_OWNER_UNVERIFIED');
        stat=fs.lstatSync(current);
      }
      if(!stat.isDirectory()||stat.isSymbolicLink()||!windowsRealPathMatches(current))
        throw controlError('RUNTIME_OWNER_UNVERIFIED');
    }
    return directory;
  }
  const relative=path.relative(root,directory);
  if(!path.isAbsolute(directory)||path.resolve(directory)!==directory||!relative||relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative))
    throw controlError('RUNTIME_OWNER_UNVERIFIED');
  const ownedBase=base.uid===process.getuid?.();
  const namespace=ownedBase?undefined:path.resolve(executionRuntimeRoot(root,os.userInfo().username));
  const inNamespace=namespace!==undefined&&directory.startsWith(namespace+path.sep);
  let prepared=false,current=root;
  for(const part of relative.split(path.sep)){
    current=path.join(current,part);
    let stat:fs.Stats;
    try{stat=fs.lstatSync(current);}
    catch(error){
      if(!create||(error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      // A root-owned container is never used as an arbitrary mkdir target.
      // Registration prepares the exact private namespace once as root; the
      // execution account can then create only descendants of that namespace.
      if(!ownedBase&&(!inNamespace||!prepared))throw controlError('RUNTIME_DIRECTORY_UNPREPARED');
      fs.mkdirSync(current,{mode:0o700});stat=fs.lstatSync(current);
    }
    const privateDirectory=current===directory||current===namespace;
    if(!stat.isDirectory()||stat.isSymbolicLink()||
      (stat.uid!==process.getuid?.()||(stat.mode&(privateDirectory?0o077:0o022))))throw controlError('RUNTIME_OWNER_UNVERIFIED');
    if(current===namespace)prepared=true;
  }
  return directory;
}

/** Only this digest is persisted. Keep credential endpoints such as
 * SSH_AUTH_SOCK: an old daemon must not keep a stale forwarded agent socket. */
export function controlEnvironmentHash(environment:NodeJS.ProcessEnv=process.env){
  // PAM assigns a new login-session ID on each SSH authentication. It does
  // not select the Agent environment; including it defeats daemon reuse.
  const connectionNoise=new Set(['SSH_CLIENT','SSH_CONNECTION','SSH_TTY','XDG_SESSION_ID','SHLVL','_']);
  const stable=Object.entries(environment).filter(([name,value])=>!connectionNoise.has(name)&&value!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0);
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}
export function remoteControlPaths(root:string,version:string,binding:string){
  const validRoot=process.platform==='win32'?isCanonicalWindowsPath(root):path.isAbsolute(root)&&path.resolve(root)===root;
  if(!validRoot||!/^[a-f0-9]{64}$/.test(version)||!/^sha256:[a-f0-9]{64}$/.test(binding))throw controlError('INVALID_REQUEST');
  const uid=process.getuid?.()??0;
  const keyRoot=process.platform==='win32'?path.win32.resolve(root).toLowerCase():root;
  const key=createHash('sha256').update(JSON.stringify([keyRoot,version,binding,process.execPath,process.versions.node,controlEnvironmentHash()])).digest('hex').slice(0,24);
  const directory=path.join(os.tmpdir(),'.crossnode-control-'+uid+'-'+key);
  return{directory,socket:process.platform==='win32'?'\\\\.\\pipe\\crossnode-control-'+key:path.join(directory,'rpc.sock'),owner:path.join(directory,'owner.json')};
}

export function ensureControlDirectory(directory:string){
  if(process.platform==='win32'){
    if(!fs.existsSync(directory)&&!windowsEnsurePrivateDirectory(directory))throw controlError('RUNTIME_OWNER_UNVERIFIED');
    const s=fs.lstatSync(directory);
    if(!s.isDirectory()||s.isSymbolicLink()||!windowsRealPathMatches(directory))throw controlError('RUNTIME_OWNER_UNVERIFIED');
    return;
  }
  try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory||(s.uid!==process.getuid?.()||(s.mode&0o077)))throw controlError('RUNTIME_OWNER_UNVERIFIED');
}

export function currentControlIdentity(){
  const engine={node_executable:process.execPath,node_version:process.versions.node,environment_sha256:controlEnvironmentHash()};
  if(process.platform==='win32')return{pid:process.pid,uid:0,...windowsCurrentProcessIdentity(),...engine};
  if(process.platform!=='linux')return{pid:process.pid,uid:process.getuid?.()??0,...engine};
  const value=fs.readFileSync('/proc/self/stat','utf8');return{pid:process.pid,uid:process.getuid!(),start_ticks:value.slice(value.lastIndexOf(')')+2).trim().split(/\s+/)[19],boot_id:fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),...engine};
}

export function controlOwnerAlive(owner:any):boolean{
  if(process.platform==='win32'&&owner&&owner.boot_id===undefined&&!process.getuid){
    if(!Number.isSafeInteger(owner.pid)||owner.pid<1||owner.uid!==0)throw controlError('RUNTIME_OWNER_UNVERIFIED');
    return windowsProcessAlive(owner);
  }
  if(!owner||!Number.isSafeInteger(owner.pid)||owner.pid<1||owner.uid!==process.getuid?.())throw controlError('RUNTIME_OWNER_UNVERIFIED');
  try{const dir='/proc/'+owner.pid,s=fs.statSync(dir),raw=fs.readFileSync(dir+'/stat','utf8');return s.uid===owner.uid&&raw.slice(raw.lastIndexOf(')')+2).trim().split(/\s+/)[19]===owner.start_ticks&&fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()===owner.boot_id;}
  catch(error){if(['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code??''))return false;throw error;}
}

export { samePlatformPath };
