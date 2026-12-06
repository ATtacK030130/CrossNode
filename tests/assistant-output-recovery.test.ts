import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { projectAssistantOutput, assistantOutputView } from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

const native = (messageId = 'recovered-answer', text = 'The cloud reply survived the disconnect.') => ({
  type: 'assistant', session_id: 'native-session', uuid: 'source-record-' + messageId,
  message: { id: messageId, role: 'assistant', stop_reason: 'end_turn', content: [
    { type: 'thinking', thinking: 'PRIVATE_THINKING' }, { type: 'text', text },
  ] },
});
const recovered = (messageId?: string, text?: string) => {
  const value = native(messageId, text);
  return { kind: 'session.output_recovered', provider: 'claude', native: value,
    recovered_from_native_history: { source: '/private/session.jsonl', native_record_uuid: value.uuid,
      original_timestamp: '2026-11-05T14:00:05.083Z', imported_at: '2026-11-05T14:30:00.000Z' } };
};
const unknown = () => {
  let state = projectAssistantOutput('claude', undefined, { kind: 'stream.event', native: {
    type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant' } },
  } });
  state = projectAssistantOutput('claude', state, { kind: 'stream.event', native: {
    type: 'stream_event', event: { type: 'content_block_delta', index: 0,
      delta: { type: 'text_delta', text: 'Earlier live progress.' } },
  } });
  return projectAssistantOutput('claude', state, { kind: 'session.unknown' });
};

test('explicit recovered history is visible after interruption without reviving late native frames or certifying success', () => {
  let state = unknown();
  const priorId = state.messages[0].id;
  state = projectAssistantOutput('claude', state, { kind: 'native.event', native: native() });
  assert.deepEqual(assistantOutputView(state).messages.map(message => message.text), ['Earlier live progress.']);
  state = projectAssistantOutput('claude', state, recovered());
  const output = assistantOutputView(state);
  assert.equal(output.messages[0].id, priorId);
  assert.equal(output.messages[0].text, 'Earlier live progress.');
  assert.equal(output.messages[1].text, 'The cloud reply survived the disconnect.');
  assert.equal(output.messages[1].status, 'partial');
  assert.equal(output.messages[1].channel, 'unclassified');
  assert.equal(output.final_message_id, null);
  assert.equal(output.status, 'unknown');
  assert.equal(state.terminated, true);
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_THINKING|private\/session/);
  state = projectAssistantOutput('claude', state, { kind: 'native.event', native: native('late-wire', 'Still ignored.') });
  assert.equal(assistantOutputView(state).messages.length, 2);
});

test('native message IDs make repeated history imports idempotent and keep recovered tool commentary separate', () => {
  let state = projectAssistantOutput('claude', unknown(), recovered('progress', 'The transport failed.'));
  const progress = recovered('progress', 'The transport failed.');
  progress.native.message.stop_reason = 'tool_use';
  state = projectAssistantOutput('claude', state, progress);
  state = projectAssistantOutput('claude', state, recovered());
  state = projectAssistantOutput('claude', state, recovered());
  const output = assistantOutputView(state);
  assert.equal(output.messages.length, 3);
  assert.equal(output.messages.find(message => message.id === 'claude:progress')?.channel, 'progress');
  assert.equal(output.messages.filter(message => message.id === 'claude:recovered-answer').length, 1);
  assert.equal(output.final_message_id, null);
  assert.equal(output.status, 'unknown');
});

test('recovery display requires explicit matching provenance and cannot alter active or already successful output', () => {
  const valid = recovered();
  for (const payload of [
    { ...valid, recovered_from_native_history: undefined },
    { ...valid, provider: 'codex' },
    { ...valid, recovered_from_native_history: { ...valid.recovered_from_native_history, native_record_uuid: 'other' } },
    { ...valid, recovered_from_native_history: { ...valid.recovered_from_native_history, original_timestamp: 'invalid' } },
    { ...valid, native: { ...valid.native, parent_tool_use_id: 'child-tool' } },
    { ...valid, native: { ...valid.native, type: 'result', subtype: 'success', result: 'Not a recovered snapshot.' } },
  ]) assert.deepEqual(projectAssistantOutput('claude', unknown(), payload).messages, unknown().messages);
  assert.equal(projectAssistantOutput('claude', undefined, valid).messages.length, 0);
  let complete = projectAssistantOutput('claude', undefined, { kind: 'turn.finished', status: 'completed',
    native: { type: 'result', subtype: 'success', result: 'Confirmed answer.' } });
  const original = assistantOutputView(complete);
  complete = projectAssistantOutput('claude', complete, valid);
  assert.deepEqual(assistantOutputView(complete), original);
});

test('the store rebuilds a version 5 cache that already advanced past an ignored recovered reply', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s', 'claude');
  const store = new AssistantOutputStore(db);
  const insert = db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)');
  insert.run('s', 'session.unknown', '{}');
  const recovery = recovered();
  insert.run('s', recovery.kind, JSON.stringify(recovery));
  const stale = projectAssistantOutput('claude', undefined, { kind: 'session.unknown', event_seq: 2 });
  db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run('s', 'claude', 5, 2, JSON.stringify(stale), 0);
  const originalEvents = db.prepare('SELECT * FROM session_events ORDER BY seq').all();
  const output = store.read('s', 'failed', 'Retained legacy text.');
  assert.equal(output.messages[0].text, 'The cloud reply survived the disconnect.');
  assert.equal(output.messages[0].status, 'partial');
  assert.equal(output.status, 'interrupted');
  assert.equal(output.final_message_id, null);
  assert.equal(db.prepare('SELECT cache_version FROM assistant_output_views').get()?.cache_version, 11);
  assert.deepEqual(new AssistantOutputStore(db).read('s', 'failed', 'Retained legacy text.'), output);
  assert.deepEqual(db.prepare('SELECT * FROM session_events ORDER BY seq').all(), originalEvents);
});
