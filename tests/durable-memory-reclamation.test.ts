import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes, nodeRuntimeHash } from '../packages/coordinator/src/nodes.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';

const GIB = 1024 * 1024 * 1024;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

test('memory-aware nodeResidentCapacity and durableIdleTimeoutMs scale down on small-memory nodes and sidecars', () => {
  const nodes = { validateRuntimeReadiness: undefined } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes, 8);
  const mem = new Map<string, { total_bytes: number; available_bytes: number }>([
    ['vps-2g', { total_bytes: Math.round(1.9 * GIB), available_bytes: Math.round(0.9 * GIB) }],
    ['vps-4g', { total_bytes: 4 * GIB, available_bytes: 2 * GIB }],
    ['vps-8g', { total_bytes: 7.8 * GIB, available_bytes: 5 * GIB }],
    ['vps-32g', { total_bytes: 32 * GIB, available_bytes: 20 * GIB }],
  ]);
  pool.nodeMemoryBytes = (id) => mem.get(id);
  pool.isSidecarConversation = (id) => id.startsWith('chat-call-');

  assert.equal(pool.nodeResidentCapacity('local'), 8);
  assert.equal(pool.nodeResidentCapacity('unknown'), 8);
  assert.equal(pool.nodeResidentCapacity('vps-2g'), 2);
  assert.equal(pool.nodeResidentCapacity('vps-4g'), 3);
  assert.equal(pool.nodeResidentCapacity('vps-8g'), 5);
  assert.equal(pool.nodeResidentCapacity('vps-32g'), 8);

  assert.equal(pool.durableIdleTimeoutMs('vps-2g', 'chat-call-1'), 3 * 60 * 1000);
  assert.equal(pool.durableIdleTimeoutMs('vps-32g', 'chat-call-1'), 3 * 60 * 1000);
  assert.equal(pool.durableIdleTimeoutMs('vps-2g', 'chat-main-1'), 10 * 60 * 1000);
  assert.equal(pool.durableIdleTimeoutMs('vps-4g', 'chat-main-1'), 10 * 60 * 1000);
  assert.equal(pool.durableIdleTimeoutMs('vps-8g', 'chat-main-1'), 20 * 60 * 1000);
});

test('only an idle foreground resident with negotiated touch support gets a throttled hint',()=>{
  const pool = new ConversationRuntimes({live:new Map([['vps',{}]])} as unknown as Nodes,8) as any;
  const writes:any[]=[];
  const entry:any={key:'chat',node:'vps',provider:'codex',lease:'a'.repeat(48),durable:true,alive:true,
    idleAt:Date.now()-120_000,lastSessionId:'prev',completedNativeId:'native',idleRetirementSupported:true,
    transport:{closeIfIdle:async()=>false,write:async (_file:string,data:string)=>{writes.push(JSON.parse(data));}}};
  pool.entries.set(entry.key,entry);
  const select=()=>pool.noteResidentSelection(entry.key);
  select();
  entry.idleTouchSupported=true;
  for(const prop of ['active','preparing','transportLost','idleRetirement','mcpMaintenance']){
    entry[prop]=true;select();delete entry[prop];
  }
  pool.isSidecarConversation=()=>true;select();
  assert.equal(writes.length,0);
  pool.isSidecarConversation=()=>false;
  select();select();
  assert.equal(writes.length,1);
  assert.equal(writes[0].action,'idle_touch');
  assert.equal(writes[0].expected_native_session_id,'native');
  assert.equal(writes[0].session_id,'prev');
  assert.ok(writes[0].expires_at>Date.now() && writes[0].expires_at<=Date.now()+15_000);
});

