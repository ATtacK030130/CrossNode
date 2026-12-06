import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {findOwnedLocalPreview,type LocalPreviewObservation} from '../packages/coordinator/src/local-preview-owner.ts';
import {Commands} from '../packages/p0-host/src/commands.ts';
import {Store} from '../packages/p0-host/src/store.ts';
import type {Host} from '../packages/p0-host/src/host.ts';

const at=(second:number)=>new Date(Date.UTC(2026,10,3,0,0,second)).toISOString();
const processRecord=(pid:number,parent_pid:number,second:number)=>({pid,parent_pid,created_at:at(second)});
function synthetic(){
  let done!:()=>void;
  const state={child:{pid:100,exitCode:null as number|null,signalCode:null as string|null},
    done:new Promise<void>(resolve=>{done=resolve;}),cancelled:false,timedOut:false};
  const running=new Map([['owned-op',state]]);
  const host={commands:{running},store:{localGet:()=>({result:{profile_id:'node-command'}})}} as unknown as Host;
  const observation:LocalPreviewObservation={processes:[processRecord(100,1,10),processRecord(101,100,11)],
    listeners:[{pid:101,address:'127.0.0.1'}]};
  const deps={platform:'win32',inspect:async()=>observation};
  return{host,state,running,observation,deps,done};
}
test('a current Host command tree supplies an expiring origin ownership receipt',async()=>{
  const f=synthetic();const owner=await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/app',f.deps);
  assert.ok(owner);assert.equal(owner.operation_id,'owned-op');assert.equal(owner.profile_id,'node-command');
  assert.equal(owner.isCurrent(),true);await owner.assertOwned();
  f.state.child.exitCode=0;f.done();await owner.done;
  assert.equal(owner.isCurrent(),false);await assert.rejects(owner.assertOwned(),{code:'SCOPE_DENIED'});
});
test('foreign listeners and reused ancestor PIDs cannot be attributed to this project',async()=>{
  const f=synthetic();f.observation.processes[1].parent_pid=999;
  assert.equal(await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/',f.deps),null);
  f.observation.processes[1].parent_pid=100;f.observation.processes[0].created_at=at(12);
  assert.equal(await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/',f.deps),null);
});
test('command exit or live state replacement during the OS query rejects its result',async()=>{
  for(const mode of ['exit','replacement']){
    const f=synthetic();const deps={platform:'win32',inspect:async()=>{
      if(mode==='exit')f.state.child.exitCode=0;
      else f.running.set('owned-op',{...f.state});return f.observation;
    }};
    assert.equal(await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/',deps),null);
  }
});
test('revalidation detects root PID reuse and a port transferred to an unrelated process',async()=>{
  for(const changed of ['pid-reuse','foreign-listener']){
    const f=synthetic();const owner=await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/',f.deps);assert.ok(owner);
    if(changed==='pid-reuse'){
      f.observation.processes[0].created_at=at(20);f.observation.processes[1].created_at=at(21);
    }else f.observation.listeners[0].pid=999;
    await assert.rejects(owner.assertOwned(),{code:'SCOPE_DENIED'});
  }
});
test('localhost does not hide a foreign IPv6 listener behind an owned IPv4 listener',async()=>{
  const f=synthetic();f.observation.listeners.push({pid:999,address:'::1'});
  assert.equal(await findOwnedLocalPreview(f.host,'http://localhost:49999/',f.deps),null);
  assert.ok(await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/',f.deps));
});
test('invalid/public/private targets and unsupported systems never receive local ownership proof',async()=>{
  const f=synthetic();let queries=0;const deps={platform:'win32',inspect:async()=>{queries++;return f.observation;}};
  for(const url of ['https://example.com/','http://192.168.1.1/','http://0.0.0.0:49999/',
    'http://user:secret@127.0.0.1:49999/','file:///tmp/index.html','http://sub.localhost:49999/'])
    assert.equal(await findOwnedLocalPreview(f.host,url,deps),null);
  assert.equal(queries,0);
  assert.equal(await findOwnedLocalPreview(f.host,'http://127.0.0.1:49999/',{...deps,platform:'linux'}),null);
});

async function actualCommand(t:TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-listener-owner-'));
  const store=new Store(':memory:'),commands=new Commands(store,'local-test');
  t.after(async()=>{await commands.close();store.close();await fs.rm(directory,{recursive:true,force:true});});
  const operation=store.create('grant','commands_exec','start',{}).operation;
  commands.start(operation.id,{id:'node-command',executable:process.execPath,
    args:['-e',"require('node:http').createServer((_,r)=>r.end('fixture')).listen(0,'127.0.0.1',function(){console.log(this.address().port)})"],
    timeout_ms:30000,max_output_bytes:4096},directory);
  let port=0;
  for(let n=0;n<100;n++){
    port=Number(commands.running.get(operation.id)?.output().stdout.trim());if(port)break;await delay(20);
  }
  assert.ok(port>0);
  return{host:{commands,store} as Host,commands,operationId:operation.id,url:'http://127.0.0.1:'+port+'/'};
}
test('real local HTTP command children are accepted only by their owning project and lose access after exit',
  {skip:process.platform!=='win32',timeout:30000},async t=>{
    const a=await actualCommand(t),b=await actualCommand(t);
    const owner=await findOwnedLocalPreview(a.host,a.url);assert.ok(owner);
    assert.equal(owner.operation_id,a.operationId);
    assert.equal(await findOwnedLocalPreview(b.host,a.url),null);
    await owner.assertOwned();
    await a.commands.cancel(a.operationId);await owner.done;
    assert.equal(owner.isCurrent(),false);
    await assert.rejects(owner.assertOwned(),{code:'SCOPE_DENIED'});
    assert.equal(await findOwnedLocalPreview(a.host,a.url),null);
  });
