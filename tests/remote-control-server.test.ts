import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {randomBytes,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {ControlFrameDecoder,encodeControlFrame,controlMetadataLimit,controlPayloadLimit,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {startRemoteControlService,remoteControlPaths,controlEnvironmentHash} from '../packages/agent-host/src/remote-control-service.ts';
import {RemoteControlRuntime} from '../packages/agent-host/src/remote-control-runtime.ts';
import {DurableRuntimeJournal,durableLeaseDigest} from '../packages/agent-host/src/durable-runtime.ts';
import {runtimeInterruptFilename} from '../packages/agent-host/src/runtime-interrupt.ts';
import {controlFilename} from '../packages/agent-host/src/runtime-control.ts';
import { RUNTIME_BUNDLE_FILES } from '../packages/coordinator/src/runtime-bundle-files.ts';

test('fused CNS start verifies all component bytes before invoking worker startup',async t=>{
 const f=await fixture(t),p=await peer(f.service.paths.socket,t);
 const files=Object.fromEntries(RUNTIME_BUNDLE_FILES.map(name=>[name,Buffer.from('fixture '+name)]));
 for(const [name,bytes] of Object.entries(files))await fs.writeFile(path.join(f.root,name),bytes,{mode:0o600});
 const bundle={roots:[f.root],hashes:Object.fromEntries(Object.entries(files).map(([n,b])=>[n,sha(b)])),sizes:Object.fromEntries(Object.entries(files).map(([n,b])=>[n,b.length]))};
 const before=await fs.readFile(path.join(f.directory,'runtime-bootstrap.json'));
 await fs.writeFile(path.join(f.root,'crossnode-mcp.mjs'),Buffer.from('X'.repeat(files['crossnode-mcp.mjs'].length)));
 await assert.rejects(p.request('start_checked',{record:f.record,bootstrap:JSON.stringify(f.bootstrap),bundle}),{code:'RUNTIME_BUNDLE_CHANGED'});
 assert.deepEqual(await fs.readFile(path.join(f.directory,'runtime-bootstrap.json')),before);
 const hello=await p.request('hello');assert.ok(hello.capabilities.includes('start_bundle_verified'));
});

const sha=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
test('controller interrupt publication accepts only its exact lease and current command',async t=>{
 const f=await fixture(t),p=await peer(f.service.paths.socket,t),staged=await stage(p,f,'active-turn');
 await p.request('commit',{stage_id:staged.stage_id});
 const name=runtimeInterruptFilename(f.lease),request={version:1,action:'interrupt',lease:f.lease,session_id:'active-turn',id:'stop',expires_at:Date.now()+10000};
 assert.throws(()=>f.runtime.write(f.record,name,Buffer.from(JSON.stringify({...request,lease:'f'.repeat(48)}))),{code:'SCOPE_DENIED'});
 assert.throws(()=>f.runtime.write(f.record,name,Buffer.from(JSON.stringify({...request,session_id:'another-turn'}))),{code:'SCOPE_DENIED'});
 assert.deepEqual(f.runtime.write(f.record,name,Buffer.from(JSON.stringify(request))),{published:true});
 assert.equal(JSON.parse(await fs.readFile(path.join(f.directory,name),'utf8')).session_id,'active-turn');
 // The controller forwards the remaining lifetime unchanged; only the worker converts it.
 assert.deepEqual(f.runtime.write(f.record,name,Buffer.from(JSON.stringify({...request,ttl_ms:12000}))),{published:true});
 assert.equal(JSON.parse(await fs.readFile(path.join(f.directory,name),'utf8')).ttl_ms,12000);
 assert.deepEqual(f.runtime.remove(f.record,name),{removed:true});
 const steer={lease:f.lease,session_id:'active-turn',id:'steer',text:'hello',expires_at:Date.now()+10000,ttl_ms:9000,sequence:1};
 const steerName=controlFilename(f.lease,'steer');
 assert.deepEqual(f.runtime.write(f.record,steerName,Buffer.from(JSON.stringify(steer))),{published:true});
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.directory,steerName),'utf8')),steer);
});
async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-control-test-'));await fs.chmod(root,0o700);
 const directory=path.join(root,'runtime'),lease=randomBytes(24).toString('hex');await fs.mkdir(directory,{mode:0o700});
 const record={runtime_directory:directory,lease_sha256:durableLeaseDigest(lease),runner:path.join(root,'crossnode-persistent-session.mjs')};
 const bootstrap={protocol_version:3,durable:true,parent_stdin:false,runtime_directory:directory,control_lease:lease,command_file:path.join(directory,'runtime-command-'+lease+'.json')};
 await fs.writeFile(path.join(directory,'runtime-bootstrap.json'),JSON.stringify(bootstrap),{mode:0o600});
 const journal=new DurableRuntimeJournal(directory,lease),service=await startRemoteControlService({root,version:sha(root),binding:'sha256:'+sha(root)});
 t.after(async()=>{journal.close();await service.close();assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-control-test-'));await fs.rm(root,{recursive:true});await fs.rm(service.paths.directory,{recursive:true,force:true});});
 return{root,directory,lease,record,bootstrap,journal,service,runtime:new RemoteControlRuntime(root)};
}
async function peer(socketPath:string,t:TestContext){
 const socket=net.connect(socketPath),decoder=new ControlFrameDecoder(),pending=new Map<string,{yes:(r:any)=>void;no:(e:any)=>void}>(),events:ControlFrame[]=[];let seq=0;
 await new Promise<void>((yes,no)=>{socket.once('connect',yes);socket.once('error',no);});
 socket.on('data',chunk=>{for(const frame of decoder.push(chunk)){if(frame.meta.type==='event'){events.push(frame);continue;}const item=pending.get(frame.meta.id);if(item){pending.delete(frame.meta.id);frame.meta.ok?item.yes(frame.meta.result):item.no(Object.assign(Error(frame.meta.error.message),{code:frame.meta.error.code}));}}});
 const closed=new Promise<void>(resolve=>socket.once('close',()=>{for(const p of pending.values())p.no(Error('Test connection closed'));pending.clear();resolve();}));socket.on('error',()=>{});
 t.after(async()=>{socket.destroy();await closed;});
 const begin=(method:string,params:any={},payload?:Buffer)=>{const id='test-'+(++seq),done=new Promise<any>((yes,no)=>pending.set(id,{yes,no}));void done.catch(()=>{});socket.write(encodeControlFrame({type:'request',id,method,params},payload));return{id,done};};
 return{socket,events,begin,request:(method:string,params:any={},payload?:Buffer)=>begin(method,params,payload).done,
  send:(meta:any,payload?:Buffer)=>socket.write(encodeControlFrame(meta,payload)),
  close:async()=>{socket.destroy();await closed;}};
}
async function stage(p:Awaited<ReturnType<typeof peer>>,f:Awaited<ReturnType<typeof fixture>>,id:string,text='hello'){
 const cmd=JSON.stringify({id,input:{provider:'claude',dsh_lease_id:f.lease,prompt:text}}),files=[{name:id+'.token',bytes:Buffer.from('synthetic')},{name:id+'.bridge.json',bytes:Buffer.from('{}')},{name:id+'.mcp.json',bytes:Buffer.from('{}')},{name:path.basename(f.bootstrap.command_file),bytes:Buffer.from(cmd)}];
 const request=p.begin('stage',{record:f.record,files:files.map(x=>({name:x.name,size:x.bytes.length}))});
 for(let index=0;index<files.length;index++)for(let offset=0;offset<files[index].bytes.length;offset+=65536)p.send({type:'chunk',id:request.id,index,offset},files[index].bytes.subarray(offset,offset+65536));
 p.send({type:'finish',id:request.id});return{...(await request.done),command:JSON.parse(cmd),request_id:request.id};
}
async function until(check:()=>boolean){for(let i=0;i<100;i++){if(check())return;await delay(20);}throw Error('Condition did not arrive');}

test('control binary framing preserves split unicode and raw bytes while rejecting oversized lengths',()=>{
 const encoded=encodeControlFrame({type:'request',id:'一',method:'hello',params:{}},Buffer.from([0,255,10,0,200])),decoder=new ControlFrameDecoder();let frames:ControlFrame[]=[];
 for(const byte of encoded)frames.push(...decoder.push(Buffer.from([byte])));assert.equal(frames.length,1);assert.equal(frames[0].meta.id,'一');assert.deepEqual(frames[0].payload,Buffer.from([0,255,10,0,200]));assert.equal(decoder.incomplete,false);
 for(const [m,d] of [[0,0],[controlMetadataLimit+1,0],[1,controlPayloadLimit+1]]){const header=Buffer.alloc(8);header.writeUInt32BE(m);header.writeUInt32BE(d,4);assert.throws(()=>new ControlFrameDecoder().push(header),{code:'CONTROL_PROTOCOL_INVALID'});}
});

test('service identity binds node configuration and the actual Node engine without retiring prior instances',async t=>{
 const f=await fixture(t),binding='sha256:'+sha(f.root),current=remoteControlPaths(f.root,sha(f.root),binding);
 assert.throws(()=>remoteControlPaths(f.root,sha(f.root),''),{code:'INVALID_REQUEST'});
 const nextBinding='sha256:'+sha(f.root+'changed-node-config'),next=await startRemoteControlService({root:f.root,version:sha(f.root),binding:nextBinding});
 t.after(async()=>{await next.close();await fs.rm(next.paths.directory,{recursive:true,force:true});});
 assert.notEqual(next.paths.socket,current.socket);const a=await peer(f.service.paths.socket,t),b=await peer(next.paths.socket,t);
 assert.equal((await a.request('hello')).binding,binding);assert.equal((await b.request('hello')).binding,nextBinding);
 const descriptor=Object.getOwnPropertyDescriptor(process,'execPath')!;
 try{Object.defineProperty(process,'execPath',{...descriptor,value:process.execPath+'.other-node'});assert.notEqual(remoteControlPaths(f.root,sha(f.root),binding).socket,current.socket);}
 finally{Object.defineProperty(process,'execPath',descriptor);}
 const version=Object.getOwnPropertyDescriptor(process.versions,'node')!;
 try{Object.defineProperty(process.versions,'node',{...version,value:process.versions.node+'-upgraded'});assert.notEqual(remoteControlPaths(f.root,sha(f.root),binding).socket,current.socket);}
 finally{Object.defineProperty(process.versions,'node',version);}
 assert.equal((await a.request('hello')).epoch,f.service.owner.epoch);assert.equal((await b.request('hello')).epoch,next.owner.epoch);
});

test('service environment identity is stable across SSH noise but changes for real configuration or credential endpoints',()=>{
 const a={PATH:'/usr/bin',HOME:'/home/dev',SYNTHETIC_SECRET:'private-fixture',SSH_CLIENT:'first',SSH_CONNECTION:'first',XDG_SESSION_ID:'session-first',SHLVL:'1',_:'/usr/bin/node'};
 const b={_: 'different',SHLVL:'2',SSH_CONNECTION:'second',SSH_TTY:'/dev/pts/99',XDG_SESSION_ID:'session-second',SSH_CLIENT:'second',SYNTHETIC_SECRET:'private-fixture',HOME:'/home/dev',PATH:'/usr/bin'};
 assert.equal(controlEnvironmentHash(a),controlEnvironmentHash(b));
 assert.notEqual(controlEnvironmentHash(a),controlEnvironmentHash({...a,PATH:'/other/bin'}));
 assert.notEqual(controlEnvironmentHash(a),controlEnvironmentHash({...a,SYNTHETIC_SECRET:'changed'}));
 assert.notEqual(controlEnvironmentHash({...a,SSH_AUTH_SOCK:'/first/agent'}),controlEnvironmentHash({...a,SSH_AUTH_SOCK:'/second/agent'}));
 assert.match(controlEnvironmentHash(a),/^[a-f0-9]{64}$/);assert.doesNotMatch(controlEnvironmentHash(a),/private-fixture/);
});

test('single-frame turn validates the manifest, owner, stop and claims before replacing the inbox', async t=>{
 const f=await fixture(t), a=await peer(f.service.paths.socket,t), b=await peer(f.service.paths.socket,t);
 assert.ok((await a.request('hello')).capabilities.includes('publish_turn'));
 const command=(id:string)=>({id,input:{dsh_lease_id:f.lease,prompt:'中文🙂'}});
 const send=(id:string,delta=0,lease=f.lease,extra=0)=>{
   const parts=['synthetic','{}','{}',JSON.stringify({...command(id),input:{...command(id).input,dsh_lease_id:lease}})+' '.repeat(extra)];
   const names=[id+'.token',id+'.bridge.json',id+'.mcp.json',path.basename(f.bootstrap.command_file)];
   const files=parts.map((p,i)=>({name:names[i],size:Buffer.byteLength(p)+(i===3?delta:0)}));
   return a.request('publish_turn',{record:f.record,files},Buffer.from(parts.join('')));
 };
 await assert.rejects(send('bad',1),{code:'INVALID_REQUEST'});
 await assert.rejects(send('big',0,f.lease,262144),{code:'INVALID_REQUEST'});
 await assert.rejects(send('wrong',0,'0'.repeat(48)),{code:'INVALID_REQUEST'});
 await assert.rejects(fs.stat(f.bootstrap.command_file),{code:'ENOENT'});
 const staged=await stage(b,f,'other');
 await assert.rejects(send('first'),{code:'BUSY'});
 await b.request('discard',{stage_id:staged.stage_id});
 assert.deepEqual(await send('first'),{committed:true});
 assert.deepEqual(JSON.parse(await fs.readFile(f.bootstrap.command_file,'utf8')),command('first'));
 await assert.rejects(send('second'),{code:'BUSY'});
 assert.equal(f.journal.claim('first',command('first')),true);
 await assert.rejects(send('first'),{code:'IDEMPOTENCY_CONFLICT'});
 await send('second');
 f.journal.claim('second',command('second'));
 await b.request('request_stop',{record:f.record});
 await assert.rejects(send('third'),{code:'CANCELLED'});
 assert.deepEqual(JSON.parse(await fs.readFile(f.bootstrap.command_file,'utf8')),command('second'));
 assert.equal((await fs.readdir(f.directory)).some(name=>name.endsWith('.tmp')),false);
});

for (const stop of [false,true]) test('admitted publication during flush honors explicit stop but survives reply loss, stop='+stop,{timeout:12000},async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t),b=await peer(f.service.paths.socket,t);
 let entered!:()=>void, release!:()=>void;
 const began=new Promise<void>(resolve=>{entered=resolve;});
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const finish=RemoteControlRuntime.prototype.finishStageAsync;
 t.mock.method(RemoteControlRuntime.prototype,'finishStageAsync',async function(this:RemoteControlRuntime,stage:Parameters<typeof finish>[0]){
   entered();await hold;return await finish.call(this,stage);
 });
 const id='slow';
 const parts=['synthetic','{}','{}',JSON.stringify({id,input:{dsh_lease_id:f.lease,prompt:'one'}})];
 const names=[id+'.token',id+'.bridge.json',id+'.mcp.json',path.basename(f.bootstrap.command_file)];
 const files=parts.map((part,i)=>({name:names[i],size:Buffer.byteLength(part)}));
 const sent=a.begin('publish_turn',{record:f.record,files},Buffer.from(parts.join('')));
 await began;
 let timer:ReturnType<typeof setTimeout>|undefined;
 try {
   if (stop) {
     const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('stop queued behind flush')),2500);});
     await Promise.race([a.request('request_stop',{record:f.record}),deadline]);
   } else {
     await a.close();
     await assert.rejects(sent.done);
   }
   assert.equal((await b.request('diagnostics')).locks,1);
 } finally { clearTimeout(timer);release(); }
 if(stop) {
   await assert.rejects(sent.done,{code:'CANCELLED'});
   await assert.rejects(fs.stat(f.bootstrap.command_file),{code:'ENOENT'});
 } else {
   for(let i=0;i<100 && (await b.request('diagnostics')).locks;i++)await delay(10);
   assert.equal(JSON.parse(await fs.readFile(f.bootstrap.command_file,'utf8')).id,id);
   await assert.rejects(stage(b,f,'later'),{code:'BUSY'});
 }
 assert.equal((await b.request('diagnostics')).locks,0);
 assert.equal((await fs.readdir(f.directory)).some(name=>name.endsWith('.tmp')),false);
});

