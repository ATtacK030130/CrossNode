import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { forkClaudeSession } from '../packages/agent-host/src/claude-fork.ts';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createDshRuntime } from '../packages/agent-host/src/dsh.ts';
import { nativeForkSchema, promptSha256 } from '../packages/agent-host/src/native-fork.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';
import {claudeForkProcessFailure,parseClaudeForkOutput,ClaudeForkProgressClock} from '../packages/agent-host/src/claude-fork-protocol.ts';

test('Claude fork timeout and cancellation are distinguished without exposing helper output', () => {
  const output='{"stage":"reading_history"}\n{"stage":"copying_history"}\nprivate native transcript';
  const timeout=claudeForkProcessFailure({killed:true,signal:'SIGTERM'},output,30_207,30_000,false);
  assert.equal(timeout.code,'NATIVE_FORK_TIMEOUT');assert.equal((timeout as any).reason,'helper_timeout');
  assert.equal((timeout as any).stage,'copying_history');assert.ok(!JSON.stringify(timeout).includes('private native transcript'));
  const cancelled=claudeForkProcessFailure({code:'ABORT_ERR',killed:true,signal:'SIGTERM'},output,30_207,30_000,true);
  assert.equal(cancelled.code,'CANCELLED');
  const overflow=claudeForkProcessFailure({code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',killed:true,signal:'SIGTERM'},output,30_207,30_000,false);
  assert.equal(overflow.code,'NATIVE_FORK_UNAVAILABLE');assert.equal((overflow as any).reason,'invalid_result');
});

test('Claude fork diagnostics accept only fixed helper reasons and stages', () => {
  const safe=claudeForkProcessFailure({code:1},'{"stage":"locating_anchor","error":{"reason":"anchor_not_found","message":"secret"}}',10,30_000,false);
  assert.equal(safe.code,'NATIVE_FORK_UNAVAILABLE');assert.equal((safe as any).reason,'anchor_not_found');
  assert.ok(!JSON.stringify(safe).includes('secret'));
  const unknown=parseClaudeForkOutput('{"stage":"private path","error":{"reason":"private transcript"}}');
  assert.equal(unknown.stage,undefined);assert.equal(unknown.reason,undefined);
});

test('Claude fork idle deadline advances only for actual I/O or forward stages',()=>{
  const clock=new ClaudeForkProgressClock();
  assert.equal(clock.advance({stage:'reading_history'}),true);
  assert.equal(clock.advance({stage:'reading_history'}),false);
  assert.equal(clock.advance({stage:'reading_history',read_bytes:4096}),true);
  assert.equal(clock.advance({stage:'reading_history',read_bytes:4096}),false);
  assert.equal(clock.advance({stage:'locating_anchor'}),true);
  assert.equal(clock.advance({stage:'reading_history',read_bytes:8192}),false);
  assert.equal(clock.advance({stage:'copying_history'}),true);
  assert.equal(clock.advance({stage:'copying_history',entries:1000}),false);
  assert.equal(clock.advance({stage:'copying_history',written_bytes:8192}),true);
});

async function directory(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-fork-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-fork-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

async function claudeHistory(t: TestContext, repeated = false) {
  const root = await directory(t), native = randomUUID();
  const project = path.join(root, 'projects', '-fixture');
  await fs.mkdir(project, { recursive: true });
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const messages = ['first input', 'first answer', repeated ? 'first input' : 'replace me', 'excluded answer'];
  const rows = messages.map((text, index) => ({
    type: index % 2 === 0 ? 'user' : 'assistant', uuid: ids[index],
    parentUuid: index ? ids[index - 1] : null, sessionId: native,
    cwd: root, isSidechain: false, timestamp: new Date(1700000000000 + index).toISOString(),
    message: { role: index % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'text', text }] },
  }));
  const source = path.join(project, native + '.jsonl');
  await fs.writeFile(source, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return { root, project, native, ids, source, environment: { ...process.env, CLAUDE_CONFIG_DIR: root } };
}

test('cancelled Claude fork preserves its source without starting a replacement context', async t => {
  const f=await claudeHistory(t),abort=new AbortController();
  const pending=forkClaudeSession({source_native_session_id:f.native,before_message_id:f.ids[2]},f.environment,abort.signal);
  abort.abort();await assert.rejects(pending,{code:'CANCELLED'});
  assert.deepEqual(await fs.readdir(f.project),[f.native+'.jsonl']);
});

test('Claude SDK helper forks before the selected prompt and preserves the source transcript', async t => {
  const f = await claudeHistory(t), original = await fs.readFile(f.source);
  const native = await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[2] }, f.environment);
  assert.ok(native && native !== f.native);
  const forked = await fs.readFile(path.join(f.project, native + '.jsonl'), 'utf8');
  assert.ok(forked.includes('first input') && forked.includes('first answer'));
  assert.ok(!forked.includes('replace me') && !forked.includes('excluded answer'));
  assert.ok((await fs.readFile(f.source)).equals(original));
});

