import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createCodexRuntime, codexNativePermissions, confirmCodexNativePermissions, codexDynamicTools } from '../packages/agent-host/src/codex.ts';
import { dshNativePermissions, prepareDshProfile } from '../packages/agent-host/src/dsh.ts';
import { dshControlsPluginSource } from '../packages/agent-host/src/dsh-session-controls.ts';
import { agentControlCapabilities, nativeRequiresFullAccess, resolveNativeControls } from '../packages/agent-host/src/native-controls.ts';

async function temporary(t:any) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-native-controls-'));
  t.after(async()=>{
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert.equal(await fs.realpath(root),path.resolve(root));
    assert.ok(path.basename(root).startsWith('crossnode-native-controls-'));
    await fs.rm(root,{recursive:true,force:true});
  });
  return root;
}

test('native mode validation keeps sandbox and approvals independent and denies invalid combinations',()=>{
  assert.deepEqual(codexNativePermissions({permission_mode:'danger-full-access'}),{
    sandbox:'danger-full-access',approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}});
  assert.equal(codexNativePermissions({permission_mode:'workspace-write',approval_policy:'on-request'}).approvalPolicy,'on-request');
  assert.equal(codexNativePermissions({permission_mode:'danger-full-access'},'plan').sandbox,'read-only');
  assert.throws(()=>codexNativePermissions({permission_mode:'bypassPermissions'}),/Unsupported/);
  assert.throws(()=>codexNativePermissions({permission_mode:'read-only',sandbox_mode:'danger-full-access'}),/Conflicting/);
  assert.throws(()=>codexNativePermissions({permission_mode:'workspace-write',approval_policy:'on-failure'}),/Unsupported/);
  assert.deepEqual(dshNativePermissions({permission_mode:'danger-full-access'}),{sandbox_mode:'danger-full-access',approval_policy:'never'});
  assert.deepEqual(dshNativePermissions({permission_mode:'danger-full-access'},'plan'),{sandbox_mode:'read-only',approval_policy:'never'});
  assert.throws(()=>dshNativePermissions({provider:'codex',permission_mode:'read-only'}));
  assert.throws(()=>dshNativePermissions({permission_mode:'auto'}));
  assert.throws(()=>dshNativePermissions({permission_mode:'read-only',approval_policy:'untrusted'}));
  assert.equal(codexDynamicTools().some(tool=>tool.name==='crossnode_agent_native_approval'),false);
  assert.throws(()=>confirmCodexNativePermissions(codexNativePermissions({permission_mode:'workspace-write'}),{sandbox:{type:'readOnly'},approvalPolicy:'untrusted'}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.throws(()=>confirmCodexNativePermissions(codexNativePermissions({permission_mode:'read-only'}),{}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.equal(nativeRequiresFullAccess(resolveNativeControls('dsh',{sandbox_mode:'danger-full-access',approval_policy:'ask'})),true);
  assert.equal(nativeRequiresFullAccess(resolveNativeControls('codex',{sandbox_mode:'danger-full-access',approval_policy:'on-request'})),true);
  assert.equal(nativeRequiresFullAccess(resolveNativeControls('codex',{sandbox_mode:'workspace-write',approval_policy:'never'})),false);
  assert.equal(agentControlCapabilities('dsh').permissions.some(option=>option.id==='auto'),false);
  assert.equal(agentControlCapabilities('dsh').functions.plan.implementation,'crossnode');
  assert.equal(agentControlCapabilities('codex').functions.goal.implementation,'native');
});

test('Codex applies live native controls, preserves native config, and brokers only matching turn approvals',async t=>{
  const root=await temporary(t),file=path.join(root,'codex.mjs'),log=path.join(root,'log.jsonl');
  await fs.writeFile(file,`import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
    const send=m=>console.log(JSON.stringify(m));let count=0,turn;
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);appendFileSync(${JSON.stringify(log)},line+'\\n');
      if(m.method==='initialize')send({id:m.id,result:{}});
      if(m.method==='config/read')send({id:m.id,result:{config:{mcp_servers:{personal:{}},plugins:{personal:{}}}}});
      if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread'},sandbox:m.params.sandbox,approvalPolicy:m.params.approvalPolicy}});
      if(m.method==='thread/resume')send({id:m.id,result:{thread:{id:'thread'},sandbox:m.params.sandbox,approvalPolicy:m.params.approvalPolicy}});
      if(m.method==='thread/settings/update'){send({id:m.id,result:{}});send({method:'thread/settings/updated',params:{threadId:'thread',threadSettings:{sandboxPolicy:m.params.sandboxPolicy,approvalPolicy:m.params.approvalPolicy}}});}
      if(m.method==='turn/start'){turn='turn-'+(++count);send({method:'thread/settings/updated',params:{threadId:'thread',threadSettings:{sandboxPolicy:m.params.sandboxPolicy,approvalPolicy:m.params.approvalPolicy}}});send({id:m.id,result:{turn:{id:turn}}});
        if(count===1){send({id:901,method:'item/commandExecution/requestApproval',params:{threadId:'foreign',turnId:turn,command:'never-run'}});
          send({id:902,method:'item/commandExecution/requestApproval',params:{threadId:'thread',turnId:turn,command:'review-me',cwd:${JSON.stringify(root)}}});}
        else {send({id:903,method:'item/fileChange/requestApproval',params:{threadId:'thread',turnId:turn}});}}
      if(m.id===902||m.id===903)send({method:'turn/completed',params:{threadId:'thread',turn:{id:turn,status:'completed'}}});
    });`);
  const events:any[]=[],approvals:any[]=[];
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[file],cwd:root,
    nativeControls:{provider:'codex',permission_mode:'workspace-write',approval_policy:'untrusted'},signal:AbortSignal.timeout(10000)});
  try {
    await runtime.prompt({prompt:'Fixture only',signal:AbortSignal.timeout(5000),emit:e=>events.push(e),
      nativeApproval:async request=>{approvals.push(request);return {behavior:'allow'};}});
    await runtime.prompt({prompt:'Second turn',signal:AbortSignal.timeout(5000),emit:e=>events.push(e),
      nativeControls:{provider:'codex',permission_mode:'read-only',approval_policy:'never'},
      nativeApproval:async()=>{throw new Error('Must not ask in never mode');}});
    await assert.rejects(runtime.prompt({prompt:'Goal',nativeGoal:'must not silently become text',signal:AbortSignal.timeout(5000),emit:()=>{}}),{code:'SESSION_CONTROL_UNSUPPORTED'});
  } finally {await runtime.close();}
  const wire=(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const config=wire.find(m=>m.method==='thread/start').params.config;
  assert.equal(config['features.shell_tool'],undefined);
  assert.equal(config['features.multi_agent'],undefined);
  assert.equal(config['mcp_servers.personal.enabled'],undefined);
  assert.equal(config['plugins.personal.enabled'],undefined);
  assert.equal(approvals.length,1);
  assert.equal(approvals[0].input.command,'review-me');
  assert.equal(wire.find(m=>m.id===901&&!m.method).result.decision,'decline');
  assert.equal(wire.find(m=>m.id===902&&!m.method).result.decision,'accept');
  assert.equal(wire.find(m=>m.id===903&&!m.method).result.decision,'decline');
  const turns=wire.filter(m=>m.method==='turn/start');
  const preflight=wire.findIndex(m=>m.method==='thread/settings/update');
  assert.ok(preflight>wire.findIndex(m=>m.method==='turn/start'));
  assert.ok(preflight<wire.findLastIndex(m=>m.method==='turn/start'));
  assert.deepEqual(turns.map(m=>m.params.sandboxPolicy.type),['workspaceWrite','readOnly']);
  assert.deepEqual(turns.map(m=>m.params.approvalPolicy),['untrusted','never']);
  assert.deepEqual(events.filter(e=>e.method==='crossnode/nativePermissionsApplied').map(e=>e.params.sandbox_mode),['workspace-write','read-only']);
});

test('Codex rejects a failed downgrade before sending the next user message',async t=>{
  const root=await temporary(t),file=path.join(root,'denied-downgrade.mjs'),log=path.join(root,'wire.jsonl');
  await fs.writeFile(file,`import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';const send=m=>console.log(JSON.stringify(m));
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method,prompt:m.params?.input?.[0]?.text})+'\\n');
      if(m.method==='initialize')send({id:m.id,result:{}});
      if(m.method==='config/read')send({id:m.id,result:{config:{}}});
      if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'owned'},sandbox:{type:'dangerFullAccess'},approvalPolicy:'never'}});
      if(m.method==='thread/settings/update')send({id:m.id,error:{code:-32600,message:'Fixture downgrade rejected'}});
      if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'first'}}});send({method:'turn/completed',params:{threadId:'owned',turn:{id:'first',status:'completed'}}});}
    });`);
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[file],cwd:root,
    nativeControls:{provider:'codex',permission_mode:'danger-full-access',approval_policy:'never'},signal:AbortSignal.timeout(5000)});
  try {
    await runtime.prompt({prompt:'first permitted message',signal:AbortSignal.timeout(5000),emit:()=>{}});
    await assert.rejects(runtime.prompt({prompt:'second message must never be sent',nativeControls:{provider:'codex',permission_mode:'read-only',approval_policy:'never'},signal:AbortSignal.timeout(5000),emit:()=>{}}),{code:'NATIVE_PERMISSION_REJECTED'});
  }finally{await runtime.close();}
  const wire=await fs.readFile(log,'utf8');
  assert.equal(wire.includes('second message must never be sent'),false);
  assert.equal(wire.split('\n').filter(line=>line.includes('turn/start')).length,1);
  assert.equal(wire.includes('thread/settings/update'),true);
});

