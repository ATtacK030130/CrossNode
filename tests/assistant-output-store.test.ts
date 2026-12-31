import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s', 'dsh');
  const store = new AssistantOutputStore(db);
  const emit = (kind: string, payload: unknown) => db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
  ).run('s', kind, JSON.stringify(payload));
  const message = (step: number, text: string, tool = false) => emit('message.delta', {
    text, native: { method: 'session.event', params: { sessionId: 'native', event: {
      type: 'assistant/message', data: { turn: 1, step,
        message: { id: 'm' + step, role: 'assistant', content: [
          { type: 'reasoning', text: 'PRIVATE_REASONING' }, { type: 'text', text },
          ...(tool ? [{ type: 'tool-call', id: 'tool' + step, name: 'read' }] : []),
        ] },
        stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: tool ? 'tool-calls' : 'stop' } } }],
      },
    } } },
  });
  const finish = () => {
    emit('native.event', { native: { method: 'session.event', params: { sessionId: 'native', event: {
      type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } },
    } } } });
    emit('turn.finished', { status: 'completed', native: { method: 'crossnode/turnFinished',
      params: { session_id: 'native', status: 'completed', reason: 'completed' } } });
  };
  return { db, store, emit, message, finish };
}

test('historical event replay separates progress without changing the retained transcript', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.message(1, 'Inspecting the workspace.', true);
  f.message(2, 'The requested change is ready.');
  f.finish();
  const original = 'Inspecting the workspace.The requested change is ready.';
  const output = f.store.read('s', 'succeeded', original);
  assert.equal(output.messages.find((m) => m.channel === 'progress')?.text, 'Inspecting the workspace.');
  assert.equal(output.messages.find((m) => m.id === output.final_message_id)?.text, 'The requested change is ready.');
  assert.equal(output.status, 'completed');
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_REASONING/);
  const cached = f.db.prepare('SELECT projection_json FROM assistant_output_views').get()?.projection_json;
  const reopened = new AssistantOutputStore(f.db).read('s', 'succeeded', original);
  assert.deepEqual(reopened, output);
  assert.equal(f.db.prepare('SELECT projection_json FROM assistant_output_views').get()?.projection_json, cached);
  assert.equal(f.db.prepare('SELECT count(*) n FROM session_events').get()?.n, 4);
});

test('incremental reads reconcile new messages and preserve explicit interrupted output', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.message(1, 'Working on the file.', true);
  const first = f.store.read('s', 'running', 'Working on the file.');
  assert.equal(first.final_message_id, null);
  f.message(2, 'A partial explanation.');
  f.emit('session.cancelled', {});
  const stopped = f.store.read('s', 'cancelled', 'Working on the file.A partial explanation.');
  assert.equal(stopped.final_message_id, null);
  assert.equal(stopped.status, 'interrupted');
  assert.ok(stopped.messages.some((m) => m.text === 'A partial explanation.'));
  assert.equal(stopped.messages.filter((m) => m.text === 'Working on the file.').length, 1);
});

test('old records without events remain unclassified and visible', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  const output = f.store.read('s', 'succeeded', 'Historical text without event boundaries.');
  assert.equal(output.messages[0].channel, 'unclassified');
  assert.equal(output.messages[0].basis, 'legacy');
  assert.equal(output.final_message_id, null);
  assert.equal(output.messages[0].text, 'Historical text without event boundaries.');
});

test('bounded historical replay advertises a refresh until the terminal event is reached', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  for (let i = 0; i < 4096; i++) f.emit('session.activity', { phase: 'thinking' });
  f.message(1, 'Complete response.'); f.finish();
  const first = f.store.read('s', 'succeeded', 'Complete response.');
  assert.equal(first.rebuilding, true);
  assert.equal(first.final_message_id, null);
  const next = f.store.read('s', 'succeeded', 'Complete response.');
  assert.notEqual(next.rebuilding, true);
  assert.equal(next.messages.find((m) => m.id === next.final_message_id)?.text, 'Complete response.');
});

test('a full output page streams without materializing payloads or requesting a phantom next page', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.message(1, 'Exactly one page.');
  const append = f.db.prepare("INSERT INTO session_events(session_id,kind,payload_json) VALUES('s','session.activity','{}')");
  for (let i = 1; i < 4096; i++) append.run();
  const all = t.mock.method(StatementSync.prototype, 'all');
  const output = f.store.read('s', 'running', '');
  assert.equal(all.mock.calls.some(call =>
    call.this instanceof StatementSync && call.this.sourceSQL.includes('session_events')), false);
  assert.notEqual(output.rebuilding, true);
  assert.equal(output.messages[0]?.text, 'Exactly one page.');
  assert.equal(f.store.cursor('s'), 4096);
});

test('malformed lookahead stays on the next page and a reopened store consumes it exactly once', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.message(1, 'Only the retained part.');
  const append = f.db.prepare("INSERT INTO session_events(session_id,kind,payload_json) VALUES('s','session.activity',?)");
  for (let i = 1; i < 4096; i++) append.run('{}');
  append.run('{invalid');
  const checkpoint = f.db.prepare('SELECT event_cursor,incomplete FROM assistant_output_views');
  assert.equal(f.store.read('s', 'running', '').rebuilding, true);
  assert.deepEqual({ ...checkpoint.get() }, { event_cursor: 4096, incomplete: 0 });
  const next = new AssistantOutputStore(f.db).read('s', 'running', 'Retained fallback.');
  assert.notEqual(next.rebuilding, true);
  assert.equal(next.messages[0]?.text, 'Retained fallback.');
  assert.deepEqual({ ...checkpoint.get() }, { event_cursor: 4097, incomplete: 1 });
});

