import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {agentProfileSchema} from '../packages/agent-host/src/profile.ts';
import {previewAgentProfile} from '../packages/coordinator/src/agent-runtime.ts';
import {createHash} from 'node:crypto';
import {hash} from '../packages/p0-host/src/hash.ts';

const controls = {provider:'claude',permission_mode:'default'} as const;
async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-prewarm-coordinator-'));
  await fs.mkdir(path.join(directory,'capabilities'));
  const node = {remote_platform:'linux',remote_root:'/owned',username:'root',execution_user:'dev'};
  const live=new Map<string,unknown>([['server',{}]]);
  const pool = new ConversationRuntimes({config:()=>node,live} as any), internals=pool as any;
  const profile:any = {provider:'claude',node_id:'server',runtime_hash:'profile-hash',runtime:{},
    executable:'/usr/bin/claude',executable_args:[]};
  const host:any = {config:{state_dir:directory,workspace:{id:'project'}},shutdownHooks:new Set()};
  internals.bundles={identity:async()=>'bundle'};
  pool.onDurableTurnRegistered=(_record,cursor)=>cursor;
  pool.onDurableFrame=(_id,_cursor,apply)=>apply();
  const starts:any[]=[], commands:any[]=[], grants:string[]=[], closes:string[]=[];
  const collected:any[]=[];
  let stoppedContext:((entry:any)=>any)|undefined;
  let startWait:Promise<void>|undefined;
  let omitReady = false, liveSettings = false;
  let receiveTurn:((emit:()=>void)=>void)|undefined;
  internals.start=async(entry:any,_environment:unknown,signal:AbortSignal)=>{
    starts.push(entry);
    await startWait;
    const receive=internals.receiver(entry);
    if (!omitReady) receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.ready',protocol_version:3,
      control_lease:entry.lease,claude_prewarm:true,claude_initial_context:true,
      ...(liveSettings ? {claude_live_settings:true,antigravity_live_settings:true} : {})})+'\n'));
    return {endpoint:'http://127.0.0.1:1234',mcpCommand:'/usr/bin/node',mcpScript:'/owned/mcp.mjs',
      write:async()=>{},remove:async()=>{},close:async()=>{closes.push(entry.directory);return stoppedContext?.(entry);},
      prepareTurn:async(files:any[],command:any,prepared:()=>void,publish:()=>void)=>{
        prepared();publish();
        const parsed=JSON.parse(command.bytes);commands.push(parsed);
        grants.push(files.find(f=>f.name.endsWith('.token')).bytes.toString());
        const emit=()=>{
          const native=parsed.input.resume??'isolated-fresh-context';
          for(const frame of [
            {type:'crossnode.runtime.accepted',id:parsed.id},
            {type:'crossnode.runtime.event',id:parsed.id,event:{type:'system',subtype:'init',session_id:native}},
            {type:'crossnode.runtime.event',id:parsed.id,event:{type:'result',subtype:'success',is_error:false,session_id:native}},
            {type:'crossnode.runtime.done',id:parsed.id,status:'completed',model_started:true,reusable:true},
          ])receive('stdout',Buffer.from(JSON.stringify(frame)+'\n'));
        };
        if(receiveTurn)receiveTurn(emit);else emit();
      }};
  };
  const prepare=(id='chat',valid=()=>true)=>pool.prepareFreshConversation({conversationId:id,host,profile,nativeControls:controls,valid});
  const send=async(id:string,runtimeDirectory:string,extra:any={})=>{
    await fs.writeFile(path.join(directory,'capabilities',id+'.token'),'grant-for-'+id);
    return pool.run({conversationId:'chat',args:{id,provider:'claude',node_id:'server',grant_id:id,native_controls:controls},
      host,profile,directory:runtimeDirectory,prompt:'prompt-'+id,images:[],signal:new AbortController().signal,
      confirmedStop:()=>false,onDispatch:()=>{},collect:(_stream:string,bytes:Buffer)=>collected.push(JSON.parse(bytes.toString())),...extra} as any);
  };
  t.after(async()=>{
    await pool.close();
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    assert(path.basename(directory).startsWith('crossnode-prewarm-coordinator-'));
    await fs.rm(directory,{recursive:true});
  });
  return {pool,internals,profile,host,node,live,starts,commands,grants,closes,collected,prepare,send,
    waitStart(value:Promise<void>){startWait=value;},onTurn(value:typeof receiveTurn){receiveTurn=value;},
    omitReady(value=true){omitReady=value;},liveSettings(){liveSettings=true;},stopReceipt(factory:(entry:any)=>any){stoppedContext=factory;}};
}

