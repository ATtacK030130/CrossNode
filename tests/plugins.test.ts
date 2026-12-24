import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { parsePluginSource, Plugins } from '../packages/coordinator/src/plugins.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';

const pause = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(read: () => unknown, label: string) {
  const end = Date.now() + 8000;
  while (!(await read())) {
    if (Date.now() > end) assert.fail('Timed out: ' + label);
    await pause();
  }
}
/** Node runs `after` hooks in order, so whatever holds files open must be closed in `close`. */
async function temporary(t: TestContext, close: () => Promise<unknown> = async () => {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-plugins-'));
  t.after(async () => { await close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
  return directory;
}
async function plugin(dir: string, files: Record<string, string>) {
  await fs.mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(dir, name), content);
  return dir;
}
const manifest = (id: string, extra = {}) => JSON.stringify({ id, name: id, version: '1.0.0', ...extra });
const caller = (backend: Backend) => async (method: string, params: unknown = {}, request_id = randomUUID()) =>
  ((await backend.invoke({ api_version: '1', request_id, method, params })) as { data: any }).data;

async function setup(t: TestContext) {
  const closers: Array<() => Promise<unknown>> = [];
  const directory = await temporary(t, async () => { for (const close of closers.reverse()) await close(); });
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  closers.push(() => host.close());
  const backend = new Backend(host);
  closers.push(() => backend.close());
  return { directory, host, backend, call: caller(backend), closers };
}

test('plugin sources: folders, owner/repo, Git addresses with a branch, and everything else is refused', () => {
  assert.deepEqual(parsePluginSource('me/tool'), { kind: 'git', url: 'https://github.com/me/tool.git' });
  assert.deepEqual(parsePluginSource('me/tool#v2'), { kind: 'git', url: 'https://github.com/me/tool.git', ref: 'v2' });
  assert.deepEqual(parsePluginSource('git@example.com:me/tool.git'), { kind: 'git', url: 'git@example.com:me/tool.git' });
  assert.equal(parsePluginSource(`"${os.tmpdir()}"`).kind, 'folder');
  assert.equal(parsePluginSource('~/tool').kind, 'folder');
  for (const bad of ['tool', '--upload-pack=x', 'ext::sh -c x', 'me/tool#--x'])
    assert.throws(() => parsePluginSource(bad), { code: 'PLUGIN_SOURCE_INVALID' }, bad);
});

test('a folder plugin runs in place: calls, Crossnode RPC, events, reload, switch off and removal', async (t) => {
  const f = await setup(t);
  const dir = await plugin(path.join(f.directory, 'hello'), {
    'plugin.json': manifest('hello', { description: 'Demo' }),
    'client.js': 'export default () => {}',
    'host.mjs': `import fs from 'node:fs';
export default async function (cn) {
  const projects = await cn.rpc('projects.list');
  cn.handle('projects', () => projects.length);
  cn.handle('echo', (value) => value);
  cn.handle('nothing', () => {});
  cn.handle('boom', () => { throw new Error('plugin said no'); });
  cn.handle('backend', () => typeof cn.backend.invoke);
  cn.on('plugins.*', (event) => cn.emit('saw', event.payload.plugin_id));
  return () => fs.writeFileSync(cn.dataDir + '/stopped', 'yes');
}`,
  });
  const installed = await f.call('plugins.install', { source: dir });
  assert.equal(installed.id, 'hello');
  assert.equal(installed.host, 'running', installed.error);
  assert.match(installed.client, /^\/plugins\/hello\/[a-f0-9]{8}\/client\.js$/);
  assert.equal(installed.style, null);
  assert.ok((await f.call('plugins.call', { id: 'hello', method: 'projects' })) >= 1);
  assert.deepEqual(await f.call('plugins.call', { id: 'hello', method: 'echo', params: { a: [1] } }), { a: [1] });
  assert.equal(await f.call('plugins.call', { id: 'hello', method: 'nothing' }), null);
  assert.equal(await f.call('plugins.call', { id: 'hello', method: 'backend' }), 'function');
  await assert.rejects(f.call('plugins.call', { id: 'hello', method: 'boom' }), { code: 'PLUGIN_ERROR', message: 'plugin said no' });
  await assert.rejects(f.call('plugins.call', { id: 'hello', method: 'missing' }), { code: 'PLUGIN_METHOD_NOT_FOUND' });
  await assert.rejects(f.call('plugins.install', { source: dir }), { code: 'PLUGIN_EXISTS' });

  await until(() => f.backend.managementEvents(0, 200).some((event) => event.kind === 'plugin.event' &&
    JSON.stringify(event.payload) === JSON.stringify({ plugin_id: 'hello', name: 'saw', payload: 'hello' })), 'plugin event');

  await fs.writeFile(path.join(dir, 'host.mjs'), `export default (cn) => { cn.handle('echo', () => 'edited'); }`);
  const reloaded = await f.call('plugins.reload', { id: 'hello' });
  assert.notEqual(reloaded.revision, installed.revision);
  assert.equal(await f.call('plugins.call', { id: 'hello', method: 'echo' }), 'edited');
  const stopped = path.join(f.backend.plugins.dataRoot, 'hello', 'stopped');
  assert.equal(await fs.readFile(stopped, 'utf8'), 'yes');

  const off = await f.call('plugins.set_enabled', { id: 'hello', enabled: false });
  assert.equal(off.enabled, false);
  assert.equal(off.host, 'stopped');
  assert.equal(f.backend.plugins.active, false);
  await assert.rejects(f.call('plugins.call', { id: 'hello', method: 'echo' }), { code: 'PLUGIN_NOT_RUNNING' });
  await f.call('plugins.set_enabled', { id: 'hello', enabled: true });
  assert.equal(await f.call('plugins.call', { id: 'hello', method: 'echo' }), 'edited');

  await f.call('plugins.remove', { id: 'hello' });
  assert.deepEqual(await f.call('plugins.list'), []);
  assert.ok(await fs.stat(path.join(dir, 'plugin.json')), 'the linked folder belongs to the user');
  assert.ok(await fs.stat(stopped), 'plugin data survives removal');
});

test('a plugin can change Crossnode while it starts, and a stuck handler is released when it is switched off', async (t) => {
  const f = await setup(t);
  const dir = await plugin(path.join(f.directory, 'busy'), {
    'plugin.json': manifest('busy'),
    'host.mjs': `export default async (cn) => {
      await cn.rpc('plugins.list');
      const prefs = await cn.rpc('ui.preferences.get').catch((error) => error.code);
      cn.handle('prefs', () => prefs ?? null);
      cn.handle('stuck', () => new Promise(() => {}));
    }`,
  });
  assert.equal((await f.call('plugins.install', { source: dir })).host, 'running');
  const stuck = f.call('plugins.call', { id: 'busy', method: 'stuck' });
  const outcome = assert.rejects(stuck, { code: 'PLUGIN_NOT_RUNNING' });
  await pause();
  await f.call('plugins.set_enabled', { id: 'busy', enabled: false });
  await outcome;
});

test('a broken plugin is reported, stays installed and works once fixed', async (t) => {
  const f = await setup(t);
  const dir = await plugin(path.join(f.directory, 'broken'), {
    'plugin.json': manifest('broken'), 'host.mjs': `throw new Error('bad start');`,
  });
  const installed = await f.call('plugins.install', { source: dir });
  assert.equal(installed.host, 'failed');
  assert.match(installed.error, /bad start/);
  await fs.writeFile(path.join(dir, 'plugin.json'), '{');
  assert.match((await f.call('plugins.list'))[0].error, /plugin\.json/);
  await fs.writeFile(path.join(dir, 'plugin.json'), manifest('broken'));
  await fs.writeFile(path.join(dir, 'host.mjs'), 'export default () => {}');
  const fixed = await f.call('plugins.reload', { id: 'broken' });
  assert.equal(fixed.host, 'running');
  assert.equal(fixed.error, null);

  for (const [files, pattern] of [
    [{}, /plugin\.json/], [{ 'plugin.json': '{"name":"other"}' }, /id/],
    [{ 'plugin.json': manifest('x', { client: 'none.js' }) }, /none\.js/],
  ] as const)
    await assert.rejects(f.call('plugins.install', { source: await plugin(path.join(f.directory, randomUUID()), files as Record<string, string>) }),
      { code: 'PLUGIN_INVALID', message: pattern });
});

test('Git plugins install a branch, update in place and keep the old version when the new one is invalid', async (t) => {
  const f = await setup(t);
  const repo = await plugin(path.join(f.directory, 'repo'), {
    'plugin.json': manifest('from-git'), 'host.mjs': `export default (cn) => { cn.handle('v', () => 1); }`,
  });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, stdio: 'pipe' });
  git('init', '-b', 'main'); git('add', '.'); git('commit', '-m', 'one');
  const source = pathToFileURL(repo).href + '#main';
  const first = await f.call('plugins.install', { source });
  assert.equal(first.kind, 'git');
  assert.match(first.commit, /^[a-f0-9]{40}$/);
  assert.equal(await f.call('plugins.call', { id: 'from-git', method: 'v' }), 1);

  await fs.writeFile(path.join(repo, 'host.mjs'), `export default (cn) => { cn.handle('v', () => 2); }`);
  git('commit', '-am', 'two');
  const second = await f.call('plugins.update', { id: 'from-git' });
  assert.notEqual(second.commit, first.commit);
  assert.equal(await f.call('plugins.call', { id: 'from-git', method: 'v' }), 2);

  await fs.writeFile(path.join(repo, 'plugin.json'), manifest('renamed'));
  git('commit', '-am', 'three');
  await assert.rejects(f.call('plugins.update', { id: 'from-git' }), { code: 'PLUGIN_INVALID' });
  assert.equal(await f.call('plugins.call', { id: 'from-git', method: 'v' }), 2);
  assert.equal((await f.call('plugins.list'))[0].commit, second.commit);

  await f.call('plugins.remove', { id: 'from-git' });
  assert.deepEqual(await fs.readdir(f.backend.plugins.root), []);
  await assert.rejects(f.call('plugins.install', { source: pathToFileURL(path.join(f.directory, 'nowhere')).href }), { code: 'PLUGIN_DOWNLOAD_FAILED' });
  assert.deepEqual(await fs.readdir(f.backend.plugins.root), []);
});

