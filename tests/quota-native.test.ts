import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  readNativeQuota,
  nativeQuotaInputSchema,
  projectClaudeQuota,
} from '../packages/agent-host/src/quota-native.ts';

async function fixture(t: { after(fn: () => Promise<void>): void }, source: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-quota-'));
  const executable = path.join(directory, 'fixture.mjs');
  await fs.writeFile(executable, source);
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-native-quota-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    directory,
    executable,
    input: { executable: process.execPath, executable_args: [executable] },
    environment: { ...process.env, HOME: directory, USERPROFILE: directory },
  };
}

const codex = (
  account = "{type:'chatgpt',email:'private@example.invalid',accessToken:'do-not-export'}",
  limits = "{rateLimits:{limitId:'codex',primary:{usedPercent:22,windowDurationMins:300,resetsAt:1800000000}}}",
  requiresOpenaiAuth = true,
) => `
import {createInterface} from 'node:readline';import assert from 'node:assert/strict';
const send=value=>console.log(JSON.stringify(value));
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);assert.ok(['initialize','initialized','account/read','account/rateLimits/read'].includes(m.method));
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='account/read'){assert.equal(m.params.refreshToken,false);send({id:m.id,result:{requiresOpenaiAuth:${requiresOpenaiAuth},account:${account}}});}
 if(m.method==='account/rateLimits/read')send({id:m.id,result:${limits}});
});`;

test('standalone Codex quota uses only initialize/account requests and emits only numerical data', async (t) => {
  const f = await fixture(t, codex());
  const value = await readNativeQuota({ ...f.input, provider: 'codex' });
  assert.equal(value.model_called, false);
  assert.equal(value.source, 'codex_app_server');
  assert.equal(value.update.quota?.status, 'available');
  assert.equal(value.update.quota?.windows[0].used_percent, 22);
  assert.equal(value.update.context, undefined);
  assert.equal(value.update.native_session_id, undefined);
  assert.doesNotMatch(JSON.stringify(value), /private@example|do-not-export/);
  assert.equal(
    nativeQuotaInputSchema.safeParse({ provider: 'codex', executable: 'codex' }).success,
    true,
  );
});

test('standalone Codex distinguishes API authentication and a missing login without querying subscription usage', async (t) => {
  for (const [account, reason] of [
    ["{type:'apiKey'}", 'unsupported_auth'],
    ['null', 'auth_required'],
  ] as const) {
    const f = await fixture(
      t,
      codex(account, "(()=>{throw new Error('must not query rate limits')})()"),
    );
    const value = await readNativeQuota({ ...f.input, provider: 'codex' });
    assert.equal(value.update.quota?.reason, reason);
    assert.deepEqual(value.update.quota?.windows, []);
  }
});

test('Codex custom channels are labelled as unsupported instead of reading unrelated ChatGPT quota', async (t) => {
  const f = await fixture(
    t,
    codex("{type:'apiKey'}", "(()=>{throw new Error('must not query rate limits')})()", false),
  );
  const value = await readNativeQuota({ ...f.input, provider: 'codex' });
  assert.equal(value.update.quota?.status, 'unavailable');
  assert.equal(value.update.quota?.reason, 'unsupported_provider');
  assert.equal(value.update.quota?.provider_label, 'Codex · 自定义渠道');
  assert.deepEqual(value.update.quota?.windows, []);
});

test(
  'standalone quota timeout kills its owned reader process tree without waiting for model output',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(
      t,
      `import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';
const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore',process.stdout,process.stderr],windowsHide:true});
writeFileSync(new URL('./child.pid',import.meta.url),String(child.pid));setInterval(()=>{},1000);`,
    );
    const start = performance.now();
    const value = await readNativeQuota({ ...f.input, provider: 'codex', timeout_ms: 1000 });
    assert.equal(value.update.quota?.status, 'error');
    assert.ok(performance.now() - start < 5000);
    const child = Number(await fs.readFile(path.join(f.directory, 'child.pid'), 'utf8'));
    assert.throws(() => process.kill(child, 0), { code: 'ESRCH' });
  },
);

