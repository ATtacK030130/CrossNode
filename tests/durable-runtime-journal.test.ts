import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DurableRuntimeJournal,durableJournalFilename,durableLeaseDigest,parseDurableFrame} from '../packages/agent-host/src/durable-runtime.ts';
import {promptSha256} from '../packages/agent-host/src/native-fork.ts';

test('durable journal advances an exact byte cursor only after private persisted frames and fences duplicate commands',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-runtime-journal-'));await fs.chmod(directory,0o700);
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const lease='a'.repeat(48),journal=new DurableRuntimeJournal(directory,lease),started=performance.now();
  assert.equal(journal.claim('turn-one',{prompt:'one'}),true);
  assert.equal(journal.claim('turn-one',{prompt:'same id never replays'}),false);
  const frames=[];
  for(let i=0;i<100;i++)frames.push(journal.append({type:'crossnode.runtime.event',id:'turn-one',event:{type:'text',text:'中文 '+i}}));
  journal.close();const bytes=await fs.readFile(path.join(directory,durableJournalFilename(durableLeaseDigest(lease))));
  let cursor={seq:0,offset:0};
  for(const line of bytes.toString().trimEnd().split('\n')){const parsed=parseDurableFrame(line,durableLeaseDigest(lease),cursor);cursor={seq:parsed.seq,offset:parsed.offset};}
  assert.equal(cursor.seq,100);assert.equal(cursor.offset,bytes.length);
  assert.equal(frames.at(-1)!.offset,bytes.length);
  assert.throws(()=>new DurableRuntimeJournal(directory,lease),{code:'EEXIST'},'a dead or ambiguous worker is never restarted over the same journal');
  const replacement=new DurableRuntimeJournal(directory,'b'.repeat(48));
  assert.equal(replacement.claim('turn-one',{prompt:'new lease'}),true,'a stopped context can replace its worker without inheriting another lease\'s journal or claims');
  replacement.append({type:'ready'});replacement.close();
  t.diagnostic('100 persisted frames: '+Math.round(performance.now()-started)+'ms');
});

test('durable frames reject gaps, wrong owners and corrupted byte cursors',()=>{
  const digest='a'.repeat(64),frame={version:1,lease_sha256:digest,seq:1,offset:1,frame:{type:'test'}};
  assert.throws(()=>parseDurableFrame(JSON.stringify(frame),digest,{seq:0,offset:0}));
  assert.throws(()=>parseDurableFrame(JSON.stringify({...frame,seq:2}),digest,{seq:0,offset:0}));
  assert.throws(()=>parseDurableFrame(JSON.stringify(frame),'b'.repeat(64),{seq:0,offset:0}));
});

test('owner preserves only the current confirmed prompt anchor across stop and clears it before another claim',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-context-owner-'));await fs.chmod(directory,0o700);
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const lease='e'.repeat(48),journal=new DurableRuntimeJournal(directory,lease);
  const owner=async()=>JSON.parse(await fs.readFile(path.join(directory,'runtime-durable-owner.json'),'utf8'));
  const anchor=(id:string,native:string,hash=promptSha256('first'),extra={})=>({type:'crossnode.runtime.event',id,
    event:{method:'crossnode/promptAnchor',params:{provider:'claude',native_session_id:native,message_id:'input-one',prompt_sha256:hash},...extra}});
  assert.equal(journal.claim('one',{input:{provider:'claude',prompt:'first',resume:'native-one'}}),true);
  journal.append(anchor('other','native-one'));
  journal.append(anchor('one','wrong-native'));
  journal.append(anchor('one','native-one',promptSha256('wrong-input')));
  journal.append(anchor('one','native-one',promptSha256('first'),{agent_id:'subagent'}));
  assert.equal((await owner()).context,undefined);
  const frame=journal.append(anchor('one','native-one'));
  const receipt=(await owner()).context;
  assert.deepEqual(receipt,{version:1,lease_sha256:durableLeaseDigest(lease),command_id:'one',
    native_session_id:'native-one',message_id:'input-one',prompt_sha256:promptSha256('first'),anchor_seq:frame.seq});
  assert.equal(journal.claim('one',{input:{provider:'claude',prompt:'must-not-replay'}}),false);
  assert.deepEqual((await owner()).context,receipt,'duplicate claim keeps the original receipt');
  assert.equal(journal.claim('two',{input:{provider:'claude',prompt:'second',resume:'native-one'}}),true);
  assert.equal((await owner()).context,undefined,'new admitted command cannot use the last command anchor');
  journal.append(anchor('one','native-one'));
  assert.equal((await owner()).context,undefined,'late prior command frame cannot restore a stale receipt');
  const next=journal.append(anchor('two','native-one',promptSha256('second')));
  // A lagging observer need not read this large frame to recover only context.
  journal.append({type:'crossnode.runtime.event',id:'two',event:{image:'x'.repeat(128*1024)}});
  journal.close();
  const closed=await owner();
  assert.equal(closed.state,'closed');assert.equal(closed.context.command_id,'two');
  assert.equal(closed.context.anchor_seq,next.seq);
  assert.equal(closed.context.native_session_id,'native-one');
  assert.equal(closed.context.prompt_sha256,promptSha256('second'));
  assert.equal(closed.result,undefined,'context is never a fabricated model result');
});

