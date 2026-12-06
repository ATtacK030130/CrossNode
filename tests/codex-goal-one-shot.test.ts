import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {agentEnvironment} from '../packages/agent-host/src/runtime-settings.ts';

const objective='Complete the isolated one-shot fixture goal.';
const nativeId='one-shot-native';
function alive(pid:number){try{process.kill(pid,0);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return false;throw error;}}
async function run(t:TestContext,mode:'new'|'resume'|'eof'){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-goal-one-shot-'));
  const home=path.join(directory,'home');await fs.mkdir(home);
  const script=path.join(directory,'app-server.mjs'),log=path.join(directory,'wire.jsonl'),pidFile=path.join(directory,'owned-pid');
  await fs.writeFile(script,`import fs from'node:fs';import path from'node:path';import{createInterface}from'node:readline';
    if(process.argv.includes('generate-json-schema')){const out=process.argv[process.argv.indexOf('--out')+1];fs.mkdirSync(path.join(out,'v2'),{recursive:true});
      fs.writeFileSync(path.join(out,'ClientRequest.json'),JSON.stringify(['thread/goal/set','thread/goal/get','thread/goal/clear','turn/interrupt']));
      fs.writeFileSync(path.join(out,'v2/ThreadGoalSetParams.json'),JSON.stringify({properties:{origin:{},status:{}}}));process.exit(0);}
    fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));
    const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
    let goal={threadId:${JSON.stringify(nativeId)},createdAt:1,updatedAt:1,objective:${JSON.stringify(objective)},status:${JSON.stringify(mode==='resume'?'paused':'active')},tokensUsed:0,timeUsedSeconds:0,tokenBudget:null};
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
      if(m.method==='initialize')send({id:m.id,result:{}});
      else if(m.method==='config/read')send({id:m.id,result:{config:{model:'fixture-model'}}});
      else if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:${JSON.stringify(nativeId)}},model:'fixture-model',reasoningEffort:null,collaborationMode:{mode:'default'}}});
      else if(m.method==='model/list')send({id:m.id,result:{data:[],nextCursor:null}});
      else if(m.method==='account/rateLimits/read')send({id:m.id,result:{rateLimits:null}});
      else if(m.method==='thread/goal/get')send({id:m.id,result:{goal}});
      else if(m.method==='thread/goal/set'){
        goal={...goal,status:m.params.status};send({id:m.id,result:{goal}});
        if(m.params.status!=='active')return;
        const frames=[];
        for(const id of ${JSON.stringify(mode==='eof'?['first']:['first','second'])}){
          frames.push({method:'turn/started',params:{threadId:goal.threadId,turn:{id,status:'inProgress'}}});
          if(${JSON.stringify(mode)}==='eof')break;
          frames.push({method:'item/completed',params:{threadId:goal.threadId,turnId:id,item:{type:'agentMessage',id:'reply-'+id,text:'Fixture '+id}}});
          if(id==='second'){goal={...goal,status:'complete',tokensUsed:20};frames.push({method:'thread/goal/updated',params:{threadId:goal.threadId,turnId:id,goal}});}
          frames.push({method:'turn/completed',params:{threadId:goal.threadId,turn:{id,status:'completed'}}});
        }
        process.stdout.write(frames.map(frame=>JSON.stringify(frame)).join('\\n')+'\\n');
      }else if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:goal.threadId,turn:{id:'first',status:'interrupted'}}});}
      else if(m.id!==undefined)send({id:m.id,error:{code:-32601,message:'No other fixture method is implemented.'}});
    });`);
  const token=path.join(directory,'token'),bridge=path.join(directory,'bridge.json'),mcp=path.join(directory,'mcp.json'),input=path.join(directory,'input.json');
  await fs.writeFile(token,'synthetic-only'.repeat(8));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(input,JSON.stringify({provider:'codex',executable:process.execPath,executable_args:[script],mcp_config:mcp,
    native_cwd:directory,prompt:objective,native_goal:objective,native_goal_id:'host-goal-one-shot',
    ...(mode==='resume'?{resume:nativeId,native_goal_action:'resume'}:{}),monitor_stdin:true,timeout_ms:null}));
  const child=spawn(process.execPath,[path.resolve('packages/agent-host/src/codex-runner.ts'),input],
    {cwd:directory,env:{...agentEnvironment([]),CODEX_HOME:home},windowsHide:true,stdio:['pipe','pipe','pipe']});
  const events:any[]=[];let stdout='',stderr='',eof=false,timedOut=false;
  const closed=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  const guard=setTimeout(()=>{timedOut=true;child.kill();},8000);
  child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>stderr+=chunk);
  child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
    stdout+=chunk;
    for(;;){const end=stdout.indexOf('\n');if(end<0)break;const event=JSON.parse(stdout.slice(0,end));stdout=stdout.slice(end+1);events.push(event);
      if(mode==='eof'&&!eof&&event.method==='turn/started'){eof=true;child.stdin.end();}}
  });
  t.after(async()=>{
    clearTimeout(guard);if(child.exitCode===null&&child.signalCode===null)child.kill();await closed.catch(()=>{});
    const pid=Number(await fs.readFile(pidFile,'utf8').catch(()=>''));if(pid&&alive(pid)){try{process.kill(pid);}catch{}}
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});
  });
  const code=await closed.finally(()=>clearTimeout(guard));
  assert.equal(timedOut,false,'The runner must finish without forced test cleanup: '+stderr);
  const pid=Number(await fs.readFile(pidFile,'utf8'));assert.ok(Number.isInteger(pid)&&pid>0);
  const end=Date.now()+1500;while(alive(pid)&&Date.now()<end)await delay(10);
  assert.equal(alive(pid),false,'The source runner must reap its owned App Server before exiting');
  const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(calls.filter(call=>call.method==='turn/start').length,0,'The native goal creates its own turns without a duplicate prompt');
  assert.equal(calls.filter(call=>call.method==='thread/goal/set'&&call.params.status==='active').length,1);
  assert.equal(events.filter(event=>event.type==='crossnode.exit').length,1);
  assert.equal(events.some(event=>event.type==='crossnode.error'),false,stderr);
  return{code,events,calls,eof};
}

