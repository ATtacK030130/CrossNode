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
import { RuntimeBundleVersion } from '../packages/coordinator/src/runtime-bundle-version.ts';
import type { ConversationRuntimes } from '../packages/coordinator/src/conversation-runtimes.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { providerSubagentPolicyContext } from '../packages/agent-host/src/subagent-policy.ts';
import { ManagedExtensions } from '../packages/coordinator/src/extensions.ts';
import { MEMORY_PROMPT_MARKER } from '../packages/coordinator/src/memory-store.ts';

const execution = { skip: process.platform !== 'win32', timeout: 30000 };
const active = new Set(['accepted', 'preparing', 'running', 'cancelling']);
// Separate exactly the generated policy and empty extension suffix. Preserve
// the raw prompt for grant checks and every user message for replay checks.
const fixtureExtensionSuffix = ManagedExtensions.prototype.prompt(
  {
    schema_version: 1,
    context: {
      project_id: 'lifecycle-fixture', session_id: 'lifecycle-fixture',
      provider: 'claude', disabled_extension_ids: [],
    },
    extensions: [], bindings: [], denied_ids: [], snapshot_hash: 'sha256:' + '0'.repeat(64),
  },
);
assert.ok(fixtureExtensionSuffix.startsWith('\n\n[Workstation-assigned extensions]\n[]\n'));

test('Native permission refusal keeps its safe diagnostic and preserves the preceding context', execution, async t => {
  const f = await setup(t);
  const pool = f.backend.sessions.conversationRuntimes as any;
  const start = pool.start.bind(pool);
  let refuse = false;
  t.mock.method(pool, 'start', async (entry: any, ...args: any[]) => {
    const transport = await start(entry, ...args), write = transport.write.bind(transport);
    const receive = pool.receiver(entry);
    transport.write = async (name: string, bytes: string | Buffer, atomic: boolean, publish?: () => void) => {
      if (!atomic || !refuse) return write(name, bytes, atomic, publish);
      refuse = false;
      publish?.();
      const id = entry.active.id;
      const emit = (frame: Record<string, unknown>) => receive('stdout', Buffer.from(JSON.stringify({id, ...frame}) + '\n'));
      emit({type:'crossnode.runtime.accepted'});
      emit({type:'crossnode.runtime.event', event:{method:'crossnode/runtimeProgress', params:{phase:'configuring_permissions'}}});
      emit({type:'crossnode.runtime.event', event:{type:'crossnode.error', code:'PERSISTENT_RUNTIME_FAILED',
        diagnostic_version:1, provider:'claude', phase:'configuring_permissions',
        underlying_code:'NATIVE_PERMISSION_REJECTED', message:'PRIVATE_NATIVE_ERROR_CONTENT', stack:'PRIVATE_STACK'}});
      emit({type:'crossnode.runtime.done', status:'failed', model_started:false, reusable:true});
    };
    return transport;
  });
  const chat = await f.create('permission-refusal-context');
  const first = await f.send(chat.id, 'permission-context-first', 'first valid context');
  const prior = await f.finished(first.turn.session_id);
  assert.equal(prior.status, 'succeeded');
  assert.ok(prior.native_session_id);
  refuse = true;
  const second = await f.send(chat.id, 'permission-context-refused', 'must not reach the native model');
  const failed = await f.finished(second.turn.session_id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.result.model_started, false);
  assert.equal(failed.native_session_id, null);
  assert.equal(failed.result.error.code, 'NATIVE_PERMISSION_REJECTED');
  assert.equal(failed.result.error.underlying_code, 'NATIVE_PERMISSION_REJECTED');
  assert.equal(failed.result.error.phase, 'configuring_permissions');
  assert.match(failed.result.error.message, /原生权限/);
  assert.doesNotMatch(JSON.stringify(failed.result), /PRIVATE_NATIVE_ERROR_CONTENT|PRIVATE_STACK/);
  assert.deepEqual((await f.log()).filter(row => row.type === 'prompt').map(row => row.userPrompt), ['first valid context']);
  const events = await f.call('sessions.events', {session_id:failed.id});
  assert.ok(events.some((event:any) => event.kind === 'session.activity' && event.payload.phase === 'configuring_permissions'));
  const third = await f.send(chat.id, 'permission-context-continued', 'continue the original context');
  const continued = await f.finished(third.turn.session_id);
  assert.equal(continued.status, 'succeeded');
  assert.equal(continued.native_session_id, prior.native_session_id);
  assert.deepEqual((await f.log()).filter(row => row.type === 'prompt').map(row => row.userPrompt),
    ['first valid context', 'continue the original context']);
});

