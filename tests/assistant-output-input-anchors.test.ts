import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { normalizeDshEvent } from '../packages/agent-host/src/dsh.ts';
import { projectAssistantOutput, assistantOutputView, type AssistantOutputProjection } from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

const claude = (native: Record<string, unknown>) => ({ ...normalizeClaudeEvent(native), native });
const start = (message = 'reply') => claude({ type: 'stream_event', event: {
  type: 'message_start', message: { id: message, role: 'assistant' },
} });
const delta = (text: string) => claude({ type: 'stream_event', event: {
  type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text },
} });
const input = (id: string, state = 'started') => claude({
  method: 'crossnode/interjectionProgress', params: { native_message_id: id, state },
});
const result = (text: string) => claude({ type: 'result', subtype: 'success', is_error: false, result: text });
const codex = (method: string, params: Record<string, unknown>) => {
  const native = { method, params: { threadId: 'thread', turnId: 'turn', ...params } };
  return { ...normalizeCodexEvent(native), native };
};
const user = (id: string) => codex('item/completed', { item: { id, type: 'userMessage' } });
const body = (text: string) => codex('item/agentMessage/delta', { itemId: 'answer', delta: text });

test('Claude read boundaries retain structured message IDs and exact UTF-16 offsets while streaming', () => {
  let state = projectAssistantOutput('claude', undefined, start());
  state = projectAssistantOutput('claude', state, delta('First 🐉'));
  state = projectAssistantOutput('claude', state, input('native-input', 'queued'));
  assert.equal(assistantOutputView(state).input_anchors, undefined, 'admission alone is not consumption');
  state = projectAssistantOutput('claude', state, input('native-input'));
  assert.deepEqual(assistantOutputView(state).input_anchors,
    [{ id: 'native-input', message_id: 'claude:reply', offset: 'First 🐉'.length }]);
  state = projectAssistantOutput('claude', state, delta(' after input'));
  state = projectAssistantOutput('claude', state, result('First 🐉 after input'));
  const output = assistantOutputView(state);
  assert.equal(output.status, 'completed');
  assert.equal(output.messages[0].text, 'First 🐉 after input');
  assert.deepEqual(output.input_anchors, [{ id: 'native-input', message_id: 'claude:reply', offset: 8 }]);
});

test('several inputs at one read point all survive; repeated native receipt keeps its original point', () => {
  let state = projectAssistantOutput('claude', undefined, start());
  state = projectAssistantOutput('claude', state, delta('Before'));
  state = projectAssistantOutput('claude', state, input('one'));
  state = projectAssistantOutput('claude', state, input('two'));
  state = projectAssistantOutput('claude', state, delta('After'));
  const beforeRepeat = JSON.stringify(state);
  const replayed = projectAssistantOutput('claude', state, input('one'));
  assert.equal(JSON.stringify(state), beforeRepeat, 'the reducer does not mutate its input');
  assert.deepEqual(assistantOutputView(replayed).input_anchors, [
    { id: 'one', message_id: 'claude:reply', offset: 6 },
    { id: 'two', message_id: 'claude:reply', offset: 6 },
  ]);
  assert.deepEqual(assistantOutputView(projectAssistantOutput('claude', JSON.parse(JSON.stringify(replayed)), {})).input_anchors,
    assistantOutputView(replayed).input_anchors);
});

test('a read before any visible output is anchored before the first response, including empty tool messages', () => {
  let state = projectAssistantOutput('claude', undefined, start('empty'));
  state = projectAssistantOutput('claude', state, input('first-input'));
  assert.deepEqual(assistantOutputView(state).input_anchors, [{ id: 'first-input', message_id: null, offset: 0 }]);
  state = projectAssistantOutput('claude', state, start('visible'));
  state = projectAssistantOutput('claude', state, delta('Visible'));
  state = projectAssistantOutput('claude', state, start('tool-only'));
  state = projectAssistantOutput('claude', state, input('second-input'));
  assert.deepEqual(assistantOutputView(state).input_anchors?.at(-1),
    { id: 'second-input', message_id: 'claude:visible', offset: 7 });
  assert.ok(assistantOutputView(state).messages.some(message => message.id === 'claude:visible'));
});

