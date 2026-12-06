import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createClaudeRuntime,type ClaudeRuntime} from '../packages/agent-host/src/claude-runtime.ts';

const frameCount=12,frameBytes=1024*1024;
const fixtureSource=String.raw`
import {createInterface} from 'node:readline';
import {once} from 'node:events';
process.stdout.on('error',()=>process.exit(0));
const write=async text=>{if(!process.stdout.write(text))await once(process.stdout,'drain');};
const send=value=>write(JSON.stringify(value)+'\n');
let n=0;
async function reply(text,input){
 await send({type:'system',subtype:'init',session_id:'stream-native'});
 if(input)await send({...input,session_id:'stream-native'});
 if(text==='oversized'||text==='unfinished'){
  const line=JSON.stringify({type:'assistant',session_id:'stream-native',message:{content:[{type:'text',text:'x'.repeat(9*1024*1024)}]}});
  await write(text==='unfinished'?line.slice(0,-5):line+'\n');
  if(text==='unfinished')setInterval(()=>{},1000);
  return;
 }
 for(let i=0;i<12;i++)await send({type:'assistant',session_id:'stream-native',message:{content:[{type:'text',text:'x'.repeat(1024*1024)}]}});
 await send({type:'result',subtype:'success',session_id:'stream-native',uuid:'result-'+(++n),result:'done'});
}
if(process.argv[2]==='legacy'){
 let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
 await reply(prompt);
}else{
 createInterface({input:process.stdin}).on('line',async line=>{
  const input=JSON.parse(line);
  if(input.type==='control_request'){
   await send({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});
   if(process.argv[2]==='idle'&&input.request.subtype==='initialize')setTimeout(async()=>{for(let i=0;i<20;i++)await send({type:'fixture-noise',text:'x'.repeat(65536)});},100);
   return;
  }
  if(input.type==='user')await reply(input.message.content[0].text,input);
 });
}
`;

async function fixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-claude-stream-'));
  const script=path.join(directory,'fake-cli.mjs'),mcp=path.join(directory,'mcp.json');
  await fs.writeFile(script,fixtureSource);
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{}}));
  const runtimes:ClaudeRuntime[]=[];
  t.after(async()=>{
    for(const runtime of runtimes)await runtime.close();
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-claude-stream-'));
    await fs.rm(directory,{recursive:true});
  });
  return {directory,script,mcp,async runtime(mode='persistent'){
    const runtime=await createClaudeRuntime({executable:process.execPath,executableArgs:[script,mode],cwd:directory,mcpConfig:mcp});
    runtimes.push(runtime);return runtime;
  }};
}

test('Claude persistent turns stream more than 8 MiB of separate valid events without a cumulative stop',{timeout:15000},async t=>{
  const f=await fixture(t),runtime=await f.runtime();
  for(let turn=0;turn<2;turn++){
    let count=0,bytes=0;
    const result=await runtime.prompt({prompt:'large',signal:AbortSignal.timeout(6000),emit(event){if(event.type==='assistant'){count++;bytes+=Buffer.byteLength(event.message.content[0].text);}}});
    assert.equal(result.status,'completed');
    assert.equal(count,frameCount);
    assert.equal(bytes,frameCount*frameBytes);
    assert.equal(runtime.alive,true);
  }
});

for(const prompt of ['oversized','unfinished'])test(`Claude persistent parser still rejects one ${prompt} non-image frame`,{timeout:15000},async t=>{
  const f=await fixture(t),runtime=await f.runtime();
  await assert.rejects(runtime.prompt({prompt,signal:AbortSignal.timeout(10000),emit(){}}),/line exceeded limit/);
  assert.equal(runtime.alive,false);
});

test('Claude idle stream flood guard remains separate from the active-turn stream',{timeout:10000},async t=>{
  const f=await fixture(t),runtime=await f.runtime('idle');
  const deadline=Date.now()+5000;
  while(runtime.alive&&Date.now()<deadline)await delay(25);
  assert.equal(runtime.alive,false,'an unowned idle flood must not remain resident');
});

for(const prompt of ['large','oversized','unfinished'])test(`Claude one-shot ${prompt} output preserves streaming totals and individual-frame protection`,{timeout:15000},async t=>{
  const f=await fixture(t),input=path.join(f.directory,'input.json');
  await fs.writeFile(input,JSON.stringify({provider:'claude',executable:process.execPath,executable_args:[f.script,'persistent'],mcp_config:f.mcp,prompt,monitor_stdin:true,timeout_ms:null}));
  const child=spawn(process.execPath,[path.resolve('packages/agent-host/src/session-runner.ts'),input],{cwd:f.directory,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let buffer='',stderr='',count=0,bytes=0,closed=false;
  const errors:string[]=[],exits:Record<string,any>[]=[];
  const end=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',code=>{closed=true;resolve(code);});});
  t.after(async()=>{if(!closed){child.stdin.end();const guard=setTimeout(()=>child.kill(),2000);try{await end;}finally{clearTimeout(guard);}}});
  child.stdout.on('data',(chunk:Buffer)=>{
    buffer+=chunk.toString('utf8');let newline;
    while((newline=buffer.indexOf('\n'))>=0){
      const event=JSON.parse(buffer.slice(0,newline));buffer=buffer.slice(newline+1);
      if(event.type==='assistant'){count++;bytes+=Buffer.byteLength(event.message.content[0].text);}
      if(event.type==='crossnode.error')errors.push(event.code);
      if(event.type==='crossnode.exit')exits.push(event);
    }
  });
  child.stderr.on('data',(chunk:Buffer)=>{stderr+=chunk.toString('utf8');});
  const guard=setTimeout(()=>child.kill(),10000);
  const code=await end.finally(()=>clearTimeout(guard));
  if(prompt==='large'){
    assert.equal(code,0,stderr);
    assert.equal(count,frameCount);
    assert.equal(bytes,frameCount*frameBytes);
    assert.deepEqual(errors,[]);
    assert.equal(exits.at(-1)?.exit_code,0);
  }else{
    assert.notEqual(code,0);
    assert.ok(errors.includes('LINE_LIMIT'));
    assert.equal(count,0);
  }
});
