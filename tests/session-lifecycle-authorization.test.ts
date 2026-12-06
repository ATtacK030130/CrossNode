import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Backend} from '../packages/coordinator/src/backend.ts';

async function until<T>(read:()=>Promise<T>|T,test:(value:T)=>boolean){
 const deadline=performance.now()+12000;
 while(performance.now()<deadline){const value=await read();if(test(value))return value;await delay(30);}
 throw Error('Session lifecycle fixture did not reach its expected state');
}
async function setup(t:TestContext){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-session-authority-'));
 const fixture=await createFixture(path.join(directory,'fixture'));
 const host=await Host.open(fixture.config);await host.listen();
 const backend=new Backend(host,{connectionServiceDirectory:path.join(directory,'service'),allowQuotaReads:false});
 const log=path.join(directory,'native-log.jsonl'),finish=path.join(directory,'finish'),cli=path.join(directory,'cli.mjs');
 await fs.writeFile(cli,`
 import fs from 'node:fs';import{createInterface}from'node:readline';
 const args=process.argv.slice(2),emit=v=>console.log(JSON.stringify(v));
 if(args.includes('--version'))console.log('Synthetic lifecycle CLI');
 else if(args[0]==='auth'&&args[1]==='status')emit({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'fixture@example.test',subscriptionType:'pro'});
 else{let started=false;const lines=createInterface({input:process.stdin});lines.on('line',line=>{
  const value=JSON.parse(line);
  if(value.type==='control_request'){emit({type:'control_response',response:{subtype:'success',request_id:value.request_id,response:{}}});return;}
  if(value.type!=='user'||started)return;started=true;fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({type:'prompt',text:value.message.content})+'\\n');
  emit({type:'system',subtype:'init',session_id:'native-lifecycle-fixture'});emit({...value,session_id:'native-lifecycle-fixture'});
  const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(finish)}))return;clearInterval(timer);emit({type:'result',subtype:'success',session_id:'native-lifecycle-fixture',is_error:false,result:'Completed original input'});lines.close();process.stdin.destroy();},40);
 });}
 `);
 const call=async(method:string,params:Record<string,unknown>={})=>(await backend.invoke({api_version:'1',request_id:randomUUID(),method,params})as any).data;
 const issue=async(id:string)=>call('grants.issue',{project_id:fixture.config.workspace.id,session_id:id,modes:['read','edit','execute'],permission_mode:'auto',ttl_seconds:60});
 const input=(id:string,grantId:string,autoRenew=false)=>({id,project_id:fixture.config.workspace.id,node_id:'local',grant_id:grantId,provider:'claude',
  prompt:'Original isolated input',local_executable:process.execPath,local_executable_args:[cli],idempotency_key:id,timeout_ms:null,idle_warning_ms:null,auto_renew_grant:autoRenew});
 t.after(async()=>{await backend.close();await host.close();const actual=await fs.realpath(directory);assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));assert.ok(path.basename(actual).startsWith('crossnode-session-authority-'));await fs.rm(actual,{recursive:true});});
 return{directory,fixture,host,backend,call,issue,input,finish,log,token:async(grant:any)=>{const bridge=JSON.parse(await fs.readFile(grant.bridge_config_file,'utf8'));return(await fs.readFile(bridge.token_file,'utf8')).trim();}};
}

