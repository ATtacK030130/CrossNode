import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import {nodeRuntimeHash} from '../packages/coordinator/src/nodes.ts';
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return{promise,resolve};}
async function tick(){await new Promise<void>(resolve=>setImmediate(resolve));}
function fixture(t:TestContext){
  const configurations=new Map(['a','b'].map(id=>[id,{id,remote_platform:'linux',remote_root:'/owned-'+id,username:'root',execution_user:'dev'}]));
  const live=new Map([['a',{}],['b',{}]]);
  const pool=new ConversationRuntimes({config:(id:string)=>configurations.get(id),live} as any),state=pool as any;
  const decisions:Array<{id:string;expected:unknown}>=[],unconditional:string[]=[],retired:any[]=[];
  pool.canHibernateRuntime=()=>({allowed:true,reason:'settled'});
  pool.onOwnedDurableRuntimeStopped=record=>retired.push(record);
  const add=(id:string,node='a',fresh=false)=>{
    const lease=randomBytes(24).toString('hex'),directory='/owned-'+node+'/session-'+id;
    const host={config:{workspace:{id:'project'}},shutdownHooks:new Set()};
    const entry:any={key:id,node,provider:'claude',directory,lease,nodeBinding:nodeRuntimeHash(configurations.get(node) as any),
      durable:true,alive:true,preparing:false,closing:false,transportLost:false,observerConnected:true,idleRetirementSupported:true,
      idleAt:Date.now()-600_000,host,shutdown:()=>{},readyReject:()=>{},
      ...(fresh?{prewarm:{input:{}},initialContext:{native_session_id:'initial-'+id}}:{lastSessionId:'turn-'+id,completedNativeId:'native-'+id})};
    host.shutdownHooks.add(entry.shutdown);
    entry.durableTurn=fresh?undefined:{conversation_id:id,session_id:entry.lastSessionId,node_id:node,project_id:'project',
      runtime_directory:directory,lease_sha256:createHash('sha256').update(lease).digest('hex'),provider:'claude'};
    entry.transport={closeIfIdle:async(expected:unknown)=>{decisions.push({id,expected});return true;},
      close:async()=>{unconditional.push(id);},durable:{record:entry.durableTurn}};
    state.entries.set(id,entry);
    if(fresh)state.freshPreparations.set(id,{node,directory,profile:'profile',controls:'{}',claimed:false,
      abort:new AbortController(),done:Promise.resolve(),valid:()=>true,expiresAt:Date.now()+300000});
    return entry;
  };
  t.after(async()=>{
    for(const preparation of state.freshPreparations.values()){clearTimeout(preparation.timer);preparation.abort.abort();}
    state.entries.clear();state.freshPreparations.clear();await pool.close();
  });
  return{pool,state,decisions,unconditional,retired,add,live};
}

test('idle resident conversations are no longer periodically sampled or retired for memory',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const f=fixture(t);f.add('old-a');f.add('old-b','b');
  t.mock.timers.tick(24*60*60*1000);await tick();
  assert.equal(f.state.entries.size,2);assert.deepEqual(f.decisions,[]);assert.deepEqual(f.unconditional,[]);
});

for(const reason of ['approval','subagent','background','unknown-operation','interaction'])
test('business '+reason+' protects an apparently idle runtime',async t=>{
  const f=fixture(t),entry=f.add('protected');f.pool.canHibernateRuntime=()=>({allowed:false,reason});
  assert.equal(await f.state.retireIdle(entry),false);
  assert.deepEqual(f.decisions,[]);assert.deepEqual(f.unconditional,[]);assert.equal(f.retired.length,0);
});

for(const [name,patch] of Object.entries({active:{active:{id:'running'}},preparing:{preparing:true},
  disconnected:{observerConnected:false},lost:{transportLost:true},unknown_native:{completedNativeId:undefined},
  old_worker:{idleRetirementSupported:false},maintenance:{mcpMaintenance:{}},pending_control:{mcpRequests:new Map([['pending',{}]])}}))
test(name+' runtime cannot be retired for cache capacity or unused preparation expiry',async t=>{
  const f=fixture(t);const entry=f.add('protected');Object.assign(entry,patch);
  assert.equal(await f.state.retireIdle(entry),false);assert.deepEqual(f.decisions,[]);assert(f.state.entries.has('protected'));
});

test('missing retirement capability, offline node, and admitted input all retain ownership',async t=>{
  const f=fixture(t);const a=f.add('old'),b=f.add('offline','b'),c=f.add('input');
  delete a.transport.closeIfIdle;f.live.delete('b');f.state.admissions.add(c.key);
  for(const entry of [a,b,c])assert.equal(await f.state.retireIdle(entry),false);
  assert.deepEqual(f.decisions,[]);assert.equal(f.state.entries.size,3);
});

