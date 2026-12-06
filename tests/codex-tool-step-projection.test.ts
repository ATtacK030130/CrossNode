import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {buildSteps,summarizeSteps,type StepEvent} from '../packages/workbench/src/lib-steps.ts';
import {stepView} from '../packages/workbench/src/lib-step-detail.ts';
import {runCodex} from '../packages/agent-host/src/codex.ts';
import type {BridgeClient} from '../packages/mcp-bridge/src/client.ts';

const scope={threadId:'thread',turnId:'turn'};
const invalid={error:{code:'INVALID_REQUEST',message:'executable: Invalid input: expected string, received number'},executed:false,phase:'input_validation'};
const native=(method:string,params:unknown,id?:number|string)=>({method,params,...(id===undefined?{}:{id})});
const events=(values:unknown[]):StepEvent[]=>values.map((value,index)=>({sequence:index+1,kind:'native.event',payload:{native:value}}));
const request=(callId='call',id:number|string=1,more={})=>native('item/tool/call',{...scope,tool:'crossnode_commands_exec',arguments:{executable:23},callId,...more},id);
const receipt=(result:unknown=invalid,more={})=>native('crossnode/toolResult',{...scope,tool:'commands_exec',callId:'call',request_id:1,result,...more});
const final=(more={},params={})=>native('item/completed',{...scope,...params,item:{id:'call',type:'dynamicToolCall',tool:'crossnode_commands_exec',arguments:{executable:23},status:'failed',success:false,contentItems:[{type:'inputText',text:JSON.stringify(invalid)}],...more}});
function permutations<T>(values:T[]):T[][] {return values.length?values.flatMap((value,index)=>permutations(values.filter((_,i)=>i!==index)).map(tail=>[value,...tail])):[[]];}

test('Codex request, receipt and final item produce one parameter failure in every arrival order',()=>{
  for(const input of permutations([request(),receipt(),final()])){
    const steps=buildSteps('codex',events(input),true);assert.equal(steps.length,1);
    const [step]=steps;assert.equal(step.status,'failed');assert.equal(step.failure?.label,'Invalid parameters · not executed');
    assert.equal(step.failure?.reason,invalid.error.message);assert.equal(step.failure?.notExecuted,true);
    assert.deepEqual(step.result,invalid);assert.deepEqual(step.input,{executable:23});
    const summary=summarizeSteps(steps);assert.equal(summary.failed,1);assert.equal(summary.text,'1 action not executed');
    assert.doesNotMatch(summary.text,/Ran|Read|Changed/i);
  }
});

test('Codex JSON-RPC identity is bridged to the final item call ID by a late request',()=>{
  for(const input of permutations([request(),receipt(invalid,{callId:undefined}),final()])){
    const [step,...extra]=buildSteps('codex',events(input),true);assert.equal(extra.length,0);assert.equal(step.failure?.notExecuted,true);assert.deepEqual(step.result,invalid);
  }
});

test('old Codex histories without a request still display the detailed receipt and final-item arguments',()=>{
  for(const input of [[receipt(),final()],[final(),receipt()]]){
    const steps=buildSteps('codex',events(input),true);assert.equal(steps.length,1);assert.equal(steps[0].failure?.reason,invalid.error.message);
    assert.deepEqual(steps[0].input,{executable:23});assert.equal(summarizeSteps(steps).failed,1);
  }
  const [onlyReceipt]=buildSteps('codex',events([receipt()]),true);assert.equal(onlyReceipt.failure?.notExecuted,true);
  const [onlyFinal]=buildSteps('codex',events([final()]),true);assert.equal(onlyFinal.failure?.notExecuted,true);
});

test('generic native errors and INVALID_REQUEST without evidence do not imply an exit failure or proof of non-execution',()=>{
  const [opaque]=buildSteps('codex',events([final({contentItems:null})]),true);
  assert.equal(opaque.status,'failed');assert.match(opaque.detail!,/native tool call failed/);assert.equal(opaque.failure,undefined);assert.equal(opaque.output,undefined);
  const [plain]=buildSteps('codex',events([final({contentItems:[{type:'inputText',text:JSON.stringify({error:invalid.error})}]})]),true);
  assert.equal(plain.failure?.label,'Invalid parameters');assert.equal(plain.failure?.notExecuted,undefined);
  for(const partial of [{executed:false},{phase:'input_validation'},{executed:true,phase:'input_validation'}]){
    const [step]=buildSteps('codex',events([receipt({error:invalid.error,...partial})]),true);assert.equal(step.failure?.notExecuted,undefined);
  }
});