test('only pure delta batches defer live checkpoints, including across idle polls', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  t.mock.method(performance, 'now', () => 1000);
  const cursor = () => f.db.prepare('SELECT event_cursor FROM assistant_output_views').get()?.event_cursor;
  const read = () => f.store.read('s', 'running', '').messages[0]?.text;
  f.emit('message.delta', { text: 'A' });
  assert.equal(read(), 'A');
  f.emit('stream.event', {});
  f.emit('reasoning.delta', {});
  f.emit('message.delta', { text: 'B' });
  assert.equal(read(), 'AB');
  assert.equal(read(), 'AB');
  assert.equal(cursor(), 1);
  assert.equal(f.store.cursor('s'), 4);
  f.emit('session.activity', { phase: 'thinking' });
  f.emit('message.delta', { text: 'C' });
  assert.equal(read(), 'ABC');
  assert.equal(cursor(), 6);
  assert.equal(new AssistantOutputStore(f.db).read('s', 'running', '').messages[0]?.text, 'ABC');
});

test('malformed historical events keep the fallback across cache reopen', (t) => {
  const f = fixture(); t.after(() => f.db.close());
  f.db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run('s', 'native.event', '{invalid');
  f.message(1, 'Only the retained part.'); f.finish();
  const text = 'Earlier missing context. Only the retained part.';
  for (const store of [f.store, new AssistantOutputStore(f.db)]) {
    const output = store.read('s', 'succeeded', text);
    assert.equal(output.final_message_id, null);
    assert.equal(output.messages[0].text, text);
    assert.equal(output.messages[0].basis, 'legacy');
  }
});

test('Claude store never flaps to legacy original reply across tool_use snapshots and rebuilds stale v9 caches', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('c1', 'claude');
  const store = new AssistantOutputStore(db);
  const emit = (kind: string, native: unknown) =>
    db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
      .run('c1', kind, JSON.stringify({ kind, native }));

  emit('stream.event', { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', role: 'assistant' } } });
  emit('stream.event', { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
  emit('native.event', { type: 'assistant', uuid: 'u1', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: 'p' }] } });
  emit('stream.event', { type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } });
  emit('stream.event', { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '先检查代码。' } } });
  emit('native.event', { type: 'assistant', uuid: 'u2', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '先检查代码。' }] } });
  const beforeTool = store.read('c1', 'running', '先检查代码。');
  assert.deepEqual(beforeTool.messages.map((m) => [m.text, m.basis]), [['先检查代码。', 'sequence']]);

  emit('stream.event', { type: 'stream_event', event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'Read' } } });
  emit('native.event', { type: 'assistant', uuid: 'u3', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] } });
  const afterTool = store.read('c1', 'running', '先检查代码。');
  assert.deepEqual(afterTool.messages.map((m) => [m.text, m.channel, m.basis]), [['先检查代码。', 'progress', 'protocol']]);
  assert.equal(afterTool.messages.some((m) => m.basis === 'legacy'), false);

  // A stale v9 cache whose message text was wiped to empty rebuilds cleanly to v10.
  db.prepare('UPDATE assistant_output_views SET cache_version=9, projection_json=? WHERE session_id=?').run(
    JSON.stringify({
      version: 1, projection_version: 1, provider: 'claude',
      messages: [{ id: 'claude-stream:1', native_id: 'm1', text: '', characters: 0, channel: 'progress', status: 'complete', basis: 'protocol', has_tools: true }],
      final_message_id: null, status: 'streaming', truncated: false, sequence: 1, event_seq: 8, active_id: 'claude-stream:1', terminated: false, retired_ids: [],
    }),
    'c1',
  );
  const rebuilt = new AssistantOutputStore(db).read('c1', 'running', '先检查代码。');
  assert.deepEqual(rebuilt.messages.map((m) => [m.text, m.channel, m.basis]), [['先检查代码。', 'progress', 'protocol']]);
  assert.equal(db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('c1')?.cache_version, 13);
});

test('Antigravity whitespace-only confirmed turn stays completed instead of falling back to unknown legacy output', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('a1', 'antigravity');
  const store = new AssistantOutputStore(db);
  const emit = (kind: string, payload: unknown) =>
    db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)')
      .run('a1', kind, JSON.stringify(payload));

  emit('session.started', {
    native_session_id: 'agy-1',
    native: { method: 'crossnode/antigravity', params: { event: 'session_started', sessionId: 'agy-1' } },
  });
  emit('message.delta', {
    text: '\n',
    native: {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n' } },
      },
      crossnode: { provider: 'antigravity', replay: false },
    },
  });
  emit('turn.finished', {
    status: 'completed',
    native_session_id: 'agy-1',
    native: {
      method: 'crossnode/antigravity',
      params: { event: 'turn_finished', sessionId: 'agy-1', status: 'completed', stopReason: 'end_turn' },
    },
  });

  const output = store.read('a1', 'succeeded', '\n');
  assert.equal(output.status, 'completed');
  assert.equal(output.final_message_id, null);
  assert.equal(output.messages.some((m) => m.basis === 'legacy'), false);
});
