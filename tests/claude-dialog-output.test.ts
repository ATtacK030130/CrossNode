import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {normalizeClaudeEvent} from '../packages/agent-host/src/claude.ts';
import {assistantOutputView,projectAssistantOutput,type AssistantOutputProjection} from '../packages/coordinator/src/assistant-output.ts';
import {AssistantOutputStore} from '../packages/coordinator/src/assistant-output-store.ts';

const context='native-dialog-context';
const frame=(native:Record<string,any>)=>({...normalizeClaudeEvent(native),native});
const snapshot=(uuid:string,messageId:string,text:string,extra:Record<string,any>={})=>frame({
  type:'assistant',uuid,session_id:context,message:{id:messageId,role:'assistant',content:[{type:'text',text}]},...extra,
});
const stream=(message:Record<string,any>)=>frame({type:'stream_event',session_id:context,event:message});
const start=(id:string)=>stream({type:'message_start',message:{id,role:'assistant'}});
const delta=(text:string)=>stream({type:'content_block_delta',index:0,delta:{type:'text_delta',text}});
const result=(text='',terminalReason?:string)=>frame({type:'result',session_id:context,
  subtype:'success',is_error:false,result:text,...(terminalReason?{terminal_reason:terminalReason}:{})});
const settled=(uuids:string[],decision='edit_prompt',session=context)=>frame({method:'crossnode/nativeDialogSettled',
  params:{request_id:'original-dialog',decision,native_session_id:session,retracted_message_uuids:uuids}});
const fallback=(uuids:string[],session=context)=>frame({type:'system',subtype:'model_refusal_fallback',
  session_id:session,retracted_message_uuids:uuids});
const apply=(events:unknown[],initial?:AssistantOutputProjection)=>events.reduce<AssistantOutputProjection>(
  (state,event)=>projectAssistantOutput('claude',state,event),initial??projectAssistantOutput('claude',undefined,{}));
const texts=(state:AssistantOutputProjection)=>assistantOutputView(state).messages.map(m=>m.text);

test('pending dialog preserves text; confirmed edit retires only its native record and cannot certify success',()=>{
  let state=apply([snapshot('progress-uuid','provider-progress','Earlier progress'),start('provider-draft'),
    delta('Refused draft'),snapshot('draft-uuid','provider-draft','Refused draft')]);
  state=apply([frame({type:'control_request',request_id:'original-dialog',request:{subtype:'request_user_dialog',
    dialog_kind:'refusal_fallback_prompt',payload:{retractedMessageUuids:['draft-uuid']}}})],state);
  assert.deepEqual(texts(state),['Earlier progress','Refused draft']);
  state=apply([result('','aborted_streaming')],state);
  assert.equal(state.status,'interrupted');assert.equal(state.final_message_id,null);
  state=apply([settled(['draft-uuid'])],state);
  assert.deepEqual(texts(state),['Earlier progress']);assert.equal(state.status,'interrupted');
  assert(!JSON.stringify(assistantOutputView(state)).includes('draft-uuid'),'Native record mapping stays private');
});

test('native fallback and supersedes retire UUID-matched snapshots and cannot be undone by late streams',()=>{
  let state=apply([snapshot('kept-uuid','provider-kept','Kept progress'),start('provider-draft'),delta('Draft'),
    snapshot('draft-uuid','provider-draft','Draft'),fallback(['draft-uuid'])]);
  assert.deepEqual(texts(state),['Kept progress']);
  state=apply([start('provider-draft'),delta('Late draft'),snapshot('draft-uuid','provider-draft','Late snapshot'),
    start('provider-answer'),delta('New answer'),snapshot('answer-uuid','provider-answer','New answer',{supersedes:['draft-uuid']}),
    result('New answer')],JSON.parse(JSON.stringify(state)));
  assert.deepEqual(texts(state),['Kept progress','New answer']);assert.equal(state.status,'completed');
  assert.equal(assistantOutputView(state).messages.find(m=>m.id===state.final_message_id)?.text,'New answer');
});

test('identical text in an earlier native retry is not retracted by another record UUID',()=>{
  // Real CLI may first retry the flagged response on the same model, keeping
  // that record, then offer a model fallback for a second flagged response.
  // Text equality is not proof that both native records were superseded.
  const text='SYNTHETIC_RETRACTED_DRAFT';
  const state=apply([snapshot('prior-retry-uuid','provider-prior-retry',text),
    snapshot('dialog-draft-uuid','provider-dialog-draft',text),fallback(['dialog-draft-uuid']),
    snapshot('answer-uuid','provider-answer','Confirmed answer',{supersedes:['dialog-draft-uuid']}),result('Confirmed answer')]);
  assert.deepEqual(assistantOutputView(state).messages.map(m=>[m.id,m.text,m.channel]),[
    ['claude:provider-prior-retry',text,'progress'],['claude:provider-answer','Confirmed answer','answer'],
  ]);
  assert(state.claude_retracted_uuids?.includes('dialog-draft-uuid'));
  assert(!state.claude_retracted_uuids?.includes('prior-retry-uuid'));
});

test('foreign, pending, malformed and intent-only receipts cannot retract current output',()=>{
  let state=apply([snapshot('draft-uuid','provider-draft','Keep this')]);
  const before=JSON.stringify(assistantOutputView(state));
  state=apply([settled(['draft-uuid'],'edit_prompt','different-native'),fallback(['draft-uuid'],'different-native'),
    settled(['draft-uuid'],'retry_fallback'),settled(['draft-uuid'],'unsupported'),
    frame({method:'crossnode/nativeDialogSettled',params:{decision:'edit_prompt',native_session_id:context,retracted_message_uuids:['draft-uuid']}}),
    fallback(['draft-uuid',null]as any),snapshot('foreign-uuid','provider-foreign','Foreign',{session_id:'different-native'})],state);
  assert.equal(JSON.stringify(assistantOutputView(state)),before);
});

