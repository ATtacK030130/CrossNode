import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import vm from 'node:vm';
import {createHash,randomBytes} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import type {ClientChannel} from 'ssh2';
import {
  cnsInstallationPath,
  cnsInstallationPublishProgram,
  cnsInstallationSchema,
  publishCnsInstallation,
} from '../packages/coordinator/src/cns-installation-manifest.ts';
import {cnsRuntimeInspectionProgram,parseCnsRuntimeInspection} from '../packages/coordinator/src/onboarding-cns-runtime.ts';
import {RUNTIME_BUNDLE_FILES,isValidCnsBundleDirectory,parseBundleDirectoryName} from '../packages/coordinator/src/runtime-bundle-files.ts';
import {verifyControlBundle} from '../packages/agent-host/src/remote-control-bundles.ts';
import {startRemoteControlService} from '../packages/agent-host/src/remote-control-service.ts';
import {RemoteControlRuntime} from '../packages/agent-host/src/remote-control-runtime.ts';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {DurableRuntimeJournal,durableLeaseDigest} from '../packages/agent-host/src/durable-runtime.ts';
import {controlStartupDiagnostic,mapControlRuntimeErrorCode} from '../packages/agent-host/src/remote-control-diagnostic.ts';
import {RemoteControlClient,type RemoteControlDiagnostic} from '../packages/coordinator/src/remote-control-client.ts';
import {
  closeRemoteControlClients,
  listRemoteControlClients,
  openControlledRuntime,
  remoteControlClientFor,
  remoteControlClientKey,
  retireUnusedRemoteControlClients,
} from '../packages/coordinator/src/remote-controlled-runtime.ts';
import {
  cnsBundleCleanupProgram,
  cnsBundleInventoryProgram,
  extractBundleDirectoryFromScript,
  planCnsBundleRetention,
  type RemoteBundleInventory,
} from '../packages/coordinator/src/cns-bundle-lifecycle.ts';
import {ConversationRuntimes} from '../packages/coordinator/src/conversation-runtimes.ts';
import {nodeRuntimeHash,nodeSchema,type NodeConfig,type Nodes} from '../packages/coordinator/src/nodes.ts';

const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
async function until(check:()=>boolean,timeoutMs=4000){
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){if(check())return;await delay(5);}
  throw Error('Condition timed out');
}

// ---------------------------------------------------------------------------
// R1: Repair directory consistency across schema, Linux/Windows publisher,
//     control verification, prepareCns ready, and onboarding rediscovery
// ---------------------------------------------------------------------------

