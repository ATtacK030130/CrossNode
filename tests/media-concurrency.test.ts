import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import { testPng } from './fixtures/png.ts';

const exec = promisify(execFile);
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-media-concurrency-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  f.config.grants[0].modes = ['read']; f.config.grants[0].permission_mode = 'read_only';
  const host = await Host.open(f.config);
  t.after(async () => {
    await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-media-concurrency-'));
    await fs.rm(actual, { recursive: true });
  });
  await fs.writeFile(path.join(f.root, 'first.png'), testPng());
  await fs.writeFile(path.join(f.root, 'second.png'), testPng(128));
  await fs.writeFile(path.join(f.root, 'bad.png'), testPng().subarray(0, -8));
  const ffmpeg = process.env.CROSSNODE_FFMPEG_PATH ?? process.env.FFMPEG_PATH ??
    (process.platform === 'win32' ? path.resolve('dist/native/media-tools/ffmpeg.exe') : 'ffmpeg');
  await exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:size=160x90:rate=1:duration=1',
    '-frames:v', '1', path.join(f.root, 'clip.mp4')], { windowsHide: true, timeout: 15000 });
  const call = (tool: 'images_read' | 'video_frames', args: Record<string, unknown>) => host.invoke(f.token,
    { protocol_version: '0.1', tool, arguments: args }) as Promise<any>;
  return { host, call };
}

/** Ensure requests overlap without relying on FFmpeg timing or image size. */
function holdFirstSource(t: TestContext, host: Host) {
  const media = host.media as any, original = media.source.bind(media);
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  t.mock.method(media, 'source', async (...args: any[]) => {
    if (first) { first = false; entered(); await gate; }
    return original(...args);
  });
  return { ready, release };
}

test('overlapping image, video, thumbnail and full-view reads preserve complete independent results', { timeout: 30000 }, async t => {
  const { host, call } = await setup(t), gate = holdFirstSource(t, host);
  const first = call('images_read', { paths: ['first.png'] });
  await gate.ready;
  const second = call('images_read', { paths: ['second.png'] });
  const video = call('video_frames', { path: 'clip.mp4', timestamps_ms: [0] });
  const thumbnail = host.media.thumbnail('first.png');
  const full = host.media.fullImage('second.png');
  gate.release();
  const [a, b, v, thumb, view] = await Promise.all([first, second, video, thumbnail, full]);
  assert.equal(a.data.frames[0].source_path, 'first.png');
  assert.equal(b.data.frames[0].source_path, 'second.png');
  assert.equal(v.data.frames[0].source_path, 'clip.mp4');
  assert.equal(thumb.source_path, 'first.png');
  assert.deepEqual(view.bytes, testPng(128));
  assert.deepEqual(Buffer.from(a.data.frames[0].image_base64, 'base64'), testPng());
  assert.deepEqual(Buffer.from(b.data.frames[0].image_base64, 'base64'), testPng(128));
  assert.equal(v.data.frames[0].width, 160);
});

test('an overlapping failed read does not poison a valid read or later requests', { timeout: 30000 }, async t => {
  const { host, call } = await setup(t), gate = holdFirstSource(t, host);
  const failing = call('images_read', { paths: ['bad.png'] });
  const outcome = assert.rejects(failing, { code: 'INVALID_IMAGE_RESULT' });
  await gate.ready;
  const valid = call('images_read', { paths: ['first.png'] });
  gate.release();
  await outcome;
  assert.equal((await valid).data.frames[0].source_path, 'first.png');
  assert.equal((await call('images_read', { paths: ['second.png'] })).data.frames[0].source_path, 'second.png');
});

test('a queued request whose capability is revoked never opens its image', { timeout: 30000 }, async t => {
  const { host, call } = await setup(t), media = host.media as any;
  const source = media.source.bind(media), opened: string[] = [];
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(media, 'source', async (input: string, video: boolean) => {
    opened.push(input);
    if (input === 'first.png') { entered(); await gate; }
    return source(input, video);
  });
  const first = call('images_read', { paths: ['first.png'] });
  const firstOutcome = assert.rejects(first, { code: 'GRANT_REVOKED' });
  await ready;
  const second = call('images_read', { paths: ['second.png'] });
  const secondOutcome = assert.rejects(second, { code: 'GRANT_REVOKED' });
  const deadline = Date.now() + 5000;
  while (media.waiting.length === 0) {
    assert.ok(Date.now() < deadline, 'second request entered the media queue');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  host.store.revoke(host.config.grants[0].id, 'owner_revoked');
  release();
  await Promise.all([firstOutcome, secondOutcome]);
  assert.deepEqual(opened, ['first.png'], 'the queued request is re-authorized before opening any source file');
});

test('a read that times out in the queue is removed and does not block later reads', { timeout: 30000 }, async t => {
  const { host, call } = await setup(t), media = host.media as any, gate = holdFirstSource(t, host);
  const first = call('images_read', { paths: ['first.png'] });
  await gate.ready;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timedOut = call('images_read', { paths: ['second.png'] });
  const timeoutOutcome = assert.rejects(timedOut, { code: 'MEDIA_TIMEOUT' });
  // Host admission is async; allow it to reach Media before advancing fake time.
  for (let i = 0; i < 100 && !media.waiting.length; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(media.waiting.length, 1);
  t.mock.timers.tick(45000);
  await timeoutOutcome;
  assert.equal(media.waiting.length, 0);
  t.mock.timers.reset();
  gate.release();
  assert.equal((await first).data.frames[0].source_path, 'first.png');
  assert.equal((await call('images_read', { paths: ['second.png'] })).data.frames[0].source_path, 'second.png');
});

test('closing the Host cancels overlapping and future reads without leaving operations running', { timeout: 30000 }, async t => {
  const { host, call } = await setup(t), gate = holdFirstSource(t, host);
  const first = call('images_read', { paths: ['first.png'] });
  const firstResult = Promise.allSettled([first]);
  await gate.ready;
  const second = call('images_read', { paths: ['second.png'] });
  const secondResult = Promise.allSettled([second]);
  const closing = host.close();
  gate.release();
  await closing;
  const [a] = await firstResult, [b] = await secondResult;
  assert.equal(a.status, 'rejected'); assert.equal(b.status, 'rejected');
  if (a.status === 'rejected') assert.equal(a.reason.code, 'CANCELLED');
  if (b.status === 'rejected') assert.equal(b.reason.code, 'CANCELLED');
  await assert.rejects(host.media.images({ paths: ['first.png'] }), { code: 'CANCELLED' });
});
