import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Host } from '../packages/p0-host/src/host.ts';
import { Store, type RevocationReason } from '../packages/p0-host/src/store.ts';
import { Backend, requestErrorOutcome } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import { AssistantOutputStore } from '../packages/coordinator/src/assistant-output-store.ts';

const request = (key = 'question-1', questions: unknown[] = [
  {id:'language', question:'Which language?', options:[{label:'TypeScript'}, {label:'Rust'}]},
  {id:'details', question:'Any other requirements?'},
]) => ({protocol_version:'0.1', tool:'agent_user_input', arguments:{
  idempotency_key:key, provider:'claude', native_tool:'AskUserQuestion', execution_node:'local', questions,
}});
const answers = [{id:'language',selected:['TypeScript']}, {id:'details',selected:[],custom:'Keep the existing public API'}];

async function setup(t:TestContext, withBackend = false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-user-input-'));
  const fixture = await createFixture(path.join(directory,'fixture'));
  fixture.config.grants[0].modes = ['read'];
  fixture.config.grants[0].permission_mode = 'read_only';
  const host = await Host.open(fixture.config);
  const backend = withBackend ? new Backend(host,{connectionServiceDirectory:path.join(directory,'no-service')}) : undefined;
  if (backend) {
    backend.teamService.scheduler.ports.availableSlots = () => 0;
    backend.teamService.scheduler.tick = async () => {};
    backend.conversations.ports.launch = () => { throw new Error('This fixture must never launch an Agent.'); };
  }
  t.after(async () => {
    await backend?.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved,path.resolve(directory));
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-user-input-'));
    await fs.rm(resolved,{recursive:true});
  });
  return {host,fixture,backend,
    async ask(input=request()) { return ((await host.invoke(fixture.token,input)) as any).data; },
    async call(method:string,params:Record<string,unknown>,requestId=randomUUID()) {
      return ((await backend!.invoke({api_version:'1',request_id:requestId,method,params})) as any).data;
    },
  };
}

test('native questions wait in read-only mode without creating approvals, then answer the same operation',async t => {
  const {host,fixture,ask} = await setup(t);
  const operation = await ask();
  assert.equal(operation.status,'running');
  assert.equal(host.store.pendingApprovals().length,0);
  const info = ((await host.invoke(fixture.token,{protocol_version:'0.1',tool:'workspace_info',arguments:{}})) as {data:{recovery:{blocked:boolean}}}).data;
  assert.equal(info.recovery.blocked,false);
  assert.equal((await ask()).id,operation.id);
  assert.equal(host.store.userInputs().length,1);
  const answered = host.answerUserInput(operation.id,answers);
  assert.equal(answered.status,'succeeded');
  assert.deepEqual(answered.result,{answers});
  assert.equal(host.store.userInputs().length,0);
  assert.equal(host.store.userInputs(true).length,1);
  host.store.revoke(operation.grant_id,'session_finished');
  assert.deepEqual(host.answerUserInput(operation.id,answers),answered);
  assert.throws(() => host.answerUserInput(operation.id,[answers[0],{...answers[1],custom:'different'}]),{code:'VERSION_CONFLICT'});
  assert.throws(() => host.cancelUserInput(operation.id),{code:'VERSION_CONFLICT'});
  assert.ok(host.store.events(operation.grant_id,0,100).some(e => e.kind==='question.requested'));
});

test('question answers validate identities, supplied options, multi-select and custom text before recording effects',async t => {
  const {host,ask} = await setup(t);
  const operation = await ask(request('validation',[
    {id:'one',question:'Pick one',options:[{label:'A'},{label:'B'}],allow_custom:false},
    {id:'many',question:'Pick several',options:[{label:'X'},{label:'Y'}],multi_select:true},
  ]));
  const invalid = [
    [],
    [{id:'one',selected:['A']},{id:'one',selected:['A']}],
    [{id:'one',selected:['A','B']},{id:'many',selected:['X']}],
    [{id:'one',selected:['invented']},{id:'many',selected:['X']}],
    [{id:'one',selected:[],custom:'invented'},{id:'many',selected:['X']}],
  ];
  for (const value of invalid) {
    assert.throws(() => host.answerUserInput(operation.id,value),error => {
      assert.equal((error as {code:string}).code,'INVALID_REQUEST');
      assert.equal(requestErrorOutcome(error),'rejected');
      return true;
    });
    assert.equal(host.store.localGet(operation.id).status,'running');
  }
  const canonicalAnswers = [{id:'one',selected:['A']},{id:'many',selected:['X','Y'],custom:'With a short explanation'}];
  host.answerUserInput(operation.id,[canonicalAnswers[0],{...canonicalAnswers[1],selected:['Y','X']}]);
  assert.deepEqual(host.answerUserInput(operation.id,canonicalAnswers).result,{answers:canonicalAnswers});
  await assert.rejects(ask(request('duplicate',[{id:'dup',question:'First'},{id:'dup',question:'Second'}])),{code:'INVALID_REQUEST'});
});

