import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bridgeStartup} from '../packages/workbench/src/lib-bridge-startup.ts';
import type {StartupEvent} from '../packages/workbench/src/lib-agent-activity.ts';

const event=(sequence:number,seconds:number,kind:string,payload:unknown,session_id='s'):StartupEvent=>
 ({sequence,session_id,kind,payload,created_at:new Date(Date.UTC(2026,10,3,0,0,seconds)).toISOString()});

test('runtime timing separates checking from actual closure and retains neutral legacy evidence',()=>{
 const checking=event(1,0,'session.preparation',{stage:'checking_previous_runtime',elapsed_ms:0});
 const checked=event(2,1,'session.preparation',{stage:'previous_runtime_checked',elapsed_ms:850});
 const replaced=event(3,1,'session.preparation',{stage:'replacing_runtime',elapsed_ms:0});
 const stopped=event(4,2,'session.preparation',{stage:'previous_runtime_stopped',elapsed_ms:1100});
 const stages=(events:StartupEvent[])=>Object.fromEntries(bridgeStartup(events,'s').stages.map(s=>[s.id,s.milliseconds]));
 assert.equal(stages([checking]).previous_runtime_check,null);
 assert.equal(stages([checking,checked]).previous_runtime_check,850);
 assert.equal(stages([checking,checked]).previous_runtime_close,null,'already-stopped checks do not invent closure');
 assert.equal(stages([checking,checked,replaced,stopped]).previous_runtime_close,1100);
 assert.equal(stages([checking,checked,replaced,stopped]).previous_runtime,undefined);
 assert.equal(stages([stopped]).previous_runtime,1100,'legacy duration stays in the neutral compatibility row');
 assert.equal(stages([stopped]).previous_runtime_close,undefined);
});
test('startup separates connection, cache, native restore and first output from persisted evidence',()=>{
 const events=[event(1,0,'session.activity',{phase:'connecting_node'}),event(2,2,'session.activity',{phase:'preparing_runtime'}),
  event(3,3,'session.preparation',{stage:'uploading_components',transferred_bytes:20,total_bytes:100}),
  event(4,6,'session.preparation',{stage:'uploading_components',transferred_bytes:100,total_bytes:100}),
  event(5,8,'session.preparation',{stage:'components_uploaded',elapsed_ms:6000}),
  event(6,10,'session.preparation',{stage:'turn_files_ready',elapsed_ms:2000}),
  event(7,10,'session.activity',{phase:'starting_cli'}),event(8,13,'session.activity',{phase:'restoring_session'}),
  event(9,15,'session.activity',{phase:'validating_message'}),event(10,16,'session.activity',{phase:'submitting_message'}),
  event(11,17,'session.activity',{phase:'waiting_model'}),event(12,21,'session.activity',{phase:'thinking'}),
  event(13,22,'runtime.reused',{reused:false}),event(14,99,'session.activity',{phase:'waiting_model'})];
 const summary=bridgeStartup([...events,events[1]],'s');
 const expected:Record<string,number>={connection:2000,components:6000,turn_files:2000,agent:3000,restore:2000,submission:1000,first_output:4000};
 for(const stage of summary.stages)assert.equal(stage.milliseconds,expected[stage.id]??null,stage.id);
 assert.equal(summary.upload_bytes,100);assert.equal(summary.component_mode,'uploaded');assert.equal(summary.runtime_reused,false);
});