test('Codex concurrent tools retain their own result across reused call IDs in different turns and threads',()=>{
  const values=[
    request('same',11,{threadId:'a',turnId:'turn-a'}),request('same',12,{threadId:'a',turnId:'turn-b'}),request('same',13,{threadId:'b',turnId:'turn-a'}),
    receipt({data:{id:'second',status:'succeeded',exit_code:0}},{callId:'same',request_id:12,threadId:'a',turnId:'turn-b'}),
    receipt(invalid,{callId:'same',request_id:13,threadId:'b',turnId:'turn-a'}),
    receipt({data:{id:'first',status:'failed',result:{exit_code:2,stderr:'compiler failed'}}},{callId:'same',request_id:11,threadId:'a',turnId:'turn-a'}),
    final({id:'same',contentItems:null},{threadId:'a',turnId:'turn-b'}),
  ];
  const steps=buildSteps('codex',events(values),true);assert.equal(steps.length,3);
  assert.deepEqual(steps.map(step=>step.status),['failed','ok','failed']);assert.equal(steps[0].failure?.category,'command_failed');assert.equal(steps[2].failure?.notExecuted,true);
  assert.equal(summarizeSteps(steps).failed,2);
});

test('Codex numeric and string JSON-RPC IDs remain distinct, and ambiguous legacy scope never settles an arbitrary call',()=>{
  const steps=buildSteps('codex',events([request('a',1),request('b','1'),receipt(invalid,{callId:undefined,request_id:'1'})]),true);
  assert.equal(steps.length,2);assert.equal(steps[0].status,'incomplete');assert.equal(steps[1].status,'failed');
  const ambiguous=buildSteps('codex',events([
    request('same',1,{turnId:'one'}),request('same',2,{turnId:'two'}),
    receipt(invalid,{callId:'same',request_id:undefined,turnId:undefined}),
  ]),true);
  assert.deepEqual(ambiguous.map(step=>step.status),['incomplete','incomplete','failed']);
  const identified=buildSteps('codex',events([
    request('same',1,{turnId:'one'}),request('same',2,{turnId:'two'}),
    receipt(invalid,{callId:'same',request_id:2,turnId:undefined}),
  ]),true);
  assert.deepEqual(identified.map(step=>step.status),['incomplete','failed']);
});

test('legacy Codex receipts with no identity retain their per-tool FIFO association',()=>{
  const first=receipt(invalid,{callId:undefined,request_id:undefined,threadId:undefined,turnId:undefined});
  const second=receipt({data:{status:'succeeded',exit_code:0}},{callId:undefined,request_id:undefined,threadId:undefined,turnId:undefined});
  const steps=buildSteps('codex',events([first,second,request('one',1),request('two',2)]),true);
  assert.equal(steps.length,2);assert.equal(steps[0].status,'failed');assert.equal(steps[1].status,'ok');
});

test('native dynamic completion preserves background and uncertain tool outcomes instead of marking every completed invocation successful',()=>{
  for(const status of ['running','unknown','partial']){
    const value=final({status:'completed',success:true,contentItems:[{type:'inputText',text:JSON.stringify({data:{id:'op',status}})}]});
    const [step]=buildSteps('codex',events([value]),false);assert.equal(step.status,status==='running'?'running':'incomplete');assert.equal(step.operationId,'op');
    assert.equal(summarizeSteps([step]).failed,0);
  }
});

test('late dynamic started events and less precise native failures cannot overwrite actual Host receipts',()=>{
  const started=native('item/started',{...scope,item:{id:'call',type:'dynamicToolCall',tool:'crossnode_commands_exec',arguments:{executable:'tool'},status:'inProgress'}});
  const success={data:{id:'op',status:'succeeded',result:{exit_code:0,stdout:'host evidence'}}};
  const steps=buildSteps('codex',events([request(),receipt(success),final({contentItems:null}),started,final({contentItems:null})]),true);
  assert.equal(steps.length,1);assert.equal(steps[0].status,'ok');assert.equal(steps[0].output,'host evidence');
  const [withoutReceipt]=buildSteps('codex',events([final(),started]),true);assert.equal(withoutReceipt.failure?.notExecuted,true);
  const hostSteps=buildSteps('codex',[
    ...events([request()]),{sequence:2,kind:'host.tool_result',payload:{tool:'commands_exec',input:{executable:23},result:success}},
    ...events([final({contentItems:null})]).map(event=>({...event,sequence:3})),
  ],true);
  assert.equal(hostSteps.length,1);assert.equal(hostSteps[0].status,'ok');assert.equal(hostSteps[0].output,'host evidence');
});

