import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { dashboardUpdateSchema } from '../packages/contracts/src/dashboard.ts';
import {
  nativeContentHash,
  readDshProviderReference,
} from '../packages/agent-host/src/native-config.ts';
import type { RuntimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import { readQuotaProfile } from '../packages/agent-host/src/quota-reader.ts';
import { catalogProfileSchema } from '../packages/agent-host/src/model-catalog.ts';
import {
  dshQuotaTarget,
  parseOpenCodeGoQuota,
  parseDeepSeekBalance,
  readDshQuota,
} from '../packages/agent-host/src/quota-dsh.ts';

const response = (percent = 12) => ({
  usage: {
    rolling: { status: 'ok', percent, resetsAt: '2026-12-29T13:00:00.000Z' },
    weekly: { status: 'ok', percent: 31, resetsAt: '2026-12-31T00:00:00.000Z' },
    monthly: { status: 'rate-limited', percent: 100, resetsAt: '2027-01-01T00:00:00.000Z' },
  },
});

async function fixture(t: TestContext, baseURL = 'https://opencode.ai/zen/go/v1') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-quota-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-dsh-quota-'));
    await fs.rm(directory, { recursive: true });
  });
  const file = path.join(directory, 'providers.json');
  const bytes = JSON.stringify({
    providers: {
      'arbitrary-user-route': {
        apiKeyEnv: 'GO_FIXTURE_KEY',
        api: 'openai-completions',
        baseURL,
        models: [{ id: 'deepseek-fixture' }],
      },
      'another-route': {
        apiKeyEnv: 'DEEPSEEK_FIXTURE_KEY',
        api: 'openai-completions',
        baseURL: 'https://api.deepseek.com/v1',
        models: [{ id: 'deepseek-fixture' }],
      },
    },
  });
  await fs.writeFile(file, bytes);
  const native: RuntimeSettings['native_config'] = {
    kind: 'dsh',
    provider_file: file,
    provider: 'arbitrary-user-route',
    provider_sha256: nativeContentHash(bytes),
    catalog_sha256: nativeContentHash(bytes),
  };
  const runtime: RuntimeSettings = {
    web_search: 'disabled',
    environment_keys: ['GO_FIXTURE_KEY', 'DEEPSEEK_FIXTURE_KEY'],
    native_config: native,
    dsh: {
      home: path.join(directory, 'controlled'),
      profile: 'crossnode',
      provider: 'arbitrary-user-route',
      patches: [],
    },
  };
  const environment = {
    GO_FIXTURE_KEY: 'fixture-go-' + randomUUID(),
    DEEPSEEK_FIXTURE_KEY: 'fixture-ds-' + randomUUID(),
  };
  return { runtime, environment, directory, file };
}

test('DSH identifies OpenCode Go by verified origin and route family, not model/vendor/profile name', () => {
  for (const route of [
    '/zen/go/v1',
    '/inference/go/v1',
    '/inference/go/openai/v1',
    '/inference/go/anthropic/v1/',
    '/inference/go/google/v1beta',
  ]) {
    assert.equal(dshQuotaTarget('https://opencode.ai' + route)?.kind, 'opencode_go');
  }
  for (const url of [
    'https://opencode.ai/zen/v1',
    'https://opencode.ai/inference/openai/v1',
    'https://evil.test/zen/go/v1',
    'https://opencode.ai.evil.test/zen/go/v1',
    'https://opencode.ai/zen/go/v1?token=x',
    'http://opencode.ai/zen/go/v1',
  ])
    assert.equal(dshQuotaTarget(url), undefined);
});

