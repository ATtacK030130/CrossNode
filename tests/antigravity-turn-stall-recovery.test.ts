import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import {
  createAntigravityRuntime,
  verifyAntigravityTranscriptTurnDone,
  type AntigravityRuntimeOptions,
} from '../packages/agent-host/src/antigravity-runtime.ts';

const fakeStallAcpServer = `import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const sessionId = 'agy-stall-sess';
const scenario = process.env.ACP_SCENARIO ?? 'stall';
const transcriptPath = process.env.ACP_TRANSCRIPT_PATH;
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
const update = (u) => send({ method: 'session/update', params: { sessionId, update: u } });
const configOptions = [
  { id: 'model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
];

const writeTranscriptLine = (entry) => {
  if (!transcriptPath) return;
  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.appendFileSync(transcriptPath, JSON.stringify(entry) + '\\n');
};

let firstPromptId = null;

createInterface({ input: process.stdin }).on('line', (line) => {
  const f = JSON.parse(line);
  fs.appendFileSync(process.env.ACP_LOG, JSON.stringify(f) + '\\n');
  if (f.method === 'initialize') {
    send({
      id: f.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.15' },
        agentCapabilities: { loadSession: true, promptCapabilities: { image: false } },
      },
    });
    return;
  }
  if (f.method === 'session/new' || f.method === 'session/load') {
    send({
      id: f.id,
      result: {
        sessionId,
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] },
        configOptions,
      },
    });
    return;
  }
  if (f.method === 'session/set_mode' || f.method === 'session/close') {
    send({ id: f.id, result: {} });
    return;
  }
  if (f.method === 'session/prompt') {
    if (scenario === 'stall') {
      const reply = 'All requested checks have completed cleanly and the final summary is ready.';
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
      update({ sessionUpdate: 'usage_update', used: 4096, size: 1048576 });
      writeTranscriptLine({
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: reply,
        created_at: new Date().toISOString(),
      });
      // Intentionally hang without sending JSON-RPC response for f.id.
      return;
    }
    if (scenario.startsWith('quota-')) {
      const notice = '\\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h1m21s.\\n';
      const say = (messageId, text) => update({ sessionUpdate: 'agent_message_chunk', ...(messageId ? { messageId } : {}), content: { type: 'text', text } });
      if (scenario === 'quota-own-message') {
        say('step-278', 'I will check the ');
        say('step-278', 'remaining files next.');
        say('step-280', notice.slice(0, 40));
        say('step-280', notice.slice(40));
      } else if (scenario === 'quota-quoted') {
        say('step-278', 'agy prints this line when the quota is used up:');
        say('step-278', notice);
      } else if (scenario === 'quota-then-text') {
        say('step-278', notice);
        say('step-280', 'The line above is only an example.');
      } else {
        say(null, 'I will check the remaining files next.');
        say(null, notice);
      }
      send({ id: f.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (scenario === 'open-tool-no-false-positive') {
      const prelim = 'Running verification tool before final summary...';
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-open-1',
        name: 'mcp_crossnode_files_read',
        status: 'in_progress',
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: prelim } });
      update({ sessionUpdate: 'usage_update', used: 5120, size: 1048576 });
      writeTranscriptLine({
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: prelim,
        created_at: new Date().toISOString(),
      });
      setTimeout(() => {
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tool-open-1',
          name: 'mcp_crossnode_files_read',
          status: 'completed',
        });
        update({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Tool finished cleanly.' },
        });
        update({ sessionUpdate: 'usage_update', used: 6000, size: 1048576 });
        send({ id: f.id, result: { stopReason: 'end_turn' } });
      }, 400);
      return;
    }
    if (scenario === 'interject-timeout-then-complete') {
      if (firstPromptId === null) {
        firstPromptId = f.id;
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working on original turn...' } });
        return;
      }
      // Second concurrent prompt (steering interjection): ignore it so interject() times out,
      // then finish the original prompt cleanly after the interjection timeout has elapsed.
      setTimeout(() => {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' original turn complete.' } });
        send({ id: firstPromptId, result: { stopReason: 'end_turn' } });
      }, 200);
      return;
    }
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
    send({ id: f.id, result: { stopReason: 'end_turn' } });
  }
});
`;