test('Cumulative native events above nine MiB complete while oversized individual frames are rejected', execution, async t => {
  const f = await setup(t);
  const pool = f.backend.sessions.conversationRuntimes as any;
  const start = pool.start.bind(pool);
  let oversized = false;
  let sentBytes = 0;
  t.mock.method(pool, 'start', async (entry: any, ...args: any[]) => {
    const transport = await start(entry, ...args), write = transport.write.bind(transport);
    const receive = pool.receiver(entry);
    transport.write = async (name: string, bytes: string | Buffer, atomic: boolean, publish?: () => void) => {
      if (!atomic) return write(name, bytes, atomic, publish);
      publish?.();
      const id = entry.active.id, nativeId = 'synthetic-long-output-native';
      const emit = (frame: Record<string, unknown>) => {
        const line = Buffer.from(JSON.stringify({id, ...frame}) + '\n');
        sentBytes += line.length;
        receive('stdout', line);
      };
      emit({type:'crossnode.runtime.accepted'});
      if (oversized) {
        // The worker framing limit is larger; this exercises Sessions.collect's own bound.
        emit({type:'crossnode.runtime.event', event:{type:'system', subtype:'synthetic_progress', text:'x'.repeat(2 * 1024 * 1024)}});
        return;
      }
      emit({type:'crossnode.runtime.event', event:{type:'system', subtype:'init', session_id:nativeId}});
      for (let index = 0; index < 80; index++) {
        emit({type:'crossnode.runtime.event', event:{type:'system', subtype:'synthetic_progress', index, text:'x'.repeat(128 * 1024)}});
        if (entry.active?.signal.aborted) break;
      }
      if (entry.active?.signal.aborted) return;
      emit({type:'crossnode.runtime.event', event:{type:'result', subtype:'success', is_error:false, session_id:nativeId, result:'Complete.'}});
      emit({type:'crossnode.runtime.done', status:'completed', model_started:true, reusable:true});
    };
    return transport;
  });
  const chat = await f.create('long-native-output');
  const first = await f.send(chat.id, 'long-native-output-valid', 'synthetic long output');
  const completed = await f.finished(first.turn.session_id);
  assert.ok(sentBytes > 9 * 1024 * 1024);
  assert.equal(completed.status, 'succeeded');
  assert.equal(completed.result.stop_reason, null);
  const events = await f.call('sessions.events', {session_id:completed.id, limit:200});
  assert.equal(events.filter((event:any) => event.payload.native?.subtype === 'synthetic_progress').length, 80);
  oversized = true;
  const second = await f.send(chat.id, 'long-native-output-oversized', 'synthetic oversized frame');
  const rejected = await f.finished(second.turn.session_id);
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.result.stop_reason, 'output_frame_limit');
  assert.ok(!(await f.call('sessions.events', {session_id:rejected.id, limit:200}))
    .some((event:any) => event.payload.native?.subtype === 'synthetic_progress'));
  assert.equal((await f.log()).filter(row => row.type === 'prompt').length, 0, 'injected worker events never launch a model');
});