test('Codex read points use unique userMessage item IDs and never overwrite inputs sharing one native turn', () => {
  let state = projectAssistantOutput('codex', undefined, user('original'));
  state = projectAssistantOutput('codex', state, user('original'));
  assert.equal(assistantOutputView(state).input_anchors, undefined, 'original prompt and its replay are not interjections');
  state = projectAssistantOutput('codex', state, body('Before'));
  state = projectAssistantOutput('codex', state, user('input-a'));
  state = projectAssistantOutput('codex', state, user('input-b'));
  state = projectAssistantOutput('codex', state, body('After'));
  state = projectAssistantOutput('codex', state, user('input-a'));
  state = projectAssistantOutput('codex', state, codex('item/completed', {
    threadId: 'unrelated-thread', item: { id: 'foreign', type: 'userMessage' },
  }));
  assert.deepEqual(assistantOutputView(state).input_anchors, [
    { id: 'input-a', message_id: 'codex:answer', offset: 6 },
    { id: 'input-b', message_id: 'codex:answer', offset: 6 },
  ]);
});

test('upgrading an older output cache replays persisted read points and keeps source events unchanged', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session', 'claude');
  const store = new AssistantOutputStore(db);
  const events = [start(), delta('Before'), input('one'), input('two'), delta('After'), result('BeforeAfter')];
  for (const event of events) db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
    .run('session', event.kind, JSON.stringify(event));
  const old = events.reduce<AssistantOutputProjection | undefined>(
    (current, event) => projectAssistantOutput('claude', current, event), undefined,
  )!;
  delete old.input_anchors;
  db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run('session', 'claude', 2, 999, JSON.stringify(old), 0);
  const output = store.read('session', 'succeeded', 'BeforeAfter');
  assert.deepEqual(output.input_anchors, [
    { id: 'one', message_id: 'claude:reply', offset: 6, event_sequence: 3 },
    { id: 'two', message_id: 'claude:reply', offset: 6, event_sequence: 4 },
  ]);
  assert.equal(output.messages[0].text, 'BeforeAfter');
  assert.equal(output.final_message_id, 'claude:reply');
  assert.deepEqual(new AssistantOutputStore(db).read('session', 'succeeded', 'BeforeAfter'), output);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM session_events').get()!.n, events.length);
  assert.equal(db.prepare('SELECT cache_version FROM assistant_output_views').get()!.cache_version, 13);
});

test('ordinary DSH assistant output does not claim an input read without an in-band native point', () => {
  let state = projectAssistantOutput('dsh', undefined, { kind: 'message.delta', text: 'Body' });
  state = projectAssistantOutput('dsh', state, { kind: 'native.event', native: {
    method: 'crossnode/interjectionProgress', params: { id: 'admitted', state: 'queued' },
  } });
  assert.equal(assistantOutputView(state).input_anchors, undefined);
  assert.equal(assistantOutputView(state).messages[0].text, 'Body');
});

const dsh = (native: Record<string, unknown>) => ({ ...normalizeDshEvent(native), native });
const dshEvent = (type: string, data: Record<string, unknown>, sessionId = 'session') => dsh({
  method: 'session.event', params: { sessionId, event: { type, data } },
});
const dshStream = (frame: Record<string, unknown>) => dsh({
  method: 'crossnode/assistantStream', params: { sessionId: 'session', frame },
});
const dshStart = (step: number, revision: number) => dshStream({
  type: 'start', turn: 8, step, attemptId: 'session:' + step, revision,
});
const dshChunk = (step: number, text: string, revision: number) => dshStream({
  type: 'chunk', attemptId: 'session:' + step, revision, chunk: { type: 'text-delta', text },
});
const dshSnapshot = (step: number, text: string) => dshEvent('assistant/message', {
  turn: 8, step, message: { id: 'message-' + step, role: 'assistant', content: [{ type: 'text', text }] },
  stream: [{ chunk: { type: 'finish', reason: { kind: 'stop' } } }],
});
const dshInput = (id: string, source = 'user', sessionId = 'session') => dshEvent('user/message', {
  id, role: 'user', source: { kind: source }, content: [{ type: 'text', text: 'Use the light theme' }],
}, sessionId);
const dshPrompt = () => dsh({ method: 'crossnode/promptAnchor', params: {
  native_session_id: 'session', message_id: 'original',
} });
const dshFinished = () => dsh({ method: 'crossnode/turnFinished', params: {
  session_id: 'session', status: 'completed', reason: 'completed',
} });

