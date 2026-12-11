import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter, once } from 'node:events';
import { CodexDashboardCollector, codexQuotaWindows } from '../packages/agent-host/src/dashboard-codex.ts';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { dashboardUpdateSchema } from '../packages/contracts/src/dashboard.ts';
import type { DashboardUpdate } from '../packages/contracts/src/dashboard.ts';

function setup(
  rpc: (method: string, params: unknown) => Promise<unknown> = async () => ({
    account: { type: 'apiKey' },
  }),
) {
  let time = Date.UTC(2026, 9, 28);
  const updates: DashboardUpdate[] = [];
  const collector = new CodexDashboardCollector({
    rpc,
    now: () => time,
    emit: (update) => {
      dashboardUpdateSchema.parse(update);
      updates.push(update);
    },
  });
  const event = (method: string, params: Record<string, unknown> = {}) =>
    collector.observe({
      method,
      params: { threadId: 'thread-test', turnId: 'turn-test', ...params },
    });
  const startTurn = (id = 'turn-test') => event('turn/started', { turn: { id } });
  const usage = (last: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    event('thread/tokenUsage/updated', {
      tokenUsage: {
        last: {
          totalTokens: 300,
          inputTokens: 200,
          cachedInputTokens: 100,
          outputTokens: 100,
          reasoningOutputTokens: 10,
          ...last,
        },
        total: { totalTokens: 9000, outputTokens: 3000 },
        modelContextWindow: 1000,
        ...extra,
      },
    });
  return {
    collector,
    updates,
    event,
    startTurn,
    finishTurn: () => event('turn/completed', { turn: { id: 'turn-test', status: 'completed' } }),
    usage,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test('Codex named buckets preserve their reported time periods in each window label', () => {
  const windows=codexQuotaWindows({rateLimitsByLimitId:{
    first:{limitId:'first',limitName:'Shared pool',primary:{usedPercent:0,windowDurationMins:300},secondary:{usedPercent:18,windowDurationMins:10080}},
    second:{limitId:'second',limitName:'Other pool',primary:{usedPercent:23,windowDurationMins:60}},
  }});
  assert.deepEqual(windows.map(window=>window.label),['Shared pool · 5 小时','Shared pool · 每周','Other pool · 1 小时']);
  assert.deepEqual(windows.map(window=>window.scope),['Shared pool','Shared pool','Other pool']);
  assert.deepEqual(windows.map(window=>window.id),['first:primary','first:secondary','second:primary']);
  assert.ok(windows.every(window=>window.resets_at===null));
  const longName=codexQuotaWindows({rateLimitsByLimitId:{long:{limitId:'long',limitName:'x'.repeat(70),primary:{usedPercent:10,windowDurationMins:300}}}});
  assert.equal(longName[0].scope,undefined);
  assert.ok((longName[0].label?.length ?? 0)<=100);
});

test('Codex context uses the latest native request, handles compaction, and never sums cached/reasoning counts', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test', 'model-test');
  await s.collector.refresh();
  s.startTurn();
  s.usage();
  assert.deepEqual(s.updates.at(-1)?.context, {
    used_tokens: 300,
    window_tokens: 1000,
    used_percent: 30,
    quality: 'reported',
  });
  s.event('item/started', { item: { type: 'contextCompaction', id: 'compact' } });
  assert.equal(s.updates.at(-1)?.context?.reason, 'compacting');
  s.usage({ totalTokens: 80 });
  assert.equal(s.updates.at(-1)?.context?.used_tokens, 80);
  s.event('model/rerouted', { toModel: 'model-two' });
  assert.equal(s.updates.at(-1)?.model, 'model-two');
  assert.equal(s.updates.at(-1)?.context?.reason, 'model_changed');
  s.usage({ totalTokens: -1 }, { modelContextWindow: null });
  assert.equal(s.updates.at(-1)?.context?.used_tokens, null);
  assert.equal(s.updates.at(-1)?.context?.window_tokens, null);
  assert.equal(s.updates.at(-1)?.context?.quality, 'unavailable');
  const before = s.updates.length;
  s.event('thread/tokenUsage/updated', {
    threadId: 'other-thread',
    tokenUsage: { last: { totalTokens: 999 } },
  });
  assert.equal(s.updates.length, before);
});

test('Codex quota reads are throttled, multi-bucket notifications work while idle, and credentials do not escape', async (t) => {
  const calls: Array<[string, unknown]> = [];
  const s = setup(async (method, params) => {
    calls.push([method, params]);
    if (method === 'account/read')
      return {
        requiresOpenaiAuth: true,
        account: {
          type: 'chatgpt',
          accountId: '2c98220e-a995-4ac4-8295-f3dc139d58cc',
          email: 'private@example.invalid',
          accessToken: 'never-export-this-token',
        },
      };
    return {
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1800000000 },
          secondary: null,
        },
        other: {
          limitId: 'other',
          limitName: 'Other bucket',
          secondary: { usedPercent: 42, windowDurationMins: 10080, resetsAt: null },
        },
      },
    };
  });
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  await s.collector.refresh();
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['account/read', 'account/rateLimits/read'],
  );
  assert.deepEqual(calls[0][1], { refreshToken: false });
  const quota = s.updates.at(-1)?.quota;
  assert.equal(quota?.status, 'available');
  assert.match(quota?.account_key ?? '', /^codex:[a-f0-9]{64}$/);
  assert.equal(quota?.windows.length, 2);
  assert.equal(quota?.windows[1].resets_at, null);
  s.collector.observe({
    method: 'account/rateLimits/updated',
    params: {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1800000000 },
      },
    },
  });
  assert.equal(s.updates.at(-1)?.quota?.windows[0].used_percent, 40);
  assert.equal(s.updates.at(-1)?.quota?.windows.length, 2);
  assert.equal(JSON.stringify(s.updates).includes('private@example'), false);
  assert.equal(JSON.stringify(s.updates).includes('never-export'), false);
  s.advance(60_000);
  await s.collector.refresh();
  assert.equal(calls.length, 4);
});