test('resident controller shares one identity, stages raw payloads and preserves unclaimed inbox and replay protection',async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t),b=await peer(f.service.paths.socket,t);
 const x=await a.request('hello'),y=await b.request('hello');assert.equal(x.epoch,y.epoch);assert.equal(x.pid,y.pid);assert.equal(x.root,f.root);
 const prepared=await stage(a,f,'turn-one','中文🙂'.repeat(200000));await assert.rejects(fs.stat(f.bootstrap.command_file),{code:'ENOENT'});
 await assert.rejects(stage(b,f,'competing'),{code:'BUSY'});
 await a.request('commit',{stage_id:prepared.stage_id});assert.equal(JSON.parse(await fs.readFile(f.bootstrap.command_file,'utf8')).id,'turn-one');
 await assert.rejects(stage(b,f,'turn-two'),{code:'BUSY'});
 f.journal.claim('turn-one',prepared.command);
 const second=await stage(b,f,'turn-two');await b.request('commit',{stage_id:second.stage_id});
 const removed=await a.request('remove',{record:f.record,name:path.basename(f.bootstrap.command_file)});assert.equal(removed.removed,false,'old connection cleanup cannot erase a newer inbox');
 f.journal.claim('turn-two',second.command);
 const replay=await stage(a,f,'turn-one');await assert.rejects(a.request('commit',{stage_id:replay.stage_id}),{code:'IDEMPOTENCY_CONFLICT'});
 assert.equal(JSON.parse(await fs.readFile(f.bootstrap.command_file,'utf8')).id,'turn-two');
 await assert.rejects(a.request('exec',{command:'forbidden'}),{code:'INVALID_REQUEST'});
});

