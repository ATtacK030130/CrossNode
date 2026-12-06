import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { normalizeDshEvent } from '../packages/agent-host/src/dsh.ts';
import {
  projectAssistantOutput,
  assistantOutputView,
  MAX_ASSISTANT_MESSAGE_CHARACTERS,
  MAX_ASSISTANT_HISTORY_CHARACTERS,
  MAX_ASSISTANT_OUTPUT_MESSAGES,
  type AssistantOutputProjection,
} from '../packages/coordinator/src/assistant-output.ts';

type Provider = 'claude' | 'codex' | 'dsh';
function event(provider: Provider, native: Record<string, any>, sequence?: number) {
  const normalized =
    provider === 'claude'
      ? normalizeClaudeEvent(native)
      : provider === 'codex'
        ? normalizeCodexEvent(native)
        : normalizeDshEvent(native);
  return { ...normalized, native, ...(sequence === undefined ? {} : { event_seq: sequence }) };
}
const ds = (type: string, data: Record<string, any>, sessionId = 's') =>
  event('dsh', { method: 'session.event', params: { sessionId, event: { type, data } } });
const dstream = (frame: Record<string, any>, sessionId = 's') =>
  event('dsh', { method: 'crossnode/assistantStream', params: { sessionId, frame } });
const dstart = (step = 1, attemptId = 's:1', revision = 1) =>
  dstream({ type: 'start', turn: 7, step, attemptId, revision });
const dchunk = (text: string, revision = 2, attemptId = 's:1') =>
  dstream({ type: 'chunk', attemptId, revision, chunk: { type: 'text-delta', text } });
const dmessage = (
  step: number,
  text: string,
  tools = false,
  finish = 'stop',
  interrupted = false,
) =>
  ds('assistant/message', {
    turn: 7,
    step,
    ...(interrupted ? { interrupted: true } : {}),
    message: {
      id: 'm' + step,
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'PRIVATE_REASONING' },
        { type: 'text', text },
        ...(tools
          ? [{ type: 'tool-call', id: 'tool' + step, name: 'read', arguments: 'PRIVATE_ARGUMENTS' }]
          : []),
      ],
    },
    stream: [
      {
        type: 'chunk',
        time: 1,
        chunk: {
          type: 'finish',
          reason: { kind: finish },
          replayState: { secret: 'PRIVATE_REPLAY' },
        },
      },
    ],
  });
const dend = (kind = 'completed') => ds('turn/end', { turn: 7, reason: { kind } });
const dfinished = (status = 'completed') =>
  event('dsh', {
    method: 'crossnode/turnFinished',
    params: { session_id: 's', status, reason: status },
  });
const cstream = (e: Record<string, any>) => event('claude', { type: 'stream_event', event: e });
const cstart = (id?: string) =>
  cstream({ type: 'message_start', message: { id, role: 'assistant' } });
const cdelta = (text: string, index = 0) =>
  cstream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const csnapshot = (id: string | undefined, text: string, tools = false) =>
  event('claude', {
    type: 'assistant',
    message: {
      id,
      role: 'assistant',
      content: [
        { type: 'text', text },
        ...(tools ? [{ type: 'tool_use', id: 't', input: { secret: 'PRIVATE_TOOL' } }] : []),
      ],
    },
  });
const cresult = (result: unknown, subtype = 'success') =>
  event('claude', { type: 'result', subtype, is_error: subtype !== 'success', result });
const xitem = (id: string, text: string, phase?: string, method = 'item/completed') =>
  event('codex', {
    method,
    params: {
      threadId: 'thread',
      turnId: 'turn',
      item: { type: 'agentMessage', id, text, ...(phase ? { phase } : {}) },
    },
  });
const xdelta = (id: string, text: string) =>
  event('codex', {
    method: 'item/agentMessage/delta',
    params: { threadId: 'thread', turnId: 'turn', itemId: id, delta: text },
  });
const xend = (status = 'completed') =>
  event('codex', {
    method: 'turn/completed',
    params: { threadId: 'thread', turn: { id: 'turn', status } },
  });
const run = (provider: Provider, events: unknown[], initial?: AssistantOutputProjection) =>
  events.reduce<AssistantOutputProjection>(
    (state, entry) => projectAssistantOutput(provider, state, entry),
    initial ?? projectAssistantOutput(provider, undefined, {}),
  );
