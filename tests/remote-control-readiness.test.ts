import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {Duplex,PassThrough} from 'node:stream';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {ClientChannel} from 'ssh2';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {nodeSchema,nodeRuntimeHash,type NodeConfig,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {ensureRemoteControlConnection} from '../packages/coordinator/src/remote-control-readiness.ts';
import {closeRemoteControlClients,verifyAvailableRemoteBundle} from '../packages/coordinator/src/remote-controlled-runtime.ts';

const bytes=Buffer.from('synthetic control fixture'),version=createHash('sha256').update(bytes).digest('hex');
class Channel extends Duplex{
  stderr=new PassThrough();decoder=new ControlFrameDecoder();handler:(frame:ControlFrame,channel:Channel)=>void;
  constructor(handler:(frame:ControlFrame,channel:Channel)=>void){super();this.handler=handler;}
  _read(){}
  _write(bytes:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){try{for(const frame of this.decoder.push(bytes))this.handler(frame,this);done();}catch(error){done(error as Error);}}
  reply(id:string,result:unknown){if(!this.destroyed)this.push(encodeControlFrame({type:'response',id,ok:true,result}));}
  close(){this.destroy();}
}
async function until(check:()=>boolean){for(let i=0;i<200;i++){if(check())return;await delay(5);}throw Error('Readiness fixture did not advance');}
function fixture(t:TestContext,handler?:(frame:ControlFrame,channel:Channel)=>boolean){
  let config=nodeSchema.parse({id:'scratch',name:'Fixture',host:'fixture.invalid',port:22,username:'root',execution_user:'dev',
    host_key_sha256:'SHA256:'+'a'.repeat(43),remote_platform:'linux',remote_root:'/home/dev/crossnode',remote_node:'/usr/bin/node'});
  let replyConfig=config,uid=1000,beforeConnect:(()=>void)|undefined;
  const commands:string[]=[],frames:ControlFrame[]=[],channels:Channel[]=[],aborts:AbortController[]=[];
  const hello=()=>({protocol:1,root:replyConfig.remote_root,version,binding:nodeRuntimeHash(replyConfig),epoch:'ready-fixture',uid,
    capabilities:['inspect','start','start_checked','attach','stage','commit','verify_bundle']});
  const nodes={config:()=>config,ensureConnected:async()=>{beforeConnect?.();},exec:async(_id:string,command:string)=>{
    commands.push(command);const channel=new Channel((frame,c)=>{frames.push(frame);queueMicrotask(()=>{
      if(c.destroyed||handler?.(frame,c))return;
      if(frame.meta.method==='hello')c.reply(frame.meta.id,hello());
      else if(frame.meta.method==='verify_bundle')c.reply(frame.meta.id,{directory:frame.meta.params.roots[0]});
      else throw Error('Readiness must never dispatch a worker or project tool');
    });});channels.push(channel);return channel as unknown as ClientChannel;
  },forward:()=>{throw Error('Readiness must not create project tools');}} as unknown as Nodes;
  const options=(extra:Partial<Parameters<typeof ensureRemoteControlConnection>[0]>={})=>{
    const abort=new AbortController();aborts.push(abort);
    return{nodes,nodeId:config.id,bundleDirectory:config.remote_root,controlBytes:bytes,signal:abort.signal,executionUid:1000,...extra};
  };
  t.after(()=>{for(const abort of aborts)abort.abort();closeRemoteControlClients(nodes);for(const channel of channels)channel.close();});
  return{nodes,commands,frames,channels,options,hello,config:()=>config,
    change:(patch:Partial<NodeConfig>)=>{config={...config,...patch};},replyAs:(value:NodeConfig)=>{replyConfig=value;},
    uid:(value:number)=>{uid=value;},beforeConnect:(value:()=>void)=>{beforeConnect=value;}};
}

test('runtime readiness performs a real hello and retains the shared authenticated proxy without a lease',async t=>{
  const f=fixture(t),first=await ensureRemoteControlConnection(f.options()),second=await ensureRemoteControlConnection(f.options());
  assert.equal(first?.uid,1000);assert.deepEqual(second,first);assert.equal(f.commands.length,1);
  assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello']);assert.deepEqual(f.frames[0].meta.params,{});
  assert.match(f.commands[0],/runuser -u 'dev'/);assert.match(f.commands[0],/--connect/);
  assert.doesNotMatch(f.commands[0],/control_lease|runtime_directory|session_id/);assert.equal(f.channels[0].destroyed,false);
  const request={roots:[f.config().remote_root],hashes:{'crossnode-control-service.mjs':version},sizes:{'crossnode-control-service.mjs':bytes.length}};
  assert.deepEqual(await verifyAvailableRemoteBundle(f.nodes,f.config().id,request,new AbortController().signal),{directory:f.config().remote_root});
  assert.equal(f.commands.length,1);assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello','verify_bundle']);
});

test('noncanonical saved roots keep their legacy preparation without probing a controller',async t=>{
  for(const patch of [{remote_root:'/home/dev//crossnode'},{remote_root:'/home/dev/./crossnode'}]){
    const f=fixture(t);f.change(patch);assert.equal(await ensureRemoteControlConnection(f.options()),undefined);assert.equal(f.commands.length,0);assert.equal(f.frames.length,0);
  }
});

test('Windows nodes connect to CNS over PowerShell remoteCommand and retain the shared proxy',async t=>{
  const f=fixture(t);
  f.change({remote_platform:'windows',username:'atk',execution_user:'atk',remote_root:'C:/Users/atk/.crossnode',remote_node:'C:/Program Files/nodejs/node.exe'});
  f.replyAs(f.config());f.uid(0);
  const first=await ensureRemoteControlConnection(f.options({bundleDirectory:'C:/Users/atk/.crossnode/runtime-bundles/abc',executionUid:undefined}));
  assert.equal(first?.root,'C:/Users/atk/.crossnode');assert.equal(first?.uid,0);
  assert.equal(f.commands.length,1);assert.match(f.commands[0],/^powershell\.exe /);
  assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello']);assert.equal(f.channels[0].destroyed,false);
  const request={roots:['C:/Users/atk/.crossnode/runtime-bundles/abc'],hashes:{'crossnode-control-service.mjs':version},sizes:{'crossnode-control-service.mjs':bytes.length}};
  assert.deepEqual(await verifyAvailableRemoteBundle(f.nodes,f.config().id,request,new AbortController().signal),{directory:'C:/Users/atk/.crossnode/runtime-bundles/abc'});
  assert.equal(f.commands.length,1);assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello','verify_bundle']);
});

test('Windows password-authenticated nodes run --ensure-logon over stdin before --connect without putting password in SSH command',async t=>{
  const f=fixture(t);
  f.change({remote_platform:'windows',username:'CORP\\atk',execution_user:'CORP\\atk',remote_root:'C:/Users/atk/.crossnode',remote_node:'C:/Program Files/nodejs/node.exe'});
  f.replyAs(f.config());f.uid(0);
  const secret='Readiness-Secret-Never-Argv-42!';
  const logonPayloads:string[]=[];
  const origExec=f.nodes.exec.bind(f.nodes);
  (f.nodes as any).windowsLogonCredential=async()=>({username:'atk',domain:'CORP',password:secret});
  (f.nodes as any).exec=async(id:string,command:string,opts?:unknown)=>{
    assert.equal(command.includes(secret),false,'Password must not appear in SSH exec command');
    if(f.commands.length===0){
      f.commands.push(command);
      const chunks:Buffer[]=[];
      const ensureCh=new Duplex({
        read(){},
        write(chunk:Buffer,_enc,done){chunks.push(Buffer.from(chunk));done();},
        final(done){logonPayloads.push(Buffer.concat(chunks).toString('utf8'));done();queueMicrotask(()=>ensureCh.emit('close',0));},
      }) as Duplex&{stderr:PassThrough;close:()=>void};
      ensureCh.stderr=new PassThrough();
      ensureCh.close=()=>ensureCh.destroy();
      return ensureCh as unknown as ClientChannel;
    }
    return origExec(id,command,opts as any);
  };
  const first=await ensureRemoteControlConnection(f.options({bundleDirectory:'C:/Users/atk/.crossnode/runtime-bundles/abc',executionUid:undefined}));
  assert.equal(first?.root,'C:/Users/atk/.crossnode');
  assert.equal(f.commands.length,2);
  const ensurePs = Buffer.from(f.commands[0].split('-EncodedCommand ')[1], 'base64').toString('utf16le');
  assert.match(ensurePs,/--ensure-logon/);
  assert.equal(logonPayloads.length,1);
  const header=JSON.parse(logonPayloads[0].split('\n')[0]);
  assert.equal(header.u,'atk');assert.equal(header.d,'CORP');assert.equal(header.p,secret);
  assert.match(header.hash,/^[a-f0-9]{16}$/);assert.ok(typeof header.compile_b64==='string'&&header.compile_b64.length>100);
});

test('onboarding uses final runtime paths and final node binding while preserving its scratch SSH identity',async t=>{
  const f=fixture(t),configuration={...f.config(),id:'final-node',name:'Final',remote_root:'/home/dev/installed',remote_node:'/opt/node/bin/node',remote_claude:'/home/dev/.local/bin/claude'};
  f.replyAs(configuration);
  const result=await ensureRemoteControlConnection(f.options({configuration,bundleDirectory:configuration.remote_root}));
  assert.equal(result?.binding,nodeRuntimeHash(configuration));assert.equal(result?.root,configuration.remote_root);
  assert.match(f.commands[0],/'\/opt\/node\/bin\/node'/);assert.ok(f.commands[0].includes(configuration.remote_root+'/crossnode-control-service.mjs'));
  assert.ok(f.commands[0].includes(nodeRuntimeHash(configuration)));assert.equal(f.channels[0].destroyed,true);
  assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello']);assert.equal(f.config().remote_root,'/home/dev/crossnode');
});

test('onboarding override cannot change the host, credentials, execution account or platform',async t=>{
  const f=fixture(t);
  const patches:Partial<NodeConfig>[]=[{host:'another.invalid'},{port:23},{username:'dev'},{execution_user:'another'},
    {host_key_sha256:'SHA256:'+'b'.repeat(43)},{private_key_file:'D:/fixture/key'}, {remote_platform:'windows'}];
  for(const patch of patches)await assert.rejects(ensureRemoteControlConnection(f.options({configuration:{...f.config(),...patch}})),{code:'NODE_CONFIG_CHANGED'});
  assert.equal(f.commands.length,0);assert.equal(f.frames.length,0);
});

test('a scratch configuration change before dispatch refuses the probe without opening a proxy',async t=>{
  const f=fixture(t),configuration={...f.config(),remote_root:'/home/dev/final'};
  f.beforeConnect(()=>f.change({remote_node:'/changed/node'}));
  await assert.rejects(ensureRemoteControlConnection(f.options({configuration,bundleDirectory:configuration.remote_root})),{code:'NODE_CONFIG_CHANGED'});
  assert.equal(f.commands.length,0);
});

test('a scratch configuration change during hello cannot publish readiness and closes only the temporary proxy',async t=>{
  let f!:ReturnType<typeof fixture>;
  f=fixture(t,(frame,c)=>{if(frame.meta.method!=='hello')return false;f.change({remote_root:'/changed/scratch'});c.reply(frame.meta.id,f.hello());return true;});
  const configuration={...f.config(),remote_root:'/home/dev/final'};f.replyAs(configuration);
  await assert.rejects(ensureRemoteControlConnection(f.options({configuration,bundleDirectory:configuration.remote_root})),{code:'NODE_CONFIG_CHANGED'});
  assert.equal(f.channels.length,1);assert.equal(f.channels[0].destroyed,true);assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello']);
});

test('the real control UID must equal the execution UID verified by preparation',async t=>{
  for(const temporary of [false,true]){
    const f=fixture(t);f.uid(0);
    await assert.rejects(ensureRemoteControlConnection(f.options(temporary?{configuration:{...f.config()}}:{})),{code:'EXECUTION_USER_MISMATCH'});
    assert.equal(f.channels[0].destroyed,true);assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello']);
  }
});

test('cancelling one shared readiness waiter preserves another and does not restart the handshake',async t=>{
  let pending:{frame:ControlFrame;channel:Channel}|undefined;
  const f=fixture(t,(frame,channel)=>{if(frame.meta.method!=='hello')return false;pending={frame,channel};return true;}),one=new AbortController(),two=new AbortController();
  const first=ensureRemoteControlConnection(f.options({signal:one.signal})),second=ensureRemoteControlConnection(f.options({signal:two.signal}));
  await until(()=>!!pending);one.abort();await assert.rejects(first,{code:'CANCELLED'});
  pending!.channel.reply(pending!.frame.meta.id,f.hello());assert.equal((await second)?.uid,1000);
  assert.equal(f.commands.length,1);assert.equal(f.frames.length,1);assert.equal(f.channels[0].destroyed,false);
});

test('cancelling onboarding closes its temporary proxy without sending stop or runtime requests',async t=>{
  const f=fixture(t,frame=>frame.meta.method==='hello'),abort=new AbortController();
  const ready=ensureRemoteControlConnection(f.options({configuration:{...f.config()},signal:abort.signal}));
  await until(()=>f.frames.length===1);abort.abort();await assert.rejects(ready,{code:'CANCELLED'});
  assert.equal(f.channels[0].destroyed,true);assert.deepEqual(f.frames.map(frame=>frame.meta.method),['hello']);
});

test('invalid UID and a bundle outside the configured root fail before any proxy starts',async t=>{
  const f=fixture(t);
  for(const executionUid of [-1,1.2,NaN])await assert.rejects(ensureRemoteControlConnection(f.options({executionUid})),{code:'INVALID_CONFIG'});
  for(const bundleDirectory of ['/home/dev/foreign','relative','/home/dev/crossnode/../foreign'])
    await assert.rejects(ensureRemoteControlConnection(f.options({bundleDirectory})),{code:'INVALID_CONFIG'});
  assert.equal(f.commands.length,0);
});
