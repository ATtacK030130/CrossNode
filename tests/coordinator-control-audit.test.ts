import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';
import {CrossnodeError} from '../packages/contracts/src/index.ts';
import type {ClientChannel} from 'ssh2';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {openRemoteDurableRuntime,type RemoteDurableRuntimeRecord,type RemoteDurableRuntimeOptions} from '../packages/coordinator/src/remote-durable-runtime.ts';
import {closeRemoteControlClients,remoteControlIdentity} from '../packages/coordinator/src/remote-controlled-runtime.ts';
import {nodeRuntimeHash,nodeSchema,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {RemoteRuntimeFileError} from '../packages/coordinator/src/remote-runtime-files.ts';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';

const version='1'.repeat(64),root='/home/dev/crossnode';
const capabilities=['inspect','start','attach','stage','commit','discard','request_stop','owner','unsubscribe','write','remove'];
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
function fixture(t:TestContext,handle?:(request:Request)=>boolean){
  let config={id:'cloud',remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:root};
  let daemonBinding:string|undefined;
  const channels:Channel[]=[],requests:Request[]=[],forwards:Array<{closed:boolean;remotePort:number}>=[],aborts:AbortController[]=[];
  const record=(name='a'):RemoteDurableRuntimeRecord=>({node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'project-'+name,
    runtime_directory:root+'/runtime-'+name,lease_sha256:name.repeat(64),runner:root+'/runtime-bundles/old/crossnode-persistent-session.mjs',
    mcpScript:root+'/runtime-bundles/old/crossnode-mcp.mjs',control_script:root+'/runtime-bundles/new/crossnode-control.mjs',control_version:version});
  const nodes={config:()=>config,ensureConnected:async()=>{},
    exec:async(_id:string,command:string)=>{
      assert.match(command,/--connect/);assert.doesNotMatch(command,/control_lease|secret-token/);
      const channel=new Channel((frame,connection)=>{
        const request={...frame,channel:connection};requests.push(request);
        queueMicrotask(()=>{
          if(connection.destroyed)return;
          if(frame.meta.method==='hello'){connection.reply(frame.meta.id,{protocol:1,root,version,binding:daemonBinding??nodeRuntimeHash(config as any),uid:1000,epoch:'fixture-epoch',capabilities});return;}
          if(handle?.(request))return;
          const method=frame.meta.method;
          if(method==='inspect')connection.reply(frame.meta.id,{existing:false});
          else if(method==='start')connection.reply(frame.meta.id,{spawned:true});
          else if(method==='attach')connection.reply(frame.meta.id,{attached:true});
          else if(method==='owner')connection.reply(frame.meta.id,{owner:{lease_sha256:frame.meta.params.record.lease_sha256,state:'closed'},alive:false});
          else if(frame.meta.type==='finish')connection.reply(frame.meta.id,{stage_id:'stage-'+frame.meta.id});
          else if(['commit','discard','request_stop','unsubscribe','write','remove'].includes(method))connection.reply(frame.meta.id,{ok:true});
        });
      });channels.push(channel);return channel as unknown as ClientChannel;
    },
    forward:async()=>{const state={closed:false,remotePort:23000+forwards.length};forwards.push(state);return{remotePort:state.remotePort,close:async()=>{state.closed=true;}};},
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
    changeNode:(patch:Partial<typeof config>={remote_root:'/another-root'})=>{config={...config,...patch};}};
}


test('proxy loss after staging never commits the stage on another connection',async t=>{
  let first:Channel|undefined;
  const f=fixture(t,r=>{
    if(r.meta.method==='stage')first=r.channel;
    if(r.meta.method==='commit'){
      assert.notStrictEqual(r.channel,first,'commit was dispatched on a replacement proxy');
      r.channel.fail(r.meta.id,'INVALID_REQUEST');return true;
    }
    return false;
  });
  const owned=f.record(),transport=await openRemoteDurableRuntime(f.options(owned));
  await until(()=>f.calls('attach').length===1);
  let published=0;
  await assert.rejects(transport.prepareTurn([{name:'turn.token',bytes:'token'},{name:'turn.bridge.json',bytes:'{}'},{name:'turn.mcp.json',bytes:'{}'}],
    {name:'runtime-command.json',bytes:'original-command'},()=>{},()=>{published++;first!.emit('close');}),e=>e instanceof RemoteRuntimeFileError&&e.phase==='prepare');
  assert.equal(published,1);assert.equal(f.calls('stage').length,1);assert.equal(f.calls('commit').length,0);
});

test('failed owned stop remains retryable after manual node close and reconnect',async t=>{
  let stopAllowed=false;
  const f=fixture(t,r=>{
    if(r.meta.method==='request_stop'&&!stopAllowed){r.channel.fail(r.meta.id,'RUNTIME_COMMAND_FAILED');return true;}
    return false;
  });
  const owned=f.record(),transport=await openRemoteDurableRuntime(f.options(owned,{verifyStopped:async()=>({stopped:true})}));
  await until(()=>f.calls('attach').length===1);
  const pool=new ConversationRuntimes(f.nodes),entry={key:'audit-chat',directory:owned.runtime_directory,node:'cloud',alive:true,preparing:false,transport,
    readyReject(){},shutdown:async()=>{},host:{shutdownHooks:new Set()},lastSessionId:'audit-session',provider:'claude'};
  (pool as any).entries.set(entry.key,entry);
  t.after(()=>pool.close());
  await pool.closeNode('cloud');
  assert.equal((pool as any).entries.has(entry.key),true,'failed owned stop must retain the original entry');
  const callsBefore=f.calls('request_stop').length;
  assert.equal(callsBefore,1);
  // Actual node.disconnect closes its transport after closeNode returned.
  f.channels[0].emit('close');stopAllowed=true;
  f.nodes.ensureConnected=async()=>{throw new CrossnodeError('NODE_STOPPED','User stopped node');};
  assert.equal(await pool.retryInterruptedCleanup('audit-session'),false);
  assert.equal(f.calls('request_stop').length,callsBefore,'manual stop must not auto-connect');
  f.nodes.ensureConnected=async()=>({} as any);
  assert.equal(await pool.retryInterruptedCleanup('audit-session'),true);
  assert.equal(f.calls('request_stop').length,callsBefore+1,'the original lease stop is delivered after reconnect');
  assert.equal((pool as any).entries.has(entry.key),false);
});

test('conversation rejects an unsent commit instead of waiting forever for an absent journal result',async t=>{
  const f=fixture(t,r=>{
    if(r.meta.method==='commit')throw Error('An unsent stage must never be committed on a replacement connection');
    if(r.meta.method!=='attach')return false;
    r.channel.reply(r.meta.id,{bound:true});
    setImmediate(()=>r.channel.send(r.meta.params.subscription,[journal(r.meta.params.record,{type:'crossnode.runtime.ready'})]));return true;
  });
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'controlled-dispatch-'));
  const pool=new ConversationRuntimes(f.nodes),internal=pool as any,abort=new AbortController();
  await fs.mkdir(path.join(directory,'capabilities'));await fs.writeFile(path.join(directory,'capabilities','grant.token'),'a'.repeat(64));
  internal.bundles={identity:async()=>version};pool.onDurableTurnRegistered=(_record,cursor)=>cursor;pool.onDurableFrame=(_id,_cursor,apply)=>apply();
  internal.start=async(entry:any)=>{
    const owned=f.record(),receive=internal.receiver(entry);
    const transport=await openRemoteDurableRuntime(f.options(owned,{onFrame:frame=>receive('stdout',Buffer.from(JSON.stringify(frame)+'\n')),
      onTerminal:error=>entry.active?.reject(error),verifyStopped:async()=>({stopped:true})}));
    return{...transport,durable:{record:owned,cursor:()=>transport.cursor()}};
  };
  const timer=setTimeout(()=>abort.abort(),1000);
  t.after(async()=>{clearTimeout(timer);await pool.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('controlled-dispatch-'));await fs.rm(directory,{recursive:true});});
  const host={config:{state_dir:directory,workspace:{id:'project-a'}},shutdownHooks:new Set()};
  await assert.rejects(pool.run({conversationId:'chat',args:{id:'turn-one',node_id:'cloud',provider:'claude',grant_id:'grant'},host,
    profile:{provider:'claude',runtime_hash:'fixture-profile',runtime:{},executable:'/fixture/cli'},directory:f.record().runtime_directory,
    prompt:'synthetic only',images:[],signal:abort.signal,confirmedStop:()=>false,
    onDispatch:()=>f.channels[0].emit('close'),collect:()=>{}} as any),e=>e instanceof RemoteRuntimeFileError&&e.phase==='prepare');
  assert.equal(abort.signal.aborted,false,'the refusal must settle without an external timeout/cancel');
  assert.equal(f.calls('stage').length,1);assert.equal(f.calls('commit').length,0);
});