test('business state changing during final check is rechecked before the remote idle request',async t=>{
  const f=fixture(t),entry=f.add('race');
  f.pool.canHibernateRuntime=()=>{entry.active={id:'new-turn'};return{allowed:true,reason:'settled'};};
  assert.equal(await f.state.retireIdle(entry),false);assert.deepEqual(f.decisions,[]);
});

for(const outcome of ['busy','unknown'])test(outcome+' retirement never escalates to unconditional close',async t=>{
  const f=fixture(t),entry=f.add('wait');entry.transport.closeIfIdle=async()=>false;
  assert.equal(await f.state.retireIdle(entry),false);assert(f.state.entries.has('wait'));
  assert.equal(entry.alive,true);assert.equal(f.retired.length,0);assert.deepEqual(f.unconditional,[]);
});

test('confirmed idle exit preserves native identity and retires only the exact durable record',async t=>{
  const f=fixture(t),entry=f.add('saved'),record=entry.durableTurn;
  assert.equal(await f.state.retireIdle(entry),true);
  assert.deepEqual(f.decisions,[{id:'saved',expected:{session_id:'turn-saved',native_session_id:'native-saved'}}]);
  assert.equal(f.retired[0],record);assert.equal(f.retired.length,1);assert.equal(entry.completedNativeId,'native-saved');
  assert(!f.state.entries.has('saved'));assert(!entry.host.shutdownHooks.has(entry.shutdown));assert.deepEqual(f.unconditional,[]);
});

test('a mismatched durable record is never marked as retired for a different turn',async t=>{
  const f=fixture(t),entry=f.add('saved');entry.durableTurn={...entry.durableTurn,session_id:'newer-turn'};
  assert.equal(await f.state.retireIdle(entry),true);assert.equal(f.retired.length,0);
});

test('input racing an owned retirement waits, then dispatches the original input once',async t=>{
  const f=fixture(t),entry=f.add('race'),exit=deferred<boolean>();let entered=false;
  entry.transport.closeIfIdle=async()=>{entered=true;return exit.promise;};
  const retiring=f.state.retireIdle(entry);await tick();assert(entered);
  const sent:any[]=[];f.state.runOwned=async(options:any)=>{sent.push(options);};
  const input={conversationId:'race',args:{provider:'claude',node_id:'a'},prompt:'original-only',signal:new AbortController().signal};
  const running=f.pool.run(input as any);await tick();assert.equal(sent.length,0);
  exit.resolve(true);assert.equal(await retiring,true);await running;
  assert.equal(sent.length,1);assert.equal(sent[0],input);assert.equal(sent[0].prompt,'original-only');assert.deepEqual(f.unconditional,[]);
});

test('cancellation while awaiting retirement cannot dispatch a delayed message',async t=>{
  const f=fixture(t),entry=f.add('cancel'),exit=deferred<boolean>(),abort=new AbortController();
  entry.transport.closeIfIdle=()=>exit.promise;const retiring=f.state.retireIdle(entry);await tick();
  let dispatched=0;f.state.runOwned=async()=>{dispatched++;};
  const running=f.pool.run({conversationId:'cancel',args:{provider:'claude',node_id:'a'},signal:abort.signal} as any);
  const rejected=assert.rejects(running,{name:'AbortError'});abort.abort();exit.resolve(false);await retiring;await rejected;
  assert.equal(dispatched,0);assert.equal(f.state.admissions.size,0);
});

test('an input admitted before ordinary cleanup prevents retirement',async t=>{
  const f=fixture(t),entry=f.add('active'),done=deferred<void>();f.state.runOwned=()=>done.promise;
  const running=f.pool.run({conversationId:'active',args:{provider:'claude',node_id:'a'},signal:new AbortController().signal} as any);
  assert.equal(await f.state.retireIdle(entry),false);done.resolve();await running;assert.deepEqual(f.decisions,[]);
});

test('fixed capacity trimming uses the same safety guard and may retain protected workloads',async t=>{
  const f=fixture(t);f.add('protected');f.add('reclaimable');
  f.pool.canHibernateRuntime=({conversationId})=>({allowed:conversationId==='reclaimable',reason:'test'});
  await f.state.trimResidentCapacity(0);
  assert.deepEqual(f.decisions.map(x=>x.id),['reclaimable']);assert(f.state.entries.has('protected'));
  assert.deepEqual(f.unconditional,[]);
});

