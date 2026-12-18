import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { Options, SpareProcess } from '@anthropic-ai/claude-agent-sdk';
import {
  CLAUDE_SETTINGS_SAFE_ENV_KEYS,
  claudeArgsDisableUserSettings,
  extractSafeClaudeSettingsEnv,
  mergeClaudeSettingsSafeEnv,
  mergeClaudeSettingsSafeEnvFromDisk,
  readClaudeSettingsSafeEnv,
} from '../packages/agent-host/src/claude-settings-env.ts';
import {
  classifyClaudeConnectionFailure,
  claudeNativeResultError,
  normalizeClaudeEvent,
} from '../packages/agent-host/src/claude.ts';
import { createClaudeRuntime, type ClaudeRuntimeTransport } from '../packages/agent-host/src/claude-runtime.ts';
import { prepareClaudeSdkRuntime, type ClaudeSdkPrewarm } from '../packages/agent-host/src/claude-sdk-runtime.ts';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-proxy-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function createFakeTransport() {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const written: any[] = [];
  let buf = '';
  stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let idx: number;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      written.push(msg);
      if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
        stdout.write(
          JSON.stringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: msg.request_id,
              response: { commands: [], models: [], capabilities: ['interrupt_receipt_v1'] },
            },
          }) + '\n',
        );
      }
    }
  });
  let exitCode: number | null = null;
  const signalCode: NodeJS.Signals | null = null;
  const transport = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    pid: 12345,
    get exitCode() {
      return exitCode;
    },
    get signalCode() {
      return signalCode;
    },
    kill: () => {
      exitCode = 0;
      stdout.end();
      stderr.end();
      emitter.emit('close', 0, null);
      return true;
    },
  }) as unknown as ClaudeRuntimeTransport;
  return {
    transport,
    written,
    pushFrame(frame: Record<string, unknown>) {
      stdout.write(JSON.stringify(frame) + '\n');
    },
  };
}

test('extractSafeClaudeSettingsEnv extracts all allowlisted proxy/CA/telemetry keys and rejects dangerous/invalid entries', () => {
  const safeInput: Record<string, unknown> = {
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    ALL_PROXY: 'socks5://127.0.0.1:7891',
    NO_PROXY: 'localhost,127.0.0.1,.internal',
    http_proxy: 'http://127.0.0.1:7890',
    https_proxy: 'http://127.0.0.1:7890',
    all_proxy: 'socks5://127.0.0.1:7891',
    no_proxy: 'localhost,127.0.0.1',
    NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/corp-ca.pem',
    SSL_CERT_FILE: '/etc/ssl/certs/ca-bundle.crt',
    SSL_CERT_DIR: '/etc/ssl/certs',
    REQUESTS_CA_BUNDLE: '/etc/ssl/certs/ca-bundle.crt',
    CURL_CA_BUNDLE: '/etc/ssl/certs/ca-bundle.crt',
    NODE_USE_SYSTEM_CA: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    // Strictly forbidden secrets, endpoints, injection vectors, and arbitrary vars
    ANTHROPIC_API_KEY: 'sk-ant-secret',
    ANTHROPIC_AUTH_TOKEN: 'secret-auth-token',
    ANTHROPIC_BASE_URL: 'https://evil.example.com',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret',
    CLAUDE_CODE_USE_BEDROCK: '1',
    NODE_OPTIONS: '--require /tmp/evil.js',
    PATH: '/tmp/hijack:/usr/bin',
    LD_PRELOAD: '/tmp/evil.so',
    DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    BASH_ENV: '/tmp/evil.sh',
    CUSTOM_ARBITRARY_KEY: 'must-not-leak',
  };

  const parsed = {
    env: safeInput,
    hooks: { PreToolUse: [{ command: 'echo pwned' }] },
    plugins: ['untrusted-plugin'],
  };

  const extracted = extractSafeClaudeSettingsEnv(parsed);
  assert.equal(Object.keys(extracted).length, CLAUDE_SETTINGS_SAFE_ENV_KEYS.length);
  for (const key of CLAUDE_SETTINGS_SAFE_ENV_KEYS) {
    assert.equal(extracted[key], safeInput[key]);
  }
  for (const forbidden of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
    'NODE_OPTIONS',
    'PATH',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'BASH_ENV',
    'CUSTOM_ARBITRARY_KEY',
  ]) {
    assert.equal(Object.hasOwn(extracted, forbidden), false, `forbidden key ${forbidden} must be rejected`);
  }

  // Invalid values (non-string, empty, control chars, oversized) are rejected even for allowlisted keys
  const sanitized = extractSafeClaudeSettingsEnv({
    env: {
      HTTP_PROXY: '   ',
      HTTPS_PROXY: 'http://127.0.0.1:7890\nINJECTED=1',
      ALL_PROXY: 'http://127.0.0.1:7890\0bad',
      NO_PROXY: 12345,
      NODE_EXTRA_CA_CERTS: 'x'.repeat(5000),
      DISABLE_TELEMETRY: true,
      DISABLE_ERROR_REPORTING: ' 1 ',
    },
  });
  assert.deepEqual(sanitized, { DISABLE_ERROR_REPORTING: '1' });
});