for(const autoRenew of [false,true])test('owned long task survives a 24-hour clock gap without renewal: legacy flag '+autoRenew,{skip:!['win32','darwin'].includes(process.platform),timeout:30000},async t=>{
 const f=await setup(t),grant=await f.issue('long-turn'),token=await f.token(grant);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 await f.call('sessions.create',f.input('long-turn',grant.id,autoRenew));
 await until(async()=>fs.readFile(f.log,'utf8').catch(()=>''),text=>text.includes('Original isolated input'));
 assert.equal(f.host.grantLifetime(grant.id).expires_at,null);
 now+=24*60*60*1000;
 // No timer gets a chance to refresh: authentication succeeds immediately on
 // return from the simulated suspension, before any session monitor tick.
 assert.equal(f.host.authenticate(token).id,grant.id);
 const changed:any=await f.host.invoke(token,{protocol_version:'0.1',tool:'changes_apply',arguments:{idempotency_key:'after-suspension',files:[{path:'after-suspension.txt',expected_hash:null,content:'still owned'}]}});
 assert.equal(changed.data.status,'succeeded');
 await delay(1200);assert.equal(f.backend.sessions.get('long-turn').status,'running');
 assert.equal(f.host.store.db.prepare("SELECT count(*) n FROM events WHERE kind='grant.session_lease_refreshed'").get()!.n,0);
 await fs.writeFile(f.finish,'finish');await until(()=>f.backend.sessions.get('long-turn'),s=>s.status==='succeeded');
 await until(()=>f.backend.sessions.live.has('long-turn'),live=>!live);
 assert.equal(f.backend.sessions.get('long-turn').native_session_id,'native-lifecycle-fixture');
 assert.equal((await fs.readFile(f.log,'utf8')).trim().split('\n').length,1);
 assert.equal(f.host.store.revocationReason(grant.id),'session_finished');
 assert.throws(()=>f.host.authenticate(token),{code:'GRANT_REVOKED'});
});

test('queued owned input outlives its original finite grant while an independent external token still expires',{skip:!['win32','darwin'].includes(process.platform),timeout:30000},async t=>{
 const f=await setup(t);f.backend.sessions.scheduler.setLimit(0,{max_active_tasks:1});
 const blockerAbort=new AbortController();const release=await f.backend.sessions.scheduler.acquire({id:'slot-owner',project_id:'other',node_id:'local',provider:'codex',runtime:'other'},blockerAbort.signal,()=>{});
 t.after(()=>{release();blockerAbort.abort();});
 const managed=await f.issue('queued-turn'),managedToken=await f.token(managed),external=await f.issue('external-agent'),externalToken=await f.token(external);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 await f.call('sessions.create',f.input('queued-turn',managed.id,false));
 await until(()=>f.backend.sessions.scheduler.session('queued-turn'),s=>s?.state==='queued');
 now+=24*60*60*1000;
 assert.equal(f.host.authenticate(managedToken).id,managed.id);assert.throws(()=>f.host.authenticate(externalToken),{code:'GRANT_EXPIRED'});
 assert.equal(f.host.grantLifetime(external.id).session_managed,false);
 release();await until(async()=>fs.readFile(f.log,'utf8').catch(()=>''),text=>text.includes('Original isolated input'));
 assert.equal(f.backend.sessions.get('queued-turn').status,'running');
 await f.call('sessions.cancel',{session_id:'queued-turn'});
 assert.throws(()=>f.host.authenticate(managedToken),{code:'GRANT_REVOKED'});
 await until(()=>f.backend.sessions.live.has('queued-turn'),live=>!live);
 assert.equal(f.backend.sessions.get('queued-turn').status,'cancelled');
});

test('scope change ends an owned task after a clock gap instead of renewing or expanding authorization',{skip:!['win32','darwin'].includes(process.platform),timeout:30000},async t=>{
 const f=await setup(t),grant=await f.issue('scope-turn'),token=await f.token(grant);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 await f.call('sessions.create',f.input('scope-turn',grant.id));
 await until(async()=>fs.readFile(f.log,'utf8').catch(()=>''),text=>text.includes('Original isolated input'));
 now+=24*60*60*1000;
 f.host.config.grants.find(item=>item.id===grant.id)!.modes=['read'];
 assert.throws(()=>f.host.authenticate(token),{code:'SCOPE_DENIED'});
 await until(()=>f.backend.sessions.live.has('scope-turn'),live=>!live);
 assert.equal(f.host.store.revoked(grant.id),true);
 assert.equal(f.host.store.revocationReason(grant.id),'authorization_invalid');
 assert.equal((await fs.readFile(f.log,'utf8')).trim().split('\n').length,1);
});
