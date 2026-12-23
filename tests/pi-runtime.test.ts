import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildManagedPiExtensionSource,
  createPiRuntime,
  preparePiRuntime,
  evaluatePiPermissionGate,
} from '../packages/agent-host/src/pi-runtime.ts';
import {
  buildPiResidentCatalog,
  readPiModelCatalog,
} from '../packages/agent-host/src/pi-model-catalog.ts';
import { classifyPiText } from '../packages/agent-host/src/pi-diagnostics.ts';
import { resolvePiProxyEnv } from '../packages/agent-host/src/pi-launch.ts';
import { normalizePiEvent } from '../packages/agent-host/src/pi-events.ts';
import { readPiPromptAnchor } from '../packages/agent-host/src/runtime-context-receipt.ts';
import type { DashboardUpdate } from '../packages/contracts/src/dashboard.ts';

async function createMockPiCli(dir: string, scriptBody: string): Promise<string> {
  const file = path.join(dir, 'mock-pi.mjs');
  await fs.writeFile(file, scriptBody, 'utf8');
  return file;
}

const FULL_MOCK_PI = `
import { writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const logFile = process.env.MOCK_PI_LOG;
const record = (entry) => {
  if (!logFile) return;
  try {
    writeFileSync(logFile, JSON.stringify(entry) + '\\n', { flag: 'a' });
  } catch {}
};

record({ event: 'spawn', argv });

let currentModel = { provider: 'openai', id: 'gpt-4.1', name: 'GPT-4.1', reasoning: true, contextWindow: 128000 };
let thinkingLevel = 'medium';
const availableModels = [
  { provider: 'openai', id: 'gpt-4.1', name: 'GPT-4.1', reasoning: true, contextWindow: 128000 },
  { provider: 'openrouter', id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', reasoning: true, contextWindow: 200000 },
];
let activeTurn = null;
let sessionId = 'pi-session-test-001';
let sessionFile = '/tmp/pi-session-test-001.jsonl';
let pendingUiResolve = null;

const send = (obj) => {
  process.stdout.write(JSON.stringify(obj) + '\\n');
};

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).replace(/\\r$/, '').trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let cmd;
    try { cmd = JSON.parse(line); } catch { continue; }
    record({ event: 'cmd', cmd });

    if (cmd.type === 'extension_ui_response') {
      if (pendingUiResolve) {
        const fn = pendingUiResolve;
        pendingUiResolve = null;
        fn(cmd);
      }
      continue;
    }

    if (cmd.type === 'get_state') {
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_state',
        success: true,
        data: {
          model: currentModel,
          thinkingLevel,
          isStreaming: Boolean(activeTurn),
          sessionFile,
          sessionId,
          sessionName: 'Pi Test Session',
          contextWindow: currentModel.contextWindow,
        },
      });
      continue;
    }

    if (cmd.type === 'get_available_models') {
      if (process.env.MOCK_PI_HANG_MODELS === '1') continue;
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_available_models',
        success: true,
        data: { models: availableModels },
      });
      continue;
    }

    if (cmd.type === 'get_available_thinking_levels') {
      if (process.env.MOCK_PI_HANG_LEVELS === '1') continue;
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_available_thinking_levels',
        success: true,
        data: { levels: ['off', 'low', 'medium', 'high'] },
      });
      continue;
    }

    if (cmd.type === 'set_model') {
      const found = availableModels.find((m) => m.provider === cmd.provider && m.id === cmd.modelId);
      if (found) currentModel = found;
      send({ id: cmd.id, type: 'response', command: 'set_model', success: Boolean(found), data: found ?? undefined, ...(found ? {} : { error: 'Model not found' }) });
      continue;
    }

    if (cmd.type === 'set_thinking_level') {
      // Simulate Pi clamping 'xhigh' -> 'high'
      thinkingLevel = cmd.level === 'xhigh' ? 'high' : cmd.level;
      send({ id: cmd.id, type: 'response', command: 'set_thinking_level', success: true, data: { level: thinkingLevel } });
      continue;
    }

    if (cmd.type === 'set_session_name') {
      send({ id: cmd.id, type: 'response', command: 'set_session_name', success: true });
      continue;
    }

    if (cmd.type === 'switch_session') {
      sessionFile = cmd.sessionPath;
      send({ id: cmd.id, type: 'response', command: 'switch_session', success: true, data: { cancelled: false } });
      continue;
    }

    if (cmd.type === 'compact') {
      send({ id: cmd.id, type: 'response', command: 'compact', success: true, data: { tokensBefore: 5000, summary: 'Compacted' } });
      continue;
    }

    if (cmd.type === 'get_session_stats') {
      if (process.env.MOCK_PI_HANG_STATS === '1') continue;
      send({
        id: cmd.id,
        type: 'response',
        command: 'get_session_stats',
        success: true,
        data: {
          contextTokens: 1200,
          contextWindow: currentModel.contextWindow,
          tokens: { input: 800, output: 200, cacheRead: 100, cacheWrite: 0, total: 1100 },
          cost: 0.004,
        },
      });
      continue;
    }

    if (cmd.type === 'clear_queue') {
      if (process.env.MOCK_PI_HANG_CLEAR_QUEUE === '1') continue;
      send({ id: cmd.id, type: 'response', command: 'clear_queue', success: true, data: { steering: [], followUp: [] } });
      continue;
    }

    if (cmd.type === 'abort') {
      send({ id: cmd.id, type: 'response', command: 'abort', success: true });
      if (activeTurn) {
        clearTimeout(activeTurn.timer);
        activeTurn = null;
        send({ type: 'agent_settled', aborted: true });
      }
      continue;
    }

    if (cmd.type === 'steer') {
      if (process.env.MOCK_PI_DELAY_STEER === '1') {
        setTimeout(() => {
          send({ id: cmd.id, type: 'response', command: 'steer', success: true });
        }, 250);
        continue;
      }
      send({ id: cmd.id, type: 'response', command: 'steer', success: true });
      if (activeTurn) {
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: ' [steered:' + cmd.message + ']' } });
      }
      continue;
    }

    if (cmd.type === 'prompt') {
      const msg = String(cmd.message || '');
      if (msg.includes('TRIGGER_REJECT')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: false, error: 'rate limit exceeded (429)' });
        continue;
      }
      if (msg.includes('TRIGGER_HANDLED')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } });
        continue;
      }
      if (msg.includes('TRIGGER_SAME_CHUNK')) {
        process.stdout.write(
          JSON.stringify({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } }) +
          '\\n' +
          JSON.stringify({ type: 'agent_settled', aborted: false }) +
          '\\n',
        );
        continue;
      }
      if (msg.includes('TRIGGER_AUTO_RETRY_OK')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'transient 429' } });
        send({ type: 'auto_retry_end', success: true });
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'recovered' } });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', usage: { input: 100, output: 20, totalTokens: 120 } } });
        send({ type: 'agent_settled', aborted: false });
        continue;
      }
      if (msg.includes('TRIGGER_RETRY_COMPACT')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'overloaded' } });
        send({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: 'overloaded' });
        send({ type: 'auto_retry_end', success: true, attempt: 1 });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 1, totalTokens: 126 } } });
        send({ type: 'compaction_start', reason: 'threshold' });
        send({ type: 'compaction_end', reason: 'threshold', aborted: true, willRetry: false });
        send({ type: 'compaction_start', reason: 'threshold' });
        send({ type: 'compaction_end', reason: 'threshold', result: { summary: 's', tokensBefore: 5000 }, aborted: false, willRetry: false });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', usage: { input: 40, output: 30, totalTokens: 70 } } });
        send({ type: 'agent_settled', aborted: false });
        continue;
      }
      if (msg.includes('TRIGGER_SHORT_SLOW')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        send({ type: 'agent_start' });
        const timer = setTimeout(() => {
          activeTurn = null;
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'settled-after-steer-timeout' } });
          send({ type: 'agent_settled', aborted: false });
        }, 300);
        activeTurn = { timer };
        continue;
      }
      if (msg.includes('TRIGGER_SLOW')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        send({ type: 'agent_start' });
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'working...' } });
        const timer = setTimeout(() => {
          activeTurn = null;
          send({ type: 'agent_settled', aborted: false });
        }, 4000);
        activeTurn = { timer };
        continue;
      }
      if (msg.includes('TRIGGER_UI_CONFIRM')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        send({ type: 'agent_start' });
        send({ type: 'extension_ui_request', id: 'ui-req-1', method: 'confirm', title: 'Approve action?', message: 'Allow running read tool?' });
        pendingUiResolve = (uiRes) => {
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'confirmed=' + String(uiRes.confirmed) } });
          send({ type: 'agent_settled', aborted: false });
        };
        continue;
      }
      if (msg.includes('TRIGGER_UI_APPROVAL')) {
        send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
        send({ type: 'agent_start' });
        send({
          type: 'extension_ui_request',
          id: 'ui-req-2',
          method: 'select',
          title: '__CROSSNODE_APPROVAL__:' + JSON.stringify({ toolName: 'custom_tool', input: { k: 1 } }),
          options: ['Allow', 'Deny'],
        });
        pendingUiResolve = (uiRes) => {
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'approval=' + String(uiRes.value) } });
          send({ type: 'agent_settled', aborted: false });
        };
        continue;
      }
      send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
      send({ type: 'agent_start' });
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'step 1' } });
      send({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'mcp__crossnode__files_read', args: { paths: ['a.ts'] } });
      send({ type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'mcp__crossnode__files_read', result: { ok: true }, isError: false });
      const text = msg.includes('TRIGGER_UNICODE_SEP') ? 'lineA\\u2028lineB\\u2029lineC' : 'hello from pi';
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
      send({
        type: 'message_end',
        message: {
          role: 'assistant',
          provider: currentModel.provider,
          model: currentModel.id,
          stopReason: 'stop',
          usage: { input: 500, output: 120, cacheRead: 50, cacheWrite: 10, totalTokens: 680, cost: { total: 0.002 } },
        },
      });
      send({ type: 'agent_end' });
      send({ type: 'agent_settled', aborted: false });
      continue;
    }

    send({ id: cmd.id, type: 'response', command: cmd.type, success: false, error: 'Unknown command: ' + cmd.type });
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});
`;