test('R1: repair bundle directory passes schema, Linux/Windows publisher, control verify, and rediscovery while rejecting lookalikes',async t=>{
  const root='/srv/cns',home='/home/dev',user='dev',nodePath='/usr/bin/node';
  const fileBuffers=Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>[name,Buffer.from('bundle-code '+name)]));
  const files=Object.fromEntries(Object.entries(fileBuffers).map(([name,bytes])=>[name,{sha256:sha(bytes),size:bytes.length}]));
  const version=sha(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name,info])=>[name,info.sha256]))));
  const repairUuid='12345678-abcd-4000-a000-123456789abc';
  const standardDir=root+'/runtime-bundles/'+version;
  const repairDir=standardDir+'-repair-'+repairUuid;

  assert.equal(isValidCnsBundleDirectory(root,root,version),true);
  assert.equal(isValidCnsBundleDirectory(root,standardDir,version),true);
  assert.equal(isValidCnsBundleDirectory(root,repairDir,version),true);
  assert.deepEqual(parseBundleDirectoryName(version+'-repair-'+repairUuid),{version,repaired:true});
  assert.deepEqual(parseBundleDirectoryName(version),{version,repaired:false});

  const baseManifest={
    product:'crossnode-cns' as const,schema_version:1 as const,state:'ready' as const,
    installation_id:sha(home+'\0'+user+'\0'+root),
    root,execution_user:user,home,remote_node:nodePath,
    node_sha256:sha('NODE'),node_version:'v24.0.0',
    runtime_directory:root+'/runtime-'+user,
    bundle_directory:repairDir,
    bundle_version:version,
    files,
  };
  assert.equal(cnsInstallationSchema.safeParse(baseManifest).success,true);

  // Reject lookalike / invalid suffixes, wrong version, uppercase UUID, and escapes
  const invalidDirectories=[
    standardDir+'-repair-123',
    repairDir+'-extra',
    standardDir+'-repair-'+repairUuid.toUpperCase(),
    root+'/runtime-bundles/'+'b'.repeat(64)+'-repair-'+repairUuid,
    root+'/other/'+version+'-repair-'+repairUuid,
    '/tmp/runtime-bundles/'+version+'-repair-'+repairUuid,
  ];
  for(const bad of invalidDirectories){
    assert.equal(isValidCnsBundleDirectory(root,bad,version),false,bad);
    assert.equal(cnsInstallationSchema.safeParse({...baseManifest,bundle_directory:bad}).success,false,bad);
  }

  // Linux publisher accepts repair directory, preserves its actual path (never disguises it),
  // and onboarding rediscovery accepts BOTH manifest-present and manifest-absent repair dirs.
  type Entry={bytes?:Buffer;directory?:boolean;symlink?:string;uid:number;mode:number};
  const entries=new Map<string,Entry>();
  const mkdir=(dir:string,uid=1000)=>{
    if(entries.has(dir))return;
    const parent=path.posix.dirname(dir);
    if(parent!==dir)mkdir(parent,uid);
    entries.set(dir,{directory:true,uid,mode:0o700});
  };
  mkdir('/',0);mkdir(home);mkdir(root+'/runtime-'+user);mkdir('/usr/bin',0);
  entries.set(nodePath,{bytes:Buffer.from('NODE'),uid:0,mode:0o755});
  // Corrupt standard directory exists alongside valid repair directory
  mkdir(standardDir);
  for(const [name,bytes] of Object.entries(fileBuffers)){
    entries.set(standardDir+'/'+name,{bytes:Buffer.from('CORRUPT'),uid:1000,mode:0o600});
  }
  mkdir(repairDir);
  for(const [name,bytes] of Object.entries(fileBuffers)){
    entries.set(repairDir+'/'+name,{bytes,uid:1000,mode:0o600});
  }
  const err=(code:string)=>Object.assign(Error(code),{code});
  const read=(p:string)=>{const e=entries.get(p);if(!e)throw err('ENOENT');return e;};
  const fakeFs={
    lstatSync:(p:string)=>{const e=read(p);return{uid:e.uid,mode:e.mode,size:e.bytes?.length??0,isDirectory:()=>!!e.directory,isFile:()=>!!e.bytes&&!e.symlink,isSymbolicLink:()=>!!e.symlink};},
    realpathSync:(p:string)=>read(p).symlink??p,
    existsSync:(p:string)=>entries.has(p),
    readdirSync:(p:string)=>{
      read(p);
      const prefix=p.endsWith('/')?p:p+'/';
      const out=new Set<string>();
      for(const key of entries.keys()){
        if(!key.startsWith(prefix))continue;
        const rest=key.slice(prefix.length);
        if(rest&&!rest.includes('/'))out.add(rest);
      }
      return [...out];
    },
    readFileSync:(p:string,enc?:string)=>{const b=read(p).bytes!;return enc?b.toString(enc as BufferEncoding):b;},
    mkdirSync:(p:string,opts:{mode:number})=>{if(entries.has(p))throw err('EEXIST');entries.set(p,{directory:true,uid:1000,mode:opts.mode});},
    writeFileSync:(p:string,data:string,opts:{mode:number})=>{if(entries.has(p))throw err('EEXIST');entries.set(p,{bytes:Buffer.from(data),uid:1000,mode:opts.mode});},
    renameSync:(from:string,to:string)=>{entries.set(to,read(from));entries.delete(from);},
    unlinkSync:(p:string)=>{read(p);entries.delete(p);},
    openSync:()=>1,fsyncSync:()=>{},closeSync:()=>{},
  };
  let publishedOut='';
  vm.runInNewContext('(function(){'+cnsInstallationPublishProgram({root,user,node:nodePath,bundle:repairDir,version,files})+'})()',{
    Buffer,
    require:(name:string)=>name==='fs'?fakeFs:name==='path'?path.posix:name==='os'?{userInfo:()=>({username:user,homedir:home})}:{createHash,randomBytes:()=>Buffer.alloc(12,1)},
    process:{platform:'linux',getuid:()=>1000,env:{HOME:home},execPath:nodePath,version:'v24.0.0'},
    console:{log:(line:string)=>{publishedOut=line;}},
  });
  const published=JSON.parse(publishedOut);
  assert.equal(published.ok,true);
  assert.equal(published.manifest.bundle_directory,repairDir,'manifest must publish exact repair directory');
  assert.equal(cnsInstallationSchema.safeParse(published.manifest).success,true);

  // Invalid repair suffix rejected by Linux publisher even when directory exists with valid permissions
  mkdir(standardDir+'-repair-bad');
  let badPublishedOut='';
  vm.runInNewContext('(function(){'+cnsInstallationPublishProgram({root,user,node:nodePath,bundle:standardDir+'-repair-bad',version,files})+'})()',{
    Buffer,
    require:(name:string)=>name==='fs'?fakeFs:name==='path'?path.posix:name==='os'?{userInfo:()=>({username:user,homedir:home})}:{createHash,randomBytes:()=>Buffer.alloc(12,2)},
    process:{platform:'linux',getuid:()=>1000,env:{HOME:home},execPath:nodePath,version:'v24.0.0'},
    console:{log:(line:string)=>{badPublishedOut=line;}},
  });
  assert.equal(JSON.parse(badPublishedOut).ok,false);
  assert.equal(JSON.parse(badPublishedOut).code,'CNS_MANIFEST_IDENTITY_CHANGED');

  // Rediscovery WITH manifest pointing to repair directory
  let inspectedWithManifest='';
  vm.runInNewContext(cnsRuntimeInspectionProgram({base:root,node:nodePath,user,home,manifest:published.manifest}),{
    Buffer,
    require:(name:string)=>name==='fs'?fakeFs:name==='crypto'?{createHash}:{userInfo:()=>({username:user,homedir:home})},
    process:{platform:'linux',getuid:()=>1000,env:{HOME:home},version:'v24.0.0'},
    console:{log:(line:string)=>{inspectedWithManifest=line;}},
  });
  assert.equal(parseCnsRuntimeInspection(inspectedWithManifest).status,'runtime_base');

  // Rediscovery WITHOUT manifest (corrupt standard dir + valid repair dir)
  let inspectedWithoutManifest='';
  vm.runInNewContext(cnsRuntimeInspectionProgram({base:root,node:nodePath,user,home}),{
    Buffer,
    require:(name:string)=>name==='fs'?fakeFs:name==='crypto'?{createHash}:{userInfo:()=>({username:user,homedir:home})},
    process:{platform:'linux',getuid:()=>1000,env:{HOME:home},version:'v24.0.0'},
    console:{log:(line:string)=>{inspectedWithoutManifest=line;}},
  });
  assert.equal(parseCnsRuntimeInspection(inspectedWithoutManifest).status,'runtime_base');

  // Windows schema + publisher check with repair directory
  const winRoot='C:/Users/Alice/.crossnode';
  const winRepairDir=winRoot+'/runtime-bundles/'+version+'-repair-'+repairUuid;
  const winManifest={
    product:'crossnode-cns' as const,schema_version:1 as const,state:'ready' as const,
    installation_id:sha('C:/Users/Alice\0Alice\0'+winRoot),
    root:winRoot,execution_user:'Alice',home:'C:/Users/Alice',remote_node:'C:/Program Files/nodejs/node.exe',
    node_sha256:sha('NODE'),node_version:'v24.19.0',runtime_directory:winRoot,
    bundle_directory:winRepairDir,bundle_version:version,files,
  };
  assert.equal(cnsInstallationSchema.safeParse(winManifest).success,true);
  const winConfig:NodeConfig={
    id:'win',name:'Win',host:'win.invalid',port:22,username:'Alice',
    host_key_sha256:'SHA256:'+'a'.repeat(43),remote_platform:'windows',
    remote_root:winRoot,remote_node:'C:/Program Files/nodejs/node.exe',
  };
  const winChannel=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},destroy(){},signal(){}});
  const winNodes={config:()=>winConfig,client:()=>({exec:(_cmd:string,cb:Function)=>{
    cb(null,winChannel);
    setImmediate(()=>{winChannel.emit('data',Buffer.from(JSON.stringify({ok:true,manifest:winManifest,changed:true})));winChannel.emit('close',0);});
  }})} as unknown as Nodes;
  const winResult=await publishCnsInstallation({nodes:winNodes,nodeId:'win',bundleDirectory:winRepairDir,files:fileBuffers,signal:new AbortController().signal});
  assert.equal(winResult?.bundle_directory,winRepairDir);

  // Real filesystem control verifyControlBundle agrees on the same repair directory
  const tmpRoot=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-r1-')));
  t.after(async()=>{await fs.rm(tmpRoot,{recursive:true,force:true});});
  const tmpRepair=path.join(tmpRoot,'runtime-bundles',version+'-repair-'+repairUuid);
  await fs.mkdir(tmpRepair,{recursive:true,mode:0o700});
  for(const [name,bytes] of Object.entries(fileBuffers))await fs.writeFile(path.join(tmpRepair,name),bytes,{mode:0o600});
  const verified=await verifyControlBundle(tmpRoot,{
    roots:[tmpRepair],
    hashes:Object.fromEntries(Object.entries(files).map(([n,f])=>[n,f.sha256])),
    sizes:Object.fromEntries(Object.entries(files).map(([n,f])=>[n,f.size])),
  });
  assert.deepEqual(verified,{directory:tmpRepair});

  // End-to-end ConversationRuntimes.prepareCns: repair directory -> control hello -> manifest publish -> ready
  const e2eConfig=nodeSchema.parse({
    id:'cloud-r1',name:'Cloud R1',host:'r1.invalid',username:'root',execution_user:user,
    host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:root,remote_node:nodePath,
  });
  const readinessEvents:any[]=[];
  const controlChannels:Duplex[]=[];
  const e2eNodes={
    config:()=>e2eConfig,
    live:new Map([['cloud-r1',{}]]),
    ensureConnected:async()=>{},
    setRuntimeReadiness:(_id:string,value:any)=>{readinessEvents.push(value);},
    exec:async()=>{
      const decoder=new ControlFrameDecoder();
      const ch=new Duplex({
        read(){},
        write(chunk:Buffer,_enc:BufferEncoding,cb:(e?:Error|null)=>void){
          for(const frame of decoder.push(chunk)){
            if(frame.meta.method==='hello'){
              queueMicrotask(()=>ch.push(encodeControlFrame({
                type:'response',id:frame.meta.id,ok:true,
                result:{
                  protocol:1,root,version:sha(fileBuffers['crossnode-control-service.mjs']),
                  binding:nodeRuntimeHash(e2eConfig),epoch:'r1-epoch',uid:1000,
                  capabilities:['verify_bundle','bounded_request_window'],
                },
              })));
            }
          }
          cb();
        },
      });
      const wrapped=Object.assign(ch,{stderr:new PassThrough(),close(){ch.destroy();}});
      controlChannels.push(wrapped);
      return wrapped as unknown as ClientChannel;
    },
    client:()=>({
      exec:(_command:string,cb:Function)=>{
        const ch=Object.assign(new EventEmitter(),{stderr:new PassThrough(),close(){},destroy(){},signal(){}});
        cb(null,ch);
        setImmediate(()=>{
          ch.emit('data',Buffer.from(JSON.stringify({ok:true,manifest:published.manifest,changed:true})));
          ch.emit('close',0);
        });
      },
    }),
  } as unknown as Nodes;
  const pool=new ConversationRuntimes(e2eNodes);
  const internal=pool as any;
  t.mock.method(internal,'bundleFiles',async()=>fileBuffers);
  t.mock.method(internal,'prepareExecution',async()=>({user,uid:1000,directory:root+'/runtime-'+user}));
  t.mock.method(internal.bundles,'preparationIdentity',async()=>version);
  t.mock.method(internal.remoteBundles,'ensure',async()=>({directory:repairDir,reused:false}));
  t.after(async()=>{await pool.close();for(const ch of controlChannels)ch.destroy();});
  const prepared=await pool.prepareCns('cloud-r1');
  assert.equal(prepared.bundle.directory,repairDir);
  assert.equal(prepared.valid(),true);
  assert.equal(readinessEvents.at(-1)?.state,'ready');
  assert.equal(readinessEvents.at(-1)?.bundle_directory,repairDir);
});

