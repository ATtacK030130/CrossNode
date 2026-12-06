import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationActivity, recordedActivity, teamConversationActivity, isStartupActivity, type StartupEvent }
  from '../packages/workbench/src/lib-agent-activity.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';

const start = '2026-11-09T10:43:36.000Z';
const transfer = {
  phase: 'transferring_images', transfer_state: 'receiving', received_bytes: 1572864, total_bytes: 6291456, updated_at: start,
};
const turn = (activity: unknown = transfer) => ({status: 'running', session: {id: 'current-session', runtime: {activity}}});
const event = (sequence: number, payload: unknown, session_id = 'current-session', kind = 'session.activity'): StartupEvent => ({
  sequence, payload, session_id, kind, created_at: new Date(Date.parse(start) + sequence * 1000).toISOString(),
});

test('image transfer displays confirmed cloud receipt bytes in conversation, roster and team views', () => {
  setLocale('zh-CN');
  const label = '正在回传图片 · 已接收 1.50 MiB / 6.00 MiB';
  const view = recordedActivity(transfer)!;
  assert.equal(view.label, label);
  assert.equal(view.pending, label);
  assert.equal(view.detail, '云端已接收 1.50 MiB / 6.00 MiB');
  assert.equal(view.tone, 'active');
  assert.deepEqual(conversationActivity(turn()), view);
  assert.deepEqual(teamConversationActivity({state: 'running', activity: transfer}), view);
  assert.equal(isStartupActivity(view.phase), false);
});

test('a stalled image transfer retains received bytes and uses a waiting label without claiming log synchronization', () => {
  const waiting = {...transfer, transfer_state: 'waiting_connection'};
  const view = conversationActivity(turn(waiting));
  assert.equal(view.label, '等待图片传输恢复 · 已接收 1.50 MiB / 6.00 MiB');
  assert.equal(view.tone, 'wait');
  assert.equal(view.pending, view.label);
  assert.doesNotMatch(view.label, /同步|补齐/);
  const resumed = conversationActivity(turn(waiting), undefined, [event(2, {...transfer, received_bytes: 2097152})]);
  assert.equal(resumed.label, '正在回传图片 · 已接收 2.00 MiB / 6.00 MiB');
  assert.equal(resumed.tone, 'active');
});

test('missing totals and legacy activity do not invent a percentage or completion', () => {
  assert.equal(recordedActivity({phase: 'transferring_images'})?.label, '正在回传图片');
  assert.equal(recordedActivity({phase: 'transferring_images', transfer_state: 'waiting_connection'})?.label, '等待图片传输恢复');
  assert.equal(recordedActivity({...transfer, total_bytes: undefined, received_bytes: 2048})?.label,
    '正在回传图片 · 已接收 2.0 KiB');
  assert.equal(recordedActivity({...transfer, received_bytes: 0, total_bytes: 0})?.label,
    '正在回传图片 · 已接收 0 B / 0 B');
  assert.equal(recordedActivity({phase: 'future_transfer'}) , null);
  assert.equal(conversationActivity(turn({phase: 'future_transfer'})).phase, 'waiting_model');
  for (const received_bytes of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '512', 0.5])
    assert.equal(recordedActivity({...transfer, received_bytes})?.label, '正在回传图片');
  for (const total_bytes of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '6291456', 1])
    assert.equal(recordedActivity({...transfer, total_bytes})?.label, '正在回传图片');
});

test('only the current session aggregate activity can replace transfer progress', () => {
  const aggregate = event(2, {...transfer, received_bytes: 3145728});
  const foreign = event(5, {phase: 'waiting_model'}, 'other-session');
  const individualComplete = event(6, {request_id: 'one-of-two', state: 'complete'}, 'current-session', 'session.tool_transport');
  const current = conversationActivity(turn(), undefined, [individualComplete, foreign, aggregate]);
  assert.equal(current.label, '正在回传图片 · 已接收 3.00 MiB / 6.00 MiB');
  const laterSnapshot = {...transfer, received_bytes: 4194304, updated_at: '2026-11-09T10:43:46.000Z'};
  assert.equal(conversationActivity(turn(laterSnapshot), undefined, [aggregate]).label,
    '正在回传图片 · 已接收 4.00 MiB / 6.00 MiB');
  const settled = conversationActivity(turn(), undefined, [aggregate, event(7, {phase: 'waiting_model'})]);
  assert.equal(settled.phase, 'waiting_model');
  assert.equal(settled.detail, undefined);
});

test('terminal and user decisions retain priority over unfinished transfer snapshots', () => {
  for (const [status, phase] of [['failed', 'failed'], ['unknown', 'unknown'], ['succeeded', 'idle'], ['cancelled', 'cancelled'], ['cancelling', 'cancelling']])
    assert.equal(conversationActivity({...turn(), status}).phase, phase);
  assert.equal(conversationActivity({...turn(), timing: {cleanup_pending: true}}).phase, 'finishing');
  for (const [field, phase] of [['waiting_for_input', 'waiting_input'], ['waiting_for_approval', 'waiting_approval']])
    assert.equal(conversationActivity({status: 'running', session: {runtime: {activity: transfer, [field]: true}}}).phase, phase);
  assert.equal(conversationActivity({status: 'running', session: {...turn().session, scheduling: {state: 'queued'}}}).phase, 'queued');
  assert.equal(conversationActivity(turn(), undefined, [event(2, {phase: 'recovering_runtime'})]).phase, 'recovering_runtime');
});

test('English image progress uses the same recorded bytes and explicit catch-up wording', () => {
  setLocale('en');
  try {
    assert.equal(conversationActivity(turn()).label, 'Transferring images · Received 1.50 MiB / 6.00 MiB');
    assert.equal(recordedActivity({...transfer, transfer_state: 'waiting_connection'})?.label,
      'Waiting to resume image transfer · Received 1.50 MiB / 6.00 MiB');
    assert.equal(recordedActivity({phase: 'syncing_runtime'})?.label, 'Catching up on server output');
  } finally { setLocale('zh-CN'); }
});
