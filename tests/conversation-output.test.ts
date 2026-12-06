import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeClaudeEvent } from '../packages/agent-host/src/claude.ts';
import { normalizeCodexEvent } from '../packages/agent-host/src/codex.ts';
import { normalizeDshEvent } from '../packages/agent-host/src/dsh.ts';
import { sanitizeToolEvent } from '../packages/mcp-bridge/src/content.ts';
import {
  MAX_CONVERSATION_OUTPUT_LENGTH,
  projectConversationOutput,
} from '../packages/coordinator/src/conversation-output.ts';
import type { ConversationOutputProjection } from '../packages/coordinator/src/conversation-output.ts';

function event(provider: 'claude' | 'codex' | 'dsh', native: Record<string, any>) {
  const normalized =
    provider === 'claude'
      ? normalizeClaudeEvent(native)
      : provider === 'codex'
        ? normalizeCodexEvent(native)
        : normalizeDshEvent(native);
  return sanitizeToolEvent({ ...normalized, native });
}
const stream = (nativeEvent: Record<string, any>) =>
  event('claude', { type: 'stream_event', event: nativeEvent });
const start = (id: string) => stream({ type: 'message_start', message: { id, role: 'assistant' } });
const delta = (text: string, index = 0) =>
  stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const snapshot = (id: string | undefined, text: string) =>
  event('claude', {
    type: 'assistant',
    message: { id, role: 'assistant', content: [{ type: 'text', text }] },
  });

test('Codex and DSH append only normalized assistant message text', () => {
  for (const provider of ['codex', 'dsh'] as const) {
    let state: ConversationOutputProjection | undefined;
    for (const text of ['Hello ', '世界', '\nDone']) {
      const native =
        provider === 'codex'
          ? { method: 'item/agentMessage/delta', params: { delta: text } }
          : {
              method: 'session.event',
              params: {
                sessionId: 'dsh',
                event: {
                  type: 'assistant/message',
                  data: { message: { content: [{ type: 'text', text }] } },
                },
              },
            };
      state = projectConversationOutput(provider, state, event(provider, native));
    }
    assert.equal(state!.text, 'Hello 世界\nDone');
    assert.equal(state!.truncated, false);
    for (const native of [
      { method: 'item/tool/call', params: { tool: 'PRIVATE_TOOL' } },
      { method: 'item/reasoning/textDelta', params: { delta: 'PRIVATE_THINKING' } },
      { method: 'crossnode/sessionConfigured', params: { diagnostic: 'PRIVATE_CREDENTIAL' } },
      {
        method: 'session.event',
        params: { event: { type: 'user/message', data: { text: 'USER_ECHO' } } },
      },
      { method: 'thread/name/updated', params: { threadName: 'TITLE_ONLY' } },
    ])
      assert.equal(
        projectConversationOutput(provider, state, event(provider, native)).text,
        state!.text,
      );
  }
});

test('Claude streamed chunks and full snapshots keep one copy across multiple messages', () => {
  let state = projectConversationOutput('claude', '', start('m1'));
  state = projectConversationOutput('claude', state, delta('First '));
  state = projectConversationOutput('claude', state, delta('reply.'));
  state = projectConversationOutput('claude', state, stream({ type: 'message_stop' }));
  state = projectConversationOutput('claude', state, snapshot('m1', 'First reply.'));
  assert.equal(state.text, 'First reply.');
  state = projectConversationOutput('claude', state, snapshot('m1', 'First reply.'));
  assert.equal(state.text, 'First reply.');
  state = projectConversationOutput('claude', JSON.parse(JSON.stringify(state)), start('m2'));
  state = projectConversationOutput('claude', state, delta('\nSecond'));
  state = projectConversationOutput('claude', state, snapshot('m2', '\nSecond reply.'));
  assert.equal(state.text, 'First reply.\nSecond reply.');
  state = projectConversationOutput('claude', state, snapshot('m1', 'First reply.'));
  assert.equal(state.text, 'First reply.\nSecond reply.');
  state = projectConversationOutput(
    'claude',
    state,
    event('claude', {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Final reply.',
    }),
  );
  assert.equal(state.text, 'Final reply.');
  assert.equal(state.claude, undefined);
});