// ---------------------------------------------------------------------------
// Helper for real remote-control-service fixtures (R2, R3, R5)
// ---------------------------------------------------------------------------

async function serviceFixture(t:TestContext,serviceOptions?:{completedRequestWindow?:number;maxInFlightRequests?:number;maxConcurrentOps?:number}){
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-cns-opt-')));
  await fs.chmod(root,0o700);
  const journals:DurableRuntimeJournal[]=[];
  const sockets:net.Socket[]=[];
  const makeRuntime=async(name:string)=>{
    const directory=path.join(root,name);
    await fs.mkdir(directory,{mode:0o700});
    const lease=randomBytes(24).toString('hex');
    const record={runtime_directory:directory,lease_sha256:durableLeaseDigest(lease),runner:path.join(root,'crossnode-persistent-session.mjs')};
    const bootstrap={protocol_version:3,durable:true,parent_stdin:false,runtime_directory:directory,control_lease:lease,command_file:path.join(directory,'runtime-command-'+lease+'.json')};
    await fs.writeFile(path.join(directory,'runtime-bootstrap.json'),JSON.stringify(bootstrap),{mode:0o600});
    const journal=new DurableRuntimeJournal(directory,lease);
    journals.push(journal);
    return{directory,lease,record,bootstrap,journal};
  };
  const service=await startRemoteControlService({root,version:sha(root),binding:'sha256:'+sha(root),...serviceOptions});
  t.after(async()=>{
    for(const sock of sockets)sock.destroy();
    for(const journal of journals)journal.close();
    await service.close();
    await fs.rm(root,{recursive:true,force:true});
    await fs.rm(service.paths.directory,{recursive:true,force:true});
  });
  const connectPeer=async()=>{
    const socket=net.connect(service.paths.socket);
    sockets.push(socket);
    await new Promise<void>((yes,no)=>{socket.once('connect',yes);socket.once('error',no);});
    const decoder=new ControlFrameDecoder();
    const pending=new Map<string,{resolve:(v:any)=>void;reject:(e:any)=>void}>();
    const events:ControlFrame[]=[];
    let closed=false;
    socket.on('close',()=>{closed=true;for(const p of pending.values())p.reject(Object.assign(Error('CLOSED'),{code:'CLOSED'}));pending.clear();});
    socket.on('error',()=>{});
    socket.on('data',chunk=>{
      for(const frame of decoder.push(chunk)){
        if(frame.meta.type==='response'){
          const task=pending.get(frame.meta.id);
          if(task){
            pending.delete(frame.meta.id);
            if(frame.meta.ok)task.resolve(frame.meta.result);
            else task.reject(Object.assign(Error(frame.meta.error?.message??'Rejected'),frame.meta.error));
          }
        }else if(frame.meta.type==='event')events.push(frame);
      }
    });
    let seq=0;
    const requestWithId=(id:string,method:string,params:Record<string,unknown>={},payload?:Buffer)=>new Promise<any>((resolve,reject)=>{
      pending.set(id,{resolve,reject});
      socket.write(encodeControlFrame({type:'request',id,method,params},payload));
    });
    const request=(method:string,params:Record<string,unknown>={},payload?:Buffer)=>requestWithId('req-'+(++seq),method,params,payload);
    return{socket,events,request,requestWithId,isClosed:()=>closed};
  };
  return{root,service,makeRuntime,connectPeer};
}

// ---------------------------------------------------------------------------
// R2: Bounded request-ID window beyond 65,536 requests + safe connection rotation
// ---------------------------------------------------------------------------