test('Claude cache is read without a model prompt and retains the original observation timestamp', async (t) => {
  const f = await fixture(
    t,
    `import assert from 'node:assert/strict';assert.deepEqual(process.argv.slice(2),['auth','status']);console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',configDirectory:process.env.USERPROFILE+'/.claude',email:'private@example.invalid'}));`,
  );
  const observed = Date.now() - 1000;
  await fs.mkdir(path.join(f.directory, '.local/share/remote-console'), { recursive: true });
  await fs.writeFile(
    path.join(f.directory, '.local/share/remote-console/claude-quota.json'),
    JSON.stringify({
      version: 1,
      observedAt: observed / 1000,
      rate_limits: {
        five_hour: { used_percentage: 0, resets_at: (Date.now() + 60000) / 1000 },
        seven_day: { used_percentage: 31, resets_at: (Date.now() + 3600000) / 1000 },
      },
      private_field: 'must-not-export',
    }),
  );
  const value = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
    environment: f.environment,
  });
  assert.equal(value.source, 'claude_statusline_cache');
  assert.equal(value.update.observed_at, new Date(observed).toISOString());
  assert.equal(value.update.quota?.windows[0].used_percent, 0);
  assert.equal(value.update.quota?.windows.length, 2);
  assert.doesNotMatch(JSON.stringify(value), /private@example|must-not-export/);
});

test('Claude does not reuse stale or API-account statusline quota', async (t) => {
  for (const mode of ['claude.ai', 'api_key']) {
    const f = await fixture(
      t,
      `console.log(JSON.stringify({loggedIn:true,authMethod:${JSON.stringify(mode)}}));`,
    );
    await fs.mkdir(path.join(f.directory, '.local/share/remote-console'), { recursive: true });
    await fs.writeFile(
      path.join(f.directory, '.local/share/remote-console/claude-quota.json'),
      JSON.stringify({
        version: 1,
        observedAt: (Date.now() - 400000) / 1000,
        rate_limits: {
          five_hour: { used_percentage: 10, resets_at: (Date.now() + 600000) / 1000 },
        },
      }),
    );
    const value = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
      environment: f.environment,
    });
    assert.equal(value.update.quota?.status, 'unavailable');
    assert.equal(
      value.update.quota?.reason,
      mode === 'api_key' ? 'unsupported_auth' : 'not_reported',
    );
    assert.deepEqual(value.update.quota?.windows, []);
  }
});

test('Claude aliases collapse by bucket even when reset data or projections disagree', () => {
  const quota = projectClaudeQuota({
    five_hour: { utilization: 10, resets_at: '2026-12-01T01:00:00Z' },
    seven_day: { utilization: 30, resets_at: null },
    limits: [
      {kind:'session',percent:20,resets_at:null,scope:{model:null,unused:{}}},
      {kind:'weekly_all',percent:40,resets_at:'2026-12-07T00:00:00Z'},
      {kind:'session',percent:21,resets_at:'2026-12-01T02:00:00Z',scope:{}},
      {kind:'session',percent:99,scope:['malformed-scope']},
    ],
  });
  assert.deepEqual(quota.windows.map(window => window.id), ['five_hour','seven_day']);
  assert.deepEqual(quota.windows.map(window => window.used_percent), [21,40]);
  assert.equal(quota.windows[0].resets_at,'2026-12-01T02:00:00.000Z');
  assert.equal(projectClaudeQuota({five_hour:{utilization:0},limits:[{kind:'session',percent:0}]}).windows.length,1);
});

test('Claude preserves genuinely scoped windows and canonicalizes only equivalent identities', () => {
  const quota = projectClaudeQuota({
    five_hour:{utilization:0},
    limits:[
      {kind:'session',percent:12,scope:{model:{id:'model-a',display_name:'Model A'},product:'cli'}},
      {kind:'session',percent:18,scope:{product:'cli',model:{display_name:'Renamed Model A',id:'model-a'}}},
      {kind:'session',percent:12,scope:{model:{id:'model-b',display_name:'Model B'},product:'cli'}},
      {kind:'weekly_scoped',percent:60,scope:{model:{id:'model-a',display_name:'Model A'}}},
    ],
  });
  assert.equal(quota.windows.length,4);
  assert.equal(quota.windows[0].id,'five_hour');
  assert.deepEqual(quota.windows.map(window=>window.used_percent),[0,18,12,60]);
  assert.equal(quota.windows[1].label,'Renamed Model A · 5小时额度');
  assert.equal(quota.windows[2].label,'Model B · 5小时额度');
  assert.equal(quota.windows[3].label,'Model A · 每周额度');
  assert.equal(quota.windows[0].scope,undefined);
  assert.equal(quota.windows[1].scope,'Renamed Model A');
  assert.equal(quota.windows[3].scope,'Model A');
});