test('Rejected inbox and pre-publication failures preserve the last native context without replay', execution, async t => {
  const f = await setup(t);
  const pool = f.backend.sessions.conversationRuntimes as any;
  const original = pool.start.bind(pool);
  let fault: 'prepare'|'prepare-cleanup'|'read'|null = null;
  let cleanupFailure = false;
  const drop = pool.drop.bind(pool);
  t.mock.method(pool,'drop',async (...args:any[])=>{
    await drop(...args);
    if(cleanupFailure){cleanupFailure=false;throw new Error('Synthetic cleanup failure');}
  });
  t.mock.method(pool, 'start', async (entry: any, ...args: any[]) => {
    const transport = await original(entry, ...args), write = transport.write.bind(transport);
    const receive = pool.receiver(entry);
    transport.write = async (name: string, bytes: string|Buffer, atomic: boolean, beforePublish?:()=>void) => {
      if (atomic && fault) {
        const mode = fault; fault = null;
        if (mode !== 'read') {
          cleanupFailure = mode === 'prepare-cleanup';
          throw new CrossnodeError('RUNTIME_FILE_PREPARATION_FAILED','Synthetic ownership failure.');
        }
        beforePublish?.();
        receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.error',code:'RUNTIME_COMMAND_UNREADABLE',
          phase:'reading_command',model_started:false,cause_code:'EACCES',message:'PRIVATE_PAYLOAD'})+'\n'));
        return;
      }
      return write(name,bytes,atomic,beforePublish);
    };
    return transport;
  });
  const chat = await f.create('reject-inbox');
  const first = await f.send(chat.id,'inbox-first','first valid message');
  const prior = await f.finished(first.turn.session_id);
  assert.equal(prior.status,'succeeded');
  let promptCount=1;
  for(const mode of ['prepare','prepare-cleanup','read'] as const) {
    fault = mode;
    const broken = await f.send(chat.id,'inbox-'+mode,'must never reach model');
    const failure = await f.finished(broken.turn.session_id);
    assert.equal(failure.status,'failed');
    assert.equal(failure.native_session_id,null);
    assert.equal(failure.result.model_started,false);
    assert.equal(failure.result.error.code,mode==='read'?'RUNTIME_COMMAND_UNREADABLE':'RUNTIME_FILE_PREPARATION_FAILED');
    if(mode==='prepare-cleanup') assert.equal(failure.result.cleanup_unconfirmed,true);
    if(mode==='read') assert.equal(failure.result.error.underlying_code,'EACCES');
    assert.equal(JSON.stringify(failure).includes('PRIVATE_PAYLOAD'),false);
    assert.equal((await f.get(chat.id)).status,'failed');
    assert.equal((await f.log()).filter(r=>r.type==='prompt').length,promptCount);
    const next = await f.send(chat.id,'inbox-next-'+mode,'continue after '+mode);
    const continued = await f.finished(next.turn.session_id);
    assert.equal(continued.status,'succeeded',JSON.stringify({mode,error:continued.result?.error}));
    assert.equal(continued.native_session_id,prior.native_session_id);
    promptCount++;
  }
  assert.deepEqual((await f.log()).filter(r=>r.type==='prompt').map(r=>r.userPrompt),
    ['first valid message','continue after prepare','continue after prepare-cleanup','continue after read']);
});

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string, diagnostics?: () => unknown) {
  let observed: T | undefined;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const value = await read();
    observed = value;
    if (ready(value)) return value;
    await delay(30);
  }
  throw new Error('Synthetic resident-runtime condition timed out: ' + label + '; last=' + JSON.stringify(observed) + '; scheduler=' + JSON.stringify(diagnostics?.()));
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function setup(t: TestContext, options: { nativeInterrupt?: boolean; holdInterruptReceipt?: boolean } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-runtime-lifecycle-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const logFile = path.join(directory, 'native-rpc.jsonl');
  const releaseFile = path.join(directory, 'release-held-turn');
  const cli = path.join(directory, 'synthetic-cli.mjs');
  await fs.writeFile(
    cli,
    `import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
const argv=process.argv.slice(2),nativeId=argv.includes('--resume')?argv[argv.indexOf('--resume')+1]:randomUUID();
let selectedModel=argv.includes('--model')?argv[argv.indexOf('--model')+1]:null;
let selectedEffort=argv.includes('--effort')?argv[argv.indexOf('--effort')+1]:null;
// Startup account diagnostics and model discovery use the same executable
// without a user turn. Keep all receipts auditable and count only chat CLIs.
const role=argv[0]==='auth'&&argv[1]==='status'?'auth':argv.includes('--print')&&argv.includes('--tools')&&argv[argv.indexOf('--tools')+1]===''&&argv[argv.indexOf('--mcp-config')+1]===JSON.stringify({mcpServers:{}})?'catalog':'conversation';
let currentInput;
const interruptCapabilities=${JSON.stringify(options.nativeInterrupt ? ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] : [])};
const emit=value=>console.log(JSON.stringify(value));
const log=value=>fs.appendFileSync(${JSON.stringify(logFile)},JSON.stringify({pid:process.pid,argv,nativeId,role,...value})+'\\n');
log({type:'boot'});
createInterface({input:process.stdin}).on('line',line=>{
 const input=JSON.parse(line);
 if(input.type==='control_request'){
  log({type:input.request?.subtype==='initialize'?'initialize':'control',request:input.request});
  if(input.request?.subtype==='interrupt'&&interruptCapabilities.length){
   const interrupted=currentInput;
   const finish=()=>{
    emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{still_queued:[],cancelled:[]}}});
    emit({type:'command_lifecycle',session_id:nativeId,command_uuid:interrupted,state:'cancelled'});
    emit({type:'result',subtype:'error_during_execution',is_error:true,session_id:nativeId,uuid:randomUUID(),user_message_uuid:interrupted,user_message_uuids:[interrupted],queued_turn_count:0});
   };
   if(${JSON.stringify(options.holdInterruptReceipt ?? false)}){
    const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(timer);finish();}},20);
   }else finish();
   return;
  }
  if(input.request?.subtype==='apply_flag_settings'){
   if(input.request.settings?.model!==undefined)selectedModel=input.request.settings.model;
   if(input.request.settings?.effortLevel!==undefined)selectedEffort=input.request.settings.effortLevel;
  }
  emit({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:input.request?.subtype==='initialize'?{capabilities:interruptCapabilities}:{}}});
  return;
 }
 if(input.type!=='user')return;
 currentInput=input.uuid;
 const content=input.message.content;
 const prompt=typeof content==='string'?content:content.filter(block=>block.type==='text').map(block=>block.text).join('');
 const extensionSuffix=${JSON.stringify(providerSubagentPolicyContext('claude','balanced') + fixtureExtensionSuffix)};
 const withoutMemory=prompt.split(${JSON.stringify('\n\n' + MEMORY_PROMPT_MARKER + '\n')})[0];
  const userPrompt=withoutMemory.endsWith(extensionSuffix)?withoutMemory.slice(0,-extensionSuffix.length):withoutMemory;
 log({type:'prompt',prompt,userPrompt,uuid:input.uuid,selectedModel,selectedEffort});
 emit({...input,session_id:nativeId});
 emit({type:'system',subtype:'init',session_id:nativeId});
 if(userPrompt.startsWith('wait'))return;
 const complete=()=>{
 const text='Reply: '+userPrompt;
 emit({type:'assistant',session_id:nativeId,message:{content:[{type:'text',text}]}});
 emit({type:'result',subtype:'success',is_error:false,session_id:nativeId,uuid:randomUUID(),result:text});
 };
 if(userPrompt==='hold until component update'){
   const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(timer);complete();}},30);
 }else complete();
});
`,
  );
  const backendOptions = { connectionServiceDirectory: path.join(directory, 'service') };
  let backend = new Backend(host, backendOptions);
  const fixtureResources = () => {
    const scheduler = backend.sessions.scheduler;
    const sample = scheduler.sample.bind(scheduler);
    // Lifecycle semantics must not depend on the developer machine's free memory.
    // Preserve real scheduler admission; pressure policy has its own suite.
    scheduler.sample = (nodeId, value) => sample(nodeId, {
      ...value, cpu_percent: 0, available_bytes: 16 * 1024 ** 3,
    });
  };
  fixtureResources();
  let backendClosed = false;
  t.after(async () => {
    if (!backendClosed) await backend.close();
    await host.close();
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-runtime-lifecycle-'));
    await fs.rm(directory, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown> = {}) =>
    (
      (await backend.invoke({
        api_version: '1',
        request_id: randomUUID(),
        method,
        params,
      })) as { data: any }
    ).data;
  const profile = {
    id: 'resident-test-agent',
    name: 'Synthetic resident test Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [cli],
    model: 'synthetic-model-a',
    web_search: 'disabled',
  };
  await call('agent_profiles.create', profile);
  const get = (id: string) => call('conversations.get', { conversation_id: id });
  const log = async (): Promise<Array<Record<string, any>>> => {
    const text = await fs.readFile(logFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((row) => row.role === 'conversation');
  };
  return {
    ...fixture,
    host,
    profile,
    call,
    get,
    log,
    releaseHeldTurn: () => fs.writeFile(releaseFile, 'complete'),
    get backend() {
      return backend;
    },
    create: (id: string) =>
      call('conversations.create', {
        id,
        project_id: fixture.config.workspace.id,
        agent_profile_id: profile.id,
        expected_profile_revision: 1,
      }),
    async send(conversationId: string, id: string, text: string, extra = {}) {
      return call('conversations.send', {
        conversation_id: conversationId,
        id,
        expected_revision: (await get(conversationId)).revision,
        text,
        idempotency_key: id + '-once',
        ...extra,
      });
    },
    async finished(id: string) {
      return until(
        () => call('sessions.get', { session_id: id }),
        (session) => !active.has(session.status) && !backend.sessions.live.has(id),
        'turn completion and scoped cleanup',
        () => backend.sessions.scheduler.status(),
      );
    },
    async started(id: string) {
      return until(
        () => call('sessions.events', { session_id: id }),
        (events) => events.some((event: any) => event.kind === 'session.started'),
        'native input accepted',
        () => backend.sessions.scheduler.status(),
      );
    },
    async closeBackend() {
      if (!backendClosed) await backend.close();
      backendClosed = true;
    },
    async reopen() {
      if (!backendClosed) await backend.close();
      backend = new Backend(host, backendOptions);
      fixtureResources();
      backendClosed = false;
    },
  };
}

test(
  'Conversation turns reuse one live native process while grants and execution evidence stay independent',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('resident-one-conversation');
    const first = await f.send(conversation.id, 'resident-first', 'first message');
    const completedFirst = await f.finished(first.turn.session_id);
    assert.equal(completedFirst.status, 'succeeded');
    const firstLog = await f.log();
    const pid = firstLog.find((row) => row.type === 'boot')!.pid;
    assert.equal(processAlive(pid), true, 'a settled turn retains its owned native runtime');
    const second = await f.send(conversation.id, 'resident-second', 'second message');
    const completedSecond = await f.finished(second.turn.session_id);
    assert.equal(completedSecond.status, 'succeeded');
    assert.equal(completedSecond.native_session_id, completedFirst.native_session_id);
    assert.notEqual(completedSecond.id, completedFirst.id);
    assert.notEqual(completedSecond.grant_id, completedFirst.grant_id);
    assert.equal(f.host.store.revoked(completedFirst.grant_id), true);
    assert.equal(f.host.store.revoked(completedSecond.grant_id), true);
    const log = await f.log();
    assert.equal(log.filter((row) => row.type === 'boot').length, 1);
    assert.equal(log.filter((row) => row.type === 'initialize').length, 1);
    assert.deepEqual(
      log.filter((row) => row.type === 'prompt').map((row) => row.userPrompt),
      ['first message', 'second message'],
    );
    const events = await f.call('sessions.events', { session_id: completedSecond.id });
    assert.ok(
      events.some((event: any) => event.kind === 'runtime.reused' && event.payload.reused === true),
    );
    const messages = await f.call('conversations.messages', { conversation_id: conversation.id });
    assert.deepEqual(
      messages.map((row: any) => row.assistant_text),
      ['Reply: first message', 'Reply: second message'],
    );
  },
);

test(
  'Separate conversations never share native identities, prompts or CLI processes',
  execution,
  async (t) => {
    const f = await setup(t);
    const a = await f.create('resident-isolated-a');
    const b = await f.create('resident-isolated-b');
    const first = await f.send(a.id, 'resident-isolated-a-turn', 'alpha only');
    const firstSession = await f.finished(first.turn.session_id);
    const second = await f.send(b.id, 'resident-isolated-b-turn', 'beta only');
    const secondSession = await f.finished(second.turn.session_id);
    const again = await f.send(a.id, 'resident-isolated-a-next', 'alpha again');
    await f.finished(again.turn.session_id);
    const log = await f.log();
    const prompts = log.filter((row) => row.type === 'prompt');
    assert.equal(log.filter((row) => row.type === 'boot').length, 2);
    assert.notEqual(firstSession.native_session_id, secondSession.native_session_id);
    assert.equal(prompts[0].pid, prompts[2].pid);
    assert.notEqual(prompts[0].pid, prompts[1].pid);
    const bMessages = await f.call('conversations.messages', { conversation_id: b.id });
    assert.deepEqual(
      bMessages.map((row: any) => row.assistant_text),
      ['Reply: beta only'],
    );
  },
);

test(
  'Changing a Claude conversation model and effort reconfigures one live CLI with the same native context',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('resident-model-change');
    const first = await f.send(conversation.id, 'resident-model-first', 'old model');
    const old = await f.finished(first.turn.session_id);
    const oldPid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    await f.call('conversations.update', {
      conversation_id: conversation.id,
      expected_revision: (await f.get(conversation.id)).revision,
      runtime_options: { model: 'synthetic-model-b', reasoning_effort: 'high' },
    });
    const next = await f.send(conversation.id, 'resident-model-next', 'new model');
    const completed = await f.finished(next.turn.session_id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.native_session_id, old.native_session_id);
    assert.equal(processAlive(oldPid), true);
    const boot = (await f.log()).filter((row) => row.type === 'boot');
    assert.equal(boot.length, 1);
    const prompts = (await f.log()).filter(row => row.type === 'prompt');
    assert.equal(prompts[1].pid, oldPid);
    assert.equal(prompts[1].selectedModel, 'synthetic-model-b');
    assert.equal(prompts[1].selectedEffort, 'high');
    assert.notEqual(completed.grant_id, old.grant_id);
    assert.equal(f.host.store.revoked(old.grant_id), true);
    assert.equal(f.host.store.revoked(completed.grant_id), true);
    assert.equal(
      (await f.call('agent_profiles.get', { id: f.profile.id })).model,
      'synthetic-model-a',
    );
  },
);

test(
  'Explicit new context replaces a resident process without resuming its previous native identity',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('resident-new-context');
    const first = await f.send(conversation.id, 'resident-old-context-turn', 'old context');
    const old = await f.finished(first.turn.session_id);
    const oldPid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    const next = await f.send(conversation.id, 'resident-new-context-turn', 'fresh context', {
      new_context: true,
    });
    const current = await f.finished(next.turn.session_id);
    assert.equal(current.status, 'succeeded');
    assert.notEqual(current.native_session_id, old.native_session_id);
    assert.equal(processAlive(oldPid), false);
    const boots = (await f.log()).filter((row) => row.type === 'boot');
    assert.equal(boots.length, 2);
    assert.equal(boots[1].argv.includes('--resume'), false);
  },
);

