import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { Sessions, type SessionDurableTurn } from '../packages/coordinator/src/sessions.ts';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { Nodes, nodeRuntimeHash } from '../packages/coordinator/src/nodes.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

function catalogue(t: TestContext) {
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db);
  nodes.register({ id: 'remote', name: 'Isolated restart fixture', host: 'invalid.test',
    username: 'root', execution_user: 'dev', host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/owned' });
  const sessions = new Sessions(db, nodes), instances = [sessions];
  t.after(async () => { for (const item of instances) { item.live.clear(); await item.close(); } nodes.close(); db.close(); });
  db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,project_id TEXT,agent_profile_id TEXT,deleted_at TEXT,archived_at TEXT);
    CREATE TABLE conversation_turns(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT,kind TEXT,grant_id TEXT,context_reset INTEGER,status TEXT,context_json TEXT);`);
  db.prepare('INSERT INTO conversations VALUES(?,?,?,NULL,NULL)').run('chat', 'project', 'profile');
  const hash = nodeRuntimeHash(nodes.config('remote'));
  function add(id: string, options: { state?: string; status?: string; lease?: string; kind?: string; created_at?: string } = {}) {
    const at = options.created_at ?? '2026-11-08T09:42:00.000Z', status = options.status ?? 'succeeded';
    db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,created_at,updated_at,runtime_directory,node_runtime_hash,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, 'project', 'remote', 'grant-' + id, 'claude', 'key-' + id, 'hash-' + id,
        JSON.stringify({ prompt: 'Do not replay this accepted message' }), 'running', 'native-original', at, at,
        '/owned/runtime', hash, JSON.stringify({ profile_id: 'profile' }));
    db.prepare('INSERT INTO conversation_turns(id,conversation_id,kind,grant_id,context_reset,status,context_json) VALUES(?,?,?,?,?,?,?)')
      .run(id, 'chat', options.kind ?? 'message', 'grant-' + id, 0, 'running', '{}');
    const record: SessionDurableTurn = { session_id: id, conversation_id: 'chat', project_id: 'project', node_id: 'remote',
      node_runtime_hash: hash, runtime_directory: '/owned/runtime', native_session_id: 'native-original',
      lease_sha256: options.lease ?? 'f'.repeat(64), runner: '/owned/bundles/worker.mjs', mcpScript: '/owned/bundles/mcp.mjs', created_at: at };
    sessions.registerDurableTurn(record, { seq: 41, offset: 8000 });
    db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run(status, id);
    db.prepare('UPDATE conversation_turns SET status=? WHERE id=?').run(status, id);
    db.prepare('UPDATE session_durable_turns SET state=? WHERE session_id=?').run(options.state ?? 'settled', id);
    return record;
  }
  const record = add('previous');
  const lookup = (instance = sessions) => instance.retainedDurableRuntime('chat', 'remote', '/owned/runtime');
  return { db, nodes, sessions, record, add, lookup, restart: () => {
    sessions.scheduler.close(); const next = new Sessions(db, nodes); instances.push(next); return next;
  } };
}

test('a settled resident owner survives Host restart as a cleanup candidate with its original identity and byte cursor', t => {
  const f = catalogue(t), next = f.restart(), candidate = f.lookup(next);
  assert.deepEqual(candidate, { record: f.record, cursor: { seq: 41, offset: 8000 }, provider: 'claude' });
  assert.deepEqual(next.pendingDurableTurns(), [], 'idle ownership is separate from unfinished model work');
  assert.equal(next.live.size, 0);
});

test('a later compact and a rejected pre-model retry do not hide the earlier resident owner', t => {
  const f = catalogue(t);
  for (const [id, kind, status, result] of [
    ['later-compact', 'compact', 'succeeded', { exit_code: 0 }],
    ['rejected-retry', 'message', 'failed', { model_started: false, error: { code: 'DISCONNECTED' } }],
  ] as const) {
    f.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,result_json,created_at,updated_at,runtime_directory,node_runtime_hash,agent_profile_json)
      SELECT ?,project_id,node_id,?,provider,?,?,?, ?,native_session_id,?,created_at,updated_at,runtime_directory,node_runtime_hash,agent_profile_json FROM agent_sessions WHERE id='previous'`)
      .run(id, 'grant-' + id, 'key-' + id, 'hash-' + id, JSON.stringify({ resume_from: 'previous', ...(kind === 'compact' ? { control: 'compact' } : {}) }), status, JSON.stringify(result));
    f.db.prepare('INSERT INTO conversation_turns(id,conversation_id,kind,grant_id,context_reset,status,context_json) VALUES(?,?,?,?,?,?,?)')
      .run(id, 'chat', kind, 'grant-' + id, 0, status, JSON.stringify({ resume_from: 'previous' }));
  }
  assert.equal(f.lookup()?.record.session_id, 'previous');
});

