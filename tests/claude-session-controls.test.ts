import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';

// Only this synthetic process is spawned. No model, account, or user session is opened.
const source = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
const log = value => appendFileSync(process.env.FIXTURE_LOG,JSON.stringify(value)+'\n');
const scenario=process.env.FIXTURE_SCENARIO;let number=0;
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);log(m);
  if(m.type==='control_request'){
    if(m.request.subtype==='initialize'){
      const commands=scenario==='missing'?[]:[{name:'compact',builtin:scenario!=='custom'}];
      send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands}}});
    }else if(m.request.subtype==='set_permission_mode'){
      if(scenario==='pending-mode')return;
      send({type:'control_response',response:{subtype:scenario==='reject-mode'?'error':'success',request_id:m.request_id,
        response:{mode:scenario==='wrong-mode'?'bypassPermissions':m.request.mode}}});
    }
    return;
  }
  if(m.type!=='user')return;
  const n=++number,text=m.message.content[0].text;
  const boundary={type:'system',subtype:'compact_boundary',session_id:'native-claude',uuid:'boundary-'+n,
    compact_metadata:{trigger:scenario==='auto-boundary'?'auto':'manual',pre_tokens:12000,post_tokens:3000}};
  send({type:'system',subtype:'init',session_id:'native-claude'});
  if(scenario==='stale-boundary')send(boundary);
  send({...m,session_id:'native-claude'});
  if(text==='wait'||scenario==='pending-compact'&&text==='/compact')return;
  if(text==='/compact'&&!['missing-boundary','stale-boundary'].includes(scenario))send(boundary);
  if(scenario==='remove-command')send({type:'system',subtype:'commands_changed',session_id:'native-claude',commands:[]});
  send({type:'result',subtype:'success',is_error:scenario==='failed-compact',session_id:'native-claude',uuid:'result-'+n});
});
`;

async function fixture(t: TestContext, scenario = 'normal') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-claude-control-'));
  const executable = path.join(directory, 'fake.mjs');
  const logFile = path.join(directory, 'calls.jsonl');
  const mcp = path.join(directory, 'mcp.json');
  await fs.writeFile(executable, source);
  await fs.writeFile(mcp, '{"mcpServers":{}}');
  const runtime = await createClaudeRuntime({
    executable: process.execPath,
    executableArgs: [executable],
    cwd: directory,
    mcpConfig: mcp,
    env: { ...process.env, FIXTURE_LOG: logFile, FIXTURE_SCENARIO: scenario },
  });
  t.after(async () => {
    await runtime.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-claude-control-'));
    await fs.rm(directory, { recursive: true });
  });
  return {
    runtime,
    log: async () =>
      (await fs.readFile(logFile, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  };
}

const prompt = (mode?: 'default' | 'plan') => ({
  prompt: 'synthetic',
  mode,
  signal: AbortSignal.timeout(5000),
  emit: (_event: Record<string, any>) => {},
});
const compact = () => ({
  action: 'compact' as const,
  signal: AbortSignal.timeout(5000),
  emit: (_event: Record<string, any>) => {},
});

test(
  'Claude plan mode is acknowledged before input and returns to default without bypassing permissions',
  { timeout: 10000 },
  async (t) => {
    const { runtime, log } = await fixture(t);
    await runtime.prompt(prompt('plan'));
    await runtime.prompt(prompt('plan'));
    await runtime.prompt(prompt());
    const rows = await log();
    assert.deepEqual(
      rows
        .filter((row) => row.request?.subtype === 'set_permission_mode')
        .map((row) => row.request.mode),
      ['plan', 'default'],
    );
    assert.deepEqual(
      rows.slice(1).map((row) => row.type),
      ['control_request', 'user', 'user', 'control_request', 'user'],
    );
  },
);

test(
  'Claude runtime rejects permission escalation outside the typed modes',
  { timeout: 10000 },
  async (t) => {
    const { runtime, log } = await fixture(t);
    await assert.rejects(
      runtime.prompt({ ...prompt(), mode: 'bypassPermissions' as any }),
      /must be default or plan/,
    );
    assert.equal(
      (await log()).filter(
        (row) => row.request?.subtype === 'set_permission_mode' || row.type === 'user',
      ).length,
      0,
    );
  },
);

for (const scenario of ['reject-mode', 'wrong-mode'])
  test(`Claude does not submit input after ${scenario}`, { timeout: 10000 }, async (t) => {
    const { runtime, log } = await fixture(t, scenario);
    await assert.rejects(runtime.prompt(prompt('plan')), /mode change was rejected/);
    assert.equal((await log()).filter((row) => row.type === 'user').length, 0);
    assert.equal(runtime.alive, false);
  });

test(
  'Claude native compaction requires a discovered built-in command and emits native evidence',
  { timeout: 10000 },
  async (t) => {
    const { runtime, log } = await fixture(t);
    assert.deepEqual(runtime.capabilities, { compact: true, plan: true, goal: false });
    const events: Record<string, any>[] = [];
    const result = await runtime.control({ ...compact(), emit: (event) => events.push(event) });
    assert.deepEqual(result, { status: 'completed', sessionId: 'native-claude' });
    assert.equal(
      (await log()).find((row) => row.type === 'user')?.message.content[0].text,
      '/compact',
    );
    assert.ok(events.some((event) => event.subtype === 'compact_boundary'));
    assert.ok(events.every((event) => event.method !== 'crossnode/promptAnchor'));
  },
);

for (const scenario of ['missing', 'custom'])
  test(
    `Claude refuses compaction when built-in discovery is ${scenario}`,
    { timeout: 10000 },
    async (t) => {
      const { runtime, log } = await fixture(t, scenario);
      assert.equal(runtime.capabilities.compact, false);
      await assert.rejects(runtime.control(compact()), { code: 'SESSION_CONTROL_UNSUPPORTED' });
      assert.equal((await log()).filter((row) => row.type === 'user').length, 0);
    },
  );

for (const scenario of ['missing-boundary', 'stale-boundary', 'auto-boundary'])
  test(
    `Claude cannot confirm native compaction from ${scenario}`,
    { timeout: 10000 },
    async (t) => {
      const { runtime } = await fixture(t, scenario);
      assert.equal((await runtime.control(compact())).status, 'unverified');
    },
  );

test(
  'Claude failed compaction remains failed even when a boundary was reported',
  { timeout: 10000 },
  async (t) => {
    const { runtime } = await fixture(t, 'failed-compact');
    assert.equal((await runtime.control(compact())).status, 'failed');
  },
);

test(
  'Claude command discovery refresh can remove compaction capability',
  { timeout: 10000 },
  async (t) => {
    const { runtime } = await fixture(t, 'remove-command');
    await runtime.prompt(prompt());
    assert.equal(runtime.capabilities.compact, false);
    await assert.rejects(runtime.control(compact()), { code: 'SESSION_CONTROL_UNSUPPORTED' });
  },
);

test(
  'Claude compaction and prompt submissions are mutually exclusive',
  { timeout: 10000 },
  async (t) => {
    const { runtime } = await fixture(t, 'pending-compact');
    const abort = new AbortController();
    const pending = runtime.control({ ...compact(), signal: abort.signal });
    await assert.rejects(runtime.prompt(prompt()), /active turn/);
    await assert.rejects(runtime.control(compact()), /active turn/);
    abort.abort();
    await assert.rejects(pending, /cancelled|closed/);
    assert.equal(runtime.alive, false);
  },
);

test(
  'Claude can cancel a pending mode acknowledgement without sending a prompt',
  { timeout: 10000 },
  async (t) => {
    const { runtime, log } = await fixture(t, 'pending-mode');
    const abort = new AbortController();
    const pending = runtime.prompt({ ...prompt('plan'), signal: abort.signal });
    await delay(30);
    await assert.rejects(runtime.prompt(prompt()), /active turn/);
    abort.abort();
    await assert.rejects(pending, /cancelled|closed/);
    assert.equal((await log()).filter((row) => row.type === 'user').length, 0);
  },
);