test('Codex API or external-provider quota remains unavailable and email-only accounts do not get fabricated identities', async (t) => {
  for (const [response, reason] of [
    [{ account: { type: 'apiKey' }, requiresOpenaiAuth: true }, 'unsupported_auth'],
    [{ account: { type: 'chatgpt' }, requiresOpenaiAuth: false }, 'unsupported_provider'],
  ] as const) {
    const calls: string[] = [];
    const s = setup(async (method) => {
      calls.push(method);
      return response;
    });
    t.after(() => s.collector.dispose());
    s.collector.start('thread-test');
    await s.collector.refresh();
    assert.deepEqual(calls, ['account/read']);
    assert.equal(s.updates.at(-1)?.quota?.reason, reason);
    assert.deepEqual(s.updates.at(-1)?.quota?.windows, []);
  }
  const s = setup(async (method) =>
    method === 'account/read'
      ? { account: { type: 'chatgpt', email: 'user@example.invalid' } }
      : { rateLimits: { primary: { usedPercent: 10 } } },
  );
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  assert.equal(s.updates.at(-1)?.quota?.account_key, undefined);
});

test('Codex preserves newer idle quota notifications and discards an old account response after authentication changes', async (t) => {
  let release!: (value: unknown) => void;
  let apiMode = false;
  const s = setup(async (method) =>
    method === 'account/read'
      ? { account: { type: apiMode ? 'apiKey' : 'chatgpt' } }
      : new Promise((resolve) => {
          release = resolve;
        }),
  );
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  const first = s.collector.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  s.collector.observe({
    method: 'account/rateLimits/updated',
    params: {
      rateLimits: { limitId: 'codex', primary: { usedPercent: 80 } },
    },
  });
  release({ rateLimits: { limitId: 'codex', primary: { usedPercent: 5 } } });
  await first;
  assert.equal(s.updates.at(-1)?.quota?.windows[0].used_percent, 80);
  s.advance(60_000);
  const second = s.collector.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  apiMode = true;
  s.collector.observe({ method: 'account/updated', params: { authMode: 'apiKey' } });
  release({ rateLimits: { limitId: 'codex', primary: { usedPercent: 10 } } });
  await second;
  await s.collector.refresh();
  assert.equal(s.updates.at(-1)?.quota?.reason, 'unsupported_auth');
  assert.deepEqual(s.updates.at(-1)?.quota?.windows, []);
});

