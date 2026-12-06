import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ConversationInterjections } from '../packages/coordinator/src/conversation-interjections.ts';
import { ConversationGoals } from '../packages/coordinator/src/conversation-goals.ts';
import { ConversationBackground } from '../packages/coordinator/src/conversation-background.ts';
import { conversationSettingsSchema } from '../packages/coordinator/src/conversation-contracts.ts';
import type { Conversation, Conversations, ConversationTurn } from '../packages/coordinator/src/conversations.ts';
import type { Host } from '../packages/p0-host/src/host.ts';
import type { NativeInterjectionResult } from '../packages/agent-host/src/native-interjection.ts';

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function chat() {
  return { id: 'chat', project_id: 'project', branch_id: 'branch', deleted: false, archived: false, archived_at: null,
    revision: 1, agent_profile_id: 'profile', expected_profile_revision: 1,
    agent_profile: { id: 'profile', provider: 'codex', revision: 1, archived_at: null },
    status: 'idle', active_session_id: null, last_session_id: null, cleanup_pending: false,
    settings: conversationSettingsSchema.parse({}), runtime_options: {} } as unknown as Conversation;
}
function interjections(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation_turns(id TEXT,status TEXT,settings_json TEXT);
    CREATE TABLE agent_sessions(id TEXT,request_json TEXT,status TEXT,agent_profile_json TEXT,inference_options_json TEXT);`);
  const c = chat(); c.active_session_id = 'turn'; c.last_session_id = 'turn'; c.status = 'running';
  db.prepare('INSERT INTO conversation_turns VALUES(?,?,?)').run('turn', 'running', JSON.stringify(c.settings));
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?)').run('turn', '{}', 'running',
    JSON.stringify({ profile_id: c.agent_profile_id, profile_revision: 1 }), '{}');
  const sends: unknown[] = [];
  let native = false, calls = 0;
  let deliver: () => Promise<NativeInterjectionResult> = async () => ({ status: 'accepted', delivery: 'current_turn' });
  const input = new ConversationInterjections(db, {
    get: () => c,
    host: () => ({ closed: false, maintenance: false, store: { hasUnresolvedMutations: () => false } }) as unknown as Host,
    capability: () => ({ supported: native }), allowed: () => true, ensureBranch: () => 'branch', pathIds: () => ['turn'],
    profileRevisionCompatible: (_id, revision) => revision === 1,
    deliver: async () => { calls++; return deliver(); },
    send: async args => { sends.push(args); return { turn: { id: 'delivered' } as ConversationTurn }; },
  });
  t.after(async () => { await input.close(); db.close(); });
  const args = (id: string) => ({ id, conversation_id: 'chat', idempotency_key: id, expected_revision: 1, text: 'Synthetic input' });
  return { c, input, args, sends, calls: () => calls, delivery: (fn: typeof deliver) => { native = true; deliver = fn; } };
}

test('archived inputs reject new native sends and explicit queue resume, while read and cancel remain available', async t => {
  const f = interjections(t);
  f.input.submit(f.args('pending')); await settle();
  f.input.pause('chat');
  f.c.archived = true;
  f.delivery(async () => ({ status: 'accepted', delivery: 'current_turn' }));
  assert.throws(() => f.input.submit(f.args('new')), { code: 'CONVERSATION_ARCHIVED' });
  assert.throws(() => f.input.resume({ conversation_id: 'chat', id: 'pending' }), { code: 'CONVERSATION_ARCHIVED' });
  assert.equal(f.input.list({ conversation_id: 'chat' }).length, 1);
  assert.equal(f.input.cancel({ conversation_id: 'chat', id: 'pending' }).status, 'cancelled');
  assert.equal(f.calls(), 0);
  assert.equal(f.sends.length, 0);
  f.c.deleted = true;
  assert.throws(() => f.input.submit(f.args('deleted')), { code: 'CONVERSATION_DELETED' });
});

test('queued input is paused with the archive reason and unarchiving alone never drains it', async t => {
  const f = interjections(t);
  f.input.submit(f.args('pending')); await settle();
  f.c.archived = true; f.c.active_session_id = null; f.c.status = 'idle';
  await f.input.reconcile();
  const paused = f.input.get({ conversation_id: 'chat', id: 'pending' });
  assert.equal(paused.status, 'paused'); assert.equal(paused.error?.code, 'CONVERSATION_ARCHIVED');
  f.c.archived = false;
  await f.input.reconcile(); assert.equal(f.sends.length, 0);
  f.input.resume({ conversation_id: 'chat', id: 'pending' }); await settle();
  assert.equal(f.sends.length, 1, 'the owner can resume explicitly after unarchiving');
});

test('late unsupported native delivery cannot turn an archived input into an automatic next turn', async t => {
  const f = interjections(t);
  let finish!: (value: NativeInterjectionResult) => void;
  f.delivery(() => new Promise(resolve => { finish = resolve; }));
  f.input.submit(f.args('native'));
  f.c.archived = true; f.c.active_session_id = null; f.c.status = 'idle';
  finish({ status: 'rejected', delivery: 'current_turn', reason: 'NO_ACTIVE_TURN' });
  await settle(); await f.input.reconcile();
  const paused = f.input.get({ conversation_id: 'chat', id: 'native' });
  assert.equal(paused.status, 'paused'); assert.equal(paused.error?.code, 'CONVERSATION_ARCHIVED');
  f.c.archived = false;
  await f.input.reconcile(); assert.equal(f.sends.length, 0); assert.equal(f.calls(), 1);
});

function goals(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation_approval_continuations(source_session_id TEXT PRIMARY KEY,
    conversation_id TEXT,target_turn_id TEXT UNIQUE,state TEXT);`);
  const c = chat(), sends: unknown[] = [];
  const port = {
    get: () => ({ ...c }), messages: () => [], getTurn: () => { throw new Error('No turn expected'); },
    cancel: () => ({ ...c }),
    matchesContinuationBinding: (current: Conversation, saved: string, binding: (chat: Conversation) => string) => binding(current) === saved,
    send: async (args: unknown) => { sends.push(args); return { conversation: { ...c }, turn: { id: 'turn' } as ConversationTurn }; },
  } as unknown as Pick<Conversations, 'get' | 'getTurn' | 'messages' | 'send' | 'cancel' | 'matchesContinuationBinding'>;
  const host = { closed: false, maintenance: false, store: {
    hasUnresolvedMutations: () => false, pendingApprovals: () => [], approvalOutcomes: () => [],
  } } as unknown as Host;
  const controller = new ConversationGoals(db, port, { host: () => host, canRun: () => true });
  t.after(async () => { await controller.close(); db.close(); });
  const create = (id = 'goal') => controller.set({ conversation_id: c.id, id, expected_revision: 1, objective: 'Synthetic objective' });
  const update = (action: 'resume' | 'pause' | 'stop') => controller.update({ conversation_id: c.id, goal_id: 'goal',
    expected_revision: controller.get(c.id)!.revision, action, interrupt: true });
  return { c, controller, sends, create, update };
}

