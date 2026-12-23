import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dshControlsPluginSource, resolveDshControlModules } from '../packages/agent-host/src/dsh-session-controls.ts';
import { createDshRuntime, dshGuardSourceForMode, prepareDshProfile } from '../packages/agent-host/src/dsh.ts';

async function temporary(t:any) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-dsh-subagents-'));
  t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-dsh-subagents-'));await fs.rm(root,{recursive:true,force:true});});
  return root;
}

async function fixture(t:any) {
  const root=await temporary(t),server=path.join(root,'server.mjs'),protocol=path.join(root,'protocol.mjs'),sandbox=path.join(root,'sandbox.mjs'),approval=path.join(root,'approval.mjs');
  await fs.writeFile(server,`export class HarnessSdkJsonRpcServer {constructor(ctx){this.ctx=ctx;}async handleRequest(method,params){this.ctx.requests.push({method,params});if(method==='session/wait')await this.ctx.waitRoot();return method==='initialize'?{}:method==='session/prompt'?{messageId:'m'}:{}}async shutdown(){}}`);
  await fs.writeFile(protocol,`export let wire;export class JsonRpcLineTransport {constructor(){wire=this;this.events=[];this.asks=[];}onRequest(fn){this.handle=fn;}notify(method,params){this.events.push({method,params});}async request(method,params){this.asks.push({method,params});return this.answer?this.answer(method,params):{behavior:'allow'};}start(){}close(){}async flush(){}}`);
  await fs.writeFile(sandbox,`export const setSandboxMode=(s,mode)=>s.append('sandbox/mode',{mode});`);
  await fs.writeFile(approval,`export const setApprovalPolicy=(s,policy)=>s.append('approval/policy',{policy});`);
  const modules={server,protocol,tokenMeter:'unused',compaction:'unused',nativePermissions:{sandboxPolicy:sandbox,approval,plugins:[]}};
  const plugin=path.join(root,'controls.mjs');await fs.writeFile(plugin,dshControlsPluginSource(modules,true));
  const listeners=new Map<string,Function[]>(),cleanups:Function[]=[],agents=new Map<string,any>(),services=new Map<string,any>();
  const publishing=new Set<string>();
  const makeAgent=(id:string,parent?:string)=>{const agent={id,session:{id,header:{id,...(parent?{origin:'subagent',parentSession:parent}:{})},mode:'read-only',policy:'never',log:[] as any[],append(type:string,data:any){
    if(publishing.has(id))throw new Error('session append cannot reenter while another append is being published');
    this.log.push({type,...data});if(type==='sandbox/mode')this.mode=data.mode;if(type==='approval/policy')this.policy=data.policy;
  }},options:{model:'fixture-model'},status:'idle'};agents.set(id,agent);return agent;};
  const rootAgent=makeAgent('root');
  const subagentService={interrupts:[] as any[],interrupt:(id:string,authority:any)=>subagentService.interrupts.push({id,authority}),waitForChildren:async(_root:any)=>false};
  services.set('subagents',subagentService);services.set('sandboxPolicy',{resolve:({session}:any)=>({mode:session.mode})});services.set('approval',{overrideOf:(session:any)=>session.policy});
  const ctx:any={requests:[],waitRoot:async()=>{},agents:{get:(id:string)=>agents.get(id)},get:(key:string)=>services.get(key),provide:(key:string,value:any)=>services.set(key,value),
    on:(event:string,fn:Function)=>listeners.set(event,[...(listeners.get(event)??[]),fn]),emit:()=>{},systemPrompt:{section:()=>{}},compaction:{compactNow:()=>{}},root:{fiber:{dispose:async()=>{}}},effect:(fn:Function)=>cleanups.push(fn())};
  (await import(pathToFileURL(plugin).href)).apply(ctx,{exit:()=>{}});
  const wire=(await import(pathToFileURL(protocol).href)).wire;
  t.after(async()=>{for(const cleanup of cleanups)await cleanup();});
  const event=(name:string,...args:any[])=>{const id=name==='session/event'?String(args[0].id):undefined;if(id)publishing.add(id);
    try{for(const fn of listeners.get(name)??[])fn(...args);}finally{if(id)publishing.delete(id);}};
  const preStep=async(agent:any)=>{for(const fn of listeners.get('agent/pre-step')??[])await fn({agent},async()=>({kind:'continue'}));};
  await wire.handle('crossnode/setPermissions',{sessionId:'root',sandbox_mode:'workspace-write',approval_policy:'ask'});
  await wire.handle('session/prompt',{sessionId:'root'});
  event('session/event',rootAgent.session,{type:'turn/start'});
  await preStep(rootAgent);
  return {root,rootAgent,wire,ctx,event,preStep,makeAgent,services,subagentService,listeners,modules};
}

