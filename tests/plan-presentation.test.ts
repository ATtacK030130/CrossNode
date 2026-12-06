import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPlan, samePlan } from '../packages/workbench/src/lib-plan.ts';
import { buildSteps, stepSequence, type Step } from '../packages/workbench/src/lib-steps.ts';
import { timelineSegments } from '../packages/workbench/src/lib-turn-timeline.ts';
import type { ReplyTimelinePart } from '../packages/workbench/src/lib-interjection-transcript.ts';

const todo = (sequence: number, todos: unknown[], extra: Record<string, unknown> = {}) => ({
  sequence, kind: 'native.event',
  payload: { native: { type: 'assistant', ...extra, message: { id: 'm' + sequence, content: [
    { type: 'tool_use', id: 'todo-' + sequence, name: 'TodoWrite', input: { todos } }] } } },
});

test('Claude TodoWrite updates become one plan placed at its first update, holding the latest list', () => {
  const events = [
    todo(3, [
      { content: 'Read the timeline', activeForm: 'Reading the timeline', status: 'in_progress' },
      { content: 'Merge thinking and steps', activeForm: 'Merging thinking and steps', status: 'pending' },
    ]),
    todo(9, [
      { content: 'Read the timeline', activeForm: 'Reading the timeline', status: 'completed' },
      { content: 'Merge thinking and steps', activeForm: 'Merging thinking and steps', status: 'in_progress' },
      { content: 'Rebuild the frontend', activeForm: 'Rebuilding the frontend', status: 'pending' },
    ]),
  ];
  const plan = buildPlan('claude', events)!;
  assert.equal(plan.sequence, 3);
  assert.equal(plan.id, 'plan:3');
  assert.deepEqual(plan.items.map(item => [item.key, item.status, item.activeText]), [
    ['Read the timeline', 'completed', 'Reading the timeline'],
    ['Merge thinking and steps', 'in_progress', 'Merging thinking and steps'],
    ['Rebuild the frontend', 'pending', 'Rebuilding the frontend'],
  ]);
  // The checklist is not counted among the turn's operations.
  assert.deepEqual(buildSteps('claude', events, true), []);
});

test('subagent checklists, cleared lists and other providers do not produce a turn plan', () => {
  const item = [{ content: 'Child work', activeForm: 'Working', status: 'pending' }];
  assert.equal(buildPlan('claude', [todo(1, item, { parent_tool_use_id: 'agent-1' })]), null);
  assert.equal(buildPlan('claude', [todo(1, item), todo(2, [])]), null);
  assert.equal(buildPlan('dsh', [todo(1, item)]), null);
});

test('Codex turn/plan/updated maps inProgress and keeps the explanation and repeated steps', () => {
  const plan = buildPlan('codex', [{ sequence: 4, kind: 'native.event', payload: { native: {
    method: 'turn/plan/updated',
    params: { threadId: 't', turnId: 'u', explanation: 'Two passes', plan: [
      { step: 'Check', status: 'completed' }, { step: 'Check', status: 'inProgress' }, { step: 'Ship', status: 'pending' }] },
  } } }])!;
  assert.equal(plan.explanation, 'Two passes');
  assert.deepEqual(plan.items.map(item => [item.key, item.status]),
    [['Check', 'completed'], ['Check#1', 'in_progress'], ['Ship', 'pending']]);
});

test('the plan segment sits between the operations around its first update', () => {
  const step = (id: string, sequence: number): Step => {
    const value: Step = { id, kind: 'read', verb: 'read', target: id, status: 'ok', files: [] };
    stepSequence.set(value, sequence);
    return value;
  };
  const parts: ReplyTimelinePart[] = [{ kind: 'reply', text: '', output: { version: 1, messages: [
    { id: 'intro', text: 'intro', channel: 'progress', status: 'complete', basis: 'protocol', event_sequence: 1 }],
  final_message_id: null, status: 'completed', truncated: false } }];
  const segments = timelineSegments(parts, [step('a', 2), step('b', 5)], { id: 'plan:3', sequence: 3 });
  assert.deepEqual(segments.map(segment => segment.kind === 'steps'
    ? 'steps:' + segment.steps.map(entry => entry.id).join(',') : segment.kind === 'message' ? 'text:' + segment.message.id
      : segment.kind === 'plan' ? segment.id : segment.kind), ['text:intro', 'steps:a', 'plan:3', 'steps:b']);
  // Omitting plan keeps contiguous steps merged, with the thought that led to them in the same block.
  const thinkingStep: Step = { id: 'think', kind: 'thinking', verb: '思考', target: '', status: 'ok', files: [], detail: 'Inspect layout' };
  stepSequence.set(thinkingStep, 1.5);
  const merged = timelineSegments(parts, [thinkingStep, step('a', 2), step('b', 5)], null);
  assert.deepEqual(merged.map(segment => segment.kind === 'steps'
    ? 'steps:' + segment.steps.map(entry => entry.id).join(',') : segment.kind === 'message' ? 'text:' + segment.message.id
      : segment.kind), ['text:intro', 'steps:think,a,b']);
});

test('samePlan compares plan contents structurally to avoid re-renders on unrelated events', () => {
  const a = buildPlan('claude', [todo(3, [{ content: 'Step 1', activeForm: 'Working 1', status: 'in_progress' }])]);
  const b = buildPlan('claude', [todo(3, [{ content: 'Step 1', activeForm: 'Working 1', status: 'in_progress' }])]);
  const c = buildPlan('claude', [todo(3, [{ content: 'Step 1', activeForm: 'Working 1', status: 'completed' }])]);
  assert.equal(samePlan(a, b), true);
  assert.equal(samePlan(a, c), false);
  assert.equal(samePlan(a, null), false);
  assert.equal(samePlan(null, null), true);
});