const view = (state: AssistantOutputProjection) => assistantOutputView(state);

test('DSH separates progress from the terminal answer and reconciles live text once', () => {
  let state = run('dsh', [
    dstart(),
    dchunk('先核对'),
    dmessage(1, '先核对文件。', true, 'tool-calls'),
  ]);
  assert.deepEqual(
    view(state).messages.map((m) => [m.text, m.channel]),
    [['先核对文件。', 'progress']],
  );
  state = run(
    'dsh',
    [ds('step/start', { turn: 7, step: 2 }), dstart(2, 's:2', 3), dchunk('最后答复', 4, 's:2')],
    state,
  );
  assert.equal(view(state).messages.at(-1)?.status, 'streaming');
  assert.equal(state.final_message_id, null);
  state = run('dsh', [dmessage(2, '最后答复：文件已更新。'), dend()], state);
  assert.equal(
    state.final_message_id,
    null,
    'the durable native turn end alone is not the Crossnode completion receipt',
  );
  state = projectAssistantOutput('dsh', JSON.parse(JSON.stringify(state)), dfinished());
  assert.equal(state.status, 'completed');
  const output = view(state);
  assert.equal(output.messages.length, 2);
  assert.equal(output.final_message_id, output.messages[1].id);
  assert.equal(output.messages[1].channel, 'answer');
  assert.equal(output.messages[1].text, '最后答复：文件已更新。');
  assert.equal(JSON.stringify(state).includes('PRIVATE_'), false);
});

test('DSH stream revisions reject duplicate chunks, stale attempts and foreign sessions', () => {
  let state = run('dsh', [dstart(), dchunk('A')]);
  state = run(
    'dsh',
    [
      dchunk('A'),
      dchunk('STALE', 1),
      dchunk('WRONG_ATTEMPT', 3, 's:wrong'),
      dstream(
        {
          type: 'chunk',
          attemptId: 'other:1',
          revision: 5,
          chunk: { type: 'text-delta', text: 'FOREIGN' },
        },
        'other',
      ),
    ],
    state,
  );
  assert.equal(view(state).messages[0].text, 'A');
  state = projectAssistantOutput('dsh', state, dchunk('B', 3));
  assert.equal(view(state).messages[0].text, 'AB');
  state = projectAssistantOutput('dsh', state, dmessage(1, 'ABC'));
  state = projectAssistantOutput('dsh', state, dchunk('LATE', 4));
  assert.equal(view(state).messages[0].text, 'ABC');
});

test('DSH retries retract abandoned transient prefixes but preserve earlier durable progress', () => {
  let state = run('dsh', [
    dmessage(1, '检查完成，准备写入。', true, 'tool-calls'),
    dstart(2, 's:first', 1),
    dchunk('废弃草稿', 2, 's:first'),
  ]);
  state = projectAssistantOutput(
    'dsh',
    state,
    dstream({ type: 'end', attemptId: 's:first', revision: 3, outcome: { kind: 'abandoned' } }),
  );
  assert.deepEqual(
    view(state).messages.map((m) => m.text),
    ['检查完成，准备写入。'],
  );
  state = run(
    'dsh',
    [
      dstart(2, 's:second', 4),
      dchunk('仍失败', 5, 's:second'),
      ds('assistant/attempt', { turn: 7, step: 2, stream: [{ secret: 'PRIVATE_FAILED' }] }),
    ],
    state,
  );
  assert.deepEqual(
    view(state).messages.map((m) => m.text),
    ['检查完成，准备写入。'],
  );
  state = run(
    'dsh',
    [
      dstart(2, 's:third', 6),
      dchunk('答复', 7, 's:third'),
      dmessage(2, '答复'),
      dend(),
      dfinished(),
    ],
    state,
  );
  assert.equal(view(state).messages.at(-1)?.text, '答复');
  assert.equal(view(state).messages.at(-1)?.channel, 'answer');
  assert.equal(state.final_message_id, view(state).messages.at(-1)?.id);
});

test('DSH successful tool-concluded turns can have no final natural-language answer', () => {
  const state = run('dsh', [dmessage(1, '开始执行。', true, 'tool-calls'), dend(), dfinished()]);
  assert.equal(state.status, 'completed');
  assert.equal(state.final_message_id, null);
  assert.equal(view(state).messages[0].channel, 'progress');
});