test('client detach discards only its staged files and another client can stage the unchanged lease',async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t);await stage(a,f,'uncommitted');
 assert.ok((await fs.readdir(f.directory)).some(name=>name.includes('.control-')));await a.close();
 await until(()=>true);for(let n=0;n<50&&(await fs.readdir(f.directory)).some(name=>name.includes('.control-'));n++)await delay(20);
 assert.equal((await fs.readdir(f.directory)).some(name=>name.includes('.control-')),false);await assert.rejects(fs.stat(f.bootstrap.command_file),{code:'ENOENT'});
 const b=await peer(f.service.paths.socket,t),next=await stage(b,f,'next');await b.request('discard',{stage_id:next.stage_id});
 assert.equal((await fs.readdir(f.directory)).some(name=>name.includes('.control-')),false);
});

test('controller subscriptions retain the original journal cursor across detach and service replacement',async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t);const one=f.journal.append({type:'crossnode.runtime.ready'});
 await a.request('attach',{record:f.record,endpoint:'http://127.0.0.1:1234',cursor:{seq:0,offset:0},subscription:'first'});
 await until(()=>a.events.some(e=>e.payload.toString().includes('crossnode.runtime.ready')));await a.request('unsubscribe',{subscription:'first'});
 f.journal.append({type:'crossnode.runtime.event',text:'preserved'});await a.close();await f.service.close();
 const replacement=await startRemoteControlService({root:f.root,version:sha(f.root),binding:'sha256:'+sha(f.root)});t.after(()=>replacement.close());
 assert.notEqual(replacement.owner.epoch,f.service.owner.epoch);const b=await peer(replacement.paths.socket,t);
 const endpointBefore=await fs.readFile(path.join(f.directory,'runtime-endpoint-'+f.record.lease_sha256.slice(0,32)+'.json'),'utf8');
 await b.request('attach',{record:f.record,cursor:{seq:one.seq,offset:one.offset},subscription:'continued'});
 assert.equal(await fs.readFile(path.join(f.directory,'runtime-endpoint-'+f.record.lease_sha256.slice(0,32)+'.json'),'utf8'),endpointBefore,'read-only reconnect never renews a tool endpoint');
 await until(()=>b.events.some(e=>e.payload.toString().includes('preserved')));assert.equal(b.events.some(e=>e.payload.toString().includes('crossnode.runtime.ready')),false);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.directory,'runtime-durable-owner.json'),'utf8')).state,'running','control service replacement cannot stop worker journal');
 await assert.rejects(b.request('owner',{record:{...f.record,lease_sha256:'a'.repeat(64)}}),{code:'RUNTIME_CONTROL_FAILED'});
});

