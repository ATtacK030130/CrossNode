import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {createHash} from 'node:crypto';
import {controlBundleFiles,verifyControlBundle} from '../packages/agent-host/src/remote-control-bundles.ts';
import {startRemoteControlService} from '../packages/agent-host/src/remote-control-service.ts';
import {ControlFrameDecoder,encodeControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {RUNTIME_BUNDLE_FILES} from '../packages/coordinator/src/runtime-bundle-files.ts';

const sha=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
test('readonly control bundle filenames match the production immutable bundle manifest',()=>{
  assert.deepEqual([...controlBundleFiles].sort(),[...RUNTIME_BUNDLE_FILES].sort());
});
async function fixture(t:TestContext){
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-bundle-rpc-')));await fs.chmod(root,0o700);
  const files=Object.fromEntries(controlBundleFiles.map(name=>[name,Buffer.from('synthetic executable '+name)]));
  const hashes=Object.fromEntries(controlBundleFiles.map(name=>[name,sha(files[name])]));
  const sizes=Object.fromEntries(controlBundleFiles.map(name=>[name,files[name].length]));
  const directory=path.join(root,'runtime-bundles','a'.repeat(64));
  const write=async(target=directory)=>{
    await fs.mkdir(target,{recursive:true,mode:0o700});
    for(const name of controlBundleFiles)await fs.writeFile(path.join(target,name),files[name],{mode:0o600});
  };
  t.after(async()=>{assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-bundle-rpc-'));await fs.rm(root,{recursive:true,force:true});});
  return{root,directory,files,hashes,sizes,write,request:(roots=[directory])=>({roots,hashes,sizes})};
}

test('bundle RPC verifies fixed components in ordered roots and freshly hashes same-size changes',async t=>{
  const f=await fixture(t);await f.write();
  assert.deepEqual(await verifyControlBundle(f.root,f.request([f.root,f.directory])),{directory:f.directory});
  const file=path.join(f.directory,controlBundleFiles[0]),changed=Buffer.from(f.files[controlBundleFiles[0]]);changed[0]^=1;
  await fs.writeFile(file,changed);
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null},'a previous match cannot bypass full content hashing');
  await fs.writeFile(file,f.files[controlBundleFiles[0]]);
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:f.directory});
  await f.write(f.root);
  assert.deepEqual(await verifyControlBundle(f.root,f.request([f.root,f.directory])),{directory:f.root});
});

test('bundle RPC accepts the existing repair directory format and rejects lookalike paths',async t=>{
  const f=await fixture(t),repair=f.directory+'-repair-12345678-abcd-4000-a000-123456789abc';await f.write(repair);
  assert.deepEqual(await verifyControlBundle(f.root,f.request([repair])),{directory:repair});
  for(const invalid of [f.directory+'-repair-123',repair+'-extra',repair.toUpperCase(),f.directory+'-repair-../anything',
    path.join(f.root,'runtime-bundles','.files'),path.join(f.root,'runtime-bundles','b'.repeat(63)),path.join(f.root,'runtime','token')]){
    await assert.rejects(verifyControlBundle(f.root,f.request([invalid])),{code:'INVALID_REQUEST'});
  }
});

test('bundle RPC rejects missing, extra, malformed and oversized manifest entries before any file access',async t=>{
  const f=await fixture(t),first=controlBundleFiles[0],good=f.request();
  const missing={...f.hashes};delete missing[first];
  const cases:unknown[]=[null,[],{}, {...good,roots:[]},{...good,roots:[f.directory,f.directory]},
    {...good,roots:[f.root,f.directory,f.directory,f.directory]}, {...good,roots:[12]},
    {...good,hashes:missing},{...good,hashes:{...f.hashes,'session.token':sha('private')}},
    {...good,sizes:{...f.sizes,'session.token':0}},{...good,sizes:[]},
    {...good,hashes:{...f.hashes,[first]:'f'.repeat(63)}},{...good,hashes:{...f.hashes,[first]:'F'.repeat(64)}},
    {...good,sizes:{...f.sizes,[first]:-1}},{...good,sizes:{...f.sizes,[first]:1.5}},
    {...good,sizes:{...f.sizes,[first]:32*1024*1024+1}},{...good,sizes:{...f.sizes,[first]:'4'}},
    {...good,arbitrary_file:'session.token'}];
  const stat=t.mock.method(fs,'lstat',async()=>{throw Error('invalid manifests must not read files');});
  for(const value of cases)await assert.rejects(verifyControlBundle(f.root,value),{code:'INVALID_REQUEST'});
  assert.equal(stat.mock.callCount(),0);
});

test('bundle RPC never reads a foreign root or a noncanonical path',async t=>{
  const f=await fixture(t),other=await fixture(t);await other.write();
  for(const candidate of [other.root,other.directory,path.join(f.root,'..',path.basename(other.root)),f.directory+path.sep+'..'+path.sep+path.basename(f.directory),f.directory+path.sep]){
    await assert.rejects(verifyControlBundle(f.root,f.request([candidate])),{code:'INVALID_REQUEST'});
  }
});

test('missing, truncated and nonregular components report a repairable miss',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});await f.write();
  const file=path.join(f.directory,controlBundleFiles[0]);await fs.truncate(file,2);
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});
  await fs.unlink(file);await fs.mkdir(file,{mode:0o700});
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});
});

