import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { getEventListeners } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { waitForObserverDrain, streamDurableRuntime } from '../packages/agent-host/src/durable-runtime-observer.ts';
import { DurableRuntimeJournal, durableOwnerFilename, durableLeaseDigest } from '../packages/agent-host/src/durable-runtime.ts';
import { durableObserverProgress } from '../packages/coordinator/src/durable-observer-progress.ts';

async function streamFixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-observer-stream-'));
  await fs.chmod(directory,0o700);
  const lease='d'.repeat(48),journal=new DurableRuntimeJournal(directory,lease);
  const filename=path.join(directory,'runtime-bootstrap.json');
  await fs.writeFile(filename,JSON.stringify({runtime_directory:directory,command_file:path.join(directory,'command.json'),
    durable:true,parent_stdin:false,protocol_version:3,control_lease:lease}),{mode:0o600});
  t.after(async()=>{
    journal.close();
    const resolved=await fs.realpath(directory);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('durable-observer-stream-'));
    await fs.rm(resolved,{recursive:true});
  });
  return {directory,filename,journal,digest:journal.digest};
}
async function until(predicate:()=>boolean){
  for(let attempt=0;attempt<300;attempt++){if(predicate())return;await delay(10);}
  throw Error('Observer test timed out.');
}

test('opted-in observer reports actual replay and exact caught-up cursor without adding journal events',async t=>{
  const f=await streamFixture(t),frames:any[]=[];
  const first=f.journal.append({type:'first'}),last=f.journal.append({type:'last'});f.journal.close();
  await streamDurableRuntime({...f,seq:0,offset:0,reportProgress:true,signal:new AbortController().signal,
    write:async line=>{frames.push(JSON.parse(line));}});
  assert.equal(frames.length,4);
  assert.deepEqual(frames[0],{durable_heartbeat:1,lease_sha256:f.digest,cursor:{seq:0,offset:0},caught_up:false});
  assert.deepEqual(frames.slice(1,3).map(frame=>frame.seq),[first.seq,last.seq]);
  assert.deepEqual(frames[3],{durable_heartbeat:1,lease_sha256:f.digest,cursor:{seq:last.seq,offset:last.offset},caught_up:true});
  const caughtUp:any[]=[];
  await streamDurableRuntime({...f,seq:last.seq,offset:last.offset,reportProgress:true,signal:new AbortController().signal,
    write:async line=>{caughtUp.push(JSON.parse(line));}});
  assert.deepEqual(caughtUp,[frames[3]],'an idle reattach must not report a fake replay window');
});

test('live journal appends after catch-up do not flash a fresh synchronization phase for every event',async t=>{
  const f=await streamFixture(t),abort=new AbortController(),frames:any[]=[];
  const reading=streamDurableRuntime({...f,seq:0,offset:0,reportProgress:true,signal:abort.signal,
    write:async line=>{frames.push(JSON.parse(line));}});
  try{
    await until(()=>frames.some(frame=>frame.caught_up===true));
    f.journal.append({type:'one'});await until(()=>frames.some(frame=>frame.frame?.type==='one'));
    f.journal.append({type:'two'});await until(()=>frames.some(frame=>frame.frame?.type==='two'));
    assert.equal(frames.filter(frame=>frame.caught_up===false).length,0);
  }finally{abort.abort();await reading;}
});

test('catch-up markers validate the lease and exact local cursor while legacy heartbeats remain compatible',()=>{
  const lease='f'.repeat(64),cursor={seq:3,offset:100};
  assert.equal(durableObserverProgress({lease_sha256:lease},lease,cursor),undefined);
  assert.equal(durableObserverProgress({lease_sha256:lease,cursor:{...cursor},caught_up:true},lease,cursor),true);
  assert.equal(durableObserverProgress({lease_sha256:lease,cursor:{...cursor},caught_up:false},lease,cursor),false);
  for(const patch of [{lease_sha256:'a'.repeat(64)},{cursor:{seq:4,offset:100}},{cursor:{seq:3,offset:99}},
    {cursor:{seq:3,offset:-1}},{cursor:undefined},{caught_up:'yes'}])
    assert.throws(()=>durableObserverProgress({lease_sha256:lease,cursor:{...cursor},caught_up:true,...patch},lease,cursor),/heartbeat/);
  assert.deepEqual(cursor,{seq:3,offset:100},'marker handling never advances the committed journal cursor');
});

