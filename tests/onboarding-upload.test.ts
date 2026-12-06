import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {SFTPWrapper} from 'ssh2';
import {uploadRemoteBuffer} from '../packages/coordinator/src/onboarding-upload.ts';

class FakeSftp extends EventEmitter {
  handle=Buffer.from('owned-handle');
  openArgs: unknown[]=[];
  opening?: (error: Error|undefined, handle: Buffer)=>void;
  closing?: (error?:Error)=>void;
  writes: Array<{buffer:Buffer;offset:number;length:number;position:number;callback:(error?:Error)=>void}>=[];
  writeCount=0;closeCount=0;maxPending=0;statCount=0;
  mode=0o100600;size=0;
  readonly delayedOpen:boolean;readonly immediateClose:boolean;
  constructor(delayedOpen=false,immediateClose=false){super();this.delayedOpen=delayedOpen;this.immediateClose=immediateClose;this.on('error',()=>{});}
  open(filename:string,flags:string,attrs:unknown,callback:(error:Error|undefined,handle:Buffer)=>void){
    this.openArgs=[filename,flags,attrs];this.opening=callback;
    if(!this.delayedOpen)queueMicrotask(()=>callback(undefined,this.handle));
  }
  fstat(_handle:Buffer,callback:(error:Error|undefined,attrs:{mode:number;size:number})=>void){this.statCount++;queueMicrotask(()=>callback(undefined,{mode:this.mode,size:this.size}));}
  write(handle:Buffer,buffer:Buffer,offset:number,length:number,position:number,callback:(error?:Error)=>void){assert.equal(handle,this.handle);this.writeCount++;this.writes.push({buffer,offset,length,position,callback});this.maxPending=Math.max(this.maxPending,this.writes.length);}
  close(handle:Buffer,callback:(error?:Error)=>void){assert.equal(handle,this.handle);this.closeCount++;this.closing=callback;if(this.immediateClose)queueMicrotask(()=>callback());}
  api(){return this as unknown as SFTPWrapper;}
}
const tick=()=>new Promise<void>(r=>setImmediate(r));
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));

test('buffer upload pipelines bounded fixed-offset writes and resolves only after close acknowledgement',async()=>{
  const sftp=new FakeSftp();const bytes=Buffer.alloc(3*1024*1024+19);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
  const actual=Buffer.alloc(bytes.length),events:number[]=[];let completed=false;
  const operation=uploadRemoteBuffer(sftp.api(),'/owned/runtime/file',bytes,0o600,new AbortController().signal,n=>events.push(n)).then(()=>{completed=true});
  await tick();assert.deepEqual(sftp.openArgs,['/owned/runtime/file','wx',{mode:0o600}]);assert.equal(sftp.writes.length,32);assert.equal(events.at(-1),0);
  const ranges:Array<[number,number]>=[];
  while(sftp.writes.length){const write=sftp.writes.pop()!;assert.equal(write.buffer,bytes);assert.ok(write.length<=32768);assert.equal(write.offset,write.position);write.buffer.copy(actual,write.position,write.offset,write.offset+write.length);ranges.push([write.position,write.length]);write.callback();}
  await tick();assert.equal(completed,false);assert.equal(sftp.closeCount,1);assert.ok(sftp.maxPending<=32);assert.equal(events.at(-1),bytes.length);assert.ok(events.every((n,i)=>i===0||n>events[i-1]));
  const sorted=ranges.sort((a,b)=>a[0]-b[0]);let end=0;for(const [start,length]of sorted){assert.equal(start,end);end+=length;}assert.equal(end,bytes.length);assert.ok(actual.equals(bytes));
  sftp.closing!();await operation;assert.equal(completed,true);assert.equal(sftp.listenerCount('error'),1);assert.equal(sftp.listenerCount('close'),0);
});

