import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import { projectAssistantOutput, assistantOutputView } from '../packages/coordinator/src/assistant-output.ts';
import { compactions } from '../packages/workbench/src/lib-compaction.ts';
import { buildSteps, stepSequence, type Step } from '../packages/workbench/src/lib-steps.ts';
import { timelineSegments, type TimelineSegment } from '../packages/workbench/src/lib-turn-timeline.ts';
import type { AssistantOutput, AssistantOutputMessage } from '../packages/contracts/src/assistant-output.ts';
import type { Interjection, ReplyTimelinePart } from '../packages/workbench/src/lib-interjection-transcript.ts';
import type { UserInputRecord } from '../packages/contracts/src/user-input.ts';

const claude = (event_seq: number, native: Record<string, unknown>) => ({ ...normalizeClaudeEvent(native), native, event_seq });
const stream = (event_seq: number, event: Record<string, unknown>) => claude(event_seq, { type: 'stream_event', event });

test('a reply text records the event where its visible text began, not where its envelope opened', () => {
  let state = projectAssistantOutput('claude', undefined, stream(1, { type: 'message_start', message: { id: 'one', role: 'assistant' } }));
  state = projectAssistantOutput('claude', state, stream(2, { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }));
  state = projectAssistantOutput('claude', state, stream(3, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Reading' } }));
  state = projectAssistantOutput('claude', state, stream(4, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' files' } }));
  const [message] = assistantOutputView(state).messages;
  assert.equal(message.text, 'Reading files');
  assert.equal(message.event_sequence, 3);
});

const step = (id: string, sequence: number, kind: Step['kind'] = 'read'): Step => {
  const value: Step = { id, kind, verb: kind, target: id, status: 'ok', files: [], detail: kind === 'thinking' ? 'thought ' + id : undefined };
  stepSequence.set(value, sequence);
  return value;
};
const text = (id: string, event_sequence?: number, channel: AssistantOutputMessage['channel'] = 'progress'): AssistantOutputMessage =>
  ({ id, text: 'text ' + id, channel, status: 'complete', basis: 'protocol', event_sequence });
const reply = (messages: AssistantOutputMessage[], final: string | null = null): ReplyTimelinePart => ({
  kind: 'reply', text: '', output: { version: 1, messages, final_message_id: final, status: 'completed', truncated: false },
});
const order = (segments: TimelineSegment[]) => segments.map(segment => {
  switch (segment.kind) {
    case 'steps': return 'steps:' + segment.steps.map(entry => entry.id).join(',');
    case 'message': return 'text:' + segment.message.id;
    case 'text': return segment.text;
    case 'plan': return segment.id;
    case 'compaction': return segment.id;
    default: return segment.kind + ':' + segment.item.id;
  }
});

test('a turn interleaves thoughts, progress, operation groups and user responses by event order', () => {
  const segments = timelineSegments([
    reply([text('a', 3)]),
    { kind: 'input', item: { id: 'input' } as Interjection, sequence: 10 },
    reply([text('b', 20)]),
    { kind: 'question', item: { id: 'question' } as UserInputRecord, sequence: 25 },
    reply([text('final', 30, 'answer')], 'final'),
  ], [step('think', 2, 'thinking'), step('r1', 5), step('r2', 6), step('r3', 12), step('r4', 22)]);
  assert.deepEqual(order(segments), [
    'steps:think', 'text:a', 'steps:r1,r2', 'input:input', 'steps:r3', 'text:b', 'steps:r4', 'question:question', 'text:final',
  ]);
});

test('older replies place visible progress before operations and the answer', () => {
  const segments = timelineSegments([reply([text('progress'), text('final', undefined, 'answer')], 'final')], [step('read', 4)]);
  assert.deepEqual(order(segments), ['text:progress', 'steps:read', 'text:final']);
});