async function stoppedPredecessor(t:TestContext){
  const f=await streamFixture(t);f.journal.close();
  const lease='e'.repeat(48),digest=durableLeaseDigest(lease);
  const owner=await fs.readFile(path.join(f.directory,durableOwnerFilename));
  await fs.writeFile(f.filename,JSON.stringify({runtime_directory:f.directory,
    command_file:path.join(f.directory,'runtime-command-'+lease+'.json'),
    durable:true,parent_stdin:false,protocol_version:3,control_lease:lease}),{mode:0o600});
  const claimFile=path.join(f.directory,'runtime-launch-'+digest+'.json');
  const claim={version:1,lease_sha256:digest,previous_owner_sha256:createHash('sha256').update(owner).digest('hex')};
  await fs.writeFile(claimFile,JSON.stringify(claim),{mode:0o600});
  return {...f,lease,digest,claimFile,claim,owner};
}

test('a subscribed reopened runtime waits for the exact stopped predecessor handoff and emits the new journal once',async t=>{
  const f=await stoppedPredecessor(t),abort=new AbortController(),frames:any[]=[];
  const reading=streamDurableRuntime({...f,seq:0,offset:0,signal:abort.signal,write:async line=>{frames.push(JSON.parse(line));}});
  void reading.catch(()=>{});
  let next:DurableRuntimeJournal|undefined;
  try{
    await delay(30);
    assert.equal(frames.length,0,'a predecessor is never exposed as new runtime output');
    assert.deepEqual(await fs.readFile(path.join(f.directory,durableOwnerFilename)),f.owner,'observation preserves prior evidence');
    next=new DurableRuntimeJournal(f.directory,f.lease);
    next.append({type:'crossnode.runtime.ready'});next.append({type:'finished'});next.close();
    await reading;
    assert.deepEqual(frames.map(frame=>[frame.seq,frame.lease_sha256,frame.frame.type]),
      [[1,f.digest,'crossnode.runtime.ready'],[2,f.digest,'finished']]);
  }finally{abort.abort();next?.close();await Promise.allSettled([reading]);}
});

for(const scenario of ['missing-claim','wrong-predecessor','wrong-new-lease','owner-mutated'] as const)
test('owner handoff refuses '+scenario,async t=>{
  const f=await stoppedPredecessor(t),frames:string[]=[];
  if(scenario==='missing-claim')await fs.unlink(f.claimFile);
  if(scenario==='wrong-predecessor')await fs.writeFile(f.claimFile,JSON.stringify({...f.claim,previous_owner_sha256:'0'.repeat(64)}));
  if(scenario==='wrong-new-lease')await fs.writeFile(f.claimFile,JSON.stringify({...f.claim,lease_sha256:'0'.repeat(64)}));
  if(scenario==='owner-mutated')await fs.appendFile(path.join(f.directory,durableOwnerFilename),'\n');
  await assert.rejects(streamDurableRuntime({...f,seq:0,offset:0,signal:new AbortController().signal,
    write:async line=>{frames.push(line);}}),/owner changed/);
  assert.deepEqual(frames,[]);
});

test('owner handoff cannot mask an ownership change after a new journal frame',async t=>{
  const f=await stoppedPredecessor(t),next=new DurableRuntimeJournal(f.directory,f.lease);
  try{
    next.append({type:'crossnode.runtime.ready'});
    await assert.rejects(streamDurableRuntime({...f,seq:0,offset:0,signal:new AbortController().signal,
      write:async()=>{await fs.writeFile(path.join(f.directory,durableOwnerFilename),f.owner);}}),/owner changed/);
  }finally{next.close();}
});

test('a replacement that never publishes ownership has a bounded startup wait without claiming it stopped',async t=>{
  const f=await stoppedPredecessor(t),abort=new AbortController();
  let now=0;t.mock.method(performance,'now',()=>now);
  const reading=streamDurableRuntime({...f,seq:0,offset:0,signal:abort.signal,write:async()=>{}});
  const rejected=assert.rejects(reading,{code:'RUNTIME_READY_TIMEOUT'});
  void rejected.catch(()=>{});
  try{
    await delay(30);now=16000;
    await fs.utimes(path.join(f.directory,durableOwnerFilename),new Date(),new Date());
    await rejected;
    assert.deepEqual(await fs.readFile(path.join(f.directory,durableOwnerFilename)),f.owner);
    assert.deepEqual(JSON.parse(await fs.readFile(f.claimFile,'utf8')),f.claim);
  }finally{abort.abort();await Promise.allSettled([reading]);}
});

