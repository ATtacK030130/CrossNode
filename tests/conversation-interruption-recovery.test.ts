import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { publicNodeConfig } from '../packages/coordinator/src/nodes.ts';
import { CrossnodeError } from '../packages/contracts/src/index.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-interrupted-recovery-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, {
    connectionServiceDirectory: path.join(directory, 'service'),
  });
  t.after(async () => {
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-interrupted-recovery-'));
    await fs.rm(resolved, { recursive: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    (
      (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as {
        data: any;
      }
    ).data;
  await call('agent_profiles.create', {
    id: 'recovery-agent',
    name: 'Synthetic recovery',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    model: 'synthetic',
    web_search: 'disabled',
  });
  t.mock.method(backend.conversations.ports, 'validate', async () => {});
  const launches: any[] = [];
  // Preserve the real send/grant/session-creation and compatibility checks; stop
  // at the transport boundary so no CLI or model can run in this suite.
  const launch = t.mock.method(backend.sessions as any, 'launch', async (args: any) => {
    launches.push(args);
    backend.db
      .prepare('UPDATE agent_sessions SET native_session_id=? WHERE id=?')
      .run('retained-native', args.id);
    (backend.sessions as any).finish(args.id, 'succeeded', {
      model_started: false,
      synthetic: true,
    });
  });
  const stopped = t.mock.method(backend.sessions, 'verifyRecoveryWorker', async () => ({
    stopped: true,
    reason: 'OWNED_RUNTIME_STOPPED',
  }));
  const create = (id: string) =>
    call('conversations.create', {
      id,
      project_id: fixture.config.workspace.id,
      agent_profile_id: 'recovery-agent',
      expected_profile_revision: 1,
    });
  const get = (id: string) => call('conversations.get', { conversation_id: id });
  const seed = async (
    chat: string,
    id: string,
    options: {
      result?: unknown;
      context_reset?: boolean;
      node_id?: string;
      resume_from?: string;
      native_id?: string | null;
      status?: string;
      control?: 'compact';
      /** Records the send path's accepted resume_from binding, as every launched turn does. */
      bound?: boolean;
    } = {},
  ) => {
    const now = new Date().toISOString();
    const snapshot = previewAgentProfile(
      backend.agentProfiles.get('recovery-agent'),
      backend.nodes,
    );
    const result = options.result ?? {
      error: { code: 'RUNTIME_TRANSPORT_LOST', message: 'Lost native transport.' },
      evidence: 'retained',
    };
    backend.db
      .prepare(
        `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,result_json,created_at,updated_at,runtime_directory,agent_profile_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        fixture.config.workspace.id,
        options.node_id ?? 'local',
        'grant-' + id,
        'claude',
        id,
        'old-hash',
        JSON.stringify({
          prompt: 'OLD PROMPT MUST NOT REPLAY',
          ...(options.control ? { control: options.control } : {}),
          ...(options.resume_from ? { resume_from: options.resume_from } : {}),
        }),
        options.status ?? 'unknown',
        options.native_id === undefined ? 'retained-native' : options.native_id,
        JSON.stringify(result),
        now,
        now,
        path.join(directory, 'runtime'),
        JSON.stringify(snapshot),
      );
    backend.db
      .prepare(
        `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,context_reset,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        chat,
        id,
        'old-hash',
        'OLD PROMPT MUST NOT REPLAY',
        options.status ?? 'unknown',
        'grant-' + id,
        options.context_reset ? 1 : 0,
        now,
        now,
      );
    if (options.control)
      backend.db.prepare('UPDATE conversation_turns SET kind=?,context_json=? WHERE id=?').run(
        options.control, JSON.stringify({ resume_from: options.resume_from }), id,
      );
    else if (options.bound)
      backend.db.prepare('UPDATE conversation_turns SET context_json=? WHERE id=?').run(
        JSON.stringify({ resume_from: options.resume_from }), id,
      );
    return result;
  };
  const event = (id: string, native: unknown) =>
    backend.db
      .prepare(
        'INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
      )
      .run(id, 'native.event', JSON.stringify({ native }), new Date().toISOString());
  const send = async (chat: string, id = 'next-message') =>
    call('conversations.send', {
      conversation_id: chat,
      id,
      expected_revision: (await get(chat)).revision,
      idempotency_key: id,
      text: 'Continue with this NEW message.',
    });
  return { backend, host, call, create, get, seed, event, send, launches, stopped, launch };
}

for(const mode of ['failed','recovered','aggregate_failed','retired_failed','retired_recovered'] as const)test('live Claude native API failure presentation '+mode,async t=>{
  const completed=mode!=='failed',recovered=mode==='recovered'||mode==='retired_recovered',retired=mode.startsWith('retired');
  const f=await setup(t);await f.create('native-failure');f.launch.mock.restore();
  t.mock.method(f.backend.sessions.scheduler,'acquire',async()=>()=>{});
  t.mock.method(f.backend.sessions.conversationRuntimes,'run',async(options:any)=>{
    options.onDispatch(false);
    const emit=(value:unknown)=>options.collect('stdout',Buffer.from(JSON.stringify(value)+'\n'));
    emit({type:'assistant',session_id:'same-native',user_message_uuids:['this-input'],parent_tool_use_id:null,
      is_api_error_message:true,error:'authentication_failed',message:{content:[{type:'text',text:'PRIVATE_TOKEN'}]}});
    if(retired){
      emit({type:'system',subtype:'init',session_id:'same-native'});
      emit({method:'crossnode/nativeResult',params:{provider:'claude',status:'failed',user_message_uuids:['this-input'],remaining_inputs:1}});
    }else emit({type:'result',subtype:'success',is_error:true,terminal_reason:'api_error',session_id:'same-native',
      user_message_uuids:['this-input'],result:'Failed to authenticate: OAuth session expired and could not be refreshed'});
    if(completed)emit({type:'result',subtype:'success',is_error:false,session_id:'same-native',user_message_uuids:['this-input']});
    emit({type:'crossnode.exit',exit_code:recovered?0:1,model_started:true});
  });
  await f.send('native-failure','native-error');
  for(let attempt=0;attempt<150;attempt++){
    if(['failed','succeeded'].includes(f.backend.sessions.get('native-error').status))break;
    await pause(10);
  }
  const session=f.backend.sessions.get('native-error');
  assert.equal(session.status,recovered?'succeeded':'failed');assert.equal(session.native_session_id,'same-native');
  const result=session.result as any;
  if(recovered)assert.equal(result.error,undefined);
  else {assert.equal(result.error.code,'CLAUDE_AUTHENTICATION_FAILED');assert.match(result.error.message,retired?/认证失败/:/OAuth.*刷新失败/);}
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_TOKEN/);assert.equal(f.launches.length,0);
});

test('legacy failed turn reads its native reason without rewriting status, audit data or submitting input',async t=>{
  const f=await setup(t);await f.create('legacy-native');await f.seed('legacy-native','legacy-turn',{status:'failed'});
  const now=new Date().toISOString(),generic={code:'SESSION_FAILED',message:'The Agent session failed before producing a result.'};
  f.backend.db.prepare('UPDATE conversation_turns SET error_json=? WHERE id=?').run(JSON.stringify(generic),'legacy-turn');
  f.event('legacy-turn',{type:'assistant',session_id:'retained-native',user_message_uuids:['input'],error:'authentication_failed',is_api_error_message:true});
  f.backend.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)').run('legacy-turn','turn.finished',
    JSON.stringify({kind:'turn.finished',status:'failed',native:{type:'result',is_error:true,terminal_reason:'api_error',session_id:'retained-native',user_message_uuids:['input'],result:'Failed to authenticate: OAuth session expired and could not be refreshed'}}),now);
  const stored=()=>f.backend.db.prepare('SELECT status,error_json FROM conversation_turns WHERE id=?').get('legacy-turn');
  const before=stored(),messages=await f.call('conversations.messages',{conversation_id:'legacy-native'});
  assert.equal(messages[0].error.code,'CLAUDE_AUTHENTICATION_FAILED');assert.equal(messages[0].status,'failed');
  assert.deepEqual(stored(),before);assert.equal(f.launches.length,0);assert.equal(f.stopped.mock.callCount(),0);
});

test('transport interruption results retain the first validated diagnostic without arbitrary native fields', async t => {
  const f = await setup(t);
  await f.create('diagnostic-chat');
  f.launch.mock.restore();
  // This transport projection test does not exercise real host CPU admission.
  t.mock.method(f.backend.sessions.scheduler, 'acquire', async () => () => {});
  const diagnostic = { type: 'crossnode.transport_lost', diagnostic_version: 1,
    source: 'ssh_connection', reason: 'ssh_timeout', underlying_code: 'ETIMEDOUT',
    level: 'client-timeout', had_error: true, phase: 'waiting_model', command_accepted: true, silence_ms: 1234 };
  t.mock.method(f.backend.sessions.conversationRuntimes, 'run', async (options: any) => {
    options.onDispatch(false);
    options.collect('stdout', Buffer.from(JSON.stringify({ ...diagnostic, reason: 'untrusted' }) + '\n'));
    options.collect('stdout', Buffer.from(JSON.stringify({ ...diagnostic, private_message: 'must not copy' }) + '\n'));
    options.collect('stdout', Buffer.from(JSON.stringify({ ...diagnostic, reason: 'ssh_connection_closed' }) + '\n'));
    throw new CrossnodeError('RUNTIME_TRANSPORT_LOST', 'Native transport was lost.');
  });
  await f.send('diagnostic-chat', 'lost-transport');
  let session;
  for (let attempt = 0; attempt < 100; attempt++) {
    session = f.backend.sessions.get('lost-transport');
    if (session.status === 'unknown') break;
    await pause(10);
  }
  assert.equal(session!.status, 'unknown');
  assert.equal(session!.result.error.code, 'RUNTIME_TRANSPORT_LOST');
  const { type: _type, ...expected } = diagnostic;
  assert.deepEqual(session!.result.transport_diagnostic, expected);
  assert.equal(session!.result.model_started, undefined);
});

test('an explicit continuation retries retained runtime cleanup before resuming the same native context',async t=>{
  const f=await setup(t);await f.create('cleanup-retry');await f.seed('cleanup-retry','old-cleanup');
  f.stopped.mock.restore();
  const retries:string[]=[];
  t.mock.method(f.backend.sessions.conversationRuntimes,'retryInterruptedCleanup',async (id:string)=>{
    retries.push(id);return true;
  });
  await f.get('cleanup-retry');assert.deepEqual(retries,[],'reading a chat cannot request shutdown');
  await f.send('cleanup-retry','after-confirmed-cleanup');
  assert.deepEqual(retries,['old-cleanup']);
  assert.equal(f.launches.length,1);
  assert.equal(f.launches[0].resume_from,'old-cleanup');
  assert.equal(f.launches[0].prompt,'Continue with this NEW message.');
  assert.equal(f.backend.sessions.get('old-cleanup').native_session_id,'retained-native');
});

test('explicit send reconciles an interrupted turn and resumes the retained context without replay', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  const original = await f.seed('chat', 'old');
  const view = await f.get('chat');
  assert.equal(view.status, 'unknown');
  assert.deepEqual(view.context_recovery, { available: true });
  assert.equal(
    f.stopped.mock.callCount(),
    0,
    'viewing the chat must not probe or recover processes',
  );
  assert.equal(f.launches.length, 0);
  const sent = await f.send('chat');
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].resume_from, 'old');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  const old = f.backend.sessions.get('old');
  assert.equal(old.status, 'failed');
  assert.equal(old.native_session_id, 'retained-native');
  assert.equal(old.result.error.code, 'SESSION_INTERRUPTED_RECOVERED');
  assert.deepEqual(old.result.interruption_recovery.original_result, original);
  assert.equal(old.result.interruption_recovery.model_completion_confirmed, false);
  assert.equal(
    f.backend.db.prepare('SELECT status FROM conversation_turns WHERE id=?').get('old')!.status,
    'failed',
  );
  assert.ok(
    f.backend.db
      .prepare('SELECT finished_at FROM conversation_turn_timing WHERE session_id=?')
      .get('old')!.finished_at,
  );
  assert.equal(
    f.backend.db
      .prepare(
        "SELECT COUNT(*) n FROM session_events WHERE session_id='old' AND kind='session.interruption_recovered'",
      )
      .get()!.n,
    1,
  );
  assert.equal(sent.turn.context_reset, false);
  await f.backend.conversations.reconcileApprovals();
  await f.backend.conversations.reconcileBackgroundCommands();
  assert.equal(
    f.launches.length,
    1,
    'recovery must not wake the old prompt or automatic continuation',
  );
});

