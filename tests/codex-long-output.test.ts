import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';

async function fixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-long-'));
  const script=path.join(directory,'fixture.mjs');
  await fs.writeFile(script,String.raw`
import {createInterface} from 'node:readline';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');let count=0;
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='config/read')send({id:m.id,result:{config:{}}});
 if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'native'}}});
 if(m.method==='turn/start'){
   const id='turn-'+(++count),oversized=m.params.input[0].text==='oversized';
   send({id:m.id,result:{turn:{id}}});send({method:'turn/started',params:{threadId:'native',turn:{id}}});
   for(let i=0;i<(oversized?1:12);i++)send({method:'item/agentMessage/delta',params:{threadId:'native',turnId:id,delta:'x'.repeat((oversized?3:1)*1024*1024)}});
   send({method:'turn/completed',params:{threadId:'native',turn:{id,status:'completed'}}});
 }
});`);
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:directory});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-codex-long-'));await fs.rm(directory,{recursive:true});});
  return runtime;
}

test('Codex streams more than eight MiB in one turn and keeps its native session reusable',{timeout:10000},async t=>{
  const runtime=await fixture(t);let bytes=0;
  for(let i=0;i<2;i++){
    const result=await runtime.prompt({prompt:'long work',signal:AbortSignal.timeout(5000),emit:event=>{if(event.method==='item/agentMessage/delta')bytes+=event.params.delta.length;}});
    assert.equal(result.status,'completed');assert.equal(result.sessionId,'native');assert.equal(runtime.alive,true);
  }
  assert.equal(bytes,24*1024*1024);
});

test('Codex continues to reject a single oversized protocol frame',{timeout:10000},async t=>{
  const runtime=await fixture(t);
  await assert.rejects(runtime.prompt({prompt:'oversized',signal:AbortSignal.timeout(5000),emit:()=>{}}),/event line exceeded|event frame exceeded/);
  assert.equal(runtime.alive,false);
});