test('archived conversations reject goal creation/resume and never authorize approval auto-resume', async t => {
  const f = goals(t);
  f.c.archived = true;
  assert.equal(f.controller.canAutoResume(f.c.id), false, 'a conversation without any goal is also fenced');
  assert.throws(() => f.create(), { code: 'CONVERSATION_ARCHIVED' });
  f.c.archived = false; f.create(); f.update('pause'); f.c.archived = true;
  assert.throws(() => f.update('resume'), { code: 'CONVERSATION_ARCHIVED' });
  assert.equal(f.controller.get(f.c.id)?.status, 'paused');
  assert.equal(f.update('stop').status, 'stopped', 'stop remains usable on archived goals');
  assert.equal(f.sends.length, 0);
});

test('goal ticking pauses an archived objective and restoring visibility cannot restart it', async t => {
  const f = goals(t);
  f.create(); f.c.archived = true;
  await f.controller.tick();
  assert.equal(f.controller.get(f.c.id)?.status, 'paused');
  assert.equal(f.controller.get(f.c.id)?.reason, 'conversation_archived');
  f.c.archived = false;
  await f.controller.tick(); assert.equal(f.sends.length, 0);
  f.update('resume'); await f.controller.tick();
  assert.equal(f.sends.length, 1);
});

test('synchronous archive goal pause survives an immediate unarchive before the next timer tick', async t => {
  const f = goals(t);
  f.create(); f.c.archived = true;
  f.controller.pauseForUser(f.c.id, 'conversation_archived');
  f.c.archived = false;
  await f.controller.tick();
  assert.equal(f.controller.get(f.c.id)?.reason, 'conversation_archived');
  assert.equal(f.sends.length, 0);
});

