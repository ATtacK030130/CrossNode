import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCodexRuntime, normalizeCodexEvent} from '../packages/agent-host/src/codex.ts';
import {projectAssistantOutput, assistantOutputView, type AssistantOutputProjection} from '../packages/coordinator/src/assistant-output.ts';
import {AssistantOutputStore} from '../packages/coordinator/src/assistant-output-store.ts';
import {buildSteps, type StepEvent} from '../packages/workbench/src/lib-steps.ts';

const scope = {threadId: 'thread', turnId: 'turn'};
const event = (sequence: number, method: string, params: Record<string, unknown>, requestId?: number): StepEvent => ({
  sequence, kind: 'session.event', payload: {native: {method, params, ...(requestId === undefined ? {} : {id: requestId})}},
});
const item = (sequence: number, value: Record<string, unknown>, target = scope) => event(sequence, 'item/completed', {...target, item: value});

test('Codex native failure status remains authoritative when optional exit/error fields are absent', () => {
  const steps = buildSteps('codex', [
    item(1, {id: 'command', type: 'commandExecution', command: 'fixture', status: 'failed', exitCode: null, aggregatedOutput: 'Launch failed'}),
    item(2, {id: 'file', type: 'fileChange', status: 'failed', changes: [{path: 'a.ts', diff: '@@ -1 +1 @@\n-a\n+b\n'}]}),
    item(3, {id: 'mcp', type: 'mcpToolCall', status: 'failed', server: 'fixture', tool: 'run', error: null}),
    item(4, {id: 'command-zero', type: 'commandExecution', command: 'fixture', status: 'failed', exitCode: 0}),
    item(5, {id: 'mcp-error', type: 'mcpToolCall', status: 'failed', server: 'fixture', tool: 'run', error: {message: 'fixture unavailable'}}),
  ], true);
  assert.deepEqual(steps.map(step => step.status), ['failed', 'failed', 'failed', 'failed', 'failed']);
  assert.equal(steps[0].output, 'Launch failed');
  assert.equal(steps[1].stats, undefined, 'A failed patch cannot contribute successful file-change counts');
  assert.equal(steps[4].detail, 'fixture unavailable');
});

test('Codex approved requests remain pending until their native execution result and appear once', () => {
  const request = event(1, 'item/commandExecution/requestApproval', {...scope, itemId: 'cmd', command: 'fixture'}, 42);
  const decision = event(2, 'crossnode/nativeApprovalDecision', {...scope, itemId: 'cmd', request_id: 42,
    tool_name: 'item/commandExecution/requestApproval', decision: 'accept'});
  const completed = item(3, {id: 'cmd', type: 'commandExecution', command: 'fixture', status: 'completed', exitCode: 0});
  assert.equal(buildSteps('codex', [request], false)[0].status, 'waiting');
  assert.equal(buildSteps('codex', [request, decision], false)[0].status, 'waiting');
  const steps = buildSteps('codex', [request, decision, completed, {...request, sequence: 4}, {...completed, sequence: 5}], true);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].status, 'ok');
  assert.equal(steps[0].kind, 'command');
  assert.equal(steps[0].detail, 'Exit code 0');
});

test('Codex denial needs an actual decision and legacy requests do not invent rejection', () => {
  const request = event(1, 'item/fileChange/requestApproval', {...scope, itemId: 'edit', reason: 'Apply fixture edit'}, 7);
  const declined = event(2, 'crossnode/nativeApprovalDecision', {...scope, itemId: 'edit', request_id: 7,
    tool_name: 'item/fileChange/requestApproval', decision: 'decline'});
  const steps = buildSteps('codex', [request, declined, {...request, sequence: 3}], true);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].status, 'declined');
  assert.equal(buildSteps('codex', [request, {...request, sequence: 2}], true)[0].status, 'incomplete');
  const noItem = event(1, 'item/permissions/requestApproval', {...scope, reason: 'Fixture permissions'}, 9);
  const noItemDecision = event(2, 'crossnode/nativeApprovalDecision', {...scope, request_id: 9,
    tool_name: 'item/permissions/requestApproval', decision: 'decline'});
  assert.equal(buildSteps('codex', [noItem, noItemDecision], true).length, 1);
  const otherTurn = event(3, 'crossnode/nativeApprovalDecision', {...scope, turnId: 'other', itemId: 'edit', request_id: 7,
    tool_name: 'item/fileChange/requestApproval', decision: 'accept'});
  assert.deepEqual(buildSteps('codex', [request, declined, otherTurn], true).map(step => step.status), ['declined', 'incomplete']);
});