test(
  'Cancelling a turn reaps its CLI and a later explicit message resumes without replaying cancelled input',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('resident-cancellation');
    const running = await f.send(conversation.id, 'resident-cancel-turn', 'wait for cancellation');
    await f.started(running.turn.session_id);
    const oldPid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    await f.call('conversations.cancel', { conversation_id: conversation.id });
    const cancelled = await f.finished(running.turn.session_id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(processAlive(oldPid), false);
    assert.equal(f.host.store.revoked(cancelled.grant_id), true);
    await delay(150);
    assert.equal((await f.log()).filter((row) => row.type === 'prompt').length, 1);
    const next = await f.send(conversation.id, 'resident-cancel-next', 'continue explicitly');
    const completed = await f.finished(next.turn.session_id);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.native_session_id, cancelled.native_session_id);
    const prompts = (await f.log()).filter((row) => row.type === 'prompt');
    assert.equal(prompts.length, 2);
    assert.notEqual(prompts[0].pid, prompts[1].pid);
    assert.equal(prompts[1].userPrompt, 'continue explicitly');
  },
);

test('Native stop revokes the current grant immediately and retains the exact CLI/context for explicit continuation', execution, async t => {
  const f = await setup(t, {nativeInterrupt:true, holdInterruptReceipt:true});
  const chat = await f.create('resident-native-interrupt');
  const first = await f.send(chat.id, 'native-stop-first', 'establish context');
  const prior = await f.finished(first.turn.session_id);
  const waiting = await f.send(chat.id, 'native-stop-current', 'wait for native interrupt');
  await until(async () => f.backend.sessions.conversationRuntimes.canInterruptSession(waiting.turn.session_id), Boolean, 'owned native input anchor');
  const pid = (await f.log()).find(row => row.type === 'boot')!.pid;
  const current = await f.call('sessions.get', {session_id:waiting.turn.session_id});
  assert.equal(f.host.store.revoked(current.grant_id), false);
  await f.call('sessions.cancel', {session_id:current.id});
  assert.equal(f.host.store.revoked(current.grant_id), true);
  assert.equal((await f.call('sessions.get', {session_id:current.id})).status, 'cancelling');
  assert.equal(processAlive(pid), true);
  await f.call('sessions.cancel', {session_id:current.id});
  await until(async () => (await f.log()).filter(row => row.request?.subtype === 'interrupt').length, count => count === 1, 'one native interrupt request');
  assert.equal((await f.log()).find(row => row.request?.subtype === 'interrupt')!.request.cancel_queued, true);
  await f.releaseHeldTurn();
  const stopped = await f.finished(current.id);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.native_session_id, prior.native_session_id);
  assert.equal(processAlive(pid), true);
  assert.equal((await f.log()).filter(row => row.type === 'prompt').length, 2, 'stopping never resubmits input');
  const next = await f.send(chat.id, 'native-stop-next', 'continue explicitly');
  const continued = await f.finished(next.turn.session_id);
  assert.equal(continued.status, 'succeeded');
  assert.equal(continued.native_session_id, stopped.native_session_id);
  assert.notEqual(continued.grant_id, stopped.grant_id);
  assert.equal((await f.log()).filter(row => row.type === 'boot').length, 1);
  assert.deepEqual((await f.log()).filter(row => row.type === 'prompt').map(row => row.userPrompt),
    ['establish context', 'wait for native interrupt', 'continue explicitly']);
  assert.ok((await f.log()).filter(row => row.type === 'prompt').every(row => row.pid === pid));
});

