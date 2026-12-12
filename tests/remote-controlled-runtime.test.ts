import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {ClientChannel} from 'ssh2';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {openRemoteDurableRuntime,type RemoteDurableRuntimeRecord,type RemoteDurableRuntimeOptions} from '../packages/coordinator/src/remote-durable-runtime.ts';
import {closeRemoteControlClients,remoteControlIdentity,supportsRemoteControl,verifyAvailableRemoteBundle} from '../packages/coordinator/src/remote-controlled-runtime.ts';
import {nodeRuntimeHash,nodeSchema,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {RemoteRuntimeFileError} from '../packages/coordinator/src/remote-runtime-files.ts';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';

const version='1'.repeat(64),root='/home/dev/crossnode';
const capabilities=['inspect','start','attach','stage','commit','discard','request_stop','owner','unsubscribe','write','remove'];

test('a legacy controller memory refusal is reported once instead of entering the removed resource wait loop',async t=>{
 const f=fixture(t,r=>{if(r.meta.method!=='start_checked')return false;r.channel.fail(r.meta.id,'MEMORY_PRESSURE');return true;},[...capabilities,'start_checked','memory_budget']);
 await assert.rejects(openRemoteDurableRuntime(f.options(f.record(),{bootstrap:'fixture-bootstrap'})),{code:'MEMORY_PRESSURE'});
 assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('request_stop').length,0);
});

for(const status of ['busy','unknown'])test('idle retirement '+status+' preserves observation and never escalates to stop',async t=>{
 const f=fixture(t,r=>{if(r.meta.method!=='request_idle_stop')return false;r.channel.reply(r.meta.id,{status});return true;},[...capabilities,'idle_retirement','request_idle_stop']);
 const transport=await openRemoteDurableRuntime(f.options());await until(()=>f.calls('attach').length===1);
 assert.equal(await transport.closeIfIdle!({session_id:'turn',native_session_id:'native'}),false);
 assert.equal(f.calls('request_idle_stop').length,1);
 assert.equal(f.calls('request_stop').length,0);
 await transport.remove('turn.token');assert.equal(f.calls('remove').length,1);
});

test('idle retirement requires worker acknowledgement and independent provider absence',async t=>{
 let verified=0;
 const f=fixture(t,r=>{if(r.meta.method!=='request_idle_stop')return false;r.channel.reply(r.meta.id,{status:'stopped'});return true;},[...capabilities,'idle_retirement','request_idle_stop']);
 const transport=await openRemoteDurableRuntime(f.options(f.record(),{verifyStopped:async()=>{verified++;return{stopped:true};}}));
 await until(()=>f.calls('attach').length===1);
 assert.equal(await transport.closeIfIdle!({session_id:'turn',native_session_id:'native'}),true);
 assert.equal(verified,1);assert.equal(f.calls('request_stop').length,0);
 assert.equal(await transport.closeIfIdle!({session_id:'turn',native_session_id:'native'}),false);
});
type Request=ControlFrame&{channel:Channel};
class Channel extends Duplex {
  stderr=new PassThrough();decoder=new ControlFrameDecoder();
  private handle:(frame:ControlFrame,channel:Channel)=>void;
  constructor(handle:(frame:ControlFrame,channel:Channel)=>void){super();this.handle=handle;}
  _read(){}
  _write(bytes:Buffer,_encoding:BufferEncoding,callback:(error?:Error|null)=>void){
    try{for(const frame of this.decoder.push(bytes))this.handle(frame,this);callback();}
    catch(error){callback(error as Error);}
  }
  reply(id:string,result:unknown){if(!this.destroyed)this.push(encodeControlFrame({type:'response',id,ok:true,result}));}
  fail(id:string,code:string){if(!this.destroyed)this.push(encodeControlFrame({type:'response',id,ok:false,error:{code,message:'Untrusted remote detail'}}));}
  send(subscription:string,lines:string[]){if(!this.destroyed)this.push(Buffer.concat(lines.map(line=>encodeControlFrame({type:'event',subscription,event:'data'},Buffer.from(line)))));}
  close(){this.destroy();}
}
async function until(check:()=>boolean){for(let i=0;i<400;i++){if(check())return;await delay(5);}throw Error('Controlled runtime fixture timed out.');}
function journal(record:RemoteDurableRuntimeRecord,frame:Record<string,unknown>,seq=1,previous=0){
  let offset=previous,line='';
  while(true){line=JSON.stringify({version:1,lease_sha256:record.lease_sha256,seq,offset,frame});const next=previous+Buffer.byteLength(line)+1;if(next===offset)return line+'\n';offset=next;}
}
function fixture(t:TestContext,handle?:(request:Request)=>boolean,advertised=capabilities){
  let config={id:'cloud',remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:root};
  let daemonBinding:string|undefined;
  let daemonUid=1000;const helloFailures:string[]=[];
  const channels:Channel[]=[],requests:Request[]=[],forwards:Array<{closed:boolean;remotePort:number;disconnect:()=>void}>=[],aborts:AbortController[]=[];
  const record=(name='a'):RemoteDurableRuntimeRecord=>({node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'project-'+name,
    runtime_directory:root+'/runtime-'+name,lease_sha256:name.repeat(64),runner:root+'/runtime-bundles/old/crossnode-persistent-session.mjs',
    mcpScript:root+'/runtime-bundles/old/crossnode-mcp.mjs',control_script:root+'/runtime-bundles/new/crossnode-control.mjs',control_version:version});
  const nodes={config:()=>config,ensureConnected:async()=>{},
    exec:async(_id:string,command:string,options?:{transport?:string})=>{
      assert.match(command,/--connect/);assert.doesNotMatch(command,/control_lease|secret-token/);
      assert.equal(options?.transport,'controller','the shared control service must use the reserved control transport');
      const channel=new Channel((frame,connection)=>{
        const request={...frame,channel:connection};requests.push(request);
        queueMicrotask(()=>{
          if(connection.destroyed)return;
          if(frame.meta.method==='hello'){
            const failure=helloFailures.shift();if(failure){connection.fail(frame.meta.id,failure);return;}
            connection.reply(frame.meta.id,{protocol:1,root,version,binding:daemonBinding??nodeRuntimeHash(config as any),uid:daemonUid,epoch:'fixture-epoch',capabilities:advertised});return;
          }
          if(handle?.(request))return;
          const method=frame.meta.method;
          if(method==='inspect')connection.reply(frame.meta.id,{existing:false});
          else if(method==='start')connection.reply(frame.meta.id,{spawned:true});
          else if(method==='start_checked')connection.reply(frame.meta.id,{status:'spawned',spawned:true});
          else if(method==='attach')connection.reply(frame.meta.id,{attached:true});
          else if(method==='owner')connection.reply(frame.meta.id,{owner:{lease_sha256:frame.meta.params.record.lease_sha256,state:'closed'},alive:false});
          else if(frame.meta.type==='finish')connection.reply(frame.meta.id,{stage_id:'stage-'+frame.meta.id});
          else if(['commit','discard','request_stop','unsubscribe','write','remove'].includes(method))connection.reply(frame.meta.id,{ok:true});
        });
      });channels.push(channel);return channel as unknown as ClientChannel;
    },
    forward:async(_id:string,_localPort:number,_requestedPort:number,options?:{on_disconnect?:(reason:unknown)=>void})=>{
      const state={closed:false,remotePort:23000+forwards.length,disconnect:()=>options?.on_disconnect?.({source:'ssh_connection',level:'client-socket'})};forwards.push(state);
      return{remotePort:state.remotePort,close:async()=>{state.closed=true;}};
    },
    sftp:()=>{throw Error('Unified control must not start SFTP');},
  } as unknown as Nodes;
  const options=(owned=record(),extra:Partial<RemoteDurableRuntimeOptions>={})=>{
    const abort=new AbortController();aborts.push(abort);
    return {nodes,record:owned,signal:abort.signal,onFrame:()=>{},...extra};
  };
  const calls=(method:string)=>requests.filter(r=>r.meta.method===method);
  const attached=(name='a')=>calls('attach').findLast(r=>r.meta.params.record.runtime_directory===root+'/runtime-'+name)!;
  t.after(async()=>{for(const abort of aborts)abort.abort();await delay(10);closeRemoteControlClients(nodes);await delay(10);});
  return{nodes,record,options,calls,attached,requests,channels,forwards,aborts,
    bindDaemonTo:(binding:string)=>{daemonBinding=binding;},
    setDaemonUid:(uid:number)=>{daemonUid=uid;},failNextHellos:(...codes:string[])=>{helloFailures.push(...codes);},
    changeNode:(patch:Partial<typeof config>={remote_root:'/another-root'})=>{config={...config,...patch};}};
}

