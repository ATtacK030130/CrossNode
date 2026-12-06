import assert from 'node:assert/strict';
import{test}from'node:test';
import fs from'node:fs/promises';
import path from'node:path';
import os from'node:os';
import {setTimeout as delay}from'node:timers/promises';
import{createCodexRuntime}from'../packages/agent-host/src/codex.ts';

test('Codex owned close terminates descendants before the root exits and leaves inherited output pipes open',{timeout:12000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-close-'));
  const script=path.join(directory,'server.mjs'),childIdentity=path.join(directory,'child.json');
  await fs.writeFile(script,`import{createInterface}from'node:readline';import{spawn}from'node:child_process';import fs from'node:fs';
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore',1,2],windowsHide:true});
    fs.writeFileSync(${JSON.stringify(childIdentity)},JSON.stringify({pid:child.pid,root:process.pid}));
    const send=value=>console.log(JSON.stringify(value));
    const input=createInterface({input:process.stdin});input.on('close',()=>process.exit(0));
    input.on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')send({id:m.id,result:{}});
      if(m.method==='config/read')send({id:m.id,result:{config:{}}});
      if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'owned'}}});});`);
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:directory,signal:AbortSignal.timeout(7000)});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const identity=JSON.parse(await fs.readFile(childIdentity,'utf8'));
  assert.ok(identity.pid&&identity.root);process.kill(identity.pid,0);
  await runtime.close();assert.equal(runtime.alive,false);
  const deadline=Date.now()+2000;let gone=false;
  do{try{process.kill(identity.pid,0);}catch{gone=true;break;}await delay(10);}while(Date.now()<deadline);
  assert.equal(gone,true,'The owned descendant must really stop; merely discarding its pipes is not enough');
});