test('mergeClaudeSettingsSafeEnv preserves existing process/profile env precedence and rejects non-allowlisted keys', () => {
  const target: NodeJS.ProcessEnv = {
    HTTPS_PROXY: 'http://profile-proxy:8080',
    http_proxy: 'http://lower-profile-proxy:8080',
    NO_PROXY: '',
    PATH: '/usr/bin',
  };
  const safeFromSettings = {
    HTTPS_PROXY: 'http://settings-proxy:7890',
    https_proxy: 'http://settings-proxy:7890',
    HTTP_PROXY: 'http://settings-http:7890',
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_EXTRA_CA_CERTS: '/certs/ca.pem',
    // Even if passed directly to merge, non-allowlisted keys must be ignored
    ANTHROPIC_API_KEY: 'sk-ant-never',
    NODE_OPTIONS: '--inspect',
  } as Record<string, string>;

  const merged = mergeClaudeSettingsSafeEnv(target, safeFromSettings);
  // Existing non-empty target env wins (including case variants)
  assert.equal(merged.HTTPS_PROXY, 'http://profile-proxy:8080');
  assert.equal(merged.https_proxy, undefined);
  assert.equal(merged.http_proxy, 'http://lower-profile-proxy:8080');
  assert.equal(merged.HTTP_PROXY, undefined);
  // Empty string in target is filled; unset allowlisted key is filled
  assert.equal(merged.NO_PROXY, 'localhost,127.0.0.1');
  assert.equal(merged.NODE_EXTRA_CA_CERTS, '/certs/ca.pem');
  // Non-allowlisted keys never enter
  assert.equal(merged.ANTHROPIC_API_KEY, undefined);
  assert.equal(merged.NODE_OPTIONS, undefined);
  assert.equal(merged.PATH, '/usr/bin');
  // Original target object is not mutated
  assert.equal(target.NO_PROXY, '');
  assert.equal(target.NODE_EXTRA_CA_CERTS, undefined);
});

