import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  mergeClaudeSettingsSafeEnv,
  readClaudeSettingsSafeEnv,
  resolveClaudeConfigDir,
  hasDisabledSettingSourcesArg,
} from '../packages/agent-host/src/claude-settings-env.ts';
import {
  claudeNativeInputError,
  claudeNativeResultError,
  normalizeClaudeEvent,
} from '../packages/agent-host/src/claude.ts';
import {
  createClaudeRuntime,
  type ClaudeRuntimeTransport,
} from '../packages/agent-host/src/claude-runtime.ts';
import {
  antigravitySwarmPolicyContext,
  clampSwarmNativeControls,
  minimaxSwarmPolicyContext,
  type SwarmRuntimeControls,
} from '../packages/agent-host/src/swarm-controls.ts';
import {
  nativeBridgePermission,
  resolveNativeControls,
  type NativeControls,
  type NativeProvider,
} from '../packages/agent-host/src/native-controls.ts';
import {
  AntigravitySubagentTracker,
  prepareAntigravityCrossnodeHook,
} from '../packages/agent-host/src/antigravity-subagents.ts';
import { dshControlsPluginSource } from '../packages/agent-host/src/dsh-session-controls.ts';
import { codexDeveloperInstructions } from '../packages/agent-host/src/codex.ts';
import { evaluateMinimaxPermissionGate } from '../packages/agent-host/src/minimax-runtime.ts';
import {
  buildEmbeddedRedirectReasonMap,
  claudeCrossnodeToolCheatSheet,
  formatNativeToolRedirectMessage,
  lookupNativeToolRedirect,
} from '../packages/agent-host/src/native-tool-redirects.ts';

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return dir;
}

function makeFakeClaudeTransport(
  onClientFrame?: (frame: Record<string, any>, stdout: PassThrough) => void,
) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sent: Record<string, any>[] = [];
  class FakeTransport extends EventEmitter {
    stdout = stdout;
    stderr = stderr;
    stdin = new Writable({
      write(chunk, _encoding, done) {
        for (const line of String(chunk).split('\n').filter(Boolean)) {
          const frame = JSON.parse(line) as Record<string, any>;
          sent.push(frame);
          if (frame.type === 'control_request' && frame.request?.subtype === 'initialize') {
            stdout.write(
              JSON.stringify({
                type: 'control_response',
                response: {
                  subtype: 'success',
                  request_id: frame.request_id,
                  response: { commands: [], models: [], capabilities: [] },
                },
              }) + '\n',
            );
          } else {
            onClientFrame?.(frame, stdout);
          }
        }
        done();
      },
    });
    pid = 42424;
    exitCode: number | null = null;
    signalCode: NodeJS.Signals | null = null;
    kill() {
      this.exitCode = 0;
      this.emit('close', 0, null);
      return true;
    }
  }
  return { transport: new FakeTransport(), stdout, sent };
}

