import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {TeamStore} from '../packages/teams/src/store.ts';
const owner = {type:'owner'} as const;
function fixture(t:any) {
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close());
  const store = new TeamStore(db);
  const definition = {id:'team',project_id:'project',task_id:'task',name:'Team',goal:'Policy regression',supervisor_member_id:'lead',
    members:['lead','worker','other'].map(id=>({id,agent_profile_id:id,expected_profile_revision:1,role:'builder',scope:{modes:['read','edit','execute']}}))};
  store.create(definition); store.start('team',1);
  const rev=()=>store.get('team').revision;
  const enqueue=(id:string,extra:any={})=>store.enqueue('team',rev(),{id,title:id,prompt:id,member_id:'worker',access:'read',kind:'work',...extra},owner,id);
  const run=(id:string,extra:any={})=>{enqueue(id,extra);assert.ok(store.claim('team',id,'s-'+id));return store.bindSession(id,'s-'+id,'g-'+id);};
  const complete=(id:string)=>{store.report('team',rev(),{id:'report-'+id,job_id:id,summary:'Complete',reported_status:'completed'},owner,'report-'+id);store.finishJob(id,'succeeded');};
  return {store,db,definition,rev,enqueue,run,complete};
}

test('failed work can be replaced explicitly; downstream dependency and final review follow the replacement',t=>{
  const {store,rev,run,enqueue,complete}=fixture(t);
  run('old');store.finishJob('old','failed');
  enqueue('dependent',{member_id:'other',depends_on:['old']});
  run('replacement',{supersedes_job_id:'old'});
  assert.equal(store.claim('team','dependent'),null);
  complete('replacement');assert.equal(store.effectiveJobId('old'),'replacement');
  assert.ok(store.claim('team','dependent','s-dependent'));store.bindSession('dependent','s-dependent','g-dependent');complete('dependent');
  run('lead-result',{kind:'supervisor',member_id:'lead',access:'write'});complete('lead-result');
  assert.equal(store.requestReview('team',rev(),owner,'review').status,'review_required');
  assert.equal(store.getJob('old').status,'failed');
  assert.equal(store.resumeApprovedJob('old',[{operation_id:'late-approved-op',approval_state:'approved',operation_status:'succeeded'}]),null);
  assert.equal(store.jobs('team').filter(job=>job.id.startsWith('approval-resume')).length,0);
});

test('replacement rejects active, uncertain, duplicate, foreign work and dependency cycles',t=>{
  const {store,definition,rev,run,enqueue}=fixture(t);
  run('active');assert.throws(()=>enqueue('bad-active',{supersedes_job_id:'active'}),{code:'TEAM_UNRESOLVED'});
  store.finishJob('active','failed');
  enqueue('dependent',{member_id:'other',depends_on:['active']});
  assert.throws(()=>enqueue('cycle',{supersedes_job_id:'active',depends_on:['dependent']}),{code:'INVALID_REQUEST'});
  store.executionBlocker=job=>job.id==='active'?'pending effect':null;
  assert.throws(()=>enqueue('bad-effect',{supersedes_job_id:'active'}),{code:'TEAM_UNRESOLVED'});
  store.executionBlocker=undefined;
  enqueue('replacement',{supersedes_job_id:'active'});
  assert.throws(()=>enqueue('duplicate',{supersedes_job_id:'active'}),{code:'VERSION_CONFLICT'});
  store.create({...definition,id:'foreign',task_id:'foreign-task'});store.start('foreign',1);
  store.enqueue('foreign',store.get('foreign').revision,{id:'foreign-job',member_id:'worker',title:'Foreign',prompt:'Foreign',access:'read',kind:'work'},owner,'foreign-job');
  store.cancelJob('foreign',store.get('foreign').revision,'foreign-job',owner,'foreign-cancel');
  assert.throws(()=>enqueue('foreign-replacement',{supersedes_job_id:'foreign-job'}),{code:'SCOPE_DENIED'});
  run('uncertain',{member_id:'lead'});store.finishJob('uncertain','unknown');
  assert.throws(()=>enqueue('unsafe-replay',{supersedes_job_id:'uncertain'}),{code:'TEAM_UNRESOLVED'});
  assert.equal(store.get('team').status,'needs_attention');
  assert.equal(store.getJob('uncertain').status,'unknown');
});

test('supervisor changes retain independent queued work while revoking old control rounds',t=>{
  const {store,rev,enqueue}=fixture(t);
  enqueue('work',{access:'write'});enqueue('old-supervisor',{kind:'supervisor',member_id:'lead',access:'write'});
  store.setSupervisor('team',rev(),'other');
  assert.equal(store.getJob('old-supervisor').status,'cancelled');
  assert.ok(store.claim('team','work','s-work'));
  store.releaseClaim('work','Capacity unavailable before model submission');
  assert.equal(store.getJob('work').status,'queued');
  assert.equal(store.send('team',rev(),'new-message','Please continue','send').access,'write');
});

