import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {DurableRuntimeJournal,durableLeaseDigest,durableJournalFilename} from '../packages/agent-host/src/durable-runtime.ts';
import {remoteDurableIdleRetireScript,retireRemoteDurableRuntime} from '../packages/coordinator/src/remote-durable-retirement.ts';
import {nodeRuntimeHash,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import type {RemoteDurableRuntimeRecord} from '../packages/coordinator/src/remote-durable-runtime.ts';

function fixture(t:any){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'crossnode-retire-idle-'));fs.chmodSync(directory,0o700);
  const lease='a'.repeat(48),digest=durableLeaseDigest(lease),sessionId='session-old';
  const journal=new DurableRuntimeJournal(directory,lease);
  const cursor=journal.append({type:'crossnode.runtime.done',id:sessionId,status:'completed',reusable:true,model_started:true});
  const bootstrap={protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:directory,command_file:path.join(directory,'runtime-command-'+lease+'.json')};
  const owner={version:1,state:'running',lease_sha256:digest,pid:4242,start_ticks:'777',boot_id:'fixture-boot'};
  const write=(name:string,data:unknown)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(data),{mode:0o600});
  write('runtime-bootstrap.json',bootstrap);write('runtime-durable-owner.json',owner);
  t.after(()=>{journal.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-retire-idle-'));fs.rmSync(directory,{recursive:true});});
  const fields=Array(20).fill('0');fields[0]='S';fields[19]='777';
  const uid=fs.statSync(directory).uid;
  let alive=true,foreign=false,changing=false,reads=0;
  const io={...fs,
    lstatSync(file:fs.PathLike){
      if(changing&&String(file)===path.join(directory,durableJournalFilename(digest))&&++reads===2)
        journal.append({type:'crossnode.runtime.accepted',id:'session-new'});
      const s=fs.lstatSync(file);
      // Windows does not persist POSIX mode bits; exercise the same script on
      // its actual fixture files with the equivalent Linux private attributes.
      return Object.assign(Object.create(Object.getPrototypeOf(s)),s,{mode:s.isDirectory()?0o40700:0o100600,
        uid:foreign&&String(file).endsWith('runtime-bootstrap.json')?uid+1:uid});
    },
    statSync(file:fs.PathLike){if(String(file)==='/proc/4242'){
      if(!alive)throw Object.assign(Error('gone'),{code:'ENOENT'});return {uid};
    }return fs.statSync(file);},
    readFileSync(file:any,...args:any[]):any {
      if(String(file)==='/proc/4242/stat')return '4242 (node) '+fields.join(' ');
      if(String(file)==='/proc/sys/kernel/random/boot_id')return 'fixture-boot\n';
      return (fs.readFileSync as any)(file,...args);
    },
  };
  const input={runtime_directory:directory,lease_sha256:digest,session_id:sessionId,cursor:{seq:cursor.seq,offset:cursor.offset}};
  const run=(override:Record<string,unknown>={})=>{
    let output='';
    vm.runInNewContext(remoteDurableIdleRetireScript,{require:(name:string)=>name==='fs'?io:name==='path'?path:crypto,
      process:{argv:['node',Buffer.from(JSON.stringify({...input,...override})).toString('base64')],getuid:()=>uid},
      Buffer,console:{log:(text:string)=>{output+=text;}}});
    return JSON.parse(output);
  };
  const closed=()=>fs.existsSync(path.join(directory,'runtime-close-'+digest.slice(0,32)+'.json'));
  const config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:directory};
  const record={node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'project',runtime_directory:directory,
    lease_sha256:digest,runner:'/worker.mjs',mcpScript:'/mcp.mjs'} satisfies RemoteDurableRuntimeRecord;
  return{directory,journal,cursor,input,sessionId,lease,digest,run,closed,write,owner,config,record,
    absent:()=>{alive=false;},foreign:()=>{foreign=true;},race:()=>{changing=true;}};
}
test('a matching persisted idle terminal is retired through its private lease without restarting or granting tools',t=>{
  const f=fixture(t);f.journal.append({type:'crossnode.runtime.dashboard',id:f.sessionId,update:{usage:1}});
  assert.deepEqual(f.run(),{ok:true,state:'stop_published'});assert.equal(f.closed(),true);
  const request=JSON.parse(fs.readFileSync(path.join(f.directory,'runtime-close-'+f.digest.slice(0,32)+'.json'),'utf8'));
  assert.deepEqual(request,{version:1,lease:f.lease,action:'close'});
});

