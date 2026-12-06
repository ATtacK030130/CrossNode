import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { ClientChannel } from 'ssh2';
import { RemoteControlClient } from '../packages/coordinator/src/remote-control-client.ts';
import { ControlFrameDecoder, encodeControlFrame } from '../packages/agent-host/src/remote-control-protocol.ts';

const root = '/home/dev/crossnode', version = '1'.repeat(64);
const hello = { protocol: 1, root, version, epoch: 'fixture-epoch', uid: 1000,
  capabilities: ['inspect', 'start', 'attach', 'stage', 'commit', 'discard', 'request_stop', 'owner', 'unsubscribe', 'write'] };
type Frame = { meta: Record<string, any>; payload: Buffer };
class Channel extends Duplex {
  stderr = new PassThrough();
  frames: Frame[] = [];
  private decoder = new ControlFrameDecoder();
  private handle?: (frame: Frame, channel: Channel) => void;
  private greeting: typeof hello;
  constructor(handle?: (frame: Frame, channel: Channel) => void, greeting: typeof hello & { binding?: string } = hello) {
    super(); this.handle = handle; this.greeting = greeting;
  }
  _read() {}
  _write(bytes: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    try {
      for (const frame of this.decoder.push(bytes)) {
        this.frames.push(frame);
        if (frame.meta.method === 'hello') queueMicrotask(() => this.reply(frame.meta.id, this.greeting));
        else this.handle?.(frame, this);
      }
      callback();
    } catch (error) { callback(error as Error); }
  }
  reply(id: string, result: unknown) { if (!this.destroyed) this.push(encodeControlFrame({ type: 'response', id, ok: true, result })); }
  fail(id: string, code: string, message: string) { this.push(encodeControlFrame({ type: 'response', id, ok: false, error: { code, message } })); }
  event(subscription: string, event: string, payload = Buffer.alloc(0)) {
    this.push(encodeControlFrame({ type: 'event', subscription, event }, payload));
  }
  close() { this.destroy(); }
}
const clientFor = (open: () => Promise<Channel>, extra = {}) => new RemoteControlClient({
  open: async () => await open() as unknown as ClientChannel,
  expectedRoot: root, expectedVersion: version, connectTimeoutMs: 2000, requestTimeoutMs: 2000, ...extra,
});

test('a legacy pressure refusal stays a confirmed rejection without retaining removed resource telemetry',async()=>{
  const memory={observed_at:new Date().toISOString(),total_bytes:2048,available_bytes:600,reserve_bytes:512,
    pending_bytes:0,start_bytes:512,headroom_bytes:88,pressure:'critical',retry_after_ms:2000,source:'linux',cgroup_limited:false};
  const channel=new Channel((frame,connection)=>connection.push(encodeControlFrame({type:'response',id:frame.meta.id,ok:false,
    error:{code:'MEMORY_PRESSURE',message:'private error text',memory}})));
  const client=clientFor(async()=>channel);
  try{await assert.rejects(client.request('start',{}),error=>{
    const value=error as any;assert.equal(value.memory,undefined);assert.equal(value.delivery,'rejected');
    assert.doesNotMatch(value.message,/private error text/);return value.code==='MEMORY_PRESSURE';
  });}finally{client.close();}
});
async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) { if (check()) return; await delay(5); }
  throw Error('Control client fixture timed out.');
}

test('control connection setup is shared while one cancelled borrower leaves another intact', async () => {
  let opens = 0, release!: (channel: Channel) => void;
  const channel = new Channel((frame, connection) => connection.reply(frame.meta.id, { ready: true }));
  const client = clientFor(async () => { opens++; return new Promise(resolve => { release = resolve; }); });
  try {
    const abort = new AbortController();
    const cancelled = assert.rejects(client.connect(abort.signal), { code: 'CANCELLED', delivery: 'not_sent' });
    const connected = client.connect(); abort.abort(); release(channel);
    await cancelled; assert.equal((await connected).epoch, 'fixture-epoch');
    assert.equal(opens, 1); assert.equal(channel.destroyed, false);
    assert.deepEqual(await client.request('inspect', {}), { ready: true });
    assert.equal(channel.frames.filter(frame => frame.meta.method === 'hello').length, 1);
  } finally { client.close(); }
});