test('DSH identifies Command Code routes across root, v1, inference/v1, provider and provider/v1', () => {
  for (const route of [
    '',
    '/',
    '/v1',
    '/v1/',
    '/inference/v1',
    '/inference/v1/',
    '/provider',
    '/provider/',
    '/provider/v1',
    '/provider/v1/',
  ]) {
    const target = dshQuotaTarget('https://api.commandcode.ai' + route);
    assert.deepEqual(target, {
      kind: 'command_code',
      url: 'https://api.commandcode.ai/alpha/billing/credits',
      label: 'Command Code',
    });
  }
  for (const url of [
    'https://api.commandcode.ai/provider/v2',
    'https://api.commandcode.ai/provider/v2/',
    'https://api.commandcode.ai/provider/v1/chat',
    'https://api.commandcode.ai/provider//v1',
    'https://api.commandcode.ai/provider/v1//',
    'https://api.commandcode.ai/inference',
    'https://api.commandcode.ai/inference/',
    'https://api.commandcode.ai/inference/v2',
    'https://api.commandcode.ai/v2',
    'https://api.commandcode.ai/foo',
    'https://api.commandcode.ai//',
    'https://api.commandcode.ai.evil.test/provider/v1',
    'http://api.commandcode.ai/provider/v1',
    'https://api.commandcode.ai/provider/v1?token=x',
    'https://api.commandcode.ai/provider/v1#frag',
    'https://api.commandcode.ai:8443/provider/v1',
  ]) {
    assert.equal(dshQuotaTarget(url), undefined, `unexpected match for ${url}`);
  }
});

test('DSH native Go quota returns the server three windows; no token or private response fields escape', async (t) => {
  const f = await fixture(t);
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://opencode.ai/zen/go/v1/usage');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(
      (init?.headers as Record<string, string>).Authorization,
      'Bearer ' + f.environment.GO_FIXTURE_KEY,
    );
    return new Response(
      JSON.stringify({
        ...response(),
        token: 'never-return-this',
        account: { email: 'private@example.invalid' },
      }),
    );
  };
  const result = dashboardUpdateSchema.parse(
    await readDshQuota(f.runtime, undefined, { environment: f.environment, fetcher }),
  );
  assert.equal(result.quota?.provider_label, 'OpenCode Go');
  assert.deepEqual(
    result.quota?.windows.map((w) => w.used_percent),
    [12, 31, 100],
  );
  assert.equal(result.quota?.windows[0].window_minutes, 300);
  assert.equal(result.quota?.windows[2].window_minutes, undefined);
  assert.equal(result.quota?.windows[2].calendar_period, 'month');
  assert.equal(result.quota?.windows[2].limited, true);
  assert.equal(result.quota?.windows[0].limited, undefined);
  assert.equal(result.quota?.windows[0].resets_at, response().usage.rolling.resetsAt);
  const output = JSON.stringify(result);
  for (const forbidden of [
    f.environment.GO_FIXTURE_KEY,
    f.environment.DEEPSEEK_FIXTURE_KEY,
    'never-return-this',
    'private@example.invalid',
  ])
    assert.equal(output.includes(forbidden), false);
});

test('DSH displays only actual Go windows and does not fabricate missing periods or resets', () => {
  const quota = parseOpenCodeGoQuota({usage:{
    rolling:{status:'ok',percent:0},
    weekly:{status:'ok',percent:47,resetsAt:'2026-12-31T00:00:00Z'},
  }});
  assert.deepEqual(quota?.windows.map(window=>window.id),['opencode-go-rolling','opencode-go-weekly']);
  assert.equal(quota?.windows[0].used_percent,0);
  assert.equal(quota?.windows[0].resets_at,null);
  assert.equal(quota?.windows[1].window_minutes,10080);
  assert.equal(parseOpenCodeGoQuota({usage:{}}),undefined);
  assert.equal(parseOpenCodeGoQuota({usage:{rolling:{status:'ok',percent:101}}}),undefined);
  const limited = parseOpenCodeGoQuota({usage:{rolling:{status:'rate-limited',percent:52}}});
  assert.equal(limited?.windows[0].limited, true);
  assert.equal(limited?.windows[0].used_percent, 52);
});

test('official DeepSeek balances retain their currency without any subscription time period', () => {
  const quota = parseDeepSeekBalance({balance_infos:[
    {currency:'CNY',total_balance:'0'},
    {currency:'USD',total_balance:'9.25'},
  ]});
  assert.deepEqual(quota?.windows.map(window=>[window.label,window.unit,window.remaining]),[
    ['人民币余额','CNY',0],['美元余额','USD',9.25],
  ]);
  assert.ok(quota?.windows.every(window=>window.window_minutes===undefined&&window.resets_at===undefined&&window.used_percent===undefined));
});

