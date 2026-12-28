import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {cnsInstallationPath,cnsInstallationSchema,cnsInstallationPublishProgram,publishCnsInstallation} from '../packages/coordinator/src/cns-installation-manifest.ts';
import {cnsRuntimeInspectionProgram,parseCnsRuntimeInspection} from '../packages/coordinator/src/onboarding-cns-runtime.ts';
import {RUNTIME_BUNDLE_FILES} from '../packages/coordinator/src/runtime-bundle-files.ts';
import {reasonInfo} from '../packages/workbench/src/lib-onboarding.ts';
import type {Nodes,NodeConfig} from '../packages/coordinator/src/nodes.ts';

const sha=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const configuration:NodeConfig={id:'cloud',name:'Cloud',host:'example.test',port:22,username:'root',execution_user:'dev',host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:'/srv/original-cns',remote_node:'/usr/bin/node'};
type Entry={bytes?:Buffer;directory?:boolean;symlink?:string;uid:number;mode:number};
function fixture(){
 const entries=new Map<string,Entry>(),changes:string[]=[];
 const mkdir=(file:string,uid=1000)=>{if(entries.has(file))return;const parent=path.posix.dirname(file);if(parent!==file)mkdir(parent,uid);entries.set(file,{directory:true,uid,mode:0o700});};
 mkdir('/',0);mkdir('/home/dev');mkdir('/srv/original-cns/runtime-dev');mkdir('/usr/bin',0);
 entries.set('/usr/bin/node',{bytes:Buffer.from('NODE'),uid:0,mode:0o755});
 entries.set('/srv/original-cns/runtime-dev/session.jsonl',{bytes:Buffer.from('ORIGINAL CONTEXT'),uid:1000,mode:0o600});
 let random=0,failRename=false,activeUser='dev',nodeVersion='v24.22.2',execPath='/usr/bin/node';
 let execFileSyncImpl:((file:string,args:string[],options:unknown)=>string)|undefined;
 const error=(code:string)=>Object.assign(Error(code),{code});
 const read=(file:string)=>{const entry=entries.get(file);if(!entry)throw error('ENOENT');return entry;};
 const fs={
  lstatSync:(file:string)=>{const e=read(file);return {uid:e.uid,mode:e.mode,size:e.bytes?.length??0,isDirectory:()=>!!e.directory,isFile:()=>!!e.bytes&&!e.symlink,isSymbolicLink:()=>!!e.symlink};},
  realpathSync:(file:string)=>read(file).symlink??file,
  readFileSync:(file:string,encoding?:string)=>{assert.notEqual(file,'/srv/original-cns/runtime-dev/session.jsonl','publication never reads native context');const bytes=read(file).bytes!;return encoding?bytes.toString():bytes;},
  mkdirSync:(file:string,opts:{mode:number})=>{if(entries.has(file))throw error('EEXIST');changes.push('mkdir:'+file);entries.set(file,{directory:true,uid:1000,mode:opts.mode});},
  writeFileSync:(file:string,bytes:string,opts:{flag:string;mode:number})=>{assert.equal(opts.flag,'wx');assert.equal(opts.mode,0o600);if(entries.has(file))throw error('EEXIST');const parent=read(path.posix.dirname(file));if(parent.uid!==1000&&!(parent.mode&0o002))throw error('EACCES');changes.push('write:'+file);entries.set(file,{bytes:Buffer.from(bytes),uid:1000,mode:opts.mode});},
  renameSync:(from:string,to:string)=>{if(failRename)throw error('EIO');changes.push('rename:'+to);entries.set(to,read(from));entries.delete(from);},
  unlinkSync:(file:string)=>{read(file);changes.push('unlink:'+file);entries.delete(file);},
  openSync:()=>11,fsyncSync:()=>{},closeSync:()=>{},
 };
 const files=Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>[name,Buffer.from('SOURCE '+name)]));
 const input=(revision=0,flat=false)=>{
  const data=Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,Buffer.concat([bytes,Buffer.from(String(revision))])]));
  const hashes=Object.fromEntries(Object.keys(data).sort().map(name=>[name,sha(data[name])]));
  const version=sha(JSON.stringify(hashes)),bundle=flat?configuration.remote_root:configuration.remote_root+'/runtime-bundles/'+version;
  mkdir(bundle);for(const [name,bytes]of Object.entries(data))entries.set(bundle+'/'+name,{bytes,uid:1000,mode:0o600});
  return{root:configuration.remote_root,user:'dev',node:configuration.remote_node,bundle,version,files:Object.fromEntries(Object.keys(data).sort().map(name=>[name,{sha256:hashes[name],size:data[name].length}]))};
 };
 const run=(data:ReturnType<typeof input>)=>{
  let output='';
  vm.runInNewContext('(function(){'+cnsInstallationPublishProgram(data)+'})()',{
   Buffer,require:(name:string)=>name==='fs'?fs:name==='path'?path.posix:name==='os'?{userInfo:()=>({username:activeUser,homedir:'/home/dev'})}:name==='child_process'?{execFileSync:(file:string,args:string[],options:unknown)=>{if(!execFileSyncImpl)throw error('ENOEXEC');return execFileSyncImpl(file,args,options);}}:{createHash,randomBytes:()=>Buffer.alloc(12,++random)},
   process:{platform:'linux',getuid:()=>1000,env:{HOME:'/home/dev'},execPath,version:nodeVersion},console:{log:(value:string)=>output=value},
  });return JSON.parse(output);
 };
 return{entries,changes,mkdir,fs,input,run,files,setFailRename:(value:boolean)=>failRename=value,setUser:(user:string)=>activeUser=user,setVersion:(value:string)=>nodeVersion=value,setExecPath:(value:string)=>execPath=value,setExecFileSync:(fn:typeof execFileSyncImpl)=>execFileSyncImpl=fn};
}

