import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTIGRAVITY_SPINNER_VERBS,
  pickAntigravityVerbIndex,
  resolveAntigravitySpinnerText,
} from '../packages/workbench/src/lib-antigravity-spinner.ts';
import {
  claudeRetryNotice,
  conversationActivity,
  englishPendingLabel,
  resolveEnglishSpinnerLabel,
  type StartupEvent,
} from '../packages/workbench/src/lib-agent-activity.ts';
import {
  applyClaudeStreamUsage,
  captureClaudeLiveStreamUsage,
  CLAUDE_SPINNER_VERBS,
  extractClaudeTurnTokens,
  formatClaudeDuration,
  formatClaudeTokens,
  getClaudeLiveStreamUsage,
  isClaudeThinkingTokensEvent,
  pickClaudeVerbIndex,
  resolveClaudeSpinnerText,
  type ClaudeStreamUsageEntry,
} from '../packages/workbench/src/lib-claude-spinner.ts';

test('Claude spinner formatting matches Claude CLI concise readout', () => {
  assert.equal(formatClaudeDuration(0), '0s');
  assert.equal(formatClaudeDuration(14), '14s');
  assert.equal(formatClaudeDuration(60), '1m');
  assert.equal(formatClaudeDuration(75), '1m 15s');
  assert.equal(formatClaudeDuration(3660), '1h 1m');

  assert.equal(formatClaudeTokens(420), '420');
  assert.equal(formatClaudeTokens(1000), '1.0k');
  assert.equal(formatClaudeTokens(1420), '1.4k');
  assert.equal(formatClaudeTokens(124500), '125k');
  assert.equal(formatClaudeTokens(1_250_000), '1.3M');

  const idx = pickClaudeVerbIndex('session-123');
  assert.ok(idx >= 0 && idx < CLAUDE_SPINNER_VERBS.length);
  assert.equal(pickClaudeVerbIndex('session-123'), idx);

  const turnVerb = CLAUDE_SPINNER_VERBS[idx];
  assert.equal(resolveClaudeSpinnerText('session-123'), turnVerb);
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'thinking', label: '思考中' }), turnVerb);
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'waiting_model', label: '等待模型' }), turnVerb);
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'responding', label: '正在回答' }), turnVerb);
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'connecting', label: 'Connecting' }), 'Connecting');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'connecting', label: '正在连接' }), 'Connecting');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'running_command', label: '执行命令' }), 'Running command');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'reading', label: '读取文件' }), 'Reading files');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'editing', label: '修改代码' }), 'Editing code');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'compacting_context', label: '压缩上下文' }), 'Compacting context');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'waiting_approval', label: '核对执行权限' }), 'Checking execution permissions');
  assert.equal(resolveClaudeSpinnerText('session-123', { phase: 'connecting_node', label: '准备 SSH 连接' }), 'Preparing SSH connection');
  assert.equal(
    resolveClaudeSpinnerText('session-123', { phase: 'preparing_runtime', stage: 'uploading_components', label: '正在更新云端组件 · 45%' }),
    'Updating server components · 45%',
  );
  assert.equal(
    resolveClaudeSpinnerText('session-123', { phase: 'transferring_images', label: '正在回传图片 · 已接收 240 KB / 1.0 MB' }),
    'Transferring images · Received 240 KB / 1.0 MB',
  );

  const agVerb = ANTIGRAVITY_SPINNER_VERBS[pickAntigravityVerbIndex('session-123')];
  assert.equal(resolveAntigravitySpinnerText('session-123', { phase: 'thinking', label: '思考中' }), agVerb);
  assert.equal(resolveAntigravitySpinnerText('session-123', { phase: 'connecting', label: '正在连接' }), 'Connecting');
  assert.equal(resolveAntigravitySpinnerText('session-123', { phase: 'reading', label: '读取文件' }), 'Reading files');
  assert.equal(resolveEnglishSpinnerLabel({ phase: 'reading', label: '查看图片' }), 'View images');
  assert.equal(englishPendingLabel({ phase: 'connecting', label: '正在连接' }), 'Connecting');
  assert.equal(englishPendingLabel({ label: '正在回复' }), 'Responding');
});

test('extractClaudeTurnTokens aggregates live stream.event and settled assistant usage by message id', () => {
  const liveMap = new Map<string, ClaudeStreamUsageEntry>();
  const currentMsg = { current: null as string | null };

  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: {
              id: 'msg_1',
              usage: { input_tokens: 1200, cache_read_input_tokens: 8000, output_tokens: 12 },
            },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_delta',
            usage: { output_tokens: 340 },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );

  const liveOnly = extractClaudeTurnTokens([], liveMap);
  assert.deepEqual(liveOnly, { inputTokens: 9200, outputTokens: 340, rounds: 1 });

  // Settled assistant event for msg_1 + a second tool-round message msg_2
  const settled = extractClaudeTurnTokens(
    [
      {
        sequence: 1,
        kind: 'native.event',
        payload: {
          native: {
            type: 'assistant',
            message: {
              id: 'msg_1',
              usage: { input_tokens: 1200, cache_read_input_tokens: 8000, output_tokens: 340 },
            },
          },
        },
      },
      {
        sequence: 2,
        kind: 'native.event',
        payload: {
          native: {
            type: 'assistant',
            message: {
              id: 'msg_2',
              usage: { input_tokens: 1500, cache_read_input_tokens: 9000, output_tokens: 510 },
            },
          },
        },
      },
    ],
    liveMap,
  );
  assert.deepEqual(settled, { inputTokens: 10500, outputTokens: 850, rounds: 2 });
});