test('question cancellation belongs to its grant and cannot turn an execution request into an answer',async t => {
  const {host,ask,fixture} = await setup(t);
  const operation = await ask();
  const other = host.store.create('other-grant','agent_user_input','foreign',request().arguments).operation;
  host.store.finish(other.id,'running',{state:'pending'});
  await assert.rejects(host.invoke(fixture.token,{protocol_version:'0.1',tool:'agent_user_input_cancel',arguments:{operation_id:other.id}}),{code:'NOT_FOUND'});
  await host.invoke(fixture.token,{protocol_version:'0.1',tool:'agent_user_input_cancel',arguments:{operation_id:operation.id}});
  assert.equal(host.cancelUserInput(operation.id).status,'cancelled');
  assert.throws(() => host.answerUserInput(operation.id,answers),{code:'QUESTION_CANCELLED'});
  const execution = host.store.create(operation.grant_id,'commands_exec','execution',{}).operation;
  assert.throws(() => host.answerUserInput(execution.id,answers),{code:'NOT_FOUND'});
  assert.equal(host.store.localGet(execution.id).status,'accepted');
});

for (const reason of ['session_finished','session_lost','owner_revoked','session_cancelled','host_closed','authorization_invalid','task_cancelled','permission_changed'] satisfies RevocationReason[]) {
  test(`native question is cancelled on ${reason}, without affecting answered questions`,t => {
    const store = new Store(':memory:'); t.after(() => store.close());
    const first = store.create('grant','agent_user_input','first',request().arguments).operation;
    const answered = store.create('grant','agent_user_input','answered',request().arguments).operation;
    const unrelated = store.create('other','agent_user_input','unrelated',request().arguments).operation;
    store.finish(first.id,'running',{state:'pending'});
    store.finish(answered.id,'succeeded',{answers});
    store.revoke('grant',reason);
    assert.equal(store.localGet(first.id).status,'cancelled');
    assert.equal(store.localGet(answered.id).status,'succeeded');
    assert.equal(store.localGet(unrelated.id).status,'accepted');
    assert.equal(store.hasBlockingOperationsForCompact('grant'),false);
  });
}

test('host crash recovery cancels native questions rather than demanding mutation reconciliation',t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const op = store.create('grant','agent_user_input','question',request().arguments).operation;
  store.finish(op.id,'running',{state:'pending'});
  store.recover();
  assert.equal(store.localGet(op.id).status,'cancelled');
  assert.equal(store.hasBlockingOperationsForCompact('grant'),false);
});

test('native text-only questions remain answerable without offered options',async t => {
  const {host,ask} = await setup(t);
  const op = await ask(request('text-only',[{id:'text',question:'Provide your answer',options:[],allow_custom:false}]));
  assert.equal(host.answerUserInput(op.id,[{id:'text',selected:[],custom:'The owner answer'}]).status,'succeeded');
});

