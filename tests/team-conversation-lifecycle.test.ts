import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamConversations, teamConversationProcedures } from '../packages/coordinator/src/team-conversations.ts';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {WorkbenchServer} from '../packages/workbench/server.ts';

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const definition = {id:'squad', name:'Test squad', supervisor_member_id:'lead', members:[{id:'lead',agent_profile_id:'profile'}]};
  const runtime = {status:'cancelled', binding_state:'bound', jobs:[] as {status:string;session_id?:string}[],live:new Set<string>(),sessionStatus:'succeeded'};
  const events:string[] = [];
  const run = {id:'legacy-run', project_id:'project', task_id:'task', squad_id:'squad', squad_revision:1,
    squad_snapshot:definition, members:[{member_id:'lead',agent_profile_id:'profile',expected_profile_revision:1,scope:{modes:['read'],command_profiles:[],approval_tools:[]},disabled_extension_ids:[]}],
    team_id:'legacy-team', created_at:'2026-01-01T00:00:00.000Z', supervisor_member_id:'lead'};
  const squads = {store:{get:()=>({definition,revision:1,archived:false})},getRun:()=>({...run,status:runtime.status,binding_state:runtime.binding_state,team_revision:1}), teams:{store:{jobs:()=>runtime.jobs},ports:{sessions:{live:runtime.live,get:()=>({status:runtime.sessionStatus})}}}};
  const tasks = {get:()=>({title:'Existing task'})};
  const profiles={get:(id:string)=>({id,revision:1,archived_at:null})};
  const chat = new TeamConversations(db,squads as any,tasks as any,profiles as any,{host:()=>({config:{command_profiles:[]}}) as any,event:kind=>events.push(kind)});
  const create=(id='chat',project='project')=>chat.create({id,project_id:project,squad_id:'squad',expected_squad_revision:1,authorization:'read'});
  const list=(include_archived=false, limit=100,before?:string)=>chat.list({project_id:'project',include_archived,limit,before});
  return {db,chat,create,list,runtime,events};
}

test('archive restores the same conversation and deleted tombstones preserve audit records', async t=>{
  const f=setup(t); const initial=f.create();
  assert.equal(initial.archived,false);assert.equal(initial.deleted,false);
  const request={conversation_id:'chat',expected_revision:1,archived:true};
  const archived=f.chat.archive(request);
  assert.equal(archived.archived,true);assert.ok(archived.archived_at);assert.equal(f.list().length,0);assert.equal(f.list(true).length,1);
  assert.equal(f.chat.archive(request).revision,archived.revision,'duplicate is a no-op');
  await assert.rejects(f.chat.send({conversation_id:'chat',expected_revision:archived.revision,id:'blocked',text:'Do not run',idempotency_key:'blocked'}),{code:'CONVERSATION_ARCHIVED'});
  assert.throws(()=>f.chat.update({conversation_id:'chat',expected_revision:archived.revision,title:'cannot rename'}),{code:'CONVERSATION_ARCHIVED'});
  const restored=f.chat.archive({conversation_id:'chat',expected_revision:archived.revision,archived:false});
  assert.equal(restored.id,'chat');assert.equal(restored.archived_at,null);assert.equal(f.list().length,1);
  const deletion={conversation_id:'chat',expected_revision:restored.revision};
  const deleted=f.chat.delete(deletion);assert.equal(deleted.deleted,true);assert.ok(deleted.deleted_at);
  assert.equal(f.chat.delete(deletion).revision,deleted.revision);
  assert.equal(f.list(true).length,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversations').get()!.n,1);
  assert.throws(()=>f.chat.archive({conversation_id:'chat',expected_revision:deleted.revision,archived:false}),{code:'CONVERSATION_DELETED'});
  await assert.rejects(f.chat.send({conversation_id:'chat',expected_revision:deleted.revision,id:'deleted',text:'Do not run',idempotency_key:'deleted'}),{code:'CONVERSATION_DELETED'});
  assert.ok(f.events.includes('team_conversation.archived'));assert.ok(f.events.includes('team_conversation.deleted'));
});

test('legacy run adoption is idempotent metadata only and retains hidden run association', t=>{
  const f=setup(t);
  const adopted=f.chat.fromRun('legacy-run');
  assert.match(adopted.id,/^teamchat-import-/);assert.equal(adopted.run_id,'legacy-run');assert.equal(adopted.task_id,'task');assert.equal(adopted.title,'Existing task');
  assert.equal(f.chat.fromRun('legacy-run').id,adopted.id);
  const archived=f.chat.archive({conversation_id:adopted.id,expected_revision:adopted.revision,archived:true});
  assert.equal(f.chat.fromRun('legacy-run').archived,true,'adopting again must not unarchive');
  const deleted=f.chat.delete({conversation_id:archived.id,expected_revision:archived.revision});
  assert.equal(f.chat.fromRun('legacy-run').deleted,true,'adopting again must not resurrect');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversation_sends').get()!.n,0,'no send or runtime starts');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM team_conversations').get()!.n,1);
  assert.equal(deleted.run_id,'legacy-run');
});

