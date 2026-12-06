import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeDshEvent } from '../packages/agent-host/src/dsh.ts';
import { assistantOutputView, projectAssistantOutput, type AssistantOutputProjection } from '../packages/coordinator/src/assistant-output.ts';
import { interjectedReplyParts, renderedInterjectionIds, type Interjection } from '../packages/workbench/src/lib-interjection-transcript.ts';

const nativeSession = 'native-dsh';
const table = '| Shot | Description |\n| --- | --- |\n' +
  Array.from({ length: 60 }, (_, index) => `| ${index + 1} | Frame ${index + 1} |`).join('\n');
const input: Interjection = {
  id: 'theme-input', conversation_id: 'chat', branch_id: 'branch',
  target_session_id: 'turn', delivered_session_id: 'turn',
  native_message_id: 'native-theme-input', status: 'accepted', delivery: 'current_turn',
  text: 'Use a light interface.', attachments: [], error: null,
  created_at: '2026-11-02T01:00:00Z', updated_at: '2026-11-02T01:00:01Z',
};
const event = (native: Record<string, any>, event_seq: number) => ({
  ...normalizeDshEvent(native), native, event_seq,
});
const native = (type: string, data: Record<string, any>, sequence: number) => event({
  method: 'session.event', params: { sessionId: nativeSession, event: { type, data, seq: sequence } },
}, sequence);
const stream = (frame: Record<string, any>, sequence: number) => event({
  method: 'crossnode/assistantStream', params: { sessionId: nativeSession, frame },
}, sequence);
const message = (step: number, text: string, sequence: number) => native('assistant/message', {
  turn: 8, step, message: { id: 'message-' + step, role: 'assistant', content: [{ type: 'text', text }] },
  stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } }],
}, sequence);
const readInput = native('user/message', { id: input.native_message_id, role: 'user',
  source: { kind: 'user' }, content: [{ type: 'text', text: input.text }] }, 8);
const events = [
  native('turn/start', { turn: 8 }, 1),
  native('user/message', { id: 'initial-prompt', role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: 'Write a storyboard.' }] }, 2),
  stream({ type: 'start', turn: 8, step: 3, attemptId: nativeSession + ':table', revision: 1 }, 3),
  native('agent/inbox/spliced', { inserted: [{ id: input.native_message_id, role: 'user', source: { kind: 'user' } }] }, 4),
  stream({ type: 'chunk', attemptId: nativeSession + ':table', revision: 2,
    chunk: { type: 'text-delta', text: table } }, 5),
  message(3, table, 6),
  native('step/start', { turn: 8, step: 4 }, 7),
  readInput,
  native('step/start', { turn: 8, step: 5 }, 9),
  stream({ type: 'start', turn: 8, step: 5, attemptId: nativeSession + ':answer', revision: 3 }, 10),
  stream({ type: 'chunk', attemptId: nativeSession + ':answer', revision: 4,
    chunk: { type: 'text-delta', text: 'Light interface' } }, 11),
  stream({ type: 'chunk', attemptId: nativeSession + ':answer', revision: 5,
    chunk: { type: 'text-delta', text: ' confirmed.' } }, 12),
  message(5, 'Light interface confirmed.', 13),
  native('turn/end', { turn: 8, reason: { kind: 'completed' } }, 14),
  event({ method: 'crossnode/turnFinished', params: { session_id: nativeSession, status: 'completed' } }, 15),
];
const timeline = (state: AssistantOutputProjection, item = input) => interjectedReplyParts({
  text: table + 'Light interface confirmed.', output: assistantOutputView(state),
  // The old receipt was stored before the long table. It must never override a native read point.
  anchors: [{ id: item.native_message_id!, offset: 0 }], items: [item], sessionId: 'turn',
});
const contents = (parts: ReturnType<typeof timeline>) => parts.map(part => part.kind === 'input' ? part.item.id : part.text);

test('DSH native read points keep the accepted message between the long table and later answer through streaming and completion', () => {
  let state = projectAssistantOutput('dsh', undefined, {});
  for (const frame of events) {
    state = projectAssistantOutput('dsh', state, frame);
    const parts = timeline(state);
    if (frame.event_seq < 8) {
      assert.equal(renderedInterjectionIds([parts]).size, 0, 'accepted/spliced input cannot move the current table after itself');
      continue;
    }
    assert.equal(parts[0].kind, 'reply');
    assert.equal(parts[0].text, table, 'the complete table stays before the user message');
    assert.equal(parts[1].kind, 'input');
    assert.deepEqual([...renderedInterjectionIds([parts])], [input.id]);
    assert.equal(parts.at(-1)!.kind, 'reply');
    assert.deepEqual(contents(timeline(JSON.parse(JSON.stringify(state)))), contents(parts), 'refresh does not change the insertion point');
  }
  assert.deepEqual(contents(timeline(state)), [table, input.id, 'Light interface confirmed.']);
  const end = timeline(state).at(-1)!;
  assert.equal(end.kind, 'reply');
  if (end.kind === 'reply') {
    assert.equal(end.output?.status, 'completed');
    assert.equal(end.output?.final_message_id, 'dsh:8:5');
  }
});

test('DSH historical event replay and stale repeated reads produce one stable bubble without timestamp guesses', () => {
  const replay = () => events.reduce((state, frame) => projectAssistantOutput('dsh', state, frame),
    projectAssistantOutput('dsh', undefined, {}));
  const state = replay();
  const repeated = projectAssistantOutput('dsh', state, readInput);
  const expected = [table, input.id, 'Light interface confirmed.'];
  assert.deepEqual(contents(timeline(repeated)), expected);
  assert.deepEqual(contents(timeline(replay())), expected);
  assert.deepEqual(contents(timeline(state, { ...input, created_at: '2099-01-01T00:00:00Z' })), expected,
    'native read position, not message creation time, determines ordering');
  assert.deepEqual(contents(timeline(state, { ...input, created_at: '2000-01-01T00:00:00Z' })), expected);
});
