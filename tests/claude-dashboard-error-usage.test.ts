import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import {
  ClaudeDashboardCollector,
  claudeInputTokens,
  isClaudeErrorMessage,
  isClaudeSyntheticModel,
} from '../packages/agent-host/src/dashboard-claude.ts';
import {
  dashboardUpdateSchema,
  type DashboardUpdate,
} from '../packages/contracts/src/dashboard.ts';

const native = (type: string, fields: Record<string, any> = {}) => ({
  type,
  session_id: 'anonymous-session',
  ...fields,
});
const fixture = () => {
  const updates: DashboardUpdate[] = [];
  let time = 0;
  const collector = new ClaudeDashboardCollector(
    (value) => updates.push(dashboardUpdateSchema.parse(value)),
    'claude-opus-5-5',
    () => time,
  );
  collector.beginTurn('anonymous-session');
  return {
    collector,
    updates,
    clock: (value: number) => {
      time = value;
    },
    context: () => updates.filter((value) => value.context).at(-1)?.context,
    quota: () => updates.filter((value) => value.quota).at(-1)?.quota,
  };
};
const zero = {
  input_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 0,
};
// Minimal anonymous shape of native events 185673 / 185683 from the reported failure.
const goodUsage = {
  input_tokens: 2,
  cache_creation_input_tokens: 3182,
  cache_read_input_tokens: 823977,
  output_tokens: 8,
};
const errorAssistant = native('assistant', {
  error: 'rate_limit',
  message: { id: 'error-placeholder', model: '<synthetic>', usage: zero },
});

test('Claude rate-limit error placeholder preserves the last model, context and measured generation', (t) => {
  const f = fixture();
  t.after(() => f.collector.close());
  f.collector.observe(
    native('result', { modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 } } }),
  );
  f.collector.beginTurn('anonymous-session');
  const stream = (event: Record<string, any>) =>
    f.collector.observe(native('stream_event', { event }));
  stream({
    type: 'message_start',
    message: { id: 'good', model: 'claude-opus-5-5', usage: goodUsage },
  });
  f.clock(100);
  stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'anonymous' } });
  f.clock(1100);
  stream({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 8 },
  });
  stream({ type: 'message_stop' });
  f.collector.observe(
    native('assistant', { message: { id: 'good', model: 'claude-opus-5-5', usage: goodUsage } }),
  );
  f.collector.observe(errorAssistant);
  f.collector.observe(
    native('result', {
      is_error: true,
      subtype: 'error_during_execution',
      modelUsage: { '<synthetic>': { contextWindow: 1 } },
    }),
  );
  assert.equal(f.context()?.used_tokens, 827161);
  assert.equal(f.context()?.window_tokens, 1_000_000);
  assert.equal(f.context()?.quality, 'reported');
  assert.equal(f.updates.at(-1)?.speed?.tokens_per_second, 8);
  assert.equal(f.updates.at(-1)?.speed?.output_tokens, 8);
  assert.ok(f.updates.every((value) => value.model === 'claude-opus-5-5'));
  assert.ok(!f.updates.some((value) => value.context?.reason === 'model_changed'));
});

test('Claude error filtering accepts legitimate zero usage, including after compaction and on a fresh session', (t) => {
  const f = fixture();
  t.after(() => f.collector.close());
  const assistant = (usage: unknown, fields: Record<string, any> = {}) =>
    f.collector.observe(
      native('assistant', { message: { model: 'claude-opus-5-5', usage }, ...fields }),
    );
  assistant(goodUsage);
  assistant(zero, { error: 'api_error' });
  assistant(zero, { is_error: true });
  assistant(zero, { isApiErrorMessage: true });
  f.collector.observe(native('result'));
  assert.equal(f.context()?.used_tokens, 827161);
  f.collector.observe(native('system', { subtype: 'compact_boundary' }));
  assert.equal(f.context()?.reason, 'compacting');
  assert.equal(f.context()?.used_tokens, null);
  assistant(zero, { is_error: false, isApiErrorMessage: false });
  f.collector.observe(native('result'));
  assert.equal(f.context()?.used_tokens, 0);
  assert.equal(f.context()?.quality, 'reported');
  const fresh = fixture();
  t.after(() => fresh.collector.close());
  fresh.collector.observe(
    native('assistant', { message: { model: 'claude-opus-5-5', usage: { input_tokens: 0 } } }),
  );
  assert.equal(fresh.context()?.used_tokens, 0);
});