test('owner question RPCs filter conversations, persist answers, notify, and reject archived or deleted chats',async t => {
  const {host,fixture,backend,ask,call} = await setup(t,true);
  const projectId = fixture.config.workspace.id;
  await call('agent_profiles.create',{id:'question-profile',name:'Question fixture',node_id:'local',provider:'claude',executable:process.execPath,web_search:'disabled'});
  await call('conversations.create',{id:'question-chat',project_id:projectId,agent_profile_id:'question-profile',expected_profile_revision:1});
  const sessionId = fixture.config.grants[0].session_id;
  const now = new Date().toISOString();
  backend!.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(sessionId,'question-chat','question-turn','hash','User task','running',fixture.config.grants[0].id,now,now);
  const op = await ask();
  const pending = await call('questions.list',{project_id:projectId,conversation_id:'question-chat'});
  assert.equal(pending.length,1); assert.equal(pending[0].id,op.id); assert.equal(pending[0].status,'pending');
  assert.deepEqual(await call('questions.list',{project_id:projectId,conversation_id:'another-chat'}),[]);
  assert.deepEqual(await call('questions.list',{project_id:projectId,team_id:'another-team'}),[]);
  assert.equal((await call('pending.summary',{})).questions,1);
  for (const field of ['archived_at','deleted_at']) {
    backend!.db.prepare(`UPDATE conversations SET ${field}=? WHERE id='question-chat'`).run(now);
    await assert.rejects(call('questions.answer',{project_id:projectId,question_id:op.id,answers}),error => {
      assert.equal((error as {code:string}).code,field==='archived_at'?'CONVERSATION_ARCHIVED':'CONVERSATION_DELETED');
      assert.equal(requestErrorOutcome(error),'rejected'); return true;
    });
    assert.equal(host.store.localGet(op.id).status,'running');
    backend!.db.prepare(`UPDATE conversations SET ${field}=NULL WHERE id='question-chat'`).run();
  }
  const answered = await call('questions.answer',{project_id:projectId,question_id:op.id,answers});
  assert.equal(answered.status,'answered'); assert.deepEqual(answered.answers,answers);
  assert.equal((await call('pending.summary',{})).questions,0);
  assert.deepEqual(await call('questions.list',{project_id:projectId}),[]);
  assert.equal((await call('questions.list',{project_id:projectId,include_resolved:true}))[0].status,'answered');
  assert.ok(backend!.db.prepare("SELECT 1 FROM management_events WHERE kind='questions.answer'").get());
  const cancelOp = await ask(request('cancel-rpc'));
  assert.equal((await call('questions.cancel',{project_id:projectId,question_id:cancelOp.id})).status,'cancelled');
});

test('team questions preserve exact member and job ownership and filter out other conversations',async t => {
  const {host,fixture,backend,call} = await setup(t,true);
  const projectId = fixture.config.workspace.id;
  await call('agent_profiles.create',{id:'question-profile',name:'Question fixture',node_id:'local',provider:'claude',executable:process.execPath,web_search:'disabled'});
  await call('tasks.create',{id:'question-task',project_id:projectId,title:'Question task',description:'Protocol fixture only'});
  const team = await backend!.teamService.ownerInvoke('teams.create',{
    id:'question-team',project_id:projectId,task_id:'question-task',name:'Question team',goal:'Answer a native question',
    members:[{id:'lead',agent_profile_id:'question-profile',expected_profile_revision:1,role:'builder',scope:{modes:['read']}}],supervisor_member_id:'lead',
  }) as any;
  backend!.teamStore.enqueue('question-team',team.revision,{
    id:'question-job',member_id:'lead',title:'Clarify task',prompt:'Ask an owner question',access:'read',kind:'work',
  },{type:'owner'},'enqueue-question');
  backend!.teamStore.start('question-team',backend!.teamStore.get('question-team').revision);
  const sessionId = fixture.config.grants[0].session_id;
  assert.ok(backend!.teamStore.claim('question-team','question-job',sessionId));
  backend!.teamStore.bindSession('question-job',sessionId,fixture.config.grants[0].id);
  const op = ((await host.invoke(fixture.token,request())) as any).data;
  const listed = await call('questions.list',{project_id:projectId,team_id:'question-team'});
  assert.equal(listed.length,1);
  assert.equal(listed[0].team_id,'question-team');
  assert.equal(listed[0].member_id,'lead');
  assert.equal(listed[0].job_id,'question-job');
  assert.equal(listed[0].conversation_id,null);
  assert.deepEqual(await call('questions.list',{project_id:projectId,conversation_id:'ordinary-chat'}),[]);
  const answered = await call('questions.answer',{project_id:projectId,question_id:op.id,answers});
  assert.equal(answered.status,'answered');
  assert.equal(answered.job_id,'question-job');
});

test('the real Host question receipt anchors before answering and remains stable after the final reply', async t => {
  const {host,fixture,backend,ask} = await setup(t,true);
  const sessionId = fixture.config.grants[0].session_id;
  const now = new Date().toISOString();
  backend!.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(sessionId,fixture.config.workspace.id,'local',fixture.config.grants[0].id,'claude','anchor-test','hash','{}','running',now,now);
  const emit = (text: string) => backend!.db.prepare('INSERT INTO session_events(session_id,kind,payload_json,created_at) VALUES(?,?,?,?)')
    .run(sessionId,'message.delta',JSON.stringify({text}),new Date().toISOString());
  emit('Before asking');
  const operation = await ask();
  const receipt = backend!.db.prepare("SELECT seq,payload_json FROM session_events WHERE session_id=? AND kind='host.tool_result'").get(sessionId)!;
  const payload = JSON.parse(String(receipt.payload_json));
  assert.equal(payload.tool,'agent_user_input');
  assert.equal(payload.result.data.id,operation.id);
  assert.equal(payload.result.data.status,'running', 'the request is already anchored before the owner answers');
  const outputStore = new AssistantOutputStore(backend!.db);
  const pending = outputStore.read(sessionId,'running','Before asking');
  assert.deepEqual(pending.question_anchors,[{id:operation.id,message_id:pending.messages[0].id,offset:13,event_sequence:Number(receipt.seq)}]);
  host.answerUserInput(operation.id,answers);
  emit('After the answer');
  const final = outputStore.read(sessionId,'succeeded','Before askingAfter the answer');
  assert.deepEqual(final.question_anchors,pending.question_anchors);
  assert.doesNotMatch(String(receipt.payload_json),/Keep the existing public API/);
});

