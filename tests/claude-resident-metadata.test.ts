import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {RuntimeControlInbox,runtimeControlRequest} from '../packages/agent-host/src/runtime-control.ts';
import {claudeAccountMetadata,claudeSessionTitle,readClaudeSessionTitle} from '../packages/agent-host/src/claude-metadata.ts';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';

test('resident metadata strips unknown authentication material and never promotes prompt fallback to title',()=>{
 assert.deepEqual(claudeAccountMetadata({email:'account@example.test',accessToken:'secret',headers:{Authorization:'secret'},subscriptionType:'max'}),{email:'account@example.test',subscriptionType:'max'});
 assert.equal(claudeSessionTitle({sessionId:'ctx',summary:'first message',firstPrompt:'first message'},'ctx'),undefined);
 // Locked SDK 0.3.312 populates info.summary from lastPrompt (turn 2+ raw user prompt, including Crossnode context)
 // or truncated firstPrompt / Image fallback when customTitle/aiTitle is absent.
 assert.equal(claudeSessionTitle({sessionId:'ctx',summary:'继续完成，我已经调大权限了\n\n[Crossnode current-turn authorization]\n{"permission_mode":"full_access"}',firstPrompt:'第一条消息'},'ctx'),undefined);
 assert.equal(claudeSessionTitle({sessionId:'ctx',summary:'Second turn raw user message',firstPrompt:'First turn raw user message'},'ctx'),undefined);
 assert.equal(claudeSessionTitle({sessionId:'ctx',summary:'A'.repeat(210),firstPrompt:'A'.repeat(200)+'…'},'ctx'),undefined);
 assert.equal(claudeSessionTitle({sessionId:'ctx',summary:'Image'},'ctx'),undefined);
 assert.equal(claudeSessionTitle({sessionId:'ctx',customTitle:'继续完成 [Crossnode current-turn authorization] {}'},'ctx'),undefined);
 assert.equal(claudeSessionTitle({sessionId:'other',customTitle:'Title'},'ctx'),undefined);
 assert.deepEqual(claudeSessionTitle({sessionId:'ctx',customTitle:'User title'},'ctx'),{value:'User title',source:'user'});
});

