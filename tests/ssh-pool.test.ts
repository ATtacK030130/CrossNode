import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Client } from 'ssh2';
import { SshPool } from '../packages/coordinator/src/ssh-pool.ts';

class Socket extends EventEmitter {
  ended = false;
  end() {
    if (!this.ended) {
      this.ended = true;
      this.emit('close');
    }
    return this;
  }
  destroy() {
    return this.end();
  }
}
const client = () => new Socket() as unknown as Client;
const tick = () => new Promise<void>((r) => setImmediate(r));

test('an unresponsive observer transport drains without killing other active work or reviving on reap', async t => {
  let opens = 0;
  const pool = new SshPool(async () => { opens++; return client(); }, { max_connections: 2 });
  t.after(() => pool.close());
  const first = client(); pool.adopt(first);
  const observer = await pool.acquire('chat'), other = await pool.acquire('other-task');
  assert.equal(observer.client, first); assert.equal(other.client, first);
  assert.equal(pool.retireUnresponsive(first), true);
  (pool as any).reap();
  const replacement = await pool.acquire('reconnect');
  assert.notEqual(replacement.client, first);
  assert.equal(opens, 1);
  observer.release();
  assert.equal((first as unknown as Socket).ended, false, 'another owned channel is still active');
  other.release();
  assert.equal((first as unknown as Socket).ended, true);
  assert.equal(pool.snapshot().connections, 1);
  replacement.release();
});

test('unresponsive retirement respects a single-connection ceiling and redials after the last lease releases', async t => {
  let opens = 0;
  const pool = new SshPool(async () => { opens++; return client(); }, { max_connections: 1 });
  t.after(() => pool.close());
  const first = client(); pool.adopt(first);
  const observer = await pool.acquire('chat');
  pool.retireUnresponsive(first);
  const reconnect = pool.acquire('reattach');
  await tick();
  assert.equal(opens, 0, 'a draining active connection retains its bounded pool slot');
  observer.release();
  const next = await reconnect;
  assert.equal(opens, 1); assert.notEqual(next.client, first);
  assert.equal(pool.snapshot().connections, 1);
  next.release();
});

test('startup control and bulk share authenticated capacity and active work cannot be idle-reaped',async t=>{
  let opens=0;
  const pool=new SshPool(async()=>{opens++;return client();},{min_idle:0,idle_timeout_ms:1000});
  t.after(()=>pool.close());
  const existing=client();pool.adopt(existing,'control');
  const runtime=await pool.acquire('project','control'),files=await pool.acquire('project','bulk');
  assert.equal(runtime.client,existing);assert.equal(files.client,existing);assert.equal(opens,0);
  assert.equal(pool.snapshot().active_channels,2);
  (pool as any).entries[0].idle=-10000;(pool as any).reap();
  assert.equal((existing as unknown as Socket).ended,false);
  files.release();(pool as any).entries[0].idle=-10000;(pool as any).reap();
  assert.equal((existing as unknown as Socket).ended,false,'the active control lease survives bulk completion');
  runtime.release();runtime.release();
  assert.equal(pool.snapshot().active_channels,0,'lease release remains idempotent');
  (pool as any).entries[0].idle=-10000;(pool as any).reap();
  assert.equal((existing as unknown as Socket).ended,true,'only a fully idle transport can retire');
});

test('bulk growth leaves a control slot immediately usable without waiting for the cold handshake',async t=>{
  let finish!:(value:Client)=>void,opens=0;
  const pool=new SshPool(()=>{opens++;return new Promise(resolve=>{finish=resolve;});},
    {max_connections:2,channels_per_connection:2});
  t.after(()=>pool.close());
  const existing=client();pool.adopt(existing,'control');
  const first=await pool.acquire('first-bulk','bulk');
  assert.equal(first.client,existing);assert.equal(opens,0);
  const growing=pool.acquire('second-bulk','bulk');
  assert.equal(opens,1);assert.equal(pool.snapshot().opening,1);
  let controlReady=false;
  const control=pool.acquire('control','control').then(lease=>{controlReady=true;return lease;});
  await tick();
  assert.equal(controlReady,true,'an earlier bulk waiter cannot head-block its reserved control slot');
  const command=await control;assert.equal(command.client,existing);
  const bulkSocket=client();finish(bulkSocket);const second=await growing;
  assert.equal(second.client,bulkSocket);assert.equal(pool.snapshot().connections,2);
  assert.equal(opens,1);
  second.release();command.release();first.release();
});

