import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixture } from '../scripts/fixture.ts';
import { buildPluginIndex, updatePluginsReadme } from '../scripts/build-plugin-index.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { parsePluginSource } from '../packages/coordinator/src/plugins.ts';
import { DEFAULT_PLUGIN_MARKET_SOURCE, parseMarketSource } from '../packages/coordinator/src/plugin-market.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2f8AAAAASUVORK5CYII=',
  'base64',
);

async function tempDir(t: TestContext, close: () => Promise<unknown> = async () => {}, prefix = 'crossnode-market-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  return dir;
}

async function writeTree(root: string, files: Record<string, string | Buffer>) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}

async function setupBackend(t: TestContext) {
  const closers: Array<() => Promise<unknown>> = [];
  const directory = await tempDir(t, async () => {
    for (const close of closers.reverse()) await close();
  });
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  closers.push(() => host.close());
  const backend = new Backend(host);
  closers.push(() => backend.close());
  const call = async (method: string, params: Record<string, unknown> = {}) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;
  return { directory, host, backend, call, closers };
}

test('parsePluginSource accepts GitHub subdirectory shorthand, tree URLs, and generic ::subpath while rejecting traversal', () => {
  assert.deepEqual(parsePluginSource('ATtacK030130/CrossNode/plugins/quota'), {
    kind: 'git',
    url: 'https://github.com/ATtacK030130/CrossNode.git',
    subpath: 'plugins/quota',
  });
  assert.deepEqual(parsePluginSource('ATtacK030130/CrossNode/plugins/quota#dev'), {
    kind: 'git',
    url: 'https://github.com/ATtacK030130/CrossNode.git',
    ref: 'dev',
    subpath: 'plugins/quota',
  });
  assert.deepEqual(
    parsePluginSource('https://github.com/ATtacK030130/CrossNode/tree/main/plugins/quota'),
    {
      kind: 'git',
      url: 'https://github.com/ATtacK030130/CrossNode.git',
      ref: 'main',
      subpath: 'plugins/quota',
    },
  );
  assert.deepEqual(parsePluginSource('file:///tmp/repo#v1::plugins/alpha'), {
    kind: 'git',
    url: 'file:///tmp/repo',
    ref: 'v1',
    subpath: 'plugins/alpha',
  });

  for (const bad of [
    'ATtacK030130/CrossNode/plugins/../secret',
    'https://github.com/ATtacK030130/CrossNode/tree/main/../secret',
    'ATtacK030130/CrossNode/plugins/quota#-badref',
    'file:///tmp/repo::../escape',
  ]) {
    assert.throws(() => parsePluginSource(bad), { code: 'PLUGIN_SOURCE_INVALID' }, bad);
  }
});

test('parseMarketSource parses GitHub repos, tree URLs, HTTP index URLs, and local folders', () => {
  const gh = parseMarketSource('ATtacK030130/CrossNode');
  assert.equal(gh.kind, 'github');
  assert.equal(gh.indexUrl, 'https://raw.githubusercontent.com/ATtacK030130/CrossNode/main/plugins/index.json');

  const ghCustom = parseMarketSource('https://github.com/acme/tools/tree/next/my-plugins');
  assert.equal(ghCustom.kind, 'github');
  assert.equal(ghCustom.indexUrl, 'https://raw.githubusercontent.com/acme/tools/next/my-plugins/index.json');

  const http = parseMarketSource('http://127.0.0.1:4321/custom/index.json');
  assert.equal(http.kind, 'http');
  assert.equal(http.baseUrl, 'http://127.0.0.1:4321/custom');

  const folder = parseMarketSource(path.resolve('plugins'));
  assert.equal(folder.kind, 'folder');

  assert.throws(() => parseMarketSource('not a valid source'), { code: 'PLUGIN_SOURCE_INVALID' });
});

