import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTIGRAVITY_SPINNER_VERBS,
  pickAntigravityVerbIndex,
  resolveAntigravitySpinnerText,
} from '../packages/workbench/src/lib-antigravity-spinner.ts';
import {
  englishPendingLabel,
  resolveEnglishSpinnerLabel,
} from '../packages/workbench/src/lib-agent-activity.ts';
import {
  applyClaudeStreamUsage,
  CLAUDE_SPINNER_VERBS,
  extractClaudeTurnTokens,
  formatClaudeDuration,
  formatClaudeTokens,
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
