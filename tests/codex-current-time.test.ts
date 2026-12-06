import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';

test('native currentTime/read returns the client Unix clock without changing thread ownership or executing a tool',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-clock-'));
  const script=path.join(directory,'app-server.mjs'),wire=path.join(directory,'wire.jsonl');
  await fs.writeFile(script,`import{createInterface}from'node:readline';import fs from'node:fs';const send=x=>console.log(JSON.stringify(x));
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(wire)},line+'\\n');
      if(m.method==='initialize')send({id:m.id,result:{}});
      if(m.method==='config/read')send({id:m.id,result:{config:{}}});
      if(m.method==='thread/start'){send({id:'clock-startup',method:'currentTime/read',params:{threadId:'owned'}});send({id:m.id,result:{thread:{id:'owned'}}});}
      if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn'}}});send({id:'clock-active',method:'currentTime/read',params:{threadId:'owned'}});send({id:'clock-invalid',method:'currentTime/read',params:{threadId:123}});}
      if(m.id==='clock-invalid')send({method:'turn/completed',params:{threadId:'owned',turn:{id:'turn',status:'completed'}}});
    });`);
  const before=Math.floor(Date.now()/1000),runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:directory,signal:AbortSignal.timeout(5000)});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const frames:unknown[]=[];assert.equal((await runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(5000),emit:v=>frames.push(v)})).status,'completed');
  const after=Math.floor(Date.now()/1000),messages=(await fs.readFile(wire,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  for(const id of ['clock-startup','clock-active']){
    const result=messages.find(row=>row.id===id)?.result;assert.deepEqual(Object.keys(result),['currentTimeAt']);
    assert.ok(Number.isInteger(result.currentTimeAt)&&result.currentTimeAt>=before&&result.currentTimeAt<=after);
  }
  assert.equal(messages.find(row=>row.id==='clock-invalid').error.code,-32602);assert.equal(runtime.sessionId,'owned');
  assert.equal(messages.filter(row=>row.method==='turn/start').length,1);assert.doesNotMatch(JSON.stringify(frames),/clock-startup|clock-active|currentTimeAt/);
});