test('real Claude SDK metadata reader rejects lastPrompt with Crossnode context and accepts aiTitle/customTitle',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-claude-title-')));
 t.after(async()=>{
  const actual=await fs.realpath(root);
  assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(actual).startsWith('crossnode-claude-title-'));
  await fs.rm(actual,{recursive:true,force:true});
 });
 const configDir=path.join(root,'claude-config');
 const cwd=path.join(root,'workspace');
 await fs.mkdir(cwd,{recursive:true});
 const projectKey=cwd.replace(/[^a-zA-Z0-9]/g,'-');
 const projectDir=path.join(configDir,'projects',projectKey);
 await fs.mkdir(projectDir,{recursive:true});
 const env={...process.env,CLAUDE_CONFIG_DIR:configDir};

 // 1. Multi-turn session with last-prompt carrying Crossnode turn authorization and NO aiTitle/customTitle.
 const leakedId='11111111-1111-4111-8111-111111111111';
 await fs.writeFile(path.join(projectDir,`${leakedId}.jsonl`),[
  JSON.stringify({type:'user',uuid:'u1',sessionId:leakedId,cwd,message:{role:'user',content:'帮我优化一下图表配色\n\n[Crossnode current-turn authorization]\n{"permission_mode":"ask"}'}}),
  JSON.stringify({type:'assistant',uuid:'a1',parentUuid:'u1',sessionId:leakedId,message:{role:'assistant',content:[{type:'text',text:'好的'}]}}),
  JSON.stringify({type:'user',uuid:'u2',parentUuid:'a1',sessionId:leakedId,cwd,message:{role:'user',content:'继续完成，我已经调大权限了\n\n[Crossnode current-turn authorization]\n{"permission_mode":"full_access"}'}}),
  JSON.stringify({type:'last-prompt',lastPrompt:'继续完成，我已经调大权限了\n\n[Crossnode current-turn authorization]\n{"permission_mode":"full_access"}',sessionId:leakedId}),
 ].join('\n')+'\n');
 assert.equal(await readClaudeSessionTitle(leakedId,cwd,env),undefined);

 // 2. Session with explicit Claude aiTitle (surfaced by SDK 0.3.312 via info.customTitle).
 const aiTitleId='22222222-2222-4222-8222-222222222222';
 await fs.writeFile(path.join(projectDir,`${aiTitleId}.jsonl`),[
  JSON.stringify({type:'user',uuid:'u1',sessionId:aiTitleId,cwd,message:{role:'user',content:'帮我优化一下图表配色\n\n[Crossnode current-turn authorization]\n{"permission_mode":"ask"}'}}),
  JSON.stringify({type:'last-prompt',lastPrompt:'继续完成，我已经调大权限了\n\n[Crossnode current-turn authorization]\n{"permission_mode":"full_access"}',sessionId:aiTitleId}),
  JSON.stringify({type:'ai-title',aiTitle:'优化图表配色方案',sessionId:aiTitleId}),
 ].join('\n')+'\n');
 assert.deepEqual(await readClaudeSessionTitle(aiTitleId,cwd,env),{value:'优化图表配色方案',source:'user'});
});
test('metadata controls need native identity and carry no input or mutation sequence admission',async()=>{
 const lease='a'.repeat(48),request={lease,session_id:'turn',id:'read',text:'',action:'native_metadata_title',expected_native_session_id:'native',expires_at:Date.now()+5000,sequence:1};
 assert(runtimeControlRequest.safeParse(request).success);
 assert(!runtimeControlRequest.safeParse({...request,text:'do work'}).success);
 assert(!runtimeControlRequest.safeParse({...request,expected_native_session_id:undefined}).success);
 const frames:any[]=[];let calls=0;
 const inbox=new RuntimeControlInbox({directory:'.',lease,target:()=>{throw Error('metadata must not ask for active input');},nativeMetadata:async(r)=>{calls++;assert.equal(r.expected_native_session_id,'native');return {native_session_id:'native',source:'resident_initialize',account:{subscriptionType:'max'}};},emit:value=>frames.push(value)});
 await (inbox as any).deliver(request);
 assert.equal(calls,1);assert.equal(frames[0].metadata.native_session_id,'native');assert.equal(frames[0].type,'crossnode.runtime.native_metadata');
 await inbox.close();
});
test('resident metadata rejects stale context and accepts only correlated idle reply',async()=>{
 const runtimes=Object.create(ConversationRuntimes.prototype) as ConversationRuntimes;
 const owner:any=runtimes;owner.entries=new Map();owner.closed=false;
 const entry:any={key:'chat',alive:true,provider:'claude',node:'local',nodeBinding:null,lastSessionId:'turn',completedNativeId:'native',nativeMcpSupported:true,metadataSupported:true,controlVersion:3,lease:'a'.repeat(48),readyResolve(){},readyReject(){}};
 const receive=owner.receiver(entry);let writes=0;
 entry.transport={remove:async()=>{},write:async(_name:string,bytes:string)=>{writes++;const request=JSON.parse(bytes);receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.native_metadata',lease:entry.lease,id:request.id,session_id:'turn',metadata:{native_session_id:'native',source:'resident_initialize',account:{subscriptionType:'max'}}})+'\n'));}};
 owner.entries.set('chat',entry);
 assert.equal(await runtimes.readNativeMetadata('chat','turn','wrong'),null);assert.equal(writes,0);
 const value=await runtimes.readNativeMetadata('chat','turn','native');assert.ok(value?.source==='resident_initialize');assert.equal(value.account?.subscriptionType,'max');assert.equal(writes,1);
 entry.active={};assert.equal(await runtimes.readNativeMetadata('chat','turn','native'),null);assert.equal(writes,1);
});
