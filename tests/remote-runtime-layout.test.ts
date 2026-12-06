import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {ensureRemoteRuntimeLayout,invalidateRemoteRuntimeLayout,remoteRuntimeLayoutScript} from '../packages/coordinator/src/remote-runtime-layout.ts';
import {fixedAdminDirectoryCommand} from '../packages/coordinator/src/fixed-admin-directory.ts';
import {asUser} from '../packages/coordinator/src/onboarding-remote.ts';
import {shellQuote} from '../packages/coordinator/src/nodes.ts';
import type {Nodes,NodeConfig} from '../packages/coordinator/src/nodes.ts';

const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const base='/srv/crossnode',directory=base+'/runtime-dev';
const configuration={id:'cloud',name:'cloud',host:'example.test',port:22,username:'root',execution_user:'dev',host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:base,remote_node:'/usr/bin/node'} as NodeConfig;
function scriptFixture(options:{existing?:{uid:number;gid:number;mode:number};home?:string;actualUser?:string;actualUid?:number;actualGid?:number}={}){
  const effects:string[]=[],files=new Map<string,Buffer>();
  const owner=options.existing??{uid:1000,gid:1000,mode:0o700};
  const fs={lstatSync:(file:string)=>{assert.equal(file,directory);return {...owner,isDirectory:()=>true,isSymbolicLink:()=>false};},realpathSync:(file:string)=>file,
    writeFileSync:(file:string,bytes:Buffer,opts:any)=>{assert.equal(path.posix.dirname(file),directory);assert.equal(opts.flag,'wx');effects.push('write');files.set(file,Buffer.from(bytes));},
    renameSync:(from:string,to:string)=>{effects.push('rename');files.set(to,files.get(from)!);files.delete(from);},readFileSync:(file:string)=>files.get(file),
    unlinkSync:(file:string)=>{if(!files.has(file))throw Object.assign(Error('missing'),{code:'ENOENT'});effects.push('unlink');files.delete(file);},
  };
  let output='';
  vm.runInNewContext(remoteRuntimeLayoutScript(configuration),{require:(name:string)=>name==='fs'?fs:name==='path'?path.posix:name==='os'?{userInfo:()=>({username:options.actualUser??'dev',homedir:'/home/dev'})}:name==='crypto'?{randomBytes:()=>Buffer.alloc(16,1)}:{execFileSync:(exe:string,args:string[])=>{assert.equal(exe,'/usr/bin/getent');assert.deepEqual([...args],['passwd','dev']);return 'dev:x:1000:1000::/home/dev:/bin/bash\n';}},Buffer,
    process:{platform:'linux',getuid:()=>options.actualUid??1000,getgid:()=>options.actualGid??1000,env:{HOME:options.home??'/home/dev'}},console:{log:(value:string)=>output+=value}});
  return{result:JSON.parse(output),effects,files,owner};
}

test('the execution-account Node probe verifies identity and writes, renames and deletes only its own temporary file',()=>{
  const f=scriptFixture();assert.deepEqual(f.result,{ok:true,directory,user:'dev',uid:1000,gid:1000,home:'/home/dev'});
  assert.deepEqual(f.effects,['write','rename','unlink']);assert.equal(f.files.size,0);
});

test('the nonprivileged probe rejects wrong directory ownership or mode without attempting to repair it',()=>{
  for(const existing of [{uid:0,gid:0,mode:0o700},{uid:1000,gid:1000,mode:0o755}]){
    const f=scriptFixture({existing});assert.deepEqual(f.result,{ok:false,code:'RUNTIME_LAYOUT_OWNER_MISMATCH'});assert.deepEqual(f.effects,[]);
  }
});

test('a private legacy execution directory keeps its historical group while the process uses its verified primary group',()=>{
  const owner={uid:1000,gid:0,mode:0o700},f=scriptFixture({existing:owner});
  assert.equal(f.result.ok,true);assert.equal(f.result.gid,1000);assert.deepEqual(f.owner,owner);assert.equal(f.owner.gid,0);
  assert.deepEqual(f.effects,['write','rename','unlink']);
});

test('the real execution username, UID, GID and HOME must all match the account database',()=>{
  for(const value of [{home:'/root'},{actualUser:'root'},{actualUid:0},{actualGid:0}]){
    const f=scriptFixture(value);assert.equal(f.result.code,'RUNTIME_LAYOUT_EXECUTION_MISMATCH');assert.deepEqual(f.effects,[]);
  }
});

function connection(){
  let config={...configuration};const calls:Array<{command:string;signal:AbortSignal;channel:any;reply:(value:any)=>void}>=[];
  const nodes={config:()=>({...config}),exec:async(_id:string,command:string,options:any)=>{
    const channel=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},signal(){}});
    calls.push({command,signal:options.signal,channel,reply:value=>{channel.emit('data',Buffer.from(JSON.stringify(value)));channel.emit('close',0);}});return channel;
  }} as unknown as Nodes;
  return{nodes,calls,setConfig:(next:Partial<NodeConfig>)=>{config={...config,...next};},options:(signal=new AbortController().signal)=>({nodes,nodeId:'cloud',signal}),
    proof:{ok:true,directory,user:'dev',uid:1000,gid:1000,home:'/home/dev'}};
}

