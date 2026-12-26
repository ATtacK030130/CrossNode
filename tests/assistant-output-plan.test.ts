import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { projectAssistantOutput } from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

function setupDb(t: test.TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  const insertSession = db.prepare('INSERT INTO agent_sessions VALUES(?,?)');
  const insertEvent = db.prepare(
    'INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)',
  );
  return {
    db,
    store: new AssistantOutputStore(db),
    addSession: (id: string, provider: string) => insertSession.run(id, provider),
    emit: (sessionId: string, kind: string, payload: Record<string, unknown>) =>
      insertEvent.run(sessionId, kind, JSON.stringify(payload)),
  };
}

function claudeTodoEvent(
  todos: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
) {
  return {
    native: {
      type: 'assistant',
      session_id: 'claude-s1',
      ...extra,
      message: {
        id: extra.message_id ?? 'msg-1',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tu-todo',
            name: 'TodoWrite',
            input: { todos },
          },
        ],
      },
    },
  };
}

test('Claude TodoWrite materializes before any visible assistant text, updates progressively, ignores subagents, and clears on empty list', (t) => {
  const { db, store, addSession, emit } = setupDb(t);
  addSession('c-plan', 'claude');

  // 1. TodoWrite arrives before any assistant text exists.
  emit(
    'c-plan',
    'native.event',
    claudeTodoEvent([
      { content: 'Inspect files', activeForm: 'Inspecting files', status: 'in_progress' },
      { content: 'Write tests', status: 'pending' },
    ]),
  );

  // Fallback path with non-empty legacyText still returns assistant_output.plan.
  const fallbackWithLegacy = store.read('c-plan', 'running', 'Legacy fallback text');
  assert.deepEqual(fallbackWithLegacy.plan, {
    id: 'plan:1',
    sequence: 1,
    items: [
      { key: 'Inspect files', text: 'Inspect files', activeText: 'Inspecting files', status: 'in_progress' },
      { key: 'Write tests', text: 'Write tests', status: 'pending' },
    ],
  });
  assert.equal(fallbackWithLegacy.messages[0]?.basis, 'legacy');

  // Empty legacyText path also returns assistant_output.plan.
  const withoutText = new AssistantOutputStore(db).read('c-plan', 'running', '');
  assert.deepEqual(withoutText.plan, fallbackWithLegacy.plan);
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('c-plan')?.cache_version,
    13,
  );

  // 2. Subagent TodoWrite with parent_tool_use_id is ignored.
  emit(
    'c-plan',
    'native.event',
    claudeTodoEvent(
      [{ content: 'Subagent internal step', status: 'in_progress' }],
      { parent_tool_use_id: 'toolu_subagent_1', message_id: 'msg-sub' },
    ),
  );
  const afterSubagent = store.read('c-plan', 'running', '');
  assert.deepEqual(afterSubagent.plan, fallbackWithLegacy.plan);

  // 3. Progressive update preserves initial id and sequence while updating items.
  emit(
    'c-plan',
    'native.event',
    claudeTodoEvent(
      [
        { content: 'Inspect files', status: 'completed' },
        { content: 'Write tests', activeForm: 'Writing tests', status: 'in_progress' },
        { content: 'Verify results', status: 'pending' },
      ],
      { message_id: 'msg-2' },
    ),
  );
  const updated = store.read('c-plan', 'running', '');
  assert.deepEqual(updated.plan, {
    id: 'plan:1',
    sequence: 1,
    items: [
      { key: 'Inspect files', text: 'Inspect files', status: 'completed' },
      { key: 'Write tests', text: 'Write tests', activeText: 'Writing tests', status: 'in_progress' },
      { key: 'Verify results', text: 'Verify results', status: 'pending' },
    ],
  });

  // Fresh store instance rehydrates the persisted plan cleanly.
  assert.deepEqual(new AssistantOutputStore(db).read('c-plan', 'running', '').plan, updated.plan);

  // 4. Empty todos clears assistant_output.plan back to undefined.
  emit('c-plan', 'native.event', claudeTodoEvent([], { message_id: 'msg-3' }));
  const cleared = store.read('c-plan', 'running', 'Legacy fallback text');
  assert.equal(cleared.plan, undefined);
  assert.equal(new AssistantOutputStore(db).read('c-plan', 'running', '').plan, undefined);
});