test('Claude first-input replacement has empty context and ambiguous legacy prompts fail closed', async t => {
  const f = await claudeHistory(t, true), original = await fs.readFile(f.source);
  assert.equal(await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[0] }, f.environment), undefined);
  await assert.rejects(forkClaudeSession({ source_native_session_id: f.native,
    expected_prompt_sha256: promptSha256('first input') }, f.environment), { code: 'NATIVE_FORK_UNAVAILABLE' });
  assert.ok((await fs.readFile(f.source)).equals(original));
  assert.equal((await fs.readdir(f.project)).length, 1);
});

test('Claude forks an exact input before compaction even when SDK history skips the old epoch', async t => {
  const f = await claudeHistory(t);
  const rows = (await fs.readFile(f.source, 'utf8')).trim().split('\n');
  rows.splice(2, 0, JSON.stringify({ type: 'assistant', uuid: randomUUID(), parentUuid: null,
    sessionId: f.native, message: { role: 'assistant', content: 'unrelated branch' } }));
  await fs.writeFile(f.source, rows.join('\n') + '\n');
  const compact = randomUUID(), summary = randomUUID(), latest = randomUUID();
  await fs.appendFile(f.source, [
    { type: 'progress', padding: 'x'.repeat(6 * 1024 * 1024) },
    { type: 'system', subtype: 'compact_boundary', uuid: compact, parentUuid: null, sessionId: f.native },
    { type: 'user', uuid: summary, parentUuid: compact, sessionId: f.native, message: { role: 'user', content: 'later summary' } },
    { type: 'assistant', uuid: latest, parentUuid: summary, sessionId: f.native, message: { role: 'assistant', content: 'later answer' } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const original = await fs.readFile(f.source);
  const child = await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[0], boundary: 'after' }, f.environment);
  assert.ok(child && child !== f.native);
  const text = await fs.readFile(path.join(f.project, child + '.jsonl'), 'utf8');
  assert.ok(text.includes('first answer'));
  assert.ok(!text.includes('replace me') && !text.includes('later summary') && !text.includes('unrelated branch'));
  const before = await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[2] }, f.environment);
  assert.ok(before);
  const edited = await fs.readFile(path.join(f.project, before + '.jsonl'), 'utf8');
  assert.ok(edited.includes('first answer') && !edited.includes('unrelated branch'));
  assert.equal(await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[0] }, f.environment), undefined);
  assert.ok((await fs.readFile(f.source)).equals(original));
});

test('Claude completed-turn fork retains the answer and tool results but excludes the next user turn', async t => {
  const f = await claudeHistory(t);
  const rows = (await fs.readFile(f.source, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const tool = { ...rows[0], uuid: randomUUID(), parentUuid: f.ids[1],
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'tool output' }] } };
  const answer = { ...rows[1], uuid: randomUUID(), parentUuid: tool.uuid,
    message: { role: 'assistant', content: [{ type: 'text', text: 'final tool answer' }] } };
  rows[2].parentUuid = answer.uuid;
  rows.splice(2, 0, tool, answer);
  await fs.writeFile(f.source, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const original = await fs.readFile(f.source);
  const native = await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[0], boundary: 'after' }, f.environment);
  assert.ok(native && native !== f.native);
  const forked = await fs.readFile(path.join(f.project, native + '.jsonl'), 'utf8');
  assert.ok(forked.includes('first input') && forked.includes('first answer'));
  assert.ok(forked.includes('tool output') && forked.includes('final tool answer'));
  assert.ok(!forked.includes('replace me') && !forked.includes('excluded answer'));
  assert.ok((await fs.readFile(f.source)).equals(original));
  const last = await forkClaudeSession({ source_native_session_id: f.native, before_message_id: f.ids[2], boundary: 'after' }, f.environment);
  assert.ok(last && (await fs.readFile(path.join(f.project, last + '.jsonl'), 'utf8')).includes('excluded answer'));
});

test('packaged Claude helper reads isolated configuration without node_modules or a model process', async t => {
  const f = await claudeHistory(t), packed = path.join(f.root, 'crossnode-claude-fork.mjs');
  await fs.copyFile(path.resolve('dist/remote/crossnode-claude-fork.mjs'), packed);
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [packed], { cwd: f.root, env: f.environment, windowsHide: true,
      timeout: 10000, encoding: 'utf8' }, (error, output) => error ? reject(error) : resolve(output));
    child.stdin!.end(JSON.stringify({ fork: { source_native_session_id: f.native, before_message_id: f.ids[2] } }));
  });
  const native = parseClaudeForkOutput(stdout).result?.session_id as string;
  assert.ok(native && native !== f.native);
  assert.ok(!(await fs.readFile(path.join(f.project, native + '.jsonl'), 'utf8')).includes('replace me'));
});

