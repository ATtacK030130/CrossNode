import assert from 'node:assert/strict';import{test}from'node:test';import fs from'node:fs/promises';import path from'node:path';import os from'node:os';import{spawn}from'node:child_process';import{setTimeout as delay}from'node:timers/promises';import{inspectNativeConfiguration}from'../packages/agent-host/src/native-config.ts';import{controlFilename}from'../packages/agent-host/src/runtime-control.ts';
async function workerFixture(t: import('node:test').TestContext, prewarm: boolean | 'stuck' = false, reject?: 'requirements' | 'settings', systemProxy=false) {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-live-worker-'));const home=path.join(dir,'codex');await fs.mkdir(home);
 const command=path.join(dir,'command.json'),boot=path.join(dir,'boot.json'),cli=path.join(dir,'cli.mjs'),log=path.join(dir,'log.jsonl'),token=path.join(dir,'token'),bridge=path.join(dir,'bridge.json'),mcp=path.join(dir,'mcp.json'),lease='c'.repeat(48);
 await fs.writeFile(token,'synthetic'.repeat(10));await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:dir,parent_stdin:true,...(systemProxy?{codex_system_proxy:true}:{}),protocol_version:3,control_lease:lease}));
 await fs.writeFile(cli,`import fs from'node:fs';import path from'node:path';if(process.argv.includes('generate-json-schema')){const dir=process.argv[process.argv.indexOf('--out')+1];fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'ClientRequest.json'),JSON.stringify({method:'thread/list'}));
fs.mkdirSync(path.join(dir,'v2'));fs.writeFileSync(path.join(dir,'v2/ThreadListParams.json'),JSON.stringify({properties:{ancestorThreadId:{}}}));process.exit(0);}import{createInterface}from'node:readline';const log=v=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n'),send=v=>console.log(JSON.stringify(v));let model='a',effort='medium',n=0;const first=!fs.existsSync(${JSON.stringify(log)}),stuck=${prewarm==='stuck'} && first;
let pendingList;
const reject=first&&${JSON.stringify(reject)};if(process.argv.includes('--listen'))log({boot:1,pid:process.pid,network:process.argv.filter(a=>a.startsWith('features.respect_system_proxy='))});createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);log({...m,pid:process.pid});if(m.method==='initialize' && !stuck)setTimeout(()=>send({id:m.id,result:{}}),${prewarm===true ? 600 : 0});if(m.method==='config/read')send({id:m.id,result:{config:{model:'a',model_reasoning_effort:'medium'},layers:[],origins:{}}});if(m.method==='thread/list'){
 pendingList=m.id;
 setTimeout(()=>{if(pendingList===m.id){pendingList=undefined;send({id:m.id,result:{data:[]}})}},350).unref();
}
if(m.method==='configRequirements/read' && pendingList!==undefined) {
 const id=pendingList;pendingList=undefined;
 log({overlap:true});setTimeout(()=>{log({listed:true});send({id,result:{data:[]}})},35);
}
if(m.method==='configRequirements/read')send(reject==='requirements'?{id:m.id,error:{code:-32601,message:'unsupported'}}:{id:m.id,result:{requirements:null}});if(m.method==='thread/start'||m.method==='thread/resume'){model=m.params.model??'a';effort=m.params.config?.model_reasoning_effort??'medium';send({id:m.id,result:{thread:{id:'same'},model,reasoningEffort:effort,sandbox:'read-only',approvalPolicy:'never'}});}if(m.method==='thread/settings/update'){if(reject==='settings')return send({id:m.id,error:{code:-32602,message:'refused'}});const v=m.params.collaborationMode.settings;model=v.model;effort=v.reasoning_effort;send({id:m.id,result:{}});send({method:'thread/settings/updated',params:{threadId:'same',threadSettings:{model,effort,collaborationMode:m.params.collaborationMode,sandboxPolicy:{type:'readOnly'},approvalPolicy:'never'}}});}if(m.method==='turn/start'){model=m.params.collaborationMode?.settings.model??m.params.model??model;effort=m.params.collaborationMode?.settings.reasoning_effort??m.params.effort??effort;log({effective:[model,effort]});const id='turn-'+ ++n;send({id:m.id,result:{turn:{id}}});send({method:'turn/completed',params:{threadId:'same',turn:{id,status:'completed'}}});}if(m.method==='account/read')send({id:m.id,result:{account:{type:'chatgpt',email:'fixture@example.invalid',planType:'pro'},requiresOpenaiAuth:true}});if(m.method==='mcpServerStatus/list')send({id:m.id,result:{data:[{name:'fixture',runtimeStatus:'connected',authStatus:'notLoggedIn'}],nextCursor:null}});if(m.method==='permissionProfile/list')send({id:m.id,result:{data:[{id:':read-only',allowed:true,description:'Fixture'}],nextCursor:null}});if(m.method==='config/mcpServer/reload'){send({id:m.id,result:{}});send({method:'account/updated',params:{authMode:'chatgpt',planType:'pro'}});}if(m.method==='mcpServer/oauth/login'){send({id:m.id,result:{authorizationUrl:'https://example.invalid/authorize?state=fixture',loginId:'login-native'}});setTimeout(()=>send({method:'mcpServer/oauthLogin/completed',params:{name:m.params.name,threadId:m.params.threadId,loginId:'login-native',success:true}}),250);}if(m.method==='model/list')send({id:m.id,result:{data:[{id:'a',model:'a',displayName:'A',description:'Default A',isDefault:true,supportedReasoningEfforts:[],defaultReasoningEffort:'medium'}],nextCursor:null}});});`);
 const native={kind:'codex' as const,home};const inspected=await inspectNativeConfiguration('codex',native,process.env,false);Object.assign(native,{config_sha256:inspected.content_hash});
 const settings = {
   provider:'codex', executable:process.execPath, executable_args:[cli], native_cwd:dir,
   native_controls:{provider:'codex',permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'},
   runtime:{web_search:'disabled',environment_keys:[],native_config:native},
 };
 if (prewarm) await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:dir,parent_stdin:true,...(systemProxy?{codex_system_proxy:true}:{}),
   protocol_version:3,control_lease:lease,prewarm:{expires_at:Date.now()+30000,input:settings}}));
 const worker=spawn(process.execPath,[path.resolve('packages/agent-host/src/persistent-runner.ts'),boot],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe']});const closed=new Promise<void>(r=>worker.once('close',()=>r()));const frames:any[]=[];let buffer='',stderr='';worker.stdout.on('data',b=>{buffer+=b;for(;;){const i=buffer.indexOf('\n');if(i<0)break;frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}});worker.stderr.on('data',b=>stderr+=b);
 const until=async(f:()=>boolean)=>{const end=Date.now()+12000;while(!f()){if(Date.now()>end)throw Error(stderr+JSON.stringify(frames.slice(-6)));await delay(10);}};
 t.after(async()=>{worker.stdin.end();const timer=setTimeout(()=>worker.kill(),2000);try{await closed;}finally{clearTimeout(timer);}assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));await fs.rm(dir,{recursive:true});});
 await until(()=>frames.some(f=>f.type==='crossnode.runtime.ready'));
 let index=0;const publish=async(model?:string,effort?:string)=>{const id='turn'+ ++index;await fs.writeFile(command+'.tmp',JSON.stringify({id,input:{...settings,model,mcp_config:mcp,prompt:id,resume:index===1&&!prewarm?undefined:'same',runtime:{...settings.runtime,reasoning_effort:effort}}}));await fs.rename(command+'.tmp',command);return id;};
 const turn=async(model?:string,effort?:string)=>{const id=await publish(model,effort);await until(()=>frames.some(f=>f.type==='crossnode.runtime.done'&&f.id===id));assert.equal(frames.find(f=>f.type==='crossnode.runtime.done'&&f.id===id).status,'completed');};
 const calls=async()=> (await fs.readFile(log,'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(x=>JSON.parse(x));
 if (prewarm) {
   const deadline=Date.now()+5000;
   while (!(await calls()).some(c=>c.method==='initialize')) {
     assert.ok(Date.now()<deadline,'prewarm did not initialize');
     await delay(10);
   }
 }
 return {dir,home,log,lease,frames,until,turn,calls,publish,stop:()=>{worker.stdin.end();return closed;}};
}

for (const prewarm of [false,true]) test('system proxy is scoped to the Codex launch, prewarm='+prewarm,async t=>{
 const f=await workerFixture(t,prewarm,undefined,true);
 await f.turn();await f.turn();
 const events=await f.calls();
 assert.deepEqual(events.filter(c=>c.boot).map(c=>c.network),[['features.respect_system_proxy=true']]);
 assert.equal(events.filter(c=>c.method==='turn/start').length,2);
 assert.ok(events.filter(c=>c.method).every(c=>!JSON.stringify(c.params).includes('respect_system_proxy')));
});

test('a resume arriving during CLI initialization uses one app-server, one thread and one input',{timeout:15000},async t=>{
 const {calls,frames,turn}=await workerFixture(t,true);
 await turn();
 const events=await calls();
 const servers=events.filter(c=>c.boot);
 assert.equal(servers.length,1,JSON.stringify(frames.filter(f=>f.state)));
 assert.deepEqual(servers[0].network,[]);
 assert.deepEqual(events.filter(c=>['initialize','thread/resume','turn/start'].includes(c.method)).map(c=>c.pid),Array(3).fill(servers[0].pid));
 assert.deepEqual(events.filter(c=>['thread/start','thread/resume','turn/start'].includes(c.method)).map(c=>c.method),['thread/resume','turn/start']);
 assert.deepEqual(frames.filter(f=>f.type==='crossnode.runtime.prewarm').map(f=>f.state),['preparing','ready','claimed']);
 const timings=frames.filter(f=>f.event?.startup_timing).map(f=>f.event.startup_timing);
 assert.equal(timings.length,1);
 assert.equal(timings[0].cli,'prewarmed');
 assert.equal(timings[0].resume,true);
 assert.ok(events.some(c=>c.overlap),'resume configuration query should overlap the history lookup');
 assert.ok(events.findIndex(c=>c.listed)>0 && events.findIndex(c=>c.listed)<events.findIndex(c=>c.method==='turn/start'),
   'historical child attribution is ready before submission');
 assert.equal(events.filter(c=>c.method==='configRequirements/read').length,1);
 assert.ok(timings[0].ms.child_threads>=0);
 for (const key of ['handoff','bridge','snapshot','requirements','thread_resume','worker_to_input','native_ack'])
   assert.ok(Number.isFinite(timings[0].ms[key]),key);
 const accepted=frames.findIndex(f=>f.type==='crossnode.runtime.accepted');
 assert.ok(accepted>=0 && accepted<frames.findIndex(f=>f.state==='ready'));
});

test('a stuck app-server is discarded before one cold resume and one submission',{timeout:15000},async t=>{
 const f=await workerFixture(t,'stuck');
 await f.turn();
 const events=await f.calls();
 assert.ok(f.frames.some(frame=>frame.state==='discarded' && frame.reason==='not_ready'));
 assert.deepEqual(events.filter(c=>['initialize','thread/resume','turn/start'].includes(c.method)).map(c=>c.method),
   ['initialize','initialize','thread/resume','turn/start']);
});

test('cancelling during handoff cannot start a replacement or submit a turn',{timeout:15000},async t=>{
 const f=await workerFixture(t,'stuck');
 await f.publish();
 await f.until(()=>f.frames.some(frame=>frame.type==='crossnode.runtime.accepted'));
 await f.stop();
 assert.deepEqual((await f.calls()).filter(c=>['initialize','thread/resume','turn/start'].includes(c.method)).map(c=>c.method),['initialize']);
 assert.ok(f.frames.some(frame=>frame.type==='crossnode.runtime.done' && frame.status==='cancelled' && !frame.model_started));
});

for (const failure of ['requirements','settings'] as const) {
 test('Codex skips redundant reads on a retiring server after refused '+failure,{timeout:15000},async t=>{
   const {turn,calls}=await workerFixture(t,false,failure);
   await turn('a','high');
   await turn(failure==='settings'?'b':'a','high');
   const events=await calls();
   const servers=events.filter(c=>c.boot);
   assert.equal(servers.length,2);
   for (const method of ['config/read','configRequirements/read']) {
     const reads=events.filter(c=>c.method===method);
     assert.equal(reads.filter(c=>c.pid===servers[0].pid).length,failure==='settings'?2:1,method);
     assert.equal(reads.filter(c=>c.pid===servers[1].pid).length,1,method);
   }
   assert.deepEqual(events.filter(c=>c.method==='turn/start').map(c=>c.pid),servers.map(s=>s.pid));
   assert.deepEqual(events.filter(c=>c.method==='thread/resume').map(c=>c.params.threadId),['same']);
 });
}

test('Codex worker changes inference in place, serves resident catalog and replaces only after configuration changes',{timeout:25000},async t=>{
 const {dir,home,log,lease,frames,until,turn}=await workerFixture(t);
 await turn('a','high');await turn('b','low');await turn();
 const startup=frames.filter(f=>f.event?.startup_timing).map(f=>f.event.startup_timing);
 assert.deepEqual(startup.map(t=>t.cli),['cold','resident','resident']);
 assert.ok(startup[0].ms.initialize>=0 && startup[0].ms.thread_start>=0);
 assert.ok(startup.slice(1).every(t=>!('thread_start' in t.ms) && !('initialize' in t.ms)));
 assert.ok(startup.every(t=>t.ms.config_read>=0 && t.ms.requirements>=0 && t.ms.native_ack>=0));
 assert.ok(startup.every(t=>!('handoff' in t.ms) && !('catalog' in t.ms)));
 const signal=(await fs.readdir(dir)).find(file=>file.endsWith('.catalog-signal'))!;
 assert.equal(await fs.readFile(path.join(dir,signal),'utf8'),'0','direct tools do not need an MCP refresh signal');
 const request=path.join(dir,controlFilename(lease,'catalog'));await fs.writeFile(request+'.tmp',JSON.stringify({lease,session_id:'turn3',id:'catalog',text:'',action:'model_catalog',expires_at:Date.now()+8000,sequence:1}));await fs.rename(request+'.tmp',request);await until(()=>frames.some(f=>f.type==='crossnode.runtime.model_catalog'&&f.id==='catalog'));
 assert.equal(frames.find(f=>f.type==='crossnode.runtime.model_catalog'&&f.id==='catalog').catalog.current_model,'a');
 const metadata=async(action:string,id:string,extra:Record<string,unknown>={})=>{const offset=frames.length;const file=path.join(dir,controlFilename(lease,id));await fs.writeFile(file+'.tmp',JSON.stringify({lease,session_id:'turn3',id,text:'',action,...extra,...(action.startsWith('mcp_')?{expected_native_session_id:'same'}:{}),expires_at:Date.now()+8000,sequence:2}));await fs.rename(file+'.tmp',file);await until(()=>frames.slice(offset).some(f=>f.id===id));return frames.slice(offset).find(f=>f.id===id);};
 assert.equal((await metadata('account_info','account')).account.email,'fixture@example.invalid');
 const status=await metadata('mcp_status','status');assert.equal(status.result.servers[0].status,'connected');assert.equal(status.result.permission_profiles.profiles[0].id,':read-only');
 assert.equal((await metadata('mcp_reload','reload')).result.status,'accepted');
 assert.equal((await metadata('mcp_reload_result','reload-check')).result.status,'unknown','a different request cannot claim the earlier result');
 await until(()=>frames.some(f=>f.type==='crossnode.runtime.account_changed'));
 assert.equal(status.result.oauth_login_allowed,true);
 assert.equal((await metadata('mcp_oauth_login','oauth',{server_name:'fixture'})).result.status,'pending');
 await until(()=>frames.some(f=>f.type==='crossnode.runtime.mcp_oauth'&&f.id==='oauth'&&f.result.status==='succeeded'));
 assert.equal((await metadata('mcp_oauth_result','oauth',{server_name:'fixture'})).result.status,'succeeded');
 let calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(x=>JSON.parse(x));assert.equal(calls.filter(c=>c.boot).length,1);assert.deepEqual(calls.filter(c=>c.effective).map(c=>c.effective),[['a','high'],['b','low'],['a','medium']]);assert.equal(calls.filter(c=>c.method==='model/list').length,1);assert.equal(calls.filter(c=>c.method==='config/mcpServer/reload').length,1);assert.equal(calls.filter(c=>c.method==='mcpServer/oauth/login').length,1);assert.equal(frames.filter(f=>f.type==='crossnode.runtime.event'&&f.event?.method==='mcpServer/oauthLogin/completed').length,0);
 const previousConfigReads=calls.filter(c=>c.method==='config/read').length;
 await fs.writeFile(path.join(home,'auth.json'),'synthetic-new-identity');await turn('a','medium');calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(x=>JSON.parse(x));assert.equal(calls.filter(c=>c.boot).length,2);assert.equal(calls.filter(c=>c.method==='turn/start').length,4);
 const beforeReplacement=calls.slice(0,calls.findLastIndex(c=>c.boot));
 assert.equal(beforeReplacement.filter(c=>c.method==='config/read').length,previousConfigReads,'known credential change must not query the retiring app-server');
});