test('Claude handles streams without message IDs and standalone assistant snapshots', () => {
  let state = projectConversationOutput('claude', '', delta('Partial'));
  state = projectConversationOutput('claude', state, snapshot(undefined, 'Partial completed.'));
  state = projectConversationOutput('claude', state, snapshot(undefined, 'Partial completed.'));
  assert.equal(state.text, 'Partial completed.');
  state = projectConversationOutput('claude', state, snapshot('standalone-1', '\nNew message'));
  state = projectConversationOutput(
    'claude',
    state,
    snapshot('standalone-1', '\nNew message completed.'),
  );
  state = projectConversationOutput('claude', state, snapshot('standalone-2', '\nAnother message'));
  assert.equal(state.text, 'Partial completed.\nNew message completed.\nAnother message');
});

test('Claude text blocks exclude tools, thinking, images, user echo, errors and credential diagnostics', () => {
  let state = projectConversationOutput('claude', '', start('main'));
  state = projectConversationOutput(
    'claude',
    state,
    stream({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: 'PRIVATE_THINKING' },
    }),
  );
  state = projectConversationOutput('claude', state, delta('PRIVATE_SPOOFED_THINKING', 0));
  state = projectConversationOutput(
    'claude',
    state,
    stream({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'PRIVATE_THINKING' },
    }),
  );
  state = projectConversationOutput(
    'claude',
    state,
    stream({
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'tool_use',
        id: 'tool',
        name: 'Read',
        input: { secret: 'PRIVATE_TOOL' },
      },
    }),
  );
  state = projectConversationOutput(
    'claude',
    state,
    stream({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: 'PRIVATE_TOOL' },
    }),
  );
  state = projectConversationOutput(
    'claude',
    state,
    stream({
      type: 'content_block_start',
      index: 2,
      content_block: { type: 'text', text: 'Body ' },
    }),
  );
  state = projectConversationOutput('claude', state, delta('only.', 2));
  state = projectConversationOutput(
    'claude',
    state,
    event('claude', {
      type: 'assistant',
      message: {
        id: 'main',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'PRIVATE_THINKING' },
          { type: 'tool_use', text: 'PRIVATE_TOOL' },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'PRIVATE_IMAGE' },
          },
          { type: 'tool_result', content: 'PRIVATE_TOOL_RESULT' },
          { type: 'text', text: 'Body only.' },
        ],
      },
    }),
  );
  for (const native of [
    { type: 'user', message: { content: [{ type: 'text', text: 'USER_ECHO' }] } },
    { type: 'system', subtype: 'init', text: 'PRIVATE_CREDENTIAL' },
    { type: 'crossnode.stderr', text: 'PRIVATE_CREDENTIAL' },
    { type: 'error', message: 'PRIVATE_CREDENTIAL' },
    {
      type: 'assistant',
      error: 'authentication_failed',
      message: { content: [{ type: 'text', text: 'PRIVATE_CREDENTIAL' }] },
    },
    {
      type: 'assistant',
      parent_tool_use_id: 'tool',
      message: { content: [{ type: 'text', text: 'PRIVATE_SUBAGENT' }] },
    },
    {
      type: 'assistant',
      message: { role: 'user', content: [{ type: 'text', text: 'USER_ECHO' }] },
    },
    { type: 'assistant', message: { content: [{ type: 'tool_use', text: 'PRIVATE_TOOL' }] } },
    {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'PRIVATE_CREDENTIAL',
    },
    { type: 'result', subtype: 'success', is_error: true, result: 'PRIVATE_ERROR' },
  ])
    state = projectConversationOutput('claude', state, event('claude', native));
  assert.equal(state.text, 'Body only.');
  assert.equal(JSON.stringify(state).includes('PRIVATE_'), false);
});