test('parallel remote preparation and worker startup keep their own durations without treating a cache hit as a reused process',()=>{
 const preparation=(sequence:number,seconds:number,stage:string,elapsed_ms:number)=>event(sequence,seconds,'session.preparation',{stage,elapsed_ms});
 const summary=bridgeStartup([
  preparation(1,0,'checking_components',0),
  preparation(2,3,'tunnel_ready',1100),preparation(3,4,'components_reused',2800),
  preparation(4,4,'preparing_remote_runtime',0),preparation(5,5,'file_channel_ready',4200),
  preparation(6,6,'runtime_directory_ready',3500),preparation(7,8,'bootstrap_staged',1400),
  preparation(8,8,'starting_worker',0),preparation(9,9,'worker_started',1234),
  preparation(10,9,'waiting_worker_ready',0),preparation(11,11,'worker_ready',1800),
  preparation(12,11,'preparing_turn_files',0),preparation(13,14,'turn_files_ready',2631),
  event(14,14,'runtime.reused',{reused:false}),event(15,15,'session.activity',{phase:'starting_cli'}),
  event(16,18,'session.activity',{phase:'restoring_session'}),event(17,19,'session.activity',{phase:'validating_message'}),
  event(18,20,'session.activity',{phase:'submitting_message'}),event(19,22,'session.activity',{phase:'waiting_model'}),
  event(20,25,'session.activity',{phase:'responding'}),
 ],'s');
 assert.deepEqual(Object.fromEntries(summary.stages.map(stage=>[stage.id,stage.milliseconds])),{
  connection:null,runtime_identity:null,previous_runtime:null,components:2800,tunnel:1100,file_channel:4200,runtime_directory:3500,bootstrap:1400,
  remote_preparation:4000,worker_start:1234,worker_handshake:1800,turn_files:2631,
  fork:null,agent:3000,restore:1000,submission:2000,first_output:3000,
 });
 assert.equal(summary.component_mode,'reused');
 assert.equal(summary.runtime_reused,false);
 assert.equal(summary.upload_bytes,null);
});

test('incomplete remote preparation never uses a start marker as a completion duration',()=>{
 const summary=bridgeStartup([
  event(1,0,'session.preparation',{stage:'preparing_remote_runtime',elapsed_ms:0}),
  event(2,1,'session.preparation',{stage:'waiting_worker_ready',elapsed_ms:0}),
  event(3,2,'session.preparation',{stage:'file_channel_ready',elapsed_ms:-1}),
  event(4,3,'session.preparation',{stage:'worker_started',elapsed_ms:'1000'}),
  event(5,4,'session.preparation',{stage:'worker_ready',elapsed_ms:1000},'foreign'),
 ],'s');
 for(const id of ['remote_preparation','worker_start','worker_handshake','file_channel'])
  assert.equal(summary.stages.find(stage=>stage.id===id)!.milliseconds,null,id);
});
test('a worker hit is not a CLI hit; an early waiting hint, agent activity and text are distinct',()=>{
 const receipt=event(3,5,'native.event',{native:{method:'crossnode/runtimeProgress',params:{phase:'waiting_model'},
   startup_timing:{cli:'cold',resume:true,ms:{native_ack:33,worker_to_input:125,bridge:35,snapshot:31}}}});
 const summary=bridgeStartup([event(1,0,'runtime.reused',{reused:true}),event(2,1,'session.activity',{phase:'waiting_model'}),
   receipt,receipt,event(4,6,'tool.requested',{}),event(5,10,'session.activity',{phase:'thinking'})],'s',{
   browser:{started:1,storage:12,rendered:13456}, createdAt:event(0,0,'',{}).created_at,firstResponseAt:event(400,13,'',{}).created_at});
 assert.equal(summary.runtime_reused,true);
 assert.equal(summary.highlight,undefined);
 assert.deepEqual(summary.primary,{id:'session_ack',milliseconds:5000});
 assert.equal(summary.cli,'cold');assert.ok(summary.resumed);
 assert.equal(summary.stages.find(s=>s.id==='first_output')?.milliseconds,1000);
 assert.deepEqual(Object.fromEntries(summary.details.map(s=>[s.id,s.milliseconds])),
   {storage:12,rendered:13456,host_text:13000,bridge:35,snapshot:31,worker_to_input:125,native_ack:33,ack_text:8000});
});

test('slow diagnostics preserve a catalog timeout and never infer an ACK from an error or activity',()=>{
 const summary=bridgeStartup([event(1,1,'session.activity',{phase:'waiting_model'}),
   event(2,2,'native.event',{native:{type:'crossnode.error',startup_timing:{cli:'resident',catalog:'timeout',
    ms:{catalog:2503,config_read:-3,worker_to_input:'6',secret:10000},failed:['permission','secret']}}}),
   event(3,3,'session.activity',{phase:'responding'})],'s');
 assert.equal(summary.highlight,'catalog');assert.equal(summary.catalog,'timeout');
 assert.deepEqual(summary.failed,['permission']);
 assert.deepEqual(summary.details,[{id:'catalog',milliseconds:2503}]);
 assert.equal(summary.stages.find(s=>s.id==='first_output')?.milliseconds,null);
});

