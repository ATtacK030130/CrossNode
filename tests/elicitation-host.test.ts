import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend, requestErrorOutcome } from '../packages/coordinator/src/backend.ts';
import { createFixture } from '../scripts/fixture.ts';
import { tokenHash } from '../packages/p0-host/src/hash.ts';
import {createHash} from 'node:crypto';
import {applyNativeElicitationCompletion} from '../packages/coordinator/src/native-elicitation-completion.ts';
import {ElicitationCompletions} from '../packages/contracts/src/elicitation-completion.ts';
import { elicitationSchema, validateElicitationResponse, type Elicitation } from '../packages/contracts/src/elicitation.ts';

const form = elicitationSchema.parse({ mode:'form',server_name:'fixture',message:'Provide typed values',requested_schema:{
  type:'object',properties:{
    text:{type:'string',minLength:0,maxLength:12},count:{type:'integer',minimum:0,maximum:3},enabled:{type:'boolean'},
    kind:{type:'string',oneOf:[{const:'first',title:'First'},{const:'second',title:'Second'}]},
    features:{type:'array',minItems:1,maxItems:2,items:{anyOf:[{const:'a',title:'A'},{const:'b',title:'B'}]}},
  },required:['text','count','enabled','kind','features'],
}});
const good = { action:'accept' as const,content:{text:'',count:0,enabled:false,kind:'first',features:['a']} };

test('completion registry handles early, duplicate, declined and replaced URL notifications',()=>{
  const registry=new ElicitationCompletions();let count=0;
  const first=registry.register('one')!;first.onCompletion(()=>count++);
  registry.complete('one');assert.equal(count,0);first.answer('accept');assert.equal(count,1);
  registry.complete('one');assert.equal(count,1);assert.equal(registry.register('one'),undefined);
  const declined=registry.register('two')!;declined.onCompletion(()=>count++);declined.answer('decline');registry.complete('two');assert.equal(count,1);
  const replaced=registry.register('three')!;replaced.onCompletion(()=>count++);replaced.answer('accept');registry.clear();registry.complete('three');assert.equal(count,1);
});

test('native completion binds original session, lease, request and URL, without reviving authority',async t=>{
  const f=await setup(t,true),grant=f.fixture.config.grants[0],db=f.backend!.db;
  const nativeId='native-completion-test',directory='/owned/runtime',lease='a'.repeat(64),requestId='native-request';
  const key='elicitation-'+createHash('sha256').update(requestId).digest('hex');
  const url=elicitationSchema.parse({mode:'url',server_name:'fixture',message:'Continue',url:'https://example.com/login',elicitation_id:'url-id'});
  const op=await f.ask(key,url);await f.host.respondElicitation(op.id,{action:'accept'});
  const now=new Date().toISOString();
  db.prepare('INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,result_json,created_at,updated_at,runtime_directory) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(grant.session_id,grant.workspace_id,'local',grant.id,'claude','completion-test','hash','{}','succeeded',nativeId,'{}',now,now,directory);
  const scope={projectId:grant.workspace_id,nodeId:'local',directory,leaseDigest:lease};
  const frame={type:'crossnode.runtime.elicitation_completed',id:grant.session_id,receipt:{operation_id:op.id,request_id:requestId,server_name:'fixture',elicitation_id:'url-id',native_session_id:nativeId}};
  assert.equal(applyNativeElicitationCompletion(db,f.host,scope,{...frame,id:'another-session'}),false);
  assert.equal(applyNativeElicitationCompletion(db,f.host,scope,{...frame,receipt:{...frame.receipt,elicitation_id:'other'}}),false);
  f.host.store.revoke(grant.id,'session_finished');
  assert.equal(applyNativeElicitationCompletion(db,f.host,scope,frame),true);
  assert.equal(applyNativeElicitationCompletion(db,f.host,scope,frame),false);
  assert.equal(f.host.store.revoked(grant.id),true);
  assert.equal(f.host.store.elicitationCompletion(op.id)?.status,'completed');
  const rows=await f.call('questions.list',{project_id:grant.workspace_id,include_resolved:true});
  assert.equal(rows.find((row:any)=>row.id===op.id)?.elicitation_completion.status,'completed');
});
const patternForm = (pattern:string) => elicitationSchema.parse({mode:'form',server_name:'fixture',message:'Pattern input',requested_schema:{
  type:'object',properties:{value:{type:'string',pattern}},required:['value'],
}});
const wire = (key:string,elicitation:Elicitation=form) => ({protocol_version:'0.1',tool:'agent_user_input',arguments:{
  idempotency_key:key,provider:'claude',native_tool:'mcp_elicitation',execution_node:'dev-fixture',questions:[],elicitation,
}});

async function setup(t:TestContext,withBackend=false) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-elicitation-host-'));
  const fixture=await createFixture(path.join(directory,'fixture'));
  fixture.config.grants[0].modes=['read'];fixture.config.grants[0].permission_mode='read_only';
  const otherToken=randomBytes(32).toString('base64url');
  fixture.config.grants.push({...fixture.config.grants[0],id:'other-grant',session_id:'other-session',token_hash:tokenHash(otherToken)});
  const host=await Host.open(fixture.config);
  const backend=withBackend?new Backend(host,{connectionServiceDirectory:path.join(directory,'no-service')}):undefined;
  if(backend){
    backend.teamService.scheduler.ports.availableSlots=()=>0;
    backend.teamService.scheduler.tick=async()=>{};
    backend.conversations.ports.launch=()=>{throw new Error('No agents may be launched in this fixture.');};
  }
  t.after(async()=>{
    await backend?.close();await host.close();const actual=await fs.realpath(directory);
    assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));assert.ok(path.basename(actual).startsWith('crossnode-elicitation-host-'));
    await fs.rm(actual,{recursive:true});
  });
  return {host,fixture,backend,otherToken,
    ask:async(key='form',elicitation=form,token=fixture.token)=>(await host.invoke(token,wire(key,elicitation)) as any).data,
    call:async(method:string,params:Record<string,unknown>)=>(await backend!.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data,
  };
}

