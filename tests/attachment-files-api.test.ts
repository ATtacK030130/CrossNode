import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';

async function setup(t: any) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-file-input-'));
  const f = await createFixture(path.join(root, 'fixture'));
  const host = await Host.open(f.config); await host.listen();
  const server = new WorkbenchServer(host); const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  t.after(async () => {
    await server.close(); await host.close();
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-file-input-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const call = async (method: string, params: unknown, id = randomUUID(), auth = true) => {
    const r = await fetch(launch.endpoint + '/api/v1/rpc', { method: 'POST', headers: { cookie: auth ? cookie : '', origin: launch.endpoint, 'Content-Type': 'application/json', 'X-Crossnode-Control': '1' }, body: JSON.stringify({ api_version: '1', request_id: id, method, params }) });
    return r.json();
  };
  return { host, server, call, endpoint: launch.endpoint, cookie, project_id: host.config.workspace.id };
}

test('Owner imports immutable file metadata, replays uploads and reads scoped UTF-8 without persisting file bodies in management receipts', async t => {
  const f = await setup(t);
  const params = { project_id: f.project_id, name: '说明.txt', mime_type: 'text/plain', data_base64: Buffer.from('你好世界\nattachment').toString('base64') };
  const key = randomUUID(); const first = await f.call('artifacts.import_file', params, key);
  assert.equal(first.ok, true); assert.equal(first.data.name, params.name);
  assert.equal(first.data.kind, 'file');
  assert.deepEqual((await f.call('artifacts.import_file', params, key)).data, first.data);
  assert.equal((await f.call('artifacts.import_file', { ...params, name: 'other.txt' }, key)).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await f.call('artifacts.import_file', params, randomUUID(), false)).error.code, 'AUTH_REQUIRED');
  const read = await f.call('artifacts.read', { project_id: f.project_id, artifact_id: first.data.id, encoding: 'utf8', limit: 4 });
  assert.equal(read.data.content, '你'); assert.equal(read.data.next_offset, 3);
  const next = await f.call('artifacts.read', { project_id: f.project_id, artifact_id: first.data.id, encoding: 'utf8', offset: 3, limit: 6 });
  assert.equal(next.data.content, '好世');
  assert.throws(() => f.server.backend.artifacts.get(first.data.id, 'another-project'), { code: 'NOT_FOUND' });
  const receipts = JSON.stringify(f.server.backend.db.prepare('SELECT * FROM management_requests').all());
  assert.equal(receipts.includes(params.data_base64), false);
  assert.equal(receipts.includes('你好世界'), false);
  const url = `${f.endpoint}/api/v1/attachments/${first.data.id}?project_id=${f.project_id}`;
  const download = await fetch(url, { headers: { cookie: f.cookie } });
  assert.equal(await download.text(), '你好世界\nattachment');
  assert.match(download.headers.get('content-disposition')!, /^attachment/);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.equal((await fetch(url)).status, 401);
});

