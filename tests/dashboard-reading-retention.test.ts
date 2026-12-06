import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DashboardSnapshot } from '../packages/contracts/src/dashboard.ts';
import { mergeDashboardReading, staleDashboardReading } from '../packages/workbench/src/lib-dashboard-reading.ts';
import { quotaSummary } from '../packages/workbench/src/lib-quota-presentation.ts';

function sample(provider: 'codex' | 'claude' | 'dsh' = 'dsh'): DashboardSnapshot {
  return { schema_version: 1, project_id: 'project', conversation_id: 'chat', team_conversation_id: null,
    session_id: 'turn', agent_profile_id: 'profile-' + provider, provider, model: 'model-a', context_continuity: 'native-a',
    revision: 1, members: [],
    context: { quality: 'reported', used_tokens: 18400, window_tokens: 1000000, used_percent: 1.84, observed_at: '2026-11-01T00:00:00Z', stale: false },
    speed: { quality: 'reported', tokens_per_second: 81.8, output_tokens: 818, duration_ms: 10000, phase: 'complete', basis: 'generation', observed_at: '2026-11-01T00:00:00Z', stale: false },
    quota: { status: 'available', windows: [{ id: 'daily', unit: 'percent', used_percent: 20 }, { id: 'weekly', unit: 'percent', used_percent: 40 }],
      source_identity: 'source-' + provider, account_identity: 'account-a', provider_label: provider, shared: false,
      observed_at: '2026-11-01T00:00:00Z', stale: false },
  };
}
function empty(value = sample()): DashboardSnapshot {
  return { ...value, context: { ...value.context, quality: 'unavailable', used_tokens: null, used_percent: null, window_tokens: null, reason: 'not_reported' },
    speed: { ...value.speed, quality: 'unavailable', tokens_per_second: null, output_tokens: null, duration_ms: null, phase: 'idle' },
    quota: { ...value.quota, status: 'unavailable', windows: [], reason: 'read_failed' } };
}

test('all providers keep previous samples through ordinary empty reads, then accept fresh zero values', () => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const before = sample(provider), unavailable = empty(before);
    const held = mergeDashboardReading(before, unavailable);
    assert.equal(held.context.used_tokens, 18400); assert.equal(held.speed.tokens_per_second, 81.8);
    assert.equal(held.quota.windows.length, 2);
    assert.ok(held.context.stale && held.speed.stale && held.quota.stale);
    assert.equal(staleDashboardReading(before).context.used_tokens, before.context.used_tokens);
    assert.equal(before.context.stale, false);
    const fresh = sample(provider);
    fresh.context = { ...fresh.context, used_tokens: 0, used_percent: 0 };
    fresh.speed = { ...fresh.speed, tokens_per_second: 0, output_tokens: 0, duration_ms: 0 };
    fresh.quota.windows = fresh.quota.windows.map(window => ({ ...window, used_percent: 100 }));
    const next = mergeDashboardReading(held, fresh);
    assert.equal(next.context.used_tokens, 0); assert.equal(next.speed.tokens_per_second, 0);
    assert.equal(quotaSummary(next.quota.windows).value, '0%');
    assert.equal(next.context.stale, false); assert.equal(next.speed.stale, false); assert.equal(next.quota.stale, false);
  }
});

test('compaction invalidates the old count while preserving capacity, quota and speed until a fresh reading arrives', () => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const before = sample(provider);
    for (const reason of ['compacting', 'compacted'] as const) {
      const unavailable = empty(before);
      unavailable.context.reason = reason;
      const held = mergeDashboardReading(before, unavailable);
      assert.equal(held.context.used_tokens, null);
      assert.equal(held.context.used_percent, null);
      assert.equal(held.context.window_tokens, 1000000);
      assert.equal(held.context.observed_at, null, 'pre-compaction time is not a post-compaction observation');
      assert.equal(held.context.quality, 'unavailable');
      assert.equal(held.speed.tokens_per_second, before.speed.tokens_per_second);
      assert.deepEqual(held.quota.windows, before.quota.windows);
      const gap = mergeDashboardReading(held, empty(before));
      assert.equal(gap.context.used_tokens, null, 'a later missing sample cannot resurrect the invalidated count');
      assert.equal(gap.context.reason, reason);
      for (const used_tokens of [9000, 0]) {
        const fresh = { ...sample(provider), session_id: 'compact-turn',
          context: { ...sample(provider).context, used_tokens, used_percent: used_tokens / 10000,
            observed_at: '2026-11-01T00:05:00Z' } };
        const next = mergeDashboardReading(gap, fresh);
        assert.equal(next.context.used_tokens, used_tokens);
        assert.equal(next.context.used_percent, used_tokens / 10000);
        assert.equal(next.context.reason, undefined);
        assert.equal(next.context.observed_at, fresh.context.observed_at);
        assert.equal(next.context.stale, false);
      }
      // Older Hosts sent their retained numeric reading with this stale marker.
      const legacy = { ...before, context: { ...before.context, reason, stale: true } };
      for (const previous of [undefined, before]) {
        const normalized = mergeDashboardReading(previous, legacy);
        assert.equal(normalized.context.used_tokens, null);
        assert.equal(normalized.context.used_percent, null);
      }
      const freshZero = { ...before, context: { ...before.context, used_tokens: 0, used_percent: 0, reason } };
      assert.equal(mergeDashboardReading(held, freshZero).context.used_tokens, 0, 'a valid fresh zero is never discarded');
    }
  }
});