test('DSH applies policies outside append observers and reauthorizes the next turn on the existing native session',async t=>{
  const f=await fixture(t),policy=f.services.get('crossnodeNativePolicy');
  assert.equal(policy.allows({agent:f.rootAgent}),true);
  const firstLogLength=f.rootAgent.session.log.length;
  await f.preStep(f.rootAgent);
  assert.equal(f.rootAgent.session.log.length,firstLogLength,'multiple model steps do not append duplicate policy events');
  f.event('session/event',f.rootAgent.session,{type:'turn/end'});
  assert.equal(policy.allows({agent:f.rootAgent}),false);
  await f.wire.handle('crossnode/setPermissions',{sessionId:'root',sandbox_mode:'read-only',approval_policy:'never'});
  await f.wire.handle('session/prompt',{sessionId:'root'});
  f.event('session/event',f.rootAgent.session,{type:'turn/start'});
  assert.equal(policy.allows({agent:f.rootAgent}),false,'lifecycle notification alone cannot activate native tools');
  await f.preStep(f.rootAgent);
  assert.equal(policy.allows({agent:f.rootAgent}),true);
  assert.equal(f.rootAgent.session.mode,'read-only');assert.equal(f.rootAgent.session.policy,'never');
  assert.equal(f.wire.events.filter((e:any)=>e.method==='crossnode/nativePermissionsApplied').length,2);
  await assert.rejects(f.preStep(f.makeAgent('foreign')),/NATIVE_PERMISSION_SESSION_MISMATCH/);
});

test('DSH children retain native policy narrowing and cannot exceed the parent sandbox',async t=>{
  const f=await fixture(t),child=f.makeAgent('child','root');
  f.event('subagent/start',{id:'child',local:true,provider:'spawn',runId:'run'});
  f.event('session/event',child.session,{type:'turn/start'});
  await f.preStep(child);
  assert.equal(child.session.mode,'read-only');assert.equal(child.session.policy,'never');
  assert.deepEqual(child.session.log,[]);
  const guard=f.services.get('crossnodeNativePolicy');
  assert.equal(guard.allows({agent:child}),true);
  child.session.mode='danger-full-access';assert.equal(guard.allows({agent:child}),false);
  f.event('session/event',child.session,{type:'turn/end'});
  f.event('session/event',child.session,{type:'turn/start'});
  await f.preStep(child);
  assert.equal(child.session.mode,'workspace-write');assert.equal(child.session.policy,'never');
  assert.equal(guard.allows({agent:f.makeAgent('foreign','unrelated')}),false);
  f.event('session/event',f.rootAgent.session,{type:'turn/end'});
  assert.equal(guard.allows({agent:child}),true,'root idle does not revoke still-running child tools');
});

