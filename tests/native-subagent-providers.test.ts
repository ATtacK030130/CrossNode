import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ProviderSubagents } from '../packages/agent-host/src/provider-subagents.ts';
import { StartupTiming } from '../packages/agent-host/src/startup-timing.ts';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { RuntimeControlInbox, controlFilename } from '../packages/agent-host/src/runtime-control.ts';

const nativeCodex = {provider:'codex' as const,permission_mode:'workspace-write',approval_policy:'on-request'};
const nativeClaude = {provider:'claude' as const,permission_mode:'default'};
async function fixture(t: TestContext, source: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-subagent-'));
  const script = path.join(directory, 'cli.mjs');
  const runtimes: Array<{close(): Promise<void>}> = [];
  await fs.writeFile(script, source);
  t.after(async () => {
    for (const runtime of runtimes) await runtime.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-subagent-'));
    await fs.rm(directory, {recursive:true, force:true});
  });
  return {directory, script, own<T extends {close(): Promise<void>}>(runtime:T) { runtimes.push(runtime); return runtime; }};
}

test('Codex child ancestry is explicit; deltas are detail events not repeated full snapshots', () => {
  const events:any[]=[];
  const tracker=new ProviderSubagents('codex',()=> 'root', event=>events.push(event));
  assert.equal(tracker.codex({method:'thread/started',params:{thread:{id:'foreign',parentThreadId:'other'}}}),false);
  tracker.codex({method:'thread/started',params:{thread:{id:'child',parentThreadId:'root',name:'Audit'}}});
  tracker.codex({method:'turn/started',params:{threadId:'child',turn:{id:'ct'}}});
  for(let i=0;i<10;i++)tracker.codex({method:'item/agentMessage/delta',params:{threadId:'child',turnId:'ct',itemId:'cm',delta:'a'}});
  assert.equal(events.filter(e=>e.method==='crossnode/subagent').length,2);
  tracker.codex({method:'item/completed',params:{threadId:'child',turnId:'ct',item:{type:'agentMessage',id:'cm',text:'final'}}});
  assert.equal(tracker.get('child')?.output,'final');
  assert.equal(tracker.matchesTurn('child','foreign'),false);
  assert.equal(tracker.matchesTurn('child','ct'),true);
  tracker.codex({method:'thread/started',params:{thread:{id:'grandchild',source:{subAgent:{thread_spawn:{parent_thread_id:'child'}}}}}});
  assert.equal(tracker.get('grandchild')?.parent_native_id,'child');
});

test('Claude aliases task and tool-use ids, excludes shell tasks, and preserves native waiting status', () => {
  const events:any[]=[];
  const tracker=new ProviderSubagents('claude',()=> 'root',event=>events.push(event));
  tracker.claude({type:'assistant',message:{content:[{type:'tool_use',id:'tool-child',name:'Agent',input:{description:'Review',prompt:'Inspect code'}}]}});
  tracker.claude({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'agent-child',task_type:'local_agent',description:'Review'}]});
  tracker.claude({type:'system',subtype:'task_started',task_id:'agent-child',tool_use_id:'tool-child',task_type:'local_agent',run_id:'002',description:'Review',is_backgrounded:true});
  tracker.claude({type:'system',subtype:'task_started',task_id:'shell',task_type:'local_bash',description:'npm test'});
  assert.equal(tracker.children.size,1);
  assert.equal(tracker.source('agent-child')?.native_id,'tool-child');
  const finishApproval=tracker.wait('agent-child','approval'),finishQuestion=tracker.wait('tool-child','input');
  finishApproval(); assert.equal(tracker.get('agent-child')?.status,'waiting_input');
  tracker.claude({type:'system',subtype:'task_notification',task_id:'agent-child',run_id:'001',status:'completed',summary:'old'});
  assert.equal(tracker.get('agent-child')?.status,'waiting_input');
  tracker.claude({type:'system',subtype:'task_notification',task_id:'agent-child',run_id:'002',status:'completed',summary:'done'});
  finishQuestion(); assert.equal(tracker.get('agent-child')?.status,'completed');
  assert.equal(tracker.get('agent-child')?.output,'done');
  assert.equal(tracker.running,false);
});

