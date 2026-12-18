import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  RuntimeControlInbox,
  controlFilename,
} from '../packages/agent-host/src/runtime-control.ts';
import type { RuntimeControlTarget } from '../packages/agent-host/src/runtime-control.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

const lease = 'a'.repeat(48);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(check: () => boolean) {
  const end = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting for fixture');
    await delay(5);
  }
}
async function inboxFixture(t: any, accountInfo?: (signal: AbortSignal) => Promise<null>) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-control-'));
  const frames: any[] = [];
  const calls: string[] = [];
  const touched:string[][]=[];
  const active = new AbortController();
  const state: { target: RuntimeControlTarget | null } = {
    target: {
      id: 'turn-a',
      signal: active.signal,
      capability: { supported: true },
      interject: async (input) => {
        calls.push(input.text);
        return { status: 'accepted', delivery: 'current_turn', native_message_id: input.id };
      },
    },
  };
  const inbox = new RuntimeControlInbox({
    directory,
    lease,
    target: () => state.target,
    idleTouch:(session,native)=>{ touched.push([session,native]); },
    emit: (value) => frames.push(value),
    intervalMs: 5,
    timeoutMs: 25,
    accountInfo,
  });
  t.after(async () => {
    await inbox.close();
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-control-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  let sequence = 0;
  const publish = async (id: string, text: string, extra: Record<string, unknown> = {}) => {
    const request = {
      lease,
      session_id: 'turn-a',
      id,
      text,
      expires_at: Date.now() + 5000,
      sequence: ++sequence,
      ...extra,
    };
    const filename = path.join(directory, controlFilename(String(request.lease), id));
    await fs.writeFile(
      filename + '.pending',
      JSON.stringify(request),
      { mode: 0o600 },
    );
    await fs.rename(filename + '.pending', filename);
  };
  return { directory, frames, calls, touched, active, state, inbox, publish };
}

test('focus touches are short-lived hints without model input or sequence consumption',async t=>{
  const f=await inboxFixture(t);
  f.inbox.start();
  const fields={action:'idle_touch',expected_native_session_id:'native',sequence:500};
  await f.publish('expired','',{...fields,expires_at:Date.now()-2000});
  await f.publish('touch','',fields);
  await until(()=>f.touched.length===1);
  assert.deepEqual(f.touched,[['turn-a','native']]);
  assert.deepEqual(f.calls,[]);
  await f.publish('message','actual input',{sequence:1});
  await until(()=>f.calls.length===1);
  assert.deepEqual(f.calls,['actual input']);
});

test('Account read deadline releases the inbox without stopping the active turn', {timeout:4000}, async t => {
  let reads=0;
  let readSignal:AbortSignal|undefined;
  const f=await inboxFixture(t,async signal=>{
    reads++;readSignal=signal;
    await new Promise<void>(resolve=>{
      if(signal.aborted)resolve();else signal.addEventListener('abort',()=>resolve(),{once:true});
    });
    return null;
  });
  await f.publish('expired-account','',{action:'account_info',expires_at:Date.now()-1});
  await f.publish('slow-account','',{action:'account_info',expires_at:Date.now()+200});
  await f.publish('after-account','continue');
  f.inbox.start();
  await until(()=>f.frames.some(x=>x.id==='after-account'));
  assert.equal(reads,1);
  assert.equal(readSignal?.aborted,true);
  assert.equal(f.frames.find(x=>x.id==='expired-account').account,null);
  assert.equal(f.frames.find(x=>x.id==='slow-account').account,null);
  assert.equal(f.frames.find(x=>x.id==='after-account').result.status,'accepted');
  assert.deepEqual(f.calls,['continue']);
  assert.equal(f.active.signal.aborted,false);
});

test('goal pause can stop continuation without interrupting the current reply and retains distinct intent identity',async t=>{
  const f=await inboxFixture(t);const calls:Array<{action:string;interrupt:boolean}>=[];
  f.state.target!.controlGoal=async(action,_signal,interrupt=true)=>{calls.push({action,interrupt});};
  f.inbox.start();
  await f.publish('pause-later','pause',{action:'goal_control',goal_action:'pause',goal_interrupt:false});
  await until(()=>f.frames.some(x=>x.id==='pause-later'));
  assert.equal(f.frames.find(x=>x.id==='pause-later').result.status,'accepted');
  assert.deepEqual(calls,[{action:'pause',interrupt:false}]);assert.equal(f.active.signal.aborted,false);
  await f.publish('pause-later','pause',{action:'goal_control',goal_action:'pause',goal_interrupt:true});
  await until(()=>f.frames.filter(x=>x.id==='pause-later').length===2);
  assert.equal(f.frames.filter(x=>x.id==='pause-later')[1].result.reason,'IDEMPOTENCY_CONFLICT');
  assert.equal(calls.length,1);
});

test('Child stop uses its own native control, not interjection or parent cancellation', {timeout:4000}, async t => {
  const f=await inboxFixture(t);
  const stopped:string[]=[];
  f.state.target!.capability={supported:false,reason:'INTERJECTION_UNSUPPORTED'};
  f.state.target!.stopSubagent=async id=>{stopped.push(id);};
  f.inbox.start();
  await f.publish('stop-one','child-a',{action:'stop_subagent',native_id:'child-a'});
  await until(()=>f.frames.some(x=>x.id==='stop-one'));
  assert.equal(f.frames.find(x=>x.id==='stop-one').result.status,'accepted');
  assert.deepEqual(stopped,['child-a']); assert.deepEqual(f.calls,[]); assert.equal(f.active.signal.aborted,false);
  await f.publish('stop-one','child-a',{action:'stop_subagent',native_id:'child-a'});
  await until(()=>f.frames.filter(x=>x.id==='stop-one').length===2);
  assert.deepEqual(stopped,['child-a']);
  await f.publish('foreign','child-b',{action:'stop_subagent',native_id:'child-b',session_id:'other-turn'});
  await until(()=>f.frames.some(x=>x.id==='foreign'));
  assert.equal(f.frames.find(x=>x.id==='foreign').result.status,'rejected');
  assert.deepEqual(stopped,['child-a']);
});

test(
  'The independent inbox delivers during an active turn in sequence and replays only its receipt',
  { timeout: 4000 },
  async (t) => {
    const f = await inboxFixture(t);
    await f.publish('b', 'second', { sequence: 2 });
    await f.publish('a', 'first', { sequence: 1 });
    f.inbox.start();
    await until(
      () =>
        f.frames.filter((frame) => frame.type === 'crossnode.runtime.control_receipt').length === 2,
    );
    assert.deepEqual(f.calls, ['first', 'second']);
    assert.equal(
      f.frames.some(
        (frame) =>
          frame.type === 'crossnode.runtime.control_capability' && frame.capability.supported,
      ),
      true,
    );
    await delay(15);
    await f.publish('a', 'first');
    await until(() => f.frames.filter((frame) => frame.id === 'a').length === 2);
    assert.equal(f.calls.length, 2);
    await delay(15);
    await f.publish('a', 'changed');
    await until(() =>
      f.frames.some((frame) => frame.id === 'a' && frame.result?.reason === 'IDEMPOTENCY_CONFLICT'),
    );
    assert.equal(f.calls.length, 2);
  },
);

test(
  'Expired, foreign-turn, unsupported and cancelled inputs are rejected without native submission',
  { timeout: 4000 },
  async (t) => {
    const f = await inboxFixture(t);
    await f.publish('expired', 'private', { expires_at: Date.now() - 1 });
    await f.publish('foreign', 'private', { session_id: 'turn-b' });
    f.state.target!.capability = { supported: false, reason: 'UNSUPPORTED' };
    await f.publish('unsupported', 'private');
    f.inbox.start();
    await until(
      () =>
        f.frames.filter((frame) => frame.type === 'crossnode.runtime.control_receipt').length === 3,
    );
    assert.deepEqual(
      f.frames
        .filter((frame) => frame.result)
        .map((frame) => frame.result.reason)
        .sort(),
      ['CONTROL_EXPIRED', 'NO_ACTIVE_TURN', 'UNSUPPORTED'],
    );
    f.active.abort();
    await f.publish('cancelled', 'private');
    await until(() => f.frames.some((frame) => frame.id === 'cancelled'));
    assert.equal(
      f.frames.find((frame) => frame.id === 'cancelled').result.reason,
      'NO_ACTIVE_TURN',
    );
    assert.equal(f.calls.length, 0);
  },
);

test(
  'A lost native acknowledgement is unknown, late success cannot rewrite the receipt, and shutdown settles',
  { timeout: 4000 },
  async (t) => {
    const f = await inboxFixture(t);
    let finish!: (value: any) => void;
    let signal: AbortSignal | undefined;
    f.state.target!.interject = async (input) => {
      f.calls.push(input.text);
      signal = input.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    f.inbox.start();
    await f.publish('lost', 'one');
    await until(() => f.frames.some((frame) => frame.id === 'lost'));
    assert.equal(f.frames.find((frame) => frame.id === 'lost').result.status, 'unknown');
    assert.equal(signal?.aborted, true);
    finish({ status: 'accepted', delivery: 'current_turn' });
    await delay(15);
    await f.publish('lost', 'one');
    await until(() => f.frames.filter((frame) => frame.id === 'lost').length === 2);
    assert.equal(f.calls.length, 1);
    assert.equal(
      f.frames
        .filter((frame) => frame.id === 'lost')
        .every((frame) => frame.result.status === 'unknown'),
      true,
    );
    await f.publish('closing', 'two');
    await until(() => f.calls.length === 2);
    await f.inbox.close();
    assert.equal(
      f.frames.find((frame) => frame.id === 'closing').result.reason,
      'CONTROL_INTERRUPTED',
    );
  },
);

test(
  'Foreign leases and malformed control files cannot call a runtime or leak text',
  { timeout: 4000 },
  async (t) => {
    const f = await inboxFixture(t);
    await f.publish('old', 'DO_NOT_LEAK', { lease: 'b'.repeat(48) });
    await fs.writeFile(path.join(f.directory, controlFilename(lease, 'bad')), 'DO_NOT_LEAK');
    f.inbox.start();
    await delay(30);
    assert.equal(f.calls.length, 0);
    assert.equal(JSON.stringify(f.frames).includes('DO_NOT_LEAK'), false);
  },
);

function coordinatorFixture() {
  const pool = new ConversationRuntimes({} as any) as any;
  const writes: any[] = [];
  const active = new AbortController();
  const entry: any = {
    key: 'chat',
    lease,
    alive: true,
    preparing: false,
    controlVersion: 3,
    controlCapability: { sessionId: 'turn-a', value: { supported: true } },
    active: { id: 'turn-a', signal: active.signal },
    transport: {
      write: async (name: string, bytes: string, _atomic: boolean, before: () => void) => {
        before();
        writes.push({ name, body: JSON.parse(bytes) });
      },
      remove: async () => {},
    },
  };
  pool.entries.set('chat', entry);
  const receive = pool.receiver(entry);
  const frame = (value: unknown) => receive('stdout', Buffer.from(JSON.stringify(value) + '\n'));
  return { pool, entry, writes, frame, active };
}

test('Coordinator fences receipts by lease and execution, deduplicates IDs and keeps the running turn intact', async () => {
  const f = coordinatorFixture();
  let dropped = 0;
  f.pool.drop = async () => {
    dropped++;
  };
  const first = f.pool.interject('chat', 'turn-a', { id: 'input', text: 'hello' });
  const second = f.pool.interject('chat', 'turn-a', { id: 'input', text: 'hello' });
  await tick();
  assert.equal(f.writes.length, 1);
  let settled = false;
  void first.then(() => {
    settled = true;
  });
  const receipt = {
    type: 'crossnode.runtime.control_receipt',
    lease,
    session_id: 'turn-a',
    id: 'input',
    result: { status: 'accepted', delivery: 'current_turn' },
  };
  f.frame({ ...receipt, lease: 'b'.repeat(48) });
  f.frame({ ...receipt, session_id: 'turn-b' });
  await tick();
  assert.equal(settled, false);
  f.frame(receipt);
  assert.equal((await first).status, 'accepted');
  assert.deepEqual(await second, await first);
  await assert.rejects(f.pool.interject('chat', 'turn-a', { id: 'input', text: 'different' }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.equal(dropped, 0);
  assert.equal(f.entry.active.id, 'turn-a');
});

test('attachment controls bind at publication, deduplicate and only roll back a rejected delivery', async () => {
  const f = coordinatorFixture();
  const owners = new Set<string>();
  f.entry.active.bindAttachments = (id: string, ids: string[]) => {
    assert.deepEqual(ids, ['file']);
    owners.add(id);
    return () => owners.delete(id);
  };
  const steer = (id: string, artifact = 'file') => f.pool.interject('chat', 'turn-a', {
    id, text: 'read', artifact_ids: [artifact, artifact],
  });
  const accepted = steer('a'), retry = steer('a'), rejected = steer('b'), lost = steer('c');
  assert.equal(owners.size, 0);
  await tick();
  assert.deepEqual([...owners], ['a', 'b', 'c']);
  assert.equal(f.writes.length, 3);
  await assert.rejects(steer('a', 'other'), { code: 'IDEMPOTENCY_CONFLICT' });
  for (const [id, status] of [['b', 'rejected'], ['a', 'accepted']]) {
    f.frame({ type: 'crossnode.runtime.control_receipt', lease, session_id: 'turn-a', id,
      result: { status, delivery: 'current_turn' } });
  }
  f.pool.settleControls(f.entry, 'turn-a');
  assert.equal((await accepted).status, 'accepted');
  assert.deepEqual(await retry, await accepted);
  assert.equal((await rejected).status, 'rejected');
  assert.equal((await lost).status, 'unknown');
  assert.deepEqual([...owners], ['a', 'c']);
});

test('a turn ending before attachment publication rejects without granting or publishing', async () => {
  const f = coordinatorFixture();
  const input = { id: 'queued', text: 'read', artifact_ids: ['file'] };
  let binds = 0;
  f.entry.active.bindAttachments = () => { binds++; throw new CrossnodeError('GRANT_REVOKED', 'revoked'); };
  const queued = f.pool.interject('chat', 'turn-a', input);
  f.pool.settleControls(f.entry, 'turn-a');
  assert.equal((await queued).status, 'rejected');
  assert.equal(binds, 0);
  const revoked = await f.pool.interject('chat', 'turn-a', { ...input, id: 'revoked' });
  assert.equal(revoked.reason, 'GRANT_REVOKED');
  assert.equal(binds, 1);
  assert.equal(f.writes.length, 0);
});

test('Old workers reject control without publication and revocation is rechecked at publication', async () => {
  const f = coordinatorFixture();
  f.entry.controlVersion = 2;
  assert.equal(
    (await f.pool.interject('chat', 'turn-a', { id: 'old', text: 'hello' })).reason,
    'UNSUPPORTED_RUNTIME_PROTOCOL',
  );
  assert.equal(f.writes.length, 0);
  f.entry.controlVersion = 3;
  let checks = 0;
  f.entry.active.validateInterjection = () => {
    if (++checks === 2) throw new CrossnodeError('GRANT_REVOKED', 'revoked');
  };
  const rejected = await f.pool.interject('chat', 'turn-a', { id: 'revoked', text: 'hello' });
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.reason, 'GRANT_REVOKED');
  assert.equal(checks, 2);
  assert.equal(f.writes.length, 0);
  f.entry.active.validateInterjection = () => {
    throw new CrossnodeError('SCOPE_DENIED', 'no authority');
  };
  assert.equal(
    (await f.pool.interject('chat', 'turn-a', { id: 'denied', text: 'hello' })).reason,
    'SCOPE_DENIED',
  );
  assert.equal(f.writes.length, 0);
});

test(
  'Long interjections retain their complete text within the public input limit',
  { timeout: 4000 },
  async (t) => {
    const f = await inboxFixture(t);
    f.inbox.start();
    const text = '任务'.repeat(50000);
    await f.publish('long', text);
    await until(() => f.frames.some((frame) => frame.id === 'long'));
    assert.equal(f.frames.find((frame) => frame.id === 'long').result.status, 'accepted');
    assert.equal(f.calls[0], text);
  },
);

test('Control timeout is unknown after publication and does not retransmit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = coordinatorFixture();
  const pending = f.pool.interject('chat', 'turn-a', { id: 'lost', text: 'hello' });
  await tick();
  assert.equal(f.writes.length, 1);
  t.mock.timers.tick(15001);
  assert.equal((await pending).status, 'unknown');
  assert.equal(
    (await f.pool.interject('chat', 'turn-a', { id: 'lost', text: 'hello' })).status,
    'unknown',
  );
  assert.equal(f.writes.length, 1);
});

test('Resident inbox remains usable beyond 512 controls and fences retries across turns', { timeout: 12000 }, async t => {
  const f = await inboxFixture(t);
  f.inbox.start();
  for (let start = 0; start < 528; start += 16) {
    // Match the coordinator's serialized publication order.
    for (let offset = 0; offset < 16; offset++) {
      const id = 'message-' + (start + offset);
      await f.publish(id, id);
    }
    await until(() => f.frames.filter(frame => frame.result).length === start + 16);
  }
  assert.equal(f.calls.length, 528);
  assert.ok(f.frames.filter(frame => frame.result).every(frame => frame.result.status === 'accepted'));
  await f.publish('message-0', 'message-0');
  await until(() => f.frames.filter(frame => frame.id === 'message-0').length === 2);
  assert.equal(f.calls.length, 528);

  f.state.target = { ...f.state.target!, id: 'turn-b', signal: new AbortController().signal };
  await f.publish('stale', 'stale turn');
  await until(() => f.frames.some(frame => frame.id === 'stale'));
  assert.equal(f.frames.find(frame => frame.id === 'stale').result.reason, 'NO_ACTIVE_TURN');
  await f.publish('out-of-order', 'old publication', { session_id: 'turn-b', sequence: 1 });
  await until(() => f.frames.some(frame => frame.id === 'out-of-order'));
  assert.equal(f.frames.find(frame => frame.id === 'out-of-order').result.reason, 'CONTROL_OUT_OF_ORDER');
  await f.publish('message-0', 'new turn', { session_id: 'turn-b' });
  await until(() => f.frames.filter(frame => frame.id === 'message-0').length === 3);
  assert.equal(f.frames.filter(frame => frame.id === 'message-0').at(-1).result.status, 'accepted');
  assert.equal(f.calls.at(-1), 'new turn');
});

test('Coordinator retains current-turn unknown receipts beyond 512 settled controls and retires old-turn receipts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = coordinatorFixture();
  const receipt = (id: string, session_id = 'turn-a') => f.frame({
    type: 'crossnode.runtime.control_receipt', lease, session_id, id,
    result: { status: 'accepted', delivery: 'current_turn' },
  });
  const lost = f.pool.interject('chat', 'turn-a', { id: 'lost', text: 'uncertain' });
  await tick();
  t.mock.timers.tick(15001);
  assert.equal((await lost).status, 'unknown');
  for (let index = 0; index < 528; index++) {
    const id = 'message-' + index;
    const pending = f.pool.interject('chat', 'turn-a', { id, text: id });
    await tick();
    receipt(id);
    assert.equal((await pending).status, 'accepted');
  }
  assert.equal((await f.pool.interject('chat', 'turn-a', { id: 'lost', text: 'uncertain' })).status, 'unknown');
  assert.equal(f.writes.length, 529);
  await assert.rejects(f.pool.interject('chat', 'turn-a', { id: 'lost', text: 'changed' }), { code: 'IDEMPOTENCY_CONFLICT' });

  f.entry.active = { id: 'turn-b', signal: new AbortController().signal };
  f.entry.controlCapability = { sessionId: 'turn-b', value: { supported: true } };
  assert.equal((await f.pool.interject('chat', 'turn-a', { id: 'lost', text: 'uncertain' })).reason, 'NO_ACTIVE_TURN');
  const next = f.pool.interject('chat', 'turn-b', { id: 'message-0', text: 'new turn' });
  await tick();
  receipt('message-0', 'turn-a');
  assert.equal(f.entry.controls.get('message-0').pending, true);
  receipt('message-0', 'turn-b');
  assert.equal((await next).status, 'accepted');
  assert.equal(f.writes.length, 530);
});

test('Coordinator backpressure counts pending controls, not completed history', async () => {
  const f = coordinatorFixture();
  const pending = Array.from({ length: 16 }, (_, index) => f.pool.interject('chat', 'turn-a', {
    id: 'pending-' + index, text: 'pending',
  }));
  await tick();
  assert.equal(f.writes.length, 16);
  assert.equal((await f.pool.interject('chat', 'turn-a', { id: 'overflow', text: 'wait' })).reason, 'CONTROL_CAPACITY');
  for (let index = 0; index < 16; index++) f.frame({
    type: 'crossnode.runtime.control_receipt', lease, session_id: 'turn-a', id: 'pending-' + index,
    result: { status: 'accepted', delivery: 'current_turn' },
  });
  await Promise.all(pending);
  const next = f.pool.interject('chat', 'turn-a', { id: 'overflow', text: 'wait' });
  await tick();
  assert.equal(f.writes.length, 17);
  f.frame({ type: 'crossnode.runtime.control_receipt', lease, session_id: 'turn-a', id: 'overflow',
    result: { status: 'accepted', delivery: 'current_turn' } });
  assert.equal((await next).status, 'accepted');
});

test('goal pause control uses a separate native command and never interjects or cancels its parent', {timeout:4000}, async t => {
  const f=await inboxFixture(t);const actions:string[]=[];
  f.state.target!.capability={supported:false,reason:'NO_INTERJECTION'};
  f.state.target!.controlGoal=async action=>{actions.push(action);};f.inbox.start();
  await f.publish('pause-goal','pause',{action:'goal_control',goal_action:'pause'});
  await until(()=>f.frames.some(frame=>frame.id==='pause-goal'));
  assert.equal(f.frames.find(frame=>frame.id==='pause-goal').result.status,'accepted');
  await f.publish('pause-goal','pause',{action:'goal_control',goal_action:'pause'});
  await until(()=>f.frames.filter(frame=>frame.id==='pause-goal').length===2);
  assert.deepEqual(actions,['pause']);assert.deepEqual(f.calls,[]);assert.equal(f.active.signal.aborted,false);
  await f.publish('foreign-goal','clear',{action:'goal_control',goal_action:'clear',session_id:'other'});
  await until(()=>f.frames.some(frame=>frame.id==='foreign-goal'));
  assert.equal(f.frames.find(frame=>frame.id==='foreign-goal').result.status,'rejected');assert.deepEqual(actions,['pause']);
});

test('goal control publication uses the existing receipt channel and reports lost delivery without kill or replay',async()=>{
  const f=coordinatorFixture();f.entry.provider='dsh';f.entry.controlCapability={sessionId:'turn-a',value:{supported:false}};
  const first=f.pool.controlGoal('turn-a','pause','goal-pause');await tick();
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].body.action,'goal_control');assert.equal(f.writes[0].body.goal_action,'pause');
  f.frame({type:'crossnode.runtime.control_receipt',lease,session_id:'turn-a',id:'goal-pause',result:{status:'accepted',delivery:'current_turn'}});
  assert.equal((await first).status,'accepted');assert.equal(f.active.signal.aborted,false);
  assert.equal((await f.pool.controlGoal('turn-a','pause','goal-pause')).status,'accepted');assert.equal(f.writes.length,1);
  const uncertain=f.pool.controlGoal('turn-a','clear','goal-clear');await tick();
  f.pool.settleControls(f.entry,'turn-a');assert.equal((await uncertain).status,'unknown');
  assert.equal(f.writes.length,2);assert.equal(f.active.signal.aborted,false);
});
