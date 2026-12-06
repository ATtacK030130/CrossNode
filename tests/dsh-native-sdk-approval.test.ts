import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDshRuntime } from '../packages/agent-host/src/dsh.ts';

// A subprocess protocol peer checks the host-side public SDK contract. Package
// stubs make only installation discovery available; they execute no tool/model.
async function fixture(t: TestContext, scope='owned') {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-native-approval-'));
  const install=async(name:string)=>{
    const dir=path.join(root,'node_modules','@deepseek-ai','dsh-'+name);
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh-'+name,type:'module',main:'index.js'}));
    await fs.writeFile(path.join(dir,'index.js'),'export default {};');
  };
  for(const name of ['sdk-jsonrpc-server','sdk-protocol','token-meter','compaction-basic','llm','sandbox-policy','user-approval','fs-sandbox','tool-fs','sandbox-local','subprocess-local','shell-env',
    process.platform==='win32'?'pwsh-sandbox':'bash-sandbox',process.platform==='win32'?'tool-pwsh':'tool-bash'])await install(name);
  const script=path.join(root,'peer.mjs'),log=path.join(root,'wire.jsonl'),mcpConfig=path.join(root,'mcp.json');
  await fs.writeFile(mcpConfig,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  await fs.writeFile(script,`import {createInterface} from 'node:readline';import{appendFileSync}from'node:fs';
    const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');let sessionId,seq=0,done=false,waiter;
    const event=(type,data)=>send({method:'session.event',params:{sessionId,event:{seq:++seq,type,data}}});
    const finish=()=>{done=true;event('turn/end',{reason:{kind:'completed'}});if(waiter)send({id:waiter,result:{}});};
    createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);appendFileSync(${JSON.stringify(log)},line+'\\n');
      if(m.method==='initialize'){send({method:'crossnode.safety',params:{version:1,executor_guard:true,native_permissions:true,ready:true,tools:['mcp__crossnode__workspace_info']}});send({id:m.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime'},crossnodeControls:{version:1,native_permissions:true,plan:true}}});}
      if(m.method==='crossnode/setMode')send({id:m.id,result:{mode:m.params.mode}});
      if(m.method==='crossnode/setPermissions')send({id:m.id,result:m.params});
      if(m.method==='session/prompt'){sessionId=m.params.sessionId;send({id:m.id,result:{messageId:'input'}});event('agent/inbox/spliced',{inserted:[{id:'input'}]});
        send({id:'approval',method:'approval/request',params:{sessionId:${JSON.stringify(scope)}==='owned'?sessionId:'foreign',toolName:'pwsh',callId:'tool-1',reason:'run selected operation',crossnodeToolCall:{name:'pwsh',arguments:'{"command":"test"}'}}});}
      if(m.method==='session/wait'){if(done)send({id:m.id,result:{}});else waiter=m.id;}
      if(m.id==='approval')finish();
      if(m.method==='shutdown'){send({id:m.id,result:{}});process.exit(0);}
    });`);
  const controls={provider:'dsh' as const,permission_mode:'workspace-write',approval_policy:'ask'};
  const runtime=await createDshRuntime({executable:process.execPath,executableArgs:[script],cwd:root,mcpConfig,model:'fixture',
    signal:AbortSignal.timeout(10000),nativeControls:controls,stderr:()=>{},dsh:{home:path.join(root,'home'),profile:'crossnode',provider:'deepseek-official',patches:[]}});
  t.after(async()=>{await runtime.close();assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-native-approval-'));await fs.rm(root,{recursive:true,force:true});});
  return{runtime,read:async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

for(const behavior of ['allow','deny'] as const)test('DSH public SDK approval maps '+behavior+' once and preserves operation detail',async t=>{
  const f=await fixture(t);let calls=0;
  await f.runtime.prompt({prompt:'fixture',signal:AbortSignal.timeout(5000),emit:()=>{},nativeApproval:async request=>{
    calls++;assert.equal(request.tool_name,'pwsh');assert.deepEqual(request.input,{call_id:'tool-1',reason:'run selected operation',tool_call:{name:'pwsh',arguments:'{"command":"test"}'}});
    return behavior==='allow'?{behavior:'allow'}:{behavior:'deny',message:'declined'};
  }});
  const log=await f.read();
  assert.equal(log.find(row=>row.method==='initialize').params.approvalRequests,true);
  assert.equal(calls,1);assert.deepEqual(log.find(row=>row.id==='approval').result,{outcome:behavior==='allow'?'allowed-once':'rejected'});
});

test('DSH public SDK approval cannot prompt in plan mode or for another session',async t=>{
  for(const scope of ['owned','foreign']){
    const f=await fixture(t,scope);let calls=0;
    await f.runtime.prompt({prompt:'fixture',mode:scope==='owned'?'plan':'default',signal:AbortSignal.timeout(5000),emit:()=>{},nativeApproval:async()=>{calls++;return{behavior:'allow'};}});
    assert.equal(calls,0);assert.deepEqual((await f.read()).find(row=>row.id==='approval').result,{outcome:'rejected'});
  }
});

test('DSH turn ending before an approval answer cannot return allowed-once',async t=>{
  const f=await fixture(t);const abort=new AbortController();let answered!:()=>void;
  const asked=new Promise<void>(resolve=>{answered=resolve;});
  const operation=f.runtime.prompt({prompt:'fixture',signal:abort.signal,emit:()=>{},nativeApproval:async()=>{
    answered();await new Promise(resolve=>abort.signal.addEventListener('abort',resolve,{once:true}));return{behavior:'allow'};
  }});
  const failed=assert.rejects(operation);await asked;abort.abort();await failed;
  assert.equal((await f.read()).some(row=>row.id==='approval'&&row.result?.outcome==='allowed-once'),false);
});
