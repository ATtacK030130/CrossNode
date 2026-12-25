import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import {
  availableAntigravityAccount,
  extractAntigravityAccountMeta,
  unauthenticatedAntigravityAccount,
} from '../packages/agent-host/src/antigravity-account.ts';
import {
  AntigravityLoginSessionManager,
  extractAntigravityLoginSignals,
} from '../packages/agent-host/src/antigravity-login.ts';
import { unavailableQuota, type QuotaReaderResult } from '../packages/agent-host/src/quota-reader-contract.ts';
import { AgentAccounts, agentAccountScope, localAccountCredentialStamp } from '../packages/coordinator/src/agent-account.ts';
import { DashboardQuotas } from '../packages/coordinator/src/dashboard-quota.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import type { DashboardSnapshot } from '../packages/contracts/src/dashboard.ts';

async function fakeAgyBinary(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-relogin-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy');
  await fs.writeFile(file, '');
  return file;
}

function createFakeChild() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const written: string[] = [];
  stdin.on('data', (chunk) => written.push(chunk.toString('utf8')));
  let killed = false;
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdin,
    pid: 424242,
    kill() {
      killed = true;
      queueMicrotask(() => child.emit('close', null));
      return true;
    },
    unref() {},
  });
  return {
    child,
    stdout,
    stderr,
    stdin,
    written,
    get killed() {
      return killed;
    },
  };
}

test('extractAntigravityLoginSignals parses OAuth URL, code prompt, invalid code, and email', () => {
  const promptText =
    'Open this link in a browser to log in with Google: https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=123\n' +
    'Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n';
  const parsed = extractAntigravityLoginSignals(promptText);
  assert.equal(parsed.authUrl, 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=123');
  assert.equal(parsed.awaitingCode, true);
  assert.equal(parsed.email, null);
  assert.equal(parsed.invalidCode, false);

  const ok = extractAntigravityLoginSignals('Logged in as alice@example.com.\n');
  assert.equal(ok.email, 'alice@example.com');

  const okUnified = extractAntigravityLoginSignals('Signed in as bob@example.com (Google OAuth).\n');
  assert.equal(okUnified.email, 'bob@example.com');

  const okColon = extractAntigravityLoginSignals('Signed in as: carol@example.com\n');
  assert.equal(okColon.email, 'carol@example.com');

  const bad = extractAntigravityLoginSignals(
    'Invalid callback URL. Please paste the authorization code shown in your browser.\n',
  );
  assert.equal(bad.invalidCode, true);
});

test('AntigravityLoginSessionManager runs agy login --no-browser hidden, accepts pasted code, and reports email', async (t) => {
  const agy = await fakeAgyBinary(t);
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
  const fake = createFakeChild();
  const succeeded: Array<{ executable: string; email: string | null }> = [];

  const manager = new AntigravityLoginSessionManager({
    platform: 'win32',
    proxy: false,
    spawner: ((command: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ command, args, options });
      queueMicrotask(() => fake.child.emit('spawn'));
      return fake.child;
    }) as never,
    onSucceeded: (info) => succeeded.push(info),
  });
  t.after(() => manager.close());

  const started = await manager.start(agy);
  assert.equal(started.state, 'starting');
  assert.equal(manager.hasActive(agy), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.command, path.normalize(agy));
  assert.deepEqual(calls[0]!.args, ['login', '--no-browser']);
  assert.match(started.command, /\blogin$/);
  assert.equal(calls[0]!.options.windowsHide, true);
  assert.equal((calls[0]!.options.env as NodeJS.ProcessEnv).AGY_CLI_DISABLE_AUTO_UPDATE, 'true');

  // Re-starting while active returns the same session without spawning a second process.
  const duplicate = await manager.start(agy);
  assert.equal(duplicate.id, started.id);
  assert.equal(calls.length, 1);

  fake.stdout.write(
    'Open this link in a browser to log in with Google: https://accounts.google.com/o/oauth2/v2/auth?state=xyz\n' +
      'Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n',
  );
  await new Promise((resolve) => setTimeout(resolve, 10));

  const waiting = manager.get(started.id)!;
  assert.equal(waiting.state, 'awaiting_code');
  assert.equal(waiting.auth_url, 'https://accounts.google.com/o/oauth2/v2/auth?state=xyz');

  // Reject invalid multiline or empty input.
  assert.throws(() => manager.submit(started.id, '   '), { code: 'INVALID_REQUEST' });
  assert.throws(() => manager.submit(started.id, 'line1\nline2'), { code: 'INVALID_REQUEST' });

  // Inline invalid code keeps the session alive for a retry.
  manager.submit(started.id, '4/0A-bad-code');
  assert.equal(manager.get(started.id)!.state, 'verifying');
  assert.equal(fake.written[0], '4/0A-bad-code\n');
  fake.stderr.write('Invalid callback URL. Please paste the authorization code shown in your browser.\n');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(manager.get(started.id)!.state, 'awaiting_code');
  assert.equal(manager.get(started.id)!.reason, 'INVALID_CODE');

  // Valid pasted code completes sign-in and never leaks into the view.
  const submitted = manager.submit(started.id, '  4/0A-valid-token-xyz  ');
  assert.equal(submitted.state, 'verifying');
  assert.equal(manager.activeFor(agy)?.state, 'verifying');
  assert.equal(fake.written[1], '4/0A-valid-token-xyz\n');
  assert.ok(!JSON.stringify(submitted).includes('4/0A-valid-token-xyz'));

  fake.stdout.write('Signed in as tester@example.com (Google OAuth).\n');
  fake.child.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const done = manager.get(started.id)!;
  assert.equal(done.state, 'succeeded');
  assert.equal(done.email, 'tester@example.com');
  assert.equal(manager.hasActive(agy), false);
  assert.equal(manager.activeFor(agy), null);
  assert.deepEqual(succeeded, [{ executable: path.normalize(agy), email: 'tester@example.com' }]);
});

