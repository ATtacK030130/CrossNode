// Real installed Codex MCP lifecycle, independent home and stdio fixture; no inference request.
import assert from 'node:assert/strict';import fs from'node:fs/promises';import path from'node:path';import{createCodexRuntime}from'../../packages/agent-host/src/codex.ts';import{agentEnvironment}from'../../packages/agent-host/src/runtime-settings.ts';
const executable=process.argv[2];assert.ok(executable&&path.isAbsolute(executable));
const directory=await fs.mkdtemp(path.resolve('.scratch/codex-mcp-phase3/adapter-')),home=path.join(directory,'home');await fs.mkdir(home);
const mcp=path.join(directory,'mcp.mjs'),log=path.join(directory,'mcp-log.jsonl');
await fs.writeFile(mcp,`import{createInterface}from'node:readline';import fs from'node:fs';fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({boot:true,pid:process.pid})+'\\n');const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}));createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method})+'\\n');if(m.method==='initialize')send({id:m.id,result:{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'Fixture service',version:'1'}}});if(m.method==='tools/list')send({id:m.id,result:{tools:[]}});if(m.method==='resources/list')send({id:m.id,result:{resources:[]}});if(m.method==='resources/templates/list')send({id:m.id,result:{resourceTemplates:[]}});});`);
const config=`[mcp_servers.fixture]\ncommand=${JSON.stringify(process.execPath.replaceAll('\\','/'))}\nargs=${JSON.stringify([mcp.replaceAll('\\','/')])}\n`;
await fs.writeFile(path.join(home,'config.toml'),config);
let runtime:Awaited<ReturnType<typeof createCodexRuntime>>|undefined;
try {
 runtime=await createCodexRuntime({executable,cwd:directory,model:'fixture-model',env:{...agentEnvironment([]),CODEX_HOME:home},nativeControls:{provider:'codex',sandbox_mode:'read-only',approval_policy:'on-request'},signal:AbortSignal.timeout(30000),
  executableArgs:['-c','model_provider="fixture"','-c','model_providers.fixture={name="Local fixture",base_url="http://127.0.0.1:9/v1",wire_api="responses",requires_openai_auth=false}'],stderr:b=>{if(process.env.CROSSNODE_FIXTURE_STDERR)process.stderr.write(b);}});
 const id=runtime.sessionId;
 const first=await runtime.readMcpStatus();assert.equal(first.status,'available');assert.equal(first.servers[0].status,'connected');assert.equal(first.reload_scope,'all');assert.equal(first.reconnect_allowed,false);
 const boots=async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(x=>x.boot).length;
 const before=await boots();const second=await runtime.readMcpStatus();assert.equal(second.status,'available');assert.equal(await boots(),before,'subsequent status queries reuse the thread MCP connection');
 await fs.writeFile(path.join(home,'config.toml'),config+config.replace('[mcp_servers.fixture]','[mcp_servers.second]'));
 const receipt=await runtime.reloadMcpServers();assert.equal(receipt.status,'accepted');assert.equal(receipt.native_session_id,id);assert.equal(runtime.sessionId,id);assert.equal(runtime.alive,true);
 const after=await runtime.readMcpStatus();assert.equal(after.status,'available');assert.deepEqual(after.servers.map(s=>s.name).sort(),['fixture','second']);
 const report={executable,model_calls:0,thread_id_unchanged:runtime.sessionId===id,status_reuses_mcp:true,reload_ack:receipt.status,reload_scope:'all',after:after.servers,first_discovery_mcp_processes:before,final_mcp_processes:await boots()};
 await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,directory}));
}finally{await runtime?.close();}
