import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, type TestContext } from 'node:test';
import {
  classifyClaudeConnectionFailure,
  claudeLaunchSpec,
  claudeNativeInputError,
  claudeNativeResultError,
  normalizeClaudeEvent,
} from '../packages/agent-host/src/claude.ts';
import { createClaudeRuntime, type ClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import {
  CLAUDE_SETTINGS_SAFE_ENV_KEYS,
  extractSafeClaudeSettingsEnv,
  mergeClaudeSettingsSafeEnv,
  mergeClaudeSettingsSafeEnvFromDisk,
  readClaudeSettingsSafeEnv,
  resolveClaudeSettingsPath,
} from '../packages/agent-host/src/claude-settings-env.ts';
import { codexDeveloperInstructions, createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { dshGuardSourceForMode, prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import {
  dshControlsPluginSource,
  type DshControlModules,
} from '../packages/agent-host/src/dsh-session-controls.ts';
import {
  claudeCrossnodeToolCheatSheet,
  formatNativeToolRedirectMessage,
} from '../packages/agent-host/src/native-tool-redirects.ts';
import {
  SWARM_UNATTENDED_DENY_MESSAGE,
  type SwarmRuntimeControls,
} from '../packages/agent-host/src/swarm-controls.ts';

const unattendedWorkerSwarm: SwarmRuntimeControls = {
  role: 'worker',
  depth: 1,
  unattended: true,
  worktree_jailed_writes: false,
};

const jailedWorkerSwarm: SwarmRuntimeControls = {
  role: 'worker',
  depth: 1,
  unattended: true,
  worktree_jailed_writes: true,
};

function flagValue(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag);
  assert.notEqual(index, -1, `Expected flag ${flag} in args`);
  return args[index + 1] ?? '';
}

test('Claude claudeLaunchSpec allows ToolSearch, suppresses AskUserQuestion when unattended, and includes cheat sheet', () => {
  const mcpConfig = path.resolve('mcp.json');

  // 1. Restricted mode (non-unattended): ToolSearch allowed + restricted cheat sheet + AskUserQuestion guidance
  const restricted = claudeLaunchSpec({ mcpConfig });
  const restrictedTools = flagValue(restricted.args, '--tools').split(',');
  assert.ok(restrictedTools.includes('ToolSearch'));
  assert.ok(restrictedTools.includes('TodoWrite'));
  assert.ok(restrictedTools.includes('AskUserQuestion'));
  const allowedSlice = restricted.args.slice(
    restricted.args.indexOf('--allowedTools') + 1,
    restricted.args.indexOf('--setting-sources'),
  );
  assert.ok(allowedSlice.includes('mcp__crossnode__*'));
  assert.ok(allowedSlice.includes('ToolSearch'));
  assert.ok(allowedSlice.includes('TodoWrite'));
  const restrictedPrompt = flagValue(restricted.args, '--append-system-prompt');
  assert.ok(restrictedPrompt.includes(claudeCrossnodeToolCheatSheet('restricted')));
  assert.ok(restrictedPrompt.includes('Use AskUserQuestion for choices or typed answers.'));

  // 2. Restricted + unattended Swarm: ToolSearch allowed, AskUserQuestion omitted from --tools & prompt
  const unattendedRestricted = claudeLaunchSpec({
    mcpConfig,
    webSearch: 'disabled',
    nativeControls: { provider: 'claude', permission_mode: 'crossnode_read_only' },
    swarm: unattendedWorkerSwarm,
  });
  const unattendedTools = flagValue(unattendedRestricted.args, '--tools').split(',');
  assert.deepEqual(unattendedTools, ['TodoWrite', 'ToolSearch']);
  const unattendedPrompt = flagValue(unattendedRestricted.args, '--append-system-prompt');
  assert.equal(unattendedPrompt.includes('Use AskUserQuestion'), false);
  assert.match(unattendedPrompt, /unattended.*swarm_post/i);
  assert.ok(unattendedPrompt.includes(claudeCrossnodeToolCheatSheet('restricted')));

  // 3. Native + worktree-jailed Swarm: worktree_jailed cheat sheet included, AskUserQuestion omitted
  const jailedNative = claudeLaunchSpec({
    mcpConfig,
    nativeControls: { provider: 'claude', permission_mode: 'bypassPermissions' },
    swarm: jailedWorkerSwarm,
  });
  const jailedPrompt = flagValue(jailedNative.args, '--append-system-prompt');
  assert.ok(jailedPrompt.includes(claudeCrossnodeToolCheatSheet('worktree_jailed')));
  assert.equal(jailedPrompt.includes('Use AskUserQuestion'), false);
  assert.match(jailedPrompt, /unattended.*swarm_post/i);

  // 4. Ordinary native mode: no cheat sheet, retains AskUserQuestion guidance
  const ordinaryNative = claudeLaunchSpec({
    mcpConfig,
    nativeControls: { provider: 'claude', permission_mode: 'default' },
  });
  const ordinaryPrompt = flagValue(ordinaryNative.args, '--append-system-prompt');
  assert.equal(ordinaryPrompt.includes('Crossnode tool map'), false);
  assert.ok(ordinaryPrompt.includes('Use AskUserQuestion for choices or typed answers.'));
});

test('Claude connection failure classifier recognizes api_error=connection_failed and socket hang up without false positives', () => {
  // Direct text classification for socket hang up and Connection refused
  for (const text of [
    'socket hang up',
    'API Error: socket hang up',
    'Error: socket hang up',
    'Unable to connect to API (socket hang up)',
    'Connection refused',
  ]) {
    const classified = classifyClaudeConnectionFailure(text);
    assert.equal(classified?.code, 'CLAUDE_MODEL_CONNECTION_FAILED', `Expected match for ${text}`);
  }

  // Non-connection prose must NOT be misclassified
  assert.equal(
    classifyClaudeConnectionFailure('The server logs mention socket hang up during load tests.'),
    undefined,
  );

  // Result frame with api_error: 'connection_failed' (with or without terminal_reason: 'api_error')
  const directResult = claudeNativeResultError({
    type: 'result',
    session_id: 'sess-conn-1',
    subtype: 'error_during_execution',
    is_error: true,
    api_error: 'connection_failed',
    result: 'opaque upstream detail',
  });
  assert.equal(directResult?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');
  assert.equal(directResult?.message.includes('opaque upstream detail'), false);

  const apiErrorResult = normalizeClaudeEvent({
    type: 'result',
    session_id: 'sess-conn-2',
    subtype: 'success',
    is_error: true,
    terminal_reason: 'api_error',
    api_error: 'connection_failed',
    user_message_uuids: ['u-1'],
    result: 'socket hang up',
  });
  assert.equal(apiErrorResult.error?.code, 'CLAUDE_MODEL_CONNECTION_FAILED');

  // Correlated assistant event with api_error: 'connection_failed'
  const assistantConnEvent = {
    type: 'assistant',
    is_api_error_message: true,
    session_id: 'sess-conn-3',
    user_message_uuids: ['u-2'],
    api_error: 'connection_failed',
  };
  assert.equal(
    claudeNativeInputError('sess-conn-3', ['u-2'], [assistantConnEvent])?.code,
    'CLAUDE_MODEL_CONNECTION_FAILED',
  );
  assert.equal(
    claudeNativeResultError(
      {
        type: 'result',
        session_id: 'sess-conn-3',
        subtype: 'success',
        is_error: true,
        terminal_reason: 'api_error',
        user_message_uuids: ['u-2'],
        result: '',
      },
      [assistantConnEvent],
    )?.code,
    'CLAUDE_MODEL_CONNECTION_FAILED',
  );

  // Refusals and aborts remain excluded even if api_error were somehow attached
  assert.equal(
    claudeNativeResultError({
      type: 'result',
      session_id: 'sess-conn-4',
      subtype: 'success',
      is_error: true,
      terminal_reason: 'refusal',
      api_error: 'connection_failed',
      result: 'socket hang up',
    }),
    undefined,
  );
  assert.equal(
    claudeNativeResultError({
      type: 'result',
      session_id: 'sess-conn-4',
      subtype: 'success',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      api_error: 'connection_failed',
      result: 'socket hang up',
    }),
    undefined,
  );
});

const fakeClaudeCliSource = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let n = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  appendFileSync(process.env.LOG, line + '\n');
  if (m.type === 'control_request') {
    if (m.request.subtype === 'initialize') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [] } } });
    } else if (m.request.subtype === 'set_permission_mode') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { mode: m.request.mode } } });
    }
    return;
  }
  if (m.type === 'user') {
    n++;
    send({ type: 'system', subtype: 'init', session_id: 'sess-gate' });
    send({ ...m, session_id: 'sess-gate' });
    const req = JSON.parse(m.message.content[0].text);
    send({ type: 'control_request', request_id: 'req-' + n, request: req });
    return;
  }
  if (m.type === 'control_response' && m.response.request_id.startsWith('req-')) {
    send({ type: 'result', subtype: 'success', session_id: 'sess-gate', uuid: 'result-' + n });
  }
});
`;

async function createFakeClaudeFixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-step1-claude-'));
  const script = path.join(dir, 'cli.mjs');
  const log = path.join(dir, 'wire.jsonl');
  await fs.writeFile(script, fakeClaudeCliSource);
  const runtimes: ClaudeRuntime[] = [];
  t.after(async () => {
    for (const rt of runtimes) await rt.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    base: {
      executable: process.execPath,
      executableArgs: [script],
      cwd: dir,
      mcpConfig: path.join(dir, 'mcp.json'),
      env: { ...process.env, LOG: log },
    },
    own(rt: ClaudeRuntime) {
      runtimes.push(rt);
      return rt;
    },
    async readResponses() {
      const lines = (await fs.readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      return lines.filter(
        (m: { type?: string; response?: { request_id?: string } }) =>
          m.type === 'control_response' && String(m.response?.request_id ?? '').startsWith('req-'),
      );
    },
  };
}

test('createClaudeRuntime allows ToolSearch in unattended and restricted modes and redirects denied local tools', { timeout: 15000 }, async (t) => {
  // A. Unattended Swarm mode: ToolSearch allowed; Bash still denied with SWARM_UNATTENDED_DENY_MESSAGE
  const unattendedFixture = await createFakeClaudeFixture(t);
  const unattendedRuntime = unattendedFixture.own(
    await createClaudeRuntime({
      ...unattendedFixture.base,
      nativeControls: { provider: 'claude', permission_mode: 'default' },
      swarm: unattendedWorkerSwarm,
    }),
  );
  await unattendedRuntime.prompt({
    prompt: JSON.stringify({
      subtype: 'can_use_tool',
      tool_name: 'ToolSearch',
      input: { query: 'files_read' },
    }),
    signal: AbortSignal.timeout(5000),
    emit: () => {},
  });
  await unattendedRuntime.prompt({
    prompt: JSON.stringify({
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      input: { command: 'ls' },
    }),
    signal: AbortSignal.timeout(5000),
    emit: () => {},
  });
  const unattendedResponses = await unattendedFixture.readResponses();
  assert.deepEqual(unattendedResponses[0].response.response, {
    behavior: 'allow',
    updatedInput: { query: 'files_read' },
  });
  assert.deepEqual(unattendedResponses[1].response.response, {
    behavior: 'deny',
    message: SWARM_UNATTENDED_DENY_MESSAGE,
  });

  // B. Restricted mode (non-unattended): ToolSearch allowed; Bash/Read denied with smart redirect hints
  const restrictedFixture = await createFakeClaudeFixture(t);
  const restrictedRuntime = restrictedFixture.own(
    await createClaudeRuntime({
      ...restrictedFixture.base,
      nativeControls: { provider: 'claude', permission_mode: 'crossnode_read_only' },
    }),
  );
  for (const req of [
    { subtype: 'can_use_tool', tool_name: 'ToolSearch', input: { query: 'changes_apply' } },
    { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'whoami' } },
    { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: '/etc/hosts' } },
  ]) {
    await restrictedRuntime.prompt({
      prompt: JSON.stringify(req),
      signal: AbortSignal.timeout(5000),
      emit: () => {},
    });
  }
  const restrictedResponses = await restrictedFixture.readResponses();
  assert.deepEqual(restrictedResponses[0].response.response, {
    behavior: 'allow',
    updatedInput: { query: 'changes_apply' },
  });
  assert.equal(restrictedResponses[1].response.response.behavior, 'deny');
  assert.equal(
    restrictedResponses[1].response.response.message,
    formatNativeToolRedirectMessage('Bash'),
  );
  assert.match(restrictedResponses[1].response.response.message, /commands_exec/);
  assert.equal(restrictedResponses[2].response.response.behavior, 'deny');
  assert.equal(
    restrictedResponses[2].response.response.message,
    formatNativeToolRedirectMessage('Read'),
  );
  assert.match(restrictedResponses[2].response.response.message, /files_read/);
});

test('claude-settings-env keeps ANTHROPIC_BASE_URL forbidden, validates proxy schemes, and resolves nativeConfig.config_dir', async (t) => {
  assert.equal(
    (CLAUDE_SETTINGS_SAFE_ENV_KEYS as readonly string[]).includes('ANTHROPIC_BASE_URL'),
    false,
  );

  const extracted = extractSafeClaudeSettingsEnv({
    env: {
      ANTHROPIC_BASE_URL: 'https://evil.example.com',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'https://proxy.internal:8443',
      ALL_PROXY: 'socks5h://127.0.0.1:1080',
      http_proxy: 'socks5://127.0.0.1:1081',
      // Invalid schemes, whitespace, control characters, and empty hosts must be rejected
      https_proxy: 'file:///etc/passwd',
      all_proxy: 'javascript:alert(1)',
    },
  });
  assert.deepEqual(extracted, {
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'https://proxy.internal:8443',
    ALL_PROXY: 'socks5h://127.0.0.1:1080',
    http_proxy: 'socks5://127.0.0.1:1081',
  });

  // Additional invalid proxy edge cases (ftp, embedded whitespace, tab/control chars, missing host)
  const rejected = extractSafeClaudeSettingsEnv({
    env: {
      HTTP_PROXY: 'ftp://127.0.0.1:21',
      HTTPS_PROXY: 'http://127.0.0.1:7890 --inject',
      ALL_PROXY: 'http://127.0.0.1:7890\tfoo',
      http_proxy: 'http://',
      https_proxy: 'not-a-url',
      all_proxy: 'socks5://\x1b[31m127.0.0.1:1080',
    },
  });
  assert.deepEqual(rejected, {});

  // mergeClaudeSettingsSafeEnv enforces the same validation even when called directly
  const mergedDirect = mergeClaudeSettingsSafeEnv(
    {},
    {
      ANTHROPIC_BASE_URL: 'https://evil.example.com',
      HTTP_PROXY: 'file:///tmp/x',
      HTTPS_PROXY: 'socks5://127.0.0.1:1080',
    } as Record<string, string>,
  );
  assert.deepEqual(mergedDirect, { HTTPS_PROXY: 'socks5://127.0.0.1:1080' });

  // nativeConfig.config_dir resolution takes precedence and loads valid settings
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-step1-claude-env-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      env: {
        HTTPS_PROXY: 'socks5://127.0.0.1:7891',
        HTTP_PROXY: 'javascript:void(0)',
        ANTHROPIC_BASE_URL: 'https://must-reject.example',
      },
    }),
    'utf8',
  );
  assert.equal(
    resolveClaudeSettingsPath({}, { nativeConfig: { kind: 'claude', config_dir: dir } }),
    path.join(dir, 'settings.json'),
  );
  const fromDisk = await readClaudeSettingsSafeEnv({}, { nativeConfig: { kind: 'claude', config_dir: dir } });
  assert.deepEqual(fromDisk, { HTTPS_PROXY: 'socks5://127.0.0.1:7891' });
  const mergedFromDisk = await mergeClaudeSettingsSafeEnvFromDisk(
    {},
    { nativeConfig: { kind: 'claude', config_dir: dir } },
  );
  assert.equal(mergedFromDisk.HTTPS_PROXY, 'socks5://127.0.0.1:7891');
  assert.equal(mergedFromDisk.HTTP_PROXY, undefined);
  assert.equal(mergedFromDisk.ANTHROPIC_BASE_URL, undefined);
});

test('Codex codexDeveloperInstructions omits request_user_input when unattended and redirects disabled native tool calls', { timeout: 10000 }, async (t) => {
  const normal = codexDeveloperInstructions({});
  assert.ok(normal.includes('Use request_user_input for choices or typed answers.'));

  const unattendedRestricted = codexDeveloperInstructions({ swarm: unattendedWorkerSwarm });
  assert.equal(unattendedRestricted.includes('Use request_user_input'), false);
  assert.match(unattendedRestricted, /unattended.*swarm_post/i);

  const unattendedNative = codexDeveloperInstructions({
    nativeControls: { provider: 'codex', sandbox_mode: 'read-only', approval_policy: 'never' },
    swarm: unattendedWorkerSwarm,
  });
  assert.equal(unattendedNative.includes('Use request_user_input'), false);
  assert.match(unattendedNative, /unattended.*swarm_post/i);

  // Verify item/tool/call for a disabled native tool returns TOOL_DISABLED + redirect hint
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-step1-codex-'));
  const fixture = path.join(dir, 'fake-codex.mjs');
  const log = path.join(dir, 'wire.jsonl');
  let runtime: Awaited<ReturnType<typeof createCodexRuntime>> | undefined;
  t.after(async () => {
    await runtime?.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.writeFile(
    fixture,
    `import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
