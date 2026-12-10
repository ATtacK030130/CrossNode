import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import {
  parseAntigravityQuotaOutput,
  readAntigravityQuota,
} from '../packages/agent-host/src/quota-antigravity.ts';
import {
  classifyClaudeUsageError,
  claudeAccountKey,
  projectClaudeQuota,
} from '../packages/agent-host/src/quota-native.ts';
import { runtimeControlRequest } from '../packages/agent-host/src/runtime-control.ts';
import {
  catalogProfileSchema,
  type CatalogProfile,
} from '../packages/agent-host/src/model-catalog.ts';
import {
  unavailableQuota,
  type QuotaReaderResult,
} from '../packages/agent-host/src/quota-reader-contract.ts';
import type { RuntimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import {
  DurableRuntimeJournal,
  durableLeaseDigest,
} from '../packages/agent-host/src/durable-runtime.ts';
import type {
  DashboardSnapshot,
  DashboardUpdate,
} from '../packages/contracts/src/dashboard.ts';
import { DashboardQuotas } from '../packages/coordinator/src/dashboard-quota.ts';
import { remoteDurableIdleRetireScript } from '../packages/coordinator/src/remote-durable-retirement.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';

const baseRuntime: RuntimeSettings = {
  web_search: 'disabled',
  environment_keys: [],
};

function emptySnapshot(
  provider: DashboardUpdate['provider'],
  profileId: string,
  projectId = 'proj-test',
): DashboardSnapshot {
  return {
    schema_version: 1,
    project_id: projectId,
    conversation_id: `conv-${profileId}`,
    team_conversation_id: null,
    session_id: null,
    agent_profile_id: profileId,
    provider,
    model: null,
    revision: 0,
    members: [],
    context: {
      used_tokens: null,
      window_tokens: null,
      used_percent: null,
      quality: 'unavailable',
      observed_at: null,
      stale: false,
    },
    speed: {
      tokens_per_second: null,
      output_tokens: null,
      duration_ms: null,
      quality: 'unavailable',
      phase: 'idle',
      basis: 'generation',
      observed_at: null,
      stale: false,
    },
    quota: {
      status: 'unavailable',
      windows: [],
      reason: 'not_reported',
      observed_at: null,
      stale: false,
      shared: false,
    },
  };
}

function registerSessionProfile(
  db: DatabaseSync,
  sessionId: string,
  projectId: string,
  profile: CatalogProfile,
) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY,project_id TEXT,provider TEXT,node_id TEXT,agent_profile_json TEXT)',
  );
  const {
    provider,
    node_id,
    executable,
    executable_args,
    native_config,
    model_provider,
    environment_keys,
    dsh,
  } = profile;
  db.prepare('INSERT OR REPLACE INTO agent_sessions VALUES(?,?,?,?,?)').run(
    sessionId,
    projectId,
    provider,
    node_id,
    JSON.stringify({
      profile_id: profile.id,
      provider,
      node_id,
      executable,
      executable_args,
      node_runtime_hash: null,
      runtime: { native_config, model_provider, environment_keys, dsh },
    }),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function timedUnavailable(
  provider: QuotaReaderResult['update']['provider'],
  reason: NonNullable<QuotaReaderResult['update']['quota']['reason']>,
  nowMs: number,
  retryAfterMs?: number,
): QuotaReaderResult {
  const base = unavailableQuota(provider, reason);
  return {
    ...base,
    ...(retryAfterMs !== undefined ? { retry_after_ms: retryAfterMs } : {}),
    update: {
      ...base.update,
      observed_at: new Date(nowMs).toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Antigravity JSON `/usage` parsing & guardrails
// ---------------------------------------------------------------------------

test('parseAntigravityQuotaOutput parses agy 1.5.15 JSON /usage envelope with 0.1% precision, disabled skip, epoch sentinel filter, and fake full-window countdown filter', () => {
  const observedAt = '2026-12-01T10:00:00.000Z';
  const envelope = {
    status: 'SUCCESS',
    num_turns: 0,
    conversation_id: '',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            id: 'gemini',
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini_5h',
                name: '5-hour window',
                window: '5h',
                remaining_fraction: 0.5074123,
                reset_time: '2026-12-01T14:30:00Z',
                disabled: false,
              },
              {
                id: 'gemini_weekly',
                name: 'Weekly window',
                window: 'weekly',
                remaining_fraction: 0.25,
                reset_time: '1970-01-01T00:00:00Z',
                disabled: false,
              },
              {
                id: 'gemini_disabled',
                name: 'Disabled bucket',
                window: 'daily',
                remaining_fraction: 0.1,
                reset_time: '2026-12-02T00:00:00Z',
                disabled: true,
              },
            ],
          },
          {
            id: '3p',
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p_5h_plus',
                name: '5-hour window',
                window: '5h',
                remaining_fraction: 1,
                // now + 300m + 45s (within ±60s fake full-window countdown window)
                reset_time: '2026-12-01T15:00:45Z',
                disabled: false,
              },
              {
                id: '3p_5h_minus',
                name: '5-hour window',
                window: '5h',
                remaining_fraction: 1,
                // now + 300m - 45s (within ±60s fake full-window countdown window)
                reset_time: '2026-12-01T14:59:15Z',
                disabled: false,
              },
              {
                id: '3p_weekly',
                name: 'Weekly window',
                window: 'weekly',
                remaining_fraction: 0,
                reset_time: '2026-12-05T10:00:00Z',
                disabled: false,
              },
            ],
          },
        ],
      },
    },
  };

  const parsed = parseAntigravityQuotaOutput(JSON.stringify(envelope), '', 0, observedAt);
  assert.equal(parsed.model_called, false);
  assert.equal(parsed.source, 'antigravity_cli_quota');
  assert.equal(parsed.update.provider, 'antigravity');
  assert.equal(parsed.update.observed_at, observedAt);
  assert.equal(parsed.update.quota.status, 'available');
  assert.equal(parsed.update.quota.provider_label, 'Antigravity');

  const windows = parsed.update.quota.windows;
  assert.equal(windows.length, 5, 'disabled bucket must be omitted');
  assert.equal(
    windows.find((w) => w.id === 'gemini_disabled'),
    undefined,
  );

  // 1 - 0.5074123 = 0.4925877 -> 49.3% (retains 0.1% precision instead of truncating to 49%)
  const primary = windows.find((w) => w.id === 'five_hour');
  assert.ok(primary);
  assert.equal(primary.scope, 'Gemini Models');
  assert.equal(primary.used_percent, 49.3);
  assert.equal(primary.window_minutes, 300);
  assert.equal(primary.resets_at, '2026-12-01T14:30:00.000Z');
  assert.equal(primary.limited, undefined);

  // 1970-01-01T00:00:00Z sentinel is filtered out
  const geminiWeekly = windows.find((w) => w.id === 'gemini_weekly');
  assert.ok(geminiWeekly);
  assert.equal(geminiWeekly.used_percent, 75);
  assert.equal(geminiWeekly.window_minutes, 10080);
  assert.equal(geminiWeekly.resets_at, undefined);

  // Full-window fake countdowns (remaining_fraction === 1 && reset_time ≈ now + 300m ± 60s) are filtered
  for (const id of ['3p_5h_plus', '3p_5h_minus']) {
    const win = windows.find((w) => w.id === id);
    assert.ok(win, `expected ${id}`);
    assert.equal(win.used_percent, 0);
    assert.equal(win.window_minutes, 300);
    assert.equal(win.resets_at, undefined, `${id} fake countdown must be stripped`);
  }

  // Exhausted bucket marks limited: true and preserves valid future reset
  const thirdPartyWeekly = windows.find((w) => w.id === '3p_weekly');
  assert.ok(thirdPartyWeekly);
  assert.equal(thirdPartyWeekly.used_percent, 100);
  assert.equal(thirdPartyWeekly.limited, true);
  assert.equal(thirdPartyWeekly.resets_at, '2026-12-05T10:00:00.000Z');
});

