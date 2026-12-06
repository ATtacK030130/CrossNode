import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {permissionAuthorization} from '../packages/contracts/src/permissions.ts';
import type {PermissionMode} from '../packages/contracts/src/permissions.ts';
import {narrowTeamScope} from '../packages/coordinator/src/team-scheduler.ts';
import {teamPermissionNarrows, teamPermissionProcedures} from '../packages/coordinator/src/team-permissions.ts';
import {teamConversationProcedures} from '../packages/coordinator/src/team-conversations.ts';
import {teamScopeSchema} from '../packages/teams/src/contracts.ts';

async function setup(t:TestContext, mode:PermissionMode='auto') {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-team-policy-'));
  const fixture=await createFixture(path.join(root,'fixture'));
  const host=await Host.open(fixture.config);await host.listen();
  const backend=new Backend(host,{connectionServiceDirectory:path.join(root,'service')});
  backend.teamService.scheduler.ports.availableSlots=()=>0;
  backend.teamService.scheduler.tick=async()=>{};
  t.after(async()=>{await backend.close();await host.close();const resolved=await fs.realpath(root);assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-team-policy-'));await fs.rm(resolved,{recursive:true});});
  // Exercise retained historical policy code without re-enabling its retired RPCs.
  const call = async (method: string, params: Record<string, unknown>): Promise<any> => {
    if (method === 'teams.permissions.update') return backend.teamPermissions.update(teamPermissionProcedures[method].parse(params));
    if (method.startsWith('teams.')) return backend.teamService.ownerInvoke(method, params);
    if (method.startsWith('squads.')) return backend.squads.ownerInvoke(method, params);
    if (method === 'team_conversations.create') return backend.teamConversations.create(teamConversationProcedures[method].parse(params));
    if (method === 'team_conversations.send') return backend.teamConversations.send(teamConversationProcedures[method].parse(params));
    return (await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params }) as { data: unknown }).data;
  };
  const entry=path.join(root,'never-launch.mjs');await fs.writeFile(entry,'throw new Error("Provider calls forbidden in policy tests");');
  await call('agent_profiles.create',{id:'agent',name:'Fixture',provider:'claude',node_id:'local',executable:process.execPath,executable_args:[entry],web_search:'disabled'});
  const task=await call('tasks.create',{project_id:fixture.config.workspace.id,id:'task',title:'Policy test'});
  await call('teams.create',{id:'team',task_id:task.id,project_id:fixture.config.workspace.id,name:'Policy',goal:'Test',supervisor_member_id:'lead',members:['lead','worker'].map(id=>({id,agent_profile_id:'agent',expected_profile_revision:1,role:id==='lead'?'reviewer':'builder',scope:permissionAuthorization(mode,['test','probe'])}))});
  const store=backend.teamStore;
  await call('teams.start',{team_id:'team',expected_revision:store.get('team').revision});
  const job=async(id:string,memberId='worker',access:'read'|'write'|'execute'='write',bind=true)=>{
    store.enqueue('team',store.get('team').revision,{id,member_id:memberId,title:id,prompt:'Fixture task',kind:'work',access},{type:'owner'},id);
    const selected=store.claim('team',id,id+'-session')!;assert.ok(selected);
    if(!bind)return selected;
    const team=store.get('team'), member=team.definition.members.find(m=>m.id===memberId)!;
    const scope=narrowTeamScope({...member,scope:backend.teamPermissions.scope(team,member)},selected);
    const grant=await call('grants.issue',{...scope,project_id:fixture.config.workspace.id,session_id:selected.session_id,full_access_confirmed:scope.permission_mode==='full_access'});
    return store.bindSession(id,selected.session_id!,grant.id);
  };
  const change=(permission_mode:PermissionMode)=>call('teams.permissions.update',{team_id:'team',expected_revision:store.get('team').revision,permission_mode,full_access_confirmed:permission_mode==='full_access'});
  return {root,fixture,host,backend,call,store,job,change};
}