test('server manifest records a verified installation without local registration and repeated publication is a no-op',()=>{
 const f=fixture(),input=f.input(),first=f.run(input),file=cnsInstallationPath('/home/dev',input.root);
 assert.equal(first.ok,true);assert.equal(first.changed,true);assert.equal(cnsInstallationSchema.safeParse(first.manifest).success,true);
 assert.equal(first.manifest.runtime_directory,input.root+'/runtime-dev');assert.equal(first.manifest.bundle_directory,input.bundle);
 assert.equal(f.entries.get(file)?.mode,0o600);
 assert.equal(f.entries.get(input.root+'/runtime-dev/session.jsonl')!.bytes!.toString(),'ORIGINAL CONTEXT');
 const changes=f.changes.length,second=f.run(input);assert.equal(second.changed,false);assert.deepEqual(second.manifest,first.manifest);assert.equal(f.changes.length,changes);
 assert.equal([...f.entries.keys()].some(name=>name.endsWith('.tmp')),false);
});

test('upgrades retain installation identity and runtime while replacing only the manifest and preserving old bundles',()=>{
 const f=fixture(),old=f.input(),before=f.run(old),next=f.input(1),after=f.run(next);
 assert.equal(after.ok,true);assert.equal(after.changed,true);assert.equal(before.manifest.installation_id,after.manifest.installation_id);
 assert.equal(before.manifest.root,after.manifest.root);assert.equal(before.manifest.runtime_directory,after.manifest.runtime_directory);
 assert.notEqual(before.manifest.bundle_version,after.manifest.bundle_version);
 assert.equal(f.entries.has(old.bundle+'/'+RUNTIME_BUNDLE_FILES[0]),true);assert.equal(f.entries.has(next.bundle+'/'+RUNTIME_BUNDLE_FILES[0]),true);
});