test('explicit optional preparation starts once and remains reusable without a memory cooldown',async t=>{
  const f=fixture(t);f.pool.onDurableTurnRegistered=(_record,cursor)=>cursor;f.pool.onDurableFrame=(_id,_cursor,apply)=>apply();
  f.state.bundles={identity:async()=>'bundle'};
  let starts=0;f.state.start=async(entry:any)=>{starts++;entry.readyResolve();return{close:async()=>{},closeIfIdle:async()=>true};};
  const options:any={conversationId:'empty',host:{config:{workspace:{id:'project'}},shutdownHooks:new Set()},
    profile:{provider:'claude',node_id:'a',runtime_hash:'profile',runtime:{},executable:'/usr/bin/claude',executable_args:[]},
    nativeControls:{provider:'claude',permission_mode:'default'},valid:()=>true};
  for(let i=0;i<4;i++)await f.pool.prepareFreshConversation(options);
  assert.equal(starts,1);assert.equal(f.state.freshPreparations.size,1);
  const candidate=f.state.freshPreparations.get('empty');
  assert(candidate.expiresAt>=Date.now()+299000);assert(candidate.expiresAt<=Date.now()+300000);
});

test('a failed preparation is surfaced without deferred memory retries and can be explicitly attempted again',async t=>{
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const f=fixture(t);f.pool.onDurableTurnRegistered=(_record,cursor)=>cursor;f.pool.onDurableFrame=(_id,_cursor,apply)=>apply();
  f.state.bundles={identity:async()=>'bundle'};let starts=0;
  f.state.start=async(entry:any)=>{starts++;if(starts===1)throw Object.assign(Error('Old controller refusal'),{code:'MEMORY_PRESSURE'});entry.readyResolve();return{close:async()=>{},closeIfIdle:async()=>true};};
  const options:any={conversationId:'retry',host:{config:{workspace:{id:'project'}},shutdownHooks:new Set()},
    profile:{provider:'claude',node_id:'a',runtime_hash:'profile',runtime:{},executable:'/usr/bin/claude',executable_args:[]},
    nativeControls:{provider:'claude',permission_mode:'default'},valid:()=>true};
  await assert.rejects(f.pool.prepareFreshConversation(options),{code:'MEMORY_PRESSURE'});
  t.mock.timers.tick(60000);await tick();assert.equal(starts,1);
  await f.pool.prepareFreshConversation(options);assert.equal(starts,2);
});

test('automatic empty-session expiry waits for native idle instead of forcing a busy worker closed',async t=>{
  const f=fixture(t),entry=f.add('empty','a',true),candidate=f.state.freshPreparations.get('empty');
  t.mock.timers.enable({apis:['setTimeout']});
  let busy=true,calls=0;
  entry.transport.closeIfIdle=async()=>{calls++;return !busy;};
  await f.state.expireFreshPreparation('empty',candidate);
  assert.equal(calls,1);assert.equal(entry.alive,true);assert.equal(candidate.abort.signal.aborted,false);
  assert.equal(f.state.freshPreparations.get('empty'),candidate);assert.deepEqual(f.unconditional,[]);
  busy=false;t.mock.timers.tick(15000);await tick();
  assert.equal(calls,2);assert(!f.state.entries.has('empty'));assert.equal(candidate.abort.signal.aborted,true);
  assert.deepEqual(f.unconditional,[]);
});

test('an old expiry callback cannot stop a newly selected empty conversation instance',async t=>{
  const f=fixture(t),first=f.add('same','a',true),oldCandidate=f.state.freshPreparations.get('same');
  const current=f.add('same','a',true);
  await f.state.expireFreshPreparation('same',oldCandidate);
  assert.equal(f.state.entries.get('same'),current);assert.equal(current.alive,true);assert.equal(first.alive,true);
  assert.deepEqual(f.decisions,[]);assert.deepEqual(f.unconditional,[]);
});

for(const boundary of ['claimed','admitted','removed'])test('automatic expiry protects '+boundary+' first input ownership',async t=>{
  const f=fixture(t),entry=f.add('first','a',true),candidate=f.state.freshPreparations.get('first');
  if(boundary==='claimed')candidate.claimed=true;
  if(boundary==='admitted')f.state.admissions.add('first');
  if(boundary==='removed')f.state.freshPreparations.delete('first');
  await f.state.expireFreshPreparation('first',candidate);
  assert.equal(entry.alive,true);assert.deepEqual(f.decisions,[]);assert.deepEqual(f.unconditional,[]);
});