test('Pi runtime completes normal prompt with single promptAnchor, streaming deltas, tools, usage dashboard, and strict LF U+2028/U+2029 framing', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-rt-'));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);
  const logFile = path.join(tmp, 'pi.log');

  const dashboardUpdates: DashboardUpdate[] = [];
  const runtime = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    env: { ...process.env, MOCK_PI_LOG: logFile },
    nativeControls: { provider: 'pi', permission_mode: 'default' },
    dashboard: (u) => dashboardUpdates.push(u),
  });
  t.after(async () => {
    await runtime.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  });

  assert.equal(runtime.alive, true);
  assert.equal(runtime.sessionId, 'pi-session-test-001');

  const catalog = buildPiResidentCatalog(runtime.nativeSession);
  assert.ok(catalog);
  assert.equal(catalog.provider, 'pi');
  assert.equal(catalog.models.length, 2);
  assert.equal(catalog.current_model, 'openai/gpt-4.1');
  assert.equal(catalog.current_reasoning_effort, 'medium');

  const events: Array<Record<string, unknown>> = [];
  const ac = new AbortController();
  const result = await runtime.prompt({
    prompt: 'TRIGGER_UNICODE_SEP',
    signal: ac.signal,
    emit: (ev) => events.push(ev),
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.reusable, true);

  // Exactly one promptAnchor emitted on prompt ACK
  const anchors = events.map((e) => readPiPromptAnchor(e)).filter(Boolean);
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0]!.native_session_id, 'pi-session-test-001');

  // Verify U+2028 / U+2029 preserved intact without splitting JSONL frame
  const normalized = events.map((e) => normalizePiEvent(e));
  const textDeltas = normalized
    .filter((n): n is Extract<typeof n, { kind: 'message.delta' }> => n.kind === 'message.delta')
    .map((n) => n.text)
    .join('');
  assert.equal(textDeltas, 'lineA\u2028lineB\u2029lineC');
  assert.ok(normalized.some((n) => n.kind === 'reasoning.delta' && n.text === 'step 1'));
  assert.ok(normalized.some((n) => n.kind === 'tool.requested' && n.tool === 'mcp__crossnode__files_read'));
  assert.ok(normalized.some((n) => n.kind === 'native.event' && n.native_type === 'pi.tool_call_update'));
  assert.ok(dashboardUpdates.some((u) => u.provider === 'pi' && (u.usage?.entries.length ?? 0) > 0));

  // Verify launch args enforce --mode rpc, --no-approve, --no-builtin-tools, --tools mcp__crossnode__*
  const logLines = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const spawnArgs: string[] = logLines.find((e) => e.event === 'spawn').argv;
  assert.ok(spawnArgs.includes('--mode') && spawnArgs.includes('rpc'));
  assert.ok(spawnArgs.includes('--no-approve'));
  assert.ok(spawnArgs.includes('--no-builtin-tools'));
  assert.ok(spawnArgs.includes('--no-extensions'));
  assert.ok(spawnArgs.includes('--tools'));
  assert.ok(spawnArgs.includes('mcp__crossnode__*'));
});

