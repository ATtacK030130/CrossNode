import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {codexNativeTurnError} from '../packages/agent-host/src/codex-native-error.ts';
import {normalizeCodexEvent} from '../packages/agent-host/src/codex.ts';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';

const native=(info:unknown='unauthorized',status='failed',extra:Record<string,unknown>={})=>({method:'turn/completed',
  params:{threadId:'original-context',turn:{id:'native-turn',status,error:{message:'Fixture authentication expired.',codexErrorInfo:info,...extra}}}});

test('Codex terminal errors retain the public cause, details and typed HTTP reason',()=>{
  const auth=codexNativeTurnError(native())!;
  assert.equal(auth.code,'CODEX_AUTHENTICATION_FAILED');assert.match(auth.message,/Fixture authentication expired/);
  const stream=codexNativeTurnError(native({responseStreamDisconnected:{httpStatusCode:503}},'failed',{
    message:'Model output ended before completion.',additionalDetails:'Provider closed the output stream.'}))!;
  assert.equal(stream.code,'CODEX_MODEL_CONNECTION_LOST');assert.match(stream.message,/HTTP 503/);assert.match(stream.message,/Provider closed/);
  assert.equal(codexNativeTurnError(native({httpConnectionFailed:{httpStatusCode:401}}))?.code,'CODEX_AUTHENTICATION_FAILED');
  const provider=codexNativeTurnError(native('other','failed',{message:JSON.stringify({error:{message:'Invalid model choice.',type:'invalid_request_error',code:'invalid_model'}})}))!;
  assert.equal(provider.code,'CODEX_REQUEST_REJECTED');assert.match(provider.message,/Invalid model choice/);assert.doesNotMatch(provider.message,/\{"error"/);
  for(const value of ['futurePublicError',{futurePublicError:{private:'do not echo this object'}},null,'toString']){
    const error=codexNativeTurnError(native(value))!;assert.equal(error.code,'CODEX_TURN_FAILED');assert.match(error.message,/Fixture authentication expired/);assert.doesNotMatch(error.message,/do not echo this object/);
  }
});
test('Codex public diagnostics redact credentials while preserving actionable explanation',()=>{
  const error=codexNativeTurnError(native('badRequest','failed',{message:'Rejected field model. Authorization: Bearer fixture-secret. api_key=fixture-key password="fixture-password"',
    additionalDetails:'See https://user:fixture-pass@example.invalid/v1?access_token=fixture-access with sk-fixtureSecret1234\n'+ 'x'.repeat(8000)}))!;
  assert.match(error.message,/Rejected field model/);assert.match(error.message,/redacted/);
  assert.doesNotMatch(error.message,/fixture-secret|fixture-key|fixture-password|fixture-pass|fixture-access|sk-fixtureSecret1234/);
  assert.ok(error.message.length<=4096);
  const quoted=codexNativeTurnError(native('badRequest','failed',{message:'Rejected password="fixture secret words"; client_secret=\'fixture other secret\'; access_token="fixture \\"escaped\\" token"'}))!;
  assert.match(quoted.message,/Rejected password/);assert.doesNotMatch(quoted.message,/fixture|secret words|other secret|escaped| token/);
});
test('retry notifications cannot terminate a turn or poison its eventual success',()=>{
  const event=normalizeCodexEvent({method:'error',params:{threadId:'original-context',turnId:'native-turn',willRetry:true,error:{message:'try again',codexErrorInfo:'serverOverloaded'}}});
  assert.equal(event.kind,'native.event');assert.equal('error' in event,false);
  assert.equal(codexNativeTurnError(native('unauthorized','completed')),undefined);
  const interrupted=normalizeCodexEvent(native('sandboxError','interrupted'));
  assert.ok('status' in interrupted);assert.equal(interrupted.status,'cancelled');assert.ok('error' in interrupted);assert.equal(interrupted.error?.code,'CODEX_SANDBOX_FAILED');
});

for(const mode of ['failed','recovered','interrupted'] as const)test('Codex terminal reaches the session and conversation without changing retry semantics: '+mode,async t=>{
  const retry=mode==='recovered';
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-failure-'));
  const f=await createFixture(path.join(directory,'fixture'));
  const host=await Host.open(f.config);await host.listen();
  const backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'service')});
  t.after(async()=>{await backend.close();await host.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  backend.teamService.scheduler.ports.availableSlots=()=>0;backend.teamService.scheduler.tick=async()=>{};
  const call=async(method:string,params:Record<string,unknown>)=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  const home=path.join(directory,'home');await fs.mkdir(home);
  await call('agent_profiles.create',{id:'codex-failure',name:'Fixture',provider:'codex',node_id:'local',executable:process.execPath,web_search:'disabled',native_config:{kind:'codex',home}});
  t.mock.method(backend.conversations.ports,'validate',async()=>{});
  t.mock.method(backend.sessions.scheduler,'acquire',async()=>()=>{});
  let starts=0;
  t.mock.method(backend.sessions.conversationRuntimes,'run',async(options:any)=>{
    starts++;options.onDispatch(false);
    const emit=(value:unknown)=>options.collect('stdout',Buffer.from(JSON.stringify(value)+'\n'));
    emit({method:'thread/started',params:{thread:{id:'original-context'}}});
    emit({method:'turn/started',params:{threadId:'original-context',turn:{id:'native-turn',status:'inProgress'}}});
    emit({method:'error',params:{threadId:'original-context',turnId:'native-turn',willRetry:true,error:{message:'Transient overload',codexErrorInfo:'serverOverloaded'}}});
    assert.ok(!['failed','cancelled','succeeded'].includes(backend.sessions.get('failure-turn').status));
    emit(native('unauthorized',retry?'completed':mode));
    emit({type:'crossnode.exit',exit_code:retry?0:1,model_started:true});
  });
  await call('conversations.create',{id:'failure-chat',project_id:host.config.workspace.id,agent_profile_id:'codex-failure',expected_profile_revision:1});
  await call('conversations.send',{conversation_id:'failure-chat',id:'failure-turn',expected_revision:1,idempotency_key:'failure-turn',text:'Fixture input, never sent to a model.'});
  const end=Date.now()+5000;while(!['succeeded','failed'].includes(backend.sessions.get('failure-turn').status)){if(Date.now()>end)throw Error('Fixture did not finish');await delay(10);}
  const session=backend.sessions.get('failure-turn');assert.equal(session.status,retry?'succeeded':'failed');assert.equal(session.native_session_id,'original-context');
  if(retry){assert.equal((session.result as any).error,undefined);return;}
  assert.equal((session.result as any).error.code,'CODEX_AUTHENTICATION_FAILED');
  const messages=await call('conversations.messages',{conversation_id:'failure-chat'});assert.equal(messages[0].error.code,'CODEX_AUTHENTICATION_FAILED');assert.match(messages[0].error.message,/Fixture authentication expired/);
  backend.db.prepare('UPDATE conversation_turns SET error_json=? WHERE id=?').run(JSON.stringify({code:'SESSION_FAILED',message:'Old generic error'}),'failure-turn');
  const snapshot=()=>({turn:backend.db.prepare('SELECT status,error_json FROM conversation_turns WHERE id=?').get('failure-turn'),events:backend.db.prepare('SELECT * FROM session_events WHERE session_id=?').all('failure-turn'),grants:host.config.grants});
  const before=snapshot();
  assert.equal((await call('conversations.messages',{conversation_id:'failure-chat'}))[0].error.code,'CODEX_AUTHENTICATION_FAILED');
  assert.deepEqual(snapshot(),before);assert.equal(starts,1);assert.equal(host.store.operationCount(),0);
  backend.db.prepare('UPDATE agent_sessions SET native_session_id=? WHERE id=?').run('different-context','failure-turn');
  assert.equal(backend.sessions.codexFailureReason('failure-turn'),undefined,'A foreign native terminal cannot supply a failure cause');
});
