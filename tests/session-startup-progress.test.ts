import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { providerSubagentPolicyContext } from '../packages/agent-host/src/subagent-policy.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import { MEMORY_PROMPT_MARKER } from '../packages/coordinator/src/memory-store.ts';
import {
  lifecycleSessionActivity,
  nativeSessionActivity,
} from '../packages/coordinator/src/session-activity.ts';

const execution = { skip: process.platform !== 'win32', timeout: 30000 };
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);
// Match only the synthetic user text, retaining the original input for the suffix assertion.
const fixtureExtensionSuffix = ManagedExtensions.prototype.prompt({
  schema_version: 1,
  context: { project_id: 'startup-fixture', session_id: 'startup-fixture',
    provider: 'claude', disabled_extension_ids: [] },
  extensions: [], bindings: [], denied_ids: [], snapshot_hash: 'sha256:' + '0'.repeat(64),
});
assert.ok(fixtureExtensionSuffix.startsWith('\n\n[Workstation-assigned extensions]\n[]\n'));

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, message: string) {
  const deadline = Date.now() + 12000;
  let last: T | undefined;
  while (Date.now() < deadline) {
    const value = await read();
    last = value;
    if (ready(value)) return value;
    await delay(25);
  }
  throw new Error('Startup progress fixture timed out: ' + message + '; last=' + JSON.stringify(last));
}

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-startup-progress-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const initializeRelease = path.join(directory, 'initialize-release');
  const finishRelease = path.join(directory, 'finish-release');
  const failInitialize = path.join(directory, 'fail-initialize');
  const logFile = path.join(directory, 'native-log.jsonl');
  const cli = path.join(directory, 'fake-startup-cli.mjs');
  await fs.writeFile(
    cli,
    `import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
const argv=process.argv.slice(2), nativeId=argv.includes('--resume')?argv[argv.indexOf('--resume')+1]:randomUUID();
const emit=value=>console.log(JSON.stringify(value));
const log=value=>fs.appendFileSync(${JSON.stringify(logFile)},JSON.stringify({pid:process.pid,...value})+'\\n');
const when=(file,cb)=>{const timer=setInterval(()=>{if(!fs.existsSync(file))return;clearInterval(timer);cb();},20);};
log({type:'boot'});
createInterface({input:process.stdin}).on('line',line=>{
 const input=JSON.parse(line);
 if(input.type==='control_request'){
  log({type:'initialize'});
  if(fs.existsSync(${JSON.stringify(failInitialize)})){process.exit(7);return;}
  when(${JSON.stringify(initializeRelease)},()=>emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}}));
  return;
 }
 if(input.type!=='user')return;
 const content=input.message.content;
 const prompt=typeof content==='string'?content:content.filter(block=>block.type==='text').map(block=>block.text).join('');
 const userPrompt=prompt.split('\\n\\n[Crossnode current-turn authorization]')[0].split('\\n\\n[Crossnode subagent policy]')[0];
 log({type:'prompt',prompt,userPrompt});
 emit({...input,session_id:nativeId});
 emit({type:'system',subtype:'init',session_id:nativeId});
 if(userPrompt==='wait')return;
 if(userPrompt==='late'){
  emit({type:'assistant',session_id:nativeId,message:{content:[{type:'text',text:'Visible reply'}]}});
  emit({method:'crossnode/runtimeProgress',params:{phase:'starting_cli'}});
  when(${JSON.stringify(finishRelease)},()=>emit({type:'result',subtype:'success',is_error:false,session_id:nativeId,uuid:randomUUID(),result:'Visible reply'}));
  return;
 }
 emit({type:'assistant',session_id:nativeId,message:{content:[{type:'text',text:'Reply: '+prompt}]}});
 emit({type:'result',subtype:'success',is_error:false,session_id:nativeId,uuid:randomUUID(),result:'Reply: '+prompt});
});
`,
  );
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  backend.sessions.prepareNode = async () =>
    backend.sessions.scheduler.sample('local', {
      received_at: new Date().toISOString(),
      available_bytes: 8 * 1024 ** 3,
      cpu_percent: 0,
    });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-startup-progress-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  await call('agent_profiles.create', {
    id: 'startup-agent',
    name: 'Synthetic startup Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [cli],
    model: 'synthetic',
    web_search: 'disabled',
  });
  const log = async (): Promise<Array<Record<string, any>>> =>
    (await fs.readFile(logFile, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return {
    ...fixture,
    host,
    backend,
    call,
    initializeRelease,
    finishRelease,
    failInitialize,
    log,
    create: (id: string) =>
      call('conversations.create', {
        id,
        project_id: fixture.config.workspace.id,
        agent_profile_id: 'startup-agent',
        expected_profile_revision: 1,
      }),
    async send(conversationId: string, id: string, text: string) {
      const conversation = await call('conversations.get', { conversation_id: conversationId });
      return call('conversations.send', {
        conversation_id: conversationId,
        expected_revision: conversation.revision,
        id,
        text,
        idempotency_key: id,
      });
    },
    read: (id: string) => call('sessions.get', { session_id: id }),
    events: (id: string) => call('sessions.events', { session_id: id, limit: 200 }),
    async finished(id: string) {
      return until(
        () => call('sessions.get', { session_id: id }),
        (session) => terminal.has(session.status) && !backend.sessions.live.has(id),
        'terminal state and cleanup',
      );
    },
  };
}

test('Lifecycle preserves detailed startup phases while cancellation and terminal facts take precedence', () => {
  for (const phase of [
    'queued',
    'connecting_node',
    'preparing_runtime',
    'starting_cli',
    'initializing_agent',
    'restoring_session',
    'submitting_message',
    'reusing_runtime',
  ] as const) {
    assert.equal(lifecycleSessionActivity('accepted', true, false, phase)?.phase, phase);
    assert.equal(lifecycleSessionActivity('preparing', true, false, phase)?.phase, phase);
    assert.equal(lifecycleSessionActivity('cancelling', true, false, phase)?.phase, 'cancelling');
    assert.equal(lifecycleSessionActivity('unknown', false, false, phase)?.phase, 'unknown');
    assert.equal(lifecycleSessionActivity('failed', false, false, phase)?.phase, 'failed');
    assert.equal(lifecycleSessionActivity('running', true, true, phase)?.phase, 'finishing');
  }
  assert.equal(lifecycleSessionActivity('preparing', true, false, 'thinking')?.phase, 'starting');
  assert.equal(
    nativeSessionActivity('claude', 'native.event', {
      method: 'crossnode/runtimeProgress',
      params: { phase: 'initializing_agent' },
    })?.phase,
    'initializing_agent',
  );
  assert.equal(
    nativeSessionActivity('claude', 'native.event', {
      method: 'crossnode/runtimeProgress',
      params: { phase: 'invented', secret: 'never shown' },
    }),
    undefined,
  );
  assert.equal(
    nativeSessionActivity('claude', 'native.event', { text: 'starting_cli' }),
    undefined,
  );
});

test(
  'Slow CLI initialization is visible through session reads and committed event subscriptions; warm turns skip startup',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('startup-chat');
    const observed: string[] = [];
    const stop = f.backend.sessions.subscribe('startup-first', () => {
      const event = f.backend.sessions.events('startup-first', 0, 200).at(-1);
      if (event?.kind === 'session.activity') observed.push(event.payload.phase);
    });
    t.after(stop);
    await f.send(conversation.id, 'startup-first', 'hello');
    const initializing = await until(
      () => f.read('startup-first'),
      (session) => session.runtime.activity.phase === 'initializing_agent',
      'slow CLI initialization is observable',
    );
    assert.equal(initializing.runtime.activity.source, 'lifecycle');
    assert.ok(Number.isFinite(Date.parse(initializing.runtime.activity.updated_at)));
    assert.equal(
      (await f.log()).filter((row) => row.type === 'prompt').length,
      0,
      'initialization never claims a submitted prompt',
    );
    await fs.writeFile(f.initializeRelease, 'ready');
    assert.equal((await f.finished('startup-first')).status, 'succeeded');
    const phases = (await f.events('startup-first'))
      .filter((event: any) => event.kind === 'session.activity')
      .map((event: any) => event.payload.phase);
    for (const phase of [
      'queued',
      'preparing_runtime',
      'starting_cli',
      'initializing_agent',
      'submitting_message',
      'waiting_model',
      'responding',
      'finishing',
    ]) {
      assert.ok(
        phases.includes(phase),
        'missing committed startup phase ' + phase + ': ' + phases.join(','),
      );
    }
    assert.ok(observed.includes('initializing_agent'));
    await f.send(conversation.id, 'startup-second', 'again');
    const settled = await f.finished('startup-second');
    assert.equal(settled.status, 'succeeded');
    assert.ok(Number.isFinite(Date.parse(settled.first_response_at)));
    const warmEvents = await f.events('startup-second');
    const receipts = warmEvents.filter((e:any)=>e.payload?.native?.startup_timing);
    assert.equal(receipts.length,1);
    assert.equal(receipts[0].payload.native.startup_timing.cli,'resident');
    const warm = warmEvents
      .filter((event: any) => event.kind === 'session.activity')
      .map((event: any) => event.payload.phase);
    assert.ok(warm.includes('reusing_runtime'));
    assert.ok(!warm.includes('starting_cli'));
    assert.ok(!warm.includes('initializing_agent'));
    const logs = await f.log();
    assert.equal(logs.filter((row) => row.type === 'boot').length, 1);
    assert.equal(
      new Set(logs.filter((row) => row.type === 'prompt').map((row) => row.pid)).size,
      1,
    );
  },
);

