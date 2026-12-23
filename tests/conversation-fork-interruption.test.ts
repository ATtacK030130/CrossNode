import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';

type Outcome = 'ok' | 'lost' | 'cancelled' | 'lost_after_native' | 'queued' | 'mismatch' | 'refused';
const NEW = 'NEW message ';

/** Real send, grant, session-creation and recovery checks; only the transport boundary is replaced. */
async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-fork-interruption-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service') });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-fork-interruption-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as { data: any }).data;
  await call('agent_profiles.create', { id: 'fork-agent', name: 'Synthetic fork', provider: 'claude',
    node_id: 'local', executable: process.execPath, model: 'synthetic', web_search: 'disabled' });
  t.mock.method(backend.conversations.ports, 'validate', async () => {});
  const sessions = backend.sessions as any;
  const launches: any[] = [];
  let outcome: Outcome = 'ok';
  t.mock.method(sessions, 'launch', async (args: any) => {
    const native = (id: string) => backend.sessions.get(id).native_session_id;
    launches.push({ ...args, native_fork: args.fork_from
      ? sessions.nativeFork(args.fork_from.session_id, args.fork_from.boundary) : undefined });
    if (outcome === 'ok' || outcome === 'lost_after_native')
      backend.db.prepare('UPDATE agent_sessions SET native_session_id=? WHERE id=?').run(
        args.resume_from ? native(args.resume_from) : args.materialized_fork?.native_session_id ?? 'native-' + args.id, args.id);
    const lost = { error: { code: 'RUNTIME_TRANSPORT_LOST', message: 'Lost native transport.' } };
    if (outcome === 'ok') sessions.finish(args.id, 'succeeded', { synthetic: true });
    else if (outcome === 'cancelled') sessions.finish(args.id, 'cancelled', { cancelled: true, stop_reason: 'cancelled' });
    else if (outcome === 'refused') sessions.finish(args.id, 'failed',
      { error: { code: 'PERSISTENT_RUNTIME_FAILED', underlying_code: 'NATIVE_FORK_UNAVAILABLE', message: 'No such anchor.' } });
    else sessions.finish(args.id, 'unknown', outcome === 'queued' ? { ...lost, model_started: false }
      : outcome === 'mismatch' ? { stop_reason: 'native_session_mismatch' } : lost);
  });
  const stopped = t.mock.method(backend.sessions, 'verifyRecoveryWorker', async () => ({
    stopped: true, reason: 'OWNED_RUNTIME_STOPPED' }));
  const get = (id: string) => call('conversations.get', { conversation_id: id });
  /** A completed source turn on one shared native session. */
  const history = (chat: string, id: string) => {
    const now = new Date().toISOString();
    const profile = previewAgentProfile(backend.agentProfiles.get('fork-agent'), backend.nodes);
    backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,result_json,created_at,updated_at,runtime_directory,agent_profile_json)
      VALUES(?,?,'local',?,'claude',?,'hash',?,'succeeded','source-native','{}',?,?,?,?)`).run(
      id, fixture.config.workspace.id, 'grant-' + id, id, JSON.stringify({ prompt: 'prompt ' + id }), now, now,
      path.join(directory, 'source-runtime'), JSON.stringify(profile));
    backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at,context_json)
      VALUES(?,?,?,'hash',?,'succeeded',?,?,?,'{}')`).run(id, chat, id, 'prompt ' + id, 'grant-' + id, now, now);
    (backend.conversations as any).branchStore.append(chat, id);
  };
  await call('conversations.create', { id: 'source', project_id: fixture.config.workspace.id,
    agent_profile_id: 'fork-agent', expected_profile_revision: 1 });
  history('source', 'a');
  history('source', 'b');
  const send = async (chat: string, id: string, result: Outcome = 'ok') => {
    outcome = result;
    return call('conversations.send', { conversation_id: chat, id, idempotency_key: id, text: NEW + id,
      expected_revision: (await get(chat)).revision });
  };
  const resend = async (chat: string, turn_id: string, id: string, result: Outcome = 'ok') => {
    outcome = result;
    return call('conversations.resend', { conversation_id: chat, turn_id, id, idempotency_key: id, text: NEW + id,
      attachments: [], expected_revision: (await get(chat)).revision });
  };
  const fork = async () => (await call('conversations.fork', { conversation_id: 'source', turn_id: 'b',
    expected_revision: (await get('source')).revision })).id as string;
  const session = (id: string) => backend.sessions.get(id) as any;
  /** Nothing may ever continue the source's own native session, or submit an old message again. */
  const isolated = () => {
    for (const launch of launches) {
      assert.equal(launch.prompt, NEW + launch.id);
      if (launch.resume_from) assert.notEqual(session(launch.resume_from).native_session_id, 'source-native');
      if (launch.materialized_fork) assert.notEqual(launch.materialized_fork.native_session_id, 'source-native');
    }
    assert.equal(new Set(launches.map((launch) => launch.id)).size, launches.length);
  };
  return { backend, host, get, history, send, resend, fork, session, launches, stopped, isolated };
}

