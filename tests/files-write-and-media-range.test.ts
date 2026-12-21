import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';

async function setup(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-m2-test-'));
  const f = await createFixture(path.join(root, 'fixture'));
  const projectDir = f.config.workspace.root;
  await fs.writeFile(path.join(projectDir, 'README.md'), '# Hello\n\nOriginal line.\n', 'utf8');
  await fs.writeFile(path.join(projectDir, 'clip.mp4'), Buffer.from('0123456789abcdef', 'utf8'));
  await fs.writeFile(path.join(projectDir, 'track.mp3'), Buffer.from('ID3audio-payload', 'utf8'));
  await fs.writeFile(path.join(projectDir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await fs.writeFile(path.join(projectDir, 'page.html'), '<h1>unsafe</h1>', 'utf8');
  await fs.writeFile(path.join(projectDir, 'vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
  await fs.writeFile(path.join(root, 'outside.mp4'), Buffer.from('outside-secret', 'utf8'));

  const host = await Host.open(f.config);
  await host.listen();
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(root, 'service'),
    allowQuotaReads: false,
  });
  const launch = await server.listen();
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;

  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const call = async (method: string, params: unknown, id = randomUUID()) => {
    const res = await fetch(launch.endpoint + '/api/v1/rpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-crossnode-control': '1',
        origin: launch.endpoint,
        cookie,
      },
      body: JSON.stringify({
        api_version: '1',
        request_id: id,
        method,
        params,
      }),
    });
    return (await res.json()) as {
      ok: boolean;
      data?: any;
      error?: { code: string; message: string };
    };
  };

  return {
    root,
    projectDir,
    host,
    server,
    call,
    endpoint: launch.endpoint,
    cookie,
    project_id: host.config.workspace.id,
  };
}

test('files.preview exposes sha256/media_kind/mime_type and files.write enforces optimistic lock, validation, lease check, and P0 Host rollback', async (t) => {
  const f = await setup(t);

  // 1. Preview returns sha256 on text and media_kind/mime_type on video, audio, and image
  const preview = await f.call('files.preview', { project_id: f.project_id, path: 'README.md' });
  assert.equal(preview.ok, true);
  assert.equal(preview.data.kind, 'text');
  assert.match(preview.data.sha256, /^sha256:[a-f0-9]{64}$/);
  assert.match(preview.data.content, /Original line/);

  const videoPreview = await f.call('files.preview', { project_id: f.project_id, path: 'clip.mp4' });
  assert.equal(videoPreview.ok, true);
  assert.equal(videoPreview.data.kind, 'media');
  assert.equal(videoPreview.data.media_kind, 'video');
  assert.equal(videoPreview.data.mime_type, 'video/mp4');

  const audioPreview = await f.call('files.preview', { project_id: f.project_id, path: 'track.mp3' });
  assert.equal(audioPreview.ok, true);
  assert.equal(audioPreview.data.kind, 'media');
  assert.equal(audioPreview.data.media_kind, 'audio');
  assert.equal(audioPreview.data.mime_type, 'audio/mpeg');

  const imagePreview = await f.call('files.preview', { project_id: f.project_id, path: 'pic.png' });
  assert.equal(imagePreview.ok, true);
  assert.equal(imagePreview.data.kind, 'image');
  assert.equal(imagePreview.data.media_kind, 'image');
  assert.equal(imagePreview.data.mime_type, 'image/png');
  assert.match(imagePreview.data.sha256, /^sha256:[a-f0-9]{64}$/);

  // 2. files.write succeeds with matching expected_sha256 and produces op_... receipt
  const writeOk = await f.call('files.write', {
    project_id: f.project_id,
    path: 'README.md',
    content: '# Hello\n\nEdited by human.\n',
    expected_sha256: preview.data.sha256,
    idempotency_key: 'save_readme_1',
  });
  assert.equal(writeOk.ok, true);
  assert.match(writeOk.data.operation_id, /^op_/);
  assert.equal(writeOk.data.path, 'README.md');
  assert.equal(writeOk.data.before_sha256, preview.data.sha256);
  assert.notEqual(writeOk.data.sha256, preview.data.sha256);
  assert.ok(writeOk.data.additions >= 1);
  assert.equal(await fs.readFile(path.join(f.projectDir, 'README.md'), 'utf8'), '# Hello\n\nEdited by human.\n');

  // 3. Stale expected_sha256 triggers VERSION_CONFLICT (protects concurrent AI edits)
  const conflict = await f.call('files.write', {
    project_id: f.project_id,
    path: 'README.md',
    content: '# Stale overwrite\n',
    expected_sha256: preview.data.sha256,
    idempotency_key: 'save_readme_stale',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error?.code, 'VERSION_CONFLICT');

  // 4. Rejects NUL binary content, >2 MiB UTF-8 content, and path traversal
  const binRes = await f.call('files.write', {
    project_id: f.project_id,
    path: 'README.md',
    content: 'abc\0def',
    expected_sha256: writeOk.data.sha256,
    idempotency_key: 'save_readme_bin',
  });
  assert.equal(binRes.ok, false);
  assert.equal(binRes.error?.code, 'PATH_UNSUPPORTED');

  // 800_000 3-byte UTF-8 chars = 2.4 MiB UTF-8 (while JS string length < 2 * 1024 * 1024)
  const oversizedRes = await f.call('files.write', {
    project_id: f.project_id,
    path: 'README.md',
    content: '中'.repeat(800_000),
    expected_sha256: writeOk.data.sha256,
    idempotency_key: 'save_readme_oversized',
  });
  assert.equal(oversizedRes.ok, false);
  assert.equal(oversizedRes.error?.code, 'OUTPUT_LIMIT');

  const escapeRes = await f.call('files.write', {
    project_id: f.project_id,
    path: '../outside.md',
    content: 'nope',
    expected_sha256: null,
    idempotency_key: 'save_outside',
  });
  assert.equal(escapeRes.ok, false);
  assert.ok(['SCOPE_DENIED', 'INVALID_REQUEST', 'PATH_UNSUPPORTED'].includes(escapeRes.error?.code ?? ''));

  // 5. Active checkout write lease returns BUSY cleanly until released
  const physicalKey = `local:${f.projectDir}`;
  const acquired = f.server.backend.checkoutLeases.tryAcquire({
    physical_checkout_key: physicalKey,
    project_id: f.project_id,
    checkout_id: 'primary',
    checkout_generation: 1,
    owner_kind: 'swarm_member',
    owner_id: 'worker-test-1',
  });
  assert.equal(acquired.ok, true);
  try {
    const busyRes = await f.call('files.write', {
      project_id: f.project_id,
      path: 'README.md',
      content: '# Blocked by lease\n',
      expected_sha256: writeOk.data.sha256,
      idempotency_key: 'save_readme_busy',
    });
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.error?.code, 'BUSY');
  } finally {
    const released = f.server.backend.checkoutLeases.completeRelease(physicalKey, 'worker-test-1', {
      grant_revoked: true,
      host_quiescent: true,
      worker_stopped_or_reconciled: true,
    });
    assert.equal(released.released, true);
  }

  // 6. P0 Host changes_restore cleanly rolls back the owner editor write
  await f.host.invokeLocalOwner({
    protocol_version: '0.1',
    tool: 'changes_restore',
    arguments: {
      operation_id: writeOk.data.operation_id,
      idempotency_key: 'restore_readme_1',
    },
  });
  assert.equal(await fs.readFile(path.join(f.projectDir, 'README.md'), 'utf8'), '# Hello\n\nOriginal line.\n');
});