test('Claude synthetic streams and child init, compaction and quota cannot alter parent telemetry', (t) => {
  const f = fixture();
  t.after(() => f.collector.close());
  f.collector.observe(
    native('assistant', { message: { model: 'claude-opus-5-5', usage: goodUsage } }),
  );
  f.collector.observe(native('result'));
  const before = f.updates.length;
  const children = [
    native('system', { subtype: 'init', model: 'child-model', claude_code_version: '2.1.300' }),
    native('system', { subtype: 'compact_boundary' }),
    native('assistant', { message: { model: 'child-model', usage: zero } }),
    native('rate_limit_event', {
      rate_limit_info: { rateLimitType: 'five_hour', utilization: 1, status: 'rejected' },
    }),
  ];
  for (const child of children) {
    f.collector.observe({ ...child, parent_tool_use_id: 'child' });
    f.collector.observe({ ...child, agent_id: 'child', session_id: 'child-session' });
  }
  f.collector.observe(
    native('stream_event', {
      event: {
        type: 'message_start',
        message: { id: 'error-stream', model: '<synthetic>', usage: zero },
      },
    }),
  );
  f.collector.observe(
    native('stream_event', {
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'error' },
      },
    }),
  );
  assert.equal(f.updates.length, before);
  assert.equal(f.context()?.used_tokens, 827161);
  const requests: unknown[] = [];
  f.collector.refreshContext((value) => requests.push(value));
  assert.deepEqual(requests, [], 'a child init cannot enable the parent summary protocol');
});

test('Claude unified windows retain independent scope and reset, and clear rejected status on new evidence', (t) => {
  const f = fixture();
  t.after(() => f.collector.close());
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const event = (rate_limit_info: Record<string, any>) =>
    f.collector.observe(native('rate_limit_event', { rate_limit_info }));
  // Event 185681, with relative reset timestamps so the regression remains valid.
  event({
    status: 'rejected',
    rateLimitType: 'five_hour',
    resetsAt: reset,
    overageStatus: 'rejected',
    overageDisabledReason: 'org_level_disabled',
    isUsingOverage: false,
    unifiedWindows: {
      five_hour: { utilization: 1, resetsAt: reset },
      seven_day: { utilization: 0.53, resetsAt: reset + 86400 },
      seven_day_sonnet: { utilization: 0.2, resetsAt: reset + 172800 },
    },
  });
  const windows = f.quota()!.windows;
  assert.deepEqual(
    windows.map((value) => [value.id, value.used_percent, value.limited]),
    [
      ['five_hour', 100, true],
      ['seven_day', 53, false],
      ['seven_day_sonnet', 20, false],
    ],
  );
  assert.equal(windows[2].scope, 'Sonnet');
  assert.deepEqual(
    windows.map((value) => value.window_minutes),
    [300, 10080, 10080],
  );
  assert.deepEqual(
    windows.map((value) => value.resets_at),
    [reset, reset + 86400, reset + 172800].map((value) => new Date(value * 1000).toISOString()),
  );
  event({ unifiedWindows: { five_hour: { utilization: 0.05, resetsAt: reset + 18000 } } });
  assert.equal(f.quota()!.windows[0].limited, false);
  assert.equal(f.quota()!.windows[0].used_percent, 5);
  assert.equal(
    f.quota()!.windows[1].used_percent,
    53,
    'partial events preserve unmentioned windows',
  );
  event({ rateLimitType: 'five_hour', status: 'rejected' });
  assert.equal(f.quota()!.windows[0].limited, true);
  event({ rateLimitType: 'five_hour', status: 'allowed' });
  assert.equal(f.quota()!.windows[0].limited, false);
  assert.equal(f.quota()!.windows[0].used_percent, 5, 'status-only events retain measured usage');
});

