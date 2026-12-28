import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runtimeInterruptFilename } from '../packages/agent-host/src/runtime-interrupt.ts';

async function fixture(t: TestContext, mode='supported') {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-worker-interrupt-'));
  const boot=path.join(directory,'boot.json'),command=path.join(directory,'command.json'),cli=path.join(directory,'cli.mjs'),log=path.join(directory,'calls.jsonl');
  const token=path.join(directory,'token'),bridge=path.join(directory,'bridge.json'),mcp=path.join(directory,'mcp.json'),config=path.join(directory,'config'),lease='e'.repeat(48);
  await fs.mkdir(config);await fs.writeFile(token,'synthetic'.repeat(10));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:directory,parent_stdin:true,protocol_version:3,control_lease:lease}));
  await fs.writeFile(cli,`
import fs from 'node:fs';import {createInterface} from 'node:readline';
const log=v=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n'),send=v=>process.stdout.write(JSON.stringify(v)+'\\n');
const session='same-native',mode=${JSON.stringify(mode)};let current;
log({type:'boot',pid:process.pid});
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
 if(m.type==='control_request') {
  if(m.request.subtype==='interrupt') {
   if(mode==='reject'){send({type:'control_response',response:{request_id:m.request_id,subtype:'error'}});return;}
   send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{cancelled:[],still_queued:[]}}});
   send({type:'result',subtype:'error_during_execution',is_error:true,session_id:session,uuid:'result-'+current.uuid,user_message_uuid:current.uuid,user_message_uuids:[current.uuid],queued_turn_count:0});
   send({type:'command_lifecycle',command_uuid:current.uuid,state:'cancelled'});return;
  }
  send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{capabilities:mode==='legacy'?[]:['interrupt_receipt_v1','interrupt_cancel_queued_v1'],models:[{value:'opus'}]}}});return;
 }
 if(m.type==='user') {current=m;send({...m,session_id:session});send({type:'system',subtype:'init',session_id:session});
 const text=typeof m.message.content==='string'?m.message.content:m.message.content.filter(b=>b.type==='text').map(b=>b.text).join('');
 if(text==='finish')send({type:'result',subtype:'success',session_id:session,uuid:'result-'+m.uuid});
 }
});`);
  const child=spawn(process.execPath,[fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url)),boot],{cwd:directory,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  const frames:any[]=[];let buffer='',stderr='';
  child.stdout.on('data',b=>{buffer+=b.toString();for(;;){const i=buffer.indexOf('\n');if(i<0)break;frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}});
  child.stderr.on('data',b=>{stderr+=b.toString();});
  const until=async(f:()=>boolean)=>{const end=Date.now()+12000;while(!f()){if(Date.now()>end)throw Error('Timeout '+stderr+' '+JSON.stringify(frames.slice(-5)));await delay(10);}};
  t.after(async()=>{child.stdin.end();const timer=setTimeout(()=>child.kill(),2000);try{await closed;}finally{clearTimeout(timer);}
    const resolved=await fs.realpath(directory);assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-worker-interrupt-'));await fs.rm(resolved,{recursive:true});});
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.ready'));
  assert.equal(frames[0].native_interrupt,true);
  const send = async (id:string,prompt='hold') => {
    await fs.writeFile(command+'.tmp',JSON.stringify({id,input:{provider:'claude',executable:process.execPath,executable_args:[cli],mcp_config:mcp,prompt,
      resume:id==='first'?undefined:'same-native',native_cwd:directory,native_controls:{provider:'claude',permission_mode:'default'},
      runtime:{web_search:'disabled',environment_keys:[],native_config:{kind:'claude',config_dir:config}}}}));await fs.rename(command+'.tmp',command);
    await until(()=>frames.some(f=>f.id===id&&f.event?.method==='crossnode/promptAnchor'));
  };
  const interrupt = async (session:string,id:string,fields:Record<string,unknown>={}) => {
    const file=path.join(directory,runtimeInterruptFilename(lease));
    await fs.writeFile(file+'.tmp',JSON.stringify({version:1,action:'interrupt',lease,session_id:session,id,expires_at:Date.now()+15000,...fields}));await fs.rename(file+'.tmp',file);
  };
  const done = async (id:string) => {await until(()=>frames.some(f=>f.type==='crossnode.runtime.done'&&f.id===id));return frames.find(f=>f.type==='crossnode.runtime.done'&&f.id===id);};
  return{directory,frames,send,interrupt,done,until,calls:async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(x=>JSON.parse(x))};
}

test('worker native stop retains exactly one CLI and context, fences an old stop, and preserves the next explicit input',{timeout:25000},async t=>{
 const f=await fixture(t);await f.send('first');await f.interrupt('first','stop-first');const first=await f.done('first');
 assert.equal(first.status,'cancelled');assert.equal(first.reusable,true);assert.equal(first.interrupt_receipt.request_id,'stop-first');
 assert.equal(first.interrupt_receipt.native_session_id,'same-native');assert.ok(first.interrupt_receipt.native_input_id);
 assert.equal((await fs.readdir(f.directory)).some(n=>/\.token\.epoch-/.test(n)),false,'old capability files are removed before reusable done');
 await f.send('second');await f.interrupt('first','stale-first');
 await f.until(()=>f.frames.some(x=>x.type==='crossnode.runtime.interrupt_receipt'&&x.id==='stale-first'));
 assert.equal(f.frames.some(x=>x.type==='crossnode.runtime.done'&&x.id==='second'),false);
 await f.interrupt('second','stop-second');assert.equal((await f.done('second')).reusable,true);
 await f.send('third','finish');assert.equal((await f.done('third')).status,'completed');
 const calls=await f.calls();assert.equal(calls.filter(c=>c.type==='boot').length,1);
 assert.equal(calls.filter(c=>c.type==='user').length,3);assert.equal(calls.filter(c=>c.request?.subtype==='interrupt').length,2);
 assert.equal(calls.filter(c=>c.request?.subtype==='set_permission_mode').length,3,'each later turn reconfirms its own permission mode');
});

test('worker announces relative deadlines and stops although the Host clock is an hour behind',{timeout:20000},async t=>{
 const f=await fixture(t);assert.equal(f.frames[0].control_ttl,true);
 await f.send('first');await f.interrupt('first','stop-first',{expires_at:Date.now()-3_600_000,ttl_ms:12000});
 const first=await f.done('first');assert.equal(first.status,'cancelled');assert.equal(first.reusable,true);
});

for(const mode of ['legacy','reject'])test('worker closes unconfirmed native interruption before an explicit resumed turn: '+mode,{timeout:20000},async t=>{
 const f=await fixture(t,mode);await f.send('first');await f.interrupt('first','stop-first');const first=await f.done('first');
 assert.equal(first.status,'cancelled');assert.equal(first.reusable,false);assert.equal(first.interrupt_receipt,undefined);
 await f.send('second','finish');assert.equal((await f.done('second')).status,'completed');
 const calls=await f.calls();assert.equal(calls.filter(c=>c.type==='boot').length,2);assert.equal(calls.filter(c=>c.type==='user').length,2);
 assert.equal(calls.filter(c=>c.request?.subtype==='interrupt').length,mode==='legacy'?0:1);
});
