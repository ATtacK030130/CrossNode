import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {createHash,randomBytes} from 'node:crypto';
import type {ClientChannel} from 'ssh2';
import {RemoteControlClient,type RemoteControlTiming} from '../packages/coordinator/src/remote-control-client.ts';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {startRemoteControlService} from '../packages/agent-host/src/remote-control-service.ts';
import {RemoteControlRuntime} from '../packages/agent-host/src/remote-control-runtime.ts';

const root='/home/dev/control-fixture',version='a'.repeat(64);
const hello={protocol:1,root,version,epoch:'fixture',uid:1000,capabilities:['inspect','start','stage','commit','owner','discard']};
class Channel extends Duplex{
  stderr=new PassThrough();frames:ControlFrame[]=[];decoder=new ControlFrameDecoder();
  handler:(frame:ControlFrame,channel:Channel)=>void;
  constructor(handler:(frame:ControlFrame,channel:Channel)=>void){super();this.handler=handler;}
  _read(){}
  _write(bytes:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){
    try{for(const frame of this.decoder.push(bytes)){this.frames.push(frame);if(frame.meta.method==='hello')this.reply(frame.meta.id,hello,{server_ms:1,queue_ms:2});else this.handler(frame,this);}done();}catch(e){done(e as Error);}
  }
  reply(id:string,result:unknown,timing?:unknown){this.push(encodeControlFrame({type:'response',id,ok:true,result,...(timing===undefined?{}:{timing})}));}
  close(){this.destroy();}
}
const clientFor=(open:()=>Promise<Channel>)=>new RemoteControlClient({open:async()=>await open() as unknown as ClientChannel,
  expectedRoot:root,expectedVersion:version,connectTimeoutMs:2000,requestTimeoutMs:2000});

test('RPC timing is scoped, sanitized and independent of observer failure or old-server metadata',async()=>{
  const channel=new Channel((frame,c)=>{
    const timing=frame.meta.params.timing;
    c.reply(frame.meta.id,{accepted:true},timing);
  });
  const client=clientFor(async()=>channel),global:Readonly<RemoteControlTiming>[]=[],scoped:Readonly<RemoteControlTiming>[]=[];
  client.onTiming(()=>{throw Error('observer failure');});
  client.onTiming(t=>global.push(t));
  try{
    await client.connect();global.length=0;
    assert.deepEqual(await client.request('inspect',{secret:'PRIVATE',timing:{server_ms:3.25,queue_ms:4.5}},undefined,undefined,t=>scoped.push(t)),{accepted:true});
    await client.request('owner',{});
    assert.equal(scoped.length,1);assert.equal(scoped[0].method,'inspect');
    assert.equal(scoped[0].server_ms,3.25);assert.equal(scoped[0].queue_ms,4.5);
    assert.equal(scoped[0].outcome,'succeeded');assert.ok(scoped[0].elapsed_ms>=0);
    assert.ok(global.some(t=>t.method==='owner'&&t.server_ms===undefined));
    assert.doesNotMatch(JSON.stringify(global),/PRIVATE|secret|accepted|fixture/);
    for(const timing of [null,[],{server_ms:-1,queue_ms:0},{server_ms:1,queue_ms:Infinity},{server_ms:'2',queue_ms:0},
      {server_ms:86400001,queue_ms:0},{server_ms:0,queue_ms:0,private:'PRIVATE'}]){
      const seen:Readonly<RemoteControlTiming>[]=[];
      assert.deepEqual(await client.request('inspect',{timing},undefined,undefined,t=>seen.push(t)),{accepted:true});
      assert.equal(seen.length,1);assert.equal(seen[0].server_ms,undefined);assert.equal(seen[0].queue_ms,undefined);
    }
  }finally{client.close();}
});

test('proxy opening, hello and shared connect waits are measured separately without duplicate handshakes',async()=>{
  let release!:(c:Channel)=>void,opens=0;
  const channel=new Channel(()=>{}),client=clientFor(async()=>{opens++;return new Promise(r=>release=r);});
  const first:Readonly<RemoteControlTiming>[]=[],joined:Readonly<RemoteControlTiming>[]=[],reused:Readonly<RemoteControlTiming>[]=[];
  try{
    const a=client.connect(undefined,t=>first.push(t)),b=client.connect(undefined,t=>joined.push(t));
    await delay(10);release(channel);await Promise.all([a,b]);
    assert.equal(opens,1);assert.equal(channel.frames.filter(f=>f.meta.method==='hello').length,1);
    for(const set of [first,joined]){
      assert.deepEqual(set.map(t=>t.method),['proxy_connect','hello','connect']);
      assert.ok(set[0].elapsed_ms>=0);assert.equal(set[1].server_ms,1);assert.equal(set[1].queue_ms,2);
    }
    assert.ok(first.every(t=>t.shared===false));assert.ok(joined.every(t=>t.shared===true));
    await client.connect(undefined,t=>reused.push(t));
    assert.deepEqual(reused,[{method:'connect',elapsed_ms:0,outcome:'succeeded',reused:true,shared:false}]);
  }finally{client.close();}
});

