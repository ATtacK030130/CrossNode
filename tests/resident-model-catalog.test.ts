import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Nodes } from '../packages/coordinator/src/nodes.ts';
import { readAgentModels, seedAgentModelCatalog, closeAgentModelCatalogs } from '../packages/coordinator/src/agent-models.ts';
import { catalogProfileSchema, emptyModelCatalog } from '../packages/agent-host/src/model-catalog.ts';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { claudeCatalogScopeStamp, readResidentClaudeCatalog } from '../packages/agent-host/src/resident-model-catalog.ts';
import { controlFilename, RuntimeControlInbox } from '../packages/agent-host/src/runtime-control.ts';

const catalog = (id: string) => ({ ...emptyModelCatalog('claude'), models: [{
  id, name: id, reasoning_efforts: [], default_reasoning_effort: null, is_default: true,
}] });
async function until(predicate: () => boolean) {
  const end = Date.now() + 6000;
  while (!predicate()) { if (Date.now() > end) throw Error('Fixture timed out'); await delay(10); }
}
async function temporary(t: any) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-resident-catalog-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-resident-catalog-'));
    await fs.rm(directory, { recursive: true });
  });
  return directory;
}

test('Saved display metadata precedes resident reads; a cold resident snapshot seeds the display cache', async () => {
  const db = new DatabaseSync(':memory:'), nodes = new Nodes(db);
  try {
    const profile = catalogProfileSchema.parse({ provider: 'claude', node_id: 'local', executable: process.execPath });
    let calls = 0, resolve!: (value: ReturnType<typeof catalog>) => void;
    const wait = new Promise<ReturnType<typeof catalog>>(yes => { resolve = yes; });
    const options = { readResident: async () => { calls++; return wait; } };
    const reads = [readAgentModels({profile}, nodes, options), readAgentModels({profile}, nodes, options)];
    await until(() => calls === 1); await delay(25); resolve(catalog('resident'));
    assert.deepEqual((await Promise.all(reads)).map(value => value.models[0].id), ['resident','resident']);
    assert.equal(calls, 1);
    assert.equal((await readAgentModels({profile}, nodes, {readResident:async()=>{calls++;return null;}})).models[0].id, 'resident');
    assert.equal(calls, 1, 'a local display cache must not first wait on a remote resident read');
    await seedAgentModelCatalog(profile, catalog('new-initializer'), nodes);
    assert.equal((await readAgentModels({profile}, nodes)).models[0].id, 'new-initializer');
  } finally { await closeAgentModelCatalogs(nodes); nodes.close(); db.close(); }
});

test('Resident scope rejects credentials/config changes, replaced owners and project-specific settings', async t => {
  const directory = await temporary(t), config = path.join(directory, 'user-config'), cwd = path.join(directory, 'project');
  await fs.mkdir(config); await fs.mkdir(cwd);
  const input = { provider:'claude' as const, executable:process.execPath, native_cwd:cwd,
    runtime:{web_search:'disabled' as const, environment_keys:[], native_config:{kind:'claude' as const, config_dir:config}} };
  const stamp = (await runtimeConfigurationSnapshot(input)).stamp, scopeStamp = await claudeCatalogScopeStamp(input);
  assert.ok(scopeStamp);
  let current = true;
  const options = {input,stamp,scopeStamp,current:()=>current,catalog:()=>catalog('resident')};
  assert.equal((await readResidentClaudeCatalog(options))?.models[0].id,'resident');
  current=false; assert.equal(await readResidentClaudeCatalog(options),null); current=true;
  await fs.writeFile(path.join(config,'.credentials.json'),'synthetic-private-key');
  assert.equal(await readResidentClaudeCatalog(options),null);
  await fs.unlink(path.join(config,'.credentials.json'));
  await fs.mkdir(path.join(cwd,'.claude'));
  await fs.writeFile(path.join(cwd,'.claude/settings.json'),'{}');
  assert.equal(await claudeCatalogScopeStamp({...input,native_controls:{permission_mode:'default'}}),null);
  assert.equal(await readResidentClaudeCatalog({...options,input:{...input,native_controls:{permission_mode:'default'}}}),null);
});

