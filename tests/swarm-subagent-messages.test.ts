import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Options, Query, SpareProcess, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { prepareClaudeSdkRuntime, type ClaudeSdkPrewarm } from '../packages/agent-host/src/claude-sdk-runtime.ts';
import { SUBAGENT_POLICY_OFF_DENY_REASON } from '../packages/agent-host/src/subagent-policy.ts';
import {
  SWARM_SUBAGENT_MESSAGE_DENY_REASON,
  type SwarmRuntimeControls,
} from '../packages/agent-host/src/swarm-controls.ts';

const workerSwarm: SwarmRuntimeControls = {
  role: 'worker',
  depth: 1,
  unattended: true,
  worktree_jailed_writes: false,
};

const sendMessageHook = (to: string, agent_id?: string) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'SendMessage',
  tool_input: { to, message: 'continue' },
  ...(agent_id ? { agent_id } : {}),
});

const launch = (toolUseId: string, name: string, agentId?: string) => [
  {
    type: 'assistant',
    session_id: 'native-swarm',
    uuid: `assistant-${toolUseId}`,
    message: {
      id: `msg-${toolUseId}`,
      role: 'assistant',
      content: [{ type: 'tool_use', id: toolUseId, name: 'Agent', input: { name, description: name, prompt: 'look' } }],
    },
  },
  {
    type: 'user',
    session_id: 'native-swarm',
    uuid: `result-${toolUseId}`,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'done', ...(agentId ? {} : { is_error: true }) }],
    },
    ...(agentId ? { tool_use_result: { status: 'completed', agentId } } : {}),
  },
];