test('Claude background levels cannot complete a task before its result edge', () => {
  const tracker=new ProviderSubagents('claude',()=> 'root',()=>{});
  tracker.claude({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'task-child',task_type:'local_agent',run_id:'001'}]});
  assert.equal(tracker.running,true,'A level signal holds the grant even before task_started arrives');
  tracker.claude({type:'system',subtype:'task_started',task_id:'task-child',task_type:'local_agent',run_id:'001',description:'Review',is_backgrounded:true});
  tracker.claude({type:'system',subtype:'background_tasks_changed',tasks:[]});
  assert.equal(tracker.get('task-child')?.status,'running');
  assert.equal(tracker.running,true,'Disappearance must not preempt the later terminal edge');
  tracker.claude({type:'system',subtype:'task_notification',task_id:'task-child',run_id:'001',status:'completed',summary:'Actual child result'});
  assert.equal(tracker.running,false);
  assert.equal(tracker.get('task-child')?.output,'Actual child result');
  tracker.claude({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'task-child',task_type:'local_agent',run_id:'002'}]});
  assert.equal(tracker.running,true,'A new native run holds the grant before its started edge arrives');
  tracker.claude({type:'system',subtype:'task_started',task_id:'task-child',task_type:'local_agent',run_id:'002',description:'Second review'});
  tracker.claude({type:'system',subtype:'task_notification',task_id:'task-child',run_id:'002',status:'completed',summary:'Second result'});
  tracker.claude({type:'system',subtype:'task_started',task_id:'task-child',task_type:'local_agent',run_id:'001',description:'Late first run'});
  assert.equal(tracker.get('task-child')?.status,'completed');
  assert.equal(tracker.get('task-child')?.output,'Second result');
  tracker.claude({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'ambient',task_type:'local_agent',ambient:true}]});
  assert.equal(tracker.running,false);
  tracker.claude({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'missing-edge',task_type:'local_agent'}]});
  assert.equal(tracker.running,true);
  tracker.end('unknown');
  assert.equal(tracker.running,false,'Authoritative idle/process shutdown can settle missing edges');
});

const codexSource=String.raw`
import {createInterface} from 'node:readline';
const send=x=>console.log(JSON.stringify(x));
let requestCount=0;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'root'},sandbox:m.params.sandbox,approvalPolicy:m.params.approvalPolicy}});
 if(m.method==='turn/start'){
  send({id:m.id,result:{turn:{id:'rt'}}});
  send({method:'turn/started',params:{threadId:'root',turn:{id:'rt'}}});
  send({method:'thread/started',params:{thread:{id:'child',parentThreadId:'root',name:'Code review',model:'native-model'}}});
  send({method:'turn/started',params:{threadId:'child',turn:{id:'ct'}}});
  send({id:90,method:'item/commandExecution/requestApproval',params:{threadId:'other',turnId:'ct',command:'foreign'}});
  send({id:91,method:'item/commandExecution/requestApproval',params:{threadId:'child',turnId:'ct',command:'approved'}});
  send({id:92,method:'item/tool/requestUserInput',params:{threadId:'child',turnId:'ct',questions:[{id:'q',question:'Continue?',options:[{label:'Yes'}]}]}});
  send({id:93,method:'item/tool/call',params:{threadId:'child',turnId:'ct',tool:'crossnode_workspace_info',arguments:{},callId:'tool'}});
  send({method:'turn/completed',params:{threadId:'root',turn:{id:'rt',status:'completed'}}});
 }
 if(!m.method&&[91,92,93].includes(m.id)){
  if(++requestCount===3)send({method:'item/completed',params:{threadId:'child',turnId:'ct',item:{id:'out',type:'agentMessage',text:'Child result'}}});
 }
 if(m.method==='turn/interrupt'){
  if(m.params.threadId!=='child'||m.params.turnId!=='ct')throw Error('wrong stop target');
  send({id:m.id,result:{}});
  send({method:'turn/completed',params:{threadId:'child',turn:{id:'ct',status:'interrupted'}}});
 }
});
`;

test('Codex child tools, approvals and questions retain root grant; root waits; stop targets child only', {timeout:12000}, async t => {
  const f=await fixture(t,codexSource),events:any[]=[],approvals:any[]=[],questions:any[]=[],tools:any[]=[];
  const runtime=f.own(await createCodexRuntime({executable:process.execPath,executableArgs:[f.script],cwd:f.directory,nativeControls:nativeCodex}));
  let resultSeen=false;
  const done=runtime.prompt({prompt:'synthetic',signal:AbortSignal.timeout(8000),emit:e=>events.push(e),
    nativeApproval:async r=>{approvals.push(r);return {behavior:'allow'};},
    nativeUserInput:async r=>{questions.push(r);return [{id:'q',selected:['Yes']}];},
    bridge:{call:async(name:string,_args:unknown,options:any)=>{tools.push(name);assert.equal(options.source.native_id,'child');return {data:{root:'fixture'}};}} as any,
  }).then(value=>{resultSeen=true;return value;});
  while(!events.some(e=>e.method==='crossnode/subagent'&&e.params.output==='Child result')) await new Promise(r=>setTimeout(r,10));
  assert.equal(resultSeen,false);
  assert.equal(approvals.length,1);assert.equal(approvals[0].source.native_id,'child');
  assert.equal(questions[0].source.native_id,'child');assert.deepEqual(tools,['workspace_info']);
  await assert.rejects(runtime.stopSubagent('other'),{code:'SUBAGENT_STOP_UNSUPPORTED'});
  await runtime.stopSubagent('child');
  assert.equal((await done).status,'completed');
  assert.ok(events.some(e=>e.method==='crossnode/subagent'&&e.params.native_id==='child'&&e.params.status==='cancelled'));
  assert.equal(events.some(e=>e.method==='item/completed'&&e.params?.threadId==='child'),false);
  assert.equal(events.filter(e=>e.method==='turn/completed').length,1);
});

