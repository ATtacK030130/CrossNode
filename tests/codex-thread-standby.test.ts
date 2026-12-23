import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {prepareCodexRuntime,type CodexRuntimeOptions} from '../packages/agent-host/src/codex.ts';

async function fixture(t:TestContext,behavior='ok'){
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'cn-thread-warm-'));
  const file=path.join(cwd,'fixture.mjs'),log=path.join(cwd,'wire.jsonl');
  await fs.writeFile(file,`import fs from 'node:fs';import path from 'node:path';import {createInterface} from 'node:readline';
  if(process.argv.includes('generate-json-schema')){
    const dir=process.argv[process.argv.indexOf('--out')+1];
    fs.mkdirSync(path.join(dir,'v2'),{recursive:true});
    fs.writeFileSync(path.join(dir,'ClientRequest.json'),JSON.stringify(['thread/goal/set','thread/goal/get','thread/goal/clear','thread/fork']));
    fs.writeFileSync(path.join(dir,'v2/ThreadForkParams.json'),JSON.stringify({properties:{beforeTurnId:{},deferGoalContinuation:{}}}));
    fs.writeFileSync(path.join(dir,'v2/ThreadGoalSetParams.json'),JSON.stringify({properties:{origin:{},status:{}}}));
    process.exit(0);
  }
  const scenario=${JSON.stringify(behavior)},log=${JSON.stringify(log)};
  const record=method=>fs.appendFileSync(log,method+'\\n');
  const send=x=>console.log(JSON.stringify(x)),cwd=process.cwd();
  const first=!fs.existsSync(log);
  record('boot');let reads=0;
  createInterface({input:process.stdin}).on('line',s=>{
    const m=JSON.parse(s);record(m.method??'reply');
    if(!m.method||!m.id)return;
    const reply=result=>send({id:m.id,result});
    if(m.method==='config/read')return reply({config:{model:scenario==='settings'&&++reads>1?'new':'model'},layers:[],origins:{}});
    if(m.method==='configRequirements/read')return reply({requirements:null});
    if(m.method==='hooks/list'&&scenario==='slow-hooks')return;
    if(m.method==='hooks/list')return reply({data:[{cwd,errors:[],warnings:[],hooks:scenario==='hook'?[{eventName:'sessionStart',enabled:true}]:[]}]});
    if(m.method==='thread/read')return reply({thread:{id:m.params.threadId,status:{type:'notLoaded'},cwd}});
    const refuse=(code,message)=>send({id:m.id,error:{code,message}});
    if(m.method==='thread/goal/get'&&scenario==='missing-goal')return refuse(-32600,'thread not found: owned');
    if(m.method==='thread/resume'&&scenario==='missing-rollout')return refuse(-32600,'no rollout found for thread id owned');
    if(m.method==='thread/resume'&&scenario==='other-refusal')return refuse(-32600,'model is not available');
    if(m.method==='thread/resume'&&scenario==='other-code')return refuse(-32603,'no rollout found for thread id owned');
    if(m.method==='thread/goal/get')return reply(scenario==='unknown'?{}:{goal:scenario==='active'?{status:'active'}:null});
    if(m.method==='thread/goal/set')return reply({goal:{threadId:m.params.threadId,status:m.params.status}});
    if(m.method==='thread/start'||m.method==='thread/resume'||m.method==='thread/fork'){
      const id=m.method==='thread/fork'?'branch':scenario==='wrong'?'foreign':m.params.threadId??'new';
      if(scenario==='hang'&&first)return;
      if(scenario==='early')send({method:'turn/started',params:{threadId:id,turn:{id:'unsolicited'}}});
      return reply({thread:{id,status:{type:'idle'}},cwd,model:'model',reasoningEffort:'medium',
        approvalPolicy:'never',sandbox:{type:'readOnly'},collaborationMode:{mode:'default'}});
    }
    if(m.method==='turn/start'){
      const id='turn';
      reply({turn:{id}});send({method:'turn/started',params:{threadId:m.params.threadId,turn:{id}}});
      send({method:'turn/completed',params:{threadId:m.params.threadId,turn:{id,status:'completed'}}});return;
    }
    reply({});
  });`);
  const observed:string[]=[];
  const options:CodexRuntimeOptions={cwd,env:{...process.env,CODEX_HOME:cwd},executable:process.execPath,executableArgs:[file],
    model:'model',reasoningEffort:'medium',webSearch:'disabled',
    onUnsafeStandby:()=>{observed.push('unsafe')},onThreadStandby:kind=>observed.push(kind)};
  const starter=await prepareCodexRuntime(options);
  const methods=async()=> (await fs.readFile(log,'utf8')).trim().split(/\r?\n/);
  const wait=async(name:string)=>{
    for(let i=0;i<400;i++){if((await methods()).includes(name))return;await delay(10);}
    throw Error('Expected '+name+': '+(await methods()).join(','));
  };
  const begin=()=>starter.beginThread!({kind:'resume',thread_id:'owned'});
  t.after(async()=>{await starter.close();const dir=await fs.realpath(cwd);
    assert.equal(path.dirname(dir),await fs.realpath(os.tmpdir()));assert.ok(path.basename(dir).startsWith('cn-thread-warm-'));
    await fs.rm(dir,{recursive:true});});
  return {options,methods,wait,starter,observed,begin};
}

