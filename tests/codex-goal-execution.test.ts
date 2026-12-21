import assert from 'node:assert/strict';
import{test}from'node:test';
import{CodexGoalExecution}from'../packages/agent-host/src/codex-goal.ts';

const snapshot=(status='active')=>({threadId:'thread',objective:'Fixture goal',createdAt:1,updatedAt:2,status,tokensUsed:10,timeUsedSeconds:1,tokenBudget:null});
const event=(status:string)=>({method:'thread/goal/updated',params:{threadId:'thread',goal:snapshot(status)}});
const complete=(id:string,status='completed')=>({method:'turn/completed',params:{threadId:'thread',turn:{id,status}}});
function fixture(){
  const calls:Array<{method:string;params:any}>=[],states:any[]=[],results:any[]=[];let quiet=true;
  let active=snapshot();let interrupt:()=>Promise<void>=async()=>{};let submits=0;
  const run=new CodexGoalExecution({id:'goal-one',objective:'Fixture goal',session:'thread',
    rpc:async(method,params:any)=>{calls.push({method,params});
      if(method==='thread/goal/get')return{goal:active};
      if(method==='thread/goal/clear'){active=null as any;return{cleared:true};}
      active=snapshot(params.status);return{goal:active};},
    state:value=>states.push(value),submitted:()=>{submits++;},quiescent:()=>quiet,
    interrupt:()=>interrupt(),finish:async value=>{results.push(value);},
  });
  return{run,calls,states,results,submits:()=>submits,quiet:(value:boolean)=>{quiet=value;},
    interrupt:(value:()=>Promise<void>)=>{interrupt=value;}};
}
test('one goal owns multiple native turns; completion metadata cannot release running work',async()=>{
  const f=fixture();await f.run.begin(false);assert.equal(f.submits(),1);
  assert.equal(f.run.started('a'),true);await f.run.completed(complete('a'));assert.equal(f.results.length,0);
  assert.equal(f.run.started('b'),true);await f.run.observe(event('complete'));assert.equal(f.results.length,0);
  f.quiet(false);await f.run.completed(complete('b'));assert.equal(f.results.length,0);
  f.quiet(true);await f.run.settle();assert.equal(f.results.length,1);assert.equal(f.results[0].status,'completed');assert.equal(f.results[0].iterations,2);
  await f.run.settle();assert.equal(f.results.length,1);assert.equal(f.run.started('b'),false);
  assert.deepEqual(f.calls.map(v=>v.method),['thread/goal/set']);
});
test('pause receipt waits for matching turn completion and never calls goal clear or submits another prompt',async()=>{
  const f=fixture();await f.run.begin(false);f.run.started('a');
  let entered!:()=>void;const atInterrupt=new Promise<void>(r=>{entered=r;});let release!:()=>void;
  f.interrupt(async()=>{entered();await new Promise<void>(r=>{release=r;});});
  let settled=false;const control=f.run.control('pause').then(()=>{settled=true;});await atInterrupt;
  assert.equal(settled,false);assert.equal(f.results.length,0);
  release();await Promise.resolve();assert.equal(settled,false);
  await f.run.completed(complete('wrong','interrupted'));assert.equal(settled,false);
  await f.run.completed(complete('a','interrupted'));await control;
  assert.equal(f.results[0].status,'cancelled');assert.equal(f.results[0].goal_status,'paused');assert.equal(f.submits(),1);
  assert.deepEqual(f.calls.filter(v=>v.method==='thread/goal/set').map(v=>v.params.origin),['user','user']);
});
test('resume preserves native objective identity; foreign replacement cannot settle the original goal',async()=>{
  const f=fixture();await f.run.begin(true);
  assert.equal(f.calls[1].params.objective,undefined,'resume updates the existing goal without resetting accounting');
  assert.equal(await f.run.observe({method:'thread/goal/updated',params:{threadId:'foreign',goal:{...snapshot('complete'),threadId:'foreign'}}}),false);
  await assert.rejects(f.run.observe({method:'thread/goal/updated',params:{threadId:'thread',goal:{...snapshot('complete'),createdAt:999}}}),{code:'NATIVE_GOAL_MISMATCH'});
  assert.equal(f.results.length,0);
});