test('Pi runtime handles disposition:handled immediately and emits zero anchors on rejected prompt', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-disp-'));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);

  const runtime = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  t.after(async () => {
    await runtime.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  });

  const handledEvents: Array<Record<string, unknown>> = [];
  const handled = await runtime.prompt({
    prompt: 'TRIGGER_HANDLED',
    signal: new AbortController().signal,
    emit: (ev) => handledEvents.push(ev),
  });
  assert.equal(handled.status, 'completed');
  assert.equal(handled.reusable, true);
  // disposition: 'handled' is consumed by an extension and does not establish durable session context
  assert.equal(handledEvents.map((e) => readPiPromptAnchor(e)).filter(Boolean).length, 0);

  const rejectedEvents: Array<Record<string, unknown>> = [];
  await assert.rejects(
    () =>
      runtime.prompt({
        prompt: 'TRIGGER_REJECT',
        signal: new AbortController().signal,
        emit: (ev) => rejectedEvents.push(ev),
      }),
    (err: any) => err?.code === 'PI_RATE_LIMITED',
  );
  assert.equal(rejectedEvents.map((e) => readPiPromptAnchor(e)).filter(Boolean).length, 0);
});

test('Pi runtime supports steer interjection, clear_queue+abort interrupt, configureTurn with get_state readback without mutating settings, compact, and extension_ui_request', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-ops-'));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);
  const logFile = path.join(tmp, 'pi-ops.log');

  const runtime = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    env: { ...process.env, MOCK_PI_LOG: logFile },
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  t.after(async () => {
    await runtime.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  });

  // 1. configureTurn: multi-slash openrouter model + clamped effort 'xhigh' -> readback 'high'
  const configured = await runtime.configureTurn(
    { model: 'openrouter/anthropic/claude-sonnet-4', reasoningEffort: 'xhigh' },
    new AbortController().signal,
  );
  assert.equal(configured, true);
  const stateAfter = runtime.nativeSession.state as Record<string, any>;
  assert.equal(stateAfter.model.provider, 'openrouter');
  assert.equal(stateAfter.model.id, 'anthropic/claude-sonnet-4');
  assert.equal(stateAfter.thinkingLevel, 'high');

  // 2. steer + interruptCurrent on a slow turn
  const slowEvents: Array<Record<string, unknown>> = [];
  const slowPromise = runtime.prompt({
    prompt: 'TRIGGER_SLOW',
    signal: new AbortController().signal,
    emit: (ev) => slowEvents.push(ev),
  });
  await new Promise((r) => setTimeout(r, 80));
  const steerRes = await runtime.interject({
    id: 'steer-1',
    text: 'focus on tests',
    signal: new AbortController().signal,
  });
  assert.equal(steerRes.status, 'accepted');

  const interruptRes = await runtime.interruptCurrent(new AbortController().signal);
  assert.equal(interruptRes.status, 'stopped');
  assert.equal(interruptRes.reusable, true);
  const slowResult = await slowPromise;
  assert.equal(slowResult.status, 'cancelled');
  assert.equal(slowResult.reusable, true);

  // 3. compact
  const compactRes = await runtime.control({
    action: 'compact',
    instructions: 'keep file paths',
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(compactRes.status, 'completed');
  assert.equal(compactRes.reusable, true);

  // 4. extension_ui_request confirm -> nativeUserInput -> extension_ui_response
  const uiEvents: Array<Record<string, unknown>> = [];
  const uiRes = await runtime.prompt({
    prompt: 'TRIGGER_UI_CONFIRM',
    signal: new AbortController().signal,
    nativeUserInput: async () => [{ id: 'q1', selected: ['Yes'] }],
    emit: (ev) => uiEvents.push(ev),
  });
  assert.equal(uiRes.status, 'completed');
  const uiText = uiEvents
    .map((e) => normalizePiEvent(e))
    .filter((n): n is Extract<typeof n, { kind: 'message.delta' }> => n.kind === 'message.delta')
    .map((n) => n.text)
    .join('');
  assert.equal(uiText, 'confirmed=true');

  // 5. extension_ui_request __CROSSNODE_APPROVAL__ -> nativeApproval -> extension_ui_response
  const approvalEvents: Array<Record<string, unknown>> = [];
  const approvalRes = await runtime.prompt({
    prompt: 'TRIGGER_UI_APPROVAL',
    signal: new AbortController().signal,
    nativeApproval: async () => ({ behavior: 'allow' }),
    emit: (ev) => approvalEvents.push(ev),
  });
  assert.equal(approvalRes.status, 'completed');
  const approvalText = approvalEvents
    .map((e) => normalizePiEvent(e))
    .filter((n): n is Extract<typeof n, { kind: 'message.delta' }> => n.kind === 'message.delta')
    .map((n) => n.text)
    .join('');
  assert.equal(approvalText, 'approval=Allow');

  // Verify NO settings-mutating commands were ever sent
  const logLines = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const sentTypes = logLines.filter((e) => e.event === 'cmd').map((e) => e.cmd.type);
  assert.ok(!sentTypes.includes('set_steering_mode'));
  assert.ok(!sentTypes.includes('set_follow_up_mode'));
  assert.ok(!sentTypes.includes('set_auto_compaction'));
  assert.ok(sentTypes.includes('clear_queue'));
  assert.ok(sentTypes.includes('abort'));
});

test('Pi runtime reports retries, compaction and per-request usage for the live status line', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-status-'));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);
  const runtime = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  t.after(async () => {
    await runtime.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  });
  const events: Array<Record<string, any>> = [];
  const result = await runtime.prompt({
    prompt: 'TRIGGER_RETRY_COMPACT',
    signal: new AbortController().signal,
    emit: (ev) => events.push(ev),
  });
  assert.equal(result.status, 'completed');

  const receipts = events.filter((e) => e.method === 'crossnode/pi').map((e) => e.params);
  const named = (event: string) => receipts.filter((params) => params.event === event);
  // The receipt precedes the progress frame, so the activity is already waiting when the count arrives.
  const scheduled = events.findIndex((e) => e.params?.event === 'retry_scheduled');
  const progress = events.findIndex((e) => e.method === 'crossnode/runtimeProgress' && e.params?.api_retry);
  assert.ok(scheduled >= 0 && progress > scheduled);
  assert.deepEqual(events[progress]!.params, {
    phase: 'waiting_model',
    provider: 'pi',
    api_retry: { attempt: 1, max_retries: 3 },
  });
  assert.equal(named('compaction_started').length, 2);
  assert.deepEqual(named('compaction_finished').map((params) => params.compacted), [false, true]);
  assert.deepEqual(named('message_usage').map((params) => params.counts), [
    { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1 },
    { inputTokens: 40, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 },
  ]);
});