test('shared service subscriptions cancel independently and resume only unread frames without changing process I/O',async t=>{
  const f=await streamFixture(t),first=f.journal.append({type:'first',text:'原始上下文'});
  const a=new AbortController(),b=new AbortController();
  const signalCounts=['SIGHUP','SIGTERM'].map(name=>process.listenerCount(name));
  const stdinCount=process.stdin.listenerCount('end'),stdoutCount=process.stdout.listenerCount('error');
  const framesA:Record<string,any>[]=[],framesB:Record<string,any>[]=[];
  const readingA=streamDurableRuntime({...f,seq:0,offset:0,signal:a.signal,write:async line=>{framesA.push(JSON.parse(line));}});
  const readingB=streamDurableRuntime({...f,seq:0,offset:0,signal:b.signal,write:async line=>{framesB.push(JSON.parse(line));}});
  t.after(async()=>{a.abort();b.abort();await Promise.allSettled([readingA,readingB]);});
  await until(()=>framesA.length===1&&framesB.length===1);
  assert.deepEqual(['SIGHUP','SIGTERM'].map(name=>process.listenerCount(name)),signalCounts);
  assert.equal(process.stdin.listenerCount('end'),stdinCount);
  assert.equal(process.stdout.listenerCount('error'),stdoutCount);
  a.abort();await readingA;
  assert.equal(JSON.parse(await fs.readFile(path.join(f.directory,durableOwnerFilename),'utf8')).state,'running');
  f.journal.append({type:'final'});f.journal.close();await readingB;
  assert.deepEqual(framesA.map(frame=>frame.frame.type),['first']);
  assert.deepEqual(framesB.map(frame=>frame.frame.type),['first','final']);
  const resumed:Record<string,any>[]=[];
  await streamDurableRuntime({...f,seq:first.seq,offset:first.offset,signal:new AbortController().signal,
    write:async line=>{assert.ok(line.endsWith('\n'));resumed.push(JSON.parse(line));}});
  assert.deepEqual(resumed.map(frame=>frame.frame.type),['final']);
  for(const signal of [a.signal,b.signal])assert.equal(getEventListeners(signal,'abort').length,0);
});

test('shared observer detaches during backpressure and write failure leaves the worker alive',async t=>{
  const f=await streamFixture(t);f.journal.append({type:'first'});
  const controller=new AbortController();let entered=false,release!:()=>void,calls=0;
  const blocked=new Promise<void>(resolve=>release=resolve);
  const reading=streamDurableRuntime({...f,seq:0,offset:0,signal:controller.signal,
    write:async()=>{calls++;entered=true;await blocked;}});
  t.after(async()=>{controller.abort();release();await reading;});
  await until(()=>entered);controller.abort();await reading;
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
  f.journal.append({type:'later'});release();await delay(10);assert.equal(calls,1);
  const failed=new AbortController();
  await assert.rejects(streamDurableRuntime({...f,seq:0,offset:0,signal:failed.signal,
    write:async()=>{throw Error('fixture subscription disconnected');}}),/fixture subscription disconnected/);
  assert.equal(getEventListeners(failed.signal,'abort').length,0);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.directory,durableOwnerFilename),'utf8')).state,'running');
});

test('shared observer rejects a foreign lease and mismatched resume cursor before emitting events',async t=>{
  const f=await streamFixture(t),first=f.journal.append({type:'first'});f.journal.append({type:'second'});f.journal.close();
  const output:string[]=[];
  await assert.rejects(streamDurableRuntime({...f,digest:'a'.repeat(64),seq:0,offset:0,signal:new AbortController().signal,
    write:async line=>{output.push(line);}}),/ownership changed/);
  await assert.rejects(streamDurableRuntime({...f,seq:first.seq,offset:first.offset+1,signal:new AbortController().signal,
    write:async line=>{output.push(line);}}));
  assert.deepEqual(output,[]);
});

