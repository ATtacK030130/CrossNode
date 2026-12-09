import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { dashboardContextSchema } from '../packages/contracts/src/dashboard.ts';
import { Dashboard } from '../packages/coordinator/src/dashboard.ts';
import { claudeContextSummary, ClaudeDashboardCollector } from '../packages/agent-host/src/dashboard-claude.ts';
import {
  autoCompactOptionSchema,
  inferenceIndependentBinding,
  inferenceOptionsSchema,
} from '../packages/agent-host/src/inference-options.ts';
import { dshManualCompactionSource } from '../packages/agent-host/src/dsh-session-controls.ts';
import { ProviderSubagents } from '../packages/agent-host/src/provider-subagents.ts';
import {
  estimateContextBreakdown,
  estimateTokensForText,
} from '../packages/coordinator/src/context-breakdown.ts';
import {
  AutoCompactController,
  isNativelyAutoCompacted,
} from '../packages/coordinator/src/auto-compact.ts';

test('claudeContextSummary maps full SDK get_context_usage breakdown and validates against schema', () => {
  const ctx = claudeContextSummary({
    totalTokens: 211000,
    maxTokens: 400000,
    rawMaxTokens: 400000,
    percentage: 52.75,
    isAutoCompactEnabled: true,
    autoCompactThreshold: 367000,
    categories: [
      { id: 'messages', name: 'Messages', tokens: 146000, color: '#3b82f6', kind: 'used' },
      { id: 'mcp_tools', name: 'MCP tools', tokens: 12000, color: '#f97316', kind: 'used' },
      { id: 'system_prompt', name: 'System prompt', tokens: 10000, color: '#10b981', kind: 'used' },
      { id: 'skills', name: 'Skills', tokens: 5466, color: '#9ca3af', kind: 'used' },
      { id: 'system_tools', name: 'System tools', tokens: 5437, color: '#9ca3af', kind: 'used' },
      { id: 'mcp_instructions', name: 'MCP instructions', tokens: 1728, color: '#9ca3af', kind: 'used' },
      { id: 'memory_files', name: 'Memory files', tokens: 226, color: '#9ca3af', kind: 'used' },
      { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, color: '#6b7280', kind: 'buffer' },
      { id: 'free_space', name: 'Free space', tokens: 156000, color: '#374151', kind: 'free' },
      { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 61000, color: '#4b5563', kind: 'deferred', isDeferred: true },
    ],
    mcpTools: [
      { name: 'files_read', serverName: 'crossnode', tokens: 1200, isLoaded: true },
      { name: 'big_ext', serverName: 'ext', tokens: 61000, isLoaded: false },
    ],
    memoryFiles: [{ path: 'CLAUDE.md', type: 'project', tokens: 226 }],
    skills: { totalSkills: 8, includedSkills: 8, tokens: 5466, skillFrontmatter: [] },
    messageBreakdown: {
      toolCallTokens: 12000,
      toolResultTokens: 90000,
      attachmentTokens: 4000,
      assistantMessageTokens: 30000,
      userMessageTokens: 10000,
      redirectedContextTokens: 0,
      unattributedTokens: 0,
      toolCallsByType: [],
      attachmentsByType: [],
    },
  });

  assert.ok(ctx);
  const parsed = dashboardContextSchema.parse(ctx);
  assert.equal(parsed.used_tokens, 211000);
  assert.equal(parsed.window_tokens, 400000);
  assert.equal(parsed.breakdown?.basis, 'native');
  assert.equal(parsed.breakdown?.categories.length, 10);
  assert.equal(parsed.breakdown?.categories.find((c) => c.id === 'memory')?.tokens, 226);
  assert.equal(parsed.breakdown?.categories.find((c) => c.id === 'deferred_mcp_tools')?.kind, 'deferred');
  assert.equal(parsed.breakdown?.details?.mcp_tools?.length, 2);
  assert.equal(parsed.breakdown?.details?.mcp_tools?.[1]?.deferred, true);
  assert.equal(parsed.breakdown?.details?.memory_files?.[0]?.path, 'CLAUDE.md');
  assert.equal(parsed.breakdown?.details?.skills?.included, 8);
  assert.equal(parsed.breakdown?.details?.message_breakdown?.tool_result_tokens, 90000);
  assert.equal(parsed.breakdown?.auto_compact?.threshold_tokens, 367000);
  assert.equal(parsed.breakdown?.auto_compact?.source, 'native');
});