function project(frames: Record<string, any>[]) {
  let state: AssistantOutputProjection | undefined;
  for (const native of frames) state = projectAssistantOutput('codex', state, {...normalizeCodexEvent(native), native});
  return state!;
}
const started = {method: 'turn/started', params: {threadId: scope.threadId, turn: {id: scope.turnId}}};
const planStart = {method: 'item/started', params: {...scope, item: {type: 'plan', id: 'plan', text: ''}}};
const planDelta = (delta: string) => ({method: 'item/plan/delta', params: {...scope, itemId: 'plan', delta}});
const planDone = {method: 'item/completed', params: {...scope, item: {type: 'plan', id: 'plan', text: 'Authoritative plan'}}};
const turnDone = (status: string) => ({method: 'turn/completed', params: {threadId: scope.threadId, turn: {id: scope.turnId, status, items: []}}});

test('Codex plans stream by native item ID and the final item replaces, rather than appends to, the draft', () => {
  const draft = assistantOutputView(project([started, planStart, planDelta('Initial '), planDelta('draft')]));
  assert.equal(draft.messages[0].text, 'Initial draft');
  assert.equal(draft.status, 'streaming');
  assert.equal(draft.final_message_id, null);
  const output = assistantOutputView(project([started, planStart, planDelta('Draft'), planDone, planDelta('late'), planDone, turnDone('completed')]));
  assert.equal(output.messages.length, 1);
  assert.equal(output.messages[0].text, 'Authoritative plan');
  assert.equal(output.final_message_id, 'codex:plan');
  assert.equal(output.status, 'completed');
});

test('Codex plans retain partial text on cancellation and reject a different turn identity', () => {
  const foreign = {...planDone, params: {...planDone.params, turnId: 'other'}};
  const output = assistantOutputView(project([started, planStart, planDelta('Partial plan'), foreign, turnDone('interrupted')]));
  assert.equal(output.messages[0].text, 'Partial plan');
  assert.equal(output.messages[0].status, 'partial');
  assert.equal(output.final_message_id, null);
  assert.equal(output.status, 'interrupted');
});

test('Codex plan migration rebuilds the old advanced cache without changing source events or other providers', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);
    CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);`);
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('codex-session', 'codex');
  const store = new AssistantOutputStore(db);
  const insert = db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)');
  for (const native of [started, planDone, turnDone('completed')]) {
    const payload = {...normalizeCodexEvent(native), native};
    insert.run('codex-session', payload.kind, JSON.stringify(payload));
  }
  const stale = project([started, turnDone('completed')]);
  stale.event_seq = 3;
  db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run('codex-session', 'codex', 7, 3, JSON.stringify(stale), 0);
  const originalEvents = db.prepare('SELECT * FROM session_events ORDER BY seq').all();
  const output = store.read('codex-session', 'succeeded', '');
  assert.equal(output.messages[0].text, 'Authoritative plan');
  assert.equal(output.final_message_id, 'codex:plan');
  assert.equal(db.prepare('SELECT cache_version FROM assistant_output_views WHERE session_id=?').get('codex-session')?.cache_version, 13);
  assert.deepEqual(new AssistantOutputStore(db).read('codex-session', 'succeeded', ''), output);
  assert.deepEqual(db.prepare('SELECT * FROM session_events ORDER BY seq').all(), originalEvents);

  for (const provider of ['claude', 'dsh', 'antigravity'] as const) {
    const version = provider === 'dsh' ? 10 : 13;
    db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run(provider, provider);
    const cached = projectAssistantOutput(provider, undefined, {kind: 'message.delta', text: 'Retained cache', event_seq: 99});
    db.prepare('INSERT INTO assistant_output_views VALUES(?,?,?,?,?,?)').run(provider, provider, version, 99, JSON.stringify(cached), 0);
    assert.equal(store.read(provider, 'running', '').messages[0].text, 'Retained cache');
    const saved = db.prepare('SELECT cache_version,event_cursor FROM assistant_output_views WHERE session_id=?').get(provider);
    assert.equal(saved?.cache_version, version);
    assert.equal(saved?.event_cursor, 99);
  }
});

test('Codex actual adapter approval receipts reach the step projection without inventing cancelled or foreign decisions', {timeout: 8000}, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-output-'));
  const script = path.join(directory, 'server.mjs');
  await fs.writeFile(script, `import {createInterface} from 'node:readline';