test('Codex output speed is a bounded estimate using single-generation usage, including usage after turn completion', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'first piece' });
  s.advance(1000);
  s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'second piece' });
  s.advance(30_000); // Post-generation bookkeeping must not enter the speed denominator.
  s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed' } });
  assert.equal(s.updates.at(-1)?.speed?.quality, 'unavailable');
  s.usage(); // Token accounting is allowed to arrive after turn/completed.
  assert.deepEqual(s.updates.at(-1)?.speed, {
    tokens_per_second: 90,
    output_tokens: 90,
    duration_ms: 1000,
    quality: 'estimated',
    phase: 'complete',
    basis: 'generation',
    samples: [{ tokens_per_second: 90, output_tokens: 90, at: Date.UTC(2026, 9, 28) + 31_000 }],
  });
  s.startTurn('turn-next');
  assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, null);
  const before = s.updates.length;
  s.usage(); // Late accounting from the older turn must not replace the new one.
  assert.equal(s.updates.length, before);
});

test('Codex command boundary rejects late previous-turn usage before and after the next native turn starts', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  s.usage();
  s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed' } });
  s.collector.beginTurn();
  assert.equal(s.updates.at(-1)?.context?.used_tokens, null);
  assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, null);
  const waitingCount = s.updates.length;
  s.usage({ totalTokens: 777 });
  s.startTurn(); // A delayed duplicate turn/started is not the new command.
  assert.equal(s.updates.length, waitingCount);
  s.startTurn('turn-new');
  const startedCount = s.updates.length;
  s.usage({ totalTokens: 888 });
  assert.equal(s.updates.length, startedCount);
  s.event('thread/tokenUsage/updated', {
    turnId: 'turn-new',
    tokenUsage: {
      last: { totalTokens: 20, outputTokens: 5, reasoningOutputTokens: 0 },
      modelContextWindow: 1000,
    },
  });
  assert.equal(s.updates.at(-1)?.context?.used_tokens, 20);
  const knownCount = s.updates.length;
  s.startTurn('turn-new'); // RPC binding must not reset a turn already seen in notifications.
  assert.equal(s.updates.length, knownCount);
});

test('Codex does not invent generation speed for mixed tool output, buffered output, or missing reasoning usage', async (t) => {
  for (const scenario of [
    'tool',
    'one-delta',
    'missing-reasoning',
    'missing-tool-turn',
  ] as const) {
    const s = setup();
    t.after(() => s.collector.dispose());
    s.collector.start('thread-test');
    await s.collector.refresh();
    s.startTurn();
    s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'one' });
    if (scenario === 'tool') s.event('item/tool/call', { tool: 'crossnode_command_run' });
    if (scenario === 'missing-tool-turn')
      s.event('item/tool/call', { turnId: undefined, tool: 'crossnode_command_run' });
    s.advance(5000);
    if (scenario !== 'one-delta')
      s.event('item/agentMessage/delta', {
        itemId: 'answer',
        delta: 'two',
      });
    s.usage(scenario === 'missing-reasoning' ? { reasoningOutputTokens: undefined } : {});
    s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed' } });
    assert.equal(s.updates.at(-1)?.speed?.quality, 'unavailable', scenario);
    assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, null, scenario);
  }
});

