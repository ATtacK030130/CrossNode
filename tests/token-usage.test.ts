import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  dashboardUpdateSchema,
  type DashboardUpdate,
} from '../packages/contracts/src/dashboard.ts';
import { ClaudeDashboardCollector } from '../packages/agent-host/src/dashboard-claude.ts';
import { CodexDashboardCollector } from '../packages/agent-host/src/dashboard-codex.ts';
import { DshDashboardCollector } from '../packages/agent-host/src/dashboard-dsh.ts';
import { AntigravityDashboardCollector } from '../packages/agent-host/src/dashboard-antigravity.ts';
import { TokenUsageStore } from '../packages/coordinator/src/usage.ts';

function setupDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE nodes(id TEXT PRIMARY KEY, config_json TEXT NOT NULL);
    CREATE TABLE agent_sessions(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      native_session_id TEXT,
      agent_profile_json TEXT,
      request_json TEXT NOT NULL,
      node_snapshot_json TEXT
    );
  `);
  db.prepare('INSERT INTO nodes(id, config_json) VALUES(?, ?)').run(
    'node_gpu',
    JSON.stringify({ id: 'node_gpu', name: 'GPU Server 01' }),
  );
  return db;
}

function insertSession(
  db: DatabaseSync,
  row: {
    id: string;
    project_id: string;
    node_id: string;
    provider: string;
    native_session_id?: string | null;
    model?: string;
    node_name?: string;
  },
) {
  db.prepare(
    `INSERT INTO agent_sessions(
      id, project_id, node_id, provider, native_session_id, agent_profile_json, request_json, node_snapshot_json
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.project_id,
    row.node_id,
    row.provider,
    row.native_session_id ?? null,
    JSON.stringify({ profile_id: 'prof_' + row.provider, model: row.model ?? null }),
    JSON.stringify({ model: row.model ?? null }),
    row.node_name ? JSON.stringify({ id: row.node_id, name: row.node_name }) : null,
  );
}

test('ClaudeDashboardCollector records per-message main & subagent usage without double-counting', () => {
  const updates: DashboardUpdate[] = [];
  let now = 1000;
  const collector = new ClaudeDashboardCollector(
    (u) => updates.push(dashboardUpdateSchema.parse(u)),
    undefined,
    () => now,
  );
  collector.beginTurn('claude-s1');
  collector.observe({
    type: 'system',
    subtype: 'init',
    session_id: 'claude-s1',
    model: 'claude-opus-4-6',
  });
  collector.observe({
    type: 'stream_event',
    session_id: 'claude-s1',
    event: {
      type: 'message_start',
      message: {
        id: 'msg_main_1',
        model: 'claude-opus-4-6',
        usage: {
          input_tokens: 120,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 50,
          output_tokens: 0,
        },
      },
    },
  });
  now = 1500;
  collector.observe({
    type: 'assistant',
    session_id: 'claude-s1',
    message: {
      id: 'msg_main_1',
      model: 'claude-opus-4-6',
      usage: {
        input_tokens: 120,
        cache_read_input_tokens: 800,
        cache_creation_input_tokens: 50,
        output_tokens: 45,
      },
    },
  });
  // Subagent call on a different model still counts toward token usage
  collector.observe({
    type: 'assistant',
    session_id: 'claude-s1',
    parent_tool_use_id: 'tool_sub_1',
    message: {
      id: 'msg_sub_1',
      model: 'claude-haiku-4-5',
      usage: {
        input_tokens: 300,
        cache_read_input_tokens: 100,
        cache_creation_input_tokens: 0,
        output_tokens: 80,
      },
    },
  });
  // Final frame for msg_main_1 updates output_tokens from 45 -> 90 (should replace, not add)
  collector.observe({
    type: 'assistant',
    session_id: 'claude-s1',
    message: {
      id: 'msg_main_1',
      model: 'claude-opus-4-6',
      usage: {
        input_tokens: 120,
        cache_read_input_tokens: 800,
        cache_creation_input_tokens: 50,
        output_tokens: 90,
      },
      stop_reason: 'end_turn',
    },
  });
  collector.observe({
    type: 'result',
    subtype: 'success',
    session_id: 'claude-s1',
    usage: {
      input_tokens: 120,
      cache_read_input_tokens: 800,
      cache_creation_input_tokens: 50,
      output_tokens: 90,
    },
  });

  const usageEntries = updates.flatMap((u) => u.usage?.entries ?? []);
  assert.equal(usageEntries.length, 2);
  const main = usageEntries.find((e) => e.entry_key === 'claude:msg_main_1');
  const sub = usageEntries.find((e) => e.entry_key === 'claude:msg_sub_1');
  assert.deepEqual(main, {
    entry_key: 'claude:msg_main_1',
    model: 'claude-opus-4-6',
    input_tokens: 120,
    cache_read_tokens: 800,
    cache_write_tokens: 50,
    output_tokens: 90,
    reasoning_tokens: 0,
    total_tokens: 1060,
    calls: 1,
  });
  assert.deepEqual(sub, {
    entry_key: 'claude:msg_sub_1',
    model: 'claude-haiku-4-5',
    input_tokens: 300,
    cache_read_tokens: 100,
    cache_write_tokens: 0,
    output_tokens: 80,
    reasoning_tokens: 0,
    total_tokens: 480,
    calls: 1,
  });
  collector.close();
});