test('root and bootstrap rebinding are rejected before committing staged files',async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t);
 await assert.rejects(a.request('inspect',{record:{...f.record,runtime_directory:path.dirname(f.root)}}),{code:'RUNTIME_OWNER_UNVERIFIED'});
 const pending=await stage(a,f,'blocked');await fs.writeFile(path.join(f.directory,'runtime-bootstrap.json'),JSON.stringify({...f.bootstrap,extra:'changed'}));
 await assert.rejects(a.request('commit',{stage_id:pending.stage_id}),{code:'RUNTIME_OWNER_UNVERIFIED'});await assert.rejects(fs.stat(f.bootstrap.command_file),{code:'ENOENT'});
});

test('explicit stop fences an already staged turn without submitting or restarting its worker',async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t),pending=await stage(a,f,'must-not-run');
 await a.request('request_stop',{record:f.record});await assert.rejects(a.request('commit',{stage_id:pending.stage_id}),{code:'CANCELLED'});
 await assert.rejects(fs.stat(f.bootstrap.command_file),{code:'ENOENT'});
 const request=JSON.parse(await fs.readFile(path.join(f.directory,'runtime-close-'+f.record.lease_sha256.slice(0,32)+'.json'),'utf8'));
 assert.equal(request.lease,f.lease);assert.equal(request.action,'close');
});