for (const owner of ['backend', 'host'] as const) {
  test(`Explicit ${owner} shutdown still reaps a native-interrupt-capable CLI`, execution, async t => {
    const f = await setup(t, {nativeInterrupt:true});
    const chat = await f.create('native-stop-owner-' + owner);
    const waiting = await f.send(chat.id, 'native-stop-owner-turn-' + owner, 'wait for owner shutdown');
    await until(async () => f.backend.sessions.conversationRuntimes.canInterruptSession(waiting.turn.session_id), Boolean, 'owned native input anchor');
    const pid = (await f.log()).find(row => row.type === 'boot')!.pid;
    if (owner === 'backend') await f.closeBackend(); else await f.host.close();
    assert.equal(processAlive(pid), false);
    assert.equal((await f.log()).filter(row => row.request?.subtype === 'interrupt').length, 0);
    assert.equal((await f.log()).filter(row => row.type === 'prompt').length, 1);
  });
}

test('The public conversation Stop endpoint opts into native interruption and preserves residency', execution, async t => {
  const f = await setup(t, {nativeInterrupt:true});
  const chat = await f.create('conversation-stop-opt-in');
  const waiting = await f.send(chat.id, 'conversation-stop-opt-in-turn', 'wait for conversation Stop');
  await until(async () => f.backend.sessions.conversationRuntimes.canInterruptSession(waiting.turn.session_id), Boolean, 'owned native input anchor');
  const pid = (await f.log()).find(row => row.type === 'boot')!.pid;
  await f.call('conversations.cancel', {conversation_id:chat.id});
  const stopped = await f.finished(waiting.turn.session_id);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(f.host.store.revoked(stopped.grant_id), true);
  assert.equal(processAlive(pid), true);
  assert.equal((await f.log()).filter(row => row.request?.subtype === 'interrupt').length, 1);
  const next = await f.send(chat.id, 'conversation-stop-opt-in-next', 'continue after explicit Stop');
  const continued = await f.finished(next.turn.session_id);
  assert.equal(continued.native_session_id, stopped.native_session_id);
  assert.equal((await f.log()).filter(row => row.type === 'boot').length, 1);
});

