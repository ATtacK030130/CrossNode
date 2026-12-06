import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Options, Query, SpareProcess, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  CLAUDE_SWARM_WORKER_UNATTENDED_DISALLOWED_TOOLS,
  SWARM_UNATTENDED_DENY_MESSAGE,
  claudeDisallowedToolsForOptions,
  type SwarmRuntimeControls,
} from '../packages/agent-host/src/swarm-controls.ts';
import { claudeLaunchSpec } from '../packages/agent-host/src/claude.ts';
import { createClaudeRuntime, type ClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { prepareClaudeSdkRuntime, type ClaudeSdkPrewarm } from '../packages/agent-host/src/claude-sdk-runtime.ts';

const workerSwarm: SwarmRuntimeControls = {
  role: 'worker',
  depth: 1,
  unattended: true,
  worktree_jailed_writes: false,
};

const coordinatorSwarm: SwarmRuntimeControls = {
  role: 'coordinator',
  depth: 0,
  unattended: false,
  worktree_jailed_writes: false,
};

test('claudeDisallowedToolsForOptions blocks EnterPlanMode and ExitPlanMode on unattended Swarm workers', () => {
  assert.ok(CLAUDE_SWARM_WORKER_UNATTENDED_DISALLOWED_TOOLS.includes('AskUserQuestion'));
  assert.ok(CLAUDE_SWARM_WORKER_UNATTENDED_DISALLOWED_TOOLS.includes('EnterPlanMode'));
  assert.ok(CLAUDE_SWARM_WORKER_UNATTENDED_DISALLOWED_TOOLS.includes('ExitPlanMode'));

  const workerDisallowed = claudeDisallowedToolsForOptions({ swarm: workerSwarm });
  assert.ok(workerDisallowed.includes('AskUserQuestion'));
  assert.ok(workerDisallowed.includes('EnterPlanMode'));
  assert.ok(workerDisallowed.includes('ExitPlanMode'));

  const coordinatorDisallowed = claudeDisallowedToolsForOptions({ swarm: coordinatorSwarm });
  assert.equal(coordinatorDisallowed.includes('AskUserQuestion'), false);
  assert.equal(coordinatorDisallowed.includes('EnterPlanMode'), false);
  assert.equal(coordinatorDisallowed.includes('ExitPlanMode'), false);
});

test('claudeLaunchSpec passes --allowedTools mcp__crossnode__* for Swarm in native and non-native modes', () => {
  const mcpConfig = path.resolve('mcp.json');

  for (const permission_mode of ['default', 'plan', 'acceptEdits', 'bypassPermissions'] as const) {
    const nativeSpec = claudeLaunchSpec({
      mcpConfig,
      nativeControls: { provider: 'claude', permission_mode },
      swarm: workerSwarm,
    });
    const allowedIdx = nativeSpec.args.indexOf('--allowedTools');
    assert.notEqual(allowedIdx, -1, `Expected --allowedTools in native ${permission_mode} mode`);
    assert.equal(nativeSpec.args[allowedIdx + 1], 'mcp__crossnode__*');

    const disallowedIdx = nativeSpec.args.indexOf('--disallowedTools');
    assert.notEqual(disallowedIdx, -1);
    const disallowed = (nativeSpec.args[disallowedIdx + 1] ?? '').split(',');
    assert.ok(disallowed.includes('EnterPlanMode'));
    assert.ok(disallowed.includes('ExitPlanMode'));
  }

  for (const nativeControls of [
    undefined,
    { provider: 'claude' as const, permission_mode: 'crossnode_read_only' as const },
  ]) {
    const nonNativeSpec = claudeLaunchSpec({
      mcpConfig,
      nativeControls,
      swarm: workerSwarm,
    });
    const allowedIdx = nonNativeSpec.args.indexOf('--allowedTools');
    assert.notEqual(allowedIdx, -1, 'Expected --allowedTools in non-native Swarm mode');
    assert.equal(nonNativeSpec.args[allowedIdx + 1], 'mcp__crossnode__*');
  }

  const nonSwarmNativeSpec = claudeLaunchSpec({
    mcpConfig,
    nativeControls: { provider: 'claude', permission_mode: 'default' },
  });
  assert.equal(nonSwarmNativeSpec.args.includes('--allowedTools'), false);
});

test('prepareClaudeSdkRuntime configures allowedTools and enforces unattended canUseTool policy', { timeout: 10000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-sdk-'));
  const mcpPath = path.join(dir, 'mcp.json');
  await fs.writeFile(mcpPath, JSON.stringify({ mcpServers: { crossnode: { type: 'http', url: 'http://127.0.0.1:1/mcp' } } }));
  const runtimes: ClaudeRuntime[] = [];
  t.after(async () => {
    for (const runtime of runtimes) await runtime.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const capturedOptions: Options[] = [];
  const makePrewarm = (): ClaudeSdkPrewarm => (async (params?: { options?: Options }) => {
    const opts = params!.options!;
    capturedOptions.push(opts);
    let finishExit!: () => void;
    const exited = new Promise<void>(resolve => { finishExit = resolve; });
    const session = randomUUID();
    const query = {
      async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
        await exited;
      },
      initializationResult: async () => ({ commands: [], models: [], capabilities: [] }),
      setPermissionMode: async () => {},
      close: () => finishExit(),
    } as unknown as Query;
    return {
      claim: () => query,
      claimed: Promise.resolve({ sessionId: session }),
      exited,
      close: () => finishExit(),
    } as unknown as SpareProcess;
  }) as unknown as ClaudeSdkPrewarm;

  const swarmRuntime = await prepareClaudeSdkRuntime(
    {
      executable: process.execPath,
      cwd: dir,
      mcpConfig: mcpPath,
      nativeControls: { provider: 'claude', permission_mode: 'default' },
      swarm: workerSwarm,
    },
    { prewarm: makePrewarm() },
  );
  runtimes.push(swarmRuntime);

  const swarmSdkOpts = capturedOptions[0];
  assert.deepEqual(swarmSdkOpts.allowedTools, ['mcp__crossnode__*']);
  assert.ok(swarmSdkOpts.disallowedTools?.includes('EnterPlanMode'));
  assert.ok(swarmSdkOpts.disallowedTools?.includes('ExitPlanMode'));
  assert.ok(swarmSdkOpts.canUseTool);

  const signal = AbortSignal.timeout(5000);
  const swarmPostResult = await swarmSdkOpts.canUseTool!(
    'mcp__crossnode__swarm_post',
    { message: 'done' },
    { requestId: 'sdk-1', toolUseID: 'tu-1', signal } as never,
  );
  assert.deepEqual(swarmPostResult, { behavior: 'allow', updatedInput: { message: 'done' } });

  const todoResult = await swarmSdkOpts.canUseTool!(
    'TodoWrite',
    { todos: [] },
    { requestId: 'sdk-2', toolUseID: 'tu-2', signal } as never,
  );
  assert.deepEqual(todoResult, { behavior: 'allow', updatedInput: { todos: [] } });

  const askResult = await swarmSdkOpts.canUseTool!(
    'AskUserQuestion',
    { questions: [] },
    { requestId: 'sdk-3', toolUseID: 'tu-3', signal } as never,
  );
  assert.deepEqual(askResult, { behavior: 'deny', message: SWARM_UNATTENDED_DENY_MESSAGE });

  const exitPlanResult = await swarmSdkOpts.canUseTool!(
    'ExitPlanMode',
    {},
    { requestId: 'sdk-4', toolUseID: 'tu-4', signal } as never,
  );
  assert.deepEqual(exitPlanResult, { behavior: 'deny', message: SWARM_UNATTENDED_DENY_MESSAGE });

  const bashResult = await swarmSdkOpts.canUseTool!(
    'Bash',
    { command: 'echo hi' },
    { requestId: 'sdk-5', toolUseID: 'tu-5', signal } as never,
  );
  assert.deepEqual(bashResult, { behavior: 'deny', message: SWARM_UNATTENDED_DENY_MESSAGE });

  const nonSwarmRuntime = await prepareClaudeSdkRuntime(
    {
      executable: process.execPath,
      cwd: dir,
      mcpConfig: mcpPath,
      nativeControls: { provider: 'claude', permission_mode: 'default' },
    },
    { prewarm: makePrewarm() },
  );
  runtimes.push(nonSwarmRuntime);
  assert.equal(capturedOptions[1].allowedTools, undefined);
});

const fakeCliSource = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let n = 0;
const finish = () => send({ type: 'result', subtype: 'success', session_id: 'native-swarm', uuid: 'result-' + n });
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
    send({ type: 'system', subtype: 'init', session_id: 'native-swarm' });
    send({ ...m, session_id: 'native-swarm' });
    const req = JSON.parse(m.message.content[0].text);
    send({ type: 'control_request', request_id: 'req-' + n, request: req });
    return;
  }
  if (m.type === 'control_response' && m.response.request_id.startsWith('req-')) {
    finish();
  }
});
`;

async function createCliFixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-swarm-cli-'));
  const executable = path.join(dir, 'fixture.mjs');
  const log = path.join(dir, 'log.jsonl');
  await fs.writeFile(executable, fakeCliSource);
  const runtimes: ClaudeRuntime[] = [];
  t.after(async () => {
    for (const runtime of runtimes) await runtime.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    base: {
      executable: process.execPath,
      executableArgs: [executable],
      cwd: dir,
      mcpConfig: path.join(dir, 'mcp.json'),
      env: { ...process.env, LOG: log },
    },
    own(runtime: ClaudeRuntime) {
      runtimes.push(runtime);
      return runtime;
    },
    async readResponses() {
      const lines = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      return lines.filter(
        (m: { type?: string; response?: { request_id?: string } }) =>
          m.type === 'control_response' && String(m.response?.request_id ?? '').startsWith('req-'),
      );
    },
  };
}

test('createClaudeRuntime allows Crossnode MCP tools and TodoWrite while denying interactive prompts for unattended Swarm workers', { timeout: 10000 }, async t => {
  const fixture = await createCliFixture(t);
  const runtime = fixture.own(
    await createClaudeRuntime({
      ...fixture.base,
      nativeControls: { provider: 'claude', permission_mode: 'default' },
      swarm: workerSwarm,
    }),
  );

  const cases: Array<{
    request: Record<string, unknown>;
    expected: Record<string, unknown>;
  }> = [
    {
      request: {
        subtype: 'can_use_tool',
        tool_name: 'mcp__crossnode__swarm_post',
        input: { body: 'progress update' },
      },
      expected: {
        subtype: 'success',
        response: { behavior: 'allow', updatedInput: { body: 'progress update' } },
      },
    },
    {
      request: {
        subtype: 'can_use_tool',
        tool_name: 'mcp__crossnode__files_read',
        input: { paths: ['README.md'] },
      },
      expected: {
        subtype: 'success',
        response: { behavior: 'allow', updatedInput: { paths: ['README.md'] } },
      },
    },
    {
      request: {
        subtype: 'can_use_tool',
        tool_name: 'TodoWrite',
        input: { todos: [{ content: 'step 1', status: 'in_progress' }] },
      },
      expected: {
        subtype: 'success',
        response: { behavior: 'allow', updatedInput: { todos: [{ content: 'step 1', status: 'in_progress' }] } },
      },
    },
    {
      request: {
        subtype: 'can_use_tool',
        tool_name: 'AskUserQuestion',
        input: { questions: [] },
        requires_user_interaction: true,
      },
      expected: {
        subtype: 'success',
        response: { behavior: 'deny', message: SWARM_UNATTENDED_DENY_MESSAGE },
      },
    },
    {
      request: {
        subtype: 'can_use_tool',
        tool_name: 'ExitPlanMode',
        input: {},
        requires_user_interaction: true,
      },
      expected: {
        subtype: 'success',
        response: { behavior: 'deny', message: SWARM_UNATTENDED_DENY_MESSAGE },
      },
    },
    {
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: 'rm -rf /tmp/foo' },
      },
      expected: {
        subtype: 'success',
        response: { behavior: 'deny', message: SWARM_UNATTENDED_DENY_MESSAGE },
      },
    },
    {
      request: {
        subtype: 'request_user_dialog',
        dialog_kind: 'plan_approval',
        payload: {},
      },
      expected: {
        subtype: 'error',
        error: SWARM_UNATTENDED_DENY_MESSAGE,
      },
    },
  ];

  for (const item of cases) {
    const result = await runtime.prompt({
      prompt: JSON.stringify(item.request),
      signal: AbortSignal.timeout(5000),
      emit: () => {},
    });
    assert.equal(result.status, 'completed');
  }

  const responses = await fixture.readResponses();
  assert.equal(responses.length, cases.length);
  for (let i = 0; i < cases.length; i++) {
    const rest = { ...responses[i].response };
    delete rest.request_id;
    assert.deepEqual(rest, cases[i].expected, `Mismatch for case ${i} (${JSON.stringify(cases[i].request)})`);
  }
});
