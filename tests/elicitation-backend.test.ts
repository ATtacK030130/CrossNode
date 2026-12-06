import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { PROTOCOL_VERSION } from '../packages/contracts/src/index.ts';

async function setup(t:TestContext,approval:'always'|'never'='never') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-elicitation-backend-'));
  const fixture = await createFixture(path.join(directory,'fixture'));
  const host = await Host.open(fixture.config);
  const backend = new Backend(host,{connectionServiceDirectory:path.join(directory,'no-service')});
  backend.teamService.scheduler.ports.availableSlots=()=>0;
  backend.teamService.scheduler.tick=async()=>{};
  backend.conversations.ports.launch=()=>{throw new Error('No model or user Agent may be launched.');};
  t.after(async()=>{
    await backend.close(); await host.close();
    const actual=await fs.realpath(directory);
    assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-elicitation-backend-'));
    await fs.rm(actual,{recursive:true});
  });
  const call = async(method:string,params:Record<string,unknown>,id=randomUUID()) =>
    (await backend.invoke({api_version:'1',request_id:id,method,params}) as any).data;
  const grant=host.config.grants[0],project_id=host.config.workspace.id;
  await call('extensions.create',{
    id:'elicitation',kind:'mcp',name:'Trusted display name',node_id:'local',trust:'owner_trusted',approval,
    allowed_tools:['form','url','cancel'],
    transport:{type:'stdio',command:process.execPath,args:[path.resolve('tests/fixtures/extension-mcp-elicitation-server.mjs')],cwd:directory},
  });
  await call('extension_bindings.create',{id:'binding',scope:{type:'global'},allow:['elicitation']});
  await call('extensions.probe',{id:'elicitation'});
  const snapshot=backend.extensions.prepare({project_id,session_id:grant.session_id,provider:'claude'});
  const now=new Date().toISOString();
  backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,extension_snapshot_json,extension_catalog_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(grant.session_id,project_id,'local',grant.id,'claude','fixture','hash','{}','running','unchanged-native',JSON.stringify(snapshot),JSON.stringify(backend.extensions.freezeCatalog(snapshot)),now,now);
  const invoke=async(tool:string,key:string)=>(await host.invoke(fixture.token,{protocol_version:PROTOCOL_VERSION,tool:'mcp_call',arguments:{extension_id:'elicitation',tool,arguments:{},idempotency_key:key}}) as any).data;
  const question=async()=>{
    const until=Date.now()+10000;
    while(Date.now()<until){const list=await call('questions.list',{project_id});if(list.length)return list[0];await delay(20);}
    throw new Error('No persistent question arrived.');
  };
  return {host,backend,call,grant,project_id,invoke,question};
}

test('managed MCP tool uses persistent owner RPC and returns typed answer without granting new authority',{timeout:25000},async t=>{
  const f=await setup(t);const policy=JSON.stringify(f.grant);
  const pending=f.invoke('form','first');
  const q=await f.question();
  assert.equal(q.elicitation.server_name,'Trusted display name');
  assert.equal(q.session_id,f.grant.session_id);assert.deepEqual(q.questions,[]);
  assert.equal(f.host.store.pendingApprovals().length,0);
  const response={action:'accept',content:{label:'private-value',count:2,enabled:false,color:'green',tags:['a']}};
  const params={project_id:f.project_id,question_id:q.id,response};const requestId=randomUUID();
  const answered=await f.call('questions.respond',params,requestId);
  assert.deepEqual(answered.elicitation_response,response);assert.equal(answered.answers,null);
  assert.deepEqual(await f.call('questions.respond',params,requestId),answered);
  const result=await pending;assert.equal(result.status,'succeeded');
  assert.equal(JSON.stringify(result).includes('private-value'),true);
  assert.equal((await f.invoke('form','first')).id,result.id);
  assert.equal(f.host.store.userInputs(true).length,1);
  assert.equal(JSON.stringify(f.grant),policy);
  assert.equal(f.backend.db.prepare('SELECT native_session_id FROM agent_sessions WHERE id=?').get(f.grant.session_id)?.native_session_id,'unchanged-native');
  assert.equal(JSON.stringify(f.host.store.localEvents(0,1000)).includes('private-value'),false);
  assert.equal(JSON.stringify(f.backend.db.prepare('SELECT * FROM management_events').all()).includes('private-value'),false);
});

test('an MCP tool with legacy approval settings asks for actual information without an execution approval',{timeout:25000},async t=>{
  const f=await setup(t,'always');const execution=f.invoke('url','approved');
  const q=await f.question();
  assert.equal(q.elicitation.mode,'url');
  await f.call('questions.respond',{project_id:f.project_id,question_id:q.id,response:{action:'decline'}});
  assert.equal((await execution).status,'succeeded');
  assert.equal(f.host.store.pendingApprovals().length,0);
  assert.equal(f.host.store.localGet(q.id).status,'succeeded');
});

test('revoking the original grant during approved elicitation cancels its pending question without deadlock',{timeout:25000},async t=>{
  const f=await setup(t,'always');const execution=f.invoke('form','revoked');
  const q=await f.question();
  await f.call('grants.revoke',{project_id:f.project_id,grant_id:f.grant.id});
  await execution;
  assert.equal(f.host.store.localGet(q.id).status,'cancelled');
  await assert.rejects(f.call('questions.respond',{project_id:f.project_id,question_id:q.id,response:{action:'decline'}}));
  assert.equal(f.host.store.userInputs().length,0);
});
