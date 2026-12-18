import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import {
  assistantOutputView,
  projectAssistantOutput,
  type AssistantOutputProjection,
} from '../packages/coordinator/src/assistant-output.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';
import {
  replyTimelineParts,
  type Interjection,
} from '../packages/workbench/src/lib-interjection-transcript.ts';
import { timelineSegments } from '../packages/workbench/src/lib-turn-timeline.ts';
import {
  asyncQuestionsToUserQuestions,
  formatAsyncQuestionReply,
} from '../packages/workbench/src/lib-user-questions.ts';

function codexEvent(native: Record<string, any>, seq?: number) {
  return {
    ...normalizeCodexEvent(native),
    native,
    ...(seq === undefined ? {} : { event_seq: seq }),
  };
}

test('Codex request_user_input_async preserves delivery and structured questions without hijacking final_message_id', () => {
  const questionText =
    '“顶级期刊”你希望按哪种标准筛选？\n- 中科院一区，优先 Top 期刊\n- 仅 CCF A 类期刊';
  const questions = [
    {
      title: '“顶级期刊”你希望按哪种标准筛选？',
      options: ['中科院一区，优先 Top 期刊', '仅 CCF A 类期刊'],
    },
  ];
  const events = [
    codexEvent(
      {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: { type: 'agentMessage', id: 'msg-1', text: '我会按要求重筛。', phase: 'commentary' },
        },
      },
      10,
    ),
    codexEvent(
      {
        method: 'item/started',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: {
            type: 'agentMessage',
            id: 'call-async-q',
            text: questionText,
            phase: 'final_answer',
            delivery: 'async',
            questions,
          },
        },
      },
      11,
    ),
    codexEvent(
      {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: {
            type: 'agentMessage',
            id: 'call-async-q',
            text: questionText,
            phase: 'final_answer',
            delivery: 'async',
            questions,
          },
        },
      },
      12,
    ),
    codexEvent(
      {
        method: 'item/started',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: { type: 'webSearch', id: 'ws-1', query: 'DFER' },
        },
      },
      13,
    ),
    codexEvent(
      {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: { type: 'agentMessage', id: 'msg-final', text: '整理完毕。', phase: 'final_answer' },
        },
      },
      14,
    ),
    codexEvent(
      {
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
      },
      15,
    ),
  ];

  const state = events.reduce<AssistantOutputProjection>(
    (acc, entry) => projectAssistantOutput('codex', acc, entry),
    projectAssistantOutput('codex', undefined, {}),
  );
  const view = assistantOutputView(state);
  const asyncMsg = view.messages.find((m) => m.id === 'codex:call-async-q');
  assert.ok(asyncMsg);
  assert.equal(asyncMsg.delivery, 'async');
  assert.deepEqual(asyncMsg.questions, questions);
  assert.equal(view.final_message_id, 'codex:msg-final');

  // Restoring from cached projection preserves delivery and questions.
  const restored = assistantOutputView(projectAssistantOutput('codex', JSON.parse(JSON.stringify(state)), {}));
  assert.deepEqual(restored.messages.find((m) => m.id === 'codex:call-async-q')?.questions, questions);
  assert.equal(restored.messages.find((m) => m.id === 'codex:call-async-q')?.delivery, 'async');
});

test('AssistantOutputStore rebuilds stale Codex v11 caches to surface async questions', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('codex-s1', 'codex');

  const store = new AssistantOutputStore(db);
  // Seed a stale v11 cache row missing `questions` and `delivery`.
  db.prepare(
    'INSERT INTO assistant_output_views(session_id,provider,cache_version,event_cursor,projection_json,incomplete) VALUES(?,?,?,?,?,0)',
  ).run(
    'codex-s1',
    'codex',
    11,
    1,
    JSON.stringify({
      version: 1,
      provider: 'codex',
      messages: [
        {
          id: 'codex:call-q1',
          text: 'Choose\n- A\n- B',
          characters: 14,
          channel: 'answer',
          status: 'complete',
          basis: 'protocol',
        },
      ],
      final_message_id: null,
      status: 'streaming',
      truncated: false,
    }),
  );

  db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run(
    'codex-s1',
    'native.event',
    JSON.stringify({
      kind: 'native.event',
      native: {
        method: 'item/completed',
        params: {
          threadId: 'th',
          turnId: 'tu',
          item: {
            type: 'agentMessage',
            id: 'call-q1',
            text: 'Choose\n- A\n- B',
            phase: 'final_answer',
            delivery: 'async',
            questions: [{ title: 'Choose', options: ['A', 'B'] }],
          },
        },
      },
    }),
  );

  const output = store.read('codex-s1', 'running', 'Choose\n- A\n- B');
  assert.equal(output.messages[0]?.delivery, 'async');
  assert.deepEqual(output.messages[0]?.questions, [{ title: 'Choose', options: ['A', 'B'] }]);

  const reopened = new AssistantOutputStore(db).read('codex-s1', 'running', 'Choose\n- A\n- B');
  assert.deepEqual(reopened, output);
});