test('DSH native ancestry, public output and terminal facts form a child tree without root text pollution',async t=>{
  const f=await fixture(t),child=f.makeAgent('child','root'),nested=f.makeAgent('nested','child');
  f.event('session/event',f.rootAgent.session,{type:'subagent/catalog',data:{childId:'child',label:'检查接口'}});
  f.event('subagent/start',{id:'child',local:true,provider:'spawn'});
  f.event('subagent/start',{id:'nested',local:true,provider:'spawn'});
  f.event('session/event',child.session,{type:'user/message',data:{message:{content:[{type:'text',text:'Review APIs'}]}}});
  f.event('session/event',child.session,{type:'assistant/message',data:{message:{content:[{type:'reasoning',text:'private reasoning'},{type:'text',text:'Public result'}]}}});
  f.event('subagent/end',{id:'child',stopReason:'completed',lastAssistantMessage:[{type:'text',text:'Final result'}]});
  const updates=f.wire.events.filter((e:any)=>e.method==='crossnode/subagent').map((e:any)=>e.params);
  assert.equal(updates.find((e:any)=>e.native_id==='nested').parent_native_id,'child');
  const last=updates.filter((e:any)=>e.native_id==='child').at(-1);
  assert.equal(last.title,'检查接口');assert.equal(last.task,'Review APIs');assert.equal(last.output,'Final result');assert.equal(last.status,'completed');assert.equal(last.can_stop,false);
  assert.equal(updates.some((e:any)=>e.output?.includes('private reasoning')),false);
  assert.equal(f.wire.events.some((e:any)=>e.method==='session.event'&&e.params?.sessionId==='root'),false);
  const foreign=f.makeAgent('foreign','different');f.event('subagent/start',{id:'foreign',local:true});
  assert.equal(f.wire.events.some((e:any)=>e.params?.native_id==='foreign'),false);
});

test('DSH child question/approval provenance is routed by its native session without widening never policy',async t=>{
  const f=await fixture(t),child=f.makeAgent('child','root');
  f.event('subagent/start',{id:'child',local:true});f.event('session/event',child.session,{type:'turn/start'});
  await f.preStep(child);
  const ask=f.listeners.get('approval/request')![0];
  assert.equal(await ask({agent:child,toolName:'pwsh',callId:'c'}),'rejected');
  child.session.policy='ask';
  assert.equal(await ask({agent:child,toolName:'pwsh',callId:'c'}),'allowed-once');
  assert.equal(f.wire.asks[0].params.sessionId,'child');
  f.wire.answer=async()=>({answers:[{id:'q',selected:['A']}]});
  const question=f.listeners.get('user-questions/request')![0];
  assert.deepEqual(await question({agent:child,questions:[{id:'q',question:'Which?'}]}),{answers:[{id:'q',selected:['A']}]});
  assert.equal(f.wire.asks.at(-1).params.sessionId,'child');
  assert.ok(f.wire.events.some((e:any)=>e.method==='crossnode/subagent'&&e.params.status==='waiting_input'));
});

test('DSH individual interrupt targets only a known descendant and does not fabricate terminal completion',async t=>{
  const f=await fixture(t);f.makeAgent('child','root');f.event('subagent/start',{id:'child',local:true});
  assert.deepEqual(await f.wire.handle('crossnode/stopSubagent',{sessionId:'root',native_id:'child'}),{accepted:true});
  assert.equal(f.subagentService.interrupts[0].id,'child');
  assert.equal(f.subagentService.interrupts[0].authority.agent,f.rootAgent);
  assert.equal(f.wire.events.at(-1).params.status,'running');
  await assert.rejects(f.wire.handle('crossnode/stopSubagent',{sessionId:'root',native_id:'foreign'}),/UNAVAILABLE/);
  await assert.rejects(f.wire.handle('crossnode/stopSubagent',{sessionId:'other',native_id:'child'}),/UNAVAILABLE/);
});

test('DSH keeps a child waiting until all concurrent questions settle',async t=>{
  const f=await fixture(t),child=f.makeAgent('child','root');f.event('subagent/start',{id:'child',local:true});
  const answers:Array<(value:any)=>void>=[];f.wire.answer=async()=>new Promise(resolve=>answers.push(resolve));
  const ask=f.listeners.get('user-questions/request')![0];
  const first=ask({agent:child,questions:[{id:'one',question:'First?'}]});
  const second=ask({agent:child,questions:[{id:'two',question:'Second?'}]});
  answers[0]({answers:[]});await first;
  assert.equal(f.wire.events.filter((e:any)=>e.method==='crossnode/subagent').at(-1).params.status,'waiting_input');
  answers[1]({answers:[]});await second;
  assert.equal(f.wire.events.filter((e:any)=>e.method==='crossnode/subagent').at(-1).params.status,'running');
});