test('successful Claude result replaces rather than duplicates body and rejects malformed results', () => {
  let state = projectConversationOutput('claude', '', snapshot('m', 'Reply'));
  const result = event('claude', {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Reply',
  });
  state = projectConversationOutput('claude', state, result);
  state = projectConversationOutput('claude', state, result);
  assert.equal(state.text, 'Reply');
  state = projectConversationOutput(
    'claude',
    state,
    event('claude', { type: 'result', subtype: 'success', result: { diagnostic: 'PRIVATE' } }),
  );
  assert.equal(state.text, 'Reply');
  state = projectConversationOutput(
    'claude',
    state,
    event('claude', { type: 'result', subtype: 'success', result: '' }),
  );
  assert.equal(state.text, '');
});

test('Unicode output limit is bounded, readable, persistent and non-throwing', () => {
  const initial = '🧪'.repeat(MAX_CONVERSATION_OUTPUT_LENGTH - 1);
  let state = projectConversationOutput('codex', initial, { kind: 'message.delta', text: '中Z' });
  assert.equal(state.text, initial + '中');
  assert.equal(state.characters, MAX_CONVERSATION_OUTPUT_LENGTH);
  assert.equal(state.truncated, true);
  assert.equal(Array.from(state.text).length, MAX_CONVERSATION_OUTPUT_LENGTH);
  state = projectConversationOutput('codex', JSON.parse(JSON.stringify(state)), {
    kind: 'message.delta',
    text: 'MORE',
  });
  assert.equal(state.text, initial + '中');
  const final = projectConversationOutput(
    'claude',
    state,
    event('claude', {
      type: 'result',
      subtype: 'success',
      result: '🧪'.repeat(MAX_CONVERSATION_OUTPUT_LENGTH + 1),
    }),
  );
  assert.equal(final.text, '🧪'.repeat(MAX_CONVERSATION_OUTPUT_LENGTH));
  assert.equal(final.truncated, true);
  for (const provider of ['claude', 'codex', 'dsh'] as const)
    for (const payload of [null, undefined, 'text', [], {}, { kind: 'message.delta', text: 1 }])
      assert.doesNotThrow(() => projectConversationOutput(provider, state, payload));
});

test('projection leaves its inputs unchanged and rejects mismatched native message metadata', () => {
  const original = projectConversationOutput('claude', '', start('m1'));
  const encoded = JSON.stringify(original);
  const payload = delta('Safe');
  const payloadEncoded = JSON.stringify(payload);
  const next = projectConversationOutput('claude', original, payload);
  assert.equal(next.text, 'Safe');
  assert.equal(JSON.stringify(original), encoded);
  assert.equal(JSON.stringify(payload), payloadEncoded);
  assert.equal(
    projectConversationOutput('codex', '', {
      kind: 'message.delta',
      text: 'PRIVATE_TOOL',
      native: { method: 'item/tool/call' },
    }).text,
    '',
  );
  assert.equal(
    projectConversationOutput('dsh', '', {
      kind: 'message.delta',
      text: 'USER_ECHO',
      native: { method: 'session.event', params: { event: { type: 'user/message' } } },
    }).text,
    '',
  );
  assert.equal(
    projectConversationOutput(
      'dsh',
      '',
      event('dsh', {
        method: 'session.event',
        params: {
          event: {
            type: 'assistant/message',
            data: {
              message: { is_error: true, content: [{ type: 'text', text: 'PRIVATE_ERROR' }] },
            },
          },
        },
      }),
    ).text,
    '',
  );
});

test('non-assistant Claude streaming messages stay excluded until an assistant message begins', () => {
  let state = projectConversationOutput(
    'claude',
    '',
    stream({
      type: 'message_start',
      message: { role: 'user', id: 'user' },
    }),
  );
  state = projectConversationOutput('claude', state, delta('USER_ECHO'));
  state = projectConversationOutput(
    'claude',
    state,
    stream({
      type: 'message_start',
      message: { role: 'assistant', id: 'error', error: 'authentication_failed' },
    }),
  );
  state = projectConversationOutput('claude', state, delta('PRIVATE_CREDENTIAL'));
  assert.equal(state.text, '');
  state = projectConversationOutput('claude', state, start('safe'));
  state = projectConversationOutput('claude', state, delta('Body'));
  assert.equal(state.text, 'Body');
});

