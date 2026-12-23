import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  applyUsageLimitEvent,
  formatUsageLimitClock,
  formatUsageLimitCountdown,
  isUsageLimitSourceTurn,
  isUsageLimitTurnError,
  presentUsageLimitContinue,
  rememberUsageLimitState,
  resolveUsageLimitState,
  usageLimitAutoContinuePreference,
  usageLimitOverrides,
  usageLimitSidebarHint,
  usageLimitTickDelay,
  type ConversationUsageLimitContinueState,
} from '../packages/workbench/src/lib-usage-limit-continue.ts';

const T0 = new Date(2026, 11, 3, 10, 0, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;

function state(over: Partial<ConversationUsageLimitContinueState> = {}): ConversationUsageLimitContinueState {
  return {
    source_session_id: 'session-a',
    provider: 'claude',
    state: 'scheduled',
    window: 'session',
    resets_at: iso(T0 + 2 * HOUR),
    continue_at: iso(T0 + 2 * HOUR + 15_000),
    auto_continue_enabled: true,
    chain_count: 0,
    max_chain: 5,
    attempt_count: 0,
    max_attempts: 5,
    reason: null,
    error_message: "You've hit your session limit · resets 12pm",
    updated_at: iso(T0 - 1000),
    ...over,
  };
}

test('countdown text and tick cadence stay cheap and monotonic', () => {
  setLocale('zh-CN');
  assert.equal(formatUsageLimitCountdown(2 * HOUR + 15_000), '2 小时 00 分');
  assert.equal(formatUsageLimitCountdown(26 * HOUR), '1 天 2 小时');
  assert.equal(formatUsageLimitCountdown(75_000), '1 分 15 秒');
  assert.equal(formatUsageLimitCountdown(4_200), '5 秒');
  assert.equal(formatUsageLimitCountdown(-10), '0 秒');
  // Over an hour: tick on the next minute boundary only.
  assert.equal(usageLimitTickDelay(2 * HOUR + 15_000), 15_000);
  assert.equal(usageLimitTickDelay(2 * HOUR), 60_000);
  // Within the last hour: once per second, aligned to the second boundary.
  assert.equal(usageLimitTickDelay(90_000), 1000);
  assert.equal(usageLimitTickDelay(1_500), 500);
  assert.equal(usageLimitTickDelay(0), null);
  assert.equal(usageLimitTickDelay(-5), null);
  setLocale('en');
  assert.equal(formatUsageLimitCountdown(75_000), '1m 15s');
  assert.equal(formatUsageLimitCountdown(2 * HOUR + 5 * 60_000), '2h 05m');
  setLocale('zh-CN');
});

test('reset clock is relative to the local day', () => {
  setLocale('zh-CN');
  assert.equal(formatUsageLimitClock(iso(new Date(2026, 11, 3, 14, 5).getTime()), T0), '14:05');
  assert.equal(formatUsageLimitClock(iso(new Date(2026, 11, 4, 9, 0).getTime()), T0), '明天 09:00');
  assert.equal(formatUsageLimitClock(iso(new Date(2026, 11, 9, 9, 0).getTime()), T0), '12-09 09:00');
  assert.equal(formatUsageLimitClock(null, T0), '');
  assert.equal(formatUsageLimitClock('not a date', T0), '');
});

test('presentation covers every backend state and reason', () => {
  setLocale('zh-CN');
  const scheduled = presentUsageLimitContinue(state({ chain_count: 2 }), T0);
  assert.equal(scheduled.kind, 'scheduled');
  assert.equal(scheduled.tone, 'wait');
  assert.equal(scheduled.countdownTo, T0 + 2 * HOUR + 15_000);
  assert.equal(scheduled.canCancel, true);
  assert.equal(scheduled.confirmResume, false);
  assert.match(scheduled.title, /重置后自动继续/);
  assert.match(scheduled.body, /Continue where you left off\./);
  assert.match(scheduled.body, /12:00/);
  assert.deepEqual(scheduled.meta, ['Claude · 5 小时额度', '12:00 重置', '已自动继续 2/5 次']);

  assert.match(presentUsageLimitContinue(state({ reason: 'STILL_LIMITED' }), T0).title, /顺延/);
  assert.match(presentUsageLimitContinue(state({ reason: 'AWAITING_QUOTA_CHECK' }), T0).title, /核验/);

  // Locally past continue_at but backend has not published `ready` yet: no negative countdown.
  const due = presentUsageLimitContinue(state(), T0 + 3 * HOUR);
  assert.equal(due.kind, 'due');
  assert.equal(due.countdownTo, null);
  assert.equal(due.canCancel, true);

  const ready = presentUsageLimitContinue(state({ state: 'ready' }), T0);
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.canCancel, true);
  assert.match(ready.title, /即将自动继续/);

  const cancelled = presentUsageLimitContinue(state({ state: 'cancelled', reason: 'USER_CANCELLED' }), T0);
  assert.equal(cancelled.canCancel, false);
  assert.equal(cancelled.offerSettings, true);
  assert.equal(cancelled.countdownTo, null);

  const disabled = presentUsageLimitContinue(state({ state: 'manual_only', reason: 'DISABLED', continue_at: null }), T0);
  assert.equal(disabled.offerEnable, true);
  assert.equal(disabled.canCancel, false);
  assert.match(disabled.title, /自动继续已关闭/);

  const unknown = presentUsageLimitContinue(
    state({ state: 'manual_only', reason: 'UNKNOWN_RESET', resets_at: null, continue_at: null }),
    T0,
  );
  assert.match(unknown.title, /未获取到重置时间/);
  assert.match(unknown.body, /Claude/);
  assert.deepEqual(unknown.meta, ['Claude · 5 小时额度']);

  const overdue = presentUsageLimitContinue(
    state({ state: 'manual_only', reason: 'OVERDUE', resets_at: iso(T0 - 30 * HOUR), continue_at: null }),
    T0,
  );
  assert.match(overdue.title, /过期/);
  assert.ok(overdue.meta.some((chip) => chip.startsWith('已于')));

  for (const [reason, pattern, tone] of [
    ['CHAIN_LIMIT', /连续自动继续 5 次/, 'wait'],
    ['MAX_ATTEMPTS', /未能启动/, 'bad'],
    ['UNCONFIRMED_SEND', /未确认/, 'unknown'],
  ] as const) {
    const failed = presentUsageLimitContinue(state({ state: 'failed', reason, attempt_count: 5 }), T0);
    assert.equal(failed.kind, 'failed');
    assert.equal(failed.tone, tone);
    assert.equal(failed.confirmResume, true, reason);
    assert.equal(failed.canCancel, false);
    assert.match(failed.title, pattern);
  }
  assert.match(
    presentUsageLimitContinue(state({ state: 'failed', reason: 'MAX_ATTEMPTS', attempt_count: 5 }), T0).body,
    /5\/5/,
  );

  setLocale('en');
  assert.equal(
    presentUsageLimitContinue(state(), T0).title,
    'Usage limit reached — will continue after reset',
  );
  assert.deepEqual(presentUsageLimitContinue(state({ window: 'weekly_model' }), T0).meta.slice(0, 1), [
    'Claude · Weekly model limit',
  ]);
  setLocale('zh-CN');
});

