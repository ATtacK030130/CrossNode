import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {ClientChannel} from 'ssh2';
import {publishRemoteDurableTurn,remoteDurableTurnScript} from '../packages/coordinator/src/remote-durable-turn.ts';
import {RemoteRuntimeFileError} from '../packages/coordinator/src/remote-runtime-files.ts';

function fixture(t:TestContext,options:{dropCommitAck?:boolean;failStage?:boolean;failCommandRename?:boolean}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'durable-turn-'));
  t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('durable-turn-'));fs.rmSync(root,{recursive:true});});
  const lease='a'.repeat(48),hash=crypto.createHash('sha256').update(lease).digest('hex'),commandName='runtime-command-'+lease+'.json';
  const bootstrap={durable:true,runtime_directory:root,control_lease:lease,command_file:path.join(root,commandName)};
  fs.writeFileSync(path.join(root,'runtime-bootstrap.json'),JSON.stringify(bootstrap));fs.writeFileSync(path.join(root,commandName),'previous-command');
  const input=new PassThrough(),output=new PassThrough(),stderr=new PassThrough();
  let task:Promise<void>=Promise.resolve(),exits=0,code:number|undefined,writeCalls=0,maxChunk=0;
  const proc={argv:['node',Buffer.from(JSON.stringify({runtime_directory:root,lease_sha256:hash})).toString('base64')],getuid:()=>1,
    stdin:input,stdout:output,stderr,exitCode:0};
  class Channel extends EventEmitter {
    stderr=stderr;closed=false;
    write(bytes:string|Buffer,callback?:(error?:Error|null)=>void){writeCalls++;maxChunk=Math.max(maxChunk,Buffer.byteLength(bytes));return input.write(bytes,callback);}
    end(bytes?:string){input.end(bytes);}
    close(){if(!this.closed){this.closed=true;input.destroy();queueMicrotask(()=>this.emit('close',code));}}
  }
  const channel=new Channel();
  output.on('data',bytes=>{if(!(options.dropCommitAck&&String(bytes).includes('committed')))channel.emit('data',bytes);});
  const io={...fs,renameSync:(source:string,destination:string)=>{if(options.failCommandRename&&destination===path.join(root,commandName))throw Error('Fixture rename failed');fs.renameSync(source,destination);},lstatSync:(filename:string)=>{const real=fs.lstatSync(filename);return new Proxy(real,{get:(target,key)=>{
    if(key==='uid')return 1;if(key==='mode')return filename===root?0o40700:0o100600;
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});},writeSync:(...args:any[])=>{if(options.failStage)throw Error('Write fixture failed');return (fs.writeSync as any)(...args);}};
  const files=[{name:'turn.token',bytes:Buffer.from('secret-token')},{name:'turn.bridge.json',bytes:'{"bridge":1}'},{name:'turn.mcp.json',bytes:'{"mcp":1}'}];
  const command={name:commandName,bytes:'new-command'};
  const open=async()=>{
    task=vm.runInNewContext(remoteDurableTurnScript,{require:(name:string)=>name==='fs'?io:name==='path'?path:crypto,Buffer,process:proc,setTimeout,clearTimeout});
    void task.then(()=>{code=options.dropCommitAck?undefined:proc.exitCode;exits++;channel.emit('close',code);});
    return channel as unknown as ClientChannel;
  };
  const run=(callbacks:{onPrepared?:()=>void;beforePublish?:()=>void}={},signal=new AbortController().signal)=>publishRemoteDurableTurn({open,signal,files,command,onPrepared:callbacks.onPrepared??(()=>{}),beforePublish:callbacks.beforePublish??(()=>{})});
  return {root,bootstrap,commandName,command,files,run,input,channel,drain:()=>task,stats:()=>({exits,writeCalls,maxChunk}),
    read:(name=commandName)=>fs.readFileSync(path.join(root,name),'utf8'),list:()=>fs.readdirSync(root)};
}