test('long-lived interactive work retains its own connection while short bulk borrows control',async t=>{
  let opens=0;
  const pool=new SshPool(async()=>{opens++;return client();},{max_connections:3,channels_per_connection:2});
  t.after(()=>pool.close());const existing=client();pool.adopt(existing,'control');
  const terminal=await pool.acquire('terminal','interactive');
  assert.equal(opens,1);assert.notEqual(terminal.client,existing);
  const files=await pool.acquire('project','bulk'),control=await pool.acquire('project','control');
  assert.equal(files.client,existing);assert.equal(control.client,existing);
  assert.equal(opens,1,'short startup operations do not dial a third transport');
  assert.deepEqual(pool.snapshot().lanes,{control:1,bulk:0,interactive:1,controller:0,data:0});
  terminal.release();files.release();control.release();
});

test('terminals use spare room first and open another connection before filling the shared one',async t=>{
  let opens=0;
  const pool=new SshPool(async()=>{opens++;return client();});
  t.after(()=>pool.close());const existing=client();pool.adopt(existing,'control');
  const terminals=[];
  for(let i=0;i<6;i++)terminals.push(await pool.acquire('terminal','interactive'));
  assert.ok(terminals.every(lease=>lease.client===existing));assert.equal(opens,0);
  const next=await pool.acquire('terminal','interactive');
  assert.equal(opens,1);assert.notEqual(next.client,existing);
  const files=await pool.acquire('project','bulk'),command=await pool.acquire('project','control');
  assert.equal(files.client,existing);assert.equal(command.client,existing);assert.equal(opens,1);
  for(const lease of [...terminals,next,command,files])lease.release();
});

test('an active controller does not count as the connection kept ready for ordinary work',async t=>{
  let opens=0;
  const pool=new SshPool(async()=>{opens++;return client();},{idle_timeout_ms:1000});
  t.after(()=>pool.close());pool.adopt(client());
  const controller=await pool.acquire('cloud-control','controller'),command=await pool.acquire('project','control');
  assert.equal(opens,1);command.release();
  for(const entry of (pool as any).entries)entry.idle=-10000;
  (pool as any).reap();
  assert.equal(pool.snapshot().connections,2,'the idle ordinary connection stays');
  const next=await pool.acquire('project','control');
  assert.equal(next.client,command.client);assert.equal(opens,1,'no new login after an idle spell');
  next.release();controller.release();
  for(const entry of (pool as any).entries)entry.idle=-10000;
  (pool as any).reap();
  assert.deepEqual(pool.snapshot().lanes,{control:1,bulk:0,interactive:0,controller:0,data:0},'an unused controller goes first');
});

test('mixed control and bulk waiters rotate projects fairly without growth at the connection ceiling',async t=>{
  let opens=0;
  const pool=new SshPool(async()=>{opens++;return client();},{max_connections:1,channels_per_connection:1});
  t.after(()=>pool.close());pool.adopt(client());
  const occupied=await pool.acquire('initial','control'),order:string[]=[],leases:Array<{release:()=>void}>=[];
  const waiting=([
    ['a','bulk'],['a','control'],['b','control'],['b','bulk'],['c','bulk'],['c','control'],
  ] as const).map(([project,lane])=>pool.acquire(project,lane).then(lease=>{order.push(project);leases.push(lease);}));
  occupied.release();await tick();
  while(leases.length){leases.shift()!.release();await tick();}
  await Promise.all(waiting);
  assert.deepEqual(order.slice(0,3),['a','b','c']);assert.equal(opens,0);
});

test('losing a shared transport does not replay admitted control or bulk operations',async t=>{
  let opens=0,admissions=0;
  const pool=new SshPool(async()=>{opens++;return client();});
  t.after(()=>pool.close());const existing=client();pool.adopt(existing,'control');
  const first=await pool.acquire('project','control').then(lease=>{admissions++;return lease;});
  const second=await pool.acquire('project','bulk').then(lease=>{admissions++;return lease;});
  existing.destroy();await tick();
  assert.equal(opens,0);assert.equal(admissions,2);assert.equal(pool.snapshot().connections,0);
  first.release();second.release();
  const explicit=await pool.acquire('later-explicit-request','control');
  assert.equal(opens,1);assert.equal(admissions,2);explicit.release();
});