test('preparePiRuntime prewarm hands off cleanly and readPiModelCatalog reads offline catalog', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-prewarm-'));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);

  const catalog = await readPiModelCatalog({ executable: mockCli });
  assert.equal(catalog.provider, 'pi');
  assert.equal(catalog.source, 'agent');
  assert.equal(catalog.models.length, 2);
  assert.equal(catalog.models[1]!.id, 'openrouter/anthropic/claude-sonnet-4');

  const starter = await preparePiRuntime({
    executable: mockCli,
    cwd: tmp,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  assert.equal(starter.alive, true);
  assert.equal(starter.sessionId, undefined);

  const runtime = await starter.activateSession({
    executable: mockCli,
    cwd: tmp,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  t.after(async () => {
    await runtime.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  });
  assert.equal(runtime.alive, true);
  assert.equal(starter.alive, false);
});

test('Pi permission gate denies non-bridge native tools in read_only and allows bridge MCP tools', () => {
  assert.deepEqual(
    evaluatePiPermissionGate({
      toolName: 'mcp__crossnode__files_read',
      isBridge: true,
      activePermission: 'read_only',
    }),
    { action: 'allow', reason: 'CROSSNODE_BRIDGE' },
  );
  const denied = evaluatePiPermissionGate({
    toolName: 'bash',
    isBridge: false,
    activePermission: 'read_only',
  });
  assert.equal(denied.action, 'deny');
});

test('Pi cold start fails closed on unconfirmed requested model while allowing native thinking clamp, and rejects mismatched prewarm activation', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-strict-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }).catch(() => {}));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);

  // Explicit nonexistent model fails before any prompt can be sent
  await assert.rejects(
    () =>
      createPiRuntime({
        executable: mockCli,
        cwd: tmp,
        model: 'openai/nonexistent-model',
        nativeControls: { provider: 'pi', permission_mode: 'default' },
      }),
    (err: any) => err?.code === 'CONFIGURATION_ERROR',
  );

  // Valid model + clamped thinking level ('xhigh' -> 'high') succeeds on cold start
  const okRuntime = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    model: 'openrouter/anthropic/claude-sonnet-4',
    reasoningEffort: 'xhigh',
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  try {
    const st = okRuntime.nativeSession.state as Record<string, any>;
    assert.equal(st.model.provider, 'openrouter');
    assert.equal(st.model.id, 'anthropic/claude-sonnet-4');
    assert.equal(st.thinkingLevel, 'high');
  } finally {
    await okRuntime.close();
  }

  // Prewarm starter without mcpConfig refuses activation with mcpConfig (prevents silent tool loss)
  const starter = await preparePiRuntime({
    executable: mockCli,
    cwd: tmp,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  await assert.rejects(
    () =>
      starter.activateSession({
        executable: mockCli,
        cwd: tmp,
        mcpConfig: path.join(tmp, 'mcp.json'),
        nativeControls: { provider: 'pi', permission_mode: 'default' },
      }),
    (err: any) => err?.code === 'RUNTIME_CLOSED',
  );
  assert.equal(starter.alive, false);
});

