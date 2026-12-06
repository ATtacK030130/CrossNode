import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { Files } from '../packages/p0-host/src/files.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import { ProjectFilePreviews } from '../packages/coordinator/src/project-file-preview.ts';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-file-preview-'));
  const previews = new ProjectFilePreviews();
  t.after(async () => { await previews.closeAll(); await fs.rm(root, { recursive: true, force: true }); });
  await fs.mkdir(path.join(root, '演示 pages'));
  await fs.writeFile(path.join(root, '演示 pages', 'index.html'), '<html><link rel="stylesheet" href="style.css"><script src="app.js"></script></html>');
  await fs.writeFile(path.join(root, '演示 pages', 'style.css'), 'body{color:red}');
  await fs.writeFile(path.join(root, '演示 pages', 'app.js'), 'document.title="preview"');
  await fs.writeFile(path.join(root, '演示 pages', 'pic.png'), Buffer.from([137, 80, 78, 71, 0]));
  const host = { files: await Files.open(root), config: { workspace: { id: 'project', root } } } as Host;
  const file = pathToFileURL(path.join(root, '演示 pages', 'index.html')).href;
  return { root, host, file, previews };
}
function rawGet(origin: string, pathname: string, headers?: Record<string, string>) {
  return new Promise<number>(resolve => {
    http.get(origin, { path: pathname, headers }, response => { response.resume(); resolve(response.statusCode!); });
  });
}

test('file preview serves HTML and relative CSS, JS and binary images with correct MIME', async t => {
  const f = await fixture(t);
  const result = await f.previews.open(f.host, f.file + '?v=1#demo', 'browser');
  assert.equal(new URL(result.url).search, '?v=1'); assert.equal(new URL(result.url).hash, '#demo');
  const html = await fetch(result.url); assert.equal(html.status, 200); assert.match(await html.text(), /stylesheet/);
  assert.match(html.headers.get('content-type')!, /text\/html/);
  for (const [asset, mime] of [['style.css', 'text/css'], ['app.js', 'text/javascript'], ['pic.png', 'image/png']]) {
    const response = await fetch(new URL(asset, result.url));
    assert.equal(response.status, 200); assert.ok(response.headers.get('content-type')!.startsWith(mime));
    await response.arrayBuffer();
  }
  const head = await fetch(result.url, { method: 'HEAD' });
  assert.equal(head.status, 200); assert.ok(Number(head.headers.get('content-length')) > 0); assert.equal(await head.text(), '');
});

test('same browser reuses an origin and reload sees edits; other browsers have separate lifetimes', async t => {
  const f = await fixture(t);
  const [first, again] = await Promise.all([f.previews.open(f.host, f.file, 'one'), f.previews.open(f.host, f.file, 'one')]);
  assert.equal(first.origin, again.origin);
  const second = await f.previews.open(f.host, f.file, 'two'); assert.notEqual(second.origin, first.origin);
  await fs.writeFile(path.join(f.root, '演示 pages', 'index.html'), 'updated');
  assert.equal(await (await fetch(first.url)).text(), 'updated');
  await f.previews.close('one'); await assert.rejects(fetch(first.url));
  assert.equal((await fetch(second.url)).status, 200);
});

test('rejects outside-project, sensitive, malformed and network file URLs before opening', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, '.env'), 'secret');
  for (const value of [pathToFileURL(path.join(f.root, '..', 'outside.html')).href,
    pathToFileURL(path.join(f.root, '.env')).href, 'file://server/share/page.html',
    'https://example.com/', 'file:///bad%2Fname.html']) {
    await assert.rejects(f.previews.open(f.host, value));
  }
});

test('HTTP view blocks traversal, sensitive paths, writes and foreign Host headers', async t => {
  const f = await fixture(t); const result = await f.previews.open(f.host, f.file);
  await fs.writeFile(path.join(f.root, '.env'), 'secret');
  for (const relative of ['/../outside', '/%2e%2e/outside', '/%2eenv', '/%2Egit/config', '/a%5c..%5csecret', '//other/file'])
    assert.equal(await rawGet(result.origin, relative), 403);
  assert.equal(await rawGet(result.origin, '/anything', { Host: 'attacker.example' }), 403);
  assert.equal((await fetch(result.url, { method: 'POST', body: 'replace' })).status, 405);
  assert.equal((await fetch(new URL('/missing.html', result.origin))).status, 404);
});

