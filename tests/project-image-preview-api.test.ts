import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Media } from '../packages/p0-host/src/media.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { previewRpcGuard } from '../packages/coordinator/src/frontend-preview.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

function png(width: number, height: number, red = 255, noise = false) {
  const chunk = (type: string, bytes: Buffer) => {
    const value = Buffer.alloc(bytes.length + 12);
    value.writeUInt32BE(bytes.length); value.write(type, 4); bytes.copy(value, 8);
    value.writeUInt32BE(crc32(value.subarray(4, -4)), value.length - 4); return value;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(height * (width * 3 + 1));
  let seed = 0x197326ab;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * (width * 3 + 1) + 1 + x * 3;
    if (noise) for (let channel = 0; channel < 3; channel++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; pixels[offset + channel] = seed & 255;
    }
    else pixels[offset] = red;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

async function setup(t: TestContext, allowPreview = true) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-image-preview-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config); await host.listen();
  const guards: string[] = [];
  const server = new WorkbenchServer(host, { allowQuotaReads: false,
    connectionServiceDirectory: path.join(directory, 'unused-connections'), rpcGuard: (method, params) => {
      guards.push(method);
      if (!allowPreview) throw new CrossnodeError('SCOPE_DENIED', 'Preview capability is disabled.');
      previewRpcGuard(fixture.config.workspace.id, method, params);
    } });
  const { endpoint, launch_url } = await server.listen();
  const login = await fetch(launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]; await login.body?.cancel();
  t.after(async () => {
    await server.close(); await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-image-preview-'));
    await fs.rm(resolved, { recursive: true });
  });
  const url = (filename: string, crop?: unknown, project = fixture.config.workspace.id, view = 'thumb') => {
    const params = new URLSearchParams({ project_id: project, path: filename, view });
    if (crop !== undefined) params.set('crop', JSON.stringify(crop));
    return endpoint + '/api/v1/project-image-preview?' + params;
  };
  const read = (filename: string, crop?: unknown, view = 'thumb') => fetch(url(filename, crop, undefined, view), { headers: { cookie } });
  return { directory, fixture, host, server, endpoint, cookie, guards, url, read };
}

test('Owner previews current project images as bounded PNG bytes with no model or log payload', { timeout: 30000 }, async t => {
  const f = await setup(t);
  const file = path.join(f.fixture.root, '截图 preview.png'); await fs.writeFile(file, png(1200, 800));
  assert.equal((await fetch(f.url('截图 preview.png'))).status, 401);
  assert.equal((await fetch(f.url('截图 preview.png'), { headers: { cookie: f.cookie, origin: 'https://foreign.example' } })).status, 403);
  const operations = f.host.store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n;
  const events = f.server.backend.db.prepare('SELECT COUNT(*) n FROM session_events').get()!.n;
  const response = await f.read('截图 preview.png');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-crossnode-preview-source'), 'current-project-file');
  const image = Buffer.from(await response.arrayBuffer());
  assert.equal(image.readUInt32BE(16), 360); assert.equal(image.readUInt32BE(20), 240);
  assert.deepEqual(Buffer.from(await (await f.read(file)).arrayBuffer()), image, 'native absolute path inside this project is supported');
  assert.ok(f.guards.every(method => method === 'project_images.preview'));
  assert.equal(f.host.store.db.prepare('SELECT COUNT(*) n FROM operations').get()!.n, operations);
  assert.equal(f.server.backend.db.prepare('SELECT COUNT(*) n FROM session_events').get()!.n, events);
  assert.equal(f.server.backend.sessions.live.size, 0);
});