test('flat installations and system Node symlinks publish the same schema',()=>{
 const f=fixture(),data=f.input(0,true);f.entries.set('/usr/bin/node-link',{symlink:'/usr/bin/node',uid:0,mode:0o777});data.node='/usr/bin/node-link';
 const result=f.run(data);assert.equal(result.ok,true);assert.equal(result.manifest.remote_node,data.node);assert.equal(cnsInstallationSchema.safeParse(result.manifest).success,true);
});

test('component mismatch or changed execution identity cannot publish a ready record',()=>{
 for(const failure of ['component','user','node-version','unsafe-directory']as const){
  const f=fixture(),input=f.input();
  if(failure==='component')f.entries.get(input.bundle+'/'+RUNTIME_BUNDLE_FILES[0])!.bytes=Buffer.from('CHANGED');
  if(failure==='user')f.setUser('root');
  if(failure==='node-version')f.setVersion('v16.0.0');
  if(failure==='unsafe-directory')f.entries.get(input.root)!.mode=0o777;
  const result=f.run(input);assert.equal(result.ok,false,failure);assert.equal(f.changes.length,0,failure);
  assert.equal(f.entries.has(cnsInstallationPath('/home/dev',input.root)),false);
 }
});

test('a failed atomic publish keeps the previous usable manifest and removes only its temporary file',()=>{
 const f=fixture(),old=f.input(),first=f.run(old),file=cnsInstallationPath('/home/dev',old.root),bytes=f.entries.get(file)!.bytes;
 f.setFailRename(true);const next=f.run(f.input(1));assert.equal(next.ok,false);assert.equal(next.code,'CNS_MANIFEST_WRITE_FAILED');
 assert.equal(f.entries.get(file)!.bytes,bytes);assert.equal(JSON.parse(bytes!.toString()).installation_id,first.manifest.installation_id);
 assert.equal([...f.entries.keys()].some(name=>name.endsWith('.tmp')),false);
});

test('corrupt or stale regular registry records are repaired from the verified installation',()=>{
 for(const corrupt of ['not-json','other-user','oversized']as const){
  const f=fixture(),input=f.input(),first=f.run(input);const file=cnsInstallationPath('/home/dev',input.root),entry=f.entries.get(file)!;
  if(corrupt==='not-json')entry.bytes=Buffer.from('{');
  if(corrupt==='other-user'){const value=JSON.parse(entry.bytes!.toString());value.execution_user='other';entry.bytes=Buffer.from(JSON.stringify(value));}
  if(corrupt==='oversized')entry.bytes=Buffer.alloc(65537);
  const result=f.run(input);assert.equal(result.ok,true,corrupt);assert.equal(result.changed,true);assert.deepEqual(result.manifest,first.manifest);
  assert.deepEqual(JSON.parse(f.entries.get(file)!.bytes!.toString()),first.manifest);
 }
});

test('a symlink registry record is never overwritten and cannot redirect publication',()=>{
 const f=fixture(),input=f.input();f.run(input);const file=cnsInstallationPath('/home/dev',input.root);
 f.entries.get(file)!.symlink='/tmp/unrelated';
 const changes=f.changes.length,result=f.run(input);assert.equal(result.ok,false);assert.equal(result.code,'CNS_MANIFEST_UNSAFE_PATH');assert.equal(f.changes.length,changes);
});

test('an unwritable root-owned registry reports failure and retains its existing manifest without changing ownership',()=>{
 const f=fixture(),input=f.input();f.run(input);const file=cnsInstallationPath('/home/dev',input.root),original=f.entries.get(file)!.bytes;
 const registry=f.entries.get(path.posix.dirname(file))!;registry.uid=0;registry.mode=0o755;
 const result=f.run(f.input(1));assert.equal(result.ok,false);assert.equal(result.code,'CNS_MANIFEST_WRITE_FAILED');
 assert.equal(f.entries.get(file)!.bytes,original);assert.equal(registry.uid,0);assert.equal(registry.mode,0o755);
 assert.equal([...f.entries.keys()].some(name=>name.endsWith('.tmp')),false);
});