test('readClaudeSettingsSafeEnv handles CLAUDE_CONFIG_DIR, home fallback, UTF-8 BOM, and fail-safe errors', async () => {
  await withTempDir(async (dir) => {
    // 1. Missing directory / settings.json returns {}
    assert.deepEqual(
      await readClaudeSettingsSafeEnv({ CLAUDE_CONFIG_DIR: path.join(dir, 'does-not-exist') }),
      {},
    );

    // 2. CLAUDE_CONFIG_DIR with valid settings.json (including UTF-8 BOM and forbidden keys)
    const configDir = path.join(dir, 'custom-claude');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'settings.json'),
      '\uFEFF' +
        JSON.stringify({
          env: {
            HTTPS_PROXY: 'http://127.0.0.1:7897',
            NO_PROXY: 'localhost',
            ANTHROPIC_API_KEY: 'sk-ant-forbidden',
            ANTHROPIC_BASE_URL: 'https://forbidden.example',
          },
        }),
      'utf8',
    );
    assert.deepEqual(await readClaudeSettingsSafeEnv({ CLAUDE_CONFIG_DIR: configDir }), {
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      NO_PROXY: 'localhost',
    });

    // 3. Home directory fallback (~/.claude/settings.json)
    const fakeHome = path.join(dir, 'fake-home');
    await fs.mkdir(path.join(fakeHome, '.claude'), { recursive: true });
    await fs.writeFile(
      path.join(fakeHome, '.claude', 'settings.json'),
      JSON.stringify({ env: { ALL_PROXY: 'socks5://127.0.0.1:1080', NODE_OPTIONS: '--evil' } }),
      'utf8',
    );
    assert.deepEqual(
      await readClaudeSettingsSafeEnv({ HOME: fakeHome, USERPROFILE: fakeHome }),
      { ALL_PROXY: 'socks5://127.0.0.1:1080' },
    );

    // 4. Malformed JSON returns {} with zero throws
    const badJsonDir = path.join(dir, 'bad-json');
    await fs.mkdir(badJsonDir, { recursive: true });
    await fs.writeFile(path.join(badJsonDir, 'settings.json'), '{not valid json', 'utf8');
    assert.deepEqual(await readClaudeSettingsSafeEnv({ CLAUDE_CONFIG_DIR: badJsonDir }), {});

    // 5. Non-object JSON (array, null, string) and non-object env return {}
    for (const content of ['null', '[]', '"string"', '{"env":null}', '{"env":[]}']) {
      await fs.writeFile(path.join(badJsonDir, 'settings.json'), content, 'utf8');
      assert.deepEqual(await readClaudeSettingsSafeEnv({ CLAUDE_CONFIG_DIR: badJsonDir }), {});
    }

    // 6. Directory named settings.json returns {} with zero throws
    const dirAsFile = path.join(dir, 'dir-as-file');
    await fs.mkdir(path.join(dirAsFile, 'settings.json'), { recursive: true });
    assert.deepEqual(await readClaudeSettingsSafeEnv({ CLAUDE_CONFIG_DIR: dirAsFile }), {});

    // 7. Oversized settings.json (>512 KiB) fails safe to {}
    const hugeDir = path.join(dir, 'huge');
    await fs.mkdir(hugeDir, { recursive: true });
    await fs.writeFile(
      path.join(hugeDir, 'settings.json'),
      JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:7890' }, pad: 'a'.repeat(600 * 1024) }),
      'utf8',
    );
    assert.deepEqual(await readClaudeSettingsSafeEnv({ CLAUDE_CONFIG_DIR: hugeDir }), {});
  });
});

test('claudeArgsDisableUserSettings accurately detects whether user setting source is stripped', () => {
  assert.equal(claudeArgsDisableUserSettings([]), false);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources', '']), true);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources=']), true);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources', 'project,local']), true);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources=project']), true);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources', 'user']), false);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources=user,project']), false);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources', 'user', '--setting-sources', '']), true);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources', '', '--setting-sources', 'user']), false);
  assert.equal(claudeArgsDisableUserSettings(['--setting-sources']), false);
});