test('running commands leave all unknown evidence intact until a later explicit continuation', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old');
  const op = f.host.store.create('grant-old', 'commands_exec', 'command', {}).operation;
  f.host.store.finish(op.id, 'running', {});
  const before = f.backend.db
    .prepare('SELECT result_json FROM agent_sessions WHERE id=?')
    .get('old')!.result_json;
  await assert.rejects(f.send('chat'), { code: 'SESSION_RECOVERY_PENDING' });
  assert.equal(f.backend.sessions.get('old').status, 'unknown');
  assert.equal(
    f.backend.db.prepare('SELECT result_json FROM agent_sessions WHERE id=?').get('old')!
      .result_json,
    before,
  );
  assert.equal(f.launches.length, 0);
  f.host.store.finish(op.id, 'failed', { timed_out: true });
  await f.send('chat', 'after-command');
  assert.equal(f.launches[0].resume_from, 'old');
});

test('an unfinished native write is reported as unconfirmed without hiding the native context', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old');
  f.event('old', {
    type: 'assistant',
    session_id: 'retained-native',
    message: { content: [{ type: 'tool_use', id: 'write', name: 'Write' }] },
  });
  await f.send('chat');
  assert.equal(f.launches[0].resume_from, 'old');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  const old = f.backend.sessions.get('old');
  assert.deepEqual(old.result.interruption_recovery.unconfirmed, ['native_effects']);
  assert.match(old.result.error.message, /未能确认，没有自动重发或重做/);

  await f.create('settled');
  await f.seed('settled', 'settled-old');
  for (const [type, block] of [
    ['assistant', { type: 'tool_use', id: 'write', name: 'Write' }],
    ['user', { type: 'tool_result', tool_use_id: 'write' }],
  ] as const)
    f.event('settled-old', { type, session_id: 'retained-native', message: { content: [block] } });
  await f.send('settled', 'after-native-result');
  assert.equal(f.backend.sessions.get('settled-old').result.interruption_recovery.unconfirmed, undefined);
});

