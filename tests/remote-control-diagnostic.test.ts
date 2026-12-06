import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import type {ClientChannel} from 'ssh2';
import {ControlStartupDiagnosticReader,controlStartupDiagnostic,parseControlStartupDiagnostic} from '../packages/agent-host/src/remote-control-diagnostic.ts';
import {spawnControlDaemon} from '../packages/agent-host/src/remote-control-runner.ts';
import {controlEnvironmentHash} from '../packages/agent-host/src/remote-control-identity.ts';
import {RemoteControlClient} from '../packages/coordinator/src/remote-control-client.ts';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';

const root='/fixture/control',version='a'.repeat(64);
const hello={protocol:1,root,version,epoch:'fixture',uid:1000,capabilities:['start','commit']};
const diagnostic=controlStartupDiagnostic({code:'RUNTIME_ROOT_UNSAFE',message:'SECRET_TOKEN=/private/path'},'proxy_bootstrap');
class Channel extends Duplex{
  stderr=new PassThrough();frames:ControlFrame[]=[];decoder=new ControlFrameDecoder();
  private handle:(frame:ControlFrame,channel:Channel)=>void;
  constructor(handle:(frame:ControlFrame,channel:Channel)=>void){super();this.handle=handle;}
  _read(){}
  _write(bytes:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){
    try{for(const frame of this.decoder.push(bytes)){this.frames.push(frame);queueMicrotask(()=>this.handle(frame,this));}done();}catch(error){done(error as Error);}
  }
  reply(id:string,result:unknown){this.push(encodeControlFrame({type:'response',id,ok:true,result}));}
  close(){this.destroy();}
}
const clientFor=(channel:Channel)=>new RemoteControlClient({open:async()=>channel as unknown as ClientChannel,expectedRoot:root,expectedVersion:version,connectTimeoutMs:500});

test('startup diagnostics are fixed-schema, bounded and never carry raw errors',()=>{
  assert.deepEqual(diagnostic,{type:'crossnode.control.startup_error',version:1,provider:'crossnode-control',phase:'proxy_bootstrap',code:'RUNTIME_ROOT_UNSAFE'});
  assert.equal(controlStartupDiagnostic({code:'EACCES',message:'secret'},'daemon_bootstrap').code,'CONTROL_START_PERMISSION_DENIED');
  assert.equal(controlStartupDiagnostic({code:'PRIVATE_ERROR',message:'secret'},'daemon_bootstrap').code,'CONTROL_START_FAILED');
  for(const bad of [{...diagnostic,detail:'SECRET'},{...diagnostic,provider:'claude'},{...diagnostic,version:2},{...diagnostic,phase:'executing'},{...diagnostic,phase:{toString:'invalid'}},{...diagnostic,code:'UNTRUSTED_MESSAGE'}])assert.equal(parseControlStartupDiagnostic(bad),undefined);
  const reader=new ControlStartupDiagnosticReader(),bytes=Buffer.from(JSON.stringify(diagnostic)+'\n');
  assert.equal(reader.push(Buffer.from('PRIVATE STDERR\n')),undefined);
  assert.equal(reader.push(bytes.subarray(0,17)),undefined);
  assert.deepEqual(reader.push(bytes.subarray(17)),diagnostic);
  const oversized=new ControlStartupDiagnosticReader();assert.equal(oversized.push(Buffer.alloc(8193,65)),undefined);assert.equal(oversized.push(bytes),undefined);
});

test('a fixed pre-hello failure retains its cause and exit status without exposing stderr',async()=>{
  const channel=new Channel((_frame,c)=>{
    const bytes=Buffer.from('PRIVATE_TOKEN=secret\n'+JSON.stringify(diagnostic)+'\n');
    c.stderr.write(bytes.subarray(0,47));c.stderr.write(bytes.subarray(47));
    c.push(null);setImmediate(()=>{c.emit('exit',1);c.close();});
  });
  const client=clientFor(channel);
  try{await assert.rejects(client.connect(),error=>{
    const e=error as any;assert.equal(e.code,'RUNTIME_ROOT_UNSAFE');assert.equal(e.delivery,'not_sent');
    assert.deepEqual(e.startup,{phase:'proxy_bootstrap',exit_code:1});assert.doesNotMatch(e.message,/PRIVATE|secret|\/fixture/);return true;
  });assert.deepEqual(channel.frames.map(f=>f.meta.method),['hello']);}
  finally{client.close();}
});

for(const signal of [undefined,'TERM'])test('pre-hello process exit is distinguished from transport loss '+String(signal),async()=>{
  const channel=new Channel((_frame,c)=>{c.push(null);setImmediate(()=>{c.emit('exit',signal?undefined:1,signal);c.close();});}),client=clientFor(channel);
  try{await assert.rejects(client.connect(),error=>{const e=error as any;assert.equal(e.code,'CONTROL_PROXY_EXITED');assert.equal(e.delivery,'not_sent');assert.equal(e.startup[signal?'signal':'exit_code'],signal?'SIGTERM':1);return true;});}
  finally{client.close();}
});