test('core remote residents are touched inside their own exit deadline; a small node keeps fewer', () => {
  const pool = new ConversationRuntimes({ live: new Map([['vps', {}], ['small', {}]]) } as unknown as Nodes) as any;
  pool.nodeMemoryBytes = (id: string) => (id === 'small' ? { total_bytes: 2 * GIB, available_bytes: GIB } : undefined);
  const now = Date.now(), touched: string[] = [];
  const add = (key: string, node: string, age: number) => pool.entries.set(key, { key, node, provider: 'codex',
    lease: 'a'.repeat(48), durable: true, alive: true, idleAt: now - age, lastSessionId: 'prev', completedNativeId: 'native',
    idleRetirementSupported: true, idleTouchSupported: true,
    transport: { closeIfIdle: async () => false, write: async () => { touched.push(key); } } });
  for (let i = 0; i < 6; i++) add('vps-' + i, 'vps', 6 * 60_000 + i);
  add('fresh', 'vps', 60_000);
  add('small-new', 'small', 6 * 60_000);
  add('small-old', 'small', 7 * 60_000);
  pool.keepCoreResidents(now);
  assert.deepEqual(touched.sort(), ['small-new', 'vps-0', 'vps-1', 'vps-2']);
  pool.keepCoreResidents(now + 60_000);
  assert.equal(touched.length, 4, 'one touch per interval');
  pool.keepCoreResidents(now + 5 * 60_000);
  assert.equal(touched.length, 9, 'and again before the ten-minute deadline');
});

test('trimResidentCapacity prioritizes retiring sidecar entries and enforces per-node limits', async () => {
  const nodes = { validateRuntimeReadiness: undefined } as unknown as Nodes;
  const pool = new ConversationRuntimes(nodes, 8) as any;
  pool.isSidecarConversation = (id: string) => id.startsWith('chat-call-');
  const dropped: string[] = [];
  pool.drop = async (entry: any) => {
    dropped.push(entry.key);
    pool.entries.delete(entry.key);
  };
  const makeEntry = (key: string, node: string, idleAt: number) => ({
    key,
    node,
    provider: 'codex',
    durable: true,
    alive: true,
    idleAt,
    host: { shutdownHooks: new Set() },
  });
  pool.entries.set('chat-main-old', makeEntry('chat-main-old', 'vps-2g', 100));
  pool.entries.set('chat-main-new', makeEntry('chat-main-new', 'vps-2g', 300));
  pool.entries.set('chat-call-recent', makeEntry('chat-call-recent', 'vps-2g', 400));
  pool.entries.set('chat-other-node', makeEntry('chat-other-node', 'vps-8g', 50));

  // Trimming vps-2g to 2 must leave vps-8g untouched and evict the sidecar first even though its idleAt is newer.
  await pool.trimResidentCapacity(2, 'vps-2g');
  assert.deepEqual(dropped, ['chat-call-recent']);
  assert.equal(pool.entries.has('chat-other-node'), true);
  assert.equal(pool.entries.has('chat-main-old'), true);
  assert.equal(pool.entries.has('chat-main-new'), true);
});