test('startup isolates the observed reconnect interval from first text and ignores unrelated errors',()=>{
 const notice=(seq:number,seconds:number,method:string,extra:object)=>event(seq,seconds,'native.event',{
    native:{method,params:{threadId:'main',...extra}}});
 const retry={turnId:'turn',willRetry:true,error:{codexErrorInfo:{responseStreamDisconnected:{}}}};
 const fallback={message:'Falling back from WebSockets to HTTPS transport. local details'};
 const events=[
   notice(1,1,'turn/started',{turn:{id:'turn'}}),
   event(2,1,'session.activity',{phase:'waiting_model'}),
   notice(3,2,'error',{...retry,threadId:'other'}),
   notice(4,2,'error',{...retry,turnId:'previous'}),
   notice(5,2,'error',{...retry,willRetry:false}),
   notice(6,3,'error',retry),notice(7,4,'error',retry),
   notice(8,7,'warning',{...fallback,threadId:'child'}),
   notice(9,9,'warning',fallback),event(10,11,'message.delta',{text:'first'}),
   notice(11,15,'error',retry),
 ];
 const r=bridgeStartup([...events,events[5]],'s');
 assert.equal(r.highlight,'reconnect');assert.equal(r.retries,2);assert.equal(r.httpsFallback,true);
 assert.equal(r.details.find(s=>s.id==='reconnect')?.milliseconds,6000);
 assert.equal(r.details.find(s=>s.id==='https_text')?.milliseconds,2000);
 assert.equal(r.stages.find(s=>s.id==='first_output')?.milliseconds,10000);
 assert.ok(!JSON.stringify(r).includes('local details'));
 const partial=bridgeStartup(events.slice(0,7),'s');
 assert.equal(partial.httpsFallback,false);assert.equal(partial.retries,2);
 assert.equal(partial.details.some(s=>s.id==='reconnect'),false);
});

test('scheduler queue, prior maintenance and prewarm waits keep their own clocks',()=>{
 const r=bridgeStartup([event(1,0,'session.activity',{phase:'connecting_node'}),
   event(2,1,'session.queued',{}),event(3,11,'session.activity',{phase:'connecting_node'}),
   event(4,12,'session.preparing',{}),event(5,13,'session.activity',{phase:'preparing_runtime'}),
   event(6,14,'session.preparation',{stage:'prewarm_wait',elapsed_ms:814}),
   event(7,15,'session.preparation',{stage:'mcp_maintenance_done',elapsed_ms:605})],'s');
 assert.equal(r.stages.find(s=>s.id==='connection')?.milliseconds,3000);
 assert.deepEqual(Object.fromEntries(r.details.map(s=>[s.id,s.milliseconds])),{queued:10000,prewarm_wait:814,mcp_maintenance:605});
 assert.equal(r.highlight,'queued');
});

test('tool execution and a projected wait do not conceal a slow catalog or imply a native ACK',()=>{
 const r=bridgeStartup([event(1,2,'native.event',{native:{method:'crossnode/runtimeProgress',
   params:{phase:'waiting_model',provider:'dsh'},startup_timing:{cli:'cold',catalog:'timeout',ms:{catalog:2500}}}}),
   event(2,2,'tool.requested',{}),event(3,20,'message.delta',{text:'after tool'})],'s');
 assert.equal(r.highlight,'catalog');assert.equal(r.details.some(s=>s.id==='ack_text'),false);
});

test('startup distinguishes host, browser, acceptance and native start without timing model output',()=>{
 const begin=event(1,1,'session.activity',{phase:'queued',submission:{queue_ms:2,preflight_ms:20,admission_wait_ms:10,persist_ms:68,total_ms:100}});
 const ack=event(2,2,'native.event',{native:{method:'crossnode/runtimeProgress',params:{provider:'codex',phase:'waiting_model'},startup_timing:{ms:{native_ack:5}}}});
 const wrong=event(3,3,'native.event',{native:{method:'turn/started',params:{threadId:'other',turn:{id:'unmatched'}}}});
 const matched=event(4,4,'native.event',{native:{method:'turn/started',params:{threadId:'t',turn:{id:'a'}},crossnode:{native_started:true}}});
 const s=bridgeStartup([begin,ack,wrong,matched,event(5,29,'message.delta',{text:'abc'})],'s',
    {browser:{started:0,ackSeen:1200,startedSeen:3200,buffered:true}});
 assert.deepEqual(s.primary,{id:'click_started',milliseconds:3200});
 assert.equal(s.buffered,true);
 assert.equal(s.observed.find(x=>x.id==='host_started')?.milliseconds,3100);
 assert.equal(s.observed.find(x=>x.id==='host_ack')?.milliseconds,1100);
 assert.equal(s.highlight,undefined);
 assert.equal(bridgeStartup([begin,ack,wrong],'s').primary?.id,'host_ack');
 const acp=event(2,3,'native.event',{native:{method:'crossnode/antigravity',params:{event:'turn_started'},startup_timing:{ms:{worker_to_input:125}}}});
 assert.deepEqual(bridgeStartup([begin,acp],'s').primary,{id:'host_attempt',milliseconds:2100});
});