test('Claude Fable legacy and structured windows share identity independently of readings', () => {
  const quota = projectClaudeQuota({
    seven_day_overage_included: {utilization: 9, resets_at: '2026-12-01T00:00:00Z'},
    limits: [
      {kind: 'weekly_scoped', percent: 0, resets_at: '2026-12-02T00:00:00Z', scope: {model: {display_name: 'Fable'}}},
      {kind: 'weekly_scoped', percent: 0, resets_at: '2026-12-02T00:00:00Z', scope: {model: {display_name: 'Sonnet'}}},
      {kind: 'weekly_scoped', percent: 0, resets_at: '2026-12-02T00:00:00Z', scope: {model: {display_name: 'Fable'}, surface: {display_name: 'Cowork'}}},
    ],
  });
  assert.equal(quota.windows.length, 3);
  const fable = quota.windows.find(window => window.id === 'seven_day_fable')!;
  assert.equal(fable.scope, 'Fable'); assert.equal(fable.used_percent, 0);
  assert.equal(fable.resets_at, '2026-12-02T00:00:00.000Z');
  assert.equal(quota.windows.filter(window => window.id !== 'seven_day_fable').length, 2,
    'equal percentages and reset times do not erase unrelated or surface-specific allowances');
});

test('Claude extra usage is independent monthly spend with explicit currency and enabled state', () => {
  const quota = projectClaudeQuota({
    seven_day_overage_included: {utilization: 25},
    extra_usage: {is_enabled: true, monthly_limit: 10000, used_credits: 2500, utilization: 25, currency: 'usd'},
  });
  assert.equal(quota.windows.length, 2);
  const spend = quota.windows.find(window => window.id === 'extra_usage')!;
  assert.equal(spend.unit, 'USD'); assert.equal(spend.used, 25); assert.equal(spend.limit, 100);
  assert.equal(spend.remaining, 75); assert.equal(spend.used_percent, 25);
  assert.equal(spend.enabled, true); assert.equal(spend.calendar_period, 'month');
  assert.equal(spend.window_minutes, undefined); assert.equal(spend.scope, undefined);
  assert.equal(quota.windows[0].id, 'seven_day_fable');
  const cny = projectClaudeQuota({extra_usage: {is_enabled: true, used_credits: 125, monthly_limit: 500, currency: 'CNY'}}).windows[0];
  assert.equal(cny.used, 1.25); assert.equal(cny.remaining, 3.75); assert.equal(cny.unit, 'CNY');
});

test('Claude spend never fabricates a currency, balance or cap and preserves explicit zero and disabled state', () => {
  const unlimited = projectClaudeQuota({extra_usage: {is_enabled: true, monthly_limit: null, used_credits: 0, currency: 'USD'}}).windows[0];
  assert.equal(unlimited.used, 0); assert.equal(unlimited.remaining, null); assert.equal(unlimited.limit, null);
  for (const currency of [undefined, 'EUR']) {
    const spend = projectClaudeQuota({extra_usage: {is_enabled: true, monthly_limit: 10000, used_credits: 2500, utilization: 25, currency}}).windows[0];
    assert.equal(spend.unit, 'percent'); assert.equal(spend.used_percent, 25);
    assert.equal(spend.used, undefined); assert.equal(spend.remaining, undefined); assert.equal(spend.limit, undefined);
  }
  const disabled = projectClaudeQuota({extra_usage: {is_enabled: false}}).windows[0];
  assert.equal(disabled.enabled, false); assert.equal(disabled.used_percent, undefined); assert.equal(disabled.remaining, undefined);
  const zeroCap = projectClaudeQuota({extra_usage: {is_enabled: true, monthly_limit: 0, used_credits: 0, currency: 'USD'}}).windows[0];
  assert.equal(zeroCap.limit, 0); assert.equal(zeroCap.used, 0); assert.equal(zeroCap.remaining, 0); assert.equal(zeroCap.limited, true);
  assert.equal(projectClaudeQuota({extra_usage: {used_credits: -1, monthly_limit: -2, utilization: 101}}).windows.length, 0);
});

