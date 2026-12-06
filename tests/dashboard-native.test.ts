import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DashboardUpdate, DashboardQuota } from '../packages/contracts/src/dashboard.ts';
import { dashboardUpdateSchema } from '../packages/contracts/src/dashboard.ts';
import {
  DshDashboardCollector,
  DshBalanceReader,
  dshDashboardPluginSource,
  officialDeepSeekBalanceRoute,
} from '../packages/agent-host/src/dashboard-dsh.ts';
import {
  ClaudeDashboardCollector,
  claudeSupportsContextSummary,
} from '../packages/agent-host/src/dashboard-claude.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';

const dshEvent = (seq: number, type: string, data: unknown) => ({
  method: 'session.event',
  params: { sessionId: 'dsh-native', event: { seq, type, data: { turn: 0, ...(data as object) } } },
});
const usage = (output: number) => ({
  inputTokens: 100,
  cacheReadTokens: 30,
  cacheWriteTokens: 20,
  outputTokens: output,
});
const dshAttempt = (first: number, end: number, output: number) => ({
  usage: usage(output),
  stream: [
    { type: 'reasoning-chunks', time0: first, texts: ['private reasoning'], dt: [] },
    { type: 'text-chunks', time0: first + 100, texts: ['one very long chunk'], dt: [] },
    { type: 'chunk', time: end, chunk: { type: 'finish', reason: 'stop' } },
  ],
});

test('DSH uses native generation intervals and output tokens, excludes tool wait and duplicate events', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new DshDashboardCollector((u) => {
    dashboardUpdateSchema.parse(u);
    updates.push(u);
  }, 'model-a');
  collector.beginTurn('dsh-native');
  collector.observe(dshEvent(0, 'turn/start', {}));
  collector.observe(dshEvent(1, 'request/context', { model: 'model-a', contextWindow: 1000 }));
  collector.observe(dshEvent(2, 'assistant/message', dshAttempt(1000, 2000, 20)));
  collector.observe(dshEvent(2, 'assistant/message', dshAttempt(1000, 2000, 20)));
  collector.observe(dshEvent(3, 'tool/call', {}));
  assert.equal(updates.at(-1)?.speed?.phase, 'idle');
  collector.observe(dshEvent(4, 'step/start', {}));
  collector.observe(dshEvent(5, 'assistant/message', dshAttempt(10000, 12000, 40)));
  collector.observe(dshEvent(6, 'turn/end', {}));
  const speed = updates.at(-1)?.speed;
  assert.equal(speed?.tokens_per_second, 20);
  assert.equal(speed?.duration_ms, 3000);
  assert.equal(speed?.output_tokens, 60);
  assert.equal(speed?.quality, 'estimated');
  assert.equal(JSON.stringify(updates).includes('private reasoning'), false);
  assert.equal(JSON.stringify(updates).includes('one very long chunk'), false);
  collector.close();
});

test('DSH optional projection wins over the last request and clears on model or compaction changes', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new DshDashboardCollector(
    (u) => updates.push(dashboardUpdateSchema.parse(u)),
    'model-a',
  );
  collector.beginTurn('dsh-native');
  collector.observe(dshEvent(0, 'turn/start', {}));
  collector.observe({
    method: 'crossnode/dashboardContext',
    params: {
      sessionId: 'dsh-native',
      context: {
        used_tokens: 500,
        window_tokens: 2000,
        quality: 'estimated',
        prompt: 'never emit',
      },
    },
  });
  assert.equal(updates.at(-1)?.context?.used_percent, 25);
  collector.observe(dshEvent(1, 'assistant/message', dshAttempt(100, 200, 10)));
  collector.observe(dshEvent(2, 'turn/end', {}));
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.used_tokens, 500);
  collector.observe(dshEvent(3, 'request/context', { model: 'model-b', contextWindow: 1000 }));
  assert.equal(updates.at(-1)?.context?.reason, 'model_changed');
  collector.observe(dshEvent(4, 'compaction/start', {}));
  assert.equal(updates.at(-1)?.context?.used_tokens, null);
  assert.equal(updates.at(-1)?.context?.reason, 'compacting');
  assert.equal(JSON.stringify(updates).includes('never emit'), false);
  collector.close();
});