function background(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversations(id TEXT,deleted_at TEXT);
    CREATE TABLE conversation_turns(id TEXT,conversation_id TEXT,sequence INTEGER,kind TEXT,settings_json TEXT,text TEXT,grant_id TEXT);
    CREATE TABLE agent_sessions(id TEXT,status TEXT,request_json TEXT,result_json TEXT,runtime_directory TEXT);
    CREATE TABLE conversation_auto_resume_boundaries(conversation_id TEXT,through_sequence INTEGER);
    CREATE TABLE conversation_approval_continuations(source_session_id TEXT,target_turn_id TEXT);`);
  const c = chat(), sent: unknown[] = [];
  const turn = { id: 'original', conversation_id: 'chat', sequence: 1, kind: 'message', settings_json: JSON.stringify(c.settings), text: 'Original task', grant_id: 'grant' };
  const session = { id: turn.id, status: 'succeeded', result: { project_operations: [{ id: 'command', tool: 'commands_start', status: 'running' }] },
    native_session_id: 'native', grant_id: 'grant' };
  const controller = new ConversationBackground(db, {
    get: () => c, session: () => session as any, path: () => [turn],
    host: () => { throw new Error('Archived continuations must stop before touching runtime operations'); },
    send: async args => { sent.push(args); return { conversation: c, turn: { id: 'new' } as ConversationTurn }; },
    allowed: () => true, live: () => false, emit: () => {}, profileRevisionCompatible: () => true,
    bindingCompatible: (current, saved, binding) => binding(current) === saved,
  });
  db.prepare('INSERT INTO conversations VALUES(?,NULL)').run(c.id);
  db.prepare('INSERT INTO conversation_turns VALUES(?,?,?,?,?,?,?)').run(turn.id, c.id, 1, turn.kind, turn.settings_json, turn.text, turn.grant_id);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?)').run(turn.id, session.status, '{}', JSON.stringify(session.result), 'runtime');
  t.after(() => { controller.stop(); db.close(); });
  return { c, controller, sent };
}

test('background command completion cancels a pending archived continuation and never revives it after unarchive', async t => {
  const f = background(t);
  f.controller.capture('original'); assert.equal(f.controller.state('chat')?.state, 'waiting');
  f.c.archived = true;
  await f.controller.reconcile();
  assert.equal(f.controller.state('chat')?.state, 'cancelled');
  assert.equal(f.controller.state('chat')?.reason, 'conversation_archived');
  f.c.archived = false;
  await f.controller.reconcile(); assert.equal(f.sent.length, 0);
});

test('late terminal capture while archived records no continuation intent to wake after unarchive', async t => {
  const f = background(t);
  f.c.archived = true;
  f.controller.capture('original'); assert.equal(f.controller.state('chat'), null);
  f.c.archived = false;
  await f.controller.reconcile();
  assert.equal(f.controller.state('chat'), null); assert.equal(f.sent.length, 0);
});
