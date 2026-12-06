import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { TeamStore } from '../packages/teams/src/store.ts';
import { TeamService } from '../packages/coordinator/src/team-service.ts';
const owner = {type: 'owner'} as const;
function fixture(t: any) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const store = new TeamStore(db);
  store.create({id:'team',project_id:'project',task_id:'task',name:'Fixture',goal:'No model calls',supervisor_member_id:'lead',
    members:['lead','worker','other'].map(id => ({id,agent_profile_id:id,expected_profile_revision:1,role:'reviewer',scope:{modes:['read']}})),
    limits:{max_jobs:30,max_supervisor_rounds:10,max_concurrent:3}});
  store.start('team',1);
  const rev = () => store.get('team').revision;
  const run = (id:string,member_id='worker',kind='work') => {
    store.enqueue('team',rev(),{id,member_id,kind,access:'read',title:id,prompt:id},owner,'enqueue-'+id);
    store.claim('team',id,'session-'+id); store.bindSession(id,'session-'+id,'grant-'+id);
    return {type:'agent',member_id,job_id:id,supervisor_term:store.get('team').supervisor_term} as const;
  };
  return {db,store,rev,run};
}
test('append is atomic, durable and replay-safe; different member cannot confirm; later member job can report',t=>{
  const {store,rev,run}=fixture(t), actor=run('original');
  const revision=rev(); const input={id:'i',member_id:'worker',job_id:'original',text:'Please explain',mode:'append'};
  const entry=store.interject('team',revision,input,owner,'intent');
  assert.equal(entry.status,'pending'); assert.equal(entry.stop_status,'not_requested');
  assert.equal(store.getJob(entry.delivery_job_id!).access,'read');
  assert.equal(store.claim('team',entry.delivery_job_id!),null);
  assert.equal(store.messages('team').at(-1)!.source,'system');
  assert.equal(store.messages('team').at(-1)!.to_member_id,'lead');
  assert.deepEqual(store.interject('team',revision,input,owner,'intent'),entry);
  assert.equal(store.jobs('team').length,2);
  const userMessages=store.messages('team',0,100,'worker').filter(m=>m.source==='owner');
  assert.equal(userMessages.length,1);assert.equal(userMessages[0].text,input.text);
  assert.throws(()=>store.interject('team',revision,{...input,text:'different'},owner,'intent'),{code:'IDEMPOTENCY_CONFLICT'});
  const other=run('other-job','other');
  assert.throws(()=>store.confirmInterjection('team',rev(),{interjection_id:'i',status:'confirmed'},other,'confirm-other'),{code:'SCOPE_DENIED'});
  const args={interjection_id:'i',status:'confirmed'};
  const confirmed=store.confirmInterjection('team',rev(),args,actor,'confirm');
  store.postMessage('team',rev(),{id:'unrelated',text:'advance revision'},owner,'msg');
  assert.deepEqual(store.confirmInterjection('team',rev(),args,actor,'confirm'),confirmed);
  store.finishJob('original','succeeded');
  const delivery=entry.delivery_job_id!; assert.ok(store.claim('team',delivery,'session-delivery'));
  store.bindSession(delivery,'session-delivery','grant-delivery');
  const responder={...actor,job_id:delivery};
  const report=store.report('team',rev(),{id:'report',job_id:delivery,interjection_id:'i',summary:'Responded'},responder,'report');
  assert.equal(store.getInterjection('i').report_id,report.id);
  assert.equal(store.getInterjection('i').supervisor_acknowledged_at,null);
  const lead=run('review','lead','supervisor');
  assert.throws(()=>store.requestReview('team',rev(),lead,'review'),{code:'TEAM_UNRESOLVED'});
  const acknowledged=store.acknowledgeInterjection('team',rev(),{interjection_id:'i',phase:'report'},lead,'ack');
  assert.ok(acknowledged.supervisor_acknowledged_at);
  assert.equal(store.interjections('team',{include_resolved:false}).length,0);
});
test('interrupt requests cancellation atomically and cannot start response before original outcome',t=>{
  const {store,rev,run}=fixture(t);run('original');
  const entry=store.interject('team',rev(),{id:'i',member_id:'worker',job_id:'original',mode:'interrupt',text:'Stop now'},owner,'interrupt');
  assert.equal(store.getJob('original').cancel_requested,true);
  assert.equal(entry.stop_status,'requested');assert.equal(store.claim('team',entry.delivery_job_id!),null);
  store.finishJob('original','cancelled');
  assert.equal(store.getInterjection('i').stop_status,'stopped');
  assert.ok(store.claim('team',entry.delivery_job_id!,'response-session'));
});
test('unknown cancellation stays visibly unresolved across recovery; no automatic response replay',t=>{
  const {store,rev,run}=fixture(t);run('original');
  const entry=store.interject('team',rev(),{id:'i',member_id:'worker',job_id:'original',mode:'interrupt',text:'Stop'},owner,'i');
  store.recover();assert.equal(store.getInterjection('i').stop_status,'unknown');
  assert.equal(store.getInterjection('i').status,'pending');assert.equal(store.get('team').status,'needs_attention');
  assert.equal(store.claim('team',entry.delivery_job_id!),null);
});
test('exhausted automatic budget still permits owner interruption and response without charging another job',t=>{
  const {store,db,rev,run}=fixture(t);run('original');
  const team=store.get('team');team.definition.limits.max_jobs=1;
  db.prepare('UPDATE teams SET definition_json=? WHERE id=?').run(JSON.stringify(team.definition),'team');
  const receipt=store.interject('team',rev(),{id:'i',member_id:'worker',job_id:'original',mode:'interrupt',text:'Stop'},owner,'i');
  assert.equal(store.getJob('original').cancel_requested,true);
  assert.equal(store.interjections('team').length,1);assert.equal(store.messages('team').length,2);
  assert.equal(store.get('team').budget_usage.jobs,1);
  store.finishJob('original','cancelled');
  assert.ok(store.claim('team',receipt.delivery_job_id!));
});
test('member mailbox paging includes broadcasts and excludes other private messages',t=>{
  const {store,rev}=fixture(t);
  for(let i=0;i<6;i++) store.postMessage('team',rev(),{id:'m'+i,text:'message '+i,...(i%2?{to_member_id:'other'}:{})},owner,'m'+i);
  const latest=store.messages('team',0,2,'worker',true);
  assert.deepEqual(latest.map(x=>x.id),['m2','m4']);
  assert.deepEqual(store.messages('team',0,2,'worker',true,latest[0].sequence).map(x=>x.id),['m0']);
});