test('DSH partial or malformed usage cannot produce a fabricated generation speed', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new DshDashboardCollector((u) => updates.push(u));
  collector.beginTurn('dsh-native');
  collector.observe(dshEvent(0, 'turn/start', {}));
  collector.observe(dshEvent(1, 'assistant/message', dshAttempt(1000, 2000, 20)));
  collector.observe(dshEvent(2, 'assistant/attempt', { stream: [] }));
  collector.observe(dshEvent(3, 'turn/end', {}));
  assert.equal(updates.at(-1)?.speed?.tokens_per_second, null);
  collector.close();
});

test('DSH late preceding-turn settlements cannot fill or finish the next turn dashboard', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new DshDashboardCollector((u) => updates.push(u));
  collector.beginTurn('dsh-native');
  collector.observe(dshEvent(0, 'turn/start', { turn: 0 }));
  collector.observe(dshEvent(1, 'assistant/message', dshAttempt(100, 200, 10)));
  collector.observe(dshEvent(2, 'turn/end', { turn: 0 }));
  collector.beginTurn('dsh-native');
  const startedCount = updates.length;
  collector.observe(dshEvent(3, 'assistant/message', dshAttempt(300, 400, 10)));
  collector.observe(dshEvent(4, 'turn/end', { turn: 0 }));
  assert.equal(updates.length, startedCount);
  collector.observe(dshEvent(5, 'turn/start', { turn: 1 }));
  collector.observe(dshEvent(6, 'assistant/message', { ...dshAttempt(500, 1500, 10), turn: 1 }));
  collector.observe(dshEvent(7, 'turn/end', { turn: 1 }));
  assert.equal(updates.at(-1)?.speed?.tokens_per_second, 10);
  collector.close();
});

test('optional DSH meter load failure is isolated and its plugin emits numeric data only', async () => {
  const handlers = new Map<string, (...args: any[]) => void>();
  let imports = 0;
  const emitted: Record<string, any>[] = [];
  let meter: undefined | { measure(): { totalTokens: number } };
  const apply = new Function(
    'process',
    'setTimeout',
    'clearTimeout',
    dshDashboardPluginSource.replaceAll('export ', '') + '\nreturn apply;',
  )(
    { stdout: { write: (line: string) => emitted.push(JSON.parse(line)) } },
    setTimeout,
    clearTimeout,
  );
  apply({
    get: (name: string) =>
      name === 'loader'
        ? {
            import: () => {
              imports++;
              throw new Error('not installed');
            },
          }
        : name === 'tokenMeter'
          ? meter
          : {
              snapshot: () => ({
                values: { contextPressure: { projectedTokens: 400, pressureTokens: 350 } },
              }),
            },
    on: (name: string, handler: (...args: any[]) => void) => handlers.set(name, handler),
  });
  const session = { id: 'dsh-native', requestContext: () => ({ contextWindow: 2000 }) };
  assert.doesNotThrow(() =>
    handlers.get('session/event')!(session, { type: 'user/message', data: { private: 'secret' } }),
  );
  await delay(0);
  assert.equal(imports, 1);
  meter = { measure: () => ({ totalTokens: 450 }) };
  handlers.get('session/event')!(session, { type: 'assistant/message' });
  await delay(390);
  assert.equal(emitted.at(-1)?.params.context.used_tokens, 400);
  assert.equal(JSON.stringify(emitted).includes('secret'), false);
  handlers.get('dispose')!();
});

const claudeUsage = (output = 0) => ({
  input_tokens: 100,
  cache_read_input_tokens: 40,
  cache_creation_input_tokens: 10,
  output_tokens: output,
});
const claude = (type: string, value: Record<string, any> = {}) => ({
  type,
  session_id: 'claude-native',
  ...value,
});