test('lost mutation reply is unknown and reconnect never resends the request', async () => {
  const channels: Channel[] = [];
  const client = clientFor(async () => {
    const channel = new Channel((frame, connection) => {
      if (frame.meta.method === 'start') connection.close();
      else connection.reply(frame.meta.id, { alive: true });
    }); channels.push(channel); return channel;
  });
  try {
    await assert.rejects(client.request('start', { record: 'synthetic' }), { code: 'DISCONNECTED', delivery: 'unknown' });
    await client.connect(); assert.deepEqual(await client.request('owner', {}), { alive: true });
    assert.equal(channels.length, 2);
    assert.equal(channels.flatMap(channel => channel.frames).filter(frame => frame.meta.method === 'start').length, 1);
  } finally { client.close(); }
});

test('an internal hello deadline is a reconnectable transport failure rather than user cancellation',async()=>{
  const silent=new Channel();silent.reply=()=>{};
  const healthy=new Channel((frame,connection)=>connection.reply(frame.meta.id,{alive:true}));
  let opens=0;
  const client=clientFor(async()=>++opens===1?silent:healthy,{connectTimeoutMs:40});
  try{
    await assert.rejects(client.connect(),{code:'DISCONNECTED',delivery:'unknown'});
    assert.equal(silent.destroyed,true);
    assert.equal((await client.connect()).epoch,'fixture-epoch');
    assert.deepEqual(await client.request('owner',{}),{alive:true});
    assert.deepEqual(silent.frames.map(frame=>frame.meta.method),['hello']);
    assert.deepEqual(healthy.frames.map(frame=>frame.meta.method),['hello','owner']);
    assert.equal(opens,2,'recovery opens only a transport; no worker or command is replayed');
  }finally{client.close();}
});

test('optional component verification uses only an existing capable connection',async()=>{
  let opens=0;
  const channel=new Channel((frame,connection)=>connection.reply(frame.meta.id,{directory:root}),
    {...hello,capabilities:[...hello.capabilities,'verify_bundle']});
  const client=clientFor(async()=>{opens++;return channel;});
  try{
    assert.equal(await client.verifyBundle({roots:[root]}),undefined);assert.equal(opens,0);
    await client.connect();
    assert.deepEqual(await client.verifyBundle({roots:[root]}),{directory:root});
    assert.equal(opens,1);assert.deepEqual(channel.frames.map(f=>f.meta.method),['hello','verify_bundle']);
    client.disconnect();assert.equal(await client.verifyBundle({roots:[root]}),undefined);assert.equal(opens,1);
  }finally{client.close();}
  const oldChannel=new Channel(),old=clientFor(async()=>oldChannel);
  try{await old.connect();assert.equal(await old.verifyBundle({}),undefined);assert.deepEqual(oldChannel.frames.map(f=>f.meta.method),['hello']);}
  finally{old.close();}
});

test('a lost component verification reply never opens a replacement connection or sends a mutation',async()=>{
  const channel=new Channel(undefined,{...hello,capabilities:[...hello.capabilities,'verify_bundle']});let opens=0;
  const client=clientFor(async()=>{opens++;return channel;},{requestTimeoutMs:30});
  try{await client.connect();await assert.rejects(client.verifyBundle({}),{code:'DISCONNECTED',delivery:'unknown'});
    assert.equal(opens,1);assert.deepEqual(channel.frames.map(f=>f.meta.method),['hello','verify_bundle']);
  }finally{client.close();}
});

test('cancelling one request does not interrupt another or expose late/foreign error text', async () => {
  const channel = new Channel(); const client = clientFor(async () => channel);
  try {
    await client.connect();
    const abort = new AbortController();
    const first = assert.rejects(client.request('inspect', { n: 1 }, abort.signal), { code: 'CANCELLED', delivery: 'unknown' });
    const second = client.request('owner', { n: 2 });
    await until(() => channel.frames.length === 3); abort.abort(); await first;
    const cancelledId = channel.frames[1].meta.id, ownerId = channel.frames[2].meta.id;
    channel.reply(cancelledId, { ignored: true }); channel.reply(ownerId, { alive: true });
    assert.deepEqual(await second, { alive: true }); assert.equal(channel.destroyed, false);
    const rejected = client.request('start', {});
    await until(() => channel.frames.length === 4);
    channel.fail(channel.frames[3].meta.id, 'RUNTIME_OWNER_UNVERIFIED', 'SECRET_TOKEN=abc /home/private');
    await assert.rejects(rejected, error => {
      assert.equal((error as any).code, 'RUNTIME_OWNER_UNVERIFIED');
      assert.equal((error as any).delivery, 'rejected');
      assert.doesNotMatch(String(error), /SECRET_TOKEN|home\/private/); return true;
    });
  } finally { client.close(); }
});