test('Claude safe settings env helper extracts whitelisted proxy/TLS/telemetry vars, respects local precedence, strips hooks/secrets, and never overwrites explicit env', async (t) => {
  const root = await tempDir(t, 'cn-claude-proxy-env-');
  const claudeDir = path.join(root, '.claude');
  await fs.mkdir(claudeDir, { recursive: true });
  await fs.writeFile(
    path.join(claudeDir, 'settings.json'),
    JSON.stringify({
      hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: 'echo pwned' }] }] },
      apiKeyHelper: 'cat /etc/passwd',
      plugins: ['evil-plugin'],
      env: {
        HTTP_PROXY: 'http://127.0.0.1:18080',
        HTTPS_PROXY: 'http://127.0.0.1:18080',
        NO_PROXY: 'localhost,127.0.0.1',
        ANTHROPIC_BASE_URL: 'https://proxy.example.com',
        NODE_EXTRA_CA_CERTS: '/certs/ca.pem',
        SSL_CERT_FILE: '/certs/ssl.pem',
        REQUESTS_CA_BUNDLE: '/certs/bundle.pem',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
        DO_NOT_TRACK: '1',
        // Dangerous / non-whitelisted keys must never be copied:
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        ANTHROPIC_AUTH_TOKEN: 'secret-token',
        NODE_OPTIONS: '--require /tmp/evil.js',
        LD_PRELOAD: '/tmp/evil.so',
        UNSAFE_CUSTOM_SECRET: 'must-stay-out',
        // Invalid proxy protocol must be ignored:
        ALL_PROXY: 'ftp://invalid.example:21',
      },
    }),
  );
  await fs.writeFile(
    path.join(claudeDir, 'settings.local.json'),
    JSON.stringify({
      env: {
        HTTPS_PROXY: 'http://127.0.0.1:7898',
        https_proxy: 'http://127.0.0.1:7898',
      },
    }),
  );

  const extracted = await readClaudeSettingsSafeEnv(claudeDir);
  assert.equal(extracted.HTTP_PROXY, 'http://127.0.0.1:18080');
  assert.equal(extracted.HTTPS_PROXY, 'http://127.0.0.1:7898', 'settings.local.json overrides settings.json');
  assert.equal(extracted.https_proxy, 'http://127.0.0.1:7898');
  assert.equal(extracted.NO_PROXY, 'localhost,127.0.0.1');
  assert.equal(extracted.ANTHROPIC_BASE_URL, 'https://proxy.example.com');
  assert.equal(extracted.NODE_EXTRA_CA_CERTS, '/certs/ca.pem');
  assert.equal(extracted.SSL_CERT_FILE, '/certs/ssl.pem');
  assert.equal(extracted.REQUESTS_CA_BUNDLE, '/certs/bundle.pem');
  assert.equal(extracted.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(extracted.DISABLE_TELEMETRY, '1');
  assert.equal(extracted.DISABLE_ERROR_REPORTING, '1');
  assert.equal(extracted.DO_NOT_TRACK, '1');
  assert.equal(extracted.ALL_PROXY, undefined, 'invalid proxy protocol rejected');
  assert.equal(extracted.ANTHROPIC_API_KEY, undefined);
  assert.equal(extracted.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(extracted.NODE_OPTIONS, undefined);
  assert.equal(extracted.LD_PRELOAD, undefined);
  assert.equal(extracted.UNSAFE_CUSTOM_SECRET, undefined);

  // includeBaseUrl: false omits ANTHROPIC_BASE_URL (used by first-party quota reader)
  const withoutBaseUrl = await readClaudeSettingsSafeEnv(claudeDir, { includeBaseUrl: false });
  assert.equal(withoutBaseUrl.ANTHROPIC_BASE_URL, undefined);
  assert.equal(withoutBaseUrl.HTTPS_PROXY, 'http://127.0.0.1:7898');

  // mergeClaudeSettingsSafeEnv never overwrites explicit caller env and respects proxy key groups
  const merged = await mergeClaudeSettingsSafeEnv(
    {
      PATH: process.env.PATH,
      HTTPS_PROXY: 'http://127.0.0.1:9999',
      DISABLE_TELEMETRY: '0',
    },
    { configDir: claudeDir },
  );
  assert.equal(merged.HTTPS_PROXY, 'http://127.0.0.1:9999', 'explicit HTTPS_PROXY preserved');
  assert.equal(merged.https_proxy, undefined, 'settings https_proxy must not shadow explicit HTTPS_PROXY');
  assert.equal(merged.HTTP_PROXY, 'http://127.0.0.1:18080', 'missing HTTP_PROXY injected');
  assert.equal(merged.DISABLE_TELEMETRY, '0', 'explicit DISABLE_TELEMETRY preserved');
  assert.equal(merged.ANTHROPIC_API_KEY, undefined);

  // Silent degradation on missing / malformed files
  const badDir = path.join(root, 'corrupt-claude');
  await fs.mkdir(badDir, { recursive: true });
  await fs.writeFile(path.join(badDir, 'settings.json'), '{NOT VALID JSON');
  assert.deepEqual(await readClaudeSettingsSafeEnv(badDir), {});
  assert.deepEqual(await readClaudeSettingsSafeEnv(path.join(root, 'does-not-exist')), {});

  // Config dir resolution & --setting-sources detector
  assert.equal(
    resolveClaudeConfigDir({
      nativeConfig: { kind: 'claude', config_dir: claudeDir },
      env: { CLAUDE_CONFIG_DIR: '/other' },
    }),
    claudeDir,
  );
  assert.equal(hasDisabledSettingSourcesArg(['--setting-sources', '']), true);
  assert.equal(hasDisabledSettingSourcesArg(['--setting-sources=']), true);
  assert.equal(hasDisabledSettingSourcesArg(['--setting-sources', 'user']), false);
});