test('An internal cancellation never inherits the public Stop retention policy', execution, async t => {
  const f = await setup(t, {nativeInterrupt:true});
  const chat = await f.create('internal-cancel-hard');
  const waiting = await f.send(chat.id, 'internal-cancel-hard-turn', 'wait for internal cancellation');
  await until(async () => f.backend.sessions.conversationRuntimes.canInterruptSession(waiting.turn.session_id), Boolean, 'owned native input anchor');
  const pid = (await f.log()).find(row => row.type === 'boot')!.pid;
  await f.backend.sessions.cancel(waiting.turn.session_id);
  const stopped = await f.finished(waiting.turn.session_id);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(processAlive(pid), false);
  assert.equal((await f.log()).filter(row => row.request?.subtype === 'interrupt').length, 0);
});

test('A permission change is rejected while a turn is running or stopping and applies once idle', execution, async t => {
  const f = await setup(t, {nativeInterrupt:true, holdInterruptReceipt:true});
  const chat = await f.create('permission-during-native-stop');
  const waiting = await f.send(chat.id, 'permission-during-native-stop-turn', 'wait for permission change');
  await until(async () => f.backend.sessions.conversationRuntimes.canInterruptSession(waiting.turn.session_id), Boolean, 'owned native input anchor');
  const pid = (await f.log()).find(row => row.type === 'boot')!.pid;
  const running = await f.get(chat.id), ttl = running.settings.authorization.ttl_seconds - 60;
  await assert.rejects(
    f.call('conversations.update', {conversation_id:chat.id, expected_revision:running.revision,
      settings:{...running.settings,authorization:{...running.settings.authorization,ttl_seconds:ttl}}}),
    {code:'CONVERSATION_BUSY'},
  );
  await f.call('sessions.cancel', {session_id:waiting.turn.session_id});
  await until(async () => (await f.log()).filter(row => row.request?.subtype === 'interrupt').length, count => count === 1, 'native interruption held');
  assert.equal(processAlive(pid), true);
  const current = await f.get(chat.id);
  await assert.rejects(
    f.call('conversations.update', {conversation_id:chat.id, expected_revision:current.revision,
      settings:{...current.settings,authorization:{...current.settings.authorization,ttl_seconds:ttl}}}),
    {code:'CONVERSATION_BUSY'},
  );
  assert.equal(processAlive(pid), true, 'rejected permission change does not tear down the active process');
  await f.backend.sessions.cancel(waiting.turn.session_id, 'session_cancelled', {nativeInterrupt:false});
  const stopped = await f.finished(waiting.turn.session_id);
  assert.equal(stopped.status, 'cancelled');
  const idle = await f.get(chat.id);
  await f.call('conversations.update', {conversation_id:chat.id, expected_revision:idle.revision,
    settings:{...idle.settings,authorization:{...idle.settings.authorization,ttl_seconds:ttl}}});
  assert.equal(f.host.store.revoked(stopped.grant_id), true);
  assert.equal((await f.get(chat.id)).settings.authorization.ttl_seconds, ttl);
  assert.equal((await f.log()).filter(row => row.type === 'prompt').length, 1);
  const next = await f.send(chat.id, 'permission-during-native-stop-next', 'continue under changed authority');
  const continued = await f.finished(next.turn.session_id);
  assert.equal(continued.native_session_id, stopped.native_session_id);
});

test('Explicit owner grant revocation upgrades a pending native Stop to owned process shutdown', execution, async t => {
  const f = await setup(t, {nativeInterrupt:true, holdInterruptReceipt:true});
  const chat = await f.create('owner-revoke-pending-stop');
  const waiting = await f.send(chat.id, 'owner-revoke-pending-stop-turn', 'wait for owner revocation');
  await until(async () => f.backend.sessions.conversationRuntimes.canInterruptSession(waiting.turn.session_id), Boolean, 'owned native input anchor');
  const pid = (await f.log()).find(row => row.type === 'boot')!.pid;
  const original = await f.call('sessions.get', {session_id:waiting.turn.session_id});
  const live = f.backend.sessions.live.get(original.id)!;
  await f.call('sessions.cancel', {session_id:original.id});
  await until(async () => (await f.log()).filter(row => row.request?.subtype === 'interrupt').length, count => count === 1, 'native interruption held');
  assert.equal(live.queueAbort.signal.aborted, false, 'the user Stop is still waiting for its native receipt');
  assert.equal(processAlive(pid), true);
  await f.call('grants.revoke', {project_id:f.config.workspace.id, grant_id:original.grant_id});
  assert.equal(live.queueAbort.signal.aborted, true, 'owner revocation immediately switches to hard cancellation');
  const stopped = await f.finished(original.id);
  assert.equal(stopped.status, 'cancelled');
  assert.equal(f.host.store.revoked(original.grant_id), true);
  assert.equal(processAlive(pid), false);
  assert.equal((await f.log()).filter(row => row.type === 'prompt').length, 1);
  assert.equal((await f.log()).filter(row => row.request?.subtype === 'interrupt').length, 1);
});