test(
  'A queued turn cannot claim CLI startup and cancelling it clears its startup status without a model call',
  execution,
  async (t) => {
    const f = await setup(t);
    const scheduler = f.backend.sessions.scheduler;
    scheduler.setLimit(scheduler.policy().revision, {
      max_active_tasks: 1,
    });
    const release = await scheduler.acquire(
      {
        id: 'synthetic-held-slot',
        project_id: f.config.workspace.id,
        node_id: 'local',
        provider: 'claude',
        runtime: 'separate-held-runtime',
      },
      new AbortController().signal,
    );
    t.after(release);
    const conversation = await f.create('queued-chat');
    await f.send(conversation.id, 'queued-turn', 'not submitted');
    const queued = await until(
      () => f.read('queued-turn'),
      (session) => session.scheduling?.state === 'queued',
      'real scheduler queue',
    );
    assert.equal(queued.runtime.activity.phase, 'queued');
    assert.equal((await f.log()).length, 0);
    await f.call('sessions.cancel', { session_id: 'queued-turn' });
    const done = await f.finished('queued-turn');
    assert.equal(done.status, 'cancelled');
    assert.equal(done.runtime.activity.phase, 'idle');
    assert.ok(
      !(await f.events('queued-turn')).some(
        (event: any) => event.kind === 'session.activity' && event.payload.phase === 'starting_cli',
      ),
    );
  },
);

