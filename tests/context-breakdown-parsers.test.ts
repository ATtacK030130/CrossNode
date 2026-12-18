import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  dashboardContextBreakdownSchema,
  dashboardUpdateSchema,
  type DashboardContextBreakdown,
  type DashboardUpdate,
} from '../packages/contracts/src/dashboard.ts';
import {
  buildCrossnodeCoreToolItems,
  computeContextBreakdown,
  reconcileContextBreakdown,
} from '../packages/coordinator/src/context-breakdown.ts';
import { Dashboard } from '../packages/coordinator/src/dashboard.ts';
import { buildContextBreakdownModel } from '../packages/workbench/src/lib-dashboard-reading.ts';
import {
  AntigravityTranscriptBreakdownTracker,
  CodexRolloutBreakdownTracker,
  MinimaxSessionBreakdownTracker,
  PiSessionBreakdownTracker,
  TurnMessageAccumulator,
  ZcodeRolloutBreakdownTracker,
  fitBreakdownToFrameBudget,
  fitDashboardUpdateToFrameBudget,
} from '../packages/agent-host/src/context-breakdown-parsers.ts';
import { DshDashboardCollector } from '../packages/agent-host/src/dashboard-dsh.ts';
import { GrokDashboardCollector } from '../packages/agent-host/src/dashboard-grok.ts';
import { AntigravityDashboardCollector } from '../packages/agent-host/src/dashboard-antigravity.ts';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ctx-breakdown-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function makeDashboardDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      node_id TEXT,
      provider TEXT,
      status TEXT,
      native_session_id TEXT,
      agent_profile_json TEXT,
      request_json TEXT
    );
    CREATE TABLE team_jobs (team_id TEXT, member_id TEXT, session_id TEXT, status TEXT, created_at TEXT);
    CREATE TABLE conversation_branch_heads (conversation_id TEXT, branch_id TEXT);
    CREATE TABLE conversation_branches (id TEXT, conversation_id TEXT, path_json TEXT);
    CREATE TABLE conversation_turns (
      id TEXT,
      conversation_id TEXT,
      sequence INTEGER,
      parent_session_id TEXT,
      context_reset INTEGER,
      context_json TEXT,
      kind TEXT
    );
  `);
  db.prepare(
    `INSERT INTO agent_sessions VALUES ('sess-1', 'proj-1', 'local', 'antigravity', 'running', 'agy-1', NULL, NULL)`,
  ).run();
  db.prepare(
    `INSERT INTO conversation_turns VALUES ('sess-1', 'conv-1', 1, NULL, 0, NULL, 'turn')`,
  ).run();
  return db;
}

test('partial parsed breakdown merges with Crossnode hints, surfaces honest other, and drops stale breakdown on used_tokens change', () => {
  const db = makeDashboardDb();
  const dashboard = new Dashboard(db, {
    project: (id) => ({ id }),
    conversation: (id) =>
      ({
        id,
        project_id: 'proj-1',
        agent_profile_id: 'prof-agy',
        agent_profile: {
          id: 'prof-agy',
          provider: 'antigravity',
          model: 'gemini-4-neon',
          node_id: 'local',
        },
        runtime_options: { model: 'gemini-4-neon' },
        active_session_id: 'sess-1',
        last_session_id: 'sess-1',
      }) as any,
    teamConversation: () => {
      throw new Error('not found');
    },
    profile: () =>
      ({
        id: 'prof-agy',
        name: 'Agy',
        provider: 'antigravity',
        node_id: 'local',
        executable: process.execPath,
        executable_args: [],
        environment_keys: [],
        model: 'gemini-4-neon',
        revision: 1,
        created_at: '2026-12-14T00:00:00Z',
        updated_at: '2026-12-14T00:00:00Z',
        archived_at: null,
      }) as any,
    contextBreakdownHints: () => ({
      mcp_tools: [{ server: 'crossnode', name: 'files_read', tokens: 1200 }],
      memory_files: [{ path: 'Crossnode Memory', tokens: 600 }],
      skills: { total: 2, included: 2, tokens: 200 },
    }),
  });

  // 1) Partial breakdown with only messages at 24K used / 100K window
  const partial: DashboardContextBreakdown = {
    basis: 'parsed',
    categories: [{ id: 'messages', tokens: 10_000, kind: 'used', quality: 'estimated' }],
    details: {
      message_breakdown: {
        user_tokens: 2000,
        assistant_tokens: 3000,
        tool_call_tokens: 1500,
        tool_result_tokens: 3500,
        attachment_tokens: 0,
      },
    },
  };
  dashboard.observe(
    'sess-1',
    {
      version: 1,
      provider: 'antigravity',
      observed_at: '2026-12-14T00:01:00Z',
      native_session_id: 'agy-1',
      model: 'gemini-4-neon',
      context: {
        used_tokens: 24_000,
        window_tokens: 100_000,
        used_percent: 24,
        quality: 'reported',
        breakdown: partial,
      },
    },
    '2026-12-14T00:01:00Z',
  );

  const snap1 = dashboard.get({ project_id: 'proj-1', conversation_id: 'conv-1' });
  const b1 = snap1.context.breakdown!;
  dashboardContextBreakdownSchema.parse(b1);
  assert.equal(b1.basis, 'parsed');
  const byId1 = new Map(b1.categories.map((c) => [c.id, c.tokens]));
  assert.equal(byId1.get('messages'), 10_000);
  assert.equal(byId1.get('system_prompt'), 4200);
  assert.equal(byId1.get('mcp_tools'), 1200);
  assert.equal(byId1.get('memory'), 600);
  assert.equal(byId1.get('skills'), 200);
  // Honest unattributed remainder: 24000 - (10000 + 4200 + 1200 + 600 + 200) = 7800
  assert.equal(byId1.get('other'), 7800);
  assert.equal(byId1.get('free'), 76_000);
  assert.equal(b1.details?.message_breakdown?.tool_result_tokens, 3500);

  // 2) Subsequent usage update (24K -> 31K) WITHOUT a new breakdown must NOT inherit stale 24K parsed message_breakdown
  dashboard.observe(
    'sess-1',
    {
      version: 1,
      provider: 'antigravity',
      observed_at: '2026-12-14T00:02:00Z',
      native_session_id: 'agy-1',
      model: 'gemini-4-neon',
      context: {
        used_tokens: 31_000,
        window_tokens: 100_000,
        used_percent: 31,
        quality: 'reported',
      },
    },
    '2026-12-14T00:02:00Z',
  );
  const snap2 = dashboard.get({ project_id: 'proj-1', conversation_id: 'conv-1' });
  const b2 = snap2.context.breakdown!;
  assert.equal(b2.basis, 'estimated');
  assert.equal(b2.details?.message_breakdown, undefined);
  const usedSum2 = b2.categories.filter((c) => c.kind === 'used').reduce((s, c) => s + c.tokens, 0);
  assert.equal(usedSum2, 31_000);
  assert.equal(b2.categories.find((c) => c.id === 'free')?.tokens, 69_000);
});

test('buildContextBreakdownModel never reports bogus 100% when window_tokens is unknown', () => {
  const breakdown = computeContextBreakdown({
    provider: 'grok',
    used_tokens: 24_000,
    window_tokens: null,
  });
  const model = buildContextBreakdownModel({
    breakdown,
    usedTokens: 24_000,
    windowTokens: null,
  });
  assert.equal(model.denominator, null);
  assert.equal(model.percent, null);
  assert.ok(model.segments.length > 0);
  const totalWidth = model.segments.reduce((sum, seg) => sum + seg.width, 0);
  assert.ok(Math.abs(totalWidth - 100) < 0.5);
});

test('fitDashboardUpdateToFrameBudget keeps 128 long-named MCP tools strictly under 32 KiB wire cap', () => {
  const longTools = Array.from({ length: 128 }, (_, i) => ({
    server: `mcp_server_${'x'.repeat(100)}_${i}`.slice(0, 120),
    name: `very_long_tool_name_${'y'.repeat(130)}_${i}`.slice(0, 160),
    tokens: 500 + i * 10,
  }));
  const rawUpdate: DashboardUpdate = {
    version: 1,
    provider: 'codex',
    observed_at: '2026-12-14T00:00:00Z',
    native_session_id: 'thread-1',
    model: 'gpt-6',
    context: {
      used_tokens: 150_000,
      window_tokens: 800_000,
      used_percent: 18.75,
      quality: 'reported',
      breakdown: {
        basis: 'parsed',
        categories: [
          { id: 'mcp_tools', tokens: 80_000, kind: 'used', quality: 'estimated' },
          { id: 'messages', tokens: 70_000, kind: 'used', quality: 'estimated' },
        ],
        details: {
          mcp_tools: longTools,
          message_breakdown: {
            user_tokens: 10_000,
            assistant_tokens: 20_000,
            tool_call_tokens: 15_000,
            tool_result_tokens: 25_000,
            attachment_tokens: 0,
          },
        },
      },
    },
  };
  const rawBytes = Buffer.byteLength(JSON.stringify(rawUpdate), 'utf8');
  assert.ok(rawBytes > 32_768, `expected synthetic frame > 32KiB, got ${rawBytes}`);

  const fitted = fitDashboardUpdateToFrameBudget(rawUpdate, 30_000);
  dashboardUpdateSchema.parse(fitted);
  const fittedFrameBytes = Buffer.byteLength(
    JSON.stringify({ type: 'crossnode.runtime.dashboard', id: 'sess-1', update: fitted }),
    'utf8',
  );
  assert.ok(fittedFrameBytes <= 32_768, `fitted frame ${fittedFrameBytes} must be <= 32768`);
  // Category totals and message_breakdown are preserved intact, and highest-token tools stay first.
  assert.equal(fitted.context?.breakdown?.categories.find((c) => c.id === 'mcp_tools')?.tokens, 80_000);
  assert.equal(fitted.context?.breakdown?.details?.message_breakdown?.tool_result_tokens, 25_000);
  const kept = fitted.context?.breakdown?.details?.mcp_tools ?? [];
  assert.ok(kept.length > 0 && kept.length < 128);
  assert.equal(kept[0].tokens, 500 + 127 * 10);

  // Direct breakdown budget check
  const tiny = fitBreakdownToFrameBudget(rawUpdate.context!.breakdown!, 4000);
  assert.ok(Buffer.byteLength(JSON.stringify(tiny), 'utf8') <= 4000);
});

test('buildCrossnodeCoreToolItems computes real serialized Crossnode built-in tool schemas', () => {
  const codexTools = buildCrossnodeCoreToolItems('codex');
  assert.ok(codexTools.length >= 20, `expected real built-in tool count, got ${codexTools.length}`);
  const totalTokens = codexTools.reduce((sum, t) => sum + t.tokens, 0);
  assert.ok(totalTokens > 5000, `expected real serialized tool tokens > 5000, got ${totalTokens}`);
  assert.ok(codexTools[0].tokens >= codexTools[codexTools.length - 1].tokens);
});

test('CodexRolloutBreakdownTracker parses base_instructions, dynamic_tools, additional_tools, history_base, and compacted resets', async () => {
  await withTempDir(async (dir) => {
    const dayDir = path.join(dir, 'sessions', '2026', '12', '14');
    await fs.mkdir(dayDir, { recursive: true });
    const parentFile = path.join(dayDir, 'rollout-2026-12-14T10-00-00-parent-thread.jsonl');
    const childFile = path.join(dayDir, 'rollout-2026-12-14T11-00-00-child-thread.jsonl');

    await fs.writeFile(
      parentFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: {
            base_instructions: { text: 'You are Codex. '.repeat(100) },
            dynamic_tools: [
              { name: 'crossnode_files_read', description: 'Read workspace files', inputSchema: { type: 'object' } },
              { name: 'shell_exec', description: 'Built-in shell', inputSchema: { type: 'object' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Parent user question '.repeat(40) }] },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    await fs.writeFile(
      childFile,
      [
        JSON.stringify({
          type: 'session_meta',
          payload: {
            history_base: { session_id: 'parent-thread' },
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'additional_tools',
            tools: [
              {
                type: 'namespace',
                name: 'functions',
                tools: [
                  { name: 'exec', description: 'Run JS orchestrator '.repeat(30) },
                  { name: 'mcp__github__search', description: 'Search GitHub issues '.repeat(20) },
                ],
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'function_call', name: 'crossnode_files_read', arguments: '{"paths":["a.ts"]}' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'function_call_output', output: 'File contents '.repeat(80) },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const tracker = new CodexRolloutBreakdownTracker();
    const b1 = await tracker.refresh(dir, 'child-thread');
    assert.ok(b1);
    dashboardContextBreakdownSchema.parse(b1);
    assert.equal(b1.basis, 'parsed');
    assert.ok(b1.categories.find((c) => c.id === 'system_prompt')!.tokens > 100);
    assert.ok(b1.categories.find((c) => c.id === 'system_tools')!.tokens > 50);
    assert.ok(b1.categories.find((c) => c.id === 'mcp_tools')!.tokens > 20);
    assert.ok((b1.details?.message_breakdown?.user_tokens ?? 0) > 100, 'should inherit parent history_base user message');
    assert.ok((b1.details?.message_breakdown?.tool_call_tokens ?? 0) > 0);
    assert.ok((b1.details?.message_breakdown?.tool_result_tokens ?? 0) > 100);
    assert.ok(b1.details?.mcp_tools?.some((t) => t.server === 'crossnode' && t.name === 'files_read'));
    assert.ok(b1.details?.mcp_tools?.some((t) => t.server === 'github' && t.name === 'search'));

    // Append compaction event + new short user prompt -> old messages must be reset
    await fs.appendFile(
      childFile,
      [
        JSON.stringify({ type: 'compacted', payload: { message: 'Short summary' } }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Next step?' }] },
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const b2 = await tracker.refresh(dir, 'child-thread');
    assert.ok(b2);
    assert.equal(b2.details?.message_breakdown?.tool_result_tokens, 0);
    assert.ok((b2.details?.message_breakdown?.user_tokens ?? 0) < 20);
  });
});

test('ZcodeRolloutBreakdownTracker tail-parses latest request.body system, tools, and messages', async () => {
  await withTempDir(async (dir) => {
    const rolloutDir = path.join(dir, '.zcode', 'cli', 'rollout');
    await fs.mkdir(rolloutDir, { recursive: true });
    const file = path.join(rolloutDir, 'model-io-sess_abc-123.jsonl');
    await fs.writeFile(
      file,
      [
        JSON.stringify({
          request: {
            body: {
              system: [{ type: 'text', text: 'Old system' }],
              messages: [{ role: 'user', content: 'old' }],
            },
          },
        }),
        JSON.stringify({
          request: {
            body: {
              system: [{ type: 'text', text: 'You are ZCode agent. '.repeat(80) }],
              tools: [
                { name: 'bash', description: 'Run command' },
                { name: 'mcp__crossnode__files_read', description: 'Read files '.repeat(30) },
              ],
              messages: [
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: '<system-reminder>Injected</system-reminder>' },
                    { type: 'text', text: 'Please inspect main.ts' },
                    { type: 'image', source: { type: 'base64', data: 'AAAA' } },
                  ],
                },
                {
                  role: 'assistant',
                  content: [
                    { type: 'text', text: 'Reading now.' },
                    { type: 'tool_use', name: 'mcp__crossnode__files_read', input: { path: 'main.ts' } },
                  ],
                },
                {
                  role: 'user',
                  content: [{ type: 'tool_result', content: 'export const ok = true;\n'.repeat(50) }],
                },
              ],
            },
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const tracker = new ZcodeRolloutBreakdownTracker();
    const b = await tracker.refresh(dir, 'abc-123');
    assert.ok(b);
    dashboardContextBreakdownSchema.parse(b);
    assert.equal(b.basis, 'parsed');
    assert.ok(b.categories.find((c) => c.id === 'system_prompt')!.tokens > 100);
    assert.ok(b.categories.find((c) => c.id === 'system_tools')!.tokens > 0);
    assert.ok(b.categories.find((c) => c.id === 'mcp_tools')!.tokens > 0);
    assert.equal(b.details?.message_breakdown?.attachment_tokens, 1000);
    assert.ok((b.details?.message_breakdown?.tool_call_tokens ?? 0) > 0);
    assert.ok((b.details?.message_breakdown?.tool_result_tokens ?? 0) > 100);
  });
});

test('MinimaxSessionBreakdownTracker parses llm-call.json and incremental messages.jsonl', async () => {
  await withTempDir(async (dir) => {
    const sessDir = path.join(dir, 'v2', 'sessions', '2026', '12', '14', '10-00-00-session_mm-42');
    await fs.mkdir(sessDir, { recursive: true });
    await fs.writeFile(
      path.join(sessDir, 'llm-call.json'),
      JSON.stringify({
        systemPrompt: 'You are MiniMax Code. '.repeat(120),
        tools: [{ name: 'mcp__crossnode__files_list', description: 'List files' }],
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(sessDir, 'messages.jsonl'),
      [
        JSON.stringify({
          message: {
            role: 'user',
            content: [
              { type: 'text', text: '<system-reminder>harness reminder</system-reminder>' },
              { type: 'text', text: 'Explain architecture in Chinese' },
            ],
          },
        }),
        JSON.stringify({
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: '这是架构说明。'.repeat(60) }],
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const tracker = new MinimaxSessionBreakdownTracker();
    const b = await tracker.refresh(dir, 'mm-42');
    assert.ok(b);
    dashboardContextBreakdownSchema.parse(b);
    assert.equal(b.basis, 'parsed');
    assert.ok(b.categories.find((c) => c.id === 'system_prompt')!.tokens > 200);
    assert.ok((b.details?.message_breakdown?.user_tokens ?? 0) > 0);
    assert.ok((b.details?.message_breakdown?.assistant_tokens ?? 0) > 100);
  });
});

test('AntigravityTranscriptBreakdownTracker and PiSessionBreakdownTracker parse local history and compaction', async () => {
  await withTempDir(async (dir) => {
    // 1) Antigravity transcript_full.jsonl
    const agyLogs = path.join(dir, 'agy-logs');
    await fs.mkdir(agyLogs, { recursive: true });
    await fs.writeFile(
      path.join(agyLogs, 'transcript_full.jsonl'),
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Inspect context breakdown' }),
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          response: 'Searching files now.',
          tool_calls: [{ name: 'mcp_crossnode_files_search', args: { query: 'breakdown' } }],
        }),
        JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', content: '{"matches":[' + '"x",'.repeat(200) + ']}' }),
      ].join('\n') + '\n',
      'utf8',
    );
    const agyTracker = new AntigravityTranscriptBreakdownTracker();
    const agyB = await agyTracker.refresh(agyLogs, 'agy-sess-1');
    assert.ok(agyB);
    assert.equal(agyB.basis, 'parsed');
    assert.ok((agyB.details?.message_breakdown?.user_tokens ?? 0) > 0);
    assert.ok((agyB.details?.message_breakdown?.tool_call_tokens ?? 0) > 0);
    assert.ok((agyB.details?.message_breakdown?.tool_result_tokens ?? 0) > 50);

    // 2) Pi branch-aware tree JSONL with abandoned branch + compaction
    const piFile = path.join(dir, 'pi-session.jsonl');
    await fs.writeFile(
      piFile,
      [
        JSON.stringify({ id: 'n1', parentId: null, type: 'message', message: { role: 'user', content: 'Very old abandoned prompt '.repeat(200) } }),
        JSON.stringify({ id: 'n2', parentId: 'n1', type: 'compaction', summary: 'Compacted summary' }),
        JSON.stringify({ id: 'n3-side', parentId: 'n1', type: 'message', message: { role: 'user', content: 'Side branch ignored '.repeat(200) } }),
        JSON.stringify({ id: 'n4', parentId: 'n2', type: 'message', message: { role: 'user', content: 'Active branch question' } }),
        JSON.stringify({ id: 'n5', parentId: 'n4', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Active answer' }] } }),
      ].join('\n') + '\n',
      'utf8',
    );
    const piTracker = new PiSessionBreakdownTracker();
    const piB = await piTracker.refresh(piFile);
    assert.ok(piB);
    assert.equal(piB.basis, 'parsed');
    // Must only include n2 (summary), n4 (active user), n5 (active assistant) — NOT n1 or n3-side!
    assert.ok((piB.details?.message_breakdown?.user_tokens ?? 0) < 30);
    assert.ok((piB.details?.message_breakdown?.assistant_tokens ?? 0) > 0);
  });
});

test('DSH, Grok, and Antigravity live collectors attach parsed message_breakdown and reset on compaction', () => {
  // DSH
  const dshUpdates: DashboardUpdate[] = [];
  const dsh = new DshDashboardCollector((u) => dshUpdates.push(u), 'deepseek');
  dsh.beginTurn('dsh-1');
  dsh.observe({ method: 'session.event', params: { sessionId: 'dsh-1', event: { seq: 1, type: 'turn/start', data: { turn: 1 } } } });
  dsh.observe({ method: 'session.event', params: { sessionId: 'dsh-1', event: { seq: 2, type: 'user/message', data: { content: 'Hello DSH' } } } });
  dsh.observe({ method: 'session.event', params: { sessionId: 'dsh-1', event: { seq: 3, type: 'tool/call', data: { turn: 1, id: 'tc1', arguments: { path: 'a.ts' } } } } });
  dsh.observe({ method: 'session.event', params: { sessionId: 'dsh-1', event: { seq: 4, type: 'tool/result', data: { output: 'result text '.repeat(40) } } } });
  dsh.observe({ method: 'crossnode/dashboardContext', params: { sessionId: 'dsh-1', context: { used_tokens: 12_000, window_tokens: 128_000, quality: 'reported' } } });
  const dshCtx = dshUpdates.find((u) => u.context?.used_tokens === 12_000)?.context;
  assert.equal(dshCtx?.breakdown?.basis, 'parsed');
  assert.ok((dshCtx?.breakdown?.details?.message_breakdown?.tool_result_tokens ?? 0) > 50);

  // Grok
  const grokUpdates: DashboardUpdate[] = [];
  const grok = new GrokDashboardCollector({
    emit: (u) => grokUpdates.push(u),
    sessionId: () => 'grok-1',
    model: () => 'grok-4.7',
  });
  grok.onTurnStart();
  grok.observeUserPrompt('Hello Grok', 1);
  grok.onTextDelta('Thinking and answering '.repeat(30));
  grok.observeToolCall('g1', { query: 'files' });
  grok.observeToolResult('g1', { files: ['a.ts', 'b.ts'] });
  grok.onTurnEnd({ usage: { inputTokens: 15_000, cachedReadTokens: 5_000, outputTokens: 200 } });
  const grokCtx = grokUpdates.find((u) => u.context?.used_tokens === 15_000)?.context;
  assert.equal(grokCtx?.breakdown?.basis, 'parsed');
  assert.equal(grokCtx?.breakdown?.details?.message_breakdown?.attachment_tokens, 1000);
  assert.ok((grokCtx?.breakdown?.details?.message_breakdown?.assistant_tokens ?? 0) > 30);

  // Grok resets on compaction
  grok.onCompacted(3000);
  grok.onTurnStart();
  grok.onTurnEnd({ usage: { inputTokens: 3200, cachedReadTokens: 0, outputTokens: 50 } });
  const grokAfterCompact = grokUpdates.filter((u) => u.context?.used_tokens === 3200).pop()?.context;
  assert.equal(grokAfterCompact?.breakdown, undefined);

  // Antigravity live accumulator
  const agyUpdates: DashboardUpdate[] = [];
  const agy = new AntigravityDashboardCollector((u) => agyUpdates.push(u), () => 'gemini-4-neon');
  agy.beginTurn('agy-live-1');
  agy.observeUserPrompt('Check live agy breakdown');
  agy.observe({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Live assistant chunk '.repeat(20) } });
  agy.observe({ sessionUpdate: 'tool_call', toolCallId: 't1', status: 'in_progress', rawInput: { path: 'src/app.ts' } });
  agy.observe({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'file body '.repeat(60) });
  agy.observe({ sessionUpdate: 'usage_update', used: 20_000, size: 1_000_000 });
  const agyCtx = agyUpdates.find((u) => u.context?.used_tokens === 20_000)?.context;
  assert.equal(agyCtx?.breakdown?.basis, 'parsed');
  assert.ok((agyCtx?.breakdown?.details?.message_breakdown?.user_tokens ?? 0) > 0);
  assert.ok((agyCtx?.breakdown?.details?.message_breakdown?.tool_result_tokens ?? 0) > 50);

  // Reconcile scales message_breakdown cleanly when parsed > used_tokens
  const acc = new TurnMessageAccumulator();
  acc.addTokens('user_tokens', 20_000);
  acc.addTokens('tool_result_tokens', 30_000);
  const reconciled = reconcileContextBreakdown(acc.toBreakdown()!, {
    provider: 'antigravity',
    used_tokens: 10_000,
    window_tokens: 100_000,
  });
  const usedSum = reconciled.categories.filter((c) => c.kind === 'used').reduce((s, c) => s + c.tokens, 0);
  assert.equal(usedSum, 10_000);
  const msgTokens = reconciled.categories.find((c) => c.id === 'messages')!.tokens;
  const mb = reconciled.details!.message_breakdown!;
  assert.equal(
    mb.user_tokens + mb.assistant_tokens + mb.tool_call_tokens + mb.tool_result_tokens + mb.attachment_tokens,
    msgTokens,
  );
});