test('live overrides: newer reading wins, stale cards never linger', () => {
  const snapshot = state();
  assert.equal(resolveUsageLimitState(snapshot, undefined, iso(T0)), snapshot);
  assert.equal(resolveUsageLimitState(null, undefined, iso(T0)), null);

  const cancelled = state({ state: 'cancelled', reason: 'USER_CANCELLED', updated_at: iso(T0 + 5000) });
  assert.equal(resolveUsageLimitState(snapshot, { state: cancelled, at: cancelled.updated_at }), cancelled);
  // A refetched snapshot evaluated later beats an older override.
  const fresh = state({ updated_at: iso(T0 + 9000) });
  assert.equal(resolveUsageLimitState(fresh, { state: cancelled, at: cancelled.updated_at }), fresh);
  // A `null` event (turn started) hides the card.
  assert.equal(resolveUsageLimitState(snapshot, { state: null, at: iso(T0 + 1000) }), null);
  // Snapshot without state: override applies only when newer than the conversation itself.
  assert.equal(resolveUsageLimitState(null, { state: cancelled, at: cancelled.updated_at }, iso(T0)), cancelled);
  assert.equal(resolveUsageLimitState(null, { state: cancelled, at: cancelled.updated_at }, iso(T0 + HOUR)), null);

  usageLimitOverrides.set({});
  assert.equal(applyUsageLimitEvent({ kind: 'conversation.updated', payload: {} }), false);
  assert.equal(
    applyUsageLimitEvent({
      kind: 'conversation.usage_limit_continue.updated',
      payload: { conversation_id: 'conv-1', state: cancelled },
      created_at: iso(T0 + 6000),
    }),
    true,
  );
  assert.equal(usageLimitOverrides.get()['conv-1']?.state, cancelled);
  // Older reading (e.g. a slow RPC response) cannot overwrite the newer event.
  rememberUsageLimitState('conv-1', snapshot, snapshot.updated_at);
  assert.equal(usageLimitOverrides.get()['conv-1']?.state, cancelled);
  applyUsageLimitEvent({
    kind: 'conversation.usage_limit_continue.updated',
    payload: { conversation_id: 'conv-1', state: null },
    created_at: iso(T0 + 7000),
  });
  assert.equal(usageLimitOverrides.get()['conv-1']?.state, null);
  // Malformed payloads are swallowed (handled, no throw, no refresh cascade).
  assert.equal(applyUsageLimitEvent({ kind: 'conversation.usage_limit_continue.updated', payload: null }), true);
  usageLimitOverrides.set({});
});

