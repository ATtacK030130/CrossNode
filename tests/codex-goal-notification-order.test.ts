import assert from'node:assert/strict';
import{test}from'node:test';
import fs from'node:fs/promises';
import os from'node:os';
import path from'node:path';
import{createCodexRuntime}from'../packages/agent-host/src/codex.ts';

test('goal completion and the next turn sharing one stdout chunk preserve every native lifecycle boundary',{timeout:10000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-goal-order-')),script=path.join(directory,'cli.mjs');
  await fs.writeFile(script,`import fs from'node:fs';import path from'node:path';import{createInterface}from'node:readline';
    if(process.argv.includes('generate-json-schema')){const out=process.argv[process.argv.indexOf('--out')+1];fs.mkdirSync(path.join(out,'v2'),{recursive:true});
      fs.writeFileSync(path.join(out,'ClientRequest.json'),JSON.stringify(['thread/goal/set','thread/goal/get','thread/goal/clear','turn/interrupt']));
      fs.writeFileSync(path.join(out,'v2/ThreadGoalSetParams.json'),JSON.stringify({properties:{origin:{},status:{}}}));process.exit(0);}
    const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');const goal={threadId:'same',createdAt:1,updatedAt:1,objective:'Ordered goal',status:'active',tokensUsed:0,timeUsedSeconds:0,tokenBudget:null};
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
      if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='config/read')send({id:m.id,result:{config:{}}});
      if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'same'},model:'fixture',reasoningEffort:null}});
      if(m.method==='thread/goal/set'){
        send({id:m.id,result:{goal}});
        const frames=[];for(const id of ['a','b']){
          frames.push({method:'turn/started',params:{threadId:'same',turn:{id,status:'inProgress'}}});
          if(id==='b')frames.push({method:'thread/goal/updated',params:{threadId:'same',turnId:id,goal:{...goal,status:'complete'}}});
          frames.push({method:'item/completed',params:{threadId:'same',turnId:id,item:{type:'agentMessage',id:'message-'+id,text:'Reply '+id}}});
          frames.push({method:'turn/completed',params:{threadId:'same',turn:{id,status:'completed'}}});}
        process.stdout.write(frames.map(frame=>JSON.stringify(frame)).join('\\n')+'\\n');
      }
    });`);
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:directory,signal:AbortSignal.timeout(8000)});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const events:any[]=[];let submissions=0;
  const result=await runtime.prompt({prompt:'Ordered goal',nativeGoal:'Ordered goal',nativeGoalId:'host-goal',signal:AbortSignal.timeout(6000),emit:event=>events.push(event),onSubmissionStarted:()=>{submissions++;}});
  assert.equal(result.status,'completed');assert.equal(result.native_goal_result?.iterations,2);assert.equal(submissions,1);
  assert.deepEqual(events.filter(event=>event.method==='turn/completed').map(event=>event.params.turn.id),['a','b']);
  assert.deepEqual(events.filter(event=>event.method==='crossnode/promptAnchor').map(event=>event.params.turn_id),['a','b']);
  assert.equal(events.filter(event=>event.method==='crossnode/nativeGoalResult').length,1);
  const lastCompletion=events.findIndex(event=>event.method==='turn/completed'&&event.params.turn.id==='b');
  assert.ok(events.findIndex(event=>event.method==='crossnode/nativeGoalResult')>lastCompletion);
});
