import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import type { BridgeClient } from '../packages/mcp-bridge/src/client.ts';

const codexSource = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const log = value => appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(value)+'\n');
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
let number = 0;
log({type:'boot',pid:process.pid});
createInterface({input:process.stdin}).on('line', line => {
  const m=JSON.parse(line); log(m);
  if(m.method==='initialize')send({id:m.id,result:{}});
  if(m.method==='config/read')send({id:m.id,result:{config:{mcp_servers:{external:{}},plugins:{external:{}}}}});
  if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:m.params.threadId??'native-codex',name:'Native fixture title'}}});
  if(m.method==='turn/start'){
    const n=++number, id='turn-'+n, text=m.params.input[0].text;
    send({id:m.id,result:{turn:{id}}});
    send({method:'turn/started',params:{threadId:'native-codex',turn:{id}}});
    if(n>1){
      send({method:'turn/completed',params:{threadId:'native-codex',turn:{id:'turn-'+(n-1),status:'completed'}}});
      send({id:800+n,method:'item/tool/call',params:{threadId:'native-codex',turnId:'turn-'+(n-1),tool:'crossnode_workspace_info',arguments:{}}});
      send({id:700+n,method:'item/tool/call',params:{threadId:'native-codex',tool:'crossnode_workspace_info',arguments:{}}});
    }
    if(text==='wait')return;
    if(text==='large'){
      for(let i=0;i<5;i++)send({method:'item/agentMessage/delta',params:{threadId:'native-codex',turnId:id,delta:'x'.repeat(1024*1024)}});
      send({method:'turn/completed',params:{threadId:'native-codex',turn:{id,status:'completed'}}});
    }else send({id:900+n,method:'item/tool/call',params:{threadId:'native-codex',turnId:id,callId:'call-'+n,tool:'crossnode_workspace_info',arguments:{}}});
  }
  if(m.id>900&&m.result)send({method:'turn/completed',params:{threadId:'native-codex',turn:{id:'turn-'+(m.id-900),status:'completed'}}});
});
`;

const claudeSource = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const log = value => appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(value)+'\n');
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
let number=0,lastResult;
log({type:'boot',pid:process.pid,argv:process.argv});
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line); log(m);
  if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{models:[]}}});
  if(m.type!=='user')return;
  const n=++number,text=m.message.content[0].text;
  if(lastResult)send(lastResult);
  send({type:'system',subtype:'init',session_id:'native-claude'});
  if(text!=='no-receipt')send({...m,session_id:'native-claude'});
  if(text==='wait')return;
  if(text==='large')for(let i=0;i<5;i++)send({type:'assistant',session_id:'native-claude',message:{content:[{type:'text',text:'x'.repeat(1024*1024)}]}});
  else send({type:'assistant',session_id:'native-claude',message:{content:[{type:'text',text:'reply-'+n}]}});
  lastResult={type:'result',subtype:'success',is_error:false,session_id:'native-claude',uuid:'result-'+n,result:'done-'+n};
  send(lastResult);
});
`;

async function fixture(t: TestContext, source: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-persistent-'));
  const executable = path.join(directory, 'fake.mjs');
  const logFile = path.join(directory, 'calls.jsonl');
  await fs.writeFile(executable, source);
  const mcp = path.join(directory, 'mcp.json');
  await fs.writeFile(mcp, JSON.stringify({ mcpServers: {} }));
  const owned: { close(): Promise<void> }[] = [];
  t.after(async () => {
    for (const runtime of owned) await runtime.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-native-persistent-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    directory,
    logFile,
    own<T extends { close(): Promise<void> }>(runtime: T) {
      owned.push(runtime);
      return runtime;
    },
    base: {
      executable: process.execPath,
      executableArgs: [executable],
      cwd: directory,
      mcpConfig: mcp,
      env: { ...process.env, FIXTURE_LOG: logFile },
      stderr: () => {},
    },
    log: async () =>
      (await fs.readFile(logFile, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  };
}

test(
  'Persistent Codex reuses one process/thread and binds only the current turn bridge',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, codexSource);
    const runtime = f.own(await createCodexRuntime(f.base));
    const events: Record<string, any>[][] = [[], []];
    const calls: number[] = [];
    for (let i = 0; i < 2; i++) {
      const bridge = {
        call: async () => {
          calls.push(i);
          return { data: { turn: i } };
        },
      } as unknown as BridgeClient;
      const result = await runtime.prompt({
        prompt: 'synthetic',
        signal: AbortSignal.timeout(5000),
        emit: (event) => events[i].push(event),
        bridge,
      });
      assert.deepEqual(result, { status: 'completed', sessionId: 'native-codex' });
      assert.equal(runtime.alive, true);
    }
    assert.deepEqual(calls, [0, 1]);
    const log = await f.log();
    assert.equal(log.filter((row) => row.type === 'boot').length, 1);
    assert.equal(log.filter((row) => row.method === 'initialize').length, 1);
    assert.equal(log.filter((row) => row.method === 'thread/start').length, 1);
    assert.equal(log.filter((row) => row.method === 'turn/start').length, 2);
    assert.equal(
      log.find((row) => row.id === 802)?.result.success,
      false,
      'old-turn tool must be rejected',
    );
    assert.equal(
      log.find((row) => row.id === 702)?.result.success,
      false,
      'unidentified tool must be rejected',
    );
    assert.equal(
      events[1].filter((event) => event.method === 'turn/completed').length,
      1,
      'late terminal cannot complete a newer turn',
    );
  },
);

test(
  'Persistent Codex rejects simultaneous prompts and closes on cancellation',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, codexSource);
    const runtime = f.own(await createCodexRuntime(f.base));
    const abort = new AbortController();
    const pending = runtime.prompt({ prompt: 'wait', signal: abort.signal, emit: () => {} });
    await assert.rejects(
      runtime.prompt({ prompt: 'overlap', signal: AbortSignal.timeout(2000), emit: () => {} }),
      /active turn/,
    );
    await delay(40);
    abort.abort();
    await assert.rejects(pending, /cancelled|closed/);
    assert.equal(runtime.alive, false);
    await assert.rejects(
      runtime.prompt({ prompt: 'later', signal: AbortSignal.timeout(2000), emit: () => {} }),
      /closed/,
    );
  },
);