test('team permission increase keeps active work, repeated selection is idempotent, decrease only stops affected jobs',async t=>{
  const f=await setup(t,'ask');
  const writer=await f.job('writer');
  const reader=await f.job('reader','lead','read');
  const stopped:string[]=[];
  f.backend.teamService.scheduler.interruptJob=async(_team,id)=>{stopped.push(id);f.store.finishJob(id,'cancelled');};
  const upgraded=await f.change('auto');
  assert.deepEqual(stopped,[]);assert.equal(f.host.store.revoked(writer.grant_id!),false);
  assert.equal(upgraded.permissions.pending_effect,true);
  const same=await f.change('auto');assert.equal(same.revision,upgraded.revision);
  const reduced=await f.change('read_only');
  assert.deepEqual(stopped,['writer']);assert.equal(f.host.store.revoked(writer.grant_id!),true);
  assert.equal(f.host.store.revoked(reader.grant_id!),false);assert.equal(f.store.getJob('reader').status,'running');
  assert.equal(reduced.permissions.mode,'read_only');
  f.store.finishJob('reader','succeeded');
});

test('permission narrowing during asynchronous grant issuance cannot submit the obsolete model session',async t=>{
  const f=await setup(t);
  const selected=await f.job('late',undefined,'write',false);
  const service=f.backend.teamService;
  let release!:()=>void, started!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const entered=new Promise<void>(resolve=>{started=resolve;});
  const issue=service.ports.issueGrant;
  let grantId='';
  service.ports.issueGrant=async input=>{const grant=await issue(input);grantId=grant.id;started();await gate;return grant;};
  service.scheduler.interruptJob=async()=>{};
  const team=f.store.get('team');
  const launched=(service as any).launch({team,job:selected,member:team.definition.members.find(m=>m.id===selected.member_id),session_id:selected.session_id,signal:new AbortController().signal});
  await entered;
  try {await f.change('read_only');} finally {release();}
  const result=await launched;
  assert.equal(result.kind,'rejected');assert.equal(result.model_started,false);
  assert.equal(f.host.store.revoked(grantId),true);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n,0);
  assert.equal(f.store.getJob('late').cancel_requested,true);
  f.store.finishJob('late','cancelled');
});

for(const status of ['accepted','unknown','rejected'] as const) {
  test(`team user follow-up ${status} native receipt is durable and only definite rejection queues a response`,async t=>{
    const f=await setup(t);await f.job('working');
    const runtimes=f.backend.sessions.conversationRuntimes;
    let calls=0;
    runtimes.interjectionCapabilityForSession=()=>({supported:true});
    runtimes.interjectForSession=async()=>{calls++;return {status,delivery:'current_turn'};};
    const request={team_id:'team',expected_revision:f.store.get('team').revision,interjection:{id:'follow-up',member_id:'worker',job_id:'working',text:'Include the API check',mode:'append'},idempotency_key:'follow-up'};
    const first=await f.call('teams.interject',request);
    const replay=await f.call('teams.interject',request);
    assert.equal(calls,1);assert.deepEqual(replay,first);
    assert.equal(first.delivery?.status,status==='rejected'?'pending':status);
    assert.equal(!!first.delivery_job_id,status==='rejected');
    assert.equal(f.store.jobs('team').length,status==='rejected'?2:1);
    f.store.finishJob('working','succeeded');
  });
}