test('SSH pool grows on demand, caps handshakes and channels, then fairly rotates three projects', async (t) => {
  let opens = 0;
  const pool = new SshPool(
    async () => {
      opens++;
      return client();
    },
    { max_connections: 2, channels_per_connection: 1 },
  );
  t.after(() => pool.close());
  const first = client();
  pool.adopt(first);
  assert.equal(opens, 0);
  const a = await pool.acquire('a'),
    b = await pool.acquire('b');
  assert.equal(opens, 1);
  assert.equal(pool.snapshot().connections, 2);
  const order: string[] = [],
    leases: Array<{ release: () => void }> = [];
  const pending = ['a', 'a', 'b', 'b', 'c', 'c'].map((project) =>
    pool.acquire(project).then((lease) => {
      order.push(project);
      leases.push(lease);
    }),
  );
  assert.equal(pool.snapshot().queued, 6);
  a.release();
  b.release();
  await tick();
  while (leases.length) {
    leases.shift()!.release();
    await tick();
  }
  await Promise.all(pending);
  assert.deepEqual(order.slice(0, 3), ['c', 'a', 'b']);
  assert.equal(opens, 1);
});

test('SSH pool includes unfinished handshakes in ceiling and drains a reduced ceiling without killing work', async (t) => {
  let finish!: (c: Client) => void;
  const pool = new SshPool(
    () =>
      new Promise((r) => {
        finish = r;
      }),
    { max_connections: 2, channels_per_connection: 1 },
  );
  t.after(() => pool.close());
  const initial = client();
  pool.adopt(initial);
  const running = await pool.acquire('a');
  const waiting = pool.acquire('b');
  assert.equal(pool.snapshot().opening, 1);
  pool.configure({ ...pool.policy, max_connections: 1 });
  const extra = client();
  finish(extra);
  await tick();
  assert.equal((extra as unknown as Socket).ended, true);
  assert.equal((initial as unknown as Socket).ended, false);
  assert.equal(pool.snapshot().connections, 1);
  running.release();
  const next = await waiting;
  next.release();
});

test('SSH pool abort, queue bounds, timeout, and close do not dispatch cancelled work', async (t) => {
  const pool = new SshPool(async () => client(), {
    max_connections: 1,
    channels_per_connection: 1,
    max_queue: 1,
    queue_timeout_ms: 1000,
  });
  t.after(() => pool.close());
  pool.adopt(client());
  const active = await pool.acquire(),
    abort = new AbortController();
  const cancelled = pool.acquire('cancel', 'control', abort.signal);
  await assert.rejects(pool.acquire('full'), { code: 'QUEUE_FULL' });
  abort.abort();
  await assert.rejects(cancelled, { code: 'CANCELLED' });
  await assert.rejects(pool.acquire('timeout'), { code: 'POOL_TIMEOUT' });
  const closed = pool.acquire('closed');
  pool.close();
  await assert.rejects(closed, { code: 'DISCONNECTED' });
  active.release();
  assert.equal(pool.snapshot().queued, 0);
});

test('SSH pool shrinks idle sockets and isolates a lost connection', async (t) => {
  const pool = new SshPool(async () => client(), {
    min_idle: 1,
    max_connections: 3,
    channels_per_connection: 1,
    idle_timeout_ms: 1000,
  });
  t.after(() => pool.close());
  const initial = client();
  pool.adopt(initial);
  const a = await pool.acquire('a'),
    b = await pool.acquire('b'),
    c = await pool.acquire('c');
  a.client.destroy();
  assert.equal(pool.snapshot().connections, 2);
  b.release();
  c.release();
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal(pool.snapshot().connections, 1);
  const survivor = await pool.acquire('d');
  survivor.release();
});

test('SSH pool lowering a live ceiling retires excess sockets only after channel release', async (t) => {
  const pool = new SshPool(async () => client(), {
    max_connections: 3,
    channels_per_connection: 1,
  });
  t.after(() => pool.close());
  pool.adopt(client());
  const leases = await Promise.all(['a', 'b', 'c'].map((p) => pool.acquire(p)));
  pool.configure({ ...pool.policy, max_connections: 1 });
  assert.equal(pool.snapshot().connections, 3);
  assert.ok(leases.every((l) => !(l.client as unknown as Socket).ended));
  leases.forEach((l) => l.release());
  assert.equal(pool.snapshot().connections, 1);
});

test('A failed SSH handshake reports failure once without replaying work; late sockets after close are destroyed', async () => {
  let count = 0;
  const pool = new SshPool(async () => {
    count++;
    throw Object.assign(new Error('fixture'), { code: 'SSH_AUTH_FAILED' });
  });
  await assert.rejects(pool.acquire(), { code: 'SSH_AUTH_FAILED' });
  assert.equal(count, 1);
  pool.close();
  let finish!: (c: Client) => void;
  const late = new SshPool(() => new Promise((r) => (finish = r)));
  const request = late.acquire();
  late.close();
  await assert.rejects(request, { code: 'DISCONNECTED' });
  const socket = client();
  finish(socket);
  await tick();
  assert.equal((socket as unknown as Socket).ended, true);
});

