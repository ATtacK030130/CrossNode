import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {durableJournalFilename,durableLeaseDigest} from '../packages/agent-host/src/durable-runtime.ts';
import {runtimeShutdownFilename} from '../packages/agent-host/src/runtime-shutdown.ts';

const cases=[
  {provider:'claude',variant:'idle',boots:1,reason:'prewarmed_history_session'},
  // Sent before the parked CLI finished starting: join it, never start a second one.
  {provider:'claude',variant:'early',boots:1,reason:'prewarmed_history_session'},
  {provider:'claude',variant:'died',boots:2,reason:'prewarmed_history_bridge'},
  // Only the model and effort changed: the same process switches before it gets the message.
  {provider:'claude',variant:'changed',boots:1,reason:'prewarmed_history_session',turn:{model:'other',effort:'high'},next:'reconfigure'},
  {provider:'claude',variant:'early-changed',boots:1,reason:'prewarmed_history_session',turn:{model:'other',effort:'high'},next:'reconfigure'},
  // Back to the default model: a running CLI cannot do that, so it closes before the next one starts.
  {provider:'claude',variant:'reset',boots:2,reason:'prewarmed_history_session',turn:{model:undefined},next:'replace'},
  // A launch flag changed: the parked process is refused.
  {provider:'claude',variant:'relaunch',boots:2,reason:undefined,turn:{web_search:'live'}},
  // On this computer the CLI runs in the project, not in the runtime directory, and has no durable journal.
  {provider:'claude',variant:'local',boots:1,reason:'prewarmed_history_session'},
  {provider:'claude',variant:'local-changed',boots:1,reason:'prewarmed_history_session',turn:{model:'other',effort:'high'},next:'reconfigure'},
  {provider:'zcode',variant:'idle',boots:1,reason:'prewarmed_resume_session'},
  {provider:'antigravity',variant:'idle',boots:1,reason:'prewarmed_history_session'},
  {provider:'antigravity',variant:'early',boots:1,reason:'prewarmed_history_session'},
  {provider:'antigravity',variant:'died',boots:2,reason:'prewarmed_history_bridge'},
  {provider:'antigravity',variant:'changed',boots:1,reason:'prewarmed_history_session',turn:{model:'other',effort:'high'},next:'reconfigure'},
  // Web search is a policy file for Antigravity, not a launch flag.
  {provider:'antigravity',variant:'web',boots:1,reason:'prewarmed_history_session',turn:{web_search:'live'},next:'reconfigure'},
  {provider:'antigravity',variant:'local',boots:1,reason:'prewarmed_history_session'},
] as {provider:'claude'|'zcode'|'antigravity';variant:string;boots:number;reason?:string;next?:string;
  turn?:{model?:string;effort?:string;web_search?:string}}[];
