import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {projectAssistantOutput,assistantOutputView,type AssistantOutputProjection} from '../packages/coordinator/src/assistant-output.ts';
import {normalizeCodexEvent} from '../packages/agent-host/src/codex.ts';

const objective='Complete the isolated native goal';
const goal=(status='active')=>({threadId:'native-goal',createdAt:123,updatedAt:124,objective,status,tokensUsed:10,timeUsedSeconds:2,tokenBudget:null});
const state=(status='active',iterations=1)=>({method:'crossnode/nativeGoalState',params:{provider:'codex',native_session_id:'native-goal',goal_id:'goal-identity',goal:goal(status),iterations,source:'set'}});
const result=(status='completed',goal_status='complete')=>({method:'crossnode/nativeGoalResult',params:{provider:'codex',native_session_id:'native-goal',goal_id:'goal-identity',status,goal_status,iterations:2}});
const start=(id:string)=>({method:'turn/started',params:{threadId:'native-goal',turn:{id,status:'inProgress'}}});
const message=(turnId:string,id:string,text:string)=>({method:'item/completed',params:{threadId:'native-goal',turnId,item:{id,type:'agentMessage',phase:'final_answer',text}}});
const done=(id:string)=>({method:'turn/completed',params:{threadId:'native-goal',turn:{id,status:'completed'}}});
function projected(native:Record<string,any>){
  return { ...normalizeCodexEvent(native),native,codex_goal_id:'goal-identity',
    ...(native.method==='turn/completed'?{kind:'native.goal.turn.finished'}:{}),
    ...(native.method==='crossnode/nativeGoalResult'?{kind:'turn.finished',status:native.params.status}:{})};
}
test('a native goal projects all owned turns but only its final receipt certifies the final answer',()=>{
  let output:AssistantOutputProjection|undefined;
  for(const native of [state(),start('one'),message('one','answer-one','First round'),done('one'),start('two'),message('two','answer-two','Final round'),state('complete',2)])
    output=projectAssistantOutput('codex',output,projected(native));
  assert.equal(assistantOutputView(output!).status,'streaming');assert.equal(assistantOutputView(output!).final_message_id,null);
  assert.deepEqual(assistantOutputView(output!).messages.map(m=>m.text),['First round','Final round']);
  const foreign={...result(),params:{...result().params,goal_id:'different'}};
  assert.equal(assistantOutputView(projectAssistantOutput('codex',output,projected(foreign))).status,'streaming');
  output=projectAssistantOutput('codex',output,projected(done('two')));
  output=projectAssistantOutput('codex',output,projected(result()));
  const view=assistantOutputView(output);assert.equal(view.status,'completed');assert.equal(view.final_message_id,'codex:answer-two');
  assert.equal(view.messages[0].channel,'progress');
});
test('ordinary Codex projections do not gain multi-turn admission from an unrelated raw start',()=>{
  let output:AssistantOutputProjection|undefined;
  for(const native of [start('one'),message('one','answer-one','First round'),start('two'),message('two','answer-two','Foreign round')])
    output=projectAssistantOutput('codex',output,{...normalizeCodexEvent(native),native});
  assert.deepEqual(assistantOutputView(output!).messages.map(m=>m.text),['First round']);
});

test('one Host goal execution preserves the same grant across native turns and waits for final result', {timeout:15000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-goal-host-'));
  const fixture=await createFixture(path.join(directory,'project')),host=await Host.open(fixture.config);await host.listen();
  const backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'service')});
  let release!:()=>void;
  t.after(async()=>{release?.();await backend.close();await host.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  backend.teamService.scheduler.ports.availableSlots=()=>0;backend.teamService.scheduler.tick=async()=>{};
  const call=async(method:string,params:Record<string,unknown>)=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  const home=path.join(directory,'home');await fs.mkdir(home);
  await call('agent_profiles.create',{id:'codex-goal',name:'Goal fixture',node_id:'local',provider:'codex',executable:process.execPath,web_search:'disabled',native_config:{kind:'codex',home}});
  t.mock.method(backend.conversations.ports,'validate',async()=>{});
  t.mock.method(backend.sessions.scheduler,'acquire',async()=>()=>{});
  let observed=false,runs=0;
  t.mock.method(backend.sessions.conversationRuntimes,'run',async(options:any)=>{
    runs++;options.onDispatch(false);assert.equal(options.args.native_goal_id,'goal-identity');
    const emit=(native:unknown)=>options.collect('stdout',Buffer.from(JSON.stringify(native)+'\n'));
    emit({method:'crossnode/nativeGoalGuard',params:{provider:'codex',native_session_id:'native-goal',
      pause_origin:'resume_guard',previous_status:'active',resulting_status:'paused'}});
    emit({method:'thread/started',params:{thread:{id:'native-goal'}}});
    for(const native of [state(),start('one'),message('one','answer-one','First round'),done('one'),start('two'),message('two','answer-two','Final round'),state('complete',2)])emit(native);
    observed=true;await new Promise<void>(resolve=>{release=resolve;});
    emit(done('two'));emit(result());emit({type:'crossnode.exit',exit_code:0,model_started:true});
  });
  await call('conversations.create',{id:'goal-chat',project_id:host.config.workspace.id,agent_profile_id:'codex-goal',expected_profile_revision:1});
  await call('conversations.send',{conversation_id:'goal-chat',id:'goal-turn',expected_revision:1,idempotency_key:'goal-turn',text:objective,native_goal:objective,native_goal_id:'goal-identity'});
  const wait=async(predicate:()=>boolean)=>{const end=Date.now()+7000;while(!predicate()){if(Date.now()>end)throw Error('Goal fixture did not advance');await delay(10);}};
  await wait(()=>observed);
  assert.equal(backend.sessions.get('goal-turn').status,'running');assert.equal(backend.sessions.live.get('goal-turn')?.responseEnded,false);
  const audit = backend.db.prepare(`SELECT payload_json FROM session_events WHERE session_id='goal-turn'
    AND kind='native.event' AND json_extract(payload_json,'$.native_type')='crossnode/nativeGoalGuard'`).all();
  assert.equal(audit.length, 1);
  const guard = JSON.parse(String(audit[0].payload_json));
  assert.equal(guard.pause_origin, 'resume_guard');
  assert.equal(guard.native.params.native_session_id, 'native-goal');
  assert.equal(guard.codex_goal_id, undefined, 'a guard describes the prior objective, not the newly submitted goal');
  const grant=backend.sessions.get('goal-turn').grant_id;assert.equal(host.store.revoked(grant),false);
  const partial=backend.conversations.getTurn('goal-turn');assert.equal(partial.assistant_output?.status,'streaming');
  assert.deepEqual(partial.assistant_output?.messages.map(m=>m.text),['First round','Final round']);
  release();await wait(()=>backend.sessions.get('goal-turn').status==='succeeded');
  assert.equal(runs,1);assert.equal(backend.sessions.get('goal-turn').native_session_id,'native-goal');
  const final=backend.conversations.getTurn('goal-turn');assert.equal(final.assistant_output?.final_message_id,'codex:answer-two');
  assert.equal(backend.db.prepare("SELECT count(*) n FROM session_events WHERE session_id='goal-turn' AND kind='turn.finished'").get()!.n,1);
  assert.equal(backend.db.prepare("SELECT count(*) n FROM session_events WHERE session_id='goal-turn' AND kind='native.goal.turn.finished'").get()!.n,2);
});
