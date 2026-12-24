import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  createZcodeRuntime,
  prepareZcodeRuntime,
  type ZcodeRuntimeOptions,
} from '../packages/agent-host/src/zcode-runtime.ts';
import { normalizeZcodeEvent } from '../packages/agent-host/src/zcode-events.ts';
import {
  classifyZcodeRpcError,
  classifyZcodeText,
} from '../packages/agent-host/src/zcode-diagnostics.ts';
import {
  assistantOutputView,
  projectAssistantOutput,
  type AssistantOutputProjection,
} from '../packages/coordinator/src/assistant-output.ts';
import type { DashboardUpdate } from '../packages/contracts/src/dashboard.ts';

const fakeZcodeAppServer = `
import fs from 'node:fs';
import readline from 'node:readline';

const logPath = process.env.ZCODE_LOG;
const scenario = process.env.ZCODE_SCENARIO || 'stream-and-tools';
const record = (entry) => fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n');
// ZCode Protocol V4 strictly omits "jsonrpc" on all frames.
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n');

let sessionId = 'zc-sess-1';
let currentMode = 'build';
let currentThoughtLevel = 'high';
let currentModel = { providerId: 'account:zai-individual-coding-plan', modelId: 'GLM-5.4' };
let activeTurn = false;
let openRequestId = null;

const sessionEvent = (type, payload) =>
  send({
    method: 'session/event',
    params: {
      sessionId,
      event: { sessionId, type, payload },
    },
  });

const snapshotPayload = () => ({
  session: { sessionId, title: null },
  settings: {
    mode: { current: currentMode },
    thoughtLevel: currentThoughtLevel,
    model: {
      current: currentModel,
      available: [
        {
          providerId: 'account:zai-individual-coding-plan',
          providerName: 'Z.AI Coding Plan',
          modelId: 'GLM-5.4',
          label: 'GLM 5.4',
          reasoningLevels: [
            { value: 'low', label: 'Low' },
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
          defaultReasoningLevel: 'high',
        },
      ],
    },
  },
});

record({
  boot: true,
  argv: process.argv.slice(2),
  dataBaseDir: process.env.ZCODE_DATA_BASE_DIR ?? null,
});

const rl = readline.createInterface({ input: process.stdin });
rl.on('close', () => {
  record({ eof: true });
  process.exit(0);
});

rl.on('line', (line) => {
  if (!line.trim()) return;
  const f = JSON.parse(line);
  if ('jsonrpc' in f) {
    record({ protocolViolation: 'jsonrpc_present', frame: f });
    process.stderr.write('PROTOCOL VIOLATION: incoming frame must not have jsonrpc property\\n');
    process.exit(99);
  }
  record({ rx: f });

  // Client -> Server requests
  if (typeof f.method === 'string') {
    if (f.method === 'runtime/capabilities') {
      send({
        id: f.id,
        result: {
          protocolVersion: 4,
          capabilities: { compact: true, fork: true, mcpServers: true },
        },
      });
      return;
    }

    if (f.method === 'provider/updateAccountConfig') {
      send({ id: f.id, result: { applied: true } });
      return;
    }

    if (scenario === 'legacy-preferences' && (f.method === 'session/resume' || f.method === 'session/create')) {
      if (f.params?.sessionId) sessionId = f.params.sessionId;
      openRequestId = f.id;
      send({ id: 'rev-open-prefs', method: 'session/requestRuntimePreferences', params: {} });
      return;
    }

    if (f.method === 'session/resume') {
      sessionId = scenario==='wrong-resume' ? 'foreign' : f.params.sessionId;
      if (scenario === 'resume-yolo-and-model-a') {
        currentMode = 'yolo';
        currentModel = { providerId: 'account:zai-individual-coding-plan', modelId: 'GLM-5.4' };
      } else if (scenario === 'resume-byok-provider') {
        currentMode = 'build';
        currentModel = { providerId: 'custom:my-byok', modelId: 'GLM-5.4' };
      }
      send({ id:f.id,result:snapshotPayload() });
      return;
    }
    if (f.method === 'session/create') {
      if (scenario === 'auth-error') {
        send({
          id: f.id,
          error: { code: -32000, message: 'Authentication required for ZCode session' },
        });
        return;
      }
      if (typeof f.params?.mode === 'string') currentMode = f.params.mode;
      if (typeof f.params?.thoughtLevel === 'string') currentThoughtLevel = f.params.thoughtLevel;
      send({ id: f.id, result: snapshotPayload() });
      return;
    }

    if (f.method === 'session/subscribe') {
      if (scenario==='foreign-notice') send({method:'state/updated',params:{patch:{session:{sessionId:'foreign'}}}});
      send({ id: f.id, result: { subscribed: true } });
      return;
    }

    if (f.method === 'session/setModel') {
      if (f.params?.model) currentModel = f.params.model;
      send({ id: f.id, result: snapshotPayload() });
      return;
    }

    if (f.method === 'session/setThoughtLevel') {
      if (typeof f.params?.thoughtLevel === 'string') currentThoughtLevel = f.params.thoughtLevel;
      send({ id: f.id, result: snapshotPayload() });
      return;
    }

    if (f.method === 'session/setMode') {
      if (typeof f.params?.mode === 'string') currentMode = f.params.mode;
      send({ id: f.id, result: snapshotPayload() });
      return;
    }

    if (f.method === 'session/compact') {
      send({
        id: f.id,
        result: {
          compact: { state: 'completed' },
          snapshot: snapshotPayload(),
        },
      });
      return;
    }

    if (f.method === 'session/stop') {
      send({ id: f.id, result: { stopped: true } });
      if (activeTurn) {
        activeTurn = false;
        sessionEvent('turn.completed', { resultType: 'cancelled' });
      }
      return;
    }

    if (f.method === 'session/close') {
      send({ id: f.id, result: { closed: true } });
      return;
    }

    if (f.method === 'session/send') {
      if (scenario === 'rate-limited') {
        send({
          id: f.id,
          error: {
            code: -32099,
            message: 'Upstream returned [1113] insufficient balance (HTTP 429)',
          },
        });
        return;
      }

      if (scenario === 'auth-send-error') {
        send({
          id: f.id,
          error: { code: -32000, message: 'Token expired' },
        });
        return;
      }

      if (scenario === 'empty-ack') {
        send({ id: f.id, result: {} });
        activeTurn = false;
        sessionEvent('turn.completed', { resultType: 'success' });
        return;
      }

      if (scenario === 'bare-accepted-ack') {
        send({ id: f.id, result: { accepted: true } });
        activeTurn = false;
        sessionEvent('turn.completed', { resultType: 'success' });
        return;
      }

      if (scenario === 'state-updated-dot') {
        send({ id: f.id, result: { sessionId, accepted: true, stateRevision: 3 } });
        // Same-session settings update (dot method)
        send({
          method: 'state.updated',
          params: {
            sessionId,
            patch: { mode: { current: 'edit' }, model: { current: currentModel } },
          },
        });
        // Same-session status-only update (must not clobber nativeSession.settings)
        send({
          method: 'state.updated',
          params: { sessionId, patch: { status: 'running' } },
        });
        // Foreign session update (must be ignored)
        send({
          method: 'state.updated',
          params: {
            sessionId: 'foreign-session',
            patch: { mode: { current: 'yolo' }, model: { current: { providerId: 'foreign', modelId: 'bad' } } },
          },
        });
        activeTurn = false;
        sessionEvent('turn.completed', { resultType: 'success' });
        return;
      }

      if (scenario === 'foreign-session-ack') {
        send({ id: f.id, result: { sessionId: 'foreign-session', accepted: true, stateRevision: 2 } });
        activeTurn = false;
        sessionEvent('turn.completed', { resultType: 'success' });
        return;
      }

      if (scenario === 'early-exit-before-ack') {
        process.exit(1);
      }

      if (scenario === 'real-0184-ack') {
        // Real ZCode 0.18.4 zcodeSessionSendResultSchema omits inputId.
        send({ id: f.id, result: { sessionId, accepted: true, stateRevision: 3 } });
        activeTurn = true;
        sessionEvent('model.streaming', { kind: 'text_delta', delta: 'Real 0.18.4 reply' });
        activeTurn = false;
        sessionEvent('turn.completed', { resultType: 'success' });
        return;
      }

      send({ id: f.id, result: { accepted: true, inputId: scenario==='unmatched-ack'?'different':f.params?.inputId ?? null } });
      activeTurn = true;

      if (scenario === 'stream-and-tools' || scenario === 'unmatched-ack') {
        sessionEvent('model.streaming', { kind: 'reasoning_delta', delta: 'analyzing request' });
        sessionEvent('model.streaming', { kind: 'text_delta', delta: 'Checking workspace.' });
        sessionEvent('tool.updated', {
          kind: 'scheduled',
          toolCallId: 'tc-zc-1',
          toolName: 'mcp__crossnode__files_read',
          input: { path: 'README.md' },
        });
        sessionEvent('tool.updated', {
          kind: 'started',
          toolCallId: 'tc-zc-1',
        });
        sessionEvent('tool.updated', {
          kind: 'result',
          toolCallId: 'tc-zc-1',
          result: { ok: true, lines: 12 },
        });
        sessionEvent('model.streaming', { kind: 'text_delta', delta: 'Hello ' });
        sessionEvent('model.streaming', {
          kind: 'text_delta',
          delta: 'from ZCode: ' + (f.params?.content ?? ''),
        });
        sessionEvent('session.titleUpdated', { title: 'ZCode Stream Title' });
        sessionEvent('model_request_completed', {
          usage: { inputTokens: 150, outputTokens: 40, totalTokens: 190 },
          contextWindow: 200000,
        });
        activeTurn = false;
        sessionEvent('turn.completed', {
          resultType: 'success',
          usage: { inputTokens: 150, outputTokens: 40, totalTokens: 190 },
        });
        return;
      }

      if (scenario === 'usage-events' || scenario === 'usage-steps-only') {
        // As ZCode 0.18.4 sends them: the request's status event, then the finished model step.
        const step = (querySource, usage, status = {}) => {
          if (scenario === 'usage-events')
            sessionEvent('session.updated', { type: 'model_request_completed', requestId: querySource + usage.totalTokens, querySource, usage, durationMs: 500, ...status });
          sessionEvent('session.updated', { content: '', querySource, stopReason: 'stop', usage, contextWindow: 1000000 });
        };
        step('main_turn', { inputTokens: 1000, outputTokens: 11, totalTokens: 1011, cacheReadTokens: 600 });
        step('session_title', { inputTokens: 50, outputTokens: 5, totalTokens: 55 });
        step('main_turn', { inputTokens: 2000, outputTokens: 22, totalTokens: 2022 });
        activeTurn = false;
        sessionEvent('turn.completed', {
          resultType: 'success',
          usage: { inputTokens: 3000, outputTokens: 33, totalTokens: 3033, cacheReadTokens: 600 },
        });
        return;
      }

      if (scenario === 'reverse-rpcs') {
        send({
          id: 'rev-prefs',
          method: 'session/requestRuntimePreferences',
          params: { sessionId },
        });
        return;
      }

      if (scenario === 'reverse-perm-broker') {
        send({
          id: 'rev-headers-missing',
          method: 'interaction/requestProviderRuntimeHeaders',
          params: { sessionId, providerId: 'account:zai-individual-coding-plan' },
        });
        return;
      }

      if (scenario === 'cancel') {
        sessionEvent('model.streaming', { kind: 'reasoning_delta', delta: 'working...' });
        return;
      }

      if (scenario === 'turn-failed-rate-limit') {
        activeTurn = false;
        sessionEvent('turn.failed', {
          error: { code: 'UPSTREAM', message: 'Quota exceeded [1113] HTTP 429' },
        });
        return;
      }
    }
    return;
  }

  // Client -> Server responses to reverse RPCs
  record({ reverseReply: { id: f.id, result: f.result ?? null, error: f.error ?? null } });

  if (f.id === 'rev-open-prefs') {
    const known = ['nativeSearchEnhancementsEnabled'];
    const unknown = Object.keys(f.result ?? {}).filter((key) => !known.includes(key));
    send(unknown.length > 0
      ? {
          id: openRequestId,
          error: {
            code: -32603,
            message: JSON.stringify([{ code: 'unrecognized_keys', keys: unknown, path: [], message: 'Unrecognized key' }]),
          },
        }
      : { id: openRequestId, result: snapshotPayload() });
    return;
  }

  if (f.id === 'rev-prefs') {
    send({
      id: 'rev-lang',
      method: 'session/readReplyLanguage',
      params: { sessionId },
    });
    return;
  }

  if (f.id === 'rev-lang') {
    send({
      id: 'rev-headers',
      method: 'interaction/requestProviderRuntimeHeaders',
      params: { sessionId, providerId: 'account:zai-individual-coding-plan' },
    });
    return;
  }

  if (f.id === 'rev-headers') {
    send({
      id: 'rev-perm-bridge',
      method: 'interaction/requestPermission',
      params: {
        sessionId,
        toolCallId: 'tc-bridge-1',
        toolName: 'mcp__crossnode__files_read',
        input: { paths: ['a.ts'] },
      },
    });
    return;
  }

  if (f.id === 'rev-perm-bridge') {
    send({
      id: 'rev-perm-readonly',
      method: 'interaction/requestPermission',
      params: {
        sessionId,
        toolCallId: 'tc-bash-1',
        toolName: 'Bash',
        input: { command: 'rm -rf /tmp/never' },
      },
    });
    return;
  }

  if (f.id === 'rev-perm-readonly') {
    send({
      id: 'rev-user-input',
      method: 'interaction/requestUserInput',
      params: {
        sessionId,
        toolCallId: 'tc-ask-1',
        toolName: 'AskUserQuestion',
        questions: [
          {
            id: 'env',
            header: 'Environment',
            question: 'Which environment should we deploy?',
            options: [
              { label: 'Staging', description: 'Pre-production cluster' },
              { label: 'Production', description: 'Live cluster' },
            ],
            multiSelect: false,
          },
        ],
      },
    });
    return;
  }

  if (f.id === 'rev-user-input') {
    sessionEvent('model.streaming', { kind: 'text_delta', delta: 'reverse-rpc-complete' });
    activeTurn = false;
    sessionEvent('turn.completed', { resultType: 'success' });
    return;
  }

  if (f.id === 'rev-headers-missing') {
    send({
      id: 'rev-broker-allow',
      method: 'interaction/requestPermission',
      params: {
        sessionId,
        toolCallId: 'tc-edit-1',
        toolName: 'Edit',
        input: { file: 'src/app.ts' },
      },
    });
    return;
  }

  if (f.id === 'rev-broker-allow') {
    send({
      id: 'rev-broker-deny',
      method: 'interaction/requestPermission',
      params: {
        sessionId,
        toolCallId: 'tc-bash-2',
        toolName: 'Bash',
        input: { command: 'shutdown now' },
      },
    });
    return;
  }

  if (f.id === 'rev-broker-deny') {
    sessionEvent('model.streaming', { kind: 'text_delta', delta: 'broker-complete' });
    activeTurn = false;
    sessionEvent('turn.completed', { resultType: 'success' });
    return;
  }
});
`;