test('AntigravityLoginSessionManager falls back from agy login --no-browser to acp --login on legacy agy binaries', async (t) => {
  const agy = await fakeAgyBinary(t);
  const calls: string[][] = [];
  const first = createFakeChild();
  const second = createFakeChild();
  const succeeded: Array<{ executable: string; email: string | null }> = [];

  const manager = new AntigravityLoginSessionManager({
    platform: 'win32',
    proxy: false,
    spawner: ((_command: string, args: string[]) => {
      calls.push([...args]);
      const target = calls.length === 1 ? first : second;
      queueMicrotask(() => target.child.emit('spawn'));
      return target.child;
    }) as never,
    onSucceeded: (info) => succeeded.push(info),
  });
  t.after(() => manager.close());

  const started = await manager.start(agy);
  first.stderr.write('Error: unknown command "login" for "agy"\n');
  first.child.emit('close', 1);
  await new Promise((resolve) => setTimeout(resolve, 15));

  assert.deepEqual(calls, [['login', '--no-browser'], ['acp', '--login']]);
  assert.match(manager.get(started.id)?.command ?? '', /acp --login$/);

  second.stdout.write(
    'Open this link in a browser to log in with Google: https://accounts.google.com/o/oauth2/auth?state=legacy\n' +
      'Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n',
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(manager.get(started.id)?.state, 'awaiting_code');

  manager.submit(started.id, '4/0A-legacy-code');
  assert.deepEqual(second.written, ['4/0A-legacy-code\n']);
  second.stdout.write('Logged in as legacy@example.com.\n');
  second.child.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(manager.get(started.id)?.state, 'succeeded');
  assert.deepEqual(succeeded, [{ executable: path.normalize(agy), email: 'legacy@example.com' }]);
});

test('AntigravityLoginSessionManager surfaces actionable error when billing plan selection is required', async (t) => {
  const agy = await fakeAgyBinary(t);
  const fake = createFakeChild();
  const manager = new AntigravityLoginSessionManager({
    platform: 'win32',
    proxy: false,
    spawner: (() => {
      queueMicrotask(() => fake.child.emit('spawn'));
      return fake.child;
    }) as never,
  });
  t.after(() => manager.close());

  const started = await manager.start(agy);
  fake.stderr.write("Error: billing plan selection is required; run 'agy login' or launch interactively to select a plan\n");
  fake.child.emit('close', 1);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const failed = manager.get(started.id);
  assert.equal(failed?.state, 'failed');
  assert.equal(failed?.reason, 'PLAN_SELECTION_REQUIRED');
  assert.match(failed?.error ?? '', /agy login/);
});

test('localAccountCredentialStamp detects creating and removing antigravity-unified-session', async (t) => {
  const geminiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-stamp-'));
  t.after(() => fs.rm(geminiDir, { recursive: true, force: true }));
  const profile = {
    provider: 'antigravity' as const,
    node_id: 'local',
    executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    executable_args: [],
    web_search: 'disabled' as const,
    environment_keys: [],
    native_config: { kind: 'antigravity' as const, gemini_dir: geminiDir, app_data_dir: 'crossnode' },
  };
  const before = await localAccountCredentialStamp(profile);
  const flagFile = path.join(geminiDir, 'antigravity-unified-session');
  await fs.writeFile(flagFile, '1\n');
  const afterCreate = await localAccountCredentialStamp(profile);
  assert.notEqual(afterCreate, before);
  await fs.rm(flagFile);
  const afterDelete = await localAccountCredentialStamp(profile);
  assert.equal(afterDelete, before);

  // File storage mode: `agy login` writes to antigravity-cli; the ACP copy is Crossnode's own.
  for (const [directory, changes] of [['antigravity-cli', true], ['crossnode', false]] as const) {
    await fs.mkdir(path.join(geminiDir, directory), { recursive: true });
    const token = path.join(geminiDir, directory, 'antigravity-oauth-token-unified');
    await fs.writeFile(token, 'synthetic');
    assert.equal((await localAccountCredentialStamp(profile)) !== before, changes, directory);
    await fs.rm(token);
  }
});

test('AntigravityLoginSessionManager surfaces sanitized failure details via activeFor', async (t) => {
  const agy = await fakeAgyBinary(t);
  const fake = createFakeChild();
  const manager = new AntigravityLoginSessionManager({
    platform: 'win32',
    proxy: false,
    spawner: (() => {
      queueMicrotask(() => fake.child.emit('spawn'));
      return fake.child;
    }) as never,
  });
  t.after(() => manager.close());

  const started = await manager.start(agy);
  fake.stderr.write('token exchange rejected: 4/0A-secret-code-123456 at https://oauth2.googleapis.com/token\n');
  fake.child.emit('close', 1);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const recent = manager.activeFor(agy);
  assert.equal(recent?.id, started.id);
  assert.equal(recent?.state, 'failed');
  assert.match(recent?.error ?? '', /token exchange rejected/);
  assert.ok(!(recent?.error ?? '').includes('4/0A-secret-code-123456'));
  assert.ok(!(recent?.error ?? '').includes('https://oauth2.googleapis.com/token'));
});

test('extractAntigravityAccountMeta reads tier name and id from ACP _meta', () => {
  const meta = extractAntigravityAccountMeta({
    sessionId: 's1',
    _meta: {
      antigravity: {
        tier: {
          name: 'Google AI Ultra',
          id: 'g1-ultra-lite-tier',
          upgradeUri: 'https://antigravity.google/g1-upgrade',
        },
      },
    },
  });
  assert.deepEqual(meta, { subscription: 'Google AI Ultra', tier_id: 'g1-ultra-lite-tier' });
});

test('AgentAccounts supports antigravity_acp, pauses background polling while unauthenticated, and preserves email across tier refreshes', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const events: string[] = [];
  let clock = 1_000_000;
  const accounts = new AgentAccounts(db, (scope) => events.push(scope), () => clock);
  const profile = {
    provider: 'antigravity' as const,
    node_id: 'local',
    executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    executable_args: [],
    web_search: 'disabled' as const,
    environment_keys: [],
  };
  const key = agentAccountScope(profile, {} as Nodes);

  // Record unauthenticated -> stops automatic background refresh loop.
  accounts.record(key, unauthenticatedAntigravityAccount('AUTHENTICATION_REQUIRED'));
  const signedOut = accounts.snapshot('p1', key, 'antigravity');
  assert.equal(signedOut.source, 'antigravity_acp');
  assert.equal(signedOut.status, 'unauthenticated');
  assert.equal(accounts.needsRefresh(key), false);
  assert.equal(events.length, 1);

  // Login completes with email -> later ACP tier read without email retains email.
  clock += 1000;
  accounts.record(key, availableAntigravityAccount({ email: 'owner@example.com' }));
  clock += 1000;
  accounts.record(
    key,
    availableAntigravityAccount({ subscription: 'Google AI Ultra', tier_id: 'g1-ultra-lite-tier' }),
  );
  const signedIn = accounts.snapshot('p1', key, 'antigravity');
  assert.equal(signedIn.source, 'antigravity_acp');
  assert.equal(signedIn.status, 'available');
  assert.equal(signedIn.email, 'owner@example.com');
  assert.equal(signedIn.subscription, 'Google AI Ultra');
  assert.equal(signedIn.tier_id, 'g1-ultra-lite-tier');

  // Later logout clears email and pauses background polling again.
  clock += 1000;
  accounts.record(key, unauthenticatedAntigravityAccount('AUTHENTICATION_REQUIRED'));
  const loggedOutAgain = accounts.snapshot('p1', key, 'antigravity');
  assert.equal(loggedOutAgain.status, 'unauthenticated');
  assert.equal(loggedOutAgain.email, null);
  assert.equal(loggedOutAgain.subscription, null);
  assert.equal(accounts.needsRefresh(key), false);
});

