import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {CrossnodeError} from '../packages/contracts/src/index.ts';
import {CompactReceiptCollector} from '../packages/agent-host/src/compact-receipt.ts';
import type {RemoteCompactJobRecord,RemoteCompactObservation} from '../packages/coordinator/src/remote-compact-jobs.ts';

function fixture(t:TestContext){
  const lease='e'.repeat(48),record:RemoteCompactJobRecord={
    session_id:'persisted-compact',node_id:'remote',node_runtime_hash:'sha256:'+'a'.repeat(64),
    runtime_directory:'/owned/private-compact-job',native_session_id:'retained-native',
    lease_sha256:createHash('sha256').update(lease).digest('hex'),created_at:new Date().toISOString(),
  };
  const collector=new CompactReceiptCollector();
  collector.observe({type:'result',subtype:'success',is_error:false,local_command:'compact',session_id:record.native_session_id,uuid:'actual-result'});
  const receipt=collector.build({lease,sessionId:record.session_id,nativeSessionId:record.native_session_id,status:'completed',submitted:true})!;
  const backend=Object.create(Backend.prototype) as any;
  backend.closing=false;backend.shutdownAbort=new AbortController();backend.compactReconciliations=new Map();
  let pending=true,manual=false,reads=0,launches=0,cancellations=0;
  const reconciled:Array<{id:string;receipt:unknown;hash:string}>=[];
  const settledObservations:Array<{id:string;state:string}>=[];
  let observe:(job:RemoteCompactJobRecord,signal:AbortSignal)=>Promise<RemoteCompactObservation>=async()=>({state:'pending'});
  backend.nodes={poolStatus:()=>({manually_stopped:manual})};
  backend.sessions={
    live:new Map(),
    pendingCompactJobs:(node?:string)=>pending&&(!node||node===record.node_id)?[record]:[],
    conversationRuntimes:{
      readCompactJobReceipt:(job:RemoteCompactJobRecord,signal:AbortSignal)=>{
        reads++;assert.equal(job,record,'the persisted owned identity is passed unchanged');
        assert.equal(signal,backend.shutdownAbort.signal);return observe(job,signal);
      },
      run:async()=>{launches++;throw Error('Reconciliation must never launch a job or replay a prompt');},
      closeNode:async()=>{cancellations++;throw Error('Read-only observer must not cancel a job');},
    },
    reconcileCompactJobReceipt:(id:string,value:unknown,hash:string)=>{
      reconciled.push({id,receipt:value,hash});pending=false;return {state:'reconciled'};
    },
    settleCompactJobObservation:(id:string,state:'failed'|'cancelled'|'unknown')=>{
      settledObservations.push({id,state});pending=false;
    },
  };
  const drain=async()=>{await Promise.all([...backend.compactReconciliations.values()]);await nextTurn();};
  t.after(async()=>{backend.closing=true;backend.shutdownAbort.abort();await drain();assert.equal(launches,0);assert.equal(cancellations,0);});
  return {backend,record,receipt,reconciled,settledObservations,drain,
    read:()=>reads,observe:(fn:typeof observe)=>{observe=fn;},
    manual:(value=true)=>{manual=value;},pending:(value:boolean)=>{pending=value;},
    start:(node=record.node_id)=>backend.reconcilePendingCompacts(node),
  };
}

test('reconnect observer retries pending durable compact, deduplicates concurrent starts and reconciles the exact receipt once',{timeout:5000},async t=>{
  const f=fixture(t);let first!:(value:RemoteCompactObservation)=>void;
  f.observe(async()=>f.read()===1?new Promise(resolve=>{first=resolve;}):{state:'completed',receipt:f.receipt});
  f.start();f.start();f.start();
  assert.equal(f.read(),1);assert.equal(f.backend.compactReconciliations.size,1);
  first({state:'pending'});await nextTurn();
  f.start();assert.equal(f.read(),1,'another reconnect does not create a second poller');
  await f.drain();
  assert.equal(f.read(),2);assert.deepEqual(f.reconciled,[{id:f.record.session_id,receipt:f.receipt,hash:f.record.lease_sha256}]);
  assert.equal(f.backend.compactReconciliations.size,0);
  f.start();await f.drain();assert.equal(f.read(),2,'a completed record is no longer polled');
});