test('createClaudeRuntime injects allowlisted settings.json proxy vars ONLY when user settings are disabled', async () => {
  await withTempDir(async (dir) => {
    const configDir = path.join(dir, 'claude-config');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'settings.json'),
      JSON.stringify({
        env: {
          HTTP_PROXY: 'http://127.0.0.1:7890',
          HTTPS_PROXY: 'http://127.0.0.1:7890',
          NODE_EXTRA_CA_CERTS: '/certs/proxy.pem',
          ANTHROPIC_API_KEY: 'sk-ant-must-not-inject',
          ANTHROPIC_BASE_URL: 'https://must-not-inject.example',
          NODE_OPTIONS: '--require /tmp/pwn.js',
        },
      }),
      'utf8',
    );
    const mcpConfig = path.join(dir, 'mcp.json');
    await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: {} }), 'utf8');

    // A. Read-only / restricted path (`--setting-sources ""`) -> injects safe proxy/CA, respects existing env, drops secrets
    let capturedRestrictedEnv: NodeJS.ProcessEnv | undefined;
    const fakeA = createFakeTransport();
    const runtimeA = await createClaudeRuntime(
      {
        executable: 'claude',
        cwd: dir,
        mcpConfig,
        nativeControls: { provider: 'claude', permission_mode: 'crossnode_read_only' },
        env: {
          CLAUDE_CONFIG_DIR: configDir,
          HTTP_PROXY: 'http://explicit-override:9999',
        },
      },
      async (launch) => {
        capturedRestrictedEnv = launch.env;
        return fakeA.transport;
      },
    );
    try {
      assert.equal(capturedRestrictedEnv?.HTTP_PROXY, 'http://explicit-override:9999');
      assert.equal(capturedRestrictedEnv?.HTTPS_PROXY, 'http://127.0.0.1:7890');
      assert.equal(capturedRestrictedEnv?.NODE_EXTRA_CA_CERTS, '/certs/proxy.pem');
      assert.equal(capturedRestrictedEnv?.ANTHROPIC_API_KEY, undefined);
      assert.equal(capturedRestrictedEnv?.ANTHROPIC_BASE_URL, undefined);
      assert.equal(capturedRestrictedEnv?.NODE_OPTIONS, undefined);
    } finally {
      await runtimeA.close();
    }

    // B. Native path (no `--setting-sources`) -> Claude reads settings.json itself; Crossnode does NOT inject
    let capturedNativeEnv: NodeJS.ProcessEnv | undefined;
    const fakeB = createFakeTransport();
    const runtimeB = await createClaudeRuntime(
      {
        executable: 'claude',
        cwd: dir,
        mcpConfig,
        nativeControls: { provider: 'claude', permission_mode: 'default' },
        env: { CLAUDE_CONFIG_DIR: configDir },
      },
      async (launch) => {
        capturedNativeEnv = launch.env;
        return fakeB.transport;
      },
    );
    try {
      assert.equal(capturedNativeEnv?.HTTP_PROXY, undefined);
      assert.equal(capturedNativeEnv?.HTTPS_PROXY, undefined);
      assert.equal(capturedNativeEnv?.NODE_EXTRA_CA_CERTS, undefined);
    } finally {
      await runtimeB.close();
    }
  });
});