test('Claude pairs final output with each model stream and excludes tool/subagent time and cumulative totals', () => {
  const updates: DashboardUpdate[] = [];
  let time = 0;
  const collector = new ClaudeDashboardCollector(
    (u) => updates.push(dashboardUpdateSchema.parse(u)),
    undefined,
    () => time,
  );
  collector.beginTurn('claude-native');
  collector.observe(
    claude('system', { subtype: 'init', model: 'sonnet', claude_code_version: '2.1.257' }),
  );
  const stream = (event: Record<string, any>) =>
    collector.observe(claude('stream_event', { event }));
  const attempt = (id: string, start: number, stop: number, tokens: number, reason: string) => {
    time = start - 100;
    stream({ type: 'message_start', message: { id, model: 'sonnet', usage: claudeUsage() } });
    time = start;
    stream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private' } });
    // An intermediate assistant block must not settle this request with a partial usage count.
    time = start + 200;
    collector.observe(
      claude('assistant', { message: { id, model: 'sonnet', usage: claudeUsage(2) } }),
    );
    time = stop;
    stream({
      type: 'message_delta',
      usage: { output_tokens: tokens },
      delta: { stop_reason: reason },
    });
    stream({ type: 'message_stop' });
    collector.observe(
      claude('assistant', {
        message: { id, model: 'sonnet', usage: claudeUsage(tokens), stop_reason: reason },
      }),
    );
  };
  attempt('m1', 1000, 2000, 20, 'tool_use');
  assert.equal(updates.at(-1)?.speed?.phase, 'idle');
  collector.observe(
    claude('assistant', {
      parent_tool_use_id: 'child',
      message: { id: 'child-msg', usage: claudeUsage(9999) },
    }),
  );
  attempt('m2', 10000, 12000, 40, 'end_turn');
  collector.observe(
    claude('result', {
      usage: claudeUsage(60),
      modelUsage: { sonnet: { outputTokens: 9999, contextWindow: 200000 } },
    }),
  );
  assert.equal(updates.at(-1)?.speed?.tokens_per_second, 20);
  assert.equal(updates.at(-1)?.speed?.output_tokens, 60);
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.used_tokens, 150);
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.window_tokens, 200000);
  assert.equal(JSON.stringify(updates).includes('private'), false);
  collector.close();
});

test('Claude accepts usage from CLIs that omit prompt-cache counters', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new ClaudeDashboardCollector((u) =>
    updates.push(dashboardUpdateSchema.parse(u)),
  );
  collector.beginTurn('claude-native');
  collector.observe(claude('system', { subtype: 'init', model: 'sonnet' }));
  collector.observe(
    claude('stream_event', {
      event: {
        type: 'message_start',
        message: { id: 'm-missing-cache', model: 'sonnet', usage: { input_tokens: 120 } },
      },
    }),
  );
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.used_tokens, 120);
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.quality, 'reported');
  collector.close();
});

test('Claude summary control is version-gated, passive to the model and disables itself after failure', () => {
  assert.equal(claudeSupportsContextSummary('2.1.256'), false);
  assert.equal(claudeSupportsContextSummary('2.1.257'), true);
  assert.equal(claudeSupportsContextSummary(undefined), false);
  const updates: DashboardUpdate[] = [],
    requests: Record<string, any>[] = [];
  const collector = new ClaudeDashboardCollector((u) => updates.push(u));
  collector.beginTurn('claude-native');
  collector.refreshContext((r) => requests.push(r));
  assert.equal(requests.length, 0);
  collector.observe(
    claude('system', { subtype: 'init', model: 'sonnet', claude_code_version: '2.1.257' }),
  );
  collector.refreshContext((r) => requests.push(r));
  assert.deepEqual(requests[0].request, { subtype: 'get_context_usage', detail: 'summary' });
  assert.equal(
    collector.receiveControl({
      type: 'control_response',
      response: {
        request_id: requests[0].request_id,
        subtype: 'success',
        response: { totalTokens: 1500, maxTokens: 20000, categories: [{ name: 'private memory' }] },
      },
    }),
    true,
  );
  assert.equal(updates.at(-1)?.context?.used_percent, 7.5);
  assert.equal(updates.at(-1)?.context?.quality, 'estimated');
  assert.equal(JSON.stringify(updates).includes('private memory'), false);
  collector.refreshContext((r) => requests.push(r));
  collector.receiveControl({
    type: 'control_response',
    response: { request_id: requests[1].request_id, subtype: 'error' },
  });
  collector.refreshContext((r) => requests.push(r));
  assert.equal(requests.length, 2);
  collector.close();
});