test('silent Swarm coordinator questions appear in the host conversation and reject stale or unattended grants', async t => {
  const { host, fixture, backend, call } = await setup(t, true);
  backend!.prepareFreshClaudeConversation = async () => {};
  await host.listen();
  const projectId = fixture.config.workspace.id;
  const now = new Date().toISOString();
  await call('agent_profiles.create', {
    id: 'swarm-q-profile',
    name: 'Swarm question profile',
    node_id: 'local',
    provider: 'antigravity',
    executable: process.execPath,
    web_search: 'disabled',
  });
  await call('conversations.create', {
    id: 'swarm-host-chat',
    project_id: projectId,
    agent_profile_id: 'swarm-q-profile',
    expected_profile_revision: 1,
  });
  const swarmId = 'swarm_silent_q';
  const coordMemberId = 'sm_coord_silent';
  backend!.swarmService.store.createSwarm({
    swarm_id: swarmId,
    project_id: projectId,
    host_conversation_id: 'swarm-host-chat',
    title: 'Silent Question Swarm',
    goal: 'Verify silent watchdog wake question visibility',
    initial_prompt: 'Initial',
    permission_ceiling: 'workspace_full',
    write_ceiling_confirmed: true,
    base_mode: 'head',
    idempotency_key: 'create-silent-swarm',
    coordinator: {
      member_id: coordMemberId,
      agent_profile_id: 'swarm-q-profile',
      provider: 'antigravity',
      node_id: 'local',
      model: null,
      reasoning_effort: null,
      checkout_id: 'primary',
    },
  });

  const issueSwarmGrant = async (sessionId: string, role: 'coordinator' | 'worker', memberId: string, memberName: string) => {
    const issued = await call('grants.issue', {
      project_id: projectId,
      session_id: sessionId,
      permission_mode: 'read_only',
      modes: ['read'],
      command_profiles: [],
      browser_ids: [],
      visual_origins: [],
      artifact_ids: [],
      approval_tools: [],
      ttl_seconds: 3600,
      swarm: {
        swarm_id: swarmId,
        member_id: memberId,
        member_name: memberName,
        role,
        depth: role === 'coordinator' ? 0 : 1,
        unattended: role === 'worker',
      },
    });
    const bridgeCfg = JSON.parse(await fs.readFile(issued.bridge_config_file, 'utf8'));
    const token = (await fs.readFile(bridgeCfg.token_file, 'utf8')).trim();
    backend!.db
      .prepare(
        `INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(sessionId, projectId, 'local', issued.id, 'antigravity', `key_${sessionId}`, 'hash', '{}', 'running', now, now);
    return { grant: { id: String(issued.id) }, token };
  };

  // Silent coordinator turn A (no conversation_turns row, mimicking suppressMainTurn).
  const turnA = await issueSwarmGrant('sws_silent_a', 'coordinator', coordMemberId, 'coordinator');
  backend!.swarmService.store.updateMemberState(swarmId, 'coordinator', {
    member_state: 'working',
    runtime_state: 'active',
    active_session_id: 'sws_silent_a',
    active_grant_id: turnA.grant.id,
  });
  const opA = ((await host.invoke(turnA.token, request('silent-q-a'))) as any).data;

  // Both include_calls=false and include_calls=true surface the silent question in the host conversation.
  for (const include_calls of [false, true]) {
    const listed = await call('questions.list', {
      project_id: projectId,
      conversation_id: 'swarm-host-chat',
      include_calls,
    });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, opA.id);
    assert.equal(listed[0].conversation_id, 'swarm-host-chat');
  }
  assert.deepEqual(
    await call('questions.list', { project_id: projectId, conversation_id: 'other-chat' }),
    [],
  );

  // Unattended worker question is blocked at Host admission and, even if present in store,
  // must never appear in host conversation or be answerable.
  const workerGrant = await issueSwarmGrant('sws_worker_q', 'worker', 'sm_worker_1', 'helper');
  await assert.rejects(host.invoke(workerGrant.token, request('worker-q')), { code: 'SCOPE_DENIED' });
  const workerStoredOp = host.store.create(
    workerGrant.grant.id,
    'agent_user_input',
    'worker-q-stored',
    request('worker-q-stored').arguments,
  ).operation;
  host.store.finish(workerStoredOp.id, 'running', { state: 'pending' });
  const listedWithWorker = await call('questions.list', {
    project_id: projectId,
    conversation_id: 'swarm-host-chat',
  });
  assert.deepEqual(listedWithWorker.map((q: any) => q.id), [opA.id]);
  await assert.rejects(
    call('questions.answer', { project_id: projectId, question_id: workerStoredOp.id, answers }),
    { code: 'SCOPE_DENIED' },
  );

  // Archived or deleted host conversation hides the silent card and blocks answering.
  for (const field of ['archived_at', 'deleted_at'] as const) {
    backend!.db.prepare(`UPDATE conversations SET ${field}=? WHERE id='swarm-host-chat'`).run(now);
    assert.deepEqual(
      await call('questions.list', { project_id: projectId, conversation_id: 'swarm-host-chat' }),
      [],
    );
    await assert.rejects(
      call('questions.answer', { project_id: projectId, question_id: opA.id, answers }),
      { code: field === 'archived_at' ? 'CONVERSATION_ARCHIVED' : 'CONVERSATION_DELETED' },
    );
    backend!.db.prepare(`UPDATE conversations SET ${field}=NULL WHERE id='swarm-host-chat'`).run();
  }

  const form = (key: string) => ({
    ...request(key, []).arguments, native_tool: 'mcp_elicitation',
    elicitation: { mode: 'form', server_name: 'fixture', message: 'Proceed?',
      requested_schema: { type: 'object', properties: {} } },
  });
  const staleForm = host.store.create(turnA.grant.id, 'agent_user_input', 'old-form', form('old-form')).operation;

  // Coordinator switches to a new active turn B while stale opA remains pending.
  const turnB = await issueSwarmGrant('sws_silent_b', 'coordinator', coordMemberId, 'coordinator');
  backend!.swarmService.store.updateMemberState(swarmId, 'coordinator', {
    member_state: 'working',
    runtime_state: 'active',
    active_session_id: 'sws_silent_b',
    active_grant_id: turnB.grant.id,
  });
  const opB = ((await host.invoke(turnB.token, request('silent-q-b'))) as any).data;

  const afterSwitch = await call('questions.list', {
    project_id: projectId,
    conversation_id: 'swarm-host-chat',
  });
  assert.deepEqual(afterSwitch.map((q: any) => q.id), [opB.id]);
  await assert.rejects(
    call('questions.answer', { project_id: projectId, question_id: opA.id, answers }),
    { code: 'SCOPE_DENIED' },
  );
  await assert.rejects(
    call('questions.respond', { project_id: projectId, question_id: staleForm.id, response: { action: 'decline' } }),
    { code: 'SCOPE_DENIED' },
  );
  // Cancelling stale A leaves active B pending and answerable.
  assert.equal((await call('questions.cancel', { project_id: projectId, question_id: opA.id })).status, 'cancelled');
  const answeredB = await call('questions.answer', { project_id: projectId, question_id: opB.id, answers });
  assert.equal(answeredB.status, 'answered');
  assert.equal(answeredB.conversation_id, 'swarm-host-chat');

  backend!.swarmStore.setSwarmAttention(swarmId, 'Waiting for input');
  const currentForm = host.store.create(turnB.grant.id, 'agent_user_input', 'current-form', form('current-form')).operation;
  const scope = { project_id: projectId, conversation_id: 'swarm-host-chat' };
  assert.deepEqual((await call('questions.list', scope)).map((q: any) => q.id), [currentForm.id]);
  const response = await call('questions.respond', {
    project_id: projectId, question_id: currentForm.id, response: { action: 'decline' },
  });
  assert.equal(response.conversation_id, scope.conversation_id);
  assert.equal(response.elicitation_response.action, 'decline');
  const resolved = { ...scope, include_resolved: true };
  assert.deepEqual((await call('questions.list', resolved)).map((q: any) => q.id), [opB.id, currentForm.id]);

  // Visible turns can match both the regular and the active Swarm grant queries.
  backend!.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('sws_silent_b', scope.conversation_id, 'visible', 'hash', 'Task', 'running', turnB.grant.id, now, now);
  for (const include_calls of [false, true]) {
    const visible = await call('questions.list', { ...resolved, include_calls });
    assert.deepEqual(visible.map((q: any) => q.id), [opB.id, currentForm.id]);
  }
});
