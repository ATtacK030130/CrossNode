import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

async function sandbox() {
  const root = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(root, 'crossnode-disk-io-'));
  const cleanup = async () => {
    assert.equal(await realpath(dir), dir);
    assert.equal(path.dirname(dir), root);
    assert.ok(path.basename(dir).startsWith('crossnode-disk-io-'));
    await rm(dir, { recursive: true });
  };
  return { dir, cleanup };
}

async function streamTest(t: TestContext) {
  const {dir, cleanup} = await sandbox();
  const file = path.join(dir, 'catalogue.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA synchronous=NORMAL');
  const nodes = new Nodes(db);
  const sessions = new Sessions(db, nodes);
  const index = await open(file + '-shm', 'r');
  t.after(async () => {
    await index.close();
    sessions.live.clear();
    await sessions.close();
    nodes.close();
    db.close();
    await cleanup();
  });
  const wal = async () => {
    // No concurrent writers in this fixture. iChange counts commits, mxFrame counts WAL frames.
    const { buffer } = await index.read(Buffer.alloc(48), 0, 48, 0);
    return { commits: buffer.readUInt32LE(8), frames: buffer.readUInt32LE(16) };
  };
  const write = (kind: string, text: string) => (sessions as any).event('turn', kind, { text });
  const batch = (f: () => void) => sessions.conversationRuntimes.collectOutput!('turn', Buffer.from('a\nb\n'), f);
  return { db, sessions, write, batch, wal };
}

test('one pipe read groups deltas without delaying single events or projecting uncommitted data', async t => {
  const { db, sessions, write, batch, wal } = await streamTest(t);
  const projected: string[] = [];
  const wakes: number[] = [];
  sessions.onEvent = (_id, _kind, payload) => {
    assert.equal(db.isTransaction, false);
    projected.push((payload as {text:string}).text);
  };
  sessions.subscribe('turn', () => {
    assert.equal(db.isTransaction, false);
    assert.equal(db.prepare('SELECT count(*) AS n FROM session_events').get()!.n, projected.length);
    wakes.push(projected.length);
  });
  const before = await wal();
  batch(() => {
    for (let i = 0; i < 100; i++) write('message.delta', String(i));
  });
  const after = await wal();
  assert.equal(after.commits - before.commits, 1);
  assert.deepEqual(wakes, [100]);
  assert.deepEqual(projected, Array.from({ length: 100 }, (_, i) => String(i)));
  for (let i = 0; i < 100; i++) write('message.delta', String(i));
  const separate = await wal();
  assert.equal(separate.commits - after.commits, 100);
  assert.ok(after.frames - before.frames < separate.frames - after.frames);
  t.diagnostic('100 events, single/combined WAL frames ' +
    (separate.frames - after.frames) + '/' + (after.frames - before.frames));
  batch(() => {
    write('reasoning.delta', 'a');
    write('message.delta', 'b');
    write('tool.requested', 'tool');
    assert.deepEqual(projected.slice(-3), ['a', 'b', 'tool']);
    write('stream.event', 'c');
    write('turn.finished', 'end');
    assert.equal(projected.at(-1), 'end');
  });
  assert.deepEqual(wakes.slice(-4), [202, 203, 204, 205]);
  db.exec("CREATE TRIGGER reject_second BEFORE INSERT ON session_events WHEN NEW.kind='reasoning.delta' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  assert.throws(() => batch(() => {
    write('message.delta', 'not published');
    write('reasoning.delta', 'reject');
  }), /fixture/);
  assert.equal(projected.length, 205);
  assert.equal(db.isTransaction, false);
  write('message.delta', 'still open');
  assert.equal(wakes.at(-1), 206);
});

test('a persistent worker pipe read groups complete lines and carries incomplete UTF-8 into the next read', async t => {
  const { sessions, write, wal, db } = await streamTest(t);
  const receive = (sessions.conversationRuntimes as any).receiver({
    provider:'codex', active:{id:'turn', collect:(_stream:string, line:Buffer) => {
      write('message.delta',JSON.parse(line.toString()).params.delta);
    }},
  });
  const frame = (delta:string) => Buffer.from(JSON.stringify({id:'turn',type:'crossnode.runtime.event',
    event:{method:'item/agentMessage/delta',params:{delta}}})+'\n');
  const tail = frame('末');
  const cut = tail.indexOf('末') + 1;
  const start = await wal();
  receive('stdout',Buffer.concat([frame('A'),frame('B'),tail.subarray(0,cut)]));
  assert.equal((await wal()).commits - start.commits,1);
  receive('stdout',tail.subarray(cut));
  assert.equal((await wal()).commits - start.commits,2);
  assert.deepEqual(db.prepare('SELECT payload_json FROM session_events ORDER BY seq').all()
    .map(r=>JSON.parse(String(r.payload_json)).text),['A','B','末']);
});

test('live output is current between checkpoints, restart replay and final reads retain every delta', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT); " +
    "CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT);" +
    "INSERT INTO agent_sessions VALUES('turn','codex');");
  const view = new AssistantOutputStore(db);
  const append = db.prepare("INSERT INTO session_events(session_id,kind,payload_json) VALUES('turn','message.delta',?)");
  const cursor = () => db.prepare('SELECT event_cursor FROM assistant_output_views').get()?.event_cursor;
  for (let i = 1; i <= 20; i++) {
    append.run(JSON.stringify({text:'甲'}));
    assert.equal(view.read('turn','running','').messages[0]?.text,'甲'.repeat(i));
    assert.equal(view.cursor('turn'),i);
    assert.equal(cursor(),1);
  }
  const recovered = new AssistantOutputStore(db).read('turn', 'running', '');
  assert.equal(recovered.messages[0]?.text, '甲'.repeat(20));
  append.run(JSON.stringify({ text:'乙' }));
  view.read('turn','running','');
  assert.equal(view.read('turn','cancelled','').messages[0]?.text, '甲'.repeat(20)+'乙');
  assert.equal(cursor(),21);
});