test('discovery schema rejects altered IDs, escaped paths, component digest mismatches and unsupported formats',()=>{
 const f=fixture(),manifest=f.run(f.input()).manifest;
 const repairUuid='12345678-abcd-4000-a000-123456789abc';
 assert.equal(cnsInstallationSchema.safeParse({...manifest,bundle_directory:manifest.bundle_directory+'-repair-'+repairUuid}).success,true);
 for(const patch of [{installation_id:'a'.repeat(64)},{runtime_directory:'/home/other/runtime'},{bundle_directory:'/tmp/elsewhere'},
  {bundle_directory:manifest.bundle_directory+'-repair-123'},{bundle_directory:manifest.bundle_directory+'-repair-'+repairUuid+'-extra'},
  {bundle_directory:manifest.bundle_directory+'-repair-'+repairUuid.toUpperCase()},
  {schema_version:2},{root:'/srv/../other'},{bundle_version:'b'.repeat(64)},{node_version:'v16.0.0'}])
  assert.equal(cnsInstallationSchema.safeParse({...manifest,...patch}).success,false,JSON.stringify(patch));
});

test('Windows publication runs PowerShell remoteCommand and validates Windows manifest paths',async()=>{
 const f=fixture();
 const data=Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>[name,Buffer.from('WIN '+name)]));
 const hashes=Object.fromEntries(Object.keys(data).sort().map(name=>[name,sha(data[name])]));
 const version=sha(JSON.stringify(hashes));
 const winConfig:NodeConfig={...configuration,remote_platform:'windows',username:'Alice',execution_user:undefined,remote_root:'C:/Users/Alice/.crossnode',remote_node:'C:/Program Files/nodejs/node.exe'};
 const manifest={
  product:'crossnode-cns' as const,schema_version:1 as const,state:'ready' as const,
  installation_id:sha('C:/Users/Alice\0Alice\0C:/Users/Alice/.crossnode'),
  root:winConfig.remote_root,execution_user:'Alice',home:'C:/Users/Alice',remote_node:winConfig.remote_node,
  node_sha256:sha('NODE'),node_version:'v24.19.0',runtime_directory:winConfig.remote_root,
  bundle_directory:winConfig.remote_root+'/runtime-bundles/'+version,bundle_version:version,
  files:Object.fromEntries(Object.keys(data).sort().map(name=>[name,{sha256:hashes[name],size:data[name].length}])),
 };
 assert.equal(cnsInstallationSchema.safeParse(manifest).success,true);
 const channel=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},destroy(){},signal(){}});
 const nodes={config:()=>winConfig,client:()=>({exec:(command:string,callback:Function)=>{assert.match(command,/^powershell\.exe /);callback(null,channel);setImmediate(()=>{
  channel.emit('data',Buffer.from(JSON.stringify({ok:true,manifest,changed:true})));channel.emit('close',0);
 });}})}as unknown as Nodes;
 const result=await publishCnsInstallation({nodes,nodeId:'cloud',bundleDirectory:manifest.bundle_directory,files:data,signal:new AbortController().signal});
 assert.deepEqual(result,manifest);
});

test('publication returns only a verified remote receipt and rejects a node config change',async()=>{
 const f=fixture(),data=f.input(),manifest=f.run(data).manifest;
 for(const change of [false,true]){
  let current={...configuration};const channel=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},destroy(){},signal(){}});
  const nodes={config:()=>current,client:()=>({exec:(command:string,callback:Function)=>{assert.ok(command.startsWith("runuser -u 'dev'"));callback(null,channel);setImmediate(()=>{
   if(change)current={...current,remote_root:'/changed'};channel.emit('data',Buffer.from(JSON.stringify({ok:true,manifest})));channel.emit('close',0);
  });}})}as unknown as Nodes;
  const files=Object.fromEntries(Object.keys(data.files).map(name=>[name,f.entries.get(data.bundle+'/'+name)!.bytes!]));
  const task=publishCnsInstallation({nodes,nodeId:'cloud',bundleDirectory:data.bundle,files,signal:new AbortController().signal});
  if(change)await assert.rejects(task,{code:'NODE_CONFIG_CHANGED'});else assert.deepEqual(await task,manifest);
 }
});

