import {createHash} from 'node:crypto';
import {z} from 'zod';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {asUser,onboardingCommand} from './onboarding-remote.ts';
import {nodeRuntimeHash,remoteCommand,sameRemoteExecutionUser,shellQuote,type Nodes,type NodeConfig} from './nodes.ts';
import {LEGACY_RUNTIME_BUNDLE_FILES,isValidCnsBundleDirectory} from './runtime-bundle-files.ts';
import {WINDOWS_ACL_BATCH_PROBE} from './windows-acl.ts';

/** Per-user server records also locate installations outside the default home
 * directory. No local registration, account credentials or session data live here. */
export const CNS_INSTALLATIONS_RELATIVE_DIRECTORY='.local/share/crossnode-cns/installations';
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const posixAbsolutePath=/^\/[a-zA-Z0-9_./-]+$/;
const windowsAbsolutePath=/^[A-Za-z]:\/(?:[^<>:"\\|?*\x00-\x1f/]+\/)*[^<>:"\\|?*\x00-\x1f/]+$/;
const isValidPath=(value:string,windows:boolean)=>windows
  ?windowsAbsolutePath.test(value)&&!value.split('/').slice(1).some(part=>part==='.'||part==='..'||/[ .]$/.test(part))
  :posixAbsolutePath.test(value)&&!value.split('/').includes('..');
const absolutePath=z.string().min(1).max(1024).refine(value=>isValidPath(value,false)||isValidPath(value,true));
const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const cnsInstallationSchema=z.object({
  product:z.literal('crossnode-cns'),schema_version:z.literal(1),state:z.literal('ready'),
  installation_id:digest,root:absolutePath,execution_user:z.string().min(1).max(256),
  home:absolutePath,remote_node:absolutePath,node_sha256:digest,node_version:z.string().regex(/^v\d+\.\d+\.\d+$/),
  runtime_directory:absolutePath,bundle_directory:absolutePath,bundle_version:digest,
  files:z.record(z.string().regex(/^crossnode-[a-z-]+\.mjs$/),z.object({sha256:digest,size:z.number().int().min(0).max(32*1024*1024)}).strict()),
}).strict().superRefine((value,ctx)=>{
  const windows=windowsAbsolutePath.test(value.root);
  for(const field of ['root','home','remote_node','runtime_directory','bundle_directory'] as const){
    if(!isValidPath(value[field],windows))
      ctx.addIssue({code:'custom',path:[field],message:'Invalid CNS installation path.'});
  }
  if(windows?!/^[^/\x00-\x1f]{1,256}$/.test(value.execution_user):!/^[a-zA-Z_][a-zA-Z0-9_-]{0,50}$/.test(value.execution_user))
    ctx.addIssue({code:'custom',path:['execution_user'],message:'Invalid CNS execution user.'});
  const names=Object.keys(value.files).sort();
  const expected=sha(JSON.stringify(Object.fromEntries(names.map(name=>[name,value.files[name].sha256]))));
  if(!LEGACY_RUNTIME_BUNDLE_FILES.every(name=>names.includes(name))||expected!==value.bundle_version)
    ctx.addIssue({code:'custom',path:['files'],message:'Invalid CNS component manifest.'});
  if(!isValidCnsBundleDirectory(value.root,value.bundle_directory,value.bundle_version))
    ctx.addIssue({code:'custom',path:['bundle_directory'],message:'Component directory is outside this installation.'});
  const expectedRuntime=windows?value.root:value.root+'/runtime-'+value.execution_user;
  if(value.runtime_directory!==expectedRuntime)
    ctx.addIssue({code:'custom',path:['runtime_directory'],message:'Execution directory does not match this installation.'});
  if(value.installation_id!==sha(value.home+'\0'+value.execution_user+'\0'+value.root))
    ctx.addIssue({code:'custom',path:['installation_id'],message:'Installation identity does not match its location.'});
  if(Number(value.node_version.slice(1).split('.')[0])<18)
    ctx.addIssue({code:'custom',path:['node_version'],message:'Node version is not supported.'});
});
export type CnsInstallationManifest=z.infer<typeof cnsInstallationSchema>;
export function cnsInstallationPath(home:string,root:string){return home+'/'+CNS_INSTALLATIONS_RELATIVE_DIRECTORY+'/'+sha(root)+'.json';}
const NODE_WRAPPER_PROBE='console.log(JSON.stringify({execPath:require("fs").realpathSync(process.execPath),version:process.version}))';

type PublishInput={root:string;user:string;node:string;bundle:string;version:string;files:Record<string,{sha256:string;size:number}>;platform?:'linux'|'windows'};

function windowsCnsInstallationPublishProgram(input:PublishInput){
  return String.raw`
// crossnode-cns-manifest-publish-windows
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const input=${JSON.stringify(input)},relative=${JSON.stringify(CNS_INSTALLATIONS_RELATIVE_DIRECTORY)},aclBatch=${JSON.stringify(WINDOWS_ACL_BATCH_PROBE)};
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code})};
const wire=p=>p.replaceAll('\\','/');
const exists=name=>{try{return fs.lstatSync(name)}catch(error){if(error.code==='ENOENT')return null;throw error}};
const psPath=()=>path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const aclCache=new Map();
const privateAclMany=(paths,force=false)=>{
 const seen=new Map();
 for(const p of paths){if(!p)continue;const r=path.win32.resolve(p),k=r.toLowerCase();if((force||!aclCache.has(k))&&!seen.has(k))seen.set(k,r);}
 if(!seen.size)return;
 const keys=[...seen.keys()],vals=[...seen.values()];
 const code=aclBatch.replace('__PATHS_BASE64__',Buffer.from(JSON.stringify(vals),'utf8').toString('base64'));
 const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,encoding:'utf8'});
 if(r.error||r.status!==0)return;
 const parts=r.stdout.trim().split(',');
 if(parts.length!==keys.length)return;
 for(let i=0;i<keys.length;i++)aclCache.set(keys[i],parts[i]==='1');
};
const privateAcl=p=>{const k=path.win32.resolve(p).toLowerCase();if(!aclCache.has(k))privateAclMany([p]);return aclCache.get(k)===true;};
const safeDirectory=name=>{
 const s=exists(name);
 if(!s||!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(name).toLowerCase()!==path.win32.resolve(name).toLowerCase()||!privateAcl(name))fail('CNS_MANIFEST_UNSAFE_PATH');
};
const regular=(name,max,checkAcl)=>{
 const s=exists(name);
 if(!s||!s.isFile()||s.isSymbolicLink()||s.size>max||(checkAcl&&!privateAcl(name)))fail('CNS_MANIFEST_UNSAFE_PATH');
 return s;
};
const ensurePrivateDir=name=>{
 const resolved=path.win32.resolve(name);
 const b64=Buffer.from(resolved,'utf8').toString('base64');
 const code="$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+b64+"'));$u=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$a=@($u,'S-1-5-18','S-1-5-32-544');if(-not(Test-Path -LiteralPath $p)){[void][IO.Directory]::CreateDirectory($p)};$s=New-Object Security.AccessControl.DirectorySecurity;$s.SetAccessRuleProtection($true,$false);$i=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit;foreach($x in $a){$s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($x)),'FullControl',$i,'None','Allow')))};[IO.Directory]::SetAccessControl($p,$s);exit 0";
 const r=cp.spawnSync(psPath(),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,timeout:10000,stdio:'ignore'});
 if(r.error||r.status!==0)fail('CNS_MANIFEST_WRITE_FAILED');
 privateAclMany([resolved],true);
 safeDirectory(resolved);
};
let temp;
try{
 const account=os.userInfo(),home=wire(account.homedir);
 const actualUser=account.username.toLowerCase(),expectedUser=input.user.toLowerCase();
 const userMatches=actualUser===expectedUser||(expectedUser.includes('\\')&&!actualUser.includes('\\')&&actualUser===expectedUser.split('\\').at(-1));
 if(process.platform!=='win32'||!userMatches)fail('CNS_MANIFEST_IDENTITY_CHANGED');
 const repairSuffix=/^-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
 const validBundle=(root,bundle,version)=>bundle===root||bundle===root+'/runtime-bundles/'+version||(bundle.startsWith(root+'/runtime-bundles/'+version)&&repairSuffix.test(bundle.slice((root+'/runtime-bundles/'+version).length)));
 if(!validBundle(input.root,input.bundle,input.version))fail('CNS_MANIFEST_IDENTITY_CHANGED');
 privateAclMany(input.bundle===input.root?[input.root]:[input.root,input.root+'/runtime-bundles',input.bundle]);
 safeDirectory(input.root);if(input.bundle!==input.root)safeDirectory(input.root+'/runtime-bundles');safeDirectory(input.bundle);
 const node=fs.realpathSync(input.node);regular(node,160*1024*1024,false);
 const execNode=fs.realpathSync(process.execPath);
 if(Number(process.version.slice(1).split('.')[0])<18)fail('CNS_MANIFEST_NODE_CHANGED');
 if(node.toLowerCase()!==execNode.toLowerCase()){
  regular(execNode,160*1024*1024,false);
  let verified=false;
  try{
   const out=cp.execFileSync(input.node,['--input-type=commonjs','--eval',${JSON.stringify(NODE_WRAPPER_PROBE)}],{encoding:'utf8',timeout:5000,maxBuffer:16384,windowsHide:true,stdio:['ignore','pipe','ignore']});
   const info=JSON.parse(String(out).trim());
   verified=typeof info?.execPath==='string'&&fs.realpathSync(info.execPath).toLowerCase()===execNode.toLowerCase()&&info.version===process.version&&fs.realpathSync(input.node).toLowerCase()===node.toLowerCase();
  }catch{}
  if(!verified)fail('CNS_MANIFEST_NODE_CHANGED');
 }
 const nodeHash=sha(fs.readFileSync(node));
 const names=Object.keys(input.files).sort();
 for(const name of names){const file=input.bundle+'/'+name,expected=input.files[name],s=regular(file,32*1024*1024,false);
  if(s.size!==expected.size||sha(fs.readFileSync(file))!==expected.sha256)fail('CNS_MANIFEST_COMPONENT_CHANGED');}
 const manifest={product:'crossnode-cns',schema_version:1,state:'ready',installation_id:sha(home+'\0'+input.user+'\0'+input.root),
  root:input.root,execution_user:input.user,home,remote_node:input.node,node_sha256:nodeHash,node_version:process.version,
  runtime_directory:input.root,bundle_directory:input.bundle,bundle_version:input.version,files:input.files};
 const registry=home+'/'+relative,file=registry+'/'+sha(input.root)+'.json',serialized=JSON.stringify(manifest,null,2)+'\n';
 ensurePrivateDir(registry);
 const previous=exists(file);
 if(previous){
  regular(file,Number.MAX_SAFE_INTEGER,true);
  if(previous.size<=65536&&fs.readFileSync(file,'utf8')===serialized){console.log(JSON.stringify({ok:true,manifest,changed:false}));return;}
 }
 temp=file+'.'+crypto.randomBytes(12).toString('hex')+'.tmp';
 const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,serialized);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 fs.renameSync(temp,file);temp=undefined;
 console.log(JSON.stringify({ok:true,manifest,changed:true}));
}catch(error){console.log(JSON.stringify({ok:false,code:/^CNS_MANIFEST_[A-Z_]+$/.test(error.code||'')?error.code:'CNS_MANIFEST_WRITE_FAILED'}));}
finally{if(temp)try{fs.unlinkSync(temp)}catch(error){if(error.code!=='ENOENT')throw error}}
`;
}

/** Runs as the selected execution account after normal component preparation.
 * It reads component/Node bytes only, and writes only its own registry record. */
export function cnsInstallationPublishProgram(input:PublishInput){
  if(input.platform==='windows')return windowsCnsInstallationPublishProgram(input);
  return String.raw`
// crossnode-cns-manifest-publish
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const input=${JSON.stringify(input)},relative=${JSON.stringify(CNS_INSTALLATIONS_RELATIVE_DIRECTORY)};
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code})};
const exists=name=>{try{return fs.lstatSync(name)}catch(error){if(error.code==='ENOENT')return null;throw error}};
const uid=process.getuid(),account=os.userInfo(),home=account.homedir;
const validStat=(s,directory)=>s&&(directory?s.isDirectory():s.isFile())&&!s.isSymbolicLink()&&!(s.mode&0o022)&&(s.uid===0||s.uid===uid);
function safeDirectory(name){
 let cursor=name;
 for(;;){if(!validStat(exists(cursor),true))fail('CNS_MANIFEST_UNSAFE_PATH');const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;}
}
function safeEntry(name){
 let cursor=name;
 for(;;){
  const s=exists(cursor);
  if(!s||(s.uid!==0&&s.uid!==uid))fail('CNS_MANIFEST_UNSAFE_PATH');
  if(!s.isSymbolicLink()&&(!s.isDirectory()||(s.mode&0o022)))fail('CNS_MANIFEST_UNSAFE_PATH');
  const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;
 }
}
function regular(name,max){safeDirectory(path.dirname(name));const s=exists(name);if(!validStat(s,false)||s.size>max)fail('CNS_MANIFEST_UNSAFE_PATH');return s;}
function mkdir(name){
 const s=exists(name);if(s){safeDirectory(name);return;}
 const parent=path.dirname(name);if(parent===name)fail('CNS_MANIFEST_UNSAFE_PATH');mkdir(parent);
 try{fs.mkdirSync(name,{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}safeDirectory(name);
}
let temp;
try{
 if(process.platform!=='linux'||account.username!==input.user||process.env.HOME!==home)fail('CNS_MANIFEST_IDENTITY_CHANGED');
 safeDirectory(home);safeDirectory(input.root);safeDirectory(input.bundle);
 const runtime=input.root+'/runtime-'+input.user;safeDirectory(runtime);
 const runtimeStat=fs.lstatSync(runtime);if(runtimeStat.uid!==uid)fail('CNS_MANIFEST_IDENTITY_CHANGED');
 const node=fs.realpathSync(input.node),nodeStat=regular(node,160*1024*1024);
 const execNode=fs.realpathSync(process.execPath);
 if(Number(process.version.slice(1).split('.')[0])<18)fail('CNS_MANIFEST_NODE_CHANGED');
 if(node!==execNode){
  if(!(nodeStat.mode&0o111))fail('CNS_MANIFEST_NODE_CHANGED');
  if(input.node!==node){
   const linkStat=exists(input.node);
   if(!linkStat||(linkStat.uid!==0&&linkStat.uid!==uid))fail('CNS_MANIFEST_UNSAFE_PATH');
   safeEntry(path.dirname(input.node));
   safeDirectory(fs.realpathSync(path.dirname(input.node)));
  }
  regular(execNode,160*1024*1024);
  let verified=false;
  try{
   const out=require('child_process').execFileSync(input.node,['--input-type=commonjs','--eval',${JSON.stringify(NODE_WRAPPER_PROBE)}],{encoding:'utf8',timeout:5000,maxBuffer:16384,stdio:['ignore','pipe','ignore']});
   const info=JSON.parse(String(out).trim());
   verified=typeof info?.execPath==='string'&&fs.realpathSync(info.execPath)===execNode&&info.version===process.version&&fs.realpathSync(input.node)===node;
  }catch{}
  if(!verified)fail('CNS_MANIFEST_NODE_CHANGED');
 }
 const nodeHash=sha(fs.readFileSync(node));
 const names=Object.keys(input.files).sort();
 const repairSuffix=/^-repair-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
 const validBundle=(root,bundle,version)=>bundle===root||bundle===root+'/runtime-bundles/'+version||(bundle.startsWith(root+'/runtime-bundles/'+version)&&repairSuffix.test(bundle.slice((root+'/runtime-bundles/'+version).length)));
 if(!validBundle(input.root,input.bundle,input.version))fail('CNS_MANIFEST_IDENTITY_CHANGED');
 for(const name of names){const file=input.bundle+'/'+name,expected=input.files[name],s=regular(file,32*1024*1024);
  if(s.size!==expected.size||sha(fs.readFileSync(file))!==expected.sha256)fail('CNS_MANIFEST_COMPONENT_CHANGED');}
 const manifest={product:'crossnode-cns',schema_version:1,state:'ready',installation_id:sha(home+'\0'+input.user+'\0'+input.root),
  root:input.root,execution_user:input.user,home,remote_node:input.node,node_sha256:nodeHash,node_version:process.version,
  runtime_directory:runtime,bundle_directory:input.bundle,bundle_version:input.version,files:input.files};
 const registry=home+'/'+relative,file=registry+'/'+sha(input.root)+'.json',serialized=JSON.stringify(manifest,null,2)+'\n';
 mkdir(registry);
 const previous=exists(file);
 if(previous){
  // This record is discovery metadata, not authority over an independently
  // verified installation. Repair stale/corrupt contents from the actual
  // account, paths and component bytes, without following a replaced link.
  regular(file,Number.MAX_SAFE_INTEGER);
  if(previous.size<=65536&&fs.readFileSync(file,'utf8')===serialized){console.log(JSON.stringify({ok:true,manifest,changed:false}));return;}
 }
 temp=file+'.'+crypto.randomBytes(12).toString('hex')+'.tmp';
 fs.writeFileSync(temp,serialized,{flag:'wx',mode:0o600});
 const fd=fs.openSync(temp,'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 fs.renameSync(temp,file);temp=undefined;
 console.log(JSON.stringify({ok:true,manifest,changed:true}));
}catch(error){console.log(JSON.stringify({ok:false,code:/^CNS_MANIFEST_[A-Z_]+$/.test(error.code||'')?error.code:'CNS_MANIFEST_WRITE_FAILED'}));}
finally{if(temp)try{fs.unlinkSync(temp)}catch(error){if(error.code!=='ENOENT')throw error}}
`;
}

export async function publishCnsInstallation(options:{nodes:Nodes;nodeId:string;configuration?:NodeConfig;bundleDirectory:string;files:Record<string,Buffer>;hashes?:Readonly<Record<string,string>>;signal:AbortSignal}):Promise<CnsInstallationManifest|null>{
  const original=options.nodes.config(options.nodeId),config=options.configuration??original;
  options.signal.throwIfAborted();
  const windows=config.remote_platform==='windows';
  const originalHash=nodeRuntimeHash(original),user=config.execution_user??config.username;
  if(config.host!==original.host||config.port!==original.port||config.host_key_sha256!==original.host_key_sha256||config.username!==original.username||user!==(original.execution_user??original.username))
    throw new CrossnodeError('NODE_CONFIG_CHANGED','CNS installation belongs to another connection identity.');
  const names=Object.keys(options.files).sort();
  if(!LEGACY_RUNTIME_BUNDLE_FILES.every(name=>names.includes(name))||names.some(name=>!/^crossnode-[a-z-]+\.mjs$/.test(name)||options.files[name].length>32*1024*1024))
    throw new CrossnodeError('CNS_MANIFEST_INVALID','CNS component manifest is invalid.');
  const precomputed=options.hashes&&Object.keys(options.hashes).length===names.length&&names.every(name=>typeof options.hashes![name]==='string'&&/^[a-f0-9]{64}$/.test(options.hashes![name]!));
  const files=Object.fromEntries(names.map(name=>[name,{sha256:precomputed?options.hashes![name]!:sha(options.files[name]),size:options.files[name].length}]));
  const version=sha(JSON.stringify(Object.fromEntries(names.map(name=>[name,files[name].sha256]))));
  const input:PublishInput={root:config.remote_root,user,node:config.remote_node,bundle:options.bundleDirectory,version,files,...(windows?{platform:'windows' as const}:{})};
  let output:string;
  if(windows){
    const program='(function(){'+cnsInstallationPublishProgram(input)+'})()';
    output=await onboardingCommand(options.nodes,options.nodeId,remoteCommand(config,['--input-type=commonjs','-']),options.signal,30000,65536,program);
  }else{
    // HOME is derived from the selected OS account, never from the SSH login.
    const script='HOME=$(getent passwd '+shellQuote(user)+' | cut -d: -f6); export HOME; exec '+shellQuote(config.remote_node)+' --input-type=commonjs --eval '+shellQuote('(function(){'+cnsInstallationPublishProgram(input)+'})()');
    output=await onboardingCommand(options.nodes,options.nodeId,asUser(config.username,config.execution_user,script),options.signal,30000,65536);
  }
  options.signal.throwIfAborted();
  if(nodeRuntimeHash(options.nodes.config(options.nodeId))!==originalHash)throw new CrossnodeError('NODE_CONFIG_CHANGED','Node configuration changed during CNS publication.');
  let value:any;try{value=JSON.parse(output)}catch{throw new CrossnodeError('CNS_MANIFEST_INVALID_RESPONSE','CNS installation manifest was not confirmed.');}
  if(value?.ok!==true)throw new CrossnodeError(/^CNS_MANIFEST_[A-Z_]+$/.test(value?.code)?value.code:'CNS_MANIFEST_WRITE_FAILED','Could not save the verified CNS installation manifest.');
  const result=cnsInstallationSchema.safeParse(value.manifest);
  if(!result.success||result.data.root!==config.remote_root||!sameRemoteExecutionUser(result.data.execution_user,user,config.remote_platform)||result.data.remote_node!==config.remote_node||result.data.bundle_directory!==options.bundleDirectory||result.data.bundle_version!==version)
    throw new CrossnodeError('CNS_MANIFEST_INVALID_RESPONSE','CNS installation manifest did not match the prepared installation.');
  return result.data;
}
