import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {permissionAuthorization} from '../packages/contracts/src/permissions.ts';

async function setup(t:any) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-permission-api-'));
  const fixture=await createFixture(path.join(root,'fixture'));
  const host=await Host.open(fixture.config);await host.listen();
  const backend=new Backend(host,{connectionServiceDirectory:path.join(root,'service')});
  backend.teamService.scheduler.ports.availableSlots=()=>0;
  backend.teamService.scheduler.tick=async()=>{};
  t.after(async()=>{await backend.close();await host.close();const resolved=await fs.realpath(root);assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-permission-api-'));await fs.rm(resolved,{recursive:true});});
  const call=async(method:string,params:Record<string,unknown>)=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  const entry=path.join(root,'never-launch.mjs');await fs.writeFile(entry,'throw new Error("No provider should launch in these tests");');
  await call('agent_profiles.create',{id:'agent',name:'Test Agent',provider:'claude',node_id:'local',executable:process.execPath,executable_args:[entry],web_search:'disabled'});
  return {root,fixture,host,backend,call};
}

test('execution approvals are removed while read-only scopes remain',()=>{
  for(const mode of ['ask','auto','full_access']as const) {
    assert.deepEqual(permissionAuthorization(mode,['test']).approval_tools,[]);
    assert.deepEqual(permissionAuthorization(mode,['test']).modes,['read','edit','execute']);
  }
  assert.deepEqual(permissionAuthorization('read_only',['test']).approval_tools,[]);
  assert.deepEqual(permissionAuthorization('read_only',['test']).modes,['read']);
});

test('single conversation scopes apply without a second approval and do not start a model',async t=>{
  const s=await setup(t),project_id=s.fixture.config.workspace.id;
  const make=(id:string,permission_mode:string,full_access_confirmed?:boolean)=>s.call('conversations.create',{id,project_id,agent_profile_id:'agent',expected_profile_revision:1,settings:{authorization:{permission_mode,full_access_confirmed}}});
  const auto=await make('auto-chat','auto');
  assert.deepEqual(auto.settings.authorization.modes,['read','edit','execute']);
  assert.deepEqual(auto.settings.authorization.command_profiles,['test','probe']);
  assert.equal((await make('full-no','full_access')).settings.authorization.permission_mode,'full_access');
  const full=await make('full-chat','full_access',true);
  assert.equal(full.settings.authorization.permission_mode,'full_access');
  const read=await make('read-chat','read_only');
  assert.deepEqual(read.settings.authorization.command_profiles,[]);
  assert.equal(s.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n,0);
  const issued=await s.call('grants.issue',{project_id,session_id:'full',modes:['read','execute'],permission_mode:'full_access'});
  assert.equal(s.host.config.grants.find(g=>g.id===issued.id)?.permission_mode,'full_access');
});