test('DSH no-tools stop is only a candidate until the entire turn has ended', () => {
  const state = run('dsh', [
    dmessage(1, '暂时的结论'),
    ds('step/start', { turn: 7, step: 2 }),
    dmessage(2, '还需要一个工具', true, 'tool-calls'),
    dend(),
    dfinished(),
  ]);
  assert.equal(state.final_message_id, null);
  assert.deepEqual(
    view(state).messages.map((m) => m.channel),
    ['progress', 'progress'],
  );
});

test('DSH max-tokens is sticky and cannot become final after a later normal step', () => {
  const state = run('dsh', [
    dmessage(1, '不完整', false, 'max-tokens'),
    ds('step/start', { turn: 7, step: 2 }),
    dmessage(2, '后来停止了'),
    dend(),
    dfinished(),
  ]);
  assert.equal(state.final_message_id, null);
  assert.equal(state.status, 'interrupted');
  assert.equal(view(state).messages[0].status, 'partial');
});

test('DSH interrupted durable prefix stays partial and never becomes a final answer', () => {
  const state = run('dsh', [
    dstart(),
    dchunk('部分'),
    dmessage(1, '部分输出', false, 'aborted', true),
    dend('aborted'),
    dfinished('cancelled'),
  ]);
  assert.equal(state.status, 'interrupted');
  assert.equal(state.final_message_id, null);
  assert.equal(view(state).messages[0].text, '部分输出');
  assert.equal(view(state).messages[0].status, 'partial');
});

test('DSH missing finish or native terminal records remain visible and unconfirmed', () => {
  const missingFinish = ds('assistant/message', {
    turn: 7,
    step: 1,
    message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: '旧版回复' }] },
  });
  const state = run('dsh', [missingFinish, dend(), dfinished()]);
  assert.equal(state.final_message_id, null);
  assert.equal(view(state).messages[0].channel, 'unclassified');
  assert.equal(view(state).messages[0].text, '旧版回复');
  const noEnd = run('dsh', [dmessage(1, '缺少持久终止'), dfinished()]);
  assert.equal(noEnd.status, 'unknown');
  assert.equal(noEnd.final_message_id, null);
});

test('DSH a newer empty step invalidates the previous candidate', () => {
  const state = run('dsh', [
    dmessage(1, '中间输出'),
    ds('step/start', { turn: 7, step: 2 }),
    dend(),
    dfinished(),
  ]);
  assert.equal(state.final_message_id, null);
});

test('Codex uses explicit commentary/final phases and replaces completed snapshots', () => {
  let state = run('codex', [
    xitem('p', '', 'commentary', 'item/started'),
    xdelta('p', '先检查'),
    xitem('p', '先检查文件。', 'commentary'),
  ]);
  state = run(
    'codex',
    [
      xitem('f', '', 'final_answer', 'item/started'),
      xdelta('f', '最终'),
      xitem('f', '最终答复。', 'final_answer'),
    ],
    state,
  );
  assert.equal(state.final_message_id, null);
  state = projectAssistantOutput('codex', state, xend());
  assert.deepEqual(
    view(state).messages.map((m) => [m.text, m.channel, m.basis]),
    [
      ['先检查文件。', 'progress', 'protocol'],
      ['最终答复。', 'answer', 'protocol'],
    ],
  );
  assert.equal(state.final_message_id, 'codex:f');
});

test('Codex phase-less messages use reliable tool and turn boundaries, without text heuristics', () => {
  const state = run('codex', [
    xitem('p', '我已经完成全部工作'),
    event('codex', {
      method: 'item/tool/call',
      params: { threadId: 'thread', turnId: 'turn', tool: 'read' },
    }),
    xitem('f', '接下来是你的使用方法'),
    xend(),
  ]);
  assert.equal(view(state).messages[0].channel, 'progress');
  assert.equal(view(state).messages[1].channel, 'answer');
  assert.equal(view(state).messages[1].basis, 'sequence');
  assert.equal(state.final_message_id, 'codex:f');
});

test('Codex does not certify incomplete, commentary-only or partial-answer messages', () => {
  for (const sequence of [
    [xitem('a', '进度', 'commentary'), xend()],
    [xitem('a', '一部分答案', 'partial_answer'), xend()],
    [xdelta('a', '没有完成快照'), xend()],
    [
      event('codex', { method: 'item/agentMessage/delta', params: { delta: '无item边界' } }),
      xend(),
    ],
  ]) {
    const state = run('codex', sequence);
    assert.equal(state.final_message_id, null);
    assert.ok(view(state).messages[0].text);
  }
});

