import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { dshControlsPluginSource, dshManualCompactionSource, resolveDshControlModules } from '../packages/agent-host/src/dsh-session-controls.ts';
import { createDshRuntime, normalizeDshEvent } from '../packages/agent-host/src/dsh.ts';

async function rootFixture(t:any) {
  const tmp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(tmp,'crossnode-dsh-controls-'));
  t.after(async()=>{
    assert.equal(path.dirname(root),tmp);
    assert.ok(path.basename(root).startsWith('crossnode-dsh-controls-'));
    await fs.rm(root,{recursive:true,force:true});
  });
  return root;
}

async function pluginFixture(t:any) {
  const root = await rootFixture(t);
  const server = path.join(root,'server.mjs'), protocol = path.join(root,'protocol.mjs'), llm=path.join(root,'llm.mjs');
  await fs.writeFile(llm,`let id=0;export const createUserMessage=input=>({...input,id:'steered-'+(++id)});`);
  await fs.writeFile(server,`export class HarnessSdkJsonRpcServer {
    constructor(ctx) {this.ctx=ctx;}
    async handleRequest(method,params) { this.ctx.requests.push({method,params});
      return method==='initialize'?{serverInfo:{name:'fixture'}}:method==='session/fork'?{sessionId:'forked'}:method==='session/prompt'?{messageId:'original-message'}:{}; }
    async shutdown() {}
  }`);
  await fs.writeFile(protocol,`export let transport;
    export class JsonRpcLineTransport {constructor(){transport=this;this.asks=[];this.events=[];}onRequest(fn){this.handle=fn;}
    request(method,params,signal){this.asks.push({method,params,signal});return this.answer(method,params,signal);}
    notify(method,params){this.events.push({method,params});}start(){}close(){}async flush(){}}`);
  const plugin = path.join(root,'controls.mjs');
  await fs.writeFile(plugin,dshControlsPluginSource({server,protocol,llm,tokenMeter:'unused',compaction:'unused'}));
  const cleanups: Array<()=>Promise<void>>=[];
  const agent={session:{id:'known'},runMaintenance:()=>{},status:'running',steered:[] as any[],steer(message:any){this.steered.push(message);}};
  let section:any;
  const services=new Map<string,unknown>();
  const ctx:any={requests:[],listeners:{},agents:{get:(id:string)=>id==='known'?agent:undefined},
    systemPrompt:{section:(value:any)=>section=value},
    compaction:{compactNow:async()=>null},provide:(name:string,value:unknown)=>services.set(name,value),get:(name:string)=>services.get(name),emit:()=>{},on:(name:string,listener:any)=>ctx.listeners[name]=listener,
    root:{fiber:{dispose:async()=>{}}},effect:(fn:any)=>cleanups.push(fn())};
  const module = await import(pathToFileURL(plugin).href);
  module.apply(ctx,{exit:()=>{}});
  const wire = (await import(pathToFileURL(protocol).href)).transport;
  t.after(async()=>{for(const cleanup of cleanups)await cleanup();});
  return {ctx,wire,request:(method:string,params:any={})=>wire.handle(method,params),section:()=>section,root};
}

test('DSH resolves the question service from the selected tool transitive dependencies',async t=>{
  const root=await rootFixture(t);
  const install=async(base:string,name:string)=>{
    const directory=path.join(base,'node_modules','@deepseek-ai','dsh-'+name);
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh-'+name,type:'module',exports:'./index.js'}));
    await fs.writeFile(path.join(directory,'index.js'),'export default {};');
    return directory;
  };
  for(const name of ['sdk-jsonrpc-server','sdk-protocol','llm','token-meter','compaction-basic'])await install(root,name);
  const tool=await install(root,'tool-ask-user');
  const service=await install(tool,'user-questions');
  const modules=resolveDshControlModules(path.join(root,'cli.js'));
  assert.equal(modules?.userQuestions?.tool,path.join(tool,'index.js'));
  assert.equal(modules?.userQuestions?.service,path.join(service,'index.js'));
  assert.equal(modules?.nativeToolExecutor,undefined);
  assert.equal(modules?.deepseekAuth,undefined);
  assert.equal(modules?.cordis,undefined);
  const executor=await install(root,'tool-executor-native');
  const auth=await install(root,'deepseek-auth');
  const cordisDir=path.join(root,'node_modules','@deepseek-ai','cordis');
  await fs.mkdir(cordisDir,{recursive:true});
  await fs.writeFile(path.join(cordisDir,'package.json'),JSON.stringify({name:'@deepseek-ai/cordis',type:'module',exports:'./index.js'}));
  await fs.writeFile(path.join(cordisDir,'index.js'),'export const Context = { root: Symbol("cordis.root") };');
  const updated=resolveDshControlModules(path.join(root,'cli.js'));
  assert.equal(updated?.nativeToolExecutor,path.join(executor,'index.js'));
  assert.equal(updated?.deepseekAuth,path.join(auth,'index.js'));
  assert.equal(updated?.cordis,path.join(cordisDir,'index.js'));
});