test('DSH task model_provider selects the matching credential and quota instead of profile default', async (t) => {
  const f = await fixture(t);
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/user/balance');
    assert.equal(
      (init?.headers as Record<string, string>).Authorization,
      'Bearer ' + f.environment.DEEPSEEK_FIXTURE_KEY,
    );
    return new Response(
      JSON.stringify({ balance_infos: [{ currency: 'USD', total_balance: '9.25' }] }),
    );
  };
  const result = await readDshQuota({ ...f.runtime, model_provider: 'another-route' }, undefined, {
    environment: f.environment,
    fetcher,
  });
  assert.equal(result.quota?.provider_label, 'DeepSeek API');
  assert.equal(result.quota?.windows[0].remaining, 9.25);
});

test('DSH native-home credential reference works without exporting the key into the parent environment', async (t) => {
  const f = await fixture(t);
  const home = path.join(f.directory, 'native-home');
  const profileDir = path.join(home, 'profiles', 'custom-web');
  await fs.mkdir(profileDir, { recursive: true });
  const provider = {
    apiKeyEnv: 'GO_NATIVE_KEY',
    baseURL: 'https://opencode.ai/inference/go/anthropic/v1',
    api: 'anthropic-messages',
    models: [{ id: 'claude-fixture' }],
  };
  await fs.writeFile(
    path.join(profileDir, 'cordis.yml'),
    JSON.stringify([
      {
        name: '@deepseek-ai/dsh-llm-pi-ai',
        config: { providers: { 'my-native-provider': provider } },
      },
    ]),
  );
  await fs.writeFile(
    path.join(home, '.credentials.yaml'),
    JSON.stringify({
      version: 1,
      refs: { GO_NATIVE_KEY: 'native-fixture-key', UNRELATED_KEY: 'do-not-send-this' },
    }),
  );
  const runtime: RuntimeSettings = {
    web_search: 'disabled',
    environment_keys: ['GO_NATIVE_KEY'],
    native_config: {
      kind: 'dsh',
      home,
      profile: 'custom-web',
      provider: 'my-native-provider',
      provider_sha256: nativeContentHash(JSON.stringify({ provider, defaults: {} })),
    },
  };
  const fetcher: typeof fetch = async (_url, init) => {
    assert.equal(
      (init?.headers as Record<string, string>).Authorization,
      'Bearer native-fixture-key',
    );
    return new Response(JSON.stringify(response()));
  };
  const inspected = await readDshProviderReference(
    runtime.native_config as Extract<
      NonNullable<RuntimeSettings['native_config']>,
      { kind: 'dsh' }
    >,
    false,
  );
  (
    runtime.native_config as Extract<NonNullable<RuntimeSettings['native_config']>, { kind: 'dsh' }>
  ).provider_sha256 = inspected.contentHash;
  const result = await readDshQuota(runtime, undefined, { environment: {}, fetcher });
  assert.equal(result.quota?.status, 'available');
  assert.equal(result.quota?.provider_label, 'OpenCode Go');
});

test('unknown routes, changed pins and account-only configurations never query an unrelated API key', async (t) => {
  const f = await fixture(t, 'https://private-proxy.example/v1');
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    throw new Error('must not fetch');
  };
  const options = {
    environment: { ...f.environment, DEEPSEEK_API_KEY: 'unrelated-secret' },
    fetcher,
  };
  assert.equal(
    (await readDshQuota(f.runtime, undefined, options)).quota?.reason,
    'unsupported_provider',
  );
  assert.equal(
    (
      await readDshQuota(
        {
          ...f.runtime,
          native_config: {
            ...f.runtime.native_config!,
            provider_sha256: 'sha256:' + '0'.repeat(64),
          } as RuntimeSettings['native_config'],
        },
        undefined,
        options,
      )
    ).quota?.reason,
    'reader_unavailable',
  );
  assert.equal(
    (await readDshQuota({ web_search: 'disabled', environment_keys: [] }, undefined, options)).quota
      ?.reason,
    'unsupported_auth',
  );
  assert.equal(calls, 0);
});

test('Go malformed windows and HTTP auth/rate errors remain explicit, never invented zero balances', async (t) => {
  const f = await fixture(t);
  assert.equal(parseOpenCodeGoQuota({ usage: { rolling: { percent: 0 } } }), undefined);
  for (const [status, reason] of [
    [401, 'auth_required'],
    [403, 'permission_required'],
    [429, 'rate_limited'],
  ] as const) {
    const result = await readDshQuota(f.runtime, undefined, {
      force: true,
      environment: f.environment,
      fetcher: async () => new Response('private-body', { status }),
    });
    assert.equal(result.quota?.reason, reason);
    assert.deepEqual(result.quota?.windows, []);
    assert.equal(result.quota?.provider_label, 'OpenCode Go');
  }
  const fresh = await fixture(t);
  const malformed = await readDshQuota(fresh.runtime, undefined, {
    environment: fresh.environment,
    fetcher: async () => new Response('{'),
  });
  assert.equal(malformed.quota?.status, 'error');
  assert.equal(malformed.quota?.reason, 'read_failed');
});