test('Claude native CLI get_usage is the primary path, never calls external fetch, and projects spend and opaque account_key', async (t) => {
  const f = await fixture(
    t,
    `import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
const args = process.argv.slice(2);
assert.ok(args.includes('-p'));
assert.ok(args.includes('--no-session-persistence'));
assert.ok(args.includes('--strict-mcp-config'));
assert.equal(args[args.indexOf('--setting-sources') + 1], '');
const send = (value) => console.log(JSON.stringify(value));
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: {
          account: {
            accountUuid: 'acct-uuid-123',
            organizationUuid: 'org-uuid-456',
            email: 'never-export@example.invalid',
            organization: 'Private Org',
            apiProvider: 'firstParty',
            tokenSource: 'claude.ai',
          },
        },
      },
    });
  } else if (m.type === 'control_request' && m.request?.subtype === 'get_usage') {
    assert.equal(m.request.skip_behaviors, true);
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: {
          subscription_type: 'pro',
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 0, resets_at: '2026-11-01T00:00:00Z' },
            seven_day: { utilization: 37, resets_at: '2026-11-07T00:00:00Z' },
            model_scoped: [
              { display_name: 'Fable', utilization: 14, resets_at: '2026-11-07T00:00:00Z' },
              { display_name: 'Sonnet', utilization: 62, resets_at: null },
            ],
          },
          spend: {
            enabled: true,
            used: { amount_minor: 1250, currency: 'USD', exponent: 2 },
            limit: { amount_minor: 5000, currency: 'USD', exponent: 2 },
            resets_at: '2026-12-01T00:00:00Z',
          },
          email: 'never-export-usage@example.invalid',
          accessToken: 'never-echo-response-token',
        },
      },
    });
  }
});`,
  );
  await fs.mkdir(path.join(f.directory, '.claude'));
  const credentials = path.join(f.directory, '.claude/.credentials.json');
  const raw = JSON.stringify({
    claudeAiOauth: {
      accessToken: 'synthetic-test-only-token',
      refreshToken: 'do-not-use-refresh',
      expiresAt: Date.now() + 600000,
      scopes: ['user:profile'],
    },
  });
  await fs.writeFile(credentials, raw);
  const value = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
    environment: f.environment,
    fetch: async () => {
      assert.fail('No external fetch request is permitted for Claude quota');
    },
  });
  assert.equal(value.model_called, false);
  assert.equal(value.source, 'claude_cli_usage');
  assert.equal(value.update.quota?.status, 'available');
  assert.match(value.update.quota?.account_key ?? '', /^claude:[a-f0-9]{64}$/);
  assert.equal(value.update.quota?.windows.find((w) => w.id === 'five_hour')?.used_percent, 0);
  assert.equal(value.update.quota?.windows.find((w) => w.id === 'seven_day')?.used_percent, 37);
  const fable = value.update.quota?.windows.find((w) => w.id === 'seven_day_fable');
  assert.equal(fable?.used_percent, 14);
  assert.equal(fable?.scope, 'Fable');
  assert.ok(value.update.quota?.windows.some((w) => w.scope === 'Sonnet' && w.used_percent === 62));
  const spend = value.update.quota?.windows.find((w) => w.id === 'extra_usage');
  assert.equal(spend?.unit, 'USD');
  assert.equal(spend?.used, 12.5);
  assert.equal(spend?.limit, 50);
  assert.equal(spend?.remaining, 37.5);
  assert.equal(spend?.used_percent, 25);
  assert.equal(spend?.enabled, true);
  assert.equal(spend?.limited, false);
  assert.equal(spend?.resets_at, '2026-12-01T00:00:00.000Z');
  assert.doesNotMatch(
    JSON.stringify(value),
    /synthetic-test|refresh|never-export|never-echo|acct-uuid-123|org-uuid-456|Private Org/,
  );
  assert.equal(await fs.readFile(credentials, 'utf8'), raw);
});

