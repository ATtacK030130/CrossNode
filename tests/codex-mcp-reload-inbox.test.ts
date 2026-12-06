import assert from'node:assert/strict';import{test}from'node:test';import fs from'node:fs/promises';import path from'node:path';import os from'node:os';import{createHash}from'node:crypto';import{RuntimeMcpInbox}from'../packages/agent-host/src/runtime-mcp-inbox.ts';
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
test('reload receipt survives inbox restart and lookup never repeats a mutation',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-mcp-reload-'));t.after(async()=>{assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));await fs.rm(dir,{recursive:true});});let calls=0;const lease='a'.repeat(48),signal=new AbortController().signal;
 const options={directory:dir,lease,mcpReload:async()=>{calls++;return{status:'accepted' as const,native_session_id:'native'};}};
 const request={lease,session_id:'turn',id:'reload',action:'mcp_reload',expected_native_session_id:'native',expires_at:Date.now()+6000};
 assert.equal((await new RuntimeMcpInbox(options).deliver(request,signal)).status,'accepted');assert.equal((await new RuntimeMcpInbox(options).deliver({...request,action:'mcp_reload_result'},signal)).status,'accepted');assert.equal(calls,1);
 const foreign=await new RuntimeMcpInbox(options).deliver({...request,expected_native_session_id:'other'},signal);assert.equal(foreign.status,'rejected');assert.equal(calls,1);
 const legacy={...request,id:'legacy',action:'mcp_reconnect_result',server_name:'fixture'};
 const digest=sha(JSON.stringify(['mcp_reconnect',lease,'turn','legacy','native','fixture']));
 const file=path.join(dir,'runtime-mcp-'+sha(lease).slice(0,32)+'-'+sha('legacy')+'-result.json');
 await fs.writeFile(file,JSON.stringify({version:1,request_sha256:digest,result:{status:'connected',native_session_id:'native',server_name:'fixture'}}),{mode:0o600});
 assert.equal((await new RuntimeMcpInbox(options).deliver(legacy,signal)).status,'connected');assert.equal(calls,1);
});