test('Codex anchors a steered user message when the native user item completes', () => {
  let state = projectConversationOutput('codex', '', {
    kind: 'native.event',
    native: {
      method: 'item/completed',
      params: { turnId: 'turn-1', item: { type: 'userMessage', id: 'input-1', content: [{ type: 'text', text: 'first prompt' }] } },
    },
  });
  state = projectConversationOutput('codex', state, {
    kind: 'message.delta',
    text: 'PART ONE.',
    native: { method: 'item/agentMessage/delta', params: { delta: 'PART ONE.' } },
  });
  state = projectConversationOutput('codex', state, {
    kind: 'native.event',
    native: {
      method: 'item/completed',
      params: { turnId: 'turn-1', item: { type: 'userMessage', id: 'input-2', content: [{ type: 'text', text: 'steered text' }] } },
    },
  });
  state = projectConversationOutput('codex', state, {
    kind: 'message.delta',
    text: 'PART TWO.',
    native: { method: 'item/agentMessage/delta', params: { delta: 'PART TWO.' } },
  });
  assert.equal(state.input_messages, 2);
  assert.deepEqual(state.input_anchors, [{ id: 'input-2', offset: 9, text: 'steered text' }]);
  assert.equal(state.text, 'PART ONE.PART TWO.');
});

test('Codex input replay keeps distinct native items at one offset without turn-id collisions', () => {
  const input = (id: unknown, text: string) => ({kind:'native.event',native:{method:'item/completed',
    params:{threadId:'thread',turnId:'shared-turn',item:{type:'userMessage',id,content:[{type:'text',text}]}}}});
  let state = projectConversationOutput('codex', undefined, input('original','same text'));
  state = projectConversationOutput('codex', JSON.parse(JSON.stringify(state)), input('original','same text'));
  state = projectConversationOutput('codex', state, {kind:'message.delta',text:'before'});
  state = projectConversationOutput('codex', state, input('steer-1','same text'));
  state = projectConversationOutput('codex', state, input('steer-2','same text'));
  state = projectConversationOutput('codex', JSON.parse(JSON.stringify(state)), input('steer-1','same text'));
  for (const id of [undefined, null, '', 12]) state = projectConversationOutput('codex', state, input(id,'unidentified'));
  assert.equal(state.input_messages,3);
  assert.deepEqual(state.codex_input_message_ids,['original','steer-1','steer-2']);
  assert.deepEqual(state.input_anchors,[{id:'steer-1',offset:6,text:'same text'},{id:'steer-2',offset:6,text:'same text'}]);
});

test('Claude interjection anchors preserve the earlier reply and the later result', () => {
  let state = projectConversationOutput('claude', '', start('m1'));
  state = projectConversationOutput('claude', state, delta('FIRST reply.'));
  state = projectConversationOutput(
    'claude',
    state,
    { kind: 'native.event', native: { method: 'crossnode/interjectionProgress', params: { state: 'started', native_message_id: 'i1' } } },
  );
  assert.deepEqual(state.input_anchors, [{ id: 'i1', offset: 12 }]);
  state = projectConversationOutput('claude', state, delta('Second para.'));
  state = projectConversationOutput('claude', state, {
    kind: 'turn.finished',
    status: 'completed',
    native: { type: 'result', subtype: 'success', result: 'Second para.' },
  });
  state = projectConversationOutput('claude', state, delta('Reply to interjection.'));
  assert.equal(state.text, 'FIRST reply.Second para.Reply to interjection.');
  assert.deepEqual(state.input_anchors, [{ id: 'i1', offset: 12 }]);
});

test('DSH correlated command summary replaces streamed text idempotently and ignores raw completion', () => {
  const native={method:'crossnode/queryCompleted',params:{sessionId:'s',commandId:'c1',finalResponse:'Compacted fixture.',finishReason:'completed'}};
  let state=projectConversationOutput('dsh','old partial',event('dsh',native));
  assert.equal(state.text,'Compacted fixture.');
  state=projectConversationOutput('dsh',state,event('dsh',native));
  assert.equal(state.text,'Compacted fixture.');
  const raw=projectConversationOutput('dsh','keep',event('dsh',{...native,method:'session.query.completed'}));
  assert.equal(raw.text,'keep');
});
