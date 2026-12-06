import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Sessions } from '../packages/coordinator/src/sessions.ts';
import { Nodes } from '../packages/coordinator/src/nodes.ts';

test('compact maintenance cannot be mistaken for a replaceable native user prompt', async t => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db), sessions = new Sessions(db, nodes);
  t.after(async () => { await sessions.close(); await nodes.close(); db.close(); });
  const now = new Date().toISOString();
  for (const [id, request] of [
    ['message', { prompt: 'actual input' }],
    ['compact', { prompt: '/compact', control: 'compact', resume_from: 'message' }],
  ] as const) db.prepare(`INSERT INTO agent_sessions
    (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, 'project', 'node', 'grant-' + id, 'claude', id, 'request-hash',
      JSON.stringify(request), 'succeeded', 'shared-native', now, now);
  const original = db.prepare('SELECT id,request_json,native_session_id FROM agent_sessions ORDER BY id').all();
  const denied = sessions.forkEligibility('compact');
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'CONVERSATION_FORK_UNAVAILABLE');
  assert.match(denied.message!, /压缩不是用户消息/);
  assert.equal(sessions.forkEligibility('message').allowed, true, 'legacy ordinary prompt recovery remains available');
  // This check only fences before-input edits. A caller selecting a retained
  // after-context boundary must be resolved separately, not rejected here.
  assert.equal(sessions.forkEligibility('message', 'after').allowed, true);
  assert.deepEqual(db.prepare('SELECT id,request_json,native_session_id FROM agent_sessions ORDER BY id').all(), original);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session_events').get()!.n, 0);
});

test('Antigravity forkEligibility allows after-head fork and denies before-turn, mid-history, or busy fork', async t => {
  const db = new DatabaseSync(':memory:');
  const nodes = new Nodes(db), sessions = new Sessions(db, nodes);
  t.after(async () => { await sessions.close(); await nodes.close(); db.close(); });
  const now = new Date().toISOString();
  const insert = (
    id: string,
    status: string,
    nativeSessionId: string | null,
    request: Record<string, unknown>,
    result: Record<string, unknown> = { model_started: true },
  ) => {
    db.prepare(`INSERT INTO agent_sessions
      (id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, 'project', 'node', 'grant-' + id, 'antigravity', id, 'request-hash',
      JSON.stringify(request), status, nativeSessionId, JSON.stringify(result), now, now,
    );
  };
  insert('agy-msg-1', 'succeeded', 'agy-native', { prompt: 'turn 1' });
  // Before-turn cut (edit/rewind) remains unavailable.
  const deniedBefore = sessions.forkEligibility('agy-msg-1');
  assert.equal(deniedBefore.allowed, false);
  assert.equal(deniedBefore.reason, 'CONVERSATION_FORK_UNAVAILABLE');
  assert.match(deniedBefore.message!, /Antigravity 暂不支持回退或截断/);
  // Latest head after-turn fork is allowed.
  assert.equal(sessions.forkEligibility('agy-msg-1', 'after').allowed, true);
  // Forking into a distinct child native session does not advance the parent native session.
  insert('agy-child-1', 'succeeded', 'agy-native-child', {
    prompt: 'child 1',
    fork_from: { session_id: 'agy-msg-1', boundary: 'after' },
  });
  assert.equal(sessions.forkEligibility('agy-msg-1', 'after').allowed, true);
  // A subsequent turn on the same native session advances the head and blocks mid-history fork.
  insert('agy-msg-2', 'succeeded', 'agy-native', { prompt: 'turn 2', resume_from: 'agy-msg-1' });
  const deniedMid = sessions.forkEligibility('agy-msg-1', 'after');
  assert.equal(deniedMid.allowed, false);
  assert.equal(deniedMid.reason, 'CONVERSATION_FORK_UNAVAILABLE');
  assert.match(deniedMid.message!, /最新一轮之后分支/);
  assert.equal(sessions.forkEligibility('agy-msg-2', 'after').allowed, true);
  // A failed turn that never reached the model does not advance the native head.
  insert('agy-msg-3-unsubmitted', 'failed', 'agy-native', { prompt: 'turn 3', resume_from: 'agy-msg-2' }, { model_started: false });
  assert.equal(sessions.forkEligibility('agy-msg-2', 'after').allowed, true);
  // An active turn resuming the same native session blocks branching until settled.
  insert('agy-msg-4-running', 'running', null, { prompt: 'turn 4', resume_from: 'agy-msg-2' }, {});
  const deniedBusy = sessions.forkEligibility('agy-msg-2', 'after');
  assert.equal(deniedBusy.allowed, false);
  assert.equal(deniedBusy.reason, 'BUSY');
});
