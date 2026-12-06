import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import type { NativeMcpStatusResult, NativeMcpReconnectResult } from '../packages/contracts/src/native-mcp.ts';

const nativeId = '11111111-1111-4111-8111-111111111111';
const snapshot = (status: 'failed' | 'connected' = 'failed'): NativeMcpStatusResult => ({
  status: 'available', observed_at: new Date().toISOString(), native_session_id: nativeId,
  reconnect_allowed: true, servers: [{ name: 'crossnode', status, source: 'dynamic' }],
});

async function fixture(t: TestContext,provider:'claude'|'codex'='claude') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcp-owner-'));
  const f = await createFixture(path.join(directory, 'fixture'));
  let host = await Host.open(f.config);
  let backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'no-service') });
  const protect = () => {
    backend.teamService.scheduler.ports.availableSlots = () => 0;
    backend.teamService.scheduler.tick = async () => {};
    backend.conversations.ports.launch = () => { throw new Error('MCP diagnosis must not launch a model or grant.'); };
  };
  protect();
  const call = async (method: string, params: Record<string, unknown>, requestId = randomUUID()) =>
    (await backend.invoke({ api_version: '1', request_id: requestId, method, params }) as any).data;
  const projectId = host.config.workspace.id, grant = host.config.grants[0];
  await call('agent_profiles.create', { id: 'mcp-profile', name: 'Synthetic MCP', node_id: 'local', provider, executable: process.execPath, web_search: 'disabled' });
  const conversation = await call('conversations.create', { id: 'mcp-chat', project_id: projectId, agent_profile_id: 'mcp-profile', expected_profile_revision: 1 });
  const now = new Date().toISOString();
  backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(grant.session_id, projectId, 'local', grant.id, provider, 'mcp-turn', 'synthetic', '{}', 'succeeded', nativeId, now, now);
  backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(grant.session_id, conversation.id, 'mcp-turn', 'synthetic', 'Synthetic retained context', 'succeeded', grant.id, now, now);
  let reads = 0, reconnects = 0, lookups = 0;
  let answer: NativeMcpReconnectResult = { status: 'connected', native_session_id: nativeId, server_name: 'crossnode', snapshot: snapshot('connected') };
  let beforePublish: (() => void) | undefined;
  const bindPool = () => {
  const pool = backend.sessions.conversationRuntimes as any;
  pool.readNativeMcp = async (...args: any[]) => {
    reads++; assert.equal(args[0], conversation.id); assert.equal(args[1], grant.session_id); assert.equal(args[2], nativeId); return snapshot();
  };
  pool.reconnectNativeMcp = async (...args: any[]) => {
    beforePublish?.();
    const authorize = args.find(arg => typeof arg === 'function');
    assert.ok(authorize, 'Publication must carry a fresh authorization check');
    await authorize();
    reconnects++; return answer;
  };
  pool.readNativeMcpReconnect = async (...args: any[]) => {
    lookups++; assert.equal(args[0], conversation.id); assert.equal(args[1], grant.session_id); assert.equal(args[2], nativeId);
    return answer;
  };
  };
  bindPool();
  const params = (id: string = randomUUID()) => ({ conversation_id: conversation.id, id, expected_revision: conversation.revision,
    expected_session_id: grant.session_id, expected_native_session_id: nativeId, server_name: 'crossnode' });
  t.after(async () => {
    await backend.close(); await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir())); assert.ok(path.basename(actual).startsWith('crossnode-mcp-owner-'));
    await fs.rm(actual, { recursive: true });
  });
  return { get host() { return host; }, get backend() { return backend; }, call, conversation, projectId, grant, params,
    get pool() { return backend.sessions.conversationRuntimes; },
    async reopen() { await backend.close(); await host.close(); host = await Host.open(f.config); backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'no-service') }); protect(); bindPool(); },
    counts: () => ({ reads, reconnects, lookups }), setAnswer: (value: NativeMcpReconnectResult) => { answer = value; },
    beforePublish: (value: () => void) => { beforePublish = value; },
  };
}