test('an insertion accepts the same long text as an ordinary owner message without truncating history', t => {
  const { store, rev } = fixture(t);
  const text = '补充任务说明。'.repeat(6000);
  assert.ok(text.length > 10000 && text.length <= 50000);
  const entry = store.interject('team', rev(), { id: 'long-input', member_id: 'lead', text }, owner, 'long-input');
  assert.equal(store.getInterjection(entry.id).text, text);
  assert.equal(store.messages('team').find(message => message.source === 'owner')?.text, text);
});

test('team status exposes pending insertion notifications only to their member and supervisor', async t => {
  const { db, store, rev, run } = fixture(t);
  const worker = run('worker-job'), other = run('other-job', 'other');
  for (const member of ['worker', 'other']) store.interject('team', rev(), {
    id: 'input-' + member, member_id: member, text: 'For ' + member,
  }, owner, 'input-' + member);
  const service = new TeamService(db, store, {} as any, {} as any);
  (service as any).roster = () => [];
  let current = worker;
  (service as any).actor = () => ({ team: store.get('team'), member: { id: current.member_id },
    job: store.getJob(current.job_id), actor: current });
  const first = await service.invoke({} as any, 'team_status', {}) as any;
  assert.deepEqual(first.pending_user_interjections.map((input: any) => input.id), ['input-worker']);
  assert.equal(first.pending_user_interjections[0].status, 'pending');
  assert.equal(store.getInterjection('input-worker').status, 'pending', 'read notification is not a member confirmation');
  current = other;
  const second = await service.invoke({} as any, 'team_status', {}) as any;
  assert.deepEqual(second.pending_user_interjections.map((input: any) => input.id), ['input-other']);
});