test('cancelling before OPEN closes a late handle without sending writes or late progress',async()=>{
  const sftp=new FakeSftp(true);const control=new AbortController();const progress:number[]=[];
  const operation=uploadRemoteBuffer(sftp.api(),'/owned/file',Buffer.alloc(100),0o600,control.signal,n=>progress.push(n));
  control.abort();await assert.rejects(operation,{code:'ONBOARDING_CANCELLED'});sftp.opening!(undefined,sftp.handle);await tick();
  assert.equal(sftp.closeCount,1);assert.equal(sftp.statCount,0);assert.equal(sftp.writeCount,0);assert.deepEqual(progress,[0]);
});

test('cancellation with outstanding writes closes its handle and ignores every late ACK',async()=>{
  const sftp=new FakeSftp();const control=new AbortController();const progress:number[]=[];
  const operation=uploadRemoteBuffer(sftp.api(),'/owned/file',Buffer.alloc(2*1024*1024),0o600,control.signal,n=>progress.push(n));
  await tick();const pending=sftp.writes.splice(0);assert.equal(pending.length,32);control.abort();await assert.rejects(operation,{code:'ONBOARDING_CANCELLED'});
  for(const write of pending)write.callback();sftp.closing?.();await tick();assert.equal(sftp.writeCount,32);assert.equal(sftp.closeCount,1);assert.deepEqual(progress,[0]);
});

test('a rejected write cannot complete the upload or dispatch another batch',async()=>{
  const sftp=new FakeSftp();const progress:number[]=[];
  const operation=uploadRemoteBuffer(sftp.api(),'/owned/file',Buffer.alloc(2*1024*1024),0o600,new AbortController().signal,n=>progress.push(n));
  const rejected=assert.rejects(operation,{code:'REMOTE_UPLOAD_FAILED'});await tick();const pending=sftp.writes.splice(0);pending[0].callback(Error('server denied write'));await rejected;
  pending.slice(1).forEach(w=>w.callback());sftp.closing?.();assert.equal(sftp.writeCount,32);assert.deepEqual(progress,[0]);assert.equal(sftp.closeCount,1);
});

test('idle timeout watches ACK progress rather than imposing a total transfer deadline',async()=>{
  const sftp=new FakeSftp(false,true);const bytes=Buffer.alloc(4*32768);const started=Date.now();
  const operation=uploadRemoteBuffer(sftp.api(),'/owned/file',bytes,0o600,new AbortController().signal,undefined,{idleTimeoutMs:100});
  await tick();while(sftp.writes.length){await pause(40);sftp.writes.shift()!.callback();}await operation;assert.ok(Date.now()-started>100);
  const stalled=new FakeSftp();const timeout=uploadRemoteBuffer(stalled.api(),'/owned/file',Buffer.alloc(32768),0o600,new AbortController().signal,undefined,{idleTimeoutMs:30});
  await assert.rejects(timeout,{code:'ONBOARDING_TIMEOUT'});assert.equal(stalled.closeCount,1);
});

test('exclusive open errors, nonregular handles, and failed close acknowledgements reject safely',async()=>{
  const existing=new FakeSftp(true);const openFailure=uploadRemoteBuffer(existing.api(),'/existing',Buffer.alloc(1),0o600,new AbortController().signal);const denied=assert.rejects(openFailure,{code:'REMOTE_UPLOAD_FAILED'});existing.opening!(Error('exists'),undefined as unknown as Buffer);await denied;assert.equal(existing.writeCount,0);assert.equal(existing.closeCount,0);
  const directory=new FakeSftp();directory.mode=0o040700;await assert.rejects(uploadRemoteBuffer(directory.api(),'/dir',Buffer.alloc(1),0o600,new AbortController().signal),{code:'UNSAFE_REMOTE_PATH'});assert.equal(directory.closeCount,1);assert.equal(directory.writeCount,0);
  const sftp=new FakeSftp();const op=uploadRemoteBuffer(sftp.api(),'/owned/file',Buffer.alloc(100),0o600,new AbortController().signal);const closeFailed=assert.rejects(op,{code:'REMOTE_UPLOAD_FAILED'});await tick();sftp.writes.shift()!.callback();sftp.closing!(Error('close failed'));await closeFailed;assert.equal(sftp.closeCount,1);
});
