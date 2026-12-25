import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import {
  hasWindowsCmdkeyTarget,
  parseAntigravityQuotaOutput,
  readAntigravityQuota,
} from '../packages/agent-host/src/quota-antigravity.ts';
import { readQuotaProfile } from '../packages/agent-host/src/quota-reader.ts';
import type { RuntimeSettings } from '../packages/agent-host/src/runtime-settings.ts';

const baseRuntime: RuntimeSettings = {
  web_search: 'disabled',
  environment_keys: [],
};

test('parseAntigravityQuotaOutput parses Gemini 5h remaining output into normalized quota windows', () => {
  const stdout = [
    '\u001b[32mGroup\tWindow\tRemaining\tResets\u001b[0m',
    'Gemini Models\tFive Hour Limit Remaining\t99%\t2026-11-10T02:47:20Z',
    'Claude Models\tFive Hour Limit Remaining\t65%\t2026-11-10T03:00:00Z',
    'Gemini Models\tDaily Limit Remaining\t80%\t2026-11-11T00:00:00Z',
  ].join('\n');

  const parsed = parseAntigravityQuotaOutput(stdout, '', 0, '2026-11-10T00:00:00.000Z');
  assert.equal(parsed.model_called, false);
  assert.equal(parsed.source, 'antigravity_cli_quota');
  assert.equal(parsed.update.provider, 'antigravity');
  assert.equal(parsed.update.quota.status, 'available');
  assert.equal(parsed.update.quota.provider_label, 'Antigravity');
  assert.equal(parsed.update.quota.windows.length, 3);

  const primary = parsed.update.quota.windows[0]!;
  assert.equal(primary.id, 'five_hour');
  assert.equal(primary.scope, 'Gemini Models');
  assert.equal(primary.used_percent, 1);
  assert.equal(primary.window_minutes, 300);
  assert.equal(primary.resets_at, '2026-11-10T02:47:20.000Z');
  assert.equal(primary.limited, undefined);

  const secondary = parsed.update.quota.windows[1]!;
  assert.equal(secondary.used_percent, 35);
  assert.equal(secondary.window_minutes, 300);

  const daily = parsed.update.quota.windows[2]!;
  assert.equal(daily.used_percent, 20);
  assert.equal(daily.window_minutes, 1440);
});

test('parseAntigravityQuotaOutput handles inline used/remaining rows, exhaustion, and failure states', () => {
  const exhausted = parseAntigravityQuotaOutput(
    'Gemini Models: 5h Used - 100% resets at 2026-11-10T05:00:00Z',
    '',
    0,
  );
  assert.equal(exhausted.update.quota.status, 'available');
  assert.equal(exhausted.update.quota.windows[0]?.id, 'five_hour');
  assert.equal(exhausted.update.quota.windows[0]?.used_percent, 100);
  assert.equal(exhausted.update.quota.windows[0]?.limited, true);

  const authErr = parseAntigravityQuotaOutput('', 'Authentication required. Please sign in.', 1);
  assert.equal(authErr.update.quota.status, 'unavailable');
  assert.equal(authErr.update.quota.reason, 'auth_required');

  const rateLimited = parseAntigravityQuotaOutput('', 'HTTP 429 rate limit exceeded', 1);
  assert.equal(rateLimited.update.quota.status, 'error');
  assert.equal(rateLimited.update.quota.reason, 'rate_limited');

  const failed = parseAntigravityQuotaOutput('', 'unexpected crash', 2);
  assert.equal(failed.update.quota.status, 'error');
  assert.equal(failed.update.quota.reason, 'read_failed');

  const empty = parseAntigravityQuotaOutput('no quota table here', '', 0);
  assert.equal(empty.update.quota.status, 'unavailable');
  assert.equal(empty.update.quota.reason, 'not_reported');
});

test('readAntigravityQuota rejects blocked CLI flags and reports missing executable across platforms', async () => {
  const blocked = await readAntigravityQuota({
    executable: process.execPath,
    executable_args: ['--dangerously-skip-permissions'],
    runtime: baseRuntime,
  });
  assert.equal(blocked.update.quota.reason, 'read_failed');
  assert.equal(blocked.model_called, false);

  const missing = await readAntigravityQuota({
    executable:
      process.platform === 'win32'
        ? 'Z:\\crossnode-nonexistent-agy-binary-999999.exe'
        : '/nonexistent/crossnode-nonexistent-agy-binary-999999',
    runtime: baseRuntime,
  });
  assert.equal(missing.update.quota.reason, 'reader_unavailable');
});