test('readAntigravityQuota trips billing circuit breaker on num_turns > 0 or non-empty conversation_id and short-circuits repeat runs', async (t: TestContext) => {
  // Pure parser guard checks
  const turnParsed = parseAntigravityQuotaOutput(
    JSON.stringify({ status: 'SUCCESS', num_turns: 1, text: 'accidental billable turn' }),
    '',
    0,
  );
  assert.equal(turnParsed.update.quota.status, 'unavailable');
  assert.equal(turnParsed.update.quota.reason, 'unsupported_provider');
  assert.equal(turnParsed.model_called, false);

  const convParsed = parseAntigravityQuotaOutput(
    JSON.stringify({ status: 'SUCCESS', num_turns: 0, conversation_id: 'conv-xyz-1', text: 'billable' }),
    '',
    0,
  );
  assert.equal(convParsed.update.quota.status, 'unavailable');
  assert.equal(convParsed.update.quota.reason, 'unsupported_provider');
  assert.equal(convParsed.model_called, false);

  // Process-level circuit breaker via fake scripts + invocation counter files
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-cb-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const makeFakeScript = async (name: string, payload: Record<string, unknown>) => {
    const scriptPath = path.join(root, `${name}.mjs`);
    const countPath = path.join(root, `${name}.count`);
    await fs.writeFile(
      scriptPath,
      [
        "import fs from 'node:fs';",
        `const countPath = ${JSON.stringify(countPath)};`,
        "const prev = fs.existsSync(countPath) ? Number(fs.readFileSync(countPath, 'utf8').trim() || '0') : 0;",
        'fs.writeFileSync(countPath, String(prev + 1));',
        `console.log(${JSON.stringify(JSON.stringify(payload))});`,
      ].join('\n'),
    );
    return { scriptPath, countPath };
  };

  // Case 1: num_turns > 0
  const turnFixture = await makeFakeScript('fake-agy-num-turns', {
    status: 'SUCCESS',
    num_turns: 1,
    text: 'Model answered /usage as a prompt',
  });
  const firstTurn = await readAntigravityQuota({
    executable: process.execPath,
    executable_args: [turnFixture.scriptPath],
    runtime: baseRuntime,
  });
  assert.equal(firstTurn.update.quota.status, 'unavailable');
  assert.equal(firstTurn.update.quota.reason, 'unsupported_provider');
  assert.equal(firstTurn.model_called, false);
  assert.equal((await fs.readFile(turnFixture.countPath, 'utf8')).trim(), '1');

  const secondTurn = await readAntigravityQuota({
    executable: process.execPath,
    executable_args: [turnFixture.scriptPath],
    runtime: baseRuntime,
  });
  assert.equal(secondTurn.update.quota.status, 'unavailable');
  assert.equal(secondTurn.update.quota.reason, 'unsupported_provider');
  assert.equal(secondTurn.model_called, false);
  assert.equal(
    (await fs.readFile(turnFixture.countPath, 'utf8')).trim(),
    '1',
    'second probe must short-circuit without spawning the script again',
  );

  // Case 2: non-empty conversation_id even when num_turns === 0
  const convFixture = await makeFakeScript('fake-agy-conv-id', {
    status: 'SUCCESS',
    num_turns: 0,
    conversation_id: 'conv-billing-guard-99',
  });
  const firstConv = await readAntigravityQuota({
    executable: process.execPath,
    executable_args: [convFixture.scriptPath],
    runtime: baseRuntime,
  });
  assert.equal(firstConv.update.quota.reason, 'unsupported_provider');
  assert.equal((await fs.readFile(convFixture.countPath, 'utf8')).trim(), '1');

  const secondConv = await readAntigravityQuota({
    executable: process.execPath,
    executable_args: [convFixture.scriptPath],
    runtime: baseRuntime,
  });
  assert.equal(secondConv.update.quota.reason, 'unsupported_provider');
  assert.equal(
    (await fs.readFile(convFixture.countPath, 'utf8')).trim(),
    '1',
    'conversation_id circuit breaker must also short-circuit repeat probes',
  );
});