const claudeSource=String.raw`
import {createInterface} from 'node:readline';
const send=x=>console.log(JSON.stringify(x));
let barrier=false;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request'){
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
  if(m.request.subtype==='stop_task'){
   if(m.request.task_id!=='task-child')throw Error('wrong stop target');
   send({type:'system',subtype:'task_notification',session_id:'root',task_id:'task-child',status:'stopped',summary:'Stopped child'});
   if(barrier){
    send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'summary',content:[{type:'text',text:'Parent collected child result'}]}});
    send({type:'result',subtype:'success',session_id:'root',uuid:'followup-result',result:'Collected summary'});
    send({type:'system',subtype:'session_state_changed',session_id:'root',state:'idle'});
   }
  }
 }
 if(m.type==='user'){
  send({type:'system',subtype:'init',session_id:'root'});send({...m,session_id:'root'});
  barrier=m.message.content[0].text==='idle-barrier';
  if(barrier)send({type:'system',subtype:'session_state_changed',session_id:'root',state:'running'});
  send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'root-msg',content:[{type:'tool_use',id:'tool-child',name:'Agent',input:{description:'Review',prompt:'Review code'}}]}});
  send({type:'system',subtype:'task_started',session_id:'root',task_id:'task-child',task_type:'local_agent',tool_use_id:'tool-child',description:'Review',is_backgrounded:true});
  send({type:'assistant',session_id:'root',parent_tool_use_id:'tool-child',message:{id:'child-msg',content:[{type:'text',text:'Child only'}]}});
  send({type:'control_request',request_id:'approval',request:{subtype:'can_use_tool',tool_name:'Bash',agent_id:'task-child',tool_use_id:'bash',input:{command:'fixture'}}});
  send({type:'result',subtype:'success',session_id:'root',uuid:'root-result',result:'Parent result'});
  if(m.message.content[0].text==='level-before-edge')send({type:'system',subtype:'background_tasks_changed',session_id:'root',tasks:[]});
 }
});
`;

test('Claude task lifecycle remains attached after root result; child approval source and stop are native', {timeout:12000}, async t=>{
  const f=await fixture(t,claudeSource),events:any[]=[],approvals:any[]=[];
  const runtime=f.own(await createClaudeRuntime({executable:process.execPath,executableArgs:[f.script],cwd:f.directory,mcpConfig:path.join(f.directory,'mcp.json'),nativeControls:nativeClaude}));
  let resultSeen=false;
  const done=runtime.prompt({prompt:'synthetic',signal:AbortSignal.timeout(8000),emit:e=>events.push(e),nativeApproval:async r=>{approvals.push(r);return {behavior:'allow'};}}).then(result=>{resultSeen=true;return result;});
  while(!approvals.length)await new Promise(r=>setTimeout(r,10));
  assert.equal(resultSeen,false);
  assert.equal(approvals[0].source.native_id,'tool-child');
  assert.equal(events.some(e=>e.type==='assistant'&&e.parent_tool_use_id),false);
  await runtime.stopSubagent('tool-child');
  assert.equal((await done).status,'completed');
  assert.ok(events.some(e=>e.method==='crossnode/subagent'&&e.params.status==='cancelled'));
  assert.equal(events.filter(e=>e.type==='result').length,1);
});

test('Claude authoritative idle barrier retains the parent follow-up after background completion', {timeout:12000}, async t=>{
  const f=await fixture(t,claudeSource),events:any[]=[];
  const runtime=f.own(await createClaudeRuntime({executable:process.execPath,executableArgs:[f.script],cwd:f.directory,mcpConfig:path.join(f.directory,'mcp.json'),nativeControls:nativeClaude}));
  let approved=false;
  const done=runtime.prompt({prompt:'idle-barrier',signal:AbortSignal.timeout(8000),emit:e=>events.push(e),nativeApproval:async()=>{approved=true;return {behavior:'allow'};}});
  while(!approved)await new Promise(r=>setTimeout(r,10));
  await runtime.stopSubagent('tool-child');
  assert.equal((await done).status,'completed');
  assert.ok(events.some(e=>e.type==='assistant'&&e.message?.id==='summary'));
  assert.equal(events.find(e=>e.type==='result').uuid,'followup-result');
});