for(const {provider,variant,boots,reason,turn,next} of cases) test(`${provider} parked worker (${variant}) waits for ownership, then resumes the exact previous ID once`,
  {timeout:25000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cn-standby-'));
  const dir=path.join(root,'runtime'),config=path.join(root,'data'),cli=path.join(root,'fixture.mjs');
  const log=path.join(root,'log'),lease='4'.repeat(48),boot=path.join(dir,'runtime-bootstrap.json');
  await fs.mkdir(dir,{mode:0o700});await fs.mkdir(config,{mode:0o700});
  const command=path.join(dir,'runtime-command-'+lease+'.json'),journal=path.join(dir,durableJournalFilename(durableLeaseDigest(lease)));
  const early=variant.startsWith('early'),local=variant.startsWith('local');
  const project=local?path.join(root,'project'):dir;
  await fs.mkdir(project,{recursive:true});
  // Antigravity never runs in the project; its tools reach it through the bridge.
  const cwd=provider==='antigravity'?dir:project,resumes=provider!=='zcode';
  const input={provider,executable:process.execPath,executable_args:[cli],native_cwd:project,
    ...(variant==='reset'?{model:'first'}:{}),
    ...(provider==='antigravity'?{}:{native_controls:{provider,permission_mode:'default'}}),
    runtime:{environment_keys:[],web_search:'disabled',native_config:provider==='claude'?{kind:'claude',config_dir:config}
      :provider==='antigravity'?{kind:'antigravity',gemini_dir:config}:{kind:'zcode',data_dir:config}}};
  const mcp={command:process.execPath,args:['unused.mjs']};
  const template=path.join(dir,'runtime-prewarm-mcp.json');
  await fs.writeFile(template,'prior-bundle');
  await fs.writeFile(boot,JSON.stringify({protocol_version:3,...(local?{}:{durable:true}),parent_stdin:false,safe_prewarm_expiry:true,
    runtime_directory:dir,command_file:command,control_lease:lease,
    prewarm:{expires_at:Date.now()+20000,...(resumes?{mcp}:{}),input:{...input,
      ...(resumes?{history_native_id:'original'}:{}),...(provider==='claude'?{mcp_config:template}:{}),
      ...(provider==='antigravity'?{known_subagents:[{native_id:'child',status:'completed',attempt_seq:2}]}:{})}}}),{mode:0o600});
  await fs.writeFile(cli,`
    import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';import {createInterface} from 'node:readline';
    const log=value=>appendFileSync(${JSON.stringify(log)},value+'\\n');
    const send=m=>console.log(JSON.stringify(m));
    const sessionId='original';
    const variant=${JSON.stringify(variant)},first=${JSON.stringify(path.join(root,'first.pid'))};
    let previous;try{previous=Number(readFileSync(first,'utf8'));}catch{writeFileSync(first,String(process.pid));}
    if(previous){try{process.kill(previous,0);log('overlap');}catch{}}
    log('boot');
    if (process.cwd()!==${JSON.stringify(cwd)})process.exit(9);
    if (${JSON.stringify(provider)}==='claude' && process.argv[process.argv.indexOf('--resume')+1]!==sessionId)process.exit(10);
    const option=(id,values)=>({id,category:id,type:'select',currentValue:values[0],options:values.map(value=>({value,name:value}))});
    const configOptions=[option('model',['first','other']),option('thought_level',['low','high'])];
    createInterface({input:process.stdin}).on('line',raw=>{
      const m=JSON.parse(raw);log(m.method??m.type);
      if(${JSON.stringify(provider)}==='antigravity'){
        const reply=result=>send({jsonrpc:'2.0',id:m.id,result});
        if(m.method==='initialize')reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.32'},
          agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}}});
        else if(m.method==='session/resume')setTimeout(()=>{
          reply({sessionId:m.params.sessionId,configOptions,modes:{currentModeId:'default',availableModes:[{id:'default'},{id:'plan'}]}});
          if(variant==='died'&&!previous)setTimeout(()=>{log('exit');process.exit(0);},50);
        },variant==='early'?1500:0);
        else if(m.method==='session/set_config_option'){
          log('set '+m.params.configId+' '+m.params.value);
          configOptions.find(o=>o.id===m.params.configId).currentValue=m.params.value;reply({configOptions});
        }else if(m.method==='session/prompt'){
          send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok'}}}});
          reply({stopReason:'end_turn'});
        }else if(m.id!==undefined)reply({});
        return;
      }
       if(m.request?.subtype==='apply_flag_settings')log('apply '+JSON.stringify(m.request.settings));
      if(m.type==='control_request')setTimeout(()=>{
        send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{}}});
        if(variant==='died'&&!previous)setTimeout(()=>{log('exit');process.exit(0);},50);
      },variant.startsWith('early')?1500:0);
      if(m.type==='user'){
        send({type:'system',subtype:'init',session_id:sessionId});
        send({...m,session_id:sessionId});
        send({type:'result',subtype:'success',session_id:sessionId,uuid:m.uuid+'-result'});
      }
      if(m.method==='runtime/capabilities')send({id:m.id,result:{protocolVersion:4}});
      else if(m.method==='session/resume')send({id:m.id,result:{session:{sessionId:m.params.sessionId}}});
      else if(m.method==='session/send'){
        send({id:m.id,result:{sessionId,accepted:true,stateRevision:1}});
        send({method:'session/event',params:{sessionId,event:{sessionId,type:'turn.completed',payload:{resultType:'success'}}}});
      }else if(m.method)send({id:m.id,result:{}});
    });
  `);
  const child=spawn(process.execPath,[path.resolve('dist/remote/crossnode-persistent-session.mjs'),boot],
    {cwd:dir,windowsHide:true,stdio:['ignore',local?'pipe':'ignore','pipe']});
  let out='';child.stdout?.on('data',buf=>{out+=buf;});
  let err='';child.stderr!.on('data',buf=>{err+=buf;});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  t.after(async()=>{
    if(child.exitCode===null)await fs.writeFile(path.join(dir,runtimeShutdownFilename(lease)),JSON.stringify({version:1,lease,action:'close'}),{mode:0o600});
    const timer=setTimeout(()=>child.kill(),2500);
    await closed;clearTimeout(timer);
    assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('cn-standby-'));await fs.rm(root,{recursive:true});
  });
  const calls=async()=> (await fs.readFile(log,'utf8').catch(()=>'')).split(/\r?\n/).filter(Boolean);
  const until=async(predicate:(f:any)=>boolean)=>{
    for(let i=0;i<450;i++){
      const frames=local?out.split('\n').slice(0,-1).map(l=>JSON.parse(l)):await fs.readFile(journal,'utf8').then(s=>s.trim().split('\n').map(l=>JSON.parse(l).frame),()=>[]).catch(()=>[]);
      if(frames.some(predicate))return frames;
      if(child.exitCode!==null||frames.some(f=>f.state==='failed'||f.type==='crossnode.runtime.error'))
        throw Error(JSON.stringify(frames.slice(-2))+err.slice(-250));
      await delay(20);
    }
    throw Error('Worker timed out '+JSON.stringify(await calls())+err.slice(-300));
  };
  const initial=await until(f=>f.type==='crossnode.runtime.prewarm'&&f.state==='ready');
  assert.equal(initial.some(f=>f.type==='crossnode.runtime.initial_context'||f.type==='crossnode.runtime.accepted'),false);
  if(provider==='zcode')assert.deepEqual(await calls(),['boot','runtime/capabilities']);
  else if(!early){
    // The CLI resumes behind the ready bridge and receives no user input.
    const expected=['boot',...(provider==='antigravity'?['initialize','session/resume']:['control_request']),...(variant==='died'?['exit']:[])];
    for(let i=0;i<450&&(await calls()).length<expected.length;i++)await delay(20);
    await delay(300);
    assert.deepEqual(await calls(),expected);
  }
  assert.equal(await fs.readFile(template,'utf8'),'prior-bundle');
  const token=path.join(dir,'turn.token'),bridge=path.join(dir,'turn.bridge.json'),mcpFile=path.join(dir,'turn.mcp.json');
  await fs.writeFile(token,'fixture-'.repeat(8));await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcpFile,JSON.stringify({mcpServers:{crossnode:{...mcp,env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(command+'.new',JSON.stringify({id:'turn',input:{...input,...(turn&&'model' in turn?{model:turn.model}:{}),
    runtime:{...input.runtime,...(turn?.effort?{reasoning_effort:turn.effort}:{}),...(turn?.web_search?{web_search:turn.web_search}:{})},dsh_lease_id:lease,resume:'original',mcp_config:mcpFile,prompt:'test'}}),{mode:0o600});
  await fs.rename(command+'.new',command);
  const frames=await until(f=>f.type==='crossnode.runtime.done');
  assert.equal(frames.at(-1).status,'completed',JSON.stringify(frames.slice(-3)));
  assert.ok(frames.some(f=>f.type==='crossnode.runtime.prewarm'&&f.state===(reason?'claimed':'discarded')));
  assert.deepEqual(frames.filter(f=>f.event?.method==='crossnode/runtimeDecision'&&f.event.params.decision==='reuse')
    .map(f=>f.event.params.reason),reason?[reason]:[]);
  assert.deepEqual(frames.filter(f=>f.event?.method==='crossnode/runtimeDecision'&&f.event.params.decision!=='reuse')
    .map(f=>f.event.params.decision),next?[next]:[]);
  const methods=await calls();
  const applied=methods.filter(x=>x.startsWith('apply '));
  assert.deepEqual(applied,provider==='claude'&&next==='reconfigure'?['apply '+JSON.stringify({model:turn!.model,effortLevel:turn!.effort})]:[]);
  if(applied.length)assert.ok(methods.indexOf(applied[0]!)<methods.indexOf('user'));
  assert.equal(methods.filter(x=>x==='boot').length,boots);
  assert.equal(methods.includes('overlap'),false);
  assert.equal(methods.filter(x=>x===(provider==='claude'?'user':provider==='antigravity'?'session/prompt':'session/send')).length,1);
  if(provider==='antigravity'){
    assert.equal(methods.filter(x=>x==='session/resume').length,boots);
    assert.equal(methods.some(x=>x==='session/new'||x==='session/load'),false);
    const sets=methods.filter(x=>x.startsWith('set '));
    assert.deepEqual(sets,turn?.model?['set model other','set thought_level high']:[]);
    if(sets.length)assert.ok(methods.indexOf(sets[1]!)<methods.indexOf('session/prompt'));
  }
  if(provider==='zcode'){
    assert.equal(methods.filter(x=>x==='session/resume').length,1);
    const zcodeEvents=frames.filter(f=>f.type==='crossnode.runtime.event').map(f=>f.event);
    const acceptedIdx=zcodeEvents.findIndex(e=>e?.method==='crossnode/zcode'&&e.params?.event==='turn_accepted');
    const anchors=zcodeEvents.filter(e=>e?.method==='crossnode/promptAnchor');
    const anchorIdx=zcodeEvents.findIndex(e=>e?.method==='crossnode/promptAnchor');
    assert.ok(acceptedIdx>=0,'ZCode 0.18.4 ack without inputId must emit turn_accepted');
    assert.equal(anchors.length,1,'ZCode accepted send must emit exactly one crossnode/promptAnchor');
    assert.ok(anchorIdx>acceptedIdx,'crossnode/promptAnchor must follow turn_accepted');
  }
});