test('Codex measures the text response after a tool request and excludes its waiting time', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  s.event('item/started', { item: { type: 'agentMessage', id: 'commentary' } });
  s.event('item/agentMessage/delta', { itemId: 'commentary', delta: 'Checking ' });
  s.advance(1000);
  s.event('item/agentMessage/delta', { itemId: 'commentary', delta: 'the project.' });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'commentary' } });
  s.event('item/started', { item: { type: 'dynamicToolCall', id: 'tool' } });
  s.event('item/tool/call', { tool: 'crossnode_command_run' });
  s.advance(60_000);
  s.event('item/completed', { item: { type: 'dynamicToolCall', id: 'tool' } });
  s.usage({ outputTokens: 40, reasoningOutputTokens: 0 }, {
    total: { totalTokens: 300, outputTokens: 40, reasoningOutputTokens: 0 },
  });
  assert.equal(s.updates.some(update => typeof update.speed?.tokens_per_second === 'number'), false,
    'tool argument tokens cannot be divided by commentary timing');

  s.event('item/started', { item: { type: 'agentMessage', id: 'answer' } });
  s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'The result ' });
  s.advance(1000);
  s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'is ready.' });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'answer' } });
  s.advance(10_000); // Delayed accounting is not model generation time either.
  s.usage({}, { total: { totalTokens: 600, outputTokens: 140, reasoningOutputTokens: 10 } });
  assert.equal(s.updates.at(-1)?.speed?.samples, undefined, 'the final item summary is still pending');
  s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed', items: [
    { type: 'agentMessage', id: 'commentary' }, { type: 'dynamicToolCall', id: 'tool' },
    { type: 'agentMessage', id: 'answer' },
  ] } });
  assert.deepEqual(s.updates.at(-1)?.speed, {
    tokens_per_second: 90, output_tokens: 90, duration_ms: 1000,
    quality: 'estimated', phase: 'complete', basis: 'generation',
    samples: [{ tokens_per_second: 90, output_tokens: 90, at: Date.UTC(2026, 9, 28) + 72_000 }],
  }, 'historical tool items in the turn summary do not invalidate the final response');
});

test('Codex measures tool-calling responses live from reasoning end to tool dispatch on the native clock', async t => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  const numbers = () => s.updates.filter(update => typeof update.speed?.tokens_per_second === 'number');
  // Response 1: reasoning, commentary, then a command whose execution and output take 30 s.
  s.event('item/started', { item: { type: 'reasoning', id: 'r1', startedAtMs: 1_000 } });
  s.event('item/completed', { item: { type: 'reasoning', id: 'r1', startedAtMs: 1_000, completedAtMs: 2_000 } });
  s.event('item/started', { item: { type: 'agentMessage', id: 'm1', startedAtMs: 2_010 } });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'm1', text: 'Checking.', startedAtMs: 2_010, completedAtMs: 3_000 } });
  s.event('item/tool/call', { callId: 'dyn' });
  s.event('item/started', { item: { type: 'dynamicToolCall', id: 'dyn', startedAtMs: 5_000 } });
  s.event('item/started', { item: { type: 'commandExecution', id: 'cmd', startedAtMs: 6_000 } });
  s.event('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'frame=1' });
  s.event('item/completed', { item: { type: 'dynamicToolCall', id: 'dyn', startedAtMs: 5_000, completedAtMs: 5_100 } });
  s.advance(30_000);
  s.event('item/completed', { item: { type: 'commandExecution', id: 'cmd', startedAtMs: 6_000, completedAtMs: 36_000 } });
  s.usage({ outputTokens: 260, reasoningOutputTokens: 60 }, { total: { totalTokens: 1, outputTokens: 260 } });
  assert.equal(numbers().length, 0, 'settled by the next response boundary');
  // Response 2: a bare tool call without reasoning or text has no observable first token.
  s.event('item/started', { item: { type: 'mcpToolCall', id: 'bare', startedAtMs: 40_000 } });
  let speed = numbers().at(-1)!.speed!;
  assert.equal(speed.phase, 'streaming');
  assert.equal(speed.output_tokens, 200);
  assert.equal(speed.duration_ms, 4_000, 'reasoning end to the last dispatched tool');
  assert.equal(speed.tokens_per_second, 50);
  s.usage({ outputTokens: 80, reasoningOutputTokens: 0 }, { total: { totalTokens: 2, outputTokens: 340 } });
  // Response 3: reasoning resumes after the tool call began, so reasoning time would leak in.
  s.event('item/started', { item: { type: 'agentMessage', id: 'm3', startedAtMs: 50_000 } });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'm3', text: 'x', startedAtMs: 50_000, completedAtMs: 51_000 } });
  s.event('item/started', { item: { type: 'reasoning', id: 'r3', startedAtMs: 51_500 } });
  s.event('item/completed', { item: { type: 'reasoning', id: 'r3', startedAtMs: 51_500, completedAtMs: 52_000 } });
  s.event('item/started', { item: { type: 'fileChange', id: 'patch', startedAtMs: 53_000 } });
  s.usage({ outputTokens: 300, reasoningOutputTokens: 20 }, { total: { totalTokens: 3, outputTokens: 640 } });
  s.finishTurn();
  speed = s.updates.at(-1)!.speed!;
  assert.equal(speed.phase, 'complete');
  assert.equal(speed.samples?.length, 1, 'only the first response is measurable');
  assert.equal(speed.tokens_per_second, 50);
});