test('/api/v1/project-media streams Range requests safely, guards XSS/auth/traversal, and cleans up aborted streams without handle leaks', async (t) => {
  const f = await setup(t);
  const base = `${f.endpoint}/api/v1/project-media?project_id=${encodeURIComponent(f.project_id)}`;
  const authHeaders = { cookie: f.cookie };

  // Unauthenticated request rejected with 401
  const unauth = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`);
  assert.equal(unauth.status, 401);

  // Full 200 GET
  const full = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, { headers: authHeaders });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('cache-control'), 'no-store');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await full.text(), '0123456789abcdef');

  // Partial 206 Range GET (explicit range + suffix range)
  const partial = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, {
    headers: { ...authHeaders, Range: 'bytes=2-5' },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/16');
  assert.equal(await partial.text(), '2345');

  const suffix = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, {
    headers: { ...authHeaders, Range: 'bytes=-4' },
  });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 12-15/16');
  assert.equal(await suffix.text(), 'cdef');

  // Out-of-bounds Range -> 416
  const oob = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, {
    headers: { ...authHeaders, Range: 'bytes=100-200' },
  });
  assert.equal(oob.status, 416);

  // Active HTML files remain refused (XSS guard); SVG is allowed only with sandbox CSP + nosniff.
  const html = await fetch(`${base}&path=${encodeURIComponent('page.html')}`, { headers: authHeaders });
  assert.ok(html.status >= 400);

  const svg = await fetch(`${base}&path=${encodeURIComponent('vector.svg')}`, { headers: authHeaders });
  assert.equal(svg.status, 200);
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  assert.equal(svg.headers.get('x-content-type-options'), 'nosniff');
  assert.match(svg.headers.get('content-security-policy') ?? '', /\bsandbox\b/);

  // Traversal refused
  const escape = await fetch(`${base}&path=${encodeURIComponent('../outside.mp4')}`, { headers: authHeaders });
  assert.ok(escape.status >= 400);

  // Premature client abort on a large Range stream must destroy the read stream and close the file handle
  const largeMediaPath = path.join(f.projectDir, 'scrub-test.mp4');
  const largeBuf = Buffer.alloc(4 * 1024 * 1024, 0x61);
  await fs.writeFile(largeMediaPath, largeBuf);

  const mediaUrl = new URL(`${base}&path=${encodeURIComponent('scrub-test.mp4')}`);
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        hostname: mediaUrl.hostname,
        port: Number(mediaUrl.port),
        path: mediaUrl.pathname + mediaUrl.search,
        method: 'GET',
        headers: {
          cookie: f.cookie,
          Range: 'bytes=0-4194303',
        },
      },
      (res) => {
        assert.equal(res.statusCode, 206);
        res.once('data', () => {
          // Simulate rapid video scrubbing aborting the connection mid-stream
          req.destroy();
          resolve();
        });
      },
    );
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    req.end();
  });

  // Give the server socket close event loop turn to destroy stream and close handle;
  // on Windows, unlinking a file with a leaked open handle fails with EBUSY/EPERM.
  await new Promise((r) => setTimeout(r, 150));
  await fs.unlink(largeMediaPath);
  await assert.rejects(fs.stat(largeMediaPath), { code: 'ENOENT' });
});
