import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';
import { normalizeAntigravityEvent } from '../packages/agent-host/src/antigravity-events.ts';
import { projectAssistantOutput, assistantOutputView } from '../packages/coordinator/src/assistant-output.ts';
import { projectConversationOutput } from '../packages/coordinator/src/conversation-output.ts';
import { deriveNativeRecoveryEffects, evaluateSessionRecovery } from '../packages/coordinator/src/session-recovery.ts';

const update = (data: Record<string, unknown>, sid = 's', replay = false) => ({
  method: 'session/update', params: { sessionId: sid, update: data }, crossnode: { replay },
});
const life = (event: string, extra = {}) => ({
  method: 'crossnode/antigravity', params: { sessionId: 's', event, ...extra },
});
const text = (value: string, sid = 's', replay = false) => update({
  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value },
}, sid, replay);
const payload = (native: Record<string, any>, seq?: number) => ({
  ...normalizeAntigravityEvent(native), native, ...(seq ? { event_seq: seq } : {}),
});

test('ACP body projection excludes thoughts/replay/other sessions and certifies only actual end_turn', () => {
  let state;
  let body;
  const frames = [life('session_started'), text('history', 's', true), text('wrong', 'other'),
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private' } }),
    text('Before'), update({ sessionUpdate: 'tool_call', toolCallId: 't', status: 'in_progress' }),
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }),
    text('Answer'), update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }),
    life('turn_finished', { status: 'completed', stopReason: 'end_turn' })];
  for (const [i, frame] of frames.entries()) {
    state = projectAssistantOutput('antigravity', state, payload(frame, i + 1));
    body = projectConversationOutput('antigravity', body, payload(frame, i + 1));
  }
  const view = assistantOutputView(state!);
  assert.equal(body!.text, 'BeforeAnswer');
  assert.equal(view.messages.length, 2);
  assert.equal(view.messages[0].channel, 'progress');
  assert.equal(view.messages[1].channel, 'answer');
  assert.equal(view.status, 'completed');
  assert.equal(view.final_message_id, view.messages[1].id);
  const replay = projectAssistantOutput('antigravity', state, payload(text('duplicate'), 8));
  assert.deepEqual(assistantOutputView(replay), view);
});

test('ACP cancelled/unknown stop or Host-only success never certifies a final answer', () => {
  for (const ending of [life('turn_finished', { status: 'cancelled', stopReason: 'cancelled' }),
    life('turn_finished', { status: 'completed', stopReason: 'max_tokens' }), null]) {
    let state = projectAssistantOutput('antigravity', null, payload(life('session_started')));
    state = projectAssistantOutput('antigravity', state, payload(text('partial')));
    state = projectAssistantOutput('antigravity', state, ending ? payload(ending) : { kind: 'session.succeeded' });
    assert.equal(state.final_message_id, null);
    assert.equal(state.messages[0].status, 'partial');
  }
});

test('ACP recovery pairs partial tool updates by exact session and ID without guessing safety from names', () => {
  const tool = update({ sessionUpdate: 'tool_call', toolCallId: 't', name: 'read', status: 'in_progress' });
  const done = update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' });
  assert.equal(deriveNativeRecoveryEffects('antigravity', [tool]), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('antigravity', [tool, done]), 'settled');
  assert.equal(deriveNativeRecoveryEffects('antigravity', [tool, done, tool]), 'settled');
  assert.equal(deriveNativeRecoveryEffects('antigravity', [tool,
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }, 'other')]), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('antigravity', [tool,
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'failed' })]), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('antigravity', [tool, done], { truncated: true }), 'unconfirmed');
  assert.equal(deriveNativeRecoveryEffects('antigravity', [
    update({ sessionUpdate: 'tool_call', toolCallId: 'history', status: 'in_progress' }, 's', true)]), 'settled');
  const decision = evaluateSessionRecovery({ provider: 'antigravity', status: 'unknown',
    native_session_id: 's', runtime_directory: 'D:/isolated', interruption: 'host_restart', worker: 'stopped',
    native_effects: 'settled', host_operations: [], pending_approval: false, uncertain_input: false });
  assert.equal(decision.state, 'resumable_interrupted');
});

test('ACP output survives cache reopen and rebuild without exposing replay or private thoughts', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY, provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s', 'antigravity');
  const frames = [life('session_started'), text('old private context', 's', true), text('Actual answer'),
    life('turn_finished', { status: 'completed', stopReason: 'end_turn' })];
  for (const [i, frame] of frames.entries()) {
    const event = payload(frame);
    db.prepare('INSERT INTO session_events VALUES(?,?,?,?)').run(i + 1, 's', event.kind, JSON.stringify(event));
  }
  const result = new AssistantOutputStore(db).read('s', 'succeeded', 'retained legacy transcript');
  assert.equal(result.messages[0].text, 'Actual answer');
  assert.equal(result.status, 'completed');
  assert.deepEqual(new AssistantOutputStore(db).read('s', 'succeeded', ''), result);
  db.exec('DELETE FROM assistant_output_views');
  assert.deepEqual(new AssistantOutputStore(db).read('s', 'succeeded', ''), result);
  assert.equal(db.prepare('SELECT count(*) n FROM session_events').get()?.n, 4);
});
