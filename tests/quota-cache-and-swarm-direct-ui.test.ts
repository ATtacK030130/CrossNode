import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { DashboardSnapshot } from '../packages/contracts/src/dashboard.ts';
import {
  describeQuotaRefreshOutcome,
  mergeDashboardReading,
  resolveEffectiveContextLimit,
  staleDashboardReading,
  summarizeDashboardCache,
} from '../packages/workbench/src/lib-dashboard-reading.ts';
import { parseDirectSwarmMemberMessage } from '../packages/workbench/src/lib-swarm-core.ts';

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    schema_version: 1,
    revision: 1,
    project_id: 'proj_1',
    conversation_id: 'conv_1',
    team_conversation_id: null,
    session_id: 'ses_1',
    agent_profile_id: 'prof_1',
    provider: 'claude',
    model: 'claude-opus-4-6',
    members: [],
    context: {
      quality: 'reported',
      used_tokens: 40_000,
      window_tokens: 200_000,
      used_percent: 20,
      observed_at: '2026-12-10T02:00:00.000Z',
      stale: false,
    },
    speed: {
      quality: 'reported',
      phase: 'complete',
      basis: 'generation',
      tokens_per_second: 52,
      output_tokens: 520,
      duration_ms: 10_000,
      observed_at: '2026-12-10T02:00:00.000Z',
      stale: false,
    },
    quota: {
      status: 'available',
      windows: [],
      shared: true,
      observed_at: '2026-12-10T02:00:00.000Z',
      stale: false,
    },
    ...overrides,
  };
}

test('summarizeDashboardCache formats hit rates, levels, and tooltips for all providers', () => {
  const high = summarizeDashboardCache({
    last_turn: {
      hit_rate_percent: 86.4,
      cache_read_tokens: 43_200,
      cache_write_tokens: 3_000,
      input_tokens: 3_800,
      calls: 2,
    },
    session: {
      hit_rate_percent: 78.2,
      cache_read_tokens: 156_400,
      cache_write_tokens: 18_000,
      input_tokens: 25_600,
      calls: 6,
    },
    observed_at: '2026-12-10T02:00:00.000Z',
    stale: false,
  });
  assert.equal(high.hasValue, true);
  assert.equal(high.level, 'good');
  assert.equal(high.compactText, '86%');
  assert.match(high.tooltip, /86%/);
  assert.match(high.tooltip, /78%/);

  const low = summarizeDashboardCache({
    last_turn: { hit_rate_percent: 12, cache_read_tokens: 120, cache_write_tokens: 400, input_tokens: 480, calls: 1 },
    session: { hit_rate_percent: 12, cache_read_tokens: 120, cache_write_tokens: 400, input_tokens: 480, calls: 1 },
    observed_at: '2026-12-10T02:00:00.000Z',
    stale: false,
  });
  assert.equal(low.level, 'low');

  const empty = summarizeDashboardCache(undefined);
  assert.equal(empty.hasValue, false);
  assert.equal(empty.level, 'unknown');
});

test('mergeDashboardReading retains cache on same context and drops it on model_changed', () => {
  const prev = makeSnapshot({
    cache: {
      last_turn: { hit_rate_percent: 80, cache_read_tokens: 8000, cache_write_tokens: 1000, input_tokens: 1000, calls: 1 },
      session: { hit_rate_percent: 80, cache_read_tokens: 8000, cache_write_tokens: 1000, input_tokens: 1000, calls: 1 },
      observed_at: '2026-12-10T02:00:00.000Z',
      stale: false,
    },
  });
  const sameCtxNoCache = makeSnapshot({ cache: undefined });
  const merged = mergeDashboardReading(prev, sameCtxNoCache);
  assert.equal(merged.cache?.last_turn.hit_rate_percent, 80);
  assert.equal(merged.cache?.stale, true);

  const modelChanged = makeSnapshot({
    model: 'claude-sonnet-4-6',
    context: { ...prev.context, reason: 'model_changed' },
    cache: undefined,
  });
  const reset = mergeDashboardReading(prev, modelChanged);
  assert.equal(reset.cache, undefined);

  const staled = staleDashboardReading(prev);
  assert.equal(staled.cache?.stale, true);
});

test('describeQuotaRefreshOutcome maps queued, pending, cooldown, rate_limited, and failed cleanly', () => {
  const queued = describeQuotaRefreshOutcome({
    status: 'available',
    windows: [],
    shared: true,
    observed_at: null,
    stale: false,
    refreshing: true,
    queued: true,
    refresh_outcome: 'pending',
  });
  assert.equal(queued.tone, 'busy');
  assert.ok(queued.badge);
  assert.ok(queued.note);

  const cooldown = describeQuotaRefreshOutcome({
    status: 'available',
    windows: [],
    shared: true,
    observed_at: null,
    stale: false,
    refresh_outcome: 'cooldown',
    retry_after_ms: 42_000,
  });
  assert.equal(cooldown.tone, 'warn');
  assert.match(cooldown.note ?? '', /42/);

  const rateLimited = describeQuotaRefreshOutcome({
    status: 'available',
    windows: [],
    shared: true,
    observed_at: null,
    stale: false,
    refresh_outcome: 'rate_limited',
    retry_after_ms: 120_000,
  });
  assert.equal(rateLimited.tone, 'warn');
  assert.match(rateLimited.note ?? '', /2/);

  const failed = describeQuotaRefreshOutcome({
    status: 'available',
    windows: [],
    shared: true,
    observed_at: null,
    stale: false,
    refresh_outcome: 'failed',
  });
  assert.equal(failed.tone, 'bad');
  assert.ok(failed.note);
});