async function createFixture(
  t: TestContext,
  scenario: string,
  extra: Partial<AntigravityRuntimeOptions> = {},
) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-stall-'));
  const script = path.join(directory, 'cli.mjs');
  const log = path.join(directory, 'wire.jsonl');
  const geminiDir = path.join(directory, '.gemini');
  const appDataDir = 'crossnode';
  const transcriptPath = path.join(
    geminiDir,
    appDataDir,
    'brain',
    'agy-stall-sess',
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  await fs.writeFile(script, fakeStallAcpServer);

  const options: AntigravityRuntimeOptions = {
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    env: {
      ...process.env,
      ACP_SCENARIO: scenario,
      ACP_LOG: log,
      ACP_TRANSCRIPT_PATH: transcriptPath,
    },
    nativeConfig: { kind: 'antigravity', gemini_dir: geminiDir, app_data_dir: appDataDir },
    stderr: (chunk) => t.diagnostic(chunk.toString()),
    requestTimeoutMs: 2000,
    interruptTimeoutMs: 250,
    ...extra,
  };

  let runtime: Awaited<ReturnType<typeof createAntigravityRuntime>> | undefined;
  t.after(async () => {
    await runtime?.close().catch(() => {});
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-agy-stall-'));
    await fs.rm(resolved, { recursive: true, force: true });
  });

  return {
    directory,
    transcriptPath,
    create: async () => {
      runtime = await createAntigravityRuntime(options);
      return runtime;
    },
  };
}

async function until(check: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(10);
  }
  throw new Error('Fixture condition timed out');
}