test('Codex keeps tool responses unmeasured without native dispatch times or with server-side tools', async t => {
  for (const scenario of ['request-only', 'untimed-tool', 'web-search'] as const) {
    const s = setup();
    t.after(() => s.collector.dispose());
    s.collector.start('thread-test');
    await s.collector.refresh();
    s.startTurn();
    s.event('item/started', { item: { type: 'agentMessage', id: 'm', startedAtMs: 1_000 } });
    s.event('item/completed', { item: { type: 'agentMessage', id: 'm', text: 'x', startedAtMs: 1_000, completedAtMs: 2_000 } });
    if (scenario === 'request-only') s.event('item/tool/call', { callId: 'dyn' });
    if (scenario === 'untimed-tool') s.event('item/started', { item: { type: 'commandExecution', id: 'cmd' } });
    if (scenario === 'web-search') {
      s.event('item/started', { item: { type: 'webSearch', id: 'w', startedAtMs: 2_500 } });
      s.event('item/started', { item: { type: 'commandExecution', id: 'cmd', startedAtMs: 4_000 } });
    }
    s.usage();
    s.finishTurn();
    assert.equal(s.updates.some(update => update.speed?.samples?.length), false, scenario);
  }
});

test('Codex pairs each response with distinct usage and ignores duplicates while the next response streams', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  const oldUsage = () => s.usage({}, {
    total: { totalTokens: 300, outputTokens: 100, reasoningOutputTokens: 10 },
  });
  const available = () => s.updates.filter(update => typeof update.speed?.tokens_per_second === 'number');
  const stream = (id: string, duration: number) => {
    s.event('item/started', { item: { type: 'agentMessage', id } });
    s.event('item/agentMessage/delta', { itemId: id, delta: 'first ' });
    s.advance(duration);
    s.event('item/agentMessage/delta', { itemId: id, delta: 'last' });
    s.event('item/completed', { item: { type: 'agentMessage', id } });
  };
  stream('first-answer', 1000);
  oldUsage();
  assert.equal(available().length, 0);
  const firstCount = s.updates.length;
  oldUsage();
  assert.equal(s.updates.length, firstCount, 'the same usage event cannot settle another response');

  s.advance(60_000);
  s.event('item/started', { item: { type: 'agentMessage', id: 'second-answer' } });
  assert.equal(available().at(-1)?.speed?.tokens_per_second, 90, 'the next response settles the first one');
  s.event('item/agentMessage/delta', { itemId: 'second-answer', delta: 'next ' });
  const midstream = s.updates.length;
  oldUsage(); // A late duplicate belongs to the first response, not this partial stream.
  assert.equal(s.updates.length, midstream);
  s.advance(2000);
  s.event('item/agentMessage/delta', { itemId: 'second-answer', delta: 'result' });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'second-answer' } });
  const beforeUsage = s.updates.length;
  oldUsage();
  assert.equal(s.updates.length, beforeUsage);
  s.usage({ totalTokens: 500, outputTokens: 160, reasoningOutputTokens: 60 }, {
    total: { totalTokens: 800, outputTokens: 260, reasoningOutputTokens: 70 },
  });
  s.finishTurn();
  const speed = available().at(-1)!.speed!;
  assert.equal(speed.tokens_per_second, 190 / 3);
  assert.equal(speed.duration_ms, 3000);
  assert.equal(speed.output_tokens, 190);
  assert.deepEqual(speed.samples?.map(sample => sample.tokens_per_second), [90, 50]);
  const secondCount = available().length;
  oldUsage();
  assert.equal(available().length, secondCount, 'a late older accounting event cannot replace the new sample');
});