test('ClaudeDashboardCollector preserves and syncs breakdown across mid-turn updates and clears on compact', async () => {
  const updates: Array<Record<string, any>> = [];
  const collector = new ClaudeDashboardCollector((u) => updates.push(u), 'claude-opus-5-5', () => 1000);
  collector.observe({
    type: 'system',
    subtype: 'init',
    session_id: 'sess_1',
    model: 'claude-opus-5-5',
    claude_code_version: '2.1.328',
  });
  let sentReqId = '';
  const refreshPromise = collector.refreshContext((req) => {
    sentReqId = req.request_id;
  });
  collector.receiveControl({
    type: 'control_response',
    response: {
      request_id: sentReqId,
      subtype: 'success',
      response: {
        totalTokens: 50000,
        maxTokens: 200000,
        isAutoCompactEnabled: true,
        categories: [
          { id: 'system_prompt', name: 'System prompt', tokens: 10000, kind: 'used' },
          { id: 'messages', name: 'Messages', tokens: 40000, kind: 'used' },
          { id: 'free_space', name: 'Free space', tokens: 150000, kind: 'free' },
        ],
      },
    },
  });
  await refreshPromise;

  // Next assistant turn reports 75000 total input tokens: breakdown should stay attached & sync messages=65000
  collector.beginTurn('sess_1');
  collector.observe({
    type: 'assistant',
    session_id: 'sess_1',
    message: {
      id: 'msg_1',
      model: 'claude-opus-5-5',
      usage: { input_tokens: 75000, output_tokens: 500 },
    },
  });
  collector.observe({
    type: 'result',
    subtype: 'success',
    session_id: 'sess_1',
    is_error: false,
  });
  const latestWithCtx = [...updates].reverse().find((u) => u.context?.used_tokens === 75000);
  assert.ok(latestWithCtx?.context?.breakdown);
  assert.equal(
    latestWithCtx.context.breakdown.categories.find((c: any) => c.id === 'messages')?.tokens,
    65000,
  );
  assert.equal(
    latestWithCtx.context.breakdown.categories.find((c: any) => c.id === 'free')?.tokens,
    125000,
  );

  // Compact boundary clears stale breakdown
  collector.observe({
    type: 'system',
    subtype: 'compact_boundary',
    session_id: 'sess_1',
    compact_metadata: { post_tokens: 18000 },
  });
  const afterCompact = [...updates].reverse().find((u) => u.context?.used_tokens === 18000);
  assert.equal(afterCompact?.context?.breakdown, undefined);
  collector.close();
});

test('estimateContextBreakdown calibrates strictly to reported used_tokens and handles small contexts', () => {
  assert.ok(estimateTokensForText('你好世界这是中文测试') > estimateTokensForText('hello world'));

  // Normal case: used > fixed overhead
  const normal = estimateContextBreakdown({
    provider: 'antigravity',
    used_tokens: 154300,
    window_tokens: 512000,
    mcp_tools: [
      { server: 'crossnode', name: 'core_tools', tokens: 4800 },
      { server: 'blockbench', name: 'bb', tokens: 12000, deferred: true },
    ],
    skills: { total: 5, included: 5, tokens: 1200 },
    memory_files: [{ path: 'Crossnode Memory Index', tokens: 800 }],
  });
  const parsedNormal = dashboardContextSchema.parse({
    used_tokens: 154300,
    window_tokens: 512000,
    used_percent: (154300 / 512000) * 100,
    quality: 'reported',
    breakdown: normal,
  });
  assert.equal(parsedNormal.breakdown?.basis, 'estimated');
  const usedSum = normal.categories
    .filter((c) => c.kind === 'used')
    .reduce((sum, c) => sum + c.tokens, 0);
  assert.equal(usedSum, 154300);
  assert.equal(normal.categories.find((c) => c.id === 'free')?.tokens, 512000 - 154300);
  assert.equal(normal.categories.find((c) => c.id === 'deferred_mcp_tools')?.tokens, 12000);
  assert.ok(normal.categories.every((c) => c.quality === 'estimated'));

  // Small context case: used < fixed overhead -> scaled proportionally so sum === used_tokens
  const small = estimateContextBreakdown({
    provider: 'codex',
    used_tokens: 1500,
    window_tokens: 200000,
    system_prompt_tokens: 3200,
    mcp_tools: [{ server: 'crossnode', name: 'core', tokens: 4600 }],
  });
  const smallUsedSum = small.categories
    .filter((c) => c.kind === 'used')
    .reduce((sum, c) => sum + c.tokens, 0);
  assert.equal(smallUsedSum, 1500);
});