test('applyClaudeStreamUsage estimates streaming deltas incrementally and reconciles on settlement', () => {
  const liveMap = new Map<string, ClaudeStreamUsageEntry>();
  const currentMsg = { current: null as string | null };

  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: {
              id: 'msg_delta_1',
              usage: { input_tokens: 500, output_tokens: 1 },
            },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );

  // Small 1-char delta does not change rounded token estimate (still 1), so returns false
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'thinking_delta', thinking: 'a' },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    false,
  );

  // thinking_delta (39 chars -> total 40 chars = 10 tokens)
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'thinking_delta', thinking: 'x'.repeat(39) },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );
  assert.deepEqual(extractClaudeTurnTokens([], liveMap), {
    inputTokens: 500,
    outputTokens: 10,
    rounds: 1,
  });

  // input_json_delta (80 chars -> total 120 chars = 30 tokens)
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'input_json_delta', partial_json: 'y'.repeat(80) },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );
  // text_delta (120 chars -> total 240 chars = 60 tokens)
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'z'.repeat(120) },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );
  assert.deepEqual(extractClaudeTurnTokens([], liveMap), {
    inputTokens: 500,
    outputTokens: 60,
    rounds: 1,
  });

  // Unsettled assistant frame keeps live estimate
  assert.deepEqual(
    extractClaudeTurnTokens(
      [
        {
          sequence: 1,
          kind: 'native.event',
          payload: {
            native: {
              type: 'assistant',
              message: {
                id: 'msg_delta_1',
                stop_reason: null,
                usage: { input_tokens: 500, output_tokens: 1 },
              },
            },
          },
        },
      ],
      liveMap,
    ),
    { inputTokens: 500, outputTokens: 60, rounds: 1 },
  );

  // Settled assistant frame overrides slightly inflated live estimate with authoritative output_tokens
  assert.deepEqual(
    extractClaudeTurnTokens(
      [
        {
          sequence: 2,
          kind: 'native.event',
          payload: {
            native: {
              type: 'assistant',
              message: {
                id: 'msg_delta_1',
                stop_reason: 'end_turn',
                usage: { input_tokens: 500, output_tokens: 52 },
              },
            },
          },
        },
      ],
      liveMap,
    ),
    { inputTokens: 500, outputTokens: 52, rounds: 1 },
  );

  // Settled message_delta aligns live outputTokens to authoritative count
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 52 },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );
  assert.deepEqual(extractClaudeTurnTokens([], liveMap), {
    inputTokens: 500,
    outputTokens: 52,
    rounds: 1,
  });
});

test('system/thinking_tokens redacted thinking frames increment live and persisted token counts', () => {
  const liveMap = new Map<string, ClaudeStreamUsageEntry>();
  const currentMsg = { current: 'msg_think_1' as string | null };

  const frame1 = {
    sequence: 1,
    kind: 'native.event',
    payload: {
      native: {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 45,
        estimated_tokens_delta: 45,
      },
    },
  };
  const frame2 = {
    sequence: 2,
    kind: 'native.event',
    payload: {
      native: {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 92,
        estimated_tokens_delta: 47,
      },
    },
  };
  // Second thinking block in the same message resets block-local estimated_tokens but carries delta
  const frame3 = {
    sequence: 3,
    kind: 'native.event',
    payload: {
      native: {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 30,
        estimated_tokens_delta: 30,
      },
    },
  };

  assert.equal(isClaudeThinkingTokensEvent(frame1), true);
  assert.equal(isClaudeThinkingTokensEvent({ kind: 'stream.event', payload: frame1.payload }), false);

  assert.equal(applyClaudeStreamUsage(frame1.payload, currentMsg, liveMap), true);
  assert.equal(extractClaudeTurnTokens([], liveMap).outputTokens, 45);
  assert.equal(applyClaudeStreamUsage(frame2.payload, currentMsg, liveMap), true);
  assert.equal(extractClaudeTurnTokens([], liveMap).outputTokens, 92);
  assert.equal(applyClaudeStreamUsage(frame3.payload, currentMsg, liveMap), true);
  assert.equal(extractClaudeTurnTokens([], liveMap).outputTokens, 122);

  // Persisted events passed directly to extractClaudeTurnTokens also count thinking_tokens
  assert.deepEqual(extractClaudeTurnTokens([frame1, frame2, frame3]), {
    inputTokens: 0,
    outputTokens: 122,
    rounds: 1,
  });
});