async function setupFixture(
  t: TestContext,
  scenario = 'stream-and-tools',
  extra: Partial<ZcodeRuntimeOptions> = {},
  env: Record<string, string> = {},
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-zcode-runtime-'));
  const script = path.join(dir, 'fake-zcode-app-server.mjs');
  const log = path.join(dir, 'wire.jsonl');
  const mcpConfigPath = path.join(dir, 'mcp-config.json');
  await fs.writeFile(script, fakeZcodeAppServer, 'utf8');
  await fs.writeFile(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['bridge.mjs'],
          env: { CROSSNODE_TOKEN: 'redacted-test' },
        },
      },
    }),
    'utf8',
  );

  let runtime: Awaited<ReturnType<typeof createZcodeRuntime>> | undefined;
  t.after(async () => {
    await runtime?.close().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  });

  const options: ZcodeRuntimeOptions = {
    executable: process.execPath,
    executableArgs: [script],
    cwd: dir,
    mcpConfig: mcpConfigPath,
    env: {
      ...process.env,
      ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: '',
      ZCODE_API_KEY: '',
      ZAI_API_KEY: '',
      BIGMODEL_API_KEY: '',
      ZHIPU_API_KEY: '',
      ...env,
      ZCODE_SCENARIO: scenario,
      ZCODE_LOG: log,
    },
    nativeConfig: { kind: 'zcode', data_dir: path.join(dir, 'zcode-data') },
    ...extra,
  };

  return {
    dir,
    options,
    create: async () => (runtime = await createZcodeRuntime(options)),
    wire: async (): Promise<Record<string, any>[]> =>
      (await fs.readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((row) => JSON.parse(row)),
  };
}