test('CodexDashboardCollector decomposes inclusive input/output usage and deduplicates repeats', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new CodexDashboardCollector({
    emit: (u) => updates.push(dashboardUpdateSchema.parse(u)),
    rpc: async () => ({}),
    now: () => 1_700_000_000_000,
  });
  collector.start('thread-1', 'gpt-5.4');
  collector.beginTurn();
  collector.observe({
    method: 'turn/started',
    params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
  });
  const frame = {
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      tokenUsage: {
        modelContextWindow: 200_000,
        last: {
          inputTokens: 500,
          cachedInputTokens: 300,
          outputTokens: 150,
          reasoningOutputTokens: 40,
          totalTokens: 650,
        },
        total: { totalTokens: 650 },
      },
    },
  };
  collector.observe(frame);
  collector.observe(frame); // duplicate should be ignored

  const entries = updates.flatMap((u) => u.usage?.entries ?? []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].model, 'gpt-5.4');
  assert.equal(entries[0].input_tokens, 200);
  assert.equal(entries[0].cache_read_tokens, 300);
  assert.equal(entries[0].cache_write_tokens, 0);
  assert.equal(entries[0].output_tokens, 150);
  assert.equal(entries[0].reasoning_tokens, 40);
  assert.equal(entries[0].total_tokens, 650);
  collector.dispose();
});

test('DshDashboardCollector captures disjoint usage across steps in a turn', () => {
  const updates: DashboardUpdate[] = [];
  const collector = new DshDashboardCollector(
    (u) => updates.push(dashboardUpdateSchema.parse(u)),
    'deepseek-reasoner',
  );
  collector.beginTurn('dsh-s1');
  collector.observe({
    method: 'session.event',
    params: { sessionId: 'dsh-s1', event: { seq: 1, type: 'turn/start', data: { turn: 0 } } },
  });
  collector.observe({
    method: 'session.event',
    params: {
      sessionId: 'dsh-s1',
      event: {
        seq: 2,
        type: 'assistant/message',
        data: {
          turn: 0,
          usage: {
            inputTokens: 400,
            cacheReadTokens: 1000,
            cacheWriteTokens: 100,
            outputTokens: 250,
          },
          stream: [],
        },
      },
    },
  });
  collector.observe({
    method: 'session.event',
    params: { sessionId: 'dsh-s1', event: { seq: 3, type: 'turn/end', data: { turn: 0 } } },
  });

  const entries = updates.flatMap((u) => u.usage?.entries ?? []);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    entry_key: 'dsh:2',
    model: 'deepseek-reasoner',
    input_tokens: 400,
    cache_read_tokens: 1000,
    cache_write_tokens: 100,
    output_tokens: 250,
    reasoning_tokens: 0,
    total_tokens: 1750,
    calls: 1,
  });
  collector.close();
});

test('AntigravityDashboardCollector normalizes PromptResponse.usage on finishTurn', () => {
  const updates: DashboardUpdate[] = [];
  let now = 1000;
  const collector = new AntigravityDashboardCollector(
    (u) => updates.push(dashboardUpdateSchema.parse(u)),
    () => 'gemini-3-pro',
    () => now,
  );
  collector.beginTurn('agy-1');
  now = 2000;
  collector.observe({ sessionUpdate: 'agent_message_chunk' });
  now = 3000;
  collector.finishTurn({
    stopReason: 'end_turn',
    usage: {
      inputTokens: 1000,
      cachedReadTokens: 600,
      outputTokens: 300,
      thoughtTokens: 120,
      totalTokens: 1300,
    },
  });

  const entries = updates.flatMap((u) => u.usage?.entries ?? []);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    entry_key: 'antigravity:turn:1',
    model: 'gemini-3-pro',
    input_tokens: 400,
    cache_read_tokens: 600,
    cache_write_tokens: 0,
    output_tokens: 300,
    reasoning_tokens: 120,
    total_tokens: 1300,
    calls: 1,
  });
  collector.close();
});