test('Codex turn/plan/updated materializes status mapping and explanation', (t) => {
  const { db, store, addSession, emit } = setupDb(t);
  addSession('codex-plan', 'codex');

  emit('codex-plan', 'native.event', {
    native: {
      method: 'turn/plan/updated',
      params: {
        explanation: 'Breaking the fix into two steps',
        plan: [
          { step: 'Update reducer', status: 'inProgress' },
          { step: 'Run unit tests', status: 'pending' },
        ],
      },
    },
  });

  const first = store.read('codex-plan', 'running', 'Partial legacy');
  assert.deepEqual(first.plan, {
    id: 'plan:1',
    sequence: 1,
    explanation: 'Breaking the fix into two steps',
    items: [
      { key: 'Update reducer', text: 'Update reducer', status: 'in_progress' },
      { key: 'Run unit tests', text: 'Run unit tests', status: 'pending' },
    ],
  });
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('codex-plan')?.cache_version,
    13,
  );

  emit('codex-plan', 'native.event', {
    native: {
      method: 'turn/plan/updated',
      params: {
        explanation: 'All steps finished',
        plan: [
          { step: 'Update reducer', status: 'completed' },
          { step: 'Run unit tests', status: 'completed' },
        ],
      },
    },
  });

  const second = new AssistantOutputStore(db).read('codex-plan', 'running', '');
  assert.deepEqual(second.plan, {
    id: 'plan:1',
    sequence: 1,
    explanation: 'All steps finished',
    items: [
      { key: 'Update reducer', text: 'Update reducer', status: 'completed' },
      { key: 'Run unit tests', text: 'Run unit tests', status: 'completed' },
    ],
  });
});

test('Antigravity session/update plan materializes entries and bumps cache version to 13', (t) => {
  const { db, store, addSession, emit } = setupDb(t);
  addSession('agy-plan', 'antigravity');

  emit('agy-plan', 'session.started', {
    native_session_id: 'agy-s1',
    native: {
      method: 'crossnode/antigravity',
      params: { event: 'session_started', sessionId: 'agy-s1' },
    },
  });
  emit('agy-plan', 'native.event', {
    native: {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-s1',
        update: {
          sessionUpdate: 'plan',
          entries: [
            { content: 'Analyze protocol', status: 'completed' },
            { content: 'Apply patch', status: 'in_progress' },
          ],
        },
      },
    },
  });

  const output = store.read('agy-plan', 'running', '');
  assert.deepEqual(output.plan, {
    id: 'plan:2',
    sequence: 2,
    items: [
      { key: 'Analyze protocol', text: 'Analyze protocol', status: 'completed' },
      { key: 'Apply patch', text: 'Apply patch', status: 'in_progress' },
    ],
  });
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('agy-plan')?.cache_version,
    13,
  );
  assert.deepEqual(new AssistantOutputStore(db).read('agy-plan', 'running', '').plan, output.plan);
});