test('Codex rejects other threads and marks cancelled answers as partial', () => {
  let state = run('codex', [xdelta('a', '正在生成')]);
  state = projectAssistantOutput(
    'codex',
    state,
    event('codex', {
      method: 'item/agentMessage/delta',
      params: { threadId: 'FOREIGN', turnId: 'turn', itemId: 'a', delta: 'OTHER' },
    }),
  );
  state = projectAssistantOutput('codex', state, xend('interrupted'));
  assert.equal(state.status, 'interrupted');
  assert.equal(view(state).messages[0].text, '正在生成');
  assert.equal(view(state).messages[0].status, 'partial');
  assert.equal(state.final_message_id, null);
});

test('Claude retains progress, deduplicates streams/snapshots and uses successful result', () => {
  let state = run('claude', [
    cstart('p'),
    cdelta('我先'),
    cdelta('检查。'),
    csnapshot('p', '我先检查。', true),
  ]);
  state = run(
    'claude',
    [
      cstart('f'),
      cdelta('完成'),
      csnapshot('f', '完成了。'),
      csnapshot('p', '我先检查。', true),
      cresult('完成了。'),
    ],
    JSON.parse(JSON.stringify(state)),
  );
  assert.deepEqual(
    view(state).messages.map((m) => [m.text, m.channel]),
    [
      ['我先检查。', 'progress'],
      ['完成了。', 'answer'],
    ],
  );
  assert.equal(state.final_message_id, 'claude:f');
  const encoded = JSON.stringify(state);
  assert.equal(
    JSON.stringify(projectAssistantOutput('claude', state, cresult('完成了。'))),
    encoded,
  );
});

test('Claude provisional preambles move to progress once later assistant messages begin', () => {
  const state = run('claude', [
    csnapshot('p', '先整理资料'),
    csnapshot('f', '结论'),
    cresult('结论'),
  ]);
  assert.equal(view(state).messages[0].channel, 'progress');
  assert.equal(view(state).messages[0].basis, 'sequence');
  assert.equal(view(state).messages[1].channel, 'answer');
});

test('Claude snapshots that acquire a native ID after streaming remain deduplicated on later replay', () => {
  const state = run('claude', [
    cstart(),
    cdelta('First'),
    csnapshot('first', 'First complete'),
    cstart('second'),
    cdelta('Second'),
    csnapshot('first', 'First complete'),
    cresult('Second complete'),
  ]);
  assert.deepEqual(
    view(state).messages.map((m) => m.text),
    ['First complete', 'Second complete'],
  );
  assert.equal(state.final_message_id, 'claude:second');
});

test('Claude tool blocks never merge reasoning or tool data into visible prose', () => {
  const state = run('claude', [
    cstart('m'),
    cstream({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: 'PRIVATE_THINKING' },
    }),
    cdelta('PRIVATE_FAKE_THINKING', 0),
    cstream({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'PRIVATE_THINKING' },
    }),
    cstream({
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', input: { secret: 'PRIVATE_TOOL' } },
    }),
    cstream({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: 'PRIVATE_ARGUMENTS' },
    }),
    cstream({
      type: 'content_block_start',
      index: 2,
      content_block: { type: 'text', text: '可见' },
    }),
    cdelta('正文', 2),
    csnapshot('m', '可见正文', true),
  ]);
  assert.equal(view(state).messages[0].text, '可见正文');
  assert.equal(view(state).messages[0].channel, 'progress');
  assert.equal(JSON.stringify(state).includes('PRIVATE_'), false);
});

test('Claude errors, user echoes and subagent output cannot manufacture a final reply', () => {
  const state = run('claude', [
    cstart('m'),
    cdelta('部分答复'),
    event('claude', {
      type: 'user',
      message: { content: [{ type: 'text', text: 'PRIVATE_USER_ECHO' }] },
    }),
    event('claude', {
      type: 'assistant',
      parent_tool_use_id: 't',
      message: { content: [{ type: 'text', text: 'PRIVATE_SUBAGENT' }] },
    }),
    cresult('PRIVATE_CREDENTIAL', 'error_during_execution'),
  ]);
  assert.equal(state.status, 'interrupted');
  assert.equal(state.final_message_id, null);
  assert.equal(view(state).messages[0].status, 'partial');
  assert.equal(JSON.stringify(state).includes('PRIVATE_'), false);
});