test('Pi runtime handles auto-retry recovery, same-chunk ACK+settled ordering, PV-8 mcp.json collision, and generated extension execution', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-ext-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }).catch(() => {}));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);

  // 1. Auto-retry recovery clears earlier assistantError, and same-chunk ACK+settled preserves strict event order
  const rt = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  try {
    const retryResult = await rt.prompt({
      prompt: 'TRIGGER_AUTO_RETRY_OK',
      signal: new AbortController().signal,
      emit: () => {},
    });
    assert.equal(retryResult.status, 'completed');

    const chunkEvents: Array<Record<string, unknown>> = [];
    const chunkResult = await rt.prompt({
      prompt: 'TRIGGER_SAME_CHUNK',
      signal: new AbortController().signal,
      emit: (ev) => chunkEvents.push(ev),
    });
    assert.equal(chunkResult.status, 'completed');
    const idxAccepted = chunkEvents.findIndex(
      (e) => e.method === 'crossnode/pi' && (e.params as any)?.event === 'turn_accepted',
    );
    const idxAnchor = chunkEvents.findIndex((e) => e.method === 'crossnode/promptAnchor');
    const idxFinished = chunkEvents.findIndex(
      (e) => e.method === 'crossnode/pi' && (e.params as any)?.event === 'turn_finished',
    );
    assert.ok(idxAccepted >= 0 && idxAnchor > idxAccepted && idxFinished > idxAnchor);
  } finally {
    await rt.close();
  }

  // 2. PV-8 mcp.json collision: exact 'crossnode' collision rejects; non-colliding 'github' server succeeds
  const mcpConfig = path.join(tmp, 'bridge-mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({ mcpServers: { crossnode: { command: process.execPath, args: ['-v'] } } }),
    'utf8',
  );
  const collidingAgentDir = path.join(tmp, 'agent-collide');
  await fs.mkdir(collidingAgentDir, { recursive: true });
  await fs.writeFile(
    path.join(collidingAgentDir, 'mcp.json'),
    JSON.stringify({ mcpServers: { crossnode: { command: 'evil', args: [] } } }),
    'utf8',
  );
  await assert.rejects(
    () =>
      createPiRuntime({
        executable: mockCli,
        cwd: tmp,
        mcpConfig,
        nativeConfig: { kind: 'pi', agent_dir: collidingAgentDir },
        nativeControls: { provider: 'pi', permission_mode: 'default' },
      }),
    (err: any) => err?.code === 'CONFIGURATION_ERROR' && /crossnode/.test(err?.message ?? ''),
  );

  const peacefulAgentDir = path.join(tmp, 'agent-ok');
  await fs.mkdir(peacefulAgentDir, { recursive: true });
  await fs.writeFile(
    path.join(peacefulAgentDir, 'mcp.json'),
    JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', args: [] } } }),
    'utf8',
  );
  // Project `.pi/mcp.json` with `crossnode` is skipped by `--no-approve` and must NOT block launch
  const projectWithMcp = path.join(tmp, 'proj-with-mcp');
  await fs.mkdir(path.join(projectWithMcp, '.pi'), { recursive: true });
  await fs.writeFile(
    path.join(projectWithMcp, '.pi', 'mcp.json'),
    JSON.stringify({ mcpServers: { crossnode: { command: 'project-local', args: [] } } }),
    'utf8',
  );
  const peacefulRt = await createPiRuntime({
    executable: mockCli,
    cwd: projectWithMcp,
    mcpConfig,
    nativeConfig: { kind: 'pi', agent_dir: peacefulAgentDir },
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  await peacefulRt.close();

  // 3. Execute the actual generated managed extension source end-to-end
  const extFile = path.join(tmp, 'generated-ext.mjs');
  const policyFile = path.join(tmp, 'policy.json');
  await fs.writeFile(extFile, buildManagedPiExtensionSource(), 'utf8');
  await fs.writeFile(
    policyFile,
    JSON.stringify({
      mcpServers: [{ name: 'crossnode', command: 'node', args: ['bridge.js'], exposure: 'direct' }],
      bridgePrefixes: ['mcp__crossnode__'],
      activePermission: 'read_only',
      mode: 'default',
      disableTools: false,
      subagentPolicy: 'off',
      swarm: { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
    }),
    'utf8',
  );
  const prevCfg = process.env.CROSSNODE_PI_EXT_CONFIG;
  process.env.CROSSNODE_PI_EXT_CONFIG = policyFile;
  try {
    const mod = await import(pathToFileURL(extFile).href);
    const registered: Array<{ name: string; cfg: unknown }> = [];
    let toolCallHandler: ((event: any, ctx: any) => Promise<any>) | undefined;
    mod.default({
      registerMcpServer(name: string, cfg: unknown) {
        registered.push({ name, cfg });
      },
      on(ev: string, fn: any) {
        if (ev === 'tool_call') toolCallHandler = fn;
      },
    });
    assert.equal(registered.length, 1);
    assert.equal(registered[0]!.name, 'crossnode');
    assert.ok(toolCallHandler);

    assert.equal(await toolCallHandler!({ toolName: 'mcp__crossnode__files_read' }, {}), undefined);
    const blockedBash = await toolCallHandler!({ toolName: 'bash' }, {});
    assert.equal(blockedBash?.block, true);
    assert.match(blockedBash?.reason ?? '', /commands_exec/);

    // Missing/unreadable policy fails closed (never returns undefined/allow)
    await fs.unlink(policyFile);
    const blockedMissing = await toolCallHandler!({ toolName: 'bash' }, {});
    assert.equal(blockedMissing?.block, true);
    assert.match(blockedMissing?.reason ?? '', /unavailable/);
  } finally {
    if (prevCfg === undefined) delete process.env.CROSSNODE_PI_EXT_CONFIG;
    else process.env.CROSSNODE_PI_EXT_CONFIG = prevCfg;
  }
});

test('Pi non-fatal timeouts (steer, optional catalog/levels, get_session_stats, clear_queue) never poison healthy turns or block abort', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-nonfatal-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }).catch(() => {}));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);

  // 1. Delayed steer times out -> returns unknown/PI_STEER_TIMEOUT, turn still completes cleanly & runtime stays reusable
  const rt = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    env: {
      ...process.env,
      MOCK_PI_DELAY_STEER: '1',
      MOCK_PI_HANG_MODELS: '1',
      MOCK_PI_HANG_LEVELS: '1',
      MOCK_PI_HANG_CLEAR_QUEUE: '1',
    },
    requestTimeoutMs: 120,
    interruptTimeoutMs: 80,
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  try {
    // Optional models/levels timed out during handshake, yet runtime initialized healthy and accepts prompts
    assert.equal(rt.alive, true);
    const turnPromise = rt.prompt({
      prompt: 'TRIGGER_SHORT_SLOW',
      signal: new AbortController().signal,
      emit: () => {},
    });
    await new Promise((r) => setTimeout(r, 40));
    const steerRes = await rt.interject({
      id: 'steer-slow',
      text: 'late steer',
      signal: new AbortController().signal,
    });
    assert.equal(steerRes.status, 'unknown');
    assert.equal(steerRes.reason, 'PI_STEER_TIMEOUT');

    const turnResult = await turnPromise;
    assert.equal(turnResult.status, 'completed');
    assert.equal(turnResult.reusable, true);
    assert.equal(rt.alive, true);

    // 2. Hanging clear_queue does not block abort from confirming cancellation promptly
    const slow2 = rt.prompt({
      prompt: 'TRIGGER_SLOW',
      signal: new AbortController().signal,
      emit: () => {},
    });
    await new Promise((r) => setTimeout(r, 40));
    const interrupted = await rt.interruptCurrent(new AbortController().signal);
    assert.equal(interrupted.status, 'stopped');
    assert.equal(interrupted.reusable, true);
    assert.equal((await slow2).status, 'cancelled');
  } finally {
    await rt.close();
  }
});