test('layout preparation is singleflight with independent cancellation and a successful configuration cache',async()=>{
  const f=connection(),cancel=new AbortController(),one=ensureRemoteRuntimeLayout(f.options(cancel.signal)),two=ensureRemoteRuntimeLayout(f.options());
  const rejected=assert.rejects(one,{code:'CANCELLED'});await tick();assert.equal(f.calls.length,1);cancel.abort();await rejected;assert.equal(f.calls[0].signal.aborted,false);
  f.calls[0].reply(f.proof);const value=await two;assert.equal(value.directory,directory);assert.equal(value.reused,false);
  const cached=await ensureRemoteRuntimeLayout(f.options());assert.equal(cached.reused,true);assert.equal(f.calls.length,1);
  invalidateRemoteRuntimeLayout(f.nodes,'cloud');const refresh=ensureRemoteRuntimeLayout(f.options());await tick();assert.equal(f.calls.length,2);f.calls[1].reply(f.proof);await refresh;
  const forced=ensureRemoteRuntimeLayout({...f.options(),force:true});await tick();assert.equal(f.calls.length,3);f.calls[2].reply(f.proof);await forced;
});

test('failed preparation is never cached and stale configuration results cannot become ready',async()=>{
  const f=connection(),one=ensureRemoteRuntimeLayout(f.options()),first=assert.rejects(one,{code:'RUNTIME_LAYOUT_OWNER_MISMATCH'});await tick();f.calls[0].reply({ok:false,code:'RUNTIME_LAYOUT_OWNER_MISMATCH'});await first;
  const two=ensureRemoteRuntimeLayout(f.options()),second=assert.rejects(two,{code:'NODE_CONFIG_CHANGED'});await tick();assert.equal(f.calls.length,2);f.setConfig({remote_node:'/new/node'});f.calls[1].reply(f.proof);await second;
  const three=ensureRemoteRuntimeLayout(f.options());await tick();assert.equal(f.calls.length,3);f.calls[2].reply(f.proof);await three;
});

test('all preparation borrowers cancelling cannot cache a late success or poison a new request',async()=>{
  const f=connection(),abort=new AbortController(),opening=ensureRemoteRuntimeLayout(f.options(abort.signal)),checked=assert.rejects(opening,{code:'CANCELLED'});
  await tick();abort.abort();await checked;assert.equal(f.calls[0].signal.aborted,true);
  const next=ensureRemoteRuntimeLayout(f.options());await tick();assert.equal(f.calls.length,2);f.calls[0].reply(f.proof);
  f.calls[1].reply(f.proof);await next;assert.equal((await ensureRemoteRuntimeLayout(f.options())).reused,true);assert.equal(f.calls.length,2);
});

test('onboarding overrides may select a runtime location but cannot replace SSH or execution identity',async()=>{
  const f=connection();f.setConfig({remote_root:'/tmp/onboarding'});
  await assert.rejects(ensureRemoteRuntimeLayout({...f.options(),configuration:{...configuration,execution_user:'root'}}),{code:'NODE_CONFIG_CHANGED'});assert.equal(f.calls.length,0);
  const work=ensureRemoteRuntimeLayout({...f.options(),configuration});await tick();assert.match(f.calls[0].command,/runtime-dev/);f.calls[0].reply(f.proof);await work;
});

test('Windows keeps its original layout without any Linux preparation command',async()=>{
  const f=connection();f.setConfig({remote_platform:'windows',username:'Alice',execution_user:undefined,remote_root:'C:/Crossnode'});
  const result=await ensureRemoteRuntimeLayout(f.options());assert.equal(result.directory,'C:/Crossnode');assert.equal(result.user,'Alice');assert.equal(f.calls.length,0);
});


test('a writable portable Node executable is invoked only after the fixed administrator step and privilege drop',async()=>{
  const f=connection(),portable='/home/dev/portable/node';f.setConfig({remote_node:portable});
  const task=ensureRemoteRuntimeLayout(f.options());await tick();
  const config={...configuration,remote_node:portable},admin=fixedAdminDirectoryCommand(config,'runtime-dev');
  assert.equal(admin.includes(portable),false);
  assert.equal(f.calls[0].command,admin+' && '+asUser('root','dev','exec '+shellQuote(portable)+' --input-type=commonjs --eval '+shellQuote(remoteRuntimeLayoutScript(config))));
  f.calls[0].reply(f.proof);await task;
});

test('noncanonical saved Linux roots keep the legacy directory without normalization or preparation',async()=>{
  for(const remote_root of ['/srv//crossnode','/srv/./crossnode','/srv/crossnode/']){
    const f=connection();f.setConfig({remote_root});const result=await ensureRemoteRuntimeLayout(f.options());
    assert.deepEqual(result,{directory:remote_root,user:'dev',uid:null,gid:null,home:null,reused:true});assert.equal(f.calls.length,0);
  }
});