test('DSH root completion waits for children and their parent continuation before closing authorization',async t=>{
  const f=await fixture(t);const child=f.makeAgent('child','root');f.event('subagent/start',{id:'child',local:true});f.event('session/event',child.session,{type:'turn/start'});
  await f.preStep(child);
  let release!:(value:boolean)=>void,calls=0;
  f.subagentService.waitForChildren=async()=>++calls===1?await new Promise<boolean>(resolve=>release=resolve):false;
  let completed=false;const wait=f.wire.handle('crossnode/waitChildren',{sessionId:'root'}).then(()=>completed=true);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(completed,false);
  assert.equal(f.services.get('crossnodeNativePolicy').allows({agent:child}),true);
  release(true);await wait;
  assert.equal(f.ctx.requests.filter((r:any)=>r.method==='session/wait').length,2);
  assert.equal(f.services.get('crossnodeNativePolicy').allows({agent:child}),false);
  await assert.rejects(f.wire.handle('crossnode/stopSubagent',{sessionId:'root',native_id:'child'}),/UNAVAILABLE/);
});

test('DSH discovers the complete native subagent composition and keeps legacy profiles unchanged',async t=>{
  const root=await temporary(t);
  const install=async(name:string)=>{const directory=path.join(root,'node_modules','@deepseek-ai','dsh-'+name);await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'package.json'),JSON.stringify({type:'module',exports:'./index.js'}));await fs.writeFile(path.join(directory,'index.js'),'export default {};');};
  for(const name of ['sdk-jsonrpc-server','sdk-protocol','llm','token-meter','compaction-basic','session-query','subagent','subagent-spawn-in-process','subagent-fork-in-process','tool-subagent-control','tool-subagent'])await install(name);
  const modules=resolveDshControlModules(path.join(root,'cli.js'))!;
  assert.equal(modules.subagents?.length,7);
  assert.equal(modules.subagents?.find(row=>row.id==='native-tool-subagent-fork')?.config?.provider,'fork');
  const mcp=path.join(root,'mcp.json');await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  const prepared=await prepareDshProfile({dsh:{home:path.join(root,'home'),provider:'deepseek-official',profile:'crossnode',patches:[]},cwd:root,mcpConfig:mcp,controlModules:modules});
  try {const rows=JSON.parse(await fs.readFile(path.join(prepared.home,'profiles',prepared.profile,'cordis.patch.yml'),'utf8'))[0].insert;assert.equal(rows.some((row:any)=>row.id==='native-subagent'),false);}
  finally{await prepared.release();}
  const native=await prepareDshProfile({dsh:{home:path.join(root,'native-home'),provider:'deepseek-official',profile:'crossnode',patches:[]},cwd:root,mcpConfig:mcp,
    nativeControls:{provider:'dsh',sandbox_mode:'workspace-write',approval_policy:'ask'},
    controlModules:{...modules,nativePermissions:{sandboxPolicy:'fixture-sandbox',approval:'fixture-approval',plugins:[]}}});
  try {const rows=JSON.parse(await fs.readFile(path.join(native.home,'profiles',native.profile,'cordis.patch.yml'),'utf8'))[0].insert;
    assert.equal(rows.filter((row:any)=>row.id==='native-subagent').length,1);
    assert.deepEqual(rows.find((row:any)=>row.id==='native-tool-subagent').config,{provider:'spawn',toolName:'subagent'});
    assert.equal(rows.find((row:any)=>row.id==='native-subagent').config,undefined,'no invented concurrency or depth limit');}
  finally{await native.release();}
});

