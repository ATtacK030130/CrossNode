import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createClaudeRuntime} from '../packages/agent-host/src/claude-runtime.ts';
import {deriveNativeRecoveryEffects} from '../packages/coordinator/src/session-recovery.ts';

// A real child process speaks the native protocol; it has no account or model.
const source=String.raw`
import {createInterface} from 'node:readline';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
let ordinal=0;
createInterface({input:process.stdin}).on('line',line=>{
 const input=JSON.parse(line);
 if(input.type==='control_request'){
  send({type:'control_response',response:{subtype:'success',request_id:input.request_id,response:{}}});return;
 }
 if(input.type!=='user')return;
 const n=++ordinal,scenario=input.message.content[0].text;
 const user=(uuid,content)=>({type:'user',uuid,session_id:'native-lifecycle',parent_tool_use_id:null,message:{role:'user',content}});
 // A resume replay must not appear as this turn's activity or settle its tools.
 send({type:'assistant',session_id:'native-lifecycle',message:{role:'assistant',content:[{type:'tool_use',id:'replayed-before-ack',name:'Write',input:{}}]}});
 send(user('replay-result-before-ack',[{type:'tool_result',tool_use_id:'replayed-before-ack',content:'historical result'}]));
 send({...input,session_id:'native-lifecycle'});
 send(user('replay-result-after-ack',[{type:'tool_result',tool_use_id:'replayed-before-ack',content:'historical result'}]));
 send(user('previous-turn-result',[{type:'tool_result',tool_use_id:'tool-'+(n-1),content:'late previous result'}]));
 send(user('orphan-result',[{type:'tool_result',tool_use_id:'never-called',content:'unrelated result'}]));
 const call={type:'tool_use',id:'tool-'+n,name:'Bash',input:{command:'synthetic operation'}};
 if(scenario==='stream-only')send({type:'stream_event',session_id:'native-lifecycle',event:{type:'content_block_start',index:0,content_block:call}});
 else send({type:'assistant',session_id:'native-lifecycle',message:{role:'assistant',content:[call]}});
 if(scenario!=='unfinished'){
  const result={type:'tool_result',tool_use_id:call.id,is_error:scenario==='failed',content:[
   {type:'text',text:scenario==='large'?'x'.repeat(3*1024*1024):scenario==='failed'?'synthetic native failure':'synthetic native output'},
   {type:'image',source:{type:'base64',media_type:'image/png',data:'TOOL_IMAGE_BASE64_SENTINEL'}}
  ]};
  send({...user('tool-result-'+n,[
   {type:'text',text:'OWNER_PROMPT_ECHO_SENTINEL'},
   {type:'image',source:{type:'base64',media_type:'image/png',data:'OWNER_IMAGE_BASE64_SENTINEL'}},result
  ]),tool_use_result:{exitCode:scenario==='failed'?1:0,image_base64:'SIDECAR_IMAGE_BASE64_SENTINEL'}});
 }
 send({type:'result',subtype:'success',is_error:false,session_id:'native-lifecycle',uuid:'final-'+n});
});
`;

async function fixture(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-claude-tool-receipt-'));
  const executable=path.join(directory,'fixture.mjs'),mcp=path.join(directory,'mcp.json');
  await fs.writeFile(executable,source);
  await fs.writeFile(mcp,'{"mcpServers":{}}');
  const runtime=await createClaudeRuntime({executable:process.execPath,executableArgs:[executable],
    cwd:directory,mcpConfig:mcp,env:{...process.env},resume:'native-lifecycle'});
  t.after(async()=>{
    await runtime.close();
    const resolved=await fs.realpath(directory);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-claude-tool-receipt-'));
    await fs.rm(resolved,{recursive:true});
  });
  return async(scenario:string)=>{
    const events:Record<string,any>[]=[];
    const result=await runtime.prompt({prompt:scenario,signal:AbortSignal.timeout(5000),emit:event=>events.push(event)});
    assert.equal(result.status,'completed');
    return events;
  };
}

for(const scenario of ['success','failed','stream-only'])test(
  `Claude preserves ${scenario} tool-result lifecycle without replaying owner content`,
  {timeout:10000},async t=>{
    const prompt=await fixture(t),events=await prompt(scenario);
    const receipts=events.filter(event=>event.type==='user');
    assert.equal(receipts.length,1,'only the current observed call gets a receipt');
    const receipt=receipts[0];
    assert.equal(receipt.uuid,'tool-result-1');
    assert.equal(receipt.session_id,'native-lifecycle');
    assert.equal(receipt.parent_tool_use_id,null);
    assert.equal(receipt.message.role,'user');
    assert.equal(receipt.message.content.length,1,'mixed owner text/images stay hidden');
    const block=receipt.message.content[0];
    assert.equal(block.type,'tool_result');
    assert.equal(block.tool_use_id,'tool-1');
    assert.equal(block.is_error,scenario==='failed');
    assert.equal(block.content[0].text,scenario==='failed'?'synthetic native failure':'synthetic native output');
    assert.deepEqual(block.content[1],{type:'image',source:{type:'base64',media_type:'image/png'}});
    assert.deepEqual(receipt.tool_use_result,{exitCode:scenario==='failed'?1:0});
    assert.doesNotMatch(JSON.stringify(events),/SENTINEL|historical result|late previous result|unrelated result/);
    assert.equal(deriveNativeRecoveryEffects('claude',events.map(native=>({native}))),'settled');
    assert.equal(events.filter(event=>event.method==='crossnode/promptAnchor').length,1);
    assert.equal(events.filter(event=>event.method==='crossnode/runtimeProgress'&&event.params.phase==='waiting_model').length,1);
  },
);

test('Claude keeps tool lifecycle scoped to each current input and leaves missing results unconfirmed',
  {timeout:10000},async t=>{
    const prompt=await fixture(t);
    const first=await prompt('success'),second=await prompt('failed'),third=await prompt('unfinished');
    assert.deepEqual(first.filter(event=>event.type==='user').flatMap(event=>event.message.content.map((block:any)=>block.tool_use_id)),['tool-1']);
    assert.deepEqual(second.filter(event=>event.type==='user').flatMap(event=>event.message.content.map((block:any)=>block.tool_use_id)),['tool-2']);
    assert.equal(third.filter(event=>event.type==='user').length,0,'no receipt is invented for an unfinished call');
    assert.equal(deriveNativeRecoveryEffects('claude',third.map(native=>({native}))),'unconfirmed');
  },
);

test('large native tool output keeps its exact lifecycle inside the existing transport budget',
  {timeout:10000},async t=>{
    const prompt=await fixture(t),events=await prompt('large');
    const receipts=events.filter(event=>event.type==='user');
    assert.equal(receipts.length,1);
    assert.equal(receipts[0].detail_truncated,true,'display omission is explicit without marking lifecycle evidence truncated');
    assert.equal(receipts[0].truncated,undefined);
    assert.deepEqual(receipts[0].message.content,[{type:'tool_result',tool_use_id:'tool-1',is_error:false,content:[],detail_truncated:true}]);
    assert.equal(receipts[0].tool_use_result,undefined);
    for(const event of events)assert.ok(Buffer.byteLength(JSON.stringify(event))<2*1024*1024);
    assert.equal(deriveNativeRecoveryEffects('claude',events.map(native=>({native}))),'settled');
    const next=await prompt('success');
    assert.equal(next.filter(event=>event.type==='result').length,1,'oversized display output never tears down the reusable CLI');
  },
);