test('turn and preference helpers', () => {
  assert.equal(isUsageLimitTurnError({ code: 'CLAUDE_RATE_LIMITED' }), true);
  assert.equal(isUsageLimitTurnError({ code: 'CODEX_USAGE_LIMIT' }), true);
  for (const code of ['MINIMAX_RATE_LIMITED', 'ZCODE_RATE_LIMITED', 'PI_RATE_LIMITED'])
    assert.equal(isUsageLimitTurnError({ code }), true, code);
  assert.equal(isUsageLimitTurnError({ code: 'OTHER', usage_limit: { window: 'weekly' } }), true);
  assert.equal(isUsageLimitTurnError({ code: 'AUTH_REQUIRED' }), false);
  assert.equal(isUsageLimitTurnError(null), false);
  assert.equal(isUsageLimitSourceTurn(state(), { id: 'session-a' }), true);
  assert.equal(isUsageLimitSourceTurn(state(), { id: 'turn-x', session: { id: 'session-a' } }), true);
  assert.equal(isUsageLimitSourceTurn(state(), { id: 'session-b' }), false);
  assert.equal(isUsageLimitSourceTurn(null, { id: 'session-a' }), false);
  assert.equal(usageLimitAutoContinuePreference(undefined), true);
  assert.equal(usageLimitAutoContinuePreference({ locale: 'zh-CN' }), true);
  assert.equal(usageLimitAutoContinuePreference({ usage_limit_auto_continue: false }), false);
  setLocale('zh-CN');
  assert.equal(usageLimitSidebarHint(state(), T0)?.label, '12:00 自动继续');
  assert.equal(usageLimitSidebarHint(state({ state: 'ready' }), T0)?.label, '即将自动继续');
  assert.equal(usageLimitSidebarHint(state(), T0 + 3 * HOUR)?.label, '即将自动继续');
  assert.equal(usageLimitSidebarHint(state({ state: 'cancelled' }), T0), null);
  assert.equal(usageLimitSidebarHint(state({ state: 'manual_only', reason: 'DISABLED' }), T0), null);
  assert.equal(usageLimitSidebarHint(null, T0), null);
});

