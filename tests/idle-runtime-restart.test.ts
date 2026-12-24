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
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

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
  function add(id: string, options: { state?: string; status?: string; lease?: string; kind?: string; created_at?: string; profile?: object } = {}) {
    const at = options.created_at ?? '2026-11-08T09:42:00.000Z', status = options.status ?? 'succeeded';
    db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,created_at,updated_at,runtime_directory,node_runtime_hash,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, 'project', 'remote', 'grant-' + id, 'claude', 'key-' + id, 'hash-' + id,
        JSON.stringify({ prompt: 'Do not replay this accepted message' }), 'running', 'native-original', at, at,
        '/owned/runtime', hash, JSON.stringify(options.profile ?? { profile_id: 'profile', runtime_hash: 'saved' }));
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

test('selection shares one exact saved-owner check and does not send or stop live work',async t=>{
  const f=catalogue(t);
  const rt=f.sessions.conversationRuntimes as any;
  let count=0;
  let complete!:(answer:{stopped:boolean})=>void;
  rt.verifyRemoteStop=async(input:any)=>{
    count++;assert.equal(input.expected_lease_sha256,f.record.lease_sha256);
    return new Promise(resolve=>{complete=resolve});
  };
  rt.retireDurableOwner=()=>assert.fail('selection cannot retire an active native process');
  const check=()=>f.sessions.prepareHistoryDirectory('chat','project','remote','previous');
  const a=check(),b=check();
  assert.equal(count,1);
  complete({stopped:false});
  assert.deepEqual(await Promise.all([a,b]),[false,false]);
  assert.ok(f.lookup());
  const stopped=check();
  complete({stopped:true});
  assert.equal(await stopped,true);
  assert.equal(f.lookup(),undefined);
  assert.equal(await check(),true);
  assert.equal(count,2);
});
test('foreground send never waits for an unresponsive history probe or accepts its late proof',async t=>{
  const f=catalogue(t),rt=f.sessions.conversationRuntimes as any;
  let complete!:()=>void,probe!:AbortSignal,admitted=false;
  rt.verifyRemoteStop=(_input:unknown,signal:AbortSignal)=>{
    probe=signal;
    return new Promise(resolve=>{ complete=()=>resolve({stopped:true}); });
  };
  const checking=f.sessions.prepareHistoryDirectory('chat','project','remote','previous');
  rt.runOwned=async()=>{admitted=true;assert.ok(f.lookup());};
  const send=rt.run({conversationId:'chat',host:{config:{workspace:{id:'project'}}},
    directory:'/owned/runtime',args:{provider:'claude',node_id:'remote'},signal:new AbortController().signal});
  try {
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(probe.aborted,true);
    assert.equal(admitted,true);
  } finally { complete(); await send; }
  assert.equal(await checking,false);
  assert.equal(f.lookup()?.record.session_id,'previous');
});

test('foreground recovery joins an exact in-flight retirement and rejects a stale sweep snapshot', async t=>{
  const f=catalogue(t),rt=f.sessions.conversationRuntimes as any;
  let release!:()=>void, stops=0;
  rt.retireDurableOwner=()=>{stops++;return new Promise<void>(resolve=>{release=resolve;});};
  rt.verifyRemoteStop=()=>assert.fail('an ongoing retirement already owns the check');
  const owner=f.lookup(),signal=new AbortController().signal;
  const sweep=rt.retireSettledCandidate(owner,signal);
  try{
    assert.equal(await f.sessions.prepareHistoryDirectory('chat','project','remote','previous'),false);
    assert.equal(await rt.retireSettledCandidate(owner,signal),false);
    const send=rt.retireSavedRuntime({conversationId:'chat',args:{node_id:'remote'},
      host:{config:{workspace:{id:'project'}}},directory:'/owned/runtime',signal});
    release();await send;
    assert.equal(await sweep,true);
    assert.equal(f.lookup(),undefined);
    assert.equal(await rt.retireSettledCandidate(owner,signal),false);
    assert.equal(stops,1);
  }finally {release();await sweep;}
});

test('late history check cannot release a replacement or a pending owner',async t=>{
  const f=catalogue(t);const rt=f.sessions.conversationRuntimes as any;
  let complete!:()=>void;
  rt.verifyRemoteStop=()=>new Promise(resolve=>{complete=()=>resolve({stopped:true})});
  const checking=f.sessions.prepareHistoryDirectory('chat','project','remote','previous');
  f.add('new-owner',{lease:'e'.repeat(64),created_at:'2026-11-08T12:00:00.000Z'});
  complete();assert.equal(await checking,false);
  assert.equal(f.lookup()?.record.session_id,'new-owner');
  f.add('pending',{lease:'f'.repeat(64),state:'pending',status:'running',created_at:'2026-11-08T13:00:00.000Z'});
  await assert.rejects(f.sessions.prepareHistoryDirectory('chat','project','remote','previous'),{code:'RUNTIME_RECOVERY_PENDING'});
});

