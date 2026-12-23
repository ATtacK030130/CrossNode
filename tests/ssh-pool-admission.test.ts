import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Client } from 'ssh2';
import { SshPool } from '../packages/coordinator/src/ssh-pool.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { DatabaseSync } from 'node:sqlite';

class Socket extends EventEmitter {
  ended = false;
  transfers = 0;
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
  sftp(callback: (error: Error | null, channel: Socket) => void) {
    this.transfers++;
    callback(null, new Socket());
  }
}
const client = (value = new Socket()) => value as unknown as Client;

test('first SFTP acquisition reuses authenticated control capacity without a cold SSH handshake', async (t) => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db);
  let dials = 0;
  const pool = new SshPool(async () => {
    dials++;
    throw Object.assign(new Error('synthetic handshake reset'), { code: 'SSH_CONNECTION_RESET' });
  });
  const socket = new Socket();
  pool.adopt(client(socket), 'control');
  (nodes as any).pools.set('remote', pool);
  t.after(() => {
    pool.close();
    db.close();
  });
  const transfer = await nodes.sftp('remote', { project_id: 'project' });
  assert.equal(dials, 0);
  assert.equal(
    socket.transfers,
    1,
    'the operation is dispatched once on the existing authenticated transport',
  );
  assert.equal(pool.snapshot().active_channels, 1);
  transfer.end();
  assert.equal(pool.snapshot().active_channels, 0);
});

test('Growth fallback preserves round-robin selection and excess waiters take the next free slot without redialling', async (t) => {
  let reject!: (error: Error) => void;
  let dials = 0;
  const pool = new SshPool(
    () => {
      dials++;
      return new Promise((_resolve, no) => {
        reject = no;
      });
    },
    { channels_per_connection: 2 },
  );
  pool.adopt(client(), 'control');
  t.after(() => pool.close());
  const requests = ['a', 'a', 'b'].map((project) =>
    pool.acquire(project, 'bulk').then(
      (lease) => ({ lease, project }),
      (error) => ({ error, project }),
    ),
  );
  const error = Object.assign(new Error('synthetic timeout'), { code: 'SSH_TIMEOUT' });
  reject(error);
  const first = await requests[0], third = await requests[2];
  assert.ok('lease' in first);
  assert.ok('lease' in third);
  assert.equal(pool.snapshot().queued, 1, 'a healthy connection will free a slot, so the request keeps its place');
  first.lease.release();
  const second = await requests[1];
  assert.ok('lease' in second);
  assert.equal(dials, 1, 'fallback never starts a replacement handshake');
  second.lease.release();
  third.lease.release();
});

test('A request that waited out a failed growth reports why the connection could not be opened', async (t) => {
  const error = Object.assign(new Error('synthetic timeout'), { code: 'SSH_TIMEOUT' });
  const pool = new SshPool(async () => { throw error; }, { channels_per_connection: 1, queue_timeout_ms: 1000 });
  pool.adopt(client(), 'control');
  t.after(() => pool.close());
  const active = await pool.acquire('running', 'control');
  await assert.rejects(pool.acquire('waiting', 'control'), (value) => value === error);
  active.release();
});

for (const code of ['SSH_AUTH_FAILED', 'SSH_HOST_KEY_MISMATCH', 'SSH_CONNECT_FAILED']) {
  test(`Pool growth ${code} remains visible when only the reserved control slot is spare`, async (t) => {
    const error = Object.assign(new Error('synthetic rejection'), { code });
    const pool = new SshPool(async () => {
      throw error;
    },{channels_per_connection:2});
    pool.adopt(client(), 'control');
    t.after(() => pool.close());
    const active=await pool.acquire('active-control','control');
    await assert.rejects(pool.acquire('p', 'bulk'), (value) => value === error);
    assert.equal(pool.snapshot().active_channels, 1);
    active.release();
  });
}

test('A full interactive wait queue does not reject an immediately available reserved control slot', async (t) => {
  const pool = new SshPool(async () => client(), {
    max_connections: 1,
    channels_per_connection: 2,
    max_queue: 1,
  });
  pool.adopt(client(), 'control');
  t.after(() => pool.close());
  const terminal = await pool.acquire('terminal', 'interactive');
  const abort = new AbortController();
  const waiting = pool.acquire('waiting-terminal', 'interactive', abort.signal);
  const control = await pool.acquire('control', 'control');
  assert.equal(pool.snapshot().active_channels, 2);
  assert.equal(pool.snapshot().queued, 1);
  await assert.rejects(pool.acquire('overflow', 'control'), { code: 'QUEUE_FULL' });
  control.release();
  abort.abort();
  await assert.rejects(waiting, { code: 'CANCELLED' });
  terminal.release();
});

test('Cancelled waiters are not revived by fallback and a failed growth never replays active work', async (t) => {
  let reject!: (error: Error) => void;
  const pool = new SshPool(
    () =>
      new Promise((_resolve, no) => {
        reject = no;
      }),
    {channels_per_connection:2},
  );
  pool.adopt(client(), 'control');
  t.after(() => pool.close());
  const active = await pool.acquire('running', 'control');
  const abort = new AbortController();
  const cancelled = pool.acquire('cancelled', 'bulk', abort.signal);
  const remaining = pool.acquire('waiting', 'bulk');
  abort.abort();
  await assert.rejects(cancelled, { code: 'CANCELLED' });
  reject(Object.assign(new Error('synthetic reset'), { code: 'ECONNRESET' }));
  const lease = await remaining;
  assert.equal(pool.snapshot().active_channels, 2);
  lease.release();
  active.release();
});