test('native dynamic media content does not inject embedded image bytes into step diagnostics',()=>{
  const [step]=buildSteps('codex',events([final({tool:'crossnode_images_read',arguments:{paths:['a.png']},status:'completed',success:true,
    contentItems:[{type:'inputText',text:'Image received'},{type:'inputImage',imageUrl:'data:image/png;base64,private-image-bytes'}]})]),true);
  assert.equal(step.status,'ok');assert.equal(step.result,'Image received');assert.equal(step.images?.[0].path,'a.png');assert.doesNotMatch(JSON.stringify(step),/private-image-bytes/);
});

test('real Codex adapter input rejection projects once and never invokes the bridge or attributes a foreign request',{timeout:15000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-step-projection-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-codex-step-projection-'));await fs.rm(directory,{recursive:true});});
  const script=path.join(directory,'fixture.mjs');
  await fs.writeFile(script,`
import {createInterface} from 'node:readline';
const send=value=>console.log(JSON.stringify(value));let returned=0;
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line);
  if(m.method==='initialize')send({id:m.id,result:{}});
  if(m.method==='config/read')send({id:m.id,result:{config:{}}});
  if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-owned'}}});
  if(m.method==='turn/start'){
    send({id:m.id,result:{turn:{id:'turn-owned'}}});
    send({id:901,method:'item/tool/call',params:{threadId:'thread-owned',turnId:'turn-owned',callId:'owned',tool:'crossnode_commands_exec',arguments:{executable:23,idempotency_key:'fixture-key'}}});
    send({id:902,method:'item/tool/call',params:{threadId:'foreign',turnId:'foreign',callId:'foreign',tool:'crossnode_commands_exec',arguments:{executable:23,idempotency_key:'fixture-key'}}});
  }
  if(m.id===901){send({method:'item/completed',params:{threadId:'thread-owned',turnId:'turn-owned',item:{id:'owned',type:'dynamicToolCall',tool:'crossnode_commands_exec',arguments:{executable:23,idempotency_key:'fixture-key'},status:'failed',...m.result}}});returned++;}
  if(m.id===902)returned++;
  if(returned===2){returned=3;send({method:'turn/completed',params:{threadId:'thread-owned',turn:{id:'turn-owned',status:'completed'}}});}
});`);
  const observed:unknown[]=[];let bridgeCalls=0;
  const outcome=await runCodex({executable:process.execPath,executableArgs:[script],cwd:directory,prompt:'Synthetic protocol fixture',signal:AbortSignal.timeout(10000),
    stderr:()=>{},emit:event=>observed.push(event),bridge:{call:async()=>{bridgeCalls++;throw Error('Invalid input must not reach the bridge');}}as unknown as BridgeClient});
  assert.equal(outcome.status,'completed');assert.equal(bridgeCalls,0);
  const steps=buildSteps('codex',events(observed),true);assert.equal(steps.length,1);assert.equal(steps[0].failure?.notExecuted,true);assert.match(steps[0].failure!.reason,/executable/);
  assert.doesNotMatch(JSON.stringify(steps),/foreign/);assert.equal(summarizeSteps(steps).failed,1);
});