test('CNS publication, queue time, image reuse and worker receipt never imply native start',()=>{
 const sent=event(1,0,'session.preparation',{stage:'turn_files_ready',elapsed_ms:230,transfer:{
   publish_turn_ms:180,queue_ms:10,server_ms:20,image_bytes_saved:50000,image_refs:2}});
 const receipt=event(2,1,'native.event',{native:{type:'crossnode.command_accepted',worker_receipt_ms:245,
   model_submission_confirmed:false}});
 const r=bridgeStartup([sent,receipt],'s');
 assert.equal(r.primary,undefined);
 assert.equal(r.imageRefs,2);assert.equal(r.imageBytesSaved,50000);
 assert.equal(r.stages.find(x=>x.id==='turn_files')?.milliseconds,230);
 assert.deepEqual(r.details.filter(x=>['single_publish','cns_queue','cns_server','worker_receipt'].includes(x.id))
   .map(x=>x.milliseconds),[180,10,20,245]);
});

test('ZCode receipt has a separate acceptance timestamp without inventing model start',()=>{
 const initial=event(1,0,'session.activity',{submission:{total_ms:23}});
 const attempt=event(2,1,'native.event',{native:{method:'crossnode/zcode',params:{event:'turn_started'},startup_timing:{ms:{}}}});
 const ack=event(3,2,'native.event',{native:{method:'crossnode/zcode',params:{event:'turn_accepted',sessionId:'native',nativeInputId:'input'}}});
 const info=bridgeStartup([initial,attempt,ack,event(4,27,'message.delta',{text:'later'})],'s');
 assert.deepEqual(info.primary,{id:'host_ack',milliseconds:2023});
 assert.equal(info.observed.some(x=>x.id==='host_started'),false);
});

test('Host preparation and native thread handoff keep independent clocks and require an actual receipt',()=>{
  const progress=event(1,0,'session.preparation',{stage:'runtime_identity_ready',elapsed_ms:17,
    host_timing:{projection_ms:3,execution_ms:0,attachments_ms:10,authority_ms:2,context_ms:4,runtime_wait_ms:21,loop_active_ms:1042}});
  const ack=event(2,1,'native.event',{native:{method:'crossnode/runtimeProgress',params:{provider:'codex',phase:'waiting_model'},
    startup_timing:{cli:'prewarmed',thread_standby:'resume',resume:true,ms:{native_ack:47}}}});
  const data=bridgeStartup([progress,ack],'s');
  assert.equal(data.threadStandby,'resume');
  assert.equal(data.details.find(row=>row.id==='runtime_wait')?.milliseconds,21);
  assert.equal(data.details.find(row=>row.id==='authority')?.milliseconds,2);
  assert.equal(data.stages.find(row=>row.id==='runtime_identity')?.milliseconds,17);
  assert.equal(data.highlight,undefined);
  assert.equal(bridgeStartup([progress],'s').threadStandby,null);
});

test('missing, foreign or reversed evidence never invents zero-duration success',()=>{
 assert.ok(bridgeStartup([event(1,1,'session.activity',{phase:'connecting_node'},'other')],'s').stages.every(s=>s.milliseconds===null));
 const result=bridgeStartup([event(1,10,'session.activity',{phase:'starting_cli'}),event(2,5,'session.activity',{phase:'submitting_message'}),
  event(3,12,'session.preparation',{stage:'components_reused',elapsed_ms:-1})],'s');
 assert.equal(result.stages.find(s=>s.id==='agent')!.milliseconds,null);
 assert.equal(result.stages.find(s=>s.id==='components')!.milliseconds,null);
 assert.equal(result.upload_bytes,null);
});