test('shared form validation preserves false, zero, empty strings and declared typed arrays',()=>{
  assert.deepEqual(validateElicitationResponse(form,good),good);
  const invalid:unknown[]=[
    {action:'accept'}, {...good,content:{...good.content,count:'0'}}, {...good,content:{...good.content,count:0.5}},
    {...good,content:{...good.content,count:4}}, {...good,content:{...good.content,enabled:'false'}},
    {...good,content:{...good.content,text:'more than twelve characters'}}, {...good,content:{...good.content,kind:'Third'}},
    {...good,content:{...good.content,features:[]}}, {...good,content:{...good.content,features:['a','a']}},
    {...good,content:{...good.content,features:['unknown']}}, {...good,content:{...good.content,extra:'undeclared'}},
    {action:'decline',content:{}},{action:'cancel',content:{}},
  ];
  for(const value of invalid)assert.throws(()=>validateElicitationResponse(form,value));
  for(const action of ['decline','cancel'] as const)assert.deepEqual(validateElicitationResponse(form,{action}),{action});
});

test('form format, required field, enum and URL response constraints are enforced',()=>{
  const formats=elicitationSchema.parse({mode:'form',server_name:'fixture',message:'Formats',requested_schema:{type:'object',properties:{
    email:{type:'string',format:'email'},uri:{type:'string',format:'uri'},date:{type:'string',format:'date'},
    timestamp:{type:'string',format:'date-time'},choice:{type:'string',enum:['x','y'],enumNames:['X','Y']},
    many:{type:'array',items:{type:'string',enum:['x','y']},minItems:1,maxItems:1},
  },required:['email']}});
  assert.doesNotThrow(()=>validateElicitationResponse(formats,{action:'accept',content:{email:'a@example.test',uri:'https://example.test',date:'2024-02-29',timestamp:'2024-02-29T10:00:00Z',choice:'x',many:['x']}}));
  for(const content of [{},{email:'invalid'},{email:'a@example.test',uri:'relative'},{email:'a@example.test',date:'2023-02-29'},
    {email:'a@example.test',timestamp:'2024-01-01T10:00:00'},{email:'a@example.test',choice:'z'},{email:'a@example.test',many:['x','y']}])
    assert.throws(()=>validateElicitationResponse(formats,{action:'accept',content}));
  const url=elicitationSchema.parse({mode:'url',server_name:'fixture',message:'External flow',url:'https://example.test/authorize',elicitation_id:'opaque-1'});
  assert.deepEqual(validateElicitationResponse(url,{action:'accept'}),{action:'accept'});
  assert.throws(()=>validateElicitationResponse(url,{action:'accept',content:{}}));
  assert.equal(elicitationSchema.safeParse({...url,url:'javascript:alert(1)'}).success,false);
});