for (const kind of ['independent', 'edited'] as const) {
  const cut = kind === 'independent' ? { session_id: 'b', boundary: 'after' } : { session_id: 'b' };
  const start = async (f: Awaited<ReturnType<typeof setup>>, id: string, outcome: Outcome) => {
    if (kind === 'edited') { await f.resend('source', 'b', id, outcome); return 'source'; }
    const chat = await f.fork();
    await f.send(chat, id, outcome);
    return chat;
  };

  for (const outcome of ['lost', 'cancelled', 'queued'] as const)
    test(`${kind} branch: a first message ${outcome} before its native ID repeats the recorded fork`, async (t) => {
      const f = await setup(t);
      const chat = await start(f, 'first', outcome);
      assert.deepEqual(f.launches[0].fork_from, cut);
      assert.equal(f.session('first').native_session_id, null);
      const view = await f.get(chat);
      if (outcome === 'cancelled') assert.equal(view.status, 'cancelled');
      else assert.equal(view.context_recovery.available, true, 'the UI must not ask for a new context');
      await f.backend.conversations.reconcileApprovals();
      await f.backend.conversations.reconcileBackgroundCommands();
      assert.equal(f.launches.length, 1, 'only a new owner message continues the branch');

      const sent = await f.send(chat, 'second');
      assert.equal(sent.turn.context_reset, false);
      assert.equal(f.launches.length, 2);
      assert.deepEqual(f.launches[1].fork_from, cut);
      assert.deepEqual(f.launches[1].native_fork, f.launches[0].native_fork);
      assert.equal(f.launches[1].native_fork.source_native_session_id, 'source-native');
      assert.equal(f.launches[1].resume_from, undefined);
      assert.equal(f.session('first').native_session_id, null, 'an unseen identity is never written to the lost message');
      assert.equal(f.session('b').native_session_id, 'source-native');

      await f.send(chat, 'third');
      assert.equal(f.launches[2].resume_from, 'second');
      assert.equal(f.launches[2].fork_from, undefined);
      f.isolated();
    });

  test(`${kind} branch: repeated first-message interruptions keep the original cut`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'lost');
    await f.send(chat, 'second', 'lost');
    await f.send(chat, 'third', 'cancelled');
    await f.send(chat, 'fourth');
    assert.deepEqual(f.launches.map((launch) => launch.fork_from), [cut, cut, cut, cut]);
    f.isolated();
  });

  test(`${kind} branch: a native session that was created is resumed instead of forked again`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'lost_after_native');
    await f.send(chat, 'second');
    assert.equal(f.launches[1].resume_from, 'first');
    assert.equal(f.launches[1].fork_from, undefined);
    assert.equal(f.session('second').native_session_id, 'native-first');
    f.isolated();
  });

  test(`${kind} branch: a context receipt recorded after the stop is preferred over a new fork`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'cancelled');
    f.backend.db.prepare("UPDATE agent_sessions SET native_session_id='native-late' WHERE id='first'").run();
    await f.send(chat, 'second');
    assert.equal(f.launches[1].resume_from, 'first');
    assert.equal(f.launches[1].fork_from, undefined);
    f.isolated();
  });

  test(`${kind} branch: unproven stops, live commands, approvals and disputed identities still block`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'lost');
    f.stopped.mock.mockImplementation(async () => ({ stopped: false, reason: 'RUNTIME_OWNER_UNVERIFIED' }));
    await assert.rejects(f.send(chat, 'unproven'), { code: 'SESSION_RECOVERY_PENDING' });
    f.stopped.mock.mockImplementation(async () => ({ stopped: true, reason: 'OWNED_RUNTIME_STOPPED' }));
    const grant = String(f.backend.db.prepare("SELECT grant_id FROM agent_sessions WHERE id='first'").get()!.grant_id);
    const op = f.host.store.create(grant, 'commands_exec', 'command', {}).operation;
    for (const status of ['running', 'awaiting_approval'] as const) {
      f.host.store.finish(op.id, status as any, {});
      await assert.rejects(f.send(chat, 'blocked-' + status), { code: 'SESSION_RECOVERY_PENDING' });
    }
    assert.equal(f.session('first').status, 'unknown');
    assert.equal(f.launches.length, 1);
    f.host.store.finish(op.id, 'failed', {});
    await f.send(chat, 'disputed', 'mismatch');
    assert.deepEqual((await f.get(chat)).context_recovery, { available: false, reason: 'native_identity_conflict' });
    await assert.rejects(f.send(chat, 'after-dispute'), { code: 'SESSION_RECOVERY_REQUIRES_REVIEW' });
    assert.equal(f.launches.length, 2);
    f.isolated();
  });

  test(`${kind} branch: a missing source or an unusable anchor keeps its error and the new-context exit`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'lost');
    const eligibility = t.mock.method(f.backend.sessions, 'forkEligibility', () => ({
      allowed: false, reason: 'CONVERSATION_FORK_UNAVAILABLE', message: 'ANCHOR LOST' }));
    await assert.rejects(f.send(chat, 'no-anchor'), { code: 'SESSION_RECOVERY_REQUIRES_REVIEW', message: /ANCHOR LOST/ });
    assert.equal(f.session('first').status, 'unknown', 'a rejected fork leaves the evidence untouched');
    eligibility.mock.restore();
    f.backend.db.prepare("UPDATE agent_sessions SET native_session_id=NULL WHERE id='b'").run();
    assert.deepEqual((await f.get(chat)).context_recovery, { available: false, reason: 'native_context_unavailable' });
    await assert.rejects(f.send(chat, 'no-source'), { code: 'SESSION_RECOVERY_REQUIRES_REVIEW' });
    f.backend.db.prepare("UPDATE agent_sessions SET native_session_id='source-native' WHERE id='b'").run();
    await f.send(chat, 'refused', 'refused');
    await assert.rejects(f.send(chat, 'after-refusal'), { code: 'CONVERSATION_CONTEXT_UNAVAILABLE' });
    assert.equal(f.launches.length, 2, 'a cut the CLI refused is not submitted over and over');
    f.isolated();
  });

  test(`${kind} branch: a settled first message reports a lost anchor with the new-context code`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'cancelled');
    t.mock.method(f.backend.sessions, 'forkEligibility', () => ({
      allowed: false, reason: 'CONVERSATION_FORK_UNAVAILABLE', message: 'ANCHOR LOST' }));
    await assert.rejects(f.send(chat, 'no-anchor'), { code: 'CONVERSATION_CONTEXT_UNAVAILABLE', message: /ANCHOR LOST/ });
    assert.equal(f.launches.length, 1);
  });

  test(`${kind} branch: editing the interrupted first message uses the same cut`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'cancelled');
    await f.resend(chat, 'first', 'edited-first');
    assert.deepEqual(f.launches[1].fork_from, cut);
    f.isolated();
  });

  test(`${kind} branch: foreign sources, resets and other nodes never supply the cut`, async (t) => {
    const f = await setup(t);
    const chat = await start(f, 'first', 'lost');
    const available = async () => (await f.get(chat)).context_recovery.available;
    assert.equal(await available(), true);
    const swap = async (table: string, column: string, id: string, value: string | number) => {
      const old = f.backend.db.prepare(`SELECT ${column} v FROM ${table} WHERE id=?`).get(id)!.v!;
      f.backend.db.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`).run(value, id);
      assert.equal(await available(), false, table + '.' + column);
      f.backend.db.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`).run(old, id);
    };
    await swap('agent_sessions', 'node_id', 'b', 'other-node');
    await swap('conversation_turns', 'conversation_id', 'b', 'foreign');
    await swap('conversation_turns', 'context_json', 'first', JSON.stringify({ fork_from: { session_id: 'a' } }));
    await swap('conversation_turns', 'context_reset', 'first', 1);
    assert.equal(await available(), true);
    assert.equal(f.launches.length, 1);
  });
}