test('verified stop returns a bounded context receipt even when observation has not consumed its anchor',async t=>{
  const context={version:1,lease_sha256:'a'.repeat(64),command_id:'turn',native_session_id:'native-confirmed',
    message_id:'user-confirmed',prompt_sha256:'sha256:'+'b'.repeat(64),anchor_seq:9};
  const f=fixture(t,r=>{if(r.meta.method!=='owner')return false;
    r.channel.reply(r.meta.id,{owner:{lease_sha256:context.lease_sha256,state:'closed',context},alive:false});return true;});
  let verified=0;
  const transport=await openRemoteDurableRuntime(f.options(f.record(),{verifyStopped:async()=>{verified++;return{stopped:true};}}));
  await until(()=>f.calls('attach').length===1);
  const stopped=await transport.close();
  assert.deepEqual(stopped,{context});assert.equal(verified,1);
  assert.deepEqual(transport.cursor(),{seq:0,offset:0},'the receipt must not skip unobserved journal content');
  assert.equal(f.calls('attach').length,1,'stop does not reattach a large journal');
  assert.equal(f.calls('request_stop').length,1);
  assert.equal(f.calls('start').length,0);
});

test('legacy and malformed owner context never fabricate retained context',async t=>{
  for(const context of [undefined,{version:1},{version:1,lease_sha256:'b'.repeat(64),command_id:'turn',
    native_session_id:'other',message_id:'user',prompt_sha256:'sha256:'+'c'.repeat(64),anchor_seq:1}]) {
    await t.test(context===undefined?'legacy':context.lease_sha256?'wrong-lease':'invalid',async sub=>{
      const f=fixture(sub,r=>{if(r.meta.method!=='owner')return false;
        r.channel.reply(r.meta.id,{owner:{lease_sha256:'a'.repeat(64),state:'closed',context},alive:false});return true;});
      const transport=await openRemoteDurableRuntime(f.options(f.record(),{verifyStopped:async()=>({stopped:true})}));
      await until(()=>f.calls('attach').length===1);
      assert.equal(await transport.close(),undefined);
    });
  }
});

test('a context receipt cannot replace proof that the provider actually stopped',async t=>{
  const context={version:1,lease_sha256:'a'.repeat(64),command_id:'turn',native_session_id:'native-confirmed',
    message_id:'user-confirmed',prompt_sha256:'sha256:'+'b'.repeat(64),anchor_seq:9};
  const f=fixture(t,r=>{if(r.meta.method!=='owner')return false;
    r.channel.reply(r.meta.id,{owner:{lease_sha256:context.lease_sha256,state:'closed',context},alive:false});return true;});
  const transport=await openRemoteDurableRuntime(f.options(f.record(),{verifyStopped:async()=>({stopped:false})}));
  await until(()=>f.calls('attach').length===1);
  await assert.rejects(transport.close(),{code:'RUNTIME_TERMINATION_UNCONFIRMED'});
});

test('checked fresh startup removes the inspect round trip and retains measured start and attach',async t=>{
  const f=fixture(t,undefined,[...capabilities,'start_checked']),timings:string[]=[];
  let proof=0;
  await openRemoteDurableRuntime(f.options(f.record(),{bootstrap:'fixture-bootstrap',onTiming:value=>timings.push(value.method),verifyStopped:async()=>{proof++;return{stopped:true};}}));
  await until(()=>f.calls('attach').length===1);
  assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('inspect').length,0);assert.equal(f.calls('start').length,0);
  assert.equal(proof,0);assert.ok(timings.includes('start_checked'));assert.ok(timings.includes('attach'));
});