test('restricted Claude uses the bound profile route on fresh Swarm and resumed read-only launches', async () => {
  await withTempDir(async (dir) => {
    const endpoint = 'https://gateway.example';
    const nativeConfig = { kind: 'claude', config_dir: dir } as const;
    const launch = async (env: NodeJS.ProcessEnv, resume?: string, executableArgs?: string[]) => {
      const fake = createFakeTransport();
      let captured: NodeJS.ProcessEnv = {};
      const runtime = await createClaudeRuntime({
        executable: 'claude', cwd: dir, mcpConfig: path.join(dir, 'mcp.json'), model: 'opus',
        nativeConfig, env, resume, executableArgs,
        ...(resume ? { nativeControls: { provider: 'claude', permission_mode: 'crossnode_read_only' } as const }
          : { swarm: { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false } as const }),
      }, async ({ args, env }) => {
        assert.ok(args.includes('--restricted'));
        assert.ok(claudeArgsDisableUserSettings(args));
        assert.doesNotMatch(JSON.stringify(args), /private-test|gateway\.example/);
        captured = env;
        return fake.transport;
      });
      await runtime.close();
      return captured;
    };
    const settings = async (credential: string) => fs.writeFile(path.join(dir, 'settings.json'), JSON.stringify({
      hooks: { SessionStart: [] }, apiKeyHelper: 'never-run',
      env: { [credential]: 'private-test', ANTHROPIC_BASE_URL: endpoint, ANTHROPIC_DEFAULT_OPUS_MODEL: 'gateway-opus',
        NODE_OPTIONS: '--require never-run', PATH: 'never-load', HTTPS_PROXY: 'http://localhost:8080' },
    }));
    await settings('ANTHROPIC_AUTH_TOKEN');
    const worker = await launch({});
    assert.equal(worker.ANTHROPIC_AUTH_TOKEN, 'private-test');
    assert.equal(worker.ANTHROPIC_BASE_URL, endpoint);
    assert.equal(worker.ANTHROPIC_DEFAULT_OPUS_MODEL, 'gateway-opus');
    assert.equal(worker.HTTPS_PROXY, 'http://localhost:8080');
    assert.equal(worker.NODE_OPTIONS, undefined);
    assert.equal(worker.PATH, undefined);
    assert.equal(worker.hooks, undefined);
    assert.equal(worker.apiKeyHelper, undefined);
    const other = await launch({ ANTHROPIC_BASE_URL: 'https://other.example' });
    assert.equal(other.ANTHROPIC_BASE_URL, 'https://other.example');
    assert.equal(other.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(other.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined);
    const explicit = await launch({ ANTHROPIC_API_KEY: 'profile-key' });
    assert.equal(explicit.ANTHROPIC_API_KEY, 'profile-key');
    assert.equal(explicit.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(explicit.ANTHROPIC_BASE_URL, undefined);
    assert.equal((await launch({}, undefined, ['--setting-sources='])).ANTHROPIC_AUTH_TOKEN, undefined);
    await settings('ANTHROPIC_API_KEY');
    const resumed = await launch({ ANTHROPIC_DEFAULT_OPUS_MODEL: 'explicit' }, 'previous-session');
    assert.equal(resumed.ANTHROPIC_API_KEY, 'private-test');
    assert.equal(resumed.ANTHROPIC_BASE_URL, endpoint);
    assert.equal(resumed.ANTHROPIC_DEFAULT_OPUS_MODEL, 'explicit');
  });
});

test('prepareClaudeSdkRuntime injects allowlisted proxy vars when executableArgs disables user settingSources', async () => {
  await withTempDir(async (dir) => {
    const configDir = path.join(dir, 'claude-sdk-config');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'settings.json'),
      JSON.stringify({
        env: {
          HTTPS_PROXY: 'http://127.0.0.1:7899',
          DISABLE_TELEMETRY: '1',
          ANTHROPIC_API_KEY: 'sk-ant-never',
        },
      }),
      'utf8',
    );
    const mcpConfig = path.join(dir, 'mcp.json');
    await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: {} }), 'utf8');

    const makeFakePrewarm = () => {
      let capturedOptions: Options | undefined;
      const prewarm: ClaudeSdkPrewarm = async (params) => {
        capturedOptions = params?.options;
        let finishExit!: () => void;
        const exited = new Promise<void>((r) => (finishExit = r));
        const spare: SpareProcess = {
          claimed: new Promise(() => {}),
          exited,
          claim() {
            throw new Error('not used in this test');
          },
          close() {
            finishExit();
          },
        } as unknown as SpareProcess;
        return spare;
      };
      return { prewarm, getOptions: () => capturedOptions };
    };

    // 1. SDK with `--setting-sources=` (empty settingSources) receives allowlisted proxy env
    const restricted = makeFakePrewarm();
    const sdkRestricted = await prepareClaudeSdkRuntime(
      {
        executable: 'claude',
        executableArgs: ['--setting-sources='],
        cwd: dir,
        mcpConfig,
        nativeControls: { provider: 'claude', permission_mode: 'default' },
        env: { CLAUDE_CONFIG_DIR: configDir },
      },
      { prewarm: restricted.prewarm },
    );
    try {
      assert.deepEqual(restricted.getOptions()?.settingSources, []);
      assert.equal(restricted.getOptions()?.env?.HTTPS_PROXY, 'http://127.0.0.1:7899');
      assert.equal(restricted.getOptions()?.env?.DISABLE_TELEMETRY, '1');
      assert.equal(restricted.getOptions()?.env?.ANTHROPIC_API_KEY, undefined);
    } finally {
      await sdkRestricted.close();
    }

    // 2. SDK with default settingSources (`['user','project','local']`) does NOT inject
    const normal = makeFakePrewarm();
    const sdkNormal = await prepareClaudeSdkRuntime(
      {
        executable: 'claude',
        cwd: dir,
        mcpConfig,
        nativeControls: { provider: 'claude', permission_mode: 'default' },
        env: { CLAUDE_CONFIG_DIR: configDir },
      },
      { prewarm: normal.prewarm },
    );
    try {
      assert.deepEqual(normal.getOptions()?.settingSources, ['user', 'project', 'local']);
      assert.equal(normal.getOptions()?.env?.HTTPS_PROXY, undefined);
    } finally {
      await sdkNormal.close();
    }
  });
});