test('a turn interrupted for an unrecorded reason resumes its native context and never resends the old message', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  const original = await f.seed('chat', 'old', { result: { error: { code: 'STATE_UNKNOWN', message: 'No recorded cause.' } } });
  assert.deepEqual((await f.get('chat')).context_recovery, { available: true, reason: 'interruption_unclassified' });
  await f.backend.conversations.reconcileApprovals();
  await f.backend.conversations.reconcileBackgroundCommands();
  assert.equal(f.launches.length, 0, 'only a new owner message continues it');
  await f.send('chat');
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].resume_from, 'old');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  const recovery = f.backend.sessions.get('old').result.interruption_recovery;
  assert.deepEqual(recovery.unconfirmed, ['interruption_cause']);
  assert.deepEqual(recovery.original_result, original);
});

test('a message lost before its native ID was observed continues the session it had resumed', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'parent', { status: 'succeeded', result: {} });
  await f.seed('chat', 'lost', { native_id: null, resume_from: 'parent', bound: true });
  assert.deepEqual((await f.get('chat')).context_recovery, { available: true });
  await f.send('chat');
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].resume_from, 'parent');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  const lost = f.backend.sessions.get('lost');
  assert.equal(lost.status, 'failed');
  assert.equal(lost.native_session_id, null, 'an identity the CLI never confirmed is not written to the message');
  assert.deepEqual(lost.result.interruption_recovery.retained_native_context, {
    source_session_id: 'parent', native_session_id: 'retained-native', provenance: 'accepted_resume',
  });
});