for (const resume of [undefined,'original-session']) test('ZCode parks after capabilities and activates once: '+(resume?'resume':'new'),async t=>{
  const f=await setupFixture(t);
  const parked=await prepareZcodeRuntime({...f.options,mcpConfig:undefined});
  t.after(()=>parked.close());
  const methods=async()=> (await f.wire()).map(row=>row.rx?.method).filter(Boolean);
  assert.ok(parked.alive);
  assert.deepEqual(await methods(),['runtime/capabilities']);
  const runtime=await parked.activateSession({...f.options,resume});
  assert.equal(runtime.sessionId,resume??'zc-sess-1');
  await assert.rejects(parked.activateSession(f.options),{code:'RUNTIME_CLOSED'});
  assert.deepEqual(await methods(),['runtime/capabilities',resume?'session/resume':'session/create','session/subscribe']);
});
for (const resume of [undefined,'original-session']) test('ZCode versions without the foreground-subagent preference still open: '+(resume?'resume':'new'),async t=>{
  const f=await setupFixture(t,'legacy-preferences',{resume});
  const runtime=await f.create();
  assert.equal(runtime.sessionId,resume??'zc-sess-1');
  const wire=await f.wire();
  const open=resume?'session/resume':'session/create';
  assert.deepEqual(wire.map(row=>row.rx?.method).filter(Boolean),['runtime/capabilities',open,open,'session/subscribe']);
  assert.deepEqual(wire.filter(row=>row.reverseReply).map(row=>row.reverseReply.result),[
    {nativeSearchEnhancementsEnabled:false,agentAlwaysBackgroundEnabled:false},
    {nativeSearchEnhancementsEnabled:false},
  ]);
});
test('foreign subscription notifications cannot replace the restored ZCode identity',async t=>{
  const f=await setupFixture(t,'foreign-notice',{resume:'original'});
  const runtime=await f.create();
  assert.equal(runtime.sessionId,'original');
});
test('ZCode does not promote a foreign input receipt to acceptance',{timeout:10000},async t=>{
  const f=await setupFixture(t,'unmatched-ack');
  const events:any[]=[];
  const runtime=await f.create();
  await runtime.prompt({prompt:'hello',signal:new AbortController().signal,emit:ev=>events.push(ev)});
  assert.ok(events.some(e=>e.params?.event==='turn_started'));
  assert.ok(!events.some(e=>e.params?.event==='turn_accepted'));
});