test('Claude custom gateways, apiKeyHelper, and tokenSource none return closed reasons without external fetch', async (t) => {
  for (const scenario of ['gateway', 'helper', 'no_token'] as const) {
    const f = await fixture(
      t,
      scenario === 'no_token'
        ? `import { createInterface } from 'node:readline';
const send = (value) => console.log(JSON.stringify(value));
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { account: { apiProvider: 'firstParty', tokenSource: 'none' } },
      },
    });
  } else if (m.type === 'control_request' && m.request?.subtype === 'get_usage') {
    throw new Error('must not query get_usage when tokenSource is none');
  }
});`
        : `process.exit(99);`,
    );
    await fs.mkdir(path.join(f.directory, '.claude'));
    await fs.writeFile(
      path.join(f.directory, '.claude/.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'synthetic-only',
          refreshToken: 'never-refresh',
          scopes: ['user:profile'],
          expiresAt: Date.now() + 600000,
        },
      }),
    );
    if (scenario === 'gateway' || scenario === 'helper')
      await fs.writeFile(
        path.join(f.directory, '.claude/settings.json'),
        JSON.stringify(
          scenario === 'gateway'
            ? { env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } }
            : { apiKeyHelper: 'must-never-run' },
        ),
      );
    const value = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
      environment: f.environment,
      fetch: async () => {
        assert.fail('No external request is permitted');
      },
    });
    assert.equal(value.update.quota?.status, 'unavailable', scenario);
    assert.equal(
      value.update.quota?.reason,
      scenario === 'gateway'
        ? 'unsupported_provider'
        : scenario === 'helper'
          ? 'unsupported_auth'
          : 'auth_required',
      scenario,
    );
    assert.deepEqual(value.update.quota?.windows, []);
  }
});

test('Claude CLI get_usage errors map 429, 401, and 403 to safe reasons without leaking diagnostics or calling fetch', async (t) => {
  for (const [errorText, expectedStatus, expectedReason] of [
    ['HTTP 429 Too Many Requests: private upstream diagnostic', 'error', 'rate_limited'],
    ['HTTP 401 Unauthenticated: private upstream diagnostic', 'unavailable', 'auth_required'],
    ['HTTP 403 missing scope: private upstream diagnostic', 'unavailable', 'permission_required'],
  ] as const) {
    const f = await fixture(
      t,
      `import { createInterface } from 'node:readline';
const send = (value) => console.log(JSON.stringify(value));
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: {
          account: {
            accountUuid: 'acct-err-1',
            email: 'err-private@example.invalid',
            apiProvider: 'firstParty',
            tokenSource: 'claude.ai',
          },
        },
      },
    });
  } else if (m.type === 'control_request' && m.request?.subtype === 'get_usage') {
    send({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: m.request_id,
        error: ${JSON.stringify(errorText)},
      },
    });
  }
});`,
    );
    await fs.mkdir(path.join(f.directory, '.claude'));
    await fs.writeFile(
      path.join(f.directory, '.claude/.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'synthetic-only',
          scopes: ['user:profile'],
          expiresAt: Date.now() + 600000,
        },
      }),
    );
    const result = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
      environment: f.environment,
      fetch: async () => {
        assert.fail('No external request is permitted');
      },
    });
    assert.equal(result.source, 'claude_cli_usage', expectedReason);
    assert.equal(result.model_called, false);
    assert.equal(result.update.quota?.status, expectedStatus, expectedReason);
    assert.equal(result.update.quota?.reason, expectedReason);
    assert.deepEqual(result.update.quota?.windows, []);
    assert.match(result.update.quota?.account_key ?? '', /^claude:[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(result), /private upstream|err-private|acct-err-1/);
  }
});

test('standalone quota cancellation and invalid native output never expose raw diagnostics', async (t) => {
  const f = await fixture(
    t,
    `process.stdout.write('private credential cannot be JSON');process.stderr.write('private-token');`,
  );
  const result = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
    environment: f.environment,
  });
  assert.equal(result.update.quota?.status, 'error');
  assert.doesNotMatch(JSON.stringify(result), /private-token|private credential/);
  const abort = new AbortController();
  abort.abort();
  const cancelled = await readNativeQuota({ ...f.input, provider: 'codex' }, abort.signal);
  assert.equal(cancelled.update.quota?.status, 'error');
});

test('Claude CLI get_usage projection normalizes model_scoped Fable and extra_usage windows', () => {
  const quota = projectClaudeQuota({
    five_hour: { utilization: 18, resets_at: '2026-12-01T05:00:00Z' },
    seven_day: { utilization: 42, resets_at: '2026-12-07T00:00:00Z' },
    model_scoped: [
      { display_name: 'Fable', utilization: 7, resets_at: '2026-12-07T00:00:00Z' },
      { display_name: 'Sonnet', utilization: 15, resets_at: null },
    ],
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
  });
  assert.equal(quota.status, 'available');
  assert.equal(quota.windows.find((w) => w.id === 'five_hour')?.used_percent, 18);
  assert.equal(quota.windows.find((w) => w.id === 'seven_day')?.used_percent, 42);
  const fable = quota.windows.find((w) => w.id === 'seven_day_fable');
  assert.equal(fable?.used_percent, 7);
  assert.equal(fable?.scope, 'Fable');
  assert.ok(quota.windows.some((w) => w.scope === 'Sonnet' && w.used_percent === 15));
  assert.equal(quota.windows.find((w) => w.id === 'extra_usage')?.enabled, false);
});