test('Codex native item/started projects running steps and merges cleanly through approval and item/completed',()=>{
  const startedCmd=native('item/started',{...scope,item:{id:'cmd-1',type:'commandExecution',command:'npm test',cwd:'D:\\repo',status:'inProgress',aggregatedOutput:null}});
  const reqCmd=native('item/commandExecution/requestApproval',{...scope,itemId:'cmd-1',command:'npm test'},101);
  const acceptCmd=native('crossnode/nativeApprovalDecision',{...scope,itemId:'cmd-1',request_id:101,tool_name:'item/commandExecution/requestApproval',decision:'accept'});
  const delta1=native('item/commandExecution/outputDelta',{...scope,itemId:'cmd-1',delta:'PASS suite 1\n'});
  const delta2=native('item/commandExecution/outputDelta',{...scope,itemId:'cmd-1',delta:'PASS suite 2\n'});
  const completedCmd=native('item/completed',{...scope,item:{id:'cmd-1',type:'commandExecution',command:'npm test',cwd:'D:\\repo',status:'completed',exitCode:0,aggregatedOutput:'PASS suite 1\nPASS suite 2\n'}});

  const running=buildSteps('codex',events([startedCmd]),false);
  assert.equal(running.length,1);
  assert.equal(running[0].status,'running');
  assert.equal(running[0].kind,'command');
  assert.equal(running[0].target,'npm test');
  assert.equal(buildSteps('codex',events([startedCmd]),true)[0].status,'incomplete');

  const awaiting=buildSteps('codex',events([startedCmd,reqCmd]),false);
  assert.equal(awaiting.length,1);
  assert.equal(awaiting[0].status,'waiting');

  const accepted=buildSteps('codex',events([startedCmd,reqCmd,acceptCmd]),false);
  assert.equal(accepted.length,1);
  assert.equal(accepted[0].status,'waiting');

  const streaming=buildSteps('codex',events([startedCmd,reqCmd,acceptCmd,delta1,delta2]),false);
  assert.equal(streaming.length,1);
  assert.equal(streaming[0].status,'running');
  assert.equal(streaming[0].output,'PASS suite 1\nPASS suite 2\n');
  assert.deepEqual(stepView(streaming[0]),{kind:'command',script:'npm test',output:'PASS suite 1\nPASS suite 2'});

  const done=buildSteps('codex',events([startedCmd,reqCmd,acceptCmd,delta1,delta2,completedCmd,startedCmd,delta1]),true);
  assert.equal(done.length,1);
  assert.equal(done[0].status,'ok');
  assert.equal(done[0].detail,'Exit code 0');
  assert.equal(done[0].output,'PASS suite 1\nPASS suite 2\n');
  assert.deepEqual(stepView(done[0]),{kind:'command',script:'npm test',output:'PASS suite 1\nPASS suite 2'});

  // Approval -> accept -> started -> failed ordering also merges into one step.
  const failedFlow=buildSteps('codex',events([
    native('item/commandExecution/requestApproval',{...scope,itemId:'cmd-2',command:'tsc'},102),
    native('crossnode/nativeApprovalDecision',{...scope,itemId:'cmd-2',request_id:102,tool_name:'item/commandExecution/requestApproval',decision:'accept'}),
    native('item/started',{...scope,item:{id:'cmd-2',type:'commandExecution',command:'tsc',status:'inProgress'}}),
    native('item/commandExecution/outputDelta',{...scope,itemId:'cmd-2',delta:'TS2322 error\n'}),
    native('item/completed',{...scope,item:{id:'cmd-2',type:'commandExecution',command:'tsc',status:'failed',exitCode:2,aggregatedOutput:null}}),
  ]),true);
  assert.equal(failedFlow.length,1);
  assert.equal(failedFlow[0].status,'failed');
  assert.equal(failedFlow[0].detail,'Exit code 2');
  assert.equal(failedFlow[0].output,'TS2322 error\n');

  // Declined approval followed by declined completion and stale started event stays declined.
  const declinedFlow=buildSteps('codex',events([
    native('item/commandExecution/requestApproval',{...scope,itemId:'cmd-3',command:'rm -rf /tmp/x'},103),
    native('crossnode/nativeApprovalDecision',{...scope,itemId:'cmd-3',request_id:103,tool_name:'item/commandExecution/requestApproval',decision:'decline'}),
    native('item/started',{...scope,item:{id:'cmd-3',type:'commandExecution',command:'rm -rf /tmp/x',status:'inProgress'}}),
    native('item/completed',{...scope,item:{id:'cmd-3',type:'commandExecution',command:'rm -rf /tmp/x',status:'declined',exitCode:null}}),
  ]),true);
  assert.equal(declinedFlow.length,1);
  assert.equal(declinedFlow[0].status,'declined');
  assert.match(declinedFlow[0].detail!,/denied/i);
});

test('Codex native commandExecution output deltas are bounded to prevent unbounded memory growth',()=>{
  const chunk='x'.repeat(40_000);
  const steps=buildSteps('codex',events([
    native('item/started',{...scope,item:{id:'big-cmd',type:'commandExecution',command:'dump',status:'inProgress'}}),
    native('item/commandExecution/outputDelta',{...scope,itemId:'big-cmd',delta:chunk}),
    native('item/commandExecution/outputDelta',{...scope,itemId:'big-cmd',delta:chunk}),
    native('item/commandExecution/outputDelta',{...scope,itemId:'big-cmd',delta:'TAIL-MARKER\n'}),
  ]),false);
  assert.equal(steps.length,1);
  assert.ok((steps[0].output?.length ?? 0)<=65536);
  assert.match(steps[0].output!,/^…\[truncated\]\n/);
  assert.match(steps[0].output!,/TAIL-MARKER\n$/);
});