test('an interjection with unconfirmed delivery stops blocking once the owner continues, and is never resent', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old', { status: 'succeeded', result: {} });
  const now = new Date().toISOString();
  f.backend.db.prepare(`INSERT INTO conversation_interjections(id,conversation_id,target_session_id,key,request_hash,text,
    attachments_json,snapshot_json,status,delivery,created_at,updated_at)
    VALUES('steer','chat','old','steer','hash','UNCONFIRMED STEERING','[]','{}','unknown','current_turn',?,?)`).run(now, now);
  const view = await f.get('chat');
  assert.equal(view.status, 'unknown');
  assert.deepEqual(view.context_recovery, { available: true, reason: 'uncertain_input' });
  await f.send('chat');
  assert.equal(f.launches[0].resume_from, 'old');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  assert.equal(f.backend.db.prepare("SELECT status FROM conversation_interjections WHERE id='steer'").get()!.status, 'unknown');
  assert.notEqual((await f.get('chat')).status, 'unknown');
  await f.send('chat', 'ordinary-followup');
  assert.equal(f.launches.length, 2);
});

test('multiple unknown turns are recovered atomically and old context resets remain independent', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old-a');
  await f.seed('chat', 'old-b');
  const op = f.host.store.create('grant-old-b', 'changes_apply', 'uncertain-write', {}).operation;
  f.host.store.finish(op.id, 'running', {});
  await assert.rejects(f.send('chat'), { code: 'SESSION_RECOVERY_PENDING' });
  assert.equal(f.backend.sessions.get('old-a').status, 'unknown');
  assert.equal(f.backend.sessions.get('old-b').status, 'unknown');
  f.host.store.finish(op.id, 'unknown', {});
  await f.send('chat', 'after-operation-ended');
  assert.equal(f.backend.sessions.get('old-a').status, 'failed');
  assert.equal(f.backend.sessions.get('old-b').status, 'failed');
  assert.equal(f.launches[0].resume_from, 'old-b');
  await f.create('reset-chat');
  await f.seed('reset-chat', 'before-reset', {
    result: { error: { code: 'NATIVE_SESSION_MISMATCH' } },
  });
  await f.seed('reset-chat', 'after-reset', { context_reset: true });
  await f.send('reset-chat', 'reset-followup');
  assert.equal(f.backend.sessions.get('before-reset').status, 'unknown');
  assert.equal(f.launches.at(-1).resume_from, 'after-reset');
});

test('new evidence during recovery invalidates the whole transaction without partly changing history', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old-a');
  await f.seed('chat', 'old-b');
  f.stopped.mock.mockImplementation(async (id: string) => {
    if (id === 'old-b')
      f.event('old-a', {
        type: 'assistant',
        session_id: 'retained-native',
        message: { content: [{ type: 'tool_use', id: 'late-write', name: 'Write' }] },
      });
    return { stopped: true, reason: 'OWNED_RUNTIME_STOPPED' };
  });
  await assert.rejects(f.send('chat'), { code: 'SESSION_RECOVERY_PENDING' });
  assert.equal(f.backend.sessions.get('old-a').status, 'unknown');
  assert.equal(f.backend.sessions.get('old-b').status, 'unknown');
  assert.equal(
    f.backend.db
      .prepare("SELECT COUNT(*) n FROM session_events WHERE kind='session.interruption_recovered'")
      .get()!.n,
    0,
  );
  assert.equal(f.launches.length, 0);
});

test('queued interrupted turns retain their known native parent without resending the queued prompt', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'known-parent', { status: 'succeeded', result: {} });
  await f.seed('chat', 'queued', {
    native_id: null,
    resume_from: 'known-parent',
    result: {
      error: {
        code: 'STATE_UNKNOWN',
        message: 'Coordinator restarted. No automatic model replay was attempted.',
      },
      model_started: false,
    },
  });
  await f.send('chat');
  assert.equal(f.launches[0].resume_from, 'known-parent');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  assert.equal(f.backend.sessions.get('queued').native_session_id, null);
});

test('a stopped compact with a lost result retains its verified parent identity without claiming completion', async t => {
  const f = await setup(t);
  await f.create('compact-chat');
  await f.seed('compact-chat', 'compact-parent', { status: 'succeeded', result: {} });
  const original = await f.seed('compact-chat', 'lost-compact', {
    control: 'compact', native_id: null, resume_from: 'compact-parent',
  });
  assert.deepEqual((await f.get('compact-chat')).context_recovery, { available: true });
  assert.equal(f.stopped.mock.callCount(), 0);
  f.stopped.mock.restore();
  const retries: string[] = [];
  t.mock.method(f.backend.sessions.conversationRuntimes, 'retryInterruptedCleanup', async (id: string) => {
    retries.push(id); return true;
  });
  const sent = await f.send('compact-chat');
  assert.deepEqual(retries, ['lost-compact']);
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].resume_from, 'lost-compact');
  assert.equal(f.launches[0].prompt, 'Continue with this NEW message.');
  const recovered = f.backend.sessions.get('lost-compact');
  assert.equal(recovered.native_session_id, 'retained-native');
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.result.model_started, undefined);
  assert.equal(recovered.result.interruption_recovery.model_completion_confirmed, false);
  assert.deepEqual(recovered.result.interruption_recovery.original_result, original);
  assert.deepEqual(recovered.result.interruption_recovery.retained_native_context, {
    source_session_id: 'compact-parent', native_session_id: 'retained-native',
    provenance: 'accepted_compact_resume',
  });
  assert.equal(f.backend.db.prepare('SELECT kind FROM conversation_turns WHERE id=?').get('lost-compact')!.kind, 'compact');
  assert.equal(sent.turn.context_reset, false);
});