test('parseAntigravityQuotaOutput classifies structured AGY_ERROR payloads accurately', () => {
  const cases: Array<{
    name: string;
    payload: Record<string, unknown>;
    expectedStatus: 'unavailable' | 'error';
    expectedReason: 'auth_required' | 'permission_required' | 'rate_limited' | 'read_failed';
  }> = [
    {
      name: '401 / UNAUTHENTICATED -> auth_required',
      payload: { code: 'UNAUTHENTICATED', status_code: 401, message: 'Session expired' },
      expectedStatus: 'unavailable',
      expectedReason: 'auth_required',
    },
    {
      name: 'numeric 401 -> auth_required',
      payload: { http_status: 401 },
      expectedStatus: 'unavailable',
      expectedReason: 'auth_required',
    },
    {
      name: '403 / PERMISSION_DENIED -> permission_required',
      payload: { code: 'PERMISSION_DENIED', status_code: 403, message: 'Forbidden' },
      expectedStatus: 'unavailable',
      expectedReason: 'permission_required',
    },
    {
      name: 'numeric 403 -> permission_required',
      payload: { status_code: 403 },
      expectedStatus: 'unavailable',
      expectedReason: 'permission_required',
    },
    {
      name: '429 / RESOURCE_EXHAUSTED -> rate_limited',
      payload: { code: 'RESOURCE_EXHAUSTED', status_code: 429, message: 'Too many requests' },
      expectedStatus: 'error',
      expectedReason: 'rate_limited',
    },
    {
      name: 'numeric 429 -> rate_limited',
      payload: { status_code: 429 },
      expectedStatus: 'error',
      expectedReason: 'rate_limited',
    },
    {
      name: '500 -> read_failed',
      payload: { code: 'INTERNAL', status_code: 500, message: 'Backend crash' },
      expectedStatus: 'error',
      expectedReason: 'read_failed',
    },
  ];

  for (const item of cases) {
    const line = `AGY_ERROR:${JSON.stringify(item.payload)}`;
    const fromStderr = parseAntigravityQuotaOutput('', line, 1);
    assert.equal(fromStderr.update.quota.status, item.expectedStatus, `${item.name} (stderr status)`);
    assert.equal(fromStderr.update.quota.reason, item.expectedReason, `${item.name} (stderr reason)`);
    assert.equal(fromStderr.model_called, false);

    const fromStdout = parseAntigravityQuotaOutput(line, '', 1);
    assert.equal(fromStdout.update.quota.status, item.expectedStatus, `${item.name} (stdout status)`);
    assert.equal(fromStdout.update.quota.reason, item.expectedReason, `${item.name} (stdout reason)`);
  }
});

// ---------------------------------------------------------------------------
// 2. Claude quota new features
// ---------------------------------------------------------------------------

test('projectClaudeQuota converts structured Anthropic spend object, rejects cross-currency mismatches, and classifyClaudeUsageError maps closed reasons', () => {
  const projected = projectClaudeQuota({
    spend: {
      enabled: true,
      used: { amount_minor: 1250, currency: 'USD', exponent: 2 },
      limit: { amount_minor: 5000, currency: 'USD', exponent: 2 },
    },
  });
  assert.equal(projected.status, 'available');
  assert.equal(projected.windows.length, 1);
  const spendWindow = projected.windows[0]!;
  assert.equal(spendWindow.id, 'extra_usage');
  assert.equal(spendWindow.unit, 'USD');
  assert.equal(spendWindow.used, 12.5);
  assert.equal(spendWindow.limit, 50);
  assert.equal(spendWindow.remaining, 37.5);
  assert.equal(spendWindow.used_percent, 25);
  assert.equal(spendWindow.enabled, true);
  assert.equal(spendWindow.limited, false);
  assert.equal(spendWindow.calendar_period, 'month');

  // Cross-currency spend must be rejected without fabricating figures
  const mismatched = projectClaudeQuota({
    spend: {
      enabled: true,
      used: { amount_minor: 1250, currency: 'USD', exponent: 2 },
      limit: { amount_minor: 5000, currency: 'CNY', exponent: 2 },
    },
  });
  assert.equal(mismatched.status, 'unavailable');
  assert.equal(mismatched.reason, 'not_reported');
  assert.deepEqual(mismatched.windows, []);

  // classifyClaudeUsageError closed error mapping
  assert.deepEqual(classifyClaudeUsageError('HTTP 429 Too Many Requests'), {
    status: 'error',
    reason: 'rate_limited',
    windows: [],
  });
  assert.deepEqual(classifyClaudeUsageError({ message: 'rate limit exceeded' }), {
    status: 'error',
    reason: 'rate_limited',
    windows: [],
  });
  assert.deepEqual(classifyClaudeUsageError('401 unauthenticated: not logged in'), {
    status: 'unavailable',
    reason: 'auth_required',
    windows: [],
  });
  assert.deepEqual(classifyClaudeUsageError({ message: '403 permission denied: missing scope' }), {
    status: 'unavailable',
    reason: 'permission_required',
    windows: [],
  });
  assert.equal(classifyClaudeUsageError('ECONNRESET'), null);
  assert.equal(classifyClaudeUsageError(''), null);
});

test('claudeAccountKey returns opaque claude:<64hex> identity without leaking email or organization plaintext', () => {
  const email = 'Alice.Confidential@SecretCorp.example';
  const organization = 'SecretCorp Engineering Org';
  const accountUuid = 'acct-uuid-9911';
  const organizationUuid = 'org-uuid-8822';

  const key = claudeAccountKey({
    accountUuid,
    organizationUuid,
    email,
    organization,
    apiProvider: 'firstParty',
  });
  assert.ok(key);
  assert.match(key, /^claude:[0-9a-f]{64}$/);
  for (const secret of [
    'alice',
    'confidential',
    'secretcorp',
    'engineering',
    accountUuid,
    organizationUuid,
  ]) {
    assert.ok(
      !key.toLowerCase().includes(secret),
      `account key must not contain raw identity substring "${secret}"`,
    );
  }

  // Canonicalizes snake_case keys and email casing to the exact same digest
  const equivalent = claudeAccountKey({
    account_uuid: accountUuid,
    organization_uuid: organizationUuid,
    email: email.toLowerCase(),
    organization,
    api_provider: 'firstParty',
  });
  assert.equal(equivalent, key);

  // Distinct account produces distinct hash; missing identifiers yield undefined
  const other = claudeAccountKey({ email: 'bob@example.com' });
  assert.ok(other && other !== key);
  assert.equal(claudeAccountKey({ apiProvider: 'firstParty' }), undefined);
  assert.equal(claudeAccountKey({}), undefined);
  assert.equal(claudeAccountKey(null), undefined);

  const quotaWithKey = projectClaudeQuota({ five_hour: { utilization: 15 } }, key);
  assert.equal(quotaWithKey.account_key, key);
});

