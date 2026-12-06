import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callBatches, callSummary, hasCallResult, placeCalls, tailOrphanCallBatches, type CallRun } from '../packages/workbench/src/lib-call-view.ts';
import { renderedCallBatchIds, replyTimelineParts } from '../packages/workbench/src/lib-interjection-transcript.ts';
import type { AssistantOutput } from '../packages/contracts/src/assistant-output.ts';

const call = (id: string, batch: string, patch: Partial<CallRun> = {}) => ({
  id, batch_id: batch, status: 'succeeded', placement: 'after', message_turn_id: null, anchor_turn_id: null,
  created_at: '2026-12-02T00:00:00Z', ...patch,
}) as unknown as CallRun;

test('calls are shown where they were sent from, falling back when that place is not on screen', () => {
  const batches = callBatches([
    call('a1', 'alone'),
    call('m1', 'with-message', { placement: 'message', message_turn_id: 't2', anchor_turn_id: 't1' }),
    call('m2', 'with-message', { placement: 'message', message_turn_id: 't2', anchor_turn_id: 't1' }),
    call('p1', 'sending', { placement: 'message', message_turn_id: 't9', anchor_turn_id: 't2' }),
    call('x1', 'never-sent', { placement: 'message', message_turn_id: 'gone', anchor_turn_id: 't2' }),
    call('r1', 'mid-reply', { placement: 'reply', anchor_turn_id: 't2', display_anchor: { session_id: 't2', message_id: null, offset: 0 } as CallRun['display_anchor'] }),
    call('o1', 'older-page', { anchor_turn_id: 't0' }),
  ]);
  assert.deepEqual(batches.find((batch) => batch.id === 'with-message')?.calls.map((item) => item.id), ['m1', 'm2']);
  const placed = placeCalls(batches, new Set(['t1', 't2']), 't9');
  const ids = (list: { id: string }[] | undefined) => (list ?? []).map((batch) => batch.id);
  assert.deepEqual(ids(placed.after.get(null)), ['alone']);
  assert.deepEqual(ids(placed.message.get('t2')), ['with-message']);
  assert.deepEqual(ids(placed.pending), ['sending']);
  assert.deepEqual(ids(placed.after.get('t2')), ['never-sent']);
  assert.deepEqual(ids(placed.reply.get('t2')), ['mid-reply']);
  assert.deepEqual(ids(placed.orphans), ['older-page']);
  // Without any loaded turn everything that is not being sent right now leads the conversation.
  assert.deepEqual(ids(placeCalls(batches, new Set()).after.get(null)), batches.map((batch) => batch.id));
});

test('a call sent mid-reply keeps its place while the reply goes on', () => {
  const output = {
    version: 1, status: 'streaming', final_message_id: null,
    messages: [{ id: 'one', text: '先看过期判断。', channel: 'answer' }, { id: 'two', text: '再看刷新逻辑。', channel: 'answer' }],
  } as unknown as AssistantOutput;
  const parts = replyTimelineParts({
    text: '', output, items: [], sessionId: 't1',
    calls: [
      { id: 'batch', created_at: '2026-12-02T00:00:01Z', anchor: { session_id: 't1', message_id: 'one', offset: 7 } as never },
      { id: 'elsewhere', created_at: '2026-12-02T00:00:02Z', anchor: { session_id: 't2', message_id: null, offset: 0 } as never },
    ],
  });
  assert.deepEqual(parts.map((part) => part.kind), ['reply', 'call', 'reply']);
  assert.deepEqual(parts.flatMap((part) => part.kind === 'reply' ? [part.text] : []), ['先看过期判断。', '再看刷新逻辑。']);
  assert.deepEqual([...renderedCallBatchIds(parts)], ['batch']);
});

test('an entry reads the first line of the final reply without Markdown marks', () => {
  const summary = (text: string) => callSummary({ assistant_text: text, assistant_output: undefined } as unknown as CallRun);
  assert.equal(summary('```ts\nconst a = 1;\n```\n## **发现两个问题**：见 [refresh.ts](auth/refresh.ts)\n\n细节'), '发现两个问题：见 refresh.ts');
  assert.equal(summary('---\n\n- 1. 并发刷新没有去重'), '1. 并发刷新没有去重');
  assert.equal(summary(''), '');
  assert.equal(summary('x'.repeat(300)).length, 161);
  assert.deepEqual(
    ['succeeded', 'failed', 'unknown', 'cancelled', 'running'].map((status) => hasCallResult({ status } as CallRun)),
    [true, true, true, false, false],
  );
});

test('tailOrphanCallBatches hides settled calls from earlier unloaded pages while preserving active and live tail calls', () => {
  const batches = callBatches([
    call('c-old', 'older-settled', { anchor_turn_id: 't30', created_at: '2026-12-04T12:00:00Z', status: 'succeeded' }),
    call('c-old-run', 'older-running', { anchor_turn_id: 't30', created_at: '2026-12-04T12:00:00Z', status: 'running' }),
    call('c-live', 'live-tail', { anchor_turn_id: 't91', created_at: '2026-12-05T08:08:00Z', status: 'succeeded' }),
  ]);
  const placed = placeCalls(batches, new Set(['t51', 't90']));
  assert.deepEqual(placed.orphans.map((batch) => batch.id), ['older-settled', 'older-running', 'live-tail']);

  // While messages are still loading, only active calls appear.
  assert.deepEqual(
    tailOrphanCallBatches(placed.orphans, {
      messagesLoaded: false,
      loadedTurnIds: new Set(),
      hasEarlierTurns: false,
    }).map((batch) => batch.id),
    ['older-running'],
  );

  // When earlier pages exist, settled calls from unloaded earlier turns do not pile up at the bottom.
  assert.deepEqual(
    tailOrphanCallBatches(placed.orphans, {
      messagesLoaded: true,
      loadedTurnIds: new Set(['t51', 't90']),
      hasEarlierTurns: true,
      earliestLoadedCreatedAt: '2026-12-04T14:00:00Z',
      latestLoadedCreatedAt: '2026-12-05T08:06:00Z',
      liveTailTurnIds: new Set(['t90', 't91']),
    }).map((batch) => batch.id),
    ['older-running', 'live-tail'],
  );

  // When all pages are loaded, genuine orphans still render.
  assert.deepEqual(
    tailOrphanCallBatches(placed.orphans, {
      messagesLoaded: true,
      loadedTurnIds: new Set(['t51', 't90']),
      hasEarlierTurns: false,
      earliestLoadedCreatedAt: '2026-12-04T14:00:00Z',
      latestLoadedCreatedAt: '2026-12-05T08:06:00Z',
    }).map((batch) => batch.id),
    ['older-settled', 'older-running', 'live-tail'],
  );
});
