import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TeamEvent } from '../packages/teams/src/contracts.ts';
import { observeHandoffEvent, retainHandoffEvent, type HandoffEventCursor } from '../packages/workbench/src/lib-team-handoff-events.ts';

const now = Date.parse('2026-11-01T12:00:00.000Z');
const event = (sequence: number, kind = 'job.queued', extra: Partial<TeamEvent> = {}): TeamEvent => ({
  sequence, team_id: 'team', kind, payload: { job_id: 'work', member_id: 'worker' },
  created_at: new Date(now).toISOString(), ...extra,
});
const opened = (sequence: number | null): HandoffEventCursor => ({ teamId: 'team', sequence, armedAt: now });

test('opening and reconnecting consume history without replaying handoff effects', () => {
  let cursor = opened(10);
  assert.equal(observeHandoffEvent(cursor, event(1), true).fresh, null);
  assert.equal(observeHandoffEvent(cursor, event(10), true).fresh, null);
  const fresh = observeHandoffEvent(cursor, event(11), true);
  assert.equal(fresh.fresh?.sequence, 11);
  cursor = fresh.cursor!;
  assert.equal(observeHandoffEvent(cursor, event(11), true).fresh, null);
  const reconnected = opened(14);
  assert.equal(observeHandoffEvent(reconnected, event(12), true).fresh, null);
  assert.equal(observeHandoffEvent(reconnected, event(15, 'job.running'), true).fresh?.kind, 'job.running');
});

test('a source reset uses its time boundary until a new sequence is observed', () => {
  const reset = opened(null);
  const history = observeHandoffEvent(reset, event(50, 'job.queued', { created_at: new Date(now - 1000).toISOString() }), true);
  assert.equal(history.fresh, null);
  assert.equal(history.cursor?.sequence, null);
  const live = observeHandoffEvent(history.cursor, event(51), true);
  assert.equal(live.fresh?.sequence, 51);
  assert.equal(observeHandoffEvent(live.cursor, event(51), true).fresh, null);
});

test('hidden-page and other-team events do not trigger effects; completion is retained beside assignment', () => {
  const foreign = observeHandoffEvent(opened(10), event(20, 'job.queued', { team_id: 'other' }), true);
  assert.equal(foreign.fresh, null);
  assert.equal(foreign.cursor?.sequence, 10);
  const hidden = observeHandoffEvent(opened(10), event(11), false);
  assert.equal(hidden.fresh, null);
  assert.equal(observeHandoffEvent(hidden.cursor, event(11), true).fresh, null);
  const presence = observeHandoffEvent(hidden.cursor, event(12, 'member.presence_changed'), true);
  assert.equal(presence.fresh, null);
  const assigned = event(13);
  const running = event(14, 'job.running');
  assert.deepEqual(retainHandoffEvent(retainHandoffEvent([], assigned), running), [assigned, running]);
  assert.deepEqual(retainHandoffEvent([assigned, running], running), [assigned, running]);
  assert.deepEqual(retainHandoffEvent([assigned], event(1, 'job.queued', { team_id: 'other' })).map(item => item.team_id), ['other']);
});