test('startup keeps the exclusive worker claim and does not rewrite an existing lease to launch twice',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-control-start-'));await fs.chmod(root,0o700);
 t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));await fs.rm(root,{recursive:true});});
 const lease=randomBytes(24).toString('hex'),directory=path.join(root,'runtime'),runner=path.join(root,'crossnode-persistent-session.mjs'),record={runtime_directory:directory,lease_sha256:durableLeaseDigest(lease),runner};
 await fs.writeFile(runner,`import fs from 'node:fs';const b=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));fs.writeFileSync(b.runtime_directory+'/fixture-ended.json',JSON.stringify({pid:process.pid}));`,{mode:0o600});
 const runtime=new RemoteControlRuntime(root),bootstrap=JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,runtime_directory:directory,control_lease:lease,command_file:path.join(directory,'runtime-command-'+lease+'.json')});
 assert.equal(runtime.inspect(record).existing,false);assert.deepEqual(await runtime.start(record,bootstrap,null),{spawned:true});
 for(let i=0;i<100;i++){if(await fs.stat(path.join(directory,'fixture-ended.json')).then(()=>true,()=>false))break;await delay(20);}
 assert.ok(await fs.stat(path.join(directory,'fixture-ended.json')));await delay(50);
 await assert.rejects(runtime.start(record,bootstrap,null),error=>['RUNTIME_OWNER_UNVERIFIED','RUNTIME_RECOVERY_PENDING'].includes((error as any).code));
 assert.equal((await fs.readdir(directory)).filter(n=>n.startsWith('runtime-launch-')).length,1);
});