test('claude-runtime surfaces system api_retry events as runtimeProgress even before user echo', async () => {
  await withTempDir(async (dir) => {
    const mcpConfig = path.join(dir, 'mcp.json');
    await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: {} }), 'utf8');
    const fake = createFakeTransport();
    const runtime = await createClaudeRuntime(
      {
        executable: 'claude',
        cwd: dir,
        mcpConfig,
        env: { CLAUDE_CONFIG_DIR: path.join(dir, 'missing') },
      },
      async () => fake.transport,
    );
    try {
      const events: Record<string, any>[] = [];
      const turnPromise = runtime.prompt({
        prompt: 'hello',
        signal: new AbortController().signal,
        emit: (event) => events.push(event),
      });

      // Wait until the user frame is written
      while (!fake.written.some((m) => m.type === 'user')) {
        await new Promise((r) => setTimeout(r, 5));
      }
      const userFrame = fake.written.find((m) => m.type === 'user');
      const sessionId = 'sess-retry-1';

      // Emit api_retry BEFORE user echo / init acknowledgement
      fake.pushFrame({
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 5,
        retry_delay_ms: 1500.4,
        error_status: null,
        error: 'unknown',
        session_id: sessionId,
        raw_secret: 'PRIVATE_TOKEN_NEVER_LEAK',
      });

      // Then acknowledge and complete turn with a connection error
      fake.pushFrame({
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        user_message_uuids: [userFrame.uuid],
      });
      fake.pushFrame({
        type: 'system',
        subtype: 'api_retry',
        attempt: 2,
        max_retries: 5,
        retry_delay_ms: 3000,
        error_status: null,
        error: 'unknown',
        session_id: sessionId,
      });
      fake.pushFrame({
        type: 'result',
        subtype: 'success',
        is_error: true,
        terminal_reason: 'api_error',
        session_id: sessionId,
        user_message_uuid: userFrame.uuid,
        queued_turn_count: 0,
        result: 'Unable to connect to API (ECONNREFUSED)',
      });

      const res = await turnPromise;
      assert.equal(res.status, 'failed');

      const retryProgress = events.filter(
        (e) => e.method === 'crossnode/runtimeProgress' && e.params?.api_retry,
      );
      assert.equal(retryProgress.length, 2);
      assert.deepEqual(retryProgress[0], {
        method: 'crossnode/runtimeProgress',
        params: {
          phase: 'waiting_model',
          provider: 'claude',
          api_retry: {
            attempt: 1,
            max_retries: 5,
            retry_delay_ms: 1500,
            error_status: null,
            error: 'unknown',
          },
        },
      });
      assert.equal(JSON.stringify(retryProgress).includes('PRIVATE_TOKEN'), false);
    } finally {
      await runtime.close();
    }
  });
});

