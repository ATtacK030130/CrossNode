import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexRuntime, type CodexRuntime } from '../packages/agent-host/src/codex.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

// Protocol fixture only: never launches Codex, reads an account, or invokes a model.
const source = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const log = value => appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(value)+'\n');
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
if(process.argv.includes('generate-json-schema')) {
  log({type:'schema'});
  const directory = process.argv[process.argv.indexOf('--out')+1];
  mkdirSync(path.join(directory,'v2'),{recursive:true});
  const write = (name,value) => writeFileSync(path.join(directory,name),JSON.stringify(value));
  const supported=process.env.FIXTURE_MODE!=='unsupported';
  write('ClientRequest.json',supported?['thread/compact/start','collaborationMode/list','thread/goal/set','thread/goal/get','thread/goal/clear']:[]);
  write('v2/TurnStartParams.json',{properties:supported?{collaborationMode:{}}:{},definitions:{ModeKind:{enum:['plan','default']},Settings:{properties:{developer_instructions:{}}}}});
  write('v2/ThreadCompactStartParams.json',{properties:{threadId:{}}});
  write('v2/ThreadGoalSetParams.json',{properties:{origin:{},status:{}}});
  process.exit(0);
}
log({type:'boot'});
let count=0;
const compactItem={type:'contextCompaction',id:'compact-item'};
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m);
  if(m.method==='initialize')send({id:m.id,result:{}});
  if(m.method==='config/read')send({id:m.id,result:{config:{mcp_servers:{external:{}},plugins:{external:{}}}}});
  if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'native-controls'},model:'fixture-model',reasoningEffort:'high'}});
  if(m.method==='collaborationMode/list')send({id:m.id,result:{data:process.env.FIXTURE_MODE==='no-plan'?[]:[{mode:'default',name:'Default',model:'wrong-default'},{mode:'plan',name:'Plan',model:'wrong-plan'}]}});
  if(m.method==='turn/interrupt')send({id:m.id,result:{}});
  if(m.method==='turn/start'){
    const id='prompt-'+(++count);
    send({id:m.id,result:{turn:{id}}});
    send({method:'turn/started',params:{threadId:'native-controls',turn:{id}}});
    send({method:'turn/completed',params:{threadId:'native-controls',turn:{id,status:'completed'}}});
    if(process.env.FIXTURE_MODE==='unsolicited')setTimeout(()=>{
      send({method:'turn/started',params:{threadId:'native-controls',turn:{id:'unowned-goal'}}});
      send({id:910,method:'item/tool/call',params:{threadId:'native-controls',turnId:'unowned-goal',tool:'crossnode_workspace_info',arguments:{}}});
    },30);
  }
  if(m.method==='thread/compact/start'){
    send({id:m.id,result:{}});
    if(process.env.FIXTURE_MODE==='hang')return;
    const id='compact-'+(++count);
    if(process.env.FIXTURE_MODE!=='no-start')send({method:'turn/started',params:{threadId:'native-controls',turn:{id}}});
    send({id:911,method:'item/tool/call',params:{threadId:'native-controls',turnId:id,tool:'crossnode_workspace_info',arguments:{}}});
    send({method:'turn/completed',params:{threadId:'other-thread',turn:{id,status:'completed',items:[compactItem]}}});
    setTimeout(()=>{
      if(process.env.FIXTURE_MODE!=='missing-item')send({method:'item/completed',params:{threadId:'native-controls',turnId:id,item:compactItem}});
      send({method:'turn/completed',params:{threadId:'native-controls',turn:{id,status:process.env.FIXTURE_MODE==='failed'?'failed':'completed'}}});
    },120);
  }
});
`;

async function fixture(t: TestContext, mode = '') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-control-test-'));
  const executable = path.join(directory, 'fake.mjs');
  const logFile = path.join(directory, 'calls.jsonl');
  await fs.writeFile(executable, source);
  const owned: CodexRuntime[] = [];
  t.after(async () => {
    for (const runtime of owned) await runtime.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-control-test-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    own(runtime: CodexRuntime) { owned.push(runtime); return runtime; },
    base: { executable: process.execPath, executableArgs: [executable], cwd: directory,
      env: { ...process.env, FIXTURE_LOG: logFile, FIXTURE_MODE: mode }, stderr: () => {} },
    log: async (): Promise<any[]> => (await fs.readFile(logFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
  };
}

test('Codex controls probe is lazy, cached, and never enables the native goal loop', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const runtime = f.own(await createCodexRuntime(f.base));
  await runtime.prompt({ prompt: 'synthetic', signal: AbortSignal.timeout(3000), emit: () => {} });
  assert.equal((await f.log()).some(row => row.type === 'schema'), false);
  assert.deepEqual(await runtime.capabilities(), {
    compact: true, plan: true, native_goal_metadata: true, native_goal_autocontinue: false,
  });
  await runtime.capabilities();
  const log = await f.log();
  assert.equal(log.filter(row => row.type === 'schema').length, 1);
  assert.equal(log.some(row => row.method?.startsWith('thread/goal/')), false);
});

test('Codex plan is a native mode, preserves tool policy and selected model, and resets on normal turns', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const runtime = f.own(await createCodexRuntime({ ...f.base, reasoningEffort: 'xhigh' }));
  await runtime.prompt({ prompt: 'plan only', mode: 'plan', signal: AbortSignal.timeout(5000), emit: () => {} });
  await runtime.prompt({ prompt: 'implement', signal: AbortSignal.timeout(3000), emit: () => {} });
  const log = await f.log();
  const start = log.find(row => row.method === 'thread/start');
  assert.equal(start.params.sandbox, 'read-only');
  assert.equal(start.params.config['mcp_servers.external.enabled'], false);
  assert.equal(start.params.config['plugins.external.enabled'], false);
  const turns = log.filter(row => row.method === 'turn/start');
  assert.equal(turns[0].params.collaborationMode.mode, 'plan');
  assert.equal(turns[0].params.collaborationMode.settings.model, 'fixture-model');
  assert.equal(turns[0].params.collaborationMode.settings.reasoning_effort, 'xhigh');
  const instructions = turns[0].params.collaborationMode.settings.developer_instructions;
  assert.ok(instructions.startsWith(start.params.developerInstructions));
  assert.match(instructions, /Do not edit files, run commands/);
  assert.equal(turns[1].params.collaborationMode.mode, 'default');
  assert.equal(turns[1].params.collaborationMode.settings.developer_instructions, start.params.developerInstructions);
});

test('Codex compact waits for actual completion, isolates tools and can reuse its runtime', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  let bridgeCalls = 0;
  const runtime = f.own(await createCodexRuntime({ ...f.base, bridge: {
    call: async () => { bridgeCalls++; return {}; },
  } as unknown as BridgeClient }));
  const events: any[] = [];
  let finished = false;
  const pending = runtime.control({ action: 'compact', signal: AbortSignal.timeout(5000), emit: event => events.push(event) })
    .then(value => { finished = true; return value; });
  while (!(await f.log()).some(row => row.method === 'thread/compact/start')) await delay(5);
  await delay(30);
  assert.equal(finished, false, 'RPC acknowledgment must not be presented as completed compaction');
  await assert.rejects(runtime.prompt({ prompt: 'overlap', signal: AbortSignal.timeout(3000), emit: () => {} }), /active turn/);
  assert.deepEqual(await pending, { status: 'completed', sessionId: 'native-controls' });
  assert.equal(bridgeCalls, 0);
  assert.equal((await f.log()).find(row => row.id === 911)?.result?.success, false);
  assert.equal(events.filter(row => row.method === 'turn/completed').length, 1);
  assert.equal((await f.log()).some(row => row.method === 'turn/start'), false);
  assert.equal(runtime.alive, true);
  await runtime.prompt({ prompt: 'next', signal: AbortSignal.timeout(3000), emit: () => {} });
});

test('Codex compact can bind its identity from the compaction item when turn/started is absent', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'no-start');
  const runtime = f.own(await createCodexRuntime(f.base));
  assert.equal((await runtime.control({ action: 'compact', signal: AbortSignal.timeout(5000), emit: () => {} })).status, 'completed');
});

test('Codex compact cannot report success without an actual compaction item', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'missing-item');
  const runtime = f.own(await createCodexRuntime(f.base));
  await assert.rejects(runtime.control({ action: 'compact', signal: AbortSignal.timeout(5000), emit: () => {} }), /without confirming context compaction/);
  assert.equal(runtime.alive, false);
});

test('Codex compact cancellation closes the in-flight native operation', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'hang');
  const runtime = f.own(await createCodexRuntime(f.base));
  const controller = new AbortController();
  const pending = runtime.control({ action: 'compact', signal: controller.signal, emit: () => {} });
  while (!(await f.log()).some(row => row.method === 'thread/compact/start')) await delay(5);
  controller.abort();
  await assert.rejects(pending, /cancelled|closed/);
  assert.equal(runtime.alive, false);
});

test('Unsupported Codex controls do not silently turn into ordinary user prompts', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'unsupported');
  const runtime = f.own(await createCodexRuntime(f.base));
  await assert.rejects(runtime.control({ action: 'compact', signal: AbortSignal.timeout(5000), emit: () => {} }), { code: 'SESSION_CONTROL_UNSUPPORTED' });
  await assert.rejects(runtime.prompt({ prompt: 'plan', mode: 'plan', signal: AbortSignal.timeout(5000), emit: () => {} }), { code: 'SESSION_CONTROL_UNSUPPORTED' });
  assert.equal(runtime.alive, true);
  assert.equal((await f.log()).some(row => ['turn/start', 'thread/compact/start'].includes(row.method)), false);
});

test('Codex mode schema alone does not claim a planning preset enabled for this app server', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'no-plan');
  const runtime = f.own(await createCodexRuntime(f.base));
  await assert.rejects(runtime.prompt({ prompt: 'plan', mode: 'plan', signal: AbortSignal.timeout(5000), emit: () => {} }), { code: 'SESSION_CONTROL_UNSUPPORTED' });
  assert.equal((await f.log()).some(row => row.method === 'turn/start'), false);
});

test('Codex unexpected autonomous turns are interrupted and cannot reuse the preceding grant', { timeout: 10000 }, async t => {
  const f = await fixture(t, 'unsolicited');
  let bridgeCalls = 0;
  const runtime = f.own(await createCodexRuntime(f.base));
  await runtime.prompt({ prompt: 'normal', signal: AbortSignal.timeout(3000), emit: () => {}, bridge: {
    call: async () => { bridgeCalls++; return {}; },
  } as unknown as BridgeClient });
  await delay(100);
  const log = await f.log();
  assert.deepEqual(log.find(row => row.method === 'turn/interrupt')?.params, { threadId: 'native-controls', turnId: 'unowned-goal' });
  assert.equal(log.find(row => row.id === 910)?.result?.success, false);
  assert.equal(bridgeCalls, 0);
});