async function freshStartup(t:TestContext){
 const f=await fixture(t),directory=path.join(f.root,'fresh'),lease=randomBytes(24).toString('hex');
 const record={...f.record,runtime_directory:directory,lease_sha256:durableLeaseDigest(lease)};
 const bootstrap=JSON.stringify({...f.bootstrap,runtime_directory:directory,control_lease:lease,command_file:path.join(directory,'runtime-command-'+lease+'.json')});
 await fs.writeFile(record.runner,`import fs from 'node:fs';const b=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));fs.writeFileSync(b.runtime_directory+'/fixture-ended.json',JSON.stringify({pid:process.pid}));`,{mode:0o600});
 const completed=async()=>{for(let i=0;i<100;i++){if(await fs.stat(path.join(directory,'fixture-ended.json')).then(()=>true,()=>false)){await delay(50);return;}await delay(20);}throw Error('Synthetic worker did not finish');};
 return{...f,record,directory,bootstrap,completed};
}

test('checked startup inspects a fresh runtime once and preserves the exclusive launch claim',async t=>{
 const f=await freshStartup(t),p=await peer(f.service.paths.socket,t),inspect=RemoteControlRuntime.prototype.inspect;let inspections=0;
 t.mock.method(RemoteControlRuntime.prototype,'inspect',function(this:RemoteControlRuntime,record:Parameters<typeof inspect>[0]){if(record.runtime_directory===f.directory)inspections++;return inspect.call(this,record);});
 assert.ok((await p.request('hello')).capabilities.includes('start_checked'));
 assert.deepEqual(await p.request('start_checked',{record:f.record,bootstrap:f.bootstrap}),{status:'spawned',spawned:true});
 assert.equal(inspections,1);await f.completed();
 assert.equal((await fs.readdir(f.directory)).filter(n=>n.startsWith('runtime-launch-')).length,1);
 assert.equal('previous_owner_sha256' in JSON.parse(await fs.readFile(path.join(f.directory,'runtime-launch-'+f.record.lease_sha256+'.json'),'utf8')),false);
 await assert.rejects(p.request('start_checked',{record:f.record,bootstrap:f.bootstrap}),error=>['RUNTIME_OWNER_UNVERIFIED','RUNTIME_RECOVERY_PENDING'].includes((error as any).code));
 assert.equal((await fs.readdir(f.directory)).filter(n=>n.startsWith('runtime-launch-')).length,1);
});