test('workbench onboarding reasonInfo maps all CNS_MANIFEST_* codes with actionable hints',()=>{
 const codes=[
  'CNS_MANIFEST_UNSAFE_PATH',
  'CNS_MANIFEST_IDENTITY_CHANGED',
  'CNS_MANIFEST_NODE_CHANGED',
  'CNS_MANIFEST_COMPONENT_CHANGED',
  'CNS_MANIFEST_WRITE_FAILED',
  'CNS_MANIFEST_INVALID',
  'CNS_MANIFEST_INVALID_RESPONSE',
 ] as const;
 for(const code of codes){
  const info=reasonInfo(code);
  assert.equal(info.code,code);
  assert.equal(info.kind,'setup');
  assert.ok(!info.text.includes('未收录的原因码')&&!info.text.includes('unknown reason code'),`unmapped reason code: ${code}`);
 }
 assert.match(reasonInfo('CNS_MANIFEST_UNSAFE_PATH').text,/chmod 755/);
});

test('wrapper script Node launchers publish manifests and pass rediscovery when verified',()=>{
 const f=fixture(),data=f.input(0,true);
 f.mkdir('/usr/local/bin',0);f.mkdir('/usr/local/lib/nodejs',0);
 const wrapperBytes=Buffer.from('#!/bin/sh\nexec /usr/local/lib/nodejs/node "$@"\n');
 f.entries.set('/usr/local/bin/node',{bytes:wrapperBytes,uid:0,mode:0o755});
 f.entries.set('/usr/local/lib/nodejs/node',{bytes:Buffer.from('REAL-NODE-BINARY'),uid:0,mode:0o755});
 data.node='/usr/local/bin/node';
 f.setExecPath('/usr/local/lib/nodejs/node');
 f.setVersion('v24.24.0');
 const calls:Array<{file:string;args:string[]}>=[];
 f.setExecFileSync((file,args)=>{
  calls.push({file,args});
  assert.equal(file,'/usr/local/bin/node');
  assert.equal(args[0],'--input-type=commonjs');
  assert.equal(args[1],'--eval');
  return JSON.stringify({execPath:'/usr/local/lib/nodejs/node',version:'v24.24.0'})+'\n';
 });
 const result=f.run(data);
 assert.equal(result.ok,true);
 assert.equal(calls.length,1);
 assert.equal(result.manifest.remote_node,'/usr/local/bin/node');
 assert.equal(result.manifest.node_sha256,sha(wrapperBytes));
 assert.equal(result.manifest.node_version,'v24.24.0');
 assert.equal(cnsInstallationSchema.safeParse(result.manifest).success,true);

 // Rediscovery with the published manifest succeeds when wrapper target execPath is safe...
 const inspect=(execPathValue:string)=>{
  let out='';
  vm.runInNewContext(cnsRuntimeInspectionProgram({base:data.root,node:data.node,user:'dev',home:'/home/dev',manifest:result.manifest}),{
   Buffer,
   require:(name:string)=>name==='fs'?{...f.fs,existsSync:(p:string)=>f.entries.has(p)}:name==='crypto'?{createHash}:{userInfo:()=>({username:'dev',homedir:'/home/dev'})},
   process:{platform:'linux',getuid:()=>1000,env:{HOME:'/home/dev'},execPath:execPathValue,version:'v24.24.0'},
   console:{log:(v:string)=>out=v},
  });
  return parseCnsRuntimeInspection(out);
 };
 const discovered=inspect('/usr/local/lib/nodejs/node');
 assert.equal(discovered.status,'runtime_base');
 if(discovered.status==='runtime_base'){
  assert.equal(discovered.version,'v24.24.0');
  assert.equal(discovered.node_sha256,sha(wrapperBytes));
 }
 // ...and rejects as unsafe if the wrapper target directory becomes group/world-writable.
 f.entries.get('/usr/local/lib/nodejs')!.mode=0o777;
 assert.equal(inspect('/usr/local/lib/nodejs/node').status,'unsafe');
});

