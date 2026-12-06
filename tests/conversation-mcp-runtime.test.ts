import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';

const nativeId = 'native-mcp-fixture';
const snapshot = { status: 'available', native_session_id: nativeId, observed_at: '2026-11-10T00:00:00.000Z', reconnect_allowed: true,
  servers: [{ name: 'crossnode', status: 'failed', source: 'dynamic' }] };
async function fixture(t: TestContext,provider:'claude'|'codex'='claude') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-mcp-pool-'));
  await fs.mkdir(path.join(directory, 'capabilities')); await fs.writeFile(path.join(directory, 'capabilities/grant.token'), 'synthetic-owned-authority');
  const node = { remote_platform: 'linux', remote_root: '/owned', username: 'root', execution_user: 'dev' };
  const pool = new ConversationRuntimes({ config: () => node } as any), internal = pool as any;
  internal.bundles = { identity: async () => 'fixture-bundle' };
  const entries: any[] = [], commands: any[] = [], turns: any[] = [];
  let reply: ((request: any, entry: any) => void) | undefined;
  let lostAck = false;
  const emit = (entry: any, value: unknown) => internal.receiver(entry)('stdout', Buffer.from(JSON.stringify(value) + '\n'));
  const receipt = (request: any, entry: any) => ({ type: request.action === 'mcp_status' ? 'crossnode.runtime.mcp_status' : request.action.startsWith('mcp_oauth') ? 'crossnode.runtime.mcp_oauth' : request.action.startsWith('mcp_reload') ? 'crossnode.runtime.mcp_reload' : 'crossnode.runtime.mcp_reconnect',
    lease: entry.lease, session_id: request.session_id, id: request.id,
    result: request.action === 'mcp_status' ? snapshot : request.action.startsWith('mcp_oauth') ? {status:'pending',native_session_id:nativeId,server_name:request.server_name,authorization_url:'https://example.test/authorize?state=fixture'} : request.action.startsWith('mcp_reload') ? {status:'accepted',native_session_id:nativeId} : { status: 'connected', native_session_id: nativeId, server_name: request.server_name, snapshot },
  });
  internal.start = async (entry: any) => {
    entries.push(entry); emit(entry, { type: 'crossnode.runtime.ready', protocol_version: 3, control_lease: entry.lease, native_mcp: true });
    return { endpoint: 'http://127.0.0.1:1234', mcpCommand: '/bin/node', mcpScript: '/owned/mcp', remove: async () => {}, close: async () => {},
      write: async (_name: string, bytes: string, _atomic: boolean, publish: () => void) => {
        publish(); const request = JSON.parse(bytes); commands.push(request);
        if (lostAck && ['mcp_reconnect','mcp_reload','mcp_oauth_login'].includes(request.action)) throw Error('Lost acknowledgement after publication');
        if (reply) reply(request, entry); else emit(entry, receipt(request, entry));
      },
      prepareTurn: async (_files: unknown, command: any, prepared: () => void, publish: () => void) => {
        prepared(); publish(); const request = JSON.parse(command.bytes); turns.push(request);
        emit(entry, { type: 'crossnode.runtime.accepted', id: request.id });
        emit(entry, { type: 'crossnode.runtime.event', id: request.id, event: { type: 'system', subtype: 'init', session_id: nativeId } });
        emit(entry, { type: 'crossnode.runtime.event', id: request.id, event: { type: 'result', subtype: 'success', session_id: nativeId, is_error: false } });
        emit(entry, { type: 'crossnode.runtime.done', id: request.id, status: 'completed', reusable: true, model_started: true });
      },
    };
  };
  await pool.run({ conversationId: 'chat', args: { id: 'turn', node_id: 'remote', provider, grant_id: 'grant' },
    host: { config: { state_dir: directory, workspace: { id: 'project' } }, shutdownHooks: new Set() },
    profile: { provider, runtime_hash: 'profile', executable: '/fixture/claude', executable_args: [], runtime: { web_search: 'disabled', environment_keys: [] } },
    directory: '/owned/chat', prompt: 'Synthetic fixture only', images: [], signal: new AbortController().signal, confirmedStop: () => false, onDispatch: () => {}, collect: () => {},
  } as any);
  t.after(async () => {
    await pool.close(); const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir())); assert.ok(path.basename(actual).startsWith('crossnode-mcp-pool-')); await fs.rm(actual, { recursive: true });
  });
  return { pool, entries, commands, turns, node, emit, receipt,
    reply: (handler: typeof reply) => { reply = handler; }, loseAck: () => { lostAck = true; },
    read: (signal = new AbortController().signal) => pool.readNativeMcp('chat', 'turn', nativeId, signal),
    reconnect: (id = 'reconnect-1', authorize = () => {}, signal = new AbortController().signal) => pool.reconnectNativeMcp('chat', 'turn', nativeId, id, 'crossnode', authorize, signal),
  };
}