test('card renders each state with the right affordances (static markup)', async () => {
  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { UsageLimitContinueCard, UsageLimitTurnNotice } from ${JSON.stringify(src + '/ui-usage-limit-continue.tsx')};
        const noop = () => {};
        module.exports = {
          card: (state, now, extra = {}) => renderToStaticMarkup(
            <UsageLimitContinueCard state={state} now={now} settingsHref="#/system/preferences"
              onCancel={noop} onResume={noop} onEnable={noop} {...extra} />),
          notice: (props) => renderToStaticMarkup(<UsageLimitTurnNotice {...props} />),
        };
      `,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    logLevel: 'silent',
    loader: { '.css': 'empty', '.svg': 'empty', '.png': 'empty', '.jpg': 'empty', '.webp': 'empty', '.mp4': 'empty' },
  });
  const mod = { exports: {} } as { exports: any };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const { card, notice } = mod.exports as {
    card: (state: ConversationUsageLimitContinueState, now: number, extra?: Record<string, unknown>) => string;
    notice: (props: Record<string, unknown>) => string;
  };

  const scheduled = card(state({ chain_count: 1 }), T0);
  assert.match(scheduled, /data-kind="scheduled"/);
  assert.match(scheduled, /额度已用尽，重置后自动继续/);
  assert.match(scheduled, /usage-limit-card-countdown[^]*2 小时 00 分/);
  assert.match(scheduled, /取消自动继续/);
  assert.match(scheduled, /立即继续/);
  assert.doesNotMatch(scheduled, /开启自动继续/);
  // Raw error is present but collapsed, with a toggle wired by aria-controls.
  assert.match(scheduled, /aria-expanded="false"/);
  assert.match(scheduled, /<pre class="usage-limit-card-raw" id="[^"]+" hidden="">/);
  assert.match(scheduled, /已自动继续 1\/5 次/);
  // While waiting, "continue now" is secondary; cancel is quiet.
  assert.doesNotMatch(scheduled, /btn primary/);

  const expanded = card(state(), T0, { defaultExpanded: true });
  assert.match(expanded, /aria-expanded="true"/);
  assert.doesNotMatch(expanded, /hidden=""/);

  const due = card(state(), T0 + 3 * HOUR);
  assert.match(due, /data-kind="due"/);
  assert.doesNotMatch(due, /usage-limit-card-countdown/);

  const cancelled = card(state({ state: 'cancelled', reason: 'USER_CANCELLED', continue_at: null }), T0);
  assert.match(cancelled, /已取消本次自动继续/);
  assert.doesNotMatch(cancelled, /取消自动继续</);
  assert.match(cancelled, /href="#\/system\/preferences"/);
  assert.match(cancelled, /btn primary/);

  const disabled = card(state({ state: 'manual_only', reason: 'DISABLED', continue_at: null }), T0);
  assert.match(disabled, /开启自动继续/);
  assert.match(disabled, /立即继续/);

  const failed = card(state({ state: 'failed', reason: 'CHAIN_LIMIT', chain_count: 5 }), T0);
  assert.match(failed, /data-tone="wait"/);
  assert.match(failed, /已连续自动继续 5 次，已暂停/);
  assert.match(failed, /立即继续/);

  const busy = card(state(), T0, { busy: 'cancel' });
  assert.match(busy, /aria-busy="true"/);

  const noRaw = card(state({ error_message: null }), T0);
  assert.doesNotMatch(noRaw, /原始报错/);

  const error = {
    code: 'CLAUDE_RATE_LIMITED',
    message: 'Claude 模型服务达到用量或速率上限',
    usage_limit: { window: 'weekly', detail: "You've hit your limit" },
  };
  const docked = notice({ error, provider: 'claude', docked: true });
  assert.match(docked, /Claude 额度已用尽 · 每周额度/);
  assert.match(docked, /自动继续状态见输入框上方/);
  assert.doesNotMatch(docked, /You&#x27;ve hit your limit/);
  const history = notice({ error, provider: 'claude', docked: false });
  assert.match(history, /<details class="usage-limit-turn-raw">/);
  assert.match(history, /You&#x27;ve hit your limit/);
  assert.match(history, /Claude 模型服务达到用量或速率上限/);
});

test('ConversationDetail gives UsageLimitContinueDock and ConversationControls distinct sibling keys', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(path.resolve('packages/workbench/src/sessions/ConversationDetail.tsx'), 'utf8');
  const dockMatch = source.match(/<UsageLimitContinueDock\s+key=\{([^}]+)\}/);
  const controlsMatch = source.match(/<ConversationControls\s+key=\{([^}]+)\}/);
  assert.ok(dockMatch, 'expected UsageLimitContinueDock key');
  assert.ok(controlsMatch, 'expected ConversationControls key');
  assert.notEqual(
    dockMatch[1].trim(),
    controlsMatch[1].trim(),
    'UsageLimitContinueDock and ConversationControls are siblings and must not share the same React key',
  );
});

test('waiting for usage limit reset uses the sleeping (long_idle) avatar state for Claude and Antigravity', async () => {
  const { readFileSync } = await import('node:fs');
  const detailSource = readFileSync(path.resolve('packages/workbench/src/sessions/ConversationDetail.tsx'), 'utf8');
  assert.match(detailSource, /phase:\s*'waiting_usage_limit'[^]*?等待额度重置后继续/);
  assert.match(detailSource, /waiting_usage_limit:\s*'stale'/);

  const src = path.resolve('packages/workbench/src').replaceAll('\\', '/');
  const assetPlugin = {
    name: 'asset-paths',
    setup(pluginBuild: any) {
      pluginBuild.onLoad({ filter: /\.(mp4|jpg|webp|png|svg)$/ }, (args: { path: string }) => ({
        contents: `export default ${JSON.stringify(args.path.replaceAll('\\', '/'))};`,
        loader: 'js',
      }));
    },
  };
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { SoloAgentStrip } from ${JSON.stringify(src + '/ui-solo-agent-strip.tsx')};
        module.exports = {
          strip: (provider, name) => renderToStaticMarkup(
            <SoloAgentStrip
              profileId={provider + '-profile'}
              provider={provider}
              name={name}
              state="stale"
              activityPhase="waiting_usage_limit"
              activityLabel="等待额度重置后继续"
              activityTone="wait"
            />
          ),
        };
      `,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    jsx: 'automatic',
    logLevel: 'silent',
    loader: { '.css': 'empty' },
    plugins: [assetPlugin],
  });
  const mod = { exports: {} } as { exports: any };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
  const { strip } = mod.exports as { strip: (provider: string, name: string) => string };

  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  try {
    for (const [provider, name, expectedAsset] of [
      ['claude', 'Claude Code', /assets\/claude\/(?:session\/)?long-idle/],
      ['antigravity', 'Antigravity', /assets\/antigravity\/(?:session\/)?long-idle/],
    ] as const) {
      const html = strip(provider, name);
      assert.match(html, /data-state="stale"/);
      assert.match(html, /data-tone="wait"/);
      assert.match(html, /等待额度重置后继续/);
      assert.match(html, /data-clip="long_idle"/, `${provider} should render the sleeping long_idle clip`);
      assert.match(html, expectedAsset, `${provider} should reference its long-idle sleeping asset`);
    }
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});
