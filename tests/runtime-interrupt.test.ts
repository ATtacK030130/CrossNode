import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { RuntimeInterruptInbox, runtimeInterruptFilename, runtimeInterruptDoneSchema } from '../packages/agent-host/src/runtime-interrupt.ts';
import { RuntimeControlInbox, controlFilename } from '../packages/agent-host/src/runtime-control.ts';

async function until(test: () => boolean) { const end = Date.now() + 4000; while (!test()) { if (Date.now() > end) throw Error('Missing interrupt evidence'); await delay(10); } }
async function fixture(t: TestContext, interrupt: ConstructorParameters<typeof RuntimeInterruptInbox>[0]['interrupt']) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-interrupt-inbox-')), lease = 'a'.repeat(48), frames: any[] = [];
  const inbox = new RuntimeInterruptInbox({ directory, lease, interrupt, emit: frame => frames.push(frame) }); inbox.start();
  t.after(async () => { inbox.close(); await delay(20); const resolved=await fs.realpath(directory);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-interrupt-inbox-'));await fs.rm(resolved,{recursive:true}); });
  const publish = async (fields: Record<string, unknown> = {}) => {
    const file=path.join(directory,runtimeInterruptFilename(lease));
    await fs.writeFile(file+'.tmp',JSON.stringify({version:1,action:'interrupt',lease,session_id:'turn-one',id:'stop-one',expires_at:Date.now()+10000,...fields}),{mode:0o600});await fs.rename(file+'.tmp',file);
  };
  return {directory,lease,frames,publish,inbox};
}

test('interrupt inbox fences private lease, expiry and duplicate IDs without repeating a stop',async t=>{
  let calls=0; const f=await fixture(t,async()=>{calls++;return{status:'stopped',reusable:true,native_session_id:'native'};});
  await f.publish({lease:'b'.repeat(48)});await delay(75);assert.equal(calls,0);assert.equal(f.frames.length,0);
  await f.publish({expires_at:Date.now()-1});await until(()=>f.frames.length===1);assert.equal(f.frames[0].result.reason,'CONTROL_EXPIRED');assert.equal(calls,0);
  await f.publish();await until(()=>f.frames.length===2);assert.equal(calls,1);
  await f.publish();await until(()=>f.frames.length===3);assert.equal(calls,1);assert.equal(f.frames[2].result.reusable,true);
  await f.publish({id:'different-stop'});await until(()=>f.frames.length===4);assert.equal(calls,1);assert.equal(f.frames[3].result.reason,'INTERRUPT_ALREADY_REQUESTED');
  await f.publish({id:'stop-two',session_id:'turn-two'});await until(()=>f.frames.length===5);assert.equal(calls,2);
});

test('stop is delivered while a separate steering request is waiting for its native receipt',async t=>{
  let started=false,stopped=false;
  const signal=new AbortController().signal;
  const f=await fixture(t,async()=>{stopped=true;return{status:'stopped',reusable:true};});
  const controls=new RuntimeControlInbox({directory:f.directory,lease:f.lease,timeoutMs:750,intervalMs:5,
    target:()=>({id:'turn-one',signal,capability:{supported:true},
      interject:async()=>{started=true;return new Promise(()=>{});}}),emit:()=>{}});
  controls.start();t.after(()=>controls.close());
  await fs.writeFile(path.join(f.directory,controlFilename(f.lease,'steer')),JSON.stringify({lease:f.lease,session_id:'turn-one',id:'steer',text:'queued',sequence:1,expires_at:Date.now()+10000}));
  await until(()=>started);await f.publish();await until(()=>stopped);
  assert.equal(f.frames[0].type,'crossnode.runtime.interrupt_receipt');
  await controls.close();
});

test('reusable terminal proof requires exact native input and context correlation fields',()=>{
  assert.equal(runtimeInterruptDoneSchema.safeParse({request_id:'stop',native_session_id:'native',native_input_id:'input',cancelled_message_ids:[]}).success,true);
  assert.equal(runtimeInterruptDoneSchema.safeParse({request_id:'stop',native_session_id:'native',cancelled_message_ids:[]}).success,false);
});