test('DSH todo/write bumps cache_version to 10 with turn plan, MiniMax/ZCode bump to 14, and stale caches rebuild without mutating session_events', (t) => {
  const { db, store, addSession, emit } = setupDb(t);

  // DSH now projects native todo/write and uses cache_version = 10.
  addSession('dsh-1', 'dsh');
  emit('dsh-1', 'native.event', {
    native: {
      method: 'session.event',
      params: {
        sessionId: 'dsh-s1',
        event: {
          type: 'todo/write',
          data: {
            todos: [
              { content: 'Inspect DSH todo/write', status: 'in_progress' },
              { content: 'Verify UI tray', status: 'pending' },
            ],
          },
        },
      },
    },
  });
  emit('dsh-1', 'message.delta', { text: 'Hello from DSH' });
  const dshOutput = store.read('dsh-1', 'running', 'Hello from DSH');
  assert.deepEqual(dshOutput.plan, {
    id: 'plan:1',
    sequence: 1,
    scope: 'turn',
    items: [
      { key: 'Inspect DSH todo/write', text: 'Inspect DSH todo/write', status: 'in_progress' },
      { key: 'Verify UI tray', text: 'Verify UI tray', status: 'pending' },
    ],
  });
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('dsh-1')?.cache_version,
    10,
  );

  // MiniMax todowrite materializes session plan with cache_version 14.
  addSession('mm-1', 'minimax');
  emit('mm-1', 'native.event', {
    native: {
      method: 'session/update',
      params: {
        sessionId: 'mm-s1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'id:1',
          name: 'todowrite',
          rawInput: {
            todos: [
              { content: 'Step A', status: 'completed' },
              { content: 'Step B', status: 'cancelled' },
              { content: 'Step C', status: 'in_progress' },
            ],
          },
        },
      },
      crossnode: { provider: 'minimax', replay: false },
    },
  });
  const mmOutput = store.read('mm-1', 'running', '');
  assert.equal(mmOutput.plan?.scope, 'session');
  assert.deepEqual(
    mmOutput.plan?.items.map((i) => [i.text, i.status]),
    [
      ['Step A', 'completed'],
      ['Step B', 'skipped'],
      ['Step C', 'in_progress'],
    ],
  );
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('mm-1')?.cache_version,
    14,
  );

  // ZCode TodoWrite materializes session plan with cache_version 14.
  addSession('zc-1', 'zcode');
  emit('zc-1', 'native.event', {
    native: {
      method: 'session/update',
      params: {
        sessionId: 'zc-s1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'zc:1',
          name: 'TodoWrite',
          rawInput: {
            todos: [{ id: '1', content: 'Build ZCode tray', status: 'in_progress' }],
          },
        },
      },
      crossnode: { provider: 'zcode', replay: false },
    },
  });
  const zcOutput = store.read('zc-1', 'running', '');
  assert.equal(zcOutput.plan?.scope, 'session');
  assert.deepEqual(
    zcOutput.plan?.items.map((i) => [i.taskId, i.text, i.status]),
    [['1', 'Build ZCode tray', 'in_progress']],
  );
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('zc-1')?.cache_version,
    14,
  );
});

test('Stale version 10 Claude cache rebuilds to 13 with plan without mutating session_events', (t) => {
  const { db, store, addSession, emit } = setupDb(t);

  // Stale version 10 Claude cache automatically rebuilds to 13 and populates plan.
  addSession('c-stale', 'claude');
  emit(
    'c-stale',
    'native.event',
    claudeTodoEvent([
      { content: 'Step one', status: 'completed' },
      { content: 'Step two', status: 'in_progress' },
    ]),
  );
  emit('c-stale', 'native.event', {
    native: {
      type: 'assistant',
      session_id: 'claude-s1',
      uuid: 'u-reply',
      message: {
        id: 'msg-reply',
        role: 'assistant',
        content: [{ type: 'text', text: 'Working on step two.' }],
      },
    },
  });
  const staleProjection = projectAssistantOutput('claude', undefined, {
    kind: 'native.event',
    event_seq: 3,
    native: {
      type: 'assistant',
      session_id: 'claude-s1',
      uuid: 'u-reply',
      message: {
        id: 'msg-reply',
        role: 'assistant',
        content: [{ type: 'text', text: 'Working on step two.' }],
      },
    },
  });
  delete staleProjection.plan;
  db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run(
    'c-stale',
    'claude',
    10,
    3,
    JSON.stringify(staleProjection),
    0,
  );
  const originalEvents = db.prepare('SELECT * FROM session_events WHERE session_id=? ORDER BY seq').all('c-stale');

  const rebuilt = store.read('c-stale', 'running', 'Working on step two.');
  assert.deepEqual(rebuilt.plan, {
    id: 'plan:1',
    sequence: 1,
    items: [
      { key: 'Step one', text: 'Step one', status: 'completed' },
      { key: 'Step two', text: 'Step two', status: 'in_progress' },
    ],
  });
  assert.equal(rebuilt.messages[0]?.text, 'Working on step two.');
  assert.equal(
    db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('c-stale')?.cache_version,
    13,
  );
  assert.deepEqual(
    db.prepare('SELECT * FROM session_events WHERE session_id=? ORDER BY seq').all('c-stale'),
    originalEvents,
  );
});