test('late Claude context replies cannot replace newer native usage or post-compaction state', () => {
  const updates: DashboardUpdate[] = [],
    requests: Record<string, any>[] = [];
  const collector = new ClaudeDashboardCollector((u) => updates.push(u));
  collector.beginTurn('claude-native');
  collector.observe(claude('system', { subtype: 'init', claude_code_version: '2.1.300' }));
  collector.refreshContext((r) => requests.push(r));
  collector.observe(claude('system', { subtype: 'compact_boundary' }));
  collector.receiveControl({
    type: 'control_response',
    response: {
      request_id: requests[0].request_id,
      subtype: 'success',
      response: { totalTokens: 199000, maxTokens: 200000 },
    },
  });
  assert.equal(updates.at(-1)?.context?.reason, 'compacting');
  collector.close();
});

test('Claude compact invalidates prior usage without a boundary and returns a shared passive summary', async () => {
  const updates: DashboardUpdate[] = [], requests: Record<string, any>[] = [];
  const collector = new ClaudeDashboardCollector(update => updates.push(update), 'opus');
  collector.beginTurn('claude-native');
  collector.observe(claude('system', { subtype: 'init', model: 'opus', claude_code_version: '2.1.312' }));
  collector.observe(claude('assistant', { message: { model: 'opus', usage: { input_tokens: 613900 } } }));
  collector.observe(claude('result', { subtype: 'success', modelUsage: { opus: { contextWindow: 1000000 } } }));
  collector.beginTurn('claude-native');
  collector.observe(claude('result', { subtype: 'success', local_command: 'compact', modelUsage: { opus: { contextWindow: 1000000 } } }));
  assert.equal(updates.filter(update => update.context).at(-1)?.context?.used_tokens, null);
  assert.equal(updates.filter(update => update.context).at(-1)?.context?.reason, 'compacted');
  const reading = collector.refreshContext(request => requests.push(request));
  const shared = collector.refreshContext(request => requests.push(request));
  assert.equal(requests.length, 1);
  collector.receiveControl({ type: 'control_response', response: { request_id: requests[0].request_id,
    subtype: 'success', response: { totalTokens: 12000, maxTokens: 1000000 } } });
  assert.equal((await reading)?.used_tokens, 12000);
  assert.deepEqual(await shared, await reading);
  collector.observe(claude('result', { subtype: 'success', modelUsage: { opus: { contextWindow: 1000000 } } }));
  assert.equal(updates.filter(update => update.context).at(-1)?.context?.used_tokens, 12000, 'later window metadata must not restore pre-compact input');
  assert.equal(updates.filter(update => update.context).at(-1)?.context?.quality, 'estimated');
  collector.close();
});

test('Claude compact post_tokens includes real zero while pre_tokens and child events never supply post usage', async () => {
  const updates: DashboardUpdate[] = [];
  const collector = new ClaudeDashboardCollector(update => updates.push(update), 'opus');
  collector.beginTurn('claude-native');
  collector.observe(claude('system', { subtype: 'compact_boundary', compact_metadata: { pre_tokens: 500000, post_tokens: 0 } }));
  assert.equal((await collector.refreshContext(() => assert.fail('unsupported CLI must not receive summary requests')))?.used_tokens, 0);
  collector.beginTurn('claude-native');
  collector.observe(claude('system', { subtype: 'compact_boundary', compact_metadata: { pre_tokens: 500000 } }));
  collector.observe({ ...claude('system', { subtype: 'compact_boundary', compact_metadata: { pre_tokens: 100, post_tokens: 50 } }), agent_id: 'child' });
  assert.equal(await collector.refreshContext(() => assert.fail('unsupported CLI')), undefined);
  assert.equal(updates.filter(update => update.context).at(-1)?.context?.used_tokens, null);
  collector.close();
});