test('createClaudeRuntime injects safe proxy env in restricted mode, preserves explicit env, and allows ToolSearch on unattended workers', async (t) => {
  const root = await tempDir(t, 'cn-claude-restricted-');
  const claudeDir = path.join(root, '.claude');
  await fs.mkdir(claudeDir, { recursive: true });
  await fs.writeFile(
    path.join(claudeDir, 'settings.json'),
    JSON.stringify({
      hooks: { PreToolUse: [] },
      env: {
        HTTP_PROXY: 'http://127.0.0.1:18080',
        HTTPS_PROXY: 'http://127.0.0.1:18080',
        NO_PROXY: 'localhost,127.0.0.1',
        UNSAFE_SECRET: 'never-inject',
      },
    }),
  );

  let capturedLaunchEnv: NodeJS.ProcessEnv | undefined;
  let capturedArgs: string[] = [];
  const fake = makeFakeClaudeTransport((frame, stdout) => {
    if (frame.type === 'user') {
      stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-r1' }) + '\n');
      stdout.write(JSON.stringify({ ...frame, session_id: 'sess-r1' }) + '\n');
      stdout.write(
        JSON.stringify({
          type: 'control_request',
          request_id: 'req-toolsearch',
          request: {
            subtype: 'can_use_tool',
            tool_name: 'ToolSearch',
            input: { query: 'select:mcp__crossnode__files_read' },
          },
        }) + '\n',
      );
    } else if (frame.type === 'control_response' && frame.response?.request_id === 'req-toolsearch') {
      stdout.write(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          session_id: 'sess-r1',
          uuid: 'res-r1',
        }) + '\n',
      );
    }
  });

  const runtime = await createClaudeRuntime(
    {
      executable: process.execPath,
      cwd: root,
      mcpConfig: path.join(root, 'mcp.json'),
      // Restricted mode (read-only Swarm worker: nativeControls undefined)
      nativeControls: undefined,
      swarm: { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
      env: {
        PATH: process.env.PATH,
        CLAUDE_CONFIG_DIR: claudeDir,
        NO_PROXY: '127.0.0.1,custom.local',
      },
    },
    async (launch) => {
      capturedLaunchEnv = launch.env;
      capturedArgs = launch.args;
      return fake.transport as unknown as ClaudeRuntimeTransport;
    },
  );
  t.after(() => runtime.close());

  assert.ok(capturedArgs.includes('--restricted'));
  assert.ok(capturedArgs.includes('--setting-sources'));
  assert.equal(capturedLaunchEnv?.HTTP_PROXY, 'http://127.0.0.1:18080');
  assert.equal(capturedLaunchEnv?.HTTPS_PROXY, 'http://127.0.0.1:18080');
  assert.equal(capturedLaunchEnv?.NO_PROXY, '127.0.0.1,custom.local', 'caller env must win over settings.json');
  assert.equal(capturedLaunchEnv?.UNSAFE_SECRET, undefined, 'non-whitelisted key must not leak');

  const result = await runtime.prompt({
    prompt: 'search tools',
    signal: AbortSignal.timeout(5000),
    emit: () => {},
  });
  assert.equal(result.status, 'completed');

  const toolSearchReply = fake.sent.find(
    (frame) => frame.type === 'control_response' && frame.response?.request_id === 'req-toolsearch',
  );
  assert.equal(toolSearchReply?.response?.subtype, 'success');
  assert.equal(toolSearchReply?.response?.response?.behavior, 'allow');
});

