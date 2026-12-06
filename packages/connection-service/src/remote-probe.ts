// Evaluated by the installed remote Node runtime. No model invocation or project mutation.
// Only a minimal MCP readiness envelope crosses back into service diagnostics.
export const remoteProbe = String.raw`
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const [entry,config]=process.argv.slice(1);
const child=spawn(process.execPath,[entry],{env:{...process.env,CROSSNODE_BRIDGE_CONFIG:config},stdio:['pipe','pipe','pipe']});
child.stderr.resume();child.stdin.on('error',()=>{});
const pending=new Map();let id=0;let finished=false;
function end(code){if(finished)return;finished=true;clearTimeout(timer);child.kill();process.exitCode=code;}
const timer=setTimeout(()=>{process.stdout.write(JSON.stringify({ok:false,code:'MCP_TIMEOUT'}));end(2);},12000);
child.on('error',()=>end(2));child.on('close',()=>{if(!finished)end(2)});
createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error('MCP_PROTOCOL')):p.resolve(m.result);}}catch{end(2)}});
function call(method,params){return new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');});}
(async()=>{await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'crossnode-health',version:'1'}});
child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
const tools=await call('tools/list',{});if(!tools.tools.some(t=>t.name==='workspace_info'))throw Error('MCP_TOOLS');
const r=await call('tools/call',{name:'workspace_info',arguments:{}});
const data=r.structuredContent||JSON.parse(r.content.find(c=>c.type==='text').text);
if(r.isError){process.stdout.write(JSON.stringify({ok:false,code:data.error?.code||'MCP_DENIED'}));end(2);return;}
process.stdout.write(JSON.stringify({ok:true,workspace_id:data.workspace_id,execution_node_id:data.execution_node_id}));end(0);
})().catch(()=>{process.stdout.write(JSON.stringify({ok:false,code:'MCP_PROTOCOL'}));end(2)});
`;