test('compact parent identity is not adopted until the worker stop is verified', async t => {
  const f = await setup(t);
  await f.create('compact-chat');
  await f.seed('compact-chat', 'compact-parent', { status: 'succeeded', result: {} });
  await f.seed('compact-chat', 'lost-compact', { control: 'compact', native_id: null, resume_from: 'compact-parent' });
  f.stopped.mock.mockImplementation(async () => ({ stopped: false, reason: 'REMOTE_RUNTIME_UNCONFIRMED' }));
  await assert.rejects(f.send('compact-chat'), { code: 'SESSION_RECOVERY_PENDING' });
  f.stopped.mock.mockImplementation(async () => ({ stopped: true, reason: 'OWNED_RUNTIME_STOPPED' }));
  f.event('lost-compact', { type: 'assistant', session_id: 'retained-native',
    message: { content: [{ type: 'tool_use', id: 'unfinished-write', name: 'Write' }] } });
  assert.equal(f.backend.sessions.get('lost-compact').status, 'unknown');
  assert.equal(f.backend.sessions.get('lost-compact').native_session_id, null);
  assert.equal(f.launches.length, 0);
  await f.send('compact-chat', 'after-stop');
  const recovered = f.backend.sessions.get('lost-compact');
  assert.equal(recovered.native_session_id, 'retained-native');
  assert.deepEqual(recovered.result.interruption_recovery.unconfirmed, ['native_effects']);
  assert.equal(f.launches[0].resume_from, 'lost-compact');
});

for (const kind of ['compact', 'message'] as const) test(kind + ' fallback rejects unbound turns, foreign chats, resets, branches and changed execution bindings', async t => {
  const f = await setup(t);
  const scenarios = ['unbound', 'foreign-chat', 'runtime', 'profile', 'node', 'unknown-parent', 'reset', 'branch', 'fork'];
  await f.create('foreign');
  await f.seed('foreign', 'foreign-parent', { status: 'succeeded', result: {} });
  for (const scenario of scenarios) {
    const chat = 'compact-' + scenario, parent = chat + '-parent', compact = chat + '-control';
    await f.create(chat);
    await f.seed(chat, parent, { status: scenario === 'unknown-parent' ? 'unknown' : 'succeeded', result: {} });
    if (scenario === 'reset') await f.seed(chat, chat + '-reset', { context_reset: true, status: 'succeeded', result: {} });
    await f.seed(chat, compact, { ...(scenario === 'unbound' ? {} : kind === 'compact' ? { control: 'compact' as const } : { bound: true }),
      native_id: null, resume_from: scenario === 'foreign-chat' ? 'foreign-parent' : parent });
    if (scenario === 'runtime')
      f.backend.db.prepare('UPDATE agent_sessions SET runtime_directory=? WHERE id=?').run('another-owned-worker', compact);
    if (scenario === 'node')
      f.backend.db.prepare('UPDATE agent_sessions SET node_id=? WHERE id=?').run('different-node', compact);
    if (scenario === 'profile') {
      const profile = previewAgentProfile({ ...f.backend.agentProfiles.get('recovery-agent'),
        environment_keys: ['DIFFERENT_ACCOUNT_KEY'] }, f.backend.nodes);
      f.backend.db.prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?').run(JSON.stringify(profile), compact);
    }
    if (scenario === 'branch') {
      f.backend.db.prepare('INSERT INTO conversation_branches VALUES(?,?,NULL,NULL,?,?,?)').run(
        chat + '-branch', chat, JSON.stringify([compact]), 'Other branch', new Date().toISOString());
      f.backend.db.prepare('INSERT INTO conversation_branch_heads VALUES(?,?)').run(chat, chat + '-branch');
    }
    if (scenario === 'fork') {
      const row = f.backend.db.prepare('SELECT request_json FROM agent_sessions WHERE id=?').get(compact)!;
      f.backend.db.prepare('UPDATE agent_sessions SET request_json=? WHERE id=?').run(
        JSON.stringify({ ...JSON.parse(String(row.request_json)), fork_from: { session_id: parent } }), compact);
    }
    assert.equal(f.backend.sessions.recoveryEligibility(compact).available, false, scenario);
    await assert.rejects(f.send(chat, 'next-' + scenario), { code: 'SESSION_RECOVERY_REQUIRES_REVIEW' });
    assert.equal(f.backend.sessions.get(compact).native_session_id, null, scenario);
    assert.equal(f.backend.sessions.get(compact).status, 'unknown', scenario);
  }
  assert.equal(f.launches.length, 0);
});

test('a compact parent changed after stop verification invalidates the recovery commit', async t => {
  const f = await setup(t);
  await f.create('compact-chat');
  await f.seed('compact-chat', 'compact-parent', { status: 'succeeded', result: {} });
  await f.seed('compact-chat', 'lost-compact', { control: 'compact', native_id: null, resume_from: 'compact-parent' });
  const prepared = await f.backend.sessions.prepareInterruptedRecovery('lost-compact', f.host, false);
  f.backend.db.prepare('UPDATE agent_sessions SET native_session_id=? WHERE id=?').run('changed-native', 'compact-parent');
  assert.throws(() => f.backend.sessions.commitInterruptedRecovery(prepared, f.host, new Date().toISOString()), {
    code: 'SESSION_RECOVERY_PENDING',
  });
  assert.equal(f.backend.sessions.get('lost-compact').status, 'unknown');
  assert.equal(f.backend.sessions.get('lost-compact').native_session_id, null);
  assert.equal(f.launches.length, 0);
});