async function runtimeFixture(t:any) {
  let runtime:Awaited<ReturnType<typeof createDshRuntime>>|undefined;
  t.after(async()=>{await runtime?.close();});
  const root=await temporary(t),mcp=path.join(root,'mcp.json');
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  const script=path.join(root,'fake.mjs');
  await fs.writeFile(script,`import readline from 'node:readline';
    const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
    let root,waiting,answered=false,stopped=false;
    const update=(native_id,parent_native_id,status,extra={})=>send({method:'crossnode/subagent',params:{provider:'dsh',native_id,parent_native_id,root_native_id:root,status,...extra}});
    const finish=()=>{if(waiting&&(answered||stopped)){update('child',root,stopped?'cancelled':'completed',{output:stopped?'':'Child final output',can_stop:false});send({id:waiting,result:{completed:true}});waiting=undefined;}};
    for await(const line of readline.createInterface({input:process.stdin})) {
      const m=JSON.parse(line);let result={};
      if(!m.method){if(m.id===900){answered=!m.error;finish();}continue;}
      if(m.method==='initialize') {root='root';send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});result={serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'},crossnodeControls:{version:1,compact:true,plan:true,subagents:true}};}
      if(m.method==='crossnode/setMode')result={mode:m.params.mode};
      if(m.method==='session/prompt'){
        root=m.params.sessionId;
        send({method:'session.event',params:{sessionId:root,event:{seq:1,type:'agent/inbox/spliced',data:{inserted:[{id:'msg'}]}}}});
        update('foreign','other-root','running',{title:'MUST NOT APPEAR'});
        update('child',root,'running',{title:'Review interfaces',can_stop:true});
        send({method:'crossnode/subagentEvent',params:{sessionId:root,native_id:'child',event:{type:'assistant/message',data:{message:{content:[{type:'text',text:'Child progress'}]}}}}});
        send({method:'session.event',params:{sessionId:'child',event:{seq:999,type:'assistant/message',data:{message:{content:[{type:'text',text:'Do not become root output'}]}}}}});
        send({method:'session.event',params:{sessionId:root,event:{seq:2,type:'turn/end',data:{reason:{kind:'completed'}}}}});
        result={messageId:'msg'};
        send({id:m.id,result});
        send({id:900,method:'crossnode/userInput',params:{sessionId:'child',requestId:'child-question',questions:[{id:'q',question:'Select?'}]}});
        continue;
      }
      if(m.method==='crossnode/waitChildren'){waiting=m.id;finish();continue;}
      if(m.method==='crossnode/stopSubagent'){if(m.params.native_id!=='child')throw Error('wrong target');stopped=true;result={accepted:true};send({id:m.id,result});finish();continue;}
      send({id:m.id,result});if(m.method==='shutdown')process.exit();
    }`);
  runtime=await createDshRuntime({executable:process.execPath,executableArgs:[script],cwd:root,mcpConfig:mcp,model:'fixture',resume:'root',
    dsh:{home:path.join(root,'home'),profile:'crossnode',provider:'deepseek-official',patches:[]},signal:AbortSignal.timeout(10000),stderr:()=>{}});
  return runtime;
}

test('DSH adapter admits only its registered child, routes child questions, and joins child completion',async t=>{
  const runtime=await runtimeFixture(t),events:any[]=[],requests:any[]=[];
  let answer!:(value:any)=>void;
  let done=false;
  const prompt=runtime.prompt({prompt:'Review',signal:AbortSignal.timeout(10000),emit:event=>events.push(event),nativeUserInput:async request=>{requests.push(request);return new Promise(resolve=>answer=resolve);}}).then(result=>{done=true;return result;});
  for(let i=0;i<100&&!answer;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(done,false);assert.equal(requests[0].source.native_id,'child');assert.equal(requests[0].source.parent_native_id,'root');
  assert.equal(events.some(event=>event.params?.native_id==='foreign'),false);
  assert.equal(events.some(event=>event.method==='session.event'&&event.params.sessionId==='child'),false);
  assert.equal(events.some(event=>event.method==='crossnode/subagentEvent'&&event.params.native_id==='child'),true);
  answer([{id:'q',selected:[],custom:'Proceed'}]);
  assert.equal((await prompt).status,'completed');
  assert.equal(events.filter(event=>event.method==='crossnode/subagent').at(-1).params.output,'Child final output');
  assert.equal(events.at(-1).method,'crossnode/turnFinished');
});

test('DSH adapter stops one child using native receipt and rejects unrelated child IDs',async t=>{
  const runtime=await runtimeFixture(t),events:any[]=[];
  const prompt=runtime.prompt({prompt:'Review',signal:AbortSignal.timeout(10000),emit:event=>events.push(event),nativeUserInput:async(_request,signal)=>new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}))});
  for(let i=0;i<100&&!events.some(event=>event.params?.native_id==='child');i++)await new Promise(resolve=>setTimeout(resolve,10));
  await assert.rejects(runtime.stopSubagent('foreign'),{code:'SUBAGENT_UNAVAILABLE'});
  await runtime.stopSubagent('child');
  await prompt;
  const last=events.filter(event=>event.method==='crossnode/subagent').at(-1).params;
  assert.equal(last.status,'cancelled');assert.equal(last.can_stop,false);
});

