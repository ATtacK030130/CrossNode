import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interjectedReplyParts, mergeInterjectionReceipts, renderedInterjectionIds, tailOrphanInterjections, type Interjection } from '../packages/workbench/src/lib-interjection-transcript.ts';
import type { AssistantOutput } from '../packages/contracts/src/assistant-output.ts';
import { parseMarkdown } from '../packages/workbench/src/lib-markdown.ts';

const input = (id: string, patch: Partial<Interjection> = {}): Interjection => ({
  id, conversation_id: 'chat', branch_id: 'branch', target_session_id: 'turn', delivered_session_id: 'turn',
  text: 'same text', attachments: [], status: 'accepted', delivery: 'current_turn',
  created_at: '2026-11-01T12:00:00.000Z', updated_at: '2026-11-01T12:00:00.000Z', native_message_id: null, error: null, ...patch,
});
function output(anchors: Array<{ id: string; message_id: string | null; offset: number }> = []): AssistantOutput {
  return { version: 1, messages: [
    { id: 'progress', text: 'checking files', channel: 'progress', status: 'complete', basis: 'protocol' },
    { id: 'answer', text: 'beforeafter', channel: 'answer', status: 'streaming', basis: 'protocol' },
  ], images: [{ id: 'image', status: 'generating', started_at: 'now', updated_at: 'now' }],
  final_message_id: 'answer', status: 'streaming', truncated: false, input_anchors: anchors } as AssistantOutput;
}

test('RPC receipts remain visible through empty and stale list reads, then accept newer server states', () => {
  const accepted = input('accepted');
  assert.deepEqual(mergeInterjectionReceipts([], [accepted]), [accepted]);
  assert.deepEqual(mergeInterjectionReceipts([input('accepted', { status: 'dispatching' })], [accepted]), [accepted]);
  const queued = input('queued', { status: 'queued', delivery: 'next_turn' });
  const newer = { ...queued, status: 'paused' as const, updated_at: '2026-11-01T12:00:01.000Z' };
  assert.deepEqual(mergeInterjectionReceipts([newer], [queued]), [newer]);
});

test('structured read anchors interleave during streaming and preserve every message and image exactly once', () => {
  const source = output([{ id: 'one', message_id: 'answer', offset: 6 }]);
  const parts = interjectedReplyParts({ text: 'legacy-final-only', output: source, anchors: [{ id: 'one', offset: 0 }], items: [input('one')], sessionId: 'turn' });
  assert.deepEqual(parts.map(part => part.kind === 'input' ? part.item.id : part.text), ['checking files\n\nbefore', 'one', 'after']);
  const replies = parts.flatMap(part => part.kind === 'reply' ? [part] : []);
  assert.deepEqual(replies.flatMap(part => part.output!.messages.map(message => [message.id, message.channel, message.text])), [
    ['progress', 'progress', 'checking files'], ['answer', 'answer', 'before'], ['answer', 'answer', 'after'],
  ]);
  assert.equal(replies.flatMap(part => part.output!.images ?? []).length, 1);
  assert.equal(replies[0].output!.images, undefined);
  assert.deepEqual([...renderedInterjectionIds([parts])], ['one']);
  assert.equal(source.messages[1].text, 'beforeafter', 'source projection stays immutable');
});

test('several messages consumed at the same output position remain separate and ordered', () => {
  const parts = interjectedReplyParts({ text: '', output: output([
    { id: 'one', message_id: 'answer', offset: 6 }, { id: 'two', message_id: 'answer', offset: 6 },
  ]), items: [input('one'), input('two')], sessionId: 'turn' });
  assert.deepEqual(parts.flatMap(part => part.kind === 'input' ? [part.item.id] : []), ['one', 'two']);
  assert.equal(parts.filter(part => part.kind === 'reply').map(part => part.text).join(''), 'checking files\n\nbeforeafter');
});