test('DashboardQuotas pauses automatic Antigravity quota polling after auth_required until explicit refresh', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let clock = 10_000_000;
  let reads = 0;
  let blocked = false;
  let authRequiredEvents = 0;
  let nextResult: QuotaReaderResult = unavailableQuota('antigravity', 'auth_required');

  const quotas = new DashboardQuotas(
    db,
    {} as Nodes,
    async () => {
      reads++;
      return nextResult;
    },
    () => clock,
    {
      isAuthBlocked: () => blocked,
      onAuthRequired: () => {
        authRequiredEvents++;
        blocked = true;
      },
    },
  );
  t.after(() => quotas.close());

  const profile = {
    provider: 'antigravity' as const,
    node_id: 'local',
    executable: 'D:\\AntigravityCLI\\bin\\agy.exe',
    executable_args: [],
    web_search: 'disabled' as const,
    environment_keys: [],
  };
  const base: DashboardSnapshot = {
    schema_version: 1,
    project_id: 'p',
    conversation_id: 'c',
    team_conversation_id: null,
    session_id: null,
    agent_profile_id: 'p-agy',
    provider: 'antigravity',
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

  // First read hits auth_required and trips circuit breaker.
  await quotas.get(profile, base, true);
  assert.equal(reads, 1);
  assert.equal(authRequiredEvents, 1);

  // Even 10 minutes later, automatic dashboard reads must NOT re-spawn agy -p /quota.
  clock += 10 * 60_000;
  await quotas.get(profile, base, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(reads, 1);

  // After re-login clears the block, an explicit refresh resumes quota reads.
  blocked = false;
  nextResult = {
    source: 'antigravity_cli_quota',
    model_called: false,
    update: {
      version: 1,
      provider: 'antigravity',
      observed_at: new Date(clock).toISOString(),
      quota: {
        status: 'available',
        provider_label: 'Gemini',
        windows: [{ id: 'five_hour', unit: 'percent', used_percent: 5, window_minutes: 300 }],
      },
    },
  };
  const recovered = await quotas.get(profile, base, true);
  assert.equal(reads, 2);
  assert.equal(recovered.quota.status, 'available');
  assert.equal(recovered.quota.windows[0]?.used_percent, 5);
});