test(
  'Cancelling slow initialization or initialization failure replaces the startup indicator with a terminal state',
  execution,
  async (t) => {
    const f = await setup(t);
    const cancelledChat = await f.create('cancel-startup-chat');
    await f.send(cancelledChat.id, 'cancel-initialize', 'not submitted');
    await until(
      () => f.read('cancel-initialize'),
      (session) => session.runtime.activity.phase === 'initializing_agent',
      'pending initializer',
    );
    await f.call('sessions.cancel', { session_id: 'cancel-initialize' });
    const cancelled = await f.finished('cancel-initialize');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.runtime.activity.phase, 'idle');
    assert.equal((await f.log()).filter((row) => row.type === 'prompt').length, 0);
    await fs.writeFile(f.failInitialize, 'fail');
    const failedChat = await f.create('fail-startup-chat');
    await f.send(failedChat.id, 'fail-initialize', 'not submitted');
    const failed = await f.finished('fail-initialize');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.runtime.activity.phase, 'failed');
    assert.equal(failed.result.model_started, false);
    assert.equal((await f.log()).filter((row) => row.type === 'prompt').length, 0);
  },
);

test(
  'Late startup notifications cannot replace a visible assistant response',
  execution,
  async (t) => {
    const f = await setup(t);
    await fs.writeFile(f.initializeRelease, 'ready');
    const conversation = await f.create('late-progress-chat');
    await f.send(conversation.id, 'late-progress-turn', 'late');
    const responding = await until(
      () => f.read('late-progress-turn'),
      (session) => session.runtime.activity.phase === 'responding',
      'assistant body',
    );
    assert.equal(responding.runtime.activity.source, 'native');
    const input = (await f.log()).find(row => row.type === 'prompt');
    assert.equal(input!.userPrompt, 'late');
    // A fresh session ends with exactly one memory block, after the policy and extension blocks.
    const [beforeMemory, memoryBlock, ...extraBlocks] = input!.prompt.split('\n\n' + MEMORY_PROMPT_MARKER + '\n');
    assert.ok(beforeMemory.endsWith(providerSubagentPolicyContext('claude') + fixtureExtensionSuffix));
    assert.match(memoryBlock, /^\(No entries yet\.\)\n[\s\S]*memory_upsert/);
    assert.equal(extraBlocks.length, 0);
    const events = await f.events('late-progress-turn');
    assert.ok(
      events.some(
        (event: any) =>
          event.payload?.native?.method === 'crossnode/runtimeProgress' &&
          event.payload.native.params.phase === 'starting_cli',
      ),
    );
    const phases = events
      .filter((event: any) => event.kind === 'session.activity')
      .map((event: any) => event.payload.phase);
    const responseIndex = phases.indexOf('responding');
    assert.ok(responseIndex >= 0);
    assert.ok(!phases.slice(responseIndex + 1).includes('starting_cli'));
    await fs.writeFile(f.finishRelease, 'finish');
    assert.equal((await f.finished('late-progress-turn')).status, 'succeeded');
  },
);

