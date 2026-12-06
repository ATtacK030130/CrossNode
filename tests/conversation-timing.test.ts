import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ConversationTimings } from '../packages/coordinator/src/conversation-timing.ts';

const at = (milliseconds: number) => new Date(Date.UTC(2026, 9, 26) + milliseconds).toISOString();
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT)');
  return { db, timings: new ConversationTimings(db) };
}

test('Response time freezes at the terminal model event while cleanup remains busy, including after reopening timing storage', () => {
  const { db, timings } = fixture();
  try {
    timings.observe('turn', 'session.queued', {}, false, at(100));
    timings.observe('turn', 'session.preparing', {}, false, at(1500));
    timings.observe('turn', 'message.delta', { text: 'hello' }, true, at(1900));
    timings.observe('turn', 'turn.finished', { status: 'completed' }, true, at(3000));
    const pending = timings.get('turn', at(0), 'running', at(3000), true, at(9000));
    assert.equal(pending.elapsed_ms, 3000);
    assert.equal(pending.queue_ms, 1400);
    assert.equal(pending.first_response_ms, 1900);
    assert.equal(pending.cleanup_pending, true);
    assert.equal(pending.response_status, 'completed');
    assert.equal(pending.finished_at, null);
    assert.deepEqual(new ConversationTimings(db).get('turn', at(0), 'running', at(3000), true, at(10000)), pending);
    timings.observe('turn', 'session.cleaned_up', {}, false, at(11000));
    const ended = timings.get('turn', at(0), 'succeeded', at(11000), false, at(20000));
    assert.equal(ended.elapsed_ms, 3000);
    assert.equal(ended.finished_at, at(11000));
    assert.equal(ended.cleanup_pending, false);
  } finally { db.close(); }
});

test('A live queue has elapsed wait time but unknown recovered output has no fabricated completed duration', () => {
  const { db, timings } = fixture();
  try {
    timings.observe('queued', 'session.queued', {}, false, at(500));
    const queued = timings.get('queued', at(0), 'accepted', at(500), true, at(60000));
    assert.equal(queued.queue_ms, 59500);
    assert.equal(queued.elapsed_ms, 60000);
    assert.equal(queued.first_response_ms, null);
    const unknown = timings.get('recovered', at(0), 'unknown', at(4000), false, at(10000));
    assert.equal(unknown.elapsed_ms, null);
    assert.equal(unknown.finished_at, null);
    assert.equal(unknown.response_completed_at, null);
    const failed = timings.get('rejected', at(0), 'failed', at(800), false, at(10000));
    assert.equal(failed.elapsed_ms, 800);
    assert.equal(failed.response_status, null);
    assert.equal(failed.cleanup_pending, false);
  } finally { db.close(); }
});

test('Historical event backfill preserves first visible text, cancellation and terminal timestamps', () => {
  const { db, timings } = fixture();
  try {
    const insert = db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)');
    insert.run('old', 'session.preparing', '{}', at(500));
    insert.run('old', 'message.delta', JSON.stringify({ text: '' }), at(600));
    insert.run('old', 'message.delta', JSON.stringify({ text: 'old reply' }), at(700));
    insert.run('old', 'turn.finished', JSON.stringify({ status: 'cancelled' }), at(1000));
    const old = timings.get('old', at(0), 'cancelled', at(1200), false, at(9999));
    assert.equal(old.elapsed_ms, 1000);
    assert.equal(old.first_response_ms, 700);
    assert.equal(old.response_status, 'cancelled');
    assert.equal(old.response_completed_at, at(1000));
    assert.equal(old.finished_at, at(1200));
    // Invalid terminal states and wall-clock rollback cannot yield false success or negative times.
    timings.observe('invalid', 'turn.finished', { status: 'mystery' }, false, at(500));
    assert.equal(timings.get('invalid', at(2000), 'unknown', at(1000), false).elapsed_ms, null);
    timings.observe('failed', 'turn.finished', { status: 'failed' }, false, at(500));
    assert.equal(timings.get('failed', at(2000), 'failed', at(1000), false).elapsed_ms, 0);
    assert.equal(timings.get('failed', at(2000), 'failed', at(1000), false).response_status, 'failed');
  } finally { db.close(); }
});