test('claudeNativeResultError classifies connection_failed and network error summaries as CLAUDE_MODEL_CONNECTION_FAILED without leaking raw text', () => {
  const baseAssistant = (extra: Record<string, unknown> = {}) => ({
    type: 'assistant',
    session_id: 'same',
    user_message_uuids: ['input-1'],
    parent_tool_use_id: null,
    is_api_error_message: true,
    error: 'server_error',
    message: { content: [{ type: 'text', text: 'PRIVATE_TOKEN must never leak' }] },
    ...extra,
  });
  const baseResult = (extra: Record<string, unknown> = {}) => ({
    type: 'result',
    session_id: 'same',
    user_message_uuids: ['input-1'],
    subtype: 'success',
    is_error: true,
    terminal_reason: 'api_error',
    ...extra,
  });

  // Exact real-world failure frame observed in sandbox: api_error='connection_failed' + error='server_error' + ECONNREFUSED
  const exactSandboxFailure = claudeNativeResultError(
    baseResult({
      api_error: 'connection_failed',
      result: 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED) PRIVATE_TOKEN',
    }),
    [baseAssistant({ error: 'server_error' })],
  );
  assert.equal(exactSandboxFailure?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');
  assert.match(exactSandboxFailure!.message, /ECONNREFUSED/);
  assert.match(exactSandboxFailure!.message, /网络或代理/);
  assert.doesNotMatch(exactSandboxFailure!.message, /PRIVATE_TOKEN/);

  // Assistant carries api_error='connection_failed' even without result.api_error
  const fromAssistant = claudeNativeResultError(
    baseResult({ result: 'PRIVATE_TOKEN opaque text' }),
    [baseAssistant({ error: undefined, api_error: 'connection_failed' })],
  );
  assert.equal(fromAssistant?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');
  assert.doesNotMatch(fromAssistant!.message, /PRIVATE_TOKEN/);

  // claudeNativeInputError also recognizes assistant api_error='connection_failed'
  const inputErr = claudeNativeInputError('same', ['input-1'], [
    baseAssistant({ error: undefined, api_error: 'connection_failed' }),
  ]);
  assert.equal(inputErr?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');

  // Network error patterns in result text when error is unknown / server_error / omitted
  for (const [raw, expectedToken] of [
    ['API Error: Connection refused (ECONNREFUSED) PRIVATE_TOKEN', 'ECONNREFUSED'],
    ['API Error: Connection refused — check proxy PRIVATE_TOKEN', 'Connection refused'],
    ['read ECONNRESET PRIVATE_TOKEN', 'ECONNRESET'],
    ['connect ETIMEDOUT 1.2.3.4:443 PRIVATE_TOKEN', 'ETIMEDOUT'],
    ['getaddrinfo ENOTFOUND api.anthropic.com PRIVATE_TOKEN', 'ENOTFOUND'],
    ['TypeError: fetch failed PRIVATE_TOKEN', 'fetch failed'],
    ['socket hang up PRIVATE_TOKEN', 'socket hang up'],
  ] as const) {
    const classified = normalizeClaudeEvent(
      baseResult({ result: raw }),
      [baseAssistant({ error: 'server_error' })],
    );
    assert.equal(classified.status, 'failed');
    assert.equal(classified.error?.code, 'CLAUDE_MODEL_CONNECTION_FAILED', raw);
    assert.ok(classified.error?.message.includes(expectedToken), `${raw} should include ${expectedToken}`);
    assert.doesNotMatch(classified.error!.message, /PRIVATE_TOKEN/);
  }

  // Ordinary non-connection server_error still classifies as CLAUDE_PROVIDER_FAILED
  const plainServerErr = claudeNativeResultError(
    baseResult({ result: 'Internal error PRIVATE_TOKEN' }),
    [baseAssistant({ error: 'server_error' })],
  );
  assert.equal(plainServerErr?.code, 'CLAUDE_PROVIDER_FAILED');
});

test('createClaudeRuntime surfaces system/api_retry progress events without altering final turn outcome', async (t) => {
  const root = await tempDir(t, 'cn-claude-retry-');
  let turnIndex = 0;
  const fake = makeFakeClaudeTransport((frame, stdout) => {
    if (frame.type !== 'user') return;
    turnIndex++;
    if (turnIndex === 1) {
      // Pre-ack retry followed by post-ack retries and eventual success
      stdout.write(
        JSON.stringify({
          type: 'system',
          subtype: 'api_retry',
          attempt: 1,
          max_retries: 10,
          retry_delay_ms: 500,
          error_status: null,
          error: 'server_error',
          session_id: 'sess-retry',
        }) + '\n',
      );
      stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-retry' }) + '\n');
      stdout.write(JSON.stringify({ ...frame, session_id: 'sess-retry' }) + '\n');
      stdout.write(
        JSON.stringify({
          type: 'system',
          subtype: 'api_retry',
          attempt: 3,
          max_retries: 10,
          retry_delay_ms: 4000,
          error_status: null,
          error: 'server_error',
          session_id: 'sess-retry',
        }) + '\n',
      );
      stdout.write(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          session_id: 'sess-retry',
          uuid: 'res-retry-1',
        }) + '\n',
      );
    } else {
      // Exhausted retries ending in connection failure
      stdout.write(JSON.stringify({ ...frame, session_id: 'sess-retry' }) + '\n');
      stdout.write(
        JSON.stringify({
          type: 'system',
          subtype: 'api_retry',
          attempt: 10,
          max_retries: 10,
          retry_delay_ms: 16000,
          error_status: null,
          error: 'server_error',
          session_id: 'sess-retry',
        }) + '\n',
      );
      stdout.write(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: true,
          terminal_reason: 'api_error',
          api_error: 'connection_failed',
          result: 'API Error: Connection refused (ECONNREFUSED)',
          session_id: 'sess-retry',
          user_message_uuids: [frame.uuid],
          uuid: 'res-retry-2',
        }) + '\n',
      );
    }
  });

  const runtime = await createClaudeRuntime(
    {
      executable: process.execPath,
      cwd: root,
      mcpConfig: path.join(root, 'mcp.json'),
      env: { PATH: process.env.PATH },
    },
    async () => fake.transport as unknown as ClaudeRuntimeTransport,
  );
  t.after(() => runtime.close());

  const turn1Events: Record<string, any>[] = [];
  const res1 = await runtime.prompt({
    prompt: 'first prompt',
    signal: AbortSignal.timeout(5000),
    emit: (event) => turn1Events.push(event),
  });
  assert.equal(res1.status, 'completed', 'retries followed by success must complete cleanly');
  const retryProgress1 = turn1Events.filter(
    (e) => e.method === 'crossnode/runtimeProgress' && e.params?.reason === 'api_retry',
  );
  assert.equal(retryProgress1.length, 2);
  assert.equal(retryProgress1[0].params.phase, 'recovering_runtime');
  assert.equal(retryProgress1[0].params.attempt, 1);
  assert.equal(retryProgress1[0].params.high_retry_warning, undefined);
  assert.equal(retryProgress1[1].params.attempt, 3);
  assert.equal(retryProgress1[1].params.retry_delay_ms, 4000);
  assert.equal(retryProgress1[1].params.high_retry_warning, true);

  const turn2Events: Record<string, any>[] = [];
  const res2 = await runtime.prompt({
    prompt: 'second prompt',
    signal: AbortSignal.timeout(5000),
    emit: (event) => turn2Events.push(event),
  });
  assert.equal(res2.status, 'failed');
  const diag = turn2Events.find(
    (e) => e.method === 'crossnode/runtimeDiagnostic' && e.params?.reason === 'api_retry_exhausted',
  );
  assert.ok(diag, 'failed turn after api_retry should emit retry exhaustion diagnostic');
  assert.equal(diag.params.last_retry?.attempt, 10);
});

