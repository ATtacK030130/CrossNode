import assert from 'node:assert/strict';
import {test} from 'node:test';
import {testPng,testPngFrame} from './fixtures/png.ts';
import {packTurnImages,readImageManifest,type ImageManifest} from '../packages/agent-host/src/turn-image-cache.ts';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {PassThrough} from 'node:stream';
import type {ClientChannel} from 'ssh2';
import {RemoteControlClient} from '../packages/coordinator/src/remote-control-client.ts';
import {startRemoteControlService} from '../packages/agent-host/src/remote-control-service.ts';
import {createHash} from 'node:crypto';
import {RemoteControlRuntime} from '../packages/agent-host/src/remote-control-runtime.ts';
import {durableLeaseDigest,durableJournalFilename} from '../packages/agent-host/src/durable-runtime.ts';
import {runtimeShutdownFilename} from '../packages/agent-host/src/runtime-shutdown.ts';

for (const withImage of [false,true]) test('durable controller accepts schema defaults and arbitrary JSON key order without replaying an accepted input, images='+withImage,{timeout:15000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'codex-wire-identity-')),dir=path.join(root,'runtime');await fs.chmod(root,0o700);await fs.mkdir(dir,{mode:0o700});
 const lease='7'.repeat(48),digest=durableLeaseDigest(lease),command='runtime-command-'+lease+'.json';
 const bootstrap=path.join(dir,'runtime-bootstrap.json'),cli=path.join(root,'fixture.mjs'),log=path.join(root,'calls.jsonl');
 await fs.writeFile(bootstrap,JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:dir,command_file:path.join(dir,command)}),{mode:0o600});
 await fs.writeFile(cli,`import{createInterface}from'node:readline';import{appendFileSync}from'node:fs';let n=0;const send=v=>console.log(JSON.stringify(v));createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='config/read')send({id:m.id,result:{config:{},layers:[],origins:{}}});if(m.method==='configRequirements/read')send({id:m.id,result:{requirements:null}});if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'owned-native'},model:'fixture',sandbox:'read-only',approvalPolicy:'never'}});if(m.method==='turn/start'){appendFileSync(${JSON.stringify(log)},JSON.stringify({prompt:m.params.input})+'\\n');const id='native-'+ ++n;send({id:m.id,result:{turn:{id}}});send({method:'turn/completed',params:{threadId:'owned-native',turn:{id,status:'completed'}}});}});`);
 const worker=spawn(process.execPath,[path.resolve('packages/agent-host/src/persistent-runner.ts'),bootstrap],{cwd:dir,stdio:'ignore',windowsHide:true});
 let exited=false;const closed=new Promise<void>(resolve=>worker.once('exit',()=>{exited=true;resolve();}));
 t.after(async()=>{if(!exited)await fs.writeFile(path.join(dir,runtimeShutdownFilename(lease)),JSON.stringify({version:1,lease,action:'close'}),{mode:0o600});const timer=setTimeout(()=>worker.kill(),2000);try{await closed;}finally{clearTimeout(timer);}assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));await fs.rm(root,{recursive:true});});
 const frames=async()=>fs.readFile(path.join(dir,durableJournalFilename(digest)),'utf8').then(v=>v.trim().split('\n').filter(Boolean).map(l=>JSON.parse(l).frame),()=>[]);
 const until=async(predicate:(frames:any[])=>boolean)=>{const end=Date.now()+10000;while(!predicate(await frames())){if(Date.now()>end)throw Error('Wire fixture timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
 await until(f=>f.some(x=>x.type==='crossnode.runtime.ready'));
 const control=new RemoteControlRuntime(root),record={runtime_directory:dir,lease_sha256:digest,runner:path.join(root,'crossnode-persistent-session.mjs')};
 const {offset_ms,actual_offset_ms,...image}=testPngFrame(testPng(80*1024));
 let known:ImageManifest|undefined;
 let client:RemoteControlClient|undefined;
 if(withImage){
   const binding='sha256:'+digest;
   const service=await startRemoteControlService({root,version:digest,binding});
   client=new RemoteControlClient({expectedRoot:root,expectedBinding:binding,expectedVersion:digest,
     open:async()=>{
       const socket=net.connect(service.paths.socket);
       return Object.assign(socket,{stderr:new PassThrough(),close:()=>socket.destroy()}) as unknown as ClientChannel;
     }});
   t.after(async()=>{
     client?.close();await service.close();
     assert.equal(path.dirname(service.paths.directory),os.tmpdir());
     assert.match(path.basename(service.paths.directory),/^\.crossnode-control-\d+-[a-f0-9]{24}$/);
     await fs.rmdir(service.paths.directory);
   });
 }
 const send=async(id:string)=>{
  const packed=packTurnImages([image],known?.keys);
  if (withImage) assert.equal(packed.references,id==='first'?0:1);
  // Omitted default images and deliberately non-schema order are valid input.
  const wire={input:{...(withImage?{images:packed.wire,image_refs:true,...(id==='second'?{resume:'owned-native'}:{})}:{}),prompt:id,runtime:{environment_keys:[],web_search:'disabled'},dsh_lease_id:lease,mcp_config:path.join(dir,id+'.mcp.json'),executable_args:[cli],executable:process.execPath,provider:'codex'},id};
  const files=[{name:id+'.token',bytes:'fixture'.repeat(12)},{name:id+'.bridge.json',bytes:JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:path.join(dir,id+'.token')})},
   {name:id+'.mcp.json',bytes:JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused'],env:{CROSSNODE_BRIDGE_CONFIG:path.join(dir,id+'.bridge.json')}}}})},
   {name:command,bytes:JSON.stringify(wire)}];
  if(client){
    let checks=0;
    assert.equal(await client.publishSmallTurn(record,files,()=>{checks++;},new AbortController().signal),true);
    assert.equal(checks,1);
  }else{
    const stage=control.stage(record,files.map(f=>({name:f.name,size:Buffer.byteLength(f.bytes)})),id);
    files.forEach((f,i)=>control.chunk(stage,i,0,Buffer.from(f.bytes)));control.finishStage(stage);control.commit(stage);
  }
  await until(f=>f.some(x=>x.type==='crossnode.runtime.done'&&x.id===id));
  if(withImage){
    const receipt=(await frames()).find(x=>x.type==='crossnode.runtime.done'&&x.id===id);
    assert.equal(receipt.status,'completed');
    known=readImageManifest(receipt.image_cache,packed.keys,known);
    assert.equal(known?.session,'owned-native');
    const delivered=JSON.parse((await fs.readFile(log,'utf8')).trim().split('\n').at(-1)!);
    assert.ok(JSON.stringify(delivered).includes(image.image_base64));
  }
  const claim=JSON.parse(await fs.readFile(path.join(dir,'runtime-accepted-'+digest+'-'+createHash('sha256').update(id).digest('hex')+'.json'),'utf8'));
  assert.equal(claim.request_sha256,createHash('sha256').update(JSON.stringify(wire)).digest('hex'));
 };
 await send('first');await send('second');
 const before=(await fs.readFile(log,'utf8')).trim().split('\n').length;assert.equal(before,2);
 const saved=await fs.readFile(path.join(dir,command),'utf8');await fs.writeFile(path.join(dir,command),saved);await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal((await fs.readFile(log,'utf8')).trim().split('\n').length,2);
 const changed=JSON.parse(saved);changed.input.prompt='different body';await fs.writeFile(path.join(dir,command),JSON.stringify(changed));
 assert.throws(()=>control.stage(record,[{name:'third.token',size:1},{name:'third.bridge.json',size:1},{name:'third.mcp.json',size:1},{name:command,size:1}],'third'),{code:'BUSY'});
});