// Each prompt is JSON: native frames to emit, then the hook callbacks to ask Crossnode about.
const fakeCliSource = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let n = 0, waiting = 0;
const finish = () => send({ type: 'result', subtype: 'success', session_id: 'native-swarm', uuid: 'result-' + n });
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  appendFileSync(process.env.LOG, line + '\n');
  if (m.type === 'control_request') {
    const response = m.request.subtype === 'initialize' ? { commands: [] } : { mode: m.request.mode };
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
    return;
  }
  if (m.type === 'user') {
    n++;
    send({ type: 'system', subtype: 'init', session_id: 'native-swarm' });
    send({ ...m, session_id: 'native-swarm' });
    const script = JSON.parse(m.message.content[0].text);
    for (const frame of script.frames) send(frame);
    waiting = script.hooks.length;
    script.hooks.forEach((input, i) => send({ type: 'control_request', request_id: 'req-' + n + '-' + i,
      request: { subtype: 'hook_callback', callback_id: 'crossnode_subagent_message', input } }));
    if (!waiting) finish();
    return;
  }
  if (m.type === 'control_response' && m.response.request_id.startsWith('req-') && --waiting === 0) finish();
});
`;

async function createFixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-messages-'));
  const executable = path.join(dir, 'fixture.mjs');
  const log = path.join(dir, 'log.jsonl');
  await fs.writeFile(executable, fakeCliSource);
  const runtime = await createClaudeRuntime({
    executable: process.execPath,
    executableArgs: [executable],
    cwd: dir,
    mcpConfig: path.join(dir, 'mcp.json'),
    env: { ...process.env, LOG: log },
    nativeControls: { provider: 'claude', permission_mode: 'default' },
    subagentPolicy: 'balanced',
    swarm: workerSwarm,
  });
  t.after(async () => {
    await runtime.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const readLog = async () =>
    (await fs.readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  let turn = 0;
  return {
    runtime,
    readLog,
    async decide(frames: unknown[], hooks: unknown[]) {
      const result = await runtime.prompt({
        prompt: JSON.stringify({ frames, hooks }),
        signal: AbortSignal.timeout(5000),
        emit: () => {},
      });
      assert.equal(result.status, 'completed');
      const prefix = `req-${++turn}-`;
      return (await readLog())
        .filter((m) => m.type === 'control_response' && m.response.request_id.startsWith(prefix))
        .sort((a, b) => a.response.request_id.localeCompare(b.response.request_id))
        .map((m) => m.response.response.hookSpecificOutput as Record<string, unknown>);
    },
  };
}

const allow = { hookEventName: 'PreToolUse', permissionDecision: 'allow' };
const deny = (permissionDecisionReason: string) => ({
  hookEventName: 'PreToolUse',
  permissionDecision: 'deny',
  permissionDecisionReason,
});

test('Claude Swarm member continues only subagents it launched, in the same and in later turns', { timeout: 20000 }, async (t) => {
  const fixture = await createFixture(t);
  const init = (await fixture.readLog()).find((m) => m.request?.subtype === 'initialize');
  assert.deepEqual(
    init.request.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher === '^SendMessage$'),
    { matcher: '^SendMessage$', hookCallbackIds: ['crossnode_subagent_message'] },
  );

  const foreign = deny(SWARM_SUBAGENT_MESSAGE_DENY_REASON);
  assert.deepEqual(
    await fixture.decide(
      [...launch('toolu_1', 'scout', 'agent-scout-1'), ...launch('toolu_2', 'rejected')],
      [
        sendMessageHook('scout'),
        sendMessageHook('agent-scout-1'),
        sendMessageHook('rejected'),
        sendMessageHook('another-session'),
        sendMessageHook(''),
        sendMessageHook('main'),
        sendMessageHook('main', 'agent-scout-1'),
      ],
    ),
    [allow, allow, foreign, foreign, foreign, foreign, allow],
  );

  // A later launch that reuses the name and is rejected must not hide the running one.
  assert.deepEqual(
    await fixture.decide(launch('toolu_3', 'scout'), [sendMessageHook('scout'), sendMessageHook('agent-scout-1')]),
    [allow, allow],
  );

  await fixture.runtime.configureTurn({ subagentPolicy: 'off' }, new AbortController().signal);
  assert.deepEqual(
    await fixture.decide([], [sendMessageHook('scout'), sendMessageHook('main', 'agent-scout-1')]),
    [deny(SUBAGENT_POLICY_OFF_DENY_REASON), allow],
  );
});

test('Claude SDK runtime applies the same SendMessage rule, and only inside a Swarm', { timeout: 10000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-sdk-messages-'));
  const mcpConfig = path.join(dir, 'mcp.json');
  await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: {} }));
  const captured: Options[] = [];
  const prewarm = (async (params?: { options?: Options }) => {
    captured.push(params!.options!);
    let finishExit!: () => void;
    const exited = new Promise<void>((resolve) => { finishExit = resolve; });
    const query = {
      async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> { await exited; },
      initializationResult: async () => ({ commands: [], models: [], capabilities: [] }),
      setPermissionMode: async () => {},
      close: () => finishExit(),
    } as unknown as Query;
    return {
      claim: () => query,
      claimed: Promise.resolve({ sessionId: 'native-sdk' }),
      exited,
      close: () => finishExit(),
    } as unknown as SpareProcess;
  }) as unknown as ClaudeSdkPrewarm;
  const base = {
    executable: process.execPath,
    cwd: dir,
    mcpConfig,
    nativeControls: { provider: 'claude' as const, permission_mode: 'default' as const },
  };
  const runtimes = [
    await prepareClaudeSdkRuntime({ ...base, swarm: workerSwarm }, { prewarm }),
    await prepareClaudeSdkRuntime(base, { prewarm }),
  ];
  t.after(async () => {
    for (const runtime of runtimes) await runtime.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const matchers = captured.map((options) => options.hooks!.PreToolUse!.map((h) => h.matcher));
  assert.deepEqual(matchers, [['^Agent$', '^SendMessage$'], ['^Agent$']]);

  const hook = captured[0]!.hooks!.PreToolUse![1]!.hooks[0]!;
  const ask = (input: unknown) => hook(input as never, 'toolu_9', { signal: AbortSignal.timeout(3000) });
  assert.deepEqual(await ask(sendMessageHook('another-session')), {
    hookSpecificOutput: deny(SWARM_SUBAGENT_MESSAGE_DENY_REASON),
  });
  assert.deepEqual(await ask(sendMessageHook('main', 'agent-scout-1')), { hookSpecificOutput: allow });
});
