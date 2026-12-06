import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { conversationForkSourceAllowed } from '../packages/coordinator/src/session-fork.ts';
import { Sessions, sessionSchema } from '../packages/coordinator/src/sessions.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation_turns(id TEXT PRIMARY KEY, conversation_id TEXT);
    CREATE TABLE conversation_forks(conversation_id TEXT PRIMARY KEY, source_conversation_id TEXT);
    CREATE TABLE conversation_branches(id TEXT PRIMARY KEY, conversation_id TEXT, source_turn_id TEXT, path_json TEXT);`);
  const turn = (id: string, chat: string) => db.prepare('INSERT INTO conversation_turns VALUES(?,?)').run(id, chat);
  const fork = (chat: string, parent: string) => db.prepare('INSERT INTO conversation_forks VALUES(?,?)').run(chat, parent);
  const branch = (id: string, chat: string, ids: string[], source: string | null = null) =>
    db.prepare('INSERT INTO conversation_branches VALUES(?,?,?,?)').run(id, chat, source, JSON.stringify(ids));
  turn('source-a', 'original'); turn('source-future', 'original'); turn('source-other', 'other');
  turn('target', 'child');
  return { db, turn, fork, branch, allowed: (source = 'source-a') => conversationForkSourceAllowed(db, 'target', source) };
}

test('same-chat edit forks retain their existing ownership rule', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.turn('same-chat', 'child');
  assert.equal(f.allowed('same-chat'), true);
  assert.equal(f.allowed('missing'), false);
  assert.equal(conversationForkSourceAllowed(f.db, 'missing', 'source-a'), false);
});

test('a new conversation can fork an inherited turn, but not an unseen future turn', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.fork('child', 'original'); f.branch('initial', 'child', ['source-a', 'target']);
  assert.equal(f.allowed(), true);
  assert.equal(f.allowed('source-future'), false);
  assert.equal(f.allowed('source-other'), false);
});

test('nested forks follow real conversation lineage to the original native context', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.fork('intermediate', 'original'); f.fork('child', 'intermediate');
  f.branch('initial', 'child', ['source-a', 'target']);
  assert.equal(f.allowed(), true);
});

test('a display reference alone cannot grant unrelated conversation context', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.fork('child', 'original'); f.branch('initial', 'child', ['source-other', 'target']);
  assert.equal(f.allowed('source-other'), false);
  assert.equal(f.allowed(), false);
});

test('edits and failed fork retries retain their immutable inherited cut after removing the source from the selected path', t => {
  const f = fixture(); t.after(() => f.db.close());
  f.fork('child', 'original'); f.branch('initial', 'child', ['source-a']);
  f.branch('edited', 'child', ['target'], 'source-a');
  f.turn('retry', 'child'); f.branch('retry-version', 'child', ['retry'], 'target');
  assert.equal(f.allowed(), true);
  assert.equal(conversationForkSourceAllowed(f.db, 'retry', 'source-a'), true);
  assert.equal(f.allowed('source-future'), false);
});

test('fork requests keep legacy normalized content and persist an explicit after-turn boundary', () => {
  const schema = sessionSchema.shape.fork_from;
  assert.deepEqual(schema.parse({ session_id: 'source' }), { session_id: 'source' });
  assert.deepEqual(schema.parse({ session_id: 'source', boundary: 'after' }), { session_id: 'source', boundary: 'after' });
  assert.equal(schema.safeParse({ session_id: 'source', boundary: 'latest' }).success, false);
});

test('an independent fork owns its runtime directory while continuations and same-chat edits retain their own directory', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-fork-directory-'));
  const workspace = await createFixture(path.join(directory, 'workspace'));
  const host = await Host.open(workspace.config);
  const f = fixture();
  const nodes = new Nodes(f.db), profiles = new AgentProfiles(f.db), sessions = new Sessions(f.db, nodes, profiles);
  t.after(async () => {
    sessions.live.delete('parent-active');
    await sessions.close(); await nodes.close(); await host.close(); f.db.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-fork-directory-'));
    await fs.rm(directory, { recursive: true });
  });
  const profile = profiles.create({ id: 'claude-fixture', name: 'Claude', provider: 'claude',
    node_id: 'local', executable: process.execPath, executable_args: [path.join(directory, 'unused.mjs')] });
  const snapshot = previewAgentProfile(profile, nodes), now = new Date().toISOString();
  const sourceDirectory = path.join(directory, 'source-runtime');
  f.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,
    status,native_session_id,created_at,updated_at,runtime_directory,agent_profile_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('source-a', host.config.workspace.id, 'local', 'source-grant', 'claude',
      'source-key', 'source-hash', JSON.stringify({ prompt: 'original' }), 'succeeded', 'source-native', now, now,
      sourceDirectory, JSON.stringify(snapshot));
  f.fork('child', 'original'); f.branch('initial', 'child', ['source-a', 'target']);
  const admitted: Array<{id: string; directory: string; resume?: string; fork?: unknown}> = [];
  // No subprocess or model is launched: only exercise real request validation and persisted session state.
  t.mock.method(sessions as any, 'launch', async (args: any, _host: any, state: any) => {
    admitted.push({ id: args.id, directory: state.runtimeDirectory, resume: args.resume_from, fork: args.fork_from });
    f.db.prepare('UPDATE agent_sessions SET status=?,native_session_id=? WHERE id=?')
      .run('succeeded', args.resume_from ? sessions.get(args.resume_from).native_session_id : 'native-' + args.id, args.id);
  });
  const request = (id: string, context: Record<string, unknown>) => {
    host.config.grants[0] = { ...host.config.grants[0], id: 'grant-' + id, session_id: id };
    return { id, project_id: host.config.workspace.id, grant_id: 'grant-' + id, agent_profile_id: profile.id,
      expected_profile_revision: profile.revision, prompt: id, idempotency_key: id, ...context };
  };
  // Another turn of the source conversation may be running in its own directory.
  sessions.live.set('parent-active', { runtimeDirectory: sourceDirectory } as any);
  sessions.create(request('target', { fork_from: { session_id: 'source-a', boundary: 'after' } }), host);
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(admitted[0].directory, sourceDirectory);
  assert.deepEqual(admitted[0].fork, { session_id: 'source-a', boundary: 'after' });
  assert.equal(sessions.get('target').native_session_id, 'native-target');
  sessions.live.delete('parent-active');

  f.turn('child-next', 'child');
  sessions.create(request('child-next', { resume_from: 'target' }), host);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(admitted[1].directory, admitted[0].directory);
  assert.equal(admitted[1].resume, 'target');
  assert.equal(sessions.get('child-next').native_session_id, 'native-target');

  f.turn('source-edit', 'original');
  sessions.create(request('source-edit', { fork_from: { session_id: 'source-a' } }), host);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(admitted[2].directory, sourceDirectory);
  assert.deepEqual(admitted[2].fork, { session_id: 'source-a' });
  assert.equal(sessions.get('source-a').native_session_id, 'source-native');
});
