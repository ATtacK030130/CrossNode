import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDshRuntime } from '../packages/agent-host/src/dsh.ts';
import type { DshRuntime } from '../packages/agent-host/src/dsh.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';

const sdkSource = String.raw`
import fs from 'node:fs';
import { createInterface } from 'node:readline';
const mode = process.env.CROSSNODE_PERSISTENT_FIXTURE;
const log = process.env.CROSSNODE_PERSISTENT_LOG;
const write = value => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
const note = value => fs.appendFileSync(log,JSON.stringify({pid:process.pid,...value})+'\n');
let sequence=0, count=0, sessionId, goalClosing=false;
const event = (type,data,seq=++sequence) => write({method:'session.event',params:{sessionId,event:{type,data,seq}}});
note({type:'spawn'});
createInterface({input:process.stdin}).on('line',line=>{
 const request=JSON.parse(line);
 note({type:request.method,sessionId:request.params?.sessionId,prompt:request.params?.contentBlocks?.[0]?.text});
 if(request.method==='initialize'){
   write({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
   write({id:request.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'}}});
 } else if(request.method==='session/resume'){
   sessionId=request.params.sessionId;
   write({id:request.id,result:{}});
 } else if(request.method==='session/prompt'){
   count++;
   sessionId=request.params.sessionId;
   if(mode==='hang') return;
   if(mode==='rpc-error') {write({id:request.id,error:{code:-32602,message:'PRIVATE_PROVIDER_MESSAGE',data:{apiKey:'PRIVATE_KEY'}}}); return;}
   if(mode==='exit-before-receipt') {process.exit(23); return;}
   if(mode==='exit-after-receipt' || mode==='consumer-close') {
     write({id:request.id,result:{messageId:'input-1'}});
     event('agent/inbox/spliced',{inserted:[{id:'input-1'}]});
     if(mode==='consumer-close') write({method:'crossnode/subagent',params:{provider:'dsh',native_id:'child',root_native_id:sessionId,parent_native_id:sessionId,status:'running'}});
     setTimeout(()=>process.exit(24),30); return;
   }
   const current=count;
   const finish=()=>{
     const messageId=mode==='duplicate'?'input-1':'input-'+current;
     if(mode!=='long-progress-late-reply')write({id:request.id,result:{messageId}});
     const receiptId=mode==='stale-receipt'&&current===2?'input-1':messageId;
     event('agent/inbox/spliced',{inserted:[{id:receiptId}]});
     if(mode==='goal-inside-prompt') event('goal/change',{operation:'create',goal:{id:'goal-1',phase:'active'}});
     if(['progress-budget','long-progress','long-progress-late-reply'].includes(mode)){
       for(let i=0;i<(mode==='progress-budget'?160:600);i++) event('agent/inbox/spliced',{inserted:[{id:'other-'+current+'-'+i}]});
     }
     if(mode==='oversize-frame')event('assistant/message',{message:{content:[{type:'text',text:'x'.repeat(9*1024*1024)}]}});
     if(mode==='output-budget'||mode==='long-output'){
       // Together these exceed a lifetime 8 MiB emission budget, but each turn is bounded.
       for(let i=0;i<(mode==='long-output'?24:10);i++) event('assistant/message',{message:{content:[{type:'text',text:'x'.repeat(460000)}]}});
     } else {
       event('assistant/message',{message:{content:[{type:'text',text:'reply-'+current}]}});
     }
     event('turn/end',{reason:{kind:'completed'}},mode==='stale-terminal'&&current===2?1:undefined);
     if(mode==='long-progress-late-reply'){
       for(let i=0;i<300;i++)event('agent/inbox/spliced',{inserted:[{id:'late-'+i}]});
       write({id:request.id,result:{messageId}});
     }
   };
   if(mode==='slow') setTimeout(finish,100); else finish();
 } else if(request.method==='session/wait'){
   if(mode==='exit-after-receipt'||mode==='consumer-close') return;
   write({id:request.id,result:{}});
   if(mode==='goal-inside-prompt'&&!goalClosing){goalClosing=true;setTimeout(()=>{
     event('goal/change',{operation:'complete',goal:{id:'goal-1',phase:'complete'}});
     event('goal/change',{operation:'clear',cleared:{id:'goal-1'}});
     event('assistant/message',{message:{content:[{type:'text',text:'goal closing answer'}]}});
     event('turn/end',{reason:{kind:'completed'}});
   },80);}
   if(mode==='exit-after-turn') setTimeout(()=>process.exit(8),30);
 } else if(request.method==='shutdown'){
   write({id:request.id,result:{}});
   process.exit(0);
 }
});
`;