test('Codex completes a response estimate when item completion trails its token accounting', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  s.event('item/started', { item: { type: 'agentMessage', id: 'answer' } });
  s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'first' });
  s.advance(1000);
  s.event('item/agentMessage/delta', { itemId: 'answer', delta: 'last' });
  s.usage();
  assert.equal(s.updates.some(update => typeof update.speed?.tokens_per_second === 'number'), false);
  s.advance(30_000);
  s.event('item/completed', { item: { type: 'agentMessage', id: 'answer' } });
  s.finishTurn();
  assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, 90);
  assert.equal(s.updates.at(-1)?.speed?.duration_ms, 1000);
});

test('Codex uses the native text-item clock, including buffered text and background child status', async t => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test', 'astra');
  await s.collector.refresh();
  s.startTurn();
  const child = { type: 'subAgentActivity', id: 'child-status', agentThreadId: 'child', kind: 'completed' };
  s.event('item/started', { item: { type: 'agentMessage', id: 'answer' }, startedAtMs: 10_000 });
  s.event('item/completed', { item: child });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'Final answer' }, completedAtMs: 13_525 });
  s.usage({ outputTokens: 194, reasoningOutputTokens: 8 });
  s.event('item/started', { item: { ...child, id: 'late-status' } });
  s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed', items: [child] } });
  const speed = s.updates.at(-1)!.speed!;
  assert.equal(speed.output_tokens, 186);
  assert.equal(speed.duration_ms, 3525);
  assert.equal(speed.tokens_per_second, 186_000 / 3525);
  assert.equal(speed.samples?.length, 1);
  s.collector.beginTurn('astra');
  assert.equal(s.updates.at(-1)?.speed?.output_tokens, null);
  assert.equal(s.updates.at(-1)?.speed?.samples?.length, 1);
  s.collector.beginTurn('sol');
  assert.equal(s.updates.at(-1)?.model, 'sol');
  assert.equal(s.updates.at(-1)?.speed?.samples, undefined);
});

test('Codex merges overlapping native time spans and keeps mixed tool responses out of the aggregate', async t => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  for (const [id, start, end] of [['one', 1000, 2600], ['two', 2200, 3000]] as const) {
    s.event('item/completed', { item: { type: 'agentMessage', id, text: 'Native text', startedAtMs: start, completedAtMs: end } });
  }
  s.usage();
  s.event('item/started', { item: { type: 'agentMessage', id: 'commentary' } });
  assert.equal(s.updates.at(-1)?.speed?.duration_ms, 2000);
  s.event('item/completed', { item: { type: 'agentMessage', id: 'commentary', text: 'Calling…', startedAtMs: 4000, completedAtMs: 6000 } });
  s.event('item/completed', { item: { type: 'collabAgentToolCall', id: 'spawn' } });
  s.usage({ outputTokens: 500 });
  s.finishTurn();
  const speed = s.updates.at(-1)!.speed!;
  assert.equal(speed.tokens_per_second, 45);
  assert.equal(speed.output_tokens, 90);
  assert.equal(speed.samples?.length, 1);
});

test('Codex uses native terminal times in preference to the clock of the arriving chunks', async t => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  const arrival = (delta: string, at: number) => s.collector.observe({ method: 'item/agentMessage/delta',
    params: { threadId: 'thread-test', turnId: 'turn-test', itemId: 'answer', delta } }, at);
  arrival('part 1', 100);
  arrival('part 2', 2100);
  s.advance(60_000);
  const item = { type: 'agentMessage', id: 'answer' };
  s.event('item/completed', { item });
  s.usage();
  assert.equal(s.updates.at(-1)?.speed?.samples, undefined);
  s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed',
    items: [{ ...item, startedAtMs: 100_000, completedAtMs: 103_000 }] } });
  const final = s.updates.at(-1)!.speed!;
  assert.equal(final.duration_ms, 3000);
  assert.equal(final.output_tokens, 90);
  assert.deepEqual(final.samples, [{ at: Date.UTC(2026, 9, 28) + 60_000, output_tokens: 90, tokens_per_second: 30 }]);
});

