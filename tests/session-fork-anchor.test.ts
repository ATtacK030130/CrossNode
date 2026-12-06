import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { sessionForkAnchor } from '../packages/coordinator/src/session-fork.ts';
import { promptSha256 } from '../packages/agent-host/src/native-fork.ts';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE session_events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, payload_json TEXT NOT NULL)',
  );
  return db;
}

function record(
  db: DatabaseSync,
  sessionId: string,
  seq: number,
  messageId: string,
  promptHash: string,
  nativeSessionId = 'native-source',
) {
  db.prepare('INSERT INTO session_events VALUES (?,?,?)').run(
    sessionId,
    seq,
    JSON.stringify({
      native: {
        method: 'crossnode/promptAnchor',
        params: {
          provider: 'claude',
          native_session_id: nativeSessionId,
          message_id: messageId,
          prompt_sha256: promptHash,
        },
      },
    }),
  );
}

test('a unique recorded Claude anchor survives attachment-context hash drift', () => {
  const db = fixture();
  record(db, 'session-1', 1, 'message-1', promptSha256('prompt plus attachment context'));
  const anchor = sessionForkAnchor(
    db,
    'session-1',
    'claude',
    'native-source',
    'prompt reconstructed after editing',
  );
  assert.deepEqual(anchor, {
    source_native_session_id: 'native-source',
    before_message_id: 'message-1',
  });
  db.close();
});

test('an exact prompt hash still wins when several anchors exist', () => {
  const db = fixture();
  record(db, 'session-1', 1, 'message-old', promptSha256('old prompt'));
  record(db, 'session-1', 2, 'message-current', promptSha256('current prompt'));
  const anchor = sessionForkAnchor(db, 'session-1', 'claude', 'native-source', 'current prompt');
  assert.deepEqual(anchor, {
    source_native_session_id: 'native-source',
    before_message_id: 'message-current',
  });
  db.close();
});

test('multiple unmatched anchors stay ambiguous instead of forking the wrong prompt', () => {
  const db = fixture();
  record(db, 'session-1', 1, 'message-old', promptSha256('old prompt'));
  record(db, 'session-1', 2, 'message-new', promptSha256('new prompt'));
  assert.equal(
    sessionForkAnchor(db, 'session-1', 'claude', 'native-source', 'edited with different context'),
    null,
  );
  db.close();
});

test('after-turn forks carry the same exact provider anchor without changing legacy before cuts', () => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const db = fixture();
    const detail = provider === 'codex' ? { turn_id: 'turn-1' }
      : provider === 'claude' ? { message_id: 'message-1' } : { event_sequence: 42 };
    db.prepare('INSERT INTO session_events VALUES (?,?,?)').run('source', 1, JSON.stringify({ native: {
      method: 'crossnode/promptAnchor', params: { provider, native_session_id: 'native-source',
        prompt_sha256: promptSha256('original input'), ...detail },
    } }));
    const before = sessionForkAnchor(db, 'source', provider, 'native-source', 'original input');
    assert.ok(before);
    assert.equal(Object.hasOwn(before, 'boundary'), false, 'old receipts retain their exact shape');
    const after = sessionForkAnchor(db, 'source', provider, 'native-source', 'original input', 'after');
    assert.deepEqual(after, { ...before, boundary: 'after' });
    db.close();
  }
});

test('after-turn anchors preserve the old Codex event and Claude hash recovery routes', () => {
  const db = fixture();
  db.prepare('INSERT INTO session_events VALUES (?,?,?)').run('codex-source', 1, JSON.stringify({ native: {
    method: 'turn/started', params: { threadId: 'native-source', turn: { id: 'turn-a' } },
  } }));
  assert.deepEqual(sessionForkAnchor(db, 'codex-source', 'codex', 'native-source', 'input', 'after'), {
    source_native_session_id: 'native-source', before_turn_id: 'turn-a', boundary: 'after',
  });
  assert.deepEqual(sessionForkAnchor(db, 'old-claude', 'claude', 'native-source', 'input', 'after'), {
    source_native_session_id: 'native-source', expected_prompt_sha256: promptSha256('input'), boundary: 'after',
  });
  db.close();
});
