import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { assistantOutputView, projectAssistantOutput, type AssistantOutputProjection } from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

const question = (id: string, status = 'running') => ({
  kind: 'host.tool_result', tool: 'agent_user_input',
  result: { data: { id, status } },
});

for (const provider of ['claude', 'codex', 'dsh'] as const)
  test(`${provider} questions retain their original UTF-16 position across answer text and receipt replay`, () => {
    let state = projectAssistantOutput(provider, undefined, question('question-before-text'));
    state = projectAssistantOutput(provider, state, {kind: 'message.delta', text: 'Before 🐉'});
    const messageId = assistantOutputView(state).messages[0].id;
    state = projectAssistantOutput(provider, state, question('question-one'));
    state = projectAssistantOutput(provider, state, question('question-two'));
    state = projectAssistantOutput(provider, state, {kind: 'message.delta', text: 'After answering'});
    const original = JSON.stringify(state);
    state = projectAssistantOutput(provider, state, question('question-one'));
    state = projectAssistantOutput(provider, state, question('answered-without-request', 'succeeded'));
    state = projectAssistantOutput(provider, state, {kind: 'session.succeeded'});
    const output = assistantOutputView(state);
    assert.deepEqual(output.question_anchors, [
      {id: 'question-before-text', message_id: null, offset: 0},
      {id: 'question-one', message_id: messageId, offset: 'Before 🐉'.length},
      {id: 'question-two', message_id: messageId, offset: 'Before 🐉'.length},
    ]);
    assert.equal(JSON.parse(original).question_anchors.length, 3);
    assert.equal(output.messages.map(message => message.text).join(''), 'Before 🐉After answering');
    assert.equal(output.input_anchors, undefined, 'asking a question is not reading an inserted message');
    assert.deepEqual(assistantOutputView(projectAssistantOutput(provider, JSON.parse(JSON.stringify(state)), {})).question_anchors,
      output.question_anchors);
  });

test('failed and unrelated tool receipts do not create question markers', () => {
  let state = projectAssistantOutput('dsh', undefined, {kind: 'message.delta', text: 'Before'});
  for (const receipt of [
    {...question('failed'), result: {data: {id: 'failed', status: 'running'}, error: {code: 'FAILED'}}},
    {...question('other'), tool: 'agent_native_approval'},
    {...question('missing'), result: {data: {status: 'running'}}},
    {kind: 'host.tool_result', tool: 'agent_user_input', result: null},
  ]) state = projectAssistantOutput('dsh', state, receipt);
  assert.equal(assistantOutputView(state).question_anchors, undefined);
});

test('old output caches rebuild question request positions from source receipts without rewriting events', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session', 'dsh');
  const store = new AssistantOutputStore(db);
  const events = [
    {kind: 'message.delta', text: 'Before'}, question('old-question'),
    {kind: 'message.delta', text: 'After'}, {kind: 'session.succeeded'},
  ];
  for (const event of events) db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
    .run('session', event.kind, JSON.stringify(event));
  const previous = events.reduce<AssistantOutputProjection | undefined>((current, event) =>
    projectAssistantOutput('dsh', current, event), undefined)!;
  delete previous.question_anchors;
  db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run('session', 'dsh', 3, 999, JSON.stringify(previous), 0);
  const eventsBefore = db.prepare('SELECT * FROM session_events').all();
  const output = store.read('session', 'succeeded', 'BeforeAfter');
  assert.deepEqual(output.question_anchors, [{id: 'old-question', message_id: output.messages[0].id, offset: 6, event_sequence: 2}]);
  assert.deepEqual(new AssistantOutputStore(db).read('session', 'succeeded', 'BeforeAfter'), output);
  assert.deepEqual(db.prepare('SELECT * FROM session_events').all(), eventsBefore);
});

test('question and inserted-message anchors preserve event order at the same text offset', () => {
  let state = projectAssistantOutput('claude', undefined, {kind: 'message.delta', text: 'Before', event_seq: 10});
  state = projectAssistantOutput('claude', state, {...question('question-first'), event_seq: 11});
  state = projectAssistantOutput('claude', state, {kind: 'native.event', event_seq: 12, native: {
    method: 'crossnode/interjectionProgress', params: {id: 'input-second', state: 'started'},
  }});
  state = projectAssistantOutput('claude', JSON.parse(JSON.stringify(state)), {});
  const output = assistantOutputView(state);
  assert.equal(output.question_anchors![0].offset, output.input_anchors![0].offset);
  assert.equal(output.question_anchors![0].event_sequence, 11);
  assert.equal(output.input_anchors![0].event_sequence, 12);
});
