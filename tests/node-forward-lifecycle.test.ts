import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import type { Client } from 'ssh2';
import type { ClientChannel } from 'ssh2';
import { Duplex } from 'node:stream';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { SshPool } from '../packages/coordinator/src/ssh-pool.ts';

class Socket extends EventEmitter {
  ended = false;
  pending: Array<(error: Error | null, port: number) => void> = [];
  removed: Array<{ host: string; port: number }> = [];
  forwardIn(_host: string, _port: number, reply: (error: Error | null, port: number) => void) {
    this.pending.push(reply);
  }
  unforwardIn(host: string, port: number, reply: () => void) {
    this.removed.push({ host, port });
    if (this.ended) throw new Error('Synthetic closed connection');
    reply();
  }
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

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  const socket = new Socket();
  const pool = new SshPool(async () => socket as unknown as Client, {
    max_connections: 1,
    channels_per_connection: 4,
  });
  pool.adopt(socket as unknown as Client);
  nodes.live.set('synthetic', socket as unknown as Client);
  (nodes as any).pools.set('synthetic', pool);
  t.after(() => {
    nodes.close();
    db.close();
  });
  return { nodes, socket, pool };
}

test('a synchronous unforward rejection retires its client before an immediate replacement forward', async t => {
  const db=new DatabaseSync(':memory:'),nodes=new Nodes(db),old=new Socket(),replacement=new Socket();
  let opens=0;const pool=new SshPool(async()=>{opens++;return replacement as unknown as Client;},{max_connections:1});
  pool.adopt(old as unknown as Client);nodes.live.set('synthetic',old as unknown as Client);(nodes as any).pools.set('synthetic',pool);
  t.after(()=>{nodes.close();db.close();});
  const opening=nodes.forward('synthetic',41005);await tick();old.pending.shift()!(null,41006);
  const forward=await opening;
  // Socket has become unusable, but ssh2's close notification has not arrived.
  old.ended=true;await forward.close();
  assert.equal(pool.snapshot().connections,0);
  const reopening=nodes.forward('synthetic',41005);await tick();replacement.pending.shift()!(null,41007);
  const resumed=await reopening;assert.equal(opens,1);assert.equal(resumed.remotePort,41007);
  old.emit('close');assert.equal(pool.snapshot().active_channels,1,'a late old close cannot release the replacement');
  await resumed.close();assert.equal(pool.snapshot().active_channels,0);
});
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Reverse forward condition timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/** Matches ssh2's 2 MiB window/high-water mark and delayed write completion. */
class SlowChannel extends Duplex {
  chunks: Buffer[] = [];
  delivered = 0;
  readonly delay: number;
  readonly holdOnEnd: boolean;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(delay = 2, holdOnEnd = false) {
    super({ highWaterMark: 2 * 1024 * 1024, allowHalfOpen: true, autoDestroy: false });
    this.delay = delay;
    this.holdOnEnd = holdOnEnd;
  }
  _read() {}
  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.holdOnEnd && this.writableEnded) return; // Withhold the final SSH window update after local EOF.
      this.chunks.push(Buffer.from(chunk)); this.delivered += chunk.length;
      done();
    }, this.delay);
  }
  _destroy(error: Error | null, done: (error?: Error | null) => void) {
    clearTimeout(this.timer); done(error);
  }
  request() { this.push('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'); this.push(null); }
}

/** Keep the final drain acknowledgement observable until the assertion has
 * inspected it. A 5ms poll cannot reliably see a last write delayed by 2ms. */
class DrainProofChannel extends SlowChannel {
  private reached!:()=>void;
  readonly drainPending=new Promise<void>(resolve=>{this.reached=resolve;});
  private finishDrain?:(error?:Error|null)=>void;
  _final(done:(error?:Error|null)=>void){this.finishDrain=done;this.reached();}
  releaseDrain(){assert.ok(this.finishDrain);const done=this.finishDrain;this.finishDrain=undefined;done();}
}