test('timeline keeps async questions out of progress styling and preserves position before steer reply', () => {
  const output = {
    version: 1 as const,
    messages: [
      {
        id: 'codex:call-q1',
        text: 'Pick one\n- Opt A\n- Opt B',
        channel: 'progress' as const,
        status: 'complete' as const,
        basis: 'protocol' as const,
        event_sequence: 10,
        delivery: 'async' as const,
        questions: [{ title: 'Pick one', options: ['Opt A', 'Opt B'] }],
      },
      {
        id: 'codex:msg-2',
        text: '收到，继续处理。',
        channel: 'progress' as const,
        status: 'complete' as const,
        basis: 'protocol' as const,
        event_sequence: 20,
      },
    ],
    input_anchors: [
      { id: 'user-msg-2', message_id: 'codex:call-q1', offset: 24, event_sequence: 15 },
    ],
    final_message_id: null,
    status: 'streaming' as const,
    truncated: false,
  };
  const steer = {
    id: 'ij-1',
    native_message_id: 'user-msg-2',
    text: 'Opt B',
    status: 'accepted',
    delivery: 'current_turn',
    target_session_id: 's1',
    delivered_session_id: 's1',
    created_at: '2026-12-14T11:34:00Z',
  } as Interjection;

  const parts = replyTimelineParts({
    text: 'Pick one\n- Opt A\n- Opt B\n\n收到，继续处理。',
    output,
    items: [steer],
    sessionId: 's1',
  });
  const segments = timelineSegments(parts, [], null);
  assert.deepEqual(
    segments.map((s) => (s.kind === 'message' ? `${s.message.id}:progress=${s.progress}` : s.kind)),
    ['codex:call-q1:progress=false', 'input', 'codex:msg-2:progress=true'],
  );
  const first = segments[0];
  assert.equal(first.kind, 'message');
  if (first.kind === 'message') {
    assert.deepEqual(first.message.questions, [{ title: 'Pick one', options: ['Opt A', 'Opt B'] }]);
  }
});

test('async question helpers format single and multi-question replies cleanly', () => {
  const single = [{ title: '选择期刊标准', options: ['中科院一区', 'CCF A'] }];
  const singleQs = asyncQuestionsToUserQuestions(single);
  assert.equal(singleQs.length, 1);
  assert.equal(singleQs[0].allow_custom, true);
  assert.equal(
    formatAsyncQuestionReply(single, {
      '0': { selected: ['CCF A'], custom: '', customSelected: false },
    }),
    'CCF A',
  );
  assert.equal(
    formatAsyncQuestionReply(single, {
      '0': { selected: [], custom: 'ccfa优先，其次中科院一区', customSelected: true },
    }),
    'ccfa优先，其次中科院一区',
  );

  const multi = [
    { title: '期刊标准', options: ['中科院一区', 'CCF A'] },
    { title: '时间范围' },
  ];
  assert.equal(
    formatAsyncQuestionReply(multi, {
      '0': { selected: ['CCF A'], custom: '', customSelected: false },
      '1': { selected: [], custom: '2025-2026', customSelected: true },
    }),
    '1. 期刊标准: CCF A\n2. 时间范围: 2025-2026',
  );
  assert.equal(formatAsyncQuestionReply(multi, {}), '');
});
