import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendTerminalSelection,attachTerminalSelection,registerTerminalSelectionReceiver} from '../packages/workbench/src/lib-terminal-selection.ts';
const target={kind:'conversation' as const,id:'chat-a'};
const selection={project_id:'project-a',target,terminal_id:'terminal-a',text:'compiler output'};

test('selected terminal text appends without replacing a draft, and fences embedded markup',()=>{
  const result=appendTerminalSelection('Existing draft','```\nquoted terminal content\n```',100000);
  assert.equal(result.ok,true);if(!result.ok)return;
  assert.ok(result.text.startsWith('Existing draft\n\nTerminal output:\n````text\n'));
  assert.ok(result.text.endsWith('\n````'));
  assert.deepEqual(appendTerminalSelection('Existing draft','x'.repeat(100),50),{ok:false,reason:'too_large'});
  assert.deepEqual(appendTerminalSelection('A'.repeat(35),'a',50),{ok:false,reason:'too_large'});
});

test('terminal selection is delivered to one matching visible composer only',async()=>{
  let other=0,correct=0,hidden=0;
  const cleanups=[
    registerTerminalSelectionReceiver({projectId:'wrong-project',target,visible:()=>true,accept:()=>{other++;return {ok:true};}}),
    registerTerminalSelectionReceiver({projectId:'project-a',target:{...target,id:'wrong-chat'},visible:()=>true,accept:()=>{other++;return {ok:true};}}),
    registerTerminalSelectionReceiver({projectId:'project-a',target,visible:()=>false,accept:()=>{hidden++;return {ok:true};}}),
    registerTerminalSelectionReceiver({projectId:'project-a',target,visible:()=>true,accept:data=>{assert.equal(data.text,'compiler output');correct++;return {ok:true};}}),
  ];
  try{assert.deepEqual(await attachTerminalSelection(selection),{ok:true});assert.deepEqual({other,correct,hidden},{other:0,correct:1,hidden:0});}
  finally{cleanups.forEach(cleanup=>cleanup());}
});

test('detached tool window attaches once even when two matching views respond',async()=>{
  const modulePath='../packages/workbench/src/lib-terminal-selection.ts';
  const receiverA=await import(modulePath+'?test-receiver-a');
  const receiverB=await import(modulePath+'?test-receiver-b');
  let count=0;
  const scope={projectId:'project-a',target,visible:()=>true,accept:()=>{count++;return {ok:true as const};}};
  const closeA=receiverA.registerTerminalSelectionReceiver(scope),closeB=receiverB.registerTerminalSelectionReceiver(scope);
  try{assert.deepEqual(await attachTerminalSelection(selection),{ok:true});await new Promise(resolve=>setTimeout(resolve,25));assert.equal(count,1);}
  finally{closeA();closeB();}
});

test('selection with no visible composer is not queued or sent to another chat',async()=>{
  const original=globalThis.BroadcastChannel;
  try{Object.assign(globalThis,{BroadcastChannel:undefined});assert.deepEqual(await attachTerminalSelection(selection),{ok:false,reason:'no_composer'});}
  finally{globalThis.BroadcastChannel=original;}
});
