import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { claudeCatalogScopeStamp } from '../packages/agent-host/src/resident-model-catalog.ts';

async function directory(t: any) {
  const value = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-config-consistency-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(value)), await fs.realpath(os.tmpdir()));
    await fs.rm(value, { recursive: true });
  });
  return value;
}

test('ordinary, inference, startup and maintenance scopes detect the same project and selected-environment changes', async t => {
  const root = await directory(t), cwd = path.join(root, 'project', 'nested'), config = path.join(root, 'config');
  await fs.mkdir(cwd, {recursive:true}); await fs.mkdir(config);
  const input = {provider:'claude' as const,executable:process.execPath,native_cwd:cwd,
    native_controls:{permission_mode:'default'},runtime:{web_search:'disabled' as const,
      environment_keys:['CROSSNODE_SYNTHETIC_CONFIGURATION'],native_config:{kind:'claude' as const,config_dir:config}}};
  const original = process.env.CROSSNODE_SYNTHETIC_CONFIGURATION;
  t.after(()=>{if(original===undefined)delete process.env.CROSSNODE_SYNTHETIC_CONFIGURATION;else process.env.CROSSNODE_SYNTHETIC_CONFIGURATION=original;});
  const snapshot = async()=>({runtime:await runtimeConfigurationSnapshot(input),maintenance:await claudeCatalogScopeStamp(input,{includeProjectSettings:true})});
  const changes: Array<()=>Promise<unknown>> = [
    async()=>{await fs.mkdir(path.join(root,'project','.claude'));await fs.writeFile(path.join(root,'project','.claude','settings.json'),'{}');},
    ()=>fs.writeFile(path.join(root,'project','.claude','settings.local.json'),'{}'),
    ()=>fs.writeFile(path.join(root,'project','.claude','settings.json'),'{"model":"sonnet"}'),
    ()=>fs.unlink(path.join(root,'project','.claude','settings.local.json')),
    async()=>{process.env.CROSSNODE_SYNTHETIC_CONFIGURATION='synthetic-only';},
  ];
  let before=await snapshot();
  for(const change of changes){await change();const after=await snapshot();
    for(const key of ['stamp','startupInvariantStamp','inferenceInvariantStamp'] as const)assert.notEqual(after.runtime[key],before.runtime[key]);
    assert.notEqual(after.maintenance,before.maintenance);before=after;
  }
  assert.equal(await claudeCatalogScopeStamp(input),null,'global picker still cannot borrow project-specific models');
  const restricted={...input,native_controls:{permission_mode:'crossnode_read_only'}};
  const restrictedBefore=await runtimeConfigurationSnapshot(restricted);
  await fs.appendFile(path.join(root,'project','.claude','settings.json'),' ');
  assert.equal((await runtimeConfigurationSnapshot(restricted)).stamp,restrictedBefore.stamp,'restricted entry excludes project settings');
});

test('managed file additions and edits affect ordinary reuse as well as maintenance', {skip:process.platform!=='win32'}, async t => {
  const root=await directory(t),original=process.env.PROGRAMFILES;
  process.env.PROGRAMFILES=root;t.after(()=>{if(original===undefined)delete process.env.PROGRAMFILES;else process.env.PROGRAMFILES=original;});
  const input={provider:'claude' as const,executable:process.execPath};
  const read=async()=>({runtime:await runtimeConfigurationSnapshot(input),scope:await claudeCatalogScopeStamp(input,{includeProjectSettings:true})});
  let before=await read();
  const parts=path.join(root,'ClaudeCode','managed-settings.d');await fs.mkdir(parts,{recursive:true});
  for(const [name,content] of [['first.json','{}'],['first.json','{"permissions":{"deny":["Read"]}}'],['second.json','{}']]){
    await fs.writeFile(path.join(parts,name),content);const after=await read();
    assert.notEqual(after.runtime.stamp,before.runtime.stamp);assert.notEqual(after.scope,before.scope);before=after;
  }
});