test('staleSettledDurableRuntimes selects old sidecars and excess main settled runtimes while protecting recent/pending ones', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const nodes = new Nodes(db);
  const remoteConfig = {
    id: 'vps-2g',
    name: 'VPS 2G',
    host: '127.0.0.1',
    port: 22,
    username: 'root',
    host_key_sha256: 'SHA256:' + 'A'.repeat(43),
    execution_user: 'dev',
    remote_root: '/home/dev/.crossnode',
    remote_node: '/usr/bin/node',
    remote_claude: '/usr/bin/claude',
  };
  nodes.register(remoteConfig);
  const runtimeHash = nodeRuntimeHash(remoteConfig);
  const sessions = new Sessions(db, nodes);
  const nowMs = Date.parse('2026-11-25T12:00:00.000Z');

  const seed = (id: string, convId: string, dir: string, state: string, ageMinutes: number) => {
    const at = new Date(nowMs - ageMinutes * 60_000).toISOString();
    const record = {
      session_id: id,
      conversation_id: convId,
      project_id: 'proj-1',
      node_id: 'vps-2g',
      node_runtime_hash: runtimeHash,
      runtime_directory: dir,
      lease_sha256: 'a'.repeat(64),
      runner: '/home/dev/.crossnode/runner.mjs',
      mcpScript: '/home/dev/.crossnode/mcp.mjs',
      created_at: at,
    };
    db.prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,node_runtime_hash,node_snapshot_json,provider,grant_id,request_json,request_hash,status,key,native_session_id,runtime_directory,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      'proj-1',
      'vps-2g',
      runtimeHash,
      '{}',
      'claude',
      'grant-' + id,
      '{}',
      'sha256:' + 'b'.repeat(64),
      state === 'pending' ? 'running' : 'succeeded',
      'key-' + id,
      'native-' + id,
      dir,
      at,
      at,
    );
    db.prepare(
      `INSERT INTO session_durable_turns(session_id,node_id,record_json,binding_json,cursor_seq,cursor_offset,state,detached_by_restart,updated_at)
       VALUES(?,?,?,?,5,500,?,0,?)`,
    ).run(id, 'vps-2g', JSON.stringify(record), '{}', state, at);
  };

  seed('s-sidecar-old', 'chat-call-1', '/home/dev/.crossnode/runtime/call-1', 'settled', 5);
  seed('s-sidecar-fresh', 'chat-call-2', '/home/dev/.crossnode/runtime/call-2', 'settled', 1);
  seed('s-main-fresh-1', 'chat-main-1', '/home/dev/.crossnode/runtime/main-1', 'settled', 2);
  seed('s-main-fresh-2', 'chat-main-2', '/home/dev/.crossnode/runtime/main-2', 'settled', 4);
  seed('s-main-fresh-excess', 'chat-main-3', '/home/dev/.crossnode/runtime/main-3', 'settled', 8);
  seed('s-main-old', 'chat-main-4', '/home/dev/.crossnode/runtime/main-4', 'settled', 40);
  seed('s-pending', 'chat-main-5', '/home/dev/.crossnode/runtime/main-5', 'pending', 60);
  seed('s-retired', 'chat-main-6', '/home/dev/.crossnode/runtime/main-6', 'retired', 60);

  const stale = sessions.staleSettledDurableRuntimes('vps-2g', {
    keepRecentMain: 2,
    mainMinAgeMs: 15 * 60 * 1000,
    sidecarMinAgeMs: 3 * 60 * 1000,
    isSidecar: (id) => id.startsWith('chat-call-'),
    nowMs,
  });
  const ids = stale.map((item) => item.record.session_id).sort();
  assert.deepEqual(ids, ['s-main-fresh-excess', 's-main-old', 's-sidecar-old']);
});

test('Backend.reconcileSettledDurableRuntimes sweeps stale candidates single-flight on connect', async () => {
  const backend = Object.create(Backend.prototype) as any;
  backend.closing = false;
  backend.shutdownAbort = new AbortController();
  backend.settledRetirements = new Map();
  backend.nodes = { poolStatus: () => ({ manually_stopped: false }) };
  backend.isSidecarConversationId = (id: string) => id.startsWith('chat-call-');
  const retired: string[] = [];
  const candidates = [
    { record: { session_id: 's1', conversation_id: 'chat-call-1', node_id: 'vps-2g' } },
    { record: { session_id: 's2', conversation_id: 'chat-main-old', node_id: 'vps-2g' } },
  ];
  backend.sessions = {
    staleSettledDurableRuntimes: (_nodeId: string, opts: any) => {
      assert.equal(opts.keepRecentMain, 2);
      assert.equal(opts.isSidecar('chat-call-1'), true);
      assert.equal(opts.isSidecar('chat-main-old'), false);
      return candidates;
    },
    conversationRuntimes: {
      nodeResidentCapacity: () => 2,
      retireSettledCandidate: async (candidate: any) => {
        retired.push(candidate.record.session_id);
        return true;
      },
    },
  };
  backend.reconcileSettledDurableRuntimes('vps-2g');
  backend.reconcileSettledDurableRuntimes('vps-2g');
  await Promise.all([...backend.settledRetirements.values()]);
  assert.deepEqual(retired, ['s1', 's2']);
});