test('AutoCompactController respects native ownership, mid-session fallback, dedup, and circuit breaker', async () => {
  const triggered: Array<{ conversation_id: string; threshold_tokens: number; idempotency_key: string }> = [];
  const ctrl = new AutoCompactController({
    triggerCompact: async (input) => {
      triggered.push({
        conversation_id: input.conversation_id,
        threshold_tokens: input.threshold_tokens,
        idempotency_key: input.idempotency_key,
      });
    },
  });

  // 1. Native Claude with matching runtime skips host trigger
  assert.deepEqual(
    isNativelyAutoCompacted('claude', { mode: 'window', window_tokens: 200000 }, { mode: 'window', window_tokens: 200000 }, true),
    { native: true, pending_restart: false },
  );
  const resNative = await ctrl.onTurnSucceeded({
    conversationId: 'conv_1',
    sessionId: 'sess_1',
    provider: 'claude',
    configured: { mode: 'window', window_tokens: 200000 },
    runtimeLaunchedWith: { mode: 'window', window_tokens: 200000 },
    hasActiveRuntime: true,
    usedTokens: 195000,
    isIdle: true,
  });
  assert.equal(resNative.triggered, false);
  assert.equal(resNative.reason, 'native_handled');

  // 2. Claude mid-session switch triggers host fallback & reports pending_restart
  const descMidSwitch = ctrl.describe({
    conversationId: 'conv_1',
    provider: 'claude',
    configured: { mode: 'window', window_tokens: 200000 },
    runtimeLaunchedWith: { mode: 'default' },
    hasActiveRuntime: true,
  });
  assert.equal(descMidSwitch.source, 'host');
  assert.equal(descMidSwitch.pending_restart, true);

  // 3. Antigravity below 95% does not trigger; >= 95% triggers once per session
  const below = await ctrl.onTurnSucceeded({
    conversationId: 'conv_agy',
    sessionId: 'sess_a1',
    provider: 'antigravity',
    configured: { mode: 'window', window_tokens: 200000 },
    usedTokens: 180000,
    isIdle: true,
  });
  assert.equal(below.triggered, false);
  assert.equal(below.reason, 'below_threshold');

  const fired = await ctrl.onTurnSucceeded({
    conversationId: 'conv_agy',
    sessionId: 'sess_a2',
    provider: 'antigravity',
    configured: { mode: 'window', window_tokens: 200000 },
    usedTokens: 190000,
    isIdle: true,
  });
  assert.equal(fired.triggered, true);
  assert.equal(triggered.length, 1);

  // Duplicate session_id blocked
  const dup = await ctrl.onTurnSucceeded({
    conversationId: 'conv_agy',
    sessionId: 'sess_a2',
    provider: 'antigravity',
    configured: { mode: 'window', window_tokens: 200000 },
    usedTokens: 195000,
    isIdle: true,
  });
  assert.equal(dup.triggered, false);
  assert.equal(dup.reason, 'already_triggered');

  // 4. Circuit breaker: compaction did not reduce usage below threshold -> ineffective
  ctrl.observePostCompactUsage('conv_agy', 205000);
  assert.equal(
    ctrl.describe({
      conversationId: 'conv_agy',
      provider: 'antigravity',
      configured: { mode: 'window', window_tokens: 200000 },
    }).ineffective,
    true,
  );
  const blocked = await ctrl.onTurnSucceeded({
    conversationId: 'conv_agy',
    sessionId: 'sess_a3',
    provider: 'antigravity',
    configured: { mode: 'window', window_tokens: 200000 },
    usedTokens: 205000,
    isIdle: true,
  });
  assert.equal(blocked.triggered, false);
  assert.equal(blocked.reason, 'compact_ineffective');

  // Changing threshold resets circuit breaker
  ctrl.onOptionsChanged('conv_agy', { mode: 'window', window_tokens: 400000 });
  assert.equal(
    ctrl.describe({
      conversationId: 'conv_agy',
      provider: 'antigravity',
      configured: { mode: 'window', window_tokens: 400000 },
    }).ineffective,
    undefined,
  );
});