test('native MCP owner diagnostics and reconnect preserve history and grants and deduplicate an exact reconnect intent', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const identity = JSON.stringify(f.host.config.grants), count = f.backend.db.prepare('SELECT count(*) n FROM conversation_turns').get()!.n;
  const status = await f.call('conversations.mcp.status', { conversation_id: f.conversation.id });
  assert.equal(status.native_session_id, nativeId); assert.equal(status.session_id, f.grant.session_id);
  assert.equal(status.servers[0].status, 'failed');
  const params = f.params(), first = await f.call('conversations.mcp.reconnect', params);
  assert.equal(first.status, 'connected');
  assert.deepEqual(await f.call('conversations.mcp.reconnect', params), first);
  assert.deepEqual(await f.call('conversations.mcp.reconnect.get', { conversation_id: f.conversation.id, id: params.id }), first);
  assert.equal(f.counts().reconnects, 1);
  assert.equal(JSON.stringify(f.host.config.grants), identity);
  assert.equal(f.backend.db.prepare('SELECT count(*) n FROM conversation_turns').get()!.n, count);
  assert.equal(f.backend.db.prepare('SELECT native_session_id FROM agent_sessions WHERE id=?').get(f.grant.session_id)!.native_session_id, nativeId);
  assert.equal(f.host.store.operationCount(), 0);
  await assert.rejects(f.call('conversations.mcp.reconnect', { ...params, server_name: 'another-server' }));
  assert.equal(f.counts().reconnects, 1);
});

test('MCP reconnect refuses stale revisions, old native IDs and foreign turns before publication', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  for (const change of [ { expected_revision: f.conversation.revision + 1 }, { expected_session_id: 'other-turn' }, { expected_native_session_id: 'other-native' } ]) {
    await assert.rejects(f.call('conversations.mcp.reconnect', { ...f.params(), ...change }));
  }
  assert.equal(f.counts().reconnects, 0);
  await f.call('conversations.create', { id: 'empty-chat', project_id: f.projectId, agent_profile_id: 'mcp-profile', expected_profile_revision: 1 });
  const empty = await f.call('conversations.mcp.status', { conversation_id: 'empty-chat' });
  assert.equal(empty.status, 'unavailable'); assert.equal(empty.session_id, null);
  assert.equal(f.counts().reads, 0, 'An empty chat must not initialize a Claude process just to read status');
});

test('MCP reconnect is forbidden while the turn is active, unknown, awaiting approval or awaiting input', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  for (const status of ['running', 'preparing', 'cancelling', 'unknown']) {
    f.backend.db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run(status, f.grant.session_id);
    await assert.rejects(f.call('conversations.mcp.reconnect', f.params()), 'Must block session status ' + status);
    assert.equal(f.counts().reconnects, 0);
  }
  f.backend.db.prepare("UPDATE agent_sessions SET status='succeeded' WHERE id=?").run(f.grant.session_id);
  for (const kind of ['unknown', 'approval', 'question'] as const) {
    const operation = f.host.store.create(f.grant.id, kind === 'question' ? 'agent_user_input' : 'commands_exec', kind, {}).operation;
    if (kind === 'approval') f.host.store.requestApproval(operation.id, 'synthetic-policy');
    else f.host.store.finish(operation.id, kind === 'unknown' ? 'unknown' : 'running', {});
    await assert.rejects(f.call('conversations.mcp.reconnect', f.params()));
    assert.equal(f.counts().reconnects, 0);
    if (kind === 'approval') f.host.store.decideApproval(operation.id, false, 'Fixture cleanup');
    else f.host.store.finish(operation.id, 'failed', {});
  }
});

test('uncertain reconnect stays bound to one saved intent; lookup never calls reconnect again and a fresh ID cannot bypass it', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  f.setAnswer({ status: 'unknown', native_session_id: nativeId, server_name: 'crossnode', reason: 'NATIVE_MCP_RECONNECT_UNCONFIRMED' });
  const params = f.params(), result = await f.call('conversations.mcp.reconnect', params);
  assert.equal(result.status, 'unknown'); assert.equal(f.counts().reconnects, 1);
  assert.deepEqual(await f.call('conversations.mcp.reconnect.get', { conversation_id: f.conversation.id, id: params.id }), result);
  assert.deepEqual(await f.call('conversations.mcp.reconnect', params), result);
  assert.equal(f.counts().lookups, 1);
  const status = await f.call('conversations.mcp.status', { conversation_id: f.conversation.id });
  assert.equal(status.reconnect_allowed, false); assert.equal(status.pending_reconnect_id, params.id);
  await f.reopen();
  assert.deepEqual(await f.call('conversations.mcp.reconnect.get', { conversation_id: f.conversation.id, id: params.id }), result);
  await assert.rejects(f.call('conversations.mcp.reconnect', f.params()));
  await assert.rejects(f.call('conversations.mcp.reconnect.get', { conversation_id: 'another-chat', id: params.id }));
  assert.equal(f.counts().reconnects, 1);
});

