import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {remoteControlPaths,startRemoteControlService,controlEnvironmentHash} from '../packages/agent-host/src/remote-control-service.ts';
import {readRemoteControlOwner} from '../packages/agent-host/src/remote-control-runner.ts';

async function fixture(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-control-startup-'));
  await fs.chmod(root,0o700);
  const version=createHash('sha256').update(root).digest('hex'),binding='sha256:'+version;
  const paths=remoteControlPaths(root,version,binding);
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-control-startup-'));
    await fs.rm(root,{recursive:true});
    assert.equal(path.dirname(paths.directory),os.tmpdir());
    assert.ok(path.basename(paths.directory).startsWith('.crossnode-control-'));
    await fs.rm(paths.directory,{recursive:true,force:true});
  });
  return{root,version,binding,paths};
}

test('control service publishes complete exclusive owner identity before binding its socket',async t=>{
  const f=await fixture(t),listen=net.Server.prototype.listen;let observed=false;
  const spy=t.mock.method(net.Server.prototype,'listen',function(this:net.Server,...args:any[]){
    const saved=JSON.parse(fsSync.readFileSync(f.paths.owner,'utf8'));
    assert.equal(saved.root,f.root);assert.equal(saved.version,f.version);assert.equal(saved.binding,f.binding);
    assert.equal(saved.pid,process.pid);assert.match(saved.epoch,/^[a-f0-9]{32}$/);
    assert.equal(fsSync.lstatSync(f.paths.owner).nlink,1);
    observed=true;return Reflect.apply(listen,this,args);
  });
  let service:Awaited<ReturnType<typeof startRemoteControlService>>|undefined;
  try{service=await startRemoteControlService(f);assert.equal(observed,true);}
  finally{spy.mock.restore();await service?.close();}
});