for(const type of ['native_metadata','model_catalog','mcp_status']){
  test(`completed ${type} reads do not turn a settled runtime into unconfirmed activity`,t=>{
    const f=fixture(t);
    f.journal.append({type:'crossnode.runtime.dashboard',id:f.sessionId,update:{usage:1}});
    f.journal.append({type:'crossnode.runtime.'+type,lease:f.lease,session_id:f.sessionId,id:'catalog-query',metadata:null});
    assert.deepEqual(f.run(),{ok:true,state:'stop_published'});assert.equal(f.closed(),true);
  });
}

for(const scenario of ['foreign-session','foreign-lease','missing-query-id','reconnect','late-model-event','new-input']){
  test(`read-only reply handling still refuses ${scenario}`,t=>{
    const f=fixture(t);
    const frame:Record<string,unknown>={type:'crossnode.runtime.native_metadata',lease:f.lease,session_id:f.sessionId,id:'catalog-query',metadata:null};
    if(scenario==='foreign-session')frame.session_id='other-session';
    if(scenario==='foreign-lease')frame.lease='b'.repeat(48);
    if(scenario==='missing-query-id')delete frame.id;
    if(scenario==='reconnect')frame.type='crossnode.runtime.mcp_reconnect';
    f.journal.append(frame);
    if(scenario==='late-model-event')f.journal.append({type:'crossnode.runtime.event',id:f.sessionId,event:{type:'assistant'}});
    if(scenario==='new-input')f.journal.append({type:'crossnode.runtime.accepted',id:'new-turn'});
    assert.equal(f.run().ok,false);assert.equal(f.closed(),false);
  });
}

for(const scenario of ['later-command','later-output','unpublished-inbox','nonterminal','wrong-cursor','wrong-owner','racing-admission']){
  test(`idle retirement refuses ${scenario} without sending a stop`,t=>{
    const f=fixture(t);let override={};
    if(scenario==='later-command')f.journal.append({type:'crossnode.runtime.accepted',id:'session-new'});
    if(scenario==='later-output')f.journal.append({type:'crossnode.runtime.event',id:f.sessionId,event:{type:'assistant'}});
    if(scenario==='unpublished-inbox')f.write('runtime-command-'+f.lease+'.json',{id:'session-new',input:{dsh_lease_id:f.lease}});
    if(scenario==='nonterminal')override={session_id:'unrelated-session'};
    if(scenario==='wrong-cursor')override={cursor:{seq:f.cursor.seq,offset:f.cursor.offset-1}};
    if(scenario==='wrong-owner')f.foreign();
    if(scenario==='racing-admission')f.race();
    assert.equal(f.run(override).ok,false);assert.equal(f.closed(),false);
  });
}

test('closed and dead owners require only independent absence proof and do not receive another stop',t=>{
  const f=fixture(t);f.absent();
  assert.deepEqual(f.run(),{ok:true,state:'stopped_or_exiting'});assert.equal(f.closed(),false);
  f.write('runtime-durable-owner.json',{...f.owner,state:'closed'});
  assert.deepEqual(f.run(),{ok:true,state:'stopped_or_exiting'});assert.equal(f.closed(),false);
});

test('the coordinator waits for verified stop after guarded publication and exposes no provider launch path',async t=>{
  const f=fixture(t);let probes=0,execs=0,stops=0;
  const nodes={config:()=>f.config,ensureConnected:async()=>{},exec:async()=>{
    execs++;const ch=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},end(){queueMicrotask(()=>{
      ch.emit('data',Buffer.from(JSON.stringify(f.run())));ch.emit('close',0);
    });}});return ch;
  },forward:()=>{throw Error('Retirement must not grant a tool tunnel');},sftp:()=>{throw Error('Retirement must not publish a model command');}} as unknown as Nodes;
  const result=await retireRemoteDurableRuntime({nodes,record:f.record,sessionId:f.sessionId,cursor:f.cursor,
    onStopPublished:()=>{stops++;assert.equal(f.closed(),true);assert.equal(probes,0);},
    verifyStopped:async()=>({stopped:++probes>=2})});
  assert.equal(stops,1);
  assert.deepEqual(result,{stopped:true});assert.equal(probes,2);assert.equal(execs,1);assert.equal(f.closed(),true);
});