test('DSH controls shutdown uses Context.root symbol without accessing uninjected ctx.root under Cordis 4.2',async t=>{
  const root=await rootFixture(t);
  const server=path.join(root,'server.mjs'),protocol=path.join(root,'protocol.mjs'),cordis=path.join(root,'cordis.mjs');
  await fs.writeFile(cordis,`export const Context = { root: Symbol.for('crossnode.test.cordis.root') };`);
  await fs.writeFile(server,`export class HarnessSdkJsonRpcServer {async handleRequest(){return {};}async shutdown(){}}`);
  await fs.writeFile(protocol,`export let transport;
    export class JsonRpcLineTransport {constructor(){transport=this;}onRequest(fn){this.handle=fn;}notify(){}start(){}close(){}async flush(){}}`);
  const plugin=path.join(root,'controls.mjs');
  await fs.writeFile(plugin,dshControlsPluginSource({server,protocol,cordis,tokenMeter:'unused',compaction:'unused'}));
  let disposed=0,exitCode:number|undefined;
  const rootSymbol=Symbol.for('crossnode.test.cordis.root');
  const ctx:any={
    [rootSymbol]:{fiber:{dispose:async()=>{disposed++;}}},
    get root(){throw new Error('cannot get property "root" without inject');},
    agents:{get:()=>undefined},
    systemPrompt:{section:()=>{}},
    compaction:{compactNow:async()=>null},
    provide:()=>{},
    get:()=>undefined,emit:()=>{},on:()=>{},effect:()=>()=>{},
  };
  const mod=await import(pathToFileURL(plugin).href);
  const exited=new Promise<number>(resolve=>mod.apply(ctx,{exit:(code:number)=>{exitCode=code;resolve(code);}}));
  const wire=(await import(pathToFileURL(protocol).href)).transport;
  await wire.handle('shutdown',{});
  assert.equal(await exited,0);
  assert.equal(exitCode,0);
  assert.equal(disposed,1);
});

test('DSH generated question provider forwards typed/multiple answers in plan without approval',async t=>{
  const f=await pluginFixture(t);
  await f.request('crossnode/setMode',{sessionId:'known',mode:'plan'});
  const answers={answers:[{id:'q',selected:['A','B'],custom:'Also this'}]};
  f.wire.answer=async()=>answers;
  const questions=[{id:'q',question:'Which?',multiSelect:true,options:[{label:'A'},{label:'B'}]}];
  assert.deepEqual(await f.ctx.listeners['user-questions/request']({agent:f.ctx.agents.get('known'),questions,signal:new AbortController().signal}),answers);
  assert.equal(f.wire.asks[0].method,'crossnode/userInput');
  assert.deepEqual(f.wire.asks[0].params,{requestId:'question-1',sessionId:'known',questions});
});

test('DSH generated question provider abandons the native wait and notifies Crossnode on cancellation',async t=>{
  const f=await pluginFixture(t),abort=new AbortController();
  f.wire.answer=async(_method:string,_params:any,signal:AbortSignal)=>await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
  const pending=f.ctx.listeners['user-questions/request']({agent:f.ctx.agents.get('known'),questions:[{id:'q',question:'Type?'}],signal:abort.signal});
  abort.abort();
  await assert.rejects(pending,/aborted/);
  assert.deepEqual(f.wire.events,[{method:'crossnode/userInputCancelled',params:{requestId:'question-1',sessionId:'known'}}]);
  assert.equal(f.wire.asks[0].signal.aborted,true);
});