test('checked startup returns existing bootstrap evidence without changing old ownership',async t=>{
 const f=await fixture(t),p=await peer(f.service.paths.socket,t),file=path.join(f.directory,'runtime-bootstrap.json'),owner=path.join(f.directory,'runtime-durable-owner.json');
 const before=await fs.readFile(file),ownerBefore=await fs.readFile(owner),filesBefore=await fs.readdir(f.directory);
 const proposed={...f.record,lease_sha256:'b'.repeat(64)};
 const result=await p.request('start_checked',{record:proposed,bootstrap:'not inspected until prior owner is verified',prior_stopped:true,expected_bootstrap_sha256:sha(before)});
 assert.deepEqual(result,{status:'needs_verification',bootstrap_sha256:sha(before)});
 assert.deepEqual(await fs.readFile(file),before);assert.deepEqual(await fs.readFile(owner),ownerBefore);assert.deepEqual(await fs.readdir(f.directory),filesBefore);
 await assert.rejects(p.request('start',{record:proposed,bootstrap:'{}',expected_bootstrap_sha256:sha(before),prior_stopped:false}),{code:'RUNTIME_RECOVERY_PENDING'});
 await assert.rejects(p.request('start',{record:proposed,bootstrap:'{}',expected_bootstrap_sha256:'0'.repeat(64),prior_stopped:true}),{code:'RUNTIME_RECOVERY_PENDING'});
 assert.deepEqual(await fs.readFile(file),before);
});

test('checked concurrent startups hold the same runtime lock through spawning',async t=>{
 const f=await freshStartup(t),a=await peer(f.service.paths.socket,t),b=await peer(f.service.paths.socket,t),start=RemoteControlRuntime.prototype.startChecked;
 let entered=false,release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 t.mock.method(RemoteControlRuntime.prototype,'startChecked',async function(this:RemoteControlRuntime,...args:Parameters<typeof start>){entered=true;await held;return start.apply(this,args);});
 const first=a.request('start_checked',{record:f.record,bootstrap:f.bootstrap});
 try{await until(()=>entered);await assert.rejects(b.request('start_checked',{record:f.record,bootstrap:f.bootstrap}),{code:'BUSY'});}
 finally{release();}
 assert.deepEqual(await first,{status:'spawned',spawned:true});await f.completed();
 assert.equal((await fs.readdir(f.directory)).filter(n=>n.startsWith('runtime-launch-')).length,1);
});

test('checked startup retains private directory and bootstrap lease validation',async t=>{
 const f=await freshStartup(t),p=await peer(f.service.paths.socket,t);
 await assert.rejects(p.request('start_checked',{record:{...f.record,runtime_directory:path.dirname(f.root)},bootstrap:f.bootstrap}),{code:'RUNTIME_OWNER_UNVERIFIED'});
 await assert.rejects(p.request('start_checked',{record:{...f.record,lease_sha256:'b'.repeat(64)},bootstrap:f.bootstrap}),{code:'RUNTIME_OWNER_UNVERIFIED'});
 await assert.rejects(fs.stat(path.join(f.directory,'runtime-bootstrap.json')),{code:'ENOENT'});
 assert.equal((await fs.readdir(f.directory)).filter(n=>n.startsWith('runtime-launch-')).length,0);
});