test('persistent controller and project data stay on separate reusable transports at the ceiling', async t => {
  let opens=0;
  const pool=new SshPool(async()=>{opens++;return client();},{max_connections:2,channels_per_connection:4});
  t.after(()=>pool.close());const initial=client();pool.adopt(initial);
  const controller=await pool.acquire('cloud-control','controller');
  assert.equal(controller.client,initial,'the idle authenticated transport can become the controller');
  const data=await pool.acquire('project-one','data');
  assert.notEqual(data.client,controller.client);assert.equal(opens,1);
  const anotherControl=await pool.acquire('second-observer','controller');
  const anotherData=await pool.acquire('project-two','data');
  const legacy=await pool.acquire('legacy-command','control');
  const bulk=await pool.acquire('file-transfer','bulk');
  assert.equal(anotherControl.client,controller.client);
  assert.equal(anotherData.client,data.client);assert.equal(legacy.client,data.client);assert.equal(bulk.client,data.client);
  assert.equal(opens,1,'new conversations and tools reuse their matching transport');
  data.release();anotherData.release();legacy.release();bulk.release();
  const nextData=await pool.acquire('later-chat','data');assert.equal(nextData.client,data.client);assert.equal(opens,1);
  nextData.release();anotherControl.release();controller.release();
});

test('data acquired first cannot admit a controller on its active transport', async t => {
  const pool=new SshPool(async()=>client(),{max_connections:2});t.after(()=>pool.close());
  pool.adopt(client());const data=await pool.acquire('project','data');
  const controller=await pool.acquire('cloud-control','controller');
  assert.notEqual(controller.client,data.client);
  assert.equal(pool.snapshot().lanes.data,1);assert.equal(pool.snapshot().lanes.controller,1);
  data.release();controller.release();
});

test('a one-connection limit reports role incompatibility promptly and can reassign only idle transports', async t => {
  let opens=0;const pool=new SshPool(async()=>{opens++;return client();},{max_connections:1});t.after(()=>pool.close());
  const initial=client();pool.adopt(initial);const controller=await pool.acquire('cloud-control','controller');
  await assert.rejects(pool.acquire('tools','data'),{code:'SSH_POOL_ROLE_CAPACITY'});
  assert.equal(pool.snapshot().queued,0);assert.equal(opens,0);
  controller.release();
  const data=await pool.acquire('tools','data');
  assert.equal(data.client,initial);assert.equal(opens,0,'a role without active owners can be reassigned at the cap');
  await assert.rejects(pool.acquire('cloud-control','controller'),{code:'SSH_POOL_ROLE_CAPACITY'});
  data.release();const repurposed=await pool.acquire('cloud-control','controller');
  assert.equal(repurposed.client,data.client);assert.equal(opens,0);repurposed.release();
});

test('data loss and cancelled data admission cannot close or replay a controller lease', async t => {
  const pool=new SshPool(async()=>client(),{max_connections:2,channels_per_connection:1});t.after(()=>pool.close());
  pool.adopt(client());const controller=await pool.acquire('controller','controller'),data=await pool.acquire('tools','data');
  const abort=new AbortController(),cancelled=pool.acquire('cancelled-tools','data',abort.signal);
  abort.abort();await assert.rejects(cancelled,{code:'CANCELLED'});
  data.client.destroy();data.release();
  assert.equal((controller.client as unknown as Socket).ended,false);
  const resumed=await pool.acquire('tools','data');assert.notEqual(resumed.client,controller.client);
  assert.notEqual(resumed.client,data.client);assert.equal(pool.snapshot().active_channels,2);
  resumed.release();controller.release();
});

test('a data connection error fences reuse before close without killing active controller or data leases', async t => {
  const pool=new SshPool(async()=>client(),{max_connections:3});t.after(()=>pool.close());
  pool.adopt(client());const controller=await pool.acquire('controller','controller'),data=await pool.acquire('tools','data');
  data.client.emit('error',Object.assign(new Error('fixture connection reset'),{code:'ECONNRESET'}));
  assert.equal((data.client as unknown as Socket).ended,false,'an existing lease retains its owned cleanup');
  const replacement=await pool.acquire('rebind-before-close','data');
  assert.notEqual(replacement.client,data.client);assert.notEqual(replacement.client,controller.client);
  assert.equal((controller.client as unknown as Socket).ended,false);
  data.release();assert.equal((data.client as unknown as Socket).ended,true);
  assert.equal(pool.snapshot().active_channels,2);
  replacement.release();controller.release();
});
