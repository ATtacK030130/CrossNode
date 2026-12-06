import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ConversationFeedback } from '../packages/coordinator/src/conversation-feedback.ts';
import type { Conversations } from '../packages/coordinator/src/conversations.ts';

function setup(chat: { deleted?: boolean; archived?: boolean; sidecarOf?: string | null } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation_turns(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE conversation_call_runs(id TEXT PRIMARY KEY, host_conversation_id TEXT NOT NULL, sidecar_turn_id TEXT NOT NULL);`);
  const insertTurn = db.prepare('INSERT INTO conversation_turns VALUES(?,?,?)');
  insertTurn.run('turn-ok', 'chat-1', 'succeeded');
  insertTurn.run('turn-running', 'chat-1', 'running');
  insertTurn.run('turn-failed', 'chat-1', 'failed');
  insertTurn.run('turn-other', 'chat-2', 'succeeded');
  insertTurn.run('sidecar-ok', 'chat-call-a', 'succeeded');
  insertTurn.run('sidecar-running', 'chat-call-a', 'running');
  db.prepare('INSERT INTO conversation_call_runs VALUES(?,?,?)').run('call-ok', 'chat-1', 'sidecar-ok');
  db.prepare('INSERT INTO conversation_call_runs VALUES(?,?,?)').run('call-running', 'chat-1', 'sidecar-running');
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const conversations = {
    get: (id: string) => {
      if (!['chat-1', 'chat-2'].includes(id)) throw Object.assign(new Error('Conversation not found.'), { code: 'NOT_FOUND' });
      return { id, project_id: 'project-1', deleted: !!chat.deleted, archived: !!chat.archived };
    },
    sidecarOf: () => chat.sidecarOf ?? null,
    getTurn: (id: string) => {
      const row = db.prepare('SELECT * FROM conversation_turns WHERE id=?').get(id);
      if (!row) throw Object.assign(new Error('Conversation turn not found.'), { code: 'NOT_FOUND' });
      return { id, conversation_id: String(row.conversation_id), status: String(row.status) };
    },
  } as unknown as Conversations;
  const feedback = new ConversationFeedback(db, conversations, { event: (kind, payload) => events.push({ kind, payload }) });
  return { db, feedback, events };
}

const set = (rating: 'positive' | null, expected_revision: number, target: Partial<{ kind: 'turn' | 'call'; id: string }> = {}) => ({
  conversation_id: 'chat-1',
  target_kind: target.kind ?? 'turn',
  target_id: target.id ?? 'turn-ok',
  rating,
  expected_revision,
});

test('first positive rating celebrates once; later toggles never replay it', () => {
  const { feedback, events } = setup();
  const first = feedback.set(set('positive', 0));
  assert.equal(first.celebrate, true);
  assert.equal(first.feedback.rating, 'positive');
  assert.equal(first.feedback.revision, 1);
  assert.ok(first.feedback.first_positive_at);

  const cleared = feedback.set(set(null, 1));
  assert.equal(cleared.celebrate, false);
  assert.equal(cleared.feedback.rating, null);
  assert.equal(cleared.feedback.first_positive_at, first.feedback.first_positive_at);

  const again = feedback.set(set('positive', 2));
  assert.equal(again.celebrate, false);
  assert.equal(again.feedback.revision, 3);
  assert.deepEqual(events.map((event) => event.kind), Array(3).fill('conversation.feedback.updated'));
  assert.deepEqual(feedback.list({ conversation_id: 'chat-1' }).feedback.map((item) => [item.target_id, item.rating]), [['turn-ok', 'positive']]);
});

test('same rating at the current revision is a no-op; stale revisions are rejected', () => {
  const { feedback, events } = setup();
  feedback.set(set('positive', 0));
  const repeat = feedback.set(set('positive', 1));
  assert.equal(repeat.celebrate, false);
  assert.equal(repeat.feedback.revision, 1);
  assert.equal(events.length, 1);
  assert.throws(() => feedback.set(set('positive', 0)), { code: 'VERSION_CONFLICT' });
  assert.throws(() => feedback.set(set(null, 5)), { code: 'VERSION_CONFLICT' });
});

test('only finished replies in this conversation can be rated', () => {
  const { feedback } = setup();
  assert.throws(() => feedback.set(set('positive', 0, { id: 'turn-running' })), { code: 'INVALID_STATE' });
  assert.throws(() => feedback.set(set('positive', 0, { id: 'turn-failed' })), { code: 'INVALID_STATE' });
  assert.throws(() => feedback.set(set('positive', 0, { id: 'turn-other' })), { code: 'NOT_FOUND' });
  assert.throws(() => feedback.set(set('positive', 0, { id: 'missing' })), { code: 'NOT_FOUND' });
});

test('collaborator calls are rated by their own finished sidecar reply', () => {
  const { feedback } = setup();
  const rated = feedback.set(set('positive', 0, { kind: 'call', id: 'call-ok' }));
  assert.equal(rated.celebrate, true);
  assert.equal(rated.feedback.target_kind, 'call');
  assert.throws(() => feedback.set(set('positive', 0, { kind: 'call', id: 'call-running' })), { code: 'INVALID_STATE' });
  assert.throws(() => feedback.set(set('positive', 0, { kind: 'call', id: 'turn-ok' })), { code: 'NOT_FOUND' });
  // A turn and a call with distinct kinds never share one feedback record.
  assert.equal(feedback.set(set('positive', 0)).celebrate, true);
});

test('deleted, archived and sidecar conversations reject feedback', () => {
  assert.throws(() => setup({ deleted: true }).feedback.set(set('positive', 0)), { code: 'CONVERSATION_DELETED' });
  assert.throws(() => setup({ archived: true }).feedback.set(set('positive', 0)), { code: 'CONVERSATION_ARCHIVED' });
  assert.throws(() => setup({ sidecarOf: 'chat-0' }).feedback.set(set('positive', 0)), { code: 'INVALID_REQUEST' });
});

test('purging a conversation removes its feedback', () => {
  const { feedback } = setup();
  feedback.set(set('positive', 0));
  feedback.purgeConversation('chat-1');
  assert.deepEqual(feedback.list({ conversation_id: 'chat-1' }).feedback, []);
});
