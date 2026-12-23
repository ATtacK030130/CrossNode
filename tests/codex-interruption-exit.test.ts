import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';
import { classifySessionInterruption } from '../packages/coordinator/src/session-recovery.ts';

async function makeFakeCodex(t: { after(fn: () => Promise<void> | void): void }, behavior: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-exit-'));
  const script = path.join(directory, 'fake-codex.mjs');
  await fs.writeFile(
    script,
    `import { createInterface } from 'node:readline';
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const input = createInterface({ input: process.stdin });
${behavior}
`,
    'utf8',
  );
  t.after(async () => {
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    // The child's working directory stays locked on Windows until it has fully exited.
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  return { directory, script };
}

for (const exitCode of [1, 0]) {
  test(`Codex exit (${exitCode}) after turn ID is classified as NATIVE_RUNTIME_EXITED and recoverable`, { timeout: 12000 }, async (t) => {
    const { directory, script } = await makeFakeCodex(
      t,
      `input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_exit' } } });
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn_1' } } });
    send({ method: 'turn/started', params: { threadId: 'thr_exit', turn: { id: 'turn_1' } } });
    process.stderr.write('SENSITIVE_RAW_STDERR_SECRET_12345\\n');
    setTimeout(() => process.exit(${exitCode}), 30);
  }
});`,
    );
    const runtime = await createCodexRuntime({
      executable: process.execPath,
      executableArgs: [script],
      cwd: directory,
      signal: AbortSignal.timeout(8000),
    });
    t.after(() => runtime.close());
    let caught: (Error & { code?: string }) | undefined;
    try {
      await runtime.prompt({
        prompt: 'hello',
        signal: AbortSignal.timeout(8000),
        emit: () => {},
      });
    } catch (error) {
      caught = error as Error & { code?: string };
    }
    assert.ok(caught instanceof Error);
    assert.equal(caught.code, 'NATIVE_RUNTIME_EXITED');
    assert.doesNotMatch(caught.message, /SENSITIVE_RAW_STDERR_SECRET_12345/);
    const failure = runtimeFailure(caught, {
      code: 'PERSISTENT_RUNTIME_FAILED',
      provider: 'codex',
      phase: 'waiting_model',
    });
    assert.equal(failure.underlying_code, 'NATIVE_RUNTIME_EXITED');
    assert.doesNotMatch(JSON.stringify(failure), /SENSITIVE_RAW_STDERR_SECRET_12345/);
    assert.equal(classifySessionInterruption({ error: failure }), 'runtime_exited');
  });
}

test('Codex exit before turn ID is confirmed stays unclassified (unconfirmed submission)', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_pre_id' } } });
  else if (m.method === 'turn/start') {
    process.exit(1);
  }
});`,
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    signal: AbortSignal.timeout(8000),
  });
  t.after(() => runtime.close());
  let caught: (Error & { code?: string }) | undefined;
  try {
    await runtime.prompt({
      prompt: 'unconfirmed submit',
      signal: AbortSignal.timeout(8000),
      emit: () => {},
    });
  } catch (error) {
    caught = error as Error & { code?: string };
  }
  assert.ok(caught instanceof Error);
  assert.equal(caught.code, undefined);
  const failure = runtimeFailure(caught, {
    code: 'PERSISTENT_RUNTIME_FAILED',
    provider: 'codex',
    phase: 'submitting_message',
  });
  assert.equal(failure.underlying_code, undefined);
  assert.equal(classifySessionInterruption({ error: failure }), 'unclassified');
});

test('Codex exit during compact control turn stays unclassified', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `import fs from 'node:fs';
import path from 'node:path';
if (process.argv.includes('generate-json-schema')) {
  // Compaction is offered only when the installed CLI's schema declares it.
  const out = process.argv[process.argv.indexOf('--out') + 1];
  fs.mkdirSync(path.join(out, 'v2'), { recursive: true });
  fs.writeFileSync(path.join(out, 'ClientRequest.json'), JSON.stringify(['thread/compact/start']));
  fs.writeFileSync(path.join(out, 'v2/ThreadCompactStartParams.json'), JSON.stringify({ properties: { threadId: {} } }));
  process.exit(0);
}
input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_compact' } } });
  else if (m.method === 'thread/compact/start') {
    send({ id: m.id, result: {} });
    send({ method: 'item/started', params: { threadId: 'thr_compact', turnId: 'turn_compact_1', item: { id: 'it1', type: 'contextCompaction' } } });
    setTimeout(() => process.exit(1), 30);
  }
});`,
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    signal: AbortSignal.timeout(8000),
  });
  t.after(() => runtime.close());
  let caught: (Error & { code?: string }) | undefined;
  try {
    await runtime.control({
      action: 'compact',
      signal: AbortSignal.timeout(8000),
      emit: () => {},
    });
  } catch (error) {
    caught = error as Error & { code?: string };
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /closed before replying/);
  assert.equal(caught.code, undefined);
  const failure = runtimeFailure(caught, {
    code: 'PERSISTENT_RUNTIME_FAILED',
    provider: 'codex',
    phase: 'waiting_model',
  });
  assert.equal(classifySessionInterruption({ error: failure }), 'unclassified');
});

test('Codex oversized event line is tagged NATIVE_PROTOCOL_INVALID and stays non-resumable', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_big' } } });
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn_big' } } });
    send({ method: 'turn/started', params: { threadId: 'thr_big', turn: { id: 'turn_big' } } });
    process.stdout.write(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'thr_big', turnId: 'turn_big', delta: 'x'.repeat(2 * 1024 * 1024 + 1024) } }) + '\\n');
  }
});`,
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    signal: AbortSignal.timeout(8000),
  });
  t.after(() => runtime.close());
  let caught: (Error & { code?: string }) | undefined;
  try {
    await runtime.prompt({
      prompt: 'big frame',
      signal: AbortSignal.timeout(8000),
      emit: () => {},
    });
  } catch (error) {
    caught = error as Error & { code?: string };
  }
  assert.ok(caught instanceof Error);
  assert.equal(caught.code, 'NATIVE_PROTOCOL_INVALID');
  const failure = runtimeFailure(caught, {
    code: 'PERSISTENT_RUNTIME_FAILED',
    provider: 'codex',
    phase: 'waiting_model',
  });
  assert.equal(failure.underlying_code, 'NATIVE_PROTOCOL_INVALID');
  assert.equal(classifySessionInterruption({ error: failure }), 'unclassified');
});