test('pause without interrupt confirms the persisted pause while the current turn continues naturally',async()=>{
  const f=fixture();await f.run.begin(false);f.run.started('a');
  f.interrupt(async()=>{assert.fail('interrupt:false must not stop the current reply');});
  await f.run.control('pause',undefined,false);
  assert.equal(f.results.length,0);assert.equal(f.states.at(-1).goal.status,'paused');
  await f.run.completed(complete('a'));assert.equal(f.results[0].status,'cancelled');assert.equal(f.results[0].goal_status,'paused');
});
test('clear confirms the native absence and unfinished child work before reporting stopped',async()=>{
  const f=fixture();await f.run.begin(false);f.quiet(false);
  let settled=false;const control=f.run.control('clear').then(()=>{settled=true;});
  for(let i=0;i<6;i++)await Promise.resolve();assert.equal(settled,false);
  f.quiet(true);await f.run.settle();await control;
  assert.equal(f.results[0].goal_status,'cleared');assert.equal(f.results[0].status,'cancelled');assert.equal(f.results[0].iterations,0);
  assert.equal(f.results[0].pause_origin, 'user_stop');
});

test('#47 only a provably older active notification is ignored after a confirmed pause', async () => {
  const f = fixture();
  await f.run.begin(false);
  f.run.started('a');
  await f.run.control('pause', undefined, false);
  const update = event('active');
  update.params.goal.updatedAt = 1;
  await f.run.observe(update);
  assert.equal(f.run.active, false);
  assert.equal(f.states.at(-1).pause_origin, 'user_pause');
  update.params.goal.updatedAt = 3;
  await f.run.observe(update);
  assert.equal(f.run.active, true);
  assert.equal(f.states.at(-1).pause_origin, undefined);
});

test('#47 repeated pause keeps the user origin, but clear and reactivation do not inherit it', async () => {
  const f = fixture();
  await f.run.begin(false);
  f.run.started('a');
  await f.run.control('pause', undefined, false);
  await f.run.observe(event('paused'));
  assert.equal(f.states.at(-1).pause_origin, 'user_pause');
  await f.run.observe({method:'thread/goal/cleared',params:{threadId:'thread'}});
  assert.equal(f.states.at(-1).pause_origin, 'agent_or_unknown');
  await f.run.observe(event('active'));
  assert.equal(f.states.at(-1).pause_origin, undefined);
  await f.run.observe(event('paused'));
  await f.run.completed(complete('a'));
  assert.equal(f.results[0].pause_origin, 'agent_or_unknown');
});

for (const stop of [false, true]) test(`#47 automatic pause racing ${stop ? 'user stop' : 'native notification'} settles once`, async () => {
  const results: any[] = [];
  let acknowledge!: () => void;
  const run = new CodexGoalExecution({
    id: 'goal-one', objective: 'Fixture goal', session: 'thread',
    rpc: async (method, params: any) => {
      if (method === 'thread/goal/clear') return {cleared:true};
      if (method === 'thread/goal/get') return {goal:null};
      if (params.origin === 'automatic') await new Promise<void>(resolve => { acknowledge = resolve; });
      return {goal:snapshot(params.status)};
    },
    state: () => {}, quiescent: () => true, interrupt: async () => {},
    finish: async value => { results.push(value); },
  });
  await run.begin(false);
  run.started('a');
  const failure = run.completed(complete('a', 'failed'));
  if (stop) await run.control('clear', undefined, false);
  await run.observe(event('paused'));
  assert.equal(results.length, 0);
  acknowledge();
  await failure;
  assert.equal(results.length, 1);
  assert.equal(results[0].goal_status, stop ? 'cleared' : 'paused');
  assert.equal(results[0].pause_origin, stop ? 'user_stop' : 'turn_error');
  assert.equal(results[0].status, 'failed');
});
