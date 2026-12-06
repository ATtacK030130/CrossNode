import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { SFTPWrapper } from 'ssh2';
import { SessionImageOutputs } from '../packages/coordinator/src/session-image-output.ts';
import { Artifacts } from '../packages/coordinator/src/artifacts.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import type { AssistantOutputImage } from '../packages/contracts/src/assistant-output.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBdUAAAAASUVORK5CYII=', 'base64');
const source = {
  filename: 'crossnode-output-' + '2'.repeat(32) + '.png',
  mime_type: 'image/png', bytes: png.length,
  sha256: 'sha256:' + createHash('sha256').update(png).digest('hex'),
};
async function fixture(t: import('node:test').TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-image-review-'));
  const db = new DatabaseSync(':memory:');
  t.after(async () => { db.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const host = { config: { state_dir: path.join(directory, 'state'), workspace: { id: 'project' } } } as Host;
  return { directory, host, artifacts: new Artifacts(db), updates: [] as AssistantOutputImage[] };
}

test('review: a redirected remote runtime directory cannot import an image from another session', async t => {
  const f = await fixture(t);
  let reads = 0, ends = 0;
  const client = {
    realpath(name: string, done: (error: unknown, name: string) => void) {
      done(null, name === '/owned/session-a' ? '/owned/session-b' : name);
    },
    lstat(_name: string, done: (error: unknown, stats: unknown) => void) {
      done(null, { isFile: () => true, isSymbolicLink: () => false, size: png.length });
    },
    createReadStream() { reads++; return Readable.from([png]); },
    unlink(_name: string, done: (error?: unknown) => void) { done(); },
    end() { ends++; },
  };
  const nodes = { config: () => ({}), sftp: async () => client as unknown as SFTPWrapper } as unknown as Nodes;
  const receiver = new SessionImageOutputs({ ...f, nodes, nodeId: 'remote', directory: '/owned/session-a',
    signal: new AbortController().signal, publish: image => f.updates.push(image) });
  receiver.accept({ id: 'foreign', status: 'completed', source });
  await receiver.finish('completed');
  assert.equal(f.updates.at(-1)?.status, 'unavailable');
  assert.equal(reads, 0);
  assert.ok(ends >= 1);
  assert.equal(f.artifacts.list('project').length, 0);
});

test('Windows SFTP realpaths accept drive case and separators while rejecting redirected directories', async t => {
  const f = await fixture(t);
  const directory = 'C:/Users/Agent/.crossnode/session-1';
  let redirected = false, reads = 0;
  const stat = { isFile: () => true, isSymbolicLink: () => false, size: png.length, mtime: 10, uid: 1 };
  const client = {
    realpath(name: string, done: (error: unknown, value: string) => void) {
      const canonical = name.toLowerCase().includes(source.filename) ? '/c:/users/agent/.crossnode/session-1/' + source.filename
        : redirected ? '/c:/users/agent/.crossnode/other' : '/c:/users/agent/.crossnode/session-1';
      done(null, canonical);
    },
    lstat(_name: string, done: (error: unknown, value: unknown) => void) { done(null, stat); },
    open(_name: string, _mode: string, done: (error: unknown, value: Buffer) => void) { done(null, Buffer.from('handle')); },
    fstat(_handle: Buffer, done: (error: unknown, value: unknown) => void) { done(null, stat); },
    close(_handle: Buffer, done: (error?: unknown) => void) { done(); },
    createReadStream() { reads++; return Readable.from([png]); },
    unlink(_name: string, done: (error?: unknown) => void) { done(); },
    end() {},
  };
  const nodes = { config: () => ({remote_platform: 'windows'}), sftp: async () => client as unknown as SFTPWrapper } as unknown as Nodes;
  const receive = async (id: string) => {
    const receiver = new SessionImageOutputs({ ...f, nodes, nodeId: 'remote', directory,
      signal: new AbortController().signal, publish: image => f.updates.push(image) });
    receiver.accept({ id, status: 'completed', source });
    await receiver.finish('completed');
    return f.updates.at(-1)?.status;
  };
  assert.equal(await receive('good'), 'completed');
  assert.equal(reads, 1);
  redirected = true;
  assert.equal(await receive('bad'), 'unavailable');
  assert.equal(reads, 1);
});

test('review: SSH subsystem open cancellation releases its acquired bulk lease', async () => {
  const abort = new AbortController();
  let releases = 0;
  let opened!: () => void;
  let acknowledgement!: (error: Error | undefined, sftp: SFTPWrapper) => void;
  const opening = new Promise<void>(resolve => { opened = resolve; });
  const fakeNode = {
    pools: new Map([['remote', { acquire: async () => ({
      client: { sftp(callback: typeof acknowledgement) { acknowledgement = callback; opened(); } },
      release() { releases++; },
    }) }]]),
  };
  const request = Nodes.prototype.sftp.call(fakeNode as unknown as Nodes, 'remote', { signal: abort.signal });
  const outcome = request.then(() => 'resolved', () => 'rejected');
  await opening;
  abort.abort(new Error('Synthetic cancellation'));
  await delay(10);
  assert.equal(releases, 1);
  assert.equal(await Promise.race([outcome, delay(25).then(() => 'pending')]), 'rejected');
  let ends = 0;
  acknowledgement(undefined, { end() { ends++; } } as unknown as SFTPWrapper);
  assert.equal(ends, 1, 'a late subsystem acknowledgement must be closed');
  assert.equal(releases, 1, 'a late acknowledgement must not release the lease twice');
});

test('review: successful SFTP leases remain held until closure and release exactly once', async () => {
  let releases = 0;
  const client = new EventEmitter();
  const fakeNode = { pools: new Map([['remote', { acquire: async () => ({
    client: { sftp(callback: (error: undefined, sftp: EventEmitter) => void) { callback(undefined, client); } },
    release() { releases++; },
  }) }]]) };
  assert.equal(await Nodes.prototype.sftp.call(fakeNode as unknown as Nodes, 'remote'), client);
  assert.equal(releases, 0);
  client.emit('end');
  client.emit('close');
  assert.equal(releases, 1);
});

test('a remote read error immediately after open fails only its image', async t => {
  const f = await fixture(t);
  const stat = { isFile: () => true, isSymbolicLink: () => false, size: png.length };
  let reads = 0;
  const client = {
    realpath(name: string, done: (error: unknown, name: string) => void) { done(null, name); },
    lstat(_name: string, done: (error: unknown, value: unknown) => void) { done(null, stat); },
    open(_name: string, _mode: string, done: (error: unknown, value: Buffer) => void) { done(null, Buffer.from('handle')); },
    fstat(_handle: Buffer, done: (error: unknown, value: unknown) => void) { done(null, stat); },
    close(_handle: Buffer, done: (error?: unknown) => void) { done(); },
    createReadStream() {
      if (++reads > 1) return Readable.from([png]);
      const stream = new Readable({ read() {} });
      queueMicrotask(() => stream.destroy(new Error('No response from server')));
      return stream;
    },
    unlink(_name: string, done: (error?: unknown) => void) { done(); },
    end() {},
  };
  const nodes = { config: () => ({}), sftp: async () => client as unknown as SFTPWrapper } as unknown as Nodes;
  const receiver = new SessionImageOutputs({ ...f, nodes, nodeId: 'remote', directory: '/owned/session',
    signal: new AbortController().signal, publish: image => f.updates.push(image) });
  receiver.accept({ id: 'disconnected', status: 'completed', source });
  receiver.accept({ id: 'following', status: 'completed', source });
  await receiver.finish('completed');
  assert.equal(f.updates.findLast(image => image.id === 'disconnected')?.status, 'unavailable');
  assert.equal(f.updates.findLast(image => image.id === 'following')?.status, 'completed');
  assert.equal(f.artifacts.list('project').length, 1);
});

test('review: remote stream timeout closes the channel, removes partial artifacts and preserves other output', async t => {
  const f = await fixture(t);
  let stream: Readable | undefined, ends = 0;
  const client = {
    realpath(name: string, done: (error: unknown, name: string) => void) { done(null, name); },
    lstat(_name: string, done: (error: unknown, stats: unknown) => void) {
      done(null, { isFile: () => true, isSymbolicLink: () => false, size: png.length });
    },
    open(_name: string, _mode: string, done: (error: unknown, handle: Buffer) => void) {
      done(null, Buffer.from('synthetic-handle'));
    },
    fstat(_handle: Buffer, done: (error: unknown, stats: unknown) => void) {
      done(null, { isFile: () => true, isSymbolicLink: () => false, size: png.length });
    },
    close(_handle: Buffer, done: (error?: unknown) => void) { done(); },
    createReadStream() { return stream = new Readable({ read() {} }); },
    end() { ends++; },
  };
  const nodes = { config: () => ({}), sftp: async () => client as unknown as SFTPWrapper } as unknown as Nodes;
  const receiver = new SessionImageOutputs({ ...f, nodes, nodeId: 'remote', directory: '/owned/session',
    signal: new AbortController().signal, timeoutMs: 20, publish: image => f.updates.push(image) });
  receiver.accept({ id: 'stalled', status: 'completed', source });
  // AbortSignal.timeout is unref'ed: keep this synthetic test alive while it fires.
  const alive = setTimeout(() => {}, 250);
  try { await receiver.finish('completed'); } finally { clearTimeout(alive); }
  assert.equal(f.updates.at(-1)?.status, 'unavailable');
  assert.equal(stream?.destroyed, true);
  assert.ok(ends >= 1);
  assert.equal(f.artifacts.list('project').length, 0);
  assert.deepEqual(await fs.readdir(path.join(f.host.config.state_dir, 'artifacts')), []);
});