test('the starter plugin works as created', async (t) => {
  const f = await setup(t);
  const params = { id: 'my-first', name: '我的 "插件"', directory: f.directory };
  const created = await f.call('plugins.create', params);
  assert.equal(created.host, 'running', created.error);
  assert.equal(created.name, params.name);
  await f.call('plugins.call', { id: 'my-first', method: 'write', params: '你好' });
  assert.equal(await f.call('plugins.call', { id: 'my-first', method: 'read' }), '你好');
  const client = await import(pathToFileURL(path.join(created.path, 'client.js')).href);
  assert.equal(typeof client.default, 'function');
  assert.equal(await fs.readFile(path.join(created.path, 'README.md'), 'utf8'),
    (await fs.readFile('docs/PLUGINS.md', 'utf8')).replaceAll('\r\n', '\n'), 'docs/PLUGINS.md is the guide every plugin gets');
  await f.call('plugins.remove', { id: 'my-first' });
  await assert.rejects(f.call('plugins.create', params), { code: 'PLUGIN_FOLDER_EXISTS' });
});

test('after a restart plugins start again; one that took Crossnode down stays off; safe start runs none', async (t) => {
  const directory = await temporary(t);
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const good = await plugin(path.join(directory, 'good'), { 'plugin.json': manifest('good'), 'host.mjs': `export default (cn) => { cn.handle('ok', () => true); }` });
  const bad = await plugin(path.join(directory, 'bad'), { 'plugin.json': manifest('bad'), 'host.mjs': 'export default () => {}' });
  const session = async (work: (backend: Backend, call: ReturnType<typeof caller>) => Promise<void>) => {
    const host = await Host.open(fixture.config);
    await host.listen();
    const backend = new Backend(host);
    try { await work(backend, caller(backend)); } finally { await backend.close(); await host.close(); }
  };
  await session(async (backend, call) => {
    await call('plugins.install', { source: good });
    await call('plugins.install', { source: bad });
    const row = JSON.parse(String(backend.db.prepare(`SELECT record_json FROM plugins WHERE id='bad'`).get()!.record_json));
    assert.equal(row.starting, false);
    // What a crash during startup leaves on disk.
    backend.db.prepare(`UPDATE plugins SET record_json=? WHERE id='bad'`).run(JSON.stringify({ ...row, starting: true }));
    // Closing would tidy the in-memory copy, which never had the flag.
  });
  await session(async (backend, call) => {
    await until(async () => (await call('plugins.list')).find((item: any) => item.id === 'good').host === 'running', 'good plugin');
    const item = (await call('plugins.list')).find((entry: any) => entry.id === 'bad');
    assert.equal(item.enabled, false);
    assert.ok(item.error);
    assert.equal(await call('plugins.call', { id: 'good', method: 'ok' }), true);
    const safe = new Plugins(backend, fixture.config.state_dir, true);
    await safe.start();
    assert.equal(safe.active, false);
    assert.ok((await safe.list()).every((entry) => !entry.enabled && entry.host !== 'running'));
    await safe.close();
  });
});

