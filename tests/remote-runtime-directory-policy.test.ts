import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {executionRuntimeRoot} from '../packages/agent-host/src/runtime-layout.ts';
import {validateControlRoot,validateRuntimeDirectory} from '../packages/agent-host/src/remote-control-identity.ts';

function fixture(t:TestContext){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'crossnode-root-policy-')));
  t.after(()=>{assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-root-policy-'));fs.rmSync(root,{recursive:true,force:true});});
  return{root,namespace:path.resolve(executionRuntimeRoot(root,'dev'))};
}

/** Exercise Unix ownership decisions on Windows too. Only stat ownership and
 * permission metadata are simulated; path traversal and mkdir use real files. */
function linuxMetadata(t:TestContext,root:string){
  const platform=Object.getOwnPropertyDescriptor(process,'platform')!,getuid=Object.getOwnPropertyDescriptor(process,'getuid');
  const originalStat=fs.lstatSync,originalUser=os.userInfo();
  const metadata=new Map<string,{uid:number;mode:number}>([[root,{uid:0,mode:0o755}]]);
  Object.defineProperty(process,'platform',{...platform,value:'linux'});
  Object.defineProperty(process,'getuid',{configurable:true,writable:true,value:()=>1000});
  const user=t.mock.method(os,'userInfo',()=>({...originalUser,uid:1000,gid:1000,username:'dev'}));
  const stat=t.mock.method(fs,'lstatSync',((filename:fs.PathLike,options?:unknown)=>{
    const result=originalStat(filename,options as any) as fs.Stats;
    const selected=metadata.get(path.resolve(String(filename)))??{uid:1000,mode:result.isDirectory()?0o700:0o600};
    result.uid=selected.uid;result.mode=(result.mode&~0o777)|selected.mode;return result;
  }) as typeof fs.lstatSync);
  return{metadata,restore:()=>{stat.mock.restore();user.mock.restore();Object.defineProperty(process,'platform',platform);if(getuid)Object.defineProperty(process,'getuid',getuid);else delete (process as any).getuid;}};
}

test('new runtime layout preserves the registered root spelling and validates the execution account',()=>{
  assert.equal(executionRuntimeRoot('/home/dev/crossnode','dev'),'/home/dev/crossnode/runtime-dev');
  assert.equal(executionRuntimeRoot('/home/dev//legacy','dev-user'),'/home/dev//legacy/runtime-dev-user');
  for(const user of ['../root','dev/other','','dev user','root;id'])assert.throws(()=>executionRuntimeRoot('/owned',user));
});

test('installation containers accept root or execution ownership but reject unsafe modes and other owners',t=>{
  const f=fixture(t),linux=linuxMetadata(t,f.root);
  try{
    assert.equal(validateControlRoot(f.root).uid,0);
    linux.metadata.set(f.root,{uid:1000,mode:0o700});assert.equal(validateControlRoot(f.root).uid,1000);
    for(const bad of [{uid:2000,mode:0o755},{uid:0,mode:0o775},{uid:1000,mode:0o777}]){
      linux.metadata.set(f.root,bad);assert.throws(()=>validateControlRoot(f.root),{code:'RUNTIME_ROOT_UNSAFE'});
    }
  }finally{linux.restore();}
});

test('root-owned installation cannot create bare runtimes or bootstrap its own private namespace',t=>{
  const f=fixture(t),linux=linuxMetadata(t,f.root),bare=path.join(f.root,'session-new'),fresh=path.join(f.namespace,'session-new');
  try{
    assert.throws(()=>validateRuntimeDirectory(f.root,bare,true),{code:'RUNTIME_DIRECTORY_UNPREPARED'});
    assert.throws(()=>validateRuntimeDirectory(f.root,fresh,true),{code:'RUNTIME_DIRECTORY_UNPREPARED'});
    assert.equal(fs.existsSync(bare),false);assert.equal(fs.existsSync(f.namespace),false);
    fs.mkdirSync(f.namespace,{mode:0o700});
    assert.equal(validateRuntimeDirectory(f.root,fresh,true),fresh);assert.ok(fs.statSync(fresh).isDirectory());
    assert.equal(validateRuntimeDirectory(f.root,fresh),fresh);
  }finally{linux.restore();}
});

test('existing private runtime and ownership records remain at their original path',t=>{
  const f=fixture(t),directory=path.join(f.root,'session-existing');fs.mkdirSync(directory,{mode:0o700});
  const owner=path.join(directory,'runtime-durable-owner.json'),record='{"lease_sha256":"original","state":"closed","native_id":"retained"}\n';fs.writeFileSync(owner,record,{mode:0o600});
  const linux=linuxMetadata(t,f.root);
  try{
    assert.equal(validateRuntimeDirectory(f.root,directory,false),directory);
    assert.equal(validateRuntimeDirectory(f.root,directory,true),directory);
    assert.equal(fs.readFileSync(owner,'utf8'),record);assert.equal(fs.existsSync(f.namespace),false);
    assert.throws(()=>validateRuntimeDirectory(f.root,path.join(directory,'new-runtime'),true),{code:'RUNTIME_DIRECTORY_UNPREPARED'});
  }finally{linux.restore();}
});

test('prepared namespace and runtime leaves retain execution-user private permissions',t=>{
  const f=fixture(t);fs.mkdirSync(f.namespace,{mode:0o700});const fresh=path.join(f.namespace,'session-new'),linux=linuxMetadata(t,f.root);
  try{
    for(const bad of [{uid:0,mode:0o700},{uid:2000,mode:0o700},{uid:1000,mode:0o755}]){
      linux.metadata.set(f.namespace,bad);assert.throws(()=>validateRuntimeDirectory(f.root,fresh,true),{code:'RUNTIME_OWNER_UNVERIFIED'});assert.equal(fs.existsSync(fresh),false);
    }
    linux.metadata.set(f.namespace,{uid:1000,mode:0o700});validateRuntimeDirectory(f.root,fresh,true);
    for(const bad of [{uid:0,mode:0o700},{uid:1000,mode:0o750}]){
      linux.metadata.set(fresh,bad);assert.throws(()=>validateRuntimeDirectory(f.root,fresh),{code:'RUNTIME_OWNER_UNVERIFIED'});
    }
  }finally{linux.restore();}
});

test('a pure execution-user installation retains legacy fresh-runtime creation',t=>{
  const f=fixture(t),directory=path.join(f.root,'legacy','session-new'),linux=linuxMetadata(t,f.root);
  try{linux.metadata.set(f.root,{uid:1000,mode:0o700});assert.equal(validateRuntimeDirectory(f.root,directory,true),directory);assert.ok(fs.statSync(directory).isDirectory());}
  finally{linux.restore();}
});

test('namespace selection uses the actual OS account rather than environment USER',t=>{
  const f=fixture(t);fs.mkdirSync(f.namespace,{mode:0o700});const linux=linuxMetadata(t,f.root),saved=process.env.USER;
  try{
    process.env.USER='other-user';const allowed=path.join(f.namespace,'session-a');assert.equal(validateRuntimeDirectory(f.root,allowed,true),allowed);
    const denied=path.join(path.resolve(executionRuntimeRoot(f.root,'other-user')),'session-b');
    assert.throws(()=>validateRuntimeDirectory(f.root,denied,true),{code:'RUNTIME_DIRECTORY_UNPREPARED'});assert.equal(fs.existsSync(denied),false);
  }finally{if(saved===undefined)delete process.env.USER;else process.env.USER=saved;linux.restore();}
});

test('private runtime creation rejects symlink ancestors, outside paths and noncanonical paths',t=>{
  const f=fixture(t),outside=fixture(t);fs.symlinkSync(outside.root,f.namespace,process.platform==='win32'?'junction':'dir');
  const linux=linuxMetadata(t,f.root);
  try{
    assert.throws(()=>validateRuntimeDirectory(f.root,path.join(f.namespace,'session-a'),true),{code:'RUNTIME_OWNER_UNVERIFIED'});
    assert.throws(()=>validateRuntimeDirectory(f.root,path.join(outside.root,'session-b'),true),{code:'RUNTIME_OWNER_UNVERIFIED'});
    assert.throws(()=>validateRuntimeDirectory(f.root,f.root+path.sep+'.'+path.sep+'session-c',true),{code:'RUNTIME_OWNER_UNVERIFIED'});
    assert.equal(fs.existsSync(path.join(outside.root,'session-a')),false);
  }finally{linux.restore();}
});
