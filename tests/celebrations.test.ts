import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CELEBRATION_TTL_MS,
  queueCelebration,
  resetCelebrations,
  subscribeCelebrations,
  takeCelebration,
} from '../packages/workbench/src/lib-celebrations.ts';

test('a queued celebration waits for its avatar and plays exactly once', () => {
  resetCelebrations();
  queueCelebration(['claude-a'], 'chat-1', 1000);
  assert.equal(takeCelebration('claude-b', 'chat-1', 1001), null);
  assert.ok(takeCelebration('claude-a', 'chat-1', 1001));
  assert.equal(takeCelebration('claude-a', 'chat-1', 1002), null);
});

test('scoped celebrations stay in their conversation; unscoped ones play anywhere', () => {
  resetCelebrations();
  queueCelebration(['claude-a'], 'chat-1', 0);
  assert.equal(takeCelebration('claude-a', 'chat-2', 1), null);
  assert.ok(takeCelebration('claude-a', 'chat-1', 1));
  queueCelebration(['claude-a'], null, 2);
  assert.ok(takeCelebration('claude-a', 'chat-2', 3));
});

test('celebrations expire instead of playing long after the click', () => {
  resetCelebrations();
  queueCelebration(['claude-a'], 'chat-1', 0);
  assert.equal(takeCelebration('claude-a', 'chat-1', CELEBRATION_TTL_MS), null);
});

test('repeat clicks collapse into one pending celebration and notify listeners', () => {
  resetCelebrations();
  let notified = 0;
  const unsubscribe = subscribeCelebrations(() => notified++);
  queueCelebration(['claude-a', 'claude-a'], 'chat-1', 0);
  queueCelebration(['claude-a'], 'chat-1', 10);
  assert.equal(notified, 2);
  assert.ok(takeCelebration('claude-a', 'chat-1', 20));
  assert.equal(takeCelebration('claude-a', 'chat-1', 20), null);
  unsubscribe();
  queueCelebration(['claude-a'], 'chat-1', 30);
  assert.equal(notified, 2);
});