for (const state of ['pending', 'cancel_requested']) test('a newer ' + state + ' owner blocks retirement instead of selecting an older settled lease', t => {
  const f = catalogue(t);
  f.add('newer', { state, status: state === 'pending' ? 'running' : 'cancelling', lease: 'e'.repeat(64), created_at: '2026-11-08T10:00:00.000Z' });
  assert.throws(() => f.lookup(), { code: 'RUNTIME_RECOVERY_PENDING' });
});

test('retirement lookup selects the newest settled lease and never falls back to an earlier owner', t => {
  const f = catalogue(t), latest = f.add('newer', { lease: 'e'.repeat(64), created_at: '2026-11-08T10:00:00.000Z' });
  assert.deepEqual(f.lookup()?.record, latest);
});

test('unknown task results cannot nominate an idle owner for automatic retirement', t => {
  const f = catalogue(t); f.db.prepare("UPDATE agent_sessions SET status='unknown' WHERE id='previous'").run();
  assert.throws(() => f.lookup(), { code: 'RUNTIME_RECOVERY_PENDING' });
});

test('other conversations and runtime directories cannot nominate this resident process', t => {
  const f = catalogue(t);
  assert.throws(() => f.sessions.retainedDurableRuntime('foreign-chat', 'remote', '/owned/runtime'), { code: 'SCOPE_DENIED' });
  assert.equal(f.sessions.retainedDurableRuntime('chat', 'remote', '/owned/different'), undefined);
});

test('confirmed retirement forgets only the exact saved owner and is not repeated on the next launch', t => {
  const f = catalogue(t);
  assert.throws(() => f.sessions.markDurableRuntimeRetired({ ...f.record, lease_sha256: 'e'.repeat(64) }), { code: 'VERSION_CONFLICT' });
  assert.deepEqual(f.lookup()?.record, f.record, 'a stale retirement result cannot clear a different lease');
  f.sessions.markDurableRuntimeRetired(f.record);
  assert.equal(f.lookup(), undefined);
  assert.equal(f.db.prepare("SELECT state FROM session_durable_turns WHERE session_id='previous'").get()!.state, 'retired');
  assert.equal(f.db.prepare("SELECT native_session_id FROM agent_sessions WHERE id='previous'").get()!.native_session_id, 'native-original');
});

test('a changed node identity cannot authorize retirement of its earlier resident process', t => {
  const f = catalogue(t);
  f.db.prepare("UPDATE nodes SET config_json=? WHERE id='remote'").run(JSON.stringify({ ...f.nodes.config('remote'), host: 'changed.invalid' }));
  assert.throws(() => f.lookup(), { code: 'NODE_CONFIG_CHANGED' });
});