test('Claude legacy windows recover, expired windows are published away, and malformed samples are ignored', (t) => {
  const f = fixture();
  t.after(() => f.collector.close());
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const event = (rate_limit_info: Record<string, any>) =>
    f.collector.observe(native('rate_limit_event', { rate_limit_info }));
  event({ rateLimitType: 'five_hour', status: 'rejected', utilization: 1, resetsAt: reset });
  event({
    rateLimitType: 'five_hour',
    status: 'allowed_warning',
    utilization: 0,
    resetsAt: reset + 18000,
  });
  assert.equal(f.quota()!.windows[0].used_percent, 0);
  assert.equal(f.quota()!.windows[0].limited, false);
  event({ rateLimitType: 'seven_day', utilization: 0.4, resetsAt: reset + 86400 });
  event({ rateLimitType: 'five_hour', status: 'rejected', utilization: 1, resetsAt: reset - 7200 });
  assert.deepEqual(
    f.quota()!.windows.map((value) => value.id),
    ['seven_day'],
  );
  const before = f.updates.length;
  event({
    unifiedWindows: {
      five_hour: { utilization: NaN },
      seven_day: { utilization: -1 },
      'not a valid scope': { utilization: 0.5 },
    },
  });
  assert.equal(f.updates.length, before);
  event({ rateLimitType: 'seven_day', resetsAt: reset - 7200 });
  assert.equal(f.quota()!.status, 'unavailable');
  assert.deepEqual(f.quota()!.windows, []);
});

test('Claude included Fable allowance and actual overage remain semantically separate', t => {
  const f = fixture();t.after(() => f.collector.close());
  const reset = Math.floor(Date.now() / 1000) + 3600;
  f.collector.observe(native('rate_limit_event', {rate_limit_info: {
    rateLimitType: 'seven_day_overage_included', status: 'allowed', utilization: 0.09, resetsAt: reset,
    unifiedWindows: {
      seven_day_overage_included: {utilization: 0.09, resetsAt: reset},
      seven_day_sonnet: {utilization: 0.09, resetsAt: reset},
      overage: {utilization: 0.09, resetsAt: reset},
    },
  }}));
  const quota = f.quota()!;
  assert.deepEqual(quota.windows.map(window => window.id), ['seven_day_fable', 'seven_day_sonnet', 'extra_usage']);
  assert.equal(quota.windows[0].scope, 'Fable');
  assert.equal(quota.windows[2].label, '额外付费用量');assert.equal(quota.windows[2].scope, undefined);
  assert.equal(quota.windows[2].window_minutes, undefined);
  assert.equal(quota.windows.length, 3, 'identical percentages cannot collapse different billing semantics');
});

test('Claude shared telemetry helpers distinguish errors from zero and reject malformed token counts', () => {
  assert.equal(isClaudeSyntheticModel('<synthetic>'), true);
  assert.equal(isClaudeSyntheticModel('claude-opus-5-5'), false);
  assert.equal(isClaudeErrorMessage(errorAssistant), true);
  assert.equal(
    isClaudeErrorMessage({ type: 'assistant', message: { model: '<synthetic>' } }),
    true,
  );
  assert.equal(
    isClaudeErrorMessage({
      type: 'assistant',
      isApiErrorMessage: true,
      message: { model: 'claude-opus-5-5', usage: zero },
    }),
    true,
  );
  assert.equal(
    isClaudeErrorMessage({ type: 'assistant', message: { usage: zero }, is_error: false }),
    false,
  );
  assert.equal(claudeInputTokens(goodUsage), 827161);
  assert.equal(claudeInputTokens(zero), 0);
  assert.equal(claudeInputTokens({ input_tokens: 0 }), 0);
  for (const usage of [
    null,
    {},
    { input_tokens: -1 },
    { input_tokens: NaN },
    { input_tokens: 0, cache_read_input_tokens: null },
    { input_tokens: Number.MAX_SAFE_INTEGER, cache_creation_input_tokens: 1 },
  ]) {
    assert.equal(claudeInputTokens(usage), undefined);
  }
});