test('idle peer message explicitly reports mailbox storage, live message is sent once',async t=>{
  const f=await setup(t);await f.job('working');
  const runtimes=f.backend.sessions.conversationRuntimes;
  let calls=0;runtimes.interjectionCapabilityForSession=()=>({supported:true});
  runtimes.interjectForSession=async()=>{calls++;return {status:'accepted',delivery:'current_turn'};};
  const make=(id:string,member:string)=>({team_id:'team',expected_revision:f.store.get('team').revision,message:{id,to_member_id:member,text:'Please inspect this result'},idempotency_key:id});
  const request=make('live','worker');
  const live=await f.call('teams.post_message',request);await f.call('teams.post_message',request);
  assert.equal(calls,1);assert.equal(live.delivery_receipts[0].status,'accepted');
  const idle=await f.call('teams.post_message',make('idle','lead'));
  assert.equal(idle.delivery_receipts[0].delivery,'next_turn');assert.equal(idle.delivery_receipts[0].mailbox_saved,true);
  assert.match(idle.delivery_receipts[0].next_action,/assign a task/);assert.equal(f.store.jobs('team').length,1);
  f.store.finishJob('working','succeeded');
});

test('in-flight duplicate user input cannot hide the original eventual native acceptance',async t=>{
  const f=await setup(t);await f.job('working');
  const runtimes=f.backend.sessions.conversationRuntimes;
  let calls=0, finish!:(value:{status:'accepted';delivery:'current_turn'})=>void, entered!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const native=new Promise<{status:'accepted';delivery:'current_turn'}>(resolve=>{finish=resolve;});
  runtimes.interjectionCapabilityForSession=()=>({supported:true});
  runtimes.interjectForSession=()=>{calls++;entered();return native;};
  const request={team_id:'team',expected_revision:f.store.get('team').revision,interjection:{id:'parallel',member_id:'worker',job_id:'working',text:'Include API validation',mode:'append'},idempotency_key:'parallel'};
  // Direct owner dispatch deliberately overlaps; the actual RPC may serialize requests.
  const first=f.backend.teamService.ownerInvoke('teams.interject',request) as Promise<any>;
  await started;
  const duplicate=await f.backend.teamService.ownerInvoke('teams.interject',request) as any;
  assert.equal(duplicate.delivery?.status,'unknown');
  finish({status:'accepted',delivery:'current_turn'});
  const accepted=await first;
  assert.equal(calls,1);assert.equal(accepted.delivery?.status,'accepted');
  assert.equal(f.store.getInterjection('parallel').delivery?.status,'accepted');
  assert.equal(f.store.jobs('team').length,1);
  f.store.finishJob('working','succeeded');
});

test('members with the same permission mode retain distinct command authorization without a team overlay',async t=>{
  const f=await setup(t);
  const team=f.store.get('team');
  const limited={...team.definition.members[1],scope:{...team.definition.members[1].scope,command_profiles:['probe']}};
  const distinct={...team,definition:{...team.definition,members:[team.definition.members[0],limited]}};
  assert.equal(f.backend.teamPermissions.mode(distinct),'legacy');
  assert.deepEqual(f.backend.teamPermissions.scope(distinct,limited).command_profiles,['probe']);
  assert.equal(f.backend.teamPermissions.view(distinct).members[1].command_profiles?.includes('test'),false);
});

test('unchanged legacy scope is not treated as permission reduction',()=>{
  const scope=teamScopeSchema.parse({modes:['read','edit'],command_profiles:[]});
  assert.equal(teamPermissionNarrows(scope,scope),false);
  assert.equal(teamPermissionNarrows(scope,{...scope,modes:['read']}),true);
});

for(const status of ['accepted','rejected'] as const) {
  test(`stopping a reply while native input is pending keeps it cancelled after late ${status}`,async t=>{
    const f=await setup(t);await f.job('working');
    let finish!:(value:{status:typeof status;delivery:'current_turn'})=>void, entered!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const native=new Promise<{status:typeof status;delivery:'current_turn'}>(resolve=>{finish=resolve;});
    const runtimes=f.backend.sessions.conversationRuntimes;
    runtimes.interjectionCapabilityForSession=()=>({supported:true});
    runtimes.interjectForSession=()=>{entered();return native;};
    const request={team_id:'team',expected_revision:f.store.get('team').revision,interjection:{id:'stopped-input',member_id:'worker',job_id:'working',text:'Follow up',mode:'append'},idempotency_key:'stopped-input'};
    const sending=f.backend.teamService.ownerInvoke('teams.interject',request) as Promise<any>;
    await started;
    f.store.stopReply('team',f.store.get('team').revision);
    finish({status,delivery:'current_turn'});
    const receipt=await sending;
    assert.equal(receipt.status,'cancelled');assert.equal(receipt.delivery_job_id,null);
    assert.equal(f.store.jobs('team').length,1);
    f.store.finishJob('working','cancelled');
  });
}