test('Codex native standby is reserved by source, native ID, profile revision and one receiving turn',async t=>{
  const f=await fixture(t);
  const profile={...f.profile,provider:'codex',node_id:'local',profile_id:'expected',profile_revision:4,
    executable:process.execPath,runtime:{web_search:'disabled',environment_keys:[]}};
  const owner={source:'prev',native:'original',directory:'previous-directory'};
  const nativeControls={provider:'codex',permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'} as const;
  const prep=()=>f.pool.prepareFreshConversation({conversationId:'chat',profile,host:f.host,nativeControls,
    mode:'resume',codexThread:owner,valid:()=>true});
  await prep();
  const start=f.starts[0];
  assert.equal(start.prewarm.input.codex_thread.thread_id,'original');
  assert.equal(start.prewarm.input.prompt,undefined);
  const reserve=(p=profile,target=owner,id='send')=>f.pool.freshConversationDirectory('chat',p,nativeControls,'resume',target,id);
  assert.equal(reserve({...profile,profile_revision:5}),undefined);
  assert.equal(reserve({...profile,profile_id:'foreign'}),undefined);
  assert.equal(reserve(profile,{...owner,native:'foreign'}),undefined);
  assert.equal(reserve(profile,{...owner,source:'older'}),undefined);
  assert.equal(reserve(),start.directory);
  assert.equal(reserve(profile,owner,'other'),undefined);
  await f.pool.releaseUnconsumedReservation('chat','other');
  assert.deepEqual(f.closes,[]);
  await f.pool.releaseUnconsumedReservation('chat','send');
  assert.deepEqual(f.closes,[start.directory]);
  await prep();
  assert.equal(f.starts.length,2);
  assert.equal(f.commands.length,0);
});
test('Codex remote standby preserves the verified execution cwd',async t=>{
  const f=await fixture(t);
  const profile={...f.profile,provider:'codex',profile_id:'remote',profile_revision:1,
    node_runtime_hash:(await import('../packages/coordinator/src/nodes.ts')).nodeRuntimeHash(f.node as any)};
  const target={source:'prev',native:'original',directory:'/owned/original'};
  await f.pool.prepareFreshConversation({conversationId:'chat',profile,host:f.host,mode:'resume',
    codexThread:target,valid:()=>true});
  assert.equal(f.starts[0].directory,target.directory);
  assert.equal(f.starts[0].prewarm.input.native_cwd,target.directory);
  assert.equal(f.starts[0].prewarm.input.codex_thread.thread_id,target.native);
});
test('Claude history binds one standby worker to the previous directory and native session',async t=>{
  const f=await fixture(t);
  const history={source:'last',native:'original',directory:'/owned/old-runtime'};
  await f.pool.prepareFreshConversation({conversationId:'chat',host:f.host,profile:f.profile,mode:'resume',
    nativeControls:controls,history,valid:()=>true});
  assert.equal(f.starts.length,1);
  assert.equal(f.starts[0].directory,history.directory);
  assert.equal(f.starts[0].prewarm.input.native_cwd,history.directory);
  assert.equal(f.starts[0].prewarm.input.history_native_id,'original');
  assert.deepEqual(f.grants,[]);
  for (const mismatch of [{source:'other'},{native:'other'},{directory:'/owned/different'}])
    assert.equal(f.pool.freshConversationDirectory('chat',f.profile,controls,'resume',{...history,...mismatch}),undefined);
  const dir=f.pool.freshConversationDirectory('chat',f.profile,controls,'resume',history);
  assert.equal(dir,history.directory);
  await f.send('next',dir!,{resume:history.native});
  assert.equal(f.starts.length,1);
  assert.equal(f.commands.length,1);
  assert.equal(f.commands[0].input.resume,history.native);
  assert.equal(f.commands[0].input.native_cwd,history.directory);
});
for (const supported of [true,false])
test(`a model or effort change ${supported?'keeps':'replaces'} the Claude history spare when its worker ${supported?'can':'cannot'} switch them`,async t=>{
  const f=await fixture(t);
  if(supported)f.liveSettings();
  const nodes:any={config:()=>f.node,live:f.live};
  const snapshot=(changes={})=>previewAgentProfile({...agentProfileSchema.parse({id:'p',name:'isolated',provider:'claude',
    node_id:'server',executable:'/usr/bin/claude',model:'first',reasoning_effort:'low',...changes}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null} as any,nodes);
  const history={source:'last',native:'original',directory:'/owned/old-runtime'};
  const prepare=(profile:any)=>f.pool.prepareFreshConversation({conversationId:'chat',host:f.host,profile,mode:'resume',
    nativeControls:controls,history,valid:()=>true});
  assert.equal(f.pool.sparesInferenceChange('chat'),false);
  await prepare(snapshot());
  assert.equal(f.pool.sparesInferenceChange('chat'),true);
  const changed=snapshot({model:'second',reasoning_effort:'high'});
  // Selecting the chat again after the change keeps the same worker.
  await prepare(changed);
  assert.equal(f.starts.length,1);
  const reserve=(profile:any,nativeControls:any=controls)=>f.pool.freshConversationDirectory('chat',profile,nativeControls,'resume',history,'next');
  assert.equal(reserve(snapshot({web_search:'live'})),undefined);
  assert.equal(reserve(changed,{provider:'claude',permission_mode:'bypassPermissions'}),undefined);
  assert.equal(reserve(changed),history.directory);
  await f.send('next',history.directory,{resume:history.native,profile:changed,
    args:{id:'next',provider:'claude',node_id:'server',grant_id:'next',native_controls:controls,model:'second'}});
  assert.equal(f.starts.length,supported?1:2);
  assert.equal(f.commands.length,1);
  assert.equal(f.commands[0].input.model,'second');
  assert.equal(f.commands[0].input.runtime.reasoning_effort,'high');
});
test('a local Claude history spare keeps its saved directory, runs in the project and serves the next message',async t=>{
  const f=await fixture(t);
  f.liveSettings();
  const state=f.host.config.state_dir, host:any={...f.host,files:{root:path.join(state,'project')}};
  const snapshot=(changes={})=>previewAgentProfile({...agentProfileSchema.parse({id:'p',name:'isolated',provider:'claude',
    node_id:'local',executable:process.execPath,model:'first',...changes}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null} as any,{} as any);
  const history={source:'last',native:'original',directory:path.join(state,'agent-runs','prewarm-first')};
  const prepare=(target=history)=>f.pool.prepareFreshConversation({conversationId:'chat',host,profile:snapshot(),mode:'resume',
    nativeControls:controls,history:target,valid:()=>true});
  await prepare({...history,directory:path.join(state,'elsewhere')});
  assert.equal(f.starts.length,0);
  await prepare();
  assert.equal(f.starts.length,1);
  assert.equal(f.starts[0].durable,false);
  assert.equal(f.starts[0].directory,history.directory);
  assert.equal(f.starts[0].prewarm.input.native_cwd,host.files.root);
  assert.equal(f.starts[0].prewarm.input.history_native_id,'original');
  const changed=snapshot({model:'second'});
  assert.equal(f.pool.freshConversationDirectory('chat',changed,controls,'resume',history,'next'),history.directory);
  await f.send('next',history.directory,{host,resume:history.native,profile:changed,
    args:{id:'next',provider:'claude',node_id:'local',grant_id:'next',native_controls:controls,model:'second'}});
  assert.equal(f.starts.length,1);
  assert.equal(f.commands[0].input.native_cwd,host.files.root);
  assert.equal(f.commands[0].input.resume,'original');
});
for(const node of ['local','server'])
test(`an Antigravity history spare on ${node} resumes in its own directory and serves only that history`,async t=>{
  const f=await fixture(t);f.liveSettings();
  const state=f.host.config.state_dir, host:any={...f.host,files:{root:path.join(state,'project')}};
  const executable=node==='local'?process.execPath:'/usr/bin/agy';
  const snapshot=(changes={})=>previewAgentProfile({...agentProfileSchema.parse({id:'p',name:'isolated',provider:'antigravity',
    node_id:node,executable,model:'first',...changes}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null} as any,{config:()=>f.node,live:f.live} as any);
  const saved=node==='local'?path.join(state,'agent-runs','prewarm-first'):'/owned/old-runtime';
  const history={source:'last',native:'original',directory:saved};
  const knownSubagents=[{native_id:'child',attempt_seq:2}];
  await f.pool.prepareFreshConversation({conversationId:'chat',host,profile:snapshot(),mode:'resume',history,knownSubagents,valid:()=>true});
  const started=f.starts[0];
  assert.notEqual(started.directory,saved);
  assert.equal(started.prewarm.input.history_native_id,'original');
  assert.deepEqual(started.prewarm.input.known_subagents,knownSubagents);
  assert.equal(f.pool.sparesInferenceChange('chat'),true);
  const changed=snapshot({model:'second'});
  const reserve=(target:any,profile:any=changed)=>f.pool.freshConversationDirectory('chat',profile,undefined,'resume',target,'next');
  for(const mismatch of [{source:'other'},{native:'other'},{directory:saved+'-other'}])assert.equal(reserve({...history,...mismatch}),undefined);
  assert.equal(reserve(history,snapshot({executable:executable+'-other'})),undefined);
  assert.equal(reserve(history),started.directory);
  await f.send('next',started.directory,{host,resume:'original',profile:changed,
    args:{id:'next',provider:'antigravity',node_id:node,grant_id:'next',model:'second'}});
  assert.equal(f.starts.length,1);
  assert.equal(f.commands[0].input.resume,'original');
  assert.equal(f.commands[0].input.model,'second');
});
test('an old Antigravity chat prepares its history, or its process alone when the history is unusable',async()=>{
  const profile={...agentProfileSchema.parse({id:'profile',name:'isolated',provider:'antigravity',node_id:'local',executable:process.execPath}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null};
  const current:any={id:'chat',project_id:'project',agent_profile_id:'profile',turn_count:2,last_session_id:'previous',settings:{},runtime_options:{model:'first'}};
  const calls:any[]=[],events:any[]=[],history={source:'previous',native:'original',directory:'saved'};
  const controls={role:'coordinator',depth:0,unattended:false,worktree_jailed_writes:false};
  let target=():any=>history, swarm:any=null;
  const fake:any={closing:false,pendingPrewarmOpens:new Map(),recordClaudePrewarm:(e:any)=>events.push(e),
    agentProfiles:{get:()=>profile},conversations:{get:()=>current},open:async()=>({closed:false}),
    nodes:{live:new Map(),config:()=>null},swarmService:{mainChatLaunch:()=>swarm},
    sessions:{historyTarget:()=>target(),knownSubagents:(_p:string,native:string)=>[{native_id:'child-of-'+native}],
      conversationRuntimes:{hasAliveResident:()=>false,prepareFreshConversation:async(input:any)=>{calls.push(input);}}}};
  const prepare=(trigger='selected')=>(Backend.prototype as any).prepareFreshClaudeConversation.call(fake,{...current},trigger);
  await prepare();
  assert.deepEqual(calls[0].history,history);
  assert.deepEqual(calls[0].knownSubagents,[{native_id:'child-of-original'}]);
  current.runtime_options={model:'second'};
  assert.equal(calls[0].valid(),true);
  target=()=>({miss:'history_after_compact'});
  await prepare();
  assert.equal(calls[1].history,undefined);
  assert.equal(calls[1].knownSubagents,undefined);
  assert.equal(events.at(-1).history_miss,'history_after_compact');
  // Without a resumed session nothing can switch the model later.
  current.runtime_options={model:'third'};
  assert.equal(calls[1].valid(),false);
  target=()=>{throw new Error('unverified');};
  await prepare();
  assert.equal(calls[2].history,undefined);
  // An open Swarm launches its main chat with its own controls, with or without a history.
  swarm={swarm_controls:controls,runtime_options:{model:'first'}};
  await prepare();
  assert.deepEqual(calls[3].profile.runtime.swarm,controls);
  assert.equal(calls[3].valid(),true);
  swarm=null;
  assert.equal(calls[3].valid(),false);
});
test('selecting an old local Claude chat prepares its history; an update does not start another',async()=>{
  const profile={...agentProfileSchema.parse({id:'profile',name:'isolated',provider:'claude',node_id:'local',executable:process.execPath}),
    revision:1,created_at:'now',updated_at:'now',archived_at:null};
  const current:any={id:'chat',project_id:'project',agent_profile_id:'profile',turn_count:2,last_session_id:'previous',
    settings:{native_controls:controls},runtime_options:{}};
  const calls:any[]=[],reasons:string[]=[],history={source:'previous',native:'original',directory:'saved'};
  let target:any=history;
  const fake:any={closing:false,pendingPrewarmOpens:new Map(),recordClaudePrewarm:(e:any)=>reasons.push(e.reason),
    agentProfiles:{get:()=>profile},conversations:{get:()=>current},open:async()=>({closed:false}),
    nodes:{live:new Map(),config:()=>assert.fail('no remote node is involved')},swarmService:{mainChatLaunch:()=>null},
    sessions:{historyTarget:()=>target,prepareHistoryDirectory:()=>assert.fail('no remote owner is involved'),
      conversationRuntimes:{hasAliveResident:()=>false,prepareFreshConversation:async(input:any)=>{calls.push(input);}}}};
  const prepare=(Backend.prototype as any).prepareFreshClaudeConversation.bind(fake);
  await prepare(current,'updated');
  assert.equal(calls.length,0);
  await prepare(current,'selected');
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].history,history);
  assert.equal(calls[0].mode,'resume');
  assert.equal(calls[0].valid(),true);
  target={miss:'history_checkout_changed'};
  await prepare(current,'selected');
  assert.equal(calls.length,1);
  assert.equal(reasons.at(-1),'history_checkout_changed');
});
test('a fresh Claude spare still belongs to one exact model and effort',async t=>{
  const f=await fixture(t);f.liveSettings();
  await f.prepare();
  assert.equal(f.pool.sparesInferenceChange('chat'),false);
});
test('fresh preparation starts one scoped worker without a model command or grant',async t=>{
  const f=await fixture(t);
  await f.prepare();await f.prepare();
  assert.equal(f.starts.length,1);assert.equal(f.commands.length,0);assert.equal(f.grants.length,0);
  const entry=f.starts[0];assert.match(entry.directory,/\/session-prewarm-[a-f0-9]+$/);
  assert.equal(entry.prewarm.input.native_cwd,entry.directory);
  for(const key of ['prompt','resume','fork','grant_id'])assert.equal(entry.prewarm.input[key],undefined);
  assert.equal(f.pool.freshConversationDirectory('other-empty-chat',f.profile,controls),undefined);
  const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  assert.equal(directory,entry.directory);
  await f.send('first',directory);
  await f.send('followup',directory,{resume:'isolated-fresh-context'});
  assert.equal(f.starts.length,1);assert.equal(f.closes.length,0);
  assert.deepEqual(f.commands.map(x=>x.input.prompt),['prompt-first','prompt-followup']);
  assert.deepEqual(f.grants,['grant-for-first','grant-for-followup']);
  assert.equal(f.commands[0].input.resume,undefined);
  assert.equal(f.commands[1].input.resume,'isolated-fresh-context');
});

test('prewarm diagnostics distinguish reservation from actual SDK claim and explain misses without input data',async t=>{
  const f=await fixture(t), observations:any[]=[];
  f.pool.onPrewarmDiagnostic=event=>observations.push(event);
  assert.equal(f.pool.freshConversationDirectory('chat',f.profile,controls),undefined);
  await f.prepare();
  assert.equal(f.pool.freshConversationDirectory('chat',{...f.profile,runtime_hash:'new'},controls),undefined);
  assert.equal(f.pool.freshConversationDirectory('chat',f.profile,{provider:'claude',permission_mode:'bypassPermissions'}),undefined);
  f.pool.freshConversationDirectory('chat',f.profile,controls);
  assert.deepEqual(observations.map(e=>[e.stage,e.reason]),[
    ['reserve','not_prepared'],['prepare','started'],
    ['reserve','profile_changed'],['reserve','controls_changed'],['reserve','preparing']]);
  assert(!JSON.stringify(observations).includes('prompt'));
  const entry=f.starts[0],receive=f.internals.receiver(entry);
  receive('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.prewarm',state:'claimed'})+'\n'));
  assert.deepEqual(observations.at(-1),{conversation_id:'chat',node_id:'server',stage:'worker',reason:'claimed'});
});

