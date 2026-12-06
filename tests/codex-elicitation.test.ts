import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createCodexRuntime} from '../packages/agent-host/src/codex.ts';
import {normalizeCodexElicitation,codexElicitationResponse} from '../packages/agent-host/src/codex-elicitation.ts';
import {nativeElicitationBroker,type NativeElicitationHandler} from '../packages/agent-host/src/native-elicitation.ts';
import type {BridgeClient} from '../packages/mcp-bridge/src/client.ts';

const form={threadId:'native-thread',turnId:'turn-1',serverName:'fixture-mcp',mode:'form',message:'Fixture form',requestedSchema:{
  type:'object',required:['name','count','enabled','colors'],properties:{
    name:{type:'string',default:null,title:null,minLength:0,maxLength:null},
    count:{type:'integer',minimum:0,maximum:null},enabled:{type:'boolean',default:false},
    colors:{type:'array',items:{anyOf:[{const:'r',title:'Red'},{const:'g',title:'Green'}]},default:null,minItems:1,maxItems:null},
  }}};
const content={name:'',count:0,enabled:false,colors:['g']};

async function fixture(t:TestContext,params:Record<string,unknown>=form,mode='') {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-codex-elicit-'));
  const script=path.join(directory,'fake.mjs'),log=path.join(directory,'wire.jsonl');
  await fs.writeFile(script,`import fs from'node:fs';import{createInterface}from'node:readline';
  const send=m=>process.stdout.write(JSON.stringify(m)+'\\n'),request=${JSON.stringify(params)},mode=${JSON.stringify(mode)};let n=0;
  const finish=()=>send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'turn-'+n,status:'completed'}}});
  createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
   if(m.method==='initialize')send({id:m.id,result:{}});
   if(m.method==='config/read')send({id:m.id,result:{config:{}}});
   if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'native-thread'}}});
   if(m.method==='turn/start'){n++;send({id:m.id,result:{turn:{id:'turn-'+n}}});if(n>1){finish();return;}
    if(mode==='child')send({method:'thread/started',params:{thread:{id:'child',parentThreadId:'native-thread'}}});
    send({id:'ask-1',method:'mcpServer/elicitation/request',params:request});
    if(mode==='duplicate')send({id:'ask-1',method:'mcpServer/elicitation/request',params:request});
    if(mode==='cancel'||mode==='late')setTimeout(()=>{if(mode==='cancel')send({method:'serverRequest/resolved',params:{threadId:'native-thread',requestId:'ask-1'}});finish();},60);
   }
   if(m.id==='ask-1'){
    send({method:'serverRequest/resolved',params:{threadId:request.threadId,requestId:'ask-1'}});
    if(mode==='child')send({method:'turn/completed',params:{threadId:'child',turn:{id:'child-turn',status:'completed'}}});finish();
   }
   if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'native-thread',turn:{id:'turn-'+n,status:'interrupted'}}});}
  });`);
  const runtime=await createCodexRuntime({executable:process.execPath,executableArgs:[script],cwd:directory,interruptTimeoutMs:1000});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('crossnode-codex-elicit-'));await fs.rm(directory,{recursive:true,force:true});});
  const events:any[]=[];
  return {runtime,events,run:(nativeElicitation?:NativeElicitationHandler)=>runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(4000),nativeElicitation,emit:event=>events.push(event)}),
    wire:async()=>String(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

for(const mode of ['form','openai/form','openaiForm']) test('Codex '+mode+' preserves typed zero/false/selection values and null optional schema fields',async t=>{
  const f=await fixture(t,{...form,mode,turnId:null});let called=0;
  const result=await f.run(async request=>{called++;assert.equal(request.elicitation.mode,'form');return{action:'accept',content};});
  assert.equal(result.status,'completed');assert.equal(called,1);
  assert.deepEqual((await f.wire()).find(row=>row.id==='ask-1').result,{action:'accept',content});
  assert.equal((await f.wire()).find(row=>row.method==='initialize').params.capabilities.mcpServerOpenaiFormElicitation,undefined,'arbitrary extended JSON schemas are not advertised');
});

for(const action of ['decline','cancel'] as const)test('Codex form '+action+' returns explicit content:null',async t=>{
  const f=await fixture(t);await f.run(async()=>({action}));
  assert.deepEqual((await f.wire()).find(row=>row.id==='ask-1').result,{action,content:null});
});

test('Codex URL acceptance is submission, never fabricated external completion',async t=>{
  const f=await fixture(t,{threadId:'native-thread',turnId:null,serverName:'fixture-mcp',mode:'url',message:'Open fixture',url:'https://example.com/fixture',elicitationId:'url-1'});
  await f.run(async request=>{assert.equal(request.elicitation.mode,'url');assert.equal(request.onCompletion,undefined);return{action:'accept'};});
  assert.deepEqual((await f.wire()).find(row=>row.id==='ask-1').result,{action:'accept',content:null});
  assert.equal(f.events.some(event=>event.method==='crossnode/elicitationCompleted'),false);
  assert.equal((await f.wire()).some(row=>row.method==='mcpServer/event/stream/start'),false);
});

test('Codex native request resolution cancels the form and ignores a late answer',async t=>{
  const f=await fixture(t,form,'cancel');let signal:AbortSignal|undefined,answer!:(value:any)=>void;
  await f.run(async(_request,s)=>{signal=s;return await new Promise(resolve=>{answer=resolve;});});
  assert.equal(signal?.aborted,true);answer({action:'accept',content});await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await f.wire()).some(row=>row.id==='ask-1'),false);
});