test('worker uncertainty and a disputed native identity never become successful recovery', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old');
  f.stopped.mock.mockImplementation(async () => ({
    stopped: false,
    reason: 'REMOTE_RUNTIME_UNCONFIRMED',
  }));
  await assert.rejects(f.send('chat'), { code: 'SESSION_RECOVERY_PENDING' });
  assert.equal(f.backend.sessions.get('old').status, 'unknown');
  await f.create('invalid');
  await f.seed('invalid', 'mismatch', { result: { error: { code: 'NATIVE_SESSION_MISMATCH' } } });
  assert.deepEqual((await f.get('invalid')).context_recovery, {
    available: false,
    reason: 'native_identity_conflict',
  });
  await assert.rejects(f.send('invalid', 'invalid-next'), {
    code: 'SESSION_RECOVERY_REQUIRES_REVIEW',
  });
  assert.equal(f.launches.length, 0);
});

test('a changed or removed remote node cannot supply runtime-stop evidence for the old context', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'remote-old', { node_id: 'removed-node' });
  f.stopped.mock.restore();
  await assert.rejects(f.send('chat'), { code: 'SESSION_RECOVERY_REQUIRES_REVIEW' });
  assert.equal(f.backend.sessions.get('remote-old').status, 'unknown');
  assert.equal(f.launches.length, 0);
});

test('a changed resume binding still rejects after recovery rather than silently creating empty context', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'old');
  const raw = f.backend.db
    .prepare('SELECT agent_profile_json FROM agent_sessions WHERE id=?')
    .get('old')!;
  const snapshot = JSON.parse(String(raw.agent_profile_json));
  snapshot.executable = '/different-agent';
  f.backend.db
    .prepare('UPDATE agent_sessions SET agent_profile_json=? WHERE id=?')
    .run(JSON.stringify(snapshot), 'old');
  const response = await f.send('chat');
  assert.equal(response.turn.status, 'failed');
  assert.equal(response.turn.error.code, 'AGENT_PROFILE_CHANGED');
  assert.equal(f.launches.length, 0);
  assert.equal(f.backend.sessions.get('old').native_session_id, 'retained-native');
});

test('persisted session.runtime_stopped proves stop without mutating turns or timing, and skips settled sessions', async (t) => {
  const f = await setup(t);
  await f.create('chat');
  await f.seed('chat', 'stopped-by-proof', {
    result: { error: { code: 'PERSISTENT_RUNTIME_FAILED', underlying_code: 'NATIVE_RUNTIME_EXITED', message: 'Codex exited.' } },
  });
  f.stopped.mock.restore();
  const row = f.backend.db
    .prepare('SELECT runtime_directory,provider,node_id FROM agent_sessions WHERE id=?')
    .get('stopped-by-proof')!;
  const beforeTurn = f.backend.db
    .prepare('SELECT status,updated_at FROM conversation_turns WHERE id=?')
    .get('stopped-by-proof')!;
  const beforeChat = f.backend.db
    .prepare('SELECT updated_at FROM conversations WHERE id=?')
    .get('chat')!;
  const leaseSha = 'c'.repeat(64);
  const ok = (f.backend.sessions as any).recordOwnedRuntimeStopped({
    session_id: 'stopped-by-proof',
    node_id: String(row.node_id),
    provider: String(row.provider),
    runtime_directory: String(row.runtime_directory),
    lease_sha256: leaseSha,
  });
  assert.equal(ok, true);
  // Deduplicates same session + lease.
  assert.equal(
    (f.backend.sessions as any).recordOwnedRuntimeStopped({
      session_id: 'stopped-by-proof',
      node_id: String(row.node_id),
      provider: String(row.provider),
      runtime_directory: String(row.runtime_directory),
      lease_sha256: leaseSha,
    }),
    true,
  );
  const proofEvents = f.backend.db
    .prepare("SELECT payload_json FROM session_events WHERE session_id=? AND kind='session.runtime_stopped'")
    .all('stopped-by-proof');
  assert.equal(proofEvents.length, 1);
  assert.deepEqual(JSON.parse(String(proofEvents[0].payload_json)), {
    confirmed_stop: true,
    lease_sha256: leaseSha,
    provider: String(row.provider),
  });
  const afterTurn = f.backend.db
    .prepare('SELECT status,updated_at FROM conversation_turns WHERE id=?')
    .get('stopped-by-proof')!;
  const afterChat = f.backend.db
    .prepare('SELECT updated_at FROM conversations WHERE id=?')
    .get('chat')!;
  assert.deepEqual(afterTurn, beforeTurn, 'session.runtime_stopped must not touch conversation_turns');
  assert.deepEqual(afterChat, beforeChat, 'session.runtime_stopped must not touch conversations.updated_at');

  const verified = await f.backend.sessions.verifyRecoveryWorker('stopped-by-proof');
  assert.deepEqual(verified, { stopped: true, reason: 'OWNED_RUNTIME_STOPPED' });

  // Settled sessions do not accumulate runtime_stopped events on idle shutdown.
  await f.seed('chat', 'already-done', { status: 'succeeded', result: {} });
  const doneRow = f.backend.db
    .prepare('SELECT runtime_directory,provider,node_id FROM agent_sessions WHERE id=?')
    .get('already-done')!;
  assert.equal(
    (f.backend.sessions as any).recordOwnedRuntimeStopped({
      session_id: 'already-done',
      node_id: String(doneRow.node_id),
      provider: String(doneRow.provider),
      runtime_directory: String(doneRow.runtime_directory),
      lease_sha256: 'd'.repeat(64),
    }),
    true,
  );
  assert.equal(
    f.backend.db
      .prepare("SELECT COUNT(*) n FROM session_events WHERE session_id=? AND kind='session.runtime_stopped'")
      .get('already-done')!.n,
    0,
  );

  // Legacy session.cleaned_up with confirmed_stop=1 remains recognized.
  await f.seed('chat', 'legacy-confirmed', {});
  f.backend.db
    .prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,'session.cleaned_up',?,?)")
    .run('legacy-confirmed', JSON.stringify({ confirmed_stop: true }), new Date().toISOString());
  assert.deepEqual(await f.backend.sessions.verifyRecoveryWorker('legacy-confirmed'), {
    stopped: true,
    reason: 'OWNED_RUNTIME_STOPPED',
  });
});