test('a failed CLI is replaced on the next selection, not continuously retried', async t => {
  const f = await fixture(t);
  await f.prepare();
  f.internals.receiver(f.starts[0])('stdout', Buffer.from(JSON.stringify({
    type:'crossnode.runtime.prewarm', state:'failed', reason:'prepare_failed',
  })+'\n'));
  assert.equal(f.starts.length,1);
  await f.prepare(); await f.prepare();
  assert.equal(f.starts.length,2);
  assert.deepEqual(f.closes,[f.starts[0].directory]);
  assert.equal(f.commands.length,0);
});

test('configuration and permission changes cannot reserve a stale spare directory',async t=>{
  const f=await fixture(t);await f.prepare();
  assert.equal(f.pool.freshConversationDirectory('chat',{...f.profile,runtime_hash:'changed'},controls),undefined);
  assert.equal(f.pool.freshConversationDirectory('chat',f.profile,{provider:'claude',permission_mode:'bypassPermissions'}),undefined);
  assert.equal(f.pool.freshConversationDirectory('chat',{...f.profile,node_id:'other'},controls),undefined);
  f.internals.freshPreparations.get('chat').expiresAt=0;
  assert.equal(f.pool.freshConversationDirectory('chat',f.profile,controls),undefined);
});

const initialReading={context:{used_tokens:7316,window_tokens:1000000,used_percent:.7316,quality:'estimated'},
  native_session_id:'isolated-fresh-context',model:'claude-sonnet-5-5',observed_at:'2026-11-11T06:00:00Z'};