async function fixture(
  t: { after(callback: () => Promise<void>): void },
  mode = 'success',
  resume?: string,
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-dsh-persistent-'));
  const script = path.join(root, 'sdk.mjs');
  const log = path.join(root, 'rpc.jsonl');
  const mcpConfig = path.join(root, 'mcp.json');
  let runtime: DshRuntime | undefined;
  t.after(async () => {
    await runtime?.close();
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('crossnode-dsh-persistent-'));
    await fs.rm(root, { recursive: true });
  });
  await fs.writeFile(script, sdkSource);
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: ['fixture-bridge.mjs'],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') },
        },
      },
    }),
  );
  const startupAbort = new AbortController();
  runtime = await createDshRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: root,
    model: 'fixture-model',
    resume,
    mcpConfig,
    dsh: {
      home: path.join(root, 'dsh'),
      profile: 'crossnode',
      provider: 'deepseek-official',
      patches: [],
    },
    signal: startupAbort.signal,
    environment: {
      ...process.env,
      CROSSNODE_PERSISTENT_FIXTURE: mode,
      CROSSNODE_PERSISTENT_LOG: log,
    },
    stderr() {},
  });
  return {
    runtime,
    startupAbort,
    lock: path.join(root, 'dsh', '.crossnode-running'),
    profileDirectory: path.join(root, 'dsh', 'profiles'),
    async log(): Promise<Array<Record<string, any>>> {
      return (await fs.readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    },
  };
}

const prompt = (text: string, signal = AbortSignal.timeout(5000)) => ({
  prompt: text,
  signal,
  emit(_event: Record<string, any>) {},
});

test('DSH keeps one guarded process and native session across successive prompts', async (t) => {
  const f = await fixture(t);
  const firstEvents: Record<string, any>[] = [];
  const nextEvents: Record<string, any>[] = [];
  const first = await f.runtime.prompt({ ...prompt('first'), emit: (e) => firstEvents.push(e) });
  assert.equal(first.status, 'completed');
  assert.equal(f.runtime.alive, true);
  await fs.access(f.lock);
  const next = await f.runtime.prompt({ ...prompt('next'), emit: (e) => nextEvents.push(e) });
  assert.deepEqual(next, first);
  assert.equal((await fs.readdir(f.profileDirectory)).length, 1);
  const openLog = await f.log();
  assert.equal(openLog.filter((row) => row.type === 'spawn').length, 1);
  assert.equal(openLog.filter((row) => row.type === 'initialize').length, 1);
  assert.equal(openLog.filter((row) => row.type === 'shutdown').length, 0);
  assert.equal(new Set(openLog.map((row) => row.pid)).size, 1);
  assert.deepEqual(
    openLog.filter((row) => row.type === 'session/prompt').map((row) => row.sessionId),
    [first.sessionId, first.sessionId],
  );
  assert.ok(JSON.stringify(firstEvents).includes('reply-1'));
  assert.ok(!JSON.stringify(firstEvents).includes('reply-2'));
  assert.ok(JSON.stringify(nextEvents).includes('reply-2'));
  assert.ok(!JSON.stringify(nextEvents).includes('reply-1'));
  await Promise.all([f.runtime.close(), f.runtime.close()]);
  assert.equal(f.runtime.alive, false);
  assert.equal((await f.log()).filter((row) => row.type === 'shutdown').length, 1);
  await assert.rejects(fs.access(f.lock), { code: 'ENOENT' });
});

test('DSH startup and completed-turn abort signals cannot cancel a later prompt', async (t) => {
  const f = await fixture(t);
  f.startupAbort.abort();
  const firstAbort = new AbortController();
  await f.runtime.prompt(prompt('first', firstAbort.signal));
  firstAbort.abort();
  assert.equal(f.runtime.alive, true);
  assert.equal((await f.runtime.prompt(prompt('second'))).status, 'completed');
});

