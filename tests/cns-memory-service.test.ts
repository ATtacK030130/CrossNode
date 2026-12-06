import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {randomBytes,createHash} from 'node:crypto';
import {startRemoteControlService} from '../packages/agent-host/src/remote-control-service.ts';
import {ControlFrameDecoder,encodeControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {DurableRuntimeJournal,durableLeaseDigest} from '../packages/agent-host/src/durable-runtime.ts';
import {RuntimeIdleRetirementInbox} from '../packages/agent-host/src/runtime-idle-retirement.ts';

async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'cns-memory-test-'));await fs.chmod(root,0o700);
 const directory=path.join(root,'runtime'),lease=randomBytes(24).toString('hex');await fs.mkdir(directory,{mode:0o700});
 const record={runtime_directory:directory,lease_sha256:durableLeaseDigest(lease),runner:path.join(root,'crossnode-persistent-session.mjs')};
 await fs.writeFile(record.runner,`import fs from 'node:fs';const b=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));fs.writeFileSync(b.runtime_directory+'/fixture-ended.json',JSON.stringify({pid:process.pid}));`,{mode:0o600});
 const bootstrap={protocol_version:3,durable:true,parent_stdin:false,runtime_directory:directory,control_lease:lease,command_file:path.join(directory,'runtime-command-'+lease+'.json')};
 const hash=createHash('sha256').update(root).digest('hex');
 const service=await startRemoteControlService({root,version:hash,binding:'sha256:'+hash});
 const socket=net.connect(service.paths.socket),decoder=new ControlFrameDecoder();let sequence=0;
 const pending=new Map<string,{yes:(value:any)=>void;no:(error:any)=>void}>();
 socket.on('data',(chunk:Buffer)=>{for(const frame of decoder.push(chunk)){const p=pending.get(frame.meta.id);if(p){pending.delete(frame.meta.id);frame.meta.ok?p.yes(frame.meta.result):p.no(Object.assign(Error('rejected'),frame.meta.error));}}});
 socket.on('error',()=>{});await new Promise<void>(resolve=>socket.once('connect',resolve));
 t.after(async()=>{socket.destroy();await service.close();assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));await fs.rm(root,{recursive:true});await fs.rm(service.paths.directory,{recursive:true,force:true});});
 const request=(method:string,params:any={})=>{const id='request-'+(++sequence);return new Promise<any>((yes,no)=>{pending.set(id,{yes,no});socket.write(encodeControlFrame({type:'request',id,method,params}));});};
 return{root,record,bootstrap,lease,request};
}
test('CNS starts a verified worker without a memory threshold or memory telemetry RPC',async t=>{
 const f=await fixture(t),hello=await f.request('hello');
 assert.equal(hello.capabilities.includes('memory_budget'),false);assert.equal(hello.capabilities.includes('memory'),false);
 const readFile=syncFs.readFileSync;let memoryReads=0;
 t.mock.method(syncFs,'readFileSync',((filename:any,...args:any[])=>{
   if(String(filename)==='/proc/meminfo'){memoryReads++;return 'MemTotal: 2097152 kB\nMemAvailable: 0 kB\n';}
   return (readFile as any)(filename,...args);
 }) as typeof readFile);
 assert.deepEqual(await f.request('start_checked',{record:f.record,bootstrap:JSON.stringify(f.bootstrap)}),{status:'spawned',spawned:true});
 for(let i=0;i<100;i++){
   if(await fs.stat(path.join(f.record.runtime_directory,'fixture-ended.json')).then(()=>true,()=>false))break;
   await new Promise(resolve=>setTimeout(resolve,20));
 }
 assert.ok(await fs.stat(path.join(f.record.runtime_directory,'fixture-ended.json')));assert.equal(memoryReads,0);
 assert.equal((await fs.readdir(f.record.runtime_directory)).filter(name=>name.startsWith('runtime-launch-')).length,1);
 await assert.rejects(f.request('memory'),{code:'INVALID_REQUEST'});
 assert.equal((await f.request('hello')).binding,hello.binding);
});
test('removing memory admission preserves existing owner inspection, journal attachment and lease checks',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.record.runtime_directory,'runtime-bootstrap.json'),JSON.stringify(f.bootstrap),{mode:0o600});
 const journal=new DurableRuntimeJournal(f.record.runtime_directory,f.lease);try{
 const result=await f.request('start_checked',{record:f.record,bootstrap:JSON.stringify(f.bootstrap)});
 assert.equal(result.status,'needs_verification');
 const owner=await f.request('owner',{record:f.record});assert.equal(owner.owner.lease_sha256,f.record.lease_sha256);
 const attached=await f.request('attach',{record:f.record,cursor:{seq:0,offset:0},subscription:'isolation'});assert.equal(attached.bound,true);
 await f.request('unsubscribe',{subscription:'isolation'});
 await assert.rejects(f.request('owner',{record:{...f.record,lease_sha256:'f'.repeat(64)}}));
 }finally{journal.close();}
});

test('waiting for an idle decision holds only its runtime lock and cannot stall shared control',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.record.runtime_directory,'runtime-bootstrap.json'),JSON.stringify(f.bootstrap),{mode:0o600});
 const journal=new DurableRuntimeJournal(f.record.runtime_directory,f.lease);let inbox:RuntimeIdleRetirementInbox|undefined;
 try{
   const decision=f.request('request_idle_stop',{record:f.record,expected:{session_id:'waiting',native_session_id:'native'}});
   let timer:ReturnType<typeof setTimeout>|undefined;
   const hello=await Promise.race([f.request('hello'),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('shared control blocked by idle wait')),1000);})]).finally(()=>clearTimeout(timer));
   assert(hello.capabilities.includes('idle_retirement'));
   inbox=await RuntimeIdleRetirementInbox.open(f.record.runtime_directory,f.lease,()=>false,()=>assert.fail('busy worker must remain alive'));
   assert.deepEqual(await decision,{status:'busy'});
   assert.equal((await f.request('owner',{record:f.record})).owner.state,'running');
 }finally{inbox?.close();journal.close();}
});