test('first fresh turn retains its acknowledged native context without any resumed session',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-first-context-'));await fs.chmod(directory,0o700);
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const journal=new DurableRuntimeJournal(directory,'f'.repeat(48));
  journal.claim('fresh',{input:{provider:'claude',prompt:'fresh input'}});
  journal.append({type:'crossnode.runtime.event',id:'fresh',event:{method:'crossnode/promptAnchor',params:{
    provider:'claude',native_session_id:'new-native',message_id:'new-message',prompt_sha256:promptSha256('fresh input')}}});
  journal.close();
  const owner=JSON.parse(await fs.readFile(path.join(directory,'runtime-durable-owner.json'),'utf8'));
  assert.equal(owner.context.native_session_id,'new-native');assert.equal(owner.context.command_id,'fresh');
});

test('native goal anchor uses the effective CLI input and another provider cannot assert Claude context',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-goal-context-'));await fs.chmod(directory,0o700);
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const journal=new DurableRuntimeJournal(directory,'1'.repeat(48));
  const owner=async()=>JSON.parse(await fs.readFile(path.join(directory,'runtime-durable-owner.json'),'utf8'));
  const anchor=(id:string,prompt:string)=>({type:'crossnode.runtime.event',id,event:{method:'crossnode/promptAnchor',params:{
    provider:'claude',native_session_id:'native-goal',message_id:'message-goal',prompt_sha256:promptSha256(prompt)}}});
  journal.claim('goal',{input:{provider:'claude',prompt:'UI task label',native_goal:'complete this task'}});
  journal.append(anchor('goal','UI task label'));
  assert.equal((await owner()).context,undefined);
  journal.append(anchor('goal','/goal complete this task'));
  assert.equal((await owner()).context.prompt_sha256,promptSha256('/goal complete this task'));
  journal.claim('other',{input:{provider:'codex',prompt:'other prompt'}});
  journal.append(anchor('other','other prompt'));
  journal.close();
  assert.equal((await owner()).context,undefined);
});

test('Codex journal preserves only its own confirmed turn/start anchor and never a Claude message UUID',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-codex-context-'));await fs.chmod(directory,0o700);t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const lease='2'.repeat(48),journal=new DurableRuntimeJournal(directory,lease);
 const owner=async()=>JSON.parse(await fs.readFile(path.join(directory,'runtime-durable-owner.json'),'utf8'));
 const input={provider:'codex',native_session_id:'codex-native',turn_id:'native-turn-one',prompt_sha256:promptSha256('owned input')};
 const frame=(params:Record<string,unknown>)=>({type:'crossnode.runtime.event',id:'owned',event:{method:'crossnode/promptAnchor',params}});
 journal.claim('owned',{input:{provider:'codex',prompt:'owned input',resume:'codex-native'}});
 for(const value of [{...input,native_session_id:'foreign'},{...input,prompt_sha256:promptSha256('other')},{...input,agent_id:'child'},{...input,provider:'claude',message_id:'fake-message'}])journal.append(frame(value));
 assert.equal((await owner()).context,undefined);
 const accepted=journal.append(frame(input));journal.close();
 const receipt=(await owner()).context;
 assert.equal(receipt.provider,'codex');assert.equal(receipt.turn_id,'native-turn-one');assert.equal(receipt.message_id,undefined);assert.equal(receipt.anchor_seq,accepted.seq);
 assert.equal(receipt.lease_sha256,durableLeaseDigest(lease));
});

test('Codex goal journal keeps the latest same-goal turn receipt while ordinary input remains single-turn',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'durable-codex-goal-'));await fs.chmod(directory,0o700);
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const journal=new DurableRuntimeJournal(directory,'8'.repeat(48));
  const owner=async()=>JSON.parse(await fs.readFile(path.join(directory,'runtime-durable-owner.json'),'utf8'));
  const anchor=(id:string,turn_id:string,goal_id?:string,native_session_id='native-owned',prompt_sha256=promptSha256('/goal original goal'))=>journal.append({
    type:'crossnode.runtime.event',id,event:{method:'crossnode/promptAnchor',params:{provider:'codex',native_session_id,turn_id,prompt_sha256,...(goal_id?{goal_id}:{})}}});
  journal.claim('goal-command',{id:'goal-command',input:{provider:'codex',prompt:'expanded scope',native_goal:'original goal',native_goal_id:'goal-one'}});
  anchor('goal-command','unowned');assert.equal((await owner()).context,undefined);
  anchor('goal-command','first','goal-one');assert.equal((await owner()).context.turn_id,'first');
  const next=anchor('goal-command','second','goal-one');assert.equal((await owner()).context.turn_id,'second');assert.equal((await owner()).context.anchor_seq,next.seq);
  anchor('goal-command','foreign-goal','other');anchor('goal-command','foreign-thread','goal-one','other');anchor('goal-command','foreign-input','goal-one','native-owned',promptSha256('other'));
  assert.equal((await owner()).context.turn_id,'second');
  journal.claim('ordinary',{id:'ordinary',input:{provider:'codex',prompt:'ordinary'}});
  anchor('ordinary','first',undefined,'native-owned',promptSha256('ordinary'));anchor('ordinary','second','goal-one','native-owned',promptSha256('ordinary'));
  assert.equal((await owner()).context.turn_id,'first');journal.close();
});