test('post-response stall watchdog recovers completed turn from transcript.jsonl when ACP hangs after usage_update', async (t) => {
  const fixture = await createFixture(t, 'stall', { postResponseStallTimeoutMs: 250 });
  const runtime = await fixture.create();
  const events: Record<string, any>[] = [];

  const startedAt = Date.now();
  const result = await runtime.prompt({
    prompt: 'Summarize checks',
    signal: new AbortController().signal,
    emit: (frame) => events.push(frame),
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(result.status, 'completed');
  assert.equal(result.sessionId, 'agy-stall-sess');
  assert.equal(result.reusable, false);
  assert.equal(runtime.alive, false);
  assert.ok(elapsedMs >= 200 && elapsedMs < 3000, `expected recovery shortly after 250ms, got ${elapsedMs}ms`);

  const finished = events.find(
    (frame) => frame.method === 'crossnode/antigravity' && frame.params?.event === 'turn_finished',
  );
  assert.ok(finished, 'expected turn_finished lifecycle event');
  assert.equal(finished.params.status, 'completed');
  assert.equal(finished.params.stopReason, 'end_turn');
  assert.equal(finished.params.stallRecovered, true);

  await runtime.close();
});

test('post-response stall watchdog does not fire while a tool call is still open', async (t) => {
  const fixture = await createFixture(t, 'open-tool-no-false-positive', {
    postResponseStallTimeoutMs: 150,
  });
  const runtime = await fixture.create();
  const events: Record<string, any>[] = [];

  const startedAt = Date.now();
  const result = await runtime.prompt({
    prompt: 'Run tool and summarize',
    signal: new AbortController().signal,
    emit: (frame) => events.push(frame),
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(result.status, 'completed');
  assert.equal(result.reusable, true);
  assert.equal(runtime.alive, true);
  assert.ok(elapsedMs >= 350, `expected turn to wait for real tool completion (~400ms), got ${elapsedMs}ms`);

  const finished = events.find(
    (frame) => frame.method === 'crossnode/antigravity' && frame.params?.event === 'turn_finished',
  );
  assert.ok(finished, 'expected turn_finished lifecycle event');
  assert.equal(finished.params.stopReason, 'end_turn');
  assert.equal(finished.params.stallRecovered, undefined);

  const streamedText = events
    .filter((frame) => frame.method === 'session/update' && frame.params?.update?.sessionUpdate === 'agent_message_chunk')
    .map((frame) => frame.params.update.content.text)
    .join('');
  assert.match(streamedText, /Tool finished cleanly\./);
});

for (const [scenario, limited] of [
  ['quota-own-message', true],
  ['quota-quoted', false],
  ['quota-then-text', false],
  ['quota-without-message-ids', false],
] as const) {
  test(`quota notice after reply text: ${scenario} ${limited ? 'ends as a usage limit' : 'stays a normal reply'}`, async (t) => {
    const runtime = await (await createFixture(t, scenario)).create();
    const before = Date.now();
    const events: Record<string, any>[] = [];
    const result = await runtime.prompt({
      prompt: 'Continue',
      signal: new AbortController().signal,
      emit: (frame) => events.push(frame),
    });
    assert.equal(result.status, limited ? 'failed' : 'completed');
    const finished = events.find((frame) => frame.params?.event === 'turn_finished')!;
    assert.equal(finished.params.error?.code, limited ? 'ANTIGRAVITY_RATE_LIMITED' : undefined);
    if (limited) {
      const resetInMs = Date.parse(finished.params.error.usage_limit.resets_at) - before;
      assert.ok(Math.abs(resetInMs - (61 * 60 + 21) * 1000) < 10_000, `reset in ${resetInMs}ms`);
    }
  });
}

test('interject timeout clears pendingSteer so the active prompt finishes cleanly without hanging', async (t) => {
  const fixture = await createFixture(t, 'interject-timeout-then-complete', {
    interjectionTimeoutMs: 100,
    postResponseStallTimeoutMs: 0,
  });
  const runtime = await fixture.create();
  const events: Record<string, any>[] = [];
  const signal = new AbortController().signal;

  const turnPromise = runtime.prompt({
    prompt: 'Long running turn',
    signal,
    emit: (frame) => events.push(frame),
  });

  await until(() =>
    events.some(
      (frame) => frame.method === 'session/update' && frame.params?.update?.sessionUpdate === 'agent_message_chunk',
    ),
  );

  const steerResult = await runtime.interject({
    id: 'ij-timeout-1',
    text: 'ignored steer',
    signal,
  });
  assert.equal(steerResult.status, 'unknown');
  assert.equal(steerResult.reason, 'NATIVE_RECEIPT_UNCONFIRMED');

  const turnResult = await turnPromise;
  assert.equal(turnResult.status, 'completed');
  assert.equal(turnResult.reusable, true);
  assert.equal(runtime.alive, true);

  await runtime.close();
});

test('verifyAntigravityTranscriptTurnDone handles middle-truncated responses and rejects stale or pending tool_calls entries', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-agy-transcript-'));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const transcriptPath = path.join(directory, 'transcript.jsonl');
  const now = Date.now();

  // Middle-truncated content matches via head/tail probes.
  const head = 'Beginning of a very long Antigravity response with detailed diagnostics and conclusions.';
  const tail = 'Final concluding paragraph confirming all verification checks passed without errors.';
  await fs.writeFile(
    transcriptPath,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: `${head}\n<truncated 12000 bytes>\n${tail}`,
      created_at: new Date(now).toISOString(),
    }) + '\n',
  );
  assert.equal(await verifyAntigravityTranscriptTurnDone(transcriptPath, now, head, tail), true);
  assert.equal(await verifyAntigravityTranscriptTurnDone(transcriptPath, now, 'completely unrelated head text', tail), true);
  assert.equal(await verifyAntigravityTranscriptTurnDone(transcriptPath, now, 'unrelated head', 'unrelated tail'), false);

  // Stale created_at from a prior turn must be rejected.
  await fs.writeFile(
    transcriptPath,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: head,
      created_at: new Date(now - 60_000).toISOString(),
    }) + '\n',
  );
  assert.equal(await verifyAntigravityTranscriptTurnDone(transcriptPath, now, head, head), false);

  // Entry with pending tool_calls must be rejected.
  await fs.writeFile(
    transcriptPath,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'mcp_crossnode_files_read' }],
      content: head,
      created_at: new Date(now).toISOString(),
    }) + '\n',
  );
  assert.equal(await verifyAntigravityTranscriptTurnDone(transcriptPath, now, head, head), false);

  // Short (<8 char) response matches cleanly.
  await fs.writeFile(
    transcriptPath,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: 'Done.',
      created_at: new Date(now).toISOString(),
    }) + '\n',
  );
  assert.equal(await verifyAntigravityTranscriptTurnDone(transcriptPath, now, 'Done.', 'Done.'), true);
});
