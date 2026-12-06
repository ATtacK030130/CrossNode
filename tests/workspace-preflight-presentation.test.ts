import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildSteps,summarizeSteps,type StepEvent} from '../packages/workbench/src/lib-steps.ts';
import {toolFailurePresentation} from '../packages/workbench/src/lib-failure-presentation.ts';
import {setLocale} from '../packages/workbench/src/lib-i18n.ts';

const recovery={blocked:true,blocking_operations:[{operation_id:'older-operation',tool:'browser_navigate',status:'unknown',readable:false}],next_action:'owner_reconcile'};
const preflight=(code='STATE_UNKNOWN')=>({executed:false,phase:'workspace_preflight',error:{code,message:'An earlier project operation needs verification.'},workspace_recovery:recovery});
const receipt=(result:unknown,status='failed')=>({execution_node_id:'local',workspace_id:'project',data:{id:'new-operation',status,tool:'commands_exec',result}});
const call=(provider:'dsh'|'claude'|'codex',result:unknown):StepEvent[]=>{
  const values=provider==='dsh'?
    [{method:'session.event',params:{event:{type:'tool/call',data:{callId:'call',name:'mcp__crossnode__commands_exec',arguments:{executable:'pwsh.exe'}}}}},
      {method:'session.event',params:{event:{type:'tool/result',data:{message:{toolCallId:'call',isError:true,content:[{type:'text',text:JSON.stringify(result)}]}}}}}]
    :provider==='claude'?
      [{type:'assistant',message:{content:[{type:'tool_use',id:'call',name:'mcp__crossnode__commands_exec',input:{executable:'pwsh.exe'}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',is_error:true,content:JSON.stringify(result)}]}}]
      :[{method:'item/tool/call',id:1,params:{threadId:'thread',turnId:'turn',callId:'call',tool:'crossnode_commands_exec',arguments:{executable:'pwsh.exe'}}},
        {method:'crossnode/toolResult',params:{threadId:'thread',turnId:'turn',callId:'call',request_id:1,tool:'commands_exec',result}}];
  return values.map((native,index)=>({sequence:index+1,kind:'native.event',payload:{native}}));
};

for(const provider of ['dsh','claude','codex'] as const)test(provider+' preflight rejection shows the blocked project and does not claim a command ran',()=>{
  const result=receipt(preflight()),[step,...extra]=buildSteps(provider,call(provider,result),true);
  assert.equal(extra.length,0);assert.equal(step.status,'failed');assert.equal(step.failure?.category,'workspace_blocked');
  assert.equal(step.failure?.label,'Project state needs review · not executed');assert.equal(step.failure?.notExecuted,true);
  assert.equal(step.failure?.reason,preflight().error.message);assert.deepEqual(typeof step.result==='string'?JSON.parse(step.result):step.result,result);
  assert.equal(summarizeSteps([step]).text,'1 action not executed');
  assert.doesNotMatch(step.failure!.label,/Connection interrupted|parameters|Command failed/);
});

test('workspace busy before execution is separate from invalid input and actual command exit failure',()=>{
  const busy=toolFailurePresentation(receipt(preflight('BUSY')),{},'failed')!;
  assert.equal(busy.category,'busy');assert.equal(busy.label,'项目暂忙 · 本次未执行');assert.equal(busy.notExecuted,true);
  const actual=toolFailurePresentation(receipt({exit_code:7,stderr:'Compilation failed'}),{},'failed')!;
  assert.equal(actual.category,'command_failed');assert.equal(actual.notExecuted,undefined);assert.match(actual.reason,/退出码 7/);
});
test('an uncertain operation or an incomplete preflight marker cannot prove that the current call was never executed',()=>{
  for(const status of ['unknown','partial']){
    const output=toolFailurePresentation(receipt(preflight(),status),{},'incomplete');
    assert.equal(output?.notExecuted,undefined);assert.doesNotMatch(output?.label??'',/本次未执行/);
  }
  for(const partial of [{executed:false},{phase:'workspace_preflight'},{executed:true,phase:'workspace_preflight'}]){
    const output=toolFailurePresentation(receipt({...partial,error:preflight().error}),{},'failed');
    assert.equal(output?.notExecuted,undefined);
  }
});
test('workspace preflight labels follow locale while preserving the exact source and recovery evidence',()=>{
  setLocale('en');
  try{
    const result=receipt(preflight()),[step]=buildSteps('dsh',call('dsh',result),true);
    assert.equal(step.failure?.label,'Project state needs review · not executed');assert.deepEqual(JSON.parse(String(step.result)),result);
  }finally{setLocale('zh-CN');}
});