function initialFrame(f:Awaited<ReturnType<typeof fixture>>,entry:any=f.starts.at(-1),extra:Record<string,unknown>={}){
  f.internals.receiver(entry)('stdout',Buffer.from(JSON.stringify({type:'crossnode.runtime.initial_context',
    lease:entry.lease,...initialReading,...extra})+'\n'));
}
test('initialized empty context is scoped display data without turn, prompt or grant',async t=>{
  const f=await fixture(t);let valid=true;await f.prepare('chat',()=>valid);
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'initializing');
  initialFrame(f);
  const value=f.pool.initialConversationContext('chat')!;
  assert.equal(value.phase,'initial');assert.equal(value.reading?.context.used_tokens,7316);
  assert.equal(value.reading?.context.window_tokens,1000000);
  assert(!JSON.stringify(value).includes('isolated-fresh-context'));
  value.reading!.context.used_tokens=999;
  assert.equal(f.pool.initialConversationContext('chat')?.reading?.context.used_tokens,7316);
  assert.deepEqual(f.commands,[]);assert.deepEqual(f.grants,[]);
  valid=false;
  const invalid=f.pool.initialConversationContext('chat')!;
  assert.equal(invalid.phase,'unavailable');assert.equal(invalid.reading,undefined);assert.notEqual(invalid.identity,value.identity);
});
test('an initial observer awaiting synchronization remains initializing until a sample exists',async t=>{
  const f=await fixture(t);let release!:()=>void;
  f.waitStart(new Promise<void>(resolve=>{release=resolve;}));
  const preparing=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  const entry=f.starts[0];entry.initialContextConnected=false;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'initializing');
  release();await preparing;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'initializing');
  initialFrame(f);assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  entry.initialContextConnected=true;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'initial');
  entry.initialContextConnected=false;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  assert.equal(f.commands.length,0);assert.equal(f.grants.length,0);
});
test('initial context rejects foreign leases, unsafe fields, changed native identity and old worker instances',async t=>{
  const f=await fixture(t);await f.prepare();const entry=f.starts[0];
  initialFrame(f,entry,{lease:'different-owner'});
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'initializing');
  initialFrame(f,entry,{token:'must-not-cross-metadata'});
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'initializing');
  initialFrame(f);const original=f.pool.initialConversationContext('chat')!;
  initialFrame(f,entry,{native_session_id:'different-native-context'});
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  assert.notEqual(f.pool.initialConversationContext('chat')?.identity,original.identity);
  await f.prepare('other');
  initialFrame(f,entry);
  assert.equal(f.pool.initialConversationContext('chat'),undefined);
  assert.equal(f.pool.initialConversationContext('other')?.phase,'initializing');
});
test('initial context disconnect, expiry and input reservation cannot masquerade as current usage',async t=>{
  const f=await fixture(t);await f.prepare();initialFrame(f);
  f.live.delete('server');assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  f.live.set('server',{});assert.equal(f.pool.initialConversationContext('chat')?.phase,'initial');
  f.node.execution_user='different';assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  f.node.execution_user='dev';f.internals.freshPreparations.get('chat').expiresAt=0;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  f.internals.freshPreparations.get('chat').expiresAt=Date.now()+10000;
  f.pool.freshConversationDirectory('chat',f.profile,controls);
  assert.equal(f.pool.initialConversationContext('chat'),undefined);
  await f.prepare('other');assert.equal(f.starts.length,1);assert.equal(f.closes.length,0);
  await f.send('reserved',f.starts[0].directory);assert.equal(f.commands.length,1);
});
test('older workers and missing initial samples become unavailable without blocking a first input',async t=>{
  const f=await fixture(t);await f.prepare();const entry=f.starts[0];
  entry.initialContextSupported=false;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  entry.initialContextSupported=true;entry.initialContextReadyAt=Date.now()-5001;
  assert.equal(f.pool.initialConversationContext('chat')?.phase,'unavailable');
  const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  await f.send('no-reading',directory);assert.equal(f.commands.length,1);
});
test('explicit empty-chat selection replaces only an unused candidate and retains one node slot',async t=>{
  const f=await fixture(t);await f.prepare();initialFrame(f);
  const identity=f.pool.initialConversationContext('chat')!.identity;
  await f.prepare('other');
  assert.equal(f.closes.length,1);assert.equal(f.internals.freshPreparations.size,1);
  assert.equal(f.pool.initialConversationContext('chat'),undefined);
  assert.notEqual(f.pool.initialConversationContext('other')?.identity,identity);
  assert.equal(f.commands.length,0);assert.equal(f.grants.length,0);
});
test('concurrent selections retire pending empty initialization without evicting the newest selection',async t=>{
  const f=await fixture(t);let release!:()=>void;
  f.waitStart(new Promise<void>(resolve=>{release=resolve;}));
  const first=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  const second=f.prepare('second');const third=f.prepare('third');
  release();await Promise.allSettled([first,second,third]);
  assert.deepEqual([...f.internals.freshPreparations.keys()],['third']);
  assert.equal(f.internals.entries.size,1);assert.equal(f.commands.length,0);assert.equal(f.grants.length,0);
});