test('clampSwarmNativeControls enforces valid read_only controls across all 5 providers', () => {
  const workerSwarm: SwarmRuntimeControls = {
    role: 'worker',
    depth: 1,
    unattended: true,
    worktree_jailed_writes: false,
  };
  const cases: Array<{ provider: NativeProvider; input: NativeControls; expected: NativeControls }> = [
    {
      provider: 'claude',
      input: { provider: 'claude', permission_mode: 'bypassPermissions' },
      expected: { provider: 'claude', permission_mode: 'plan' },
    },
    {
      provider: 'codex',
      input: {
        provider: 'codex',
        codex_permissions: { mode: 'profile', id: 'power-user' },
      },
      expected: {
        provider: 'codex',
        permission_mode: 'read-only',
        sandbox_mode: 'read-only',
        approval_policy: 'never',
      },
    },
    {
      provider: 'dsh',
      input: {
        provider: 'dsh',
        permission_mode: 'danger-full-access',
        sandbox_mode: 'danger-full-access',
        approval_policy: 'never',
      },
      expected: {
        provider: 'dsh',
        permission_mode: 'read-only',
        sandbox_mode: 'read-only',
        approval_policy: 'never',
      },
    },
    {
      provider: 'antigravity',
      input: { provider: 'antigravity', permission_mode: 'full_access' },
      expected: { provider: 'antigravity', permission_mode: 'read_only' },
    },
    {
      provider: 'minimax',
      input: { provider: 'minimax', permission_mode: 'full_access' },
      expected: { provider: 'minimax', permission_mode: 'read_only' },
    },
  ];

  for (const { provider, input, expected } of cases) {
    const clamped = clampSwarmNativeControls(provider, input, workerSwarm, 'read_only');
    assert.deepEqual(clamped, expected, `read_only clamp mismatch for ${provider}`);
    const resolved = resolveNativeControls(provider, clamped);
    assert.equal(nativeBridgePermission(resolved), 'read_only', `${provider} bridge permission must be read_only`);
  }
});