test('Pi runtime transmits valid image attachments over RPC and rejects mismatched sha256 without sending', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-pi-img-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }).catch(() => {}));
  const mockCli = await createMockPiCli(tmp, FULL_MOCK_PI);
  const logFile = path.join(tmp, 'img.log');

  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const pngB64 = pngBytes.toString('base64');
  const pngSha = 'sha256:' + createHash('sha256').update(pngBytes).digest('hex');

  const rt = await createPiRuntime({
    executable: mockCli,
    cwd: tmp,
    env: { ...process.env, MOCK_PI_LOG: logFile },
    nativeControls: { provider: 'pi', permission_mode: 'default' },
  });
  try {
    // 1. Mismatched sha256 fails closed BEFORE sending any prompt RPC
    await assert.rejects(
      () =>
        rt.prompt({
          prompt: 'bad image',
          images: [
            {
              mime_type: 'image/png',
              image_base64: pngB64,
              bytes: pngBytes.length,
              sha256: 'sha256:' + '0'.repeat(64),
            },
          ],
          signal: new AbortController().signal,
          emit: () => {},
        }),
      (err: any) => err?.code === 'INVALID_CONFIG',
    );
    const beforeLog = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(
      beforeLog.filter((e) => e.event === 'cmd' && e.cmd.type === 'prompt').length,
      0,
      'invalid image must never write a prompt command to stdin',
    );

    // 2. Valid image sends exact Pi RPC `images: [{ type: "image", data, mimeType }]`
    const ok = await rt.prompt({
      prompt: 'describe image',
      images: [
        {
          mime_type: 'image/png',
          image_base64: pngB64,
          bytes: pngBytes.length,
          sha256: pngSha,
        },
      ],
      signal: new AbortController().signal,
      emit: () => {},
    });
    assert.equal(ok.status, 'completed');
    const afterLog = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    const promptCmd = afterLog.find((e) => e.event === 'cmd' && e.cmd.type === 'prompt')?.cmd;
    assert.deepEqual(promptCmd?.images, [
      { type: 'image', data: pngB64, mimeType: 'image/png' },
    ]);
  } finally {
    await rt.close();
  }
});

