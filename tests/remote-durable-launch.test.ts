import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {durableBootstrapLaunchScript} from '../packages/coordinator/src/remote-durable-runtime.ts';

test('combined bootstrap launch starts once with private config and preserves the exclusive launch claim',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'durable-launch-'));
  t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('durable-launch-'));fs.rmSync(root,{recursive:true});});
  const lease='f'.repeat(48),digest=crypto.createHash('sha256').update(lease).digest('hex');
  const record={runtime_directory:root,lease_sha256:digest,runner:'/fixture-worker'};
  const bootstrap={protocol_version:3,durable:true,parent_stdin:false,runtime_directory:root,control_lease:lease};
  let input=JSON.stringify({name:'runtime-bootstrap.json',value:bootstrap}),launches=0;
  const io={...fs,readFileSync:(file:any,...args:any[])=>file===0?input:(fs.readFileSync as any)(file,...args),lstatSync:(file:string)=>{
    const real=fs.lstatSync(file);return new Proxy(real,{get:(obj,key)=>{if(key==='uid')return 1;if(key==='mode')return file===root?0o40700:0o100600;const value=Reflect.get(obj,key);return typeof value==='function'?value.bind(obj):value;}});
  }};
  const cp={spawn:(exe:string,args:string[],options:any)=>{
    launches++;assert.equal(exe,'/usr/bin/node');assert.deepEqual([...args],['/fixture-worker',path.join(root,'runtime-bootstrap.json')]);assert.equal(options.detached,true);assert.equal(options.stdio,'ignore');
    assert.deepEqual(JSON.parse(fs.readFileSync(args[1],'utf8')),bootstrap);
    const child=Object.assign(new EventEmitter(),{unref(){}});queueMicrotask(()=>child.emit('spawn'));return child;
  }};
  const output:string[]=[],errors:string[]=[];const proc={argv:['node',Buffer.from(JSON.stringify(record)).toString('base64')],getuid:()=>1,execPath:'/usr/bin/node',env:{},exitCode:0,stderr:{write:(s:string)=>errors.push(s)}};
  const execute=()=>vm.runInNewContext(durableBootstrapLaunchScript,{require:(name:string)=>name==='fs'?io:name==='path'?path:name==='child_process'?cp:crypto,Buffer,process:proc,console:{log:(s:string)=>output.push(s)}});
  execute();await Promise.resolve();assert.equal(launches,1);assert.deepEqual(output,['{"spawned":true}']);assert.deepEqual(errors,[]);
  assert.throws(execute,{code:'EEXIST'});assert.equal(launches,1,'a second admission cannot spawn the same lease');
  input=JSON.stringify({name:'runtime-bootstrap.json',value:{...bootstrap,control_lease:'wrong'}});execute();
  assert.equal(proc.exitCode,1);assert.deepEqual(errors,['Error: Durable bootstrap preparation failed\n']);assert.equal(launches,1);
});
