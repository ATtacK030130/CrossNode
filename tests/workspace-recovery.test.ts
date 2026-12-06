import{test}from'node:test';
import assert from'node:assert/strict';
import fs from'node:fs/promises';
import os from'node:os';
import path from'node:path';
import{createFixture}from'../scripts/fixture.ts';
import{Host}from'../packages/p0-host/src/host.ts';

async function fixture(t:any){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-workspace-recovery-'));
  const f=await createFixture(path.join(directory,'fixture'));f.config.grants[0].permission_mode='full_access';
  const host=await Host.open(f.config);
  t.after(async()=>{await host.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const call=async(tool:string,args:Record<string,unknown>)=>(await host.invoke(f.token,{protocol_version:'0.1',tool,arguments:args}) as any).data;
  return{...f,host,call};
}
test('workspace recovery exposes only safe blocker metadata and reports rejected commands/browser as not executed',async t=>{
  const f=await fixture(t),old=f.host.store.create('old-grant','commands_start','old-command',{profile_id:'probe',secret:'PRIVATE_CONTENT'}).operation;
  f.host.store.finish(old.id,'unknown',{error:{code:'TRANSPORT_UNKNOWN',message:'PRIVATE_OUTPUT'}});
  const info=await f.call('workspace_info',{});
  assert.deepEqual(info.recovery,{blocked:true,blocking_operations:[{operation_id:old.id,tool:'commands_start',status:'unknown',readable:false}],next_action:'owner_reconcile'});
  assert.doesNotMatch(JSON.stringify(info.recovery),/PRIVATE_CONTENT|PRIVATE_OUTPUT|old-grant/);
  let browserActions=0;f.host.scopedResourceTool=async()=>{browserActions++;return{};};
  for(const [tool,args]of [['commands_start',{profile_id:'probe',idempotency_key:'new-command'}],['browser_open',{url:'https://example.org',idempotency_key:'new-page'}]] as const){
    const result=await f.call(tool,args);assert.equal(result.status,'failed');assert.equal(result.result.executed,false);assert.equal(result.result.phase,'workspace_preflight');assert.equal(result.result.error.code,'STATE_UNKNOWN');
    assert.deepEqual(result.result.workspace_recovery,info.recovery);
  }
  assert.equal(browserActions,0);assert.equal(f.host.commands.running.size,0);
  await assert.rejects(f.call('operations_get',{operation_id:old.id}));
  assert.equal(f.host.store.localGet(old.id).status,'unknown');assert.equal(f.host.store.reconciliation(old.id),null);
});
test('readable history is indicated without disclosing its contents or changing evidence-read authorization',async t=>{
  const f=await fixture(t),old=f.host.store.create('old-grant','mcp_call','old-call',{private:'PRIVATE_CONTENT'}).operation;
  f.host.store.finish(old.id,'unknown',{error:{code:'MCP_EFFECT_UNKNOWN'}});
  f.host.canReadHistoricalOperation=(_grant,id)=>id===old.id;
  const info=await f.call('workspace_info',{});assert.equal(info.recovery.blocking_operations[0].readable,true);assert.equal(info.recovery.next_action,'inspect_operations');
  assert.equal((await f.call('operations_get',{operation_id:old.id})).id,old.id);
  assert.doesNotMatch(JSON.stringify(info.recovery),/PRIVATE_CONTENT/);
});
test('a concurrent fence at the actual navigation boundary also proves that this request was not executed',async t=>{
  const f=await fixture(t);let navigated=false;
  f.host.scopedResourceTool=async(_grant,_tool,_args,before)=>{
    const old=f.host.store.create('other-grant','commands_start','other-command',{profile_id:'probe'}).operation;
    f.host.store.finish(old.id,'unknown',{error:{code:'TRANSPORT_UNKNOWN'}});
    before?.();navigated=true;return{};
  };
  const result=await f.call('browser_open',{url:'https://example.org',idempotency_key:'new-page'});
  assert.equal(navigated,false);assert.equal(result.status,'failed');assert.equal(result.result.executed,false);assert.equal(result.result.workspace_recovery.blocked,true);
});
