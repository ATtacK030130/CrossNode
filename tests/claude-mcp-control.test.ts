import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ClaudeMcpControl} from '../packages/agent-host/src/claude-mcp-control.ts';
import {createClaudeRuntime} from '../packages/agent-host/src/claude-runtime.ts';
import {RuntimeMcpInbox} from '../packages/agent-host/src/runtime-mcp-inbox.ts';
import type {RuntimeMcpRequest} from '../packages/agent-host/src/runtime-mcp-inbox.ts';

function controls(options:{after?:string;blocked?:string;drop?:boolean;malformed?:boolean}={}){
  const frames:any[]=[];let state='failed';
  const control=new ClaudeMcpControl({session:()=> 'native-a',blocked:()=>options.blocked,timeoutMs:30,send(frame:any){
    frames.push(frame);
    if(options.drop&&frame.request.subtype==='mcp_reconnect')return;
    if(frame.request.subtype==='mcp_reconnect')state=options.after??'connected';
    queueMicrotask(()=>control.receive({type:'control_response',response:{request_id:frame.request_id,subtype:'success',response:frame.request.subtype==='mcp_status'?{
      mcpServers:options.malformed?'secret':[{name:'crossnode',status:state,source:'dynamic',error:'secret-token',config:{headers:{Authorization:'Bearer secret-token'}},tools:[{name:'secret'}]}],
    }:{}}}));
  }});
  return {control,frames};
}

test('native MCP status drops config, credentials, tools and raw error fields',async()=>{
  const f=controls();const value=await f.control.read();
  assert.deepEqual(value.servers,[{name:'crossnode',status:'failed',source:'dynamic'}]);
  assert.equal(JSON.stringify(value).includes('secret'),false);assert.equal(value.reconnect_allowed,true);
  assert.deepEqual(f.frames[0].request,{subtype:'mcp_status'});
});
test('targeted native reconnect requires a fresh failed status and verifies the state after ACK',async()=>{
  const f=controls();const result=await f.control.reconnect('crossnode');
  assert.equal(result.status,'connected');assert.equal(result.snapshot?.servers[0].status,'connected');
  assert.deepEqual(f.frames.map(f=>f.request.subtype),['mcp_status','mcp_reconnect','mcp_status']);
  const again=await f.control.reconnect('crossnode');assert.equal(again.status,'rejected');
  assert.equal(f.frames.filter(f=>f.request.subtype==='mcp_reconnect').length,1);
});
for(const after of ['failed','pending','needs-auth','disabled'])test(`native reconnect ACK followed by ${after} is not reported connected`,async()=>{
  const f=controls({after});const result=await f.control.reconnect('crossnode');
  assert.equal(result.status,'not_connected');assert.equal(result.snapshot?.servers[0].status,after);
});
test('native reconnect does not send anything while a protected runtime activity is present',async()=>{
  const f=controls({blocked:'NATIVE_MCP_RUNTIME_BUSY'});
  assert.equal((await f.control.reconnect('crossnode')).status,'rejected');assert.equal(f.frames.length,0);
  assert.equal((await f.control.read()).reconnect_allowed,false);
});
test('lost reconnect receipt remains unknown and owned late responses never enter conversation output',async()=>{
  const f=controls({drop:true});
  assert.equal((await f.control.reconnect('crossnode')).status,'unknown');assert.equal(f.control.uncertain,true);
  const last=f.frames.at(-1);assert.equal(f.control.receive({type:'control_response',response:{request_id:last.request_id,subtype:'success',response:{config:'secret'}}}),true);
  assert.equal((await f.control.reconnect('crossnode')).status,'rejected');
  assert.equal(f.frames.filter(f=>f.request.subtype==='mcp_reconnect').length,1);
});
test('invalid native status never creates a reconnect attempt',async()=>{
  const f=controls({malformed:true});assert.equal((await f.control.reconnect('crossnode')).status,'rejected');
  assert.equal(f.frames.length,1);
});