test(
  'readQuotaProfile and dashboard.profile_quota parse Antigravity JSON /usage output across platforms',
  async (t: TestContext) => {
    const directory = await fs.mkdtemp(
      path.join(await fs.realpath(os.tmpdir()), 'crossnode-agy-quota-test-'),
    );
    const fixture = await createFixture(path.join(directory, 'fixture'));
    const host = await Host.open(fixture.config);
    await host.listen();
    const backend = new Backend(host, {
      connectionServiceDirectory: path.join(directory, 'service'),
    });
    t.after(async () => {
      await backend.close();
      await host.close();
      await fs.rm(await fs.realpath(directory), { recursive: true, force: true });
    });

    const fakeAgy = path.join(directory, 'fake-agy.mjs');
    const seenArgvFile = path.join(directory, 'agy-argv.json');
    const seenEnvFile = path.join(directory, 'agy-env.json');
    const usageEnvelope = {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini_5h',
                  name: 'Five Hour Limit',
                  window: '5h',
                  remaining_fraction: 0.8,
                  resets_at: '2030-11-10T06:00:00Z',
                },
                {
                  id: 'gemini_weekly',
                  name: 'Weekly Limit',
                  window: 'weekly',
                  remaining_fraction: 0.873,
                  resets_at: '2030-11-17T00:00:00Z',
                },
              ],
            },
            {
              name: '3P Models',
              buckets: [
                {
                  id: 'third_party_5h',
                  name: 'Five Hour Limit',
                  window: '5h',
                  remaining_fraction: 1,
                  resets_at: '1970-01-01T00:00:00Z',
                },
              ],
            },
          ],
        },
      },
    };
    await fs.writeFile(
      fakeAgy,
      `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(seenArgvFile)}, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(${JSON.stringify(seenEnvFile)}, JSON.stringify({ disableUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE }));
console.log(${JSON.stringify(JSON.stringify(usageEnvelope))});
`,
    );

    const direct = await readQuotaProfile({
      id: 'agy-direct',
      name: 'Antigravity Test',
      provider: 'antigravity',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [fakeAgy],
      web_search: 'disabled',
      environment_keys: [],
    });
    assert.equal(direct.update.quota.status, 'available');
    assert.equal(direct.update.quota.provider_label, 'Antigravity');
    assert.equal(direct.update.quota.windows.length, 3);
    assert.equal(direct.update.quota.windows[0]?.id, 'five_hour');
    assert.equal(direct.update.quota.windows[0]?.scope, 'Gemini Models');
    assert.equal(direct.update.quota.windows[0]?.used_percent, 20);
    assert.equal(direct.update.quota.windows[0]?.window_minutes, 300);
    assert.equal(direct.update.quota.windows[0]?.resets_at, '2030-11-10T06:00:00.000Z');
    assert.equal(direct.update.quota.windows[1]?.id, 'gemini_weekly');
    assert.equal(direct.update.quota.windows[1]?.used_percent, 12.7);
    assert.equal(direct.update.quota.windows[1]?.window_minutes, 10080);
    assert.equal(direct.update.quota.windows[1]?.resets_at, '2030-11-17T00:00:00.000Z');
    assert.equal(direct.update.quota.windows[2]?.id, 'third_party_5h');
    assert.equal(direct.update.quota.windows[2]?.scope, '3P Models');
    assert.equal(direct.update.quota.windows[2]?.used_percent, 0);
    assert.equal(direct.update.quota.windows[2]?.resets_at, undefined);

    const seenEnv = JSON.parse(await fs.readFile(seenEnvFile, 'utf8')) as { disableUpdate?: string };
    assert.equal(seenEnv.disableUpdate, 'true');

    const argv = JSON.parse(await fs.readFile(seenArgvFile, 'utf8')) as string[];
    assert.deepEqual(argv, ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s']);
    // ACP-only flags and --disable-slash-commands must never be passed to `agy -p /usage`.
    for (const flag of [
      '--gemini-dir',
      '--app-data-dir',
      '--disable-telemetry',
      '--disable-slash-commands',
    ])
      assert.ok(!argv.some((arg) => arg === flag || arg.startsWith(flag + '=')), flag);
    assert.ok(!argv.some((arg) => arg.startsWith('--include-default-customizations')));

    const call = async (method: string, params: Record<string, unknown>) =>
      (
        (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
          data: any;
        }
      ).data;

    await call('agent_profiles.create', {
      id: 'agy-profile',
      name: 'Antigravity',
      provider: 'antigravity',
      node_id: 'local',
      executable: process.execPath,
      executable_args: [fakeAgy],
    });
    const snapshot = await call('dashboard.profile_quota', {
      project_id: fixture.config.workspace.id,
      agent_profile_id: 'agy-profile',
      refresh: true,
    });
    assert.equal(snapshot.agent_profile_id, 'agy-profile');
    assert.equal(snapshot.provider, 'antigravity');
    assert.equal(snapshot.quota.status, 'available');
    assert.equal(snapshot.quota.provider_label, 'Antigravity');
    assert.equal(snapshot.quota.windows[0]?.id, 'five_hour');
    assert.equal(snapshot.quota.windows[0]?.used_percent, 20);
    assert.equal(snapshot.quota.windows[1]?.used_percent, 12.7);
    assert.equal(snapshot.quota.windows[2]?.used_percent, 0);
    assert.equal(snapshot.quota.windows[2]?.resets_at, undefined);
  },
);