test('Codex refuses a native sandbox downgrade before any model prompt',async t=>{
  const root=await temporary(t),file=path.join(root,'downgrade.mjs'),log=path.join(root,'wire.jsonl');
  await fs.writeFile(file,`import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';const send=m=>console.log(JSON.stringify(m));
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method})+'\\n');
      if(m.method==='initialize')send({id:m.id,result:{}});
      if(m.method==='config/read')send({id:m.id,result:{config:{}}});
      if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'owned'},sandbox:{type:'readOnly'},approvalPolicy:'on-request'}});
    });`);
  await assert.rejects(createCodexRuntime({executable:process.execPath,executableArgs:[file],cwd:root,
    nativeControls:{provider:'codex',permission_mode:'workspace-write',approval_policy:'on-request'},signal:AbortSignal.timeout(5000)}),{code:'NATIVE_PERMISSION_REJECTED'});
  assert.equal((await fs.readFile(log,'utf8')).includes('turn/start'),false);
});

test('DSH native controls set real per-session policies before work, bind approvals, and restore after plan',async t=>{
  const root=await temporary(t),server=path.join(root,'server.mjs'),protocol=path.join(root,'protocol.mjs'),sandbox=path.join(root,'sandbox.mjs'),approval=path.join(root,'approval.mjs');
  await fs.writeFile(server,`export class HarnessSdkJsonRpcServer {async handleRequest(m){return m==='initialize'?{serverInfo:{name:'fixture'}}:{}}async shutdown(){}}`);
  await fs.writeFile(protocol,`export let wire;export class JsonRpcLineTransport {constructor(){wire=this;this.events=[];this.asks=[];}onRequest(fn){this.handle=fn;}notify(method,params){this.events.push({method,params});}async request(method,params){this.asks.push({method,params});return {behavior:'allow'};}start(){}close(){}async flush(){}}`);
  await fs.writeFile(sandbox,`export const setSandboxMode=(session,mode)=>session.append('sandbox/mode',{mode});`);
  await fs.writeFile(approval,`export const setApprovalPolicy=(session,policy)=>session.append('approval/policy',{policy});`);
  const plugin=path.join(root,'plugin.mjs');
  await fs.writeFile(plugin,dshControlsPluginSource({server,protocol,tokenMeter:'unused',compaction:'unused',nativePermissions:{sandboxPolicy:sandbox,approval,plugins:[]}},true));
  const listeners=new Map<string,Function[]>(), cleanups:Function[]=[],logged:any[]=[];
  const session={id:'known',append:(type:string,data:unknown)=>logged.push({type,data})},agent={session,status:'idle'};
  const ctx:any={agents:{get:(id:string)=>id==='known'?agent:undefined},systemPrompt:{section:()=>{}},compaction:{compactNow:()=>{}},
    on:(event:string,fn:Function)=>listeners.set(event,[...(listeners.get(event)??[]),fn]),get:()=>undefined,provide:()=>{},emit:()=>{},
    root:{fiber:{dispose:async()=>{}}},effect:(fn:Function)=>cleanups.push(fn())};
  (await import(pathToFileURL(plugin).href)).apply(ctx,{exit:()=>{}});
  const wire=(await import(pathToFileURL(protocol).href)).wire;
  t.after(async()=>{for(const cleanup of cleanups)await cleanup();});
  const event=(type:string,data?:unknown)=>{for(const fn of listeners.get('session/event')??[])fn(session,{type,data});};
  const preStep=async()=>{for(const fn of listeners.get('agent/pre-step')??[])await fn({agent},async()=>({kind:'continue'}));};
  assert.equal((await wire.handle('initialize',{})).crossnodeControls.native_permissions,true);
  await wire.handle('crossnode/setPermissions',{sessionId:'known',sandbox_mode:'danger-full-access',approval_policy:'ask'});
  event('turn/start');
  await preStep();
  assert.deepEqual(logged.slice(-2),[{type:'sandbox/mode',data:{mode:'danger-full-access'}},{type:'approval/policy',data:{policy:'ask'}}]);
  event('tool/call',{callId:'call',name:'pwsh',arguments:'{"command":"test"}'});
  const ask=listeners.get('approval/request')![0];
  assert.equal(await ask({agent,toolName:'pwsh',callId:'call',reason:'run command'}),'allowed-once');
  assert.equal(wire.asks[0].params.input.tool_call.arguments,'{"command":"test"}');
  assert.equal(await ask({agent:{session:{id:'foreign'}},toolName:'pwsh'}),'rejected');
  event('turn/end');
  await wire.handle('crossnode/setMode',{sessionId:'known',mode:'plan'});
  event('turn/start');
  await preStep();
  assert.deepEqual(logged.slice(-2),[{type:'sandbox/mode',data:{mode:'read-only'}},{type:'approval/policy',data:{policy:'never'}}]);
  assert.equal(await ask({agent,toolName:'pwsh'}),'rejected');
  event('turn/end');
  await wire.handle('crossnode/setMode',{sessionId:'known',mode:'default'});
  event('turn/start');
  await preStep();
  assert.equal(logged.at(-2).data.mode,'danger-full-access');
  assert.equal(wire.events.at(-1).method,'crossnode/nativePermissionsApplied');
  agent.status='running';
  await assert.rejects(wire.handle('crossnode/setPermissions',{sessionId:'known',sandbox_mode:'read-only',approval_policy:'never'}),/BUSY/);
});

test('DSH native permissions refuse missing enforcing modules before any runtime state is created',async t=>{
  const root=await temporary(t),home=path.join(root,'home');
  await assert.rejects(prepareDshProfile({dsh:{home,profile:'crossnode',provider:'deepseek-official',patches:[]},cwd:root,mcpConfig:path.join(root,'mcp.json'),
    nativeControls:{provider:'dsh',permission_mode:'danger-full-access'}}),{code:'UNSUPPORTED_CAPABILITY'});
  await assert.rejects(fs.stat(home),{code:'ENOENT'});
});