test('Claude quota keeps different native windows and never derives remaining allowance from tokens', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new ClaudeDashboardCollector((u) =>
    updates.push(dashboardUpdateSchema.parse(u)),
  );
  collector.beginTurn('claude-native');
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  collector.observe(
    claude('rate_limit_event', {
      rate_limit_info: {
        status: 'allowed',
        rateLimitType: 'five_hour',
        utilization: 0.3,
        resetsAt,
      },
    }),
  );
  collector.observe(
    claude('rate_limit_event', {
      rate_limit_info: {
        status: 'allowed_warning',
        rateLimitType: 'seven_day',
        utilization: 0.8,
        resetsAt,
      },
    }),
  );
  assert.deepEqual(
    updates.at(-1)?.quota?.windows.map((w) => w.used_percent),
    [30, 80],
  );
  assert.deepEqual(
    updates.at(-1)?.quota?.windows.map((window) => window.label),
    ['5小时额度', '每周额度'],
  );
  collector.observe(
    claude('rate_limit_event', {
      rate_limit_info: { rateLimitType: 'seven_day_sonnet', utilization: 0.4, resetsAt },
    }),
  );
  assert.equal(updates.at(-1)?.quota?.windows[2].label, 'Sonnet 每周额度');
  assert.equal(updates.at(-1)?.quota?.windows[2].scope, 'Sonnet');
  assert.equal(updates.at(-1)?.quota?.provider_label, 'Claude');
  collector.observe(
    claude('rate_limit_event', {
      rate_limit_info: { rateLimitType: 'seven_day_oauth_apps', utilization: 0.1, resetsAt },
    }),
  );
  assert.equal(updates.at(-1)?.quota?.windows[3].label, 'OAuth 应用每周额度');
  assert.equal(updates.at(-1)?.quota?.windows[3].scope, 'OAuth');
  collector.observe(
    claude('rate_limit_event', {
      rate_limit_info: { rateLimitType: 'new_bucket_a', utilization: 0.11, resetsAt },
    }),
  );
  collector.observe(
    claude('rate_limit_event', {
      rate_limit_info: { rateLimitType: 'new_bucket_b', utilization: 0.22, resetsAt },
    }),
  );
  assert.deepEqual(
    updates
      .at(-1)
      ?.quota?.windows.slice(-2)
      .map((window) => window.used_percent),
    [11, 22],
  );
  assert.notEqual(
    updates.at(-1)?.quota?.windows.at(-1)?.id,
    updates.at(-1)?.quota?.windows.at(-2)?.id,
  );
  collector.observe(claude('result', { modelUsage: { sonnet: { outputTokens: 1000000 } } }));
  assert.equal(updates.filter((u) => u.quota).at(-1)?.quota?.windows[0].used_percent, 30);
  collector.close();
});

test('official DeepSeek balance is bounded, stays node-local and refuses third-party routes', async () => {
  assert.equal(officialDeepSeekBalanceRoute('https://api.deepseek.com/v1'), true);
  for (const url of [
    'http://api.deepseek.com',
    'https://api.deepseek.com.evil.test',
    'https://evil.test',
    'https://api.deepseek.com/v1?key=x',
    'https://user@api.deepseek.com',
  ])
    assert.equal(officialDeepSeekBalanceRoute(url), false);
  const quotas: DashboardQuota[] = [];
  let calls = 0;
  const fetcher: typeof fetch = async (_url, init) => {
    calls++;
    assert.equal(init?.redirect, 'error');
    assert.equal(
      (init?.headers as Record<string, string>).Authorization,
      'Bearer fixture-unique-private-key',
    );
    return new Response(
      JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: '19.75' }] }),
    );
  };
  const refused = new DshBalanceReader({
    baseURL: 'https://proxy.example',
    apiKey: 'fixture-unique-private-key',
    emit: (q) => quotas.push(q),
    fetcher,
  });
  refused.refresh();
  assert.equal(calls, 0);
  assert.equal(quotas.at(-1)?.reason, 'unsupported_provider');
  const reader = new DshBalanceReader({
    baseURL: 'https://api.deepseek.com',
    apiKey: 'fixture-unique-private-key',
    emit: (q) => quotas.push(q),
    fetcher,
  });
  reader.refresh();
  reader.refresh();
  await delay(10);
  assert.equal(calls, 1);
  assert.equal(quotas.at(-1)?.windows[0].remaining, 19.75);
  reader.refresh();
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(quotas).includes('private-key'), false);
  reader.close();
  refused.close();
});

test('closing the quota reader aborts its request and emits no late error', async () => {
  const quotas: DashboardQuota[] = [];
  let aborted = false;
  const fetcher: typeof fetch = async (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => {
          aborted = true;
          reject(new Error('cancelled'));
        },
        { once: true },
      );
    });
  const reader = new DshBalanceReader({
    baseURL: 'https://api.deepseek.com',
    apiKey: 'another-fixture-key',
    emit: (q) => quotas.push(q),
    fetcher,
  });
  reader.refresh();
  reader.close();
  await delay(0);
  assert.equal(aborted, true);
  assert.equal(quotas.length, 0);
});