test('resident native MCP status and targeted reconnect never create a prompt, worker or grant', async t => {
  const f = await fixture(t), entry = f.entries[0];
  const identity = [entry.lease, entry.lastSessionId, entry.completedNativeId, entry.binding];
  assert.deepEqual(await f.read(), snapshot);
  let checks = 0; assert.equal((await f.reconnect('reconnect-1', () => { checks++; })).status, 'connected');
  assert.ok(checks >= 2, 'Authority is checked again immediately before publication');
  assert.deepEqual(f.commands.map(command => command.action), ['mcp_status', 'mcp_reconnect']);
  assert.equal(f.commands[1].server_name, 'crossnode'); assert.equal(f.commands[1].expected_native_session_id, nativeId);
  assert.equal(f.commands.every(command => command.text === ''), true);
  assert.equal(f.turns.length, 1); assert.equal(f.entries.length, 1); assert.deepEqual([entry.lease, entry.lastSessionId, entry.completedNativeId, entry.binding], identity);
});

test('native MCP status coalesces concurrent reads and only accepts exact owner receipts', async t => {
  const f = await fixture(t); let request: any, entry: any;
  f.reply((r, e) => { request = r; entry = e; });
  const first = f.read(), second = f.read();
  while (!request) await new Promise(resolve => setImmediate(resolve));
  const frame = f.receipt(request, entry);
  for (const change of [{ lease: '0'.repeat(48) }, { session_id: 'foreign-turn' }, { id: 'foreign-request' }, { result: { ...snapshot, native_session_id: 'foreign-native' } }]) {
    f.emit(entry, { ...frame, ...change }); assert.equal(entry.mcpRequests.size, 1);
  }
  f.emit(entry, frame); assert.deepEqual(await first, snapshot); assert.deepEqual(await second, snapshot);
  assert.equal(f.commands.length, 1); assert.equal(entry.mcpRequests.size, 0);
});

test('a reconnect receipt for another server cannot confirm the selected server', async t => {
  const f = await fixture(t);
  f.reply((request, entry) => {
    const frame = f.receipt(request, entry);
    f.emit(entry, { ...frame, result: { ...frame.result, server_name: 'foreign-server' } });
    assert.equal(entry.mcpRequests.size, 1);
    f.emit(entry, frame);
  });
  const result = await f.reconnect(); assert.equal(result.status, 'connected'); assert.equal(result.server_name, 'crossnode');
});

test('missing, old, reconfigured or busy native runtimes cannot be restarted by a connection repair', async t => {
  const f = await fixture(t), entry = f.entries[0];
  for (const [field, value] of [['nativeMcpSupported', false], ['controlVersion', 2], ['alive', false], ['preparing', true], ['transportLost', true], ['lastSessionId', 'other-turn'], ['completedNativeId', 'other-native']] as const) {
    const old = entry[field]; entry[field] = value;
    assert.equal((await f.read()).status, 'unavailable'); assert.equal((await f.reconnect()).status, 'rejected'); entry[field] = old;
  }
  f.node.execution_user = 'other-user'; assert.equal((await f.reconnect()).status, 'rejected'); f.node.execution_user = 'dev';
  entry.active = { id: 'active-turn' }; assert.equal((await f.reconnect()).status, 'rejected'); entry.active = undefined;
  assert.equal(f.commands.length, 0); assert.equal(f.entries.length, 1); assert.equal(f.turns.length, 1);
});

test('lost reconnect publication acknowledgement stays unknown; only the original receipt is queried and no reconnect is replayed', async t => {
  const f = await fixture(t); f.loseAck();
  const first = await f.reconnect(); assert.equal(first.status, 'unknown');
  assert.equal((await f.reconnect('fresh-id')).status, 'rejected'); assert.equal(f.commands.length, 1);
  const recovered = await f.pool.readNativeMcpReconnect('chat', 'turn', nativeId, 'reconnect-1', 'crossnode', new AbortController().signal);
  assert.equal(recovered.status, 'connected');
  assert.deepEqual(f.commands.map(command => command.action), ['mcp_reconnect', 'mcp_reconnect_result']);
  assert.equal(f.commands[1].id, 'reconnect-1'); assert.equal(f.entries[0].mcpUncertain, false);
});

test('an aborted request or revoked publication authority cannot reach the native reconnect channel', async t => {
  const f = await fixture(t), abort = new AbortController(); abort.abort();
  assert.equal((await f.reconnect('aborted', () => {}, abort.signal)).status, 'rejected');
  await assert.rejects(f.reconnect('revoked', () => { throw Error('Authority ended'); }));
  assert.equal(f.commands.length, 0); assert.equal(f.turns.length, 1);
});


