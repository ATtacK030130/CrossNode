import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import {nodeSchema,nodeRuntimeHash,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {RUNTIME_BUNDLE_FILES} from '../packages/coordinator/src/runtime-bundle-files.ts';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';

const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
async function until(check:()=>boolean){for(let i=0;i<200;i++){if(check())return;await delay(5);}throw Error('CNS fixture did not advance');}
class Channel extends Duplex{
  stderr=new PassThrough();decoder=new ControlFrameDecoder();
  constructor(privateCallback:(frame:ControlFrame,channel:Channel)=>void){super();this.callback=privateCallback;}
  callback:(frame:ControlFrame,channel:Channel)=>void;
  _read(){}
  _write(bytes:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){try{for(const frame of this.decoder.push(bytes))this.callback(frame,this);done();}catch(error){done(error as Error);}}
  reply(id:string,result:unknown){if(!this.destroyed)this.push(encodeControlFrame({type:'response',id,ok:true,result}));}
  close(){this.destroy();}
}

function fixture(t:TestContext){
  const config=nodeSchema.parse({id:'cloud',name:'Fixture',host:'fixture.invalid',username:'root',execution_user:'dev',
    host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:'/home/dev/old-cns',remote_node:'/usr/bin/node'});
  const files:Record<string,Buffer>=Object.fromEntries(RUNTIME_BUNDLE_FILES.map(name=>[name,Buffer.from('synthetic '+name)]));
  const fileManifest=()=>Object.fromEntries(Object.keys(files).sort().map(name=>[name,{sha256:sha(files[name]),size:files[name].length}]));
  const version=()=>sha(JSON.stringify(Object.fromEntries(Object.keys(files).sort().map(name=>[name,sha(files[name])]))));
  const directory=()=>config.remote_root+'/runtime-bundles/'+version();
  const manifest=()=>({product:'crossnode-cns',schema_version:1,state:'ready',installation_id:sha('/home/dev\0dev\0'+config.remote_root),
    root:config.remote_root,execution_user:'dev',home:'/home/dev',remote_node:config.remote_node,node_sha256:'a'.repeat(64),node_version:'v24.22.2',
    runtime_directory:config.remote_root+'/runtime-dev',bundle_directory:directory(),bundle_version:version(),files:fileManifest()});
  const steps:string[]=[],readiness:any[]=[],warnings:any[]=[],channels:Channel[]=[],commands:string[]=[],controlCalls:ControlFrame[]=[];
  let attachment:{subscription:string;record:any;channel:Channel}|undefined;
  let hold=false,fail=false,publicationCount=0,release:(()=>void)|undefined;
  const hello=()=>({protocol:1,root:config.remote_root,version:sha(files['crossnode-control-service.mjs']),binding:nodeRuntimeHash(config),epoch:'fixture-epoch',uid:1000,
    capabilities:['inspect','start','start_checked','attach','stage','commit','verify_bundle','request_stop','owner','unsubscribe']});
  const nodes={config:()=>config,live:new Map([['cloud',{}]]),ensureConnected:async()=>{},
    setRuntimeReadiness:(_id:string,value:any)=>{readiness.push(value);if(value.state==='ready')steps.push('ready');},
    exec:async(_id:string,command:string)=>{
      commands.push(command);assert.ok(command.includes('--connect'),'only control handshakes may use exec');
      const channel=new Channel((frame,c)=>queueMicrotask(()=>{
        controlCalls.push(frame);
        if(frame.meta.method==='hello'){steps.push('hello');c.reply(frame.meta.id,hello());}
        else if(frame.meta.method==='attach'){attachment={...frame.meta.params,channel:c};steps.push('attach');c.reply(frame.meta.id,{});}
        else if(frame.meta.method==='request_stop'){steps.push('stop');c.reply(frame.meta.id,{});}
        else if(frame.meta.method==='owner')c.reply(frame.meta.id,{owner:{lease_sha256:frame.meta.params.record.lease_sha256,state:'closed'},alive:false});
        else if(frame.meta.method==='unsubscribe'){if(frame.meta.id)c.reply(frame.meta.id,{});}
        else throw Error('No model, worker or project tools may be dispatched');
      }));channels.push(channel);return channel;
    },
    client:()=>({exec:(command:string,callback:Function)=>{
      assert.ok(command.includes('// crossnode-cns-manifest-publish'));commands.push(command);publicationCount++;steps.push('publish');
      const channel=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},destroy(){},signal(){}});
      callback(null,channel);
      const reply=()=>{channel.emit('data',Buffer.from(JSON.stringify(fail?{ok:false,code:'CNS_MANIFEST_WRITE_FAILED'}:{ok:true,manifest:manifest(),changed:true})));channel.emit('close',0);};
      if(hold)release=reply;else setImmediate(reply);
    }})} as unknown as Nodes;
  const pool=new ConversationRuntimes(nodes),internal=pool as any;
  t.mock.method(internal,'bundleFiles',async()=>files);
  t.mock.method(internal.bundles,'preparationIdentity',async()=>version());
  t.mock.method(internal.remoteBundles,'ensure',async()=>{steps.push('bundle');return{directory:directory(),reused:true};});
  t.mock.method(pool,'prepareExecution',async()=>({directory:config.remote_root+'/runtime-dev',user:'dev',uid:1000,gid:1000,home:'/home/dev',reused:true}));
  pool.onCnsManifestDiagnostic=warning=>warnings.push(warning);
  t.after(async()=>{hold=false;release?.();await pool.close();for(const c of channels)c.close();});
  return{pool,internal,nodes,config,files,steps,readiness,warnings,commands,controlCalls,version,directory,publicationCount:()=>publicationCount,
    emit:(frame:Record<string,unknown>,seq=1,previous=0)=>{
      assert.ok(attachment);let offset=previous,line='';
      for(;;){line=JSON.stringify({version:1,lease_sha256:attachment.record.lease_sha256,seq,offset,frame});const next=previous+Buffer.byteLength(line)+1;if(next===offset)break;offset=next;}
      attachment.channel.push(encodeControlFrame({type:'event',subscription:attachment.subscription,event:'data'},Buffer.from(line+'\n')));return offset;
    },
    hold:(value:boolean)=>hold=value,fail:(value:boolean)=>fail=value,release:()=>{hold=false;release?.();release=undefined;}};
}

