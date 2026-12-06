import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import * as fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import type {SFTPWrapper} from 'ssh2';
import {Sessions, type SessionDurableTurn} from '../packages/coordinator/src/sessions.ts';
import {Nodes, nodeRuntimeHash} from '../packages/coordinator/src/nodes.ts';
import {Artifacts} from '../packages/coordinator/src/artifacts.ts';
import {AssistantOutputStore} from '../packages/coordinator/src/assistant-output-store.ts';
import type {Host} from '../packages/p0-host/src/host.ts';
import {hash} from '../packages/p0-host/src/hash.ts';
import {testPng} from './fixtures/png.ts';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-durable-images-'));
  const remoteDirectory = '/owned/private-runtime';
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db);
  nodes.register({id: 'remote', name: 'Isolated image fixture', host: 'invalid.test', username: 'root', execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43), remote_root: '/owned'});
  const sessions = new Sessions(db, nodes), instances = [sessions];
  const host = {config: {state_dir: path.join(root, 'state'), workspace: {id: 'project'}}} as Host;
  const artifacts = new Artifacts(db);
  db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,project_id TEXT,agent_profile_id TEXT,deleted_at TEXT,archived_at TEXT);
    CREATE TABLE conversation_turns(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,conversation_id TEXT,kind TEXT,grant_id TEXT,context_reset INTEGER,status TEXT,context_json TEXT);`);
  const at = '2026-11-13T01:00:00.000Z', nodeHash = nodeRuntimeHash(nodes.config('remote'));
  const prompt = 'Previously accepted fixture; never replay';
  db.prepare('INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,runtime_directory,node_runtime_hash,agent_profile_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('turn', 'project', 'remote', 'original-grant', 'codex', 'fixture-input', 'original-request', JSON.stringify({prompt, timeout_ms: null}),
      'running', 'native-original', at, at, remoteDirectory, nodeHash, JSON.stringify({profile_id: 'profile'}));
  db.prepare('INSERT INTO conversations VALUES(?,?,?,NULL,NULL)').run('chat', 'project', 'profile');
  db.prepare('INSERT INTO conversation_turns(id,conversation_id,kind,grant_id,context_reset,status,context_json) VALUES(?,?,?,?,?,?,?)')
    .run('turn', 'chat', 'message', 'original-grant', 0, 'running', '{}');
  const record: SessionDurableTurn = {session_id: 'turn', conversation_id: 'chat', project_id: 'project', node_id: 'remote', node_runtime_hash: nodeHash,
    runtime_directory: remoteDirectory, lease_sha256: 'f'.repeat(64), runner: '/owned/bundles/worker.mjs', mcpScript: '/owned/bundles/mcp.mjs',
    expected_prompt_sha256: hash(prompt), created_at: at};
  sessions.registerDurableTurn(record, {seq: 7, offset: 1500});
  const bytes = testPng(), filename = 'crossnode-output-' + '8'.repeat(32) + '.png', sidecar = path.join(root, filename);
  await fs.writeFile(sidecar, bytes);
  const source = {filename, mime_type: 'image/png', bytes: bytes.length, sha256: hash(bytes), width: 1, height: 1};
  const agentSource = {native_id: 'child-native', parent_native_id: 'native-original', title: 'Image fixture'};
  const frame = {type: 'crossnode.runtime.event', id: 'turn', event: {method: 'crossnode/imageOutput', params: {
    id: 'child-image', status: 'completed', source, agent_source: agentSource}}};
  const cursor = {seq: 8, offset: 1800};
  let reads = 0, delayed = false, onRead: (() => void) | undefined;
  const streams = new Set<Readable>();
  const stats = async () => {
    const stat = await fs.stat(sidecar);
    return {size: stat.size, mtime: Math.floor(stat.mtimeMs / 1000), uid: 0, isFile: () => true, isSymbolicLink: () => false};
  };
  nodes.sftp = async () => ({
    realpath(name: string, done: (error: unknown, value?: string) => void) { done(null, name); },
    lstat(_name: string, done: (error: unknown, value?: unknown) => void) { void stats().then(value => done(null, value), done); },
    open(_name: string, _mode: string, done: (error: unknown, value?: Buffer) => void) { done(null, Buffer.from('fixture-handle')); },
    fstat(_handle: Buffer, done: (error: unknown, value?: unknown) => void) { void stats().then(value => done(null, value), done); },
    createReadStream(name: string) {
      assert.equal(name, remoteDirectory + '/' + filename);
      reads++;
      const stream = delayed ? new Readable({read() {}}) : createReadStream(sidecar);
      streams.add(stream); stream.once('close', () => streams.delete(stream)); onRead?.();
      return stream;
    },
    unlink(_name: string, done: (error?: unknown) => void) { void fs.unlink(sidecar).then(() => done(), done); },
    close(_handle: Buffer, done: (error?: unknown) => void) { done(); },
    end() { for (const stream of streams) stream.destroy(); },
  }) as unknown as SFTPWrapper;
  t.after(async () => {
    for (const instance of instances) { instance.live.clear(); await instance.close(); }
    nodes.close(); db.close();
    const canonical = await fs.realpath(root);
    assert.equal(path.dirname(canonical), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(canonical).startsWith('crossnode-durable-images-'));
    await fs.rm(canonical, {recursive: true, force: true});
  });
  const row = () => db.prepare("SELECT * FROM agent_sessions WHERE id='turn'").get()!;
  const images = () => db.prepare("SELECT payload_json FROM session_events WHERE session_id='turn' AND kind='image.updated' ORDER BY seq")
    .all().map(value => JSON.parse(String(value.payload_json)).image);
  const restart = () => { sessions.scheduler.close(); const next = new Sessions(db, nodes); instances.push(next); return next; };
  const done = (owner: Sessions) => {
    owner.reconcileDurableFrame(record, {type: 'crossnode.runtime.event', id: 'turn', event: {method: 'turn/completed', params: {
      threadId: 'native-original', turn: {id: 'native-turn', status: 'completed', items: []}}}}, {seq: 9, offset: 2000});
    owner.reconcileDurableFrame(record, {type: 'crossnode.runtime.done', id: 'turn', status: 'completed'}, {seq: 10, offset: 2200});
  };
  return {root, db, nodes, sessions, host, artifacts, record, frame, cursor, bytes, sidecar, agentSource, row, images, restart, done,
    reads: () => reads, delay: () => { delayed = true; }, release: () => { delayed = false; },
    waitForRead: () => new Promise<void>(resolve => { onRead = resolve; })};
}

test('durable image replay imports once, preserves child provenance and flushes before the model terminal is committed', {timeout: 10000}, async t => {
  const f = await fixture(t), signal = new AbortController().signal;
  f.sessions.prepareDurableImages(f.record, f.host, signal);
  assert.equal(f.sessions.reconcileDurableFrame(f.record, f.frame, f.cursor), true);
  assert.equal(f.sessions.reconcileDurableFrame(f.record, f.frame, f.cursor), false);
  assert.equal(f.row().status, 'running');
  await f.sessions.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().at(-1)?.status, 'completed');
  assert.deepEqual(f.images().at(-1)?.agent_source, f.agentSource);
  assert.equal(f.artifacts.list('project').length, 1);
  assert.equal(f.reads(), 1);
  const artifact = f.images().at(-1)!.asset;
  assert.deepEqual((await f.artifacts.readBytes(f.host, artifact.artifact_id)).bytes, f.bytes);
  f.done(f.sessions);
  assert.equal(f.row().status, 'succeeded');
  assert.equal(f.row().grant_id, 'original-grant');
  assert.equal(f.row().native_session_id, 'native-original');
  const output = new AssistantOutputStore(f.db).read('turn', 'succeeded', '');
  assert.deepEqual(output.images?.[0].agent_source, f.agentSource);
  assert.deepEqual(output.messages, []);
  assert.equal(JSON.parse(String(f.row().result_json)).durable_recovery.replay_previous_prompt, false);
});

test('restart backfills an already committed image frame and seeds its durable artifact without rereading a deleted sidecar', {timeout: 10000}, async t => {
  const f = await fixture(t);
  f.sessions.reconcileDurableFrame(f.record, f.frame, f.cursor);
  assert.equal(f.images().length, 0);
  const next = f.restart();
  next.prepareDurableImages(f.record, f.host, new AbortController().signal);
  await next.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().at(-1)?.status, 'completed');
  assert.deepEqual(next.durableCursor('turn'), f.cursor);
  await assert.rejects(fs.stat(f.sidecar), {code: 'ENOENT'});
  const artifact = f.images().at(-1).asset.artifact_id;
  const again = f.restart();
  again.prepareDurableImages(f.record, f.host, new AbortController().signal);
  await again.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().at(-1).asset.artifact_id, artifact);
  assert.equal(f.artifacts.list('project').length, 1);
  assert.equal(f.reads(), 1);
  assert.equal(f.row().grant_id, 'original-grant');
});

test('restart reuses an imported preview with a deleted sidecar and still imports the final image exactly once', {timeout: 10000}, async t => {
  const f = await fixture(t), abort = new AbortController();
  const originalSftp = f.nodes.sftp.bind(f.nodes);
  let sftpCalls = 0, previewRemoved!: () => void;
  const removed = new Promise<void>(resolve => { previewRemoved = resolve; });
  f.nodes.sftp = async (...args) => {
    sftpCalls++;
    const client = await originalSftp(...args), unlink = client.unlink.bind(client);
    client.unlink = (name, callback) => unlink(name, error => {
      callback(error);
      if (!error) previewRemoved();
    });
    return client;
  };
  const previewFrame = {...f.frame, event: {...f.frame.event,
    params: {...f.frame.event.params, status: 'generating', preview: true}}};
  f.sessions.prepareDurableImages(f.record, f.host, abort.signal);
  f.sessions.reconcileDurableFrame(f.record, previewFrame, f.cursor);
  await removed;
  const preview = f.images().at(-1)!.preview;
  assert.ok(preview);
  assert.equal(f.images().at(-1)!.status, 'generating');
  assert.equal(f.artifacts.list('project').length, 1);
  await assert.rejects(fs.stat(f.sidecar), {code: 'ENOENT'});
  abort.abort();
  await assert.rejects(f.sessions.finishDurableImages(f.record, 'unknown'), {name: 'AbortError'});

  const next = f.restart();
  next.prepareDurableImages(f.record, f.host, new AbortController().signal);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(sftpCalls, 1, 'The persisted preview artifact replaces its deleted transfer copy during replay');
  const fullBytes = testPng(256);
  await fs.writeFile(f.sidecar, fullBytes);
  const fullFrame = {...f.frame, event: {...f.frame.event, params: {...f.frame.event.params,
    source: {...f.frame.event.params.source, bytes: fullBytes.length, sha256: hash(fullBytes)}}}};
  const fullCursor = {seq: 9, offset: 2100};
  assert.equal(next.reconcileDurableFrame(f.record, fullFrame, fullCursor), true);
  await next.finishDurableImages(f.record, 'completed');
  const final = f.images().at(-1)!;
  assert.equal(final.status, 'completed');
  assert.equal(final.preview.artifact_id, preview.artifact_id);
  assert.notEqual(final.asset.artifact_id, preview.artifact_id);
  assert.deepEqual((await f.artifacts.readBytes(f.host, final.asset.artifact_id)).bytes, fullBytes);
  assert.equal(f.artifacts.list('project').length, 2);
  assert.equal(next.reconcileDurableFrame(f.record, fullFrame, fullCursor), false);

  const again = f.restart();
  again.prepareDurableImages(f.record, f.host, new AbortController().signal);
  await again.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().at(-1)!.asset.artifact_id, final.asset.artifact_id);
  assert.equal(f.artifacts.list('project').length, 2);
  assert.equal(sftpCalls, 2);
  assert.equal(f.reads(), 2);
  assert.ok(f.images().every(value => value.status === 'generating' || value.status === 'completed'));
  assert.deepEqual(final.agent_source, f.agentSource);
  assert.equal(f.row().grant_id, 'original-grant');
  assert.equal(f.row().native_session_id, 'native-original');
});

test('a missing durable sidecar is reported as unavailable without inventing an artifact or corrupting the conversation', {timeout: 10000}, async t => {
  const f = await fixture(t);
  await fs.unlink(f.sidecar);
  f.sessions.prepareDurableImages(f.record, f.host, new AbortController().signal);
  f.sessions.reconcileDurableFrame(f.record, f.frame, f.cursor);
  await f.sessions.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().at(-1)?.status, 'unavailable');
  assert.equal(f.images().at(-1)?.asset, undefined);
  assert.equal(f.artifacts.list('project').length, 0);
  f.done(f.sessions);
  assert.equal(f.row().status, 'succeeded', 'Missing output media is not a fabricated model failure');
  assert.equal(f.row().native_session_id, 'native-original');
});

test('a failed image projection rolls back its artifact before the original sidecar can be removed', {timeout: 10000}, async t => {
  const f = await fixture(t);
  f.db.exec(`CREATE TRIGGER reject_completed_image BEFORE INSERT ON session_events
    WHEN NEW.kind='image.updated' AND json_extract(NEW.payload_json,'$.image.status')='completed'
    BEGIN SELECT RAISE(FAIL,'isolated image projection failure'); END;`);
  f.sessions.prepareDurableImages(f.record, f.host, new AbortController().signal);
  f.sessions.reconcileDurableFrame(f.record, f.frame, f.cursor);
  await f.sessions.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().some(value => value.status === 'completed'), false);
  assert.equal(f.artifacts.list('project').length, 0);
  assert.deepEqual(await fs.readdir(path.join(f.host.config.state_dir, 'artifacts')), []);
  assert.deepEqual(await fs.readFile(f.sidecar), f.bytes);
  assert.equal(f.row().grant_id, 'original-grant');
  assert.equal(f.row().native_session_id, 'native-original');
});

test('abandoning recovery keeps the original sidecar and image intent for the next observer instead of claiming user cancellation', {timeout: 10000}, async t => {
  const f = await fixture(t), abort = new AbortController();
  f.delay(); const started = f.waitForRead();
  f.sessions.prepareDurableImages(f.record, f.host, abort.signal);
  f.sessions.reconcileDurableFrame(f.record, f.frame, f.cursor);
  await started; abort.abort();
  await assert.rejects(f.sessions.finishDurableImages(f.record, 'unknown'), {name: 'AbortError'});
  assert.equal(f.images().some(value => value.status === 'cancelled'), false);
  assert.equal(f.images().at(-1)?.status, 'generating');
  assert.deepEqual(await fs.readFile(f.sidecar), f.bytes);
  assert.equal(f.row().status, 'running');
  f.release(); const next = f.restart();
  next.prepareDurableImages(f.record, f.host, new AbortController().signal);
  await next.finishDurableImages(f.record, 'completed');
  assert.equal(f.images().at(-1)?.status, 'completed');
  assert.equal(f.artifacts.list('project').length, 1);
});

for(const code of ['SSH_AUTH_FAILED','SSH_HOST_KEY_MISMATCH','SSH_POOL_ROLE_CAPACITY'])
test('image recovery does not retry '+code,async t=>{
 const f=await fixture(t);let attempts=0;f.nodes.sftp=async()=>{attempts++;throw Object.assign(Error('Fixture refusal'),{code});};
 f.sessions.prepareDurableImages(f.record,f.host,new AbortController().signal);f.sessions.reconcileDurableFrame(f.record,f.frame,f.cursor);
 await f.sessions.finishDurableImages(f.record,'completed');assert.equal(attempts,1);assert.equal(f.images().at(-1)?.status,'unavailable');assert.equal(f.artifacts.list('project').length,0);
});

test('image recovery retries only the retained source after a temporary network loss',async t=>{
 const f=await fixture(t),original=f.nodes.sftp.bind(f.nodes);let attempts=0;
 f.nodes.sftp=async(...args)=>{if(++attempts===1)throw Object.assign(Error('Fixture reset'),{code:'SSH_CONNECTION_RESET'});return original(...args);};
 f.sessions.prepareDurableImages(f.record,f.host,new AbortController().signal);f.sessions.reconcileDurableFrame(f.record,f.frame,f.cursor);
 await assert.rejects(f.sessions.finishDurableImages(f.record,'completed'),{code:'SSH_CONNECTION_RESET'});assert.equal(f.images().at(-1)?.status,'generating');await fs.stat(f.sidecar);
 f.sessions.prepareDurableImages(f.record,f.host,new AbortController().signal);await f.sessions.finishDurableImages(f.record,'completed');
 assert.equal(f.images().at(-1)?.status,'completed');assert.equal(attempts,2);assert.equal(f.artifacts.list('project').length,1);assert.deepEqual(f.sessions.durableCursor('turn'),f.cursor);
});