test('the workbench serves plugin files to the owner only, and widens network access only while a plugin is on', async (t) => {
  const f = await setup(t);
  const assetsRoot = path.join(f.directory, 'static');
  await plugin(assetsRoot, { 'index.html': '<!doctype html><html><head></head><body></body></html>', 'app.js': '' });
  const server = new WorkbenchServer(f.host, { assetsRoot, connectionServiceDirectory: path.join(f.directory, 'unused') });
  f.closers.push(() => server.close());
  const launch = await server.listen();
  const cookie = (await fetch(launch.launch_url, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const get = (url: string) => fetch(launch.endpoint + url, { headers: { cookie } });
  const csp = async () => (await get('/')).headers.get('content-security-policy')!;
  const before = await csp();
  assert.match(before, /connect-src 'self';/);
  assert.doesNotMatch(before, /https:/);

  const dir = await plugin(path.join(f.directory, 'web'), {
    'plugin.json': manifest('web'), 'client.js': 'export default () => {}', 'client.css': 'body{}', '图 片.svg': '<svg/>',
  });
  const info = await caller(server.backend)('plugins.install', { source: dir });
  const script = await get(info.client);
  assert.equal(script.status, 200);
  assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await script.text(), 'export default () => {}');
  assert.equal((await get(info.style)).headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal((await get(`/plugins/web/x/${encodeURIComponent('图 片.svg')}`)).status, 200);
  assert.equal((await fetch(launch.endpoint + info.client)).status, 401);
  for (const missing of ['/plugins/web/x/none.js', '/plugins/other/x/client.js', '/plugins/web/x/..%2f..%2fstatic%2fapp.js', '/plugins/web/x/'])
    assert.equal((await get(missing)).status, 404, missing);

  const during = await csp();
  assert.match(during, /connect-src 'self' https:/);
  assert.match(during, /frame-src 'self' https:/);
  assert.match(during, /img-src 'self' data: blob:;/);
  assert.match(during, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.match(await (await get('/')).text(), /name="crossnode-plugins"/);
  await caller(server.backend)('plugins.set_enabled', { id: 'web', enabled: false });
  assert.equal((await get(info.client)).status, 404);
  assert.match(await csp(), /connect-src 'self';/);
});