test('an active tail stays pending and never reaches the independent stop probe',async t=>{
  const f=fixture(t);f.journal.append({type:'crossnode.runtime.accepted',id:'new'});let probes=0;
  const nodes={config:()=>f.config,ensureConnected:async()=>{},exec:async()=>{
    const ch=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},end(){queueMicrotask(()=>{
      ch.emit('data',Buffer.from(JSON.stringify(f.run())));ch.emit('close',0);
    });}});return ch;
  }} as unknown as Nodes;
  await assert.rejects(retireRemoteDurableRuntime({nodes,record:f.record,sessionId:f.sessionId,cursor:f.cursor,
    onStopPublished:()=>assert.fail('Unconfirmed activity cannot report a stop'),
    verifyStopped:async()=>{probes++;return{stopped:true};}}),{code:'RUNTIME_IDLE_UNCONFIRMED'});
  assert.equal(probes,0);assert.equal(f.closed(),false);
});

test('already stopped owners verify absence without reporting a new close',async t=>{
  const f=fixture(t);f.absent();let probes=0;
  const nodes={config:()=>f.config,ensureConnected:async()=>{},exec:async()=>{
    const ch=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},end(){queueMicrotask(()=>{
      ch.emit('data',Buffer.from(JSON.stringify(f.run())));ch.emit('close',0);
    });}});return ch;
  }} as unknown as Nodes;
  await retireRemoteDurableRuntime({nodes,record:f.record,sessionId:f.sessionId,cursor:f.cursor,
    onStopPublished:()=>assert.fail('No new stop was sent'),verifyStopped:async()=>{probes++;return{stopped:true};}});
  assert.equal(probes,1);assert.equal(f.closed(),false);
});

function interruptedFixture(t:any,provider:'claude'|'codex',changes:Record<string,unknown>={}) {
  const f=fixture(t),nativeId='native-original',requestId='interrupt-original';
  const proof=provider==='claude'
    ? {request_id:requestId,native_session_id:nativeId,native_input_id:'original-input',cancelled_message_ids:[]}
    : {request_id:requestId,native_session_id:nativeId,native_turn_id:'original-turn',interrupted:true};
  const cursor=f.journal.append({type:'crossnode.runtime.done',id:f.sessionId,status:'cancelled',reusable:true,
    [provider==='claude'?'interrupt_receipt':'codex_interrupt_receipt']:proof,...changes});
  const request={version:1,action:'interrupt',lease:f.lease,session_id:f.sessionId,id:requestId,expires_at:1};
  const requestFile='runtime-interrupt-'+f.digest.slice(0,32)+'.json';
  f.write(requestFile,request);
  const receipt={type:'crossnode.runtime.interrupt_receipt',lease:f.lease,session_id:f.sessionId,id:requestId,
    result:{status:'stopped',reusable:true,native_session_id:nativeId}};
  const query={cursor:{seq:cursor.seq,offset:cursor.offset},provider,expected_native_session_id:nativeId};
  return {...f,proof,request,requestFile,receipt,query,run:(changes:Record<string,unknown>={})=>f.run({...query,...changes})};
}