async function dispatch(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-idle-restart-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  await fs.writeFile(path.join(directory, 'capabilities', 'grant.token'), 'a'.repeat(64));
  const config = { remote_platform: 'linux', remote_root: '/owned' };
  const pool = new ConversationRuntimes({ config: () => config } as unknown as Nodes), internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const order: string[] = [], submitted: any[] = [];
  const record = { session_id: 'previous', conversation_id: 'chat', project_id: 'project', node_id: 'remote',
    node_runtime_hash: nodeRuntimeHash(config as any), runtime_directory: '/owned/runtime', native_session_id: 'native-original',
    lease_sha256: 'f'.repeat(64), runner: '/owned/old-worker.mjs', mcpScript: '/owned/old-mcp.mjs', created_at: '2026-11-08T09:42:00.000Z' };
  const candidate = { record, cursor: { seq: 41, offset: 8000 }, provider: 'claude' };
  pool.retainedDurableRuntime = (conversation, node, runtime) => {
    assert.deepEqual([conversation, node, runtime], ['chat', 'remote', '/owned/runtime']); order.push('lookup'); return candidate;
  };
  pool.onDurableTurnRegistered = (_record, cursor) => cursor;
  pool.onDurableFrame = (_id, _cursor, apply) => apply();
  let retirementError: Error | undefined;
  internal.retireDurableOwner = async (received: unknown, signal: AbortSignal) => {
    assert.deepEqual(received, candidate); assert.equal(signal.aborted, false); order.push('retire');
    if (retirementError) throw retirementError;
  };
  internal.start = async (entry: any) => {
    order.push('launch'); const receive = internal.receiver(entry); entry.readyResolve();
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/usr/bin/node', mcpScript: '/owned/new-mcp',
      remove: async () => {}, close: async () => { order.push('close'); },
      prepareTurn: async (_files: any, command: any, prepared: () => void, publish: () => void) => {
        prepared(); publish(); submitted.push(JSON.parse(command.bytes)); order.push('publish');
        const id = entry.active.id;
        for (const frame of [
          { type: 'crossnode.runtime.accepted', id },
          { type: 'crossnode.runtime.event', id, event: { type: 'result', subtype: 'success', session_id: 'native-original', result: 'done' } },
          { type: 'crossnode.runtime.done', id, status: 'completed', reusable: true, model_started: true },
        ]) receive('stdout', Buffer.from(JSON.stringify(frame) + '\n'));
      },
    };
  };
  internal.compactJobs = { hasSession: () => false, closeAll: async () => {}, run: async (options: any) => {
    order.push('compact'); submitted.push({ id: options.args.id, control: 'compact', resume: options.resume });
  } };
  pool.onCompactJobRegistered = () => {};
  let profileHash = 'profile';
  const host = { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() };
  const send = (id: string, compact = false) => pool.run({ conversationId: 'chat',
    args: { id, node_id: 'remote', provider: 'claude', grant_id: 'grant', ...(compact ? { control: 'compact' } : {}) },
    host, profile: { provider: 'claude', runtime_hash: profileHash, runtime: {}, executable: '/fixture/cli' },
    directory: '/owned/runtime', resume: 'native-original', prompt: 'Only the new user message', images: [],
    signal: new AbortController().signal, confirmedStop: () => false, onDispatch: () => {}, collect: () => {},
  } as any);
  t.after(async () => {
    await pool.close(); assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-idle-restart-')); await fs.rm(directory, { recursive: true });
  });
  return { send, order, submitted, changeProfile: () => { profileHash = 'updated-profile'; },
    failRetirement: () => { retirementError = new CrossnodeError('RUNTIME_RECOVERY_PENDING', 'Owned stop is not yet confirmed'); } };
}

test('after restart a new message retires the saved idle owner before launch and resumes the original native context exactly once', async t => {
  const f = await dispatch(t); await f.send('new-message');
  assert.deepEqual(f.order, ['lookup', 'retire', 'launch', 'publish']);
  assert.equal(f.submitted.length, 1); assert.equal(f.submitted[0].id, 'new-message');
  assert.equal(f.submitted[0].input.resume, 'native-original'); assert.equal(f.submitted[0].input.prompt, 'Only the new user message');
  await f.send('next-message');
  assert.deepEqual(f.order, ['lookup', 'retire', 'launch', 'publish', 'publish'], 'ordinary hot reuse does not retire its current worker');
});

test('a compact after restart retires the saved idle CLI before opening the same native history', async t => {
  const f = await dispatch(t); await f.send('compact-once', true);
  assert.deepEqual(f.order, ['lookup', 'retire', 'compact']);
  assert.deepEqual(f.submitted, [{ id: 'compact-once', control: 'compact', resume: 'native-original' }]);
});

test('replacing an in-memory owned worker does not retire its saved lease a second time', async t => {
  const f = await dispatch(t); await f.send('initial'); f.changeProfile(); await f.send('changed-profile');
  assert.deepEqual(f.order, ['lookup', 'retire', 'launch', 'publish', 'close', 'launch', 'publish']);
  assert.deepEqual(f.submitted.map(command => command.id), ['initial', 'changed-profile']);
  assert.ok(f.submitted.every(command => command.input.resume === 'native-original'));
});