test('sparse subdirectory git install extracts only the selected plugin and supports updates', async (t) => {
  const f = await setupBackend(t);
  const repo = path.join(f.directory, 'monorepo');
  await writeTree(repo, {
    'README.md': '# Monorepo root\n',
    'plugins/alpha/plugin.json': JSON.stringify({
      id: 'alpha',
      name: 'Alpha Plugin',
      version: '1.0.0',
      description: 'First plugin',
    }),
    'plugins/alpha/host.mjs': `export default (cn) => { cn.handle('ver', () => 'v1'); };`,
    'plugins/beta/plugin.json': JSON.stringify({
      id: 'beta',
      name: 'Beta Plugin',
      version: '1.0.0',
      description: 'Second plugin',
    }),
  });
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });
  git('init', '-b', 'main');
  git('add', '.');
  git('commit', '-m', 'init');

  const source = `${pathToFileURL(repo).href}#main::plugins/alpha`;
  const installed = await f.call('plugins.install', { source });
  assert.equal(installed.id, 'alpha');
  assert.equal(installed.version, '1.0.0');
  assert.equal(await f.call('plugins.call', { id: 'alpha', method: 'ver' }), 'v1');
  // Only the plugin directory was extracted — root files and sibling plugins were not copied in.
  assert.equal(await fs.stat(path.join(installed.path, 'README.md')).then(() => true, () => false), false);
  assert.equal(await fs.stat(path.join(installed.path, 'beta')).then(() => true, () => false), false);

  await writeTree(repo, {
    'plugins/alpha/plugin.json': JSON.stringify({
      id: 'alpha',
      name: 'Alpha Plugin',
      version: '1.1.0',
      description: 'Updated plugin',
    }),
    'plugins/alpha/host.mjs': `export default (cn) => { cn.handle('ver', () => 'v2'); };`,
  });
  git('add', '.');
  git('commit', '-m', 'bump alpha');

  const updated = await f.call('plugins.update', { id: 'alpha' });
  assert.equal(updated.version, '1.1.0');
  assert.equal(await f.call('plugins.call', { id: 'alpha', method: 'ver' }), 'v2');

  await assert.rejects(
    f.call('plugins.install', { source: `${pathToFileURL(repo).href}#main::plugins/missing` }),
    { code: 'PLUGIN_INVALID', message: /找不到插件子目录/ },
  );
});

test('buildPluginIndex validates dedicated PREVIEW.md and cover assets, and updates README table', async (t) => {
  const dir = await tempDir(t, undefined, 'crossnode-index-');
  await writeTree(dir, {
    'README.md': '# Market\n\n<!-- PLUGINS_TABLE_START -->\nold\n<!-- PLUGINS_TABLE_END -->\n',
    'demo/plugin.json': JSON.stringify({
      id: 'demo',
      name: 'Demo',
      version: '1.2.0',
      description: 'Shows a cover',
      author: 'alice',
      icon: '✨',
      cover: 'preview/cover.png',
      screenshots: ['preview/cover.png'],
      tags: ['demo', 'ui'],
    }),
    'demo/PREVIEW.md': '# Demo\n\nDetailed marketplace preview.\n',
    'demo/preview/cover.png': TINY_PNG,
  });

  const index = await buildPluginIndex(dir);
  assert.equal(index.plugins.length, 1);
  assert.equal(index.plugins[0]!.cover, 'preview/cover.png');
  assert.equal(index.plugins[0]!.preview, 'PREVIEW.md');
  assert.equal(index.plugins[0]!.install_source, 'ATtacK030130/CrossNode/plugins/demo');

  const updatedReadme = updatePluginsReadme(await fs.readFile(path.join(dir, 'README.md'), 'utf8'), index);
  assert.match(updatedReadme, /\[Demo\]\(\.\/demo\/PREVIEW\.md\)/);
  assert.match(updatedReadme, /ATtacK030130\/CrossNode\/plugins\/demo/);

  // Missing dedicated PREVIEW.md must fail validation.
  const badDir = await tempDir(t, undefined, 'crossnode-index-bad-');
  await writeTree(badDir, {
    'no-preview/plugin.json': JSON.stringify({
      id: 'no-preview',
      name: 'No Preview',
      version: '1.0.0',
      description: 'Missing PREVIEW.md',
    }),
  });
  await assert.rejects(buildPluginIndex(badDir), /专门介绍文件/);

  // Traversal in cover must fail validation.
  const escapeDir = await tempDir(t, undefined, 'crossnode-index-escape-');
  await writeTree(escapeDir, {
    'secret.png': TINY_PNG,
    'bad/plugin.json': JSON.stringify({
      id: 'bad',
      name: 'Bad',
      version: '1.0.0',
      description: 'Bad cover',
      cover: '../secret.png',
    }),
    'bad/PREVIEW.md': '# Bad\n',
  });
  await assert.rejects(buildPluginIndex(escapeDir), /非法路径片段/);
});