test('session outcome distinguishes proven unsent commit from uncertain publication after dispatch notification',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'control-outcome-')),seed=await createFixture(path.join(directory,'fixture'));
  const host=await Host.open(seed.config);await host.listen();
  const backend=new Backend(host,{allowQuotaReads:false,connectionServiceDirectory:path.join(directory,'service')});
  t.after(async()=>{await backend.close();await host.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('control-outcome-'));await fs.rm(directory,{recursive:true});});
  t.mock.method(backend.sessions.scheduler,'acquire',async()=>()=>{});
  const call=async(method:string,params:Record<string,unknown>)=>((await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}))as any).data;
  await call('agent_profiles.create',{id:'audit-profile',name:'Synthetic only',provider:'claude',node_id:'local',executable:process.execPath,model:'fixture',web_search:'disabled'});
  t.mock.method(backend.conversations.ports,'validate',async()=>{});
  let failure:Error=new Error();let dispatched=0;
  t.mock.method(backend.sessions.conversationRuntimes,'run',async(options:any)=>{dispatched++;options.onDispatch(false);throw failure;});
  for(const phase of ['prepare','publish','untyped']as const){
    failure=phase==='untyped'?new CrossnodeError('RUNTIME_FILE_PREPARATION_FAILED','Unproven refusal'):new RemoteRuntimeFileError(phase,new Error('fixture'));
    const chat=await call('conversations.create',{id:'audit-'+phase,project_id:seed.config.workspace.id,agent_profile_id:'audit-profile',expected_profile_revision:1});
    const id='audit-turn-'+phase;
    await call('conversations.send',{conversation_id:chat.id,id,expected_revision:chat.revision,idempotency_key:id,text:'synthetic never sent'});
    for(let i=0;i<200&&(backend.sessions.live.has(id)||['accepted','preparing','running','cancelling'].includes(backend.sessions.get(id).status));i++)await delay(10);
    const saved=backend.sessions.get(id);
    assert.equal(saved.status,phase==='prepare'?'failed':'unknown');
    assert.equal((saved.result as any).model_started,phase==='prepare'?false:undefined);
    assert.equal((saved.result as any).runtime_failure?.publication_started,phase==='untyped'?undefined:phase==='publish');
  }
  assert.equal(dispatched,3,'all cases reached the early dispatch notification, never a real CLI');
});