test('Claude retains root authorization when the empty background level arrives before task notification', {timeout:12000}, async t=>{
  const f=await fixture(t,claudeSource),events:any[]=[];
  const runtime=f.own(await createClaudeRuntime({executable:process.execPath,executableArgs:[f.script],cwd:f.directory,mcpConfig:path.join(f.directory,'mcp.json'),nativeControls:nativeClaude}));
  let approved=false,finished=false;
  const done=runtime.prompt({prompt:'level-before-edge',signal:AbortSignal.timeout(8000),emit:e=>events.push(e),nativeApproval:async()=>{approved=true;return {behavior:'allow'};}})
    .then(value=>{finished=true;return value;});
  while(!approved)await new Promise(r=>setTimeout(r,10));
  await new Promise(r=>setTimeout(r,40));
  assert.equal(finished,false);
  await runtime.stopSubagent('tool-child');
  assert.equal((await done).status,'completed');
  assert.equal(events.findLast(e=>e.method==='crossnode/subagent').params.output,'Stopped child');
});

test('Claude provisional tool_use does not split when task_started omits tool_use_id, and same-named parallel tasks stay distinct', () => {
  const events: any[] = [];
  const tracker = new ProviderSubagents('claude', () => 'root', event => events.push(event));
  // Single task where task_started omits optional tool_use_id.
  tracker.claude({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Agent', input: { description: 'Audit', prompt: 'Check module A' } }] } });
  tracker.claude({ type: 'system', subtype: 'task_started', task_id: 'task-1', task_type: 'local_agent', run_id: '001', description: 'Audit', prompt: 'Check module A', is_backgrounded: true });
  assert.equal(tracker.children.size, 1);
  assert.equal(tracker.get('task-1')?.attempt_id, '001');
  tracker.claude({ type: 'user', tool_use_result: { agentId: 'task-1', status: 'async_launched' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'Launched in background' }] } });
  assert.equal(tracker.children.size, 1);
  assert.equal(tracker.get('tool-1')?.native_id, 'task-1');
  tracker.claude({ type: 'system', subtype: 'task_notification', task_id: 'task-1', run_id: '001', status: 'completed', summary: 'Audit complete' });
  assert.equal(tracker.children.size, 1);
  assert.equal(tracker.get('task-1')?.status, 'completed');
  assert.equal(tracker.running, false);

  // Two parallel same-named tasks omitting tool_use_id must remain two distinct confirmed records (never 4, never merged into 1).
  tracker.claude({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'tool-dup-a', name: 'Agent', input: { description: 'Same name', prompt: 'Same prompt' } },
    { type: 'tool_use', id: 'tool-dup-b', name: 'Agent', input: { description: 'Same name', prompt: 'Same prompt' } },
  ] } });
  tracker.claude({ type: 'system', subtype: 'task_started', task_id: 'task-dup-a', task_type: 'local_agent', run_id: '001', description: 'Same name', is_backgrounded: true });
  tracker.claude({ type: 'system', subtype: 'task_started', task_id: 'task-dup-b', task_type: 'local_agent', run_id: '001', description: 'Same name', is_backgrounded: true });
  assert.equal(tracker.children.size, 3);
  tracker.claude({ type: 'system', subtype: 'task_notification', task_id: 'task-dup-a', run_id: '001', status: 'completed', summary: 'A done' });
  assert.equal(tracker.get('task-dup-a')?.status, 'completed');
  assert.equal(tracker.get('task-dup-b')?.status, 'running');
  assert.equal(tracker.running, true);
  tracker.claude({ type: 'system', subtype: 'task_notification', task_id: 'task-dup-b', run_id: '001', status: 'completed', summary: 'B done' });
  assert.equal(tracker.running, false);
});