test('a bundle-parent symlink or junction cannot redirect reads outside the permitted root',async t=>{
  const f=await fixture(t),other=await fixture(t);await other.write();
  await fs.symlink(path.join(other.root,'runtime-bundles'),path.join(f.root,'runtime-bundles'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});
});

test('a file symlink cannot stand in for a fixed bundle component',async t=>{
  const f=await fixture(t);await f.write();
  const file=path.join(f.directory,controlBundleFiles[0]),target=path.join(f.root,'private-fixture');
  await fs.writeFile(target,f.files[controlBundleFiles[0]],{mode:0o600});await fs.unlink(file);
  try{await fs.symlink(target,file,'file');}catch(error){if(process.platform==='win32'&&(error as NodeJS.ErrnoException).code==='EPERM'){t.skip('File symlinks require Windows Developer Mode; junction rejection is covered separately.');return;}throw error;}
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});
});

test('Unix writable ancestors, writable files and foreign ownership are rejected',async t=>{
  if(process.platform==='win32'){t.skip('Unix permission semantics do not apply to Windows controller fixtures.');return;}
  const f=await fixture(t);await f.write();
  for(const target of [f.root,path.dirname(f.directory),f.directory,path.join(f.directory,controlBundleFiles[0])]){
    const original=(await fs.lstat(target)).mode&0o777;await fs.chmod(target,original|0o022);
    assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});await fs.chmod(target,original);
  }
  const getuid=process.getuid!;
  t.mock.method(process as NodeJS.Process&{getuid:()=>number},'getuid',()=>getuid()+1);
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});
});

test('growing files are read only to the manifest bound and rejected after hashing',async t=>{
  const f=await fixture(t),name=controlBundleFiles[0];f.files[name]=Buffer.alloc(512*1024,7);f.hashes[name]=sha(f.files[name]);f.sizes[name]=f.files[name].length;await f.write();
  const target=path.join(f.directory,name),open=fs.open;let requested=0,grew=false;
  t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    const handle=await open(...args);if(args[0]!==target)return handle;
    const read=handle.read.bind(handle);
    t.mock.method(handle,'read',async(buffer:Buffer,offset:number,length:number,position:number)=>{
      if(!grew){grew=true;await fs.appendFile(target,Buffer.alloc(1024*1024));}
      requested+=length;return read(buffer,offset,length,position);
    });return handle;
  });
  assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});assert.equal(grew,true);
  assert.ok(requested<=f.sizes[name],'growth cannot turn a fixed-size verification into an unbounded read');
});

test('authenticated controller advertises and serves only the fixed readonly bundle RPC',async t=>{
  const f=await fixture(t);await f.write();
  const service=await startRemoteControlService({root:f.root,version:sha(f.root),binding:'sha256:'+sha(f.root)});
  const socket=net.connect(service.paths.socket),decoder=new ControlFrameDecoder();let seq=0;
  const pending=new Map<string,{resolve:(value:any)=>void;reject:(error:Error)=>void}>();
  const closed=new Promise<void>(resolve=>socket.once('close',resolve));socket.on('error',()=>{});
  socket.on('data',bytes=>{for(const frame of decoder.push(bytes)){const task=pending.get(frame.meta.id);if(task){pending.delete(frame.meta.id);frame.meta.ok?task.resolve(frame.meta.result):task.reject(Object.assign(Error('Rejected'),frame.meta.error));}}});
  await new Promise<void>((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});
  t.after(async()=>{socket.destroy();await closed;await service.close();assert.equal(path.dirname(await fs.realpath(service.paths.directory)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(service.paths.directory).startsWith('.crossnode-control-'));await fs.rm(service.paths.directory,{recursive:true,force:true});});
  const request=(method:string,params:any={},payload?:Buffer)=>new Promise<any>((resolve,reject)=>{const id='bundle-'+(++seq);pending.set(id,{resolve,reject});socket.write(encodeControlFrame({type:'request',id,method,params},payload));});
  assert.ok((await request('hello')).capabilities.includes('verify_bundle'));
  assert.deepEqual(await request('verify_bundle',f.request()),{directory:f.directory});
  await assert.rejects(request('verify_bundle',{...f.request(),filename:'session.token'}),{code:'INVALID_REQUEST'});
  await assert.rejects(request('verify_bundle',f.request(),Buffer.from('not accepted')),{code:'INVALID_REQUEST'});
  await fs.writeFile(path.join(f.directory,controlBundleFiles[0]),Buffer.alloc(f.sizes[controlBundleFiles[0]],0));
  assert.deepEqual(await request('verify_bundle',f.request()),{directory:null});
  assert.equal(await fs.stat(path.join(f.directory,'runtime-bootstrap.json')).then(()=>true,()=>false),false);
});

test('old four-file controller manifests stay valid without optional metadata helper',async t=>{
 const f=await fixture(t);await f.write();
 const name='crossnode-claude-metadata.mjs';await fs.unlink(path.join(f.directory,name));
 const hashes={...f.hashes},sizes={...f.sizes};delete hashes[name];delete sizes[name];
 assert.equal(Object.keys(hashes).length,4);
 assert.deepEqual(await verifyControlBundle(f.root,{roots:[f.directory],hashes,sizes}),{directory:f.directory});
 assert.deepEqual(await verifyControlBundle(f.root,f.request()),{directory:null});
});