test('Preview paths retain project, credential, link and media-format boundaries', { timeout: 30000 }, async t => {
  const f = await setup(t), original = png(40, 20);
  await fs.writeFile(path.join(f.fixture.root, 'source.png'), original);
  await fs.writeFile(path.join(f.fixture.root, '.env'), original);
  await fs.writeFile(path.join(f.directory, 'outside.png'), original);
  await fs.writeFile(path.join(f.fixture.root, 'active.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  for (const filename of ['../outside.png', path.join(f.directory, 'outside.png'), '.env']) {
    const response = await f.read(filename); assert.equal(response.status, 403, filename);
  }
  assert.equal((await f.read('missing.png')).status, 404);
  assert.equal((await fetch(f.url('source.png', undefined, 'unregistered-project'), { headers: { cookie: f.cookie } })).status, 403);
  assert.equal((await (await f.read('active.svg')).json()).error.code, 'UNSUPPORTED_MEDIA_TYPE');
  await fs.link(path.join(f.fixture.root, 'source.png'), path.join(f.fixture.root, 'linked.png'));
  assert.equal((await (await f.read('linked.png')).json()).error.code, 'PATH_UNSUPPORTED');
  const badCrop = await f.read('missing.png', { x: 0, y: 0, width: -1, height: 20 });
  assert.equal((await badCrop.json()).error.code, 'INVALID_REQUEST');
});

test('Thumbnail crops, tall aspect ratios, deduplication and file changes remain accurate', { timeout: 30000 }, async t => {
  const f = await setup(t), file = path.join(f.fixture.root, 'tall.png');
  await fs.writeFile(file, png(400, 1200));
  const original = Media.prototype.thumbnail;
  let decodes = 0;
  t.mock.method(Media.prototype, 'thumbnail', function(this: Media, ...args: Parameters<Media['thumbnail']>) {
    decodes++; return original.apply(this, args);
  });
  const responses = await Promise.all(Array.from({ length: 6 }, () => f.read('tall.png')));
  const bytes = await Promise.all(responses.map(async response => { assert.equal(response.status, 200); return Buffer.from(await response.arrayBuffer()); }));
  assert.equal(decodes, 1); assert.ok(bytes.every(image => image.equals(bytes[0])));
  assert.equal(bytes[0].readUInt32BE(16), 80); assert.equal(bytes[0].readUInt32BE(20), 240);
  const crop = { x: 0, y: 0, width: 100, height: 100 };
  const cropped = Buffer.from(await (await f.read('tall.png', crop)).arrayBuffer());
  assert.equal(cropped.readUInt32BE(16), 100); assert.equal(cropped.readUInt32BE(20), 100);
  assert.equal(decodes, 2, 'crop has its own cache identity');
  assert.equal((await (await f.read('tall.png', { ...crop, x: 399 })).json()).error.code, 'INVALID_REQUEST');
  await fs.writeFile(file, png(400, 1200, 32));
  const updated = Buffer.from(await (await f.read('tall.png')).arrayBuffer());
  assert.notDeepEqual(updated, bytes[0], 'current file update cannot silently return old thumbnail');
  for (const [name, width, height, outputWidth, outputHeight] of [
    ['thin.png', 1, 1000, 1, 240], ['wide.png', 1000, 1, 360, 1],
  ] as const) {
    await fs.writeFile(path.join(f.fixture.root, name), png(width, height));
    const image = Buffer.from(await (await f.read(name)).arrayBuffer());
    assert.equal(image.readUInt32BE(16), outputWidth); assert.equal(image.readUInt32BE(20), outputHeight);
  }
});

test('Preview capability denial stops decoding before source contents are read', { timeout: 30000 }, async t => {
  const f = await setup(t, false); await fs.writeFile(path.join(f.fixture.root, 'plain.png'), png(10, 10));
  let decoded = false;
  t.mock.method(Media.prototype, 'thumbnail', () => { decoded = true; throw new Error('Must not decode'); });
  const response = await f.read('plain.png'); assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'SCOPE_DENIED'); assert.equal(decoded, false);
});