test('a late summary cannot leave interrupted, tool-mixed or sub-100ms responses in the sample history', async t => {
  for (const scenario of ['interrupted', 'unseen-tool', 'short-native'] as const) {
    const s = setup();
    t.after(() => s.collector.dispose());
    s.collector.start('thread-test');
    await s.collector.refresh();
    s.startTurn();
    const item = { type: 'agentMessage', id: 'answer' };
    s.event('item/agentMessage/delta', { itemId: item.id, delta: 'first' });
    s.advance(1000);
    s.event('item/agentMessage/delta', { itemId: item.id, delta: 'last' });
    s.event('item/completed', { item });
    s.usage();
    s.event('turn/completed', { turn: {
      id: 'turn-test', status: scenario === 'interrupted' ? 'interrupted' : 'completed',
      items: scenario === 'short-native' ? [{ ...item, startedAtMs: 9000, completedAtMs: 9080 }] :
        scenario === 'unseen-tool' ? [item, { type: 'dynamicToolCall', id: 'unreported' }] : [item],
    } });
    assert.equal(s.updates.some(update => update.speed?.samples?.length), false, scenario);
    assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, null, scenario);
  }
});

test('Codex fallback uses chunk arrival time and does not infer streaming from draining a buffered chunk', async t => {
  for (const interval of [0, 2000]) {
    const s = setup();
    t.after(() => s.collector.dispose());
    s.collector.start('thread-test');
    await s.collector.refresh();
    s.startTurn();
    const part = { method: 'item/agentMessage/delta', params: {
      threadId: 'thread-test', turnId: 'turn-test', itemId: 'a', delta: 'text',
    } };
    s.collector.observe(part, 100);
    s.advance(5000);
    s.collector.observe(part, 100 + interval);
    s.event('item/completed', { item: { type: 'agentMessage', id: 'a', startedAtMs: 20, completedAtMs: 10 } });
    s.usage();
    s.finishTurn();
    assert.equal(s.updates.at(-1)?.speed?.duration_ms, interval || null);
    assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, interval ? 45 : null);
  }
});

test('Codex combines measured text items from one request without counting gaps between items', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  for (const [id, duration] of [['first', 1000], ['second', 2000]] as const) {
    s.event('item/started', { item: { type: 'agentMessage', id } });
    s.event('item/agentMessage/delta', { itemId: id, delta: 'first' });
    s.advance(duration);
    s.event('item/agentMessage/delta', { itemId: id, delta: 'last' });
    s.event('item/completed', { item: { type: 'agentMessage', id } });
    s.advance(60_000);
  }
  s.usage();
  s.finishTurn();
  assert.equal(s.updates.at(-1)?.speed?.tokens_per_second, 30);
  assert.equal(s.updates.at(-1)?.speed?.duration_ms, 3000);
  assert.equal(s.updates.at(-1)?.speed?.output_tokens, 90);
});

test('Codex cannot assign all request tokens to only the measurable item when another item was buffered', async (t) => {
  const s = setup();
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  s.startTurn();
  s.event('item/started', { item: { type: 'agentMessage', id: 'buffered' } });
  s.event('item/agentMessage/delta', { itemId: 'buffered', delta: 'one buffered message' });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'buffered' } });
  s.event('item/started', { item: { type: 'agentMessage', id: 'streamed' } });
  s.event('item/agentMessage/delta', { itemId: 'streamed', delta: 'first' });
  s.advance(1000);
  s.event('item/agentMessage/delta', { itemId: 'streamed', delta: 'last' });
  s.event('item/completed', { item: { type: 'agentMessage', id: 'streamed' } });
  s.usage();
  s.event('turn/completed', { turn: { id: 'turn-test', status: 'completed' } });
  assert.equal(s.updates.some(update => typeof update.speed?.tokens_per_second === 'number'), false);
});