test('control attachment reports catch-up only for validated markers and preserves the committed cursor',async t=>{
  const f=fixture(t),owned=f.record(),states:Array<[boolean,boolean|undefined]>=[],frames:unknown[]=[];
  const transport=await openRemoteDurableRuntime(f.options(owned,{onFrame:frame=>frames.push(frame),onConnection:(online,synchronized)=>states.push([online,synchronized])}));
  await until(()=>f.calls('attach').length===1);const a=f.attached();
  assert.deepEqual(states,[[true,undefined]],'attach acknowledgement alone proves no backlog');
  a.channel.send(a.meta.params.subscription,[JSON.stringify({durable_heartbeat:1,lease_sha256:owned.lease_sha256})+'\n']);
  assert.deepEqual(states,[[true,undefined]],'legacy heartbeat proves liveness only');
  const line=journal(owned,{type:'event',text:'saved output'}),last=JSON.parse(line);
  a.channel.send(a.meta.params.subscription,[JSON.stringify({durable_heartbeat:1,lease_sha256:owned.lease_sha256,cursor:{seq:0,offset:0},caught_up:false})+'\n',line,
    JSON.stringify({durable_heartbeat:1,lease_sha256:owned.lease_sha256,cursor:{seq:last.seq,offset:last.offset},caught_up:true})+'\n']);
  await until(()=>states.length===3);
  assert.deepEqual(states,[[true,undefined],[true,false],[true,true]]);assert.equal(frames.length,1);
  assert.deepEqual(transport.cursor(),{seq:last.seq,offset:last.offset});
});

test('a forged heartbeat cursor cannot advance journal state or declare synchronization complete',async t=>{
  const f=fixture(t),errors:Error[]=[],states:Array<[boolean,boolean|undefined]>=[];
  const owned=f.record(),transport=await openRemoteDurableRuntime(f.options(owned,{onTerminal:error=>errors.push(error),onConnection:(online,synchronized)=>states.push([online,synchronized])}));
  await until(()=>f.calls('attach').length===1);const a=f.attached();
  a.channel.send(a.meta.params.subscription,[JSON.stringify({durable_heartbeat:1,lease_sha256:owned.lease_sha256,cursor:{seq:1,offset:100},caught_up:true})+'\n']);
  await until(()=>errors.length===1);
  assert.match(errors[0].message,/heartbeat cursor/);assert.deepEqual(transport.cursor(),{seq:0,offset:0});
  assert.deepEqual(states,[[true,undefined]]);assert.equal(f.calls('start').length,0);
});

test('a lost data tunnel rebinds tools while an intact control connection stays visibly online',async t=>{
  const f=fixture(t),states:boolean[]=[];
  await openRemoteDurableRuntime(f.options(f.record(),{hostPort:4200,onConnection:online=>states.push(online)}));
  await until(()=>f.calls('attach').length===1);f.forwards[0].disconnect();
  await until(()=>f.calls('attach').length===2);
  assert.equal(f.channels.length,1);assert.equal(f.forwards.length,2);assert.equal(f.forwards[0].closed,true);
  assert.ok(states.every(Boolean),'a data route failure is not a cloud control disconnect');
  assert.equal(f.calls('start').length,0);assert.equal(f.calls('request_stop').length,0);
});

test('foreground interest wakes one backing-off observer, without starting or resending a turn',async t=>{
  const f=fixture(t),record=f.record();
  const transport=await openRemoteDurableRuntime(f.options(record,{hostPort:4200}));
  await until(()=>f.calls('attach').length===1);
  assert.equal(transport.wakeObserver?.(),false);
  f.forwards[0].disconnect();
  await until(()=>f.calls('attach').length===2);
  f.forwards[1].disconnect();
  await until(()=>transport.wakeObserver?.()===true);
  assert.equal(transport.wakeObserver?.(),false);
  await until(()=>f.calls('attach').length===3);
  assert.equal(f.calls('attach')[2].meta.params.record.lease_sha256,record.lease_sha256);
  assert.deepEqual(f.calls('attach')[2].meta.params.cursor,{seq:0,offset:0});
  for(const method of ['start','start_checked','stage','commit','request_stop'])
    assert.equal(f.calls(method).length,0);
});

test('new conversations verify components over a matching connected controller and reject out-of-scope locations',async t=>{
  let directory=root;
  const f=fixture(t,r=>{if(r.meta.method!=='verify_bundle')return false;r.channel.reply(r.meta.id,{directory});return true;},[...capabilities,'verify_bundle']);
  const request={roots:[root],hashes:{'crossnode-control-service.mjs':version},sizes:{'crossnode-control-service.mjs':1}};
  assert.equal(await verifyAvailableRemoteBundle(f.nodes,'cloud',request,new AbortController().signal),undefined);
  assert.equal(f.channels.length,0);
  await openRemoteDurableRuntime(f.options());await until(()=>f.calls('attach').length===1);
  assert.deepEqual(await verifyAvailableRemoteBundle(f.nodes,'cloud',request,new AbortController().signal),{directory:root});
  assert.equal(f.channels.length,1);assert.equal(f.calls('hello').length,1);
  assert.equal(await verifyAvailableRemoteBundle(f.nodes,'cloud',{...request,hashes:{'crossnode-control-service.mjs':'2'.repeat(64)}},new AbortController().signal),undefined);
  assert.equal(f.calls('verify_bundle').length,1);
  directory='/unrelated/code';
  await assert.rejects(verifyAvailableRemoteBundle(f.nodes,'cloud',request,new AbortController().signal),{code:'REMOTE_CONTROL_PROTOCOL_ERROR'});
});

test('component verification cannot accept a reply after node identity changes',async t=>{
  const f=fixture(t,r=>{if(r.meta.method!=='verify_bundle')return false;f.changeNode();r.channel.reply(r.meta.id,{directory:root});return true;},[...capabilities,'verify_bundle']);
  await openRemoteDurableRuntime(f.options());await until(()=>f.calls('attach').length===1);
  await assert.rejects(verifyAvailableRemoteBundle(f.nodes,'cloud',{roots:[root],hashes:{'crossnode-control-service.mjs':version},sizes:{}},new AbortController().signal),{code:'NODE_CONFIG_CHANGED'});
});

