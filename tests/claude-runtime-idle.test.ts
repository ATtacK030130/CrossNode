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
          value.request.subtype === 'initialize' ? { commands: [], models: [], capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] } : value.request.subtype === 'mcp_status' ? { mcpServers: [] } : {}));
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
  return { runtime, requests, inputs, frame, response, setHoldMcp: () => { holdMcp = true; },
    async prompt() {
      const index = inputs.length, events: any[] = [];
      const promise = runtime.prompt({ prompt: 'Synthetic task', signal: AbortSignal.timeout(5000), emit: e => events.push(e) });
      for (let i = 0; i < 50 && inputs.length === index; i++) await tick();
      assert.equal(inputs.length, index + 1); await tick(); return { promise, input: inputs[index], events };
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

async function backgroundTurn(t: TestContext) {
  const f = await fixture(t), run = await f.prompt();
  const send = (frame: object) => f.frame({ session_id: 'native-context', ...frame });
  const system = (subtype: string, fields: object = {}) => send({ type: 'system', subtype, ...fields });
  const init = () => system('init');
  const state = (state: string) => system('session_state_changed', { state });
  const start = (task_id: string, run_id = task_id) => system('task_started', { task_id, run_id, task_type: 'local_agent', is_backgrounded: true });
  const done = (task_id: string, status = 'completed', run_id = task_id) => system('task_notification', { task_id, run_id, status });
  const origin = (runId: string) => ({ kind: 'task-notification', runId });
  const inline = (id: string) => send({ type: 'user', parent_tool_use_id: null, origin: origin(id), isReplay: true });
  const result = (uuid: string, id?: string, text = uuid) => send({ type: 'result', subtype: 'success', uuid,
    ...(id === undefined ? { user_message_uuids: [run.input.uuid] } : { origin: id ? origin(id) : { kind: 'task-notification' } }), queued_turn_count: 0,
    result: text, num_turns: text ? 1 : 0, duration_api_ms: text ? 10 : 0 });
  const results = () => run.events.filter(e => e.type === 'result').map(e => [e.uuid, e.result]);
  const check = async (expected: string) => {
    assert.equal((await run.promise).status, 'completed');
    assert.deepEqual(results(), [[expected, expected]]);
    const next = await f.prompt(); f.result(next.input);
    assert.equal((await next.promise).status, 'completed');
    assert.deepEqual(next.events.filter(e => e.type === 'result').map(e => e.result), ['fixture']);
  };
  system('init', { user_message_uuids: [run.input.uuid] });
  const requesting = () => system('status', { status: 'requesting', user_message_uuids: [run.input.uuid] });
  return { start, done, state, init, inline, result, results, check, system, requesting };
}

for (const merged of [true, false]) test(`two Claude wakeups retain the last answer without idle (merged=${merged})`, async t => {
  const f = await backgroundTurn(t);
  f.start('a'); f.start('b'); f.done('a'); f.done('b'); f.result('launch');
  f.init(); f.system('status', { status: 'requesting' });
  f.result('first', 'a', merged ? '' : 'partial');
  await tick(); assert.deepEqual(f.results(), []);
  f.init(); f.result('summary', 'b'); await f.check('summary');
});

test('Claude inline replay consumes multiple reports without a new query or requesting status', async t => {
  const f = await backgroundTurn(t);
  f.start('a'); f.start('b'); f.done('b', 'failed'); f.done('a');
  f.inline('a'); f.inline('b'); f.result('combined'); await f.check('combined');
});

for (const order of ['idle-first', 'result-first']) test(`Claude retains an inline result without replay or requesting: ${order}`, async t => {
  const f = await backgroundTurn(t);
  f.state('running'); f.start('a'); f.done('a');
  if (order === 'idle-first') f.state('idle');
  f.result('inline');
  if (order === 'result-first') { await tick(); assert.deepEqual(f.results(), []); f.state('idle'); }
  await f.check('inline');
});

test('Claude interleaved wakeups ignore stale and duplicate receipts, including a resumed agent', async t => {
  const f = await backgroundTurn(t);
  f.start('a', 'r1'); f.start('b'); f.result('launch'); f.done('a', 'completed', 'r1');
  f.init(); f.start('a', 'r2'); f.done('b', 'stopped'); f.done('a', 'completed', 'r2');
  f.done('a', 'completed', 'r2'); f.result('partial', 'r1');
  f.inline('r1'); f.result('old', 'r1'); await tick(); assert.deepEqual(f.results(), []);
  f.init(); f.result('final', 'r2'); await f.check('final');
});

test('an inline receipt plus requesting does not consume a different pending run', async t => {
  const f = await backgroundTurn(t);
  f.start('a'); f.start('b'); f.done('a'); f.done('b');
  f.inline('a'); f.requesting(); f.result('partial');
  await tick(); assert.deepEqual(f.results(), []);
  f.init(); f.result('summary', 'b'); await f.check('summary');
});

test('an identified Claude delivery does not take an earlier unidentified slot', async t => {
  const f = await backgroundTurn(t);
  f.system('task_started', { task_id: 'old', task_type: 'local_agent', is_backgrounded: true });
  f.start('b'); f.result('launch');
  f.system('task_notification', { task_id: 'old', status: 'completed' }); f.done('b');
  f.init(); f.result('partial', 'b'); f.inline('b'); f.result('duplicate', 'b');
  await tick(); assert.deepEqual(f.results(), []);
  f.init(); f.system('status', { status: 'requesting' }); f.result('summary', '');
  await f.check('summary');
});

test('an interjection after the first result still waits for both the input and Claude report', async t => {
  const f = await fixture(t), run = await f.prompt();
  const send = (message: object) => f.frame({ session_id: 'native-context', ...message });
  send({ type: 'system', subtype: 'task_started', task_id: 'a', task_type: 'local_agent', is_backgrounded: true, run_id: 'r' });
  f.result(run.input);
  const note = await f.runtime.interject({ id: 'note', text: 'Include results', signal: AbortSignal.timeout(2000) });
  assert.equal(note.status, 'accepted');
  send({ type: 'system', subtype: 'task_notification', task_id: 'a', run_id: 'r', status: 'completed' });
  send({ type: 'result', subtype: 'success', uuid: 'report', origin: { kind: 'task-notification', runId: 'r' }, queued_turn_count: 1 });
  await tick(); assert.equal(run.events.some(e => e.type === 'result'), false);
  f.result(f.inputs[1]);
  assert.equal((await run.promise).status, 'completed');
  assert.deepEqual(run.events.filter(e => e.type === 'result').map(e => e.uuid), ['result-' + f.inputs[1].uuid]);
});

test('Claude keeps a substantive result when an empty notification receipt is last', async t => {
  const f = await backgroundTurn(t);
  f.state('running'); f.start('a'); f.start('b'); f.result('launch'); f.done('a'); f.done('b');
  f.init(); f.result('summary', 'a'); f.init(); f.result('empty', 'b', ''); f.state('idle');
  await f.check('summary');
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
