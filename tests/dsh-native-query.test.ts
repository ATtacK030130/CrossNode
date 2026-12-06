import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createDshRuntime} from '../packages/agent-host/src/dsh.ts';

async function fixture(t:any,mode='early') {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-query-'));
  let runtime:Awaited<ReturnType<typeof createDshRuntime>>|undefined;
  t.after(async()=>{await runtime?.close();assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true});});
  const mcp=path.join(root,'mcp.json'),log=path.join(root,'calls.jsonl'),script=path.join(root,'sdk.mjs');
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  await fs.writeFile(script,`import readline from 'node:readline';import fs from 'node:fs';
    const mode=${JSON.stringify(mode)},log=${JSON.stringify(log)};let sequence=0;
    const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\\n');
    for await(const line of readline.createInterface({input:process.stdin})){
      const m=JSON.parse(line);fs.appendFileSync(log,JSON.stringify(m)+'\\n');let result={};
      if(m.method==='initialize') {send({method:'crossnode.safety',params:{version:1,executor_guard:true,ready:true,tools:['mcp__crossnode__workspace_info']}});
        result={serverInfo:{name:'deepseek-harness-sdk-runtime',version:'0.0.1'},crossnodeControls:{version:1,query:mode!=='legacy',query_compact:mode!=='legacy',compact:true,plan:true}};}
      if(m.method==='crossnode/setMode')result={mode:m.params.mode};
      if(m.method==='crossnode/compact')result={status:'completed',sessionId:'kept-session',compacted:false};
      if(m.method==='session/query'){
        const completion={sessionId:'kept-session',commandId:'command-1',finishReason:mode==='failure'?'error':'completed',finalResponse:mode==='failure'?'Command failed':'Done'};
        if(mode==='prompt'){
          const event=(type,data)=>send({method:'session.event',params:{sessionId:'kept-session',event:{seq:++sequence,type,data}}});
          event('agent/inbox/spliced',{inserted:[{id:'input-1'}]});
          send({id:m.id,result:{kind:'prompt',messageId:'input-1'}});
          for(let i=0;i<300;i++)event('agent/inbox/spliced',{inserted:[{id:'extra-'+i}]});
          event('assistant/message',{message:{content:[{type:'text',text:'Reply'}]}});event('turn/end',{reason:{kind:'completed'}});continue;
        }
        if(mode==='reject'){send({id:m.id,error:{code:-32603,message:'native failed'}});continue;}
        result={kind:'command',execution:{commandId:'command-1',result:mode==='failure'?{kind:'error',text:'Command failed'}:{kind:'success',...(mode==='no-history'?{}:{sourceEventSeq:12})}}};
        if(['early','failure','no-history'].includes(mode))send({method:'session.query.completed',params:completion});
        send({id:m.id,result});
        if(mode==='late')setTimeout(()=>send({method:'session.query.completed',params:completion}),70);
        if(mode==='wrong'){
          send({method:'session.query.completed',params:{...completion,commandId:'other'}});
          send({method:'session.query.completed',params:{...completion,sessionId:'foreign'}});
          setTimeout(()=>process.exit(23),70);
        }
        if(mode==='disconnect')setTimeout(()=>process.exit(24),30);
        continue;
      }
      send({id:m.id,result});if(m.method==='shutdown')process.exit(0);
    }`);
  runtime=await createDshRuntime({cwd:root,mcpConfig:mcp,executable:process.execPath,executableArgs:[script],model:'fixture',resume:'kept-session',
    dsh:{home:path.join(root,'home'),profile:'crossnode',provider:'deepseek-official',patches:[]},signal:AbortSignal.timeout(10000),stderr(){}});
  return {runtime,lease:path.join(root,'home','.crossnode-running'),calls:async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}
for(const mode of ['early','late','no-history','legacy'])test('compact settles only its exact command completion: '+mode,async t=>{
  const f=await fixture(t,mode),events:any[]=[];
  const running=f.runtime.control({action:'compact',signal:AbortSignal.timeout(4000),emit:e=>events.push(e)});
  assert.equal(events.some(e=>e.method==='crossnode/compactionCompleted'),false);
  assert.equal((await running).status,'completed');
  assert.equal(events.find(e=>e.method==='crossnode/compactionCompleted').params.compacted,!['no-history','legacy'].includes(mode));
  const calls=await f.calls();assert.equal(calls.filter(x=>x.method==='session/prompt').length,0);
  assert.equal(calls.filter(x=>x.method===(mode==='legacy'?'crossnode/compact':'session/query')).length,1);
});
for(const mode of ['failure','reject','wrong','disconnect'])test('native query '+mode+' never becomes success or replays a model prompt',async t=>{
  const f=await fixture(t,mode),events:any[]=[];
  await assert.rejects(f.runtime.control({action:'compact',signal:AbortSignal.timeout(4000),emit:e=>events.push(e)}));
  assert.equal(events.some(e=>e.method==='crossnode/compactionCompleted'),false);
  const calls=await f.calls();assert.equal(calls.filter(x=>x.method==='session/query').length,1);
  assert.equal(calls.some(x=>['session/prompt','crossnode/compact'].includes(x.method)),false);
});
test('ordinary query prompt preserves exact receipt through a same-chunk event burst',async t=>{
  const f=await fixture(t,'prompt'),events:any[]=[];
  const result=await f.runtime.prompt({prompt:'/not-a-command literal text',signal:AbortSignal.timeout(4000),emit:e=>events.push(e),stderr(){}});
  assert.equal(result.status,'completed');assert.equal(result.sessionId,'kept-session');
  assert.equal(events.filter(e=>e.method==='crossnode/promptAnchor').length,1);
  assert.equal(events.find(e=>e.method==='crossnode/promptAnchor').params.message_id,'input-1');
  const calls=await f.calls();assert.equal(calls.filter(x=>x.method==='session/query').length,1);
  assert.equal(calls.find(x=>x.method==='session/query').params.contentBlocks[0].text,'/not-a-command literal text');
});
test('command result is reported only through its correlated completed projection',async t=>{
  const f=await fixture(t),events:any[]=[];
  const result=await f.runtime.prompt({prompt:'/compact',signal:AbortSignal.timeout(4000),emit:e=>events.push(e),stderr(){}});
  assert.equal(result.status,'completed');assert.equal(events.filter(e=>e.method==='crossnode/queryCompleted').length,1);
  assert.equal(events.find(e=>e.method==='crossnode/queryCompleted').params.commandId,'command-1');
  assert.equal(events.some(e=>e.method==='crossnode/promptAnchor'),false);
});

test('abort after the query response cancels completion waiting and releases only the owned runtime',async t=>{
  const f=await fixture(t,'wait'),events:any[]=[],abort=new AbortController();
  const running=f.runtime.control({action:'compact',signal:abort.signal,emit:e=>events.push(e)});
  const rejected=assert.rejects(running);
  for(let attempt=0;attempt<100;attempt++) {
    if((await f.calls()).some(x=>x.method==='session/query'))break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  // The fixture acknowledges immediately but never sends command completion.
  await new Promise(resolve=>setTimeout(resolve,20));
  abort.abort(); await rejected;
  assert.equal(f.runtime.alive,false);
  assert.equal(events.some(e=>e.method==='crossnode/compactionCompleted'),false);
  const calls=await f.calls();assert.equal(calls.filter(x=>x.method==='session/query').length,1);
  assert.equal(calls.some(x=>['session/prompt','crossnode/compact'].includes(x.method)),false);
  await assert.rejects(fs.access(f.lease),{code:'ENOENT'});
});