test('owner publication failure rejects startup without leaving a live listener or partial ownership',async t=>{
  const f=await fixture(t),listen=net.Server.prototype.listen;const opened:net.Server[]=[];
  const listener=t.mock.method(net.Server.prototype,'listen',function(this:net.Server,...args:any[]){opened.push(this);return Reflect.apply(listen,this,args);});
  const write=t.mock.method(fsSync,'writeFileSync',()=>{throw Object.assign(Error('synthetic disk failure'),{code:'EIO'});});
  syncBuiltinESMExports();
  try{
    await assert.rejects(startRemoteControlService(f),{code:'EIO'});
    assert.equal(opened.some(server=>server.listening),false,'rejected startup must not retain a listener');
    assert.equal(opened.length,0,'owner must be durable before listen');
    await assert.rejects(fs.stat(f.paths.owner),{code:'ENOENT'});
    assert.deepEqual(await fs.readdir(f.paths.directory),[]);
  }finally{
    write.mock.restore();syncBuiltinESMExports();listener.mock.restore();
    for(const server of opened)if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

test('failed bind removes only its own owner; a second service cannot overwrite an existing live identity',async t=>{
  const f=await fixture(t),listen=t.mock.method(net.Server.prototype,'listen',function(this:net.Server){
    queueMicrotask(()=>this.emit('error',Object.assign(Error('synthetic bind failure'),{code:'EADDRINUSE'})));
    return this;
  });
  try{await assert.rejects(startRemoteControlService(f),{code:'EADDRINUSE'});await assert.rejects(fs.stat(f.paths.owner),{code:'ENOENT'});}
  finally{listen.mock.restore();}
  const service=await startRemoteControlService(f);
  try{
    const before=await fs.readFile(f.paths.owner,'utf8');
    await assert.rejects(startRemoteControlService(f),{code:'EEXIST'});
    assert.equal(await fs.readFile(f.paths.owner,'utf8'),before);
    assert.equal(service.server.listening,true);
  }finally{await service.close();}
});

test('a killed publisher leftover hard link is recovered only for its exact complete dead-owner record',async t=>{
  const f=await fixture(t);await fs.mkdir(f.paths.directory,{mode:0o700});
  const uid=0,pid=424242,epoch='1'.repeat(32),temporary=f.paths.owner+'.'+epoch+'.tmp';
  const owner={root:f.root,version:f.version,binding:f.binding,pid,uid,epoch,start_ticks:'777',boot_id:'synthetic-boot',
    node_executable:process.execPath,node_version:process.versions.node,environment_sha256:controlEnvironmentHash()};
  await fs.writeFile(temporary,JSON.stringify(owner),{mode:0o600});await fs.link(temporary,f.paths.owner);
  const getuid=Object.getOwnPropertyDescriptor(process,'getuid');Object.defineProperty(process,'getuid',{value:()=>uid,configurable:true});
  const lstat=fsSync.lstatSync,stat=fsSync.statSync;
  const ls=t.mock.method(fsSync,'lstatSync',((filename:any,...args:any[])=>{
    const found=Reflect.apply(lstat,fsSync,[filename,...args]);
    if(String(filename)===f.paths.owner||String(filename)===temporary)return Object.assign(Object.create(found),{mode:0o100600,uid});
    return found;
  }) as typeof fsSync.lstatSync);
  const st=t.mock.method(fsSync,'statSync',((filename:any,...args:any[])=>{
    if(String(filename)==='/proc/'+pid)throw Object.assign(Error('synthetic exited publisher'),{code:'ENOENT'});
    return Reflect.apply(stat,fsSync,[filename,...args]);
  }) as typeof fsSync.statSync);
  syncBuiltinESMExports();
  try{
    assert.deepEqual(readRemoteControlOwner(f.paths.owner,f.root,f.version,f.binding),owner);
    await assert.rejects(fs.stat(temporary),{code:'ENOENT'});assert.equal((await fs.stat(f.paths.owner)).nlink,1);
  }finally{ls.mock.restore();st.mock.restore();syncBuiltinESMExports();if(getuid)Object.defineProperty(process,'getuid',getuid);else delete(process as any).getuid;}
});

test('owner recovery cannot unlink a live publisher link or an unrelated hard link',async t=>{
  const f=await fixture(t);await fs.mkdir(f.paths.directory,{mode:0o700});
  const uid=0,pid=424242,epoch='2'.repeat(32),temporary=f.paths.owner+'.'+epoch+'.tmp',foreign=path.join(f.paths.directory,'foreign-link');
  const owner={root:f.root,version:f.version,binding:f.binding,pid,uid,epoch,start_ticks:'777',boot_id:'synthetic-boot',
    node_executable:process.execPath,node_version:process.versions.node,environment_sha256:controlEnvironmentHash()};
  await fs.writeFile(temporary,JSON.stringify(owner),{mode:0o600});await fs.link(temporary,f.paths.owner);
  const getuid=Object.getOwnPropertyDescriptor(process,'getuid');Object.defineProperty(process,'getuid',{value:()=>uid,configurable:true});
  const lstat=fsSync.lstatSync,stat=fsSync.statSync,read=fsSync.readFileSync;let alive=true;
  const ls=t.mock.method(fsSync,'lstatSync',((filename:any,...args:any[])=>{
    const found=Reflect.apply(lstat,fsSync,[filename,...args]);
    if(String(filename)===f.paths.owner||String(filename)===temporary)return Object.assign(Object.create(found),{mode:0o100600,uid});
    return found;
  }) as typeof fsSync.lstatSync);
  const st=t.mock.method(fsSync,'statSync',((filename:any,...args:any[])=>{
    if(String(filename)==='/proc/'+pid){if(alive)return{uid};throw Object.assign(Error('synthetic exited publisher'),{code:'ENOENT'});}
    return Reflect.apply(stat,fsSync,[filename,...args]);
  }) as typeof fsSync.statSync);
  const rd=t.mock.method(fsSync,'readFileSync',((filename:any,...args:any[])=>{
    if(String(filename)==='/proc/'+pid+'/stat')return pid+' (fixture) '+[...Array(19).fill('0'),'777'].join(' ');
    if(String(filename)==='/proc/sys/kernel/random/boot_id')return'synthetic-boot';
    return Reflect.apply(read,fsSync,[filename,...args]);
  }) as typeof fsSync.readFileSync);
  syncBuiltinESMExports();
  try{
    assert.throws(()=>readRemoteControlOwner(f.paths.owner,f.root,f.version,f.binding),{code:'RUNTIME_OWNER_UNVERIFIED'});
    assert.equal((await fs.stat(temporary)).nlink,2);
    alive=false;await fs.rename(temporary,foreign);
    assert.throws(()=>readRemoteControlOwner(f.paths.owner,f.root,f.version,f.binding),{code:'RUNTIME_OWNER_UNVERIFIED'});
    assert.equal((await fs.stat(foreign)).nlink,2);assert.equal((await fs.stat(f.paths.owner)).nlink,2);
  }finally{ls.mock.restore();st.mock.restore();rd.mock.restore();syncBuiltinESMExports();if(getuid)Object.defineProperty(process,'getuid',getuid);else delete(process as any).getuid;}
});