test('request-time authorization and project identity are rechecked for existing previews', async t => {
  const f = await fixture(t); let allowed = true;
  const result = await f.previews.open(f.host, f.file, 'one', () => { if (!allowed) throw new Error('revoked'); });
  allowed = false; assert.equal((await fetch(result.url)).status, 403);
  await assert.rejects(f.previews.open(f.host, f.file, 'two', () => { throw new Error('revoked'); }));
  allowed = true;
  f.host.files.rootIdentity = 'changed';
  assert.equal((await fetch(result.url)).status, 403);
});

test('linked files cannot be opened or served through a preview', async t => {
  const f = await fixture(t);
  const original = path.join(f.root, '演示 pages', 'index.html');
  await fs.link(original, path.join(f.root, 'linked.html'));
  await assert.rejects(f.previews.open(f.host, pathToFileURL(path.join(f.root, 'linked.html')).href), { code: 'PATH_UNSUPPORTED' });
});

test('large media streams beyond text-tool limits and supports seeking with byte ranges', async t => {
  const f = await fixture(t);
  const bytes = Buffer.alloc(3 * 1024 * 1024, 42);
  await fs.writeFile(path.join(f.root, 'movie.mp4'), bytes);
  const result = await f.previews.open(f.host, pathToFileURL(path.join(f.root, 'movie.mp4')).href);
  const full = await fetch(result.url);
  assert.equal(full.status, 200); assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  for (const [range, start, end] of [['bytes=10-19', 10, 19], ['bytes=-16', bytes.length - 16, bytes.length - 1],
    [`bytes=${bytes.length - 8}-`, bytes.length - 8, bytes.length - 1]] as const) {
    const part = await fetch(result.url, { headers: { Range: range } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes ${start}-${end}/${bytes.length}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  for (const range of ['bytes=999999999-', 'bytes=-0', 'bytes=2-1', 'bytes=0-1,3-4'])
    assert.equal((await fetch(result.url, { headers: { Range: range } })).status, 416);
});

test('holder reference counting reuses one port across holders, transfers standby ownership, and closes on last release', async t => {
  const f = await fixture(t);
  let activeTabs = 0;
  const openAuth = () => {};
  const reqAuth = () => { if (activeTabs <= 0) throw new Error('no active tab'); };

  // Prewarm standby opens port, but HTTP requests are rejected until an active tab exists.
  const server = await f.previews.ensureServer(f.host, 'proj\0conv\0a', openAuth, 'standby-1', reqAuth);
  assert.equal((await fetch(server.origin + '/%E6%BC%94%E7%A4%BA%20pages/index.html')).status, 403);

  // Claim transfers holder from standby-1 -> tab-1; requests succeed once active tab exists.
  const first = await f.previews.open(f.host, f.file, 'proj\0conv\0a', openAuth, 'tab-1', reqAuth);
  assert.equal(first.origin, server.origin);
  assert.equal(f.previews.transferHolder('proj\0conv\0a', 'standby-1', 'tab-1'), true);
  assert.equal(f.previews.holderCount('proj\0conv\0a'), 1);
  activeTabs = 1;
  assert.equal((await fetch(first.url)).status, 200);

  // Second tab in same scope reuses exact same origin; another scope gets its own port.
  const second = await f.previews.open(f.host, f.file, 'proj\0conv\0a', openAuth, 'tab-2', reqAuth);
  assert.equal(second.origin, first.origin);
  assert.equal(f.previews.holderCount('proj\0conv\0a'), 2);
  activeTabs = 2;

  const otherTask = await f.previews.open(f.host, f.file, 'proj\0conv\0b', openAuth, 'tab-b');
  assert.notEqual(otherTask.origin, first.origin);

  // Closing first tab keeps the shared origin open for second tab.
  activeTabs = 1;
  await f.previews.close('proj\0conv\0a', 'tab-1');
  assert.equal(f.previews.holderCount('proj\0conv\0a'), 1);
  assert.equal((await fetch(second.url)).status, 200);

  // Closing last tab releases the port completely while other task keeps working.
  activeTabs = 0;
  await f.previews.close('proj\0conv\0a', 'tab-2');
  assert.equal(f.previews.holderCount('proj\0conv\0a'), 0);
  await assert.rejects(fetch(second.url));
  assert.equal((await fetch(otherTask.url)).status, 200);
});
