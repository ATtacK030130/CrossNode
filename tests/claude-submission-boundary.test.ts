import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB3kAAAAASUVORK5CYII=','base64');
const image={mime_type:'image/png',image_base64:png.toString('base64'),bytes:png.length,sha256:'sha256:'+createHash('sha256').update(png).digest('hex')};
const privateText='private-fixture-prompt API_KEY=do-not-expose';
const nativeId='2ef2b4a1-23dc-4da8-9aad-c9ef4d3e8600';

async function fixture(t:TestContext,scenario:string){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-claude-submit-'));
  const fake=path.join(directory,'fake-cli.mjs'),log=path.join(directory,'calls.jsonl');
  const token=path.join(directory,'source.token'),bridge=path.join(directory,'source.bridge.json'),mcp=path.join(directory,'source.mcp.json');
  const command=path.join(directory,'command.json'),bootstrap=path.join(directory,'bootstrap.json');
  await fs.writeFile(token,'fixture-token'.repeat(6));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused-fixture-mcp.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(bootstrap,JSON.stringify({command_file:command,runtime_directory:directory,parent_stdin:true,protocol_version:2}));
  await fs.writeFile(fake,`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const scenario=process.argv[2],native=${JSON.stringify(nativeId)};
const send=value=>process.stdout.write(JSON.stringify(value)+'\\n');
const log=value=>appendFileSync(${JSON.stringify(log)},JSON.stringify(value)+'\\n');
log({kind:'boot',resume:process.argv[process.argv.indexOf('--resume')+1]});
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request'){
  log({kind:'control',subtype:m.request.subtype,mode:m.request.mode});
  if(m.request.subtype==='initialize' && (scenario==='resume-unfinished-task-notification' || scenario==='resume-task-notification-nonempty')){
   send({type:'system',subtype:'task_notification',task_id:'bg-agent-1',status:'failed',reason:'unfinished_at_resume',task_type:'local_agent',summary:'Background agent did not finish before the previous session ended',uuid:'notif-1',session_id:native});
  }
  if(m.request.subtype==='initialize' && scenario==='startup-config-rejected' && process.env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS==='1'){
   send({type:'result',subtype:'error_during_execution',is_error:true,startup_failure_reason:'config_file_invalid',errors:[${JSON.stringify(privateText)}]});return;
  }
  if(m.request.subtype==='set_permission_mode' && scenario==='permission-rejected'){
   send({type:'control_response',response:{subtype:'error',request_id:m.request_id,error:${JSON.stringify(privateText)}}});return;
  }
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:m.request.subtype==='set_permission_mode'?{mode:m.request.mode}:{commands:[{name:'goal',builtin:true}]}}});return;
 }
 if(m.type!=='user')return;
 log({kind:'user',images:m.message.content.filter(block=>block.type==='image').map(block=>({media: block.source.media_type,bytes:Buffer.from(block.source.data,'base64').length})),uuid:m.uuid});
 if(scenario==='exit-after-write'){process.exit(7);return;}
 if(scenario==='startup-resume-held'){
  send({type:'result',subtype:'error_during_execution',is_error:true,startup_failure_reason:'session_held_by_background',errors:[${JSON.stringify(privateText)}]});return;
 }
 if(scenario==='resume-no-receipt'){
  send({type:'result',subtype:'error_during_execution',is_error:true,session_id:native,uuid:'failure',errors:[${JSON.stringify(privateText)}]});return;
 }
 if(scenario==='resume-no-receipt-late-ack'){
  send({type:'result',subtype:'error_during_execution',is_error:true,session_id:native,uuid:'failure',errors:[${JSON.stringify(privateText)}]});
  send({type:'command_lifecycle',command_uuid:m.uuid,state:'started',session_id:native});
  return;
 }
 if(scenario==='resume-task-notification-nonempty'){
  send({type:'command_lifecycle',command_uuid:m.uuid,state:'queued',session_id:native});
  send({type:'system',subtype:'init',session_id:native});
  send({type:'result',subtype:'success',is_error:false,num_turns:1,duration_api_ms:50,session_id:native,uuid:'task-notif-nonempty',origin:{kind:'task-notification'},result:'unexpected reply',queued_turn_count:0});
  return;
 }
 if(scenario==='resume-unfinished-task-notification'){
  send({type:'command_lifecycle',command_uuid:m.uuid,state:'queued',session_id:native});
  send({type:'system',subtype:'init',session_id:native});
  send({type:'result',subtype:'success',is_error:false,num_turns:0,duration_api_ms:0,session_id:native,uuid:'task-notif-result',origin:{kind:'task-notification'},result:'',queued_turn_count:0});
  send({type:'command_lifecycle',command_uuid:m.uuid,state:'started',session_id:native});
  send({type:'system',subtype:'init',session_id:native,user_message_uuids:[m.uuid]});
  send({...m,session_id:native});
  send({type:'assistant',session_id:native,message:{role:'assistant',content:[{type:'text',text:'fixture reply'}]}});
  send({type:'result',subtype:'success',is_error:false,num_turns:1,session_id:native,uuid:'result-'+m.uuid,result:'fixture done'});
  return;
 }
 send({type:'system',subtype:'init',session_id:native});
 send({...m,session_id:native});
 send({type:'assistant',session_id:native,message:{role:'assistant',content:[{type:'text',text:'fixture reply'}]}});
 send({type:'result',subtype:'success',session_id:native,uuid:'result-'+m.uuid,result:'fixture done'});
});
`);
  const child=spawn(process.execPath,[path.resolve('packages/agent-host/src/persistent-runner.ts'),bootstrap],{cwd:directory,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let closed=false,buffer='',stderr='';
  const frames:Record<string,any>[]=[];
  const end=new Promise<void>(resolve=>child.once('close',()=>{closed=true;resolve();}));
  child.stdout.on('data',(bytes:Buffer)=>{buffer+=bytes.toString('utf8');let newline;while((newline=buffer.indexOf('\n'))>=0){frames.push(JSON.parse(buffer.slice(0,newline)));buffer=buffer.slice(newline+1);}});
  child.stderr.on('data',(bytes:Buffer)=>{stderr+=bytes.toString('utf8');});
  t.after(async()=>{
    child.stdin.end();const timer=setTimeout(()=>child.kill(),2000);
    try{await end;}finally{clearTimeout(timer);}
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-claude-submit-'));
    await fs.rm(directory,{recursive:true});
  });
  const until=async(check:()=>boolean)=>{for(let i=0;i<1000;i++){if(check())return;if(closed)throw Error('Fixture worker closed: '+stderr);await delay(10);}throw Error('Fixture worker did not settle: '+stderr);};
  await until(()=>frames.some(frame=>frame.type==='crossnode.runtime.ready'));
  const payload={id:'current-user-message',input:{provider:'claude',executable:process.execPath,executable_args:[fake,scenario],mcp_config:mcp,
    prompt:privateText,resume:nativeId,native_controls:{provider:'claude',permission_mode:'bypassPermissions'},
    images:[scenario==='invalid-image'?{...image,sha256:'sha256:'+'0'.repeat(64)}:image]}};
  const send=async()=>{await fs.writeFile(command+'.tmp',JSON.stringify(payload));await fs.rename(command+'.tmp',command);};
  await send();await until(()=>frames.some(frame=>frame.type==='crossnode.runtime.done'));
  const events=frames.filter(frame=>frame.type==='crossnode.runtime.event').map(frame=>frame.event);
  const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  return {frames,events,calls,done:frames.find(frame=>frame.type==='crossnode.runtime.done')!,diagnostic:events.find(event=>event.type==='crossnode.error'),send};
}

for(const scenario of ['permission-rejected','invalid-image','startup-config-rejected'] as const)test(`Claude resumed image turn ${scenario} fails before user delivery`,{timeout:15000},async t=>{
  const f=await fixture(t,scenario);
  assert.equal(f.done.status,'failed');
  assert.equal(f.done.model_started,false);
  assert.equal(f.done.reusable,false);
  assert.equal(f.calls.filter(call=>call.kind==='user').length,0);
  assert.equal(f.diagnostic.underlying_code,scenario==='permission-rejected'?'NATIVE_PERMISSION_REJECTED':scenario==='startup-config-rejected'?'CLAUDE_STARTUP_CONFIGURATION':'NATIVE_IMAGE_INVALID');
  assert.equal(f.diagnostic.phase,scenario==='permission-rejected'?'configuring_permissions':scenario==='startup-config-rejected'?'initializing_agent':'validating_message');
  assert.equal(f.events.some(event=>event.method==='crossnode/nativeControlsApplied'),false);
  assert.equal(f.events.some(event=>event.method==='crossnode/runtimeProgress'&&event.params.phase==='submitting_message'),false);
  assert.equal(JSON.stringify(f.frames).includes(privateText),false);
  assert.equal(JSON.stringify(f.frames).includes(image.image_base64),false);
  await f.send();await delay(100);
  assert.equal(f.frames.filter(frame=>frame.type==='crossnode.runtime.done').length,1,'an input ID is never replayed by the worker');
});

for(const [scenario,code] of [['resume-no-receipt','NATIVE_INPUT_UNACKNOWLEDGED'],['exit-after-write','NATIVE_RUNTIME_EXITED'],['startup-resume-held','CLAUDE_STARTUP_SESSION_BUSY']] as const)test(`Claude ${scenario} after user delivery stays unknown without automatic retry`,{timeout:15000},async t=>{
  const f=await fixture(t,scenario);
  assert.equal(f.done.status,'unknown');
  assert.equal(f.done.model_started,true);
  assert.equal(f.done.reusable,false);
  assert.equal(f.calls.filter(call=>call.kind==='user').length,1);
  assert.equal(f.diagnostic.underlying_code,code);
  assert.equal(f.diagnostic.phase,'submitting_message');
  assert.equal(JSON.stringify(f.frames).includes(privateText),false);
  await f.send();await delay(100);
  assert.equal(f.frames.filter(frame=>frame.type==='crossnode.runtime.done').length,1);
});

test('Claude resumes native context and submits one validated image with matching input receipt',{timeout:15000},async t=>{
  const f=await fixture(t,'success');
  assert.equal(f.done.status,'completed');
  assert.equal(f.done.model_started,true);
  assert.equal(f.done.reusable,true);
  assert.equal(f.diagnostic,undefined);
  assert.equal(f.calls[0].resume,nativeId);
  assert.deepEqual(f.calls.filter(call=>call.kind==='user').map(call=>call.images),[[{media:'image/png',bytes:png.length}]]);
  assert.ok(f.events.some(event=>event.method==='crossnode/promptAnchor'&&event.params.native_session_id===nativeId));
  assert.equal(JSON.stringify(f.frames).includes(privateText),false);
  assert.equal(JSON.stringify(f.frames).includes(image.image_base64),false);
});

test('Claude resume ignores pre-ack zero-turn transcript-only task-notification result and completes queued prompt',{timeout:15000},async t=>{
  const f=await fixture(t,'resume-unfinished-task-notification');
  assert.equal(f.done.status,'completed');
  assert.equal(f.done.model_started,true);
  assert.equal(f.done.reusable,true);
  assert.equal(f.diagnostic,undefined);
  const anchors=f.events.filter(event=>event.method==='crossnode/promptAnchor');
  assert.equal(anchors.length,1);
  assert.equal(anchors[0].params.native_session_id,nativeId);
  assert.equal(f.events.filter(event=>event.type==='result').length,1);
  assert.equal(f.events.find(event=>event.type==='result')?.result,'fixture done');
});

for(const scenario of ['resume-task-notification-nonempty','resume-no-receipt-late-ack'] as const)
test(`Claude ${scenario} still fails closed without emitting spurious post-failure promptAnchor`,{timeout:15000},async t=>{
  const f=await fixture(t,scenario);
  assert.equal(f.done.status,'unknown');
  assert.equal(f.done.model_started,true);
  assert.equal(f.done.reusable,false);
  assert.equal(f.diagnostic.underlying_code,'NATIVE_INPUT_UNACKNOWLEDGED');
  assert.equal(f.events.some(event=>event.method==='crossnode/promptAnchor'),false);
});
