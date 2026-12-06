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
test('missing, foreign or reversed evidence never invents zero-duration success',()=>{
 assert.ok(bridgeStartup([event(1,1,'session.activity',{phase:'connecting_node'},'other')],'s').stages.every(s=>s.milliseconds===null));
 const result=bridgeStartup([event(1,10,'session.activity',{phase:'starting_cli'}),event(2,5,'session.activity',{phase:'submitting_message'}),
  event(3,12,'session.preparation',{stage:'components_reused',elapsed_ms:-1})],'s');
 assert.equal(result.stages.find(s=>s.id==='agent')!.milliseconds,null);
 assert.equal(result.stages.find(s=>s.id==='components')!.milliseconds,null);
 assert.equal(result.upload_bytes,null);
});
