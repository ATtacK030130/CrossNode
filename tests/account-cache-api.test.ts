import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';

test('account RPC is snapshot-only, equivalent profiles share a read, and Host restart retains a fresh snapshot',
  {timeout:30000},async t=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-account-cache-api-'));
    const fixture=await createFixture(path.join(directory,'fixture'));
    const configDir=path.join(directory,'native-config'),cli=path.join(directory,'account-cli.mjs');
    const data=path.join(directory,'account-data.json'),log=path.join(directory,'account-calls.jsonl');
    await fs.mkdir(configDir);
    await fs.writeFile(data,JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'one@example.invalid',subscriptionType:'pro'}));
    await fs.writeFile(cli,`import fs from 'node:fs';
const args=process.argv.slice(2);
if(args.join(' ')!=='auth status')throw Error('Unexpected model/session invocation');
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
const data=JSON.parse(fs.readFileSync(${JSON.stringify(data)},'utf8'));
console.log(JSON.stringify({...data,configDirectory:process.env.CLAUDE_CONFIG_DIR,accessToken:'DO_NOT_PERSIST_ACCOUNT_TOKEN'}));
process.exitCode=data.loggedIn?0:1;`);
    let host:Host|undefined,backend:Backend|undefined;
    const open=async()=>{
      host=await Host.open(fixture.config);await host.listen();
      backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'service'),allowQuotaReads:false});
      await backend.initialize();
      // Isolate account collection from the independent model-catalog feature.
      (backend as any).catalogRefresh?.stop();
    };
    t.after(async()=>{
      await backend?.close();await host?.close();
      const resolved=await fs.realpath(directory);
      assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(resolved).startsWith('crossnode-account-cache-api-'));
      await fs.rm(resolved,{recursive:true,force:true});
    });
    const call=async(method:string,params:Record<string,unknown>)=>
      ((await backend!.invoke({api_version:'1',request_id:randomUUID(),method,params})) as {data:any}).data;
    const count=async()=>{try{return (await fs.readFile(log,'utf8')).trim().split('\n').filter(Boolean).length;}catch{return 0;}};
    const profile=(id:string,model:string)=>({id,name:'Display '+id,provider:'claude',node_id:'local',
      executable:process.execPath,executable_args:[cli],model,native_config:{kind:'claude',config_dir:configDir}});
    await open();
    // Prove that the read RPC itself cannot collect, even with no cache.
    (backend as any).accountRefresh?.stop();
    await call('agent_profiles.create',profile('account-a','model-one'));
    // The product deduplicates equivalent profile registration. Materialize a
    // historical alias to exercise sharing across existing profile records.
    const original=backend!.db.prepare('SELECT * FROM agent_profiles WHERE id=?').get('account-a')!;
    backend!.db.prepare('INSERT INTO agent_profiles VALUES(?,?,?,?,?,?)').run('account-b',JSON.stringify({...JSON.parse(String(original.config_json)),id:'account-b',name:'Alias',model:'model-two'}),original.revision,original.created_at,original.updated_at,null);
    const empty=await call('agent_profiles.account',{id:'account-a'});
    assert.equal(empty.email,null);assert.equal(await count(),0);
    const first=await call('agent_profiles.account',{id:'account-a',refresh:true});
    assert.equal(first.email,'one@example.invalid');assert.equal(first.subscription,'pro');
    const alias=await call('agent_profiles.account',{id:'account-b'});
    assert.equal(alias.scope_key,first.scope_key);assert.equal(alias.email,first.email);
    for(let i=0;i<10;i++)await call('agent_profiles.account',{id:i%2?'account-a':'account-b'});
    assert.equal(await count(),1,'navigation and model/display aliases cannot launch another account reader');
    const noWork=()=>({sessions:Number(backend!.db.prepare('SELECT count(*) n FROM agent_sessions').get()!.n),
      operations:Number(host!.store.db.prepare('SELECT count(*) n FROM operations').get()!.n)});
    const work=noWork();assert.deepEqual(work,{sessions:0,operations:0});
    const saved=backend!.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%account%'").all();
    assert.ok(saved.length>0,'account snapshots are persisted');
    for(const table of saved){
      const name=String(table.name);assert.match(name,/^[a-z_]+$/);
      const rows=backend!.db.prepare('SELECT * FROM '+name).all();
      assert.doesNotMatch(JSON.stringify(rows),/DO_NOT_PERSIST_ACCOUNT_TOKEN/);
    }
    await backend!.close();await host!.close();backend=undefined;host=undefined;
    await open();
    const restored=await call('agent_profiles.account',{id:'account-b'});
    assert.equal(restored.email,first.email);assert.equal(restored.scope_key,first.scope_key);
    await pause(1900);
    assert.equal(await count(),1,'the startup background sweep reuses a snapshot that is less than five hours old');
    await fs.writeFile(data,JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'two@example.invalid',subscriptionType:'max'}));
    const changed=await call('agent_profiles.account',{id:'account-b',refresh:true});
    assert.equal(changed.email,'two@example.invalid');assert.equal(changed.subscription,'max');
    assert.equal((await call('agent_profiles.account',{id:'account-a'})).email,changed.email);
    assert.equal(await count(),2);
    const notifications=backend!.db.prepare("SELECT payload_json FROM management_events WHERE kind='agent_account.updated'").all();
    assert.ok(notifications.length>0,'changed account contents publish a snapshot notification');
    await fs.writeFile(data,JSON.stringify({loggedIn:false,authMethod:'none'}));
    const out=await call('agent_profiles.account',{id:'account-a',refresh:true});
    assert.equal(out.status,'unauthenticated');assert.equal(out.email,null);assert.equal(out.subscription,null);
    assert.equal((await call('agent_profiles.account',{id:'account-b'})).email,null);
    assert.equal(await count(),3);
    assert.deepEqual(noWork(),work,'account collection never submits model inputs, grants or project operations');
  });