test('a squad-bound unsupported native input queues a response with valid inherited responsibilities',async t=>{
  const f=await setup(t);
  await f.call('squads.create',{id:'squad',name:'Fixture squad',members:[{id:'lead',agent_profile_id:'agent'}],supervisor_member_id:'lead'});
  let chat=await f.call('team_conversations.create',{id:'chat',project_id:f.fixture.config.workspace.id,squad_id:'squad',expected_squad_revision:1,permission_mode:'auto'});
  chat=await f.call('team_conversations.send',{conversation_id:'chat',expected_revision:chat.revision,id:'message',text:'Fixture',idempotency_key:'message'});
  const teamId=chat.run.team_id;
  const receipt=await f.call('teams.interject',{team_id:teamId,expected_revision:f.store.get(teamId).revision,interjection:{id:'squad-followup',member_id:'lead',text:'Add this validation',mode:'append'},idempotency_key:'squad-followup'});
  const response=f.store.getJob(receipt.delivery_job_id);
  assert.deepEqual(response.responsibilities,[{kind:'coordination',domain:'general'}]);
  assert.doesNotThrow(()=>f.backend.teamService.ports.validateAssignment!(f.store.get(teamId),response));
  assert.equal(receipt.delivery.status,'pending');assert.equal(receipt.delivery.delivery,'next_turn');
});

test('replacement evidence is readable for its member without claiming prior operations in a new report',async t=>{
  const f=await setup(t);const original=await f.job('failed');
  f.store.finishJob('failed','failed');
  f.store.enqueue('team',f.store.get('team').revision,{id:'replacement',member_id:'worker',title:'Retry',prompt:'Use known outcomes',kind:'work',access:'write',supersedes_job_id:'failed'},{type:'owner'},'replacement');
  const service=f.backend.teamService as any;
  assert.equal(service.isWorkAncestor('replacement','failed'),true);
  assert.throws(()=>service.validateOperationEvidence({store:{localGet:()=>({grant_id:original.grant_id})}},f.store.getJob('replacement'),'new-grant','old-operation'),{code:'SCOPE_DENIED'});
});

test('explicit supervisor approval continuation preserves exact receipt ownership after owner changes supervisor',async t=>{
  const f=await setup(t);
  f.store.enqueue('team',f.store.get('team').revision,{id:'original-lead',member_id:'lead',title:'Lead',prompt:'Lead work',kind:'supervisor',access:'write'},{type:'owner'},'original-lead');
  f.store.claim('team','original-lead','original-session');f.store.bindSession('original-lead','original-session','original-grant');
  f.store.finishJob('original-lead','succeeded');f.store.setSupervisor('team',f.store.get('team').revision,'worker');
  const continuation=f.store.resumeApprovedJob('original-lead',[{operation_id:'approved-operation',approval_state:'approved',operation_status:'succeeded'}])!;
  assert.equal(continuation.member_id,'worker');
  const service=f.backend.teamService as any;
  const host={store:{localGet:()=>({grant_id:'original-grant'})}};
  assert.doesNotThrow(()=>service.validateOperationEvidence(host,continuation,'new-grant','approved-operation'));
  assert.throws(()=>service.validateOperationEvidence(host,continuation,'new-grant','different-operation'),{code:'SCOPE_DENIED'});
});