test('two conversations in one project reuse only the tool tunnel and keep independent journals and stop ownership',async t=>{
  const f=fixture(t),a=f.record('a'),b={...f.record('b'),project_id:a.project_id};
  const framesA:string[]=[],framesB:string[]=[];
  const [first,second]=await Promise.all([
    openRemoteDurableRuntime(f.options(a,{hostPort:4200,onFrame:frame=>framesA.push(String(frame.text))})),
    openRemoteDurableRuntime(f.options(b,{hostPort:4200,onFrame:frame=>framesB.push(String(frame.text))})),
  ]);
  await until(()=>f.calls('attach').length===2);
  assert.equal(f.forwards.length,1);assert.equal(f.channels.length,1);
  const attachedA=f.attached('a'),attachedB=f.attached('b');
  assert.notEqual(attachedA.meta.params.subscription,attachedB.meta.params.subscription);
  assert.equal(attachedA.meta.params.endpoint,attachedB.meta.params.endpoint);
  attachedA.channel.send(attachedA.meta.params.subscription,[journal(a,{type:'message',text:'only a'})]);
  attachedB.channel.send(attachedB.meta.params.subscription,[journal(b,{type:'message',text:'only b'})]);
  await until(()=>framesA.length===1&&framesB.length===1);
  assert.deepEqual(framesA,['only a']);assert.deepEqual(framesB,['only b']);
  await first.close();assert.equal(f.forwards[0].closed,false);
  assert.deepEqual(f.calls('request_stop').map(r=>r.meta.params.record.lease_sha256),[a.lease_sha256]);
  assert.equal(f.channels[0].destroyed,false);
  await second.close();assert.equal(f.forwards[0].closed,true);
});

test('checked startup preserves the independent prior-owner proof and exact bootstrap hash',async t=>{
  const digest='d'.repeat(64);let proof=0;
  const f=fixture(t,r=>{
    if(r.meta.method==='start_checked'){r.channel.reply(r.meta.id,{status:'needs_verification',bootstrap_sha256:digest});return true;}
    if(r.meta.method==='start')assert.equal(proof,1,'stop verification must precede replacement');
    return false;
  },[...capabilities,'start_checked']);
  await openRemoteDurableRuntime(f.options(f.record(),{bootstrap:'fixture-bootstrap',verifyStopped:async()=>{proof++;return{stopped:true};}}));
  await until(()=>f.calls('attach').length===1);
  assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('inspect').length,0);assert.equal(f.calls('start').length,1);
  assert.equal(f.calls('start')[0].meta.params.expected_bootstrap_sha256,digest);assert.equal(f.calls('start')[0].meta.params.prior_stopped,true);
});

test('checked startup cannot replace an unresolved prior owner',async t=>{
  const f=fixture(t,r=>{if(r.meta.method!=='start_checked')return false;r.channel.reply(r.meta.id,{status:'needs_verification',bootstrap_sha256:'d'.repeat(64)});return true;},[...capabilities,'start_checked']);
  await assert.rejects(openRemoteDurableRuntime(f.options(f.record(),{hostPort:12345,bootstrap:'fixture-bootstrap',verifyStopped:async()=>({stopped:false})})),{code:'RUNTIME_RECOVERY_PENDING'});
  assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('start').length,0);assert.equal(f.calls('attach').length,0);assert.ok(f.forwards.every(x=>x.closed));
});

test('old control services retain inspect then start without attempting an unsupported capability',async t=>{
  const f=fixture(t);
  await openRemoteDurableRuntime(f.options(f.record(),{bootstrap:'fixture-bootstrap'}));
  await until(()=>f.calls('attach').length===1);
  assert.equal(f.calls('start_checked').length,0);
  assert.deepEqual(f.requests.filter(r=>['inspect','start','attach'].includes(r.meta.method)).map(r=>r.meta.method),['inspect','start','attach']);
});

test('an ambiguous checked start only reconnects to observation and never falls back to another start',async t=>{
  const f=fixture(t,r=>{if(r.meta.method!=='start_checked')return false;r.channel.close();return true;},[...capabilities,'start_checked']);
  const owned=f.record(),frames:unknown[]=[];
  await openRemoteDurableRuntime(f.options(owned,{bootstrap:'fixture-bootstrap',onFrame:frame=>frames.push(frame)}));
  await until(()=>f.calls('attach').length===1);
  assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('inspect').length,0);assert.equal(f.calls('start').length,0);assert.equal(f.channels.length,2);
  const a=f.attached();assert.deepEqual(a.meta.params.record,owned);a.channel.send(a.meta.params.subscription,[journal(owned,{type:'crossnode.runtime.ready'})]);
  await until(()=>frames.length===1);assert.equal(f.calls('request_stop').length,0);
});

test('proxy and controller bootstrap failures reconnect observation without replaying a start or turn',async t=>{
  const f=fixture(t,undefined,[...capabilities,'start_checked']),owned=f.record(),frames:unknown[]=[],terminals:Error[]=[];
  await openRemoteDurableRuntime(f.options(owned,{bootstrap:'fixture-bootstrap',expected_execution_uid:1000,onFrame:frame=>frames.push(frame),onTerminal:error=>terminals.push(error)}));
  await until(()=>f.calls('attach').length===1);
  const first=f.attached();first.channel.send(first.meta.params.subscription,[journal(owned,{type:'crossnode.runtime.ready'})]);await until(()=>frames.length===1);
  f.failNextHellos('CONTROL_PROXY_EXITED','CONTROL_START_FAILED','CONTROL_CONNECT_TIMEOUT');first.channel.close();
  for(let i=0;i<1000&&f.calls('attach').length<2;i++)await delay(5);
  assert.equal(f.calls('attach').length,2);assert.equal(f.calls('hello').length,5);
  assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('start').length,0);assert.equal(f.calls('stage').length,0);assert.equal(f.calls('commit').length,0);
  assert.deepEqual(terminals,[]);assert.equal(f.calls('attach')[1].meta.params.cursor.seq,1);
});

test('initial execution UID mismatch cannot start, attach or expose a project tool endpoint',async t=>{
  const f=fixture(t,undefined,[...capabilities,'start_checked']);f.setDaemonUid(0);
  await assert.rejects(openRemoteDurableRuntime(f.options(f.record(),{hostPort:12345,bootstrap:'fixture-bootstrap',expected_execution_uid:1000})),{code:'EXECUTION_USER_MISMATCH'});
  assert.equal(f.calls('start_checked').length,0);assert.equal(f.calls('start').length,0);assert.equal(f.calls('attach').length,0);assert.ok(f.forwards.every(forward=>forward.closed));
});