test(
  'Claude runtime forwards subagent assistant usage to dashboard without leaking child frames or mutating parent context',
  { timeout: 12000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-subagent-usage-'));
    const script = path.join(directory, 'fake-claude.mjs');
    const mcpConfig = path.join(directory, 'mcp.json');
    await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: {} }));
    await fs.writeFile(
      script,
      `import { createInterface } from 'node:readline';
const send = (value) => console.log(JSON.stringify(value));
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type !== 'user') return;
  send({ type: 'system', subtype: 'init', session_id: 'root-session', model: 'claude-opus-5-5' });
  send({ ...msg, session_id: 'root-session' });
  send({
    type: 'assistant',
    session_id: 'root-session',
    parent_tool_use_id: null,
    message: {
      id: 'parent-msg',
      model: 'claude-opus-5-5',
      usage: { input_tokens: 2, cache_creation_input_tokens: 3182, cache_read_input_tokens: 823977, output_tokens: 8 },
      content: [{ type: 'tool_use', id: 'tool-child', name: 'Agent', input: { description: 'Review', prompt: 'Review code' } }],
    },
  });
  send({
    type: 'system',
    subtype: 'task_started',
    session_id: 'root-session',
    task_id: 'task-child',
    task_type: 'local_agent',
    tool_use_id: 'tool-child',
    description: 'Review',
  });
  send({
    type: 'assistant',
    session_id: 'root-session',
    parent_tool_use_id: 'tool-child',
    message: {
      id: 'child-msg-parent-ref',
      model: 'claude-haiku-4-5',
      usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 50, output_tokens: 25 },
      content: [{ type: 'text', text: 'Child reply 1' }],
    },
  });
  send({
    type: 'assistant',
    session_id: 'root-session',
    agent_id: 'task-child',
    message: {
      id: 'child-msg-agent-ref',
      model: 'claude-sonnet-4-6',
      usage: { input_tokens: 200, cache_creation_input_tokens: 10, cache_read_input_tokens: 0, output_tokens: 40 },
      content: [{ type: 'text', text: 'Child reply 2' }],
    },
  });
  send({
    type: 'system',
    subtype: 'task_notification',
    session_id: 'root-session',
    task_id: 'task-child',
    status: 'completed',
    summary: 'Done',
  });
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: 'root-session',
    uuid: 'root-result',
    result: 'Completed',
  });
});
`,
    );
    const updates: DashboardUpdate[] = [];
    const emitted: Array<Record<string, any>> = [];
    const runtime = await createClaudeRuntime({
      executable: process.execPath,
      executableArgs: [script],
      cwd: directory,
      mcpConfig,
      model: 'claude-opus-5-5',
      dashboard: (update) => updates.push(dashboardUpdateSchema.parse(update)),
    });
    t.after(async () => {
      await runtime.close();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const outcome = await runtime.prompt({
      prompt: 'Run subagent',
      signal: AbortSignal.timeout(8000),
      emit: (event) => emitted.push(event),
    });
    assert.equal(outcome.status, 'completed');
    assert.equal(
      emitted.some((e) => e.type === 'assistant' && (e.parent_tool_use_id || e.agent_id)),
      false,
      'child assistant frames remain isolated from the main transcript stream',
    );
    const usageEntries = updates.flatMap((u) => u.usage?.entries ?? []);
    const byKey = new Map(usageEntries.map((entry) => [entry.entry_key, entry]));
    assert.equal(byKey.get('claude:parent-msg')?.total_tokens, 827169);
    assert.equal(byKey.get('claude:child-msg-parent-ref')?.model, 'claude-haiku-4-5');
    assert.equal(byKey.get('claude:child-msg-parent-ref')?.total_tokens, 195);
    assert.equal(byKey.get('claude:child-msg-agent-ref')?.model, 'claude-sonnet-4-6');
    assert.equal(byKey.get('claude:child-msg-agent-ref')?.total_tokens, 250);
    assert.ok(updates.every((u) => !u.model || u.model === 'claude-opus-5-5'));
    assert.equal(
      updates.filter((u) => u.context).at(-1)?.context?.used_tokens,
      827161,
      'parent context window reading is unaffected by child assistant frames',
    );
  },
);