test('Claude CLI cold start safely forwards validated settings.json proxy env even with --setting-sources empty', async (t) => {
  const makeFixture = async (settingsEnv: Record<string, string>) => {
    const capturedName = 'captured-cli-env.json';
    const f = await fixture(
      t,
      `import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
writeFileSync(
  new URL(${JSON.stringify('./' + capturedName)}, import.meta.url),
  JSON.stringify({
    argv: process.argv.slice(2),
    httpsProxy: process.env.HTTPS_PROXY,
    noProxy: process.env.NO_PROXY,
    customSecret: process.env.UNSAFE_CUSTOM_SECRET,
  }),
);
const send = (value) => console.log(JSON.stringify(value));
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { account: { accountUuid: 'acct-proxy-1', apiProvider: 'firstParty', tokenSource: 'claude.ai' } },
      },
    });
  } else if (m.type === 'control_request' && m.request?.subtype === 'get_usage') {
    assert.equal(m.request.skip_behaviors, true);
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: {
          subscription_type: 'pro',
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 23, resets_at: '2026-12-01T05:00:00Z' },
            seven_day: { utilization: 41, resets_at: '2026-12-07T00:00:00Z' },
            model_scoped: [{ display_name: 'Fable', utilization: 5, resets_at: '2026-12-07T00:00:00Z' }],
          },
        },
      },
    });
  }
});`,
    );
    await fs.mkdir(path.join(f.directory, '.claude'));
    await fs.writeFile(
      path.join(f.directory, '.claude/settings.json'),
      JSON.stringify({ env: settingsEnv }),
    );
    const cleanEnv: NodeJS.ProcessEnv = { ...f.environment };
    for (const key of [
      'HTTPS_PROXY',
      'https_proxy',
      'HTTP_PROXY',
      'http_proxy',
      'ALL_PROXY',
      'all_proxy',
      'NO_PROXY',
      'no_proxy',
    ])
      delete cleanEnv[key];
    const result = await readNativeQuota({ ...f.input, provider: 'claude' }, undefined, {
      environment: cleanEnv,
      fetch: async () => {
        assert.fail('No external request is permitted');
      },
    });
    const seen = JSON.parse(await fs.readFile(path.join(f.directory, capturedName), 'utf8')) as {
      argv: string[];
      httpsProxy?: string;
      noProxy?: string;
      customSecret?: string;
    };
    return { result, seen };
  };

  const valid = await makeFixture({
    HTTPS_PROXY: 'http://127.0.0.1:7897',
    NO_PROXY: 'localhost,127.0.0.1',
    UNSAFE_CUSTOM_SECRET: 'must-not-forward',
  });
  assert.equal(valid.result.source, 'claude_cli_usage');
  assert.equal(valid.result.model_called, false);
  assert.equal(valid.result.update.quota?.status, 'available');
  assert.equal(valid.result.update.quota?.windows.find((w) => w.id === 'five_hour')?.used_percent, 23);
  assert.equal(valid.result.update.quota?.windows.find((w) => w.id === 'seven_day_fable')?.used_percent, 5);
  const settingSourcesIdx = valid.seen.argv.indexOf('--setting-sources');
  assert.ok(settingSourcesIdx >= 0);
  assert.equal(valid.seen.argv[settingSourcesIdx + 1], '');
  assert.equal(valid.seen.httpsProxy, 'http://127.0.0.1:7897');
  assert.equal(valid.seen.noProxy, 'localhost,127.0.0.1');
  assert.equal(valid.seen.customSecret, undefined);

  const invalid = await makeFixture({
    HTTPS_PROXY: 'ftp://invalid-proxy.example',
  });
  assert.equal(invalid.result.source, 'claude_cli_usage');
  assert.equal(invalid.seen.httpsProxy, undefined);
});