test('Host persists typed responses idempotently without turning them into execution approval',async t=>{
  const f=await setup(t),op=await f.ask();
  assert.equal(op.status,'running');assert.equal((await f.ask()).id,op.id);
  const info=(await f.host.invoke(f.fixture.token,{protocol_version:'0.1',tool:'workspace_info',arguments:{}}) as {data:{recovery:{blocked:boolean}}}).data;
  assert.equal(f.host.store.pendingApprovals().length,0);assert.equal(info.recovery.blocked,false);
  assert.throws(()=>f.host.answerUserInput(op.id,[]),{code:'INVALID_REQUEST'});
  assert.equal(f.host.store.localGet(op.id).status,'running');
  await assert.rejects(f.host.respondElicitation(op.id,{action:'accept',content:{}}),{code:'INVALID_REQUEST'});
  const [a,b]=await Promise.all([f.host.respondElicitation(op.id,good),f.host.respondElicitation(op.id,good)]);
  assert.deepEqual(a,b);assert.deepEqual(a.result,{elicitation_response:good});
  assert.equal(f.host.store.events('local-owner',0,100).filter(event=>event.kind==='question.answered'&&event.operation_id===op.id).length,1);
  await f.host.revokeGrant(op.grant_id,'session_finished');
  assert.deepEqual(await f.host.respondElicitation(op.id,good),a);
  await assert.rejects(f.host.respondElicitation(op.id,{action:'decline'}),{code:'VERSION_CONFLICT'});
});

test('grant-bound cancellation cannot reach another live grant and an answered operation cannot be overwritten',async t=>{
  const f=await setup(t),ours=await f.ask('same'),other=await f.ask('same',form,f.otherToken);
  assert.notEqual(ours.id,other.id);assert.notEqual(ours.grant_id,other.grant_id);
  await assert.rejects(f.host.invoke(f.fixture.token,{protocol_version:'0.1',tool:'agent_user_input_cancel',arguments:{operation_id:other.id}}),{code:'NOT_FOUND'});
  assert.equal(f.host.store.localGet(other.id).status,'running');
  await f.host.invoke(f.fixture.token,{protocol_version:'0.1',tool:'agent_user_input_cancel',arguments:{operation_id:ours.id}});
  assert.deepEqual(f.host.store.localGet(ours.id).result,{state:'cancelled',reason:'request_cancelled'});
  await assert.rejects(f.host.respondElicitation(ours.id,good),{code:'QUESTION_CANCELLED'});
  await f.host.respondElicitation(other.id,{action:'cancel'});
  assert.deepEqual(f.host.store.localGet(other.id).result,{elicitation_response:{action:'cancel'}});
  assert.throws(()=>f.host.cancelUserInput(other.id),{code:'VERSION_CONFLICT'});
});

test('an expired real grant cannot commit an otherwise valid answer',async t=>{
  const f=await setup(t),op=await f.ask();
  f.host.config.grants.find(grant=>grant.id===op.grant_id)!.expires_at=new Date(Date.now()+30).toISOString();
  await delay(50);
  assert.throws(()=>f.host.authenticate(f.fixture.token),{code:'GRANT_EXPIRED'});
  await assert.rejects(f.host.respondElicitation(op.id,good),error=>{
    assert.equal((error as any).code,'GRANT_EXPIRED');assert.equal(requestErrorOutcome(error),'rejected');return true;
  });
  assert.equal(f.host.store.localGet(op.id).status,'running');
});

