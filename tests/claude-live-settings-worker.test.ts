import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('persistent Claude hot updates inference keys, rechecks permissions, and safely reopens on refusal/default/config changes', {timeout:30000}, async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-live-settings-'));
  const boot=path.join(directory,'boot.json'),command=path.join(directory,'command.json'),cli=path.join(directory,'cli.mjs'),log=path.join(directory,'calls.jsonl');
  const token=path.join(directory,'token'),bridge=path.join(directory,'bridge.json'),mcp=path.join(directory,'mcp.json'),config=path.join(directory,'config');
  await fs.mkdir(config);await fs.writeFile(token,'synthetic'.repeat(10));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:directory,parent_stdin:true,protocol_version:3,control_lease:'c'.repeat(48)}));
  await fs.writeFile(cli,`
import fs from 'node:fs';import {createInterface} from 'node:readline';
const log=v=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n'),arg=n=>process.argv[process.argv.indexOf(n)+1];
let model=process.argv.includes('--model')?arg('--model'):'configured-default',effort=process.argv.includes('--effort')?arg('--effort'):'configured-effort';
const session=process.argv.includes('--resume')?arg('--resume'):'same-native-context';log({type:'boot',model,effort,session});
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
if(m.type==='control_request') {
 if(m.request.subtype==='apply_flag_settings') {
  if(m.request.settings.model==='reject-hot'){send({type:'control_response',response:{request_id:m.request_id,subtype:'error',error:'not supported'}});return;}
  if(m.request.settings.model)model=m.request.settings.model;if(m.request.settings.effortLevel)effort=m.request.settings.effortLevel;
 }
 send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{models:[{value:'opus'}]}}});return;
}
if(m.type==='user'){log({type:'effective',model,effort,session});send({type:'system',subtype:'init',session_id:session});send({...m,session_id:session});send({type:'result',subtype:'success',session_id:session,uuid:m.uuid+'-result'});}
});`);
  const child=spawn(process.execPath,[fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url)),boot],{cwd:directory,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  t.after(async()=>{child.stdin.end();const timer=setTimeout(()=>child.kill(),2000);try{await closed;}finally{clearTimeout(timer);}
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const frames:any[]=[];let buffer='',stderr='';
  child.stdout.on('data',b=>{buffer+=b.toString();for(;;){const i=buffer.indexOf('\n');if(i<0)break;frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}});
  child.stderr.on('data',b=>{stderr+=b.toString();});
  const until=async(f:()=>boolean)=>{const end=Date.now()+8000;while(!f()){if(Date.now()>end)throw Error('Timeout '+stderr);await delay(10);}};
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.ready'));
  assert.equal(frames[0].claude_live_settings,true);
  let n=0;
  async function turn(model:string|undefined,effort:string|undefined) {
    const id='turn-'+(++n),input={provider:'claude',executable:process.execPath,executable_args:[cli],mcp_config:mcp,
      prompt:'synthetic '+id,model,native_cwd:directory,native_controls:{provider:'claude',permission_mode:'default'},
      ...(n>1?{resume:'same-native-context'}:{}),
      runtime:{web_search:'disabled',environment_keys:[],reasoning_effort:effort,native_config:{kind:'claude',config_dir:config}}};
    await fs.writeFile(command+'.tmp',JSON.stringify({id,input}));await fs.rename(command+'.tmp',command);
    await until(()=>frames.some(f=>f.type==='crossnode.runtime.done'&&f.id===id));
    assert.equal(frames.find(f=>f.type==='crossnode.runtime.done'&&f.id===id).status,'completed',JSON.stringify(frames.filter(f=>f.id===id)));
  }
  await turn('opus','high');await turn('sonnet','low');await turn('sonnet','high');
  let calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  assert.equal(calls.filter(c=>c.type==='boot').length,1);
  assert.deepEqual(calls.filter(c=>c.type==='effective').map(c=>[c.model,c.effort,c.session]),[
    ['opus','high','same-native-context'],['sonnet','low','same-native-context'],['sonnet','high','same-native-context']]);
  assert.equal(calls.filter(c=>c.request?.subtype==='set_permission_mode').length,3,'each changed inference selection gets its own permission ACK');
  const startup = frames.filter(f=>f.event?.startup_timing).map(f=>f.event.startup_timing);
  assert.deepEqual(startup.map(t=>t.cli),['cold','resident','resident']);
  assert.ok(startup.every(t=>t.ms.permission>=0 && t.ms.native_ack>=0 && t.ms.worker_to_input>=0));
  assert.equal(startup[1].catalog,'no_client');
  assert.equal(JSON.stringify(startup).includes('synthetic'),false);
  assert.equal(frames.filter(f=>f.event?.params?.decision==='reconfigure').length,2);
  await turn('reject-hot','high'); // deterministic refusal: close original before one new user input
  await turn(undefined,undefined); // configured startup defaults, not null session defaults
  await fs.writeFile(path.join(config,'.credentials.json'),'synthetic-account-change');
  await turn('opus','high');
  calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  assert.equal(calls.filter(c=>c.type==='boot').length,4);
  assert.equal(calls.filter(c=>c.type==='user').length,6);
  assert.equal(calls.filter(c=>c.request?.subtype==='apply_flag_settings').length,3);
  assert.equal(calls.filter(c=>c.type==='effective')[4].model,'configured-default');
  assert.equal(calls.filter(c=>c.type==='effective')[4].effort,'configured-effort');
  assert.ok(calls.filter(c=>c.type==='effective').every(c=>c.session==='same-native-context'));
});