test('Codex form cancellation during native interrupt settles without closing the reusable thread',async t=>{
  const f=await fixture(t);let ready!:()=>void;const asked=new Promise<void>(yes=>{ready=yes;});
  const pending=f.run(async(_request,signal)=>{ready();return new Promise((_yes,no)=>signal!.addEventListener('abort',()=>no(Error('cancelled')),{once:true}));});
  await asked;assert.equal((await f.runtime.interruptCurrent()).reusable,true);assert.equal((await pending).status,'cancelled');
  assert.equal((await f.run()).sessionId,'native-thread');
  assert.equal((await f.wire()).some(row=>row.id==='ask-1'),false);
});

for(const params of [{...form,threadId:'foreign'},{...form,turnId:'other-turn'},{...form,requestedSchema:{type:'object',properties:{nested:{type:'object'}}}},
  {...form,mode:'openai/userVerification',challenge:'device-proof'}])test('Codex unowned or unsupported form never fabricates an answer: '+JSON.stringify(params).slice(-90),async t=>{
  const f=await fixture(t,params);let called=0;await f.run(async()=>{called++;return{action:'accept',content};});
  assert.equal(called,0);assert.deepEqual((await f.wire()).find(row=>row.id==='ask-1').result,{action:'decline',content:null});
});

test('Codex elicitation is deduplicated and child ownership is preserved',async t=>{
  const duplicate=await fixture(t,form,'duplicate');let called=0;
  await duplicate.run(async()=>{called++;await new Promise(resolve=>setTimeout(resolve,15));return{action:'accept',content};});
  assert.equal(called,1);assert.equal((await duplicate.wire()).filter(row=>row.id==='ask-1').length,1);
  const child=await fixture(t,{...form,threadId:'child',turnId:null},'child');
  await child.run(async request=>{assert.equal(request.source?.native_id,'child');return{action:'decline'};});
});

test('Codex elicitation broker keeps provider/grant identity and rejects invalid form values',async()=>{
  const calls:any[]=[];
  const bridge={call:async(...args:any[])=>{calls.push(args);return {data:{status:'succeeded',result:{elicitation_response:{action:'accept',content}}}};}} as unknown as BridgeClient;
  const handler=nativeElicitationBroker(bridge,'node-fixture',new AbortController().signal,undefined,'codex');
  assert.deepEqual(await handler({request_id:'r1',elicitation:normalizeCodexElicitation(form)}),{action:'accept',content});
  assert.equal(calls[0][1].provider,'codex');assert.equal(calls[0][1].native_tool,'mcp_elicitation');
  assert.throws(()=>codexElicitationResponse(normalizeCodexElicitation(form),{action:'accept',content:{...content,count:'0'}}));
});
