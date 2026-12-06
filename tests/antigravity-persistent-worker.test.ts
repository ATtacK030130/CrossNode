import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {runtimeInterruptFilename} from '../packages/agent-host/src/runtime-interrupt.ts';
import {controlFilename} from '../packages/agent-host/src/runtime-control.ts';

test('Antigravity worker keeps project cwd private, reuses exact context and fences stale native stop',
  {skip:process.platform!=='win32',timeout:20000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-agy-worker-'));
  const cli=path.join(directory,'fixture.mjs'),command=path.join(directory,'command.json'),boot=path.join(directory,'boot.json');
  const mcp=path.join(directory,'mcp.json'),bridge=path.join(directory,'bridge.json'),token=path.join(directory,'token');
  const log=path.join(directory,'wire.jsonl'),project=path.join(directory,'project'),config=path.join(directory,'account');
  const lease='a'.repeat(48);
  await fs.mkdir(project);await fs.mkdir(config);await fs.writeFile(token,'synthetic'.repeat(10));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:directory,parent_stdin:true,protocol_version:3,control_lease:lease}));
  await fs.writeFile(cli,`
import{createInterface}from'node:readline';import{appendFileSync}from'node:fs';
const log=v=>appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
const send=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\\n');
log({boot:true,cwd:process.cwd(),home:process.env.HOME});let prompt;
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
if(m.method==='initialize')send({id:m.id,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.4'},agentCapabilities:{loadSession:true}}});
if(m.method==='session/new'||m.method==='session/load')send({id:m.id,result:{sessionId:'same-agy',modes:{currentModeId:'default',availableModes:[{id:'default'}]}}});
if(m.method==='session/prompt'){const prev=prompt;prompt=m.id;if(m.params.prompt[0].text==='hold')return;
if(m.params.prompt[0].text==='hold-steer')return;
if(m.params.prompt[0].text==='steer-now'){send({id:prev,result:{stopReason:'end_turn'}});
send({method:'session/update',params:{sessionId:'same-agy',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'steered answer'}}}});
send({id:m.id,result:{stopReason:'end_turn'}});return;}
send({method:'session/update',params:{sessionId:'same-agy',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'synthetic answer'}}}});
send({id:m.id,result:{stopReason:'end_turn'}});}
if(m.method==='session/cancel')send({id:prompt,result:{stopReason:'cancelled'}});
});`);
  const runner=fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url));
  const child=spawn(process.execPath,[runner,boot],{cwd:directory,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  t.after(async()=>{child.stdin.end();const timer=setTimeout(()=>child.kill(),2000);try{await closed;}finally{clearTimeout(timer);}
    const real=await fs.realpath(directory);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-agy-worker-'));await fs.rm(real,{recursive:true});});
  const frames:Record<string,any>[]=[];let buffer='',stderr='';
  child.stdout.on('data',b=>{buffer+=b.toString();for(;;){const i=buffer.indexOf('\n');if(i<0)break;frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}});
  child.stderr.on('data',b=>{stderr+=b.toString();});
  const until=async(check:()=>boolean)=>{const end=Date.now()+10000;while(!check()){if(Date.now()>end)throw Error('Worker timed out '+stderr+' '+JSON.stringify(frames.slice(-4)));await delay(10);}};
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.ready'));
  const publish=async(id:string,text:string)=>{
    await fs.writeFile(command+'.tmp',JSON.stringify({id,input:{provider:'antigravity',executable:process.execPath,executable_args:[cli],
      mcp_config:mcp,prompt:text,native_cwd:project,native_controls:{provider:'antigravity',permission_mode:'default'},
      ...(id!=='first'?{resume:'same-agy'}:{}),runtime:{native_config:{kind:'antigravity',gemini_dir:config,app_data_dir:'crossnode'}}}}));
    await fs.rename(command+'.tmp',command);
  };
  const done=async(id:string)=>{await until(()=>frames.some(f=>f.type==='crossnode.runtime.done'&&f.id===id));return frames.find(f=>f.type==='crossnode.runtime.done'&&f.id===id)!;};
  await publish('first','finish');assert.equal((await done('first')).reusable,true);
  await publish('second','hold');await until(()=>frames.some(f=>f.id==='second'&&f.event?.params?.event==='turn_started'));
  const interrupt=async(session:string,id:string)=>{const file=path.join(directory,runtimeInterruptFilename(lease));
    await fs.writeFile(file+'.tmp',JSON.stringify({version:1,action:'interrupt',lease,session_id:session,id,expires_at:Date.now()+10000}));await fs.rename(file+'.tmp',file);};
  await interrupt('first','stale');await until(()=>frames.some(f=>f.type==='crossnode.runtime.interrupt_receipt'&&f.id==='stale'));
  assert.equal(frames.some(f=>f.type==='crossnode.runtime.done'&&f.id==='second'),false);
  await interrupt('second','stop');const stopped=await done('second');assert.equal(stopped.status,'cancelled');assert.equal(stopped.reusable,true);
  assert.equal(stopped.interrupt_receipt.native_session_id,'same-agy');
  await publish('third','finish');assert.equal((await done('third')).status,'completed');
  await publish('fourth','hold-steer');
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.control_capability'&&f.session_id==='fourth'&&f.capability?.supported===true));
  const steerFile=path.join(directory,controlFilename(lease,'steer-1'));
  await fs.writeFile(steerFile+'.tmp',JSON.stringify({lease,session_id:'fourth',id:'steer-1',text:'steer-now',expires_at:Date.now()+10000,sequence:1}));
  await fs.rename(steerFile+'.tmp',steerFile);
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.control_receipt'&&f.id==='steer-1'));
  const steerReceipt=frames.find(f=>f.type==='crossnode.runtime.control_receipt'&&f.id==='steer-1')!;
  assert.equal(steerReceipt.result.status,'accepted');assert.equal(steerReceipt.result.delivery,'current_turn');
  const fourthDone=await done('fourth');assert.equal(fourthDone.status,'completed');assert.equal(fourthDone.reusable,true);
  const wire=(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(wire.filter(f=>f.boot).length,1);assert.equal(wire[0].cwd,directory);
  assert.equal(wire[0].home,path.join(directory,'.cns-agy-home','home'));
  assert.equal(wire.filter(f=>f.method==='session/new').length,1);assert.equal(wire.filter(f=>f.method==='session/prompt').length,5);
  assert.equal((await fs.readdir(directory)).some(name=>/\.token\.epoch-/.test(name)),false);
});
