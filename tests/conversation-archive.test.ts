import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Conversations } from '../packages/coordinator/src/conversations.ts';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { conversationProcedures, conversationSettingsSchema } from '../packages/coordinator/src/conversation-contracts.ts';
import { fail } from '../packages/contracts/src/index.ts';

const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
const ids = (rows: { id: string }[]) => rows.map(row => row.id);
function fixture(t: TestContext, legacy = false) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,key TEXT,status TEXT,grant_id TEXT,
    provider TEXT,native_session_id TEXT,runtime_directory TEXT,request_json TEXT,result_json TEXT,updated_at TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE operations(id TEXT PRIMARY KEY,grant_id TEXT,status TEXT);
    CREATE TABLE approvals(operation_id TEXT PRIMARY KEY,state TEXT);
    CREATE TABLE approval_intents(operation_id TEXT PRIMARY KEY,execution_state TEXT);
    CREATE TABLE reconciliations(operation_id TEXT PRIMARY KEY);
    CREATE TABLE management_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,payload_json TEXT,created_at TEXT);`);
  if (legacy) {
    db.exec(`CREATE TABLE conversations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,agent_profile_id TEXT NOT NULL,
      expected_profile_revision INTEGER NOT NULL,title TEXT NOT NULL,title_source TEXT NOT NULL,revision INTEGER NOT NULL,
      runtime_options_json TEXT NOT NULL,settings_json TEXT NOT NULL,create_hash TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);`);
    db.prepare('INSERT INTO conversations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('legacy', 'project', 'agent', 1,
      'Kept title', 'manual', 4, '{}', JSON.stringify(conversationSettingsSchema.parse({})), 'legacy', at(1), at(2));
  }
  const calls = { launch: 0, grant: 0, approvalRead: 0 };
  const events: { kind: string; payload: { project_id: string; conversation_id: string; revision: number } }[] = [];
  const profile = { id: 'agent', revision: 1, archived_at: null, provider: 'claude', name: 'Fixture Agent' };
  const sessions = {
    live: new Map(),
    recoveryEligibility: (id: string) => Sessions.prototype.recoveryEligibility.call({ db } as Sessions, id),
    get: (id: string) => ({ ...db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(id)!, project_id: 'project' }),
  };
  const host = {
    closed: false, maintenance: false, config: { grants: [], command_profiles: [] },
    store: { db, revoke: () => {}, hasUnresolvedMutations: () => false,
      approvalOutcomes: () => { calls.approvalRead++; throw new Error('Fenced history must not reach approval IO'); } },
  };
  const ports = {
    assertProject: (id: string) => { if (!['project', 'elsewhere'].includes(id)) fail('NOT_FOUND', 'Unknown fixture project'); },
    host: () => host,
    validate: async () => {},
    issueGrant: async (): Promise<{ id: string }> => { calls.grant++; throw new Error('Unexpected grant'); },
    abandonGrant: async () => { throw new Error('Unexpected grant abandonment'); },
    launch: (): any => { calls.launch++; throw new Error('Unexpected launch'); },
    event: (kind: string, payload: { project_id: string; conversation_id: string; revision: number }) => { events.push({ kind, payload }); },
  };
  const construct = () => new Conversations(db, sessions as any, { get: () => profile } as any, ports as any);
  let chat = construct();
  t.after(async () => { await chat.interjections.close(); db.close(); });
  const create = (id: string, project = 'project') => chat.create({ id, project_id: project, agent_profile_id: 'agent', expected_profile_revision: 1 });
  const history = (conversation: string, id = 'turn', status = 'succeeded') => {
    db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, id, status, 'grant-' + id,
      'claude', 'native-' + id, 'fixture-runtime', '{}', '{}', at(2));
    db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,assistant_text,status,grant_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, conversation, id, 'history', 'Question', 'Preserved answer', status, 'grant-' + id, at(1), at(2));
    db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
      .run(id, 'turn.finished', JSON.stringify({ status: 'completed' }), at(2));
    db.prepare('INSERT INTO operations VALUES(?,?,?)').run('operation-' + id, 'grant-' + id, 'succeeded');
  };
  const archive = (id: string, archived = true) => chat.archive({ conversation_id: id, expected_revision: chat.get(id).revision, archived });
  return { db, calls, events, ports, host, sessions, create, history, archive,
    get chat() { return chat; }, reopen() { chat = construct(); } };
}

test('ordinary archive migrates legacy rows additively and persists visibility across reconstruction', t => {
  const f = fixture(t, true);
  const before = f.chat.get('legacy');
  assert.equal(before.archived, false); assert.equal(before.archived_at, null); assert.equal(before.revision, 4);
  const columns = f.db.prepare('PRAGMA table_info(conversations)').all();
  assert.equal(columns.filter(column => column.name === 'archived_at').length, 1);
  const index = f.db.prepare("SELECT sql FROM sqlite_master WHERE name='conversations_project_archived'").get()!;
  assert.match(String(index.sql), /ON conversations\(project_id,archived_at DESC,id DESC\) WHERE archived_at IS NOT NULL/);
  f.archive('legacy'); f.reopen();
  assert.equal(f.chat.get('legacy').archived, true); assert.equal(f.chat.get('legacy').title, 'Kept title');
  assert.deepEqual(f.chat.list({}), []); assert.deepEqual(ids(f.chat.listArchived({})), ['legacy']);
});

test('archive revision, idempotence, project event and deleted precedence have no execution side effects', t => {
  const f = fixture(t); const original = f.create('chat'); f.history(original.id);
  const messages = f.chat.messages({ conversation_id: original.id });
  f.ports.host = () => fail('PROJECT_CLOSED', 'Closed project');
  const archived = f.archive(original.id);
  assert.equal(archived.revision, original.revision + 1); assert.equal(archived.archived, true);
  assert.ok(archived.archived_at); assert.equal(archived.deleted, false);
  assert.deepEqual(f.chat.messages({ conversation_id: original.id }), messages);
  assert.deepEqual(f.archive(original.id), archived); assert.equal(f.events.length, 1);
  assert.deepEqual(f.events[0], { kind: 'conversation.archived', payload: { project_id: 'project', conversation_id: original.id, revision: archived.revision } });
  assert.throws(() => f.chat.archive({ conversation_id: original.id, expected_revision: original.revision, archived: true }), { code: 'VERSION_CONFLICT' });
  const unarchived = f.archive(original.id, false);
  assert.equal(unarchived.archived_at, null); assert.equal(unarchived.revision, archived.revision + 1);
  assert.equal(f.events[1].kind, 'conversation.unarchived');
  const archivedAgain = f.archive(original.id);
  const deleted = f.chat.delete({ conversation_id: original.id, expected_revision: archivedAgain.revision });
  assert.equal(deleted.archived_at, archivedAgain.archived_at);
  assert.throws(() => f.chat.archive({ conversation_id: original.id, expected_revision: 1, archived: false }), { code: 'CONVERSATION_DELETED' });
  const restored = f.chat.restore({ conversation_id: original.id, expected_revision: deleted.revision });
  assert.equal(restored.archived, true); assert.equal(restored.archived_at, archivedAgain.archived_at);
  assert.deepEqual(f.chat.list({}), []); assert.deepEqual(ids(f.chat.listArchived({})), [original.id]);
  assert.deepEqual(f.calls, { grant: 0, launch: 0, approvalRead: 0 });
});

test('ordinary and archive lists retain their separate descending cursors and project scopes', t => {
  const f = fixture(t);
  for (const id of ['old', 'middle', 'new', 'z', 'a', 'deleted']) f.create(id);
  f.create('other', 'elsewhere');
  for (const [id, created] of [['old', 1], ['middle', 2], ['new', 3], ['z', 4], ['a', 5], ['deleted', 6], ['other', 7]] as const)
    f.db.prepare('UPDATE conversations SET created_at=? WHERE id=?').run(at(created), id);
  for (const id of ['middle', 'z', 'a', 'deleted', 'other']) f.archive(id);
  for (const [id, stamp] of [['middle', 5], ['z', 4], ['a', 4], ['deleted', 6], ['other', 3]] as const)
    f.db.prepare('UPDATE conversations SET archived_at=? WHERE id=?').run(at(stamp), id);
  f.chat.delete({ conversation_id: 'deleted', expected_revision: f.chat.get('deleted').revision });
  assert.deepEqual(ids(f.chat.list({ project_id: 'project' })), ['new', 'old']);
  assert.deepEqual(ids(f.chat.list({ project_id: 'project', include_archived: true })), ['a', 'z', 'new', 'middle', 'old']);
  assert.deepEqual(ids(f.chat.list({ project_id: 'project', before: 'middle' })), ['old']);
  assert.deepEqual(ids(f.chat.list({ project_id: 'project', before: 'new', include_archived: true })), ['middle', 'old']);
  assert.deepEqual(ids(f.chat.listArchived({ project_id: 'project', limit: 2 })), ['middle', 'z']);
  assert.deepEqual(ids(f.chat.listArchived({ project_id: 'project', before: 'z' })), ['a']);
  assert.deepEqual(ids(f.chat.listArchived({})), ['middle', 'z', 'a', 'other']);
  assert.throws(() => f.chat.listArchived({ project_id: 'project', before: 'other' }), { code: 'SCOPE_DENIED' });
  for (const before of ['old', 'deleted', 'missing'])
    assert.throws(() => f.chat.listArchived({ before }), { code: 'INVALID_CURSOR' });
  f.archive('middle', false);
  assert.throws(() => f.chat.listArchived({ before: 'middle' }), { code: 'INVALID_CURSOR' });
});

test('archive rejects real preparation, response, cleanup and branch work but permits historical unresolved evidence', t => {
  const f = fixture(t); f.create('chat'); f.history('chat');
  const busy = () => assert.throws(() => f.archive('chat'), { code: 'CONVERSATION_BUSY' });
  f.chat.pending.set('chat', { cancelled: false, project_id: 'project' }); busy(); f.chat.pending.clear();
  (f.chat as any).branchMutations.add('chat'); busy(); (f.chat as any).branchMutations.clear();
  for (const status of ['preparing', 'accepted', 'running', 'cancelling']) {
    f.db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run(status, 'turn'); busy();
  }
  f.db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run('succeeded', 'turn');
  f.sessions.live.set('turn', {}); assert.equal(f.chat.get('chat').cleanup_pending, true); busy(); f.sessions.live.clear();
  f.db.prepare('UPDATE agent_sessions SET status=? WHERE id=?').run('unknown', 'turn');
  f.db.prepare('UPDATE operations SET status=?').run('awaiting_approval');
  f.db.prepare('INSERT INTO operations VALUES(?,?,?)').run('unknown-operation', 'grant-turn', 'unknown');
  f.db.prepare('INSERT INTO operations VALUES(?,?,?)').run('partial-operation', 'grant-turn', 'partial');
  // A durable preparing row can be an old BUSY retry, not a live continuation.
  f.db.prepare('INSERT INTO conversation_approval_continuations VALUES(?,?,?,?,?,?,?,?)')
    .run('turn', 'chat', 'continuation', '{}', 'preparing', '[]', JSON.stringify({ code: 'BUSY' }), at(2));
  const unresolved = f.db.prepare('SELECT * FROM operations ORDER BY id').all();
  const originalSession = f.db.prepare('SELECT * FROM agent_sessions WHERE id=?').get('turn');
  assert.deepEqual(f.chat.get('chat').context_recovery, { available: false, reason: 'interruption_unclassified' });
  assert.equal(f.archive('chat').archived, true);
  assert.deepEqual(f.db.prepare('SELECT * FROM agent_sessions WHERE id=?').get('turn'), originalSession);
  assert.deepEqual(f.db.prepare('SELECT * FROM operations ORDER BY id').all(), unresolved,
    'archive changes visibility without settling unresolved operations');
  assert.deepEqual(f.calls, { grant: 0, launch: 0, approvalRead: 0 });
});

test('archiving fences old approvals and pauses queued or background work without reviving it on unarchive', async t => {
  const f = fixture(t); f.create('chat'); f.history('chat', 'turn', 'failed');
  f.db.prepare(`INSERT INTO conversation_interjections(id,conversation_id,key,request_hash,text,attachments_json,snapshot_json,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run('queued', 'chat', 'queued', 'fixture', 'Queued input', '[]', '{}', 'queued', at(1), at(2));
  f.db.prepare(`INSERT INTO conversation_background_continuations(source_session_id,conversation_id,task_turn_id,target_turn_id,
    operation_ids_json,binding_hash,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run('turn', 'chat', 'turn', 'background-turn', '[]', 'fixture', 'waiting', at(1), at(2));
  f.archive('chat');
  const queued = f.chat.interjections.get({ conversation_id: 'chat', id: 'queued' });
  assert.equal(queued.status, 'paused'); assert.equal(queued.error?.code, 'CONVERSATION_ARCHIVED');
  const background = f.db.prepare('SELECT state,reason FROM conversation_background_continuations').get()!;
  assert.equal(background.state, 'cancelled'); assert.equal(background.reason, 'conversation_archived');
  const boundary = f.db.prepare('SELECT through_sequence FROM conversation_auto_resume_boundaries WHERE conversation_id=?').get('chat')!;
  assert.equal(boundary.through_sequence, f.db.prepare('SELECT MAX(sequence) n FROM conversation_turns').get()!.n);
  await f.chat.reconcileApprovals(); f.archive('chat', false);
  await f.chat.reconcileApprovals(); await f.chat.interjections.reconcile(); await f.chat.reconcileBackgroundCommands();
  assert.equal(f.chat.interjections.get({ conversation_id: 'chat', id: 'queued' }).status, 'paused');
  assert.deepEqual(f.calls, { grant: 0, launch: 0, approvalRead: 0 });
});

test('background operations block archive only while running or preparing execution, not awaiting an approved launch', t => {
  const f = fixture(t); f.create('chat'); f.history('chat');
  const busy = () => assert.throws(() => f.archive('chat'), { code: 'CONVERSATION_BUSY' });
  f.db.prepare("UPDATE operations SET status='running'").run(); busy();
  f.db.prepare("UPDATE operations SET status='accepted'").run(); busy();
  f.db.prepare('INSERT INTO approvals VALUES(?,?)').run('operation-turn', 'approved');
  f.db.prepare('INSERT INTO approval_intents VALUES(?,?)').run('operation-turn', 'not_started');
  assert.equal(f.archive('chat').archived, true);
  f.archive('chat', false);
  f.db.prepare("UPDATE approval_intents SET execution_state='claimed'").run();
  f.db.prepare("UPDATE operations SET status='running'").run(); busy();
  f.db.prepare("UPDATE operations SET status='succeeded'").run();
  f.db.prepare('INSERT INTO operations VALUES(?,?,?)').run('another-conversation', 'foreign-grant', 'running');
  assert.equal(f.archive('chat').archived, true, 'another conversation does not block metadata archive');
});

test('archived conversations reject new writes while get, messages, deletion and cancellation remain usable', async t => {
  const f = fixture(t); f.create('chat'); f.history('chat'); const archived = f.archive('chat');
  const base = { conversation_id: 'chat', expected_revision: archived.revision };
  assert.throws(() => f.chat.update({ ...base, title: 'New title' }), { code: 'CONVERSATION_ARCHIVED' });
  assert.throws(() => f.chat.fork(base), { code: 'CONVERSATION_ARCHIVED' });
  await assert.rejects(f.chat.send({ ...base, id: 'new', idempotency_key: 'new', text: 'New request' }), { code: 'CONVERSATION_ARCHIVED' });
  await assert.rejects(f.chat.resend({ ...base, id: 'resend', idempotency_key: 'resend', turn_id: 'turn', text: 'Edited request' }), { code: 'CONVERSATION_ARCHIVED' });
  await assert.rejects(f.chat.compact({ ...base, id: 'compact', idempotency_key: 'compact' }), { code: 'CONVERSATION_ARCHIVED' });
  await assert.rejects(f.chat.selectBranch({ ...base, branch_id: 'branch' }), { code: 'CONVERSATION_ARCHIVED' });
  assert.equal(f.chat.messages({ conversation_id: 'chat' })[0].assistant_text, 'Preserved answer');
  assert.equal(f.chat.cancel('chat').archived, true);
  assert.equal(f.chat.delete(base).deleted, true);
  assert.equal(f.chat.messages({ conversation_id: 'chat' })[0].assistant_text, 'Preserved answer');
  assert.deepEqual(f.calls, { grant: 0, launch: 0, approvalRead: 0 });
});

test('native title lookup is skipped for archived conversations and late reads cannot mutate them', async t => {
  const f = fixture(t); f.create('chat'); f.history('chat');
  let reads = 0;
  let release!: (value: any) => void;
  (f.ports as any).nativeMetadata = () => { reads++; return new Promise(resolve => { release = resolve; }); };
  const archived = f.archive('chat');
  f.chat.observe('turn', 'title', { title: 'Late native title', native_session_id: 'native-turn' });
  await (f.chat as any).syncNativeTitle('chat', 'turn');
  assert.equal(reads, 0);
  assert.equal(f.chat.get('chat').title, archived.title);
  f.archive('chat', false);
  f.db.prepare('UPDATE conversation_turns SET native_title=NULL WHERE id=?').run('turn');
  const reading = (f.chat as any).syncNativeTitle('chat', 'turn');
  const again = f.archive('chat');
  release({native_session_id:'native-turn',title:{value:'Delayed title',source:'provider'}});
  await reading;
  assert.equal(f.chat.get('chat').title, again.title);
  assert.equal(f.chat.get('chat').revision, again.revision);
  assert.deepEqual(f.calls, {grant:0,launch:0,approvalRead:0});
});

test('archive contracts keep bounded paging and require an explicit target state', () => {
  assert.deepEqual(conversationProcedures['conversations.list'].parse({}), { include_archived: false, limit: 100 });
  assert.deepEqual(conversationProcedures['conversations.list_archived'].parse({}), { limit: 100 });
  assert.throws(() => conversationProcedures['conversations.archive'].parse({ conversation_id: 'chat', expected_revision: 1 }));
  assert.throws(() => conversationProcedures['conversations.list_archived'].parse({ limit: 201 }));
});

test('native-only title lookup retries on a later completed turn without grants or model calls', async t => {
  const f = fixture(t); f.create('chat'); f.history('chat', 'first');
  let reads = 0;
  (f.ports as any).nativeMetadata = async (_conversation: string, session: string) => {
    reads++;
    return {native_session_id:'native-'+session, ...(session === 'second'
      ? {title:{value:'Native later title',source:'provider'}} : {})};
  };
  await (f.chat as any).syncNativeTitle('chat', 'first');
  assert.equal(f.chat.get('chat').title_source, 'default');
  f.history('chat', 'second');
  f.db.prepare('UPDATE conversation_turns SET parent_session_id=? WHERE id=?').run('first','second');
  await (f.chat as any).syncNativeTitle('chat', 'second');
  assert.equal(reads, 2);
  assert.equal(f.chat.get('chat').title, 'Native later title');
  assert.equal(f.chat.get('chat').title_source, 'native');
  await (f.chat as any).syncNativeTitle('chat', 'second');
  assert.equal(reads, 2, 'already-confirmed latest native title does not reread');
  assert.deepEqual(f.calls, {grant:0,launch:0,approvalRead:0});
});

test('concurrent native title reads are shared and a newer turn fences the old result', async t => {
  const f = fixture(t); f.create('chat'); f.history('chat', 'first');
  let reads = 0;
  let release!: (value: any) => void;
  (f.ports as any).nativeMetadata = () => { reads++; return new Promise(resolve => { release = resolve; }); };
  const first = (f.chat as any).syncNativeTitle('chat', 'first');
  await (f.chat as any).syncNativeTitle('chat', 'first');
  assert.equal(reads, 1);
  f.history('chat', 'second');
  f.db.prepare('UPDATE conversation_turns SET parent_session_id=? WHERE id=?').run('first','second');
  release({native_session_id:'native-first',title:{value:'Stale title',source:'provider'}});
  await first;
  assert.equal(f.chat.get('chat').title_source,'default');
  assert.deepEqual(f.calls, {grant:0,launch:0,approvalRead:0});
});