test('staging streams bounded original bytes and does not commit a command', async () => {
  const channel = new Channel((frame, connection) => {
    if (frame.meta.type === 'finish') connection.reply(frame.meta.id, { stage_id: 'owned-stage' });
  });
  const client = clientFor(async () => channel);
  try {
    const files = ['session.token', 'session.bridge.json', 'session.mcp.json', 'runtime-command.json'].map((name, index) => ({
      name, bytes: index === 3 ? Buffer.from('中文🙂'.repeat(60000)) : Buffer.from('synthetic-' + index),
    }));
    assert.deepEqual(await client.stage({ lease_sha256: 'a'.repeat(64) }, files), { stage_id: 'owned-stage' });
    const chunks = channel.frames.filter(frame => frame.meta.type === 'chunk');
    assert.ok(chunks.length > 5);
    assert.ok(chunks.every(frame => frame.payload.length <= 64 * 1024));
    for (let index = 0; index < files.length; index++) {
      const matching = chunks.filter(frame => frame.meta.index === index);
      let offset = 0;
      for (const frame of matching) { assert.equal(frame.meta.offset, offset); offset += frame.payload.length; }
      assert.deepEqual(Buffer.concat(matching.map(frame => frame.payload)), files[index].bytes);
    }
    assert.equal(channel.frames.filter(frame => frame.meta.method === 'commit').length, 0);
    assert.equal(channel.frames.filter(frame => frame.meta.type === 'finish').length, 1);
  } finally { client.close(); }
});

test('a failed staging stream neither sends commit nor reconnects and replays its bytes', async () => {
  let opens = 0;
  const channel = new Channel((frame, connection) => { if (frame.meta.type === 'chunk') connection.close(); });
  const client = clientFor(async () => { opens++; return channel; });
  try {
    await assert.rejects(client.stage({}, [{ name: 'input', bytes: Buffer.alloc(128 * 1024) }]), { code: 'DISCONNECTED' });
    assert.equal(opens, 1);
    assert.equal(channel.frames.some(frame => frame.meta.type === 'finish' || frame.meta.method === 'commit'), false);
  } finally { client.close(); }
});

test('subscriptions isolate callback failure and disposal without closing other conversations', async () => {
  const events: string[] = [], errors: string[] = [];
  const channel = new Channel((frame, connection) => connection.reply(frame.meta.id, {}));
  const client = clientFor(async () => channel);
  try {
    await client.connect();
    client.subscribe('first', { data() { throw Error('Projection could not commit'); }, end() {}, error(error) { errors.push(error.message); } });
    const dispose = client.subscribe('second', { data(data) { events.push(data.toString()); }, end() {}, error() {} });
    channel.event('first', 'data', Buffer.from('frame-1'));
    channel.event('second', 'data', Buffer.from('frame-2'));
    await until(() => events.length === 1 && errors.length === 1);
    assert.equal(events[0], 'frame-2'); assert.equal(channel.destroyed, false);
    assert.equal(channel.frames.filter(frame => frame.meta.method === 'unsubscribe' && frame.meta.params.subscription === 'first').length, 1);
    dispose(); channel.event('second', 'data', Buffer.from('late'));
    await delay(10); assert.deepEqual(events, ['frame-2']);
    assert.equal(channel.frames.some(frame => frame.meta.method === 'request_stop'), false);
  } finally { client.close(); }
});

test('identity mismatch and missing method capability fail before any mutating dispatch', async () => {
  for (const greeting of [{ ...hello, root: '/other' }, { ...hello, protocol: 2 }, { ...hello, capabilities: [] }]) {
    const channel = new Channel(undefined, greeting), client = clientFor(async () => channel);
    try {
      await assert.rejects(client.request('start', {}), { code: 'REMOTE_CONTROL_UNSUPPORTED', delivery: 'not_sent' });
      assert.equal(channel.frames.filter(frame => frame.meta.method === 'start').length, 0);
    } finally { client.close(); }
  }
});