for(const resume of [false,true])test('native standby preopens exactly one '+(resume?'existing':'new')+' thread without a turn',{timeout:13000},async t=>{
  const f=await fixture(t);
  if(resume)f.begin();else f.starter.beginThread!({kind:'fresh'});
  const method=resume?'thread/resume':'thread/start';
  await f.wait(method);
  assert.ok(!(await f.methods()).includes('turn/start'));
  const rt=await f.starter.activateSession({...f.options,...(resume?{resume:'owned'}:{})});
  assert.deepEqual(f.observed,[resume?'resume':'fresh']);
  assert.equal(rt.sessionId,resume?'owned':'new');
  await assert.rejects(f.starter.activateSession(f.options));
  const events:any[]=[];
  const response=await rt.prompt({prompt:'fixture',signal:AbortSignal.timeout(3000),emit:e=>events.push(e)});
  assert.equal(response.status,'completed');
  const methods=await f.methods();
  assert.equal(methods.filter(m=>m===method).length,1);
  assert.equal(methods.filter(m=>m==='turn/start').length,1);
  assert.ok(methods.filter(m=>m==='config/read').length>=2);
  assert.equal(events.some(e=>e.method==='crossnode/nativeGoalGuard'),false);
  assert.equal(events.filter(e=>e.method==='thread/started').length,1);
  assert.equal(events.filter(e=>e.method==='crossnode/promptAnchor').length,1);
});
for (const fork of [false, true]) test(`#47 foreground ${fork ? 'fork' : 'resume'} audits only the disarmed thread`, async t => {
  const f = await fixture(t, 'active');
  const runtime = await f.starter.activateSession({
    ...f.options,
    ...(fork ? { fork: { source_native_session_id: 'owned', before_turn_id: 'previous' } } : { resume: 'owned' }),
  });
  const events: any[] = [];
  await runtime.prompt({ prompt: 'fixture', signal: AbortSignal.timeout(3000), emit: event => events.push(event) });
  assert.deepEqual(events.filter(e => e.method === 'crossnode/nativeGoalGuard').map(e => e.params), [{
    provider: 'codex', native_session_id: fork ? 'branch' : 'owned', pause_origin: fork ? 'fork_guard' : 'resume_guard',
    previous_status: 'active', resulting_status: 'paused',
  }]);
  assert.equal(events.some(e => e.method === 'crossnode/nativeGoalResult'), false);
  assert.equal((await f.methods()).filter(method => method === 'thread/goal/set').length, 1);
});
for(const scenario of ['active','unknown','hook'])test('speculation leaves '+scenario+' state untouched',async t=>{
  const f=await fixture(t,scenario);f.begin();
  await f.wait(scenario==='hook'?'hooks/list':'thread/goal/get');await delay(100);
  assert.equal(f.starter.alive,true);
  assert.ok(!(await f.methods()).some(m=>['thread/start','thread/resume','turn/start','thread/goal/set'].includes(m)));
});
test('a foreground activation does not wait on slow hook discovery or open twice',{timeout:8000},async t=>{
  const f=await fixture(t,'slow-hooks');f.begin();await f.wait('hooks/list');
  const rt=await f.starter.activateSession({...f.options,resume:'owned',signal:AbortSignal.timeout(2000)});
  assert.equal(rt.sessionId,'owned');
  assert.deepEqual(f.observed,[]);
  assert.equal((await f.methods()).filter(m=>m==='thread/resume').length,1);
});
test('a changed configuration closes the standby before the authorized cold restore',async t=>{
  const f=await fixture(t,'settings');f.begin();await f.wait('thread/resume');
  const rt=await f.starter.activateSession({...f.options,resume:'owned'});await rt.close();
  assert.deepEqual(f.observed,['cold']);assert.equal(rt.sessionId,'owned');
  assert.equal((await f.methods()).filter(m=>m==='boot').length,2);
  assert.ok(!(await f.methods()).includes('turn/start'));
});
test('unexpected pre-claim execution fails closed even in the opening response packet',async t=>{
  const f=await fixture(t,'early');f.begin();await f.wait('thread/resume');
  await assert.rejects(f.starter.activateSession({...f.options,resume:'owned'}));
  assert.ok(f.observed.includes('unsafe'));
  assert.equal((await f.methods()).filter(m=>m==='boot').length,1);
  assert.ok(!(await f.methods()).includes('turn/start'));
});
test('hung native standby has a bounded foreground join and cannot replay input',{timeout:12000},async t=>{
  const f=await fixture(t,'hang');f.begin();await f.wait('thread/resume');
  const rt=await f.starter.activateSession({...f.options,resume:'owned',signal:AbortSignal.timeout(8000)});
  await rt.close();
  assert.equal(rt.sessionId,'owned');
  assert.deepEqual(f.observed,['cold']);assert.ok(!(await f.methods()).includes('turn/start'));
});
for(const scenario of ['missing-goal','missing-rollout'])test('Codex confirming that the saved thread is gone is reported as exactly that: '+scenario,async t=>{
  const f=await fixture(t,scenario);
  await assert.rejects(f.starter.activateSession({...f.options,resume:'owned'}),{code:'NATIVE_SESSION_NOT_FOUND'});
  const methods=await f.methods();
  assert.ok(!methods.includes('turn/start'));assert.ok(!methods.includes('thread/start'),'a new thread never silently replaces the old one');
});
for(const scenario of ['other-refusal','other-code'])test('another Codex refusal never claims the saved thread is gone: '+scenario,async t=>{
  const f=await fixture(t,scenario);
  await assert.rejects(f.starter.activateSession({...f.options,resume:'owned'}),(error:any)=>error.code!=='NATIVE_SESSION_NOT_FOUND');
});
test('a different thread returned by Codex is never used for an input',async t=>{
  const f=await fixture(t,'wrong');
  await assert.rejects(f.starter.activateSession({...f.options,resume:'owned'}),{code:'NATIVE_SESSION_MISMATCH'});
  assert.ok(!(await f.methods()).includes('turn/start'));
});