test('CNS readiness waits for the server manifest, shares publication and caches unchanged preparations',async t=>{
  const f=fixture(t);f.hold(true);
  const first=f.pool.prepareCns('cloud'),second=f.pool.prepareCns('cloud');
  await until(()=>f.publicationCount()===1);
  assert.deepEqual(f.steps,['bundle','hello','publish']);assert.equal(f.readiness.some(row=>row.state==='ready'),false);
  f.release();const [a,b]=await Promise.all([first,second]);assert.equal(a.valid(),true);assert.equal(b.valid(),true);
  await f.pool.prepareCns('cloud');assert.equal(f.publicationCount(),1);assert.equal(f.steps.filter(step=>step==='bundle').length,1);
  f.files['crossnode-claude-metadata.mjs']=Buffer.from('changed metadata');
  await f.pool.prepareCns('cloud');assert.equal(f.publicationCount(),2);assert.equal(f.steps.filter(step=>step==='ready').length,2);
  assert.equal(f.config.remote_root,'/home/dev/old-cns');assert.equal(f.config.execution_user,'dev');
});

test('failed manifest publication does not publish or cache CNS readiness, and retry keeps the same node paths',async t=>{
  const f=fixture(t);f.fail(true);
  await assert.rejects(f.pool.prepareCns('cloud'),{code:'CNS_MANIFEST_WRITE_FAILED'});
  assert.equal(f.readiness.some(row=>row.state==='ready'),false);assert.equal(f.readiness.at(-1).state,'failed');
  f.fail(false);const ready=await f.pool.prepareCns('cloud');assert.equal(ready.valid(),true);assert.equal(f.publicationCount(),2);
  assert.equal(ready.layout?.directory,'/home/dev/old-cns/runtime-dev');
  assert.equal(f.commands.some(command=>/runtime_lease|grant_id|native_session_id/.test(command)),false);
});