test('A to B to A during spare retirement keeps the final selection and sends once', async t=>{
  const f = await fixture(t);
  await f.prepare();
  let release!:()=>void;
  f.stopReceipt(()=>new Promise<void>(done=>{release=done;}));
  const switching = f.prepare('other');
  const back = f.prepare();
  release();
  await Promise.all([switching,back]);
  f.stopReceipt(()=>undefined);
  assert.deepEqual([...f.internals.freshPreparations.keys()],['chat']);
  const directory = f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  assert.ok(directory);
  await f.send('fast-return',directory);
  assert.equal(f.commands.length,1);
  assert.equal(f.starts.length,2);
});

test('send racing worker preparation waits for its handoff and submits once',async t=>{
  const f=await fixture(t);let release!:()=>void;
  f.waitStart(new Promise<void>(resolve=>{release=resolve;}));
  const prepared=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.starts.length,1);
  const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  const sent=f.send('raced',directory);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.commands.length,0);
  release();await prepared;await sent;
  assert.equal(f.starts.length,1);assert.equal(f.commands.length,1);
});

test('discard closes only unclaimed preparation and cannot stop an admitted turn',async t=>{
  const f=await fixture(t);await f.prepare();
  await f.pool.discardFreshPreparation('chat');
  assert.equal(f.closes.length,1);assert.equal(f.internals.entries.size,0);
  await f.prepare();
  const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  let finish!:()=>void;const accepted=new Promise<void>(resolve=>f.onTurn(emit=>{finish=emit;resolve();}));
  const sent=f.send('active',directory);await accepted;
  await f.pool.discardFreshPreparation('chat');
  assert.equal(f.closes.length,1);finish();await sent;
});

test('closing a chat during worker launch retires the eventual transport without submitting',async t=>{
  const f=await fixture(t);let release!:()=>void;
  f.waitStart(new Promise<void>(resolve=>{release=resolve;}));
  const prep=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  const close=f.pool.closeConversation('chat');release();
  await prep.catch(()=>{});await close;
  assert.equal(f.commands.length,0);assert(f.closes.length>=1);
  assert.equal(f.internals.entries.size,0);assert.equal(f.internals.freshPreparations.size,0);
});

test('ineligible and existing-context runtimes are never replaced by speculative preparation',async t=>{
  const f=await fixture(t);await f.prepare('invalid',()=>false);assert.equal(f.starts.length,0);
  await f.send('history','/owned/original-history',{resume:'original-native-id'});
  await f.prepare();
  assert.equal(f.starts.length,1);assert.equal(f.starts[0].directory,'/owned/original-history');
  assert.equal(f.starts[0].prewarm,undefined);assert.equal(f.closes.length,0);
  assert.equal(f.commands[0].input.resume,'original-native-id');
});

test('a stopped local worker owns its directory until gate and owner cleanup finish', async t=>{
  const f = await fixture(t);
  const profile = {...f.profile, node_id:'local', provider:'codex', executable:process.execPath,
    runtime:{web_search:'disabled', environment_keys:[]}};
  await f.pool.prepareFreshConversation({conversationId:'chat', host:f.host, profile, valid:()=>true});
  const entry = f.starts[0];
  await fs.mkdir(entry.directory, {recursive:true});
  const gate = path.join(entry.directory,'.runtime-gate-abcd.token');
  await fs.writeFile(gate,'fixture');
  const closing = f.internals.drop(entry);
  // The fixture's close is immediate. File cleanup has to yield to the event loop.
  await Promise.resolve();
  assert.equal(entry.stopConfirmed,true);
  const held = f.internals.entries.get('chat') === entry;
  await closing;
  assert.ok(held, 'the next start must still be able to join the in-flight cleanup');
  assert.equal(f.internals.entries.has('chat'),false);
  await assert.rejects(fs.stat(gate),{code:'ENOENT'});
});

test('a local spare missing its worker handshake times out even when reserved', {timeout:3000}, async t=>{
  const f = await fixture(t);
  f.omitReady();
  const profile = {...f.profile, node_id:'local', provider:'codex', executable:process.execPath,
    runtime:{web_search:'disabled', environment_keys:[]}};
  t.mock.timers.enable({apis:['setTimeout']});
  const preparing = f.pool.prepareFreshConversation({conversationId:'chat', host:f.host, profile, valid:()=>true});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.starts[0]?.transport);
  assert.ok(f.pool.freshConversationDirectory('chat',profile));
  t.mock.timers.tick(15000);
  await assert.rejects(preparing, {code:'RUNTIME_READY_TIMEOUT'});
  assert.deepEqual(f.closes, [f.starts[0].directory]);
  assert.equal(f.commands.length, 0);
});

test('an unselected spare without a ready frame does not hold up an owned history directory', {timeout:3000}, async t=>{
  const f = await fixture(t);
  f.omitReady();
  const closed = assert.rejects(f.prepare(), /closed/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.starts[0]?.transport);
  f.omitReady(false);
  await f.send('history','/owned/old',{resume:'native-id'});
  await closed;
  assert.deepEqual(f.closes,[f.starts[0].directory]);
  assert.equal(f.starts[1].directory,'/owned/old');
  assert.equal(f.commands.length,1);
  assert.equal(f.commands[0].input.resume,'native-id');
});

test('missing worker ready frame does not deadlock discard or shutdown', {timeout:3000}, async t=>{
  const f=await fixture(t);f.omitReady();
  const prepared=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  assert(f.starts[0].transport);
  await f.pool.discardFreshPreparation('chat');await prepared.catch(()=>{});
  assert.equal(f.closes.length,1);assert.equal(f.internals.freshPreparations.size,0);
  const second=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  await f.pool.close();await second.catch(()=>{});
  assert.equal(f.closes.length,2);
});