test('TokenUsageStore aggregates by provider, model, node, supports cross-filtering and idempotency', () => {
  const db = setupDb();
  const store = new TokenUsageStore(db);
  insertSession(db, {
    id: 'sess_1',
    project_id: 'proj_a',
    node_id: 'local',
    provider: 'claude',
    model: 'claude-opus-4-6',
  });
  insertSession(db, {
    id: 'sess_2',
    project_id: 'proj_a',
    node_id: 'node_gpu',
    provider: 'codex',
    model: 'gpt-5.4',
    node_name: 'Old Name',
  });
  insertSession(db, {
    id: 'sess_3',
    project_id: 'proj_b',
    node_id: 'node_gpu',
    provider: 'dsh',
    model: 'deepseek-reasoner',
    node_name: 'GPU Server 01',
  });

  const nowMs = Date.parse('2026-11-21T12:00:00.000Z');
  const t1 = '2026-11-21T10:00:00.000Z';
  const t2 = '2026-11-20T10:00:00.000Z';

  // Record initial Claude entry, then replay updated output count for same entry_key (idempotent upsert)
  assert.equal(
    store.observe(
      'sess_1',
      {
        version: 1,
        provider: 'claude',
        observed_at: t1,
        model: 'claude-opus-4-6',
        usage: {
          entries: [
            {
              entry_key: 'claude:m1',
              model: 'claude-opus-4-6',
              input_tokens: 100,
              cache_read_tokens: 400,
              cache_write_tokens: 50,
              output_tokens: 20,
              reasoning_tokens: 0,
              total_tokens: 570,
              calls: 1,
            },
          ],
        },
      },
      t1,
    ),
    true,
  );
  assert.equal(
    store.observe(
      'sess_1',
      {
        version: 1,
        provider: 'claude',
        observed_at: t1,
        model: 'claude-opus-4-6',
        usage: {
          entries: [
            {
              entry_key: 'claude:m1',
              model: 'claude-opus-4-6',
              input_tokens: 100,
              cache_read_tokens: 400,
              cache_write_tokens: 50,
              output_tokens: 50,
              reasoning_tokens: 0,
              total_tokens: 600,
              calls: 1,
            },
          ],
        },
      },
      t1,
    ),
    true,
  );

  // Record Codex on remote node
  assert.equal(
    store.observe(
      'sess_2',
      {
        version: 1,
        provider: 'codex',
        observed_at: t1,
        model: 'gpt-5.4',
        usage: {
          entries: [
            {
              entry_key: 'codex:1',
              model: 'gpt-5.4',
              input_tokens: 200,
              cache_read_tokens: 800,
              cache_write_tokens: 0,
              output_tokens: 300,
              reasoning_tokens: 100,
              total_tokens: 1300,
              calls: 1,
            },
          ],
        },
      },
      t1,
    ),
    true,
  );

  // Record DSH on remote node in another project on previous day
  assert.equal(
    store.observe(
      'sess_3',
      {
        version: 1,
        provider: 'dsh',
        observed_at: t2,
        model: 'deepseek-reasoner',
        usage: {
          entries: [
            {
              entry_key: 'dsh:1',
              model: 'deepseek-reasoner',
              input_tokens: 500,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              output_tokens: 400,
              reasoning_tokens: 0,
              total_tokens: 900,
              calls: 1,
            },
          ],
        },
      },
      t2,
    ),
    true,
  );

  // Reject mismatched provider
  assert.equal(
    store.observe(
      'sess_1',
      {
        version: 1,
        provider: 'codex',
        observed_at: t1,
        usage: {
          entries: [
            {
              entry_key: 'bad',
              input_tokens: 10,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              output_tokens: 10,
              reasoning_tokens: 0,
              total_tokens: 20,
              calls: 1,
            },
          ],
        },
      },
      t1,
    ),
    false,
  );

  // Full 7d summary
  const all = store.summary({ range: '7d', tz_offset_minutes: 0 }, nowMs);
  assert.equal(all.totals.total_tokens, 600 + 1300 + 900);
  assert.equal(all.totals.calls, 3);
  assert.equal(all.totals.sessions, 3);
  assert.equal(all.by_provider.map((r) => r.provider).join(','), 'codex,dsh,claude');
  assert.equal(all.by_node.length, 2);
  // Live node name from nodes table overrides stale snapshot name
  const remoteNode = all.by_node.find((n) => n.node_id === 'node_gpu');
  assert.equal(remoteNode?.node_name, 'GPU Server 01');
  assert.equal(remoteNode?.total_tokens, 2200);
  assert.equal(all.breakdown.length, 3);
  assert.equal(all.timeseries.length, 2);
  // Per-model buckets add up to the plain timeseries, bucket by bucket
  const byModelSeries = all.timeseries_by_model ?? [];
  assert.equal(byModelSeries.length, 3);
  for (const point of all.timeseries) {
    const parts = byModelSeries.filter((p) => p.bucket === point.bucket);
    assert.equal(
      parts.reduce((sum, p) => sum + p.total_tokens, 0),
      point.total_tokens,
    );
    assert.equal(
      parts.reduce((sum, p) => sum + p.cache_read_tokens, 0),
      point.cache_read_tokens,
    );
  }

  // Cross-filter by remote node -> should keep all providers in facets, but narrow totals to node_gpu
  const nodeOnly = store.summary({ range: '7d', node_id: 'node_gpu', tz_offset_minutes: 0 }, nowMs);
  assert.equal(nodeOnly.totals.total_tokens, 2200);
  assert.equal(nodeOnly.by_provider.length, 2);
  assert.equal(nodeOnly.facets.providers.length, 3);

  // 24h range uses hourly granularity and excludes t2 (26h ago)
  const day = store.summary({ range: '24h', tz_offset_minutes: -480 }, nowMs);
  assert.equal(day.granularity, 'hour');
  assert.equal(day.totals.total_tokens, 1900);
  assert.equal(day.timeseries[0].bucket, '2026-11-21 18:00');

  db.close();
});