test('a source that moved on keeps the original branch point', async (t) => {
  const f = await setup(t);
  const chat = await f.fork();
  await f.send(chat, 'first', 'lost');
  f.history('source', 'c');
  await f.send('source', 'source-next');
  assert.equal(f.session('source-next').native_session_id, 'source-native');
  await f.send(chat, 'second');
  assert.deepEqual(f.launches.at(-1).fork_from, { session_id: 'b', boundary: 'after' });
  assert.deepEqual(f.launches.at(-1).native_fork, f.launches[0].native_fork);
  assert.equal(f.session('second').native_session_id, 'native-second');
  assert.deepEqual((await f.get('source')).last_session_id, 'source-next');
});

for (const outcome of ['lost', 'cancelled'] as const)
  test(`a materialized child is reconnected after its first message is ${outcome}`, async (t) => {
    const f = await setup(t);
    const child = { source_session_id: 'b', native_session_id: 'child-native', runtime_directory: path.join(os.tmpdir(), 'child-runtime') };
    const chat = f.backend.conversations.fork({ conversation_id: 'source', turn_id: 'b',
      expected_revision: (await f.get('source')).revision }, child).id;
    await f.send(chat, 'first', outcome);
    if (outcome === 'lost') assert.equal((await f.get(chat)).context_recovery.available, true);
    await f.send(chat, 'second');
    assert.deepEqual(f.launches.map((launch) => launch.materialized_fork), [child, child]);
    assert.equal(f.launches[1].fork_from, undefined);
    await f.send(chat, 'third');
    assert.equal(f.launches[2].resume_from, 'second');
    f.isolated();
  });