test('persistent ordinary turns replace changed project configuration and resume the same native context exactly once', {timeout:20000}, async t => {
  const root=await directory(t),project=path.join(root,'project'),config=path.join(root,'config');
  await fs.mkdir(project);await fs.mkdir(config);await fs.mkdir(path.join(project,'.claude'));
  const settings=path.join(project,'.claude','settings.json'),fake=path.join(root,'fake.mjs'),log=path.join(root,'native.jsonl');
  const command=path.join(root,'command.json'),bootstrap=path.join(root,'bootstrap.json'),mcp=path.join(root,'mcp.json');
  await fs.writeFile(settings,'{}');await fs.writeFile(path.join(root,'token'),'synthetic'.repeat(10));
  await fs.writeFile(path.join(root,'bridge.json'),JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:path.join(root,'token')}));
  await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:['unused.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:path.join(root,'bridge.json')}}}}));
  await fs.writeFile(bootstrap,JSON.stringify({command_file:command,runtime_directory:root,parent_stdin:true,protocol_version:2}));
  await fs.writeFile(fake,`import{createInterface}from'node:readline';import{appendFileSync}from'node:fs';
const log=v=>appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n'),send=v=>process.stdout.write(JSON.stringify(v)+'\\n');
log({type:'boot',pid:process.pid,args:process.argv});createInterface({input:process.stdin}).on('line',l=>{const v=JSON.parse(l);
if(v.type==='control_request'){send({type:'control_response',response:{request_id:v.request_id,subtype:'success',response:{}}});return;}
if(v.type==='user'){log({type:'prompt',uuid:v.uuid,text:v.message.content[0].text});send({type:'system',subtype:'init',session_id:'same-native-context'});send({...v,session_id:'same-native-context'});send({type:'result',subtype:'success',is_error:false,session_id:'same-native-context',uuid:v.uuid+'-result'});}});`);
  const child=spawn(process.execPath,[path.resolve('packages/agent-host/src/persistent-runner.ts'),bootstrap],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  const frames:any[]=[];let pending='',errors='';
  child.stdout.on('data',b=>{pending+=b;for(;;){const end=pending.indexOf('\n');if(end<0)break;frames.push(JSON.parse(pending.slice(0,end)));pending=pending.slice(end+1);}});
  child.stderr.on('data',b=>errors=(errors+b).slice(-2000));
  const wait=async(fn:()=>boolean)=>{const until=Date.now()+6000;while(!fn()){if(Date.now()>until)throw Error('Worker timeout '+errors);await delay(10);}};
  const history=async()=> (await fs.readFile(log,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  try{
    await wait(()=>frames.some(x=>x.type==='crossnode.runtime.ready'));
    for(const id of ['first','unchanged','project-changed','stable']){
      if(id==='project-changed')await fs.writeFile(settings,'{"model":"sonnet","permissions":{"deny":["Write"]}}');
      const input={provider:'claude',executable:process.execPath,executable_args:[fake],mcp_config:mcp,prompt:id,native_cwd:project,native_controls:{provider:'claude',permission_mode:'default'},runtime:{native_config:{kind:'claude',config_dir:config}},...(id==='first'?{}:{resume:'same-native-context'})};
      await fs.writeFile(command+'.tmp',JSON.stringify({id,input}));await fs.rename(command+'.tmp',command);
      await wait(()=>frames.some(x=>x.type==='crossnode.runtime.done'&&x.id===id));
      const done=frames.find(x=>x.type==='crossnode.runtime.done'&&x.id===id);assert.equal(done.status,'completed');
      assert(frames.some(x=>x.id===id&&x.event?.type==='system'&&x.event.session_id==='same-native-context'));
    }
    const logRows=await history(),boots=logRows.filter(x=>x.type==='boot');assert.equal(boots.length,2);
    assert(boots[1].args.includes('--resume'));assert(boots[1].args.includes('same-native-context'));
    assert.deepEqual(logRows.filter(x=>x.type==='prompt').map(x=>x.text),['first','unchanged','project-changed','stable']);
    assert(frames.some(x=>x.id==='project-changed'&&x.event?.method==='crossnode/runtimeDecision'&&x.event.params.reason==='configuration_changed'));
  }finally{child.stdin.end();const timer=setTimeout(()=>child.kill(),2000);try{await closed;}finally{clearTimeout(timer);}}
});