test('verified replacement binds the exact old owner bytes in its existing launch claim',async t=>{
 const f=await fixture(t);f.journal.close();
 const p=await peer(f.service.paths.socket,t),lease=randomBytes(24).toString('hex'),record={...f.record,lease_sha256:durableLeaseDigest(lease)};
 const ownerFile=path.join(f.directory,'runtime-durable-owner.json'),oldOwner=await fs.readFile(ownerFile),oldBootstrap=await fs.readFile(path.join(f.directory,'runtime-bootstrap.json'));
 const bootstrap=JSON.stringify({...f.bootstrap,control_lease:lease,command_file:path.join(f.directory,'runtime-command-'+lease+'.json')});
 await fs.writeFile(record.runner,`import fs from 'node:fs';const b=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));fs.writeFileSync(b.runtime_directory+'/fixture-ended.json','done');`,{mode:0o600});
 assert.deepEqual(await p.request('start_checked',{record,bootstrap}),{status:'needs_verification',bootstrap_sha256:sha(oldBootstrap)});
 assert.deepEqual(await p.request('start',{record,bootstrap,expected_bootstrap_sha256:sha(oldBootstrap),prior_stopped:true}),{spawned:true});
 const claim=JSON.parse(await fs.readFile(path.join(f.directory,'runtime-launch-'+record.lease_sha256+'.json'),'utf8'));
 assert.equal(claim.previous_owner_sha256,sha(oldOwner));assert.equal(claim.lease_sha256,record.lease_sha256);
 assert.deepEqual(await fs.readFile(ownerFile),oldOwner,'the prior owner evidence remains available during startup');
 for(let i=0;i<100;i++){if(await fs.stat(path.join(f.directory,'fixture-ended.json')).then(()=>true,()=>false))break;await delay(20);}
 assert.ok(await fs.stat(path.join(f.directory,'fixture-ended.json')));await delay(50);
});

test('prior owner drift during replacement refuses startup before rewriting bootstrap or claiming launch',async t=>{
 const f=await fixture(t);f.journal.close();
 const inspect=RemoteControlRuntime.prototype.inspect,oldBootstrap=await fs.readFile(path.join(f.directory,'runtime-bootstrap.json'));
 const ownerFile=path.join(f.directory,'runtime-durable-owner.json'),lease=randomBytes(24).toString('hex'),record={...f.record,lease_sha256:durableLeaseDigest(lease)};let inspections=0;
 t.mock.method(f.runtime,'inspect',function(this:RemoteControlRuntime,value:Parameters<typeof inspect>[0]){
   const result=inspect.call(this,value);
   if(++inspections===1)writeFileSync(ownerFile,JSON.stringify({...result.owner,closed_at:'changed-during-stop-check'}),{mode:0o600});
   return result;
 });
 await assert.rejects(f.runtime.start(record,'{}',sha(oldBootstrap),true),{code:'RUNTIME_OWNER_UNVERIFIED'});
 assert.equal(inspections,2);assert.deepEqual(await fs.readFile(path.join(f.directory,'runtime-bootstrap.json')),oldBootstrap);
 assert.equal((await fs.readdir(f.directory)).filter(n=>n.startsWith('runtime-launch-')).length,0);
});

test('attach with revoke_endpoint revokes the dead tool endpoint file without restoring authority',async t=>{
 const f=await fixture(t),a=await peer(f.service.paths.socket,t);
 await a.request('attach',{record:f.record,endpoint:'http://127.0.0.1:1234',cursor:{seq:0,offset:0},subscription:'live'});
 await a.request('unsubscribe',{subscription:'live'});
 const endpointFile=path.join(f.directory,'runtime-endpoint-'+f.record.lease_sha256.slice(0,32)+'.json');
 assert.deepEqual(JSON.parse(await fs.readFile(endpointFile,'utf8')),{endpoint:'http://127.0.0.1:1234'});
 await a.request('attach',{record:f.record,revoke_endpoint:true,cursor:{seq:0,offset:0},subscription:'restart-readonly'});
 const after=JSON.parse(await fs.readFile(endpointFile,'utf8'));
 assert.deepEqual(after,{revoked:true,reason:'host_restarted'});
 assert.equal('endpoint' in after,false);
});