test('cancelling one preparation caller during manifest publication preserves another caller and its verified receipt',async t=>{
  const f=fixture(t),one=new AbortController();f.hold(true);
  const first=f.pool.prepareCns('cloud',{signal:one.signal}),second=f.pool.prepareCns('cloud');
  const rejected=assert.rejects(first);await until(()=>f.publicationCount()===1);one.abort();await rejected;
  assert.equal(f.readiness.some(row=>row.state==='ready'),false);f.release();assert.equal((await second).valid(),true);
  assert.equal(f.publicationCount(),1);
});

function recoveryRecord(f:ReturnType<typeof fixture>){
  return{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(f.config),conversation_id:'original-conversation',session_id:'original-session',
    project_id:'original-project',runtime_directory:'/home/dev/old-cns/runtime-dev/session-original',lease_sha256:'b'.repeat(64),
    runner:'/home/dev/old-cns/runtime-bundles/original/crossnode-persistent-session.mjs',mcpScript:'/home/dev/old-cns/runtime-bundles/original/crossnode-mcp.mjs',
    control_script:'/home/dev/old-cns/runtime-bundles/original/crossnode-control-service.mjs',control_version:'c'.repeat(64)};
}

test('controller update recovery returns its original worker identity before optional manifest publication',async t=>{
  const f=fixture(t);f.fail(true);
  const record=recoveryRecord(f);
  const result=await f.internal.recoveryTransport(record,new AbortController().signal);
  for(const key of ['node_id','node_runtime_hash','conversation_id','session_id','project_id','runtime_directory','lease_sha256','runner','mcpScript']as const)
    assert.equal(result.record[key],record[key],key);
  assert.notEqual(result.record.control_script,record.control_script);
  assert.equal(f.publicationCount(),0);assert.equal(f.warnings.length,0);
  await result.backfill();
  assert.equal(f.warnings.length,1);assert.equal(f.warnings[0].error.code,'CNS_MANIFEST_WRITE_FAILED');
  assert.equal(f.readiness.length,0);assert.equal(f.commands.some(command=>command.includes('--connect')),false);
});

test('a held manifest write cannot delay recovered frames or completion and is cancelled with observation',async t=>{
  const f=fixture(t),frames:any[]=[];f.hold(true);
  const observing=f.pool.observeDurableTurn(recoveryRecord(f) as any,{cursor:{seq:0,offset:0},signal:new AbortController().signal,onFrame:frame=>frames.push(frame)});
  await until(()=>f.publicationCount()===1&&f.steps.includes('attach'));
  const offset=f.emit({type:'crossnode.runtime.ready'},1);
  await until(()=>frames.length===1);
  f.emit({type:'crossnode.runtime.done',id:'original-session'},2,offset);
  await observing;
  assert.equal(frames.length,2);assert.equal(f.warnings.length,0);assert.equal(f.steps.includes('stop'),false);
  f.release();
});

test('explicit recovered cancellation never starts or waits for manifest publication',async t=>{
  const f=fixture(t);f.hold(true);
  t.mock.method(f.internal,'verifyRemoteStop',async()=>({stopped:true}));
  await f.pool.cancelDurableTurn(recoveryRecord(f) as any,'claude');
  assert.equal(f.publicationCount(),0);assert.equal(f.steps.filter(step=>step==='stop').length,1);
  assert.ok(f.controlCalls.some(frame=>frame.meta.method==='owner'));assert.equal(f.warnings.length,0);
});

test('cancellation during recovery manifest backfill still cancels recovery instead of being swallowed',async t=>{
  const f=fixture(t),abort=new AbortController();f.hold(true);
  const pending=f.internal.backfillCnsInstallation('cloud','original',f.directory(),f.files,abort.signal);
  const rejected=assert.rejects(pending);await until(()=>f.publicationCount()===1);abort.abort();await rejected;
  assert.equal(f.warnings.length,0);f.release();
});