test('Full view returns original image bytes and an unscaled crop independently of thumbnails', { timeout: 30000 }, async t => {
  const f = await setup(t), source = png(800, 600, 255, true);
  const filename = path.join(f.fixture.root, 'full.png'); await fs.writeFile(filename, source);
  assert.ok(source.length > 1024 * 1024);
  const thumb = await f.read('full.png'); assert.equal(thumb.headers.get('x-crossnode-preview-view'), 'thumb');
  const thumbBytes = Buffer.from(await thumb.arrayBuffer());
  assert.equal(thumbBytes.readUInt32BE(16), 320); assert.equal(thumbBytes.readUInt32BE(20), 240);
  const full = await f.read('full.png', undefined, 'full'); assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'image/png'); assert.equal(full.headers.get('x-crossnode-preview-view'), 'full');
  assert.equal(full.headers.get('x-crossnode-preview-width'), '800'); assert.equal(full.headers.get('x-crossnode-preview-height'), '600');
  const fullBytes = Buffer.from(await full.arrayBuffer()); assert.deepEqual(fullBytes, source);
  const again = Buffer.from(await (await f.read('full.png')).arrayBuffer());
  assert.deepEqual(again, thumbBytes, 'full resource cannot replace cached thumbnail');
  const crop = { x: 10, y: 20, width: 700, height: 500 };
  const cropResponse = await f.read('full.png', crop, 'full'); assert.equal(cropResponse.status, 200);
  const cropBytes = Buffer.from(await cropResponse.arrayBuffer());
  assert.ok(cropBytes.length > 1024 * 1024, 'Owner full view retains large original-pixel crops');
  assert.equal(cropBytes.readUInt32BE(16), 700); assert.equal(cropBytes.readUInt32BE(20), 500);
  const cropThumb = Buffer.from(await (await f.read('full.png', crop)).arrayBuffer());
  assert.ok(cropThumb.readUInt32BE(16) <= 360); assert.ok(cropThumb.readUInt32BE(20) <= 240);
  const model = (await f.host.media.images({ paths: ['full.png'] })).frames[0];
  assert.deepEqual([model.width, model.height, model.resized], [800, 600, false]);
  assert.deepEqual(Buffer.from(model.image_base64, 'base64'), source, 'ordinary images above the old 1 MiB limit now also reach the model unchanged');
  const fullUrl = f.url('full.png', undefined, undefined, 'full');
  assert.equal((await fetch(fullUrl)).status, 401);
  assert.equal((await fetch(f.url('full.png', undefined, 'foreign', 'full'), { headers: { cookie: f.cookie } })).status, 403);
  assert.equal((await f.read('../outside.png', undefined, 'full')).status, 403);
  assert.equal((await (await f.read('full.png', undefined, 'arbitrary')).json()).error.code, 'INVALID_REQUEST');
  assert.equal((await (await f.read('full.png', { ...crop, x: 799 }, 'full')).json()).error.code, 'INVALID_REQUEST');
  await fs.writeFile(filename, png(800, 600, 32));
  const changed = Buffer.from(await (await f.read('full.png', undefined, 'full')).arrayBuffer());
  assert.deepEqual(changed, await fs.readFile(filename), 'full cache follows changes to the current source file');
});

test('An animated WebP preview is a still thumbnail of its canvas, and the full view keeps the animation', { timeout: 30000 }, async t => {
  const f = await setup(t), source = await fs.readFile('docs/assets/card-claude.webp');
  await fs.writeFile(path.join(f.fixture.root, 'card.webp'), source);
  const thumb = await f.read('card.webp'); assert.equal(thumb.status, 200);
  const bytes = Buffer.from(await thumb.arrayBuffer());
  assert.equal(bytes.readUInt32BE(16), 168); assert.equal(bytes.readUInt32BE(20), 240);
  const full = await f.read('card.webp', undefined, 'full');
  assert.equal(full.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), source);
  const cropped = Buffer.from(await (await f.read('card.webp', { x: 200, y: 300, width: 64, height: 48 }, 'full')).arrayBuffer());
  assert.equal(cropped.readUInt32BE(16), 64); assert.equal(cropped.readUInt32BE(20), 48);
});

test('JPEG, WebP and GIF preview use the restricted media decoder', { timeout: 30000 }, async t => {
  const f = await setup(t), source = path.join(f.fixture.root, 'source.png');
  await fs.writeFile(source, png(720, 360));
  const executable = path.resolve('dist/native/media-tools/ffmpeg' + (process.platform === 'win32' ? '.exe' : ''));
  for (const extension of ['jpg', 'webp', 'gif']) {
    const destination = path.join(f.fixture.root, 'source.' + extension);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-frames:v', '1', destination], { windowsHide: true, stdio: 'ignore' });
      child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error('Fixture conversion failed: ' + code)));
    });
    const response = await f.read('source.' + extension); assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.readUInt32BE(16), 360); assert.equal(bytes.readUInt32BE(20), 180);
    const full = await f.read('source.' + extension, undefined, 'full'); assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), extension === 'jpg' ? 'image/jpeg' : 'image/' + extension);
    assert.equal(full.headers.get('x-crossnode-preview-width'), '720'); assert.equal(full.headers.get('x-crossnode-preview-height'), '360');
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), await fs.readFile(destination));
  }
});