test('one SSH stdin stream stages bytes before local dispatch and publishes the command last',async t=>{
  const f=fixture(t);let prepared=0,dispatched=0;
  await f.run({onPrepared:()=>{prepared++;assert.equal(f.read(),'previous-command');assert.ok(!f.list().includes('turn.token'));},beforePublish:()=>{dispatched++;assert.equal(prepared,1);assert.equal(f.read(),'previous-command');}});
  await f.drain();assert.equal(prepared,1);assert.equal(dispatched,1);assert.equal(f.read(),'new-command');assert.equal(f.read('turn.token'),'secret-token');
  assert.ok(!f.list().some(name=>name.endsWith('.tmp')));assert.equal(f.stats().exits,1);
});
test('large turn bytes stream in bounded chunks without another base64 wrapper',async t=>{
  const f=fixture(t);f.command.bytes='中🙂'.repeat(300000);
  await f.run();await f.drain();assert.equal(f.read(),f.command.bytes);assert.ok(f.stats().maxChunk<=65536);assert.ok(f.stats().writeCalls>20);
});
test('local cancellation after staging never sends a commit or changes the old inbox',async t=>{
  const f=fixture(t),abort=new AbortController();let dispatched=0;
  await assert.rejects(f.run({onPrepared:()=>abort.abort(),beforePublish:()=>{dispatched++;}},abort.signal),e=>e instanceof RemoteRuntimeFileError&&e.phase==='prepare');
  await f.drain();assert.equal(dispatched,0);assert.equal(f.read(),'previous-command');assert.ok(!f.list().some(n=>n.endsWith('.tmp')));
});
test('staging failure never reports dispatch and cleans only its own temporary files',async t=>{
  const f=fixture(t,{failStage:true});let dispatch=0;
  await assert.rejects(f.run({beforePublish:()=>{dispatch++;}}),e=>e instanceof RemoteRuntimeFileError&&e.phase==='prepare');
  await f.drain();assert.equal(dispatch,0);assert.equal(f.read(),'previous-command');assert.ok(!f.list().some(n=>n.endsWith('.tmp')));
});
test('cancellation within beforePublish cannot send commit after the channel is closed',async t=>{
  const f=fixture(t),abort=new AbortController();let dispatch=0;
  await assert.rejects(f.run({beforePublish:()=>{dispatch++;abort.abort();}},abort.signal),e=>e instanceof RemoteRuntimeFileError&&e.phase==='prepare');
  await f.drain();assert.equal(dispatch,1);assert.equal(f.read(),'previous-command');assert.ok(!f.list().includes('turn.token'));
});
test('partial side-file publication remains unknown while a failed final rename preserves the old command',async t=>{
  const f=fixture(t,{failCommandRename:true});let dispatch=0;
  await assert.rejects(f.run({beforePublish:()=>{dispatch++;}}),e=>e instanceof RemoteRuntimeFileError&&e.phase==='publish');
  await f.drain();assert.equal(dispatch,1);assert.equal(f.read(),'previous-command');assert.equal(f.read('turn.token'),'secret-token');assert.equal(f.stats().exits,1);
});
test('lost commit acknowledgement remains publication unknown and never replays the turn',async t=>{
  const f=fixture(t,{dropCommitAck:true});let dispatch=0;
  await assert.rejects(f.run({beforePublish:()=>{dispatch++;}}),e=>e instanceof RemoteRuntimeFileError&&e.phase==='publish');
  await f.drain();assert.equal(dispatch,1);assert.equal(f.read(),'new-command');assert.equal(f.stats().exits,1);
});
test('ownership changes between stage and commit preserve the previous inbox',async t=>{
  const f=fixture(t);
  await assert.rejects(f.run({beforePublish:()=>fs.writeFileSync(path.join(f.root,'runtime-bootstrap.json'),JSON.stringify({...f.bootstrap,control_lease:'b'.repeat(48)}))}),e=>e instanceof RemoteRuntimeFileError&&e.phase==='publish');
  await f.drain();assert.equal(f.read(),'previous-command');assert.ok(!f.list().includes('turn.token'));
});
test('non-runtime paths are rejected before staging or dispatch',async t=>{
  const f=fixture(t);f.command.name='../escape';let dispatch=0;
  await assert.rejects(f.run({beforePublish:()=>{dispatch++;}}),e=>e instanceof RemoteRuntimeFileError&&e.phase==='prepare');
  await f.drain();assert.equal(dispatch,0);assert.equal(f.read(),'previous-command');assert.ok(!f.list().some(n=>n.endsWith('.tmp')));
});