const fakeCodex = String.raw`
import fs from 'node:fs'; import path from 'node:path'; import {createInterface} from 'node:readline';
const note = value => fs.appendFileSync(process.env.FORK_LOG,JSON.stringify(value)+'\n');
if(process.argv.includes('generate-json-schema')) {
 const root=process.argv[process.argv.indexOf('--out')+1]; fs.mkdirSync(path.join(root,'v2'),{recursive:true});
 fs.writeFileSync(path.join(root,'v2/ThreadForkParams.json'),JSON.stringify({properties:{beforeTurnId:{type:'string'},...(process.env.FORK_BEFORE_ONLY==='1'?{}:{lastTurnId:{type:'string'}}),deferGoalContinuation:{type:'boolean'}}}));
 fs.writeFileSync(path.join(root,'ClientRequest.json'),JSON.stringify({method:'thread/fork'})); process.exit(0);
}
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);note(m);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/fork')send(process.env.FORK_REJECT==='1'?{id:m.id,error:{message:'private native transcript'}}:{id:m.id,result:{thread:{id:'fork-child'}}});
 if(m.method==='turn/start'){
   send({id:m.id,result:{turn:{id:'new-turn'}}});
   send({method:'turn/completed',params:{threadId:'fork-child',turn:{id:'new-turn',status:'completed'}}});
 }
});`;

test('Codex forks at an exact native turn before sending the edited prompt, never resumes the source', async t => {
  const root = await directory(t), script = path.join(root, 'cli.mjs'), log = path.join(root, 'log');
  await fs.writeFile(script, fakeCodex);
  const runtime = await createCodexRuntime({ executable: process.execPath, executableArgs: [script], cwd: root,
    env: { ...process.env, FORK_LOG: log }, fork: { source_native_session_id: 'source', before_turn_id: 'old-turn' }, signal: AbortSignal.timeout(8000) });
  try {
    const events: any[] = [];
    await runtime.prompt({ prompt: 'edited', signal: AbortSignal.timeout(5000), emit: event => events.push(event) });
    const records = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const cut = records.find(x => x.method === 'thread/fork');
    assert.equal(cut.params.beforeTurnId, 'old-turn'); assert.equal(cut.params.deferGoalContinuation, true);
    assert.ok(!records.some(x => x.method === 'thread/resume' || x.method === 'thread/start'));
    assert.equal(records.find(x => x.method === 'turn/start').params.threadId, 'fork-child');
    assert.equal(events.find(x => x.method === 'crossnode/promptAnchor').params.turn_id, 'new-turn');
    assert.equal(events.find(x => x.method === 'crossnode/sessionConfigured').params.tool_catalog_refreshed, false);
  } finally { await runtime.close(); }
});

test('rejected Codex fork never appends a prompt and has a safe specific diagnostic', async t => {
  const root = await directory(t), script = path.join(root, 'cli.mjs'), log = path.join(root, 'log');
  await fs.writeFile(script, fakeCodex);
  let failure: unknown;
  try { await createCodexRuntime({ executable: process.execPath, executableArgs: [script], cwd: root,
    env: { ...process.env, FORK_LOG: log, FORK_REJECT: '1' }, fork: { source_native_session_id: 'source', before_turn_id: 'old-turn' }, signal: AbortSignal.timeout(8000) }); }
  catch (error) { failure = error; }
  assert.equal((failure as any)?.code, 'NATIVE_FORK_UNAVAILABLE');
  const diagnostic = runtimeFailure(failure, { code: 'PERSISTENT_RUNTIME_FAILED', provider: 'codex', phase: 'restoring_session' });
  assert.equal(diagnostic.reason, 'native_fork_unavailable');
  assert.ok(!JSON.stringify(diagnostic).includes('private native transcript'));
  assert.ok(!(await fs.readFile(log, 'utf8')).includes('turn/start'));
});