test('Claude empty successful turns do not turn a tool preamble into an answer', () => {
  const state = run('claude', [csnapshot('p', '即将提交', true), cresult('')]);
  assert.equal(state.status, 'completed');
  assert.equal(state.final_message_id, null);
  assert.equal(view(state).messages[0].channel, 'progress');
});

test('Claude token-limit and cancelled snapshots remain partial even after message completion', () => {
  const limited = run('claude', [
    cstart('m'),
    cdelta('长度受限的答复'),
    cstream({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }),
    csnapshot('m', '长度受限的答复'),
    cresult('长度受限的答复'),
  ]);
  assert.equal(limited.status, 'interrupted');
  assert.equal(limited.final_message_id, null);
  assert.equal(view(limited).messages[0].status, 'partial');
  const cancelled = run('claude', [csnapshot('m', '已到达的片段'), { kind: 'session.cancelled' }]);
  assert.equal(view(cancelled).messages[0].status, 'partial');
  assert.equal(cancelled.final_message_id, null);
});

test('sequence receipts deduplicate deltas across serialization without deduplicating repeated words', () => {
  const first = { ...xdelta('a', '哈'), event_seq: 11 };
  const second = { ...xdelta('a', '哈'), event_seq: 12 };
  let state = projectAssistantOutput('codex', undefined, first);
  state = projectAssistantOutput('codex', JSON.parse(JSON.stringify(state)), first);
  state = projectAssistantOutput('codex', state, second);
  assert.equal(view(state).messages[0].text, '哈哈');
  state = projectAssistantOutput('codex', state, { ...xdelta('a', 'old'), event_seq: 10 });
  assert.equal(view(state).messages[0].text, '哈哈');
});

test('host-only success and legacy text remain unclassified; terminal failure preserves confirmed model reply', () => {
  const legacy = run('codex', [
    { kind: 'message.delta', text: '未知用途的旧版正文' },
    { kind: 'session.succeeded' },
  ]);
  assert.equal(legacy.status, 'unknown');
  assert.equal(legacy.final_message_id, null);
  assert.equal(view(legacy).messages[0].channel, 'unclassified');
  const finalThenCleanupError = run('claude', [
    cresult('模型已完整回复'),
    { kind: 'session.failed' },
  ]);
  assert.equal(finalThenCleanupError.status, 'interrupted');
  assert.ok(
    finalThenCleanupError.final_message_id,
    'a later runtime error must not rewrite a completed model answer as partial text',
  );
  assert.equal(view(finalThenCleanupError).messages[0].status, 'complete');
});

test('unknown native metadata never becomes visible output even if normalized kind is forged', () => {
  for (const provider of ['claude', 'codex', 'dsh'] as const) {
    const state = run(provider, [
      {
        kind: 'message.delta',
        text: 'PRIVATE_LOG',
        native: { method: 'runtime/debug', text: 'PRIVATE_LOG' },
      },
      {
        kind: 'turn.finished',
        status: 'completed',
        native: { method: 'unknown/finished', result: 'PRIVATE_LOG' },
      },
    ]);
    assert.equal(view(state).messages.length, 0);
    assert.equal(state.final_message_id, null);
    assert.equal(JSON.stringify(state).includes('PRIVATE_LOG'), false);
  }
});

test('unrelated metadata cannot bind the projection to a foreign native session or thread', () => {
  const dsh = run('dsh', [
    ds('session/title', { title: 'FOREIGN' }, 'foreign'),
    dmessage(1, 'correct'),
    dend(),
    dfinished(),
  ]);
  assert.equal(view(dsh).messages[0].text, 'correct');
  assert.ok(dsh.final_message_id);
  const codex = run('codex', [
    event('codex', {
      method: 'thread/name/updated',
      params: { threadId: 'FOREIGN', threadName: 'title' },
    }),
    xitem('answer', 'correct', 'final_answer'),
    xend(),
  ]);
  assert.equal(view(codex).messages[0].text, 'correct');
  assert.equal(codex.final_message_id, 'codex:answer');
});