test(
  'Closing and reopening the backend reaps idle runtimes and restores native context only on explicit send',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('resident-owner-restart');
    const first = await f.send(conversation.id, 'resident-before-restart', 'before restart');
    const completedFirst = await f.finished(first.turn.session_id);
    const oldPid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    assert.equal(processAlive(oldPid), true, 'the idle CLI remains owned until backend shutdown');
    await f.closeBackend();
    assert.equal(processAlive(oldPid), false);
    await f.reopen();
    await delay(120);
    assert.equal((await f.log()).filter((row) => row.type === 'prompt').length, 1);
    assert.equal((await f.get(conversation.id)).turn_count, 1);
    const next = await f.send(conversation.id, 'resident-after-restart', 'after restart');
    const completedNext = await f.finished(next.turn.session_id);
    assert.equal(completedNext.status, 'succeeded');
    assert.equal(completedNext.native_session_id, completedFirst.native_session_id);
    const boots = (await f.log()).filter((row) => row.type === 'boot');
    assert.equal(boots.length, 2);
    assert.notEqual(boots[0].pid, boots[1].pid);
    assert.equal(
      boots[1].argv[boots[1].argv.indexOf('--resume') + 1],
      completedFirst.native_session_id,
    );
  },
);

test(
  'Backend shutdown terminates an active resident turn and does not automatically submit it again',
  execution,
  async (t) => {
    const f = await setup(t);
    const conversation = await f.create('resident-active-shutdown');
    const running = await f.send(conversation.id, 'resident-shutdown-turn', 'wait for shutdown');
    await f.started(running.turn.session_id);
    const pid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    await f.closeBackend();
    assert.equal(processAlive(pid), false);
    await f.reopen();
    const session = await f.call('sessions.get', { session_id: running.turn.session_id });
    assert.ok(!active.has(session.status));
    assert.equal(f.host.store.revoked(session.grant_id), true);
    await delay(150);
    assert.equal((await f.log()).filter((row) => row.type === 'prompt').length, 1);
    assert.equal((await f.call('sessions.list')).length, 1);
  },
);

test(
  'A tool bundle upgrade replaces only the idle runtime and resumes without replaying earlier input',
  execution,
  async (t) => {
    let version = 'fixture-catalog-v1';
    t.mock.method(RuntimeBundleVersion.prototype, 'identity', async () => version);
    const f = await setup(t);
    const chat = await f.create('catalog-upgrade');
    const first = await f.send(chat.id, 'catalog-first', 'before tool upgrade');
    const prior = await f.finished(first.turn.session_id);
    const oldPid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    version = 'fixture-catalog-v2';
    assert.equal(
      processAlive(oldPid),
      true,
      'an asset update alone must not interrupt or submit work',
    );
    const second = await f.send(chat.id, 'catalog-next', 'after tool upgrade');
    const next = await f.finished(second.turn.session_id);
    assert.equal(next.status, 'succeeded');
    assert.equal(next.native_session_id, prior.native_session_id);
    const log = await f.log(),
      boots = log.filter((row) => row.type === 'boot');
    assert.equal(boots.length, 2);
    assert.notEqual(boots[0].pid, boots[1].pid);
    assert.equal(processAlive(oldPid), false);
    assert.equal(boots[1].argv[boots[1].argv.indexOf('--resume') + 1], prior.native_session_id);
    assert.deepEqual(
      log.filter((row) => row.type === 'prompt').map((row) => row.userPrompt),
      ['before tool upgrade', 'after tool upgrade'],
    );
  },
);

test(
  'A changed tool catalog cannot evict an active runtime or dispatch a concurrent replacement',
  execution,
  async (t) => {
    let version = 'fixture-catalog-v1';
    t.mock.method(RuntimeBundleVersion.prototype, 'identity', async () => version);
    const f = await setup(t);
    const pool = f.backend.sessions.conversationRuntimes;
    const original = pool.run.bind(pool);
    let captured: Parameters<ConversationRuntimes['run']>[0] | undefined;
    t.mock.method(pool, 'run', async (options: Parameters<ConversationRuntimes['run']>[0]) => {
      captured = options;
      try { return await original(options); }
      catch (error) { t.diagnostic(error instanceof Error ? error.stack ?? error.message : String(error)); throw error; }
    });
    const chat = await f.create('catalog-active');
    const first = await f.send(chat.id, 'catalog-running', 'wait through upgrade');
    await f.started(first.turn.session_id);
    const pid = (await f.log()).find((row) => row.type === 'boot')!.pid;
    version = 'fixture-catalog-v2';
    assert.ok(captured);
    await assert.rejects(
      original({
        ...captured,
        args: { ...captured.args, id: 'forbidden-replacement' },
        prompt: 'must not be sent',
      }),
      { code: 'BUSY' },
    );
    assert.equal(processAlive(pid), true);
    assert.equal(
      (await f.call('sessions.get', { session_id: first.turn.session_id })).status,
      'running',
    );
    assert.equal((await f.log()).filter((row) => row.type === 'prompt').length, 1);
    await f.call('conversations.cancel', { conversation_id: chat.id });
    assert.equal((await f.finished(first.turn.session_id)).status, 'cancelled');
  },
);

test('An active turn completes on its original runtime after an update and the next turn resumes once on the new runtime', execution, async t => {
  let version = 'fixture-active-v1';
  t.mock.method(RuntimeBundleVersion.prototype, 'identity', async () => version);
  const f = await setup(t);
  const chat = await f.create('active-update-natural-finish');
  const first = await f.send(chat.id, 'active-update-first', 'hold until component update');
  await f.started(first.turn.session_id);
  const firstBoot = (await f.log()).find(row => row.type === 'boot')!;
  version = 'fixture-active-v2';
  const during = await f.get(chat.id);
  assert.equal(during.turn_count, 1);
  assert.equal((await f.call('sessions.get', { session_id: first.turn.session_id })).status, 'running');
  assert.equal(processAlive(firstBoot.pid), true);
  assert.equal((await f.log()).filter(row => row.type === 'boot').length, 1);
  await f.releaseHeldTurn();
  const completedFirst = await f.finished(first.turn.session_id);
  assert.equal(completedFirst.status, 'succeeded');
  assert.equal(completedFirst.native_session_id, firstBoot.nativeId);
  assert.equal(processAlive(firstBoot.pid), true, 'completion leaves the original worker idle until the next send');
  const second = await f.send(chat.id, 'active-update-second', 'continue after completed update');
  const completedSecond = await f.finished(second.turn.session_id);
  assert.equal(completedSecond.status, 'succeeded');
  assert.equal(completedSecond.native_session_id, completedFirst.native_session_id);
  const rows = await f.log(), boots = rows.filter(row => row.type === 'boot');
  assert.equal(boots.length, 2);
  assert.notEqual(boots[1].pid, firstBoot.pid);
  assert.equal(processAlive(firstBoot.pid), false);
  assert.equal(boots[1].argv[boots[1].argv.indexOf('--resume') + 1], completedFirst.native_session_id);
  assert.deepEqual(rows.filter(row => row.type === 'prompt').map(row => row.userPrompt),
    ['hold until component update', 'continue after completed update']);
});