test('message_delta and deltas without prior message_start still count and merge cleanly', () => {
  const liveMap = new Map<string, ClaudeStreamUsageEntry>();
  const currentMsg = { current: null as string | null };

  // Skipped message_start: message_delta alone still counts under __stream__
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_delta',
            usage: { output_tokens: 180 },
          },
        },
      },
      currentMsg,
      liveMap,
    ),
    true,
  );
  assert.deepEqual(extractClaudeTurnTokens([], liveMap), {
    inputTokens: 0,
    outputTokens: 180,
    rounds: 1,
  });

  // Subsequent delta before message_start merges into real message id without losing progress
  const map2 = new Map<string, ClaudeStreamUsageEntry>();
  const msg2 = { current: null as string | null };
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'a'.repeat(40) },
          },
        },
      },
      msg2,
      map2,
    ),
    true,
  );
  assert.equal(map2.has('__stream__'), true);
  assert.equal(
    applyClaudeStreamUsage(
      {
        native: {
          type: 'stream_event',
          event: {
            type: 'message_start',
            message: {
              id: 'msg_merged',
              usage: { input_tokens: 300, output_tokens: 2 },
            },
          },
        },
      },
      msg2,
      map2,
    ),
    true,
  );
  assert.equal(map2.has('__stream__'), false);
  assert.deepEqual(extractClaudeTurnTokens([], map2), {
    inputTokens: 300,
    outputTokens: 10,
    rounds: 1,
  });
});

test('module-level captureClaudeLiveStreamUsage persists progress across remounts', () => {
  const sid = 'claude-remount-session-1';
  assert.equal(
    captureClaudeLiveStreamUsage(sid, {
      native: {
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: {
            id: 'msg_r1',
            usage: { input_tokens: 2048, output_tokens: 5 },
          },
        },
      },
    }),
    true,
  );
  assert.equal(
    captureClaudeLiveStreamUsage(sid, {
      native: {
        type: 'system',
        subtype: 'thinking_tokens',
        estimated_tokens: 64,
        estimated_tokens_delta: 64,
      },
    }),
    true,
  );

  // Simulating remount: reading directly from module-level cache restores live token progress
  const cached = getClaudeLiveStreamUsage(sid);
  assert.ok(cached);
  assert.deepEqual(extractClaudeTurnTokens([], cached), {
    inputTokens: 2048,
    outputTokens: 64,
    rounds: 1,
  });
});

test('resolveClaudeSpinnerText exposes transport retries and inactivity warnings instead of playful verbs', () => {
  const turnVerb = CLAUDE_SPINNER_VERBS[pickClaudeVerbIndex('session-retry')];
  assert.equal(
    resolveClaudeSpinnerText('session-retry', { phase: 'waiting_model', label: '等待模型' }),
    turnVerb,
  );
  assert.equal(
    resolveClaudeSpinnerText('session-retry', {
      phase: 'waiting_model',
      transport: 'retry',
      label: 'Claude 正在重试 (2/5)',
    }),
    'Claude retrying (2/5)',
  );
  assert.equal(
    resolveClaudeSpinnerText('session-retry', {
      phase: 'waiting_model',
      transport: 'retry',
      label: 'Claude retrying (3/5)',
    }),
    'Claude retrying (3/5)',
  );
  assert.equal(
    resolveClaudeSpinnerText('session-retry', {
      phase: 'waiting_model',
      transport: 'retry',
    }),
    'Retrying request',
  );
  assert.equal(
    resolveClaudeSpinnerText('session-retry', {
      phase: 'waiting_model',
      label: '等待新活动',
    }),
    'Waiting for activity',
  );
  assert.equal(
    resolveClaudeSpinnerText('session-retry', {
      phase: 'waiting_model',
      label: 'Waiting for activity',
    }),
    'Waiting for activity',
  );

  // End-to-end conversationActivity projection for Claude api_retry into spinner label
  const retryEvent: StartupEvent = {
    sequence: 5,
    session_id: 'session-claude-retry',
    kind: 'native.event',
    created_at: '2026-12-21T20:00:05.000Z',
    payload: {
      native: {
        type: 'system',
        subtype: 'api_retry',
        attempt: 2,
        max_retries: 5,
        error_status: 529,
      },
    },
  };
  assert.deepEqual(claudeRetryNotice(retryEvent), {
    kind: 'retry',
    attempt: 2,
    maxRetries: 5,
    errorStatus: 529,
  });
  const projected = conversationActivity(
    {
      status: 'running',
      session: {
        id: 'session-claude-retry',
        runtime: { activity: { phase: 'waiting_model', updated_at: '2026-12-21T20:00:00.000Z' } },
      },
    },
    undefined,
    [retryEvent],
  );
  assert.equal(projected.transport, 'retry');
  assert.equal(resolveClaudeSpinnerText('session-retry', projected), 'Claude retrying (2/5)');
});
