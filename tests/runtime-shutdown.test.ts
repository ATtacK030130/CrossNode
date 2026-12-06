import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import nodeFs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {RuntimeShutdownInbox,runtimeShutdownFilename} from '../packages/agent-host/src/runtime-shutdown.ts';

async function removeFixture(root:string) {
  const real=await fs.realpath(root);
  assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(real).startsWith('crossnode-shutdown-'));
  await fs.rm(real,{recursive:true});
}

test('one-time runtime shutdown observes atomic publication, rejects another lease and closes exactly once',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-shutdown-'));
  let stops=0;const lease='a'.repeat(48),file=path.join(root,runtimeShutdownFilename(lease));
  const inbox=await RuntimeShutdownInbox.open(root,lease,()=>{stops++;});
  t.after(async()=>{inbox.close();await removeFixture(root);});
  const publish=async(value:unknown)=>{await fs.writeFile(file+'.tmp',JSON.stringify(value));await fs.rename(file+'.tmp',file);};
  await publish({version:1,lease:'b'.repeat(48),action:'close'});await delay(100);
  assert.equal(stops,0);
  await publish({version:1,lease,action:'close'});
  for(let n=0;n<100&&!stops;n++)await delay(10);
  assert.equal(stops,1);
  await publish({version:1,lease,action:'close'});await delay(100);
  assert.equal(stops,1);
});

test('runtime shutdown reads a request published before startup and ignores further changes after close',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-shutdown-start-'));
  const lease='c'.repeat(48),file=path.join(root,runtimeShutdownFilename(lease));let stopped=0;
  await fs.writeFile(file,JSON.stringify({version:1,lease,action:'close'}));
  const inbox=await RuntimeShutdownInbox.open(root,lease,()=>{stopped++;});
  assert.equal(stopped,1);inbox.close();
  await fs.rm(file);
  const other=await RuntimeShutdownInbox.open(root,lease,()=>{stopped++;});other.close();
  await fs.writeFile(file,JSON.stringify({version:1,lease,action:'close'}));await delay(100);
  assert.equal(stopped,1);
  t.after(()=>removeFixture(root));
  assert.throws(()=>runtimeShutdownFilename('../escape'));
});

test('lease shutdown remains deliverable after filesystem notifications are lost', {timeout:5000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-shutdown-watch-'));
  const lease='e'.repeat(48),file=path.join(root,runtimeShutdownFilename(lease));let stops=0;
  const inbox=await RuntimeShutdownInbox.open(root,lease,()=>{stops++;});
  t.after(async()=>{inbox.close();await removeFixture(root);});
  // Fault injection: keep the runtime and its private inbox alive, but prevent
  // any OS notification from reaching it. This must not lose a later stop.
  (inbox as unknown as {watcher:{close():void}}).watcher.close();
  await fs.writeFile(file,JSON.stringify({version:1,lease:'f'.repeat(48),action:'close'}));
  await delay(1150);assert.equal(stops,0,'fallback still enforces the exact lease');
  await fs.writeFile(file+'.tmp',JSON.stringify({version:1,lease,action:'close'}));
  await fs.rename(file+'.tmp',file);
  for(let n=0;n<150&&!stops;n++)await delay(10);
  assert.equal(stops,1);await delay(100);assert.equal(stops,1);
});

test('lease shutdown polls when the OS refuses to create a filesystem watcher', {timeout:5000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-shutdown-no-watch-'));
  const lease='6'.repeat(48),file=path.join(root,runtimeShutdownFilename(lease));let stops=0;
  let inbox:RuntimeShutdownInbox|undefined;
  t.after(async()=>{inbox?.close();await removeFixture(root);});
  const unavailable=t.mock.method(nodeFs,'watch',()=>{throw Object.assign(new Error('watch unavailable'),{code:'ENOSPC'});});
  syncBuiltinESMExports();
  try {inbox=await RuntimeShutdownInbox.open(root,lease,()=>{stops++;});}
  finally {unavailable.mock.restore();syncBuiltinESMExports();}
  await fs.writeFile(file,JSON.stringify({version:1,lease:'7'.repeat(48),action:'close'}));
  await delay(1150);assert.equal(stops,0);
  await fs.writeFile(file+'.tmp',JSON.stringify({version:1,lease,action:'close'}));
  await fs.rename(file+'.tmp',file);
  for(let n=0;n<150&&!stops;n++)await delay(10);
  assert.equal(stops,1);await delay(100);assert.equal(stops,1);
});

test('a real busy worker closes its owned CLI from a lease request while its parent stdin remains connected',
  {timeout:15000},async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-shutdown-worker-'));
    const lease='d'.repeat(48),command=path.join(root,'command.json'),bootstrap=path.join(root,'bootstrap.json');
    const fake=path.join(root,'fake-claude.mjs'),log=path.join(root,'calls.jsonl');
    const token=path.join(root,'source.token'),bridge=path.join(root,'source.bridge.json'),mcp=path.join(root,'source.mcp.json');
    await fs.writeFile(token,'fixture'.repeat(10));
    await fs.writeFile(bridge,JSON.stringify({endpoint:'http://127.0.0.1:1',token_file:token}));
    await fs.writeFile(mcp,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,
      args:['unused-fixture.mjs'],env:{CROSSNODE_BRIDGE_CONFIG:bridge}}}}));
    await fs.writeFile(bootstrap,JSON.stringify({command_file:command,runtime_directory:root,
      parent_stdin:true,protocol_version:3,control_lease:lease}));
    await fs.writeFile(fake,`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
createInterface({input:process.stdin}).on('close',()=>process.exit(0)).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
 if(m.type==='user'){
  appendFileSync(${JSON.stringify(log)},JSON.stringify({pid:process.pid,prompt:m.message.content[0].text})+'\\n');
  send({type:'system',subtype:'init',session_id:'shutdown-native'});send({...m,session_id:'shutdown-native'});
 }
});`);
    await fs.writeFile(command,JSON.stringify({id:'busy-turn',input:{provider:'claude',executable:process.execPath,
      executable_args:[fake],mcp_config:mcp,prompt:'wait for an explicit stop'}}));
    const worker=spawn(process.execPath,[fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts',import.meta.url)),bootstrap],
      {cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='',error='',closed=false;
    worker.stdout.on('data',b=>{output+=b;});worker.stderr.on('data',b=>{error+=b;});
    const done=new Promise<number|null>(resolve=>worker.once('close',code=>{closed=true;resolve(code);}));
    t.after(async()=>{
      worker.stdin.end();const timer=setTimeout(()=>worker.kill(),3000);
      try{await done;}finally{clearTimeout(timer);await removeFixture(root);}
    });
    for(let n=0;n<500&&!await fs.stat(log).then(()=>true,()=>false);n++){
      if(closed)break;await delay(10);
    }
    assert.equal(closed,false,error||output);
    const calls=(await fs.readFile(log,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(calls.length,1);assert.equal(worker.stdin.writableEnded,false);
    const stop=path.join(root,runtimeShutdownFilename(lease));
    await fs.writeFile(stop+'.tmp',JSON.stringify({version:1,lease,action:'close'}));
    await fs.rename(stop+'.tmp',stop);
    const code=await done;
    assert.equal(code,0,error||output);
    assert.equal(worker.stdin.writableEnded,false,'the alternative close did not rely on stdin EOF');
    assert.throws(()=>process.kill(calls[0].pid,0),'the CLI process was terminated with its worker');
    assert.equal((await fs.readFile(log,'utf8')).trim().split('\n').length,1,'no prompt replay');
  });