test('Codex drains buffered turn/completed before close rejects the turn', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_drain' } } });
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn_drain' } } });
    send({ method: 'turn/started', params: { threadId: 'thr_drain', turn: { id: 'turn_drain' } } });
    // Emit completion right before exiting so stdout close races the async notification chain.
    send({ method: 'item/agentMessage/delta', params: { threadId: 'thr_drain', turnId: 'turn_drain', delta: 'done' } });
    send({ method: 'turn/completed', params: { threadId: 'thr_drain', turn: { id: 'turn_drain', status: 'completed', items: [] } } });
    process.stdout.write('', () => process.exit(0));
  }
});`,
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    signal: AbortSignal.timeout(8000),
  });
  t.after(() => runtime.close());
  const result = await runtime.prompt({
    prompt: 'drain me',
    signal: AbortSignal.timeout(8000),
    emit: () => {},
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.sessionId, 'thr_drain');
});

test('Codex startup config error still maps to CODEX_CONFIG_UNREADABLE', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `process.stderr.write('error loading configuration from config.toml\\n');
process.exit(1);`,
  );
  let caught: (Error & { code?: string }) | undefined;
  try {
    await createCodexRuntime({
      executable: process.execPath,
      executableArgs: [script],
      cwd: directory,
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    caught = error as Error & { code?: string };
  }
  assert.ok(caught instanceof Error);
  assert.equal(caught.code, 'CODEX_CONFIG_UNREADABLE');
});

test('Codex deliberate close does not tag NATIVE_RUNTIME_EXITED', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_close' } } });
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn_close' } } });
    send({ method: 'turn/started', params: { threadId: 'thr_close', turn: { id: 'turn_close' } } });
  }
});`,
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    signal: AbortSignal.timeout(8000),
  });
  t.after(() => runtime.close());
  let caught: (Error & { code?: string }) | undefined;
  const pending = runtime
    .prompt({
      prompt: 'close deliberately',
      signal: AbortSignal.timeout(8000),
      emit: (event) => {
        if (event.method === 'turn/started') void runtime.close();
      },
    })
    .catch((error) => {
      caught = error as Error & { code?: string };
    });
  await pending;
  assert.ok(caught instanceof Error);
  assert.equal(caught.code, undefined);
});

test('Codex stdin pipe error after turn ID fails with NATIVE_INPUT_IO_FAILED and does not double-settle', { timeout: 12000 }, async (t) => {
  const { directory, script } = await makeFakeCodex(
    t,
    `import fs from 'node:fs';
input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr_stdin' } } });
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn_stdin' } } });
    send({ method: 'turn/started', params: { threadId: 'thr_stdin', turn: { id: 'turn_stdin' } } });
    // Close stdin while keeping the process briefly alive so a subsequent write fails with EPIPE.
    try { fs.closeSync(0); } catch {}
    setTimeout(() => process.exit(1), 500);
  }
});`,
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: directory,
    signal: AbortSignal.timeout(8000),
  });
  t.after(() => runtime.close());
  let caught: (Error & { code?: string }) | undefined;
  const pending = runtime
    .prompt({
      prompt: 'stdin fail',
      signal: AbortSignal.timeout(8000),
      emit: (event) => {
        if (event.method === 'turn/started') {
          setTimeout(() => {
            void runtime.interject({ id: 'followup-1', text: 'x'.repeat(256 * 1024), signal: AbortSignal.timeout(2000) }).catch(() => {});
          }, 40);
        }
      },
    })
    .catch((error) => {
      caught = error as Error & { code?: string };
    });
  await pending;
  assert.ok(caught instanceof Error);
  // On Windows/POSIX, either EPIPE fires stdin error first (NATIVE_INPUT_IO_FAILED) or exit arrives first (NATIVE_RUNTIME_EXITED); both are recoverable.
  assert.ok(['NATIVE_INPUT_IO_FAILED', 'NATIVE_RUNTIME_EXITED'].includes(caught.code ?? ''), `unexpected code: ${caught.code}`);
  const failure = runtimeFailure(caught, {
    code: 'PERSISTENT_RUNTIME_FAILED',
    provider: 'codex',
    phase: 'waiting_model',
  });
  assert.equal(classifySessionInterruption({ error: failure }), 'runtime_exited');
});