test('a lost request reports unknown once and timing cannot replay the mutation',async()=>{
  const channel=new Channel((_frame,c)=>c.close()),client=clientFor(async()=>channel),seen:Readonly<RemoteControlTiming>[]=[];
  try{
    await assert.rejects(client.request('start',{},undefined,undefined,t=>seen.push(t)),{code:'DISCONNECTED',delivery:'unknown'});
    assert.equal(seen.length,1);assert.equal(seen[0].method,'start');assert.equal(seen[0].outcome,'unknown');
    assert.equal(channel.frames.filter(f=>f.meta.method==='start').length,1);
  }finally{client.close();}
});

async function serverFixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-control-timing-'));await fs.chmod(directory,0o700);
  const runtimeDirectory=path.join(directory,'runtime');await fs.mkdir(runtimeDirectory,{mode:0o700});
  const hash=(s:string)=>createHash('sha256').update(s).digest('hex'),lease=randomBytes(24).toString('hex');
  const record={runtime_directory:runtimeDirectory,lease_sha256:hash(lease),runner:path.join(directory,'crossnode-persistent-session.mjs')};
  const bootstrap={protocol_version:3,durable:true,parent_stdin:false,runtime_directory:runtimeDirectory,control_lease:lease,command_file:path.join(runtimeDirectory,'runtime-command-'+lease+'.json')};
  await fs.writeFile(path.join(runtimeDirectory,'runtime-bootstrap.json'),JSON.stringify(bootstrap),{mode:0o600});
  const service=await startRemoteControlService({root:directory,version:hash(directory),binding:'sha256:'+hash(directory)});
  const socket=net.connect(service.paths.socket),decoder=new ControlFrameDecoder(),responses:any[]=[];
  await new Promise<void>((yes,no)=>{socket.once('connect',yes);socket.once('error',no);});
  socket.on('data',bytes=>{for(const f of decoder.push(bytes))responses.push(f.meta);});socket.on('error',()=>{});
  t.after(async()=>{socket.destroy();await service.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    await fs.rm(directory,{recursive:true});assert.equal(path.dirname(service.paths.directory),os.tmpdir());await fs.rm(service.paths.directory,{recursive:true,force:true});});
  return{socket,responses,record,bootstrap,lease};
}
async function until(check:()=>boolean){for(let n=0;n<200;n++){if(check())return;await delay(5);}throw Error('Timing fixture did not complete');}

test('server queue time is distinct from request handler time',async t=>{
  const f=await serverFixture(t);let clock=100;
  t.mock.method(performance,'now',()=>clock);
  t.mock.method(RemoteControlRuntime.prototype,'inspect',()=>{clock+=7;return{existing:false,bootstrap_sha256:null,owner:null};});
  const request=(id:string)=>encodeControlFrame({type:'request',id,method:'inspect',params:{record:f.record}});
  f.socket.write(Buffer.concat([request('one'),request('two')]));
  await until(()=>f.responses.length===2);
  assert.deepEqual(f.responses[0].timing,{server_ms:7,queue_ms:0});
  assert.deepEqual(f.responses[1].timing,{server_ms:7,queue_ms:7});
});

test('streamed stage server time excludes gaps waiting for incoming data',async t=>{
  const f=await serverFixture(t);let clock=100,staged=false,chunks=0;
  t.mock.method(performance,'now',()=>clock);
  const stage=RemoteControlRuntime.prototype.stage,chunk=RemoteControlRuntime.prototype.chunk,finish=RemoteControlRuntime.prototype.finishStage;
  t.mock.method(RemoteControlRuntime.prototype,'stage',function(this:RemoteControlRuntime,...args:Parameters<typeof stage>){clock+=3;staged=true;return stage.apply(this,args);});
  t.mock.method(RemoteControlRuntime.prototype,'chunk',function(this:RemoteControlRuntime,...args:Parameters<typeof chunk>){clock+=2;chunks++;return chunk.apply(this,args);});
  t.mock.method(RemoteControlRuntime.prototype,'finishStage',function(this:RemoteControlRuntime,...args:Parameters<typeof finish>){clock+=5;return finish.apply(this,args);});
  const id='stage-test',files=[{name:'turn.token',bytes:Buffer.from('private')},{name:'turn.bridge.json',bytes:Buffer.from('{}')},
    {name:'turn.mcp.json',bytes:Buffer.from('{}')},{name:path.basename(f.bootstrap.command_file),bytes:Buffer.from(JSON.stringify({id:'turn',input:{dsh_lease_id:f.lease}}))}];
  f.socket.write(encodeControlFrame({type:'request',id,method:'stage',params:{record:f.record,files:files.map(x=>({name:x.name,size:x.bytes.length}))}}));
  await until(()=>staged);clock+=10000;
  for(let index=0;index<files.length;index++){
    f.socket.write(encodeControlFrame({type:'chunk',id,index,offset:0},files[index].bytes));
    await until(()=>chunks===index+1);clock+=10000;
  }
  f.socket.write(encodeControlFrame({type:'finish',id}));await until(()=>f.responses.length===1);
  assert.equal(f.responses[0].ok,true);assert.deepEqual(f.responses[0].timing,{server_ms:16,queue_ms:0});
  assert.equal(typeof f.responses[0].result.stage_id,'string');
});
