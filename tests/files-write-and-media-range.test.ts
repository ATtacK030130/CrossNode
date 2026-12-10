import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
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
  await fs.writeFile(path.join(projectDir, 'page.html'), '<h1>unsafe</h1>', 'utf8');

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
        cookie,
        origin: launch.endpoint,
        'Content-Type': 'application/json',
        'X-Crossnode-Control': '1',
      },
      body: JSON.stringify({ api_version: '1', request_id: id, method, params }),
    });
    return (await res.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } };
  };

  return {
    projectDir,
    host,
    server,
    call,
    endpoint: launch.endpoint,
    cookie,
    project_id: host.config.workspace.id,
  };
}

test('files.preview exposes sha256/media_kind and files.write enforces optimistic lock, validation, and P0 Host rollback', async (t) => {
  const f = await setup(t);

  // 1. Preview returns sha256 on text and media_kind on video
  const preview = await f.call('files.preview', { project_id: f.project_id, path: 'README.md' });
  assert.equal(preview.ok, true);
  assert.equal(preview.data.kind, 'text');
  assert.match(preview.data.sha256, /^sha256:[a-f0-9]{64}$/);
  assert.match(preview.data.content, /Original line/);

  const videoPreview = await f.call('files.preview', { project_id: f.project_id, path: 'clip.mp4' });
  assert.equal(videoPreview.ok, true);
  assert.equal(videoPreview.data.kind, 'web');
  assert.equal(videoPreview.data.media_kind, 'video');
  assert.equal(videoPreview.data.mime_type, 'video/mp4');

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

  // 4. Rejects NUL binary content and path traversal
  const binRes = await f.call('files.write', {
    project_id: f.project_id,
    path: 'README.md',
    content: 'abc\0def',
    expected_sha256: writeOk.data.sha256,
    idempotency_key: 'save_readme_bin',
  });
  assert.equal(binRes.ok, false);
  assert.equal(binRes.error?.code, 'PATH_UNSUPPORTED');

  const escapeRes = await f.call('files.write', {
    project_id: f.project_id,
    path: '../outside.md',
    content: 'nope',
    expected_sha256: null,
    idempotency_key: 'save_outside',
  });
  assert.equal(escapeRes.ok, false);
  assert.ok(['SCOPE_DENIED', 'INVALID_REQUEST', 'PATH_UNSUPPORTED'].includes(escapeRes.error?.code ?? ''));

  // 5. P0 Host changes_restore cleanly rolls back the owner editor write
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

test('/api/v1/project-media streams Range requests safely and rejects non-media or traversal', async (t) => {
  const f = await setup(t);
  const base = `${f.endpoint}/api/v1/project-media?project_id=${encodeURIComponent(f.project_id)}`;
  const authHeaders = { cookie: f.cookie };

  // Full 200 GET
  const full = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, { headers: authHeaders });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(await full.text(), '0123456789abcdef');

  // Partial 206 Range GET
  const partial = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, {
    headers: { ...authHeaders, Range: 'bytes=2-5' },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/16');
  assert.equal(await partial.text(), '2345');

  // Out-of-bounds Range -> 416
  const oob = await fetch(`${base}&path=${encodeURIComponent('clip.mp4')}`, {
    headers: { ...authHeaders, Range: 'bytes=100-200' },
  });
  assert.equal(oob.status, 416);

  // Non-media HTML file refused
  const html = await fetch(`${base}&path=${encodeURIComponent('page.html')}`, { headers: authHeaders });
  assert.ok(html.status >= 400);

  // Traversal refused
  const escape = await fetch(`${base}&path=${encodeURIComponent('../outside.mp4')}`, { headers: authHeaders });
  assert.ok(escape.status >= 400);
});
