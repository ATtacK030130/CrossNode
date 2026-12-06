import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import {
  AssistantOutputStore,
  legacyAssistantOutput,
} from '../packages/coordinator/src/assistant-output-store.ts';

test('legacy prefix preserves code-point boundaries and existing status and truncation semantics', () => {
  const samples = [
    '',
    'A short response. 中文 😀',
    '\uD800',
    '\uDC00',
    'x'.repeat(200_000),
    'x'.repeat(199_999) + '😀tail',
    '😀'.repeat(200_000) + 'tail',
    'x'.repeat(199_999) + '\uD800' + 'tail',
    'x'.repeat(199_999) + '\uDC00' + 'tail',
    'x'.repeat(1_000_000),
  ];
  for (const text of samples) {
    const expected = [...text].slice(0, 200_000).join('');
    const output = legacyAssistantOutput(text, 'running');
    assert.equal(output.messages[0]?.text ?? '', expected);
    assert.equal(output.truncated, expected.length < text.length);
    assert.equal(output.status, 'streaming');
  }
  const failed = legacyAssistantOutput('partial', 'failed', true);
  assert.equal(failed.status, 'interrupted');
  assert.equal(failed.messages[0].status, 'partial');
  assert.equal(failed.truncated, true);
});

test('retained legacy prefixes release large source strings, including already sliced inputs', () => {
  const moduleUrl = new URL('../packages/coordinator/src/assistant-output-store.ts', import.meta.url).href;
  // Use an isolated heap so other tests and source transcript references cannot
  // affect collection. A substring retaining the inputs grows this heap ~40 MB.
  const result = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    import { legacyAssistantOutput } from ${JSON.stringify(moduleUrl)};
    function build(index) {
      const source = 'x'.repeat(10_000_000) + index;
      return legacyAssistantOutput(index % 2 ? source.slice(0, 150_000) : source, 'succeeded');
    }
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const retained = Array.from({ length: 4 }, (_, index) => build(index));
    global.gc();
    console.log(JSON.stringify({
      heapGrowth: process.memoryUsage().heapUsed - before,
      characters: retained.reduce((sum, output) => sum + output.messages[0].text.length, 0),
    }));
  `], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const observation = JSON.parse(result.stdout);
  assert.equal(observation.characters, 700_000);
  assert.ok(observation.heapGrowth < 8_000_000,
    `retaining 700k output characters should not retain 40m source characters (${observation.heapGrowth} heap bytes)`);
});

test('repeated output reads reuse SQL while observing new events, provider changes and corrupt views', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Construction remains valid before the session tables are created.
  const store = new AssistantOutputStore(db);
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);
    INSERT INTO agent_sessions VALUES('s','codex');`);
  const insert = db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)');
  const changeProvider = db.prepare('UPDATE agent_sessions SET provider=? WHERE id=?');
  const corrupt = db.prepare("UPDATE assistant_output_views SET projection_json='{invalid' WHERE session_id=?");
  const totalChanges = db.prepare('SELECT total_changes() AS n');
  insert.run('s', 'message.delta', JSON.stringify({ text: 'First. ' }));
  const prepare = t.mock.method(db, 'prepare');
  const first = store.read('s', 'running', 'First. ');
  // Allow normalization of the persisted projection on its first reread.
  store.read('s', 'running', 'First. ');
  const prepared = prepare.mock.callCount();
  const changes = totalChanges.get()?.n;
  for (let i = 0; i < 20; i++) assert.deepEqual(store.read('s', 'running', 'First. '), first);
  assert.equal(prepare.mock.callCount(), prepared, 'idle polls must not compile SQL again');
  assert.equal(totalChanges.get()?.n, changes, 'idle polls must not rewrite display state');

  first.messages[0].text = 'Caller mutation';
  insert.run('s', 'message.delta', JSON.stringify({ text: 'Second.' }));
  assert.equal(store.read('s', 'running', 'legacy').messages[0].text, 'First. Second.');
  corrupt.run('s');
  assert.equal(store.read('s', 'running', 'legacy').messages[0].text, 'First. Second.');
  changeProvider.run('unsupported', 's');
  assert.equal(store.read('s', 'running', 'legacy').messages[0].text, 'legacy');
  changeProvider.run('claude', 's');
  assert.equal(store.read('s', 'running', 'legacy').messages[0].text, 'First. Second.');
  assert.equal(prepare.mock.callCount(), prepared, 'updates must execute the existing statements');
});