test('symlinked multi-call shim launchers preserve argv0 and still reject unsafe symlink locations',()=>{
 // Safe symlink (like ~/.volta/bin/node -> ~/.volta/bin/volta-shim or /bin -> /usr/bin)
 const ok=fixture(),okData=ok.input();
 ok.mkdir('/home/dev/.volta/bin',1000);
 ok.mkdir('/home/dev/.volta/tools/image/node/24/bin',1000);
 ok.entries.set('/home/dev/.volta/bin/volta-shim',{bytes:Buffer.from('SHIM'),uid:1000,mode:0o755});
 ok.entries.set('/home/dev/.volta/bin/node',{symlink:'/home/dev/.volta/bin/volta-shim',uid:1000,mode:0o777});
 ok.entries.set('/home/dev/.volta/tools/image/node/24/bin/node',{bytes:Buffer.from('NODE24'),uid:1000,mode:0o755});
 okData.node='/home/dev/.volta/bin/node';
 ok.setExecPath('/home/dev/.volta/tools/image/node/24/bin/node');
 ok.setExecFileSync(file=>{
  // Must invoke the configured symlink so multi-call shims see argv[0] = .../node.
  assert.equal(file,'/home/dev/.volta/bin/node');
  return JSON.stringify({execPath:'/home/dev/.volta/tools/image/node/24/bin/node',version:'v24.22.2'});
 });
 const published=ok.run(okData);
 assert.equal(published.ok,true);
 assert.equal(published.manifest.remote_node,'/home/dev/.volta/bin/node');
 assert.equal(published.manifest.node_sha256,sha(Buffer.from('SHIM')));

 // Unsafe symlink inside a world-writable directory (/tmp/node -> /usr/local/bin/node)
 const badDir=fixture(),badDirData=badDir.input();
 badDir.mkdir('/usr/local/bin',0);badDir.mkdir('/usr/local/lib/nodejs',0);badDir.mkdir('/tmp',0);
 badDir.entries.get('/tmp')!.mode=0o1777;
 badDir.entries.set('/usr/local/bin/node',{bytes:Buffer.from('#!/bin/sh\n'),uid:0,mode:0o755});
 badDir.entries.set('/usr/local/lib/nodejs/node',{bytes:Buffer.from('NODE'),uid:0,mode:0o755});
 badDir.entries.set('/tmp/node',{symlink:'/usr/local/bin/node',uid:1000,mode:0o777});
 badDirData.node='/tmp/node';
 badDir.setExecPath('/usr/local/lib/nodejs/node');
 badDir.setExecFileSync(()=>JSON.stringify({execPath:'/usr/local/lib/nodejs/node',version:'v24.22.2'}));
 const badDirResult=badDir.run(badDirData);
 assert.equal(badDirResult.ok,false);
 assert.equal(badDirResult.code,'CNS_MANIFEST_UNSAFE_PATH');
 assert.equal(badDir.changes.length,0);
});