test(
  'persistent Claude receives summary replies after result without exposing control packets as dialogue',
  { timeout: 8000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dashboard-native-'));
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(dir)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(dir).startsWith('crossnode-dashboard-native-'));
      await fs.rm(dir, { recursive: true });
    });
    const file = path.join(dir, 'native.mjs');
    await fs.writeFile(
      file,
      String.raw`
import {createInterface} from 'node:readline';
const send = x => process.stdout.write(JSON.stringify(x)+'\n');
createInterface({input:process.stdin}).on('line', line => {
 const m=JSON.parse(line);
 if(m.type==='control_request') {
  if(m.request.subtype==='initialize')send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{}}});
  else if(m.request.subtype==='get_context_usage' && m.request.detail==='summary')setTimeout(()=>send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{totalTokens:1234,maxTokens:20000}}}),20);
  else process.exit(11);
 }
 if(m.type==='user') {
  send({type:'system',subtype:'init',session_id:'fixture',model:'sonnet',claude_code_version:'2.1.257'});
  send({...m,session_id:'fixture'});
  send({type:'assistant',session_id:'fixture',message:{id:'m1',model:'sonnet',usage:{input_tokens:100,output_tokens:1,cache_read_input_tokens:0,cache_creation_input_tokens:0}}});
  send({type:'result',subtype:'success',is_error:false,session_id:'fixture',uuid:'result-1',modelUsage:{sonnet:{contextWindow:20000}}});
 }
});
`,
    );
    const mcp = path.join(dir, 'mcp.json');
    await fs.writeFile(mcp, '{"mcpServers":{}}');
    const updates: DashboardUpdate[] = [],
      raw: Record<string, any>[] = [];
    const runtime = await createClaudeRuntime({
      executable: process.execPath,
      executableArgs: [file],
      cwd: dir,
      mcpConfig: mcp,
      dashboard: (u) => updates.push(dashboardUpdateSchema.parse(u)),
    });
    try {
      const result = await runtime.prompt({
        prompt: 'fixture only',
        emit: (m) => raw.push(m),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(result.status, 'completed');
      await delay(70);
      assert.equal(updates.at(-1)?.context?.used_tokens, 1234);
      assert.equal(
        raw.some((m) => m.type === 'control_response'),
        false,
      );
      assert.equal(
        raw.some((m) => m.method?.includes('dashboard')),
        false,
      );
    } finally {
      await runtime.close();
    }
  },
);