test('default budgets are unset; explicit limits and read-only supervisor scope remain enforced',t=>{
  const {store,db,rev,enqueue}=fixture(t);
  assert.deepEqual(store.get('team').definition.limits,{max_concurrent:null,max_jobs:null,max_supervisor_rounds:null});
  for(let n=0;n<205;n++)enqueue('job-'+n);
  assert.equal(store.get('team').budget_usage.jobs,205);
  const team=store.get('team');team.definition.limits.max_jobs=205;
  db.prepare('UPDATE teams SET definition_json=? WHERE id=?').run(JSON.stringify(team.definition),'team');
  assert.throws(()=>enqueue('over-budget'),{code:'TEAM_BUDGET_EXHAUSTED'});
  store.resolveMemberScope=(_team,member)=>({...member.scope,modes:['read']});
  assert.throws(()=>enqueue('lead-write',{kind:'supervisor',member_id:'lead',access:'write'}),{code:'SCOPE_DENIED'});
});

test('native receipt uncertainty never queues another response; its eventual authoritative receipt can resolve it',t=>{
  const {store,rev,run}=fixture(t);run('worker-job');
  const entry=store.interject('team',rev(),{id:'input',member_id:'worker',job_id:'worker-job',text:'Update task'},owner,'input',{defer_delivery:true});
  assert.equal(entry.delivery_job_id,null);
  store.recordInterjectionDelivery('input',{status:'unknown',delivery:'current_turn',reason:'AWAITING_NATIVE_RECEIPT'});
  assert.equal(store.ensureInterjectionResponse('input').delivery_job_id,null);
  assert.equal(store.jobs('team').length,1);
  assert.equal(store.recordInterjectionDelivery('input',{status:'accepted',delivery:'current_turn'}).status,'confirmed');
  assert.equal(store.recordInterjectionDelivery('input',{status:'unknown',delivery:'current_turn'}).status,'confirmed');
  assert.equal(store.ensureInterjectionResponse('input').delivery_job_id,null);
});

test('queued owner follow-up contains its text, inherits authorization and needs no confirm/report/ACK ritual',t=>{
  const {store,rev,run,complete}=fixture(t);
  const entry=store.interject('team',rev(),{id:'input',member_id:'worker',text:'Please inspect the patch'},owner,'input');
  const response=store.getJob(entry.delivery_job_id!);
  assert.match(response.prompt,/Please inspect the patch/);assert.equal(response.access,'write');
  assert.equal(store.get('team').budget_usage.jobs,0);
  assert.ok(store.claim('team',response.id,'response'));store.bindSession(response.id,'response','response-grant');
  assert.equal(store.getInterjection('input').status,'confirmed');
  store.finishJob(response.id,'succeeded');
  run('lead-result',{member_id:'lead',kind:'supervisor',access:'write'});complete('lead-result');
  assert.equal(store.requestReview('team',rev(),owner,'review').status,'review_required');
  assert.equal(store.getInterjection('input').supervisor_acknowledged_at,null);
});

test('pending native input blocks review even after the supervisor finishes',t=>{
  const {store,rev,run,complete}=fixture(t);
  run('lead-result',{member_id:'lead',kind:'supervisor'});complete('lead-result');
  store.interject('team',rev(),{id:'input',member_id:'worker',text:'Do not lose this'},owner,'input',{defer_delivery:true});
  assert.throws(()=>store.requestReview('team',rev(),owner,'review'),{code:'TEAM_UNRESOLVED'});
});

for (const stop of ['reply', 'team'] as const) for (const status of ['accepted', 'rejected'] as const) {
  test(`${stop} cancellation cannot be undone by a late ${status} native receipt or fallback`,t=>{
    const {store,rev}=fixture(t);
    store.interject('team',rev(),{id:'input',member_id:'worker',text:'Withdraw this'},owner,'input',{defer_delivery:true});
    if(stop==='reply')store.stopReply('team',rev());else store.cancel('team',rev());
    const revision=rev();
    assert.equal(store.getInterjection('input').status,'cancelled');
    assert.equal(store.recordInterjectionDelivery('input',{status,delivery:'current_turn'}).status,'cancelled');
    assert.equal(store.ensureInterjectionResponse('input').delivery_job_id,null);
    assert.equal(rev(),revision,'late receipt does not reopen or revise withdrawn input');
    assert.equal(store.jobs('team').length,0);
    store.send('team',rev(),'new-turn','New task only','new-turn');
    assert.equal(store.getInterjection('input').status,'cancelled');
    assert.equal(store.ensureInterjectionResponse('input').delivery_job_id,null);
    assert.deepEqual(store.jobs('team').map(job=>job.id),['new-turn']);
    assert.equal(store.interjections('team',{include_resolved:false}).length,0);
  });
}
