import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';
import {testPng} from './fixtures/png.ts';

const objective='Complete the fixture goal',compiled=objective+'\nFixture project/permissions/extension context.';
const png=testPng(),image={mime_type:'image/png' as const,image_base64:png.toString('base64'),bytes:png.length,sha256:'sha256:'+createHash('sha256').update(png).digest('hex')};
const fastControls = { provider: 'codex', sandbox_mode: 'read-only', approval_policy: 'never', fast_mode: true } as const;
async function fixture(t:TestContext,mode:'paused'|'mismatch'|'complete'|'lost-inject'|'confirm-fast'='paused'){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-goal-input-')),file=path.join(directory,'server.mjs'),log=path.join(directory,'wire.jsonl');
  await fs.writeFile(file,`import fs from'node:fs';import path from'node:path';import{createInterface}from'node:readline';
if(process.argv.includes('generate-json-schema')){const out=process.argv[process.argv.indexOf('--out')+1];fs.mkdirSync(path.join(out,'v2'),{recursive:true});fs.writeFileSync(path.join(out,'ClientRequest.json'),JSON.stringify(['thread/goal/set','thread/goal/get','thread/goal/clear','turn/interrupt','thread/inject_items']));fs.writeFileSync(path.join(out,'v2/ThreadGoalSetParams.json'),JSON.stringify({properties:{origin:{},status:{}}}));process.exit(0);}
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n');const mode=${JSON.stringify(mode)},goal={threadId:'original',createdAt:5,updatedAt:5,objective:mode==='mismatch'?'A different native goal':${JSON.stringify(objective)},status:mode==='complete'?'complete':'paused',tokensUsed:13,timeUsedSeconds:1,tokenBudget:null};
let fastConfirmed = false;
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='config/read')send({id:m.id,result:{config:{}}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'original'},model:'fixture',reasoningEffort:null,sandbox:'read-only',approvalPolicy:'never',serviceTier:null}});
if(mode === 'confirm-fast' && m.method === 'thread/settings/update') {
  const publish = serviceTier => send({method:'thread/settings/updated',params:{threadId:'original',threadSettings:{
    model:'fixture',effort:null,collaborationMode:m.params.collaborationMode,sandboxPolicy:{type:'readOnly'},approvalPolicy:'never',serviceTier,
  }}});
  send({id:m.id,result:{}});
  publish(null);
  setTimeout(() => { fastConfirmed = true; publish('priority'); }, 60);
}
if(mode === 'confirm-fast' && m.method === 'thread/goal/set' && !fastConfirmed) {
  send({id:m.id,error:{code:-32000,message:'Goal was activated before native Fast confirmation.'}}); return;
}
if(m.method==='thread/goal/get')send({id:m.id,result:{goal}});
if(m.method==='thread/inject_items'&&mode!=='lost-inject')send({id:m.id,result:{}});
if(m.method==='thread/goal/set'){Object.assign(goal,{status:m.params.status??goal.status,objective:m.params.objective??goal.objective});send({id:m.id,result:{goal}});if(goal.status==='active'){
send({method:'turn/started',params:{threadId:'original',turn:{id:'goal-turn',status:'inProgress'}}});
send({method:'thread/goal/updated',params:{threadId:'original',turnId:'goal-turn',goal:{...goal,status:'complete'}}});
send({method:'item/completed',params:{threadId:'original',turnId:'goal-turn',item:{type:'agentMessage',id:'reply',text:'Goal finished.'}}});
send({method:'turn/completed',params:{threadId:'original',turn:{id:'goal-turn',status:'completed'}}});}}
});`);
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[file],cwd:directory,signal:AbortSignal.timeout(8000),
    ...(mode === 'confirm-fast' ? { nativeControls: fastControls } : {})});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const wire=async()=>{const rows=await fs.readFile(log,'utf8');return rows.trim().split('\n').filter(Boolean).map(row=>JSON.parse(row));};
  return{runtime,wire};
}

test('a native goal waits for its requested Fast tier even when model, effort and mode already match', async t => {
  const f = await fixture(t, 'confirm-fast');
  const result = await f.runtime.prompt({
    nativeGoal: objective, nativeGoalId: 'host-goal', prompt: objective,
    signal: AbortSignal.timeout(5000), emit: () => {},
  });
  assert.equal(result.status, 'completed');
  const calls = await f.wire();
  assert.equal(calls.find(row => row.method === 'thread/settings/update')?.params.serviceTier, 'priority');
  assert.equal(calls.filter(row => row.method === 'thread/goal/set').length, 1);
});