test('a live compact retains its existing observer and startup reconciliation does not duplicate it',async t=>{
  const f=fixture(t);f.backend.sessions.live.set(f.record.session_id,{status:'running'});
  f.start();await f.drain();assert.equal(f.read(),0);assert.equal(f.reconciled.length,0);
  f.backend.sessions.live.delete(f.record.session_id);
  f.observe(async()=>({state:'completed',receipt:f.receipt}));
  f.start();await f.drain();assert.equal(f.read(),1);assert.equal(f.reconciled.length,1);
});

for(const code of ['NODE_CONFIG_CHANGED','AUTH_REQUIRED','NODE_AUTO_CONNECT_DISABLED','SCOPE_DENIED'])
test('observer rejects '+code+' without reconciliation, launch or repeat polling',async t=>{
  const f=fixture(t);f.observe(async()=>{throw new CrossnodeError(code,'Synthetic ownership check refusal');});
  f.start();await f.drain();assert.equal(f.read(),1);assert.equal(f.reconciled.length,0);
});

test('wrong node and local startup triggers do not read another node owned compact',async t=>{
  const f=fixture(t);f.start('unrelated-node');f.start('local');await f.drain();
  assert.equal(f.read(),0);assert.equal(f.reconciled.length,0);
});

test('manual disconnect before polling prevents automatic observation',async t=>{
  const f=fixture(t);f.manual();f.start();f.start();await f.drain();
  assert.equal(f.read(),0);assert.equal(f.reconciled.length,0);
});

test('manual disconnect while awaiting completion stops the next poll without stopping or launching the job',{timeout:5000},async t=>{
  const f=fixture(t);f.start();assert.equal(f.read(),1);await nextTurn();f.manual();
  await f.drain();assert.equal(f.read(),1);assert.equal(f.reconciled.length,0);
});

test('shutdown aborts the pending observer wait without a second probe or job cancellation',{timeout:5000},async t=>{
  const f=fixture(t);f.start();assert.equal(f.read(),1);await nextTurn();
  f.backend.closing=true;f.backend.shutdownAbort.abort();await f.drain();
  assert.equal(f.read(),1);assert.equal(f.reconciled.length,0);assert.equal(f.backend.compactReconciliations.size,0);
  f.start();await f.drain();assert.equal(f.read(),1);
});

for(const state of ['failed','cancelled','unknown'] as const)
test('terminal '+state+' observation never manufactures a completed receipt and settles pending job',async t=>{
  const f=fixture(t);f.observe(async()=>({state}));f.start();await f.drain();
  assert.equal(f.read(),1);assert.equal(f.reconciled.length,0);
  assert.deepEqual(f.settledObservations,[{id:f.record.session_id,state}]);
  f.start();await f.drain();
  assert.equal(f.read(),1,'a settled terminal observation is no longer polled');
});

test('manual node disconnect awaits owned runtime cancellation before disabling the SSH connection',async()=>{
  const backend=Object.create(Backend.prototype) as any,order:string[]=[];
  let finish!:()=>void;
  backend.agentDiscovery={cancelNode:(node:string)=>{assert.equal(node,'remote');order.push('cancel-discovery');}};
  backend.sessions={conversationRuntimes:{closeNode:async(node:string)=>{
    assert.equal(node,'remote');order.push('close-owned-runtime');await new Promise<void>(resolve=>{finish=resolve;});
  }}};
  backend.nodeConnections={disconnect:async(node:string)=>{assert.equal(node,'remote');order.push('disable-connection');return {disconnected:true};}};
  const request=backend.dispatch('nodes.disconnect',{node_id:'remote'});
  await nextTurn();assert.deepEqual(order,['cancel-discovery','close-owned-runtime']);
  finish();assert.deepEqual(await request,{disconnected:true});
  assert.deepEqual(order,['cancel-discovery','close-owned-runtime','disable-connection']);
});

test('manual node disconnect does not disable transport when owned runtime cancellation fails',async()=>{
  const backend=Object.create(Backend.prototype) as any,order:string[]=[];
  backend.agentDiscovery={cancelNode:()=>order.push('cancel-discovery')};
  backend.sessions={conversationRuntimes:{closeNode:async()=>{order.push('close-owned-runtime');throw Error('Stop unconfirmed');}}};
  backend.nodeConnections={disconnect:async()=>{order.push('disable-connection');}};
  await assert.rejects(backend.dispatch('nodes.disconnect',{node_id:'remote'}),/Stop unconfirmed/);
  assert.deepEqual(order,['cancel-discovery','close-owned-runtime']);
});
