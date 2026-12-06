// Actual App Server lifecycle against loopback Responses, isolated home, no account or external model.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type ServerResponse } from 'node:http';
import { agentEnvironment } from '../../packages/agent-host/src/runtime-settings.ts';

const executable = process.argv[2];
assert.ok(executable && path.isAbsolute(executable));
const root = path.resolve('.scratch/codex-native-goal-20261113');
await fs.mkdir(root, { recursive: true });
const directory = await fs.mkdtemp(path.join(root, 'fixture-'));
const home = path.join(directory, 'home');
await fs.mkdir(home);
await fs.writeFile(path.join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n');
const report: Record<string, any> = { directory, external_model_calls: 0, user_credentials_used: false };
const events: any[] = [];
const calls: Array<{ input: any; response: ServerResponse; complete(text?: string, tool?: { name: string; arguments: unknown }): void }> = [];
const wait = async (condition: () => boolean, timeout = 7000) => {
  const end = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() >= end) throw Error('Fixture condition timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || !request.url?.endsWith('/responses')) { response.writeHead(404); response.end(); return; }
  let bytes = ''; for await (const chunk of request) bytes += chunk;
  const input = JSON.parse(bytes);
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const index = calls.length;
  let sequence = 0;
  const send = (event: any) => response.write('data: ' + JSON.stringify({ ...event, sequence_number: sequence++ }) + '\n\n');
  const base = { id: 'resp_goal_' + index, object: 'response', created_at: 1, model: input.model, status: 'in_progress', output: [] };
  send({ type: 'response.created', response: base });
  calls.push({ input, response, complete(text = 'Fixture goal step completed.', tool) {
    const item = tool
      ? { id: 'fc_goal_' + index, type: 'function_call', call_id: 'call_goal_' + index, name: tool.name, arguments: JSON.stringify(tool.arguments), status: 'completed' }
      : { id: 'msg_goal_' + index, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    send({ type: 'response.output_item.added', output_index: 0, item });
    send({ type: 'response.output_item.done', output_index: 0, item });
    send({ type: 'response.completed', response: { ...base, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } });
    response.end();
  } });
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as { port: number }).port;
const args = ['-c', 'model_provider="fixture"', '-c', `model_providers.fixture={name="Local fixture",base_url="http://127.0.0.1:${port}/v1",wire_api="responses",requires_openai_auth=false}`, '-c', 'model_context_window=32768', '-c', 'model="fixture-model"', 'app-server', '--listen', 'stdio://'];
let processSequence = 0;
async function client() {
  const instance = ++processSequence;
  const child = spawn(executable, args, { cwd: directory, env: { ...agentEnvironment([]), CODEX_HOME: home }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise<void>(resolve => child.once('exit', () => resolve()));
  let sequence = 0, buffer = '';
  const pending = new Map<number, { yes(value: any): void; no(error: Error): void; timer: NodeJS.Timeout }>();
  child.stderr.on('data', bytes => { if (process.env.CROSSNODE_FIXTURE_STDERR) process.stderr.write(bytes); });
  child.stdout.on('data', bytes => {
    buffer += bytes;
    for (;;) {
      const end = buffer.indexOf('\n'); if (end < 0) break;
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      events.push({ instance, receivedAt: Date.now(), ...message });
      const entry = pending.get(message.id);
      if (entry) { pending.delete(message.id); clearTimeout(entry.timer); message.error ? entry.no(Error(JSON.stringify(message.error))) : entry.yes(message.result); }
      else if (message.id !== undefined && message.method) child.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Fixture does not implement this request' } }) + '\n');
    }
  });
  child.once('close', () => { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.no(Error('Fixture CLI closed')); } pending.clear(); });
  const request = (method: string, params: unknown) => new Promise<any>((yes, no) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); no(Error('Fixture RPC timeout: ' + method)); }, 10000);
    pending.set(id, { yes, no, timer });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
  await request('initialize', { clientInfo: { name: 'crossnode_goal_fixture', title: 'Crossnode goal fixture', version: '1' }, capabilities: { experimentalApi: true } });
  child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
  return { instance, request, close: async () => { child.stdin.end(); const timer = setTimeout(() => child.kill(), 500); try { await closed; } finally { clearTimeout(timer); child.stdout.destroy(); child.stderr.destroy(); child.stdin.destroy(); } } };
}
let current: Awaited<ReturnType<typeof client>> | undefined;
const lastTurn = (thread: string) => [...events].reverse().find(e => e.instance === current!.instance && e.method === 'turn/started' && e.params?.threadId === thread)?.params.turn.id;
const completed = (thread: string, turn: string) => events.find(e => e.instance === current!.instance && e.method === 'turn/completed' && e.params?.threadId === thread && e.params?.turn?.id === turn);
async function interrupt(thread: string) {
  const turn = lastTurn(thread); assert.ok(turn);
  const ack = await current!.request('turn/interrupt', { threadId: thread, turnId: turn });
  await wait(() => Boolean(completed(thread, turn)));
  return { ack, terminal: completed(thread, turn)?.params.turn.status, goal: (await current!.request('thread/goal/get', { threadId: thread })).goal };
}
try {
  report.version = (await promisify(execFile)(executable, ['--version'], { windowsHide: true })).stdout.trim();
  current = await client();
  const start = await current.request('thread/start', { model: 'fixture-model', cwd: directory, approvalPolicy: 'never', sandbox: 'read-only' });
  const thread = start.thread.id;
  report.thread = thread;
  report.modes = await current.request('collaborationMode/list', {});
  let before = calls.length;
  const plan = await current.request('turn/start', { threadId: thread, input: [{ type: 'text', text: 'Plan the isolated fixture task.', text_elements: [] }], collaborationMode: { mode: 'plan', settings: { model: 'fixture-model', reasoning_effort: 'medium', developer_instructions: null } } });
  await wait(() => calls.length > before);
  report.plan_request = { model: calls[before].input.model, reasoning: calls[before].input.reasoning, has_plan_instructions: /plan mode/i.test(JSON.stringify(calls[before].input)), tools: calls[before].input.tools.map((t: any) => t.name) };
  calls[before].complete('<proposed_plan>Fixture plan, no files changed.</proposed_plan>');
  await wait(() => Boolean(completed(thread, plan.turn.id)));
  report.plan_terminal = completed(thread, plan.turn.id)?.params.turn;
  before = calls.length;
  const seed = await current.request('turn/start', { threadId: thread, input: [{ type: 'text', text: 'Seed goal fixture context.', text_elements: [] }], collaborationMode: { mode: 'default', settings: { model: 'fixture-model', reasoning_effort: 'medium', developer_instructions: null } } });
  await wait(() => calls.length > before); calls[before].complete('Persistent goal fixture marker.');
  await wait(() => Boolean(completed(thread, seed.turn.id)));

  before = calls.length;
  report.set_active = await current.request('thread/goal/set', { threadId: thread, objective: 'Finish the isolated goal fixture.', status: 'active', origin: 'user', tokenBudget: 1000 });
  await wait(() => calls.length > before);
  report.set_starts_without_turn_start = true;
  report.goal_tools = calls[before].input.tools.filter((t: any) => /goal/.test(t.name ?? ''));
  const automaticTurns = [lastTurn(thread)];
  calls[before].complete();
  await wait(() => calls.length > before + 1);
  automaticTurns.push(lastTurn(thread)); calls[before + 1].complete();
  await wait(() => calls.length > before + 2); automaticTurns.push(lastTurn(thread));
  report.automatic_turns = automaticTurns;
  report.interrupt_active_goal = await interrupt(thread);
  before = calls.length;
  await new Promise(resolve => setTimeout(resolve, 400));
  report.requests_after_interrupt = calls.length - before;

  before = calls.length;
  await current.request('thread/goal/set', { threadId: thread, status: 'active', origin: 'user' });
  await wait(() => calls.length > before);
  const pauseTurn = lastTurn(thread);
  report.pause_ack = await current.request('thread/goal/set', { threadId: thread, status: 'paused', origin: 'user' });
  await new Promise(resolve => setTimeout(resolve, 300));
  report.pause_interrupts_running_turn = Boolean(completed(thread, pauseTurn));
  if (!report.pause_interrupts_running_turn) report.pause_then_interrupt = await interrupt(thread);
  report.paused_goal = (await current.request('thread/goal/get', { threadId: thread })).goal;

  // Leave an active goal at an abrupt observer/process boundary; resume must be observed before any input.
  before = calls.length;
  await current.request('thread/goal/set', { threadId: thread, status: 'active', origin: 'user' });
  await wait(() => calls.length > before);
  await current.close(); current = undefined;
  before = calls.length; current = await client();
  const resume = await current.request('thread/resume', { threadId: thread, excludeTurns: true, cwd: directory, model: 'fixture-model', approvalPolicy: 'never', sandbox: 'read-only' });
  await wait(() => calls.length > before);
  report.resume = { same_thread: resume.thread.id === thread, auto_request_without_turn_start: true, retained_context: JSON.stringify(calls[before].input.input).includes('Persistent goal fixture marker.'), goal: (await current.request('thread/goal/get', { threadId: thread })).goal };
  // Fork while source is held: default copies active state and starts; defer copies but waits.
  before = calls.length;
  const deferred = await current.request('thread/fork', { threadId: thread, excludeTurns: true, deferGoalContinuation: true });
  await new Promise(resolve => setTimeout(resolve, 400));
  report.fork_deferred = { thread: deferred.thread.id, requests: calls.length - before, goal: (await current.request('thread/goal/get', { threadId: deferred.thread.id })).goal };
  const ordinary = await current.request('thread/fork', { threadId: thread, excludeTurns: true, deferGoalContinuation: false });
  await new Promise(resolve => setTimeout(resolve, 800));
  report.fork_default = { thread: ordinary.thread.id, automatic_request: calls.length > before, goal: (await current.request('thread/goal/get', { threadId: ordinary.thread.id })).goal };
  if (lastTurn(ordinary.thread.id)) await interrupt(ordinary.thread.id);
  await interrupt(thread);
  before = calls.length;
  const deferredTurn = await current.request('turn/start', { threadId: deferred.thread.id, input: [{ type: 'text', text: 'Explicit deferred continuation.', text_elements: [] }] });
  await wait(() => calls.length > before); calls[before].complete();
  await wait(() => calls.length > before + 1);
  report.fork_deferred_explicit = { first_turn: deferredTurn.turn.id, automatic_followup: true };
  await interrupt(deferred.thread.id);
  report.clear = await current.request('thread/goal/clear', { threadId: thread, origin: 'user' });
  report.after_clear = await current.request('thread/goal/get', { threadId: thread });
  assert.equal(report.after_clear.goal, null);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  await current?.close(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  report.loopback_requests = calls.length;
  await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(directory, 'events.json'), JSON.stringify(events, null, 2));
  await fs.writeFile(path.join(directory, 'requests.json'), JSON.stringify(calls.map(c => c.input), null, 2));
  console.log(JSON.stringify(report));
}