test(
  'macOS quota precheck tries both Keychain service names without requesting secret values',
  {
    skip: process.platform !== 'darwin' && 'requires the macOS quota branch',
  },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-keychain-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const agy = path.join(directory, 'agy');
    const security = path.join(directory, 'security');
    const log = path.join(directory, 'queries');
    await fs.writeFile(agy, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.5.27; fi\n', {
      mode: 0o755,
    });
    const source = `
    import { readAntigravityQuota } from ${JSON.stringify(new URL('../packages/agent-host/src/quota-antigravity.ts', import.meta.url).href)};
    const result = await readAntigravityQuota({ executable: process.argv[1], runtime: { web_search: 'disabled', environment_keys: [] } });
    console.log(JSON.stringify(result.update.quota));
  `;
    const read = async (legacyExit: number) => {
      await fs.writeFile(log, '');
      await fs.writeFile(
        security,
        `#!/bin/sh
printf '%s\n' "$*" >> "$KEYCHAIN_LOG"
if [ "$3" = "gemini" ]; then exit ${legacyExit}; fi
exit 44
`,
        { mode: 0o755 },
      );
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--input-type=module', '-e', source, agy],
        {
          env: { HOME: directory, PATH: directory, KEYCHAIN_LOG: log, TMPDIR: directory },
        },
      );
      assert.deepEqual((await fs.readFile(log, 'utf8')).trim().split('\n'), [
        'find-generic-password -s com.google.antigravity.cli',
        'find-generic-password -s gemini -a antigravity',
      ]);
      return JSON.parse(stdout);
    };
    assert.equal((await read(44)).reason, 'auth_required');
    assert.equal((await read(0)).reason, 'not_reported');
  },
);

test('quota over SSH hands agy the files written by agy login', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-quota-login-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const cli = path.join(home, '.gemini', 'antigravity-cli');
  const names = ['antigravity-oauth-token-unified', 'antigravity-oauth-token-unified-session'];
  await fs.mkdir(cli, { recursive: true });
  await fs.writeFile(path.join(cli, names[0]!), 'synthetic-login');
  await fs.writeFile(path.join(cli, names[1]!), '');
  const seen = path.join(home, 'seen.json');
  const fakeAgy = path.join(home, 'fake-agy.mjs');
  await fs.writeFile(
    fakeAgy,
    `import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const dir = path.join(os.homedir(), '.gemini', 'antigravity-cli');
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, fs.readFileSync(path.join(dir, name), 'utf8')]))));
`,
  );
  const source = `
    import { readAntigravityQuota } from ${JSON.stringify(new URL('../packages/agent-host/src/quota-antigravity.ts', import.meta.url).href)};
    await readAntigravityQuota({ executable: process.execPath, executable_args: [process.argv[1]], runtime: { web_search: 'disabled', environment_keys: [] } });
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source, fakeAgy], {
    env: { ...process.env, HOME: home, USERPROFILE: home, SSH_CONNECTION: '1' },
  });
  assert.deepEqual(JSON.parse(await fs.readFile(seen, 'utf8')), {
    [names[0]!]: 'synthetic-login',
    [names[1]!]: '',
  });
});

test('hasWindowsCmdkeyTarget distinguishes stored entries from localized empty headers for unified and legacy slots', () => {
  const zhAbsent =
    '\r\ngemini:antigravity-unified 的当前保存的凭据:\r\n\r\n* 无 *\r\n';
  const enAbsent =
    '\r\nCurrently stored credentials for gemini:antigravity-unified:\r\n\r\n* NONE *\r\n';
  const zhPresentUnified =
    '\r\ngemini:antigravity-unified 的当前保存的凭据:\r\n\r\n    目标: gemini:antigravity-unified\r\n    类型: 普通 \r\n    用户: antigravity-unified\r\n';
  const enPresentUnified =
    '\r\nCurrently stored credentials for gemini:antigravity-unified:\r\n\r\n    Target: LegacyGeneric:target=gemini:antigravity-unified\r\n    Type: Generic\r\n    User: antigravity-unified\r\n';
  const zhPresentLegacy =
    '\r\ngemini:antigravity 的当前保存的凭据:\r\n\r\n    目标: gemini:antigravity\r\n    类型: 普通 \r\n    用户: antigravity\r\n';

  assert.equal(hasWindowsCmdkeyTarget(zhAbsent, 'gemini:antigravity-unified'), false);
  assert.equal(hasWindowsCmdkeyTarget(enAbsent, 'gemini:antigravity-unified'), false);
  assert.equal(hasWindowsCmdkeyTarget(zhPresentUnified, 'gemini:antigravity-unified'), true);
  assert.equal(hasWindowsCmdkeyTarget(enPresentUnified, 'gemini:antigravity-unified'), true);
  assert.equal(hasWindowsCmdkeyTarget(zhPresentLegacy, 'gemini:antigravity'), true);
  // Slot isolation: legacy entry never satisfies unified lookup and vice versa.
  assert.equal(hasWindowsCmdkeyTarget(zhPresentLegacy, 'gemini:antigravity-unified'), false);
  assert.equal(hasWindowsCmdkeyTarget(zhPresentUnified, 'gemini:antigravity'), false);
});