test('Read-only inbox catalog works while idle and does not advance mutation sequence or call interject', async t => {
  const directory = await temporary(t), lease='a'.repeat(48), frames:any[]=[];
  let metadataCalls=0, interjections=0;
  const target={id:'turn-a',signal:new AbortController().signal,capability:{supported:true},
    interject:async()=>{interjections++;return {status:'accepted' as const,delivery:'current_turn' as const};}};
  let active=false;
  const inbox=new RuntimeControlInbox({directory,lease,target:()=>active?target:null,
    modelCatalog:async()=>{metadataCalls++;return catalog('resident');},emit:frame=>frames.push(frame),intervalMs:5});
  t.after(()=>inbox.close()); inbox.start();
  async function publish(id:string, fields:Record<string,unknown>) {
    const file=path.join(directory,controlFilename(lease,id));
    await fs.writeFile(file+'.tmp',JSON.stringify({lease,session_id:'turn-a',id,text:'',action:'model_catalog',
      sequence:100,expires_at:Date.now()+3000,...fields})); await fs.rename(file+'.tmp',file);
    await until(()=>frames.some(frame=>frame.id===id));
  }
  await publish('catalog',{});
  assert.equal(frames.find(f=>f.id==='catalog').catalog.models[0].id,'resident');
  active=true;
  await publish('steer',{text:'adjust',action:undefined,sequence:1});
  assert.equal(frames.find(f=>f.id==='steer').result.status,'accepted');
  await publish('expired',{expires_at:Date.now()-1});
  assert.equal(frames.find(f=>f.id==='expired').catalog,null);
  assert.equal(metadataCalls,1);assert.equal(interjections,1);
});

test('Real persistent worker reuses sanitized initialize models without another CLI or prompt, invalidates changed credentials', {timeout:15000}, async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-resident-catalog-')), lease='b'.repeat(48), command=path.join(directory,'command.json');
  const boot=path.join(directory,'bootstrap.json'),cli=path.join(directory,'fake.mjs'),log=path.join(directory,'native.log');
  const config=path.join(directory,'config'),token=path.join(directory,'token'),bridge=path.join(directory,'bridge.json'),mcp=path.join(directory,'mcp.json');
  await fs.mkdir(config);await fs.writeFile(token,'synthetic'.repeat(10));
  await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
  await fs.writeFile(boot,JSON.stringify({command_file:command,runtime_directory:directory,parent_stdin:true,protocol_version:3,control_lease:lease}));
  await fs.writeFile(cli,`
import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
const log=v=>appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n');log({type:'boot'});
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
if(m.type==='control_request'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{
models:[null,{value:'opus',displayName:'Opus',supportedEffortLevels:['high']}],account:{email:'PRIVATE@example.invalid',token:'PRIVATE_TOKEN'}}}});return;}
if(m.type==='user'){send({type:'system',subtype:'init',session_id:'native-child'});send({...m,session_id:'native-child'});send({type:'result',subtype:'success',session_id:'native-child',uuid:'result-one'});}});`);
  const child=spawn(process.execPath,[fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url)),boot],
    {cwd:directory,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  t.after(async()=>{
    child.stdin.end();const timer=setTimeout(()=>child.kill(),1500);try{await closed;}finally{clearTimeout(timer);}
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('crossnode-resident-catalog-'));
    await fs.rm(directory,{recursive:true});
  });
  const frames:any[]=[];let buffer='',errors='';
  child.stdout.on('data',bytes=>{buffer+=bytes.toString();for(;;){const i=buffer.indexOf('\n');if(i<0)break;frames.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}});
  child.stderr.on('data',bytes=>{errors+=bytes.toString();});
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.ready'));
  assert.equal(frames[0].model_catalog,true);
  await fs.writeFile(command+'.tmp',JSON.stringify({id:'turn-a',input:{provider:'claude',executable:process.execPath,
    executable_args:[cli],mcp_config:mcp,prompt:'synthetic',native_cwd:directory,
    runtime:{web_search:'disabled',environment_keys:[],native_config:{kind:'claude',config_dir:config}}}}));
  await fs.rename(command+'.tmp',command);
  await until(()=>frames.some(f=>f.type==='crossnode.runtime.done'));
  assert.equal(frames.find(f=>f.type==='crossnode.runtime.done').status,'completed',errors);
  async function query(id:string) {
    const file=path.join(directory,controlFilename(lease,id));
    await fs.writeFile(file+'.tmp',JSON.stringify({lease,session_id:'turn-a',id,text:'',action:'model_catalog',sequence:1,expires_at:Date.now()+3000}));
    await fs.rename(file+'.tmp',file);await until(()=>frames.some(f=>f.id===id));return frames.find(f=>f.id===id);
  }
  assert.equal((await query('models-one')).catalog.models[0].id,'opus');
  assert.equal((await query('models-two')).catalog.models[0].id,'opus');
  assert.doesNotMatch(JSON.stringify(frames),/PRIVATE_TOKEN|PRIVATE@example/);
  await fs.writeFile(path.join(config,'.credentials.json'),'changed');
  assert.equal((await query('models-changed')).catalog,null);
  const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(calls.filter(c=>c.type==='boot').length,1);
  assert.equal(calls.filter(c=>c.type==='user').length,1);
  assert.equal(calls.filter(c=>c.request?.subtype==='initialize').length,1);
});