test('Windows legacy cleaned session without proof/owner passes only when all 5 DB and bootstrap checks hold',
  { skip: process.platform !== 'win32', timeout: 15000 }, async (t) => {
    const f = await setup(t);
    await f.create('chat');
    await f.seed('chat', 'legacy-win', {
      result: { error: { code: 'PERSISTENT_RUNTIME_FAILED', underlying_code: 'NATIVE_RUNTIME_EXITED', message: 'Exited.' } },
    });
    f.stopped.mock.restore();
    const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-legacy-win-'));
    t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }));
    await fs.writeFile(
      path.join(runtimeDir, 'runtime-bootstrap.json'),
      JSON.stringify({ parent_stdin: false, runtime_directory: runtimeDir, control_lease: 'a'.repeat(48) }),
    );
    f.backend.db
      .prepare('UPDATE agent_sessions SET runtime_directory=? WHERE id=?')
      .run(runtimeDir, 'legacy-win');

    // Missing session.cleaned_up -> rejected.
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('legacy-win')).stopped, false);

    // With session.cleaned_up and clean directory -> allowed.
    const now = new Date().toISOString();
    f.backend.db
      .prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,'session.cleaned_up','{}',?)")
      .run('legacy-win', now);
    assert.deepEqual(await f.backend.sessions.verifyRecoveryWorker('legacy-win'), {
      stopped: true,
      reason: 'OWNED_RUNTIME_STOPPED',
      lease_released: false,
    });

    // A recorded cleanup error is nested under the native event -> rejected.
    f.event('legacy-win', { type: 'crossnode.cleanup_error', code: 'RUNTIME_TERMINATION_UNCONFIRMED' });
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('legacy-win')).stopped, false);
    f.backend.db.prepare("DELETE FROM session_events WHERE session_id='legacy-win' AND kind='native.event'").run();

    // Adding cleanup.incomplete -> rejected.
    f.backend.db
      .prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,'cleanup.incomplete',?,?)")
      .run('legacy-win', JSON.stringify({ error: { code: 'RUNTIME_TERMINATION_UNCONFIRMED' } }), now);
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('legacy-win')).stopped, false);

    // Two interrupted turns in one directory recover together once both were cleaned up.
    f.backend.db
      .prepare("DELETE FROM session_events WHERE session_id='legacy-win' AND kind='cleanup.incomplete'")
      .run();
    await f.seed('chat', 'unknown-sibling');
    f.backend.db
      .prepare('UPDATE agent_sessions SET runtime_directory=? WHERE id=?')
      .run(runtimeDir, 'unknown-sibling');
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('legacy-win')).stopped, false);
    f.backend.db
      .prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,'session.cleaned_up','{}',?)")
      .run('unknown-sibling', now);
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('legacy-win')).stopped, true);
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('unknown-sibling')).stopped, true);

    // Remove cleanup.incomplete, add a newer sibling session sharing runtime_directory -> rejected.
    f.backend.db
      .prepare("DELETE FROM session_events WHERE session_id='legacy-win' AND kind='cleanup.incomplete'")
      .run();
    await f.seed('chat', 'newer-sibling', { status: 'succeeded', result: {} });
    f.backend.db
      .prepare('UPDATE agent_sessions SET runtime_directory=?, created_at=? WHERE id=?')
      .run(runtimeDir, '2099-01-01T00:00:00.000Z', 'newer-sibling');
    assert.equal((await f.backend.sessions.verifyRecoveryWorker('legacy-win')).stopped, false);
  });