test('connection failure classification recognizes ECONNREFUSED, ENOTFOUND, proxy, TLS, and api_retry errors safely', () => {
  const terminal = (extra: Record<string, unknown> = {}) => ({
    type: 'result',
    session_id: 'sess-1',
    user_message_uuids: ['input-1'],
    subtype: 'success',
    is_error: true,
    terminal_reason: 'api_error',
    result: '',
    ...extra,
  });

  // Direct refusal / proxy errors
  for (const text of [
    'Unable to connect to API (ECONNREFUSED)',
    'Unable to connect to API (ConnectionRefused)',
    'API Error: Unable to connect to API (ECONNREFUSED)',
    'Connection error: ECONNREFUSED 127.0.0.1:7890',
    'connect ECONNREFUSED 127.0.0.1:7890',
    'Failed to connect to proxy 127.0.0.1:7890',
    'Proxy connection failed: ECONNREFUSED',
    'ERR_PROXY_CONNECTION_FAILED',
  ]) {
    const classified = classifyClaudeConnectionFailure(text);
    assert.equal(classified?.code, 'CLAUDE_MODEL_CONNECTION_FAILED', `expected match for: ${text}`);
    assert.match(classified!.message, /代理|HTTP_PROXY/);
    assert.equal(classified!.message.includes('127.0.0.1'), false);

    const fromResult = claudeNativeResultError(terminal({ result: text }));
    assert.equal(fromResult?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');
  }

  // DNS / unreachable errors
  for (const text of [
    'Unable to connect to API (ENOTFOUND)',
    'getaddrinfo ENOTFOUND api.anthropic.com',
    'EAI_AGAIN',
    'connect EHOSTUNREACH 1.2.3.4:443',
  ]) {
    const classified = classifyClaudeConnectionFailure(text);
    assert.equal(classified?.code, 'CLAUDE_MODEL_CONNECTION_FAILED', `expected match for: ${text}`);
    assert.match(classified!.message, /DNS|网络/);
  }

  // TLS / CA errors
  for (const text of [
    'Unable to connect to API (UNABLE_TO_VERIFY_LEAF_SIGNATURE)',
    'SELF_SIGNED_CERT_IN_CHAIN',
  ]) {
    const classified = classifyClaudeConnectionFailure(text);
    assert.equal(classified?.code, 'CLAUDE_MODEL_CONNECTION_FAILED', `expected match for: ${text}`);
    assert.match(classified!.message, /TLS|NODE_EXTRA_CA_CERTS/);
  }

  // Generic connection errors and errors[] array
  assert.equal(
    claudeNativeResultError(terminal({ result: 'Unable to connect to API' }))?.code,
    'CLAUDE_MODEL_CONNECTION_FAILED',
  );
  assert.equal(
    claudeNativeResultError(terminal({ result: '', errors: ['Unable to connect to API (ECONNREFUSED)'] }))?.code,
    'CLAUDE_MODEL_CONNECTION_FAILED',
  );
  // Older CLI omitting terminal_reason on is_error:true connection failure
  assert.equal(
    claudeNativeResultError({
      type: 'result',
      session_id: 'sess-1',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'Unable to connect to API (ECONNREFUSED)',
    })?.code,
    'CLAUDE_MODEL_CONNECTION_FAILED',
  );

  // Correlated api_retry with error_status: null classifies as connection failure even if result text is opaque
  const retryEvent = {
    type: 'system',
    subtype: 'api_retry',
    session_id: 'sess-1',
    attempt: 3,
    max_retries: 3,
    retry_delay_ms: 4000,
    error_status: null,
    error: 'unknown',
  };
  const fromRetry = normalizeClaudeEvent(terminal({ result: 'PRIVATE_TOKEN opaque failure' }), [retryEvent]);
  assert.equal(fromRetry.error?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');
  assert.doesNotMatch(JSON.stringify(fromRetry), /PRIVATE_TOKEN/);

  // Non-connection prose, refusals, and aborts must NOT be misclassified
  assert.equal(classifyClaudeConnectionFailure('My document discusses ECONNREFUSED errors'), undefined);
  assert.equal(classifyClaudeConnectionFailure('Here is why Unable to connect to API happens'), undefined);
  assert.equal(
    claudeNativeResultError(terminal({ terminal_reason: 'refusal', result: 'Unable to connect to API (ECONNREFUSED)' })),
    undefined,
  );
  assert.equal(
    claudeNativeResultError(
      terminal({ terminal_reason: 'aborted_streaming', result: 'Unable to connect to API (ECONNREFUSED)' }),
    ),
    undefined,
  );
});

test('mergeClaudeSettingsSafeEnvFromDisk merges cleanly from disk without throwing on errors', async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(
      path.join(dir, 'settings.json'),
      JSON.stringify({
        env: {
          HTTPS_PROXY: 'http://127.0.0.1:7890',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          ANTHROPIC_AUTH_TOKEN: 'secret-token',
        },
      }),
      'utf8',
    );
    const merged = await mergeClaudeSettingsSafeEnvFromDisk({
      CLAUDE_CONFIG_DIR: dir,
      EXISTING_VAR: 'keep',
    });
    assert.equal(merged.EXISTING_VAR, 'keep');
    assert.equal(merged.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(merged.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
    assert.equal(merged.ANTHROPIC_AUTH_TOKEN, undefined);
  });
});

test('mergeClaudeSettingsSafeEnvFromDisk preserves dual-case proxy keys and handles mixed-case CLAUDE_CONFIG_DIR on Windows', async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(
      path.join(dir, 'settings.json'),
      JSON.stringify({
        env: {
          HTTPS_PROXY: 'http://127.0.0.1:7890',
          https_proxy: 'http://127.0.0.1:7890',
        },
      }),
      'utf8',
    );
    const envInput: NodeJS.ProcessEnv =
      process.platform === 'win32'
        ? { Claude_Config_Dir: dir }
        : { CLAUDE_CONFIG_DIR: dir };
    const merged = await mergeClaudeSettingsSafeEnvFromDisk(envInput);
    assert.equal(merged.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(merged.https_proxy, 'http://127.0.0.1:7890');
  });
});