test('execution UID is rechecked on reconnect before attaching or renewing project tools',async t=>{
  const f=fixture(t),terminals:Error[]=[];
  await openRemoteDurableRuntime(f.options(f.record(),{hostPort:12345,expected_execution_uid:1000,onTerminal:error=>terminals.push(error)}));
  await until(()=>f.calls('attach').length===1);f.setDaemonUid(0);f.attached().channel.close();
  await until(()=>terminals.length===1);
  assert.equal((terminals[0] as any).code,'EXECUTION_USER_MISMATCH');assert.equal(f.calls('attach').length,1);assert.equal(f.calls('start').length,0);
  assert.equal(f.calls('request_stop').length,0);assert.ok(f.forwards.every(forward=>forward.closed));
});

test('checked start rejection and malformed response never fall back to legacy startup',async t=>{
  for(const malformed of [false,true]){
    const f=fixture(t,r=>{if(r.meta.method!=='start_checked')return false;malformed?r.channel.reply(r.meta.id,{status:'needs_verification',bootstrap_sha256:'invalid'}):r.channel.fail(r.meta.id,'RUNTIME_RECOVERY_PENDING');return true;},[...capabilities,'start_checked']);
    await assert.rejects(openRemoteDurableRuntime(f.options(f.record(),{bootstrap:'fixture-bootstrap'})),{code:malformed?'CONTROL_PROTOCOL_INVALID':'RUNTIME_RECOVERY_PENDING'});
    assert.equal(f.calls('start_checked').length,1);assert.equal(f.calls('inspect').length,0);assert.equal(f.calls('start').length,0);assert.equal(f.calls('attach').length,0);
  }
});

test('controlled startup refuses unresolved prior ownership before start or observation',async t=>{
  const f=fixture(t,r=>{if(r.meta.method!=='inspect')return false;r.channel.reply(r.meta.id,{existing:true,bootstrap_sha256:'old'});return true;});
  let proof=0;
  await assert.rejects(openRemoteDurableRuntime(f.options(f.record(),{hostPort:12345,bootstrap:'fixture-bootstrap',verifyStopped:async()=>{proof++;return{stopped:false};}})),{code:'RUNTIME_RECOVERY_PENDING'});
  assert.equal(proof,1);assert.equal(f.calls('start').length,0);assert.equal(f.calls('attach').length,0);
  assert.ok(f.forwards.every(x=>x.closed));
});

test('a lost start acknowledgement reconnects only to the original owned runtime',async t=>{
  const f=fixture(t,r=>{if(r.meta.method!=='start')return false;r.channel.close();return true;});
  const owned=f.record(),frames:unknown[]=[];
  const transport=await openRemoteDurableRuntime(f.options(owned,{bootstrap:'fixture-bootstrap',onFrame:frame=>frames.push(frame)}));
  await until(()=>f.calls('attach').length===1);
  assert.equal(f.calls('start').length,1);assert.equal(f.channels.length,2);assert.deepEqual(f.attached().meta.params.record,owned);
  const a=f.attached();a.channel.send(a.meta.params.subscription,[journal(owned,{type:'crossnode.runtime.ready'})]);
  await until(()=>frames.length===1);assert.equal(transport.cursor().seq,1);assert.equal(f.calls('request_stop').length,0);
});

test('cancellation during ambiguous start retains an owned handle for independent stop verification',async t=>{
  const abort=new AbortController();let checked=0;
  const f=fixture(t,r=>{if(r.meta.method!=='start')return false;abort.abort();return true;});f.aborts.push(abort);
  const owned=f.record();
  const transport=await openRemoteDurableRuntime(f.options(owned,{signal:abort.signal,bootstrap:'fixture-bootstrap',onTerminal:()=>{},verifyStopped:async()=>{checked++;return{stopped:true};}}));
  await transport.close();assert.equal(checked,1);assert.equal(f.calls('start').length,1);assert.equal(f.calls('attach').length,0);
  assert.deepEqual(f.calls('request_stop').map(r=>r.meta.params.record),[owned]);
});

test('readonly controlled attach retains old worker identity and never creates tools or a new command',async t=>{
  const f=fixture(t),owned=f.record(),frames:unknown[]=[],states:boolean[]=[];
  const transport=await openRemoteDurableRuntime(f.options(owned,{cursor:{seq:5,offset:700},onFrame:frame=>frames.push(frame),onConnection:state=>states.push(state)}));
  await until(()=>states.includes(true));
  assert.equal(f.forwards.length,0);assert.equal(f.calls('inspect').length,0);assert.equal(f.calls('start').length,0);
  assert.equal(f.calls('stage').length,0);assert.equal(f.calls('commit').length,0);
  const a=f.attached();assert.equal('endpoint'in a.meta.params,false);assert.equal(a.meta.params.record.runner,owned.runner);
  assert.deepEqual(a.meta.params.cursor,{seq:5,offset:700});
  const line=journal(owned,{type:'message',text:'中文🙂'},6,700);a.channel.send(a.meta.params.subscription,[line]);
  await until(()=>frames.length===1);assert.equal(transport.cursor().offset,JSON.parse(line).offset);
});

test('failed local projection never acknowledges or advances its durable journal cursor',async t=>{
  const f=fixture(t),owned=f.record(),errors:Error[]=[];
  const transport=await openRemoteDurableRuntime(f.options(owned,{onFrame:()=>{throw Error('Fixture projection failed');},onTerminal:error=>errors.push(error)}));
  await until(()=>f.calls('attach').length===1);const a=f.attached();
  a.channel.send(a.meta.params.subscription,[journal(owned,{type:'message'})]);
  await until(()=>errors.length===1);assert.match(errors[0].message,/projection failed/);assert.deepEqual(transport.cursor(),{seq:0,offset:0});
  assert.equal(f.calls('start').length,0);assert.equal(f.calls('commit').length,0);assert.equal(f.calls('request_stop').length,0);
});

test('a projection failure fences every later event in the same control packet',async t=>{
  const f=fixture(t),owned=f.record(),errors:Error[]=[],projected:unknown[]=[];let attempted=0;
  const transport=await openRemoteDurableRuntime(f.options(owned,{onFrame:frame=>{if(++attempted===1)throw Error('Fixture projection failed');projected.push(frame);},onTerminal:error=>errors.push(error)}));
  await until(()=>f.calls('attach').length===1);const a=f.attached();
  a.channel.send(a.meta.params.subscription,[journal(owned,{type:'failed'}),journal(owned,{type:'must-not-project'})]);
  await until(()=>errors.length===1);assert.equal(attempted,1);assert.deepEqual(projected,[]);assert.deepEqual(transport.cursor(),{seq:0,offset:0});
});