test('revocation or cancellation during asynchronous pattern validation wins over a late answer',async t=>{
  for(const action of ['revoke','cancel'] as const){
    const f=await setup(t),op=await f.ask(action,patternForm('^a+$'));
    const answering=f.host.respondElicitation(op.id,{action:'accept',content:{value:'a'.repeat(12000)}});
    const rejected=assert.rejects(answering,{code:'QUESTION_CANCELLED'});
    if(action==='revoke')await f.host.revokeGrant(op.grant_id,'owner_revoked');else f.host.cancelUserInput(op.id);
    await rejected;
    assert.equal(f.host.store.localGet(op.id).status,'cancelled');
    assert.equal(f.host.store.events('local-owner',0,100).filter(event=>event.kind==='question.answered'&&event.operation_id===op.id).length,0);
  }
});

test('concurrent conflicting valid answers commit exactly once after worker validation',async t=>{
  const f=await setup(t),op=await f.ask('race',patternForm('^[ab]+$'));
  const results=await Promise.allSettled(['a','b'].map(value=>f.host.respondElicitation(op.id,{action:'accept',content:{value}})));
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal((results.find(result=>result.status==='rejected') as PromiseRejectedResult).reason.code,'VERSION_CONFLICT');
  assert.equal(f.host.store.events('local-owner',0,100).filter(event=>event.kind==='question.answered'&&event.operation_id===op.id).length,1);
});

test('invalid and pathological patterns reject without freezing the Host event loop',{timeout:10000},async t=>{
  const f=await setup(t),invalid=await f.ask('invalid-pattern',patternForm('['));
  await assert.rejects(f.host.respondElicitation(invalid.id,{action:'accept',content:{value:'private-answer'}}),error=>{
    assert.equal((error as any).code,'INVALID_REQUEST');assert.doesNotMatch(String(error),/private-answer/);return true;
  });
  const slow=await f.ask('slow-pattern',patternForm('^(a+)+$'));
  const started=performance.now();let answered=false,ticks=0;
  const timer=setInterval(()=>{ticks++;},20);t.after(()=>clearInterval(timer));
  const rejecting=assert.rejects(f.host.respondElicitation(slow.id,{action:'accept',content:{value:'a'.repeat(32000)+'!'}}),{code:'INVALID_REQUEST'}).then(()=>{answered=true;});
  await delay(80);
  assert.equal(answered,false);assert.ok(ticks>=2,'main event loop keeps serving while the worker evaluates a hostile pattern');
  assert.equal(f.host.authenticate(f.fixture.token).id,slow.grant_id);
  await rejecting;clearInterval(timer);assert.ok(performance.now()-started<5000);
  assert.equal(f.host.store.localGet(slow.id).status,'running');
});

test('owner RPC preserves conversation scope, prevents empty-answer bypass and returns typed answers',async t=>{
  const f=await setup(t,true),project=f.fixture.config.workspace.id;
  await f.call('agent_profiles.create',{id:'elicit-profile',name:'Fixture',node_id:'local',provider:'claude',executable:process.execPath,web_search:'disabled'});
  await f.call('conversations.create',{id:'elicit-chat',project_id:project,agent_profile_id:'elicit-profile',expected_profile_revision:1});
  const now=new Date().toISOString(),grant=f.fixture.config.grants[0];
  f.backend!.db.prepare('INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,grant_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(grant.session_id,'elicit-chat','fixture','hash','fixture','running',grant.id,now,now);
  const op=await f.ask();
  const pending=await f.call('questions.list',{project_id:project,conversation_id:'elicit-chat'});
  assert.equal(pending[0].elicitation.mode,'form');assert.equal(pending[0].conversation_id,'elicit-chat');
  assert.deepEqual(await f.call('questions.list',{project_id:project,conversation_id:'another-chat'}),[]);
  await assert.rejects(f.call('questions.answer',{project_id:project,question_id:op.id,answers:[]}),{code:'INVALID_REQUEST'});
  f.backend!.db.prepare('UPDATE conversations SET archived_at=? WHERE id=?').run(now,'elicit-chat');
  await assert.rejects(f.call('questions.respond',{project_id:project,question_id:op.id,response:good}),{code:'CONVERSATION_ARCHIVED'});
  assert.equal(f.host.store.localGet(op.id).status,'running');
  f.backend!.db.prepare('UPDATE conversations SET archived_at=NULL WHERE id=?').run('elicit-chat');
  const answered=await f.call('questions.respond',{project_id:project,question_id:op.id,response:good});
  assert.equal(answered.status,'answered');assert.deepEqual(answered.elicitation_response,good);assert.equal(answered.answers,null);
});