for (const beforeOnly of [false, true]) test('Codex completed-turn fork requires native inclusive support: ' + !beforeOnly, async t => {
  const root = await directory(t), script = path.join(root, 'cli.mjs'), log = path.join(root, 'log');
  await fs.writeFile(script, fakeCodex);
  const starting = createCodexRuntime({ executable: process.execPath, executableArgs: [script], cwd: root,
    env: { ...process.env, FORK_LOG: log, FORK_BEFORE_ONLY: beforeOnly ? '1' : '0' },
    fork: { source_native_session_id: 'source', before_turn_id: 'selected-turn', boundary: 'after' }, signal: AbortSignal.timeout(8000) });
  if (beforeOnly) { await assert.rejects(starting, { code: 'NATIVE_FORK_UNAVAILABLE' }); return; }
  const runtime = await starting;
  try {
    await runtime.prompt({ prompt: 'branch input', signal: AbortSignal.timeout(5000), emit() {} });
    const records = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const cut = records.find(x => x.method === 'thread/fork');
    assert.equal(cut.params.lastTurnId, 'selected-turn');
    assert.equal(cut.params.beforeTurnId, undefined);
    assert.equal(records.find(x => x.method === 'turn/start').params.threadId, 'fork-child');
    assert.ok(!records.some(x => x.method === 'thread/resume' || x.method === 'thread/start'));
  } finally { await runtime.close(); }
});

for (const mode of ['old', 'supported', 'rejected', 'after', 'before-only']) test('DSH ' + mode + ' fork uses an independent exact prefix or refuses before prompt', async t => {
  const root = await directory(t), script = path.join(root, 'sdk.mjs'), log = path.join(root, 'log'), mcpConfig = path.join(root, 'mcp.json');
  await fs.writeFile(script, String.raw`
import fs from 'node:fs';import {createInterface} from 'node:readline';
const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n');
const event=(type,data,seq)=>send({method:'session.event',params:{sessionId:'fork-child',event:{type,data,seq}}});
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(process.env.FORK_LOG,line+'\n');
 if(m.method==='initialize'){
 send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
 send({id:m.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'},capabilities:{sessionFork:process.env.FORK_MODE!=='old',sessionForkAfterTurn:process.env.FORK_MODE==='after'}}});
 }else if(m.method==='session/fork'){
 send(process.env.FORK_MODE==='rejected'?{id:m.id,error:{message:'private native history'}}:{id:m.id,result:{sessionId:'fork-child'}});
 }else if(m.method==='session/prompt'){
 send({id:m.id,result:{messageId:'replacement'}});
 event('agent/inbox/spliced',{inserted:[{id:'replacement'}]},4);
 event('assistant/message',{message:{content:[{type:'text',text:'replacement reply'}]}},5);
 event('turn/end',{reason:{kind:'completed'}},6);
 }else if(m.method==='session/wait'){send({id:m.id,result:{}});
 }else if(m.method==='shutdown'){send({id:m.id,result:{}});process.exit(0);}
});`);
  await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: { crossnode: { command: process.execPath,
    args: ['unused.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') } } } }));
  const starting = createDshRuntime({ executable: process.execPath, executableArgs: [script], cwd: root,
    model: 'fixture-model', mcpConfig, environment: { ...process.env, FORK_LOG: log, FORK_MODE: mode }, stderr() {},
    signal: AbortSignal.timeout(8000), dsh: { home: path.join(root, 'dsh'), profile: 'crossnode', provider: 'deepseek-official', patches: [] },
    fork: { source_native_session_id: 'old', before_event_sequence: 3, ...(['after', 'before-only'].includes(mode) ? { boundary: 'after' as const } : {}) } });
  const supported = mode === 'supported' || mode === 'after';
  if (supported) {
    const runtime = await starting;
    try {
      assert.equal(runtime.sessionId, 'fork-child');
      const events: any[] = [];
      await runtime.prompt({ prompt: 'edited', signal: AbortSignal.timeout(5000), emit: event => events.push(event) });
      assert.equal(events.find(event => event.method === 'crossnode/promptAnchor').params.event_sequence, 4);
    } finally { await runtime.close(); }
  } else await assert.rejects(starting, { code: 'NATIVE_FORK_UNAVAILABLE' });
  const records = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(!records.some(record => record.method === 'session/resume'));
  if (mode === 'old' || mode === 'before-only') assert.ok(!records.some(record => record.method === 'session/fork'));
  else assert.deepEqual(records.find(record => record.method === 'session/fork').params, { sourceSessionId: 'old', beforeEventSeq: 3, ...(mode === 'after' ? { afterTurn: true } : {}) });
  if (!supported) assert.ok(!records.some(record => record.method === 'session/prompt'));
  else assert.equal(records.find(record => record.method === 'session/prompt').params.sessionId, 'fork-child');
});

test('fork contract rejects missing or conflicting native boundaries', () => {
  assert.equal(nativeForkSchema.safeParse({ source_native_session_id: 'source' }).success, false);
  assert.equal(nativeForkSchema.safeParse({ source_native_session_id: 'source', before_turn_id: 'a', before_event_sequence: 5 }).success, false);
});