test('project host shutdown releases its unused candidate and node slot',async t=>{
  const f=await fixture(t);await f.prepare();
  await Promise.all([...f.host.shutdownHooks].map((close:any)=>close()));
  assert.equal(f.closes.length,1);assert.equal(f.internals.entries.size,0);
  assert.equal(f.internals.freshPreparations.size,0);
  await f.prepare('another-empty-chat');assert.equal(f.starts.length,2);
});

test('stopping the first input while worker readiness is pending never dispatches a prompt', {timeout:3000},async t=>{
  const f=await fixture(t);f.omitReady();
  const prepared=f.prepare();await new Promise(resolve=>setImmediate(resolve));
  const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  const controller=new AbortController();
  const sent=f.send('cancelled-start',directory,{signal:controller.signal});
  for(let i=0;i<100&&!f.internals.admissions.has('chat');i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert(f.internals.admissions.has('chat'));controller.abort();
  await assert.rejects(sent,/cancel/i);await prepared.catch(()=>{});
  assert.equal(f.commands.length,0);assert.equal(f.closes.length,1);
});

test('invalidated or failed preparation releases its node slot and cannot supply a dead directory',async t=>{
  const f=await fixture(t);let valid=true,release!:()=>void;
  f.internals.bundles={identity:()=>new Promise<string>(resolve=>{release=()=>resolve('bundle');})};
  const prepared=f.prepare('chat',()=>valid);valid=false;release();await prepared;
  assert.equal(f.internals.freshPreparations.size,0);assert.equal(f.starts.length,0);
  assert.equal(f.pool.freshConversationDirectory('chat',f.profile,controls),undefined);
  f.internals.bundles={identity:async()=>'bundle'};
  t.mock.method(f.internals,'start',async()=>{throw new Error('isolated startup failure');});
  await assert.rejects(f.prepare(),/isolated startup failure/);
  assert.equal(f.internals.freshPreparations.size,0);assert.equal(f.internals.entries.size,0);
  assert.equal(f.pool.freshConversationDirectory('chat',f.profile,controls),undefined);
});

test('selecting a resident supersedes an earlier cloud history check before opening its project',async()=>{
  const profile={...agentProfileSchema.parse({id:'profile',name:'isolated',provider:'codex',node_id:'server',
    executable:'/usr/bin/codex'}),revision:1,created_at:'now',updated_at:'now',archived_at:null};
  const current={id:'a',project_id:'old',agent_profile_id:'profile',turn_count:2,last_session_id:'previous',
    settings:{},runtime_options:{}};
  const opened:string[]=[];
  let release!:(allowed:boolean)=>void;
  const hold=new Promise<boolean>(resolve=>{release=resolve});
  let checks=0;
  const fake:any={closing:false,pendingPrewarmOpens:new Map(),recordClaudePrewarm:()=>{},agentProfiles:{get:()=>profile},
    prewarmRuntime:()=>{},open:async(id:string)=>{opened.push(id);return {closed:false};},
    nodes:{live:new Map([['server',{}]]),config:()=>({remote_platform:'linux',remote_root:'/owned',username:'root',execution_user:'dev'})},
    sessions:{prepareHistoryDirectory:()=>{checks++;return hold;},conversationRuntimes:{hasAliveResident:(id:string)=>id==='b'}}};
  const prepare=(Backend.prototype as any).prepareFreshClaudeConversation.bind(fake);
  const first=prepare(current,'selected');
  assert.equal(checks,1);
  await prepare({...current,id:'b',project_id:'other'},'selected');
  release(true);await first;
  assert.deepEqual(opened,[]);
});

test('backend fresh selection uses the effective inference profile and excludes inherited history',async()=>{
  const profile={...agentProfileSchema.parse({id:'profile',name:'isolated',provider:'claude',node_id:'server',
    executable:'/usr/bin/claude',model:'old-model',reasoning_effort:'low'}),revision:1,created_at:'now',updated_at:'now',archived_at:null};
  const calls:any[]=[];
  let current:any={id:'chat',project_id:'project',agent_profile_id:'profile',expected_profile_revision:1,revision:1,
    turn_count:0,last_session_id:null,active_session_id:null,archived:false,deleted:false,forked:false,native_fork_pending:false,
    settings:{native_controls:controls},runtime_options:{model:'selected-model',reasoning_effort:'high'}};
  const host={closed:false};
  const fake:any={closing:false,pendingPrewarmOpens:new Map(),recordClaudePrewarm:()=>{},agentProfiles:{get:()=>profile},conversations:{get:()=>current},open:async()=>host,
    nodes:{live:new Map([['server',{}]]),config:()=>({remote_platform:'linux',remote_root:'/owned',username:'root',execution_user:'dev'})},
    sessions:{conversationRuntimes:{prepareFreshConversation:async(input:any)=>{calls.push(input);}}}};
  const prepare=(Backend.prototype as any).prepareFreshClaudeConversation.bind(fake);
  await prepare(current);assert.equal(calls.length,1);
  assert.equal(calls[0].profile.model,'selected-model');assert.equal(calls[0].profile.runtime.reasoning_effort,'high');
  assert.equal(calls[0].valid(),true);
  // An earlier project open on this node must not evict the later selection.
  let release!: () => void;
  const slow = new Promise<void>(resolve=>{release=resolve;});
  fake.open = async (project:string) => { if(project==='slow') await slow; return host; };
  const first = prepare({...current, id:'earlier', project_id:'slow'}, 'selected');
  await prepare(current, 'selected');
  release(); await first;
  assert.deepEqual(calls.map(c=>c.conversationId),['chat','chat']);
  calls.pop();
  // Changing conversation revision/authorization/title does not invalidate an empty spare whose runtime options and native controls match.
  current={...current,revision:2,title:'Renamed',settings:{...current.settings,authorization:{permission_mode:'full_access'}}};
  assert.equal(calls[0].valid(),true);
  // Changing runtime_options or native_controls invalidates the spare.
  current={...current,runtime_options:{...current.runtime_options,reasoning_effort:'medium'}};
  assert.equal(calls[0].valid(),false);
  current={...current,runtime_options:{model:'selected-model',reasoning_effort:'high'},settings:{native_controls:{provider:'claude',permission_mode:'bypassPermissions'}}};
  assert.equal(calls[0].valid(),false);
  current={...current,settings:{native_controls:controls},turn_count:1,last_session_id:'original'};
  assert.equal(calls[0].valid(),false);await prepare(current);assert.equal(calls.length,1);
  for(const field of ['forked','native_fork_pending','archived','deleted']) {
    await prepare({...current,turn_count:0,last_session_id:null,[field]:true});
  }
  assert.equal(calls.length,1);
});

for(const continuation of [false,true])test('stop owner receipt retains '+(continuation?'resident':'first')+' context when observer has delivered no native frames',async t=>{
  const f=await fixture(t);await f.prepare();
  const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  if(continuation)await f.send('prior',directory);
  f.collected.length=0;
  let accepted!:()=>void;const acceptedPromise=new Promise<void>(resolve=>{accepted=resolve;});
  f.onTurn(()=>accepted());
  f.stopReceipt(entry=>({context:{version:1,lease_sha256:createHash('sha256').update(entry.lease).digest('hex'),
    command_id:'cancelled-turn',native_session_id:'isolated-fresh-context',message_id:'accepted-input-uuid',
    prompt_sha256:hash('prompt-cancelled-turn'),anchor_seq:42}}));
  const abort=new AbortController();const sent=f.send('cancelled-turn',directory,{signal:abort.signal,confirmedStop:()=>true,
    ...(continuation?{resume:'isolated-fresh-context'}:{})});
  await acceptedPromise;abort.abort();await sent;
  assert.equal(f.commands.filter(c=>c.id==='cancelled-turn').length,1);
  const retained=f.collected.find(event=>event.method==='crossnode/runtimeContextRetained');
  assert.equal(retained.params.receipt.native_session_id,'isolated-fresh-context');
  assert(!f.collected.some(event=>event.type==='result'||event.type==='system'));
});

for(const fault of ['lease','command','hash','native'] as const)test('stop identity rejects '+fault+' mismatch instead of adopting another context',async t=>{
  const f=await fixture(t);await f.prepare();const directory=f.pool.freshConversationDirectory('chat',f.profile,controls)!;
  let accepted!:()=>void;const ready=new Promise<void>(resolve=>{accepted=resolve;});f.onTurn(()=>accepted());
  f.stopReceipt(entry=>({context:{version:1,lease_sha256:fault==='lease'?'0'.repeat(64):createHash('sha256').update(entry.lease).digest('hex'),
    command_id:fault==='command'?'old-turn':'cancelled-turn',native_session_id:fault==='native'?'foreign':'original-native',
    message_id:'accepted-uuid',prompt_sha256:hash(fault==='hash'?'other':'prompt-cancelled-turn'),anchor_seq:42}}));
  const abort=new AbortController();const sent=f.send('cancelled-turn',directory,{signal:abort.signal,confirmedStop:()=>true,resume:'original-native'});
  await ready;abort.abort();await assert.rejects(sent);
  assert(!f.collected.some(event=>event.method==='crossnode/runtimeContextRetained'));
});

test('a network strategy change invalidates only the unused Codex worker and never alters the profile',async t=>{
  const f=await fixture(t);
  f.host.files={root:f.host.config.state_dir};
  const profile:any={...f.profile,node_id:'local',profile_id:'profile',provider:'codex',runtime_hash:'same',
    executable:process.execPath,runtime:{web_search:'disabled',environment_keys:[]}};
  let route:string|undefined;
  f.pool.codexRoute=()=>route;
  const prepare=()=>f.pool.prepareFreshConversation({conversationId:'chat',host:f.host,profile,valid:()=>true});
  await prepare();
  assert.equal(f.pool.unclaimedCodexPreparation('profile'),'chat');
  route='new';
  assert.equal(f.pool.freshConversationDirectory('chat',profile),undefined);
  await prepare();
  const directory=f.pool.freshConversationDirectory('chat',profile)!;
  assert.equal(f.pool.unclaimedCodexPreparation('profile'),undefined);
  assert.equal(f.starts.length,2);assert.equal(f.starts[1].codexRoute,'new');
  assert.deepEqual(f.closes,[f.starts[0].directory]);
  const send=(id:string)=>f.send(id,directory,{profile,args:{id,provider:'codex',node_id:'local',grant_id:id}});
  await send('first');
  assert.equal(f.starts.length,2);
  route=undefined;
  await send('second');
  assert.equal(f.starts.length,3);
  assert.equal(f.commands.length,2);assert.equal(f.starts[2].codexRoute,undefined);
  assert.equal(profile.runtime_hash,'same');
});

test('local non-Claude prewarm (codex, antigravity, grok, minimax) works for fresh and idle-resume and matches local runOwned binding', async t => {
  const f = await fixture(t);
  const localHost: any = { ...f.host, files: { root: f.host.config.state_dir } };
  for (const provider of ['codex', 'antigravity', 'grok', 'minimax','zcode'] as const) {
    const localProfile: any = {
      provider,
      node_id: 'local',
      runtime_hash: `${provider}-local-hash`,
      runtime: { web_search: 'disabled', environment_keys: [] },
      executable: process.execPath,
      executable_args: [],
    };
    const startsBefore = f.starts.length;
    await f.pool.prepareFreshConversation({
      conversationId: `chat-${provider}`,
      host: localHost,
      profile: localProfile,
      mode: 'resume',
      valid: () => true,
    });
    assert.equal(f.starts.length, startsBefore + 1, `${provider} local prewarm should start a worker`);
    const started = f.starts[f.starts.length - 1];
    assert.equal(started.durable, false);
    assert.equal(started.prewarm?.input.provider, provider);
    assert.equal(started.prewarm?.input.mcp_config, undefined);

    // Claude rejects resume mode; codex/antigravity/grok accept it and reuse the exact same worker on send.
    const reserved = f.pool.freshConversationDirectory(`chat-${provider}`, localProfile, undefined, 'resume');
    assert.ok(reserved, `${provider} should reserve prewarmed directory for resume`);
    assert.equal(reserved, started.directory);

    const turnId = `turn-${provider}`;
    await fs.writeFile(path.join(f.host.config.state_dir, 'capabilities', `${turnId}.token`), `grant-${provider}`);
    await f.pool.run({
      conversationId: `chat-${provider}`,
      args: { id: turnId, provider, node_id: 'local', grant_id: turnId },
      host: localHost,
      profile: localProfile,
      directory: reserved,
      prompt: `hello-${provider}`,
      images: [],
      resume: `native-${provider}-session`,
      signal: new AbortController().signal,
      confirmedStop: () => false,
      onDispatch: () => {},
      collect: () => {},
    } as any);
    assert.equal(f.starts.length, startsBefore + 1, `${provider} local runOwned must reuse the prewarmed entry without restarting`);
    assert.equal(f.pool.hasAliveResident(`chat-${provider}`), true);

    // Only a focused selection extends local idle retention. A status read must not.
    started.idleAt = Date.now() - 600_000;
    const now = Date.now();
    assert.ok(f.pool.hasAliveResident(`chat-${provider}`));
    assert.ok(started.idleAt < now);
    f.pool.noteResidentSelection(`chat-${provider}`);
    assert.ok(started.idleAt >= now);

    // Once a live resident exists, another resume prewarm must be a no-op.
    await f.pool.prepareFreshConversation({
      conversationId: `chat-${provider}`,
      host: localHost,
      profile: localProfile,
      mode: 'resume',
      valid: () => true,
    });
    assert.equal(f.starts.length, startsBefore + 1);
  }
});

test('backend prepares local codex/grok/antigravity/minimax for fresh and idle-resume while skipping active residents', async () => {
  for (const provider of ['codex', 'antigravity', 'grok', 'minimax','zcode'] as const) {
    const profile = {
      ...agentProfileSchema.parse({
        id: `profile-${provider}`,
        name: provider,
        provider,
        node_id: 'local',
        executable: process.execPath,
      }),
      revision: 1,
      created_at: 'now',
      updated_at: 'now',
      archived_at: null,
    };
    const calls: any[] = [];
    let residentAlive = false;
    let current: any = {
      id: `chat-${provider}`,
      project_id: 'project',
      agent_profile_id: profile.id,
      expected_profile_revision: 1,
      revision: 1,
      turn_count: 2,
      last_session_id: 'prev-session',
      active_session_id: null,
      archived: false,
      deleted: false,
      forked: false,
      native_fork_pending: false,
      settings: {},
      runtime_options: {},
    };
    const fake: any = {
      closing: false,
      pendingPrewarmOpens: new Map(),
      recordClaudePrewarm: () => {},
      agentProfiles: { get: () => profile },
      conversations: { get: () => current },
      open: async () => ({ closed: false, files: { root: process.cwd() } }),
      nodes: { live: new Map(), config: () => null },
      swarmService: { mainChatLaunch: () => null },
      sessions: {
        historyTarget: () => ({ miss: 'history_not_confirmed' }),
        conversationRuntimes: {
          hasAliveResident: () => residentAlive,
          noteResidentSelection: (id: string) => assert.equal(id,current.id),
          prepareFreshConversation: async (input: any) => { calls.push(input); },
        },
      },
    };
    const prepare = (Backend.prototype as any).prepareFreshClaudeConversation.bind(fake);
    await prepare(current, 'selected');
    assert.equal(calls.length, 1, `${provider} idle resumed conversation should prewarm locally`);
    assert.equal(calls[0].mode, 'resume');
    assert.equal(calls[0].valid(), true);

    if (provider === 'codex') {
      const checkout = {checkout_id:'branch', generation:2, code_root:process.cwd(), root_fs_id:'fs', status:'ready'};
      fake.open = async()=>({ closed:false, checkouts:{getOptional:()=>({...checkout})} });
      current = {...current,checkout_id:'branch',runtime_options:{subagent_policy:'off'}};
      await prepare(current,'selected');
      assert.equal(calls[1].profile.runtime.subagent_policy,'off');
      assert.deepEqual(calls[1].checkout,{id:'branch',generation:2,code_root:process.cwd(),root_fs_id:'fs'});
      assert.equal(calls[1].valid(),true);
      checkout.generation++;
      assert.equal(calls[1].valid(),false);
      calls.pop();
    }
    residentAlive = true;
    assert.equal(calls[0].valid(), false);
    await prepare(current, 'selected');
    assert.equal(calls.length, 1, `${provider} must skip prewarm when a live resident already exists`);
  }
});

test('remote non-Claude prewarm sets native_cwd to the runtime directory matching dispatched command input', async t => {
  const f = await fixture(t);
  for (const provider of ['codex', 'antigravity', 'grok', 'minimax','zcode'] as const) {
    const remoteProfile: any = {
      provider,
      node_id: 'server',
      runtime_hash: `${provider}-remote-hash`,
      runtime: { web_search: 'disabled', environment_keys: [] },
      executable: `/usr/bin/${provider}`,
      executable_args: [],
    };
    const startsBefore = f.starts.length;
    const cmdsBefore = f.commands.length;
    await f.pool.prepareFreshConversation({
      conversationId: `remote-${provider}`,
      host: f.host,
      profile: remoteProfile,
      mode: 'fresh',
      valid: () => true,
    });
    assert.equal(f.starts.length, startsBefore + 1);
    const started = f.starts[f.starts.length - 1];
    assert.equal(started.durable, true);
    assert.equal(
      started.prewarm?.input.native_cwd,
      started.directory,
      `${provider} remote prewarm native_cwd must match entry.directory`,
    );

    const reserved = f.pool.freshConversationDirectory(`remote-${provider}`, remoteProfile, undefined, 'fresh');
    assert.equal(reserved, started.directory);

    const turnId = `remote-turn-${provider}`;
    await fs.writeFile(path.join(f.host.config.state_dir, 'capabilities', `${turnId}.token`), `grant-${provider}`);
    await f.pool.run({
      conversationId: `remote-${provider}`,
      args: { id: turnId, provider, node_id: 'server', grant_id: turnId },
      host: f.host,
      profile: remoteProfile,
      directory: reserved!,
      prompt: `hello-remote-${provider}`,
      images: [],
      signal: new AbortController().signal,
      confirmedStop: () => false,
      onDispatch: () => {},
      collect: () => {},
    } as any);
    assert.equal(f.starts.length, startsBefore + 1, `${provider} remote send must reuse prewarmed entry`);
    assert.equal(f.commands.length, cmdsBefore + 1);
    assert.equal(
      f.commands[f.commands.length - 1].input.native_cwd,
      started.prewarm?.input.native_cwd,
      `${provider} dispatched native_cwd must equal prewarm native_cwd to avoid configuration_changed miss`,
    );
  }
});

test('send while a discarded preparing spare is still closing waits for teardown instead of failing with BUSY', async (t) => {
  const f = await fixture(t);
  let releaseClose!: () => void;
  const closeBlocked = new Promise<void>((resolve) => { releaseClose = resolve; });
  let closeStarted!: () => void;
  const closeBegan = new Promise<void>((resolve) => { closeStarted = resolve; });
  f.omitReady(true);
  f.stopReceipt(() => {
    closeStarted();
    return closeBlocked.then(() => undefined);
  });
  const preparing = f.prepare();
  void preparing.catch(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0].preparing, true);

  // Start background discard (as conversations.update now does) without awaiting teardown.
  const discarding = f.pool.discardFreshPreparation('chat');
  await closeBegan;
  assert.equal(f.pool.freshConversationDirectory('chat', f.profile, controls), undefined);

  // Next send arrives while the old preparing spare is still closing; it must join close instead of BUSY.
  f.omitReady(false);
  f.stopReceipt(() => undefined);
  const turn = f.send('turn-after-discard', '/owned/runtime-dev/turn-after-discard');
  await new Promise((resolve) => setImmediate(resolve));
  releaseClose();
  await turn;
  await discarding;
  await preparing.catch(() => {});
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].id, 'turn-after-discard');
});