test('cancelling from the attach acknowledgement does not expose coalesced ready output',async t=>{
  const abort=new AbortController(),ownedFrames:unknown[]=[],ownedRecord={value:undefined as RemoteDurableRuntimeRecord|undefined};
  const f=fixture(t,r=>{
    if(r.meta.method!=='attach')return false;
    r.channel.push(Buffer.concat([encodeControlFrame({type:'response',id:r.meta.id,ok:true,result:{bound:true}}),
      encodeControlFrame({type:'event',subscription:r.meta.params.subscription,event:'data'},Buffer.from(journal(ownedRecord.value!,{type:'crossnode.runtime.ready'})))]));
    return true;
  });
  f.aborts.push(abort);ownedRecord.value=f.record();
  const transport=await openRemoteDurableRuntime(f.options(ownedRecord.value,{signal:abort.signal,hostPort:12345,onFrame:frame=>ownedFrames.push(frame),onConnection:connected=>{if(connected)abort.abort();}}));
  await until(()=>abort.signal.aborted);await delay(10);
  assert.deepEqual(ownedFrames,[]);assert.deepEqual(transport.cursor(),{seq:0,offset:0});assert.equal(f.calls('request_stop').length,0);
});

test('cancelling from a committed event stops later frames in the same control packet',async t=>{
  const f=fixture(t),owned=f.record(),abort=new AbortController(),frames:unknown[]=[];f.aborts.push(abort);
  const transport=await openRemoteDurableRuntime(f.options(owned,{signal:abort.signal,onFrame:frame=>{frames.push(frame);abort.abort();}}));
  await until(()=>f.calls('attach').length===1);const a=f.attached(),first=journal(owned,{type:'first'}),offset=JSON.parse(first).offset;
  a.channel.send(a.meta.params.subscription,[first,journal(owned,{type:'must-not-project'},2,offset)]);
  await delay(20);assert.deepEqual(frames,[{type:'first'}]);assert.deepEqual(transport.cursor(),{seq:1,offset});
  assert.equal(f.calls('request_stop').length,0);
});

test('closing one runtime only stops its own lease and preserves the shared client and second session',async t=>{
  const f=fixture(t),a=f.record('a'),b=f.record('b'),bFrames:unknown[]=[];
  const one=await openRemoteDurableRuntime(f.options(a,{hostPort:12345,verifyStopped:async()=>({stopped:true})}));
  const two=await openRemoteDurableRuntime(f.options(b,{hostPort:12345,onFrame:frame=>bFrames.push(frame)}));
  await until(()=>f.calls('attach').length===2);assert.equal(f.channels.length,1);
  await one.close();assert.equal(f.channels[0].destroyed,false);
  assert.deepEqual(f.calls('request_stop').map(r=>r.meta.params.record.lease_sha256),[a.lease_sha256]);
  assert.equal(f.forwards.filter(x=>x.closed).length,1);
  const sub=f.attached('b');sub.channel.send(sub.meta.params.subscription,[journal(b,{type:'still-running'})]);
  await until(()=>bFrames.length===1);assert.equal(two.cursor().seq,1);
});

const turnParts=[{name:'turn.token',bytes:Buffer.from('fixture')},{name:'turn.bridge.json',bytes:'{}'},{name:'turn.mcp.json',bytes:'{}'}];
test('small turns issue one negotiated request after the grant check, large and special turns still stage',async t=>{
 const timings:string[]=[];
 const f=fixture(t,r=>{
   if(r.meta.method!=='publish_turn')return false;
   r.channel.reply(r.meta.id,{committed:true});return true;
 },[...capabilities,'publish_turn']);
 const tr=await openRemoteDurableRuntime(f.options(f.record(),{onTiming:r=>timings.push(r.method)}));
 const command={name:'runtime-command.json',bytes:'中文🙂'};
 const order:string[]=[];
 const prepared=()=>order.push('prepared');
 const publish=()=>{assert.equal(f.calls('publish_turn').length,0);order.push('publish');};
 await assert.rejects(tr.prepareTurn(turnParts,command,()=>{throw Error('cancelled');},publish,true),{phase:'prepare'});
 await assert.rejects(tr.prepareTurn(turnParts,command,()=>{},()=>{throw Error('revoked');},true),{phase:'prepare'});
 await tr.prepareTurn(turnParts,command,prepared,publish,true);
 assert.deepEqual(order,['prepared','publish']);
 assert.equal(f.calls('stage').length,0);
 assert.equal(f.calls('publish_turn').length,1);
 const req=f.calls('publish_turn')[0];
 assert.equal(req.payload.toString(),'fixture{}{}中文🙂');
 assert.equal(req.meta.params.files[3].size,Buffer.byteLength(command.bytes));
 assert.ok(timings.includes('publish_turn'));
 await tr.prepareTurn(turnParts,{...command,bytes:'x'.repeat(262144)},()=>{},()=>{},true);
 await tr.prepareTurn(turnParts,command,()=>{},()=>{},false);
 assert.equal(f.calls('stage').length,2);
 assert.equal(f.calls('commit').length,2);
 assert.equal(f.calls('publish_turn').length,1);
});

test('negotiated publication removes one serial response wait under simulated latency',async t=>{
 const f=fixture(t,r=>{
   const {id,method,type}=r.meta;
   const result = type==='finish' ? {stage_id:'pending-'+id}
     : method==='commit' || method==='publish_turn' ? {committed:true} : undefined;
   if(!result)return false;
   setTimeout(()=>r.channel.reply(id,result),100);
   return true;
 },[...capabilities,'publish_turn']);
 const tr=await openRemoteDurableRuntime(f.options());
 await until(()=>f.calls('attach').length===1);
 const durations:number[]=[];
 for(const opt of [false,true,false,true]){
   const start=performance.now();
   await tr.prepareTurn(turnParts,{name:'runtime-command.json',bytes:'small'},()=>{},()=>{},opt);
   durations.push(Math.round(performance.now()-start));
 }
 assert.equal(f.calls('stage').length,2);
 assert.equal(f.calls('commit').length,2);
 assert.equal(f.calls('publish_turn').length,2);
 t.diagnostic('simulated 100 ms per response, staged / single / staged / single (ms): '+durations.join(' / '));
});