test('Codex cold thread/resume recovers known child threads via thread/list and knownSubagents, recognizing follow-up turns', { timeout: 12000 }, async t => {
  const resumeCodexSource = String.raw`
import fs from 'node:fs';
import path from 'node:path';
if (process.argv.includes('generate-json-schema')) {
  const dir = process.argv[process.argv.indexOf('--out') + 1];
  fs.mkdirSync(path.join(dir,'v2'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ClientRequest.json'), JSON.stringify({method:'thread/list'}));
  fs.writeFileSync(path.join(dir,'v2','ThreadListParams.json'), JSON.stringify({properties:{ancestorThreadId:{type:'string'}}}));
  process.exit(0);
}
import { createInterface } from 'node:readline';
const send = x => console.log(JSON.stringify(x));
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  if (m.method === 'config/read') send({ id: m.id, result: { config: {} } });
  if (m.method === 'thread/resume') send({ id: m.id, result: { thread: { id: 'root-resumed' }, sandbox: m.params.sandbox, approvalPolicy: m.params.approvalPolicy } });
  if (m.method === 'thread/list') send({ id: m.id, result: { data: [{ id: 'child-old', parentThreadId: 'root-resumed', name: 'Persisted child', model: 'gpt-5' }] } });
  if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'rt-2' } } });
    send({ method: 'turn/started', params: { threadId: 'root-resumed', turn: { id: 'rt-2' } } });
    // Existing child thread wakes up on a new turn without a fresh thread/started or spawnAgent.
    send({ method: 'turn/started', params: { threadId: 'child-old', turn: { id: 'ct-2' } } });
    send({ method: 'turn/completed', params: { threadId: 'root-resumed', turn: { id: 'rt-2', status: 'completed' } } });
  }
  if (m.method === 'turn/interrupt') {
    if (m.params.threadId !== 'child-old' || m.params.turnId !== 'ct-2') {
      send({ id: m.id, error: { code: -32000, message: 'Wrong target' } });
      return;
    }
    send({ id: m.id, result: {} });
    send({ method: 'turn/completed', params: { threadId: 'child-old', turn: { id: 'ct-2', status: 'interrupted' } } });
  }
});
`;
  const f = await fixture(t, resumeCodexSource);
  const startupTiming = new StartupTiming();
  const events: any[] = [];
  const runtime = f.own(await createCodexRuntime({
    startupTiming,
    executable: process.execPath,
    executableArgs: [f.script],
    cwd: f.directory,
    resume: 'root-resumed',
    nativeControls: nativeCodex,
    knownSubagents: [{ native_id: 'child-persisted', parent_native_id: 'root-resumed', title: 'From coordinator', status: 'completed', attempt_seq: 1 }],
  }));
  assert.ok(Number.isFinite(startupTiming.ms.thread_resume));
  assert.ok(Number.isFinite(startupTiming.ms.child_threads));
  let finished = false;
  const done = runtime.prompt({ prompt: 'resume check', signal: AbortSignal.timeout(8000), emit: e => events.push(e) }).then(r => { finished = true; return r; });
  while (!t.signal.aborted && !events.some(e => e.method === 'crossnode/subagent' && e.params.native_id === 'child-old' && e.params.status === 'running')) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(finished, false, 'Parent turn must wait for the resumed child thread turn');
  const started = events.find(e => e.method === 'crossnode/subagent' && e.params.native_id === 'child-old' && e.params.status === 'running');
  assert.equal(started.params.attempt_id, 'ct-2');
  assert.equal(started.params.can_stop, true);
  await assert.rejects(runtime.stopSubagent('child-old', undefined, 'ct-1'), { code: 'ATTEMPT_MISMATCH' });
  await runtime.stopSubagent('child-old', undefined, 'ct-2');
  assert.equal((await done).status, 'completed');
  assert.equal(events.findLast(e => e.method === 'crossnode/subagent' && e.params.native_id === 'child-old')?.params.status, 'cancelled');
});

test('RuntimeControlInbox preserves explicit subagent stop rejections instead of collapsing them to unknown', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-ctrl-stop-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const lease = 'a'.repeat(48);
  const emitted: any[] = [];
  const abort = new AbortController();
  const inbox = new RuntimeControlInbox({
    directory: dir,
    lease,
    intervalMs: 10,
    emit: frame => emitted.push(frame),
    target: () => ({
      id: 'sess-1',
      signal: abort.signal,
      capability: { supported: true },
      interject: async () => ({ status: 'accepted', delivery: 'current_turn' }),
      stopSubagent: async (nativeId, _signal, attemptId) => {
        if (nativeId === 'reject-me') throw Object.assign(new Error('Rejected by provider'), { code: 'SUBAGENT_STOP_REJECTED' });
        if (attemptId === 'old-attempt') throw Object.assign(new Error('Moved on'), { code: 'ATTEMPT_MISMATCH' });
        throw Object.assign(new Error('Timed out'), { code: 'SUBAGENT_STOP_UNCONFIRMED' });
      },
    }),
  });
  inbox.start();
  t.after(() => inbox.close());
  const writeReq = async (id: string, sequence: number, nativeId: string, attemptId?: string) => {
    await fs.writeFile(path.join(dir, controlFilename(lease, id)), JSON.stringify({
      lease, session_id: 'sess-1', id, text: nativeId, action: 'stop_subagent', native_id: nativeId,
      ...(attemptId ? { attempt_id: attemptId } : {}), expires_at: Date.now() + 10_000, sequence,
    }));
  };
  await writeReq('req-rej', 1, 'reject-me');
  await writeReq('req-mis', 2, 'ok-child', 'old-attempt');
  await writeReq('req-unk', 3, 'timeout-child');
  for (let i = 0; i < 100 && emitted.filter(e => e.type === 'crossnode.runtime.control_receipt').length < 3; i++) {
    await new Promise(r => setTimeout(r, 15));
  }
  const byId = new Map(emitted.filter(e => e.type === 'crossnode.runtime.control_receipt').map(e => [e.id, e.result]));
  assert.deepEqual(byId.get('req-rej'), { status: 'rejected', delivery: 'current_turn', reason: 'SUBAGENT_STOP_REJECTED' });
  assert.deepEqual(byId.get('req-mis'), { status: 'rejected', delivery: 'current_turn', reason: 'ATTEMPT_MISMATCH' });
  assert.deepEqual(byId.get('req-unk'), { status: 'unknown', delivery: 'current_turn', reason: 'SUBAGENT_STOP_UNCONFIRMED' });
});