test('wrapper verification still blocks unsafe target paths, non-executables, swapped binaries, and mismatched versions',()=>{
 const cases=['unsafe-target-dir','unsafe-target-owner','non-executable','swapped-exec-path','mismatched-version','probe-error','toctou-repoint'] as const;
 for(const kind of cases){
  const f=fixture(),data=f.input();
  f.mkdir('/usr/local/bin',0);f.mkdir('/usr/local/lib/nodejs',0);f.mkdir('/opt/other',0);
  f.entries.set('/usr/local/bin/node',{bytes:Buffer.from('#!/bin/sh\nexec /usr/local/lib/nodejs/node "$@"\n'),uid:0,mode:kind==='non-executable'?0o644:0o755});
  f.entries.set('/usr/local/lib/nodejs/node',{bytes:Buffer.from('NODE-A'),uid:kind==='unsafe-target-owner'?2000:0,mode:0o755});
  f.entries.set('/opt/other/node',{bytes:Buffer.from('NODE-B'),uid:0,mode:0o755});
  if(kind==='unsafe-target-dir')f.entries.get('/usr/local/lib/nodejs')!.mode=0o777;
  data.node='/usr/local/bin/node';
  f.setExecPath('/usr/local/lib/nodejs/node');
  f.setExecFileSync(()=>{
   if(kind==='probe-error')throw Error('boom');
   if(kind==='swapped-exec-path')return JSON.stringify({execPath:'/opt/other/node',version:'v24.22.2'});
   if(kind==='mismatched-version')return JSON.stringify({execPath:'/usr/local/lib/nodejs/node',version:'v22.0.0'});
   if(kind==='toctou-repoint'){
    f.entries.set('/usr/local/bin/node',{symlink:'/opt/other/node',uid:0,mode:0o777});
    return JSON.stringify({execPath:'/usr/local/lib/nodejs/node',version:'v24.22.2'});
   }
   return JSON.stringify({execPath:'/usr/local/lib/nodejs/node',version:'v24.22.2'});
  });
  const result=f.run(data);
  assert.equal(result.ok,false,kind);
  assert.equal(result.code,kind.startsWith('unsafe-')?'CNS_MANIFEST_UNSAFE_PATH':'CNS_MANIFEST_NODE_CHANGED',kind);
  assert.equal(f.changes.length,0,kind);
  assert.equal(f.entries.has(cnsInstallationPath('/home/dev',data.root)),false,kind);
 }
});