test('DSH subagent runId prevents a late end from run-1 from settling an active run-2 on the same child', async t => {
  const f = await fixture(t);
  const child = f.makeAgent('child-run', 'root');
  f.event('subagent/start', { id: 'child-run', runId: 'run-1', local: true, provider: 'spawn' });
  const started1 = f.wire.events.filter((e: any) => e.method === 'crossnode/subagent' && e.params.native_id === 'child-run').at(-1);
  assert.equal(started1.params.attempt_id, 'run-1');
  assert.equal(started1.params.attempt_seq, 1);

  // Child resumes with run-2 before late run-1 end arrives.
  f.event('subagent/start', { id: 'child-run', runId: 'run-2', local: true, provider: 'spawn' });
  const started2 = f.wire.events.filter((e: any) => e.method === 'crossnode/subagent' && e.params.native_id === 'child-run').at(-1);
  assert.equal(started2.params.attempt_id, 'run-2');
  assert.equal(started2.params.attempt_seq, 2);
  assert.equal(started2.params.status, 'running');

  // Late end from run-1 MUST be ignored and must not terminate run-2.
  const countBeforeLateEnd = f.wire.events.length;
  f.event('subagent/end', { id: 'child-run', runId: 'run-1', local: true, provider: 'spawn', stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'stale run 1' }] });
  assert.equal(f.wire.events.length, countBeforeLateEnd);

  // Stopping with stale attempt_id rejects; stopping with current run-2 succeeds.
  await assert.rejects(f.wire.handle('crossnode/stopSubagent', { sessionId: 'root', native_id: 'child-run', attempt_id: 'run-1' }), /ATTEMPT_MISMATCH/);
  assert.deepEqual(await f.wire.handle('crossnode/stopSubagent', { sessionId: 'root', native_id: 'child-run', attempt_id: 'run-2' }), { accepted: true });

  // Matching end for run-2 settles the child.
  f.event('subagent/end', { id: 'child-run', runId: 'run-2', local: true, provider: 'spawn', stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'final run 2' }] });
  const settled2 = f.wire.events.filter((e: any) => e.method === 'crossnode/subagent' && e.params.native_id === 'child-run').at(-1);
  assert.equal(settled2.params.status, 'completed');
  assert.equal(settled2.params.attempt_id, 'run-2');
  assert.equal(settled2.params.output, 'final run 2');
  void child;
});