test('DSH releases its exact lease when an idle runtime exits unexpectedly', async (t) => {
  const f = await fixture(t, 'exit-after-turn');
  assert.equal((await f.runtime.prompt(prompt('one turn'))).status, 'completed');
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!f.runtime.alive && !(await fs.stat(f.lock).catch(() => null))) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(f.runtime.alive, false);
  await assert.rejects(fs.access(f.lock), { code: 'ENOENT' });
  await assert.rejects(f.runtime.prompt(prompt('must reopen')), /unavailable/);
});

test('DSH resumes an exact persisted session once before several prompts', async (t) => {
  const f = await fixture(t, 'success', 'persisted-session');
  assert.equal(f.runtime.sessionId, 'persisted-session');
  await f.runtime.prompt(prompt('first'));
  await f.runtime.prompt(prompt('second'));
  const log = await f.log();
  assert.equal(log.filter((row) => row.type === 'session/resume').length, 1);
  assert.ok(
    log
      .filter((row) => row.type === 'session/prompt')
      .every((row) => row.sessionId === 'persisted-session'),
  );
});

for (const mode of ['stale-receipt', 'stale-terminal', 'duplicate']) {
  test('DSH rejects ' + mode + ' from a preceding prompt', async (t) => {
    const f = await fixture(t, mode);
    await f.runtime.prompt(prompt('first'));
    await assert.rejects(
      f.runtime.prompt(prompt('second')),
      mode === 'duplicate' ? /unique prompt receipt/ : /durable prompt receipt and terminal/,
    );
    assert.equal(f.runtime.alive, false);
    await assert.rejects(fs.access(f.lock), { code: 'ENOENT' });
  });
}

test('DSH allows one active prompt without queuing or overwriting the active turn', async (t) => {
  const f = await fixture(t, 'slow');
  const first = f.runtime.prompt(prompt('first'));
  await assert.rejects(f.runtime.prompt(prompt('second')), { code: 'BUSY' });
  assert.equal((await first).status, 'completed');
  assert.equal(f.runtime.alive, true);
  assert.equal((await f.log()).filter((row) => row.type === 'session/prompt').length, 1);
});

test('DSH cancelling an active prompt reaps the runtime before releasing its lease', async (t) => {
  const f = await fixture(t, 'hang');
  const abort = new AbortController();
  const pending = f.runtime.prompt(prompt('will cancel', abort.signal));
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await f.log()).some((row) => row.type === 'session/prompt')) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  abort.abort();
  await assert.rejects(pending, /cancelled/);
  assert.equal(f.runtime.alive, false);
  await assert.rejects(fs.access(f.lock), { code: 'ENOENT' });
  await assert.rejects(f.runtime.prompt(prompt('no replay')), /cancelled|unavailable/);
  assert.equal((await f.log()).filter((row) => row.type === 'session/prompt').length, 1);
});

for (const mode of ['progress-budget', 'output-budget']) {
  test('DSH resets the ' + mode + ' for each accepted prompt', async (t) => {
    const f = await fixture(t, mode);
    assert.equal((await f.runtime.prompt(prompt('first'))).status, 'completed');
    assert.equal((await f.runtime.prompt(prompt('second'))).status, 'completed');
    assert.equal(f.runtime.alive, true);
  });
}

for(const mode of ['long-progress','long-progress-late-reply','long-output']){
  test('DSH completes '+mode+' without an execution limit and preserves exact completion evidence',async t=>{
    const f=await fixture(t,mode);let output=0,splices=0,anchors=0,finished=0;
    const result=await f.runtime.prompt({...prompt('extended work'),emit:event=>{
      if(event.method==='crossnode/promptAnchor'){anchors++;assert.equal(event.params.message_id,'input-1');assert.equal(event.params.event_sequence,1);}
      if(event.method==='crossnode/turnFinished')finished++;
      if(event.params?.event?.type==='agent/inbox/spliced')splices++;
      if(event.params?.event?.type==='assistant/message')output+=event.params.event.data.message.content[0].text.length;
    }});
    assert.equal(result.status,'completed');assert.equal(f.runtime.alive,true);assert.equal(anchors,1);assert.equal(finished,1);
    if(mode==='long-output')assert.ok(output>8*1024*1024);else assert.ok(splices>256);
  });
}