test('unstructured shell failure without an exit status remains transport-unknown and sanitized',async()=>{
  const channel=new Channel((_frame,c)=>{c.stderr.write('PRIVATE_AUTH_TOKEN=xyz\n');c.close();}),client=clientFor(channel);
  try{await assert.rejects(client.connect(),error=>{const e=error as any;assert.equal(e.code,'DISCONNECTED');assert.equal(e.delivery,'unknown');assert.doesNotMatch(e.message,/PRIVATE_AUTH|xyz/);return true;});}
  finally{client.close();}
});

for(const method of ['start','commit'])test('stderr after hello cannot downgrade an unknown '+method+' result into startup rejection',async()=>{
  const channel=new Channel((frame,c)=>{
    if(frame.meta.method==='hello'){c.reply(frame.meta.id,hello);return;}
    c.stderr.write(JSON.stringify(diagnostic)+'\n');c.emit('exit',1);c.close();
  }),client=clientFor(channel);
  try{await client.connect();await assert.rejects(client.request(method,{}),{code:'DISCONNECTED',delivery:'unknown'});
    assert.deepEqual(channel.frames.map(f=>f.meta.method),['hello',method]);
  }finally{client.close();}
});

async function daemonFixture(t:TestContext,body:string){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'control-daemon-ipc-')),executable=path.join(directory,'fixture.mjs');
  await fs.writeFile(executable,body);
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(directory).startsWith('control-daemon-ipc-'));await fs.rm(directory,{recursive:true,maxRetries:10,retryDelay:50});});
  return{directory,executable,root:directory,version,binding:'sha256:'+'b'.repeat(64),deadline:Date.now()+5000};
}
test('daemon IPC waits for readiness, then detaches without keeping the daemon tied to the launcher',async t=>{
  const f=await daemonFixture(t,`import fs from 'node:fs';import path from 'node:path';
setTimeout(()=>{fs.writeFileSync(path.join(process.cwd(),'initialized'),'yes');process.send({type:'crossnode.control.ready',version:1,provider:'crossnode-control',phase:'daemon_bootstrap'});},60);
process.on('disconnect',()=>{fs.writeFileSync(path.join(process.cwd(),'detached'),'yes');});`);
  await spawnControlDaemon(f);assert.equal(await fs.readFile(path.join(f.directory,'initialized'),'utf8'),'yes');
  for(let i=0;i<200&&!await fs.access(path.join(f.directory,'detached')).then(()=>true,()=>false);i++)await delay(5);
  assert.equal(await fs.readFile(path.join(f.directory,'detached'),'utf8'),'yes');
});
test('private daemon IPC does not change the stable environment identity used by later proxies',async t=>{
  const helper=pathToFileURL(path.resolve('packages/agent-host/src/remote-control-identity.ts')).href;
  const f=await daemonFixture(t,`import fs from 'node:fs';import path from 'node:path';import{controlEnvironmentHash}from ${JSON.stringify(helper)};
fs.writeFileSync(path.join(process.cwd(),'environment-hash'),controlEnvironmentHash());
process.send({type:'crossnode.control.ready',version:1,provider:'crossnode-control',phase:'daemon_bootstrap'});process.on('disconnect',()=>{});`);
  await spawnControlDaemon(f);assert.equal(await fs.readFile(path.join(f.directory,'environment-hash'),'utf8'),controlEnvironmentHash());
});
test('daemon initialization error travels on its private IPC with no raw exception text',async t=>{
  const message=controlStartupDiagnostic({code:'RUNTIME_DIRECTORY_UNPREPARED'},'daemon_bootstrap');
  const f=await daemonFixture(t,`process.stderr.write('SECRET_KEY=hidden');process.send(${JSON.stringify(message)});process.on('disconnect',()=>{process.exitCode=1;});`);
  await assert.rejects(spawnControlDaemon(f),error=>{const e=error as any;assert.equal(e.code,message.code);assert.deepEqual(e.startupDiagnostic,message);assert.doesNotMatch(String(e),/SECRET|hidden/);return true;});
});
test('a child exiting without a ready/error IPC frame is a definite controller startup failure',async t=>{
  const f=await daemonFixture(t,'process.exit(1);');await assert.rejects(spawnControlDaemon(f),{code:'CONTROL_START_FAILED'});
});
test('daemon startup deadline disconnects IPC but never kills the potentially starting service',async t=>{
  const f=await daemonFixture(t,`import fs from 'node:fs';import path from 'node:path';process.on('disconnect',()=>{fs.writeFileSync(path.join(process.cwd(),'not-killed'),'yes');});`);
  f.deadline=Date.now()+800;
  await assert.rejects(spawnControlDaemon(f),{code:'CONTROL_CONNECT_TIMEOUT'});
  for(let i=0;i<200&&!await fs.access(path.join(f.directory,'not-killed')).then(()=>true,()=>false);i++)await delay(5);
  assert.equal(await fs.readFile(path.join(f.directory,'not-killed'),'utf8'),'yes');
});
