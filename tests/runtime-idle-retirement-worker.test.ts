import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { requestRuntimeIdleStop } from '../packages/agent-host/src/runtime-idle-retirement.ts';
import { durableJournalFilename, durableLeaseDigest } from '../packages/agent-host/src/durable-runtime.ts';
import { runtimeShutdownFilename } from '../packages/agent-host/src/runtime-shutdown.ts';

async function fixture(t: TestContext, holdInitial: boolean | 'startup' = false, expiry?: { safe: boolean; ttl: number }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-idle-worker-')); await fs.chmod(directory, 0o700);
  const lease = 'e'.repeat(48), log = path.join(directory, 'fixture.log'), busy = path.join(directory, 'busy'), hold = path.join(directory, 'initial-hold');
  if (holdInitial) await fs.writeFile(hold, 'hold');
  const entry = fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url));
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', target: 'node24', format: 'esm', write: false,
    banner: { js: "import{createRequire as fixtureRequire}from'node:module';const require=fixtureRequire(import.meta.url);" },
    plugins: [{ name: 'idle-runtime-fixture', setup(b) {
      b.onResolve({ filter: /claude-(?:sdk-)?runtime\.ts$/ }, () => ({ path: 'idle-runtime', namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
        import fs from 'node:fs';
        export async function prepareClaudeSdkRuntime(){
          if (${holdInitial==='startup'}) {
            fs.appendFileSync(${JSON.stringify(log)},'startup\\n');
            while(fs.existsSync(${JSON.stringify(hold)}))await new Promise(r=>setTimeout(r,10));
          }
          let alive=true;return {
          get alive(){return alive;},sessionId:'initial-native-id',get idleForRetirement(){return alive&&!fs.existsSync(${JSON.stringify(busy)});},
          prepareInitialContext:async()=>{while(alive&&fs.existsSync(${JSON.stringify(hold)}))await new Promise(r=>setTimeout(r,10));fs.appendFileSync(${JSON.stringify(log)},'initial-read\\n');return {native_session_id:'initial-native-id',used_tokens:12345,window_tokens:1000000,used_percent:1.2345,quality:'estimated',observed_at:new Date().toISOString()};},
          close:async()=>{alive=false;fs.appendFileSync(${JSON.stringify(log)},'closed\\n');},
          prompt:async(input)=>{input.onSubmissionStarted?.();fs.appendFileSync(${JSON.stringify(log)},'prompt\\n');
            input.emit({type:'system',subtype:'init',session_id:'initial-native-id'});
            input.emit({type:'result',subtype:'success',session_id:'initial-native-id',result:'fixture'});
            return {status:'completed',sessionId:'initial-native-id',reusable:true};}
        };}export const createClaudeRuntime=prepareClaudeSdkRuntime;` }));
    } }] });
  const worker = path.join(directory, 'worker.mjs'), bootstrap = path.join(directory, 'bootstrap.json');
  const command = path.join(directory, 'runtime-command-' + lease + '.json');
  const mcp = path.join(directory, 'turn.mcp.json'), bridge = path.join(directory, 'turn.bridge.json'), token = path.join(directory, 'turn.token');
  await fs.writeFile(token, 'f'.repeat(64)); await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
  await fs.writeFile(mcp, JSON.stringify({ mcpServers: { crossnode: { command: process.execPath, args: ['unused.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: bridge } } } }));
  const input = { provider: 'claude', executable: process.execPath, executable_args: [], mcp_config: mcp,
    native_controls: { provider: 'claude', permission_mode: 'default' }, native_cwd: directory };
  await fs.writeFile(worker, result.outputFiles[0].text);
  await fs.writeFile(bootstrap, JSON.stringify({ protocol_version: 3, durable: true, parent_stdin: false,
    ...(expiry?.safe ? { safe_prewarm_expiry: true } : {}),
    initial_context: true, control_lease: lease, runtime_directory: directory, command_file: command,
    prewarm: { expires_at: Date.now() + (expiry?.ttl ?? 25000), mcp: { command: process.execPath, args: ['unused.mjs'] },
      input: { ...input, mcp_config: path.join(directory, 'runtime-prewarm-mcp.json') } } }), { mode: 0o600 });
  const child = spawn(process.execPath, [worker, bootstrap], { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = ''; child.stderr.on('data', b => { errors += b; }); child.stdout.resume();
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const journal = path.join(directory, durableJournalFilename(durableLeaseDigest(lease)));
  const frames = async (): Promise<any[]> => {
    try { return (await fs.readFile(journal, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line).frame); }
    catch { return []; }
  };
  const until = async (predicate: (frames: any[]) => boolean) => {
    for (let i = 0; i < 1000; i++) { const found = await frames(); if (predicate(found)) return found;
      if (child.exitCode !== null) throw Error(errors || 'Worker closed before condition');
      await new Promise(resolve => setTimeout(resolve, 10)); }
    throw Error('Worker condition not observed: ' + errors);
  };
  t.after(async () => { await fs.unlink(hold).catch(() => {}); if (child.exitCode === null) child.kill('SIGTERM'); await closed;
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir())); await fs.rm(directory, { recursive: true }); });
  const expected = holdInitial==='startup' ? 'preparing' : 'ready';
  await until(frames => frames.some(frame => frame.type === 'crossnode.runtime.prewarm' && frame.state === expected));
  return { directory, lease, busy, hold, log, child, closed, until, frames,
    request: (session: string | null = null, native = 'initial-native-id') => requestRuntimeIdleStop(directory, lease, { session_id: session, native_session_id: native }),
    async send(id: string) { const temporary = command + '.tmp'; await fs.writeFile(temporary, JSON.stringify({ id, input: { ...input, prompt: 'synthetic input' } })); await fs.rename(temporary, command); },
  };
}

test('a turn admitted during Claude SDK startup claims once without a speculative context read', {timeout:20000}, async t => {
  const f = await fixture(t,'startup');
  await f.send('early');
  await f.until(frames => frames.some(frame => frame.type==='crossnode.runtime.accepted'));
  await fs.unlink(f.hold);
  const frames = await f.until(frames => frames.some(frame => frame.type==='crossnode.runtime.done'));
  assert.deepEqual(frames.filter(frame=>frame.type==='crossnode.runtime.prewarm').map(frame=>frame.state),
    ['preparing','ready','claimed']);
  assert.equal(await fs.readFile(f.log,'utf8'),'startup\nprompt\n');
  assert.equal((await f.request('early')).status,'stopped');
  assert.equal(await f.closed,0);
});

test('fresh candidate cannot retire while initialization is pending and retires after its exact identity settles', { timeout: 20000 }, async t => {
  const f = await fixture(t, true);
  assert.equal((await f.request()).status, 'busy');
  await fs.unlink(f.hold);
  await f.until(frames => frames.some(frame => frame.type === 'crossnode.runtime.initial_context'));
  assert.equal((await f.request(null, 'foreign-native')).status, 'busy');
  assert.equal((await f.request()).status, 'stopped');
  assert.equal(await f.closed, 0);
  assert.equal((await f.frames()).some(frame => frame.type === 'crossnode.runtime.accepted'), false);
  const owner = JSON.parse(await fs.readFile(path.join(f.directory, 'runtime-durable-owner.json'), 'utf8'));
  assert.equal(owner.state, 'closed');
});

test('parent result with native child work remains resident, and only exact settled turn can retire', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  await f.until(frames => frames.some(frame => frame.type === 'crossnode.runtime.initial_context'));
  await fs.writeFile(f.busy, 'native child still running');
  await f.send('turn-one');
  await f.until(frames => frames.some(frame => frame.type === 'crossnode.runtime.done' && frame.id === 'turn-one'));
  assert.equal((await f.request('turn-one')).status, 'busy');
  await fs.unlink(f.busy);
  assert.equal((await f.request('old-turn')).status, 'busy');
  assert.equal((await f.request(null)).status, 'busy');
  assert.equal((await f.request('turn-one')).status, 'stopped');
  assert.equal(await f.closed, 0);
});

test('newly published input wins over an old idle-retirement identity without replay', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  await f.until(frames => frames.some(frame => frame.type === 'crossnode.runtime.initial_context'));
  await f.send('new-turn');
  assert.equal((await f.request(null)).status, 'busy');
  await f.until(frames => frames.some(frame => frame.type === 'crossnode.runtime.done' && frame.id === 'new-turn'));
  assert.equal((await f.frames()).filter(frame => frame.type === 'crossnode.runtime.accepted' && frame.id === 'new-turn').length, 1);
  assert.equal((await fs.readFile(f.log, 'utf8')).split('\n').filter(line => line === 'prompt').length, 1);
  assert.equal((await f.request('new-turn')).status, 'stopped');
  assert.equal(await f.closed, 0);
});

test('opt-in automatic prewarm expiry waits for pending initialization before stopping the worker', { timeout: 20000 }, async t => {
  const f = await fixture(t, true, { safe: true, ttl: 1500 });
  await new Promise(resolve => setTimeout(resolve, 1900));
  assert.equal(f.child.exitCode, null);
  assert.equal((await f.frames()).some(frame => frame.type === 'crossnode.runtime.prewarm' && frame.state === 'discarded'), false);
  await fs.unlink(f.hold);
  await f.until(frames => frames.some(frame => frame.type === 'crossnode.runtime.initial_context'));
  assert.equal(await f.closed, 0);
  assert.equal((await f.frames()).some(frame => frame.type === 'crossnode.runtime.accepted'), false);
});

test('opt-in expiry protects native child work while an explicit owner stop still closes it', { timeout: 20000 }, async t => {
  const f = await fixture(t, false, { safe: true, ttl: 1500 });
  await fs.writeFile(f.busy, 'native work');
  await new Promise(resolve => setTimeout(resolve, 1900));
  assert.equal(f.child.exitCode, null);
  assert.equal((await f.request()).status, 'busy');
  const stopFile=path.join(f.directory,runtimeShutdownFilename(f.lease));
  await fs.writeFile(stopFile+'.tmp',JSON.stringify({version:1,lease:f.lease,action:'close'}),{mode:0o600});
  await fs.rename(stopFile+'.tmp',stopFile);
  assert.equal(await f.closed, 0);
});

test('older Hosts retain the previous fixed expiry behavior without the opt-in field', { timeout: 20000 }, async t => {
  const f = await fixture(t, true, { safe: false, ttl: 1500 });
  assert.equal(await f.closed, 0);
  assert.equal((await f.frames()).some(frame => frame.type === 'crossnode.runtime.accepted'), false);
});