const claudeWorkflowSource = String.raw`
import {createInterface} from 'node:readline';
const send=x=>console.log(JSON.stringify(x));
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request'){
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
  if(m.request.subtype==='stop_task'){
   if(m.request.task_id!=='wf-task-1')throw Error('wrong workflow stop target');
   send({type:'system',subtype:'task_notification',session_id:'root',task_id:'wf-task-1',status:'stopped',summary:'Stopped workflow'});
  }
 }
 if(m.type==='user'){
  send({type:'system',subtype:'init',session_id:'root'});send({...m,session_id:'root'});
  send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'root-msg',content:[{type:'tool_use',id:'tool-wf',name:'Workflow',input:{name:'audit-suite',description:'Audit modules in parallel'}}]}});
  send({type:'system',subtype:'task_started',session_id:'root',task_id:'wf-task-1',task_type:'local_workflow',workflow_name:'audit-suite',tool_use_id:'tool-wf',description:'Audit modules in parallel',is_backgrounded:true});
  send({type:'system',subtype:'background_tasks_changed',session_id:'root',tasks:[{task_id:'wf-task-1',task_type:'local_workflow',description:'Audit modules in parallel'}]});
  send({type:'system',subtype:'task_progress',session_id:'root',task_id:'wf-task-1',summary:'Checking 12 packages'});
  send({type:'result',subtype:'success',session_id:'root',uuid:'root-result',result:'Workflow launched'});
 }
});
`;

test('Claude local_workflow tasks are tracked with kind/workflow_name, report progress, and support stop_task', { timeout: 12000 }, async t => {
  const f = await fixture(t, claudeWorkflowSource), events: any[] = [];
  const runtime = f.own(await createClaudeRuntime({
    executable: process.execPath,
    executableArgs: [f.script],
    cwd: f.directory,
    mcpConfig: path.join(f.directory, 'mcp.json'),
    nativeControls: nativeClaude,
  }));
  const done = runtime.prompt({ prompt: 'ultracode audit', signal: AbortSignal.timeout(8000), emit: e => events.push(e) });
  while (!events.some(e => e.method === 'crossnode/subagent' && e.params.activity === 'Checking 12 packages')) {
    await new Promise(r => setTimeout(r, 10));
  }
  const latest = events.findLast(e => e.method === 'crossnode/subagent');
  assert.equal(latest?.params.kind, 'workflow');
  assert.equal(latest?.params.workflow_name, 'audit-suite');
  assert.equal(latest?.params.can_stop, true);
  await runtime.stopSubagent('tool-wf');
  assert.equal((await done).status, 'completed');
  const finalUpdate = events.findLast(e => e.method === 'crossnode/subagent');
  assert.equal(finalUpdate?.params.status, 'cancelled');
  assert.equal(finalUpdate?.params.kind, 'workflow');
  assert.equal(finalUpdate?.params.workflow_name, 'audit-suite');
});

