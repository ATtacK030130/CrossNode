import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Host} from '../packages/p0-host/src/host.ts';
import {createFixture} from '../scripts/fixture.ts';
import {seedLegacyApproval} from './helpers/legacy-approval.ts';

async function setup(t:TestContext, mode:'ask'|'read_only'='ask'){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-path-approval-'));
 const f=await createFixture(path.join(dir,'fixture'));f.config.grants[0].permission_mode=mode;
 if(mode==='read_only')f.config.grants[0].modes=['read'];
 const host=await Host.open(f.config);
 t.after(async()=>{await host.close();assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(dir).startsWith('crossnode-path-approval-'));await fs.rm(dir,{recursive:true});});
 return{...f,host,invoke:async(tool:string,args:Record<string,unknown>)=>(await host.invoke(f.token,{protocol_version:'0.1',tool,arguments:args}) as any).data};
}

test('legacy PATH approval freezes the executable and replay never resolves or runs it again',async t=>{
 const f=await setup(t);const key=Object.keys(process.env).find(k=>k.toUpperCase()==='PATH')??'PATH';const before=process.env[key];
 t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
 process.env[key]=path.dirname(process.execPath);
 const args={executable:path.basename(process.execPath),args:['-e','process.stdout.write("path-approved")'],idempotency_key:'bare-approval',response_detail:'full'};
 const op=await seedLegacyApproval(f.host,f.host.config.grants[0],'commands_exec',args);assert.equal(f.host.commands.running.size,0);
 const actual=await fs.realpath(process.execPath);
 assert.equal(f.host.store.approvalEnvelope(op.id)?.resolved_command?.executable,actual);
 assert.equal((f.host.store.pendingApprovals()[0].request as any).resolved_executable,actual);
 process.env[key]='';
 await f.host.decideApproval(op.id,true,'isolated test');
 await f.host.commands.running.get(op.id)?.done;
 const done=f.host.store.localGet(op.id);assert.equal(done.status,'succeeded');
 assert.equal((done.result as any).executable,actual);assert.equal((done.result as any).stdout,'path-approved');
 assert.equal((await f.invoke('commands_exec',args)).id,op.id);assert.equal(f.host.commands.running.size,0);
 await assert.rejects(f.invoke('commands_exec',{...args,args:['-e','throw 1']}),{code:'IDEMPOTENCY_CONFLICT'});
});

test('commands_exec retries recover one receipt while a distinct key executes independently', async t => {
  const f = await setup(t);
  const args = {
    executable: process.execPath,
    args: ['-e', `require('node:fs').appendFileSync('runs.txt', 'x')`],
    idempotency_key: 'check-1221-0958', wait_ms: 10000, response_detail: 'full',
  };
  const runs = () => fs.readFile(path.join(f.root, 'runs.txt'), 'utf8');
  const first = await f.invoke('commands_exec', args);
  assert.equal(first.status, 'succeeded');
  const replay = await f.invoke('commands_exec', { ...args, wait_ms: 0, response_detail: 'compact' });
  assert.equal(replay.id, first.id);
  await assert.rejects(f.invoke('commands_exec', { ...args, args: ['--version'] }), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(await runs(), 'x');

  const otherKey = 'check_1221_0958';
  const second = await f.invoke('commands_exec', { ...args, idempotency_key: otherKey });
  assert.equal(second.status, 'succeeded');
  assert.notEqual(second.id, first.id);
  for (const [key, id] of [[args.idempotency_key, first.id], [otherKey, second.id]]) {
    const receipt = await f.invoke('operations_lookup', { idempotency_key: key });
    assert.equal(receipt.found, true);
    assert.equal(receipt.operation.id, id);
    assert.equal(receipt.operation.status, 'succeeded');
  }
  assert.equal(await runs(), 'xx');
});

test('legacy parent creation remains unexecuted until continuation and revoked approval creates nothing',async t=>{
 const f=await setup(t);const args={files:[{path:'created/parents/new.txt',expected_hash:null,content:'authorized'}],idempotency_key:'new-file'};
 await f.invoke('changes_preview',{files:args.files});
 await assert.rejects(fs.stat(path.join(f.root,'created')),{code:'ENOENT'});
 const op=await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',args);
 await assert.rejects(fs.stat(path.join(f.root,'created')),{code:'ENOENT'});
 await f.host.decideApproval(op.id,true,'isolated test');
 assert.equal(await fs.readFile(path.join(f.root,'created/parents/new.txt'),'utf8'),'authorized');
 const next=await seedLegacyApproval(f.host,f.host.config.grants[0],'changes_apply',{...args,files:[{...args.files[0],path:'revoked/parents/new.txt'}],idempotency_key:'revoked-file'});
 f.host.store.revoke(f.config.grants[0].id,'owner_revoked');
 await assert.rejects(f.host.decideApproval(next.id,true,'must not run'),{code:'GRANT_REVOKED'});
 await assert.rejects(fs.stat(path.join(f.root,'revoked')),{code:'ENOENT'});
});

test('read-only authorization still rejects PATH execution and parent creation',async t=>{
 const f=await setup(t,'read_only');
 await assert.rejects(f.invoke('commands_exec',{executable:'node',args:[],idempotency_key:'denied-command'}),{code:'SCOPE_DENIED'});
 await assert.rejects(f.invoke('changes_apply',{files:[{path:'denied/new.txt',expected_hash:null,content:'no'}],idempotency_key:'denied-file'}),{code:'SCOPE_DENIED'});
 await assert.rejects(fs.stat(path.join(f.root,'denied')),{code:'ENOENT'});
});
