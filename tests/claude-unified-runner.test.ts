import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';

for(const scenario of ['success','malformed','native-denied'])test(`restricted one-shot shared runtime: ${scenario}`,{timeout:12000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-unified-cli-'));
  const script=path.join(directory,'cli.mjs'),log=path.join(directory,'wire.jsonl'),input=path.join(directory,'input.json');
  await fs.writeFile(script,`import {createInterface} from 'node:readline';import fs from 'node:fs';
const send=v=>console.log(JSON.stringify(v)),mode=${JSON.stringify(scenario)},log=v=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
log({args:process.argv.slice(2)});let current;
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
 if(m.type==='control_request'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});return;}
 if(m.type==='control_response'){send({type:'result',subtype:'success',session_id:'owned-context',uuid:'result'});return;}
 if(m.type==='user'){current=m;send({type:'system',subtype:'init',session_id:'owned-context'});send({...m,session_id:'owned-context'});
 if(mode==='malformed'){console.log('broken JSON');return;}
 if(mode==='native-denied'){send({type:'control_request',request_id:'permission',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'must not execute'}}});return;}
 send({type:'result',subtype:'success',session_id:'owned-context',uuid:'result'});}
});`);
  await fs.writeFile(input,JSON.stringify({provider:'claude',executable:process.execPath,executable_args:[script],mcp_config:path.join(directory,'mcp.json'),
    prompt:'synthetic input',resume:'owned-context',monitor_stdin:false,timeout_ms:6000}));
  const child=spawn(process.execPath,[path.resolve('packages/agent-host/src/session-runner.ts'),input],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
  const guard=setTimeout(()=>child.kill(),9000);
  const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);}).finally(()=>clearTimeout(guard));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));assert(path.basename(directory).startsWith('crossnode-unified-cli-'));await fs.rm(directory,{recursive:true});});
  const wire=(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const events=stdout.trim().split('\n').map(line=>JSON.parse(line));
  const args=wire[0].args as string[];
  assert(args.includes('--restricted'));assert(!args.includes('--allow-dangerously-skip-permissions'));
  assert.equal(args[args.indexOf('--resume')+1],'owned-context');
  assert.equal(args[args.indexOf('--setting-sources')+1],'');
  assert.equal(wire.filter(x=>x.type==='user').length,1);
  assert.equal(events.filter(x=>x.method==='crossnode/promptAnchor').length,1);
  if(scenario==='malformed'){
    assert.notEqual(code,0);assert(events.some(x=>x.type==='crossnode.error'&&x.code==='NATIVE_PROTOCOL_INVALID'));
    assert(!events.some(x=>x.type==='crossnode.unparsed'));
  }else assert.equal(code,0,stderr);
  if(scenario==='native-denied')assert.equal(wire.find(x=>x.type==='control_response'&&x.response.request_id==='permission')?.response.response.behavior,'deny');
});
