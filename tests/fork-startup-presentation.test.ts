import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activityHint,advanceNativeActivity,nativeSessionActivity} from '../packages/coordinator/src/session-activity.ts';
import {runtimeFailure,runtimeFailurePhase} from '../packages/agent-host/src/runtime-failure.ts';
import {runtimeTransportLoss,readRuntimeTransportDiagnostic} from '../packages/coordinator/src/runtime-transport-loss.ts';
import {recordedActivity,conversationActivity,startupActivityElapsed} from '../packages/workbench/src/lib-agent-activity.ts';
import {animationSlotFor,animationSlotLabel,resolveAnimationFrame} from '../packages/workbench/src/lib-animation-player.ts';
import {animationPackDefinitionSchema,animationSlots} from '../packages/teams/src/animation-contracts.ts';
import {bridgeStartup} from '../packages/workbench/src/lib-bridge-startup.ts';
import {buildSteps} from '../packages/workbench/src/lib-steps.ts';
import {setLocale} from '../packages/workbench/src/lib-i18n.ts';

test('native fork preparation has its own startup phase, timer and history-preserving explanation',()=>{
  const notice={method:'crossnode/runtimeProgress',params:{phase:'forking_session'}};
  const hint=nativeSessionActivity('claude','native.event',notice)!;
  assert.equal(hint.phase,'forking_session');
  assert.equal(runtimeFailurePhase('preparing_bridge',notice),'forking_session');
  assert.equal(readRuntimeTransportDiagnostic(runtimeTransportLoss({source:'ssh_connection',level:'client-timeout'},
    {phase:'forking_session',accepted:true}))?.phase,'forking_session');
  const active=advanceNativeActivity({native:activityHint('preparing_bridge','lifecycle')},hint,notice.method);
  assert.equal(active.native.phase,'forking_session');
  const working={native:activityHint('responding')};
  assert.deepEqual(advanceNativeActivity(working,hint,notice.method),working,'late startup cannot replace real model output');
  const updated_at='2026-11-09T11:41:00.491Z';
  const view=conversationActivity({status:'running',session:{runtime:{activity:{...hint,updated_at}}}});
  assert.equal(view.label,'准备会话分支');assert.doesNotMatch(view.label,/MCP/);
  assert.match(view.detail!,/整理历史.*原会话历史保留/);
  assert.equal(startupActivityElapsed(view,Date.parse(updated_at)+30207),30207);
  assert.equal(animationSlotFor({state:'starting',activityPhase:'forking_session'}),'forking_session');
  assert.equal(animationSlotFor({state:'failed',activityPhase:'forking_session'}),'failed');
  assert.ok(animationSlots.includes('forking_session'));
  const pack=animationPackDefinitionSchema.parse({name:'Existing pack',slots:{starting:{media_ids:['start']}}});
  assert.equal(resolveAnimationFrame(pack,[],'forking_session').clip?.media_ids[0],'start','existing startup animation remains the fallback');
  setLocale('en');
  try{
    assert.equal(recordedActivity({...hint,updated_at})?.label,'Preparing conversation branch');
    assert.equal(animationSlotLabel('forking_session'),'Preparing conversation branch');
  }finally{setLocale('zh-CN');}
});

test('fork timeout and safe helper reasons remain actionable without leaking native exception details',()=>{
  const context={code:'PERSISTENT_RUNTIME_FAILED',provider:'claude',phase:'forking_session'} as const;
  const failure=runtimeFailure({code:'NATIVE_FORK_TIMEOUT',reason:'helper_timeout',stage:'reading_history',message:'PRIVATE'},context);
  assert.equal(failure.underlying_code,'NATIVE_FORK_TIMEOUT');assert.equal(failure.fork_stage,'reading_history');
  assert.match(failure.message,/超时.*尚未发送.*上下文.*保留/);assert.match(failure.message,/重试/);
  assert.doesNotMatch(failure.message,/不支持|PRIVATE/);
  for(const reason of ['history_read_failed','history_unavailable','anchor_not_found','anchor_ambiguous','fork_copy_failed','invalid_result','helper_start_failed']){
    const value=runtimeFailure({code:'NATIVE_FORK_UNAVAILABLE',reason,stage:'copying_history',message:'PRIVATE'},context);
    assert.equal(value.reason,reason);assert.equal(value.fork_stage,'copying_history');assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);
  }
  const unknown=runtimeFailure({code:'NATIVE_FORK_UNAVAILABLE',reason:'PRIVATE',stage:'PRIVATE'},context);
  assert.equal(unknown.reason,'native_fork_unavailable');assert.equal(unknown.fork_stage,undefined);
  assert.doesNotMatch(JSON.stringify(unknown),/PRIVATE/);
  const cancelled=runtimeFailure({code:'CANCELLED',reason:'helper_timeout'},context);
  assert.equal(cancelled.underlying_code,'CANCELLED');assert.equal(cancelled.reason,'cancelled');
  const steps=buildSteps('claude',[{sequence:1,kind:'native.event',payload:{native:failure}}],true);
  assert.equal(steps.length,1);assert.equal(steps[0].failure?.reason,'Prepare conversation branch');
  assert.equal(steps[0].diagnostic?.underlying_code,'NATIVE_FORK_TIMEOUT','codes live in the expandable diagnostic');
  assert.match(steps[0].target,/超时/);assert.doesNotMatch(steps[0].failure!.reason,/MCP/);
});

test('startup timing isolates fork work, including a timeout before the CLI or model starts',()=>{
  const base=Date.parse('2026-11-09T11:41:00.491Z');
  const event=(sequence:number,ms:number,kind:string,payload:unknown)=>({sequence,session_id:'fork-turn',kind,payload,created_at:new Date(base+ms).toISOString()});
  const events=[event(1,-11700,'session.activity',{phase:'preparing_runtime'}),
    event(2,-10,'session.activity',{phase:'preparing_bridge'}),event(3,0,'session.activity',{phase:'forking_session'}),
    event(4,30207,'native.event',{native:{type:'crossnode.error',phase:'forking_session',underlying_code:'NATIVE_FORK_TIMEOUT'}})];
  const summary=bridgeStartup(events,'fork-turn');
  assert.equal(summary.stages.find(stage=>stage.id==='fork')?.milliseconds,30207);
  assert.equal(summary.stages.find(stage=>stage.id==='agent')?.milliseconds,null);
  assert.equal(summary.stages.find(stage=>stage.id==='first_output')?.milliseconds,null);
  assert.equal(bridgeStartup(events.slice(0,3),'fork-turn').stages.find(stage=>stage.id==='fork')?.milliseconds,null,
    'an ongoing fork is not recorded as completed');
});