test('Codex telemetry failures and disposal do not throw or publish delayed account results', async (t) => {
  const s = setup(async () => {
    throw new Error('private upstream detail');
  });
  t.after(() => s.collector.dispose());
  s.collector.start('thread-test');
  await s.collector.refresh();
  assert.equal(s.updates.at(-1)?.quota?.reason, 'read_failed');
  assert.equal(JSON.stringify(s.updates).includes('private upstream detail'), false);
  let release!: (value: unknown) => void;
  const pending = setup(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  pending.collector.start('thread-test');
  const running = pending.collector.refresh();
  pending.collector.dispose();
  const size = pending.updates.length;
  release({ account: { type: 'chatgpt' } });
  await running;
  assert.equal(pending.updates.length, size);
  const throwing = new CodexDashboardCollector({
    rpc: async () => ({}),
    emit: () => {
      throw new Error('broken UI');
    },
  });
  t.after(() => throwing.dispose());
  assert.doesNotThrow(() => throwing.start('thread-test'));
  await throwing.refresh();
});

test(
  'Codex runtime telemetry does not delay startup or prompts and cleans a pending quota RPC on close',
  { timeout: 10000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dashboard-codex-'));
    let runtime: Awaited<ReturnType<typeof createCodexRuntime>> | undefined;
    t.after(async () => {
      // Always release the fixture before deleting its working directory,
      // including when an assertion fails before the explicit close below.
      await runtime?.close();
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-dashboard-codex-'));
      await fs.rm(directory, { recursive: true });
    });
    const executable = path.join(directory, 'fixture.mjs');
    await fs.writeFile(
      executable,
      `
import {createInterface} from 'node:readline';
const send=value=>console.log(JSON.stringify(value));
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-test'},model:'fake-model'}});
 // Intentionally leave account/read pending. A dashboard must not block model execution.
 if(m.method==='turn/start'){
  send({id:m.id,result:{turn:{id:'turn-test'}}});
  send({method:'turn/started',params:{threadId:'thread-test',turn:{id:'turn-test'}}});
  send({method:'item/agentMessage/delta',params:{threadId:'thread-test',turnId:'turn-test',itemId:'answer',delta:'synthetic'}});
  send({method:'turn/completed',params:{threadId:'thread-test',turn:{id:'turn-test',status:'completed'}}});
  // Final usage is an independent side channel and may trail turn/completed.
  setTimeout(()=>send({method:'thread/tokenUsage/updated',params:{threadId:'thread-test',turnId:'turn-test',tokenUsage:{last:{totalTokens:42,outputTokens:2,reasoningOutputTokens:0},total:{totalTokens:1000},modelContextWindow:200}}}),50);
 }
});`,
    );
    const updates: DashboardUpdate[] = [];
    const telemetry = new EventEmitter();
    const finalUsage = once(telemetry, 'finalUsage', { signal: t.signal });
    // Register a rejection handler before a failed assertion can abort the test.
    void finalUsage.catch(() => {});
    const started = performance.now();
    runtime = await createCodexRuntime({
      executable: process.execPath,
      executableArgs: [executable],
      cwd: directory,
      dashboard: (update) => {
        updates.push(update);
        if (update.context?.used_tokens === 42) telemetry.emit('finalUsage');
      },
      signal: AbortSignal.timeout(8000),
    });
    assert.ok(performance.now() - started < 2500, 'account RPC blocked runtime startup');
    const result = await runtime.prompt({
      prompt: 'Synthetic fixture only',
      signal: AbortSignal.timeout(5000),
      emit: () => {},
    });
    assert.equal(result.status, 'completed');
    await finalUsage;
    assert.ok(updates.some((update) => update.context?.used_tokens === 42));
    const beforeClose = performance.now();
    await runtime.close();
    assert.ok(performance.now() - beforeClose < 1500, 'pending telemetry delayed close');
    assert.equal(runtime.alive, false);
  },
);
