import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,provider TEXT,
    updated_at TEXT,native_session_id TEXT,runtime_directory TEXT,request_json TEXT,result_json TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);`);
  const launches: any[] = [], eligibility: any[] = [], grants: any[] = [];
  let launchSucceeds = true;
  const profile = { id: 'profile', name: 'Fixture', revision: 1, provider: 'claude', archived_at: null };
  const sessions = {
    live: new Map(),
    get(id: string): any {
      const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id);
      assert.ok(row, 'fixture session exists: ' + id);
      return { ...row, result: JSON.parse(String(row.result_json ?? '{}')) };
    },
    conversationRuntimes: { closeConversation: async (_id: string) => {} },
    forkEligibility(id: string, boundary?: string): any {
      eligibility.push({ id, boundary });
      return { allowed: true, reason: null, message: null };
    },
  };
  const host = { closed: false, maintenance: false, config: { grants, command_profiles: [] }, store: { db } };
  const ports = {
    assertProject: () => {}, host: () => host, validate: async () => {},
    issueGrant: async (input: any) => {
      grants.push({ ...input, id: 'grant-' + input.session_id });
      return { id: 'grant-' + input.session_id };
    },
    abandonGrant: async () => {},
    launch(input: any) {
      launches.push(input);
      const nativeId = !launchSucceeds ? null : input.resume_from
        ? sessions.get(input.resume_from).native_session_id : 'native-' + input.id;
      db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?)').run(
        input.id, input.idempotency_key, launchSucceeds ? 'succeeded' : 'failed', input.grant_id,
        'claude', new Date().toISOString(), nativeId, '/runtime/' + (nativeId ?? input.id),
        JSON.stringify(input), JSON.stringify({ model_started: launchSucceeds }),
      );
      return sessions.get(input.id);
    },
  };
  let chat = new Conversations(db, sessions as any, { get: () => profile } as any, ports as any);
  chat.create({ id: 'source', project_id: 'project', agent_profile_id: 'profile', expected_profile_revision: 1 });
  function history(id: string, chatId = 'source', nativeId = 'native-source') {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id, chatId, id, 'fixture', id, 'reply-' + id, 'succeeded', now, now);
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      id, id, 'succeeded', null, 'claude', now, nativeId, '/runtime/' + nativeId,
      JSON.stringify({}), JSON.stringify({ model_started: true }),
    );
    chat.branchStore.append(chatId, id);
  }
  const fork = (turnId = 'b', source = 'source') => chat.fork({
    conversation_id: source, turn_id: turnId, expected_revision: chat.get(source).revision,
  });
  const send = (id: string, conversationId: string, newContext = false) => chat.send({
    id, conversation_id: conversationId, text: id, idempotency_key: id,
    expected_revision: chat.get(conversationId).revision, ...(newContext ? { new_context: true } : {}),
  });
  const resend = (id: string, turnId: string, conversationId: string) => chat.resend({
    id, turn_id: turnId, conversation_id: conversationId, text: id, idempotency_key: id,
    expected_revision: chat.get(conversationId).revision,
  });
  return { db, sessions, ports, history, fork, send, resend, launches, eligibility,
    get chat() { return chat; },
    failLaunch(value: boolean) { launchSucceeds = !value; },
    reopen() { chat = new Conversations(db, sessions as any, { get: () => profile } as any, ports as any); },
  };
}

test('independent chat fork includes the selected reply, creates a native child once and resumes that child', async t => {
  const f = fixture(t); f.history('a'); f.history('b'); f.history('c');
  const branch = f.fork();
  assert.equal(branch.native_fork_pending, true);
  assert.deepEqual(f.eligibility, [{ id: 'b', boundary: 'after' }]);
  assert.equal(f.launches.length, 0);
  assert.deepEqual(f.chat.messages({ conversation_id: branch.id }).map(x => [x.id, x.assistant_text]),
    [['a', 'reply-a'], ['b', 'reply-b']]);
  f.history('later-source');
  f.reopen();
  const first = await f.send('branch-first', branch.id);
  assert.deepEqual(f.launches[0].fork_from, { session_id: 'b', boundary: 'after' });
  assert.equal(f.launches[0].resume_from, undefined);
  assert.equal(first.turn.context_reset, false);
  assert.equal(first.conversation.native_fork_pending, false);
  assert.notEqual(f.sessions.get('branch-first').native_session_id, f.sessions.get('b').native_session_id);
  await f.send('branch-second', branch.id);
  assert.equal(f.launches[1].resume_from, 'branch-first');
  assert.equal(f.launches[1].fork_from, undefined);
  assert.equal(f.sessions.get('branch-second').native_session_id, f.sessions.get('branch-first').native_session_id);
  assert.deepEqual(f.chat.messages({ conversation_id: 'source' }).map(x => x.id), ['a', 'b', 'c', 'later-source']);
});

test('forking the latest source turn and a nested inherited turn still forks instead of resuming the source', async t => {
  const f = fixture(t); f.history('a'); f.history('b');
  const first = f.fork(), nested = f.fork('b', first.id);
  await f.send('first-message', first.id);
  await f.send('nested-message', nested.id);
  for (const launch of f.launches) {
    assert.deepEqual(launch.fork_from, { session_id: 'b', boundary: 'after' });
    assert.equal(launch.resume_from, undefined);
  }
  assert.notEqual(f.sessions.get('first-message').native_session_id, f.sessions.get('nested-message').native_session_id);
});

test('a native fork survives known pre-launch failure and process reopening', async t => {
  const f = fixture(t); f.history('a'); f.history('b');
  const branch = f.fork();
  f.failLaunch(true);
  await f.send('failed-first', branch.id);
  assert.equal(f.chat.get(branch.id).native_fork_pending, true);
  f.reopen(); f.failLaunch(false);
  await f.send('retry-first', branch.id);
  assert.deepEqual(f.launches[1].fork_from, { session_id: 'b', boundary: 'after' });
  assert.equal(f.launches[1].resume_from, undefined);
});

test('failed validation before a session exists retains the full-turn fork on retry and reedit', async t => {
  const f = fixture(t); f.history('a'); f.history('b');
  const branch = f.fork();
  f.ports.validate = async () => { throw new Error('Fixture unavailable'); };
  await f.send('no-session', branch.id);
  assert.equal(f.db.prepare("SELECT 1 FROM agent_sessions WHERE id='no-session'").get(), undefined);
  f.reopen(); f.ports.validate = async () => {};
  f.failLaunch(true);
  await f.resend('reedit-first', 'no-session', branch.id);
  assert.deepEqual(f.launches[0].fork_from, { session_id: 'b', boundary: 'after' });
  f.failLaunch(false);
  await f.send('next-attempt', branch.id);
  assert.deepEqual(f.launches[1].fork_from, { session_id: 'b', boundary: 'after' });
});

test('native fork rejection never launches an empty context and remains retryable', async t => {
  const f = fixture(t); f.history('a'); f.history('b');
  const branch = f.fork();
  f.sessions.forkEligibility = () => ({ allowed: false, reason: 'NATIVE_FORK_UNAVAILABLE', message: 'Unavailable' });
  await assert.rejects(f.send('blocked', branch.id), { code: 'NATIVE_FORK_UNAVAILABLE' });
  assert.equal(f.launches.length, 0);
  assert.equal(f.chat.get(branch.id).native_fork_pending, true);
  assert.throws(() => f.fork(), { code: 'NATIVE_FORK_UNAVAILABLE' });
  const fresh = await f.send('explicit-reset', branch.id, true);
  assert.equal(f.launches[0].fork_from, undefined);
  assert.equal(f.launches[0].resume_from, undefined);
  assert.equal(fresh.turn.context_reset, true);
  await f.send('continue-reset', branch.id);
  assert.equal(f.launches[1].resume_from, 'explicit-reset');
});

test('existing fork chats with their own native context continue it without another reset', async t => {
  const f = fixture(t); f.history('a'); f.history('b');
  const branch = f.fork();
  f.history('old-fresh-turn', branch.id, 'native-legacy-child');
  f.db.prepare("UPDATE conversation_turns SET context_reset=1 WHERE id='old-fresh-turn'").run();
  f.reopen();
  assert.equal(f.chat.get(branch.id).native_fork_pending, false);
  await f.send('legacy-next', branch.id);
  assert.equal(f.launches[0].resume_from, 'old-fresh-turn');
  assert.equal(f.launches[0].fork_from, undefined);
  assert.equal(f.chat.getTurn('legacy-next').context_reset, false);
});

test('editing inherited history uses the before-input cut and preserves source history', async t => {
  const f = fixture(t); f.history('a'); f.history('b'); f.history('c');
  const branch = f.fork();
  assert.equal(f.chat.editPreview({ conversation_id: branch.id, turn_id: 'b' }).strategy, 'fork');
  await f.resend('edited-inherited', 'b', branch.id);
  assert.deepEqual(f.launches[0].fork_from, { session_id: 'b' });
  assert.deepEqual(f.chat.messages({ conversation_id: branch.id }).map(x => x.id), ['a', 'edited-inherited']);
  assert.deepEqual(f.chat.messages({ conversation_id: 'source' }).map(x => [x.id, x.assistant_text]),
    [['a', 'reply-a'], ['b', 'reply-b'], ['c', 'reply-c']]);
});

test('retrying a failed edit of inherited history keeps its recorded before-input boundary', async t => {
  const f = fixture(t); f.history('a'); f.history('b'); f.history('c');
  const branch = f.fork();
  f.failLaunch(true);
  await f.resend('failed-inherited-edit', 'b', branch.id);
  f.reopen(); f.failLaunch(false);
  await f.send('retry-inherited-edit', branch.id);
  assert.deepEqual(f.launches[1].fork_from, { session_id: 'b' });
  assert.equal(f.launches[1].resume_from, undefined);
});

test('fork names follow the current source title while nested branches preserve their parent and root', t => {
  const f = fixture(t); f.history('a'); f.history('b');
  f.db.prepare("UPDATE conversations SET title='布局讨论' WHERE id='source'").run();
  const first = f.fork(), second = f.fork(), nested = f.fork('b', first.id);
  assert.deepEqual([first, second, nested].map(c => c.title), ['布局讨论 (fork)', '布局讨论 (fork)', '布局讨论 (fork 2)']);
  assert.deepEqual([first, second, nested].map(c => c.fork_root_id), ['source', 'source', 'source']);
  assert.equal(nested.fork_parent_id, first.id);
  assert.equal(f.chat.get('source').fork_parent_id, null);
  const custom = f.chat.fork({ conversation_id: first.id, turn_id: 'b', expected_revision: first.revision, title: '我的另一方案' });
  assert.equal(custom.title, '我的另一方案');
  f.reopen();
  assert.equal(f.chat.get(nested.id).title, '布局讨论 (fork 2)');
  assert.equal(f.chat.get(custom.id).title, '我的另一方案');
  const next = f.fork('b', custom.id);
  assert.equal(next.title, '我的另一方案 (fork)');
  assert.equal(next.fork_parent_id, custom.id);
  assert.equal(next.fork_root_id, 'source');
});

test('archive and purge do not change source-derived names or list paging', t => {
  const f = fixture(t); f.history('a'); f.history('b');
  const first = f.fork(), second = f.fork();
  const archived = f.chat.archive({ conversation_id: first.id, expected_revision: first.revision, archived: true });
  const deleted = f.chat.delete({ conversation_id: second.id, expected_revision: second.revision });
  f.chat.purge({ conversation_id: second.id, expected_revision: deleted.revision });
  f.reopen();
  assert.equal(f.chat.get(archived.id).fork_root_id, 'source');
  const next = f.fork();
  assert.equal(next.title, first.title);
  assert.equal(f.chat.list({ project_id: 'project', limit: 1 }).length, 1);
  assert.ok(!f.chat.list({ project_id: 'project' }).some(c => c.id === first.id || c.id === second.id));
});