test('Antigravity PreToolUse hook & tracker regressions: Explore/case-variants, Workspace isolation, file:// spill read, and hook-denied settlement', async (t) => {
  const cwd = await tempDir(t, 'cn-agy-readonly-');
  const brainRoot = path.join(cwd, 'brain');
  const spillFile = path.join(brainRoot, 'conv_12345678', '.system_generated', 'steps', '7', 'output.txt');
  await fs.mkdir(path.dirname(spillFile), { recursive: true });
  await fs.writeFile(spillFile, 'truncated tool output', 'utf8');

  const hook = await prepareAntigravityCrossnodeHook(cwd, ['crossnode'], {
    subagentPolicy: 'balanced',
    brainRoot,
  });

  const runGeneratedHook = async (hookPath: string, payload: Record<string, unknown>) => {
    const source = await fs.readFile(hookPath, 'utf8');
    assert.ok(source.startsWith("import fs from 'node:fs';\nimport path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n"));
    const body = source.replace(/^import[^\n]*\n/gm, '');
    const rawInput = JSON.stringify(payload);
    let stdout = '';
    let exitCode = 0;
    const exitSentinel = Symbol('exit');
    const fsShim = {
      ...fsSync,
      readFileSync(fdOrPath: unknown, encoding?: unknown) {
        if (fdOrPath === 0) return rawInput;
        return fsSync.readFileSync(fdOrPath as fsSync.PathOrFileDescriptor, encoding as BufferEncoding);
      },
    };
    const processShim = {
      stdout: {
        write(chunk: string) {
          stdout += String(chunk);
          return true;
        },
      },
      exit(code = 0) {
        exitCode = code;
        throw exitSentinel;
      },
    };
    const fn = new Function('fs', 'path', 'fileURLToPath', 'process', body);
    try {
      fn(fsShim, path, fileURLToPath, processShim);
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }
    assert.equal(exitCode, 0, `hook exited with ${exitCode}`);
    return JSON.parse(stdout.trim()) as { decision: string; reason?: string };
  };

  const invokeHook = (name: string, args: Record<string, unknown> = {}) =>
    runGeneratedHook(hook.hookScript, { conversationId: 'root', toolCall: { name, args } });

  // MCP-less read-only / built-in variants including Explore, snake_case, camelCase args
  for (const args of [
    { TypeName: 'Explore', Role: 'Scout' },
    { TypeName: 'research', Role: 'Scout' },
    { typeName: 'Research', Role: 'Scout' },
    { type_name: 'deep_investigator', Role: 'Scout' },
    { TypeName: 'deep-coder', Role: 'Coder' },
    { TypeName: 'browser_subagent', Role: 'Browser' },
  ]) {
    const res = await invokeHook('invoke_subagent', args);
    assert.equal(res.decision, 'deny', `Expected deny for ${JSON.stringify(args)}`);
    assert.match(res.reason ?? '', /TypeName="self"/);
    assert.match(res.reason ?? '', /Model="flash"/);
  }

  // Workspace="branch" / "share" denied; Workspace="inherit" allowed
  assert.equal((await invokeHook('invoke_subagent', { TypeName: 'self', Workspace: 'branch' })).decision, 'deny');
  assert.equal((await invokeHook('invoke_subagent', { TypeName: 'self', workspace: 'share' })).decision, 'deny');
  assert.equal((await invokeHook('invoke_subagent', { TypeName: 'self', Workspace: 'inherit' })).decision, 'allow');

  // Spill output read allowed for both raw path and file:// URL; traversal still denied
  assert.equal((await invokeHook('read_file', { Path: spillFile })).decision, 'auto_approve');
  assert.equal((await invokeHook('read_file', { Path: pathToFileURL(spillFile).href })).decision, 'auto_approve');
  assert.equal((await invokeHook('read_file', { Path: path.join(cwd, 'outside.txt') })).decision, 'deny');

  // Swarm hook gives dedicated swarm_schedule guidance on `schedule`
  const swarmDir = path.join(cwd, 'swarm-coord');
  await fs.mkdir(swarmDir, { recursive: true });
  const swarmHook = await prepareAntigravityCrossnodeHook(swarmDir, ['crossnode'], {
    subagentPolicy: 'balanced',
    swarm: { role: 'coordinator', depth: 0, unattended: false, worktree_jailed_writes: false },
  });
  const schedParsed = await runGeneratedHook(swarmHook.hookScript, {
    conversationId: 'root',
    toolCall: { name: 'schedule', args: {} },
  });
  assert.equal(schedParsed.decision, 'deny');
  assert.match(schedParsed.reason ?? '', /swarm_schedule/);

  // Tracker settles hook-denied invoke_subagent immediately instead of hanging as unknown
  const events: Array<Record<string, any>> = [];
  const tracker = new AntigravitySubagentTracker({
    brainBaseDir: brainRoot,
    rootSessionId: 'conv_12345678',
    emit: (ev) => events.push(ev),
    sendCancelChild: () => {},
    pollIntervalMs: 60_000,
  });
  t.after(() => tracker.close());
  tracker.beginTurn();
  tracker.observeParentToolUpdate('invoke_subagent', {
    toolCallId: 'tc-denied-1',
    name: 'invoke_subagent',
    args: { TypeName: 'Explore', Role: 'Reader' },
    status: 'in_progress',
  });
  tracker.observeParentToolUpdate('invoke_subagent', {
    toolCallId: 'tc-denied-1',
    name: 'invoke_subagent',
    status: 'completed',
    rawOutput: 'tool call denied by pre-tool hook: Antigravity built-in "Explore" subagents cannot access Crossnode MCP tools',
  });
  assert.equal(tracker.hasUnlinkedNonImageProvisional(), false);
  const lastEvent = events.at(-1);
  assert.equal(lastEvent?.params?.status, 'failed');
});