for (const reply of ['rejected','lost','duplicate','invalid']) test('single publication '+reply+' never replays or falls back',async t=>{
 const f=fixture(t,r=>{
   if (r.meta.method!=='publish_turn') return false;
   if (reply==='lost') r.channel.close();
   else if (reply==='invalid') r.channel.reply(r.meta.id,{});
   else r.channel.push(encodeControlFrame({type:'response',id:r.meta.id,ok:false,
     error:{phase:'publish_turn',code:reply==='duplicate'?'IDEMPOTENCY_CONFLICT':'BUSY'}}));
   return true;
 },[...capabilities,'publish_turn']);
 const tr=await openRemoteDurableRuntime(f.options());
 let attempts=0;
 await assert.rejects(tr.prepareTurn(turnParts,{name:'runtime-command.json',bytes:'{}'},()=>{},()=>{attempts++;},true),
   {phase:reply==='rejected'?'prepare':'publish'});
 assert.equal(attempts,1);
 assert.equal(f.calls('publish_turn').length,1);
 for (const method of ['stage','commit','start']) assert.equal(f.calls(method).length,0);
});

test('lost commit acknowledgement remains publish-unknown and observation reconnect does not restage or relaunch',async t=>{
  const f=fixture(t,r=>{if(r.meta.method!=='commit')return false;r.channel.close();return true;}),owned=f.record(),frames:unknown[]=[];
  const transport=await openRemoteDurableRuntime(f.options(owned,{onFrame:frame=>frames.push(frame)}));
  await until(()=>f.calls('attach').length===1);let prepared=0,published=0;
  await assert.rejects(transport.prepareTurn([{name:'turn.token',bytes:'secret-token'},{name:'turn.bridge.json',bytes:'{}'},{name:'turn.mcp.json',bytes:'{}'}],
    {name:'runtime-command.json',bytes:'original-command'},()=>{prepared++;},()=>{published++;},true),error=>error instanceof RemoteRuntimeFileError&&error.phase==='publish');
  await until(()=>f.calls('attach').length===2);
  assert.equal(prepared,1);assert.equal(published,1);assert.equal(f.calls('stage').length,1);assert.equal(f.calls('commit').length,1);assert.equal(f.calls('start').length,0);
  const sub=f.calls('attach').at(-1)!;sub.channel.send(sub.meta.params.subscription,[journal(owned,{type:'crossnode.runtime.event',id:'turn',event:{type:'result',session_id:'native-original'}})]);
  await until(()=>frames.length===1);assert.equal(f.calls('request_stop').length,0);assert.equal(f.calls('stage').length,1);
});

test('conversation dispatch resolves from the original controlled journal after a lost commit reply',async t=>{
  let attachCount=0;
  const f=fixture(t,r=>{
    if(r.meta.method==='commit'){r.channel.close();return true;}
    if(r.meta.method!=='attach')return false;
    const owned=r.meta.params.record as RemoteDurableRuntimeRecord,subscription=r.meta.params.subscription;
    r.channel.reply(r.meta.id,{bound:true});const ordinal=++attachCount;
    setImmediate(()=>{
      if(ordinal===1){r.channel.send(subscription,[journal(owned,{type:'crossnode.runtime.ready'})]);return;}
      let seq=1,offset=r.meta.params.cursor.offset;const lines:string[]=[];
      for(const frame of [{type:'crossnode.runtime.accepted',id:'turn-one'},
        {type:'crossnode.runtime.event',id:'turn-one',event:{type:'result',subtype:'success',session_id:'native-original',result:'completed'}},
        {type:'crossnode.runtime.done',id:'turn-one',status:'completed',reusable:true,model_started:true}]){
        const line=journal(owned,frame,++seq,offset);offset=JSON.parse(line).offset;lines.push(line);
      }
      r.channel.send(subscription,lines);
    });return true;
  });
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'controlled-dispatch-'));
  const pool=new ConversationRuntimes(f.nodes),internal=pool as any,frames:Record<string,any>[]=[];
  await fs.mkdir(path.join(directory,'capabilities'));await fs.writeFile(path.join(directory,'capabilities','grant.token'),'a'.repeat(64));
  internal.bundles={identity:async()=>version};pool.onDurableTurnRegistered=(_record,cursor)=>cursor;pool.onDurableFrame=(_id,_cursor,apply)=>apply();
  internal.start=async(entry:any)=>{
    const owned=f.record(),receive=internal.receiver(entry);
    const transport=await openRemoteDurableRuntime(f.options(owned,{onFrame:frame=>receive('stdout',Buffer.from(JSON.stringify(frame)+'\n')),
      onTerminal:error=>entry.active?.reject(error),verifyStopped:async()=>({stopped:true})}));
    return{...transport,durable:{record:owned,cursor:()=>transport.cursor()}};
  };
  t.after(async()=>{await pool.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('controlled-dispatch-'));await fs.rm(directory,{recursive:true});});
  const host={config:{state_dir:directory,workspace:{id:'project-a'}},shutdownHooks:new Set()};
  await pool.run({conversationId:'chat',args:{id:'turn-one',node_id:'cloud',provider:'claude',grant_id:'grant'},host,
    profile:{provider:'claude',runtime_hash:'fixture-profile',runtime:{},executable:'/fixture/cli'},directory:f.record().runtime_directory,
    prompt:'synthetic only',images:[],signal:new AbortController().signal,confirmedStop:()=>false,onDispatch:()=>{},
    collect:(_stream:string,bytes:Buffer)=>frames.push(JSON.parse(bytes.toString()))} as any);
  assert.equal(f.calls('stage').length,1);assert.equal(f.calls('commit').length,1);assert.equal(f.calls('start').length,0);
  assert.equal(f.calls('request_stop').length,0);assert.equal(attachCount,2);
  assert.equal(frames.filter(frame=>frame.type==='crossnode.exit'&&frame.exit_code===0).length,1);
});

