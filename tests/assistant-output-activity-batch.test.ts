import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { AssistantOutputStore, legacyAssistantOutput } from '../packages/coordinator/src/assistant-output-store.ts';
import { assistantOutputView, projectAssistantOutput } from '../packages/coordinator/src/assistant-output.ts';

type Provider = 'codex' | 'claude' | 'dsh';
const at = '2026-11-01T00:00:00Z';
function image(id: string, completed = true) {
  return { id, status: completed ? 'completed' : 'generating', started_at: at, updated_at: at,
    ...(completed ? { asset: { artifact_id: 'artifact_' + id, asset_url: '/api/v1/attachments/artifact_' + id + '?project_id=p',
      mime_type: 'image/png', bytes: 100 } } : {}) };
}
function fixture(t: TestContext, provider: Provider, receipt = 10) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY,session_id TEXT,kind TEXT,payload_json TEXT);
    CREATE INDEX events_session_seq ON session_events(session_id,seq);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('s', provider);
  const store = new AssistantOutputStore(db);
  // This suite exercises current-cache batching, not migration from an old cache schema.
  // Let the real store write its current header before supplying retained projection data.
  db.prepare('INSERT INTO session_events VALUES(?,?,?,?)').run(1, 's', 'session.activity', '{}');
  store.read('s', 'running', '');
  db.prepare('DELETE FROM session_events WHERE seq=1').run();
  const initial = projectAssistantOutput(provider, {
    version: 1, projection_version: 1, provider, event_seq: receipt, sequence: 0,
    messages: Array.from({ length: 30 }, (_, i) => ({ id: 'cached:' + i, text: 'Retained 中文🙂 ' + i,
      channel: 'unclassified', basis: 'sequence', status: 'complete' })),
    images: Array.from({ length: 8 }, (_, i) => image('old' + i)),
    active_id: 'cached:29', final_message_id: null, status: 'streaming', truncated: false, retired_ids: [],
  }, {});
  db.prepare('UPDATE assistant_output_views SET event_cursor=?,projection_json=?,incomplete=0 WHERE session_id=?')
    .run(10, JSON.stringify(initial), 's');
  const insert = db.prepare('INSERT INTO session_events VALUES(?,?,?,?)');
  const rows: Array<{ seq: number; kind: string; payload: string }> = [];
  let sequence = 10;
  const emit = (kind: string, payload: unknown, raw = false) => {
    sequence += 2; // Cursor gaps are legitimate when other sessions share the event table.
    const encoded = raw ? String(payload) : JSON.stringify(payload);
    rows.push({ seq: sequence, kind, payload: encoded });
    insert.run(sequence, 's', kind, encoded);
  };
  const reference = () => {
    let projected = projectAssistantOutput(provider, JSON.parse(JSON.stringify(initial)), {});
    for (const row of rows) {
      try {
        projected = projectAssistantOutput(provider, projected, { ...JSON.parse(row.payload), kind: row.kind, event_seq: row.seq });
      } catch { /* Match the pre-existing malformed-event fallback boundary. */ }
    }
    return projected;
  };
  const cached = () => db.prepare('SELECT * FROM assistant_output_views WHERE session_id=?').get('s')!;
  return { db, store, emit, reference, cached, rows };
}

test('activity coalescing matches ordered event projection for all providers, including native-bearing and late image events', t => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const f = fixture(t, provider);
    for (let i = 0; i < 128; i++) f.emit('session.activity', { phase: 'thinking', text: 'ignored metadata', status: 'failed', image: image('ignored') });
    const native = provider === 'codex'
      ? { method: 'item/completed', params: { threadId: 't', turnId: 'u', item: { type: 'agentMessage', id: 'native-message', text: 'Native-bearing activity stays visible.' } } }
      : provider === 'dsh'
        ? { method: 'session.event', params: { sessionId: 's', event: { type: 'tool/call', data: { turn: 1 } } } }
        : { type: 'assistant', message: { id: 'metadata', content: [{ type: 'text', text: 'ignored by this kind' }] } };
    f.emit('session.activity', { native });
    f.emit('message.delta', { text: 'Valid Unicode 🙂中\uD800' });
    f.emit('image.updated', { image: image('late', false) });
    for (let i = 0; i < 31; i++) f.emit('session.activity', { phase: 'responding' });
    f.emit('session.cancelled', {});
    f.emit('session.activity', { native: null });
    for (let i = 0; i < 20; i++) f.emit('session.activity', {});
    f.emit('image.updated', { image: image('late') });
    f.emit('session.activity', {});
    const expected = f.reference();
    const actual = f.store.read('s', 'running', 'retained legacy');
    assert.deepEqual(actual, assistantOutputView(expected), provider);
    assert.deepEqual(JSON.parse(String(f.cached().projection_json)), expected, provider + ' full persisted state');
    assert.equal(f.cached().event_cursor, f.rows.at(-1)!.seq);
    if (provider === 'codex') assert.ok(actual.messages.some(message => message.text === 'Native-bearing activity stays visible.'));
    actual.messages[0].text = 'caller mutation';
    actual.images![0].asset!.asset_url = '/caller-mutation';
    assert.deepEqual(new AssistantOutputStore(f.db).read('s', 'running', 'retained legacy'), assistantOutputView(expected));
  }
});

test('coalesced receipts preserve stale-event rejection and malformed JSON fallback', t => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const f = fixture(t, provider, 100);
    for (let i = 0; i < 40; i++) f.emit('session.activity', {});
    f.emit('message.delta', { text: 'stale text must not appear' });
    f.emit('session.activity', '{invalid json', true);
    for (let i = 0; i < 10; i++) f.emit('session.activity', {});
    f.emit('message.delta', { text: 'New text after the receipt.' });
    f.emit('session.activity', {});
    const expected = f.reference();
    const actual = f.store.read('s', 'running', 'Complete retained legacy text');
    assert.deepEqual(actual, { ...legacyAssistantOutput('Complete retained legacy text', 'running'), images: assistantOutputView(expected).images });
    assert.deepEqual(JSON.parse(String(f.cached().projection_json)), expected);
    assert.equal(f.cached().incomplete, 1);
    assert.ok(!expected.messages.some(message => message.text.includes('stale text')));
    assert.ok(expected.messages.some(message => message.text.includes('New text')));
  }
});

test('a full metadata page validates retained images per batch instead of once per event', t => {
  const f = fixture(t, 'codex');
  for (let i = 0; i < 4096; i++) f.emit('session.activity', { phase: 'thinking' });
  const decode = t.mock.method(globalThis, 'decodeURIComponent');
  const output = f.store.read('s', 'running', '');
  assert.equal(output.messages.length, 30);
  assert.equal(output.images?.length, 8);
  assert.equal(f.cached().event_cursor, f.rows.at(-1)!.seq);
  assert.ok(decode.mock.callCount() <= 8 * 4,
    'retained image validation must not multiply by 4096 metadata receipts');
});
