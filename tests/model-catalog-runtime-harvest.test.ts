import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { catalogProfileSchema, emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';

async function temporary(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-catalog-harvest-'));
  const shutdown: Array<() => void | Promise<void>> = [];
  t.after(async () => {
    for (const close of shutdown) await close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-catalog-harvest-'));
    await fs.rm(directory, { recursive: true });
  });
  return { directory, beforeRemove: (close: () => void | Promise<void>) => shutdown.push(close) };
}

async function poolFixture(t: TestContext) {
  const { directory, beforeRemove } = await temporary(t);
  await fs.mkdir(path.join(directory, 'capabilities'));
  await fs.writeFile(path.join(directory, 'capabilities', 'original-grant.token'), 'synthetic-original-grant');
  const node = { remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
  const pool = new ConversationRuntimes({ config: () => node } as any), internal = pool as any;
  beforeRemove(() => pool.close());
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const entries: any[] = [], turns: any[] = [], controls: any[] = [], updates: any[] = [];
  const profile = catalogProfileSchema.parse({ provider: 'claude', node_id: 'remote', executable: '/fixture/claude',
    native_config: { kind: 'claude', config_dir: '/home/dev/.claude' } });
  const catalog = { ...emptyModelCatalog('claude'), models: [{ id: 'opus', name: 'Opus',
    reasoning_efforts: [{ id: 'high', name: 'high' }], default_reasoning_effort: null, is_default: true }] };
  const emit = (entry: any, frame: unknown) => internal.receiver(entry)('stdout', Buffer.from(JSON.stringify(frame) + '\n'));
  pool.onModelCatalog = (input, value) => { updates.push({ profile: input, catalog: value }); };
  internal.start = async (entry: any) => {
    entries.push(entry);
    emit(entry, { type: 'crossnode.runtime.ready', protocol_version: 3, control_lease: entry.lease, model_catalog: true });
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/usr/bin/node', mcpScript: '/owned/mcp',
      remove: async () => {}, close: async () => {},
      write: async (_name: string, bytes: string) => { controls.push(JSON.parse(bytes)); },
      prepareTurn: async (_files: unknown, command: any, prepared: () => void, published: () => void) => {
        prepared(); published(); const parsed = JSON.parse(command.bytes); turns.push(parsed);
        emit(entry, { type: 'crossnode.runtime.accepted', id: parsed.id });
        emit(entry, { type: 'crossnode.runtime.done', id: parsed.id, status: 'completed', reusable: true, model_started: true });
      },
    };
  };
  const send = (id: string) => pool.run({ conversationId: 'chat',
    args: { id, node_id: 'remote', provider: 'claude', grant_id: 'original-grant' },
    host: { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() },
    profile: { provider: 'claude', runtime_hash: 'profile', executable: profile.executable, executable_args: [],
      runtime: { web_search: 'disabled', environment_keys: [], native_config: profile.native_config } },
    directory: '/owned/chat', prompt: 'synthetic', images: [], signal: new AbortController().signal,
    confirmedStop: () => false, onDispatch: () => {}, collect: () => {},
  } as any);
  await send('turn-a');
  const seed = (overrides: Record<string, unknown> = {}) => emit(entries[0], {
    type: 'crossnode.runtime.model_catalog_seed', lease: entries[0].lease, session_id: 'turn-a', global_scope: true,
    catalog, ...overrides,
  });
  return { pool, profile, catalog, updates, entries, turns, controls, node, send, seed };
}

test('an accepted worker initialization seeds display metadata after the turn without a control request or grant', async t => {
  const f = await poolFixture(t), entry = f.entries[0];
  const identity = [entry.lease, entry.lastSessionId, entry.binding, entry.completedNativeId];
  f.seed();
  assert.equal(f.updates.length, 1);
  assert.equal(f.updates[0].profile.node_id, 'remote');
  assert.equal(f.updates[0].profile.native_config.config_dir, '/home/dev/.claude');
  assert.deepEqual(f.updates[0].catalog, f.catalog);
  assert.deepEqual([entry.lease, entry.lastSessionId, entry.binding, entry.completedNativeId], identity);
  assert.equal(f.turns.length, 1);
  assert.equal(f.controls.length, 0);
});

test('catalogue seeds reject wrong lease, session, global scope, provider and unadmitted/replaced identities', async t => {
  const f = await poolFixture(t), entry = f.entries[0];
  for (const overrides of [
    { lease: '0'.repeat(48) }, { session_id: 'another-turn' }, { global_scope: false }, { global_scope: undefined },
    { catalog: { ...f.catalog, provider: 'codex' } }, { catalog: { ...f.catalog, reason: 'MODEL_CATALOG_UNAVAILABLE' } },
    { catalog: { ...f.catalog, private_account: 'must-not-pass' } },
  ]) f.seed(overrides);
  entry.catalogAcceptedSessionId = undefined; f.seed(); entry.catalogAcceptedSessionId = 'turn-a';
  f.node.execution_user = 'another-user'; f.seed(); f.node.execution_user = 'dev';
  entry.alive = false; f.seed(); entry.alive = true;
  assert.equal(f.updates.length, 0);
  assert.equal(f.turns.length, 1);
  assert.equal(entry.alive, true);
  f.seed(); assert.equal(f.updates.length, 1);
  await f.send('turn-b'); f.seed();
  assert.equal(f.updates.length, 1, 'the earlier session cannot seed the newly admitted identity');
});

test('failed optional catalogue persistence does not fail or stop the owned conversation', async t => {
  const f = await poolFixture(t), entry = f.entries[0];
  f.pool.onModelCatalog = () => { throw new Error('synthetic disk error'); };
  assert.doesNotThrow(() => f.seed());
  f.pool.onModelCatalog = async () => { throw new Error('synthetic async disk error'); };
  f.seed(); await delay(0);
  assert.equal(entry.alive, true);
  await f.send('turn-b');
  assert.equal(f.turns.length, 2);
  assert.equal(f.entries.length, 1);
});

for (const scenario of [
  { name: 'new Host', optIn: true, projectSettings: false },
  { name: 'older Host', optIn: false, projectSettings: false },
  { name: 'project-specific settings', optIn: true, projectSettings: true },
]) test(`real worker initialization harvest respects ${scenario.name}`, { timeout: 15000 }, async t => {
  const { directory, beforeRemove } = await temporary(t), lease = 'b'.repeat(48);
  const command = path.join(directory, 'command.json'), boot = path.join(directory, 'bootstrap.json');
  const cli = path.join(directory, 'fake.mjs'), log = path.join(directory, 'native.log');
  const config = path.join(directory, 'config'), token = path.join(directory, 'token');
  const bridge = path.join(directory, 'bridge.json'), mcp = path.join(directory, 'mcp.json');
  await fs.mkdir(config);
  if (scenario.projectSettings) {
    await fs.mkdir(path.join(directory, '.claude'));
    await fs.writeFile(path.join(directory, '.claude', 'settings.json'), '{}');
  }
  await fs.writeFile(token, 'synthetic'.repeat(10));
  await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
  await fs.writeFile(mcp, JSON.stringify({ mcpServers: { crossnode: { command: process.execPath,
    args: ['unused.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: bridge } } } }));
  await fs.writeFile(boot, JSON.stringify({ command_file: command, runtime_directory: directory, parent_stdin: true,
    protocol_version: 3, control_lease: lease, ...(scenario.optIn ? { model_catalog_seed: true } : {}) }));
  await fs.writeFile(cli, `
import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
const log=v=>appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n');log({type:'boot'});
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
if(m.type==='control_request'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{
models:[{value:'opus',displayName:'Opus',supportedEffortLevels:['high']}],account:{email:'PRIVATE@example.invalid',token:'PRIVATE_TOKEN'}}}});return;}
if(m.type==='user'){send({type:'system',subtype:'init',session_id:'native-child'});send({...m,session_id:'native-child'});
send({type:'result',subtype:'success',session_id:'native-child',uuid:m.uuid+'-result'});}});
`);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url)), boot],
    { cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stopped = false;
  const closed = new Promise<void>(resolve => child.once('close', () => { stopped = true; resolve(); }));
  beforeRemove(async () => {
    child.stdin.end(); const timer = setTimeout(() => child.kill(), 1500);
    try { await closed; } finally { clearTimeout(timer); }
  });
  const frames: any[] = []; let buffer = '', errors = '';
  child.stdout.on('data', bytes => { buffer += bytes.toString(); for (;;) { const i = buffer.indexOf('\n');
    if (i < 0) break; frames.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1); } });
  child.stderr.on('data', bytes => { errors += bytes.toString(); });
  const until = async (predicate: () => boolean) => {
    const end = Date.now() + 6000;
    while (!predicate()) { if (stopped || Date.now() > end) throw Error('Worker fixture failed: ' + errors); await delay(10); }
  };
  const seeds = () => frames.filter(f => f.type === 'crossnode.runtime.model_catalog_seed');
  const send = async (id: string) => {
    await fs.writeFile(command + '.tmp', JSON.stringify({ id, input: { provider: 'claude', executable: process.execPath,
      executable_args: [cli], mcp_config: mcp, prompt: 'synthetic-' + id, native_cwd: directory,
      ...(scenario.projectSettings ? { native_controls: { provider: 'claude', permission_mode: 'default' } } : {}),
      ...(id !== 'turn-a' ? { resume: 'native-child' } : {}),
      runtime: { web_search: 'disabled', environment_keys: [], native_config: { kind: 'claude', config_dir: config } } } }));
    await fs.rename(command + '.tmp', command);
    await until(() => frames.some(f => f.type === 'crossnode.runtime.done' && f.id === id));
    assert.equal(frames.find(f => f.type === 'crossnode.runtime.done' && f.id === id).status, 'completed', errors);
  };
  await until(() => frames.some(f => f.type === 'crossnode.runtime.ready'));
  await send('turn-a');
  if (scenario.optIn && !scenario.projectSettings) {
    await until(() => seeds().length === 1);
    assert.equal(seeds()[0].lease, lease);
    assert.equal(seeds()[0].session_id, 'turn-a');
    assert.equal(seeds()[0].global_scope, true);
    assert.equal(seeds()[0].catalog.models[0].id, 'opus');
  }
  await send('turn-b');
  await delay(50);
  assert.equal(seeds().length, scenario.optIn && !scenario.projectSettings ? 1 : 0);
  assert.doesNotMatch(JSON.stringify(frames), /PRIVATE_TOKEN|PRIVATE@example/);
  const calls = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.filter(c => c.type === 'boot').length, 1);
  assert.equal(calls.filter(c => c.type === 'user').length, 2);
  assert.equal(calls.filter(c => c.request?.subtype === 'initialize').length, 1);
});