test('Codex native fileChange renders expanded diffs, preserves stats on success, and omits stats while running or failed',()=>{
  const changes=[
    {path:'src/a.ts',kind:{type:'update',move_path:null},diff:'--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,4 @@\n const x = 1;\n-const y = 2;\n+const y = 3;\n+const z = 4;\n export { x, y };\n'},
    {path:'src/b.ts',kind:{type:'add'},diff:'export const added = true;\nexport const two = 2;\n'},
  ];
  const started=native('item/started',{...scope,item:{id:'fc-1',type:'fileChange',status:'inProgress',changes}});
  const patchDelta=native('item/fileChange/outputDelta',{...scope,itemId:'fc-1',delta:'Applying patch...\n'});
  const completed=native('item/completed',{...scope,item:{id:'fc-1',type:'fileChange',status:'completed',changes}});

  const live=buildSteps('codex',events([started,patchDelta]),false);
  assert.equal(live.length,1);
  assert.equal(live[0].status,'running');
  assert.equal(live[0].stats,undefined,'Running fileChange must not show completed diff stats');
  assert.equal(live[0].output,'Applying patch...\n');

  const done=buildSteps('codex',events([started,patchDelta,completed]),true);
  assert.equal(done.length,1);
  assert.equal(done[0].status,'ok');
  assert.deepEqual(done[0].files,['src/a.ts','src/b.ts']);
  assert.deepEqual(done[0].stats,{additions:4,deletions:1,files:2});
  assert.equal(done[0].output,'Applying patch...\n');
  const view=stepView(done[0]);
  assert.equal(view?.kind,'diff');
  if(view?.kind==='diff'){
    assert.equal(view.files.length,2);
    assert.equal(view.files[0].path,'src/a.ts');
    assert.deepEqual(view.files[0].hunks[0].map(line=>line.op+line.text),[
      ' const x = 1;','-const y = 2;','+const y = 3;','+const z = 4;',' export { x, y };',
    ]);
    assert.equal(view.files[1].path,'src/b.ts');
    assert.deepEqual(view.files[1].hunks[0].map(line=>line.op+line.text),[
      '+export const added = true;','+export const two = 2;',
    ]);
  }

  // Failed fileChange keeps attempted diff viewable but NEVER attaches success stats.
  const failed=buildSteps('codex',events([
    native('item/started',{...scope,item:{id:'fc-fail',type:'fileChange',status:'inProgress',changes:[{path:'src/c.ts',kind:{type:'update'},diff:'@@ -1 +1 @@\n-old\n+new\n'}]}}),
    native('item/completed',{...scope,item:{id:'fc-fail',type:'fileChange',status:'failed',changes:[{path:'src/c.ts',kind:{type:'update'},diff:'@@ -1 +1 @@\n-old\n+new\n'}]}}),
  ]),true);
  assert.equal(failed.length,1);
  assert.equal(failed[0].status,'failed');
  assert.equal(failed[0].stats,undefined);
  assert.doesNotMatch(summarizeSteps(failed).text,/Changed/i);
  const failedView=stepView(failed[0]);
  assert.equal(failedView?.kind,'diff');
  if(failedView?.kind==='diff'){
    assert.deepEqual(failedView.files[0].hunks[0].map(line=>line.op+line.text),['-old','+new']);
  }
});