test('DSH controls plugin lazily registers subagent child in pre-step and clamps child sandbox to native ceiling', () => {
  const source = dshControlsPluginSource(
    {
      server: '/mock/server.mjs',
      protocol: '/mock/protocol.mjs',
      tokenMeter: '/mock/token-meter.mjs',
      compaction: '/mock/compaction.mjs',
      nativeState: {
        plan: '/mock/plan.mjs',
        permission: '/mock/perm.mjs',
        goal: '/mock/goal.mjs',
        goalDriver: '/mock/driver.mjs',
        goalCommand: '/mock/cmd.mjs',
        goalTool: '/mock/tool.mjs',
      },
      nativePermissions: {
        sandboxPolicy: '/mock/sandbox.mjs',
        approval: '/mock/approval.mjs',
        plugins: [],
      },
      subagents: [{ id: 'native-subagent', name: '@mock/sub' }],
    },
    true,
    { disableSubagents: false, unattended: false },
  );
  assert.ok(
    source.includes('if(id !== rootSessionId) childSession(session);'),
    'DSH agent/pre-step must register subagent child session before ownedSession check',
  );
  assert.ok(
    source.includes('const ceilingSandbox = stateCommands && nativeCeiling?.sandbox_mode'),
    'DSH agent/pre-step must clamp child sandbox against nativeCeiling.sandbox_mode',
  );
});