test('acknowledgement and old text offsets cannot falsely split structured output', () => {
  const source = output();
  const parts = interjectedReplyParts({ text: 'beforeafter', output: source, anchors: [{ id: 'one', offset: 6 }], items: [input('one')], sessionId: 'turn' });
  assert.deepEqual(parts, [{ kind: 'reply', text: 'beforeafter', output: source }]);
  assert.equal(renderedInterjectionIds([parts]).size, 0, 'unread accepted message stays in regular transcript');
});

test('identity matching never guesses by message text or ambiguous native turn IDs', () => {
  const source = output([{ id: 'shared-native', message_id: 'answer', offset: 6 }]);
  const items = [input('one', { native_message_id: 'shared-native' }), input('two', { native_message_id: 'shared-native' })];
  assert.equal(renderedInterjectionIds([interjectedReplyParts({ text: '', output: source, items, sessionId: 'turn' })]).size, 0);
  const unique = interjectedReplyParts({ text: '', output: source, items: [items[0]], sessionId: 'turn' });
  assert.deepEqual([...renderedInterjectionIds([unique])], ['one']);
  const unrelated = interjectedReplyParts({ text: '', output: source, items: [input('one')], sessionId: 'turn' });
  assert.equal(renderedInterjectionIds([unrelated]).size, 0);
});

test('only accepted inputs in this execution can enter read points; invalid future points remain outside', () => {
  for (const item of [input('one', { status: 'dispatching' }), input('one', { target_session_id: 'other', delivered_session_id: 'other' }), input('one', { delivery: 'next_turn' })]) {
    const parts = interjectedReplyParts({ text: '', output: output([{ id: 'one', message_id: 'answer', offset: 6 }]), items: [item], sessionId: 'turn' });
    assert.equal(renderedInterjectionIds([parts]).size, 0);
  }
  for (const anchor of [{ id: 'one', message_id: 'missing', offset: 0 }, { id: 'one', message_id: 'answer', offset: 500 }]) {
    const parts = interjectedReplyParts({ text: '', output: output([anchor]), items: [input('one')], sessionId: 'turn' });
    assert.equal(renderedInterjectionIds([parts]).size, 0);
  }
});

test('an input read before any output starts the transcript without losing its later answer', () => {
  const parts = interjectedReplyParts({ text: '', output: output([{ id: 'one', message_id: null, offset: 0 }]), items: [input('one')], sessionId: 'turn' });
  assert.equal(parts[1].kind, 'input');
  assert.equal(parts.at(-1)!.kind, 'reply');
  assert.equal(parts.filter(part => part.kind === 'reply').at(-1)!.text, 'checking files\n\nbeforeafter');
});

test('legacy-only output still uses exact character offsets and retains same-position inputs', () => {
  const parts = interjectedReplyParts({ text: 'beforeafter', anchors: [{ id: 'one', offset: 6 }, { id: 'two', offset: 6 }], items: [input('one'), input('two')], sessionId: 'turn' });
  assert.deepEqual(parts.map(part => part.kind === 'input' ? part.item.id : part.text), ['before', 'one', '', 'two', 'after']);
});