for(const value of ['x'.repeat(4001),'   '])test('invalid native objective is rejected before preparing compiled text/image history ('+value.length+')',async t=>{
  const f=await fixture(t);let submissions=0;
  await assert.rejects(f.runtime.prompt({nativeGoal:value,nativeGoalId:'host-goal',prompt:compiled,images:[image],signal:AbortSignal.timeout(6000),emit:()=>{},onSubmissionStarted:()=>submissions++}),{code:'INVALID_REQUEST'});
  const methods=(await f.wire()).map(row=>row.method);assert.equal(submissions,0);assert.equal(methods.includes('thread/inject_items'),false);assert.equal(methods.includes('thread/goal/set'),false);assert.equal(methods.includes('turn/start'),false);
});
for(const [mode,code] of [['mismatch','NATIVE_GOAL_MISMATCH'],['complete','NATIVE_GOAL_COMPLETED']] as const)test('native resume preflight rejects '+mode+' without altering history',async t=>{
  const f=await fixture(t,mode);let submissions=0;
  await assert.rejects(f.runtime.prompt({nativeGoal:objective,nativeGoalId:'host-goal',nativeGoalAction:'resume',prompt:compiled,images:[image],signal:AbortSignal.timeout(6000),emit:()=>{},onSubmissionStarted:()=>submissions++}),{code});
  const calls=await f.wire();assert.equal(calls.filter(row=>row.method==='thread/goal/get').length,1);assert.equal(submissions,0);assert.equal(calls.some(row=>row.method==='thread/inject_items'),false);assert.equal(calls.some(row=>row.method==='thread/goal/set'),false);
});
test('a valid native resume validates once then injects complete input before activating the existing goal',async t=>{
  const f=await fixture(t);let submissions=0;
  const result=await f.runtime.prompt({nativeGoal:objective,nativeGoalId:'host-goal',nativeInputId:'host-execution',nativeGoalAction:'resume',prompt:compiled,images:[image],signal:AbortSignal.timeout(6000),emit:()=>{},onSubmissionStarted:()=>submissions++});
  assert.equal(result.status,'completed');assert.equal(f.runtime.sessionId,'original');assert.equal(submissions,1);
  const calls=await f.wire(),read=calls.findIndex(row=>row.method==='thread/goal/get'),inject=calls.findIndex(row=>row.method==='thread/inject_items'),activate=calls.findIndex(row=>row.method==='thread/goal/set');
  assert.ok(read<inject&&inject<activate);assert.equal(calls.filter(row=>row.method==='thread/goal/get').length,1);assert.equal(calls.filter(row=>row.method==='thread/inject_items').length,1);assert.equal(calls[activate].params.objective,undefined);
  assert.deepEqual(calls[inject].params,{threadId:'original',items:[{type:'message',id:'msg_crossnode_host-execution',role:'user',content:[{type:'input_text',text:compiled},{type:'input_image',image_url:'data:image/png;base64,'+image.image_base64}]}]});
});
test('an unconfirmed native input injection is not repeated and cannot activate a goal',async t=>{
  const f=await fixture(t,'lost-inject'),abort=new AbortController();let submissions=0;
  const run=f.runtime.prompt({nativeGoal:objective,nativeGoalId:'host-goal',nativeInputId:'host-execution',prompt:compiled,images:[image],signal:abort.signal,emit:()=>{},onSubmissionStarted:()=>submissions++});void run.catch(()=>{});
  const end=Date.now()+5000;while(!(await f.wire()).some(row=>row.method==='thread/inject_items')){if(Date.now()>end)throw Error('Fixture injection was not observed');await delay(10);}
  abort.abort();await assert.rejects(run);
  const calls=await f.wire();assert.equal(calls.filter(row=>row.method==='thread/inject_items').length,1);assert.equal(calls.some(row=>row.method==='thread/goal/set'),false);assert.equal(calls.some(row=>row.method==='turn/start'),false);assert.equal(submissions,1);
});