test('ZCode rejects mismatched resume without following or closing a foreign session',async t=>{
  const f=await setupFixture(t,'wrong-resume',{resume:'owned'});
  await assert.rejects(f.create(),{code:'NATIVE_SESSION_MISMATCH'});
  assert.deepEqual((await f.wire()).map(row=>row.rx?.method).filter(Boolean),['runtime/capabilities','session/resume']);
});
test('ZCode cancellation and a changed launch directory discard unused starters before a session',async t=>{
  for (const cancel of [true,false]){
    const f=await setupFixture(t),parked=await prepareZcodeRuntime(f.options);
    t.after(()=>parked.close());
    await assert.rejects(parked.activateSession({...f.options,...(cancel?{signal:AbortSignal.abort()}:{cwd:os.tmpdir()})}));
    assert.equal(parked.alive,false);
    assert.deepEqual((await f.wire()).map(row=>row.rx?.method).filter(Boolean),['runtime/capabilities']);
  }
});

test('ZCode app-server handshake omits jsonrpc, passes user-scoped mcpServers and read_only toolDenylist, and streams deltas + tools into projectAssistantOutput', async (t) => {
  const dashboards: DashboardUpdate[] = [];
  const emitted: Record<string, any>[] = [];
  const f = await setupFixture(t, 'stream-and-tools', {
    nativeControls: { provider: 'zcode', permission_mode: 'read_only' },
    onDashboard: (u) => dashboards.push(u),
  });
  const runtime = await f.create();

  assert.equal(runtime.alive, true);
  assert.equal(runtime.sessionId, 'zc-sess-1');

  const result = await runtime.prompt({
    prompt: 'hello zcode',
    nativeControls: { provider: 'zcode', permission_mode: 'read_only' },
    signal: new AbortController().signal,
    emit: (ev) => emitted.push(ev as Record<string, any>),
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.reusable, true);
  assert.equal(emitted.filter(e=>e.params?.event==='turn_accepted').length,1);
  assert.equal(emitted.find(e=>e.params?.event==='turn_accepted')?.params.nativeInputId,
    emitted.find(e=>e.params?.event==='turn_started')?.params.nativeInputId);

  const wire = await f.wire();
  assert.ok(
    wire.every((row) => !row.protocolViolation),
    'no incoming frame may carry a jsonrpc property',
  );
  const rxFrames = wire.filter((row) => row.rx).map((row) => row.rx);
  assert.ok(rxFrames.length >= 4);
  assert.ok(
    rxFrames.every((frame) => !('jsonrpc' in frame)),
    'every ZCode Protocol V4 request must omit jsonrpc',
  );

  const boot = wire.find((row) => row.boot);
  assert.ok(boot);
  assert.ok(boot.argv.includes('app-server'));
  assert.ok(boot.argv.includes('--stdio'));

  const methods = rxFrames.map((frame) => frame.method);
  assert.equal(methods[0], 'runtime/capabilities');
  assert.equal(methods[1], 'session/create');
  assert.equal(methods[2], 'session/subscribe');
  assert.equal(methods[3], 'session/send');

  const createReq = rxFrames.find((frame) => frame.method === 'session/create');
  assert.equal(createReq.params.mode, 'plan');
  assert.deepEqual(createReq.params.toolDenylist, [
    'Bash',
    'Edit',
    'Write',
    'MultiEdit',
    'NotebookEdit',
  ]);
  assert.equal(createReq.params.mcpServers.length, 1);
  assert.equal(createReq.params.mcpServers[0].name, 'crossnode');
  assert.equal(createReq.params.mcpServers[0].scope, 'user');

  // Verify ACP session/update translations
  const updates = emitted
    .filter((ev) => ev.method === 'session/update')
    .map((ev) => ev.params.update);
  assert.ok(
    updates.some(
      (u) => u.sessionUpdate === 'agent_thought_chunk' && u.content?.text === 'analyzing request',
    ),
  );
  assert.ok(
    updates.some(
      (u) => u.sessionUpdate === 'agent_message_chunk' && u.content?.text === 'Hello ',
    ),
  );
  assert.ok(
    updates.some(
      (u) =>
        u.sessionUpdate === 'tool_call' &&
        u.status === 'pending' &&
        u.toolCallId === 'tc-zc-1' &&
        u.name === 'mcp__crossnode__files_read',
    ),
  );
  assert.ok(
    updates.some(
      (u) =>
        u.sessionUpdate === 'tool_call_update' &&
        u.status === 'in_progress' &&
        u.toolCallId === 'tc-zc-1',
    ),
  );
  assert.ok(
    updates.some(
      (u) =>
        u.sessionUpdate === 'tool_call_update' &&
        u.status === 'completed' &&
        u.toolCallId === 'tc-zc-1' &&
        u.rawOutput?.ok === true,
    ),
  );

  // Verify normalizeZcodeEvent + projectAssistantOutput (projectZcode)
  const normalized = emitted.map((ev) => normalizeZcodeEvent(ev)) as Array<Record<string, unknown>>;
  assert.ok(normalized.some((e) => e.kind === 'reasoning.delta' && e.text === 'analyzing request'));
  assert.ok(normalized.some((e) => e.kind === 'tool.requested' && e.tool_call_id === 'tc-zc-1'));
  assert.ok(normalized.some((e) => e.kind === 'native.event' && e.native_type === 'zcode.tool_call_update'));
  assert.ok(normalized.some((e) => e.kind === 'message.delta' && e.text === 'Hello '));
  assert.ok(normalized.some((e) => e.kind === 'turn.finished' && e.status === 'completed'));

  let projection: AssistantOutputProjection | undefined;
  let seq = 0;
  for (const ev of emitted) {
    const norm = normalizeZcodeEvent(ev);
    projection = projectAssistantOutput('zcode', projection, {
      ...norm,
      native: ev,
      event_seq: ++seq,
    });
  }
  const view = assistantOutputView(projection!);
  assert.equal(view.status, 'completed');
  assert.equal(view.messages.length, 2, 'tool boundary splits commentary and final reply');
  assert.equal(view.messages[0]!.text, 'Checking workspace.');
  assert.equal(view.messages[1]!.text, 'Hello from ZCode: hello zcode');
  assert.equal(view.messages[1]!.status, 'complete');
  assert.equal(view.final_message_id, view.messages[1]!.id);

  const anchorEvent = emitted.find((ev) => ev.method === 'crossnode/promptAnchor');
  assert.ok(anchorEvent && typeof (anchorEvent.params as Record<string, unknown>)?.prompt_sha256 === 'string');

  assert.ok(dashboards.some((d) => (d.provider as string) === 'zcode'));
});

test('ZCode counts a model request once, although it reports each one twice, and shows the turn its tokens', async (t) => {
  for (const scenario of ['usage-events', 'usage-steps-only']) {
    const dashboards: DashboardUpdate[] = [];
    const emitted: Record<string, any>[] = [];
    const f = await setupFixture(t, scenario, { onDashboard: (u) => dashboards.push(u) });
    const runtime = await f.create();
    const result = await runtime.prompt({
      prompt: 'count', signal: new AbortController().signal, emit: (ev) => emitted.push(ev as Record<string, any>),
    });
    assert.equal(result.status, 'completed');
    const recorded = dashboards.flatMap((u) => u.usage?.entries ?? []);
    assert.deepEqual(recorded.map((entry) => entry.total_tokens), [1011, 55, 2022], scenario);
    assert.ok(dashboards.some((u) => u.context?.window_tokens === 1_000_000), 'the model step still gives the context window');
    assert.deepEqual(emitted.filter((ev) => ev.params?.event === 'message_usage').map((ev) => ev.params.counts), [
      { inputTokens: 400, outputTokens: 11, cacheReadTokens: 600, cacheWriteTokens: 0 },
      { inputTokens: 2000, outputTokens: 22, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ], scenario);
  }
});

test('ZCode reverse RPCs handle runtime preferences, reply language, provider headers, permissions, and AskUserQuestion', async (t) => {
  const askedQuestions: Array<{ tool_name: string; questionCount: number }> = [];
  const f = await setupFixture(
    t,
    'reverse-rpcs',
    {
      nativeControls: { provider: 'zcode', permission_mode: 'read_only' },
      webSearchEnabled: false,
      nativeUserInput: async (req) => {
        askedQuestions.push({ tool_name: req.tool_name, questionCount: req.questions.length });
        assert.equal(req.tool_name, 'AskUserQuestion');
        assert.equal(req.questions[0]!.id, 'env');
        return [{ id: 'env', selected: ['Staging'] }];
      },
    },
    { ZAI_API_KEY: 'sk-test-zai-runtime-key' },
  );
  const runtime = await f.create();

  const res = await runtime.prompt({
    prompt: 'exercise reverse rpcs',
    nativeControls: { provider: 'zcode', permission_mode: 'read_only' },
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(res.status, 'completed');
  assert.equal(askedQuestions.length, 1);

  const wire = await f.wire();
  assert.ok(wire.every((row) => !row.protocolViolation));
  const replyFor = (id: string) => wire.find((row) => row.reverseReply?.id === id)?.reverseReply;

  assert.deepEqual(replyFor('rev-prefs')?.result, {
    nativeSearchEnhancementsEnabled: false,
    agentAlwaysBackgroundEnabled: false,
  });
  assert.deepEqual(replyFor('rev-lang')?.result, { language: null });
  assert.deepEqual(replyFor('rev-headers')?.result, {
    headersApplied: true,
    requestAuth: { apiKey: 'sk-test-zai-runtime-key' },
  });
  assert.equal(replyFor('rev-perm-bridge')?.result?.decision, 'allow');
  assert.equal(replyFor('rev-perm-readonly')?.result?.decision, 'deny');
  assert.deepEqual(replyFor('rev-user-input')?.result, {
    action: 'accept',
    content: {
      answers: {
        'Which environment should we deploy?': 'Staging',
        env: 'Staging',
      },
    },
  });

  // Broker native tools through nativeApproval (allow + deny) and handle missing provider headers
  const brokered: string[] = [];
  const brokerFixture = await setupFixture(t, 'reverse-perm-broker', {
    nativeControls: { provider: 'zcode', permission_mode: 'default' },
    nativeApproval: async (req) => {
      brokered.push(req.tool_name);
      if (req.tool_name === 'Edit') return { behavior: 'allow' };
      return { behavior: 'deny', message: 'Blocked by policy' };
    },
  });
  const brokerRuntime = await brokerFixture.create();
  const brokerRes = await brokerRuntime.prompt({
    prompt: 'broker native tools',
    nativeControls: { provider: 'zcode', permission_mode: 'default' },
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(brokerRes.status, 'completed');
  assert.deepEqual(brokered, ['Edit', 'Bash']);

  const brokerWire = await brokerFixture.wire();
  assert.ok(brokerWire.every((row) => !row.protocolViolation));
  const brokerReplyFor = (id: string) =>
    brokerWire.find((row) => row.reverseReply?.id === id)?.reverseReply;
  assert.equal(brokerReplyFor('rev-headers-missing')?.result?.headersApplied, false);
  assert.equal(brokerReplyFor('rev-broker-allow')?.result?.decision, 'allow');
  assert.deepEqual(brokerReplyFor('rev-broker-deny')?.result, {
    decision: 'deny',
    reason: 'Blocked by policy',
  });
});

test('ZCode runtime supports configureTurn, control(compact), interruptCurrent, and clean close', async (t) => {
  const f = await setupFixture(t, 'cancel');
  const runtime = await f.create();

  // configureTurn -> session/setModel + session/setThoughtLevel
  const configured = await runtime.configureTurn(
    {
      model: 'account:bigmodel-individual-coding-plan/GLM-5.3',
      reasoningEffort: 'medium',
    },
    new AbortController().signal,
  );
  assert.equal(configured, true);

  // control('compact') -> session/compact
  const compactEvents: Record<string, any>[] = [];
  const compactRes = await runtime.control({
    action: 'compact',
    instructions: 'Preserve architecture decisions',
    signal: new AbortController().signal,
    emit: (ev) => compactEvents.push(ev as Record<string, any>),
  });
  assert.equal(compactRes.status, 'completed');
  assert.equal(compactRes.reusable, true);

  // interruptCurrent -> session/stop
  let submitted!: () => void;
  const submittedReady = new Promise<void>((resolve) => {
    submitted = resolve;
  });
  const promptPromise = runtime.prompt({
    prompt: 'long running task',
    signal: new AbortController().signal,
    onSubmissionStarted: submitted,
    emit: () => {},
  });
  await submittedReady;
  const interruptRes = await runtime.interruptCurrent();
  assert.equal(interruptRes.status, 'stopped');
  assert.equal(interruptRes.reusable, true);
  assert.equal(interruptRes.cancelledMessageIds.length, 1);

  const promptRes = await promptPromise;
  assert.equal(promptRes.status, 'cancelled');
  assert.equal(promptRes.reusable, true);
  assert.ok(promptRes.interrupt_receipt);

  // close -> session/close + EOF clean exit
  await runtime.close();
  assert.equal(runtime.alive, false);

  const wire = await f.wire();
  assert.ok(wire.every((row) => !row.protocolViolation));
  const rxFrames = wire.filter((row) => row.rx).map((row) => row.rx);

  const setModelReq = rxFrames.find((frame) => frame.method === 'session/setModel');
  assert.deepEqual(setModelReq?.params?.model, {
    providerId: 'account:bigmodel-individual-coding-plan',
    modelId: 'GLM-5.3',
    options: { reasoningLevel: 'medium' },
  });
  const setThoughtReq = rxFrames.find((frame) => frame.method === 'session/setThoughtLevel');
  assert.equal(setThoughtReq?.params?.thoughtLevel, 'medium');
  const compactReq = rxFrames.find((frame) => frame.method === 'session/compact');
  assert.equal(compactReq?.params?.instructions, 'Preserve architecture decisions');
  const stopReq = rxFrames.find((frame) => frame.method === 'session/stop');
  assert.equal(stopReq?.params?.sessionId, 'zc-sess-1');
  const closeReq = rxFrames.find((frame) => frame.method === 'session/close');
  assert.equal(closeReq?.params?.sessionId, 'zc-sess-1');
  assert.ok(wire.some((row) => row.eof === true), 'app-server should exit cleanly on stdin EOF');
});

test('ZCode error classification maps [1113] / HTTP 429 to ZCODE_RATE_LIMITED and -32000 to AUTHENTICATION_REQUIRED', async (t) => {
  // Direct diagnostic classifier checks
  assert.equal(
    classifyZcodeText('Upstream provider error [1113]: insufficient balance'),
    'ZCODE_RATE_LIMITED',
  );
  assert.equal(classifyZcodeText('HTTP 429 Too Many Requests'), 'ZCODE_RATE_LIMITED');
  assert.equal(
    classifyZcodeRpcError({ rpcCode: -32000, message: 'Unauthorized' }),
    'AUTHENTICATION_REQUIRED',
  );

  // Runtime RPC error on session/send: [1113] / 429 -> ZCODE_RATE_LIMITED
  const rateLimitFixture = await setupFixture(t, 'rate-limited');
  const rateLimitRuntime = await rateLimitFixture.create();
  await assert.rejects(
    () =>
      rateLimitRuntime.prompt({
        prompt: 'trigger rate limit',
        signal: new AbortController().signal,
        emit: () => {},
      }),
    { code: 'ZCODE_RATE_LIMITED' },
  );

  // Runtime turn.failed event with [1113] -> turn_finished error code ZCODE_RATE_LIMITED
  const failedEvents: Record<string, any>[] = [];
  const turnFailedFixture = await setupFixture(t, 'turn-failed-rate-limit');
  const turnFailedRuntime = await turnFailedFixture.create();
  const failedRes = await turnFailedRuntime.prompt({
    prompt: 'trigger turn failed',
    signal: new AbortController().signal,
    emit: (ev) => failedEvents.push(ev as Record<string, any>),
  });
  assert.equal(failedRes.status, 'failed');
  const finishedEv = failedEvents.find(
    (ev) => ev.method === 'crossnode/zcode' && ev.params?.event === 'turn_finished',
  );
  assert.equal(finishedEv?.params?.error?.code, 'ZCODE_RATE_LIMITED');

  // Runtime RPC error on session/create: -32000 -> AUTHENTICATION_REQUIRED
  const authFixture = await setupFixture(t, 'auth-error');
  await assert.rejects(() => authFixture.create(), { code: 'AUTHENTICATION_REQUIRED' });
  assert.equal((await authFixture.wire()).filter((row) => row.rx?.method === 'session/create').length, 1);
});

test('ZCode real 0.18.4 session/send ack without inputId emits turn_accepted and promptAnchor, while rejected/empty/mismatched acks do not', async (t) => {
  // Positive: real ZCode 0.18.4 returns { sessionId, accepted: true, stateRevision } without inputId.
  const okFixture = await setupFixture(t, 'real-0184-ack');
  const okRuntime = await okFixture.create();
  const okEvents: Record<string, any>[] = [];
  const okRes = await okRuntime.prompt({
    prompt: 'hello 0.18.4',
    signal: new AbortController().signal,
    emit: (ev) => okEvents.push(ev as Record<string, any>),
  });
  assert.equal(okRes.status, 'completed');
  const acceptedEv = okEvents.find(
    (e) => e.method === 'crossnode/zcode' && e.params?.event === 'turn_accepted',
  );
  const anchorEv = okEvents.find((e) => e.method === 'crossnode/promptAnchor');
  assert.ok(acceptedEv, 'real 0.18.4 accepted reply must emit turn_accepted');
  assert.ok(anchorEv, 'real 0.18.4 accepted reply must emit crossnode/promptAnchor');
  assert.equal(anchorEv.params.message_id, acceptedEv.params.nativeInputId);
  assert.equal(anchorEv.params.native_session_id, 'zc-sess-1');

  // Negative cases: rejected, empty ack, bare accepted-only ack, foreign sessionId ack, mismatched inputId ack, early exit.
  for (const badScenario of ['unmatched-ack', 'empty-ack', 'bare-accepted-ack', 'foreign-session-ack'] as const) {
    const f = await setupFixture(t, badScenario);
    const rt = await f.create();
    const evs: Record<string, any>[] = [];
    await rt.prompt({
      prompt: 'bad ack test',
      signal: new AbortController().signal,
      emit: (ev) => evs.push(ev as Record<string, any>),
    });
    assert.ok(
      !evs.some((e) => e.method === 'crossnode/zcode' && e.params?.event === 'turn_accepted'),
      `${badScenario} must not emit turn_accepted`,
    );
    assert.ok(
      !evs.some((e) => e.method === 'crossnode/promptAnchor'),
      `${badScenario} must not emit crossnode/promptAnchor`,
    );
  }

  for (const failScenario of ['rate-limited', 'early-exit-before-ack'] as const) {
    const f = await setupFixture(t, failScenario);
    const rt = await f.create();
    const evs: Record<string, any>[] = [];
    await assert.rejects(() =>
      rt.prompt({
        prompt: 'fail before ack',
        signal: new AbortController().signal,
        emit: (ev) => evs.push(ev as Record<string, any>),
      }),
    );
    assert.ok(
      !evs.some((e) => e.method === 'crossnode/zcode' && e.params?.event === 'turn_accepted'),
      `${failScenario} must not emit turn_accepted`,
    );
    assert.ok(
      !evs.some((e) => e.method === 'crossnode/promptAnchor'),
      `${failScenario} must not emit crossnode/promptAnchor`,
    );
  }
});

test('ZCode cold resume syncs drifted mode (yolo -> read_only/plan) and model (A -> B), and skips redundant RPCs when unchanged', async (t) => {
  // Drifted case: persisted session was yolo + GLM-5.4; resume requests read_only (plan) + GLM-5.3.
  const drifted = await setupFixture(t, 'resume-yolo-and-model-a', {
    resume: 'sess-yolo-a',
    nativeControls: { provider: 'zcode', permission_mode: 'read_only' },
    model: 'account:bigmodel-individual-coding-plan/GLM-5.3',
    reasoningEffort: 'medium',
  });
  const driftedRt = await drifted.create();
  assert.equal(driftedRt.sessionId, 'sess-yolo-a');
  const driftedRx = (await drifted.wire()).filter((row) => row.rx).map((row) => row.rx);
  const setMode = driftedRx.find((frame) => frame.method === 'session/setMode');
  const setModel = driftedRx.find((frame) => frame.method === 'session/setModel');
  assert.equal(setMode?.params?.mode, 'plan', 'cold resume must downgrade yolo to plan for read_only');
  assert.deepEqual(setModel?.params?.model, {
    providerId: 'account:bigmodel-individual-coding-plan',
    modelId: 'GLM-5.3',
    options: { reasoningLevel: 'medium' },
  });

  // Unchanged case: persisted session already matches build + GLM-5.4 -> zero redundant RPCs.
  const unchanged = await setupFixture(t, 'stream-and-tools', {
    resume: 'sess-same',
    nativeControls: { provider: 'zcode', permission_mode: 'default' },
    model: 'account:zai-individual-coding-plan/GLM-5.4',
  });
  const unchangedRt = await unchanged.create();
  assert.equal(unchangedRt.sessionId, 'sess-same');
  const unchangedMethods = (await unchanged.wire())
    .map((row) => row.rx?.method)
    .filter(Boolean);
  assert.deepEqual(unchangedMethods, [
    'runtime/capabilities',
    'session/resume',
    'session/subscribe',
  ]);

  // Bare model name on BYOK resumed session keeps its BYOK provider instead of rebinding to default account.
  const byok = await setupFixture(t, 'resume-byok-provider', {
    resume: 'sess-byok',
    nativeControls: { provider: 'zcode', permission_mode: 'default' },
    model: 'GLM-5.4',
  });
  await byok.create();
  const byokMethods = (await byok.wire())
    .map((row) => row.rx?.method)
    .filter(Boolean);
  assert.deepEqual(byokMethods, [
    'runtime/capabilities',
    'session/resume',
    'session/subscribe',
  ]);
});

test('ZCode state.updated dot notifications apply same-session settings, preserve settings on status-only patch, and ignore foreign sessions', async (t) => {
  const f = await setupFixture(t, 'state-updated-dot');
  const rt = await f.create();
  await rt.prompt({
    prompt: 'check state.updated',
    signal: new AbortController().signal,
    emit: () => {},
  });
  const settings = rt.nativeSession.settings as Record<string, any>;
  assert.equal(settings?.mode?.current, 'edit');
  assert.equal(settings?.model?.current?.modelId, 'GLM-5.4');
});

test('ZCode image attachments use ZCode 0.18.4 protocol schema (kind/mimeType/dataBase64/filename/sizeBytes)', async (t) => {
  const f = await setupFixture(t, 'real-0184-ack');
  const rt = await f.create();
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const b64 = pngBytes.toString('base64');
  const { createHash } = await import('node:crypto');
  const sha256 = 'sha256:' + createHash('sha256').update(pngBytes).digest('hex');

  await rt.prompt({
    prompt: 'describe image',
    images: [{ mime_type: 'image/png', image_base64: b64, bytes: pngBytes.length, sha256 }],
    signal: new AbortController().signal,
    emit: () => {},
  });

  const sendReq = (await f.wire())
    .map((row) => row.rx)
    .find((frame) => frame?.method === 'session/send');
  assert.deepEqual(sendReq?.params?.attachments, [
    {
      kind: 'image',
      filename: 'image-1.png',
      mimeType: 'image/png',
      sizeBytes: pngBytes.length,
      dataBase64: b64,
    },
  ]);
});