test('submission display anchors stay fixed while a table grows, independently of delivery and later native consumption', () => {
  const header = '| Shot | Scene |\n| --- | --- |\n';
  const before = header + '| 1 | First |\n';
  const atSend = before + '| 2 | Par';
  const complete = before + '| 2 | Partial scene finished |\n| 3 | Last |';
  const anchor = { session_id: 'turn', message_id: 'dsh:8:3', offset: atSend.length, event_sequence: 10 };
  for (const stage of ['dispatching', 'accepted', 'completed'] as const) {
    const text = stage === 'dispatching' ? atSend : complete;
    const item = input('one', { status: stage === 'dispatching' ? 'dispatching' : 'accepted',
      delivery: stage === 'dispatching' ? null : 'current_turn', native_message_id: 'native-one', display_anchor: anchor });
    const source: AssistantOutput = { version: 1, truncated: false, status: stage === 'completed' ? 'completed' : 'streaming',
      final_message_id: stage === 'completed' ? 'answer' : null,
      messages: [{ id: 'dsh:8:3', text, channel: 'progress', status: stage === 'dispatching' ? 'streaming' : 'complete', basis: 'sequence' },
        ...(stage === 'completed' ? [{ id: 'answer', text: 'Light theme applied.', channel: 'answer', status: 'complete', basis: 'sequence' } as const] : [])],
      input_anchors: stage === 'completed' ? [{ id: 'native-one', message_id: 'dsh:8:3', offset: complete.length, event_sequence: 20 }] : undefined };
    const parts = interjectedReplyParts({ text, output: source, items: [item], sessionId: 'turn' });
    assert.equal(parts[0].kind, 'reply');
    assert.equal(parts[0].text, before, 'the same completed row remains before the bubble as later text arrives');
    assert.equal(parts[1].kind, 'input');
    const replies = parts.flatMap(part => part.kind === 'reply' ? [part] : []);
    assert.equal(replies.flatMap(part => part.output!.messages.filter(message => message.id === 'dsh:8:3').map(message => message.text)).join(''), text,
      'raw output preserves all original characters without injected headers');
    assert.ok(replies[1].render_output?.messages[0].text.startsWith(header));
    const rows = replies.flatMap(part => (part.render_output ?? part.output)!.messages)
      .flatMap(message => parseMarkdown(message.text)).flatMap(block => block.t === 'table' ? block.rows : []);
    assert.equal(rows.length, stage === 'dispatching' ? 2 : 3, 'continuation rows remain tables and are rendered once');
    assert.deepEqual(interjectedReplyParts(JSON.parse(JSON.stringify({ text, output: source, items: [item], sessionId: 'turn' }))), parts);
  }
});

test('a display point before output works before delivery is accepted; next-turn inputs and foreign points remain outside', () => {
  const source = output([{ id: 'one', message_id: 'answer', offset: 6 }]);
  const item = input('one', { status: 'dispatching', delivery: null,
    display_anchor: { session_id: 'turn', message_id: null, offset: 0, event_sequence: null } });
  const parts = interjectedReplyParts({ text: '', output: source, items: [item], sessionId: 'turn' });
  assert.equal(parts[1].kind, 'input');
  assert.equal(parts.at(-1)!.kind, 'reply');
  for (const changed of [
    { ...item, delivery: 'next_turn' as const },
    { ...item, target_session_id: 'another' },
    { ...item, display_anchor: { ...item.display_anchor!, session_id: 'another' } },
  ]) {
    const actual = interjectedReplyParts({ text: '', output: source, items: [changed], sessionId: 'turn' });
    assert.equal(renderedInterjectionIds([actual]).size, 0, 'invalid submission points cannot move to a later native read point');
  }
});

