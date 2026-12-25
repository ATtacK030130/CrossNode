import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionLiveWork } from '../packages/coordinator/src/session-live-work.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';

const thinking = { phase: 'thinking', tool: null } as const, waiting = { phase: 'waiting_model', tool: null } as const;
function session() {
  const work = new SessionLiveWork();
  return {
    see: (native: unknown, kind = 'native.event') => work.observe('s', kind, { native }),
    phase: (activity: Parameters<SessionLiveWork['read']>[1] = waiting) => work.read('s', activity)?.phase,
    work,
  };
}

test('Claude: a call is work until its result, although the stream already waits', () => {
  const { see, phase, work } = session();
  const use = (id: string, name: string, parent?: string) =>
    see({ type: 'assistant', ...(parent ? { parent_tool_use_id: parent } : {}), message: { content: [{ type: 'tool_use', id, name, input: { command: 'PRIVATE' } }] } });
  const result = (id: string) => see({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
  assert.equal(phase(thinking), 'thinking');
  use('1', 'Bash');
  assert.equal(phase(), 'running_command');
  // Side by side: the one that started last, then the one still open.
  use('2', 'mcp__crossnode__files_read');
  assert.equal(phase(), 'reading');
  use('child', 'Write', '1');
  assert.equal(phase(), 'reading', 'a subagent has its own calls');
  result('2');
  assert.equal(phase(), 'running_command');
  result('1');
  assert.equal(phase(thinking), 'thinking');
  for (const [name, expected] of [['WebFetch', 'browsing'], ['mcp__crossnode__browser_eval', 'browsing'], ['mcp__crossnode__commands_status', 'running_command'],
    ['mcp__crossnode__changes_apply', 'editing'], ['mcp__crossnode__memory_upsert', 'running_command'], ['Grep', 'searching']] as const) {
    use(name, name);
    assert.equal(phase(), expected, name);
    result(name);
  }
  // The question card and the plan are not work.
  use('q', 'AskUserQuestion');
  use('t', 'TodoWrite');
  assert.equal(phase(), 'waiting_model');
  assert.doesNotMatch(JSON.stringify(work.read('s', waiting)), /PRIVATE/);
});

test('Waiting for the owner comes before the call that asked, and nothing outlives its turn', () => {
  const { see, phase, work } = session();
  see({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Bash' }] } });
  assert.equal(phase({ phase: 'waiting_approval', tool: null }), 'waiting_approval');
  assert.equal(phase({ phase: 'waiting_input', tool: null }), 'waiting_input');
  assert.equal(work.read('other', undefined), null);
  for (const kind of ['turn.finished', 'session.succeeded', 'session.failed', 'session.cancelled', 'session.cleaned_up']) {
    see({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Bash' }] } });
    work.observe('s', kind, {});
    assert.equal(phase(), 'waiting_model', kind);
  }
});

test('Codex: its own commands and edits, and Crossnode tools by either identity', () => {
  const { see, phase } = session();
  const item = (method: string, type: string, id = type) => see({ method, params: { item: { type, id } } });
  for (const [type, expected] of [['commandExecution', 'running_command'], ['fileChange', 'editing'], ['webSearch', 'searching'], ['imageView', 'reading'], ['mcpToolCall', 'running_command']] as const) {
    item('item/started', type);
    assert.equal(phase(), expected);
    item('item/completed', type);
    assert.equal(phase(), 'waiting_model');
  }
  item('item/started', 'reasoning');
  assert.equal(phase(thinking), 'thinking');
  see({ id: 7, method: 'item/tool/call', params: { callId: 'c', tool: 'crossnode_files_read' } });
  item('item/started', 'dynamicToolCall', 'c');
  assert.equal(phase(), 'reading');
  see({ method: 'crossnode/toolResult', params: { callId: 'c', request_id: 7 } });
  assert.equal(phase(), 'waiting_model');
  see({ id: 0, method: 'item/tool/call', params: { tool: 'crossnode_commands_exec' } });
  assert.equal(phase(), 'running_command');
  see({ method: 'crossnode/toolResult', params: { callId: null, request_id: 0 } });
  assert.equal(phase(), 'waiting_model');
});

test('ACP agents and DSH: partial updates keep the call, late ones do not reopen it', () => {
  const { see, phase } = session();
  const update = (value: Record<string, unknown>, extra = {}) => see({ method: 'session/update', params: { sessionId: 'n', update: value }, ...extra });
  update({ sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'read', title: 'Look at notes', status: 'pending' });
  assert.equal(phase(), 'reading');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'in_progress' });
  assert.equal(phase(), 'reading');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', title: 'Look at notes' });
  assert.equal(phase(), 'waiting_model');
  update({ sessionUpdate: 'tool_call', toolCallId: 'b', title: 'use_tool', rawInput: { variant: 'MCPTool', tool_name: 'crossnode__changes_apply' } });
  assert.equal(phase(), 'editing');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'failed' });
  update({ sessionUpdate: 'tool_call', toolCallId: 'c', name: 'mcp_crossnode_files_search' });
  assert.equal(phase(), 'searching');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' });
  update({ sessionUpdate: 'tool_call', toolCallId: 'old', kind: 'edit' }, { crossnode: { replay: true } });
  assert.equal(phase(), 'waiting_model');

  const event = (type: string, data: unknown) => see({ method: 'session.event', params: { event: { type, data } } });
  event('tool/call', { callId: 'd', name: 'crossnode_commands_exec' });
  assert.equal(phase(), 'running_command');
  event('tool/result', { message: { source: { callId: 'd' } } });
  assert.equal(phase(), 'waiting_model');
});

test('The Host answers for a real running turn and leaves out what does not run', { skip: process.platform !== 'win32', timeout: 25000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-live-work-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const step = (name: string) => path.join(directory, name);
  const executable = step('fake-claude.mjs');
  await fs.writeFile(executable, `import fs from 'node:fs';
import {createInterface} from 'node:readline';
const emit=v=>console.log(JSON.stringify(v));
const when=(file,run)=>{const timer=setInterval(()=>{if(!fs.existsSync(file))return;clearInterval(timer);run();},30);};
createInterface({input:process.stdin}).on('line',line=>{
 const input=JSON.parse(line);
 if(input.type==='control_request'){emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});return;}
 if(input.type!=='user')return;
 emit({...input,session_id:'synthetic'});
 emit({type:'system',subtype:'init',session_id:'synthetic'});
 emit({type:'stream_event',event:{type:'content_block_start',content_block:{type:'tool_use',name:'Bash'}}});
 emit({type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Bash',input:{command:'x'}}]}});
 emit({type:'stream_event',event:{type:'message_stop'}});
 when(${JSON.stringify(step('result'))},()=>{
  emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'ok'}]}});
  emit({type:'stream_event',event:{type:'content_block_start',content_block:{type:'thinking'}}});
 });
 when(${JSON.stringify(step('finish'))},()=>{
  emit({type:'result',subtype:'success',is_error:false,session_id:'synthetic',result:'done'});
  setTimeout(()=>process.exit(0),100);
 });
});`);
  const host = await Host.open(fixture.config);
  await host.listen();
  await fs.mkdir(path.join(fixture.state, 'capabilities'), { recursive: true });
  await fs.writeFile(path.join(fixture.state, 'capabilities/p0-developer.token'), fixture.token, { mode: 0o600 });
  const backend = new Backend(host, { connectionServiceDirectory: step('no-service') });
  backend.sessions.prepareNode = async () => backend.sessions.scheduler.sample('local', { received_at: new Date().toISOString(), available_bytes: 8 * 1024 ** 3, cpu_percent: 0 });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(directory, { recursive: true });
  });
  const id = fixture.config.grants[0].session_id;
  backend.sessions.create({ id, project_id: fixture.config.workspace.id, grant_id: 'p0-developer', node_id: 'local', provider: 'claude',
    local_executable: process.execPath, local_executable_args: [executable], prompt: 'Synthetic', idempotency_key: 'live-work' }, host);
  const ask = async (session_ids: string[]) =>
    (await backend.invoke({ api_version: '1', request_id: randomUUID(), method: 'conversations.activity', params: { session_ids } }) as { data: Array<{ session_id: string; phase: string }> }).data;
  const until = async (done: () => Promise<boolean>, message: string) => {
    for (let i = 0; i < 400; i++) { if (await done()) return; await delay(30); }
    assert.fail(message);
  };
  await until(async () => backend.sessions.get(id).runtime.activity.phase === 'waiting_model' && (await ask([id]))[0]?.phase === 'running_command',
    'the stream waits while the command runs');
  assert.deepEqual(await ask(['nobody', id]), [{ session_id: id, phase: 'running_command', tool: 'Bash' }]);
  await fs.writeFile(step('result'), '');
  await until(async () => (await ask([id]))[0]?.phase === 'thinking', 'the result ends the call');
  await fs.writeFile(step('finish'), '');
  await until(async () => !(await ask([id])).length, 'a settled turn is left out');
  await assert.rejects(ask([]), 'an empty question is refused');
});