test('DSH still bounds one oversized frame while allowing arbitrary valid event counts',async t=>{
  const f=await fixture(t,'oversize-frame');
  await assert.rejects(f.runtime.prompt(prompt('oversized frame')),/invalid protocol frame|output line exceeded/);
  assert.equal(f.runtime.alive,false);
});

test('SDK rejections retain method and numeric reason without publishing native payloads or replaying', async t => {
  const f = await fixture(t, 'rpc-error');
  await assert.rejects(f.runtime.prompt(prompt('first')), error => {
    const diagnostic = runtimeFailure(error, {code:'DSH_SESSION_FAILED', provider:'dsh', phase:'submitting_message'});
    assert.equal(diagnostic.reason, 'sdk_parameters_rejected');
    assert.equal((diagnostic as any).sdk_method, 'session/prompt');
    assert.equal((diagnostic as any).rpc_code, -32602);
    assert.equal((diagnostic as any).prompt_receipt_confirmed, false);
    assert.equal(JSON.stringify(diagnostic).includes('PRIVATE'), false);
    return true;
  });
  assert.equal((await f.log()).filter(row => row.type === 'session/prompt').length, 1);
  assert.equal(f.runtime.alive, false);
  await assert.rejects(fs.access(f.lock), {code:'ENOENT'});
});

for (const mode of ['exit-before-receipt', 'exit-after-receipt']) test('SDK process exit diagnostics preserve actual receipt state: ' + mode, async t => {
  const f = await fixture(t, mode);
  await assert.rejects(f.runtime.prompt(prompt('one')), error => {
    const diagnostic = runtimeFailure(error, {code:'DSH_SESSION_FAILED', provider:'dsh', phase:'running'});
    assert.equal(diagnostic.reason, 'sdk_process_exited');
    assert.equal((diagnostic as any).exit_code, mode === 'exit-before-receipt' ? 23 : 24);
    assert.equal((diagnostic as any).prompt_receipt_confirmed, mode === 'exit-after-receipt');
    return true;
  });
  assert.equal(f.runtime.alive, false);
  await assert.rejects(fs.access(f.lock), {code:'ENOENT'});
});

test('a throwing close-event consumer fails only the owned turn and still reaps/releases its runtime', async t => {
  const f = await fixture(t, 'consumer-close');
  await assert.rejects(f.runtime.prompt({...prompt('one'), emit(event) {
    if (event.method === 'crossnode/subagent' && event.params.status === 'unknown') throw new Error('private consumer stack');
  }}), {code:'DSH_EVENT_CONSUMER_FAILED'});
  assert.equal(f.runtime.alive, false);
  await assert.rejects(fs.access(f.lock), {code:'ENOENT'});
});

test('a throwing output consumer is distinguished from a malformed SDK protocol frame', async t => {
  const f = await fixture(t);
  await assert.rejects(f.runtime.prompt({...prompt('one'), emit(event) {
    if (event.method === 'session.event') throw new Error('private consumer stack');
  }}), {code:'DSH_EVENT_CONSUMER_FAILED'});
  assert.equal(f.runtime.alive, false);
  await assert.rejects(fs.access(f.lock), {code:'ENOENT'});
});

test('ordinary model-created goal survives between-round idle until first terminal and closing work',async t=>{
 const f=await fixture(t,'goal-inside-prompt');const started=performance.now();const emitted:any[]=[];
 const result=await f.runtime.prompt({...prompt('create a native goal'),emit:event=>emitted.push(event)});
 assert.equal(result.status,'completed');assert.ok(performance.now()-started>=70);
 assert.ok(emitted.some(event=>event.params?.event?.type==='goal/change'&&event.params.event.data.operation==='complete'));
 assert.ok(emitted.some(event=>event.params?.event?.data?.message?.content?.[0]?.text==='goal closing answer'));
 assert.equal((await f.log()).filter(row=>row.type==='session/wait').length,2);
 assert.equal((await f.log()).filter(row=>row.type==='session/prompt').length,1);
});