test('shortened or abandoned display messages keep the bubble at a recorded surviving boundary', () => {
  const source: AssistantOutput = { version: 1, status: 'streaming', truncated: false, final_message_id: null,
    messages: [
      { id: 'old', text: 'Earlier progress', channel: 'progress', status: 'complete', basis: 'sequence' },
      { id: 'draft', text: 'Long draft', channel: 'answer', status: 'streaming', basis: 'sequence' },
      { id: 'later', text: 'Later reply', channel: 'answer', status: 'streaming', basis: 'sequence' },
    ] };
  const item = input('one', { display_anchor: { session_id: 'turn', message_id: 'draft', offset: 10, event_sequence: 3,
    previous: [{ message_id: 'old', offset: 16 }] } });
  const parts = (output: AssistantOutput, value = item) => interjectedReplyParts({ text: '', output, items: [value], sessionId: 'turn' });
  const values = (output: AssistantOutput, value = item) => parts(output, value).map(part => part.kind === 'input' ? part.item.id : part.text);
  const shorter = { ...source, messages: source.messages.map(message => message.id === 'draft' ? { ...message, text: 'Short' } : message) };
  assert.deepEqual(values(shorter), ['Earlier progress\n\nShort', 'one', 'Later reply']);
  const abandoned = { ...source, messages: source.messages.filter(message => message.id !== 'draft') };
  assert.deepEqual(values(abandoned), ['Earlier progress', 'one', 'Later reply']);
  const evicted = { ...source, truncated: true, messages: source.messages.slice(-1) };
  assert.deepEqual(values(evicted), ['', 'one', 'Later reply'], 'removed history cannot push the bubble after newer output');
  assert.deepEqual(values(evicted, { ...item, display_anchor: { ...item.display_anchor!, previous: undefined } }),
    ['', 'one', 'Later reply'], 'older display records without predecessors use the earliest surviving position');
  for (const current of [shorter, abandoned, evicted]) {
    assert.deepEqual(values(JSON.parse(JSON.stringify(current))), values(current), 'refresh repeats the same recorded-boundary choice');
    assert.deepEqual([...renderedInterjectionIds([parts(current)])], ['one']);
  }
});

test('same-millisecond submissions at one output point retain persisted submission order', () => {
  const anchor = { session_id: 'turn', message_id: 'answer', offset: 6, event_sequence: 10 };
  const first = input('z-first', { sequence: 1, display_anchor: anchor });
  const second = input('a-second', { sequence: 2, display_anchor: anchor });
  const items = mergeInterjectionReceipts([second, first], []);
  assert.deepEqual(items.map(item => item.id), ['z-first', 'a-second']);
  const parts = interjectedReplyParts({ text: '', output: output(), items: [second, first], sessionId: 'turn' });
  assert.deepEqual(parts.flatMap(part => part.kind === 'input' ? [part.item.id] : []), ['z-first', 'a-second']);
});

test('table display splitting does not alter a fully closed row or mistake fenced examples for live tables', () => {
  const table = '| A | B |\n| --- | --- |\n| 1 | One |';
  const source: AssistantOutput = { version: 1, messages: [{ id: 'body', text: table + '\n| 2 | Two |', channel: 'answer', status: 'streaming', basis: 'sequence' }],
    final_message_id: null, status: 'streaming', truncated: false };
  const item = input('one', { display_anchor: { session_id: 'turn', message_id: 'body', offset: table.length, event_sequence: 2 } });
  const parts = interjectedReplyParts({ text: '', output: source, items: [item], sessionId: 'turn' });
  assert.equal(parts[0].kind, 'reply');
  assert.equal(parts[0].text, table);
  const after = parts[2];
  assert.equal(after.kind, 'reply');
  if (after.kind === 'reply') assert.equal(parseMarkdown(after.render_text!)[0].t, 'table');
  const fenced = '```md\n' + source.messages[0].text + '\n```';
  const fencedParts = interjectedReplyParts({ text: fenced, output: { ...source, messages: [{ ...source.messages[0], text: fenced }] },
    items: [{ ...item, display_anchor: { ...item.display_anchor!, offset: table.length + 6 } }], sessionId: 'turn' });
  assert.ok(fencedParts.every(part => part.kind !== 'reply' || !part.render_text), 'fenced Markdown is not rewritten as a table');
});

