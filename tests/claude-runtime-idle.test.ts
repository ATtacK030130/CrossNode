import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createClaudeRuntime, type ClaudeRuntimeTransport } from '../packages/agent-host/src/claude-runtime.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-idle-'));
  const mcp = path.join(directory, 'mcp.json'); await fs.writeFile(mcp, '{"mcpServers":{}}');
  const emitter = new EventEmitter(), stdout = new PassThrough(), stderr = new PassThrough();
  let exited = false, holdMcp = false;
  const requests: any[] = [], inputs: any[] = [];
  const frame = (value: unknown) => stdout.write(JSON.stringify(value) + '\n');
  const response = (request: any, value: unknown = {}) => frame({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: value } });
  const finish = () => { if (exited) return; exited = true; emitter.emit('close', 0, null); };
  const stdin = new Writable({ write(chunk, _encoding, callback) {
    for (const line of chunk.toString().trim().split('\n')) {
      const value = JSON.parse(line);
      if (value.type === 'control_request') {
        requests.push(value);
        if (!(holdMcp && value.request.subtype === 'mcp_status')) queueMicrotask(() => response(value,
          value.request.subtype === 'initialize' ? { commands: [], models: [] } : value.request.subtype === 'mcp_status' ? { mcpServers: [] } : {}));
      } else if (value.type === 'user') {
        inputs.push(value);
        queueMicrotask(() => frame({ ...value, session_id: 'native-context' }));
      }
    }
    callback();
  } });
  stdin.once('finish', finish);
  const transport = { stdin, stdout, stderr, get exitCode() { return exited ? 0 : null; }, signalCode: null,
    kill: () => { finish(); return true; }, once: emitter.once.bind(emitter) } as unknown as ClaudeRuntimeTransport;
  const runtime = await createClaudeRuntime({ executable: process.execPath, executableArgs: [], cwd: directory,
    mcpConfig: mcp, resume: 'native-context', nativeControls: { provider: 'claude', permission_mode: 'default' } }, async () => transport);
  t.after(async () => { await runtime.close(); assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir())); await fs.rm(directory, { recursive: true }); });
  return { runtime, requests, frame, response, setHoldMcp: () => { holdMcp = true; },
    async prompt() {
      const promise = runtime.prompt({ prompt: 'Synthetic task', signal: new AbortController().signal, emit: () => {} });
      for (let i = 0; i < 50 && !inputs.length; i++) await tick();
      assert.equal(inputs.length, 1); await tick(); return { promise, input: inputs[0] };
    },
    result(input: any) { frame({ type: 'result', subtype: 'success', is_error: false, session_id: 'native-context',
      uuid: 'result-' + input.uuid, user_message_uuid: input.uuid, queued_turn_count: 0, result: 'fixture' }); },
  };
}

test('real Claude adapter stays non-retirable until a live native subagent has its own terminal receipt', async t => {
  const f = await fixture(t); assert.equal(f.runtime.idleForRetirement, true);
  const run = await f.prompt();
  f.frame({ type: 'system', subtype: 'task_started', session_id: 'native-context', task_id: 'child', task_type: 'local_agent', run_id: '1' });
  await tick(); f.result(run.input); await tick();
  assert.equal(f.runtime.idleForRetirement, false);
  let finished = false; void run.promise.then(() => { finished = true; }); await tick(); assert.equal(finished, false);
  f.frame({ type: 'system', subtype: 'task_notification', session_id: 'native-context', task_id: 'child', run_id: '1', status: 'completed' });
  assert.equal((await run.promise).status, 'completed');
  assert.equal(f.runtime.idleForRetirement, true);
});

test('background shell work remains protected even when the parent reply has already completed', async t => {
  const f = await fixture(t), run = await f.prompt();
  f.frame({ type: 'system', subtype: 'task_started', session_id: 'native-context', task_id: 'shell', task_type: 'local_bash', run_id: '1' });
  await tick(); f.result(run.input); assert.equal((await run.promise).status, 'completed');
  assert.equal(f.runtime.idleForRetirement, false);
  f.frame({ type: 'system', subtype: 'task_notification', session_id: 'native-context', task_id: 'shell', run_id: '1', status: 'completed' });
  await tick(); assert.equal(f.runtime.idleForRetirement, true);
});

test('outstanding native MCP diagnostics block retirement until their real response arrives', async t => {
  const f = await fixture(t); f.setHoldMcp();
  const reading = f.runtime.readMcpStatus!(); await tick();
  assert.equal(f.runtime.idleForRetirement, false);
  const request = f.requests.find(request => request.request.subtype === 'mcp_status'); assert.ok(request);
  f.response(request, { mcpServers: [] }); await reading;
  assert.equal(f.runtime.idleForRetirement, true);
});