test('Codex native mcpToolCall preserves arguments, progress, result, and error payloads without leaking image bytes',()=>{
  const args={repo:'owner/repo',state:'open'};
  const result={content:[{type:'text',text:'2 open issues'},{type:'image',mimeType:'image/png',data:'SECRET_BASE64_BYTES'}],structuredContent:{count:2}};
  const started=native('item/started',{...scope,item:{id:'mcp-1',type:'mcpToolCall',server:'github',tool:'list_issues',arguments:args,status:'inProgress'}});
  const progress=native('item/mcpToolCall/progress',{...scope,itemId:'mcp-1',message:'Fetching page 1'});
  const completed=native('item/completed',{...scope,item:{id:'mcp-1',type:'mcpToolCall',server:'github',tool:'list_issues',arguments:args,status:'completed',result,error:null}});

  const live=buildSteps('codex',events([started,progress]),false);
  assert.equal(live.length,1);
  assert.equal(live[0].status,'running');
  assert.equal(live[0].target,'github · list_issues');
  assert.deepEqual(live[0].input,args);
  assert.equal(live[0].detail,'Fetching page 1');

  const done=buildSteps('codex',events([started,progress,completed]),true);
  assert.equal(done.length,1);
  assert.equal(done[0].status,'ok');
  assert.equal(done[0].detail,undefined);
  assert.deepEqual(done[0].input,args);
  assert.deepEqual(done[0].result,{content:[{type:'text',text:'2 open issues'},{type:'image',mimeType:'image/png'}],structuredContent:{count:2}});
  assert.doesNotMatch(JSON.stringify(done[0]),/SECRET_BASE64_BYTES/);

  const failed=buildSteps('codex',events([
    native('item/started',{...scope,item:{id:'mcp-2',type:'mcpToolCall',server:'db',tool:'query',arguments:{sql:'SELECT 1'},status:'inProgress'}}),
    native('item/completed',{...scope,item:{id:'mcp-2',type:'mcpToolCall',server:'db',tool:'query',arguments:{sql:'SELECT 1'},status:'failed',result:null,error:{message:'connection refused'}}}),
  ]),true);
  assert.equal(failed.length,1);
  assert.equal(failed[0].status,'failed');
  assert.equal(failed[0].detail,'connection refused');
  assert.deepEqual(failed[0].input,{sql:'SELECT 1'});
  assert.deepEqual(failed[0].result,{error:{message:'connection refused'}});
});

test('Codex native webSearch and imageView items project lifecycle, targets, and media previews',()=>{
  const wsStart=native('item/started',{...scope,item:{id:'ws-1',type:'webSearch',query:'codex app server protocol',action:{type:'search',query:'codex app server protocol'}}});
  const wsDone=native('item/completed',{...scope,item:{id:'ws-1',type:'webSearch',query:'codex app server protocol',action:{type:'search',query:'codex app server protocol'},results:[{title:'Protocol Docs',url:'https://example.com/protocol'}]}});
  const wsOpen=native('item/completed',{...scope,item:{id:'ws-2',type:'webSearch',query:'open docs',action:{type:'openPage',url:'https://example.com/docs'}}});
  const wsFind=native('item/completed',{...scope,item:{id:'ws-3',type:'webSearch',query:'find ThreadItem',action:{type:'findInPage',url:'https://example.com/docs',pattern:'ThreadItem'}}});
  const imgStart=native('item/started',{...scope,item:{id:'img-1',type:'imageView',path:'screenshots/dialog.png'}});
  const imgDone=native('item/completed',{...scope,item:{id:'img-1',type:'imageView',path:'screenshots/dialog.png'}});
  const imgRemote=native('item/completed',{...scope,item:{id:'img-2',type:'imageView',path:'https://example.com/a.png'}});

  const live=buildSteps('codex',events([wsStart,imgStart]),false);
  assert.equal(live.length,2);
  assert.equal(live[0].kind,'search');
  assert.equal(live[0].status,'running');
  assert.equal(live[0].target,'codex app server protocol');
  assert.equal(live[1].kind,'read');
  assert.equal(live[1].status,'running');
  assert.equal(live[1].verb,'View image');
  assert.equal(live[1].target,'screenshots/dialog.png');
  assert.deepEqual(live[1].files,['screenshots/dialog.png']);
  assert.deepEqual(live[1].images,[{path:'screenshots/dialog.png'}]);

  const done=buildSteps('codex',events([wsStart,wsDone,wsOpen,wsFind,imgStart,imgDone,imgRemote]),true);
  assert.equal(done.length,5);
  assert.equal(done[0].status,'ok');
  assert.equal(done[0].verb,'Web search');
  assert.deepEqual(done[0].input,{query:'codex app server protocol',action:{type:'search',query:'codex app server protocol'}});
  assert.deepEqual(done[0].result,[{title:'Protocol Docs',url:'https://example.com/protocol'}]);
  assert.equal(done[1].verb,'Open page');
  assert.equal(done[1].target,'https://example.com/docs');
  assert.equal(done[2].verb,'Find in page');
  assert.equal(done[2].target,'ThreadItem · https://example.com/docs');
  assert.equal(done[3].status,'ok');
  assert.equal(done[3].toolName,'imageView');
  assert.deepEqual(done[3].images,[{path:'screenshots/dialog.png'}]);
  assert.equal(done[4].status,'ok');
  assert.equal(done[4].images,undefined,'Remote URLs must not become local file image previews');
});