test('auto_compact schema validation, resume independence, DSH plugin generation, and Codex subagent reasoning', () => {
  assert.throws(() => autoCompactOptionSchema.parse({ mode: 'window' }));
  assert.throws(() => autoCompactOptionSchema.parse({ mode: 'window', window_tokens: 1000 }));
  const valid = inferenceOptionsSchema.parse({
    model: 'gemini-4-neon',
    auto_compact: { mode: 'window', window_tokens: 200000 },
  });
  assert.equal(valid.auto_compact?.window_tokens, 200000);

  // Changing auto_compact does not change resume binding
  const baseBinding = inferenceIndependentBinding({
    profile_id: 'p1',
    provider: 'claude',
    node_id: 'local',
    node_runtime_hash: 'h',
    executable: 'claude',
    executable_args: [],
    runtime: { web_search: 'live', auto_compact: { mode: 'default' } },
  });
  const changedBinding = inferenceIndependentBinding({
    profile_id: 'p1',
    provider: 'claude',
    node_id: 'local',
    node_runtime_hash: 'h',
    executable: 'claude',
    executable_args: [],
    runtime: { web_search: 'live', auto_compact: { mode: 'window', window_tokens: 200000 } },
  });
  assert.deepEqual(baseBinding, changedBinding);

  // DSH compaction plugin source embeds configured threshold
  const dshDefault = dshManualCompactionSource('/fake/compaction.js');
  assert.match(dshDefault, /_crossnodeAutoCompactThreshold = null/);
  const dshWindow = dshManualCompactionSource('/fake/compaction.js', 120000);
  assert.match(dshWindow, /_crossnodeAutoCompactThreshold = 120000/);

  // Codex subagent forwards completed reasoning item into detail events
  const emitted: Array<Record<string, any>> = [];
  const subagents = new ProviderSubagents('codex', () => 'thread_root', (e) => emitted.push(e));
  subagents.codex({
    method: 'thread/started',
    params: {
      thread: {
        id: 'thread_child',
        source: { subAgent: { thread_spawn: { parent_thread_id: 'thread_root' } } },
      },
    },
  });
  subagents.codex({
    method: 'item/completed',
    params: {
      threadId: 'thread_child',
      item: { id: 'r1', type: 'reasoning', summary: ['Check cache key'] },
    },
  });
  assert.ok(
    emitted.some(
      (e) =>
        e.method === 'crossnode/subagentEvent' &&
        e.params?.event?.method === 'item/completed' &&
        e.params?.event?.params?.item?.type === 'reasoning',
    ),
  );
});