const claudeMultiBackgroundSource = String.raw`
import {createInterface} from 'node:readline';
const send=x=>console.log(JSON.stringify(x));
let turnCount=0, onInterjection;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request'){
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{capabilities:['interrupt_receipt_v1','interrupt_cancel_queued_v1']}}});
  return;
 }
 if(m.type==='user'){
  if(m.priority==='now'&&onInterjection){onInterjection(m.uuid);return;}
  turnCount++;
  send({type:'system',subtype:'init',session_id:'root',user_message_uuids:[m.uuid]});
  send({...m,session_id:'root'});
  if(turnCount>1){
   send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'turn2-msg',content:[{type:'text',text:'Second turn ok'}]}});
   send({type:'result',subtype:'success',session_id:'root',uuid:'turn2-result',user_message_uuids:[m.uuid],queued_turn_count:0,result:'Second turn ok'});
   return;
  }
  const mode=m.message.content[0].text;
  if(mode==='mid-query-notification'){
   // Observed live: the child finishes while the parent query keeps working, so Claude
   // drains the report into the next request of the same query and never opens a follow-up.
   send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'root-msg',content:[{type:'tool_use',id:'tool-1',name:'Agent',input:{description:'Sub 1',prompt:'Check 1',run_in_background:true}}]}});
   send({type:'system',subtype:'task_started',session_id:'root',task_id:'task-1',task_type:'local_agent',run_id:'r1',tool_use_id:'tool-1',description:'Sub 1',is_backgrounded:true});
   send({type:'user',session_id:'root',tool_use_result:{isAsync:true,status:'async_launched',agentId:'task-1'},message:{role:'user',content:[{type:'tool_result',tool_use_id:'tool-1',content:'Async launched 1'}]}});
   send({type:'system',subtype:'status',status:'requesting',session_id:'root',user_message_uuids:[m.uuid]});
   setTimeout(()=>{
    send({type:'system',subtype:'task_updated',session_id:'root',task_id:'task-1',run_id:'r1',patch:{status:'completed'}});
    send({type:'system',subtype:'task_notification',session_id:'root',task_id:'task-1',run_id:'r1',status:'completed',summary:'Sub 1 done'});
    send({type:'system',subtype:'background_tasks_changed',session_id:'root',tasks:[]});
    send({type:'system',subtype:'status',status:'requesting',session_id:'root',user_message_uuids:[m.uuid]});
    send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'final-msg',content:[{type:'text',text:'Final report including sub 1'}]}});
    send({type:'result',subtype:'success',session_id:'root',uuid:'res-inline',user_message_uuids:[m.uuid],queued_turn_count:0,result:'Final report including sub 1'});
   },20);
   return;
  }
  if(['level-first','launch-first','early-notification','passive-notification','interjection'].includes(mode)){
   send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'root-msg',content:[{type:'tool_use',id:'tool-1',name:'Agent',input:{description:'Sub 1',prompt:'Check 1'}}]}});
   const start={type:'system',subtype:'task_started',session_id:'root',task_id:'task-1',task_type:'local_agent',run_id:'r1',tool_use_id:'tool-1',description:'Sub 1'};
   if(mode==='launch-first'){
    send({type:'user',session_id:'root',tool_use_result:{isAsync:true,status:'async_launched',agentId:'task-1'},message:{role:'user',content:[{type:'tool_result',tool_use_id:'tool-1',content:'Async launched 1'}]}});
   }else{
    send({type:'system',subtype:'background_tasks_changed',session_id:'root',tasks:[{task_id:'task-1',task_type:'local_agent',run_id:'r1'}]});
    send(start);
   }
   const initialResult={type:'result',subtype:'success',session_id:'root',uuid:'res-1',user_message_uuids:[m.uuid],queued_turn_count:0,result:'Launched 1'};
   const finishChild=()=>{
    send({type:'system',subtype:'task_updated',session_id:'root',task_id:'task-1',run_id:'r1',patch:{status:'completed'}});
    const passive=mode==='passive-notification';
    send({type:'system',subtype:'task_notification',session_id:'root',task_id:'task-1',run_id:'r1',status:'completed',summary:'Sub 1 done',skip_transcript:passive});
    send({type:'system',subtype:'background_tasks_changed',session_id:'root',tasks:[]});
    if(passive)return;
    if(mode==='early-notification')send(initialResult);
    setTimeout(()=>{
     send({type:'system',subtype:'init',session_id:'root'});
     send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'final-msg',content:[{type:'text',text:'Final summary after sub 1'}]}});
     send({type:'result',subtype:'success',session_id:'root',uuid:'res-2',origin:{kind:'task-notification'},queued_turn_count:0,result:'Final summary after sub 1'});
    },40);
   };
   if(mode==='interjection'){
    onInterjection=uuid=>{
     send({...initialResult,user_message_uuids:[m.uuid,uuid]});
     setTimeout(finishChild,20);
    };
   }else{
    if(mode!=='early-notification')send(initialResult);
    if(mode==='launch-first')send(start);
    setTimeout(finishChild,20);
   }
   return;
  }
  // Exact reproduction of sequential background subagents without session_state_changed.
  send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'root-msg',content:[
   {type:'tool_use',id:'tool-a',name:'Agent',input:{description:'Investigate 12',prompt:'Check 12'}},
   {type:'tool_use',id:'tool-b',name:'Agent',input:{description:'Investigate 16',prompt:'Check 16'}},
  ]}});
  send({type:'system',subtype:'task_started',session_id:'root',task_id:'task-a',task_type:'local_agent',run_id:'r-a',tool_use_id:'tool-a',description:'Investigate 12',is_backgrounded:true});
  send({type:'system',subtype:'task_started',session_id:'root',task_id:'task-b',task_type:'local_agent',run_id:'r-b',tool_use_id:'tool-b',description:'Investigate 16',is_backgrounded:true});
  send({type:'user',session_id:'root',tool_use_result:{isAsync:true,status:'async_launched',agentId:'task-a'},message:{role:'user',content:[{type:'tool_result',tool_use_id:'tool-a',content:'Async launched A'}]}});
  send({type:'user',session_id:'root',tool_use_result:{isAsync:true,status:'async_launched',agentId:'task-b'},message:{role:'user',content:[{type:'tool_result',tool_use_id:'tool-b',content:'Async launched B'}]}});
  send({type:'result',subtype:'success',session_id:'root',uuid:'res-launch',user_message_uuids:[m.uuid],queued_turn_count:0,result:'Started two investigations'});
  setTimeout(()=>{
   send({type:'system',subtype:'task_notification',session_id:'root',task_id:'task-a',run_id:'r-a',status:'completed',summary:'12 done'});
   send({type:'system',subtype:'init',session_id:'root'});
   send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'mid-msg',content:[{type:'text',text:'Waiting on 16'}]}});
   send({type:'result',subtype:'success',session_id:'root',uuid:'res-mid',queued_turn_count:0,result:'Waiting on 16'});
   setTimeout(()=>{
    send({type:'system',subtype:'task_updated',session_id:'root',task_id:'task-b',run_id:'r-b',patch:{status:'completed'}});
    if(mode==='early-idle')send({type:'system',subtype:'session_state_changed',session_id:'root',state:'idle'});
    send({type:'system',subtype:'task_notification',session_id:'root',task_id:'task-b',run_id:'r-b',status:'completed',summary:'16 done'});
    setTimeout(()=>{
     send({type:'system',subtype:'init',session_id:'root'});
     send({type:'assistant',session_id:'root',parent_tool_use_id:null,message:{id:'combined-msg',content:[{type:'text',text:'Combined plan for 12 and 16'}]}});
     send({type:'result',subtype:'success',session_id:'root',uuid:'res-final',queued_turn_count:0,result:'Combined plan for 12 and 16'});
    },50);
   },25);
  },20);
 }
});
`;