test('partial valid counts and quota windows replace their fields while omitted readings remain marked old', () => {
  const before = sample(), incoming = empty();
  incoming.context = { ...incoming.context, quality: 'reported', used_tokens: 25000 };
  incoming.speed = { ...incoming.speed, quality: 'reported', tokens_per_second: 90 };
  incoming.quota.windows = [{ id: 'daily', unit: 'percent', used_percent: 25 }, { id: 'weekly', unit: 'percent', used_percent: null, remaining: null }];
  const merged = mergeDashboardReading(before, incoming);
  assert.equal(merged.context.used_tokens, 25000); assert.equal(merged.context.window_tokens, 1000000);
  assert.equal(merged.context.used_percent, null, 'derive the percent from the updated count instead of keeping 1.84%');
  assert.equal(merged.speed.tokens_per_second, 90); assert.equal(merged.speed.output_tokens, 818);
  assert.deepEqual(merged.quota.windows.map(window => window.used_percent), [25, 40]);
  assert.ok(merged.context.stale && merged.speed.stale && merged.quota.stale);
  const omitted = mergeDashboardReading(before, { ...incoming, quota: { ...incoming.quota, windows: [{ id: 'daily', unit: 'percent', remaining: 60 }] } });
  assert.deepEqual(omitted.quota.windows.map(window => window.id), ['daily', 'weekly']);
  assert.equal(omitted.quota.windows[0].used_percent, undefined, 'new remaining must not be overridden by an old used percent');
});

test('Codex never assigns previous model speed or a previous sample denominator to a new reading', () => {
  const before = sample('codex');
  before.speed.samples = [{ at: 1, output_tokens: 818, tokens_per_second: 81.8 }];
  const switched = mergeDashboardReading(before, { ...empty(before), model: 'model-b',
    context: { ...empty(before).context, reason: 'model_changed' },
    speed: { ...empty(before).speed, samples: undefined },
  });
  assert.equal(switched.speed.tokens_per_second, null);
  assert.equal(switched.speed.samples, undefined);

  const next = mergeDashboardReading(before, { ...before, speed: {
    ...before.speed, tokens_per_second: 90, output_tokens: null, duration_ms: null, samples: undefined,
  } });
  assert.equal(next.speed.tokens_per_second, 90);
  assert.equal(next.speed.duration_ms, null);
  assert.equal(next.speed.output_tokens, null);
  assert.equal(next.speed.samples, undefined);
});

test('paid-spend observations and disabled state supersede old balances without inventing a cap', () => {
  const before=sample('claude');
  before.quota.windows=[{id:'extra_usage',unit:'USD',used:2,remaining:8,limit:10,enabled:true}];
  const incoming=sample('claude');
  incoming.quota.windows=[{id:'extra_usage',unit:'USD',used:3,limit:null,enabled:true}];
  const merged=mergeDashboardReading(before,incoming);
  assert.deepEqual(merged.quota.windows[0],{id:'extra_usage',unit:'USD',used:3,limit:null,enabled:true,label:'额外付费用量',calendar_period:'month'});
  assert.equal(merged.quota.stale,false);
  const disabled=mergeDashboardReading(merged,{...incoming,quota:{...incoming.quota,windows:[{id:'extra_usage',unit:'USD',enabled:false}]}});
  assert.equal(disabled.quota.windows[0].enabled,false);
  assert.equal(disabled.quota.windows[0].remaining,undefined);
  assert.equal(disabled.quota.stale,false);
  const partialAfterDisabled=mergeDashboardReading(disabled,{...incoming,quota:{...incoming.quota,windows:[{id:'extra_usage',unit:'percent',used_percent:0}]}});
  assert.equal(partialAfterDisabled.quota.windows[0].enabled,false,'partial native reading keeps confirmed disabled state');
  const partialAfterEnabled=mergeDashboardReading(merged,{...incoming,quota:{...incoming.quota,windows:[{id:'extra_usage',unit:'percent',used_percent:30}]}});
  assert.equal(partialAfterEnabled.quota.windows[0].enabled,true,'partial native reading keeps confirmed enabled state');
});

