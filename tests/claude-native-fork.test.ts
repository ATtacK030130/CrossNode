import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const root=process.cwd();
const SOURCE='11111111-1111-4111-8111-111111111111',CHILD='22222222-2222-4222-8222-222222222222';
const closers=new Map<string,()=>Promise<void>>();
async function temporary(t:TestContext){
  const base=os.tmpdir();
  const dir=await fs.mkdtemp(path.join(base,'crossnode-native-resume-'));
  t.after(async()=>{await closers.get(dir)?.();closers.delete(dir);assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(base));await fs.rm(dir,{recursive:true,force:true});});
  return dir;
}
async function bundle(file:string,entry:string,{stubPlanner=false}={}){
  
  await build({stdin:{contents:entry,resolveDir:root,sourcefile:'candidate-test.ts',loader:'ts'},outfile:file,bundle:true,platform:'node',target:'node18',format:'esm',logLevel:'silent',
    banner:{js:'import {createRequire as fixtureCreateRequire} from "node:module";const require=fixtureCreateRequire(import.meta.url);'},
    plugins:[{name:'isolated-candidate',setup(b){
      if(stubPlanner){
        b.onResolve({filter:/claude-native-fork\.ts$/},()=>({path:'test-native-planner',namespace:'fixture'}));
        b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:
          'export async function prepareClaudeNativeFork(){return {sourceSessionId:'+JSON.stringify(SOURCE)+',expectedChildSessionId:'+JSON.stringify(CHILD)+',resumeSessionAt:"33333333-3333-4333-8333-333333333333",resumeDropsTurn:"44444444-4444-4444-8444-444444444444"};}export async function assertClaudeNativeForkSource(){}'}));
      }

    }}]});
  return import(pathToFileURL(file).href);
}
test('actual compiled version predicate only admits supported stable versions',async t=>{
  const dir=await temporary(t),api=await bundle(path.join(dir,'api.mjs'),"export * from './packages/agent-host/src/claude-native-fork.ts';");
  assert.deepEqual(['2.1.311','2.1.223','2.1.222','custom','2.1.311-beta'].map(api.supportsClaudeNativeForkVersion),[true,true,false,false,false]);
  assert.equal(await api.supportsClaudeNativeForkExecutable(process.execPath,['custom-wrapper.mjs']),false);
});
test('recent exact parent is resolved and later input, partial tail and source mutation cannot qualify',async t=>{
  const dir=await temporary(t),api=await bundle(path.join(dir,'api.mjs'),"export * from './packages/agent-host/src/claude-native-fork.ts';");
  const parent=randomUUID(),target=randomUUID(),file=path.join(dir,'source.jsonl');
  const rows=[{type:'progress',padding:'x'.repeat(1024*1024+1000)},{type:'system',subtype:'informational',uuid:parent,parentUuid:null,sessionId:SOURCE},
    {type:'user',uuid:target,parentUuid:parent,sessionId:SOURCE,message:{role:'user',content:'fixture'}}];
  const original=rows.map(row=>JSON.stringify(row)).join('\n')+'\n';await fs.writeFile(file,original);
  const plan=await api.resolveRecentClaudeFork(file,SOURCE,target);assert.equal(plan.resumeSessionAt,parent);assert.equal(plan.resumeDropsTurn,target);
  await api.assertClaudeNativeForkSource({...plan,expectedChildSessionId:CHILD});
  await fs.appendFile(file,JSON.stringify({...rows.at(-1),uuid:randomUUID()})+'\n');
  assert.equal(await api.resolveRecentClaudeFork(file,SOURCE,target),undefined);
  await assert.rejects(api.assertClaudeNativeForkSource({...plan,expectedChildSessionId:CHILD}),{code:'NATIVE_FORK_UNAVAILABLE'});
  await fs.writeFile(file,original.trimEnd());assert.equal(await api.resolveRecentClaudeFork(file,SOURCE,target),undefined);
  const aborted=new AbortController();aborted.abort();await assert.rejects(api.resolveRecentClaudeFork(file,SOURCE,target,aborted.signal));
});