test('DSH inbox admission waits for actual consumption and stays between the table and later answer', () => {
  const table = '| Timeline | Scene |\n|---|---|\n| 0:10 | 🐉 Full rendered stage |\n'.repeat(80);
  let state = projectAssistantOutput('dsh', undefined, dshPrompt());
  state = projectAssistantOutput('dsh', state, dshEvent('turn/start', { turn: 8 }));
  state = projectAssistantOutput('dsh', state, dshInput('original'));
  assert.equal(assistantOutputView(state).input_anchors, undefined);
  state = projectAssistantOutput('dsh', state, dshStart(3, 1));
  state = projectAssistantOutput('dsh', state, dshEvent('agent/inbox/spliced', {
    target: 'next-step', start: 0, inserted: [{ id: 'light-theme', role: 'user', source: { kind: 'user' } }],
  }));
  state = projectAssistantOutput('dsh', state, dshChunk(3, table.slice(0, 70), 2));
  assert.equal(assistantOutputView(state).input_anchors, undefined, 'queued is not consumed');
  state = projectAssistantOutput('dsh', state, dshChunk(3, table.slice(70), 3));
  state = projectAssistantOutput('dsh', state, dshSnapshot(3, table));
  state = projectAssistantOutput('dsh', state, dshEvent('step/start', { turn: 8, step: 4 }));
  state = projectAssistantOutput('dsh', state, { ...dshInput('light-theme'), event_seq: 20 });
  const expected = [{ id: 'light-theme', message_id: 'dsh:8:3', offset: table.length, event_sequence: 20 }];
  assert.deepEqual(assistantOutputView(state).input_anchors, expected);
  state = projectAssistantOutput('dsh', JSON.parse(JSON.stringify(state)), dshStart(4, 4));
  state = projectAssistantOutput('dsh', state, dshSnapshot(4, ''));
  state = projectAssistantOutput('dsh', state, dshEvent('step/start', { turn: 8, step: 5 }));
  state = projectAssistantOutput('dsh', state, dshStart(5, 5));
  state = projectAssistantOutput('dsh', state, dshChunk(5, 'Using the light theme.', 6));
  state = projectAssistantOutput('dsh', state, dshInput('light-theme'));
  state = projectAssistantOutput('dsh', state, dshInput('foreign', 'user', 'other-session'));
  state = projectAssistantOutput('dsh', state, dshInput('context-update', 'runtime-context'));
  state = projectAssistantOutput('dsh', state, dshSnapshot(3, table + ' late duplicate'));
  assert.deepEqual(assistantOutputView(state).input_anchors, expected, 'streaming and older snapshots never move the input');
  state = projectAssistantOutput('dsh', state, dshSnapshot(5, 'Using the light theme.'));
  state = projectAssistantOutput('dsh', state, dshEvent('turn/end', { turn: 8, reason: { kind: 'completed' } }));
  state = projectAssistantOutput('dsh', state, dshFinished());
  const output = assistantOutputView(state);
  assert.deepEqual(output.input_anchors, expected);
  assert.deepEqual(output.messages.map(message => [message.id, message.text]), [['dsh:8:3', table], ['dsh:8:5', 'Using the light theme.']]);
  assert.equal(output.final_message_id, 'dsh:8:5');
});

test('DSH history cached before consumption support rebuilds exact anchors on refresh', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('session', 'dsh');
  const store = new AssistantOutputStore(db);
  const events = [dshPrompt(), dshEvent('turn/start', { turn: 8 }), dshInput('original'),
    dshStart(3, 1), dshChunk(3, 'Table 🐉', 2), dshSnapshot(3, 'Table 🐉'),
    dshEvent('step/start', { turn: 8, step: 4 }), dshInput('one'), dshInput('two'),
    dshStart(4, 3), dshChunk(4, 'Next answer', 4), dshSnapshot(4, 'Next answer'),
    dshEvent('turn/end', { turn: 8, reason: { kind: 'completed' } }), dshFinished()];
  for (const event of events) db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
    .run('session', event.kind, JSON.stringify(event));
  const old = events.reduce<AssistantOutputProjection | undefined>((current, event) => projectAssistantOutput('dsh', current, event), undefined)!;
  delete old.input_anchors;
  db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run('session', 'dsh', 4, 999, JSON.stringify(old), 0);
  const output = store.read('session', 'succeeded', '');
  assert.deepEqual(output.input_anchors, [
    { id: 'one', message_id: 'dsh:8:3', offset: 'Table 🐉'.length, event_sequence: 8 },
    { id: 'two', message_id: 'dsh:8:3', offset: 'Table 🐉'.length, event_sequence: 9 },
  ]);
  assert.deepEqual(new AssistantOutputStore(db).read('session', 'succeeded', ''), output);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM session_events').get()!.n, events.length);
  assert.equal(db.prepare('SELECT cache_version FROM assistant_output_views').get()!.cache_version, 10);
});