test('active jobs and unresolved sends prevent archive and deletion, while unknown outcomes only block archive', t=>{
  const f=setup(t),record=f.chat.fromRun('legacy-run');
  for(const status of ['queued','starting','running']){
    f.runtime.jobs=[{status}];
    for(const work of [()=>f.chat.archive({conversation_id:record.id,expected_revision:1,archived:true}),()=>f.chat.delete({conversation_id:record.id,expected_revision:1})])assert.throws(work,{code:'CONVERSATION_BUSY'});
    assert.equal(f.chat.get(record.id).revision,1);
  }
  f.runtime.jobs=[{status:'unknown'}];
  assert.throws(()=>f.chat.archive({conversation_id:record.id,expected_revision:1,archived:true}),{code:'CONVERSATION_BUSY'});
  f.runtime.jobs=[];f.runtime.status='running';assert.throws(()=>f.chat.delete({conversation_id:record.id,expected_revision:1}),{code:'CONVERSATION_BUSY'});
  f.runtime.status='paused';f.runtime.binding_state='pending';assert.throws(()=>f.chat.delete({conversation_id:record.id,expected_revision:1}),{code:'CONVERSATION_BUSY'});
  f.runtime.binding_state='bound';
  f.runtime.jobs=[{status:'succeeded',session_id:'cleanup'}];f.runtime.live.add('cleanup');
  assert.throws(()=>f.chat.delete({conversation_id:record.id,expected_revision:1}),{code:'CONVERSATION_BUSY'});
  f.runtime.live.clear();f.runtime.sessionStatus='unknown';
  assert.throws(()=>f.chat.archive({conversation_id:record.id,expected_revision:1,archived:true}),{code:'CONVERSATION_BUSY'});
  f.runtime.jobs=[];
  f.db.prepare('INSERT INTO team_conversation_sends(conversation_id,intent_key,request_hash,state) VALUES(?,?,?,?)').run(record.id,'pending','digest','pending');
  assert.throws(()=>f.chat.delete({conversation_id:record.id,expected_revision:1}),{code:'CONVERSATION_BUSY'});
  f.db.prepare("DELETE FROM team_conversation_sends WHERE conversation_id=?").run(record.id);
  f.runtime.jobs=[{status:'unknown',session_id:'unknown-turn'}];f.runtime.sessionStatus='unknown';
  const deleted=f.chat.delete({conversation_id:record.id,expected_revision:1});
  assert.equal(deleted.deleted,true);
  assert.deepEqual(f.chat.purge({conversation_id:record.id,expected_revision:deleted.revision}),{id:record.id,purged:true});
  assert.equal(f.runtime.status,'paused','lifecycle never cancels runtime implicitly');
});

test('an unstarted legacy draft can be archived without starting or cancelling it', t=>{
  const f=setup(t);f.runtime.status='draft';f.runtime.binding_state='pending';
  const chat=f.chat.fromRun('legacy-run');
  assert.equal(f.chat.archive({conversation_id:chat.id,expected_revision:1,archived:true}).archived,true);
  assert.equal(f.runtime.status,'draft');assert.equal(f.runtime.jobs.length,0);
});

test('list filters before pagination and lifecycle respects revision conflicts', t=>{
  const f=setup(t);f.create('one');f.create('two');f.create('three');f.create('other','elsewhere');
  f.chat.archive({conversation_id:'three',expected_revision:1,archived:true});
  const first=f.list(false,1);assert.equal(first.length,1);assert.notEqual(first[0].id,'three');
  const second=f.list(false,1,first[0].id);assert.equal(second.length,1);assert.notEqual(first[0].id,second[0].id);
  assert.throws(()=>f.chat.delete({conversation_id:'one',expected_revision:99}),{code:'VERSION_CONFLICT'});
  assert.equal(f.chat.get('one').deleted,false);
  assert.equal(teamConversationProcedures['team_conversations.list'].parse({project_id:'project'}).include_archived,false);
});

test('historical team storage retains the legacy run and task without exposing its old RPC', async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-team-lifecycle-'));
  const fixture=await createFixture(path.join(base,'fixture'));
  const host=await Host.open(fixture.config);await host.listen();
  const server=new WorkbenchServer(host,{connectionServiceDirectory:path.join(base,'no-service')});
  server.backend.teamService.scheduler.ports.availableSlots=()=>0;
  server.backend.teamService.scheduler.tick=async()=>{};
  t.after(async()=>{await server.close();await host.close();assert.equal(path.dirname(await fs.realpath(base)),await fs.realpath(os.tmpdir()));await fs.rm(base,{recursive:true});});
  const call=async(method:string,params:Record<string,unknown>)=>(await server.backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as {data:any}).data;
  await call('agent_profiles.create',{id:'profile',name:'Fixture profile',node_id:'local',provider:'claude',executable:process.execPath,executable_args:[path.join(base,'never-launched.mjs')],web_search:'disabled'});
  await server.backend.squads.ownerInvoke('squads.create',{id:'squad',name:'Fixture squad',supervisor_member_id:'lead',members:[{id:'lead',agent_profile_id:'profile'}]});
  await call('tasks.create',{id:'task',project_id:fixture.config.workspace.id,title:'Existing task',description:'Metadata fixture'});
  await server.backend.squads.ownerInvoke('squads.runs.create',{id:'legacy',squad_id:'squad',expected_squad_revision:1,project_id:fixture.config.workspace.id,task_id:'task',goal:'Never launch a model',members:[{member_id:'lead',expected_profile_revision:1,scope:{modes:['read']}}]});
  // Bind existing durable metadata directly; never start the execution scheduler.
  server.backend.teamStore.create(server.backend.squads.store.teamDefinition('legacy'));
  server.backend.squads.store.bindRun('legacy','squad-run-legacy');
  const adopted = await server.backend.teamConversations.fromRun('legacy');
  assert.equal(server.backend.squads.getRun('legacy').conversation_id, adopted.id);
  await assert.rejects(() => call('team_conversations.get', { conversation_id: adopted.id }));
  await assert.rejects(() => call('squads.runs.list', { project_id: fixture.config.workspace.id }));
  assert.equal(server.backend.teamConversations.get(adopted.id).deleted, false);
  assert.equal(server.backend.teamStore.jobs('squad-run-legacy').length,0);
  assert.equal(server.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n,0);
  assert.equal((await call('tasks.get',{task_id:'task'})).id,'task','project task evidence remains available');
});