test('missing profile survives JSON and legacy snapshot round trips without accepting changed scope', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const registry = new ExtensionRegistry(db);
  const input = { project_id:'project', session_id:'session', provider:'codex' };
  const snapshot = registry.resolve({ ...input, agent_profile_id:undefined }).snapshot!;
  assert.equal(snapshot.snapshot_hash, registry.resolve(input).snapshot!.snapshot_hash);
  assert.deepEqual(registry.readSnapshot(registry.encodeSnapshot(snapshot), true), snapshot);
  const { snapshot_hash, ...content } = snapshot;
  const legacy = { ...snapshot, snapshot_hash:hash(canonical({
    ...content, context: { ...content.context, agent_profile_id:undefined },
  })) };
  assert.notEqual(legacy.snapshot_hash,snapshot_hash);
  assert.equal(registry.readSnapshot(registry.encodeSnapshot(legacy), true).snapshot_hash, legacy.snapshot_hash);
  for (const changed of [{ agent_profile_id: 'other' }, { project_id: 'other' }, { session_id: 'other' }]) {
    const invalid = { ...legacy, context: { ...legacy.context, ...changed } };
    assert.throws(() => registry.readSnapshot(registry.encodeSnapshot(invalid), true), { code:'INVALID_EXTENSION_SNAPSHOT' });
  }
});

async function questionHost(t: TestContext) {
  const {dir, cleanup} = await sandbox();
  const fixture = await createFixture(path.join(dir, 'work'));
  const grant = fixture.config.grants[0]!;
  grant.modes = ['read'];
  grant.permission_mode = 'read_only';
  const host = await Host.open(fixture.config);
  t.after(async () => { await host.close(); await cleanup(); });
  const endpoint = await host.listen();
  const bridge = new BridgeClient({ endpoint, token_file:fixture.tokenFile }, { durable:true });
  const receipts: string[] = [];
  host.onToolReceipt = async (_grant, tool) => { receipts.push(tool); };
  const question = { idempotency_key:'native-question', provider:'claude', native_tool:'AskUserQuestion',
    execution_node:'local', questions:[{ id:'q', question:'Pick one', options:[{label:'A'},{label:'B'}] }] };
  const waitUntilListening = async () => {
    for (let i = 0; i < 500; i++) {
      if ((host as any).waitInterrupts.size > 0) return;
      await delay(10);
    }
    assert.fail('The conditional status wait never registered');
  };
  return { host, bridge, grant, endpoint, fixture, receipts, question, waitUntilListening };
}

test('an unchanged native wait renews without writing a new session or transport receipt', async t => {
  const { host, bridge, receipts, question, waitUntilListening } = await questionHost(t);
  const pending = bridge.call('agent_user_input', question);
  await waitUntilListening();
  const op = host.store.userInputs()[0]!.operation;
  const count = () => host.store.db.prepare('SELECT count(*) AS n FROM tool_transport_receipts').get()!.n;
  assert.equal(count(), 1);
  for (let i = 0; i < 6; i++) {
    host.interruptWaits();
    await waitUntilListening();
  }
  assert.deepEqual(receipts, ['agent_user_input']);
  assert.equal(count(), 1);
  // Explicit reads are still independently authenticated and audited.
  const explicit = await bridge.call('operations_get', { operation_id:op.id }) as any;
  assert.equal(explicit.data.status, 'running');
  assert.equal(count(), 2);
  const answers = [{ id:'q',selected:['B'] }];
  host.answerUserInput(op.id, answers);
  const result = await pending as any;
  assert.equal(result.data.status, 'succeeded');
  assert.deepEqual(result.data.result.answers, answers);
  assert.deepEqual(receipts, ['agent_user_input', 'operations_get', 'operations_get']);
  assert.equal(count(), 3);
  assert.equal((host as any).waitInterrupts.size, 0);
});

test('a pending user question can still be cancelled immediately during a status wait', async t => {
  const { host, bridge, question, waitUntilListening } = await questionHost(t);
  const abort = new AbortController();
  const pending = bridge.call('agent_user_input', question, { signal:abort.signal });
  await waitUntilListening();
  const op = host.store.userInputs()[0]!.operation;
  abort.abort();
  await assert.rejects(pending, { code:'CANCELLED' });
  assert.equal(host.store.localGet(op.id).status,'cancelled');
});

test('conditional reads honor grant revocation and cannot mask a durable request-id conflict', async t => {
  const { host, bridge, endpoint, fixture, question, waitUntilListening, grant } = await questionHost(t);
  const pending = bridge.call('agent_user_input', question);
  await waitUntilListening();
  const op = host.store.userInputs()[0]!.operation;
  const requestId = randomUUID();
  const post = (tool: string, args: object) => fetch(endpoint + '/v1/invoke', {
    method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer ' + fixture.token,
      'X-Crossnode-Request-Id':requestId, 'X-Crossnode-Wait-While':'running'},
    body:JSON.stringify({protocol_version:'0.1',tool,arguments:args}),
  });
  assert.equal((await post('workspace_info',{})).status, 200);
  const conflict = await post('operations_get',{ operation_id:op.id });
  assert.equal((await conflict.json() as any).error.code,'IDEMPOTENCY_CONFLICT');
  host.store.revoke(grant.id, 'session_cancelled');
  await assert.rejects(pending, { code:'GRANT_REVOKED' });
});