test('R2: shared control service handles >65,536 requests without dropping connection, enforces bounded dedup window, and keeps multi-session cursors continuous',async t=>{
  // 1. Small window proves exact FIFO dedup contract & non-destructive IDEMPOTENCY_CONFLICT
  const small=await serviceFixture(t,{completedRequestWindow:16});
  const rtA=await small.makeRuntime('rt-a'),rtB=await small.makeRuntime('rt-b');
  const p=await small.connectPeer();
  const greeting=await p.request('hello');
  assert.ok(greeting.capabilities.includes('bounded_request_window'));
  assert.ok(greeting.capabilities.includes('isolated_runtime_scheduling'));

  await p.request('attach',{record:rtA.record,cursor:{seq:0,offset:0},subscription:'sub-a'});
  await p.request('attach',{record:rtB.record,cursor:{seq:0,offset:0},subscription:'sub-b'});
  rtA.journal.append({type:'event',n:1});
  rtB.journal.append({type:'event',n:1});

  // Send 40 unique requests (> 16 window)
  for(let i=0;i<40;i++){
    const res=await p.requestWithId('w-'+i,'inspect',{record:rtA.record});
    assert.equal(res.existing,true);
  }
  assert.equal(p.isClosed(),false);

  // Recent ID inside the 16-entry window is rejected cleanly without killing socket
  await assert.rejects(p.requestWithId('w-39','inspect',{record:rtA.record}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(p.isClosed(),false,'duplicate ID rejection must not tear down shared socket');

  // Subscriptions remain unbroken after >window requests and after duplicate ID rejection
  rtA.journal.append({type:'event',n:2});
  rtB.journal.append({type:'event',n:2});
  await until(()=>
    p.events.some(e=>e.meta.subscription==='sub-a'&&e.payload.toString().includes('"n":2'))&&
    p.events.some(e=>e.meta.subscription==='sub-b'&&e.payload.toString().includes('"n":2')));
  assert.equal(p.isClosed(),false);

  // 2. Full-scale verification exceeding original 65,536 ceiling on real default-window service
  const full=await serviceFixture(t);
  const peer=await full.connectPeer();
  const total=65600;
  // Pipeline in bounded batches of 64 to keep test fast (~1s) while exercising real framing & service loop
  for(let base=0;base<total;base+=64){
    const batch:Promise<any>[]=[];
    for(let i=0;i<64&&base+i<total;i++){
      batch.push(peer.requestWithId('r'+(base+i),'hello'));
    }
    await Promise.all(batch);
  }
  assert.equal(peer.isClosed(),false,'connection must remain alive past 65,536 requests');
  // Recent ID still deduplicated
  await assert.rejects(peer.requestWithId('r'+(total-1),'hello'),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(peer.isClosed(),false);
});

test('R2: client connection rotation drains active stage/commit, preserves subscription cursors, and never replays unknown mutations',async t=>{
  const root='/home/dev/cns',version='1'.repeat(64);
  const legacyCapabilities=['inspect','start','attach','stage','commit','discard','request_stop','owner','unsubscribe','write'];
  const channels:Channel[]=[];

  class Channel extends Duplex{
    stderr=new PassThrough();
    decoder=new ControlFrameDecoder();
    frames:ControlFrame[]=[];
    index:number;
    handler:(frame:ControlFrame,ch:Channel)=>void;
    constructor(index:number,handler:(frame:ControlFrame,ch:Channel)=>void){super();this.index=index;this.handler=handler;}
    _read(){}
    _write(bytes:Buffer,_enc:BufferEncoding,cb:(e?:Error|null)=>void){
      try{
        for(const frame of this.decoder.push(bytes)){
          this.frames.push(frame);
          if(frame.meta.method==='hello')queueMicrotask(()=>this.reply(frame.meta.id,{protocol:1,root,version,epoch:'epoch-'+this.index,uid:1000,capabilities:legacyCapabilities}));
          else this.handler(frame,this);
        }
        cb();
      }catch(error){cb(error as Error);}
    }
    reply(id:string,result:unknown){if(!this.destroyed)this.push(encodeControlFrame({type:'response',id,ok:true,result}));}
    event(sub:string,payload:string){if(!this.destroyed)this.push(encodeControlFrame({type:'event',subscription:sub,event:'data'},Buffer.from(payload)));}
    close(){this.destroy();}
  }

  let stageCount=0;
  const committedOn:number[]=[];
  const attachedOn:Array<{channel:number;sub:string}>=[];
  const client=new RemoteControlClient({
    open:async()=>{
      const ch=new Channel(channels.length+1,(frame,c)=>{
        if(frame.meta.method==='stage')return;
        if(frame.meta.type==='chunk')return;
        if(frame.meta.type==='finish')queueMicrotask(()=>c.reply(frame.meta.id,{stage_id:'stage-'+(++stageCount)}));
        else if(frame.meta.method==='commit'){committedOn.push(c.index);queueMicrotask(()=>c.reply(frame.meta.id,{committed:true}));}
        else if(frame.meta.method==='attach'){attachedOn.push({channel:c.index,sub:frame.meta.params.subscription});queueMicrotask(()=>c.reply(frame.meta.id,{bound:true}));}
        else if(frame.meta.method==='inspect')queueMicrotask(()=>c.reply(frame.meta.id,{channel:c.index}));
        else if(frame.meta.method==='start')return; // intentionally held to test unknown drop
        else if(frame.meta.method==='unsubscribe')queueMicrotask(()=>c.reply(frame.meta.id,{detached:true}));
      });
      channels.push(ch);
      return ch as unknown as ClientChannel;
    },
    expectedRoot:root,
    expectedVersion:version,
    maxRequestsPerConnection:4,
    connectTimeoutMs:2000,
    requestTimeoutMs:2000,
  });
  t.after(()=>client.close());

  // Channel 1: hello (#1), attach sub1 (#2), stage (#3), inspect (#4 -> hits budget)
  await client.connect();
  const subErrors:Error[]=[];
  const subData:string[]=[];
  client.subscribe('sub-1',{data:b=>subData.push(b.toString()),end(){},error:e=>subErrors.push(e)});
  await client.request('attach',{subscription:'sub-1'});
  const staged=await client.stage({},[{name:'turn.token',bytes:'ok'}]);
  await client.request('inspect',{});
  assert.equal(channels.length,1);

  // Next request triggers rotation to Channel 2 while Channel 1 still holds `staged`
  const onNew=await client.request('inspect',{});
  assert.equal(channels.length,2);
  assert.equal(onNew.channel,2);
  assert.equal(channels[0].destroyed,false,'draining channel must stay open for staged commit');

  // Subscription still receives data from draining channel 1 before drain finishes
  channels[0].event('sub-1','frame-before-drain');
  await until(()=>subData.includes('frame-before-drain'));

  // Commit the staged turn -> executes on draining channel 1, THEN channel 1 drains and closes cleanly
  await client.commitStage(staged.stage_id,()=>{});
  assert.deepEqual(committedOn,[1],'commit must execute on original staging channel');
  await until(()=>channels[0].destroyed&&subErrors.length===1);
  assert.equal((subErrors[0] as any).code,'DISCONNECTED');
  assert.equal(channels[1].destroyed,false,'new channel stays healthy after old channel drains');

  // Re-attach subscription on channel 2 seamlessly
  client.subscribe('sub-2',{data:b=>subData.push(b.toString()),end(){},error(){}});
  await client.request('attach',{subscription:'sub-2'});
  channels[1].event('sub-2','frame-after-rotate');
  await until(()=>subData.includes('frame-after-rotate'));
  assert.deepEqual(subData,['frame-before-drain','frame-after-rotate']);

  // Verify unknown-result `start` on a draining channel is NEVER replayed on replacement channel
  const startPromise=client.request('start',{});
  await until(()=>channels[1].frames.some(f=>f.meta.method==='start'));
  // Trigger rotation to channel 3 while `start` is still in flight on channel 2
  const onThird=await client.request('inspect',{});
  assert.equal(onThird.channel,3);
  // Drop draining channel 2 while `start` has no reply
  channels[1].close();
  await assert.rejects(startPromise,{code:'DISCONNECTED',delivery:'unknown'});
  assert.equal(channels[2].frames.filter(f=>f.meta.method==='start').length,0,'unknown start must never be replayed on rotated channel');
  assert.equal(channels[2].destroyed,false);
  assert.ok(client.recentDiagnostics().some(d=>d.method==='rotate'&&d.code==='CONNECTION_ROTATED'));
});

// ---------------------------------------------------------------------------
// R3: Per-runtime lane isolation & bounded concurrency (no cross-session HOL blocking)
// ---------------------------------------------------------------------------

test('R3: slow verify_bundle and slow start_checked for session A do not block session B stop or control requests, while same-runtime ops stay ordered',async t=>{
  const f=await serviceFixture(t,{maxConcurrentOps:2});
  const rtA=await f.makeRuntime('session-a');
  const rtB=await f.makeRuntime('session-b');
  const peer=await f.connectPeer();
  await peer.request('hello');

  // Create valid bundle directory for verify_bundle
  const bundleDir=path.join(f.root,'runtime-bundles','a'.repeat(64));
  await fs.mkdir(bundleDir,{recursive:true,mode:0o700});
  const files=Object.fromEntries(RUNTIME_BUNDLE_FILES.map(n=>[n,Buffer.from('code '+n)]));
  for(const [n,b] of Object.entries(files))await fs.writeFile(path.join(bundleDir,n),b,{mode:0o600});
  const bundleReq={
    roots:[bundleDir],
    hashes:Object.fromEntries(Object.entries(files).map(([n,b])=>[n,sha(b)])),
    sizes:Object.fromEntries(Object.entries(files).map(([n,b])=>[n,b.length])),
  };

  // Hold startChecked for session A artificially
  const originalStartChecked=RemoteControlRuntime.prototype.startChecked;
  let releaseA!:()=>void;
  const heldA=new Promise<void>(resolve=>{releaseA=resolve;});
  let enteredA=false;
  t.mock.method(RemoteControlRuntime.prototype,'startChecked',async function(this:RemoteControlRuntime,...args:Parameters<typeof originalStartChecked>){
    if(args[0].runtime_directory===rtA.directory){
      enteredA=true;
      await heldA;
    }
    return originalStartChecked.apply(this,args);
  });

  // 1. Start slow start_checked on runtime A
  const slowStartA=peer.request('start_checked',{record:rtA.record,bootstrap:JSON.stringify(rtA.bootstrap)});
  await until(()=>enteredA);

  // 2. While A is stalled, B's request_stop and inspect on the SAME socket complete immediately!
  const stopB=await peer.request('request_stop',{record:rtB.record});
  assert.deepEqual(stopB,{published:true});
  const inspectB=await peer.request('inspect',{record:rtB.record});
  assert.equal(inspectB.existing,true);

  // 3. Same-runtime ordering: an inspect on A queued behind A's start_checked waits until A finishes
  let inspectADone=false;
  const inspectA=peer.request('inspect',{record:rtA.record}).then(res=>{inspectADone=true;return res;});
  await delay(30);
  assert.equal(inspectADone,false,'same-runtime request must stay serialized behind runtime A start_checked');

  // Release A -> both A's start_checked and A's queued inspect complete cleanly
  releaseA();
  const startResult=await slowStartA;
  assert.equal(startResult.status,'needs_verification');
  assert.equal((await inspectA).existing,true);

  // 4. Bounded concurrency on heavy pool: saturate maxConcurrentOps=2 with held verify_bundle calls
  //    via mocking fs.open in remote-control-bundles (fs/promises.open)
  const originalOpen=fs.open;
  let openCalls=0;
  let releaseVerify!:()=>void;
  const heldVerify=new Promise<void>(resolve=>{releaseVerify=resolve;});
  t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    if(typeof args[0]==='string'&&args[0].startsWith(bundleDir)){
      openCalls++;
      await heldVerify;
    }
    return originalOpen(...args);
  });

  const v1=peer.request('verify_bundle',bundleReq);
  const v2=peer.request('verify_bundle',bundleReq);
  const v3=peer.request('verify_bundle',bundleReq);
  await until(()=>openCalls===2);
  await delay(30);
  // Bounded at maxConcurrentOps=2: 3rd verify_bundle has not opened files yet!
  assert.equal(openCalls,2,'verify_bundle concurrency must remain bounded by maxConcurrentOps');

  // Even with heavy pool saturated, session B's request_stop bypasses heavy pool and succeeds immediately!
  const urgentStopB=await peer.request('request_stop',{record:rtB.record});
  assert.deepEqual(urgentStopB,{published:true});

  releaseVerify();
  const [r1,r2,r3]=await Promise.all([v1,v2,v3]);
  assert.deepEqual([r1,r2,r3],[{directory:bundleDir},{directory:bundleDir},{directory:bundleDir}]);
});

// ---------------------------------------------------------------------------
// R4: Control client retirement + Historical bundle inventory & safe cleanup
// ---------------------------------------------------------------------------

test('R4: upgraded nodes retire unused old control clients while preserving clients with active consumers or durable references',async t=>{
  const config=nodeSchema.parse({
    id:'cloud',name:'Cloud',host:'example.test',username:'dev',
    host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:'/srv/cns',remote_node:'/usr/bin/node',
  });
  const binding=nodeRuntimeHash(config);
  const channels:Array<{script:string;version:string;destroyed:boolean;close:()=>void}>=[];

  class MockChannel extends Duplex{
    stderr=new PassThrough();
    decoder=new ControlFrameDecoder();
    script:string;version:string;
    constructor(script:string,version:string){super();this.script=script;this.version=version;}
    _read(){}
    _write(bytes:Buffer,_enc:BufferEncoding,cb:(e?:Error|null)=>void){
      for(const frame of this.decoder.push(bytes)){
        if(frame.meta.method==='hello')queueMicrotask(()=>this.push(encodeControlFrame({
          type:'response',id:frame.meta.id,ok:true,
          result:{protocol:1,root:config.remote_root,version:this.version,binding,epoch:'ep-'+this.version.slice(0,6),uid:1000,capabilities:['inspect','attach','owner','unsubscribe','bounded_request_window']},
        })));
        else if(frame.meta.method==='attach')queueMicrotask(()=>this.push(encodeControlFrame({type:'response',id:frame.meta.id,ok:true,result:{bound:true}})));
        else if(frame.meta.method==='unsubscribe')queueMicrotask(()=>this.push(encodeControlFrame({type:'response',id:frame.meta.id,ok:true,result:{detached:true}})));
      }
      cb();
    }
    close(){this.destroy();}
  }

  const nodes={
    config:()=>config,
    live:new Map([['cloud',{}]]),
    ensureConnected:async()=>{},
    exec:async(_id:string,cmd:string)=>{
      const match=cmd.match(/'([^']+crossnode-control-service\.mjs)'\s+'--connect'\s+'[^']+'\s+'([a-f0-9]{64})'/);
      const script=match?.[1]??'/srv/cns/runtime-bundles/v/crossnode-control-service.mjs';
      const ver=match?.[2]??'1'.repeat(64);
      const ch=new MockChannel(script,ver);
      channels.push(ch);
      return ch as unknown as ClientChannel;
    },
  } as unknown as Nodes;
  t.after(()=>closeRemoteControlClients(nodes));

  const v1='1'.repeat(64),v2='2'.repeat(64),v3='3'.repeat(64);
  const s1='/srv/cns/runtime-bundles/'+v1+'/crossnode-control-service.mjs';
  const s2='/srv/cns/runtime-bundles/'+v2+'/crossnode-control-service.mjs';
  const s3='/srv/cns/runtime-bundles/'+v3+'/crossnode-control-service.mjs';

  // Open v1 with an active observer session; connect idle v2 and current v3
  const obsAbort=new AbortController();
  t.after(()=>obsAbort.abort());
  await openControlledRuntime({
    nodes,
    record:{node_id:'cloud',node_runtime_hash:binding,project_id:'p1',runtime_directory:'/srv/cns/runtime-dev/s1',lease_sha256:'a'.repeat(64),runner:'/srv/cns/runtime-bundles/'+v1+'/crossnode-persistent-session.mjs',mcpScript:'/srv/cns/runtime-bundles/'+v1+'/crossnode-mcp.mjs',control_script:s1,control_version:v1},
    signal:obsAbort.signal,
    onFrame(){},
  });
  const c2=remoteControlClientFor(nodes,{node_id:'cloud',node_runtime_hash:binding,control_script:s2,control_version:v2});
  const c3=remoteControlClientFor(nodes,{node_id:'cloud',node_runtime_hash:binding,control_script:s3,control_version:v3});
  await c2.connect();
  await c3.connect();
  assert.equal(listRemoteControlClients(nodes,'cloud').length,3);

  // Retire superseded clients keeping v3 as current preparation:
  // v1 MUST stay (active consumer), v2 MUST retire (no consumers/work), v3 MUST stay (keepKeys)
  const keepKeys=new Set([remoteControlClientKey({node_id:'cloud',node_runtime_hash:binding,control_script:s3,control_version:v3})]);
  const firstRetire=retireUnusedRemoteControlClients(nodes,{nodeId:'cloud',keepKeys});
  assert.deepEqual(firstRetire.retired.map(r=>r.control_version),[v2]);
  assert.equal(c2.connected,false);
  assert.equal(c3.connected,true);
  assert.ok(firstRetire.retained.some(r=>r.control_version===v1&&r.reasons.includes('active_consumers')));
  assert.ok(firstRetire.retained.some(r=>r.control_version===v3&&r.reasons.includes('current_preparation')));

  // Even after v1 consumer stops, if v1 is protected as a recoverable durable reference, it is kept
  obsAbort.abort();
  await until(()=>listRemoteControlClients(nodes,'cloud').find(c=>c.control_version===v1)?.consumers===0);
  const protectedRetire=retireUnusedRemoteControlClients(nodes,{nodeId:'cloud',keepKeys,protectedScripts:new Set([s1])});
  assert.equal(protectedRetire.retired.length,0);
  assert.ok(protectedRetire.retained.some(r=>r.control_version===v1&&r.reasons.includes('protected_reference')));

  // Once durable reference is also retired, v1 retires cleanly, leaving only current v3
  const finalRetire=retireUnusedRemoteControlClients(nodes,{nodeId:'cloud',keepKeys});
  assert.deepEqual(finalRetire.retired.map(r=>r.control_version),[v1]);
  assert.deepEqual(listRemoteControlClients(nodes,'cloud').map(c=>c.control_version),[v3]);
});

