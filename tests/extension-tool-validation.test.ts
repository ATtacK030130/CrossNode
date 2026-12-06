import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {RuntimeBridgeGate} from '../packages/agent-host/src/runtime-bridge-gate.ts';
import {BridgeClient} from '../packages/mcp-bridge/src/client.ts';
import {ScopedExtensionTools} from '../packages/mcp-bridge/src/scoped-extension-tools.ts';

async function fixture(t:TestContext,count=1){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-alias-check-'));
  let definition='initial',missing=false,drop=false;const calls:any[]=[];
  let heldCatalog:{received:()=>void;resume:Promise<void>}|undefined;
  const host=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);calls.push({token:req.headers.authorization,...body});
    if(body.tool==='extensions_list'&&heldCatalog){const held=heldCatalog;heldCatalog=undefined;held.received();await held.resume;}
    const tools=Array.from({length:count},(_,index)=>({name:'tool_'+index,description:'Isolated tool',inputSchema:{type:'object',properties:{value:{type:'string',enum:['alpha','beta'],description:'description '.repeat(100)}},required:['value'],additionalProperties:false}}));
    if(body.tool==='mcp_call'&&drop){req.socket.destroy();return;}
    res.end(JSON.stringify({ok:true,result:{data:body.tool==='extensions_list'
      ?{snapshot_hash:definition,extensions:missing?[]:[{id:'ext-fixture',name:'Fixture',kind:'mcp',definition_hash:definition,tools}],total:missing?0:1,next_offset:missing?0:1,complete:true}
      :{status:'succeeded',result:{forwarded:body.arguments}}}}));
  });
  await new Promise<void>(r=>host.listen(0,'127.0.0.1',r));
  const port=(host.address() as {port:number}).port;
  const mcp=path.join(directory,'mcp.json'),token=path.join(directory,'token'),bridge=path.join(directory,'bridge.json');
  await fs.writeFile(token,'a'.repeat(40));await fs.writeFile(bridge,JSON.stringify({endpoint:`http://127.0.0.1:${port}`,token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  const gate=await RuntimeBridgeGate.open(directory,mcp);
  const local=new ScopedExtensionTools(new BridgeClient(JSON.parse(await fs.readFile(gate.bridgeConfig,'utf8'))),true);
  const authorization='Bearer '+(await fs.readFile(gate.tokenFile,'utf8')).trim();
  const request=async(route:string,body:unknown,auth=authorization)=>{
    const response=await fetch(gate.endpoint+route,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const text=await response.text();return {status:response.status,bytes:Buffer.byteLength(text),data:JSON.parse(text)};
  };
  t.after(async()=>{local.close();await gate.close();host.closeAllConnections();await new Promise<void>(r=>host.close(()=>r()));assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  return{gate,local,request,calls,activate:()=>gate.activate(mcp,new AbortController().signal),
    holdCatalog:()=>{let release!:()=>void,received!:()=>void;const observed=new Promise<void>(r=>{received=r;});heldCatalog={received,resume:new Promise<void>(r=>{release=r;})};return{observed,release};},
    scope:async(value:{definition?:string;missing?:boolean;token?:string})=>{if(value.definition)definition=value.definition;if(value.missing!==undefined)missing=value.missing;if(value.token)await fs.writeFile(token,value.token);},
    drop:()=>{drop=true;}};
}

test('alias receipt is bounded, authenticated and generation-fenced across idle reuse',{timeout:15000},async t=>{
  const f=await fixture(t,500);await f.activate();
  const list=await f.local.list(),name=list.at(-1)!.name;
  const receipt=await f.request('/v1/tool-alias',{name});
  assert.equal(receipt.status,200);assert.deepEqual(Object.keys(receipt.data.result).sort(),['active','generation','name']);
  assert.equal(receipt.data.result.name,name);assert.equal(receipt.data.result.active,true);assert.ok(receipt.bytes<200);
  assert.equal((await f.request('/v1/tool-alias',{name},'Bearer invalid')).status,401);
  const call={name,arguments:{arguments:{value:'alpha'},idempotency_key:'intent_1'},generation:receipt.data.result.generation};
  await f.gate.deactivate();
  assert.equal((await f.local.list()).length,500,'Idle discovery retains already advertised definitions');
  await assert.rejects(f.local.call(name,call.arguments),{code:'GRANT_REVOKED'});
  assert.equal(f.gate.poisoned,false,'An idle read-only alias check cannot poison the reusable process');
  await f.scope({token:'b'.repeat(40)});await f.activate();
  const stale=await f.request('/v1/extension-tool',call);
  assert.equal(stale.data.error.code,'GRANT_REVOKED');assert.equal(f.calls.filter(c=>c.tool==='mcp_call').length,0);
  await f.local.call(name,call.arguments);
  assert.equal(f.calls.at(-1).token,'Bearer '+'b'.repeat(40));
  assert.equal(f.calls.filter(c=>c.tool==='extensions_list').length,2,'Each turn owns its frozen catalog');
  assert.equal(f.calls.filter(c=>c.tool==='mcp_call').length,1);
});

test('a preflight awaiting catalog discovery cannot borrow the next turn',{timeout:15000},async t=>{
  const f=await fixture(t);await f.activate();const name=(await f.local.list())[0].name;
  await f.gate.deactivate();await f.activate();const held=f.holdCatalog();
  const old=f.request('/v1/tool-alias',{name}).then(value=>value.data.error?.code,()=> 'connection_closed');
  await held.observed;
  await f.gate.deactivate();await f.scope({token:'b'.repeat(40)});await f.activate();
  held.release();assert.ok(['GRANT_REVOKED','CANCELLED','TRANSPORT_UNKNOWN','connection_closed'].includes(await old));
  assert.equal(f.calls.filter(c=>c.tool==='mcp_call').length,0);
  const fresh=await f.request('/v1/tool-alias',{name});assert.equal(fresh.data.result.active,true);
  assert.equal(f.gate.poisoned,false);
});

test('old schema alias and removed extension are rejected before execution; accepted lost reply is never resent',{timeout:15000},async t=>{
  const f=await fixture(t);await f.activate();const name=(await f.local.list())[0].name;
  await f.gate.deactivate();await f.scope({definition:'changed'});await f.activate();
  await assert.rejects(f.local.call(name,{arguments:{value:'alpha'},idempotency_key:'old_schema'}),{code:'SCOPE_DENIED'});
  const changed=(await f.local.list())[0].name;assert.notEqual(changed,name);
  await f.gate.deactivate();await f.scope({missing:true});await f.activate();
  await assert.rejects(f.local.call(changed,{arguments:{value:'alpha'},idempotency_key:'removed'}),{code:'SCOPE_DENIED'});
  assert.equal(f.calls.filter(c=>c.tool==='mcp_call').length,0);
  await f.gate.deactivate();await f.scope({missing:false});await f.activate();f.drop();
  await assert.rejects(f.local.call(changed,{arguments:{value:'alpha'},idempotency_key:'accepted_once'}),{code:'TRANSPORT_UNKNOWN'});
  const executed=f.calls.filter(c=>c.tool==='mcp_call');assert.equal(executed.length,1);
  assert.equal(executed[0].arguments.idempotency_key,'accepted_once');
});

test('client requests the exact alias, rejects malformed receipt, and never downloads schemas for invocation',{timeout:15000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-alias-client-'));
  const token=path.join(directory,'token');await fs.writeFile(token,'a'.repeat(40));
  const requests:any[]=[];let valid=false;
  const server=createServer(async(req,res)=>{
    let raw='';for await(const bytes of req)raw+=bytes;const body=JSON.parse(raw);requests.push({route:req.url,body});
    if(req.url==='/v1/tool-alias')res.end(JSON.stringify({ok:true,result:{active:true,generation:7,name:valid?body.name:'wrong'}}));
    else if(req.url==='/v1/extension-tool')res.end(JSON.stringify({ok:true,result:{data:{status:'succeeded'}}}));
    else {res.writeHead(500).end();}
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const client=new ScopedExtensionTools(new BridgeClient({endpoint:'http://127.0.0.1:'+(server.address() as {port:number}).port,token_file:token}),true);
  t.after(async()=>{client.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const input={arguments:{value:'alpha'},idempotency_key:'original'};
  await assert.rejects(client.call('ext_example',input),{code:'INVALID_RESPONSE'});assert.equal(requests.length,1);
  valid=true;await client.call('ext_example',input,undefined,{native_id:'child'});
  assert.deepEqual(requests.map(r=>r.route),['/v1/tool-alias','/v1/tool-alias','/v1/extension-tool']);
  assert.deepEqual(requests[1].body,{name:'ext_example'});
  assert.deepEqual(requests[2].body,{name:'ext_example',arguments:input,generation:7,source:{native_id:'child'}});
});