test('Codex completion lacking a turn identity keeps visible text unconfirmed', () => {
  const state = run('codex', [
    xitem('answer', '已输出的正文'),
    event('codex', {
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { status: 'completed' } },
    }),
  ]);
  assert.equal(state.status, 'unknown');
  assert.equal(state.final_message_id, null);
  assert.equal(view(state).messages[0].text, '已输出的正文');
});

test('long valid native item IDs survive projection persistence', () => {
  const nativeId = 'a'.repeat(512);
  let state = run('codex', [xdelta(nativeId, 'part')]);
  state = run(
    'codex',
    [xitem(nativeId, 'complete', 'final_answer'), xend()],
    JSON.parse(JSON.stringify(state)),
  );
  assert.equal(view(state).messages.length, 1);
  assert.equal(view(state).messages[0].text, 'complete');
  assert.equal(state.final_message_id, 'codex:' + nativeId);
});

test('public output excludes internal reconciliation metadata and is independent of its inputs', () => {
  const original = run('dsh', [dstart(), dchunk('safe')]);
  const serialized = JSON.stringify(original),
    payload = dmessage(1, 'safe complete'),
    payloadSerialized = JSON.stringify(payload);
  const next = projectAssistantOutput('dsh', original, payload);
  assert.equal(JSON.stringify(original), serialized);
  assert.equal(JSON.stringify(payload), payloadSerialized);
  const publicValue = view(next);
  assert.deepEqual(Object.keys(publicValue).sort(), [
    'final_message_id',
    'messages',
    'status',
    'truncated',
    'version',
  ]);
  assert.deepEqual(Object.keys(publicValue.messages[0]).sort(), [
    'basis',
    'channel',
    'id',
    'status',
    'step',
    'text',
  ]);
  publicValue.messages[0].text = 'changed';
  assert.equal(view(next).messages[0].text, 'safe complete');
});

test('text and history bounds preserve valid Unicode and leave room for a later final answer', () => {
  let state = run('codex', [
    xitem('huge', '🧪'.repeat(MAX_ASSISTANT_MESSAGE_CHARACTERS + 1), 'commentary'),
  ]);
  assert.equal([...view(state).messages[0].text].length, MAX_ASSISTANT_MESSAGE_CHARACTERS);
  assert.equal(state.truncated, true);
  state = projectAssistantOutput(
    'codex',
    state,
    xitem('last', '\uD800最后🧪\uDC00', 'final_answer'),
  );
  state = projectAssistantOutput('codex', state, xend());
  assert.equal(view(state).messages.at(-1)?.text, '最后🧪');
  assert.equal(state.final_message_id, 'codex:last');
  assert.ok(
    view(state)
      .messages.slice(0, -1)
      .reduce((sum, m) => sum + [...m.text].length, 0) <= MAX_ASSISTANT_HISTORY_CHARACTERS,
  );
  let many = projectAssistantOutput('codex', undefined, {});
  for (let i = 0; i < MAX_ASSISTANT_OUTPUT_MESSAGES + 10; i++)
    many = projectAssistantOutput('codex', many, xitem('p' + i, 'progress', 'commentary'));
  assert.ok(many.messages.length <= MAX_ASSISTANT_OUTPUT_MESSAGES);
  assert.equal(many.truncated, true);
});

test('malformed inputs are safe and complete text can be provided without a streaming predecessor', () => {
  for (const provider of ['claude', 'codex', 'dsh'] as const) {
    for (const payload of [null, undefined, 'text', [], {}, { kind: 'message.delta', text: 1 }]) {
      assert.doesNotThrow(() => projectAssistantOutput(provider, undefined, payload));
    }
  }
  assert.equal(run('claude', [cresult('只收到最终快照')]).final_message_id, 'claude:result');
  const old = projectAssistantOutput('dsh', '历史原文', {});
  assert.equal(view(old).messages[0].text, '历史原文');
  assert.equal(old.final_message_id, null);
});