test('changed node identity rejects publication without using the old shared connection',async t=>{
  const f=fixture(t),owned=f.record();const transport=await openRemoteDurableRuntime(f.options(owned));
  await until(()=>f.calls('attach').length===1);f.changeNode();
  await assert.rejects(transport.write('turn.token','secret-token'),{code:'NODE_CONFIG_CHANGED'});
  await assert.rejects(transport.prepareTurn([{name:'turn.token',bytes:'secret-token'},{name:'turn.bridge.json',bytes:'{}'},{name:'turn.mcp.json',bytes:'{}'}],
    {name:'runtime-command.json',bytes:'original-command'},()=>{},()=>{}),error=>error instanceof RemoteRuntimeFileError&&error.phase==='prepare');
  assert.equal(f.calls('stage').length,0);assert.equal(f.calls('write').length,0);
});

test('a changed remote Node executable cannot reuse a daemon still bound to the previous node configuration',async t=>{
  const f=fixture(t),original=f.record();
  await openRemoteDurableRuntime(f.options(original));await until(()=>f.calls('attach').length===1);
  f.bindDaemonTo(original.node_runtime_hash);f.changeNode({remote_node:'/opt/new-node/bin/node'});
  const changed=f.record();assert.notEqual(changed.node_runtime_hash,original.node_runtime_hash);
  await assert.rejects(openRemoteDurableRuntime(f.options(changed,{bootstrap:'fixture-bootstrap'})),{code:'REMOTE_CONTROL_UNSUPPORTED'});
  assert.equal(f.calls('hello').length,2,'changed configuration requires a new bound handshake');
  assert.equal(f.calls('attach').length,1,'the wrong daemon cannot attach the changed configuration');
  assert.equal(f.calls('inspect').length,0);assert.equal(f.calls('start').length,0);assert.equal(f.calls('stage').length,0);
  assert.equal(f.channels[0].destroyed,false,'rejecting a new binding must not kill the original observer');
  assert.equal(f.channels[1].destroyed,true);
});

test('canonical control identity binds the exact original bundle bytes',()=>{
  const bytes=Buffer.from([0x00,0xff,0xc3,0xa9,0x0a]),bundle=root+'/runtime-bundles/release';
  assert.equal(supportsRemoteControl(root,root+'/runtime-a',bytes),true);
  assert.equal(supportsRemoteControl(root,root+'/runtime-a',undefined),false);
  assert.equal(supportsRemoteControl(root,root+'/./runtime-a',bytes),false);
  assert.deepEqual(remoteControlIdentity(root,root+'/runtime-a',bundle,bytes),{
    control_script:bundle+'/crossnode-control-service.mjs',control_version:createHash('sha256').update(bytes).digest('hex'),
  });
  assert.deepEqual(remoteControlIdentity(root,root+'/runtime-a',bundle,undefined),{});
  assert.deepEqual(remoteControlIdentity(root,root+'/./runtime-a',bundle,bytes),{});
});

for(const legacyRoot of ['/home/dev//crossnode','/home/dev/./crossnode'])test('accepted legacy POSIX spelling retains its actual observer transport: '+legacyRoot,async t=>{
  const config=nodeSchema.parse({id:'cloud',name:'Legacy fixture',host:'fixture.invalid',username:'dev',remote_platform:'linux',
    host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:legacyRoot});
  assert.equal(config.remote_root,legacyRoot,'node loading must preserve existing persisted path spelling');
  const directory=legacyRoot+'/runtime-a',bundle=legacyRoot+'/runtime-bundles/old';
  const identity=remoteControlIdentity(config.remote_root,directory,bundle,Buffer.from('synthetic controller'));
  assert.deepEqual(identity,{});
  const owned:RemoteDurableRuntimeRecord={node_id:config.id,node_runtime_hash:nodeRuntimeHash(config),project_id:'project',
    runtime_directory:directory,lease_sha256:'a'.repeat(64),runner:bundle+'/crossnode-persistent-session.mjs',mcpScript:bundle+'/crossnode-mcp.mjs',...identity};
  const commands:string[]=[],frames:unknown[]=[],abort=new AbortController();let reader:Channel|undefined;
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async(_id:string,command:string)=>{
    commands.push(command);assert.match(command,/--observe/);assert.doesNotMatch(command,/--connect|crossnode-control-service/);
    assert.ok(command.includes(directory+'/runtime-bootstrap.json'),'the saved bootstrap spelling must not be rewritten');
    return reader=new Channel(()=>{throw Error('Readonly legacy observation must not submit control frames');});
  },forward:()=>{throw Error('Readonly legacy attach cannot grant tools');}} as unknown as Nodes;
  t.after(async()=>{abort.abort();await until(()=>!!reader?.destroyed);});
  const transport=await openRemoteDurableRuntime({nodes,record:owned,signal:abort.signal,onFrame:frame=>frames.push(frame)});
  await until(()=>!!reader);reader!.push(Buffer.from(journal(owned,{type:'saved-legacy-output'})));
  await until(()=>frames.length===1);assert.deepEqual(frames,[{type:'saved-legacy-output'}]);assert.equal(transport.cursor().seq,1);
  assert.equal(commands.length,1,'legacy attach must not probe, upgrade, or launch a daemon');
});
test('active idle retirement retries a deterministic stop denial once and emits a bounded diagnostic',async t=>{
  const f=fixture(t,r=>{
    if(r.meta.method!=='request_idle_stop')return false;
    r.channel.reply(r.meta.id,{status:'stopped'});return true;
  },[...capabilities,'idle_retirement','request_idle_stop']);
  const diagnostic={stage:'proc_cwd',errno:'EACCES',gid_match:false} as const;
  const signals:AbortSignal[]=[];
  const diagnostics:Array<{phase:string;code:string;diagnostic?:unknown}>=[];
  const transport=await openRemoteDurableRuntime(f.options(f.record(),{
    verifyStopped:async signal=>{signals.push(signal);return {stopped:false,reason:'REMOTE_RUNTIME_UNCONFIRMED',diagnostic};},
    onDiagnostic:value=>diagnostics.push(value),
  }));
  await until(()=>f.calls('attach').length===1);
  assert.equal(await transport.closeIfIdle!({session_id:'turn',native_session_id:'native'}),false);
  assert.equal(signals.length,2);
  assert.equal(signals[0],signals[1]);
  const reported=diagnostics.find(row=>row.phase==='verify_stopped');
  assert.equal(reported?.code,'REMOTE_RUNTIME_UNCONFIRMED');
  assert.deepEqual(reported?.diagnostic,diagnostic);
  assert.equal(f.calls('request_stop').length,0);
});