test('Attachment previews enforce byte ranges, safe MIME and project ownership; active content only downloads', async t => {
  const f = await setup(t);
  const bytes = Buffer.concat([Buffer.from([0,0,0,24]), Buffer.from('ftypisom'), Buffer.alloc(128)]);
  const imported = await f.call('artifacts.import_file', { project_id: f.project_id, name: 'movie.mp4', mime_type: 'video/mp4', data_base64: bytes.toString('base64') });
  const url = `${f.endpoint}/api/v1/attachments/${imported.data.id}?project_id=${f.project_id}`;
  const range = await fetch(url, { headers: { cookie: f.cookie, range: 'bytes=4-11' } });
  assert.equal(range.status, 206); assert.equal(range.headers.get('content-type'), 'video/mp4');
  assert.equal(await range.text(), 'ftypisom'); assert.equal(range.headers.get('content-range'), `bytes 4-11/${bytes.length}`);
  assert.equal((await fetch(url, { headers: { cookie: f.cookie, range: 'bytes=99999-' } })).status, 416);
  const badRead = await f.call('artifacts.read', { project_id: f.project_id, artifact_id: imported.data.id, encoding: 'utf8' });
  assert.equal(badRead.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  const html = await f.call('artifacts.import_file', { project_id: f.project_id, name: 'page.html', mime_type: 'text/html', data_base64: Buffer.from('<script>bad()</script>').toString('base64') });
  const response = await fetch(`${f.endpoint}/api/v1/attachments/${html.data.id}?project_id=${f.project_id}`, { headers: { cookie: f.cookie } });
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.match(response.headers.get('content-disposition')!, /^attachment/);
  const invalid = await f.call('artifacts.import_file', { project_id: f.project_id, name: '../escape.txt', mime_type: 'text/plain', data_base64: 'YQ==' });
  assert.equal(invalid.error.code, 'INVALID_REQUEST');
  const noncanonical = await f.call('artifacts.import_file', { project_id: f.project_id, name: 'a.txt', mime_type: 'text/plain', data_base64: 'Y Q==' });
  assert.equal(noncanonical.error.code, 'INVALID_REQUEST');
});

test('File upload supports files beyond 20 MiB via RPC and streaming upload, preserves source/SVG text reads, and enforces idempotency', async t => {
  const f = await setup(t);
  const rpcLarge = Buffer.alloc(22 * 1024 * 1024, 65);
  const imported = await f.call('artifacts.import_file', {
    project_id: f.project_id,
    name: 'large-rpc.bin',
    mime_type: 'application/octet-stream',
    data_base64: rpcLarge.toString('base64'),
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.data.bytes, rpcLarge.length);

  // Streaming binary upload endpoint supports large files without base64 JSON inflation.
  const streamBytes = Buffer.alloc(24 * 1024 * 1024, 66);
  const streamRequestId = randomUUID();
  const uploadUrl = `${f.endpoint}/api/v1/attachments/upload?project_id=${encodeURIComponent(f.project_id)}&name=${encodeURIComponent('archive.zip')}&mime_type=${encodeURIComponent('application/zip')}`;
  const unauth = await fetch(uploadUrl, {
    method: 'POST',
    headers: { origin: f.endpoint, 'x-crossnode-control': '1', 'x-crossnode-request-id': streamRequestId },
    body: streamBytes,
  });
  assert.equal(unauth.status, 401);
  const streamed = await (await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      origin: f.endpoint,
      cookie: f.cookie,
      'x-crossnode-control': '1',
      'x-crossnode-request-id': streamRequestId,
      'content-type': 'application/zip',
    },
    body: streamBytes,
  })).json() as any;
  assert.equal(streamed.ok, true);
  assert.equal(streamed.data.bytes, streamBytes.length);
  assert.equal(streamed.data.name, 'archive.zip');
  assert.equal(streamed.data.mime_type, 'application/zip');
  // Replaying the same request ID with identical bytes returns the cached artifact.
  const replayed = await (await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      origin: f.endpoint,
      cookie: f.cookie,
      'x-crossnode-control': '1',
      'x-crossnode-request-id': streamRequestId,
      'content-type': 'application/zip',
    },
    body: streamBytes,
  })).json() as any;
  assert.equal(replayed.ok, true);
  assert.deepEqual(replayed.data, streamed.data);
  // Reusing the same request ID with different bytes fails with IDEMPOTENCY_CONFLICT.
  const conflict = await (await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      origin: f.endpoint,
      cookie: f.cookie,
      'x-crossnode-control': '1',
      'x-crossnode-request-id': streamRequestId,
      'content-type': 'application/zip',
    },
    body: Buffer.from('different'),
  })).json() as any;
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error.code, 'IDEMPOTENCY_CONFLICT');
  // Streamed GET Range read works on the large file without loading full content into JSON.
  const rangeRes = await fetch(`${f.endpoint}/api/v1/attachments/${streamed.data.id}?project_id=${f.project_id}`, {
    headers: { cookie: f.cookie, range: 'bytes=0-3' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(await rangeRes.text(), 'BBBB');

  // Common code files and SVG files are classified cleanly and readable as UTF-8 text.
  const rust = await f.call('artifacts.import_file', {
    project_id: f.project_id,
    name: 'main.rs',
    mime_type: 'application/octet-stream',
    data_base64: Buffer.from('fn main() {}\n').toString('base64'),
  });
  assert.equal(rust.ok, true);
  assert.equal(rust.data.mime_type, 'text/plain');
  const rustRead = await f.call('artifacts.read', { project_id: f.project_id, artifact_id: rust.data.id, encoding: 'utf8' });
  assert.equal(rustRead.ok, true);
  assert.equal(rustRead.data.content, 'fn main() {}\n');

  const svg = await f.call('artifacts.import_file', {
    project_id: f.project_id,
    name: 'logo.svg',
    mime_type: 'image/svg+xml',
    data_base64: Buffer.from('<svg></svg>').toString('base64'),
  });
  assert.equal(svg.ok, true);
  assert.equal(svg.data.kind, 'file');
  assert.equal(svg.data.mime_type, 'image/svg+xml');
  const svgRead = await f.call('artifacts.read', { project_id: f.project_id, artifact_id: svg.data.id, encoding: 'utf8' });
  assert.equal(svgRead.ok, true);
  assert.equal(svgRead.data.content, '<svg></svg>');

  // MIME parameters (e.g. charset) and JFIF JPEG extension are normalized cleanly.
  const jfif = await f.call('artifacts.import_file', {
    project_id: f.project_id,
    name: 'camera.jfif',
    mime_type: 'application/octet-stream',
    data_base64: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64'),
  });
  assert.equal(jfif.ok, true);
  assert.equal(jfif.data.mime_type, 'image/jpeg');
  assert.equal(jfif.data.kind, 'image');
});