test('Item 21: DSH degrades subagents instead of throwing DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED when lifecycle controls are missing, and hard-blocks subagent tools', async (t) => {
  const root = await temporary(t);
  const server = path.join(root, 'server.mjs');
  const protocol = path.join(root, 'protocol.mjs');
  const sandbox = path.join(root, 'sandbox.mjs');
  const approval = path.join(root, 'approval.mjs');
  await fs.writeFile(
    server,
    `export class HarnessSdkJsonRpcServer {constructor(ctx){this.ctx=ctx;}async handleRequest(method,params){this.ctx.requests.push({method,params});return method==='initialize'?{}:method==='session/prompt'?{messageId:'m1'}:{}}async shutdown(){}}`,
  );
  await fs.writeFile(
    protocol,
    `export let wire;export class JsonRpcLineTransport {constructor(){wire=this;this.events=[];this.asks=[];}onRequest(fn){this.handle=fn;}notify(method,params){this.events.push({method,params});}async request(method,params){this.asks.push({method,params});return {behavior:'allow'};}start(){}close(){}async flush(){}}`,
  );
  await fs.writeFile(sandbox, `export const setSandboxMode=(s,mode)=>s.append('sandbox/mode',{mode});`);
  await fs.writeFile(approval, `export const setApprovalPolicy=(s,policy)=>s.append('approval/policy',{policy});`);
  const modules = {
    server,
    protocol,
    tokenMeter: 'unused',
    compaction: 'unused',
    nativePermissions: { sandboxPolicy: sandbox, approval, plugins: [] },
    subagents: [{ id: 'native-subagent', name: '@mock/subagent' }],
  };
  const plugin = path.join(root, 'controls-degraded.mjs');
  await fs.writeFile(plugin, dshControlsPluginSource(modules, true, { subagentPolicy: 'balanced' }));
  const guardFile = path.join(root, 'guard-degraded.mjs');
  await fs.writeFile(guardFile, dshGuardSourceForMode(true, false));

  const services = new Map<string, any>();
  const cleanups: Function[] = [];
  let promptSection: any;
  let guardFn: ((exec: { name: string; agent?: any }) => string | undefined) | undefined;
  // Intentionally omit 'subagents' lifecycle service (or provide one without interrupt/waitForChildren)
  services.set('subagents', {});
  services.set('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write' }) });
  services.set('approval', { overrideOf: () => 'ask' });
  services.set('loader', { await: async () => {} });
  services.set('tools', {
    guard: (fn: any) => {
      guardFn = fn;
    },
    schemas: () => [{ name: 'mcp__crossnode__workspace_info' }, { name: 'subagent' }, { name: 'subagent_fork' }],
  });
  const ctx: any = {
    requests: [],
    agents: { get: () => undefined },
    get: (key: string) => services.get(key),
    provide: (key: string, value: any) => services.set(key, value),
    on: () => {},
    emit: () => {},
    systemPrompt: { section: (s: any) => (promptSection = s) },
    compaction: { compactNow: () => null },
    root: { fiber: { dispose: async () => {} } },
    effect: (fn: Function) => cleanups.push(fn()),
  };
  (await import(pathToFileURL(guardFile).href)).apply(ctx);
  (await import(pathToFileURL(plugin).href)).apply(ctx, { exit: () => {} });
  const wire = (await import(pathToFileURL(protocol).href)).wire;
  t.after(async () => {
    for (const cleanup of cleanups) await cleanup();
  });

  // 1. initialize MUST succeed (no DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED throw) and report degraded subagents
  const initRes = await wire.handle('initialize', {});
  assert.equal(initRes.crossnodeControls.subagents, false);
  assert.equal(initRes.crossnodeControls.subagents_degraded_reason, 'DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED');

  // 2. Subagent tools are hard-blocked via crossnodeSubagentPolicy & tools.guard (cannot launch unmanaged children)
  const policy = services.get('crossnodeSubagentPolicy');
  assert.equal(policy.isBlocked('subagent'), true);
  assert.equal(policy.isBlocked('subagent_fork'), true);
  assert.equal(policy.isBlocked('subagent_control'), true);
  assert.equal(policy.isBlocked('mcp__crossnode__files_read'), false);
  assert.ok(guardFn);
  assert.match(guardFn!({ name: 'subagent' }) ?? '', /lifecycle controls/i);
  assert.match(guardFn!({ name: 'subagent_fork' }) ?? '', /lifecycle controls/i);
  assert.equal(guardFn!({ name: 'mcp__crossnode__workspace_info' }), undefined);

  // 3. Attempting to re-enable subagents via setSubagentPolicy stays clamped to 'off'
  assert.deepEqual(await wire.handle('crossnode/setSubagentPolicy', { policy: 'aggressive' }), {
    policy: 'off',
  });
  assert.equal(policy.isBlocked('subagent'), true);

  // 4. Visible guidance is included in system prompt and ordinary controls keep working
  assert.match(promptSection.text(), /Native subagent tools are disabled/i);
  assert.deepEqual(await wire.handle('crossnode/setMode', { sessionId: 'root', mode: 'plan' }), {
    mode: 'plan',
  });
});