test('DashboardQuotas.observeNative syncs five_hour-only rate_limit_event, clears rate_limited error, keeps unexpired seven_day & extra_usage, and triggers onSharedQuotaUpdated', async (t: TestContext) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-observe-'));
  const db = new DatabaseSync(':memory:');
  let now = Date.parse('2026-12-01T10:00:00.000Z');
  let readerCalls = 0;

  const claudeProfile = catalogProfileSchema.parse({
    id: 'claude-main',
    name: 'Claude',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    native_config: { kind: 'claude', config_dir: path.join(root, 'claude-cfg') },
  });
  registerSessionProfile(db, 'claude-bg-session', 'proj-claude', claudeProfile);

  const notifications: Array<{ projectId: string; receivedAt: string }> = [];
  let nextResult: QuotaReaderResult = {
    source: 'claude_sdk_usage',
    model_called: false,
    update: {
      version: 1,
      provider: 'claude',
      observed_at: new Date(now).toISOString(),
      quota: {
        status: 'available',
        provider_label: 'Claude',
        windows: [
          {
            id: 'five_hour',
            label: '5小时额度',
            unit: 'percent',
            used_percent: 30,
            window_minutes: 300,
            resets_at: '2026-12-01T15:00:00.000Z',
          },
          {
            id: 'seven_day',
            label: '每周额度',
            unit: 'percent',
            used_percent: 62,
            window_minutes: 10080,
            resets_at: '2026-12-07T10:00:00.000Z',
          },
          {
            id: 'extra_usage',
            label: '额外付费用量',
            unit: 'USD',
            used: 12.5,
            limit: 50,
            remaining: 37.5,
            used_percent: 25,
            enabled: true,
            calendar_period: 'month',
          },
        ],
      },
    },
  };

  const service = new DashboardQuotas(
    db,
    {} as Nodes,
    async () => {
      readerCalls++;
      return nextResult;
    },
    () => now,
    {
      onSharedQuotaUpdated(projectId, receivedAt) {
        notifications.push({ projectId, receivedAt });
      },
    },
  );
  t.after(async () => {
    await service.close();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  // 1. Seed shared cache with 5h + 7d + extra_usage.
  const seeded = await service.get(claudeProfile, emptySnapshot('claude', 'claude-main', 'proj-claude'), true);
  assert.equal(seeded.quota.status, 'available');
  assert.equal(readerCalls, 1);

  // 2. Manual refresh (after Claude's 60s manual cooldown) hits 429 rate_limited (retains old windows under error status).
  now += 61_000;
  nextResult = timedUnavailable('claude', 'rate_limited', now, 120_000);
  const limited = await service.get(claudeProfile, emptySnapshot('claude', 'claude-main', 'proj-claude'), true);
  assert.equal(limited.quota.status, 'error');
  assert.equal(limited.quota.reason, 'rate_limited');
  assert.equal(readerCalls, 2);

  // 3. Background session pushes a fresh five_hour-only rate_limit_event while still inside 429 cooldown.
  now += 30_000;
  const receivedAt = new Date(now).toISOString();
  const liveEvent: DashboardUpdate = {
    version: 1,
    provider: 'claude',
    observed_at: receivedAt,
    quota: {
      status: 'available',
      provider_label: 'Claude',
      windows: [
        {
          id: 'five_hour',
          label: '5小时额度',
          unit: 'percent',
          used_percent: 45,
          window_minutes: 300,
          resets_at: '2026-12-01T15:00:00.000Z',
        },
      ],
    },
  };
  // Finished explicit reads also notify every reading project; isolate the live-event notice.
  assert.ok(notifications.every((notice) => notice.projectId === 'proj-claude'));
  notifications.length = 0;
  const changed = await service.observeNative('claude-bg-session', liveEvent, receivedAt);
  assert.equal(changed, true);
  assert.deepEqual(notifications, [{ projectId: 'proj-claude', receivedAt }]);

  // 4. Shared cache reflects fresh five_hour, clears rate_limited, preserves seven_day & extra_usage.
  const synced = await service.get(claudeProfile, emptySnapshot('claude', 'claude-main', 'proj-claude'));
  assert.equal(readerCalls, 2, 'complete synced cache serves immediately without re-polling reader');
  assert.equal(synced.quota.status, 'available');
  assert.equal(synced.quota.reason, undefined);

  const fiveHour = synced.quota.windows.find((w) => w.id === 'five_hour');
  const sevenDay = synced.quota.windows.find((w) => w.id === 'seven_day');
  const extraUsage = synced.quota.windows.find((w) => w.id === 'extra_usage');
  assert.equal(fiveHour?.used_percent, 45);
  assert.equal(sevenDay?.used_percent, 62);
  assert.equal(sevenDay?.resets_at, '2026-12-07T10:00:00.000Z');
  assert.equal(extraUsage?.unit, 'USD');
  assert.equal(extraUsage?.used, 12.5);
  assert.equal(extraUsage?.limit, 50);
  assert.equal(extraUsage?.remaining, 37.5);
});

test('Claude auth_required enforces 1-hour cooldown on automatic reads and lifts immediately when observeNative delivers valid live quota', async (t: TestContext) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-cooldown-'));
  const db = new DatabaseSync(':memory:');
  const t0 = Date.parse('2026-12-01T10:00:00.000Z');
  let now = t0;
  let readerCalls = 0;

  const claudeProfile = catalogProfileSchema.parse({
    id: 'claude-auth',
    name: 'Claude Auth',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    native_config: { kind: 'claude', config_dir: path.join(root, 'claude-auth-cfg') },
  });
  registerSessionProfile(db, 'claude-auth-session', 'proj-auth', claudeProfile);

  const secondReadStarted = deferred<void>();
  let returnRecovered = false;
  const service = new DashboardQuotas(
    db,
    {} as Nodes,
    async () => {
      readerCalls++;
      if (!returnRecovered) {
        return timedUnavailable('claude', 'auth_required', now);
      }
      secondReadStarted.resolve();
      return {
        source: 'claude_sdk_usage',
        model_called: false,
        update: {
          version: 1,
          provider: 'claude',
          observed_at: new Date(now).toISOString(),
          quota: {
            status: 'available',
            provider_label: 'Claude',
            windows: [
              {
                id: 'five_hour',
                unit: 'percent',
                used_percent: 18,
                window_minutes: 300,
                resets_at: '2026-12-01T15:30:00.000Z',
              },
              {
                id: 'seven_day',
                unit: 'percent',
                used_percent: 41,
                window_minutes: 10080,
                resets_at: '2026-12-07T10:00:00.000Z',
              },
            ],
          },
        },
      };
    },
    () => now,
  );
  t.after(async () => {
    await service.close();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  // 1. Initial check returns auth_required -> sets 60-minute cooldown.
  const initial = await service.get(claudeProfile, emptySnapshot('claude', 'claude-auth', 'proj-auth'), true);
  assert.equal(initial.quota.status, 'unavailable');
  assert.equal(initial.quota.reason, 'auth_required');
  assert.equal(readerCalls, 1);

  // 2. Automatic reads at +30m and +59m59s stay suppressed by the 1-hour cooldown.
  now = t0 + 30 * 60_000;
  await service.get(claudeProfile, emptySnapshot('claude', 'claude-auth', 'proj-auth'));
  assert.equal(readerCalls, 1);

  now = t0 + 60 * 60_000 - 1_000;
  await service.get(claudeProfile, emptySnapshot('claude', 'claude-auth', 'proj-auth'));
  assert.equal(readerCalls, 1);

  // 3. Valid live five_hour quota arrives via observeNative -> lifts cooldown immediately (entry.next = 0).
  returnRecovered = true;
  const observedAt = new Date(now).toISOString();
  const changed = await service.observeNative(
    'claude-auth-session',
    {
      version: 1,
      provider: 'claude',
      observed_at: observedAt,
      quota: {
        status: 'available',
        provider_label: 'Claude',
        windows: [
          {
            id: 'five_hour',
            unit: 'percent',
            used_percent: 18,
            window_minutes: 300,
            resets_at: '2026-12-01T15:30:00.000Z',
          },
        ],
      },
    },
    observedAt,
  );
  assert.equal(changed, true);

  // 4. Still inside the original 60m window (+59m59s), automatic get immediately calls reader to backfill full quota.
  const triggering = await service.get(claudeProfile, emptySnapshot('claude', 'claude-auth', 'proj-auth'));
  assert.equal(triggering.quota.status, 'available');
  assert.equal(triggering.quota.refreshing, true);
  await secondReadStarted.promise;
  await new Promise((r) => setImmediate(r));
  assert.equal(readerCalls, 2);

  const recovered = await service.get(claudeProfile, emptySnapshot('claude', 'claude-auth', 'proj-auth'));
  assert.equal(recovered.quota.status, 'available');
  assert.equal(recovered.quota.reason, undefined);
  assert.equal(recovered.quota.windows.find((w) => w.id === 'five_hour')?.used_percent, 18);
  assert.equal(recovered.quota.windows.find((w) => w.id === 'seven_day')?.used_percent, 41);
});

// ---------------------------------------------------------------------------
// 3. Antigravity independent serial queue isolation
// ---------------------------------------------------------------------------

test('DashboardQuotas strictly serializes concurrent refreshes across distinct Antigravity profiles (maxConcurrent === 1)', async (t: TestContext) => {
  const db = new DatabaseSync(':memory:');
  const now = Date.parse('2026-12-01T10:00:00.000Z');

  const agyA = catalogProfileSchema.parse({
    id: 'agy-a',
    name: 'Antigravity A',
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    native_config: { kind: 'antigravity', app_data_dir: 'agy-serial-a' },
  });
  const agyB = catalogProfileSchema.parse({
    id: 'agy-b',
    name: 'Antigravity B',
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    native_config: { kind: 'antigravity', app_data_dir: 'agy-serial-b' },
  });

  let active = 0;
  let maxConcurrent = 0;
  const started: string[] = [];
  const entered = [deferred<void>(), deferred<void>()];
  const gates = [deferred<void>(), deferred<void>()];

  const service = new DashboardQuotas(
    db,
    {} as Nodes,
    async (profile) => {
      const idx = started.length;
      started.push(profile.id ?? 'unknown');
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      entered[idx]?.resolve();
      await gates[idx]?.promise;
      active--;
      return {
        source: 'antigravity_cli_quota',
        model_called: false,
        update: {
          version: 1,
          provider: 'antigravity',
          observed_at: new Date(now).toISOString(),
          quota: {
            status: 'available',
            provider_label: 'Antigravity',
            windows: [
              {
                id: 'five_hour',
                scope: 'Gemini Models',
                unit: 'percent',
                used_percent: profile.id === 'agy-a' ? 11 : 22,
                window_minutes: 300,
              },
            ],
          },
        },
      };
    },
    () => now,
  );
  t.after(async () => {
    for (const gate of gates) gate.resolve();
    await service.close();
    db.close();
  });

  const pA = service.get(agyA, emptySnapshot('antigravity', 'agy-a'), true);
  const pB = service.get(agyB, emptySnapshot('antigravity', 'agy-b'), true);

  await entered[0]!.promise;
  // Give the second concurrent get() plenty of event-loop turns to finish key() and enter refresh().
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(active, 1);
  assert.equal(maxConcurrent, 1);
  assert.equal(started.length, 1, 'second Antigravity profile must wait behind the serial queue');

  gates[0]!.resolve();
  await entered[1]!.promise;
  assert.equal(active, 1);
  assert.equal(maxConcurrent, 1);
  assert.equal(started.length, 2);

  gates[1]!.resolve();
  const [snapA, snapB] = await Promise.all([pA, pB]);
  assert.equal(maxConcurrent, 1);
  assert.equal(active, 0);
  assert.equal(snapA.quota.windows[0]?.used_percent, 11);
  assert.equal(snapB.quota.windows[0]?.used_percent, 22);
});

test('a hanging Antigravity refresh does not consume non-Antigravity concurrency slots for 4 Claude/Codex refreshes', async (t: TestContext) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-queue-iso-'));
  const db = new DatabaseSync(':memory:');
  const now = Date.parse('2026-12-01T10:00:00.000Z');

  const agySlow = catalogProfileSchema.parse({
    id: 'agy-slow',
    name: 'Antigravity Slow',
    provider: 'antigravity',
    node_id: 'local',
    executable: process.execPath,
    native_config: { kind: 'antigravity', app_data_dir: 'agy-slow-iso' },
  });
  const nonAgyProfiles: CatalogProfile[] = [
    catalogProfileSchema.parse({
      id: 'claude-1',
      name: 'Claude 1',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
      native_config: { kind: 'claude', config_dir: path.join(root, 'claude-1') },
    }),
    catalogProfileSchema.parse({
      id: 'claude-2',
      name: 'Claude 2',
      provider: 'claude',
      node_id: 'local',
      executable: process.execPath,
      native_config: { kind: 'claude', config_dir: path.join(root, 'claude-2') },
    }),
    catalogProfileSchema.parse({
      id: 'codex-1',
      name: 'Codex 1',
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      native_config: { kind: 'codex', home: path.join(root, 'codex-1') },
    }),
    catalogProfileSchema.parse({
      id: 'codex-2',
      name: 'Codex 2',
      provider: 'codex',
      node_id: 'local',
      executable: process.execPath,
      native_config: { kind: 'codex', home: path.join(root, 'codex-2') },
    }),
  ];
  const fifthNonAgy = catalogProfileSchema.parse({
    id: 'codex-3',
    name: 'Codex 3',
    provider: 'codex',
    node_id: 'local',
    executable: process.execPath,
    native_config: { kind: 'codex', home: path.join(root, 'codex-3') },
  });

  const agyEntered = deferred<void>();
  const agyRelease = deferred<void>();
  let agyActive = 0;
  let agyFinished = false;

  const nonAgyEntered = new Map<string, ReturnType<typeof deferred<void>>>();
  const nonAgyRelease = deferred<void>();
  for (const p of nonAgyProfiles) nonAgyEntered.set(p.id!, deferred<void>());
  let nonAgyActive = 0;
  let nonAgyMaxConcurrent = 0;
  let fifthStarted = false;

  const service = new DashboardQuotas(
    db,
    {} as Nodes,
    async (profile) => {
      if (profile.provider === 'antigravity') {
        agyActive++;
        agyEntered.resolve();
        await agyRelease.promise;
        agyActive--;
        agyFinished = true;
      } else {
        if (profile.id === 'codex-3') fifthStarted = true;
        nonAgyActive++;
        nonAgyMaxConcurrent = Math.max(nonAgyMaxConcurrent, nonAgyActive);
        nonAgyEntered.get(profile.id!)?.resolve();
        await nonAgyRelease.promise;
        nonAgyActive--;
      }
      return {
        source: 'fixture',
        model_called: false,
        update: {
          version: 1,
          provider: profile.provider,
          observed_at: new Date(now).toISOString(),
          quota: {
            status: 'available',
            windows: [{ id: 'five_hour', unit: 'percent', used_percent: 10, window_minutes: 300 }],
          },
        },
      };
    },
    () => now,
  );
  t.after(async () => {
    agyRelease.resolve();
    nonAgyRelease.resolve();
    await service.close();
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  // Start slow hanging Antigravity refresh first.
  const slowSnap = await service.get(agySlow, emptySnapshot('antigravity', 'agy-slow'));
  assert.equal(slowSnap.quota.refreshing, true);
  await agyEntered.promise;
  assert.equal(agyActive, 1);

  // Trigger all 4 Claude/Codex automatic refreshes concurrently while Antigravity is still hanging.
  await Promise.all(
    nonAgyProfiles.map((p) => service.get(p, emptySnapshot(p.provider, p.id!))),
  );
  await Promise.all([...nonAgyEntered.values()].map((d) => d.promise));

  assert.equal(agyFinished, false, 'Antigravity refresh must still be pending');
  assert.equal(agyActive, 1);
  assert.equal(nonAgyActive, 4, 'all 4 Claude/Codex refreshes must run concurrently alongside Antigravity');
  assert.equal(nonAgyMaxConcurrent, 4);

  // A 5th non-Antigravity automatic refresh respects the 4-slot cap independently of Antigravity.
  await service.get(fifthNonAgy, emptySnapshot('codex', 'codex-3'));
  assert.equal(fifthStarted, false);

  nonAgyRelease.resolve();
  agyRelease.resolve();
});

// ---------------------------------------------------------------------------
// 4. Resident control protocol & remote durable idle retirement whitelist
// ---------------------------------------------------------------------------

test('runtimeControlRequest accepts action quota_read with empty text and rejects non-empty text or expected_native_session_id', () => {
  const valid = {
    lease: 'a'.repeat(48),
    session_id: 'turn-1',
    id: 'quota-read-1',
    text: '',
    action: 'quota_read' as const,
    expires_at: Date.now() + 5000,
    sequence: 1,
  };

  assert.equal(runtimeControlRequest.safeParse(valid).success, true);
  assert.equal(
    runtimeControlRequest.safeParse({ ...valid, text: 'read usage' }).success,
    false,
    'quota_read must reject non-empty text',
  );
  assert.equal(
    runtimeControlRequest.safeParse({ ...valid, expected_native_session_id: 'native-1' }).success,
    false,
    'quota_read must reject expected_native_session_id',
  );
  assert.equal(
    runtimeControlRequest.safeParse({ ...valid, native_id: 'sub-1' }).success,
    false,
    'quota_read must reject stop_subagent fields',
  );
  assert.equal(
    runtimeControlRequest.safeParse({ ...valid, server_name: 'mcp-1' }).success,
    false,
    'quota_read must reject MCP server_name',
  );
});

test('remoteDurableIdleRetireScript whitelists crossnode.runtime.quota_read in readonlyReply', (t: TestContext) => {
  // Static check: readonlyReply list includes 'crossnode.runtime.quota_read'
  const match = remoteDurableIdleRetireScript.match(/const\s+readonlyReply\s*=\s*\[([^\]]+)\]/);
  assert.ok(match, 'expected readonlyReply array in remoteDurableIdleRetireScript');
  assert.ok(
    match[1]!.includes("'crossnode.runtime.quota_read'"),
    'readonlyReply must include crossnode.runtime.quota_read',
  );

  // Behavioral check: a settled runtime with a post-done quota_read reply still retires cleanly
  const directory = fsSync.mkdtempSync(path.join(os.tmpdir(), 'crossnode-retire-quota-'));
  const lease = 'b'.repeat(48);
  const digest = durableLeaseDigest(lease);
  const sessionId = 'session-settled';
  const journal = new DurableRuntimeJournal(directory, lease);
  const cursor = journal.append({
    type: 'crossnode.runtime.done',
    id: sessionId,
    status: 'completed',
    reusable: true,
    model_started: true,
  });
  const writeJson = (name: string, data: unknown) =>
    fsSync.writeFileSync(path.join(directory, name), JSON.stringify(data), { mode: 0o600 });
  writeJson('runtime-bootstrap.json', {
    protocol_version: 3,
    durable: true,
    parent_stdin: false,
    control_lease: lease,
    runtime_directory: directory,
    command_file: path.join(directory, 'runtime-command-' + lease + '.json'),
  });
  writeJson('runtime-durable-owner.json', {
    version: 1,
    state: 'running',
    lease_sha256: digest,
    pid: 4242,
    start_ticks: '777',
    boot_id: 'fixture-boot',
  });
  t.after(() => {
    journal.close();
    fsSync.rmSync(directory, { recursive: true, force: true });
  });

  journal.append({
    type: 'crossnode.runtime.quota_read',
    lease,
    session_id: sessionId,
    id: 'quota-query-1',
    result: null,
  });

  const fields = Array(20).fill('0');
  fields[0] = 'S';
  fields[19] = '777';
  const uid = fsSync.statSync(directory).uid;
  const io = {
    ...fsSync,
    lstatSync(file: fsSync.PathLike) {
      const s = fsSync.lstatSync(file);
      return Object.assign(Object.create(Object.getPrototypeOf(s)), s, {
        mode: s.isDirectory() ? 0o40700 : 0o100600,
        uid,
      });
    },
    statSync(file: fsSync.PathLike) {
      if (String(file) === '/proc/4242') return { uid };
      return fsSync.statSync(file);
    },
    readFileSync(file: fsSync.PathOrFileDescriptor, ...args: unknown[]) {
      if (String(file) === '/proc/4242/stat') return '4242 (node) ' + fields.join(' ');
      if (String(file) === '/proc/sys/kernel/random/boot_id') return 'fixture-boot\n';
      return (fsSync.readFileSync as (...params: unknown[]) => unknown)(file, ...args);
    },
  };

  const payload = {
    runtime_directory: directory,
    lease_sha256: digest,
    session_id: sessionId,
    cursor: { seq: cursor.seq, offset: cursor.offset },
  };
  let output = '';
  vm.runInNewContext(remoteDurableIdleRetireScript, {
    require: (name: string) =>
      name === 'fs' ? io : name === 'path' ? path : name === 'crypto' ? crypto : {},
    process: {
      platform: 'linux',
      argv: ['node', Buffer.from(JSON.stringify(payload)).toString('base64')],
      getuid: () => uid,
    },
    Buffer,
    console: {
      log: (text: string) => {
        output += text;
      },
    },
  });

  assert.deepEqual(JSON.parse(output), { ok: true, state: 'stop_published' });
  assert.equal(
    fsSync.existsSync(path.join(directory, 'runtime-close-' + digest.slice(0, 32) + '.json')),
    true,
  );
});

test('DashboardQuotas.observeNative clamps skewed remote node clocks so live rate_limit_event is never dropped after manual check', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE dashboard_quota_sources (
      binding TEXT PRIMARY KEY,
      result_json TEXT NOT NULL,
      checked_at INTEGER NOT NULL,
      next_at INTEGER NOT NULL
    );
    CREATE TABLE agent_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      node_id TEXT NOT NULL,
      agent_profile_json TEXT NOT NULL
    );
  `);

  let now = Date.parse('2026-12-03T04:00:00.000Z');
  const profile: CatalogProfile = {
    id: 'agent-claude-clock',
    name: 'Claude Clock Test',
    provider: 'claude',
    node_id: 'local',
    executable: '/usr/bin/claude',
    executable_args: [],
    model: 'sonnet',
    environment_keys: [],
    web_search: 'disabled',
  };
  db.prepare('INSERT INTO agent_sessions VALUES(?,?,?,?,?)').run(
    'session-clock-1',
    'project-clock',
    'claude',
    'local',
    JSON.stringify({
      profile_id: profile.id,
      provider: profile.provider,
      node_id: profile.node_id,
      executable: profile.executable,
      executable_args: profile.executable_args,
      node_runtime_hash: null,
      runtime: {
        model: profile.model,
        environment_keys: [],
        web_search: 'disabled',
      },
    }),
  );

  const service = new DashboardQuotas(
    db,
    {} as Nodes,
    async () => ({
      source: 'claude_cli_usage',
      model_called: false,
      update: {
        version: 1,
        provider: 'claude',
        observed_at: new Date(now).toISOString(),
        quota: {
          status: 'available',
          provider_label: 'Claude',
          windows: [
            {
              id: 'five_hour',
              unit: 'percent',
              used_percent: 45,
              resets_at: '2026-12-03T08:00:00.000Z',
              window_minutes: 300,
            },
            {
              id: 'seven_day',
              unit: 'percent',
              used_percent: 39,
              resets_at: '2026-12-10T02:00:00.000Z',
              window_minutes: 10080,
            },
          ],
        },
      },
    }),
    () => now,
  );
  t.after(async () => {
    await service.close();
  });

  const baseSnapshot: DashboardSnapshot = {
    schema_version: 1,
    project_id: 'project-clock',
    conversation_id: 'chat-clock',
    team_conversation_id: null,
    session_id: 'session-clock-1',
    agent_profile_id: profile.id ?? 'agent-claude-clock',
    provider: 'claude',
    model: null,
    revision: 0,
    members: [],
    context: {
      quality: 'unavailable',
      used_tokens: null,
      window_tokens: null,
      used_percent: null,
      observed_at: null,
      stale: false,
    },
    speed: {
      quality: 'unavailable',
      tokens_per_second: null,
      output_tokens: null,
      duration_ms: null,
      phase: 'idle',
      basis: 'generation',
      observed_at: null,
      stale: false,
    },
    quota: {
      status: 'unavailable',
      windows: [],
      observed_at: null,
      stale: false,
      shared: false,
    },
  };

  // Manual check sets entry.checked = 04:00:00Z with 5h=45%.
  const initial = await service.get(profile, baseSnapshot, true);
  assert.equal(initial.quota.windows.find((w) => w.id === 'five_hour')?.used_percent, 45);

  // 5 seconds later on coordinator clock (04:00:05Z), a live event arrives from a remote node whose
  // wall clock lags by 15 seconds (observed_at = 03:59:50Z < entry.checked). Must NOT be dropped!
  now += 5_000;
  const accepted = await service.observeNative(
    'session-clock-1',
    {
      version: 1,
      provider: 'claude',
      observed_at: new Date(now - 15_000).toISOString(),
      quota: {
        status: 'available',
        provider_label: 'Claude',
        windows: [
          {
            id: 'five_hour',
            unit: 'percent',
            used_percent: 48,
            resets_at: '2026-12-03T08:00:00.000Z',
            window_minutes: 300,
          },
        ],
      },
    },
    new Date(now).toISOString(),
  );
  assert.equal(accepted, true);
  const afterLag = await service.get(profile, baseSnapshot, false);
  assert.equal(afterLag.quota.windows.find((w) => w.id === 'five_hour')?.used_percent, 48);
  assert.equal(afterLag.quota.windows.find((w) => w.id === 'seven_day')?.used_percent, 39);
  assert.equal(afterLag.quota.observed_at, new Date(now).toISOString());

  // 5 seconds later (04:00:10Z), a remote clock leading by +120s must be clamped to receipt time so
  // it does not freeze subsequent events into the future.
  now += 5_000;
  const acceptedAhead = await service.observeNative(
    'session-clock-1',
    {
      version: 1,
      provider: 'claude',
      observed_at: new Date(now + 120_000).toISOString(),
      quota: {
        status: 'available',
        provider_label: 'Claude',
        windows: [
          {
            id: 'five_hour',
            unit: 'percent',
            used_percent: 51,
            resets_at: '2026-12-03T08:00:00.000Z',
            window_minutes: 300,
          },
        ],
      },
    },
    new Date(now).toISOString(),
  );
  assert.equal(acceptedAhead, true);
  const afterAhead = await service.get(profile, baseSnapshot, false);
  assert.equal(afterAhead.quota.windows.find((w) => w.id === 'five_hour')?.used_percent, 51);
  assert.equal(afterAhead.quota.observed_at, new Date(now).toISOString());
});

test('DashboardQuotas replaces Antigravity windows authoritatively and strips legacy duplicate weekly rows on reload', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE dashboard_quota_sources (
      binding TEXT PRIMARY KEY,
      result_json TEXT NOT NULL,
      checked_at INTEGER NOT NULL,
      next_at INTEGER NOT NULL
    );
  `);

  let now = Date.parse('2026-12-03T06:00:00.000Z');
  const agProfile: CatalogProfile = {
    id: 'agent-ag-dedupe',
    name: 'Antigravity Dedupe',
    provider: 'antigravity',
    node_id: 'local',
    executable: 'C:\\tools\\agy.exe',
    executable_args: [],
    model: 'gemini-4-neon',
    environment_keys: [],
    web_search: 'disabled',
  };
  let phase: 'legacy' | 'json' = 'legacy';
  const makeService = () =>
    new DashboardQuotas(
      db,
      {} as Nodes,
      async () => ({
        source: 'antigravity_cli_quota',
        model_called: false,
        update: {
          version: 1,
          provider: 'antigravity',
          observed_at: new Date(now).toISOString(),
          quota: {
            status: 'available',
            provider_label: 'Antigravity',
            windows:
              phase === 'legacy'
                ? [
                    {
                      id: 'gemini_models_weekly_limit_remaining',
                      label: 'Weekly Limit Remaining',
                      scope: 'Gemini Models',
                      unit: 'percent',
                      used_percent: 1,
                      resets_at: '2026-12-09T08:20:21.000Z',
                      window_minutes: 10080,
                    },
                    {
                      id: 'five_hour',
                      label: 'Five Hour Limit Remaining',
                      scope: 'Gemini Models',
                      unit: 'percent',
                      used_percent: 2,
                      resets_at: '2026-12-03T10:28:58.000Z',
                      window_minutes: 300,
                    },
                  ]
                : [
                    {
                      id: 'gemini_weekly',
                      label: 'Weekly Limit Remaining',
                      scope: 'Gemini Models',
                      unit: 'percent',
                      used_percent: 0.6,
                      resets_at: '2026-12-10T05:28:58.000Z',
                      window_minutes: 10080,
                    },
                    {
                      id: 'five_hour',
                      label: 'Five Hour Limit Remaining',
                      scope: 'Gemini Models',
                      unit: 'percent',
                      used_percent: 2.5,
                      resets_at: '2026-12-03T10:28:58.000Z',
                      window_minutes: 300,
                    },
                  ],
          },
        },
      }),
      () => now,
    );

  const baseSnapshot: DashboardSnapshot = {
    schema_version: 1,
    project_id: 'project-ag',
    conversation_id: 'chat-ag',
    team_conversation_id: null,
    session_id: null,
    agent_profile_id: agProfile.id ?? 'agent-ag-dedupe',
    provider: 'antigravity',
    model: null,
    revision: 0,
    members: [],
    context: {
      quality: 'unavailable',
      used_tokens: null,
      window_tokens: null,
      used_percent: null,
      observed_at: null,
      stale: false,
    },
    speed: {
      quality: 'unavailable',
      tokens_per_second: null,
      output_tokens: null,
      duration_ms: null,
      phase: 'idle',
      basis: 'generation',
      observed_at: null,
      stale: false,
    },
    quota: {
      status: 'unavailable',
      windows: [],
      observed_at: null,
      stale: false,
      shared: false,
    },
  };

  const service = makeService();
  t.after(async () => {
    await service.close();
  });

  // 1. Seed legacy plain-text ID (`gemini_models_weekly_limit_remaining`).
  await service.get(agProfile, baseSnapshot, true);
  // 2. Refresh with new structured JSON ID (`gemini_weekly`). Legacy ID must NOT linger alongside it!
  now += 10_000;
  phase = 'json';
  const afterJson = await service.get(agProfile, baseSnapshot, true);
  const weeklyWindows = afterJson.quota.windows.filter((w) => w.window_minutes === 10080);
  assert.equal(weeklyWindows.length, 1);
  assert.equal(weeklyWindows[0]?.id, 'gemini_weekly');
  assert.equal(weeklyWindows[0]?.used_percent, 0.6);

  // 3. Even if an already-polluted SQLite row has both IDs, reloading strips the legacy duplicate immediately.
  const row = db.prepare('SELECT binding, result_json FROM dashboard_quota_sources LIMIT 1').get() as {
    binding: string;
    result_json: string;
  };
  const polluted = JSON.parse(row.result_json);
  polluted.update.quota.windows.push({
    id: 'gemini_models_weekly_limit_remaining',
    label: 'Weekly Limit Remaining',
    scope: 'Gemini Models',
    unit: 'percent',
    used_percent: 1,
    resets_at: '2026-12-09T08:20:21.000Z',
    window_minutes: 10080,
  });
  db.prepare('UPDATE dashboard_quota_sources SET result_json=? WHERE binding=?').run(
    JSON.stringify(polluted),
    row.binding,
  );

  const reloaded = makeService();
  t.after(async () => {
    await reloaded.close();
  });
  const afterReload = await reloaded.get(agProfile, baseSnapshot, false);
  const reloadedWeekly = afterReload.quota.windows.filter((w) => w.window_minutes === 10080);
  assert.equal(reloadedWeekly.length, 1);
  assert.equal(reloadedWeekly[0]?.id, 'gemini_weekly');
});