test('Claude first-turn window probe survives racing usage and preserves reported tokens without alias/suffix resets', () => {
  const updates: DashboardUpdate[] = [];
  const requests: Record<string, any>[] = [];
  const collector = new ClaudeDashboardCollector(
    (u) => updates.push(dashboardUpdateSchema.parse(u)),
    'claude-opus-5-5[1m]',
  );
  collector.beginTurn('claude-native');
  collector.observe(
    claude('system', {
      subtype: 'init',
      model: 'claude-opus-5-5[1m]',
      claude_code_version: '2.1.312',
    }),
  );
  collector.refreshContextWindow((r) => requests.push(r));
  assert.equal(requests.length, 1);

  // Wire message_start omits [1m] and reports real input tokens before the window probe replies.
  collector.observe(
    claude('stream_event', {
      event: {
        type: 'message_start',
        message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 33500 } },
      },
    }),
  );
  assert.ok(!updates.some((u) => u.context?.reason === 'model_changed'));
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.used_tokens, 33500);
  assert.equal(updates.filter((u) => u.context).at(-1)?.context?.window_tokens, null);

  // Window probe completes: fills window_tokens & used_percent while preserving reported used_tokens.
  assert.equal(
    collector.receiveControl({
      type: 'control_response',
      response: {
        request_id: requests[0].request_id,
        subtype: 'success',
        response: { totalTokens: 12000, maxTokens: 1_000_000 },
      },
    }),
    true,
  );
  const ctx = updates.filter((u) => u.context).at(-1)?.context;
  assert.equal(ctx?.used_tokens, 33500);
  assert.equal(ctx?.window_tokens, 1_000_000);
  assert.equal(ctx?.used_percent, 3.35);
  assert.equal(ctx?.quality, 'reported');
  assert.equal(updates.at(-1)?.model, 'claude-opus-5-5[1m]');

  // Multi-model result with [1m] mismatch and alias resolution also matches capacity cleanly.
  const aliasUpdates: DashboardUpdate[] = [];
  const aliasCollector = new ClaudeDashboardCollector(
    (u) => aliasUpdates.push(dashboardUpdateSchema.parse(u)),
    'opus',
  );
  aliasCollector.beginTurn('claude-native');
  aliasCollector.seedContextWindow(1_000_000, 'claude-opus-5-5');
  aliasCollector.observe(claude('system', { subtype: 'init', model: 'claude-opus-5-5' }));
  aliasCollector.observe(
    claude('assistant', { message: { id: 'a1', model: 'claude-opus-5-5', usage: { input_tokens: 50000 } } }),
  );
  assert.ok(!aliasUpdates.some((u) => u.context?.reason === 'model_changed'));
  assert.equal(aliasUpdates.filter((u) => u.context).at(-1)?.context?.window_tokens, 1_000_000);
  assert.equal(aliasUpdates.filter((u) => u.context).at(-1)?.context?.used_percent, 5);

  const suffixUpdates: DashboardUpdate[] = [];
  const suffixCollector = new ClaudeDashboardCollector(
    (u) => suffixUpdates.push(dashboardUpdateSchema.parse(u)),
    'claude-opus-5-5',
  );
  suffixCollector.beginTurn('claude-native');
  suffixCollector.observe(
    claude('assistant', { message: { id: 's1', model: 'claude-opus-5-5', usage: { input_tokens: 20000 } } }),
  );
  suffixCollector.observe(
    claude('result', {
      subtype: 'success',
      modelUsage: {
        'claude-opus-5-5[1m]': { contextWindow: 1_000_000 },
        'claude-haiku-4-5': { contextWindow: 200_000 },
      },
    }),
  );
  assert.equal(suffixUpdates.filter((u) => u.context).at(-1)?.context?.window_tokens, 1_000_000);
  assert.equal(suffixUpdates.filter((u) => u.context).at(-1)?.context?.used_percent, 2);

  collector.close();
  aliasCollector.close();
  suffixCollector.close();
});