test('Codex reload is global, preserves the thread and observes the original receipt without replay',async t=>{
 const f=await fixture(t,'codex');const entry=f.entries[0],identity=[entry.lease,entry.lastSessionId,entry.binding];
 const reload=(id:string)=>f.pool.reloadNativeMcp('chat','turn',nativeId,id,()=>{},new AbortController().signal);
 assert.equal((await f.read()).status,'available');
 assert.equal((await reload('first')).status,'accepted');assert.equal(f.commands[1].server_name,undefined);
 f.loseAck();assert.equal((await reload('second')).status,'unknown');assert.equal((await reload('third')).status,'rejected');
 assert.equal((await f.pool.readNativeMcpReload('chat','turn',nativeId,'second',new AbortController().signal)).status,'accepted');
 assert.deepEqual(f.commands.map(c=>c.action),['mcp_status','mcp_reload','mcp_reload','mcp_reload_result']);
 assert.deepEqual([entry.lease,entry.lastSessionId,entry.binding],identity);assert.equal(f.turns.length,1);assert.equal(f.entries.length,1);
});

test('OAuth login holds only its short native request and accepts an exact original receipt after the next turn',async t=>{
 const f=await fixture(t,'codex'),entry=f.entries[0],updates:any[]=[];
 f.pool.onMcpOAuthUpdate=(scope,result)=>updates.push({scope,result});
 const result=await f.pool.startNativeMcpOAuth('chat','turn',nativeId,'oauth-one','crossnode',()=>{},new AbortController().signal);
 assert.equal(result.status,'pending');assert.equal(entry.mcpMaintenance,undefined);assert.equal(entry.mcpUncertain,undefined);
 const frame=f.receipt(f.commands[0],entry);const finished={...frame,result:{status:'succeeded',native_session_id:nativeId,server_name:'crossnode',login_id:'owned-login'}};
 updates.length=0;entry.lastSessionId='next-turn';entry.active={id:'next-turn'};
 for(const invalid of [{lease:'foreign'},{session_id:'next-turn'},{id:'foreign'},{result:{...finished.result,native_session_id:'other-native'}},{result:{...finished.result,server_name:'foreign'}}])f.emit(entry,{...finished,...invalid});
 assert.equal(updates.length,0);
 f.emit(entry,finished);assert.equal(updates.length,1);assert.equal(updates[0].scope.sessionId,'turn');assert.equal(updates[0].result.status,'succeeded');
 entry.active=undefined;assert.equal(f.turns.length,1);assert.equal(f.entries.length,1);
});

test('OAuth unknown delivery is reconciled by the original private receipt without repeating login',async t=>{
 const f=await fixture(t,'codex'),entry=f.entries[0];f.loseAck();
 assert.equal((await f.pool.startNativeMcpOAuth('chat','turn',nativeId,'oauth-one','crossnode',()=>{},new AbortController().signal)).status,'unknown');
 assert.equal(entry.mcpMaintenance,undefined);assert.equal(entry.mcpUncertain,undefined,'pending login must not poison ordinary chat');
 entry.lastSessionId='next-turn';
 const result=await f.pool.readNativeMcpOAuth('chat','turn',nativeId,'oauth-one','crossnode',new AbortController().signal);
 assert.equal(result.status,'pending');assert.deepEqual(f.commands.map(c=>c.action),['mcp_oauth_login','mcp_oauth_result']);
 assert.equal(f.commands[1].session_id,'turn');assert.equal(f.turns.length,1);
 entry.completedNativeId='fork-native';
 assert.equal((await f.pool.readNativeMcpOAuth('chat','turn',nativeId,'oauth-one','crossnode',new AbortController().signal)).status,'unknown');
 assert.equal(f.commands.length,2);
});

test('OAuth receipt reads coalesce with in-flight admission and do not overwrite original request tracking',async t=>{
 const f=await fixture(t,'codex');let request:any,entry:any;
 f.reply((r,e)=>{request=r;entry=e;});
 const login=f.pool.startNativeMcpOAuth('chat','turn',nativeId,'oauth-one','crossnode',()=>{},new AbortController().signal);
 while(!request)await new Promise(resolve=>setImmediate(resolve));
 const read=f.pool.readNativeMcpOAuth('chat','turn',nativeId,'oauth-one','crossnode',new AbortController().signal);
 assert.equal(f.commands.length,1);f.emit(entry,f.receipt(request,entry));
 assert.equal((await login).status,'pending');assert.equal((await read).status,'pending');assert.equal(entry.mcpRequests.size,0);
});