test('a Claude thinking summary stays ahead of the text it preceded in the native message', () => {
  let state = projectAssistantOutput('claude', undefined, stream(1, { type: 'message_start', message: { id: 'one', role: 'assistant' } }));
  state = projectAssistantOutput('claude', state, stream(3, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Checking' } }));
  const snapshot = claude(5, { type: 'assistant', message: { id: 'one', content: [
    { type: 'thinking', thinking: 'First, check the source.' },
    { type: 'text', text: 'Checking' },
    { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'source.ts' } },
  ] } });
  const output: AssistantOutput = assistantOutputView(projectAssistantOutput('claude', state, snapshot));
  const steps = buildSteps('claude', [{ kind: snapshot.kind, sequence: 5, payload: snapshot }], false);
  assert.deepEqual(order(timelineSegments([{ kind: 'reply', text: 'Checking', output }], steps)), [
    'steps:e5-t0', 'text:claude:one', 'steps:read',
  ]);
});

test('thoughts and the operations between two texts form one work block instead of a stacked list', () => {
  const segments = timelineSegments([reply([text('intro', 1), text('final', 20, 'answer')], 'final')], [
    step('t1', 2, 'thinking'), step('r1', 3), step('t2', 4, 'thinking'), step('s1', 5, 'search'),
    step('t3', 6, 'thinking'), step('r2', 7),
  ]);
  assert.deepEqual(order(segments), ['text:intro', 'steps:t1,r1,t2,s1,t3,r2', 'text:final']);
});

test('a compaction stands between the work before it and the work after it, with the sizes the agent reported', () => {
  const boundary = (sequence: number, compact_metadata?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    ({ sequence, kind: 'native.event', payload: { native: { type: 'system', subtype: 'compact_boundary', compact_metadata, ...more } } });
  const found = compactions('claude', [
    { sequence: 4, kind: 'native.event', payload: { native: { type: 'system', subtype: 'status', status: 'compacting' } } },
    boundary(5, { trigger: 'auto', pre_tokens: 367807, post_tokens: 22333, duration_ms: 51904 }),
    boundary(8, { trigger: 'auto', pre_tokens: 368000 }),
    boundary(9, { trigger: 'auto', pre_tokens: 5, post_tokens: 1 }, { parent_tool_use_id: 'child' }),
  ]);
  assert.deepEqual(found, [
    { id: 'compact:5', sequence: 5, before: 367807, after: 22333 },
    { id: 'compact:8', sequence: 8, before: 368000, after: undefined },
  ]);
  assert.deepEqual(compactions('codex', [boundary(5)]), []);
  const segments = timelineSegments([reply([text('a', 1), text('final', 20, 'answer')], 'final')],
    [step('r1', 3), step('r2', 6), step('r3', 7)], null, found);
  assert.deepEqual(order(segments), ['text:a', 'steps:r1', 'compact:5', 'steps:r2,r3', 'compact:8', 'text:final']);
});

test('a Codex compaction takes its sizes from the readings around it, and claims none it was not given', () => {
  const native = (sequence: number, method: string, params: Record<string, unknown>) =>
    ({ sequence, kind: 'native.event', payload: { native: { method, params: { threadId: 't', turnId: 'u', ...params } } } });
  const usage = (sequence: number, totalTokens: number) => native(sequence, 'thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens }, total: { totalTokens: 9_000_000 } } });
  const item = (sequence: number, state: 'started' | 'completed', type = 'contextCompaction') => native(sequence, 'item/' + state, { item: { id: 'c', type } });
  const events = [
    usage(1, 200_000), usage(2, 240_000), item(3, 'started'),
    usage(4, 243_000), // the request that wrote the summary
    usage(5, 18_000), // what Codex counts once the summary is in place
    item(6, 'completed'), usage(7, 30_000), item(8, 'started', 'reasoning'), item(9, 'completed', 'reasoning'),
    item(10, 'started'), item(11, 'completed'),
  ];
  assert.deepEqual(compactions('codex', events), [
    { id: 'compact:6', sequence: 6, before: 240_000, after: 18_000 },
    { id: 'compact:11', sequence: 11, before: 30_000, after: undefined },
  ]);
  assert.deepEqual(compactions('codex', events.slice(0, 5)), [], 'one that was cut short left nothing behind');
  assert.deepEqual(compactions('codex', [item(1, 'started'), usage(2, 18_000), item(3, 'completed')]),
    [{ id: 'compact:3', sequence: 3, before: undefined, after: 18_000 }]);
  assert.deepEqual(buildSteps('codex', events.filter(({ sequence }) => sequence < 7), true), [], 'it is a line of its own, not a step');
});
