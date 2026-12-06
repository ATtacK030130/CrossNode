import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ClientChannel } from 'ssh2';
import { loadAgent } from '../packages/coordinator/src/agent-loading.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw Error('Loading fixture did not reach the expected stage.');
    await tick();
  }
}
class Channel extends EventEmitter {
  stderr = new PassThrough();
  source = '';
  closes = 0;
  destroys = 0;
  reply: () => void = () => {};
  end(source: string) { this.source = source; queueMicrotask(() => this.reply()); }
  close() { this.closes++; this.emit('close', 0); }
  destroy() { this.destroys++; }
}
function fixture(windows = false) {
  const channel = new Channel();
  const profile = { node_id: 'server', provider: 'codex' as const,
    executable: windows ? 'C:/Agent Folder/codex.exe' : '/opt/codex',
    executable_args: [], environment_keys: [], web_search: 'disabled' as const };
  const config = { id: 'server', name: 'Fixture', host: 'example.test', username: 'dev',
    port: 22, host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    remote_root: windows ? 'C:/Users/dev/.crossnode' : '/home/dev/.crossnode',
    remote_node: windows ? 'C:/Program Files/nodejs/node.exe' : '/usr/bin/node',
    ...(windows ? { remote_platform: 'windows' as const } : {}) };
  let connectionSignal: AbortSignal | undefined;
  const commands: Array<{ command: string; signal?: AbortSignal }> = [];
  const nodes = { config: () => config, get: () => { throw Error('Deferred catalogs must not be seeded.'); },
    ensureConnected: async (_id: string, signal?: AbortSignal) => { connectionSignal = signal; },
    exec: async (_id: string, command: string, options: { signal?: AbortSignal }) => {
      commands.push({ command, signal: options.signal });
      return channel as unknown as ClientChannel;
    } } as unknown as Nodes;
  return { channel, profile, config, nodes, commands, connectionSignal: () => connectionSignal };
}

test('Agent load deadline includes a connection dependency that ignores cancellation', async t => {
  const f = fixture(), connected = deferred<void>();
  let signal: AbortSignal | undefined;
  t.mock.method(f.nodes, 'ensureConnected', async (_id: string, input?: AbortSignal) => {
    signal = input; await connected.promise;
  });
  const request = loadAgent({ profile: f.profile }, f.nodes, undefined, { timeoutMs: 25 });
  await assert.rejects(request, { code: 'AGENT_LOAD_TIMEOUT' });
  assert.equal(signal?.aborted, true);
  connected.resolve(); await tick();
  assert.equal(f.commands.length, 0, 'late connection completion cannot open a loading channel');
});

test('Agent load deadline includes SSH acquisition and disposes a late channel without sending the bundle', async t => {
  const f = fixture(true), opening = deferred<ClientChannel>();
  let signal: AbortSignal | undefined;
  t.mock.method(f.nodes, 'exec', async (_id: string, _command: string, options: { signal?: AbortSignal }) => {
    signal = options.signal; return opening.promise;
  });
  const request = loadAgent({ profile: f.profile }, f.nodes, undefined, { timeoutMs: 100 });
  await assert.rejects(request, { code: 'AGENT_LOAD_TIMEOUT' });
  assert.equal(signal?.aborted, true);
  assert.equal(signal, f.connectionSignal());
  opening.resolve(f.channel as unknown as ClientChannel); await tick();
  assert.equal(f.channel.source, '');
  assert.equal(f.channel.closes, 1); assert.equal(f.channel.destroys, 1);
  f.channel.emit('error', Error('late channel failure'));
});

test('connection and response reading share one deadline rather than restarting the clock', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), connected = deferred<void>();
  let connecting = false;
  t.mock.method(f.nodes, 'ensureConnected', async () => { connecting = true; await connected.promise; });
  const request = loadAgent({ profile: f.profile }, f.nodes, undefined, { timeoutMs: 100 });
  const outcome = assert.rejects(request, { code: 'AGENT_LOAD_TIMEOUT' });
  await until(() => connecting);
  t.mock.timers.tick(60); connected.resolve();
  await until(() => f.channel.source.length > 0);
  t.mock.timers.tick(39); assert.equal(f.channel.closes, 0);
  t.mock.timers.tick(1); await outcome;
  assert.equal(f.channel.closes, 1); assert.equal(f.channel.destroys, 1);
  assert.equal(f.commands[0].signal?.aborted, true);
});

test('caller cancellation covers queued SSH work and detaches its listener', async t => {
  const f = fixture(), opening = deferred<ClientChannel>(), parent = new AbortController();
  let waiting = false;
  t.mock.method(f.nodes, 'exec', async () => { waiting = true; return opening.promise; });
  const request = loadAgent({ profile: f.profile }, f.nodes, undefined, { signal: parent.signal });
  const outcome = assert.rejects(request, { code: 'CANCELLED' });
  await until(() => waiting);
  parent.abort(); await outcome;
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
  opening.resolve(f.channel as unknown as ClientChannel); await tick();
  assert.equal(f.channel.source, ''); assert.equal(f.channel.closes, 1);
});

test('already cancelled Agent load never prepares the node', async t => {
  const f = fixture(), parent = new AbortController();
  let prepared = false;
  t.mock.method(f.nodes, 'ensureConnected', async () => { prepared = true; });
  parent.abort();
  await assert.rejects(loadAgent({ profile: f.profile }, f.nodes, undefined, { signal: parent.signal }), { code: 'CANCELLED' });
  assert.equal(prepared, false); assert.equal(f.commands.length, 0);
});

for (const windows of [false, true]) test(`Agent metadata loads through the ${windows ? 'Windows' : 'Linux'} command path without seeding a deferred catalog`, async () => {
  const f = fixture(windows), parent = new AbortController();
  f.channel.reply = () => {
    const bytes = Buffer.from(JSON.stringify({ profile: f.profile,
      catalog: { ...emptyModelCatalog('codex', 'MODEL_CATALOG_DEFERRED'), models: [
        { id: 'fixture-model', name: '模型你好', reasoning_efforts: [], default_reasoning_effort: null, is_default: true } ] },
      loaded: true, configuration_ready: true, issues: [], model_called: false, registered: false }));
    for (let index = 0; index < bytes.length; index += 7) f.channel.emit('data', bytes.subarray(index, index + 7));
    f.channel.emit('close', 0);
  };
  const result = await loadAgent({ profile: f.profile }, f.nodes, undefined, { signal: parent.signal });
  assert.equal(result.loaded, true);
  assert.equal(result.catalog.models[0].name, '模型你好');
  assert.equal(result.existing_profile, null);
  assert.ok(f.channel.source.length > 0);
  assert.equal(f.channel.closes, 1); assert.equal(f.channel.destroys, 0);
  assert.equal(f.connectionSignal(), f.commands[0].signal);
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
  if (windows) assert.match(f.commands[0].command, /powershell\.exe/);
  else assert.match(f.commands[0].command, /^exec /);
});

test('active loading cancellation closes only its owned channel and ignores late output/errors', async () => {
  const f = fixture(), parent = new AbortController();
  const request = loadAgent({ profile: f.profile }, f.nodes, undefined, { signal: parent.signal });
  const outcome = assert.rejects(request, { code: 'CANCELLED' });
  await until(() => f.channel.source.length > 0);
  parent.abort(); await outcome;
  assert.equal(f.channel.closes, 1); assert.equal(f.channel.destroys, 1);
  f.channel.emit('data', Buffer.from('{"late":true}'));
  f.channel.emit('error', Error('late error'));
  assert.equal(f.channel.closes, 1);
});