test('Persistent Codex resets output budgets between turns', { timeout: 15000 }, async (t) => {
  const f = await fixture(t, codexSource);
  const runtime = f.own(await createCodexRuntime(f.base));
  let deltas = 0;
  for (let i = 0; i < 2; i++) {
    assert.equal(
      (
        await runtime.prompt({
          prompt: 'large',
          signal: AbortSignal.timeout(5000),
          emit: (event) => {
            if (event.method === 'item/agentMessage/delta') deltas++;
          },
        })
      ).status,
      'completed',
    );
  }
  assert.equal(deltas, 10);
});

test(
  'Persistent Claude reuses streaming input and accepts only acknowledged current results',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, claudeSource);
    const runtime = f.own(await createClaudeRuntime(f.base));
    const events: Record<string, any>[][] = [[], []];
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(
        await runtime.prompt({
          prompt: 'synthetic-' + i,
          signal: AbortSignal.timeout(5000),
          emit: (event) => events[i].push(event),
        }),
        { status: 'completed', sessionId: 'native-claude' },
      );
      assert.equal(runtime.alive, true);
    }
    const log = await f.log();
    const boots = log.filter((row) => row.type === 'boot');
    assert.equal(boots.length, 1);
    assert.ok(boots[0].argv.includes('--replay-user-messages'));
    assert.equal(log.filter((row) => row.type === 'control_request').length, 1);
    const inputs = log.filter((row) => row.type === 'user');
    assert.equal(inputs.length, 2);
    assert.notEqual(inputs[0].uuid, inputs[1].uuid);
    assert.equal(events[1].filter((event) => event.type === 'result').length, 1);
    assert.equal(events[1].find((event) => event.type === 'result')?.result, 'done-2');
    assert.ok(
      events.flat().every((event) => event.type !== 'user'),
      'input echoes must not duplicate owner input',
    );
  },
);

test(
  'Persistent Claude rejects simultaneous prompts and closes on cancellation',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, claudeSource);
    const runtime = f.own(await createClaudeRuntime(f.base));
    const abort = new AbortController();
    const pending = runtime.prompt({ prompt: 'wait', signal: abort.signal, emit: () => {} });
    await assert.rejects(
      runtime.prompt({ prompt: 'overlap', signal: AbortSignal.timeout(2000), emit: () => {} }),
      /active turn/,
    );
    await delay(40);
    abort.abort();
    await assert.rejects(pending, /cancelled|closed/);
    assert.equal(runtime.alive, false);
  },
);

test(
  'Persistent Claude fails closed when a result has no matching native input receipt',
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, claudeSource);
    const runtime = f.own(await createClaudeRuntime(f.base));
    await assert.rejects(
      runtime.prompt({ prompt: 'no-receipt', signal: AbortSignal.timeout(5000), emit: () => {} }),
      /acknowledgement/,
    );
    assert.equal(runtime.alive, false);
  },
);

test('Persistent Claude resets output budgets between turns', { timeout: 15000 }, async (t) => {
  const f = await fixture(t, claudeSource);
  const runtime = f.own(await createClaudeRuntime(f.base));
  let messages = 0;
  for (let i = 0; i < 2; i++) {
    assert.equal(
      (
        await runtime.prompt({
          prompt: 'large',
          signal: AbortSignal.timeout(5000),
          emit: (event) => {
            if (event.type === 'assistant') messages++;
          },
        })
      ).status,
      'completed',
    );
  }
  assert.equal(messages, 10);
});