test('parseDirectSwarmMemberMessage routes single leading @worker directly and skips multi-target/coordinator', () => {
  const members = [
    { name: 'coordinator', role: 'coordinator', member_state: 'waiting' },
    { name: 'claude-lead', role: 'worker', member_state: 'working' },
    { name: 'minimax-ui', role: 'worker', member_state: 'killed' },
    { name: 'frontend-dev', role: 'worker', member_state: 'stopped' },
  ];

  const direct = parseDirectSwarmMemberMessage('@claude-lead 请确认一下单测通过了没', members);
  assert.deepEqual(direct, {
    memberName: 'claude-lead',
    memberState: 'working',
    body: '请确认一下单测通过了没',
  });

  const withColon = parseDirectSwarmMemberMessage('＠Claude-Lead：直接修一下 cache', members);
  assert.deepEqual(withColon, {
    memberName: 'claude-lead',
    memberState: 'working',
    body: '直接修一下 cache',
  });

  // Coordinator, killed members, @all, multi-member mentions, and empty bodies fall back to Swarm send.
  assert.equal(parseDirectSwarmMemberMessage('@coordinator 总结一下', members), null);
  assert.equal(parseDirectSwarmMemberMessage('@minimax-ui 还在吗', members), null);
  assert.equal(parseDirectSwarmMemberMessage('@claude-lead 问下 @frontend-dev 进度', members), null);
  assert.equal(parseDirectSwarmMemberMessage('@claude-lead 同步给 @coordinator', members), null);
  assert.equal(parseDirectSwarmMemberMessage('@claude-lead 通知 @all', members), null);
  assert.equal(parseDirectSwarmMemberMessage('@claude-lead   ', members), null);
  assert.equal(parseDirectSwarmMemberMessage('请让 @claude-lead 看看', members), null);
});

test('resolveEffectiveContextLimit scales context percentages against active auto-compact threshold (e.g. 600K on 1M window)', () => {
  const scaled = resolveEffectiveContextLimit(1_048_576, { mode: 'window', window_tokens: 600_000 }, null);
  assert.deepEqual(scaled, {
    effectiveLimit: 600_000,
    modelWindow: 1_048_576,
    thresholdApplied: true,
  });

  const fromBreakdown = resolveEffectiveContextLimit(1_048_576, null, {
    enabled: true,
    threshold_tokens: 600_000,
    source: 'host',
  });
  assert.deepEqual(fromBreakdown, {
    effectiveLimit: 600_000,
    modelWindow: 1_048_576,
    thresholdApplied: true,
  });

  const disabled = resolveEffectiveContextLimit(1_048_576, { mode: 'off' }, {
    enabled: false,
    threshold_tokens: null,
    source: 'host',
  });
  assert.deepEqual(disabled, {
    effectiveLimit: 1_048_576,
    modelWindow: 1_048_576,
    thresholdApplied: false,
  });

  const defaultMode = resolveEffectiveContextLimit(200_000, { mode: 'default' }, {
    enabled: true,
    threshold_tokens: 180_000,
    source: 'native',
  });
  assert.equal(defaultMode.effectiveLimit, 200_000);
  assert.equal(defaultMode.thresholdApplied, false);

  const aboveWindow = resolveEffectiveContextLimit(200_000, { mode: 'window', window_tokens: 600_000 }, null);
  assert.equal(aboveWindow.effectiveLimit, 200_000);
  assert.equal(aboveWindow.thresholdApplied, false);
});

test('workbench status popover stays compact without horizontal overflow and syncs Swarm member mascots', () => {
  const dashboardSrc = readFileSync('packages/workbench/src/ui-dashboard.tsx', 'utf8');
  const dashboardCss = readFileSync('packages/workbench/src/styles-dashboard.css', 'utf8');
  const overviewSrc = readFileSync('packages/workbench/src/ui-overview-pane.tsx', 'utf8');
  const convoSrc = readFileSync('packages/workbench/src/ui-conversation.tsx', 'utf8');

  assert.match(dashboardSrc, /<DashboardContextSection derived=\{derived\} compactOnly \/>/);
  assert.match(dashboardSrc, /provider:\s*selectedSwarmMember\?\.provider\s*\?\?\s*provider/);
  assert.match(dashboardSrc, /model:\s*selectedSwarmMember\?\.model\s*\?\?\s*model/);
  assert.match(dashboardCss, /\.dashboard-swarm-strip\s*\{[\s\S]*grid-column:\s*1\s*\/\s*-1/);
  assert.match(dashboardCss, /\.dashboard-usage-popover\s*\{[\s\S]*overflow-x:\s*hidden/);
  assert.match(overviewSrc, /overview-swarm-strip/);
  assert.match(overviewSrc, /swarm_member_name/);
  assert.match(convoSrc, /className="chat-send chat-send-primary"[\s\S]*?iconOnly/);
  assert.match(convoSrc, /className="chat-send chat-send-alt"[\s\S]*?icon=\{activeSendBehavior === 'steer' \? 'send' : 'bolt'\}[\s\S]*?iconOnly/);
});