test('R4: bundle retention planner and cleanup protect current, manifest, inflight, active, durable, and rollback versions and refuse incomplete references',()=>{
  const root='/srv/cns';
  const vCurrent='a'.repeat(64);
  const vActive='b'.repeat(64);
  const vDurable='c'.repeat(64);
  const vInflight='d'.repeat(64);
  const vRollback='e'.repeat(64);
  const vOld='f'.repeat(64);
  const repairSuffix='-repair-12345678-abcd-4000-a000-123456789abc';

  assert.equal(
    extractBundleDirectoryFromScript(root,root+'/runtime-bundles/'+vCurrent+repairSuffix+'/crossnode-persistent-session.mjs'),
    root+'/runtime-bundles/'+vCurrent+repairSuffix,
  );
  assert.equal(extractBundleDirectoryFromScript(root,'/other/path/crossnode-mcp.mjs'),null);

  const inventory:RemoteBundleInventory={
    remote_root:root,
    manifest_bundle_directory:root+'/runtime-bundles/'+vCurrent+repairSuffix,
    cache_hashes_complete:true,
    directories:[
      {name:vCurrent+repairSuffix,path:root+'/runtime-bundles/'+vCurrent+repairSuffix,version:vCurrent,repaired:true,bytes:1000,file_count:5,mtime_ms:600,file_hashes:['1'.repeat(64)]},
      {name:vActive,path:root+'/runtime-bundles/'+vActive,version:vActive,repaired:false,bytes:1000,file_count:5,mtime_ms:500,file_hashes:['2'.repeat(64)]},
      {name:vDurable,path:root+'/runtime-bundles/'+vDurable,version:vDurable,repaired:false,bytes:1000,file_count:5,mtime_ms:400,file_hashes:['3'.repeat(64)]},
      {name:vInflight,path:root+'/runtime-bundles/'+vInflight,version:vInflight,repaired:false,bytes:1000,file_count:5,mtime_ms:300,file_hashes:['4'.repeat(64)]},
      {name:vRollback,path:root+'/runtime-bundles/'+vRollback,version:vRollback,repaired:false,bytes:1000,file_count:5,mtime_ms:200,file_hashes:['5'.repeat(64)]},
      {name:vOld,path:root+'/runtime-bundles/'+vOld,version:vOld,repaired:false,bytes:1500,file_count:5,mtime_ms:100,file_hashes:['6'.repeat(64)]},
    ],
    cache_blobs:[
      {hash:'1'.repeat(64),bytes:200,mtime_ms:600},
      {hash:'6'.repeat(64),bytes:300,mtime_ms:100},
    ],
  };

  // Without complete references: report advisory candidate ONLY, never eligible for deletion
  const incompletePlan=planCnsBundleRetention({
    nodeId:'cloud',remoteRoot:root,inventory,referencesComplete:false,keepRecent:1,
    references:{currentDirectories:[root+'/runtime-bundles/'+vCurrent+repairSuffix]},
  });
  assert.equal(incompletePlan.candidates.length,0);
  const oldIncomplete=incompletePlan.items.find(i=>i.version===vOld)!;
  assert.equal(oldIncomplete.action,'retain');
  assert.equal(oldIncomplete.advisory_candidate,true);
  assert.equal(oldIncomplete.eligible_for_execution,false);
  assert.ok(oldIncomplete.reasons.includes('incomplete_references'));

  // With complete references: ONLY vOld is eligible for cleanup; every protected category retains its exact reason
  const completePlan=planCnsBundleRetention({
    nodeId:'cloud',remoteRoot:root,inventory,referencesComplete:true,keepRecent:1,
    references:{
      currentDirectories:[root+'/runtime-bundles/'+vCurrent+repairSuffix],
      inflightVersions:[vInflight],
      activeWorkerScripts:[{id:'conv-1',scripts:[root+'/runtime-bundles/'+vActive+'/crossnode-persistent-session.mjs']}],
      recoverableDurableTurns:[{id:'sess-9',scripts:[root+'/runtime-bundles/'+vDurable+'/crossnode-persistent-session.mjs']}],
    },
  });
  assert.deepEqual(completePlan.candidates.map(c=>c.version),[vOld]);
  assert.equal(completePlan.items.find(i=>i.version===vCurrent)!.reasons.includes('manifest_installed'),true);
  assert.equal(completePlan.items.find(i=>i.version===vActive)!.reasons.includes('active_worker'),true);
  assert.equal(completePlan.items.find(i=>i.version===vDurable)!.reasons.includes('recoverable_durable_turn'),true);
  assert.equal(completePlan.items.find(i=>i.version===vInflight)!.reasons.includes('inflight_preparation'),true);
  assert.equal(completePlan.items.find(i=>i.version===vRollback)!.reasons.includes('rollback_retention'),true);
  // Because an inflight preparation exists, shared .files cache blobs are conservatively retained
  assert.equal(completePlan.reclaimable_cache_blobs.length,0);

  // Without inflight preparation, unreferenced cache blob '6'.repeat(64) becomes reclaimable while '1'.repeat(64) stays protected
  const steadyPlan=planCnsBundleRetention({
    nodeId:'cloud',remoteRoot:root,inventory,referencesComplete:true,keepRecent:1,
    references:{
      currentDirectories:[root+'/runtime-bundles/'+vCurrent+repairSuffix],
      activeWorkerScripts:[{id:'conv-1',scripts:[root+'/runtime-bundles/'+vActive+'/crossnode-persistent-session.mjs']}],
      recoverableDurableTurns:[
        {id:'sess-9',scripts:[root+'/runtime-bundles/'+vDurable+'/crossnode-persistent-session.mjs']},
        {id:'sess-10',scripts:[root+'/runtime-bundles/'+vInflight+'/crossnode-persistent-session.mjs']},
      ],
    },
  });
  assert.deepEqual(steadyPlan.reclaimable_cache_blobs.map(b=>b.hash),['6'.repeat(64)]);

  // Verify Linux inventory + cleanup remote programs in isolated VM:
  // deletes ONLY vOld & unreferenced blob; refuses to delete manifest dir or dir with unexpected non-bundle file
  type FsEntry={bytes?:Buffer;directory?:boolean;uid:number;mode:number;mtimeMs:number};
  const entries=new Map<string,FsEntry>();
  const mkdir=(p:string,mtimeMs=100)=>{if(!entries.has(p))entries.set(p,{directory:true,uid:1000,mode:0o700,mtimeMs});};
  mkdir('/');mkdir('/home');mkdir('/home/dev');mkdir('/home/dev/.local');mkdir('/home/dev/.local/share');
  mkdir('/home/dev/.local/share/crossnode-cns');mkdir('/home/dev/.local/share/crossnode-cns/installations');
  mkdir('/srv');mkdir(root);mkdir(root+'/runtime-bundles');mkdir(root+'/runtime-bundles/.files');
  const manifestPath=cnsInstallationPath('/home/dev',root);
  entries.set(manifestPath,{bytes:Buffer.from(JSON.stringify({bundle_directory:root+'/runtime-bundles/'+vCurrent})),uid:1000,mode:0o600,mtimeMs:500});
  for(const [ver,mtimeMs] of [[vCurrent,500],[vOld,100]] as const){
    mkdir(root+'/runtime-bundles/'+ver,mtimeMs);
    entries.set(root+'/runtime-bundles/'+ver+'/crossnode-mcp.mjs',{bytes:Buffer.from('mcp-'+ver),uid:1000,mode:0o600,mtimeMs});
  }
  const vUnexpected='9'.repeat(64);
  mkdir(root+'/runtime-bundles/'+vUnexpected,50);
  entries.set(root+'/runtime-bundles/'+vUnexpected+'/user-note.txt',{bytes:Buffer.from('keep'),uid:1000,mode:0o600,mtimeMs:50});
  entries.set(root+'/runtime-bundles/.files/'+'6'.repeat(64),{bytes:Buffer.from('old-blob'),uid:1000,mode:0o600,mtimeMs:100});

  const err=(code:string)=>Object.assign(Error(code),{code});
  const read=(p:string)=>{const e=entries.get(p);if(!e)throw err('ENOENT');return e;};
  const fakeFs={
    lstatSync:(p:string)=>{const e=read(p);return{uid:e.uid,mode:e.mode,size:e.bytes?.length??0,mtimeMs:e.mtimeMs,isDirectory:()=>!!e.directory,isFile:()=>!!e.bytes,isSymbolicLink:()=>false};},
    readdirSync:(p:string)=>{
      read(p);const prefix=p.endsWith('/')?p:p+'/';const out=new Set<string>();
      for(const k of entries.keys()){if(k.startsWith(prefix)){const r=k.slice(prefix.length);if(r&&!r.includes('/'))out.add(r);}}
      return [...out];
    },
    readFileSync:(p:string,enc?:string)=>{const b=read(p).bytes!;return enc?b.toString(enc as BufferEncoding):b;},
    unlinkSync:(p:string)=>{read(p);entries.delete(p);},
    rmdirSync:(p:string)=>{read(p);entries.delete(p);},
  };
  let invOut='';
  vm.runInNewContext('(function(){'+cnsBundleInventoryProgram({root,user:'dev'})+'})()',{
    Buffer,require:(n:string)=>n==='fs'?fakeFs:n==='path'?path.posix:n==='os'?{userInfo:()=>({username:'dev',homedir:'/home/dev'})}:{createHash},
    process:{platform:'linux',getuid:()=>1000},console:{log:(l:string)=>{invOut=l;}},
  });
  const invParsed=JSON.parse(invOut);
  assert.equal(invParsed.ok,true);
  assert.equal(invParsed.manifest_bundle_directory,root+'/runtime-bundles/'+vCurrent);
  assert.equal(invParsed.directories.length,3);

  let cleanOut='';
  vm.runInNewContext('(function(){'+cnsBundleCleanupProgram({root,user:'dev',directories:[vCurrent,vOld,vUnexpected],blobs:['6'.repeat(64)]})+'})()',{
    Buffer,require:(n:string)=>n==='fs'?fakeFs:n==='path'?path.posix:n==='os'?{userInfo:()=>({username:'dev',homedir:'/home/dev'})}:{createHash},
    process:{platform:'linux',getuid:()=>1000},console:{log:(l:string)=>{cleanOut=l;}},
  });
  const cleanParsed=JSON.parse(cleanOut);
  assert.equal(cleanParsed.ok,true);
  assert.deepEqual(cleanParsed.deleted_directories,[root+'/runtime-bundles/'+vOld]);
  assert.deepEqual(cleanParsed.skipped_directories,[vCurrent,vUnexpected],'must skip live manifest bundle and dir with unexpected files');
  assert.deepEqual(cleanParsed.deleted_blobs,['6'.repeat(64)]);
  assert.equal(entries.has(root+'/runtime-bundles/'+vCurrent+'/crossnode-mcp.mjs'),true);
  assert.equal(entries.has(root+'/runtime-bundles/'+vUnexpected+'/user-note.txt'),true);
  assert.equal(entries.has(root+'/runtime-bundles/'+vOld),false);
});