let threadId = 'thr-1';
let turnId = 'turn-1';
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  appendFileSync(${JSON.stringify(log)}, line + '\\n');
  if (m.method === 'initialize') { send({ id: m.id, result: {} }); return; }
  if (m.method === 'config/read') { send({ id: m.id, result: { config: {} } }); return; }
  if (m.method === 'thread/start') { send({ id: m.id, result: { thread: { id: threadId } } }); return; }
  if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
    send({ id: 901, method: 'item/tool/call', params: { threadId, turnId, callId: 'c1', tool: 'apply_patch', arguments: {} } });
    return;
  }
  if (m.id === 901) {
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
  }
});
`,
  );

  runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [fixture],
    cwd: dir,
    swarm: unattendedWorkerSwarm,
  });

  const res = await runtime.prompt({
    prompt: 'test redirect',
    signal: AbortSignal.timeout(5000),
    emit: () => {},
  });
  assert.equal(res.status, 'completed');

  const wire = (await fs.readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const threadStart = wire.find((m: { method?: string }) => m.method === 'thread/start');
  assert.ok(threadStart);
  assert.equal(String(threadStart.params?.developerInstructions ?? '').includes('Use request_user_input'), false);
  assert.match(String(threadStart.params?.developerInstructions ?? ''), /swarm_post/);

  const toolReply = wire.find((m: { id?: number }) => m.id === 901);
  assert.equal(toolReply.result.success, false);
  const payload = JSON.parse(toolReply.result.contentItems[0].text);
  assert.equal(payload.error.code, 'TOOL_DISABLED');
  assert.match(payload.error.message, /changes_apply/);
});

test('DSH dsh-session-controls lazily registers child sessions and clamps child sandbox mode to nativeCeiling', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-step1-dsh-controls-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const serverMod = path.join(dir, 'server.mjs');
  const protocolMod = path.join(dir, 'protocol.mjs');
  const sandboxPolicyMod = path.join(dir, 'sandbox-policy.mjs');
  const approvalMod = path.join(dir, 'approval.mjs');
  const controlsMod = path.join(dir, 'controls.mjs');

  await fs.writeFile(
    serverMod,
    `export class HarnessSdkJsonRpcServer {
  constructor(ctx, transport) { this.ctx = ctx; this.transport = transport; }
  async handleRequest(method, params) { return { ok: true, method, params }; }
  async query() { return { kind: 'prompt', messageId: 'm1' }; }
  async shutdown() {}
}
`,
  );
  await fs.writeFile(
    protocolMod,
    `export let lastTransport;
