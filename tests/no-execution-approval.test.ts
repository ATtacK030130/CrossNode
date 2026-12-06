import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {permissionAuthorization} from '../packages/contracts/src/permissions.ts';
import {seedLegacyApproval} from './helpers/legacy-approval.ts';
import {tokenHash} from '../packages/p0-host/src/hash.ts';

async function fixture(t:TestContext,mode:'ask'|'auto'|'full_access'|'read_only'='ask'){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-no-approval-'));
  const f=await createFixture(path.join(directory,'fixture'));
  Object.assign(f.config.grants[0],permissionAuthorization(mode,f.config.command_profiles.map(p=>p.id)),{approval_tools:['changes_apply','commands_exec','mcp_call']});
  const host=await Host.open(f.config);
  t.after(async()=>{await host.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-no-approval-'));await fs.rm(directory,{recursive:true});});
  const invoke=async(tool:string,args:Record<string,unknown>)=>(await host.invoke(f.token,{protocol_version:'0.1',tool,arguments:args}) as any).data;
  return{...f,host,invoke,grant:host.config.grants[0]};
}

test('permission authorization keeps empty approval_tools across modes while preserving read-only scopes',()=>{
  for(const mode of ['read_only','ask','auto','full_access']as const)
    assert.deepEqual(permissionAuthorization(mode,['test']).approval_tools,[]);
  assert.deepEqual(permissionAuthorization('read_only',['test']).modes,['read']);
});

for(const mode of ['ask','auto','full_access']as const)test(mode+' executes authorized edits and commands directly without creating approvals',async t=>{
  const f=await fixture(t,mode);
  const args={files:[{path:'created/parents/result.txt',expected_hash:null,content:mode}],idempotency_key:'edit'};
  const edit=await f.invoke('changes_apply',args);assert.equal(edit.status,'succeeded');
  assert.equal(await fs.readFile(path.join(f.root,'created/parents/result.txt'),'utf8'),mode);
  const command=await f.invoke('commands_exec',{executable:process.execPath,args:['-e','process.stdout.write("executed")'],idempotency_key:'command'});
  await f.host.commands.running.get(command.id)?.done;
  assert.equal(f.host.store.localGet(command.id).status,'succeeded');
  assert.equal(f.host.store.db.prepare('SELECT count(*) n FROM approvals').get()!.n,0);
  await fs.writeFile(path.join(f.root,'created/parents/result.txt'),'Later user edit');
  assert.equal((await f.invoke('changes_apply',args)).id,edit.id);
  assert.equal(await fs.readFile(path.join(f.root,'created/parents/result.txt'),'utf8'),'Later user edit');
});

test('native authorization returns an idempotent receipt without running the native command locally',async t=>{
  const f=await fixture(t,'full_access');
  const args={idempotency_key:'native',provider:'claude',native_tool:'Bash',execution_node:'cloud',input:{command:'never-executed-by-host'}};
  const first=await f.invoke('agent_native_approval',args);assert.equal(first.status,'succeeded');
  assert.deepEqual(first.result,{decision:'allow',native_execution:'not_observed'});
  assert.equal((await f.invoke('agent_native_approval',args)).id,first.id);
  await assert.rejects(f.invoke('agent_native_approval',{...args,input:{command:'different'}}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(f.host.commands.running.size,0);assert.equal(f.host.store.pendingApprovals().length,0);
  await f.host.revokeGrant(f.grant.id,'session_cancelled');
  await assert.rejects(f.invoke('agent_native_approval',{...args,idempotency_key:'after-stop'}),{code:'GRANT_REVOKED'});
});

test('read-only authorization and expired/revoked capabilities remain enforced',async t=>{
  const f=await fixture(t,'read_only');
  await assert.rejects(f.invoke('changes_apply',{files:[{path:'blocked.txt',expected_hash:null,content:'x'}],idempotency_key:'blocked'}),{code:'SCOPE_DENIED'});
  await assert.rejects(f.invoke('agent_native_approval',{idempotency_key:'native',provider:'claude',native_tool:'Bash',execution_node:'cloud',input:{command:'x'}}),{code:'SCOPE_DENIED'});
  await assert.rejects(fs.stat(path.join(f.root,'blocked.txt')),{code:'ENOENT'});
  f.grant.expires_at='2000-01-01T00:00:00.000Z';
  await assert.rejects(f.invoke('workspace_info',{}),{code:'GRANT_EXPIRED'});
});

test('native execution approval cannot broaden an edit-only or execution-only grant',async t=>{
  const f=await fixture(t),base={idempotency_key:'native-scope',provider:'claude',execution_node:'cloud',input:{}};
  f.grant.modes=['read','edit'];
  await assert.rejects(f.invoke('agent_native_approval',{...base,native_tool:'Bash'}),{code:'SCOPE_DENIED'});
  assert.equal((await f.invoke('agent_native_approval',{...base,idempotency_key:'edit-allowed',native_tool:'Edit'})).result.decision,'allow');
  f.grant.modes=['read','execute'];
  await assert.rejects(f.invoke('agent_native_approval',{...base,native_tool:'Write'}),{code:'SCOPE_DENIED'});
  await assert.rejects(f.invoke('agent_native_approval',{...base,provider:'codex',native_tool:'item/fileChange/requestApproval'}),{code:'SCOPE_DENIED'});
  await assert.rejects(f.invoke('agent_native_approval',{...base,provider:'codex',native_tool:'item/permissions/requestApproval',input:{permissions:{fileSystem:{entries:[{access:'write'}]}}}}),{code:'SCOPE_DENIED'});
  assert.equal((await f.invoke('agent_native_approval',{...base,idempotency_key:'execute-allowed',provider:'dsh',native_tool:'pwsh'})).result.decision,'allow');
  assert.equal(f.host.commands.running.size,0);assert.equal(f.host.store.pendingApprovals().length,0);
});

test('MCP configured always-approval uses the current assigned tool policy without queuing approval',async t=>{
  const f=await fixture(t);let calls=0;
  f.host.scopedResourcePolicy=()=>({policy_hash:'policy-v1',require_approval:true});
  f.host.scopedResourceTool=async()=>{calls++;return{effect_status:'succeeded',content:[{type:'text',text:'done'}]};};
  const args={extension_id:'extension',tool:'fixture',arguments:{},idempotency_key:'mcp'};
  const result=await f.invoke('mcp_call',args);assert.equal(result.status,'succeeded');
  assert.equal((await f.invoke('mcp_call',args)).id,result.id);assert.equal(calls,1);assert.equal(f.host.store.pendingApprovals().length,0);
});

test('the original live grant can retry one legacy pending operation without a manual decision',async t=>{
  const f=await fixture(t),args={files:[{path:'legacy.txt',expected_hash:null,content:'once'}],idempotency_key:'legacy'};
  const old=await seedLegacyApproval(f.host,f.grant,'changes_apply',args);let writes=0;
  const apply=f.host.files.apply.bind(f.host.files);t.mock.method(f.host.files,'apply',async(...input:Parameters<typeof apply>)=>{writes++;return apply(...input);});
  const call=()=>f.invoke('changes_apply',args);
  assert.equal((await f.invoke('operations_get',{operation_id:old.id})).status,'awaiting_approval');assert.equal(writes,0);
  await Promise.all([call(),call()]);assert.equal(writes,1);assert.equal(f.host.store.localGet(old.id).status,'succeeded');
  assert.equal(f.host.store.pendingApprovals().length,0);assert.equal((await call()).id,old.id);assert.equal(writes,1);
});

test('legacy retry cannot execute a pending operation after its exact authorization changes',async t=>{
  const f=await fixture(t),args={files:[{path:'stale.txt',expected_hash:null,content:'never'}],idempotency_key:'stale'};
  const old=await seedLegacyApproval(f.host,f.grant,'changes_apply',args);f.grant.command_profiles=[];
  assert.equal((await f.invoke('operations_get',{operation_id:old.id})).status,'awaiting_approval');
  const result=await f.invoke('changes_apply',args);assert.equal(result.status,'failed');assert.equal(result.result.executed,false);
  assert.equal(result.result.error.code,'VERSION_CONFLICT');assert.equal(f.host.store.pendingApprovals().length,0);
  await assert.rejects(fs.stat(path.join(f.root,'stale.txt')),{code:'ENOENT'});
});

test('unknown claimed effects and another grant evidence read never trigger execution',async t=>{
  const f=await fixture(t),args={files:[{path:'unknown.txt',expected_hash:null,content:'never'}],idempotency_key:'unknown'};
  const old=await seedLegacyApproval(f.host,f.grant,'changes_apply',args);f.host.store.decideApproval(old.id,true,'old decision');
  assert.equal(f.host.store.claimApprovedOperation(old.id),true);f.host.store.recover();
  assert.equal((await f.invoke('operations_get',{operation_id:old.id})).status,'unknown');
  assert.equal((await f.invoke('changes_apply',args)).status,'unknown');
  await assert.rejects(fs.stat(path.join(f.root,'unknown.txt')),{code:'ENOENT'});
  const pending=await seedLegacyApproval(f.host,f.grant,'changes_apply',{...args,idempotency_key:'other',files:[{...args.files[0],path:'other.txt'}]});
  const token='another-live-session-token-that-is-long-enough',other={...f.grant,id:'other-grant',session_id:'other-session',token_hash:tokenHash(token)};
  f.host.config.grants.push(other);
  await assert.rejects(f.host.invoke(token,{protocol_version:'0.1',tool:'operations_get',arguments:{operation_id:pending.id}}),{code:'NOT_FOUND'});
  assert.equal(f.host.store.localGet(pending.id).status,'awaiting_approval');await assert.rejects(fs.stat(path.join(f.root,'other.txt')),{code:'ENOENT'});
});

test('operations_lookup only reads completed, pending and unknown identities without resuming or conflicting',async t=>{
  const f=await fixture(t),args={files:[{path:'completed.txt',expected_hash:null,content:'done'}],idempotency_key:'completed'};
  const completed=await f.invoke('changes_apply',args);
  const pending=await seedLegacyApproval(f.host,f.grant,'changes_apply',{...args,idempotency_key:'pending',files:[{...args.files[0],path:'pending.txt'}]});
  const unknown=await seedLegacyApproval(f.host,f.grant,'changes_apply',{...args,idempotency_key:'unknown',files:[{...args.files[0],path:'unknown.txt'}]});
  f.host.store.decideApproval(unknown.id,true,'old decision');assert.equal(f.host.store.claimApprovedOperation(unknown.id),true);f.host.store.recover();
  for(const [key,id,status]of [['completed',completed.id,'succeeded'],['pending',pending.id,'awaiting_approval'],['unknown',unknown.id,'unknown']]){
    const found=await f.invoke('operations_lookup',{idempotency_key:key});
    assert.equal(found.found,true);assert.equal(found.operation.id,id);assert.equal(found.operation.status,status);assert.equal(found.automatic_replay,false);
  }
  assert.equal(f.host.store.operationCount(),3);assert.equal(f.host.store.localGet(pending.id).status,'awaiting_approval');
  await assert.rejects(fs.stat(path.join(f.root,'pending.txt')),{code:'ENOENT'});await assert.rejects(fs.stat(path.join(f.root,'unknown.txt')),{code:'ENOENT'});
});