test('DSH honours Retry-After for automatic reads and lets manual refresh retry immediately', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  let retry = 0;
  const options = {
    environment: f.environment,
    force: true,
    onRetryAfter: (milliseconds: number) => {
      retry = milliseconds;
    },
    fetcher: (async () => {
      calls++;
      return new Response('private diagnostic', { status: 429, headers: { 'retry-after': '321' } });
    }) as typeof fetch,
  };
  const first = await readDshQuota(f.runtime, undefined, options);
  assert.equal(first.quota?.status, 'error');
  assert.equal(first.quota?.reason, 'rate_limited');
  assert.equal(retry, 321000);
  assert.equal(dashboardUpdateSchema.safeParse(first).success, true);
  await readDshQuota(f.runtime, undefined, { ...options, force: false });
  assert.equal(calls, 1, 'automatic refresh waits for the upstream cooldown');
  assert.ok(retry > 320000 && retry <= 321000);
  await readDshQuota(f.runtime, undefined, options);
  assert.equal(calls, 2, 'manual refresh starts a new upstream request');
  assert.doesNotMatch(JSON.stringify(first), /private diagnostic/);
});

test('DSH successful local cache expires after five seconds', async t => {
  const f = await fixture(t);
  let now = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => now);
  const options = { environment: f.environment,
    fetcher: (async () => new Response(JSON.stringify(response(++calls)))) as typeof fetch };
  await readDshQuota(f.runtime, undefined, options);
  now += 4999; await readDshQuota(f.runtime, undefined, options); assert.equal(calls, 1);
  now += 1; await readDshQuota(f.runtime, undefined, options); assert.equal(calls, 2);
});

test('standalone DSH reader passes Retry-After to the coordinator wire result', async (t) => {
  const f = await fixture(t);
  const fetcher = globalThis.fetch;
  const existing = process.env.GO_FIXTURE_KEY;
  try {
    process.env.GO_FIXTURE_KEY = f.environment.GO_FIXTURE_KEY;
    globalThis.fetch = async () =>
      new Response('', { status: 429, headers: { 'retry-after': '321' } });
    const value = await readQuotaProfile(
      catalogProfileSchema.parse({
        provider: 'dsh',
        node_id: 'local',
        executable: process.execPath,
        native_config: f.runtime.native_config,
        environment_keys: ['GO_FIXTURE_KEY'],
      }),
      undefined,
      true,
    );
    assert.equal(value.update.quota.status, 'error');
    assert.equal(value.update.quota.reason, 'rate_limited');
    assert.equal(value.retry_after_ms, 321000);
    assert.equal(value.model_called, false);
  } finally {
    globalThis.fetch = fetcher;
    if (existing === undefined) delete process.env.GO_FIXTURE_KEY;
    else process.env.GO_FIXTURE_KEY = existing;
  }
});

test('explicit quota refresh bypasses cache and cancellation interrupts only the read', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const options = {
    environment: f.environment,
    fetcher: (async () => new Response(JSON.stringify(response(++calls)))) as typeof fetch,
  };
  const first = await readDshQuota(f.runtime, undefined, options);
  const cached = await readDshQuota(f.runtime, undefined, options);
  assert.equal(calls, 1);
  assert.equal(cached.observed_at, first.observed_at);
  const refreshed = await readDshQuota(f.runtime, undefined, { ...options, force: true });
  assert.equal(calls, 2);
  assert.equal(refreshed.quota?.windows[0].used_percent, 2);
  const controller = new AbortController();
  const fetcher: typeof fetch = async (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      controller.abort();
    });
  const cancelled = await readDshQuota(f.runtime, controller.signal, {
    environment: f.environment,
    fetcher,
    force: true,
  });
  assert.equal(cancelled.quota?.reason, 'read_failed');
  assert.equal(cancelled.quota?.windows.length, 0);
});