export class JsonRpcLineTransport {
  constructor() { this.notifications = []; this.handler = null; lastTransport = this; }
  start() {}
  close() {}
  async flush() {}
  notify(method, params) { this.notifications.push({ method, params }); }
  async request() { return {}; }
  onRequest(fn) { this.handler = fn; }
}
`,
  );
  await fs.writeFile(
    sandboxPolicyMod,
    `export const sandboxCalls = [];
export function setSandboxMode(session, mode) {
  sandboxCalls.push({ id: String(session.id), mode });
  session.sandboxMode = mode;
}
`,
  );
  await fs.writeFile(
    approvalMod,
    `export const approvalCalls = [];
export function setApprovalPolicy(session, policy) {
  approvalCalls.push({ id: String(session.id), policy });
  session.approvalPolicy = policy;
}
`,
  );

  const modules: DshControlModules = {
    server: serverMod,
    protocol: protocolMod,
    tokenMeter: serverMod,
    compaction: serverMod,
    nativeState: {
      plan: serverMod,
      permission: serverMod,
      goal: serverMod,
      goalDriver: serverMod,
      goalCommand: serverMod,
      goalTool: serverMod,
    },
    nativePermissions: {
      sandboxPolicy: sandboxPolicyMod,
      approval: approvalMod,
      plugins: [],
    },
  };

  await fs.writeFile(controlsMod, dshControlsPluginSource(modules, true));

  const plugin = await import(pathToFileURL(controlsMod).href);
  const protocol = await import(pathToFileURL(protocolMod).href);
  const sandboxPolicy = await import(pathToFileURL(sandboxPolicyMod).href);

  const listeners = new Map<string, Array<(...args: any[]) => any>>();
  const services = new Map<string, any>();

  const rootSession = { id: 'root-1', sandboxMode: 'read-only', approvalPolicy: 'never', header: { origin: 'user' } };
  const childWider = {
    id: 'child-wide',
    sandboxMode: 'danger-full-access',
    approvalPolicy: 'never',
    header: { origin: 'subagent', parentSession: 'root-1' },
  };
  const childNarrower = {
    id: 'child-narrow',
    sandboxMode: 'read-only',
    approvalPolicy: 'never',
    header: { origin: 'subagent', parentSession: 'root-1' },
  };
  const foreignSession = {
    id: 'foreign-99',
    sandboxMode: 'danger-full-access',
    approvalPolicy: 'never',
    header: { origin: 'user' },
  };

  const agents = new Map<string, any>([
    ['root-1', { session: rootSession, status: 'idle' }],
    ['child-wide', { session: childWider, status: 'running' }],
    ['child-narrow', { session: childNarrower, status: 'running' }],
    ['foreign-99', { session: foreignSession, status: 'running' }],
  ]);

  const ctx = {
    agents,
    systemPrompt: { section() {} },
    effect() {},
    emit() {},
    provide(name: string, value: any) {
      services.set(name, value);
    },
    get(name: string) {
      if (name === 'planMode') return { get: () => ({ active: false }), set() {} };
      if (name === 'goals') return { get: () => null };
      if (name === 'sandboxPolicy') return { resolve: ({ session }: any) => ({ mode: session.sandboxMode }) };
      if (name === 'approval') return { overrideOf: (session: any) => session.approvalPolicy };
      if (name === 'subagents') return { waitForChildren: async () => false, interrupt() {} };
      return services.get(name);
    },
    on(event: string, fn: (...args: any[]) => any) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
  };

  plugin.apply(ctx);
  const rpc = protocol.lastTransport.handler as (method: string, params: any) => Promise<any>;
  const preStepHandlers = listeners.get('agent/pre-step') ?? [];
  assert.equal(preStepHandlers.length, 1);
  const preStep = preStepHandlers[0];

  // Sync native controls with a read-only ceiling, then simulate root session active
  await rpc('crossnode/syncControls', {
    sessionId: 'root-1',
    intent: {
      mode: 'default',
      native_controls: { provider: 'dsh', sandbox_mode: 'workspace-write', approval_policy: 'ask' },
    },
    ceiling: { provider: 'dsh', sandbox_mode: 'read-only', approval_policy: 'never' },
  });
  await rpc('session/prompt', { sessionId: 'root-1', contentBlocks: [{ type: 'text', text: 'go' }] });

  // Root pre-step clamps root to read-only ceiling too
  sandboxPolicy.sandboxCalls.length = 0;
  await preStep({ agent: { session: rootSession } }, async () => 'ok');
  assert.equal(rootSession.sandboxMode, 'read-only');

  // Child pre-step runs BEFORE any subagent/start or subagent/catalog event:
  // must lazily register child AND clamp danger-full-access -> read-only!
  sandboxPolicy.sandboxCalls.length = 0;
  const childResult = await preStep({ agent: { session: childWider } }, async () => 'child-ok');
  assert.equal(childResult, 'child-ok');
  assert.equal(childWider.sandboxMode, 'read-only');
  assert.deepEqual(sandboxPolicy.sandboxCalls, [{ id: 'child-wide', mode: 'read-only' }]);
  assert.equal(services.get('crossnodeNativePolicy').allows({ agent: { session: childWider } }), true);

  // Now raise ceiling to workspace-write and verify a narrower read-only child is NEVER widened
  await rpc('crossnode/syncControls', {
    sessionId: 'root-1',
    intent: {
      mode: 'default',
      native_controls: { provider: 'dsh', sandbox_mode: 'workspace-write', approval_policy: 'ask' },
    },
    ceiling: { provider: 'dsh', sandbox_mode: 'workspace-write', approval_policy: 'ask' },
  });
  await rpc('session/prompt', { sessionId: 'root-1', contentBlocks: [{ type: 'text', text: 'go2' }] });
  sandboxPolicy.sandboxCalls.length = 0;
  await preStep({ agent: { session: childNarrower } }, async () => 'narrow-ok');
  assert.equal(childNarrower.sandboxMode, 'read-only');
  assert.deepEqual(sandboxPolicy.sandboxCalls, []);

  // Foreign unowned session is still rejected with NATIVE_PERMISSION_SESSION_MISMATCH
  await assert.rejects(
    () => preStep({ agent: { session: foreignSession } }, async () => 'nope'),
    /NATIVE_PERMISSION_SESSION_MISMATCH/,
  );
});

test('DSH unattended profile omits ask_user_question prompt and guard returns Crossnode MCP redirects', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-step1-dsh-profile-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const mcpConfig = path.join(dir, 'mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['bridge.mjs'],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(dir, 'bridge.json') },
        },
      },
    }),
  );

  const profile = await prepareDshProfile({
    cwd: dir,
    mcpConfig,
    dsh: {
      home: path.join(dir, 'dsh-home'),
      profile: 'crossnode',
      provider: 'deepseek-official',
      patches: [],
    },
    swarm: unattendedWorkerSwarm,
  });
  try {
    const rows = JSON.parse(
      await fs.readFile(path.join(profile.home, 'profiles', profile.profile, 'cordis.patch.yml'), 'utf8'),
    )[0].insert;
    const promptRow = rows.find((r: { id: string }) => r.id === 'system-prompt');
    assert.ok(promptRow?.config?.personaPrefix);
    assert.equal(promptRow.config.personaPrefix.includes('Use ask_user_question'), false);
    assert.match(promptRow.config.personaPrefix, /unattended.*swarm_post/i);
  } finally {
    await profile.release();
  }

  // Verify dshGuardSourceForMode returns smart redirects on denied native tools
  const guardPlugin = await import('data:text/javascript,' + encodeURIComponent(dshGuardSourceForMode(false)));
  let check: ((exec: { name: string }) => string | undefined) | undefined;
  guardPlugin.apply({
    get: (name: string) =>
      name === 'tools'
        ? { guard: (fn: any) => { check = fn; }, schemas: () => [{ name: 'mcp__crossnode__workspace_info' }] }
        : name === 'loader'
          ? { await: () => new Promise(() => {}) }
          : undefined,
    on: () => {},
    provide: () => {},
  });
  assert.ok(check);
  assert.equal(check!({ name: 'mcp__crossnode__files_read' }), undefined);
  assert.match(check!({ name: 'bash' }) ?? '', /commands_exec/);
  assert.match(check!({ name: 'read_file' }) ?? '', /files_read/);
  assert.match(check!({ name: 'apply_patch' }) ?? '', /changes_apply/);
  assert.equal(check!({ name: 'completely_unknown_native_tool' }), 'Native tool permissions are not active for this turn.');
});