test('remote durable interrupted turn retires on confirmed stop recovery and unblocks continuation', async (t) => {
  const f = await setup(t);
  f.stopped.mock.restore();
  f.backend.nodes.register({
    id: 'remote-durable',
    name: 'Remote durable fixture',
    host: 'invalid.test',
    username: 'root',
    execution_user: 'dev',
    host_key_sha256: 'SHA256:' + 'a'.repeat(43),
    remote_root: '/owned',
  });
  const remoteProfile = await f.call('agent_profiles.create', {
    id: 'remote-claude',
    name: 'Remote Claude',
    provider: 'claude',
    node_id: 'remote-durable',
    executable: '/usr/local/bin/claude',
    model: 'opus',
    web_search: 'disabled',
  });
  await f.call('conversations.create', {
    id: 'chat-remote',
    project_id: f.host.config.workspace.id,
    agent_profile_id: 'remote-claude',
    expected_profile_revision: remoteProfile.revision,
  });

  const now = new Date().toISOString();
  const snapshot = previewAgentProfile(f.backend.agentProfiles.get('remote-claude'), f.backend.nodes);
  const runtimeDir = '/owned/runtime-dev/session-prewarm-durable';
  const leaseSha = 'c'.repeat(64);
  const nodeHash = snapshot.node_runtime_hash!;
  const nodeSnapshot = publicNodeConfig(f.backend.nodes.config('remote-durable'));
  f.backend.db
    .prepare(
      `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,
      native_session_id,result_json,created_at,updated_at,runtime_directory,node_runtime_hash,node_snapshot_json,agent_profile_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      'durable-turn-1',
      f.host.config.workspace.id,
      'remote-durable',
      'grant-durable-1',
      'claude',
      'durable-turn-1',
      'old-hash',
      JSON.stringify({ prompt: 'OLD PROMPT MUST NOT REPLAY' }),
      'running',
      'native-remote-1',
      null,
      now,
      now,
      runtimeDir,
      nodeHash,
      JSON.stringify(nodeSnapshot),
      JSON.stringify(snapshot),
    );
  f.backend.db
    .prepare(
      `INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,context_reset,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      'durable-turn-1',
      'chat-remote',
      'durable-turn-1',
      'old-hash',
      'OLD PROMPT MUST NOT REPLAY',
      'running',
      'grant-durable-1',
      0,
      now,
      now,
    );
  const record = {
    session_id: 'durable-turn-1',
    conversation_id: 'chat-remote',
    project_id: f.host.config.workspace.id,
    node_id: 'remote-durable',
    node_runtime_hash: nodeHash,
    runtime_directory: runtimeDir,
    lease_sha256: leaseSha,
    runner: '/owned/bundles/crossnode-persistent-session.mjs',
    mcpScript: '/owned/bundles/crossnode-mcp.mjs',
    created_at: now,
  };
  f.backend.sessions.registerDurableTurn(record, { seq: 5, offset: 1024 });

  // While durable turn is still pending, verifyRecoveryWorker refuses recovery.
  assert.deepEqual(await f.backend.sessions.verifyRecoveryWorker('durable-turn-1'), {
    stopped: false,
    reason: 'RUNTIME_STILL_RUNNING',
  });

  // Mark turn unknown/interrupted (as happens after RUNTIME_CONTROL_FAILED on reconnect).
  (f.backend.sessions as any).finish('durable-turn-1', 'unknown', {
    error: { code: 'RUNTIME_CONTROL_FAILED', message: 'Control rejected.' },
  });
  f.backend.db
    .prepare("UPDATE conversation_turns SET status='unknown', updated_at=? WHERE id=?")
    .run(now, 'durable-turn-1');
  assert.equal(
    f.backend.db.prepare('SELECT state FROM session_durable_turns WHERE session_id=?').get('durable-turn-1')?.state,
    'interrupted',
  );
  assert.throws(
    () => f.backend.sessions.retainedDurableRuntime('chat-remote', 'remote-durable', runtimeDir),
    { code: 'RUNTIME_RECOVERY_PENDING' },
  );

  // A stop proof with a mismatched lease must not pass verification.
  f.backend.db
    .prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,'session.runtime_stopped',?,?)")
    .run('durable-turn-1', JSON.stringify({ confirmed_stop: true, provider: 'claude', lease_sha256: 'd'.repeat(64) }), now);
  t.mock.method(f.backend.nodes, 'ensureConnected', async () => {
    throw new Error('offline');
  });
  assert.equal((await f.backend.sessions.verifyRecoveryWorker('durable-turn-1')).stopped, false);

  // Even with model_started: false, a registered durable turn cannot bypass stop proof.
  f.backend.db
    .prepare('UPDATE agent_sessions SET result_json=? WHERE id=?')
    .run(JSON.stringify({ model_started: false, error: { code: 'RUNTIME_CONTROL_FAILED', message: 'Control rejected.' } }), 'durable-turn-1');
  assert.equal((await f.backend.sessions.verifyRecoveryWorker('durable-turn-1')).stopped, false);
  f.backend.db
    .prepare('UPDATE agent_sessions SET result_json=? WHERE id=?')
    .run(JSON.stringify({ error: { code: 'RUNTIME_CONTROL_FAILED', message: 'Control rejected.' } }), 'durable-turn-1');

  // Record matching lease stop proof, then send continuation message.
  f.backend.db
    .prepare("INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,'session.runtime_stopped',?,?)")
    .run('durable-turn-1', JSON.stringify({ confirmed_stop: true, provider: 'claude', lease_sha256: leaseSha }), now);

  const chatBefore = await f.get('chat-remote');
  await f.call('conversations.send', {
    conversation_id: 'chat-remote',
    id: 'durable-turn-2',
    expected_revision: chatBefore.revision,
    idempotency_key: 'durable-turn-2',
    text: '继续',
  });

  // Durable row is now retired and retainedDurableRuntime no longer throws RUNTIME_RECOVERY_PENDING.
  assert.equal(
    f.backend.db.prepare('SELECT state FROM session_durable_turns WHERE session_id=?').get('durable-turn-1')?.state,
    'retired',
  );
  assert.equal(f.backend.sessions.retainedDurableRuntime('chat-remote', 'remote-durable', runtimeDir), undefined);
  assert.equal(f.launches.length, 1);
  assert.equal(f.launches[0].resume_from, 'durable-turn-1');
  assert.equal(f.launches[0].prompt, '继续');
});