test('plugin marketplace RPCs and workbench asset proxy support custom HTTP and local folder sources', async (t) => {
  const f = await setupBackend(t);
  const assetsRoot = path.join(f.directory, 'static');
  await writeTree(assetsRoot, { 'index.html': '<!doctype html><html><head></head><body></body></html>' });
  const server = new WorkbenchServer(f.host, {
    assetsRoot,
    connectionServiceDirectory: path.join(f.directory, 'unused'),
  });
  f.closers.push(() => server.close());
  const launch = await server.listen();
  const cookie = (await fetch(launch.launch_url, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
  const get = (url: string) => fetch(launch.endpoint + url, { headers: { cookie } });
  const call = async (method: string, params: Record<string, unknown> = {}) =>
    ((await server.backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;

  // 1. Default source check
  const initial = await call('plugins.market.source.get');
  assert.equal(initial.source, null);
  assert.equal(initial.default_source, DEFAULT_PLUGIN_MARKET_SOURCE);
  assert.equal(initial.effective_source, DEFAULT_PLUGIN_MARKET_SOURCE);

  // 2. Custom HTTP marketplace source
  const remoteFiles: Record<string, string | Buffer> = {
    '/index.json': JSON.stringify({
      schema_version: 1,
      repository: 'example/market',
      branch: 'main',
      plugins_root: 'plugins',
      plugins: [
        {
          id: 'spark',
          name: 'Spark',
          version: '2.0.0',
          description: 'A sparkling plugin',
          author: 'bob',
          icon: '⚡',
          cover: 'preview/cover.png',
          screenshots: ['preview/cover.png'],
          tags: ['tools'],
          preview: 'PREVIEW.md',
          path: 'plugins/spark',
          install_source: 'example/market/plugins/spark',
        },
        {
          id: 'plain',
          name: 'Plain',
          version: '0.1.0',
          description: 'No preview file',
          path: 'plugins/plain',
          install_source: 'example/market/plugins/plain',
        },
      ],
    }),
    '/spark/PREVIEW.md': '# Spark\n\n![Cover](preview/cover.png)\n',
    '/spark/preview/cover.png': TINY_PNG,
    '/spark/host.mjs': 'export default () => {};',
  };
  const remote = createServer((req, res) => {
    const body = remoteFiles[req.url ?? ''];
    if (!body) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': Buffer.isBuffer(body) ? 'image/png' : 'text/plain; charset=utf-8' });
    res.end(body);
  });
  await new Promise<void>((resolve) => remote.listen(0, '127.0.0.1', resolve));
  f.closers.push(async () => {
    remote.closeAllConnections();
    await new Promise<void>((resolve) => remote.close(() => resolve()));
  });
  const remoteUrl = `http://127.0.0.1:${(remote.address() as AddressInfo).port}/index.json`;

  const switched = await call('plugins.market.source.set', { source: remoteUrl });
  assert.equal(switched.source, remoteUrl);
  assert.equal(switched.effective_source, remoteUrl);

  const list = await call('plugins.market.list', { refresh: true });
  assert.equal(list.plugins.length, 2);
  const spark = list.plugins.find((p: any) => p.id === 'spark');
  assert.ok(spark.cover_url.startsWith('/plugin-market/asset?'));

  const preview = await call('plugins.market.preview', { id: 'spark' });
  assert.equal(preview.preview_missing, false);
  assert.match(preview.markdown, /# Spark/);

  const missingPreview = await call('plugins.market.preview', { id: 'plain' });
  assert.equal(missingPreview.preview_missing, true);
  assert.equal(missingPreview.markdown, null);

  // Asset proxy: authenticated PNG succeeds; unauthenticated, traversal, and non-image fail.
  const img = await get(spark.cover_url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), TINY_PNG);
  assert.equal((await fetch(launch.endpoint + spark.cover_url)).status, 401);
  assert.equal((await get('/plugin-market/asset?id=spark&file=../secret.png')).status, 404);
  assert.equal((await get('/plugin-market/asset?id=spark&file=host.mjs')).status, 404);

  // 3. Custom local folder marketplace source + direct install from it
  const localMarket = path.join(f.directory, 'local-market');
  await writeTree(localMarket, {
    'local-demo/plugin.json': JSON.stringify({
      id: 'local-demo',
      name: 'Local Demo',
      version: '0.5.0',
      description: 'Served from local disk',
      cover: 'preview/cover.png',
    }),
    'local-demo/PREVIEW.md': '# Local Demo\n\nPreview from disk.\n',
    'local-demo/preview/cover.png': TINY_PNG,
    'local-demo/host.mjs': `export default (cn) => { cn.handle('ping', () => 'pong'); };`,
  });
  await call('plugins.market.source.set', { source: localMarket });
  const localList = await call('plugins.market.list', { refresh: true });
  assert.equal(localList.plugins.length, 1);
  assert.equal(localList.plugins[0].id, 'local-demo');
  assert.equal((await get(localList.plugins[0].cover_url)).status, 200);
  const localPreview = await call('plugins.market.preview', { id: 'local-demo' });
  assert.match(localPreview.markdown, /Preview from disk/);

  const installedLocal = await call('plugins.install', { source: localList.plugins[0].install_source });
  assert.equal(installedLocal.id, 'local-demo');
  assert.equal(await call('plugins.call', { id: 'local-demo', method: 'ping' }), 'pong');

  // 4. Reset back to built-in default
  const reset = await call('plugins.market.source.set', { source: null });
  assert.equal(reset.source, null);
  assert.equal(reset.effective_source, DEFAULT_PLUGIN_MARKET_SOURCE);
});