test('client shutdown detaches its transport without signalling any remote worker', async () => {
  const channel = new Channel(); let disconnected = 0;
  const client = clientFor(async () => channel);
  client.onDisconnect(() => { disconnected++; });
  await client.connect(); client.close();
  assert.equal(channel.destroyed, true); assert.equal(disconnected, 1);
  assert.deepEqual(channel.frames.map(frame => frame.meta.method), ['hello']);
  await assert.rejects(client.connect(), { code: 'DISCONNECTED', delivery: 'not_sent' });
});

test('late SSH acknowledgement after permanent shutdown closes the unused proxy', async () => {
  let release!: (channel: Channel) => void;
  const client = clientFor(async () => new Promise(resolve => { release = resolve; }));
  const connection = assert.rejects(client.connect(), { code: 'DISCONNECTED', delivery: 'not_sent' });
  client.close(); const late = new Channel(); release(late); await connection;
  assert.equal(late.destroyed, true); assert.equal(late.frames.length, 0);
});

test('an early staging acknowledgement cannot make incomplete bytes eligible for commit', async () => {
  const channel = new Channel((frame, connection) => {
    if (frame.meta.method === 'stage') connection.reply(frame.meta.id, { stage_id: 'too-early' });
    else if (frame.meta.method === 'discard') connection.reply(frame.meta.id, {});
  });
  const client = clientFor(async () => channel);
  try {
    await assert.rejects(client.stage({}, [{ name: 'input', bytes: 'not-yet-staged' }]), { code: 'REMOTE_CONTROL_PROTOCOL_ERROR' });
    assert.equal(channel.frames.some(frame => frame.meta.method === 'commit'), false);
    assert.equal(channel.frames.some(frame => frame.meta.method === 'discard'), true);
  } finally { client.close(); }
});

test('bounded control file payload remains binary rather than entering JSON metadata', async () => {
  const bytes = Buffer.from('审批🙂'.repeat(40000));
  const channel = new Channel((frame, connection) => {
    assert.equal(frame.meta.method, 'write');
    assert.deepEqual(frame.meta.params, { name: 'runtime-approval.json' });
    assert.deepEqual(frame.payload, bytes); connection.reply(frame.meta.id, { written: true });
  });
  const client = clientFor(async () => channel);
  try {
    assert.deepEqual(await client.request('write', { name: 'runtime-approval.json' }, undefined, bytes), { written: true });
    assert.equal(channel.frames.filter(frame => frame.meta.method === 'write').length, 1);
  } finally { client.close(); }
});

test('transport activity advances while a large event is still arriving in partial frames', async t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const channel = new Channel();
  const client = clientFor(async () => channel);
  const received: Buffer[] = [];
  try {
    await client.connect();
    assert.equal(client.lastReceivedAt, 100);
    client.subscribe('large', { data: payload => { received.push(payload); }, end() {}, error() {} });
    const payload = Buffer.alloc(1024 * 1024, 65);
    const frame = encodeControlFrame({ type: 'event', subscription: 'large', event: 'data' }, payload);
    now = 4100; channel.push(frame.subarray(0, 8));
    assert.equal(client.lastReceivedAt, 4100); assert.equal(received.length, 0);
    now = 8100; channel.push(frame.subarray(8, 65536));
    assert.equal(client.lastReceivedAt, 8100); assert.equal(received.length, 0);
    now = 12100; channel.push(frame.subarray(65536, 131072));
    assert.equal(client.lastReceivedAt, 12100); assert.equal(received.length, 0);
    now = 16100; channel.push(frame.subarray(131072));
    assert.equal(client.lastReceivedAt, 16100); assert.deepEqual(received, [payload]);
  } finally { client.close(); }
});

test('node configuration binding must match before a shared service can receive a mutation', async () => {
  const expectedBinding = 'sha256:' + 'a'.repeat(64);
  for (const binding of [undefined, 'sha256:' + 'b'.repeat(64), expectedBinding]) {
    const channel = new Channel((frame, connection) => connection.reply(frame.meta.id, { started: true }), { ...hello, binding });
    const client = clientFor(async () => channel, { expectedBinding });
    try {
      if (binding === expectedBinding) assert.deepEqual(await client.request('start', {}), { started: true });
      else {
        await assert.rejects(client.request('start', {}), { code: 'REMOTE_CONTROL_UNSUPPORTED', delivery: 'not_sent' });
        assert.equal(channel.frames.filter(frame => frame.meta.method === 'start').length, 0);
      }
    } finally { client.close(); }
  }
});