test(
  'Remote node preparation displays connecting before any SSH or Agent dispatch and is cancellable',
  execution,
  async (t) => {
    const f = await setup(t);
    f.backend.nodes.register({
      id: 'startup-remote',
      name: 'Synthetic remote',
      host: 'fixture.invalid',
      username: 'fixture',
      host_key_sha256: 'SHA256:' + 'a'.repeat(43),
      remote_root: '/tmp/crossnode-fixture',
      remote_claude: '/usr/bin/claude',
    });
    let preparations = 0;
    f.backend.sessions.prepareNode = async (_id, signal) => {
      preparations++;
      await new Promise<void>((_resolve, reject) => {
        const stop = () => reject(new Error('Synthetic preparation cancelled'));
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      });
    };
    const grant = await f.call('grants.issue', {
      project_id: f.config.workspace.id,
      session_id: 'connecting-turn',
      modes: ['read'],
    });
    f.backend.sessions.create(
      {
        id: 'connecting-turn',
        project_id: f.config.workspace.id,
        grant_id: grant.id,
        node_id: 'startup-remote',
        provider: 'claude',
        prompt: 'not submitted',
        idempotency_key: 'connecting-turn',
      },
      f.host,
    );
    const connecting = await until(
      () => f.read('connecting-turn'),
      (session) => session.runtime.activity.phase === 'connecting_node',
      'remote preparation',
    );
    assert.equal(connecting.status, 'accepted');
    assert.equal(preparations, 1);
    assert.equal(f.backend.nodes.live.size, 0);
    assert.equal((await f.log()).length, 0);
    await f.call('sessions.cancel', { session_id: 'connecting-turn' });
    const cancelled = await f.finished('connecting-turn');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.runtime.activity.phase, 'idle');
    assert.equal(cancelled.result.model_started, false);
  },
);