test('a temporarily missing display point becomes inline again when history rebuild restores its message', () => {
  const item = input('one', { native_message_id: 'native-one',
    display_anchor: { session_id: 'turn', message_id: 'answer', offset: 6, event_sequence: 2 } });
  const source = output([{ id: 'native-one', message_id: 'answer', offset: 11 }]);
  const args = { text: 'beforeafter', items: [item], sessionId: 'turn' };
  const snapshot = JSON.stringify({ item, source });
  for (const rebuilding of [
    { ...source, messages: source.messages.filter(message => message.id !== 'answer'), rebuilding: true },
    { ...source, messages: source.messages.map(message => message.id === 'answer' ? { ...message, text: 'be' } : message), rebuilding: true },
  ]) {
    assert.equal(renderedInterjectionIds([interjectedReplyParts({ ...args, output: rebuilding })]).size, 0);
    const restored = interjectedReplyParts({ ...args, output: JSON.parse(JSON.stringify(source)) });
    assert.deepEqual(restored.map(part => part.kind === 'input' ? part.item.id : part.text),
      ['checking files\n\nbefore', 'one', 'after']);
    assert.deepEqual([...renderedInterjectionIds([restored])], ['one']);
  }
  assert.equal(JSON.stringify({ item, source }), snapshot, 'the pending display point is never removed or rewritten');
});

test('tailOrphanInterjections hides historical interjections from earlier unloaded pages while keeping live and genuine orphans', () => {
  const loadedTurnIds = new Set(['turn-51', 'turn-90']);
  const earlierMidTurn = input('turn49-mid', {
    target_session_id: 'turn-49',
    delivered_session_id: 'turn-49',
    delivery: 'current_turn',
    created_at: '2026-12-04T13:46:00.000Z',
  });
  const earlierNextTurn = input('turn30-next', {
    target_session_id: 'turn-30',
    delivered_session_id: 'turn-31',
    delivery: 'next_turn',
    created_at: '2026-12-04T12:00:00.000Z',
  });
  const loadedTurnItem = input('turn90-mid', {
    target_session_id: 'turn-90',
    delivered_session_id: 'turn-90',
    delivery: 'current_turn',
    created_at: '2026-12-05T08:07:00.000Z',
  });
  const liveUnloadedTurn = input('turn91-live', {
    target_session_id: 'turn-91',
    delivered_session_id: 'turn-91',
    delivery: 'current_turn',
    created_at: '2026-12-05T08:08:00.000Z',
  });
  const unanchoredTail = input('unanchored-new', {
    target_session_id: null,
    delivered_session_id: null,
    status: 'rejected',
    delivery: null,
    created_at: '2026-12-05T08:09:00.000Z',
  });
  const all = [earlierMidTurn, earlierNextTurn, loadedTurnItem, liveUnloadedTurn, unanchoredTail];

  // Before initial messages finish loading, never flash settled interjections at the bottom.
  assert.deepEqual(
    tailOrphanInterjections(all, {
      messagesLoaded: false,
      loadedTurnIds: new Set(),
      hasEarlierTurns: false,
    }),
    [],
  );

  // When only turns 51..90 are loaded (hasEarlierTurns = true), turn 49 & turn 30 stay hidden until earlier pages load.
  const paginated = tailOrphanInterjections(all, {
    messagesLoaded: true,
    loadedTurnIds,
    hasEarlierTurns: true,
    earliestLoadedCreatedAt: '2026-12-04T14:00:00.000Z',
    latestLoadedCreatedAt: '2026-12-05T08:06:41.000Z',
    liveTailTurnIds: new Set(['turn-90', 'turn-91']),
  });
  assert.deepEqual(paginated.map((item) => item.id), ['turn91-live', 'unanchored-new']);

  // Once all turns are loaded (hasEarlierTurns = false), genuinely unowned items remain visible,
  // while items whose turn IS loaded (turn-49 now loaded) are excluded from the tail orphan slot.
  const fullyLoaded = tailOrphanInterjections(all, {
    messagesLoaded: true,
    loadedTurnIds: new Set(['turn-30', 'turn-31', 'turn-49', 'turn-51', 'turn-90']),
    hasEarlierTurns: false,
    earliestLoadedCreatedAt: '2026-12-04T11:00:00.000Z',
    latestLoadedCreatedAt: '2026-12-05T08:06:41.000Z',
  });
  assert.deepEqual(fullyLoaded.map((item) => item.id), ['turn91-live', 'unanchored-new']);
});