test('DSH renders only correlated command completion and keeps it across final status', () => {
  const native = {method:'crossnode/queryCompleted',params:{sessionId:'s',commandId:'command-1',finalResponse:'Compacted the fixture history.',finishReason:'completed'}};
  let state = projectAssistantOutput('dsh', undefined, event('dsh',native));
  assert.equal(state.messages.length,1);
  assert.equal(state.messages[0].text,native.params.finalResponse);
  assert.equal(state.final_message_id,'dsh-command:command-1');
  state=projectAssistantOutput('dsh',state,event('dsh',native));
  state=projectAssistantOutput('dsh',state,event('dsh',{method:'crossnode/turnFinished',params:{session_id:'s',status:'completed'}}));
  assert.equal(state.messages.length,1);
  assert.equal(state.status,'completed');
  assert.equal(state.final_message_id,'dsh-command:command-1');
  const raw=projectAssistantOutput('dsh',undefined,event('dsh',{...native,method:'session.query.completed'}));
  assert.equal(raw.messages.length,0);
  const failed=projectAssistantOutput('dsh',undefined,event('dsh',{...native,params:{...native.params,finishReason:'error',finalResponse:'The command failed.'}}));
  assert.equal(failed.status,'interrupted');
  assert.equal(failed.messages[0].text,'The command failed.');
});

test('DSH owned goal rounds advance without losing the final answer or admitting older turns', () => {
  let state=projectAssistantOutput('dsh',undefined,event('dsh',{method:'crossnode/nativeControlState',params:{native_session_id:'s',goal:{id:'goal-1',phase:'active'}}}));
  const answer=(turn:number,text:string)=>ds('assistant/message',{turn,step:1,message:{id:'m'+turn,role:'assistant',content:[{type:'text',text}]},stream:[{chunk:{type:'finish',reason:{kind:'stop'}}}]});
  state=projectAssistantOutput('dsh',state,ds('turn/start',{turn:7}));
  state=projectAssistantOutput('dsh',state,ds('step/start',{turn:7,step:1}));
  state=projectAssistantOutput('dsh',state,answer(7,'Initial goal work'));
  state=projectAssistantOutput('dsh',state,ds('turn/end',{turn:7,reason:{kind:'completed'}}));
  state=projectAssistantOutput('dsh',state,ds('turn/start',{turn:8}));
  state=projectAssistantOutput('dsh',state,ds('step/start',{turn:8,step:1}));
  state=projectAssistantOutput('dsh',state,answer(8,'Final goal answer'));
  state=projectAssistantOutput('dsh',state,answer(7,'late stale output'));
  state=projectAssistantOutput('dsh',state,ds('turn/end',{turn:8,reason:{kind:'completed'}}));
  state=projectAssistantOutput('dsh',state,event('dsh',{method:'crossnode/turnFinished',params:{session_id:'s',status:'completed'}}));
  assert.equal(state.messages.find(message=>message.id===state.final_message_id)?.text,'Final goal answer');
  assert.equal(state.messages.some(message=>message.text==='late stale output'),false);
});

// Recorded from a real turn (CLI with per-block snapshots): a thinking-only snapshot, then the
// text block streams and is snapshotted on its own, under the same provider message ID.
const cthinking = (id: string) =>
  event('claude', { type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }] } });
const ctextStart = (index: number) =>
  cstream({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });

test('Claude per-block snapshots after thinking do not duplicate the streamed answer', () => {
  const state = run('claude', [
    cstart('m'),
    cthinking('m'),
    ctextStart(1),
    cdelta('答', 1),
    cdelta('案。', 1),
    csnapshot('m', '答案。'),
    cstream({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
    cstream({ type: 'message_stop' }),
    cresult('答案。'),
  ]);
  assert.deepEqual(view(state).messages.map((m) => [m.text, m.channel]), [['答案。', 'answer']]);
  assert.equal(view(state).messages[0].id, state.final_message_id);
  // Replaying the same snapshot later still finds the stream by its provider ID.
  const again = projectAssistantOutput('claude', JSON.parse(JSON.stringify(state)), csnapshot('m', '答案。'));
  assert.deepEqual(view(again).messages.map((m) => m.text), ['答案。']);
});

test('Claude per-block text snapshots of one message keep each block once', () => {
  const state = run('claude', [
    cstart('m'),
    cdelta('第一段'),
    csnapshot('m', '第一段'),
    ctextStart(1),
    cdelta('第二段', 1),
    csnapshot('m', '第二段'),
    cresult('第二段'),
  ]);
  assert.deepEqual(view(state).messages.map((m) => m.text), ['第一段', '第二段']);
});

test('Claude per-block tool_use snapshots never wipe preceding text of the same message', () => {
  const toolStart = (index: number) =>
    cstream({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'tu_' + index, name: 'Read' } });
  const toolSnapshot = (id: string, uuid: string, name = 'Read') =>
    event('claude', {
      type: 'assistant',
      uuid,
      message: {
        id,
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu_' + uuid, name, input: { secret: 'PRIVATE_TOOL' } }],
      },
    });
  const textSnapshot = (id: string, uuid: string, text: string) =>
    event('claude', {
      type: 'assistant',
      uuid,
      message: { id, role: 'assistant', content: [{ type: 'text', text }] },
    });
  const thinkingSnapshot = (id: string, uuid: string) =>
    event('claude', {
      type: 'assistant',
      uuid,
      message: { id, role: 'assistant', content: [{ type: 'thinking', thinking: 'PRIVATE_THINKING' }] },
    });

  const liveEvents = [
    cstart('m1'),
    cstream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    thinkingSnapshot('m1', 'u1-think'),
    ctextStart(1),
    cdelta('先检查', 1),
    cdelta('配置文件。', 1),
    textSnapshot('m1', 'u1-text', '先检查配置文件。'),
    toolStart(2),
    toolSnapshot('m1', 'u1-tool-1'),
    toolStart(3),
    toolSnapshot('m1', 'u1-tool-2', 'Bash'),
    cstream({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
    cstream({ type: 'message_stop' }),
    cstart('m2'),
    cstream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    thinkingSnapshot('m2', 'u2-think'),
    ctextStart(1),
    cdelta('再跑测试。', 1),
    textSnapshot('m2', 'u2-text', '再跑测试。'),
    toolStart(2),
    toolSnapshot('m2', 'u2-tool-1', 'Bash'),
    cstream({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
    cstream({ type: 'message_stop' }),
  ];

  let live: AssistantOutputProjection | undefined;
  let prevVisible = 0;
  for (const [index, entry] of liveEvents.entries()) {
    live = projectAssistantOutput('claude', live, { ...entry, event_seq: index + 1 });
    const visible = view(live).messages.length;
    assert.ok(visible >= prevVisible, `visible message count dropped at step ${index + 1}`);
    prevVisible = visible;
  }
  assert.deepEqual(
    view(live!).messages.map((m) => [m.text, m.channel, m.basis]),
    [
      ['先检查配置文件。', 'progress', 'protocol'],
      ['再跑测试。', 'progress', 'protocol'],
    ],
  );
  // Tool-only blocks must not spawn extra empty ghost entries in projection.messages.
  assert.equal(live!.messages.length, 2);

  // Replaying without stream.event chunks (as after settled stream pruning) preserves the exact same text and channels.
  const prunedEvents = liveEvents.filter((entry) => entry.kind !== 'stream.event');
  const pruned = run('claude', [
    ...prunedEvents,
    thinkingSnapshot('m3', 'u3-think'),
    textSnapshot('m3', 'u3-text', '已经全部完成。'),
    cresult('已经全部完成。'),
  ]);
  assert.deepEqual(
    view(pruned).messages.map((m) => [m.text, m.channel]),
    [
      ['先检查配置文件。', 'progress'],
      ['再跑测试。', 'progress'],
      ['已经全部完成。', 'answer'],
    ],
  );
  assert.equal(pruned.final_message_id, 'claude:m3');

  // Retracting by any block UUID (thinking, text, or tool_use) still retires the message.
  const withSession = (entry: Record<string, any>) => ({
    ...entry,
    native: { ...entry.native, session_id: 'claude-sess' },
  });
  for (const uuid of ['u1-think', 'u1-text', 'u1-tool-1']) {
    const retracted = run('claude', [
      withSession(cstart('m1')),
      withSession(cstream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })),
      withSession(thinkingSnapshot('m1', 'u1-think')),
      withSession(ctextStart(1)),
      withSession(cdelta('可撤回进度', 1)),
      withSession(textSnapshot('m1', 'u1-text', '可撤回进度')),
      withSession(toolStart(2)),
      withSession(toolSnapshot('m1', 'u1-tool-1')),
      event('claude', {
        type: 'system',
        subtype: 'model_refusal_fallback',
        session_id: 'claude-sess',
        retracted_message_uuids: [uuid],
      }),
    ]);
    assert.deepEqual(view(retracted).messages, [], `retracting by ${uuid} removes the message`);
  }
});