test('only the runtime-confirmed withdrawal receipt retracts a withdrawn dialog draft',()=>{
  let state=apply([snapshot('draft-uuid','provider-draft','Withdrawn draft')]);
  state=apply([frame({type:'control_cancel_request',request_id:'original-dialog'}),
    frame({method:'crossnode/nativeDialogCancelled',params:{request_id:'original-dialog',reason:'local_abort',
      native_session_id:context,retracted_message_uuids:['draft-uuid']}})],state);
  assert.deepEqual(texts(state),['Withdrawn draft']);
  state=apply([settled(['draft-uuid'],'withdrawn')],state);
  assert.deepEqual(texts(state),[]);assert.equal(state.status,'streaming');assert.equal(state.final_message_id,null);
  state=apply([snapshot('draft-uuid','provider-draft','Late withdrawn draft')],JSON.parse(JSON.stringify(state)));
  assert.deepEqual(texts(state),[]);
});

test('unrelated Claude diagnostics cannot bind the native identity used by retractions',()=>{
  const state=apply([frame({type:'assistant',session_id:'foreign',is_error:true,message:{role:'assistant',content:[]}}),
    frame({type:'assistant',session_id:'foreign',message:{role:'user',content:[]}}),
    frame({type:'stream_event',session_id:'foreign',event:{type:'unrelated'}}),
    snapshot('draft-uuid','provider-draft','Owned draft'),settled(['draft-uuid'])]);
  assert.equal(state.claude_session_id,context);assert.deepEqual(texts(state),[]);
});

test('a retraction arriving before its snapshot is retained until its exact provider ID is known',()=>{
  let state=apply([start('provider-draft'),delta('Transient draft'),fallback(['draft-uuid'])]);
  state=apply([snapshot('draft-uuid','provider-draft','Transient draft'),start('provider-draft'),delta('late'),
    snapshot('new-uuid','provider-new','Surviving answer'),result('Surviving answer')],JSON.parse(JSON.stringify(state)));
  assert.deepEqual(texts(state),['Surviving answer']);
});

test('each record UUID of a provider message can retract the corresponding display message',()=>{
  let state=apply([snapshot('first-record','provider-draft','First snapshot'),snapshot('second-record','provider-draft','Updated snapshot')]);
  state=apply([settled(['first-record'],'cancelled'),snapshot('second-record','provider-draft','Late updated snapshot')],state);
  assert.deepEqual(texts(state),[]);
});

test('a retired anonymous stream cannot reappear through its later provider ID',()=>{
  let state=apply([stream({type:'message_start',message:{role:'assistant'}}),delta('Anonymous draft'),
    snapshot('draft-uuid','provider-later','Anonymous draft'),fallback(['draft-uuid'])]);
  state=apply([start('provider-later'),delta('Replayed text without a snapshot')],JSON.parse(JSON.stringify(state)));
  assert.deepEqual(texts(state),[]);
});

test('retired native snapshots are not reimported as recovery output',()=>{
  let state=apply([snapshot('draft-uuid','provider-draft','Discarded text'),settled(['draft-uuid'],'cancelled'),{kind:'session.failed'}]);
  state=apply([{kind:'session.output_recovered',provider:'claude',native:{type:'assistant',session_id:context,uuid:'draft-uuid',
    message:{id:'provider-draft',role:'assistant',content:[{type:'text',text:'Discarded text'}]}},
    recovered_from_native_history:{source:'/synthetic/history',native_record_uuid:'draft-uuid',original_timestamp:'2026-11-10T01:00:00Z',imported_at:'2026-11-10T01:00:01Z'}}],state);
  assert.deepEqual(texts(state),[]);assert.equal(state.final_message_id,null);
});

test('store rebuild and reopen never resurrect retracted legacy text or edit raw source events',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE agent_sessions(id TEXT PRIMARY KEY,provider TEXT);CREATE TABLE session_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,kind TEXT,payload_json TEXT);');
  db.prepare('INSERT INTO agent_sessions VALUES(?,?)').run('test-session','claude');
  const store=new AssistantOutputStore(db),legacy='Discarded legacy draft';
  const insert=(event:any)=>db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run('test-session',event.kind,JSON.stringify(event));
  insert(snapshot('draft-uuid','provider-draft',legacy));
  assert.equal(store.read('test-session','running',legacy).messages[0].text,legacy);
  // An older cache lacks UUID associations and must rebuild, not use its cursor.
  db.prepare('UPDATE assistant_output_views SET cache_version=6').run();
  insert(result('','aborted_streaming'));insert(settled(['draft-uuid']));
  const source=JSON.stringify(db.prepare('SELECT * FROM session_events ORDER BY seq').all());
  const view=store.read('test-session','cancelled',legacy);
  assert.deepEqual(view.messages,[]);assert.equal(view.status,'interrupted');assert.equal(view.final_message_id,null);
  assert.deepEqual(new AssistantOutputStore(db).read('test-session','cancelled',legacy),view);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM session_events ORDER BY seq').all()),source);
  assert.equal(db.prepare('SELECT cache_version FROM assistant_output_views').get()?.cache_version,11);
  db.prepare('INSERT INTO session_events(session_id,kind,payload_json) VALUES(?,?,?)').run('test-session','native.event','{broken');
  const incomplete=new AssistantOutputStore(db).read('test-session','cancelled',legacy);
  assert.deepEqual(incomplete.messages,[]);assert.equal(incomplete.status,'unknown');
});