const send=x=>console.log(JSON.stringify(x));let number=0,current;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'root'},sandbox:m.params.sandbox,approvalPolicy:m.params.approvalPolicy}});
 if(m.method==='turn/start'){
  current='t'+(++number);send({id:m.id,result:{turn:{id:current}}});
  send({method:'turn/started',params:{threadId:'root',turn:{id:current}}});
  send({id:'foreign-'+number,method:'item/commandExecution/requestApproval',params:{threadId:'foreign',turnId:current,itemId:'foreign',command:'foreign'}});
  send({id:'review-'+number,method:'item/commandExecution/requestApproval',params:{threadId:'root',turnId:current,itemId:'cmd-'+number,command:'fixture'}});
  if(number===3)setTimeout(()=>{
   send({method:'serverRequest/resolved',params:{threadId:'root',requestId:'review-3'}});
   send({method:'turn/completed',params:{threadId:'root',turn:{id:current,status:'completed'}}});
  },30);
 }
 if(m.id==='review-1'||m.id==='review-2'){
  send({method:'item/completed',params:{threadId:'root',turnId:current,item:{type:'commandExecution',id:'cmd-'+number,command:'fixture',status:m.result.decision==='accept'?'completed':'declined',exitCode:m.result.decision==='accept'?0:null}}});
  send({method:'turn/completed',params:{threadId:'root',turn:{id:current,status:'completed'}}});
 }
});`);
  const runtime = await createCodexRuntime({executable: process.execPath, executableArgs: [script], cwd: directory,
    nativeControls: {provider: 'codex', permission_mode: 'workspace-write', approval_policy: 'on-request'}, signal: AbortSignal.timeout(6000)});
  t.after(async () => {
    await runtime.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-codex-output-'));
    await fs.rm(directory, {recursive: true, force: true});
  });
  for (let index = 1; index <= 3; index++) {
    const events: Record<string, any>[] = [];
    await runtime.prompt({prompt: 'Fixture only', signal: AbortSignal.timeout(3000), emit: value => events.push(value),
      nativeApproval: async (_request, signal) => {
        if (index === 3) {
          assert.ok(signal);
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once: true}));
        }
        return index === 2 ? {behavior: 'deny', message: 'Fixture declined'} : {behavior: 'allow'};
      },
    });
    const decisions = events.filter(value => value.method === 'crossnode/nativeApprovalDecision');
    assert.equal(decisions.length, index === 3 ? 0 : 1);
    assert.ok(decisions.every(value => value.params.threadId === 'root'));
    const steps = buildSteps('codex', events.map((native, sequence) => ({sequence, kind: 'native.event', payload: {native}})), true);
    assert.equal(steps.length, 1);
    assert.equal(steps[0].status, index === 1 ? 'ok' : index === 2 ? 'declined' : 'incomplete');
  }
});
