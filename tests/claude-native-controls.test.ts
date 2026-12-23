import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudeLaunchSpec, claudePermissionModes } from '../packages/agent-host/src/claude.ts';
import { createClaudeRuntime, type ClaudeRuntime } from '../packages/agent-host/src/claude-runtime.ts';

const source = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
let n=0,pending;
const finish=()=>send({type:'result',subtype:'success',session_id:'native',uuid:'result-'+n});
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line); appendFileSync(process.env.LOG,line+'\n');
 if(m.type==='control_request'){
   if(m.request.subtype==='initialize')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[{name:'goal',builtin:process.env.GOAL_BUILTIN!=='false'}],...(process.env.RESTORED_GOAL==='yes'?{active_goal:{condition:'fixture explicit goal'}}:{})}}});
   if(m.request.subtype==='set_permission_mode')send({type:'control_response',response:{subtype:process.env.REJECT_MODE==='yes'?'error':'success',request_id:m.request_id,response:{mode:m.request.mode}}});
 }
 if(m.type==='user'){
   n++; send({type:'system',subtype:'init',session_id:'native'});send({...m,session_id:'native'});
   const text=m.message.content[0].text;
   if(text==='approval'){
     send({type:'control_request',request_id:'ask-'+n,request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'echo synthetic'},tool_use_id:'tool-'+n,decision_reason:'explicit ask rule'}});
   }else if(text==='interaction'){
     send({type:'control_request',request_id:'ask-'+n,request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',input:{questions:[]},requires_user_interaction:true}});
   }else{
     if(text.startsWith('/goal ')&&!(text==='/goal clear'&&process.env.SKIP_CLEAR==='yes'))send({type:'active_goal',session_id:'native',value:text==='/goal clear'?null:{condition:text.slice(6),iterations:1}});
     finish();
   }
 }
 if(m.type==='control_response'&&m.response.request_id.startsWith('ask-'))finish();
});
`;

async function fixture(t: TestContext, env: Record<string,string> = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-claude-controls-'));
  const executable = path.join(dir,'fixture.mjs'), log = path.join(dir,'log.jsonl');
  await fs.writeFile(executable,source);
  const runtimes: ClaudeRuntime[] = [];
  t.after(async()=>{
    for(const runtime of runtimes)await runtime.close();
    assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('crossnode-claude-controls-'));
    await fs.rm(dir,{recursive:true});
  });
  return {
    base:{executable:process.execPath,executableArgs:[executable],cwd:dir,mcpConfig:path.join(dir,'mcp.json'),env:{...process.env,LOG:log,...env}},
    own(runtime:ClaudeRuntime){runtimes.push(runtime);return runtime;},
    async read(){return(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));},
  };
}
const turn = {signal:AbortSignal.timeout(10000),emit:()=>{}};

test('execution UID controls bypass enablement without changing ordinary permission modes',()=>{
  for (const permission_mode of ['default','acceptEdits','auto','dontAsk','plan'] as const) {
    const spec=claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),executionUid:0,nativeControls:{permission_mode}});
    assert.equal(spec.args[spec.args.indexOf('--permission-mode')+1],permission_mode);
    assert.equal(spec.args.includes('--allow-dangerously-skip-permissions'),false);
  }
  assert.throws(()=>claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),executionUid:0,nativeControls:{permission_mode:'bypassPermissions'}}),{code:'CLAUDE_STARTUP_ROOT_BYPASS'});
  for(const executionUid of [1000,undefined]) {
    const spec=claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),executionUid,nativeControls:{permission_mode:'bypassPermissions'}});
    assert.equal(spec.args.includes('--allow-dangerously-skip-permissions'),true);
  }
});

test('root guard runs before fork/launch and rejects later bypass without losing the resident context', {timeout:10000},async t=>{
  const descriptor=Object.getOwnPropertyDescriptor(process,'getuid');
  Object.defineProperty(process,'getuid',{configurable:true,value:()=>0});
  t.after(()=>{if(descriptor)Object.defineProperty(process,'getuid',descriptor);else delete (process as {getuid?:unknown}).getuid;});
  let launched=false;
  await assert.rejects(createClaudeRuntime({executable:'nonexistent',cwd:'nonexistent',mcpConfig:'nonexistent',nativeControls:{permission_mode:'bypassPermissions'}},async()=>{launched=true;throw Error('must not launch');}),{code:'CLAUDE_STARTUP_ROOT_BYPASS'});
  assert.equal(launched,false);
  const f=await fixture(t),runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'default'}}));
  await assert.rejects(runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'never submitted',nativeControls:{permission_mode:'bypassPermissions'}}),{code:'CLAUDE_STARTUP_ROOT_BYPASS'});
  assert.equal((await f.read()).filter(m=>m.type==='user').length,0);
  const result=await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'ordinary permitted turn'});
  assert.equal(result.status,'completed');
  assert.equal((await f.read()).filter(m=>m.type==='user').length,1);
});

test('native Claude modes use original permission system and keep diagnostics isolated',()=>{
  for(const mode of claudePermissionModes){
    const args=claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),nativeControls:{provider:'claude',permission_mode:mode}}).args;
    assert.equal(args[args.indexOf('--permission-mode')+1],mode);
    assert.ok(args.includes('--permission-prompt-tool=stdio'));
    assert.ok(!args.includes('--restricted'));
    assert.ok(!args.includes('--setting-sources'));
    assert.ok(!args.includes('--max-turns'));
    assert.ok(!args.includes('--tools'));
    assert.match(args[args.indexOf('--append-system-prompt')+1],/different computer/);
    const diagnostic=claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),nativeControls:{permission_mode:mode},connectionTest:true}).args;
    assert.ok(diagnostic.includes('--restricted'));
    assert.ok(!diagnostic.includes('--permission-mode'));
  }
  assert.throws(()=>claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),nativeControls:{provider:'codex'}}));
  assert.throws(()=>claudeLaunchSpec({mcpConfig:path.resolve('mcp.json'),nativeControls:{permission_mode:'full_access'}}));
});

test('Claude native mode changes are acknowledged before input; plan restores native mode', {timeout:10000}, async t=>{
  const f=await fixture(t);
  const runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'acceptEdits'}}));
  const events:any[]=[];
  for(const mode of ['default','plan','default'] as const)
    await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'hello',mode,emit:e=>events.push(e)});
  const log=await f.read();
  assert.deepEqual(log.filter(m=>m.request?.subtype==='set_permission_mode').map(m=>m.request.mode),['acceptEdits','plan','acceptEdits']);
  assert.deepEqual(events.filter(e=>e.method==='crossnode/nativeControlsApplied').map(e=>e.params.permission_mode),['acceptEdits','plan','acceptEdits']);
  assert.ok(log.findIndex(m=>m.request?.subtype==='set_permission_mode')<log.findIndex(m=>m.type==='user'));
});

test('Claude rejected permission changes send no prompt and never report applied', {timeout:10000}, async t=>{
  const f=await fixture(t,{REJECT_MODE:'yes'}),events:any[]=[];
  const runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'auto'}}));
  await assert.rejects(runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'hello',emit:e=>events.push(e)}),/mode change was rejected/);
  assert.equal((await f.read()).filter(m=>m.type==='user').length,0);
  assert.equal(events.filter(e=>e.method==='crossnode/nativeControlsApplied').length,0);
});

test('even bypass residual prompts go through owner broker, not unconditional allow', {timeout:10000}, async t=>{
  const f=await fixture(t),seen:any[]=[];
  const runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'bypassPermissions'},nativeApproval:async(request,signal)=>{
    assert.equal(signal.aborted,false);seen.push(request);return {behavior:'allow',updatedInput:request.input};
  }}));
  await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'approval'});
  await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'interaction',nativeApproval:async(request)=>{
    seen.push(request);return {behavior:'deny',message:'Structured user response required.'};
  }});
  const decisions=(await f.read()).filter(m=>m.type==='control_response').map(m=>m.response.response);
  assert.deepEqual(decisions.map(m=>m.behavior),['allow','deny']);
  assert.equal(seen.length,1); // Questions never become execution approvals.
  assert.equal(seen[0].decision_reason,'explicit ask rule');
});

test('native approval missing handler is explicit denial, legacy remains restricted', {timeout:10000}, async t=>{
  const f=await fixture(t);
  const runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'default'}}));
  await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'approval'});
  const decision=(await f.read()).find(m=>m.type==='control_response').response.response;
  assert.equal(decision.behavior,'deny');assert.match(decision.message,/approval handler/);
});

test('native Claude goal is one command with native events and no synthetic continuation', {timeout:10000}, async t=>{
  const f=await fixture(t),events:any[]=[];
  const runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'default'}}));
  assert.equal(runtime.capabilities.goal,true);
  await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'ignored',nativeGoal:'all checks pass',emit:e=>events.push(e)});
  const input=(await f.read()).filter(m=>m.type==='user');
  assert.equal(input.length,1);assert.equal(input[0].message.content[0].text,'/goal all checks pass');
  assert.equal(events.filter(e=>e.type==='active_goal').length,1);
});

test('a skill called goal is never treated as native goal support', {timeout:10000}, async t=>{
  const f=await fixture(t,{GOAL_BUILTIN:'false'});
  const runtime=f.own(await createClaudeRuntime({...f.base,nativeControls:{permission_mode:'default'}}));
  assert.equal(runtime.capabilities.goal,false);
  await assert.rejects(runtime.prompt({...turn,prompt:'ignored',nativeGoal:'condition'}),/does not advertise/);
  assert.equal((await f.read()).filter(m=>m.type==='user').length,0);
});

test('ordinary prompts clear restored native goals before input without exposing control results', {timeout:10000}, async t=>{
  const f=await fixture(t,{RESTORED_GOAL:'yes'}),events:any[]=[];
  const runtime=f.own(await createClaudeRuntime({...f.base,resume:'native',nativeControls:{permission_mode:'default'}}));
  await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'normal followup',emit:e=>events.push(e)});
  assert.deepEqual((await f.read()).filter(m=>m.type==='user').map(m=>m.message.content[0].text),['/goal clear','normal followup']);
  assert.equal(events.filter(e=>e.type==='result').length,1);
  assert.equal(events.filter(e=>e.type==='active_goal').length,0);
});

test('missing native goal-clear receipt never starts the ordinary model prompt', {timeout:10000}, async t=>{
  const f=await fixture(t,{SKIP_CLEAR:'yes',RESTORED_GOAL:'yes'});
  const runtime=f.own(await createClaudeRuntime({...f.base,resume:'native',nativeControls:{permission_mode:'default'}}));
  await assert.rejects(runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'normal followup'}),/previous native goal was cleared/);
  assert.deepEqual((await f.read()).filter(m=>m.type==='user').map(m=>m.message.content[0].text),['/goal clear']);
});

test('ordinary resumed chats never send hidden goal commands just because goal is supported', {timeout:10000},async t=>{
 const f=await fixture(t),events:any[]=[];
 const runtime=f.own(await createClaudeRuntime({...f.base,resume:'native',nativeControls:{permission_mode:'bypassPermissions'}}));
 await runtime.prompt({...turn,signal:AbortSignal.timeout(5000),prompt:'normal image question',emit:e=>events.push(e)});
 assert.deepEqual((await f.read()).filter(m=>m.type==='user').map(m=>m.message.content[0].text),['normal image question']);
 assert.ok(events.some(e=>e.type==='result'));
});

test('nonpersistent Claude runner uses native permission ACK and native goal input', {timeout:15000}, async t=>{
  const f=await fixture(t);
  const token=path.join(f.base.cwd,'token'),bridge=path.join(f.base.cwd,'bridge.json'),input=path.join(f.base.cwd,'input.json');
  await fs.writeFile(token,'synthetic'.repeat(8));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(f.base.mcpConfig,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(input,JSON.stringify({provider:'claude',executable:process.execPath,executable_args:f.base.executableArgs,
    mcp_config:f.base.mcpConfig,prompt:'ignored',native_goal:'checks pass',native_controls:{provider:'claude',permission_mode:'default'},
    native_cwd:f.base.cwd,execution_node:'synthetic-node',mode:'default',monitor_stdin:false,timeout_ms:null}));
  const proc=spawn(process.execPath,[fileURLToPath(new URL('../packages/agent-host/src/session-runner.ts',import.meta.url)),input],{
    env:f.base.env,windowsHide:true,stdio:['pipe','pipe','pipe'],
  });
  let output='',errors='';proc.stdout.on('data',chunk=>{output+=chunk;});proc.stderr.on('data',chunk=>{errors+=chunk;});
  t.after(()=>{if(proc.exitCode===null)proc.kill();});
  const code=await new Promise<number|null>((resolve,reject)=>{proc.once('error',reject);proc.once('close',resolve);});
  assert.equal(code,0,errors);
  const events=output.trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(events.some(e=>e.method==='crossnode/nativeControlsApplied'&&e.params.permission_mode==='default'));
  assert.ok(events.some(e=>e.type==='active_goal'));
  assert.equal(events.at(-1).exit_code,0);
  assert.deepEqual((await f.read()).filter(m=>m.type==='user').map(m=>m.message.content[0].text),['/goal checks pass']);
});

test('direct Claude runtime defaults CLAUDE_CODE_ENTRYPOINT and disables native auto memory, preserving explicit values', async () => {
  const observed: Array<string | undefined> = [];
  const autoMemory: Array<string | undefined> = [];
  const capture = async (env: NodeJS.ProcessEnv) => {
    await assert.rejects(
      createClaudeRuntime(
        { executable: process.execPath, cwd: process.cwd(), mcpConfig: path.resolve('mcp.json'), env },
        async launch => {
          observed.push(launch.env.CLAUDE_CODE_ENTRYPOINT);
          autoMemory.push(launch.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY);
          throw Object.assign(new Error('captured'), { code: 'CAPTURED' });
        },
      ),
      { code: 'CAPTURED' },
    );
  };
  await capture({ PATH: process.env.PATH });
  await capture({ PATH: process.env.PATH, CLAUDE_CODE_ENTRYPOINT: '' });
  await capture({ PATH: process.env.PATH, CLAUDE_CODE_ENTRYPOINT: 'custom-entrypoint', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' });
  assert.deepEqual(observed, ['sdk-ts', 'sdk-ts', 'custom-entrypoint']);
  assert.deepEqual(autoMemory, ['1', '1', '0']);
});