test('durable persistent-runner automatically exits cleanly after idle_timeout_ms once its turn finishes and runtime is idle', { timeout: 20000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-idle-exit-'));
  await fs.chmod(dir, 0o700);
  const lease = randomBytes(24).toString('hex');
  const busyFile = path.join(dir, 'busy');
  const entry = fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url));
  const bundled = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    write: false,
    banner: { js: "import{createRequire as fixtureRequire}from'node:module';const require=fixtureRequire(import.meta.url);" },
    plugins: [{
      name: 'idle-auto-exit-fixture',
      setup(b) {
        b.onResolve({ filter: /claude-(?:sdk-)?runtime\.ts$/ }, () => ({ path: 'idle-runtime', namespace: 'fixture' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          loader: 'js',
          contents: `
            import fs from 'node:fs';
            export async function createClaudeRuntime() {
              let alive = true;
              return {
                get alive() { return alive; },
                sessionId: 'native-idle-test',
                get idleForRetirement() { return alive && !fs.existsSync(${JSON.stringify(busyFile)}); },
                close: async () => { alive = false; },
                prompt: async (input) => {
                  input.onSubmissionStarted?.();
                  input.emit({ type: 'system', subtype: 'init', session_id: 'native-idle-test' });
                  input.emit({ type: 'result', subtype: 'success', session_id: 'native-idle-test', is_error: false, result: 'done' });
                  return { status: 'completed', sessionId: 'native-idle-test', reusable: true };
                },
              };
            }
            export const prepareClaudeSdkRuntime = createClaudeRuntime;
          `,
        }));
      },
    }],
  });

  const workerFile = path.join(dir, 'worker.mjs');
  const commandFile = path.join(dir, 'runtime-command-' + lease + '.json');
  const bootstrapFile = path.join(dir, 'runtime-bootstrap.json');
  const tokenFile = path.join(dir, 'turn-1.token');
  const bridgeFile = path.join(dir, 'turn-1.bridge.json');
  const mcpFile = path.join(dir, 'turn-1.mcp.json');
  await fs.writeFile(workerFile, bundled.outputFiles[0]!.text);
  await fs.writeFile(tokenFile, 't'.repeat(48), { mode: 0o600 });
  await fs.writeFile(bridgeFile, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: tokenFile }));
  await fs.writeFile(
    mcpFile,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['unused.mjs'],
          env: { CROSSNODE_BRIDGE_CONFIG: bridgeFile },
        },
      },
    }),
  );
  await fs.writeFile(
    bootstrapFile,
    JSON.stringify({
      command_file: commandFile,
      runtime_directory: dir,
      parent_stdin: false,
      durable: true,
      protocol_version: 3,
      control_lease: lease,
      idle_timeout_ms: 1000,
    }),
    { mode: 0o600 },
  );
  // Start with busyFile present so the first idle timer check defers retirement until work finishes.
  await fs.writeFile(busyFile, 'child-active');

  const child = spawn(process.execPath, [workerFile, bootstrapFile], {
    cwd: dir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.stdout.resume();
  const exited = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
  t.after(async () => {
    await fs.unlink(busyFile).catch(() => {});
    if (child.exitCode === null) child.kill('SIGTERM');
    await exited;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const ownerFile = path.join(dir, 'runtime-durable-owner.json');
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await fs.stat(ownerFile).then(() => true, () => false)) break;
    await delay(20);
  }
  await fs.writeFile(
    commandFile,
    JSON.stringify({
      id: 'turn-idle-1',
      input: {
        provider: 'claude',
        executable: process.execPath,
        executable_args: [],
        mcp_config: mcpFile,
        prompt: 'hello idle test',
      },
    }),
  );

  // Wait beyond idle_timeout_ms while busyFile keeps idleForRetirement === false; worker must stay alive.
  await delay(1400);
  assert.equal(child.exitCode, null, 'Worker must not auto-exit while runtime reports busy');

  // Once idle, the rescheduled idle check cleanly closes and exits the worker.
  await fs.unlink(busyFile);
  const code = await Promise.race([
    exited,
    delay(8000).then(() => { throw new Error('Worker did not auto-exit after becoming idle. stderr=' + stderr); }),
  ]);
  assert.equal(code, 0, 'Worker should exit cleanly with code 0; stderr=' + stderr);
  const owner = JSON.parse(await fs.readFile(ownerFile, 'utf8'));
  assert.equal(owner.state, 'closed');
  assert.equal(owner.lease_sha256, sha(lease));
});