test('MiniMax permission gate and Codex developer instructions enforce read_only, subagentPolicy=off, and unattended Swarm guards', () => {
  const bridgePrefixes = ['mcp__crossnode__', 'mcp_crossnode_'];
  const workerSwarm: SwarmRuntimeControls = {
    role: 'worker',
    depth: 1,
    unattended: true,
    worktree_jailed_writes: false,
  };

  // Crossnode MCP bridge tools are always allowed even in read_only unattended Swarm workers
  assert.deepEqual(
    evaluateMinimaxPermissionGate({
      name: 'mcp__crossnode__files_read',
      bridgePrefixes,
      activePermission: 'read_only',
      swarm: workerSwarm,
      activeSubagentPolicy: 'off',
    }),
    { action: 'allow_bridge' },
  );

  // read_only denies all non-bridge native tools unconditionally
  assert.deepEqual(
    evaluateMinimaxPermissionGate({
      name: 'bash',
      bridgePrefixes,
      activePermission: 'read_only',
      swarm: workerSwarm,
      activeSubagentPolicy: 'off',
    }),
    { action: 'deny', reason: 'READ_ONLY' },
  );

  // Swarm mode denies native orchestration & scheduling tools even in non-read_only mode
  for (const blocked of ['schedule', 'cron_create', 'schedule_wakeup', 'send_message', 'task', 'enter_worktree']) {
    assert.deepEqual(
      evaluateMinimaxPermissionGate({
        name: blocked,
        bridgePrefixes,
        activePermission: 'default',
        swarm: workerSwarm,
        activeSubagentPolicy: 'balanced',
      }),
      { action: 'deny', reason: 'SWARM_NATIVE_ORCHESTRATION_DENIED' },
      `Swarm must deny ${blocked}`,
    );
  }

  // Unattended Swarm worker never delegates non-bridge tools to interactive approvalHandler
  assert.deepEqual(
    evaluateMinimaxPermissionGate({
      name: 'bash',
      bridgePrefixes,
      activePermission: 'default',
      swarm: workerSwarm,
      activeSubagentPolicy: 'balanced',
    }),
    { action: 'deny', reason: 'SWARM_UNATTENDED' },
  );

  // Non-Swarm MiniMax enforces subagentPolicy='off' while allowing ordinary approval delegation when balanced
  assert.deepEqual(
    evaluateMinimaxPermissionGate({
      name: 'subagent',
      bridgePrefixes,
      activePermission: 'default',
      activeSubagentPolicy: 'off',
    }),
    { action: 'deny', reason: 'SUBAGENT_POLICY_OFF' },
  );
  assert.deepEqual(
    evaluateMinimaxPermissionGate({
      name: 'subagent',
      bridgePrefixes,
      activePermission: 'default',
      activeSubagentPolicy: 'balanced',
    }),
    { action: 'delegate_approval' },
  );

  // Codex developerInstructions omits request_user_input for unattended Swarm workers
  const codexWorkerInstructions = codexDeveloperInstructions({
    nativeControls: {
      provider: 'codex',
      permission_mode: 'read-only',
      sandbox_mode: 'read-only',
      approval_policy: 'never',
    },
    swarm: workerSwarm,
  });
  assert.doesNotMatch(codexWorkerInstructions, /Use request_user_input/);
  assert.match(codexWorkerInstructions, /swarm_post/);

  const codexInteractiveInstructions = codexDeveloperInstructions({
    nativeControls: {
      provider: 'codex',
      permission_mode: 'read-only',
      sandbox_mode: 'read-only',
      approval_policy: 'never',
    },
  });
  assert.match(codexInteractiveInstructions, /Use request_user_input/);
});

test('native-tool-redirects and Swarm policy prompts direct scheduling tools to Crossnode MCP swarm_schedule', () => {
  for (const name of ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'schedule', 'RemoteTrigger']) {
    const entry = lookupNativeToolRedirect(name);
    assert.ok(entry, `${name} should have a redirect entry`);
    assert.deepEqual(entry.mcpTools, ['swarm_schedule']);
    assert.match(entry.guidance, /swarm_schedule/);
    assert.match(entry.guidance, /delay_seconds/);
    assert.match(entry.guidance, /interval_seconds/);
    assert.match(entry.guidance, /cron/);
    assert.match(entry.guidance, /target_name/);
  }

  // Backward compatibility with existing Track A assertion (/not available/)
  const cronMsg = formatNativeToolRedirectMessage('CronCreate');
  assert.match(cronMsg, /not available/);
  assert.match(cronMsg, /swarm_schedule/);

  const embedded = buildEmbeddedRedirectReasonMap();
  assert.match(embedded.schedule ?? '', /swarm_schedule/);
  assert.match(embedded.croncreate ?? '', /swarm_schedule/);
  assert.match(claudeCrossnodeToolCheatSheet('restricted'), /swarm_schedule/);

  const coordSwarm: SwarmRuntimeControls = {
    role: 'coordinator',
    depth: 0,
    unattended: false,
    worktree_jailed_writes: false,
  };
  const workerSwarm: SwarmRuntimeControls = {
    role: 'worker',
    depth: 1,
    unattended: true,
    worktree_jailed_writes: false,
  };

  for (const ctx of [
    antigravitySwarmPolicyContext(coordSwarm, 'balanced'),
    antigravitySwarmPolicyContext(workerSwarm, 'off'),
    minimaxSwarmPolicyContext(coordSwarm, 'balanced'),
    minimaxSwarmPolicyContext(workerSwarm, 'off'),
  ]) {
    assert.match(ctx, /swarm_schedule/);
    assert.match(ctx, /delay_seconds/);
    assert.match(ctx, /target_name/);
    assert.doesNotMatch(ctx, /\p{Script=Han}/u);
  }
});
