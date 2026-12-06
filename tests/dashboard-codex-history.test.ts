import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CodexSpeedHistory } from '../packages/coordinator/src/dashboard-codex-history.ts';

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const history = new CodexSpeedHistory(db);
  assert.equal(history.recover('local', 'native', 'gpt-model'), undefined, 'old schemas need not have an events table');
  db.exec("CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT,created_at TEXT)");
  const startedAt = Date.UTC(2026, 11, 4);
  let time = startedAt;
  const insert = db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)');
  const event = (method: string, params: Record<string, unknown>, kind = 'native.event') =>
    insert.run('local', kind, JSON.stringify({ native: { method, params: {
      threadId: 'native', turnId: 'turn', ...params,
    } } }), new Date(time += 1000).toISOString());
  const start = () => event('turn/started', { turn: { id: 'turn' } });
  const item = (id: string, duration?: number) => {
    event('item/started', { item: { id, type: 'agentMessage', ...(duration && { startedAtMs: time }) } });
    for (let n = 0; n < 2; n++)
      event('item/agentMessage/delta', { itemId: id, delta: 'private text' }, 'message.delta');
    event('item/completed', { item: { id, type: 'agentMessage', text: 'private text',
      ...(duration && { completedAtMs: time - 3000 + duration }),
    } });
  };
  const usage = (outputTokens: number, reasoningOutputTokens: number, totalOutput: number) =>
    event('thread/tokenUsage/updated', { tokenUsage: {
      last: { outputTokens, reasoningOutputTokens }, total: { outputTokens: totalOutput },
    } });
  const finish = (status = 'completed') =>
    event('turn/completed', { turn: { id: 'turn', status, items: [] } }, 'turn.finished');
  return { history, start, item, usage, finish, event, recover: () => history.recover('local', 'native', 'gpt-model') };
}

test('history recovers a weighted turn with native timestamps and ignores tool replies, duplicates and other threads', t => {
  const f = fixture(t);
  f.start();
  f.item('first', 1000);
  f.usage(70, 20, 70);
  f.event('item/tool/call', { callId: 'tool', arguments: { secret: 'not read' } }, 'tool.requested');
  f.usage(55, 5, 125);
  f.item('second', 2000);
  f.usage(70, 20, 70);
  f.usage(110, 30, 235);
  f.event('model/rerouted', { toModel: 'other', threadId: 'child' });
  f.finish();

  const speed = f.recover();
  assert.equal(speed?.value.tokens_per_second, 130 / 3);
  assert.equal(speed?.value.output_tokens, 130);
  assert.equal(speed?.value.duration_ms, 3000);
  assert.deepEqual(speed?.value.samples?.map(row => row.tokens_per_second), [50, 40]);
  assert.equal(speed?.value.phase, 'complete');
  assert.doesNotMatch(JSON.stringify(speed), /private text|secret|not read/);
  assert.strictEqual(f.recover(), speed, 'same session evidence reuses the memoized repair');
  assert.equal(f.history.recover('local', 'unknown', 'gpt-model'), undefined);
});

test('the cache accepts late usage, but receipt time alone cannot recover a historical rate', t => {
  const f = fixture(t);
  f.start();
  f.item('text', 1000);
  f.finish();
  assert.equal(f.recover(), undefined);
  f.usage(70, 20, 70);
  assert.equal(f.recover()?.value.tokens_per_second, 50);

  const legacy = fixture(t);
  legacy.start();
  legacy.item('no timestamps');
  legacy.usage(70, 20, 70);
  legacy.finish();
  assert.equal(legacy.recover(), undefined);
});

test('recovery rejects an interrupted or mismatched-model measurement', t => {
  const interrupted = fixture(t);
  interrupted.start();
  interrupted.item('text', 1000);
  interrupted.usage(70, 20, 70);
  interrupted.finish('interrupted');
  assert.equal(interrupted.recover(), undefined);

  const rerouted = fixture(t);
  rerouted.start();
  rerouted.event('model/rerouted', { toModel: 'gpt-other' });
  rerouted.item('text', 1000);
  rerouted.usage(70, 20, 70);
  rerouted.finish();
  assert.equal(rerouted.recover(), undefined);
});

test('an unsupported events schema cannot fail a dashboard read', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE session_events (seq INTEGER, session_id TEXT); INSERT INTO session_events VALUES(1,'local');");
  const history = new CodexSpeedHistory(db);
  assert.equal(history.recover('local', 'native', undefined), undefined);
  assert.equal(history.recover('local', 'native', undefined), undefined);
});
