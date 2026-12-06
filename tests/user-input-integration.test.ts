import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { BridgeClient } from '../packages/mcp-bridge/src/client.ts';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import { createClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';
import { nativeUserInputBroker } from '../packages/agent-host/src/native-user-input.ts';
import type { UserInputRecord } from '../packages/contracts/src/user-input.ts';
import { createFixture } from '../scripts/fixture.ts';

// This subprocess implements only the native wire protocol. All question storage,
// capability authentication, Bridge HTTP polling and owner answer RPCs are real.
const nativeFixtureSource = String.raw`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const provider=process.env.QUESTION_PROVIDER;
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const session='native-integration',turn='native-turn';
const questions=[
 {id:'language',header:'Language',question:'Which language?',isOther:true,multiSelect:provider==='claude',options:[{label:'TypeScript',description:'Existing code'},{label:'Rust',description:'New language'}]},
 {id:'requirements',header:'Requirements',question:'What should stay unchanged?',isOther:true,options:null}
];
createInterface({input:process.stdin}).on('line',line=>{
 const message=JSON.parse(line);appendFileSync(process.env.QUESTION_LOG,line+'\n');
 if(provider==='codex'){
  if(message.method==='initialize')send({id:message.id,result:{}});
  if(message.method==='config/read')send({id:message.id,result:{config:{}}});
  if(message.method==='thread/start')send({id:message.id,result:{thread:{id:session},model:'fixture-model'}});
  if(message.method==='turn/start'){
   send({id:message.id,result:{turn:{id:turn}}});
   send({method:'turn/started',params:{threadId:session,turn:{id:turn}}});
   send({id:'native-question',method:'item/tool/requestUserInput',params:{threadId:session,turnId:turn,itemId:'question-item',questions,isBlocking:false}});
  }
  if(message.id==='native-question')send({method:'turn/completed',params:{threadId:session,turn:{id:turn,status:'completed'}}});
  if(message.method==='turn/interrupt')send({id:message.id,result:{}});
 }
 if(provider==='claude'){
  if(message.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:message.request_id,response:{}}});
  if(message.type==='user'){
   send({type:'system',subtype:'init',session_id:session});
   send({...message,session_id:session});
   send({type:'control_request',request_id:'native-question',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',input:{questions},requires_user_interaction:true}});
  }
  if(message.type==='control_response')send({type:'result',subtype:'success',session_id:session,uuid:'result-1'});
 }
});
`;

async function fixture(t: TestContext, provider: 'codex' | 'claude', team: boolean) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-question-integration-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  fixture.config.grants[0].modes = ['read'];
  fixture.config.grants[0].permission_mode = 'read_only';
  const host = await Host.open(fixture.config);
  const endpoint = await host.listen();
  const bridge = new BridgeClient({endpoint, token_file:fixture.bridge.token_file});
  const backend = new Backend(host, {connectionServiceDirectory:path.join(directory, 'no-service')});
  backend.teamService.scheduler.ports.availableSlots = () => 0;
  backend.teamService.scheduler.tick = async () => {};
  backend.conversations.ports.launch = () => { throw new Error('Owner RPC must not launch an Agent for a question answer.'); };
  const script = path.join(directory, 'native-fixture.mjs');
  const log = path.join(directory, 'native-wire.jsonl');
  const mcpConfig = path.join(directory, 'mcp.json');
  await fs.writeFile(script, nativeFixtureSource);
  await fs.writeFile(mcpConfig, JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:fixture.bridgeFile}}}}));
  const options = {
    executable:process.execPath, executableArgs:[script], cwd:fixture.root, mcpConfig, model:'fixture-model',
    env:{...process.env, QUESTION_PROVIDER:provider, QUESTION_LOG:log}, stderr:()=>{},
  };
  const runtime = provider === 'codex' ? await createCodexRuntime(options) : await createClaudeRuntime(options);
  t.after(async () => {
    await runtime.close();
    await backend.close();
    await host.close();
    const resolved = await fs.realpath(directory);
    assert.equal(resolved, path.resolve(directory));
    assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-question-integration-'));
    await fs.rm(resolved, {recursive:true});
  });
  const call = async <T>(method:string, params:Record<string, unknown>):Promise<T> =>
    ((await backend.invoke({api_version:'1', request_id:randomUUID(), method, params})) as {data:T}).data;
  const projectId = fixture.config.workspace.id;
  const grant = fixture.config.grants[0];
  await call('agent_profiles.create', {id:'question-profile', name:'Question fixture', node_id:'local', provider, executable:process.execPath, executable_args:[script], web_search:'disabled'});
  if (team) {
    await call('tasks.create', {id:'question-task', project_id:projectId, title:'Native question fixture', description:'No model is used'});
    const created = await backend.teamService.ownerInvoke('teams.create', {
      id:'question-team', project_id:projectId, task_id:'question-task', name:'Question fixture', goal:'Return owner answers',
      members:[{id:'lead', agent_profile_id:'question-profile', expected_profile_revision:1, role:'builder', scope:{modes:['read']}}], supervisor_member_id:'lead',
    }) as {revision:number};
    backend.teamStore.enqueue('question-team', created.revision, {
      id:'question-job', member_id:'lead', title:'Clarify input', prompt:'Ask the owner', access:'read', kind:'work',
    }, {type:'owner'}, 'fixture-enqueue');
    backend.teamStore.start('question-team', backend.teamStore.get('question-team').revision);
    assert.ok(backend.teamStore.claim('question-team', 'question-job', grant.session_id));
    backend.teamStore.bindSession('question-job', grant.session_id, grant.id);
  } else {
    await call('conversations.create', {id:'question-chat', project_id:projectId, agent_profile_id:'question-profile', expected_profile_revision:1});
    const now = new Date().toISOString();
    backend.db.prepare(`INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(grant.session_id,'question-chat','fixture-turn','fixture-hash','Ask the owner','running',grant.id,now,now);
  }
  const scope = {project_id:projectId, ...(team ? {team_id:'question-team'} : {conversation_id:'question-chat'})};
  return {runtime, host, bridge, call, scope, log, projectId};
}

for (const [provider, team] of [['codex',false], ['claude',true]] as const) {
  test(`${provider} native question crosses real Bridge HTTP and owner RPC back into ${team ? 'team' : 'ordinary'} runtime`, {timeout:20_000}, async t => {
    const f = await fixture(t, provider, team);
    const signal = AbortSignal.timeout(10_000);
    const nativeUserInput = nativeUserInputBroker(f.bridge, provider, 'local', signal);
    let completed = false;
    let turnFailure: unknown;
    const turn = f.runtime.prompt({prompt:'Ask the owner for a choice and an answer', signal, emit:()=>{}, nativeUserInput})
      .then(result => { completed = true; return result; }, error => { turnFailure = error; return undefined; });
    let pending:UserInputRecord[] = [];
    for (let attempt=0; attempt<100; attempt++) {
      pending = await f.call<UserInputRecord[]>('questions.list', f.scope);
      if (pending.length || turnFailure || completed) break;
      await delay(30);
    }
    if (turnFailure) throw turnFailure;
    assert.equal(pending.length,1,'The real native request must reach the owner question list.');
    assert.equal(completed,false,'The runtime must remain pending until the owner answers.');
    assert.equal(f.host.store.pendingApprovals().length,0,'A question is never an execution approval.');
    assert.equal(pending[0].provider,provider);
    assert.equal(pending[0].session_id,'p0-session');
    if (team) {
      assert.equal(pending[0].team_id,'question-team');
      assert.equal(pending[0].member_id,'lead');
      assert.equal(pending[0].job_id,'question-job');
      assert.equal(pending[0].conversation_id,null);
    } else {
      assert.equal(pending[0].conversation_id,'question-chat');
      assert.equal(pending[0].team_id,null);
    }
    const answers = [
      {id:pending[0].questions[0].id, selected:provider==='claude'?['TypeScript','Rust']:['TypeScript']},
      {id:pending[0].questions[1].id, selected:[], custom:'Keep the public API unchanged.'},
    ];
    const answered = await f.call<UserInputRecord>('questions.answer',{project_id:f.projectId,question_id:pending[0].id,answers});
    assert.equal(answered.status,'answered');
    assert.deepEqual(answered.answers,answers);
    const result = await turn;
    if (turnFailure) throw turnFailure;
    assert.equal(result?.status,'completed');
    assert.deepEqual(await f.call('questions.list',f.scope),[]);
    const history = await f.call<UserInputRecord[]>('questions.list',{...f.scope,include_resolved:true});
    assert.equal(history.length,1); assert.equal(history[0].status,'answered');
    const wire = (await fs.readFile(f.log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    if (provider==='codex') {
      const response = wire.find(message=>message.id==='native-question');
      assert.deepEqual(response.result,{answers:{language:{answers:['TypeScript']},requirements:{answers:['Keep the public API unchanged.']}}});
      assert.equal(response.error,undefined);
    } else {
      const response = wire.find(message=>message.type==='control_response' && message.response.request_id==='native-question');
      assert.equal(response.response.response.behavior,'allow');
      assert.deepEqual(response.response.response.updatedInput.answers,{'Which language?':'TypeScript, Rust','What should stay unchanged?':'Keep the public API unchanged.'});
      assert.equal(response.response.response.updatedInput.questions.length,2);
    }
    const operation = f.host.store.localGet(pending[0].id);
    assert.equal(operation.status,'succeeded');
    assert.deepEqual(operation.result,{answers});
  });
}