test('Windows shim Node launchers publish manifests when verified and reject swapped or unsafe targets',()=>{
 const runWindows=(opts:{probeExecPath:string;probeVersion?:string;unsafeExecNode?:boolean})=>{
  const root='C:/Users/Alice/.crossnode';
  const filesMap=Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>[name,Buffer.from('WIN '+name)]));
  const hashes=Object.fromEntries(Object.keys(filesMap).sort().map(name=>[name,sha(filesMap[name])]));
  const version=sha(JSON.stringify(hashes));
  const bundle=root+'/runtime-bundles/'+version;
  const entries=new Map<string,{bytes?:Buffer;directory?:boolean;symlink?:string}>();
  const norm=(p:string)=>p.replaceAll('/','\\').toLowerCase();
  const setDir=(p:string)=>entries.set(norm(p),{directory:true});
  const setFile=(p:string,bytes:Buffer)=>entries.set(norm(p),{bytes});
  setDir(root);setDir(root+'/runtime-bundles');setDir(bundle);
  setDir('C:/Users/Alice/.local/share/crossnode-cns/installations');
  for(const [name,bytes]of Object.entries(filesMap))setFile(bundle+'/'+name,bytes);
  const shimBytes=Buffer.from('SCOOP-SHIM-EXE');
  setFile('C:/Users/Alice/scoop/shims/node.exe',shimBytes);
  if(!opts.unsafeExecNode)setFile('C:/Users/Alice/scoop/apps/nodejs/current/node.exe',Buffer.from('REAL-WIN-NODE'));
  else setDir('C:/Users/Alice/scoop/apps/nodejs/current/node.exe');
  setFile('C:/other/node.exe',Buffer.from('OTHER-WIN-NODE'));
  const read=(p:string)=>{const e=entries.get(norm(p));if(!e)throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return e;};
  const fakeFs={
   lstatSync:(p:string)=>{const e=read(p);return {size:e.bytes?.length??0,isDirectory:()=>!!e.directory,isFile:()=>!!e.bytes&&!e.symlink,isSymbolicLink:()=>!!e.symlink};},
   realpathSync:(p:string)=>{const e=read(p);return e.symlink??p.replaceAll('/','\\');},
   readFileSync:(p:string,enc?:string)=>{const b=read(p).bytes!;return enc?b.toString():b;},
   openSync:(p:string)=>{entries.set(norm(p),{bytes:Buffer.alloc(0)});return p;},
   writeFileSync:(fd:string,data:string)=>{entries.set(norm(fd),{bytes:Buffer.from(data)});},
   fsyncSync:()=>{},closeSync:()=>{},
   renameSync:(a:string,b:string)=>{entries.set(norm(b),read(a));entries.delete(norm(a));},
   unlinkSync:(p:string)=>{entries.delete(norm(p));},
  };
  let out='';
  const program=cnsInstallationPublishProgram({
   root,user:'Alice',node:'C:/Users/Alice/scoop/shims/node.exe',bundle,version,platform:'windows',
   files:Object.fromEntries(Object.keys(filesMap).sort().map(name=>[name,{sha256:hashes[name],size:filesMap[name].length}])),
  });
  vm.runInNewContext('(function(){'+program+'})()',{
   Buffer,
   require:(name:string)=>name==='fs'?fakeFs:name==='path'?path:name==='os'?{userInfo:()=>({username:'Alice',homedir:'C:\\Users\\Alice'})}:name==='child_process'?{
    spawnSync:(_cmd:string,args:string[])=>{
     const encoded=args[args.length-1];
     const decoded=Buffer.from(encoded,'base64').toString('utf16le');
     const match=decoded.match(/FromBase64String\('([^']+)'\)/);
     const count=match&&!decoded.includes('DirectorySecurity')?JSON.parse(Buffer.from(match[1],'base64').toString('utf8')).length:1;
     return {status:0,stdout:Array(count).fill('1').join(',')};
    },
    execFileSync:(file:string)=>{
     assert.equal(file,'C:/Users/Alice/scoop/shims/node.exe');
     return JSON.stringify({execPath:opts.probeExecPath,version:opts.probeVersion??'v24.24.0'});
    },
   }:{createHash,randomBytes:()=>Buffer.alloc(12,7)},
   process:{platform:'win32',env:{SystemRoot:'C:\\Windows'},execPath:'C:\\Users\\Alice\\scoop\\apps\\nodejs\\current\\node.exe',version:'v24.24.0'},
   console:{log:(v:string)=>out=v},
  });
  return {result:JSON.parse(out),shimHash:sha(shimBytes)};
 };

 const ok=runWindows({probeExecPath:'C:\\Users\\Alice\\scoop\\apps\\nodejs\\current\\node.exe'});
 assert.equal(ok.result.ok,true);
 assert.equal(ok.result.manifest.remote_node,'C:/Users/Alice/scoop/shims/node.exe');
 assert.equal(ok.result.manifest.node_sha256,ok.shimHash);
 assert.equal(cnsInstallationSchema.safeParse(ok.result.manifest).success,true);

 const swapped=runWindows({probeExecPath:'C:\\other\\node.exe'});
 assert.equal(swapped.result.ok,false);
 assert.equal(swapped.result.code,'CNS_MANIFEST_NODE_CHANGED');

 const wrongVersion=runWindows({probeExecPath:'C:\\Users\\Alice\\scoop\\apps\\nodejs\\current\\node.exe',probeVersion:'v22.0.0'});
 assert.equal(wrongVersion.result.ok,false);
 assert.equal(wrongVersion.result.code,'CNS_MANIFEST_NODE_CHANGED');

 const unsafe=runWindows({probeExecPath:'C:\\Users\\Alice\\scoop\\apps\\nodejs\\current\\node.exe',unsafeExecNode:true});
 assert.equal(unsafe.result.ok,false);
 assert.equal(unsafe.result.code,'CNS_MANIFEST_UNSAFE_PATH');
});