for (const compact of [false, true]) test('unconfirmed saved-owner retirement blocks ' + (compact ? 'compaction' : 'new message') + ' without a second CLI or replay', async t => {
  const f = await dispatch(t); f.failRetirement();
  await assert.rejects(f.send('do-not-dispatch', compact), { code: 'RUNTIME_RECOVERY_PENDING' });
  assert.deepEqual(f.order, ['lookup', 'retire']); assert.deepEqual(f.submitted, []);
});


function ownedIdleEntry(f: ReturnType<typeof catalogue>, close: () => Promise<void>, verifiesStop = true) {
  const lease = 'a'.repeat(48);
  const record = {...f.record, lease_sha256:createHash('sha256').update(lease).digest('hex')};
  f.db.prepare('UPDATE session_durable_turns SET record_json=? WHERE session_id=?').run(JSON.stringify(record),record.session_id);
  const pool = f.sessions.conversationRuntimes;
  const entry = {key:'chat',node:'remote',provider:'claude',directory:record.runtime_directory,lease,
    lastSessionId:record.session_id,durable:true,durableTurn:record,alive:true,preparing:false,
    host:{config:{workspace:{id:'project'}},shutdownHooks:new Set()},shutdown:async()=>{},readyReject(){},
    transport:{verifiesStop,close}};
  (pool as any).entries.set('chat',entry);
  return {pool,entry,record};
}

test('normal verified idle shutdown persists retired and Host restart skips its old cleanup candidate',async t=>{
  const f=catalogue(t);let stops=0;
  const {pool}=ownedIdleEntry(f,async()=>{stops++;});
  await pool.close();assert.equal(stops,1);
  assert.equal(f.lookup(f.restart()),undefined);
  const session=f.db.prepare("SELECT native_session_id,grant_id,status FROM agent_sessions WHERE id='previous'").get();
  assert.deepEqual({...session},{native_session_id:'native-original',grant_id:'grant-previous',status:'succeeded'});
});

test('an unconfirmed shutdown stays settled and a later verified retry retires the exact owner',async t=>{
  const f=catalogue(t);let confirmed=false;
  const {pool,entry}=ownedIdleEntry(f,async()=>{if(!confirmed)throw Error('stop unconfirmed');});
  await assert.rejects((pool as any).drop(entry),/stop unconfirmed/);
  assert.equal(f.lookup()?.record.session_id,'previous');
  confirmed=true;await (pool as any).drop(entry);assert.equal(f.lookup(),undefined);
});

test('channel-only closure cannot retire ownership without process stop verification',async t=>{
  const f=catalogue(t);const {pool}=ownedIdleEntry(f,async()=>{},false);
  await pool.close();assert.equal(f.lookup()?.record.session_id,'previous');
});

test('late verified close cannot retire a newer owner sharing the directory',async t=>{
  const f=catalogue(t);let release!:()=>void;
  const {pool,entry}=ownedIdleEntry(f,()=>new Promise<void>(resolve=>{release=resolve;}));
  const closing=(pool as any).drop(entry);
  f.add('new-owner',{lease:'e'.repeat(64),created_at:'2026-11-08T10:00:00.000Z'});
  release();await closing;
  assert.equal(f.lookup()?.record.session_id,'new-owner');
  assert.equal(f.db.prepare("SELECT state FROM session_durable_turns WHERE session_id='previous'").get()!.state,'settled');
});

test('pending or uncertain ownership is never retired by an idle shutdown marker',async t=>{
  const f=catalogue(t);const {record}=ownedIdleEntry(f,async()=>{});
  for(const [state,status] of [['pending','running'],['cancel_requested','cancelling'],['settled','unknown']]) {
    f.db.prepare("UPDATE session_durable_turns SET state=? WHERE session_id='previous'").run(state);
    f.db.prepare("UPDATE agent_sessions SET status=? WHERE id='previous'").run(status);
    assert.equal(f.sessions.markOwnedDurableRuntimeStopped(record),false);
  }
});

test('unexpected disconnect preservation keeps the idle worker and its ownership intact',async t=>{
  const f=catalogue(t);let closed=0;
  const {pool}=ownedIdleEntry(f,async()=>{closed++;});
  await pool.closeNode('remote',{preserveDurableCompacts:true,preserveDurableRuntimes:true});
  assert.equal(closed,0);assert.equal(f.lookup()?.record.session_id,'previous');
});