async function temp(t:TestContext,beforeCleanup:()=>Promise<void>=async()=>{}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-native-mcp-'));
  t.after(async()=>{await beforeCleanup();const real=await fs.realpath(root);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert.ok(path.basename(real).startsWith('crossnode-native-mcp-'));await fs.rm(real,{recursive:true});});
  return root;
}
const request=():RuntimeMcpRequest=>({lease:'b'.repeat(48),session_id:'turn-a',id:'reconnect-a',action:'mcp_reconnect',expected_native_session_id:'native-a',server_name:'crossnode',expires_at:Date.now()+5000});
test('reconnect claim and sanitized result survive inbox reconstruction and expired receipt lookup',async t=>{
  const directory=await temp(t),r=request();let calls=0;
  const options={directory,lease:r.lease,mcpReconnect:async()=>{calls++;return {status:'connected' as const,server_name:'crossnode',native_session_id:'native-a'};}};
  const signal=new AbortController().signal;const first=await new RuntimeMcpInbox(options).deliver(r,signal);
  const second=await new RuntimeMcpInbox(options).deliver({...r,action:'mcp_reconnect_result',expires_at:1},signal);
  assert.deepEqual(first,second);assert.equal(calls,1);
  assert.equal((await new RuntimeMcpInbox(options).deliver({...r,server_name:'other'},signal)).reason,'IDEMPOTENCY_CONFLICT');
});
test('read-only reconnect result lookup never claims or invokes a missing request',async t=>{
  const directory=await temp(t),r=request();let calls=0;
  const inbox=new RuntimeMcpInbox({directory,lease:r.lease,mcpReconnect:async()=>{calls++;throw Error();}});
  assert.equal((await inbox.deliver({...r,action:'mcp_reconnect_result'},new AbortController().signal)).status,'unknown');
  assert.deepEqual(await fs.readdir(directory),[]);assert.equal(calls,0);
});
test('an orphaned durable claim is unknown and never invokes the native reconnect again',async t=>{
  const directory=await temp(t),r=request(),sha=(v:string)=>createHash('sha256').update(v).digest('hex');let calls=0;
  const digest=sha(JSON.stringify(['mcp_reconnect',r.lease,r.session_id,r.id,r.expected_native_session_id,r.server_name]));
  await fs.writeFile(path.join(directory,'runtime-mcp-'+sha(r.lease).slice(0,32)+'-'+sha(r.id)+'-claim.json'),JSON.stringify({version:1,request_sha256:digest}),{mode:0o600});
  const inbox=new RuntimeMcpInbox({directory,lease:r.lease,mcpReconnect:async()=>{calls++;throw Error();}});
  assert.equal((await inbox.deliver(r,new AbortController().signal)).status,'unknown');assert.equal(calls,0);
});

test('real Claude adapter preserves context and frame limits through repeated MCP diagnostics and reconnect',async t=>{
  let runtime:Awaited<ReturnType<typeof createClaudeRuntime>>|undefined;
  const root=await temp(t,async()=>{await runtime?.close();}),cli=path.join(root,'cli.mjs'),mcp=path.join(root,'mcp.json');
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{}}));
  await fs.writeFile(cli,`import{createInterface}from'node:readline';const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');let state='failed';
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.type==='control_request'){if(m.request.subtype==='mcp_reconnect')state='connected';send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:m.request.subtype==='mcp_status'?{mcpServers:[{name:'crossnode',source:'dynamic',status:state,config:{private:'x'.repeat(180000)}}]}:{}}});}
if(m.type==='user'){send({type:'system',subtype:'init',session_id:'native-a'});send({...m,session_id:'native-a'});if(JSON.stringify(m.message.content).includes('unsettled'))send({type:'assistant',session_id:'native-a',message:{content:[{type:'tool_use',id:'pending-tool',name:'Bash',input:{}}]}});send({type:'result',subtype:'success',session_id:'native-a',uuid:m.uuid+'-result',queued_turn_count:0});}});`);
  runtime=await createClaudeRuntime({executable:process.execPath,executableArgs:[cli],cwd:root,mcpConfig:mcp,stderr:()=>{}});
  const output:any[]=[];
  await runtime.prompt({prompt:'synthetic',signal:AbortSignal.timeout(5000),emit:x=>output.push(x)});
  for(let i=0;i<8;i++)assert.equal((await runtime.readMcpStatus()).status,'available');
  assert.equal(runtime.alive,true);
  const reconnecting=runtime.reconnectMcpServer('crossnode');
  await assert.rejects(runtime.prompt({prompt:'racing-input',signal:AbortSignal.timeout(5000),emit:x=>output.push(x)}),{code:'NATIVE_MCP_RUNTIME_BUSY'});
  assert.equal(await runtime.configureTurn({model:'other'},new AbortController().signal),false);
  assert.equal((await reconnecting).status,'connected');
  await runtime.prompt({prompt:'followup',signal:AbortSignal.timeout(5000),emit:x=>output.push(x)});
  assert.equal(runtime.sessionId,'native-a');assert.equal(JSON.stringify(output).includes('private'),false);
  await runtime.prompt({prompt:'unsettled',signal:AbortSignal.timeout(5000),emit:x=>output.push(x)});
  assert.equal((await runtime.readMcpStatus()).reconnect_allowed,false);
  assert.equal((await runtime.reconnectMcpServer('crossnode')).reason,'NATIVE_MCP_RUNTIME_BUSY');
});
