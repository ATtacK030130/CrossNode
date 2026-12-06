import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { durableJournalFilename, durableLeaseDigest } from '../packages/agent-host/src/durable-runtime.ts';

for(const enabled of [false,true])test(`initial context frame is ${enabled?'published without a turn':'opt-in for older Hosts'}`,{timeout:20000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-initial-worker-'));await fs.chmod(directory,0o700);
  const lease='e'.repeat(48),bootstrap=path.join(directory,'runtime-bootstrap.json'),log=path.join(directory,'fixture.log');
  const entry=fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url));
  const result=await build({entryPoints:[entry],bundle:true,platform:'node',target:'node24',format:'esm',write:false,
    banner:{js:"import{createRequire as fixtureRequire}from'node:module';const require=fixtureRequire(import.meta.url);"},
    plugins:[{name:'initial-runtime-fixture',setup(b){
      b.onResolve({filter:/claude-sdk-runtime\.ts$/},()=>({path:'initial-runtime',namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:`
        import fs from 'node:fs';
        export async function prepareClaudeSdkRuntime(){let alive=true;return {get alive(){return alive;},sessionId:'initial-native-id',
          prepareInitialContext:async()=>{fs.appendFileSync(${JSON.stringify(log)},'initial-read\\n');return {native_session_id:'initial-native-id',used_tokens:12345,window_tokens:1000000,used_percent:1.2345,quality:'estimated',observed_at:new Date().toISOString(),model:'claude-opus-5-5'};},
          close:async()=>{alive=false;},prompt:async()=>{throw Error('Fixture forbids input');}};}` }));
    }}]});
  const worker=path.join(directory,'worker.mjs');await fs.writeFile(worker,result.outputFiles[0].text);
  await fs.writeFile(bootstrap,JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,
    ...(enabled?{initial_context:true}:{}),control_lease:lease,runtime_directory:directory,
    command_file:path.join(directory,'runtime-command-'+lease+'.json'),
    prewarm:{expires_at:Date.now()+12000,mcp:{command:process.execPath,args:['unused.mjs']},input:{provider:'claude',
      executable:process.execPath,executable_args:[],mcp_config:path.join(directory,'runtime-prewarm-mcp.json'),
      native_controls:{provider:'claude',permission_mode:'default'},native_cwd:directory}}}),{mode:0o600});
  const child=spawn(process.execPath,[worker,bootstrap],{cwd:directory,windowsHide:true,stdio:['ignore','pipe','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);
  const closed=new Promise<number|null>(resolve=>child.once('close',resolve));
  t.after(async()=>{if(child.exitCode===null)child.kill('SIGTERM');await closed;assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const journal=path.join(directory,durableJournalFilename(durableLeaseDigest(lease)));
  let frames:any[]=[];
  for(let i=0;i<500;i++){
    try{frames=(await fs.readFile(journal,'utf8')).trim().split('\n').map(line=>JSON.parse(line).frame);}catch{}
    if(enabled?frames.some(f=>f.type==='crossnode.runtime.initial_context'):frames.some(f=>f.type==='crossnode.runtime.prewarm'&&f.state==='ready'))break;
    if(child.exitCode!==null)throw Error(stderr||'Worker stopped');
    await new Promise(r=>setTimeout(r,10));
  }
  assert(frames.some(f=>f.type==='crossnode.runtime.prewarm'&&f.state==='ready'),stderr);
  const contexts=frames.filter(f=>f.type==='crossnode.runtime.initial_context');
  assert.equal(contexts.length,enabled?1:0);
  if(enabled){assert.equal(contexts[0].lease,lease);assert.equal(contexts[0].native_session_id,'initial-native-id');assert.equal(contexts[0].context.used_tokens,12345);assert.equal(contexts[0].context.quality,'estimated');}
  else await assert.rejects(fs.access(log));
  assert(!frames.some(f=>f.type==='crossnode.runtime.accepted'||f.type==='crossnode.runtime.event'));
  assert(!frames.some(f=>f.type==='crossnode.runtime.prewarm'&&f.state==='claimed'),'native SDK binding is not user admission');
});

test('expired fresh-only bootstrap exits its orphan worker without starting a CLI or accepting input', {timeout:10000}, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-prewarm-worker-'));
  await fs.chmod(directory,0o700);
  const lease='d'.repeat(48),bootstrap=path.join(directory,'runtime-bootstrap.json');
  const command=path.join(directory,'runtime-command-'+lease+'.json');
  const template=path.join(directory,'runtime-prewarm-mcp.json');
  await fs.writeFile(bootstrap,JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,
    control_lease:lease,runtime_directory:directory,command_file:command,
    prewarm:{expires_at:Date.now()-1,mcp:{command:process.execPath,args:['must-not-start.mjs']},input:{
      provider:'claude',executable:'must-not-spawn-claude',executable_args:[],mcp_config:template,
      native_controls:{provider:'claude',permission_mode:'default'},native_cwd:directory,
    }}}),{mode:0o600});
  const child=spawn(process.execPath,[fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url)),bootstrap],
    {cwd:directory,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',b=>{errors+=b;});
  const closed = new Promise<number|null>((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  const timeout=setTimeout(()=>child.kill(),7000);
  t.after(async()=>{clearTimeout(timeout);if(child.exitCode===null)child.kill();await closed;
    assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));
    await fs.rm(directory,{recursive:true,force:true});});
  assert.equal(await closed,0,errors);
  const frames=(await fs.readFile(path.join(directory,durableJournalFilename(durableLeaseDigest(lease))),'utf8'))
    .trim().split('\n').map(line=>JSON.parse(line).frame);
  assert(frames.some(f=>f.type==='crossnode.runtime.prewarm'&&f.state==='discarded'));
  assert(!frames.some(f=>f.type==='crossnode.runtime.accepted'));
  assert.equal(JSON.parse(await fs.readFile(path.join(directory,'runtime-durable-owner.json'),'utf8')).state,'closed');
  await assert.rejects(fs.access(template));
});
