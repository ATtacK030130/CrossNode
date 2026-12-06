import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexTitleCommentary } from '../packages/agent-host/src/codex-title-commentary.ts';

const prefix = (channel: CodexTitleCommentary) => channel.instruction.match(/\[CrossnodeTitle:[0-9a-f]{32}\] /)![0];
const itemEvent = (method: string, id: string, phase: string, text: string) => ({
  method, params: { item: { type: 'agentMessage', id, phase, text } },
});
const delta = (itemId: string, text: string) => ({ method: 'item/agentMessage/delta', params: { itemId, delta: text } });

test('only the complete, turn-specific commentary is consumed, including its terminal snapshot', () => {
  const channel = new CodexTitleCommentary();
  const line = prefix(channel) + '购物车结算';
  const start = itemEvent('item/started', 'title', 'commentary', '');
  assert.deepEqual(channel.filter(start).events, []);
  for (const char of line) assert.deepEqual(channel.filter(delta('title', char)), { events: [] });
  const done = itemEvent('item/completed', 'title', 'commentary', line);
  assert.deepEqual(channel.filter(done), { events: [], title: '购物车结算' });
  const normal = itemEvent('item/completed', 'answer', 'final_answer', '已完成。');
  assert.deepEqual(channel.filter(normal), { events: [normal] });
  const end = { method: 'turn/completed', params: { turn: { id: 't', items: [done.params.item, normal.params.item] } } };
  assert.deepEqual(channel.filter(end).events[0].params.turn.items, [normal.params.item]);
});

test('ordinary streaming is released on the first mismatch, preserving text and event order', () => {
  const channel = new CodexTitleCommentary();
  const start = itemEvent('item/started', 'a', 'commentary', '');
  const partial = delta('a', '[Crossnode');
  const ordinary = delta('a', ' docs] hello');
  assert.deepEqual(channel.filter(start).events, []);
  assert.deepEqual(channel.filter(partial).events, []);
  assert.deepEqual(channel.filter(ordinary).events, [start, partial, ordinary]);
  const done = itemEvent('item/completed', 'a', 'commentary', '[Crossnode docs] hello');
  assert.deepEqual(channel.filter(done), { events: [done] });
  for (const [phase, text] of [
    ['final_answer', prefix(channel) + 'in a user-facing answer'],
    ['commentary', prefix(new CodexTitleCommentary()) + 'old marker'],
  ]) {
    const message = itemEvent('item/completed', 'another', phase, text);
    assert.deepEqual(channel.filter(message), { events: [message] });
  }
});


test('malformed marked commentary retains ordinary prose without exposing the nonce', () => {
  const channel = new CodexTitleCommentary();
  const p = prefix(channel);
  const start = itemEvent('item/started', 'a', 'commentary', '');
  channel.filter(start);
  channel.filter(delta('a', p.slice(0, 6)));
  channel.filter(delta('a', p.slice(6) + 'Example'));
  const released = channel.filter(delta('a', '\nHere is the update.'));
  assert.deepEqual(released.events, []);
  assert.doesNotMatch(JSON.stringify(released), /CrossnodeTitle/);
  const completed = itemEvent('item/completed', 'a', 'commentary', p + 'Example\nHere is the update.');
  const body = channel.filter(completed);
  assert.equal(body.title, undefined);
  assert.equal(body.events[1].params.delta, 'Here is the update.');
  assert.equal(body.events[2].params.item.text, 'Here is the update.');
  const turn = { method: 'turn/completed', params: { turn: { items: [completed.params.item] } } };
  assert.doesNotMatch(JSON.stringify(channel.filter(turn)), /CrossnodeTitle/);
});

test('terminal-only messages can supply a name and interrupted unclassified text is retained', () => {
  const channel = new CodexTitleCommentary();
  const item = itemEvent('', 'title', 'commentary', prefix(channel) + 'Terminal snapshot').params.item;
  const end = { method: 'turn/completed', params: { turn: { status: 'completed', items: [item] } } };
  assert.deepEqual(channel.filter(end), { events: [{ ...end, params: { turn: { status: 'completed', items: [] } } }], title: 'Terminal snapshot' });

  const pending = new CodexTitleCommentary();
  const start = itemEvent('item/started', 'a', 'commentary', '');
  const partial = delta('a', '[');
  pending.filter(start);
  pending.filter(partial);
  const interrupt = { method: 'turn/completed', params: { turn: { status: 'interrupted', items: [] } } };
  assert.deepEqual(pending.filter(interrupt).events, [start, partial, interrupt]);
});