test('after boundaries retain the final tool carrier and guard only the next final turn',async t=>{
  const dir=await temporary(t),api=await bundle(path.join(dir,'api.mjs'),"export * from './packages/agent-host/src/claude-native-fork.ts';");
  const ids=Array.from({length:7},()=>randomUUID()),file=path.join(dir,'history.jsonl');
  const row=(at:number,type:string,content:any)=>({type,uuid:ids[at],parentUuid:at?ids[at-1]:null,sessionId:SOURCE,message:{role:type==='assistant'?'assistant':'user',content}});
  const rows=[row(0,'user','old'),row(1,'assistant','old reply'),row(2,'user','selected'),
    row(3,'assistant',[{type:'tool_use',id:'tool',name:'Read',input:{}}]),
    row(4,'user',[{type:'tool_result',tool_use_id:'tool',content:'kept result'}]),
    {...row(5,'system',undefined),subtype:'structured_output'},row(6,'user','latest')];
  await fs.writeFile(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const previous=await api.resolveRecentClaudeFork(file,SOURCE,ids[2],undefined,'after');
  assert.equal(previous.resumeSessionAt,ids[5]);assert.equal(previous.resumeDropsTurn,ids[6]);
  assert.equal(await api.resolveRecentClaudeFork(file,SOURCE,ids[0],undefined,'after'),undefined);
  const latest=await api.resolveRecentClaudeFork(file,SOURCE,ids[6],undefined,'after');
  assert.equal(latest.resumeSessionAt,ids[6]);assert.equal(latest.resumeDropsTurn,ids[6]);
  await fs.appendFile(file,JSON.stringify({...row(5,'system',undefined),uuid:randomUUID(),parentUuid:ids[2]})+'\n');
  assert.equal(await api.resolveRecentClaudeFork(file,SOURCE,ids[2],undefined,'after'),undefined);
});

test('expanding tail windows read every byte and parse every record at most once',async t=>{
  const dir=await temporary(t),api=await bundle(path.join(dir,'api.mjs'),"export * from './packages/agent-host/src/claude-native-fork.ts';");
  const file=path.join(dir,'history.jsonl'),parent=randomUUID(),target=randomUUID();
  const rows=[{type:'system',uuid:parent,sessionId:SOURCE},
    {type:'user',uuid:target,parentUuid:parent,sessionId:SOURCE,message:{role:'user',content:'last input'}},
    ...Array.from({length:7500},(_,i)=>({type:'progress',i,text:'多字节'.repeat(90)}))];
  const bytes=Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n');await fs.writeFile(file,bytes);
  const metrics={read_bytes:0,parsed_records:0,windows:0};
  const plan=await api.resolveRecentClaudeFork(file,SOURCE,target,undefined,undefined,metrics);
  assert.equal(plan.resumeSessionAt,parent);assert(metrics.windows>=3);assert.equal(metrics.read_bytes,bytes.length);assert.equal(metrics.parsed_records,rows.length);
});

async function runtimeFixture(t:TestContext,mode:string){
  const dir=await temporary(t),api=await bundle(path.join(dir,'api.mjs'),"export {createClaudeRuntime} from './packages/agent-host/src/claude-runtime.ts';",{stubPlanner:true});
  const script=path.join(dir,'fake.mjs'),log=path.join(dir,'input.jsonl');
  await fs.writeFile(script,String.raw`import {createInterface} from 'node:readline';import fs from 'node:fs';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n'),log=process.env.FIXTURE_LOG;
fs.appendFileSync(log,JSON.stringify({argv:process.argv.slice(2)})+'\n');
createInterface({input:process.stdin}).on('line',line=>{const v=JSON.parse(line);fs.appendFileSync(log,line+'\n');
 if(v.type==='control_request'){
  if(v.request.subtype==='initialize'&&process.env.FIXTURE_MODE==='guard'){send({type:'result',subtype:'error_during_execution',is_error:true,session_id:process.env.FIXTURE_CHILD,errors:['Resume rejected by --resume-drops-turn: PRIVATE_SUFFIX']});return;}
  if(v.request.subtype==='initialize'&&process.env.FIXTURE_MODE==='missing'){send({type:'result',subtype:'error_during_execution',is_error:true,session_id:process.env.FIXTURE_CHILD,errors:['No message found with message.uuid of: PRIVATE_SUFFIX']});return;}
  send({type:'control_response',response:{subtype:'success',request_id:v.request_id,response:{mode:v.request.mode}}});
  if(v.request.subtype==='initialize')send({type:'system',subtype:'session_title_changed',session_id:process.env.FIXTURE_CHILD});
  return;
 }
 if(v.type!=='user')return;const id=process.env.FIXTURE_MODE==='wrong'?process.env.FIXTURE_SOURCE:process.env.FIXTURE_CHILD;
 send({type:'system',subtype:'init',session_id:id});send({...v,session_id:id});
 send({type:'result',subtype:'success',is_error:false,session_id:id,uuid:'result-'+v.uuid,result:'fixture'});
}).on('close',()=>process.exit(0));`);
  const options={executable:process.execPath,executableArgs:[script],cwd:dir,mcpConfig:path.join(dir,'mcp.json'),
    env:{...process.env,FIXTURE_LOG:log,FIXTURE_MODE:mode,FIXTURE_SOURCE:SOURCE,FIXTURE_CHILD:CHILD},
    fork:{source_native_session_id:SOURCE,before_message_id:'44444444-4444-4444-8444-444444444444'},nativeControls:{provider:'claude',permission_mode:'default'},signal:AbortSignal.timeout(8000)};
  return {api,options,own:(runtime:any)=>{closers.set(dir,()=>runtime.close());return runtime;},read:async()=>(await fs.readFile(log,'utf8')).trim().split('\n').map((line:string)=>JSON.parse(line))};
}
test('planned ID remains unpublished until a verified active native frame and permission ACK precedes user input',async t=>{
  const f=await runtimeFixture(t,'success'),runtime=f.own(await f.api.createClaudeRuntime(f.options));
  assert.equal(runtime.sessionId,undefined);const events:any[]=[];
  const result=await runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(3000),emit:(value:any)=>events.push(value)});
  assert.equal(runtime.sessionId,CHILD);assert.equal(result.sessionId,CHILD);
  const log=await f.read(),args=log[0].argv;
  assert.equal(args[args.indexOf('--resume')+1],SOURCE);assert.equal(args[args.indexOf('--session-id')+1],CHILD);
  assert.equal(args[args.indexOf('--resume-drops-turn')+1],'44444444-4444-4444-8444-444444444444');
  assert.ok(log.findIndex((v:any)=>v.request?.subtype==='set_permission_mode')<log.findIndex((v:any)=>v.type==='user'));
  assert.ok(log.find((v:any)=>v.type==='user').session_id===undefined||log.find((v:any)=>v.type==='user').session_id==='');
  assert.ok(events.some(v=>v.type==='system'&&v.subtype==='init'&&v.session_id===CHILD));
});
test('source ID cannot bind a native fork even before the current input echo',async t=>{
  const f=await runtimeFixture(t,'wrong'),runtime=f.own(await f.api.createClaudeRuntime(f.options));
  await assert.rejects(runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(3000),emit(){}}),{code:'NATIVE_SESSION_MISMATCH'});
  assert.notEqual(runtime.sessionId,SOURCE);
});
for(const [mode,code] of [['guard','NATIVE_FORK_REJECTED'],['missing','NATIVE_FORK_UNAVAILABLE']])
test('pre-initialize '+mode+' refusal sends no user input and does not leak native error text',async t=>{
  const f=await runtimeFixture(t,mode);let failure:any;
  try{await f.api.createClaudeRuntime(f.options);}catch(error){failure=error;}
  assert.equal(failure?.code,code);assert.ok(!String(failure?.message).includes('PRIVATE_SUFFIX'));
  assert.equal((await f.read()).filter((v:any)=>v.type==='user').length,0);
});