test('old Fable quota identities are reconciled before frontend reading retention', () => {
  const before=sample('claude');
  before.quota.windows=[{id:'seven_day_overage_included',scope:'Overage',unit:'percent',used_percent:9,window_minutes:10080}];
  const incoming=sample('claude');
  incoming.quota.windows=[{id:'limit:weekly_scoped:e156db7845534515',scope:'Fable',unit:'percent',used_percent:20,window_minutes:10080}];
  const merged=mergeDashboardReading(before,incoming);
  assert.equal(merged.quota.windows.length,1);
  assert.equal(merged.quota.windows[0].id,'seven_day_fable');
  assert.equal(merged.quota.windows[0].used_percent,20);
  assert.equal(merged.quota.stale,false);
  assert.equal(before.quota.windows[0].id,'seven_day_overage_included','source snapshot is not mutated');
});

test('starting a new turn with no quota yet keeps account readings for Claude and DSH', () => {
  for (const provider of ['claude', 'dsh'] as const) {
    const before = { ...sample(provider), session_id: null };
    const incoming = empty(sample(provider));
    incoming.session_id = 'first-running-turn';
    incoming.quota = { ...incoming.quota, reason: 'not_reported', refreshing: false, source_identity: null, account_identity: null };
    const waiting = mergeDashboardReading(before, incoming);
    assert.deepEqual(waiting.quota.windows, before.quota.windows);
    assert.equal(waiting.quota.stale, true);
    const refreshed = sample(provider);
    refreshed.quota.windows = refreshed.quota.windows.map(window => ({ ...window, used_percent: 0 }));
    const next = mergeDashboardReading(waiting, refreshed);
    assert.equal(quotaSummary(next.quota.windows).value, '100%');
    assert.equal(next.quota.stale, false);
  }
});

test('only confirmed Codex modes without quota discard the old subscription reading', () => {
  for (const provider of ['codex', 'claude', 'dsh'] as const) {
    const before = sample(provider);
    for (const reason of ['unsupported_auth', 'unsupported_provider'] as const) {
      const incoming = empty(before);
      incoming.quota.reason = reason;
      // A generic unavailable reader cannot establish API/custom authentication.
      assert.equal(mergeDashboardReading(before, incoming).quota.windows.length, 2);
      incoming.quota.unsupported_confirmed = true;
      const next = mergeDashboardReading(before, incoming);
      assert.equal(next.quota.windows.length, provider === 'codex' ? 0 : 2);
      assert.equal(next.context.used_tokens, before.context.used_tokens);
    }
    for (const reason of ['not_reported', 'read_failed', 'auth_required', 'node_disconnected'] as const) {
      const incoming = empty(before);
      incoming.quota.reason = reason;
      assert.equal(mergeDashboardReading(before, incoming).quota.windows.length, 2);
    }
  }
});

test('old model then absent metadata then another model never combines old capacity with the new model', () => {
  const before = sample();
  const missing = mergeDashboardReading(before, { ...empty(), model: null, context_continuity: null });
  assert.equal(missing.model, 'model-a'); assert.equal(missing.context.used_tokens, 18400);
  const switching = mergeDashboardReading(missing, { ...empty(), model: 'model-b' });
  assert.equal(switching.context.used_tokens, 18400); assert.equal(switching.context.stale, true);
  assert.equal(switching.metric_sources?.context.model, 'model-a');
  const valid = { ...empty(), model: 'model-b', context: { ...empty().context, quality: 'reported' as const, used_tokens: 1000 } };
  const replaced = mergeDashboardReading(switching, valid);
  assert.equal(replaced.context.used_tokens, 1000);
  assert.equal(replaced.context.window_tokens, null, 'a fresh model-b reading cannot inherit model-a capacity');
  assert.equal(replaced.metric_sources?.context.model, 'model-b');
});

test('confirmed context/provider/profile changes isolate metrics, while quota identity changes only reset quota', () => {
  const before = sample();
  for (const patch of [
    { context_continuity: 'native-b', session_id: 'new-turn' },
    { session_id: 'new-turn', context_continuity: null },
    { provider: 'claude' as const, agent_profile_id: 'other-profile' },
    { agent_profile_id: 'other-profile' },
    { conversation_id: 'another-chat' },
  ]) {
    const next = mergeDashboardReading(before, { ...empty(), ...patch });
    assert.equal(next.context.used_tokens, null); assert.equal(next.speed.tokens_per_second, null);
  }
  const changedQuota = mergeDashboardReading(before, { ...empty(), quota: { ...empty().quota, source_identity: 'new-source', account_identity: 'new-account' } });
  assert.equal(changedQuota.context.used_tokens, 18400); assert.equal(changedQuota.speed.tokens_per_second, 81.8);
  assert.deepEqual(changedQuota.quota.windows, []);
  const absentSource = mergeDashboardReading(before, { ...empty(), quota: { ...empty().quota, source_identity: null, account_identity: null } });
  assert.equal(absentSource.quota.source_identity, before.quota.source_identity);
  assert.equal(absentSource.quota.windows.length, 2);
  const otherAccount = mergeDashboardReading(absentSource, { ...empty(), quota: { ...empty().quota, account_identity: 'different' } });
  assert.deepEqual(otherAccount.quota.windows, []);
});