test('Claude restart prewarm accepts only an explicitly retired, successful, unchanged branch head',t=>{
  const f=catalogue(t);
  const profile={provider:'claude',node_id:'remote',profile_id:'profile',runtime_hash:'saved'};
  const target=(changes={})=>f.sessions.historyTarget('chat','project',{...profile,...changes} as any,'previous');
  assert.deepEqual(target(),{miss:'history_not_confirmed'});
  f.sessions.markDurableRuntimeRetired(f.record);
  assert.deepEqual(target(),{source:'previous',native:'native-original',directory:'/owned/runtime'});
  assert.deepEqual(target({runtime_hash:'changed'}),{miss:'history_config_changed'});
  assert.deepEqual(target({profile_id:'other'}),{miss:'history_config_changed'});
  f.add('replacement',{created_at:'2026-11-08T13:00:00.000Z'});
  assert.throws(()=>target(),{code:'VERSION_CONFLICT'});
});

test('Claude restart prewarm accepts a new model or effort, and nothing else that changed since the last turn',t=>{
  const f=catalogue(t);
  const snapshot=(changes={})=>previewAgentProfile({...agentProfileSchema.parse({id:'profile',name:'isolated',provider:'claude',
    node_id:'remote',executable:'/usr/bin/claude',model:'first',reasoning_effort:'high',...changes}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null} as any,f.nodes);
  f.add('recorded',{state:'retired',created_at:'2026-11-08T13:00:00.000Z',profile:snapshot()});
  const target=(changes={})=>f.sessions.historyTarget('chat','project',snapshot(changes),'recorded');
  for(const changes of [{},{reasoning_effort:'medium'},{model:'second'},{model:undefined,reasoning_effort:undefined}])
    assert.deepEqual(target(changes),{source:'recorded',native:'native-original',directory:'/owned/runtime'});
  for(const changes of [{web_search:'live'},{executable:'/opt/claude'}])
    assert.deepEqual(target(changes),{miss:'history_config_changed'});
});

for(const provider of ['claude','antigravity'] as const)test(`a local ${provider} chat resumes from its own finished head, in the same checkout only`,t=>{
  const f=catalogue(t);
  for(const table of ['conversations','conversation_turns'])
    f.db.exec(`ALTER TABLE ${table} ADD COLUMN checkout_id TEXT; ALTER TABLE ${table} ADD COLUMN checkout_generation INTEGER;`);
  const snapshot=(changes={})=>previewAgentProfile({...agentProfileSchema.parse({id:'profile',name:'isolated',provider,
    node_id:'local',executable:process.execPath,model:'first',reasoning_effort:'high',...changes}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null} as any,f.nodes);
  const add=(id:string,status='succeeded',request:object={})=>{
    f.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,created_at,updated_at,runtime_directory,agent_profile_json) VALUES(?,'project','local',?,'${provider}',?,?,?,?,'native-local','now','now','/state/agent-runs/first',?)`)
      .run(id,'grant-'+id,'key-'+id,'hash-'+id,JSON.stringify(request),status,JSON.stringify(snapshot()));
    f.db.prepare("INSERT INTO conversation_turns(id,conversation_id,kind,grant_id,context_reset,status,context_json) VALUES(?,'chat','message',?,0,?,'{}')")
      .run(id,'grant-'+id,status);
  };
  const target=(id:string,changes={},chat='chat',project='project')=>f.sessions.historyTarget(chat,project,snapshot(changes),id);
  add('done');
  const found={source:'done',native:'native-local',directory:'/state/agent-runs/first'};
  assert.deepEqual(target('done'),found);
  assert.deepEqual(target('done',{model:'second',reasoning_effort:'low'}),found);
  // Antigravity switches web search on the running process; for Claude it is a launch flag.
  assert.deepEqual(target('done',{web_search:'live'}),provider==='claude'?{miss:'history_config_changed'}:found);
  assert.deepEqual(target('done',{executable:path.join(path.dirname(process.execPath),'another')}),{miss:'history_config_changed'});
  assert.deepEqual(target('done',{},'other-chat'),{miss:'history_not_confirmed'});
  assert.deepEqual(target('done',{},'chat','other-project'),{miss:'history_not_confirmed'});
  // A cloud turn never stands in for a local one.
  assert.deepEqual(target('previous'),{miss:'history_not_confirmed'});
  f.sessions.live.set('busy',{runtimeDirectory:'/state/agent-runs/first'} as any);
  assert.deepEqual(target('done'),{miss:'history_runtime_busy'});
  f.sessions.live.clear();
  f.db.prepare("UPDATE conversations SET checkout_id='branch',checkout_generation=2").run();
  assert.deepEqual(target('done'),{miss:'history_checkout_changed'});
  f.db.prepare('UPDATE conversations SET checkout_id=NULL,checkout_generation=NULL').run();
  add('failed','failed');add('compact','succeeded',{control:'compact'});add('fork','succeeded',{fork_from:{session_id:'done'}});
  assert.deepEqual(['failed','compact','fork'].map(id=>target(id).miss),
    ['history_turn_not_succeeded','history_after_compact','history_special_turn']);
});

test('Claude restart prewarm resumes a Swarm main chat only under the same Swarm controls, and names each miss',t=>{
  const f=catalogue(t);
  const target=(session:string,runtime_hash:string)=>f.sessions.historyTarget('chat','project',
    {provider:'claude',node_id:'remote',profile_id:'profile',runtime_hash} as any,session);
  const swarm={role:'coordinator',depth:0,unattended:false,worktree_jailed_writes:false};
  f.add('swarm-turn',{state:'retired',created_at:'2026-11-08T13:00:00.000Z',
    profile:{profile_id:'profile',runtime_hash:'with-swarm',runtime:{swarm}}});
  assert.equal(target('swarm-turn','with-swarm').miss,undefined);
  // The Swarm was paused or ended: the next ordinary send launches differently.
  assert.deepEqual(target('swarm-turn','without-swarm'),{miss:'history_config_changed'});
  f.add('failed-turn',{state:'retired',status:'failed',created_at:'2026-11-08T14:00:00.000Z'});
  assert.deepEqual(target('failed-turn','saved'),{miss:'history_turn_not_succeeded'});
  f.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
    VALUES('compacted','project','remote','grant-c','claude','key-c','hash-c','{"control":"compact"}','succeeded','now','now')`).run();
  assert.deepEqual(target('compacted','saved'),{miss:'history_after_compact'});
});

test('a settled resident owner survives Host restart as a cleanup candidate with its original identity and byte cursor', t => {
  const f = catalogue(t), next = f.restart(), candidate = f.lookup(next);
  assert.deepEqual(candidate, { record: f.record, cursor: { seq: 41, offset: 8000 }, provider: 'claude', nativeSessionId: 'native-original' });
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

async function dispatch(t: TestContext, provider: 'claude' | 'codex' = 'claude') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-idle-restart-'));
  await fs.mkdir(path.join(directory, 'capabilities'));
  await fs.writeFile(path.join(directory, 'capabilities', 'grant.token'), 'a'.repeat(64));
  const config = { remote_platform: 'linux', remote_root: '/owned', username: 'dev' };
  const pool = new ConversationRuntimes({ config: () => config, live: new Map([['remote', {}]]) } as unknown as Nodes), internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const order: string[] = [], submitted: any[] = [];
  const record = { session_id: 'previous', conversation_id: 'chat', project_id: 'project', node_id: 'remote',
    node_runtime_hash: nodeRuntimeHash(config as any), runtime_directory: '/owned/runtime', native_session_id: 'native-original',
    lease_sha256: 'f'.repeat(64), runner: '/owned/old-worker.mjs', mcpScript: '/owned/old-mcp.mjs', created_at: '2026-11-08T09:42:00.000Z' };
  const candidate = { record, cursor: { seq: 41, offset: 8000 }, provider };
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
    order.push(entry.prewarm ? 'prewarm' : 'launch'); const receive = internal.receiver(entry); entry.readyResolve();
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/usr/bin/node', mcpScript: '/owned/new-mcp',
      verifiesStop: true, remove: async () => {}, close: async () => { order.push('close'); },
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
  const profile = () => ({ provider, node_id: 'remote', runtime_hash: profileHash, runtime: {}, executable: '/fixture/cli' });
  const prewarm = () => pool.prepareFreshConversation({ conversationId: 'chat', mode: 'resume',
    host: host as any, profile: profile() as any, valid: () => true });
  const send = (id: string, compact = false) => pool.run({ conversationId: 'chat',
    args: { id, node_id: 'remote', provider, grant_id: 'grant', ...(compact ? { control: 'compact' } : {}) },
    host, profile: profile(),
    directory: '/owned/runtime', resume: 'native-original', prompt: 'Only the new user message', images: [],
    signal: new AbortController().signal, confirmedStop: () => false, onDispatch: () => {}, collect: () => {},
  } as any);
  t.after(async () => {
    await pool.close(); assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-idle-restart-')); await fs.rm(directory, { recursive: true });
  });
  return { send, prewarm, order, submitted, changeProfile: () => { profileHash = 'updated-profile'; },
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

test('closing a resume spare does not retire the saved worker in another directory', async t => {
  const f = await dispatch(t, 'codex');
  await f.prewarm();
  await f.send('resume-once');
  assert.deepEqual(f.order, ['prewarm', 'close', 'lookup', 'retire', 'launch', 'publish']);
  assert.deepEqual(f.submitted.map(command => command.input.resume), ['native-original']);
});

test('an unconfirmed saved worker blocks resume even after a spare closed successfully', async t => {
  const f = await dispatch(t, 'codex');
  await f.prewarm();
  f.failRetirement();
  await assert.rejects(f.send('blocked'), { code: 'RUNTIME_RECOVERY_PENDING' });
  assert.deepEqual(f.order, ['prewarm', 'close', 'lookup', 'retire']);
  assert.deepEqual(f.submitted, []);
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