// ---------------------------------------------------------------------------
// R5: Structured diagnostics distinguish permission denied, disk full,
//     bundle changed, and connection loss without leaking secret test values
// ---------------------------------------------------------------------------

test('R5: runtime diagnostics distinguish EACCES, ENOSPC, bundle change, and disconnect without leaking secrets',async t=>{
  const secret='SUPER_SECRET_TOKEN_987654321';
  assert.equal(mapControlRuntimeErrorCode(Object.assign(Error('cannot access '+secret),{code:'EACCES'})),'RUNTIME_PERMISSION_DENIED');
  assert.equal(mapControlRuntimeErrorCode(Object.assign(Error('no space on '+secret),{code:'ENOSPC'})),'RUNTIME_DISK_FULL');
  assert.equal(controlStartupDiagnostic(Object.assign(Error('no space on '+secret),{code:'ENOSPC'}),'daemon_bootstrap').code,'RUNTIME_DISK_FULL');

  const f=await serviceFixture(t);
  const rt=await f.makeRuntime('diag-rt');

  // Wrap real socket as a ClientChannel for RemoteControlClient so we verify full client+server attribution
  const sockets:net.Socket[]=[];
  const client=new RemoteControlClient({
    open:async()=>{
      const sock=net.connect(f.service.paths.socket);
      await new Promise<void>((yes,no)=>{sock.once('connect',yes);sock.once('error',no);});
      sockets.push(sock);
      const wrapped=Object.assign(sock,{stderr:new PassThrough(),close(){sock.destroy();}});
      return wrapped as unknown as ClientChannel;
    },
    expectedRoot:f.root,
    expectedVersion:sha(f.root),
    expectedBinding:'sha256:'+sha(f.root),
    connectTimeoutMs:2000,
    requestTimeoutMs:2000,
  });
  t.after(()=>client.close());

  const observedDiagnostics:Readonly<RemoteControlDiagnostic>[]=[];
  client.onDiagnostic(d=>observedDiagnostics.push(d));
  const hello=await client.connect();

  // 1. Permission denied (EACCES) with secret in raw OS error message
  const origWrite=RemoteControlRuntime.prototype.write;
  let injectedError:Error|undefined;
  t.mock.method(RemoteControlRuntime.prototype,'write',function(this:RemoteControlRuntime,...args:Parameters<typeof origWrite>){
    if(injectedError)throw injectedError;
    return origWrite.apply(this,args);
  });

  injectedError=Object.assign(Error('EACCES: '+secret),{code:'EACCES'});
  await assert.rejects(client.request('write',{record:rt.record,name:'x.json'},undefined,Buffer.from('{}')),error=>{
    const e=error as any;
    assert.equal(e.code,'RUNTIME_PERMISSION_DENIED');
    assert.equal(e.delivery,'rejected');
    assert.equal(e.phase,'write');
    assert.doesNotMatch(e.message,new RegExp(secret));
    return true;
  });

  // 2. Disk full (ENOSPC) with secret in raw OS error message
  injectedError=Object.assign(Error('ENOSPC: '+secret),{code:'ENOSPC'});
  await assert.rejects(client.request('write',{record:rt.record,name:'x.json'},undefined,Buffer.from('{}')),error=>{
    const e=error as any;
    assert.equal(e.code,'RUNTIME_DISK_FULL');
    assert.equal(e.delivery,'rejected');
    assert.equal(e.phase,'write');
    assert.doesNotMatch(e.message,new RegExp(secret));
    return true;
  });
  injectedError=undefined;

  // 3. Bundle changed during start_checked
  const bundleDir=path.join(f.root,'runtime-bundles','c'.repeat(64));
  await fs.mkdir(bundleDir,{recursive:true,mode:0o700});
  const files=Object.fromEntries(RUNTIME_BUNDLE_FILES.map(n=>[n,Buffer.from('v '+n)]));
  for(const [n,b] of Object.entries(files))await fs.writeFile(path.join(bundleDir,n),b,{mode:0o600});
  await fs.writeFile(path.join(bundleDir,'crossnode-mcp.mjs'),Buffer.from('X'.repeat(files['crossnode-mcp.mjs'].length)));
  await assert.rejects(client.request('start_checked',{
    record:rt.record,
    bootstrap:JSON.stringify(rt.bootstrap),
    bundle:{
      roots:[bundleDir],
      hashes:Object.fromEntries(Object.entries(files).map(([n,b])=>[n,sha(b)])),
      sizes:Object.fromEntries(Object.entries(files).map(([n,b])=>[n,b.length])),
    },
  }),error=>{
    const e=error as any;
    assert.equal(e.code,'RUNTIME_BUNDLE_CHANGED');
    assert.equal(e.delivery,'rejected');
    assert.equal(e.phase,'start');
    return true;
  });

  // Query daemon's own read-only diagnostics RPC before disconnecting
  const serverDiag=await client.request('diagnostics',{});
  assert.equal(serverDiag.epoch,hello.epoch);
  assert.ok(serverDiag.recent_errors.some((e:any)=>e.code==='RUNTIME_PERMISSION_DENIED'&&e.phase==='write'));
  assert.ok(serverDiag.recent_errors.some((e:any)=>e.code==='RUNTIME_DISK_FULL'&&e.phase==='write'));
  assert.ok(serverDiag.recent_errors.some((e:any)=>e.code==='RUNTIME_BUNDLE_CHANGED'&&e.phase==='start'));
  assert.doesNotMatch(JSON.stringify(serverDiag),new RegExp(secret));

  // 4. Connection loss mid-request -> outcome 'unknown', code 'DISCONNECTED'
  const origStart=RemoteControlRuntime.prototype.startChecked;
  t.mock.method(RemoteControlRuntime.prototype,'startChecked',async function(this:RemoteControlRuntime,...args:Parameters<typeof origStart>){
    sockets.at(-1)?.destroy();
    await delay(50);
    return origStart.apply(this,args);
  });
  await assert.rejects(client.request('start_checked',{record:rt.record,bootstrap:JSON.stringify(rt.bootstrap)}),{
    code:'DISCONNECTED',delivery:'unknown',
  });

  // Verify client diagnostic ring distinguishes all 4 causes, links request_id/epoch/versions/timings, and leaks zero secrets
  assert.equal(observedDiagnostics.length,4);
  assert.deepEqual(observedDiagnostics.map(d=>[d.code,d.outcome,d.phase]),[
    ['RUNTIME_PERMISSION_DENIED','rejected','write'],
    ['RUNTIME_DISK_FULL','rejected','write'],
    ['RUNTIME_BUNDLE_CHANGED','rejected','start'],
    ['DISCONNECTED','unknown','rpc'],
  ]);
  for(const item of observedDiagnostics){
    assert.ok(item.request_id,'diagnostic must correlate request_id');
    assert.equal(item.target_version,sha(f.root));
    assert.ok(item.elapsed_ms>=0);
  }
  assert.equal(observedDiagnostics[0].service_epoch,hello.epoch);
  assert.equal(typeof observedDiagnostics[0].server_ms,'number');
  assert.equal(typeof observedDiagnostics[0].queue_ms,'number');
  assert.doesNotMatch(JSON.stringify(observedDiagnostics),new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(f.service.recentDiagnostics()),new RegExp(secret));

  // Verify ConversationRuntimes records structured prepareCns diagnostics without leaking secret test values
  const dummyConfig=nodeSchema.parse({id:'cloud',name:'Cloud',host:'example.test',username:'dev',host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:'/srv/cns',remote_node:'/usr/bin/node'});
  const pool=new ConversationRuntimes({config:()=>dummyConfig,live:new Map()} as unknown as Nodes);
  t.after(()=>pool.close());
  const internal=pool as any;
  const dummyFiles=Object.fromEntries([...RUNTIME_BUNDLE_FILES].sort().map(name=>[name,Buffer.from('b '+name)]));
  const dummyVer=sha(JSON.stringify(Object.fromEntries(Object.keys(dummyFiles).sort().map(n=>[n,sha(dummyFiles[n])]))));
  t.mock.method(internal.bundles,'preparationIdentity',async()=>dummyVer);
  t.mock.method(internal,'bundleFiles',async()=>dummyFiles);
  t.mock.method(internal,'prepareExecution',async()=>{throw Object.assign(Error('ENOSPC: '+secret),{code:'ENOSPC'});});
  const emitted:any[]=[];
  pool.onControlDiagnostic=entry=>emitted.push(entry);
  await assert.rejects(pool.prepareCns('cloud'));
  assert.equal(emitted.length,1);
  assert.equal(emitted[0].node_id,'cloud');
  assert.equal(emitted[0].method,'prepare_cns');
  assert.equal(emitted[0].phase,'prepare_layout');
  assert.equal(emitted[0].code,'RUNTIME_DISK_FULL');
  assert.equal(emitted[0].target_version,dummyVer);
  assert.doesNotMatch(JSON.stringify(pool.recentControlDiagnostics('cloud')),new RegExp(secret));
});