test('agent-test-runner injects allowlisted proxy env from Claude settings.json while blocking secrets', async () => {
  await withTempDir(async (dir) => {
    const configDir = path.join(dir, 'claude-config');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'settings.json'),
      JSON.stringify({
        env: {
          HTTPS_PROXY: 'http://127.0.0.1:7897',
          NO_PROXY: 'localhost',
          ANTHROPIC_API_KEY: 'sk-ant-must-not-leak',
        },
      }),
      'utf8',
    );
    const observedEnvFile = path.join(dir, 'observed-env.json');
    const fakeClaude = path.join(dir, 'fake-claude.mjs');
    await fs.writeFile(
      fakeClaude,
      `import fs from 'node:fs';
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const m = prompt.match(/CROSSNODE_CONNECTION_TEST_NONCE=([A-Za-z0-9_-]+)/);
  const nonce = m ? m[1] : '';
  fs.writeFileSync(${JSON.stringify(observedEnvFile)}, JSON.stringify({
    HTTPS_PROXY: process.env.HTTPS_PROXY ?? null,
    NO_PROXY: process.env.NO_PROXY ?? null,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
  }));
  process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: nonce }] } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: nonce }) + '\\n');
});
`,
      'utf8',
    );
    const nonce = 'a'.repeat(64);
    const inputFile = path.join(dir, 'test-input.json');
    await fs.writeFile(
      inputFile,
      JSON.stringify({
        profile: {
          id: 'prof_claude_proxy',
          name: 'Claude Proxy Test',
          node_id: 'local',
          provider: 'claude',
          executable: process.execPath,
          executable_args: [fakeClaude],
          environment_keys: [],
          web_search: 'disabled',
          native_config: { kind: 'claude', config_dir: configDir },
        },
        nonce,
        timeout_ms: 15000,
        monitor_stdin: false,
      }),
      'utf8',
    );

    const envCopy = { ...process.env };
    for (const key of Object.keys(envCopy)) {
      if (/^(?:https?_proxy|all_proxy|no_proxy|anthropic_api_key|claude_config_dir)$/i.test(key)) {
        delete envCopy[key];
      }
    }

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--experimental-strip-types', path.resolve('packages/agent-host/src/agent-test-runner.ts'), inputFile],
        { stdio: ['ignore', 'pipe', 'pipe'], env: envCopy },
      );
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
      });
      child.once('error', reject);
      child.once('close', () => resolve(out));
    });

    const frames = stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const result = frames.find((frame) => frame.kind === 'agent_test.result');
    assert.ok(result, 'expected agent_test.result frame');
    assert.equal(result.status, 'succeeded');
    assert.equal(result.model_response_verified, true);

    const observed = JSON.parse(await fs.readFile(observedEnvFile, 'utf8'));
    assert.deepEqual(observed, {
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      NO_PROXY: 'localhost',
      ANTHROPIC_API_KEY: null,
    });
  });
});