for(const provider of ['claude','codex'] as const) {
  test(`a confirmed ${provider} native interruption remains retireable after a late receipt and Host restart`,t=>{
    const f=interruptedFixture(t,provider);
    f.journal.append(f.receipt);
    f.journal.append({type:'crossnode.runtime.dashboard',id:f.sessionId,update:{}});
    assert.deepEqual(f.run(),{ok:true,state:'stop_published'});
    assert.equal(f.closed(),true);
  });
  for(const scenario of ['wrong-provider','wrong-native','missing-native','missing-proof','not-reusable','wrong-request','wrong-request-lease','wrong-request-session','late-foreign-receipt','late-failed-receipt','late-model-output','late-user-input']) {
    test(`${provider} interrupted retirement rejects ${scenario} without disturbing the worker`,t=>{
      const proofKey=provider==='claude'?'interrupt_receipt':'codex_interrupt_receipt';
      const f=interruptedFixture(t,provider,scenario==='missing-proof'?{[proofKey]:undefined}:scenario==='not-reusable'?{reusable:false}:{});
      let query:Record<string,unknown>={};
      if(scenario==='wrong-provider')query={provider:provider==='claude'?'codex':'claude'};
      if(scenario==='wrong-native')query={expected_native_session_id:'other-native'};
      if(scenario==='missing-native')query={expected_native_session_id:undefined};
      if(scenario==='wrong-request')f.write(f.requestFile,{...f.request,id:'different-stop'});
      if(scenario==='wrong-request-lease')f.write(f.requestFile,{...f.request,lease:'b'.repeat(48)});
      if(scenario==='wrong-request-session')f.write(f.requestFile,{...f.request,session_id:'other-session'});
      if(scenario==='late-foreign-receipt')f.journal.append({...f.receipt,id:'different-stop'});
      if(scenario==='late-failed-receipt')f.journal.append({...f.receipt,result:{...f.receipt.result,status:'unknown'}});
      if(scenario==='late-model-output')f.journal.append({type:'crossnode.runtime.event',id:f.sessionId,event:{type:'assistant'}});
      if(scenario==='late-user-input')f.journal.append({type:'crossnode.runtime.accepted',id:'new-session'});
      assert.deepEqual(f.run(query),{ok:false,code:'RUNTIME_IDLE_UNCONFIRMED'});
      assert.equal(f.closed(),false);
    });
  }
}

test('a complete native cancellation receipt is not truncated to an arbitrary small terminal suffix',t=>{
  const f=fixture(t),nativeId='native-original',requestId='interrupt-original';
  const cursor=f.journal.append({type:'crossnode.runtime.done',id:f.sessionId,status:'cancelled',reusable:true,
    interrupt_receipt:{request_id:requestId,native_session_id:nativeId,native_input_id:'original-input',
      cancelled_message_ids:Array.from({length:300},()=>crypto.randomUUID())}});
  f.write('runtime-interrupt-'+f.digest.slice(0,32)+'.json',{version:1,action:'interrupt',lease:f.lease,session_id:f.sessionId,id:requestId,expires_at:1});
  assert.deepEqual(f.run({cursor:{seq:cursor.seq,offset:cursor.offset},provider:'claude',expected_native_session_id:nativeId}),{ok:true,state:'stop_published'});
});
test('saved idle retirement sends a merged cancellation signal and quickly reports a permanent denial',async()=>{
  const config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev/.crossnode'};
  const record={node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'project',
    runtime_directory:'/home/dev/.crossnode/runtime',lease_sha256:'a'.repeat(64),runner:'/worker.mjs',mcpScript:'/mcp.mjs',
    session_id:'session-old',conversation_id:'conversation-old',created_at:new Date().toISOString()};
  const cursor={seq:1,offset:200};
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async()=>{
    const ch=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},end(){queueMicrotask(()=>{
      ch.emit('data',Buffer.from(JSON.stringify({ok:true,state:'stopped_or_exiting'})));ch.emit('close',0);
    });}});return ch;
  }} as unknown as Nodes;
  const abort=new AbortController();
  let probes=0;
  const pool=new ConversationRuntimes(nodes);
  pool.verifyDurableTurnStopped=async (_record,_provider,signal)=>{
    assert.ok(signal instanceof AbortSignal);
    probes++;
    return {stopped:false,reason:'REMOTE_PLATFORM_UNSUPPORTED'};
  };
  await assert.rejects(pool.retireSettledCandidate({record,cursor,provider:'claude'},abort.signal),
    {code:'RUNTIME_TERMINATION_UNCONFIRMED',reason:'REMOTE_PLATFORM_UNSUPPORTED'});
  assert.equal(probes,2);
  const reported=pool.recentControlDiagnostics()[0];
  assert.equal(reported?.conversation_id,record.conversation_id);
  assert.equal(reported?.session_id,record.session_id);
  assert.equal(reported?.method,'retire_saved_runtime');
  assert.equal(reported?.code,'REMOTE_PLATFORM_UNSUPPORTED');
  await assert.rejects(retireRemoteDurableRuntime({nodes,record,sessionId:record.session_id,cursor,
    signal:abort.signal,verifyStopped:async signal=>{
      assert.ok(!signal.aborted);
      abort.abort();
      assert.ok(signal.aborted);
      return {stopped:false,reason:'REMOTE_RUNTIME_UNCONFIRMED'};
    }}),{code:'CANCELLED'});
});