test('DSH compact calls native maintenance and waits for its durable completion without a model prompt',async t=>{
  const f=await pluginFixture(t);
  assert.equal((await f.request('initialize')).crossnodeControls.compact,true);
  await f.request('session/resume',{sessionId:'known'});
  let finish!:(value:any)=>void;
  f.ctx.compaction.compactNow=async(agent:any,signal:AbortSignal)=>{
    assert.equal(agent,f.ctx.agents.get('known'));assert.equal(signal.aborted,false);
    return new Promise(resolve=>finish=resolve);
  };
  let done=false;
  const request=f.request('crossnode/compact',{sessionId:'known'}).then((r:any)=>{done=true;return r;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  await assert.rejects(f.request('session/prompt',{sessionId:'known'}),/BUSY/);
  await assert.rejects(f.request('crossnode/compact',{sessionId:'known'}),/BUSY/);
  finish({summarySeq:25,shadowedSeqs:[1,2,3]});
  assert.deepEqual(await request,{status:'completed',sessionId:'known',compacted:true,summary_seq:25,shadowed_count:3});
  assert.equal(f.ctx.requests.some((r:any)=>r.method==='session/prompt'),false);
});

test('DSH compact fails closed on unknown sessions, invalid controls and native persistence errors',async t=>{
  const f=await pluginFixture(t);
  await assert.rejects(f.request('crossnode/compact',{sessionId:'known'}),/UNKNOWN_SESSION/);
  await f.request('session/resume',{sessionId:'known'});
  await assert.rejects(f.request('crossnode/compact',{sessionId:'known',command:'run bash'}),/UNKNOWN_SESSION/);
  f.ctx.compaction.compactNow=async()=>{throw new Error('persistence failed');};
  await assert.rejects(f.request('crossnode/compact',{sessionId:'known'}),/persistence failed/);
  f.ctx.compaction.compactNow=async()=>null;
  assert.deepEqual(await f.request('crossnode/compact',{sessionId:'known'}),{status:'completed',sessionId:'known',compacted:false});
});

test('DSH planning guidance is separate from user text and removed on the next default turn',async t=>{
  const f=await pluginFixture(t);
  assert.equal(f.section().text(),'');
  await f.request('crossnode/setMode',{sessionId:'known',mode:'plan'});
  assert.match(f.section().text(),/Do not modify files/);
  const contentBlocks=[{type:'text',text:'Inspect only'}];
  await f.request('session/prompt',{sessionId:'known',contentBlocks});
  assert.deepEqual(f.ctx.requests.at(-1),{method:'session/prompt',params:{sessionId:'known',contentBlocks}});
  await f.request('crossnode/setMode',{sessionId:'known',mode:'default'});
  assert.equal(f.section().text(),'');
  await assert.rejects(f.request('crossnode/setMode',{sessionId:'known',mode:'bypass'}),/INVALID/);
});

test('DSH steering uses the native next-step inbox once and rejects a stale or ended prompt',async t=>{
  const f=await pluginFixture(t);
  assert.equal((await f.request('initialize')).capabilities.sessionSteer,true);
  await f.request('session/prompt',{sessionId:'known',contentBlocks:[{type:'text',text:'Original'}]});
  const request={id:'control-1',sessionId:'known',expectedMessageId:'original-message',text:'Use this constraint'};
  const first=await f.request('session/steer',request);
  assert.deepEqual(first,{status:'accepted',messageId:'steered-1'});
  assert.deepEqual(await f.request('session/steer',request),first);
  const agent=f.ctx.agents.get('known');
  assert.equal(agent.steered.length,1);assert.deepEqual(agent.steered[0].source,{kind:'user'});
  assert.deepEqual(agent.steered[0].content,[{type:'text',text:'Use this constraint'}]);
  assert.equal((await f.request('session/steer',{...request,text:'Changed'})).reason,'IDEMPOTENCY_CONFLICT');
  assert.equal((await f.request('session/steer',{...request,id:'control-2',expectedMessageId:'old-prompt'})).reason,'TURN_MISMATCH');
  f.ctx.listeners['session/event']({id:'known'},{type:'turn/end'});
  assert.equal((await f.request('session/steer',{...request,id:'control-3'})).status,'rejected');
  assert.equal(agent.steered.length,1);
});

test('DSH steering never starts an idle agent or creates another session',async t=>{
  const f=await pluginFixture(t);await f.request('initialize');
  const request={id:'control',sessionId:'known',expectedMessageId:'original-message',text:'Extra'};
  assert.equal((await f.request('session/steer',request)).reason,'NO_ACTIVE_TURN');
  await f.request('session/prompt',{sessionId:'known',contentBlocks:[{type:'text',text:'Original'}]});
  f.ctx.agents.get('known').status='idle';
  assert.equal((await f.request('session/steer',request)).reason,'NO_ACTIVE_TURN');
  assert.equal(f.ctx.agents.get('known').steered.length,0);
  assert.equal(f.ctx.requests.filter((r:any)=>r.method==='session/prompt').length,1);
});

test('DSH native backend is used for manual compaction without enabling automatic compaction',async t=>{
  const root=await rootFixture(t), base=path.join(root,'base.mjs'), plugin=path.join(root,'manual.mjs');
  await fs.writeFile(base,`export class BasicCompactionEngine {async compactNow(){return 'native';}async compactIfNeeded(){throw Error('automatic');}}`);
  await fs.writeFile(plugin,dshManualCompactionSource(base));
  const Native=(await import(pathToFileURL(plugin).href)).default, value=new Native();
  assert.equal(await value.compactNow(),'native');
  assert.equal(await value.compactIfNeeded(),null);
});

async function runtimeFixture(t:any,behavior='success') {
  let runtime: Awaited<ReturnType<typeof createDshRuntime>> | undefined;
  t.after(async()=>{await runtime?.close();});
  const root=await rootFixture(t);
  const mcpConfig=path.join(root,'mcp.json');
  await fs.writeFile(mcpConfig,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  const script=path.join(root,'fake.mjs');
  await fs.writeFile(script,`import readline from 'node:readline';
    const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
    for await(const line of readline.createInterface({input:process.stdin})) {
      const m=JSON.parse(line);let result={};
      if(m.method==='initialize') {send({jsonrpc:'2.0',method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
        result={serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'},crossnodeControls:{version:1,compact:true,plan:true}};}
      if(m.method==='crossnode/compact') {await new Promise(r=>setTimeout(r,40));
        ${behavior==='reject'?`send({jsonrpc:'2.0',id:m.id,error:{code:-1,message:'compaction failed'}});continue;`:`result={status:'completed',sessionId:m.params.sessionId,compacted:true,summary_seq:2,shadowed_count:1};`}}
      if(m.method==='crossnode/setMode') result={mode:m.params.mode};
      send({jsonrpc:'2.0',id:m.id,result});if(m.method==='shutdown')process.exit();
    }`);
  runtime=await createDshRuntime({cwd:root,mcpConfig,executable:process.execPath,executableArgs:[script],model:'fixture',resume:'known',
    dsh:{home:path.join(root,'home'),provider:'deepseek-official',profile:'crossnode',patches:[]},
    signal:AbortSignal.timeout(10000),stderr:()=>{}});
  return runtime;
}

test('DSH runtime emits completion only after confirmed native compact receipt',async t=>{
  const runtime=await runtimeFixture(t),events:any[]=[];
  const compact=runtime.control({action:'compact',signal:AbortSignal.timeout(5000),emit:e=>events.push(e)});
  assert.equal(events.some(e=>normalizeDshEvent(e).kind==='turn.finished'),false);
  assert.deepEqual(await compact,{status:'completed',sessionId:'known'});
  assert.equal(events.filter(e=>normalizeDshEvent(e).kind==='turn.finished').length,1);
  assert.equal(events.some(e=>e.method==='crossnode/promptAnchor'),false);
});

test('DSH runtime does not report successful compaction after a rejected native request',async t=>{
  const runtime=await runtimeFixture(t,'reject'),events:any[]=[];
  await assert.rejects(runtime.control({action:'compact',signal:AbortSignal.timeout(5000),emit:e=>events.push(e)}));
  assert.equal(events.some(e=>normalizeDshEvent(e).kind==='turn.finished'),false);
  assert.equal(runtime.alive,false);
});