test(
  'real DSH loader lazily mounts the dashboard token meter without a prompt, credentials or compaction',
  {
    skip: !process.env.CROSSNODE_DSH_SOURCE_ROOT,
    timeout: 12000,
  },
  async (t) => {
    const sourceRoot = path.resolve(process.env.CROSSNODE_DSH_SOURCE_ROOT!);
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dashboard-keyless-'));
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('crossnode-dashboard-keyless-'));
      await fs.rm(directory, { recursive: true });
    });
    const plugin = path.join(directory, 'dashboard.mjs');
    await fs.writeFile(plugin, dshDashboardPluginSource);
    const script = path.join(directory, 'smoke.mjs');
    await fs.writeFile(
      script,
      String.raw`
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {syncBuiltinESMExports} from 'node:module';
const forbidden = () => { throw new Error('Networking is forbidden in this keyless smoke'); };
globalThis.fetch = forbidden;
http.request = http.get = https.request = https.get = net.connect = net.createConnection = forbidden;
net.Socket.prototype.connect = forbidden;
syncBuiltinESMExports();
for (const key of Object.keys(process.env)) assert.ok(!/(API_KEY|TOKEN|PASSWORD|SECRET|AUTH)/i.test(key), key);
const root=process.argv[2], pluginPath=process.argv[3];
const load = relative => import(pathToFileURL(path.join(root, relative)).href);
const {Context} = await load('vendor/cordis/lib/index.js');
const {default: Loader} = await load('vendor/loader/lib/index.js');
const {default: SessionStore} = await load('packages/core/session/lib/index.js');
const {default: SessionProjectionRegistry} = await load('packages/session/session-projection/lib/index.js');
const {createUserMessage, createAssistantMessage, AssistantStreamAccumulator} = await load('packages/llm/llm/lib/index.js');
const ctx = new Context();
ctx.baseUrl = pathToFileURL(path.join(root,'apps/cli/package.json')).href;
await ctx.plugin(Loader);
await ctx.plugin(SessionStore);
await ctx.plugin(SessionProjectionRegistry);
assert.equal(ctx.get('tokenMeter'), undefined);
const loaded = await ctx.get('loader').import(pathToFileURL(pluginPath).href);
const dashboardFiber = await ctx.plugin(ctx.get('loader').unwrapExports(loaded));
const session = ctx.get('sessions').create('crossnode-dashboard-keyless', {meta:{cwd:process.cwd()}});
session.append('turn/start',{turn:1});
session.append('step/start',{turn:1,step:1});
session.append('request/context',{provider:'fixture-only',model:'fixture-model',contextWindow:4096});
session.append('request/header',{header:{config:{provider:'fixture-only',model:'fixture-model'}},reason:'initial'});
session.append('user/message',createUserMessage({content:[{type:'text',text:'synthetic local fixture'}],source:{kind:'user'}}),{surfaceOp:'append'});
const deadline=Date.now()+2500;
while(!ctx.get('tokenMeter') && Date.now()<deadline) await delay(20);
assert.equal(typeof ctx.get('tokenMeter')?.measure, 'function', 'optional meter must load through the real Loader');
const usage={inputTokens:1000,outputTokens:50,cacheReadTokens:40,cacheWriteTokens:10};
const stream=new AssistantStreamAccumulator();
stream.push({time:1000,chunk:{type:'block-start',index:0,blockType:'text'}});
stream.push({time:1100,chunk:{type:'text-delta',index:0,text:'fixture reply'}});
stream.push({time:2000,chunk:{type:'block-end',index:0,block:{type:'text',text:'fixture reply'}}});
stream.push({time:2001,chunk:{type:'usage',usage}});
stream.push({time:2002,chunk:{type:'finish',reason:{kind:'stop'}}});
session.append('assistant/message',{turn:1,step:1,usage,stream:[...stream.snapshot()],message:createAssistantMessage({content:[{type:'text',text:'fixture reply'}],source:{provider:'fixture-only',model:'fixture-model'}})},{surfaceOp:'append'});
session.append('step/end',{turn:1,step:1});
session.append('turn/end',{turn:1,reason:{kind:'completed'}});
await delay(400);
const projection=ctx.get('sessionProjections').snapshot(session,['contextPressure']).values.contextPressure;
assert.equal(projection.contextWindow,4096);
assert.equal(projection.pressureTokens,1050);
assert.ok(projection.projectedTokens>=1050);
assert.equal(ctx.get('llm'),undefined,'no LLM/provider was installed');
assert.equal(ctx.get('compaction'),undefined,'no compaction was installed');
const meter=ctx.get('tokenMeter');
assert.equal(typeof meter.measure(session).totalTokens,'number');
await dashboardFiber.dispose();
assert.equal(ctx.get('tokenMeter'),undefined,'the optional meter must be owned by the dashboard fiber');
await ctx.fiber.dispose();
console.log(JSON.stringify({type:'keyless.smoke.result',context:projection,loader:Loader.name,projectionRegistry:SessionProjectionRegistry.name,meter:meter.constructor.name,network:false,prompt:false,disposed:true}));
`,
    );
    const childEnvironment: NodeJS.ProcessEnv = {
      DSH_HOME: path.join(directory, 'home'),
      USERPROFILE: directory,
    };
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
      if (process.env[key]) childEnvironment[key] = process.env[key];
    const result = await promisify(execFile)(process.execPath, [script, sourceRoot, plugin], {
      cwd: directory,
      env: childEnvironment,
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 65536,
    });
    const frames = result.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    const proof = frames.find((frame) => frame.type === 'keyless.smoke.result');
    assert.ok(proof);
    const contexts = frames.filter((frame) => frame.method === 'crossnode/dashboardContext');
    assert.ok(
      contexts.length > 0,
      'the actual generated plugin must publish a context notification',
    );
    assert.equal(contexts.at(-1).params.context.window_tokens, 4096);
    assert.equal(contexts.at(-1).params.context.used_tokens, proof.context.projectedTokens);
    assert.equal(JSON.stringify(contexts).includes('synthetic local fixture'), false);
    t.diagnostic(JSON.stringify({ notifications: contexts.length, ...proof }));
  },
);