test('idle shared observer emits lease-bound heartbeats through its awaited writer', {timeout:6000},async t=>{
  const f=await streamFixture(t),controller=new AbortController(),frames:Record<string,any>[]=[];
  const reading=streamDurableRuntime({...f,seq:0,offset:0,signal:controller.signal,write:async line=>{
    frames.push(JSON.parse(line));controller.abort();
  }});
  t.after(async()=>{controller.abort();await reading;});
  await reading;
  assert.deepEqual(frames,[{durable_heartbeat:1,lease_sha256:f.digest}]);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.directory,durableOwnerFilename),'utf8')).state,'running');
});

test('durable observer backpressure cleans each losing listener and can be stopped without drain', async () => {
  const output = new PassThrough(), controller = new AbortController();
  for (let i = 0; i < 30; i++) {
    const waiting = waitForObserverDrain(output, controller.signal);
    output.emit('drain');
    await waiting;
    for (const name of ['drain', 'error', 'close']) assert.equal(output.listenerCount(name), 0);
  }
  const stopped = waitForObserverDrain(output, controller.signal);
  controller.abort();
  await stopped;
  for (const name of ['drain', 'error', 'close']) assert.equal(output.listenerCount(name), 0);
  const failed = waitForObserverDrain(output, new AbortController().signal);
  output.emit('error', new Error('fixture output failure'));
  await assert.rejects(failed, /fixture output failure/);
  for (const name of ['drain', 'error', 'close']) assert.equal(output.listenerCount(name), 0);
  output.destroy();
});

for (const scenario of ['append-and-close-during-read', 'journal-appeared-while-owner-closed', 'truncated-final-frame'] as const)
test('durable observer: ' + scenario, { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'durable-observer-fixture-'));
  await fs.chmod(directory, 0o700);
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    await fs.rm(directory, { recursive: true });
  });
  const fixture = path.join(directory, 'fixture.mjs');
  await fs.writeFile(fixture, `
import fs from 'node:fs';import path from 'node:path';import {syncBuiltinESMExports} from 'node:module';
import {DurableRuntimeJournal,durableJournalFilename} from ${JSON.stringify(new URL('../packages/agent-host/src/durable-runtime.ts', import.meta.url).href)};
import {observeDurableRuntime} from ${JSON.stringify(new URL('../packages/agent-host/src/durable-runtime-observer.ts', import.meta.url).href)};
const directory=${JSON.stringify(directory)},lease='e'.repeat(48),journal=new DurableRuntimeJournal(directory,lease);
const bootstrap=path.join(directory,'bootstrap.json');
fs.writeFileSync(bootstrap,JSON.stringify({runtime_directory:directory,command_file:path.join(directory,'command.json'),durable:true,parent_stdin:false,protocol_version:3,control_lease:lease}),{mode:0o600});
journal.append({type:'first'});
if(${JSON.stringify(scenario)}==='append-and-close-during-read'){
  const fstat=fs.fstatSync;let injected=false;
  fs.fstatSync=function(...args){const snapshot=fstat.apply(this,args);if(!injected){injected=true;journal.append({type:'final'});journal.close();}return snapshot;};
  syncBuiltinESMExports();
}else if(${JSON.stringify(scenario)}==='journal-appeared-while-owner-closed'){
  const lstat=fs.lstatSync;let injected=false;
  fs.lstatSync=function(file,...args){if(!injected&&file===path.join(directory,durableJournalFilename(journal.digest))){injected=true;journal.append({type:'final'});journal.close();throw Object.assign(new Error('fixture initial journal absence'),{code:'ENOENT'});}return lstat.call(this,file,...args);};
  syncBuiltinESMExports();
}else{journal.close();fs.appendFileSync(path.join(directory,durableJournalFilename(journal.digest)),'{"partial":');}
try{await observeDurableRuntime(bootstrap,journal.digest,0,0);process.exit(0);}catch(e){console.error(e.message);process.exit(2);}
`);
  const child = spawn(process.execPath, [fixture], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = new Promise<number | null>((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
  const timer = setTimeout(() => child.kill(), 6000);
  t.after(() => clearTimeout(timer));
  const code = await closed;
  if (scenario === 'truncated-final-frame') {
    assert.equal(code, 2);
    assert.match(stderr, /incomplete frame/);
  } else {
    assert.equal(code, 0, stderr);
    const frames = stdout.trim().split('\n').map(line => JSON.parse(line)).filter(frame => !frame.durable_heartbeat);
    assert.deepEqual(frames.map(frame => frame.frame.type), ['first', 'final']);
    assert.deepEqual(frames.map(frame => frame.seq), [1, 2]);
  }
});