test('Claude waits for parent follow-up result after final background subagent completes without session_state_changed', { timeout: 12000 }, async t => {
  const f = await fixture(t, claudeMultiBackgroundSource), events: any[] = [];
  const runtime = f.own(await createClaudeRuntime({
    executable: process.execPath,
    executableArgs: [f.script],
    cwd: f.directory,
    mcpConfig: path.join(f.directory, 'mcp.json'),
    nativeControls: nativeClaude,
  }));
  const first = await runtime.prompt({ prompt: 'analyze-all', signal: AbortSignal.timeout(8000), emit: e => events.push(e) });
  assert.equal(first.status, 'completed');
  const results = events.filter(e => e.type === 'result');
  assert.equal(results.length, 1);
  assert.equal(results[0].uuid, 'res-final');
  assert.equal(results[0].result, 'Combined plan for 12 and 16');
  assert.ok(events.some(e => e.type === 'assistant' && e.message?.id === 'combined-msg'));

  // Reusing the same persistent runtime for the next turn must not collide with an orphaned wakeup result.
  const secondEvents: any[] = [];
  const second = await runtime.prompt({ prompt: 'follow up', signal: AbortSignal.timeout(8000), emit: e => secondEvents.push(e) });
  assert.equal(second.status, 'completed');
  assert.equal(secondEvents.find(e => e.type === 'result')?.uuid, 'turn2-result');
});

for (const [mode, expected, description] of [
  ['level-first', 'res-2', 'background snapshot before task_started'],
  ['launch-first', 'res-2', 'async launch receipt before task_started'],
  ['early-notification', 'res-2', 'completion notification before the first parent result'],
  ['early-idle', 'res-final', 'idle between terminal task update and completion notification'],
  ['passive-notification', 'res-1', 'completion notification that skips the transcript'],
  ['interjection', 'res-2', 'an admitted interjection and a follow-up without user UUIDs'],
  ['mid-query-notification', 'res-inline', 'a completion report drained into the still-open parent query'],
]) {
  test(`Claude settles the correct result with ${description}`, { timeout: 12000 }, async t => {
    const f = await fixture(t, claudeMultiBackgroundSource), events: any[] = [];
    const runtime = f.own(await createClaudeRuntime({
      executable: process.execPath,
      executableArgs: [f.script],
      cwd: f.directory,
      mcpConfig: path.join(f.directory, 'mcp.json'),
      nativeControls: nativeClaude,
    }));
    const signal = AbortSignal.timeout(8000);
    let interjection: ReturnType<typeof runtime.interject> | undefined;
    const run = await runtime.prompt({ prompt: mode, signal, emit: event => {
      events.push(event);
      if (mode === 'interjection' && !interjection && event.method === 'crossnode/subagent')
        interjection = runtime.interject({id:'note',text:'Include the child finding',signal});
    } });
    assert.equal(run.status, 'completed');
    if (mode === 'interjection') assert.equal((await interjection)?.status, 'accepted');
    assert.deepEqual(events.filter(e => e.type === 'result').map(e => e.uuid), [expected]);
    assert.ok(events.some(e => e.method === 'crossnode/subagent' && e.params?.status === 'completed'));
  });
}