test('Dashboard.get resolves Swarm member context breakdown, speed, and quota independently of coordinator', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_sessions(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL,
      native_session_id TEXT,
      agent_profile_json TEXT,
      request_json TEXT NOT NULL
    );
    CREATE TABLE conversation_branch_heads(conversation_id TEXT, branch_id TEXT);
    CREATE TABLE conversation_branches(id TEXT, conversation_id TEXT, path_json TEXT);
    CREATE TABLE conversation_turns(
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      parent_session_id TEXT,
      context_reset INTEGER,
      context_json TEXT,
      kind TEXT
    );
  `);
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)',
  ).run(
    'sess_coord',
    'proj_1',
    'node_mac',
    'antigravity',
    'succeeded',
    'nat_c',
    JSON.stringify({ profile_id: 'prof_agy', model: 'gemini-4-neon' }),
    JSON.stringify({ model: 'gemini-4-neon' }),
  );
  db.prepare(
    'INSERT INTO agent_sessions VALUES(?,?,?,?,?,?,?,?)',
  ).run(
    'sws_worker_1',
    'proj_1',
    'local',
    'minimax',
    'running',
    'nat_w1',
    JSON.stringify({ profile_id: 'prof_mm', model: 'MiniMax-M4' }),
    JSON.stringify({ model: 'MiniMax-M4' }),
  );
  db.prepare('INSERT INTO conversation_turns VALUES(?,?,?,?,?,?,?)').run(
    'sess_coord',
    'conv_1',
    1,
    null,
    0,
    null,
    'message',
  );

  const dashboard = new Dashboard(db, {
    project: () => ({ id: 'proj_1' }),
    conversation: () =>
      ({
        id: 'conv_1',
        project_id: 'proj_1',
        active_session_id: null,
        last_session_id: 'sess_coord',
        agent_profile_id: 'prof_agy',
        agent_profile: { model: 'gemini-4-neon', provider: 'antigravity' },
        runtime_options: {},
      }) as never,
    teamConversation: () => {
      throw new Error('unused');
    },
    profile: (id: string) =>
      ({
        id,
        name: id === 'prof_mm' ? 'Minimax' : 'Gemini-Mac',
        provider: id === 'prof_mm' ? 'minimax' : 'antigravity',
        model: id === 'prof_mm' ? 'MiniMax-M4' : 'gemini-4-neon',
      }) as never,
    swarmMembers: ({ swarm_id, conversation_id }) =>
      swarm_id === 'swarm_1' || conversation_id === 'conv_1'
        ? {
            swarm_id: 'swarm_1',
            project_id: 'proj_1',
            members: [
              {
                member_name: 'coordinator',
                role: 'coordinator',
                member_state: 'waiting',
                agent_profile_id: 'prof_agy',
                provider: 'antigravity',
                model: 'gemini-4-neon',
                session_id: 'sess_coord',
              },
              {
                member_name: 'minimax-ui',
                role: 'worker',
                member_state: 'working',
                agent_profile_id: 'prof_mm',
                provider: 'minimax',
                model: 'MiniMax-M4',
                session_id: 'sws_worker_1',
              },
            ],
          }
        : null,
  });

  dashboard.observe('sess_coord', {
    version: 1,
    provider: 'antigravity',
    observed_at: now,
    model: 'gemini-4-neon',
    context: { used_tokens: 120000, window_tokens: 512000, used_percent: 23.4, quality: 'reported' },
  });
  dashboard.observe('sws_worker_1', {
    version: 1,
    provider: 'minimax',
    observed_at: now,
    model: 'MiniMax-M4',
    context: { used_tokens: 42000, window_tokens: 204800, used_percent: 20.5, quality: 'reported' },
  });

  // 1. Main conversation snapshot lists Swarm members for bottom bar switcher
  const mainSnap = dashboard.get({ project_id: 'proj_1', conversation_id: 'conv_1' });
  assert.equal(mainSnap.swarm_id, 'swarm_1');
  assert.equal(mainSnap.swarm_member_name, 'coordinator');
  assert.equal(mainSnap.members.length, 2);
  assert.equal(mainSnap.context.used_tokens, 120000);
  assert.equal(mainSnap.context.breakdown?.basis, 'estimated');

  // 2. Right-click floating panel lookup by swarm_id + swarm_member_name
  const workerSnap = dashboard.get({
    project_id: 'proj_1',
    swarm_id: 'swarm_1',
    swarm_member_name: 'minimax-ui',
  });
  assert.equal(workerSnap.provider, 'minimax');
  assert.equal(workerSnap.model, 'MiniMax-M4');
  assert.equal(workerSnap.context.used_tokens, 42000);
  assert.equal(workerSnap.context.window_tokens, 204800);
  assert.equal(workerSnap.context.breakdown?.basis, 'estimated');
  const workerUsedSum = workerSnap.context.breakdown!.categories
    .filter((c) => c.kind === 'used')
    .reduce((sum, c) => sum + c.tokens, 0);
  assert.equal(workerUsedSum, 42000);

  // 3. Bottom bar switcher lookup by conversation_id + swarm_member_name
  const switchedSnap = dashboard.get({
    project_id: 'proj_1',
    conversation_id: 'conv_1',
    swarm_member_name: 'minimax-ui',
  });
  assert.equal(switchedSnap.context.used_tokens, 42000);
  assert.equal(switchedSnap.members.find((m) => m.selected)?.swarm_member_name, 'minimax-ui');
  db.close();
});
