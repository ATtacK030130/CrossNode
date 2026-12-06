import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {controlFilename} from '../packages/agent-host/src/runtime-control.ts';

test('persistent worker binds native MCP controls to the current session, native context and configuration',{timeout:25000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-mcp-worker-'));
  const cli=path.join(root,'cli.mjs'),log=path.join(root,'calls.jsonl'),command=path.join(root,'command.json'),boot=path.join(root,'boot.json');
  const config=path.join(root,'config'),mcp=path.join(root,'mcp.json'),bridge=path.join(root,'bridge.json'),token=path.join(root,'token');
  const lease='d'.repeat(48);
  await fs.mkdir(config);await fs.writeFile(token,'fixture-token'.repeat(8));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:root,parent_stdin:true,protocol_version:3,control_lease:lease}));
  await fs.writeFile(cli,`import fs from'node:fs';import{createInterface}from'node:readline';let state='failed';const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
if(m.type==='control_request'){if(m.request.subtype==='mcp_reconnect')state='connected';send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:m.request.subtype==='mcp_status'?{mcpServers:[{name:'crossnode',status:state,source:'dynamic',config:{secret:'secret-value'}}]}:{}}});}
if(m.type==='user'){send({type:'system',subtype:'init',session_id:'native-worker'});send({...m,session_id:'native-worker'});send({type:'result',subtype:'success',session_id:'native-worker',uuid:m.uuid+'-result',queued_turn_count:0});}});`);
  const child=spawn(process.execPath,[path.resolve('packages/agent-host/src/persistent-runner.ts'),boot],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  t.after(async()=>{child.stdin.end();const timer=setTimeout(()=>child.kill(),2000);await closed;clearTimeout(timer);
    const real=await fs.realpath(root);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert.ok(path.basename(real).startsWith('crossnode-mcp-worker-'));await fs.rm(real,{recursive:true});});
  const frames:any[]=[];let pending='',stderr='';
  child.stdout.on('data',b=>{pending+=b.toString();for(;;){const at=pending.indexOf('\n');if(at<0)break;frames.push(JSON.parse(pending.slice(0,at)));pending=pending.slice(at+1);}});
  child.stderr.on('data',b=>stderr+=b.toString());
  const until=async(check:()=>boolean)=>{const end=Date.now()+8000;while(!check()){if(Date.now()>end)throw Error('Worker fixture timeout '+stderr);await delay(10);}};
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.ready'));assert.equal(frames[0].native_mcp,true);
  const turn=async(id:string)=>{
    const input={provider:'claude',executable:process.execPath,executable_args:[cli],mcp_config:mcp,prompt:'synthetic',native_cwd:root,
      native_controls:{provider:'claude',permission_mode:'default'},runtime:{web_search:'disabled',environment_keys:[],native_config:{kind:'claude',config_dir:config}},...(id!=='turn-a'?{resume:'native-worker'}:{})};
    await fs.writeFile(command+'.tmp',JSON.stringify({id,input}));await fs.rename(command+'.tmp',command);
    await until(()=>frames.some(f=>f.type==='crossnode.runtime.done'&&f.id===id));
    assert.equal(frames.find(f=>f.type==='crossnode.runtime.done'&&f.id===id).status,'completed');
  };
  let sequence=0;
  const control=async(id:string,action:string,session_id='turn-a',expected_native_session_id='native-worker')=>{
    const type=action==='mcp_status'?'crossnode.runtime.mcp_status':'crossnode.runtime.mcp_reconnect';
    const count=frames.filter(f=>f.type===type&&f.id===id).length;
    const request={lease,session_id,id,action,text:'',expected_native_session_id,expires_at:Date.now()+10000,sequence:++sequence,...(action!=='mcp_status'?{server_name:'crossnode'}:{})};
    const file=path.join(root,controlFilename(lease,id));await fs.writeFile(file+'.tmp',JSON.stringify(request));await fs.rename(file+'.tmp',file);
    await until(()=>frames.filter(f=>f.type===type&&f.id===id).length>count);
    return frames.filter(f=>f.type===type&&f.id===id).at(-1).result;
  };
  await turn('turn-a');
  assert.equal((await control('status-a','mcp_status')).status,'available');
  assert.equal((await control('foreign','mcp_status','turn-a','another-native')).status,'unavailable');
  const result=await control('reconnect-a','mcp_reconnect');assert.equal(result.status,'connected');
  assert.deepEqual(await control('reconnect-a','mcp_reconnect_result'),result);
  assert.deepEqual(await control('reconnect-a','mcp_reconnect'),result);
  await turn('turn-b');
  assert.equal((await control('stale-session','mcp_status')).status,'unavailable');
  assert.equal((await control('current','mcp_status','turn-b')).status,'available');
  await fs.writeFile(path.join(config,'.credentials.json'),'synthetic-account-change');
  assert.equal((await control('config-changed','mcp_status','turn-b')).status,'unavailable');
  const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(l=>JSON.parse(l));
  assert.equal(calls.filter(c=>c.request?.subtype==='mcp_reconnect').length,1);
  assert.equal(calls.filter(c=>c.type==='user').length,2);
  assert.equal(JSON.stringify(frames).includes('secret-value'),false);
});