/** Eight older idle processes, so the next chat to finish is one over the allowance. */
function fillIdlePool(backend: Backend, close: (key: string) => Promise<void> = async () => {}) {
  const pool = backend.sessions.conversationRuntimes, internal = pool as any;
  internal.capacity = 4;
  const permitted = pool.canHibernateRuntime!;
  pool.canHibernateRuntime = input => input.conversationId.startsWith('older-') ? {allowed:true,reason:'fixture'} : permitted(input);
  for (let i = 0; i < 8; i++) {
    const key = 'older-' + i;
    internal.entries.set(key, {key, node:'local', provider:'claude', directory:'/absent/' + key, lease:'lease-' + key,
      durable:false, alive:true, preparing:false, transportLost:false, idleAt:Date.now() - 100_000 + i,
      lastSessionId:'turn-' + key, completedNativeId:'native-' + key, host:{shutdownHooks:new Set()},
      shutdown:async () => {}, readyReject:() => {}, transport:{close:() => close(key)}});
  }
  return {pool, keys:() => [...internal.entries.keys()] as string[]};
}

test('A finished side chat is reclaimed by its own completed turn, not at the expense of an older chat', execution, async t => {
  const f = await setup(t);
  const chat = await f.create('side-chat-over-allowance');
  const {pool, keys} = fillIdlePool(f.backend);
  pool.isSidecarConversation = id => id === chat.id;
  const sent = await f.send(chat.id, 'side-chat-turn', 'answer briefly');
  assert.equal(pool.isSessionLive?.(sent.turn.session_id), true);
  assert.equal((await f.finished(sent.turn.session_id)).status, 'succeeded');
  assert.equal(pool.isSessionLive?.(sent.turn.session_id), false);
  await until(async () => keys(), left => left.length === 8, 'idle allowance after the turn');
  assert.deepEqual(keys(), Array.from({length:8}, (_, i) => 'older-' + i));
  assert.equal(processAlive((await f.log()).find(row => row.type === 'boot')!.pid), false);
});

test('A slow idle shutdown delays neither the finished turn nor the next one', execution, async t => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }), closing: string[] = [];
  // Registered before the backend's own cleanup, which waits for this shutdown.
  t.after(() => release());
  const f = await setup(t);
  const chat = await f.create('chat-beside-slow-shutdown');
  const {keys} = fillIdlePool(f.backend, async key => { closing.push(key); await held; });
  const first = await f.send(chat.id, 'beside-slow-first', 'first');
  assert.equal((await f.finished(first.turn.session_id)).status, 'succeeded');
  await until(async () => closing, list => list.length > 0, 'idle shutdown started');
  const second = await f.send(chat.id, 'beside-slow-second', 'second');
  assert.equal((await f.finished(second.turn.session_id)).status, 'succeeded');
  assert.deepEqual(closing, ['older-0']);
  assert.equal(keys().length, 9, 'the slow process is still shutting down');
  release();
  await until(async () => keys(), left => left.length === 8, 'idle allowance after the shutdown');
  assert.ok(keys().includes(chat.id));
  assert.equal((await f.log()).filter(row => row.type === 'boot').length, 1, 'both turns used one process');
});

test('native permissions never reinterpret a legacy read-only selection or discard the current context', execution, async t => {
 const f=await setup(t);const chat=await f.create('policy-chat');
 let current=await f.get(chat.id);
 await f.call('conversations.update',{conversation_id:chat.id,expected_revision:current.revision,settings:{...current.settings,authorization:{...current.settings.authorization,permission_mode:'full_access',full_access_confirmed:true}}});
 const first=await f.send(chat.id,'policy-full','Run the task');await f.finished(first.turn.session_id);
 current=await f.get(chat.id);
 await assert.rejects(f.call('conversations.update',{conversation_id:chat.id,expected_revision:current.revision,settings:{...current.settings,authorization:{...current.settings.authorization,permission_mode:'read_only'}}}),{code:'NATIVE_PERMISSION_SELECTION_REQUIRED'});
 assert.equal((await f.log()).filter(row=>row.type==='prompt').length,1);
 await f.call('conversations.update',{conversation_id:chat.id,expected_revision:current.revision,settings:{...current.settings,native_controls:{provider:'claude',permission_mode:'default'},authorization:{...current.settings.authorization,permission_mode:'ask'}}});
 const second=await f.send(chat.id,'policy-manual','Inspect first');await f.finished(second.turn.session_id);
 const prompts=(await f.log()).filter(row=>row.type==='prompt');assert.equal(prompts.length,2);
 assert.match(prompts[0].prompt,/"permission_mode":"full_access"/);
 assert.match(prompts[1].prompt,/"permission_mode":"ask"/);
 assert.equal((await f.log()).filter(row=>row.type==='boot').length,1,'native permissions update without losing the live native context');
});