async function responseFixture(t: TestContext, body: Buffer) {
  const f = setup(t);
  const peers = new Set<import('node:net').Socket>();
  const server = createServer((_request, response) => {
    response.setHeader('Content-Length', body.length);
    response.setHeader('Connection', 'close'); response.end(body);
  });
  server.on('connection', socket => { peers.add(socket); socket.once('close', () => peers.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const opening = f.nodes.forward('synthetic', address.port);
  await tick(); f.socket.pending.shift()!(null, 41006);
  const forward = await opening; t.after(() => forward.close());
  const accept = (channel: SlowChannel) => {
    f.socket.emit('tcp connection', { destIP: '127.0.0.1', destPort: forward.remotePort },
      () => channel as unknown as ClientChannel, () => assert.fail('Expected accepted reverse connection'));
    channel.request();
  };
  return { ...f, server, peers, forward, accept };
}

test('slow reverse SSH writes drain a complete HTTP response larger than six MiB', { timeout: 15000 }, async t => {
  const body = Buffer.alloc(6 * 1024 * 1024 + 123);
  for (let index = 0; index < body.length; index++) body[index] = (index * 73 + (index >>> 9)) & 255;
  const f = await responseFixture(t, body), channel = new DrainProofChannel();
  t.after(() => channel.destroy()); f.accept(channel);
  await channel.drainPending;
  await tick();
  assert.equal(channel.writableEnded,true);assert.equal(channel.writableFinished,false);
  assert.equal(channel.destroyed, false, 'local EOF cannot discard SSH writes that are still draining');
  const finished=new Promise<void>(resolve=>channel.once('finish',resolve));
  channel.releaseDrain();
  await finished;
  const response = Buffer.concat(channel.chunks), end = response.indexOf('\r\n\r\n');
  assert.ok(end > 0);
  assert.match(response.subarray(0, end).toString(), new RegExp('Content-Length: ' + body.length, 'i'));
  const actual = response.subarray(end + 4);
  assert.equal(actual.length, body.length);
  assert.equal(createHash('sha256').update(actual).digest('hex'), createHash('sha256').update(body).digest('hex'));
  channel.destroy(); await f.forward.close();
  assert.equal(f.pool.snapshot().active_channels, 0);
});

test('closing a reverse forward destroys SSH writes left after normal local EOF and releases its lease', { timeout: 15000 }, async t => {
  const f = await responseFixture(t, Buffer.alloc(6 * 1024 * 1024 + 1));
  const channel = new SlowChannel(2, true); t.after(() => channel.destroy()); f.accept(channel);
  await until(() => channel.writableEnded && !channel.writableFinished);
  await tick(); assert.equal(channel.destroyed, false);
  await Promise.all([f.forward.close(), f.forward.close()]);
  await until(() => channel.destroyed);
  assert.equal(channel.writableFinished, false, 'explicit close aborts rather than waiting for a slow peer');
  assert.ok(channel.delivered < 6 * 1024 * 1024 + 1, 'the SSH peer still had response bytes outstanding');
  assert.equal(f.pool.snapshot().active_channels, 0);
  assert.equal(f.socket.removed.length, 1);
});

test('reverse SSH channel errors and connection loss dispose both directions without retaining capacity', { timeout: 15000 }, async t => {
  const f = await responseFixture(t, Buffer.alloc(6 * 1024 * 1024 + 1));
  const errored = new SlowChannel(50); t.after(() => errored.destroy());
  const firstConnection = new Promise<void>(resolve => f.server.once('connection', () => resolve()));
  f.accept(errored); await firstConnection;
  errored.emit('error', new Error('Synthetic SSH stream failure'));
  await until(() => errored.destroyed && f.peers.size === 0);
  const disconnected = new SlowChannel(50); t.after(() => disconnected.destroy());
  const secondConnection = new Promise<void>(resolve => f.server.once('connection', () => resolve()));
  f.accept(disconnected); await secondConnection;
  f.socket.end();
  await until(() => disconnected.destroyed && f.peers.size === 0);
  assert.equal(f.pool.snapshot().active_channels, 0);
});

test('Cancelling a pending reverse forward releases its slot and removes only its late allocated port', async (t) => {
  const { nodes, socket, pool } = setup(t);
  const existing = nodes.forward('synthetic', 1234);
  await tick();
  socket.pending.shift()!(null, 41001);
  const retained = await existing;
  const abort = new AbortController();
  const opening = nodes.forward('synthetic', 1234, 0, { signal: abort.signal });
  await tick();
  assert.equal(pool.snapshot().active_channels, 2);
  const rejected = assert.rejects(opening, { code: 'CANCELLED' });
  abort.abort();
  await rejected;
  assert.equal(pool.snapshot().active_channels, 1);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
  assert.equal(socket.listenerCount('tcp connection'), 1);
  socket.pending.shift()!(null, 41002);
  await tick();
  assert.deepEqual(socket.removed, [{ host: '127.0.0.1', port: 41002 }]);
  assert.equal(socket.listenerCount('tcp connection'), 1);
  assert.equal(pool.snapshot().active_channels, 1);
  await retained.close();
  assert.deepEqual(
    socket.removed.map((value) => value.port),
    [41002, 41001],
  );
  assert.equal(pool.snapshot().active_channels, 0);
});

test('Connection loss settles a pending reverse forward and tolerates a late acknowledgement', async (t) => {
  const { nodes, socket, pool } = setup(t);
  const opening = nodes.forward('synthetic', 1234);
  await tick();
  const rejected = assert.rejects(opening, { code: 'DISCONNECTED' });
  socket.end();
  await rejected;
  socket.pending.shift()!(null, 41003);
  await tick();
  assert.equal(pool.snapshot().active_channels, 0);
  assert.equal(socket.listenerCount('tcp connection'), 0);
});

for (const interruption of ['cancel', 'close'] as const) {
  test(`Reverse forwarding does not publish a successful handle when ${interruption} follows acknowledgement before continuation`, async (t) => {
    const { nodes, socket, pool } = setup(t);
    const abort = new AbortController();
    const opening = nodes.forward('synthetic', 1234, 0, { signal: abort.signal });
    await tick();
    const rejected = assert.rejects(opening, {
      code: interruption === 'cancel' ? 'CANCELLED' : 'DISCONNECTED',
    });
    socket.pending.shift()!(null, 41004);
    if (interruption === 'cancel') abort.abort();
    else socket.end();
    await rejected;
    assert.deepEqual(socket.removed, [{ host: '127.0.0.1', port: 41004 }]);
    assert.equal(socket.listenerCount('tcp connection'), 0);
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
    assert.equal(pool.snapshot().active_channels, 0);
  });
}

test('Normal reverse forwarding closes exactly once and keeps its pooled connection available', async (t) => {
  const { nodes, socket, pool } = setup(t);
  const abort = new AbortController();
  const opening = nodes.forward('synthetic', 1234, 41005, { signal: abort.signal });
  await tick();
  socket.pending.shift()!(null, 41005);
  const forward = await opening;
  assert.equal(forward.remotePort, 41005);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
  assert.equal(socket.listenerCount('tcp connection'), 1);
  await Promise.all([forward.close(), forward.close()]);
  assert.equal(socket.removed.length, 1);
  assert.equal(socket.ended, false);
  assert.equal(socket.listenerCount('tcp connection'), 0);
  assert.equal(pool.snapshot().active_channels, 0);
});

test('A server rejection or synchronous open failure releases capacity without unforwarding another port', async (t) => {
  const { nodes, socket, pool } = setup(t);
  const error = new Error('Synthetic forwarding denial');
  const opening = nodes.forward('synthetic', 1234);
  await tick();
  const rejected = assert.rejects(opening, (value) => value === error);
  socket.pending.shift()!(error, 0);
  await rejected;
  t.mock.method(socket, 'forwardIn', () => {
    throw error;
  });
  await assert.rejects(nodes.forward('synthetic', 1234), (value) => value === error);
  assert.equal(pool.snapshot().active_channels, 0);
  assert.equal(socket.removed.length, 0);
  assert.equal(socket.listenerCount('tcp connection'), 0);
});