test('Item 21: createDshRuntime starts cleanly with degraded subagents, emits visible notice, and keeps subagent policy clamped to off', async (t) => {
  const root = await temporary(t);
  const mcpConfig = path.join(root, 'mcp.json');
  await fs.writeFile(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        crossnode: {
          command: process.execPath,
          args: [],
          env: { CROSSNODE_BRIDGE_CONFIG: path.join(root, 'bridge.json') },
        },
      },
    }),
  );
  const script = path.join(root, 'fake-degraded.mjs');
  await fs.writeFile(
    script,
    `import readline from 'node:readline';
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
    let rootId;
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const m = JSON.parse(line);
      let result = {};
      if (m.method === 'initialize') {
        send({ jsonrpc: '2.0', method: 'crossnode.safety', params: { version: 1, executor_guard: true, native_permissions: true, ready: true, tools: ['mcp__crossnode__workspace_info'] } });
        result = {
          serverInfo: { name: 'deepseek-harness-sdk-runtime', version: 'fixture-degraded' },
          crossnodeControls: {
            version: 1,
            compact: true,
            plan: true,
            native_permissions: true,
            subagents: false,
            subagents_degraded_reason: 'DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED',
          },
        };
      } else if (m.method === 'crossnode/setMode') {
        result = { mode: m.params.mode };
      } else if (m.method === 'crossnode/setPermissions') {
        result = { sandbox_mode: m.params.sandbox_mode, approval_policy: m.params.approval_policy };
      } else if (m.method === 'crossnode/setSubagentPolicy') {
        result = { policy: 'off' };
      } else if (m.method === 'session/prompt') {
        rootId = m.params.sessionId;
        result = { messageId: 'msg-1' };
        send({ jsonrpc: '2.0', id: m.id, result });
        send({ jsonrpc: '2.0', method: 'session.event', params: { sessionId: rootId, event: { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ id: 'msg-1' }] } } } });
        send({ jsonrpc: '2.0', method: 'session.event', params: { sessionId: rootId, event: { seq: 2, type: 'turn/end', data: { reason: { kind: 'completed' } } } } });
        continue;
      } else if (m.method === 'session/wait') {
        result = {};
      }
      send({ jsonrpc: '2.0', id: m.id, result });
      if (m.method === 'shutdown') process.exit();
    }`,
  );
  const stderrChunks: string[] = [];
  const runtime = await createDshRuntime({
    cwd: root,
    mcpConfig,
    executable: process.execPath,
    executableArgs: [script],
    model: 'fixture',
    subagentPolicy: 'aggressive',
    dsh: { home: path.join(root, 'home'), provider: 'deepseek-official', profile: 'crossnode', patches: [] },
    signal: AbortSignal.timeout(10000),
    stderr: (chunk) => stderrChunks.push(chunk.toString('utf8')),
  });
  // Close before the temporary() cleanup hook, which cannot remove a directory in use.
  try {
  assert.equal(runtime.configuration.subagents_supported, false);
  assert.equal(runtime.configuration.subagents_degraded_reason, 'DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED');
  assert.match(runtime.configuration.subagents_degraded_notice ?? '', /disabled/i);
  assert.match(stderrChunks.join(''), /\[crossnode:dsh\].*subagents/i);

  // configureTurn and prompt succeed even when caller requests aggressive/balanced subagents
  assert.equal(
    await runtime.configureTurn({ subagentPolicy: 'aggressive' }, AbortSignal.timeout(5000)),
    true,
  );
  const events: any[] = [];
  const turn = await runtime.prompt({
    prompt: 'Hello without subagents',
    subagentPolicy: 'balanced',
    signal: AbortSignal.timeout(10000),
    emit: (event) => events.push(event),
  });
  assert.equal(turn.status, 'completed');
  assert.ok(
    events.some(
      (e) =>
        e.method === 'crossnode/runtimeNotice' &&
        e.params?.code === 'DSH_SUBAGENT_LIFECYCLE_UNSUPPORTED',
    ),
  );
  await assert.rejects(() => runtime.stopSubagent('any-child'), { code: 'SUBAGENT_UNAVAILABLE' });
  } finally {
    await runtime.close();
  }
});