test('MCP publication rechecks a conversation archived after admission and cannot proceed under its old revision', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  f.beforePublish(() => f.backend.db.prepare('UPDATE conversations SET archived_at=?,revision=revision+1 WHERE id=?').run(new Date().toISOString(), f.conversation.id));
  const result = await f.call('conversations.mcp.reconnect', f.params());
  assert.equal(result.status, 'unknown');
  assert.equal(f.counts().reconnects, 0);
});

test('a pending native reconnect does not hold the global owner mutation queue and retains exact intent deduplication', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  let release!: () => void, started!: () => void, nativeCalls = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  (f.pool as any).reconnectNativeMcp = async (...args: any[]) => {
    await args.find(arg => typeof arg === 'function')();
    nativeCalls++; started(); await held;
    return { status: 'connected', native_session_id: nativeId, server_name: 'crossnode', snapshot: snapshot('connected') };
  };
  const params = f.params();
  const reconnect = f.call('conversations.mcp.reconnect', params);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await entered;
    const concurrent = await Promise.race([
      f.call('conversations.create', { id: 'concurrent-chat', project_id: f.projectId, agent_profile_id: 'mcp-profile', expected_profile_revision: 1 }),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Unrelated owner mutation waited behind the native reconnect.')), 2000); }),
    ]);
    assert.equal(concurrent.id, 'concurrent-chat');
    assert.equal(nativeCalls, 1);
    assert.equal(f.backend.db.prepare('SELECT status FROM conversation_mcp_requests WHERE id=?').get(params.id)?.status, 'accepted');
  } finally {
    clearTimeout(timer); release(); await reconnect;
  }
  const result = await reconnect;
  assert.equal(result.status, 'connected');
  assert.deepEqual(await f.call('conversations.mcp.reconnect', params), result);
  assert.deepEqual(await f.call('conversations.mcp.reconnect.get', { conversation_id: f.conversation.id, id: params.id }), result);
  assert.equal(nativeCalls, 1);
});


test('Codex all-server reload is a persisted single intent, not a connection success or prompt',{timeout:15000},async t=>{
 const f=await fixture(t,'codex');let reloads=0,lookups=0;
 const grants=JSON.stringify(f.host.config.grants),turns=f.backend.db.prepare('SELECT count(*) n FROM conversation_turns').get()!.n;
 const bind=()=>{(f.pool as any).reloadNativeMcp=async(...args:any[])=>{args[4]();reloads++;return{status:'unknown',native_session_id:nativeId,reason:'MCP_RELOAD_UNCONFIRMED'};};(f.pool as any).readNativeMcpReload=async()=>{lookups++;return{status:'accepted',native_session_id:nativeId};};};bind();
 const {server_name,...params}=f.params('reload-one');
 assert.equal((await f.call('conversations.mcp.reload',params)).status,'unknown');
 assert.equal((await f.call('conversations.mcp.reload',params)).status,'unknown');assert.equal(reloads,1);
 const pending=await f.call('conversations.mcp.status',{conversation_id:f.conversation.id});assert.equal(pending.pending_reload_id,'reload-one');
 await f.reopen();bind();
 assert.equal((await f.call('conversations.mcp.reload.get',{conversation_id:f.conversation.id,id:'reload-one'})).status,'accepted');assert.equal(lookups,1);assert.equal(reloads,1);
 const done=await f.call('conversations.mcp.status',{conversation_id:f.conversation.id});assert.equal(done.pending_reload_id,undefined);assert.equal(done.servers[0].status,'failed','accepted reload is not a connected server');
 assert.equal(JSON.stringify(f.host.config.grants),grants);assert.equal(f.backend.db.prepare('SELECT count(*) n FROM conversation_turns').get()!.n,turns);
});