for(const mode of ['new','resume'] as const)test('one-shot source Codex runner preserves a multi-turn native goal: '+mode,{timeout:15000},async t=>{
  const result=await run(t,mode);assert.equal(result.code,0);
  assert.deepEqual(result.events.filter(event=>event.method==='turn/completed').map(event=>event.params.turn.id),['first','second']);
  const anchors=result.events.filter(event=>event.method==='crossnode/promptAnchor');assert.equal(anchors.length,2);
  assert.ok(anchors.every(event=>event.params.native_session_id===nativeId&&event.params.goal_id==='host-goal-one-shot'));
  const completion=result.events.filter(event=>event.method==='crossnode/nativeGoalResult');assert.equal(completion.length,1);
  assert.equal(completion[0].params.iterations,2);assert.equal(completion[0].params.status,'completed');assert.equal(completion[0].params.goal_id,'host-goal-one-shot');assert.equal(completion[0].params.native_session_id,nativeId);
  assert.ok(result.events.indexOf(completion[0])>result.events.findLastIndex(event=>event.method==='turn/completed'));
  const set=result.calls.find(call=>call.method==='thread/goal/set'&&call.params.status==='active');
  assert.equal(set.params.origin,'user');assert.equal(set.params.objective,mode==='resume'?undefined:objective);
  assert.equal(result.calls.some(call=>call.method==='thread/resume'),mode==='resume');
  assert.equal(result.events.at(-1).exit_code,0);assert.equal(result.events.at(-1).cancelled,false);
});

test('one-shot native goal responds to input EOF and leaves no owned App Server process',{timeout:15000},async t=>{
  const result=await run(t,'eof');assert.equal(result.eof,true);assert.equal(result.code,1);
  const exit=result.events.find(event=>event.type==='crossnode.exit');assert.equal(exit.exit_code,1);assert.equal(exit.cancelled,true);assert.equal(exit.stop_reason,'cancelled');
  assert.equal(result.events.some(event=>event.method==='crossnode/nativeGoalResult'&&event.params.status==='completed'),false);
});
