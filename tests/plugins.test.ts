import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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

test('per-turn plugin guidance replaces old settings and is withdrawn immediately', async t => {
  const f = await setup(t);
  const id = 'guidance';
  const dir = await plugin(path.join(f.directory, id), {
    'plugin.json': manifest(id),
    'client.js': 'export default () => {}',
    'host.mjs': `export default cn => {
      cn.provideReplyImages();
      cn.setTurnGuidance('standard');
      cn.handle('select', value => cn.setTurnGuidance(value));
    }`,
  });
  await f.call('plugins.install', { source: dir });
  assert.equal(f.backend.sessions.pluginProvidesReplyImages!(), true);
  const read = () => f.backend.sessions.pluginTurnGuidance!('fixture');
  const select = (params: string | null) => f.call('plugins.call', { id, method: 'select', params });
  assert.match(read(), /standard/);
  for (let n = 0; n < 14; n++) assert.match(read(), /standard/);
  await select('minimal');
  assert.match(read(), /minimal/);
  assert.doesNotMatch(read(), /standard/);
  await assert.rejects(select('x'.repeat(601)));
  await select(null);
  assert.equal(read(), '');
  await select('active');
  assert.match(read(), /active/);
  await f.call('plugins.set_enabled', { id, enabled: false });
  assert.equal(read(), '');
  assert.equal(f.backend.sessions.pluginProvidesReplyImages!(), false);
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

test('reloading reads every file of the plugin again, and nothing outside its folder', async (t) => {
  const f = await setup(t);
  // A folder name that needs escaping in an address.
  const dir = path.join(f.directory, 'many #1 文件');
  await fs.mkdir(path.join(dir, 'lib'), { recursive: true });
  await fs.mkdir(path.join(dir, 'node_modules', 'dep'), { recursive: true });
  await fs.writeFile(path.join(f.directory, 'outside.mjs'), 'export const outside = {}; globalThis.outsideLoads = (globalThis.outsideLoads ?? 0) + 1;');
  t.after(() => { delete (globalThis as any).outsideLoads; });
  const write = (n: number) => plugin(dir, {
    'plugin.json': manifest('many'),
    'host.mjs': `import { createRequire } from 'node:module';
import { direct, state } from './lib/direct.mjs';
import data from './data.json' with { type: 'json' };
import common from './common.cjs';
import dep from 'dep';
import passed, { n as named } from './passes-on.cjs';
import '../outside.mjs';
const require = createRequire(import.meta.url);
export default (cn) => {
  cn.handle('read', async () => ({
    direct: direct(), data: data.n, common: common.n, nested: common.nested, dep, required: require('./required.cjs').n,
    later: (await import('./later.mjs')).n, fromCommon: (await common.later()).n, passed: passed.n, named,
  }));
  cn.handle('shared', async () => (await import('./lib/direct.mjs')).state === state && (await common.direct()).state === state);
};`,
    'lib/direct.mjs': `import { n } from './deep.mjs'; export const state = {}; export const direct = () => n;`,
    'lib/deep.mjs': `export const n = ${n};`,
    'data.json': `{"n":${n}}`,
    'common.cjs': `module.exports = { n: ${n}, nested: require('./nested.cjs').n, later: () => import('./from-common.mjs'), direct: () => import('./lib/direct.mjs') };`,
    'nested.cjs': `exports.n = ${n};`,
    'required.cjs': `exports.n = ${n};`,
    'passes-on.cjs': `module.exports = require('./lib/passed.cjs');`,
    'lib/passed.cjs': `exports.n = ${n};`,
    'later.mjs': `export const n = ${n};`,
    'from-common.mjs': `export const n = ${n};`,
    'node_modules/dep/package.json': '{"type":"module","exports":"./index.js"}',
    'node_modules/dep/index.js': `export default ${n};`,
  });
  const all = (n: number) => ({ direct: n, data: n, common: n, nested: n, dep: n, required: n, later: n, fromCommon: n, passed: n, named: n });
  const call = (method: string) => f.call('plugins.call', { id: 'many', method });
  await write(1);
  const installed = await f.call('plugins.install', { source: dir });
  assert.equal(installed.host, 'running', installed.error);
  assert.deepEqual(await call('read'), all(1));
  assert.equal(await call('shared'), true, 'one load has one copy of each module');
  await write(2);
  assert.equal((await f.call('plugins.reload', { id: 'many' })).error, null);
  assert.deepEqual(await call('read'), all(2));
  assert.equal(await call('shared'), true);
  await write(3);
  await f.call('plugins.set_enabled', { id: 'many', enabled: false });
  await f.call('plugins.set_enabled', { id: 'many', enabled: true });
  assert.deepEqual(await call('read'), all(3));
  assert.equal((globalThis as any).outsideLoads, 1);

  // The error names the file it is in, and the fixed file is read after a failed load too.
  await fs.writeFile(path.join(dir, 'lib', 'deep.mjs'), `export const n = 0; throw new Error('deep broke');`);
  assert.match((await f.call('plugins.reload', { id: 'many' })).error, /deep broke[\s\S]*deep\.mjs/);
  await write(4);
  assert.equal((await f.call('plugins.reload', { id: 'many' })).error, null);
  assert.deepEqual(await call('read'), all(4));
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

test('a failing event listener is reported once and the plugin keeps running', async (t) => {
  const f = await setup(t);
  const dir = await plugin(path.join(f.directory, 'listener'), {
    'plugin.json': manifest('listener'),
    // Different text each time, and it also hears the change its own error causes.
    'host.mjs': `export default (cn) => {
      let calls = 0;
      cn.handle('calls', () => calls);
      cn.on('*', () => { throw new Error('listener failed ' + ++calls); });
    }`,
  });
  await f.call('plugins.install', { source: dir });
  const item = async () => (await f.call('plugins.list'))[0];
  await until(async () => (await item()).error, 'listener error');
  const changes = () => Number(f.backend.db.prepare(`SELECT COUNT(*) n FROM management_events WHERE kind='plugins.changed'`).get()!.n);
  const reported = changes();
  const { error, host, enabled } = await item();
  assert.match(error, /listener failed 1\n[\s\S]*host\.mjs/);
  assert.equal(host, 'running');
  assert.equal(enabled, true);
  await until(async () => (await f.call('plugins.call', { id: 'listener', method: 'calls' })) > 1, 'later events still arrive');
  await pause(1200);
  assert.equal(changes(), reported, 'an error does not announce itself forever');
  assert.equal((await item()).error, error);
  await fs.writeFile(path.join(dir, 'host.mjs'), 'export default () => {}');
  assert.equal((await f.call('plugins.reload', { id: 'listener' })).error, null);
});

test('an uncaught error in a plugin is shown on that plugin and Crossnode survives; its own errors still end it', async (t) => {
  const directory = await temporary(t);
  const failures: Record<string, string> = {
    timer: `export default () => { setInterval(() => { throw new Error('timer broke'); }, 20); }`,
    loading: `setTimeout(() => { throw new Error('loading broke'); }, 20);`,
    rejection: `export default () => { void Promise.reject('rejection broke'); }`,
    child: `import { spawn } from 'node:child_process'; export default () => { setTimeout(() => spawn('no-such-program-broke'), 20); }`,
    rpc: `export default (cn) => { void cn.rpc('conversations.get', { conversation_id: 'chat-broke' }); }`,
    handler: `export default (cn) => { cn.handle('go', () => { setTimeout(() => { throw new Error('handler broke'); }, 20); }); }`,
    listener: `export default (cn) => { cn.on('plugins.*', () => { setTimeout(() => { throw new Error('listener broke'); }, 20); }); }`,
    called: `export default () => { globalThis.fromCrossnode = () => { throw new Error('called broke'); }; }`,
    stopped: `export default () => { setInterval(() => { throw new Error('stopped broke'); }, 20); }`,
    good: `export default (cn) => { cn.handle('ok', () => true); cn.handle('rpc', () => cn.rpc('projects.list')); }`,
  };
  for (const [id, source] of Object.entries(failures))
    await plugin(path.join(directory, id), { 'plugin.json': manifest(id), 'host.mjs': source });
  const repository = (file: string) => JSON.stringify(new URL('../' + file, import.meta.url).href);
  // The test runner has its own handler for uncaught errors, so this needs a plain process.
  const script = path.join(directory, 'run.mjs');
  await fs.writeFile(script, `
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const { createFixture } = await import(${repository('scripts/fixture.ts')});
const { Host } = await import(${repository('packages/p0-host/src/host.ts')});
const { Backend } = await import(${repository('packages/coordinator/src/backend.ts')});
const directory = ${JSON.stringify(directory)};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fixture = await createFixture(path.join(directory, 'fixture'));
const host = await Host.open(fixture.config);
await host.listen();
const backend = new Backend(host);
const call = async (method, params = {}) => (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })).data;
for (const id of ${JSON.stringify(Object.keys(failures))}) await call('plugins.install', { source: path.join(directory, id) });
await call('plugins.call', { id: 'handler', method: 'go' });
setTimeout(() => globalThis.fromCrossnode(), 20);
await call('plugins.set_enabled', { id: 'stopped', enabled: false });
const expected = ['timer', 'loading', 'rejection', 'child', 'rpc', 'handler', 'listener', 'called'];
let list;
for (let i = 0; i < 100; i++) {
  list = await call('plugins.list');
  if (expected.every((id) => list.find((item) => item.id === id).error)) break;
  await pause(50);
}
await pause(200);
console.log('RESULT ' + JSON.stringify({
  errors: Object.fromEntries(list.map(({ id, error, host }) => [id, { error, host }])),
  ok: await call('plugins.call', { id: 'good', method: 'ok' }),
}));
// Work a plugin asked Crossnode for is Crossnode's: a bug in it is not the plugin's to absorb.
const invoke = backend.invoke.bind(backend);
backend.invoke = (request) => {
  if (request.method === 'projects.list') setTimeout(() => { throw new Error('Crossnode broke'); }, 20);
  return invoke(request);
};
await call('plugins.call', { id: 'good', method: 'rpc' });
await pause(3000);
console.log('STILL RUNNING');
process.exit(0);
`);
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  const line = result.stdout.split(/\r?\n/).find((entry) => entry.startsWith('RESULT '));
  assert.ok(line, result.stdout + result.stderr);
  const { errors, ok } = JSON.parse(line.slice(7));
  for (const id of ['timer', 'loading', 'rejection', 'handler', 'listener', 'called'])
    assert.match(errors[id].error ?? '', new RegExp(`${id} broke`), id);
  assert.match(errors.child.error, /no-such-program-broke/);
  assert.ok(errors.rpc.error);
  for (const id of ['timer', 'child', 'rpc', 'listener']) assert.equal(errors[id].host, 'running', id);
  assert.equal(errors.good.error, null);
  assert.equal(errors.stopped.error, null, 'a plugin that is off does not show what its leftovers do');
  assert.equal(ok, true);
  assert.equal((result.stderr.match(/\[plugin timer\]/g) ?? []).length, 1, 'the same error is logged once');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Crossnode broke/);
  assert.doesNotMatch(result.stdout, /STILL RUNNING/);
});

test('Git plugins install a branch, update in place and keep the old version when the new one is invalid', async (t) => {
  const f = await setup(t);
  const repo = await plugin(path.join(f.directory, 'repo'), {
    'plugin.json': manifest('from-git'), 'host.mjs': `import { v } from './v.mjs'; export default (cn) => { cn.handle('v', () => v); }`,
    'v.mjs': 'export const v = 1;',
  });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, stdio: 'pipe' });
  git('init', '-b', 'main'); git('add', '.'); git('commit', '-m', 'one');
  const source = pathToFileURL(repo).href + '#main';
  const first = await f.call('plugins.install', { source });
  assert.equal(first.kind, 'git');
  assert.match(first.commit, /^[a-f0-9]{40}$/);
  assert.equal(await f.call('plugins.call', { id: 'from-git', method: 'v' }), 1);

  await fs.writeFile(path.join(repo, 'v.mjs'), 'export const v = 2;');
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