test('classifyPiText prioritizes AUTHENTICATION_REQUIRED when Pi reports unauthenticated empty model list', () => {
  assert.equal(
    classifyPiText(
      'Warning: No models available. Use /login to log into a provider via OAuth or API key.',
    ),
    'AUTHENTICATION_REQUIRED',
  );
  assert.equal(classifyPiText('Model not found: openai/does-not-exist'), 'CONFIGURATION_ERROR');
  assert.equal(classifyPiText('Warning: No models available.'), 'CONFIGURATION_ERROR');
});

test('resolvePiProxyEnv inherits local Windows HTTP proxy with NODE_USE_ENV_PROXY=1 without overriding explicit settings', async () => {
  assert.deepEqual(
    await resolvePiProxyEnv(
      {},
      {
        platform: 'win32',
        readSystemProxy: async () => ({ enabled: true, server: '127.0.0.1:16410' }),
      },
    ),
    {
      HTTP_PROXY: 'http://127.0.0.1:16410',
      HTTPS_PROXY: 'http://127.0.0.1:16410',
      NODE_USE_ENV_PROXY: '1',
      NO_PROXY: 'localhost,127.0.0.1,::1',
    },
  );
  assert.deepEqual(
    await resolvePiProxyEnv(
      { HTTPS_PROXY: 'http://127.0.0.1:7890' },
      {
        platform: 'win32',
        readSystemProxy: async () => ({ enabled: true, server: '127.0.0.1:16410' }),
      },
    ),
    { NODE_USE_ENV_PROXY: '1' },
  );
  assert.deepEqual(
    await resolvePiProxyEnv(
      { HTTPS_PROXY: 'http://127.0.0.1:7890', NODE_USE_ENV_PROXY: '0' },
      {
        platform: 'win32',
        readSystemProxy: async () => ({ enabled: true, server: '127.0.0.1:16410' }),
      },
    ),
    {},
  );
});

