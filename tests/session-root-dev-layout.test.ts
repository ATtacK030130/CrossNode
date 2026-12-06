import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {Nodes,nodeRuntimeHash} from '../packages/coordinator/src/nodes.ts';
import {AgentProfiles} from '../packages/coordinator/src/agent-profiles.ts';
import {Sessions} from '../packages/coordinator/src/sessions.ts';
import {previewAgentProfile} from '../packages/coordinator/src/agent-runtime.ts';

const cases=[
  {name:'root login with dev execution',username:'root',execution_user:'dev',remote_platform:'linux' as const,
    remote_root:'/home/dev/legacy-install',remote_node:'/usr/bin/node',executable:'/home/dev/.local/bin/claude',
    expected:'/home/dev/legacy-install/runtime-dev'},
  {name:'legacy noncanonical Linux installation',username:'root',execution_user:'dev',remote_platform:'linux' as const,
    remote_root:'/home/dev//legacy-install',remote_node:'/usr/bin/node',executable:'/home/dev/.local/bin/claude',
    expected:'/home/dev//legacy-install'},
  {name:'Windows installation',username:'Administrator',execution_user:'Administrator',remote_platform:'windows' as const,
    remote_root:'C:/Crossnode/legacy-install',remote_node:'C:/Node/node.exe',executable:'C:/Claude/claude.exe',
    expected:'C:/Crossnode/legacy-install'},
];

for(const scenario of cases)test('session allocation preserves old context paths: '+scenario.name,async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-root-dev-allocation-'));
  const fixture=await createFixture(path.join(directory,'workspace')),host=await Host.open(fixture.config);
  const db=new DatabaseSync(':memory:'),nodes=new Nodes(db),profiles=new AgentProfiles(db),sessions=new Sessions(db,nodes,profiles);
  t.after(async()=>{
    await sessions.close();await nodes.close();await host.close();db.close();
    const resolved=await fs.realpath(directory);
    assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('crossnode-root-dev-allocation-'));
    await fs.rm(resolved,{recursive:true});
  });
  nodes.register({id:'cloud',name:scenario.name,host:'example.test',host_key_sha256:'SHA256:'+'a'.repeat(43),
    username:scenario.username,execution_user:scenario.execution_user,remote_platform:scenario.remote_platform,
    remote_root:scenario.remote_root,remote_node:scenario.remote_node,remote_claude:scenario.executable});
  const config=nodes.config('cloud'),binding=nodeRuntimeHash(config),configBytes=JSON.stringify(config);
  const profile=profiles.create({id:'claude-fixture',name:'Claude',provider:'claude',node_id:'cloud',
    executable:scenario.executable,executable_args:[]});
  const snapshot=previewAgentProfile(profile,nodes),savedSnapshot=JSON.stringify(snapshot),now=new Date().toISOString();
  const originalDirectory=scenario.remote_root+'/session-original',nativeId='original-native-context';
  db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,
    status,native_session_id,created_at,updated_at,runtime_directory,node_runtime_hash,node_snapshot_json,agent_profile_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('source',host.config.workspace.id,'cloud','old-grant','claude',
      'source-key','source-hash','{}','succeeded',nativeId,now,now,originalDirectory,binding,configBytes,savedSnapshot);
  const admissions:Array<{id:string;directory:string;resume?:string}>=[];
  // Exercise real request validation, allocation and persistence only. No SSH,
  // runtime preparation, subprocess, or model request can escape this boundary.
  t.mock.method(sessions as any,'launch',async(args:any,_host:any,state:any)=>{
    admissions.push({id:args.id,directory:state.runtimeDirectory,resume:args.resume_from});
    db.prepare('UPDATE agent_sessions SET status=?,native_session_id=? WHERE id=?')
      .run('succeeded',args.resume_from?sessions.get(args.resume_from).native_session_id:'fresh-native-context',args.id);
  });
  const send=async(id:string,resume_from?:string)=>{
    host.config.grants[0]={...host.config.grants[0],id:'grant-'+id,session_id:id};
    sessions.create({id,project_id:host.config.workspace.id,grant_id:'grant-'+id,
      agent_profile_id:profile.id,expected_profile_revision:profile.revision,prompt:'allocation-fixture',idempotency_key:id,
      ...(resume_from?{resume_from}:{})},host);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sessions.live.has(id),false);
    return db.prepare('SELECT runtime_directory,node_runtime_hash,native_session_id FROM agent_sessions WHERE id=?').get(id)!;
  };
  const fresh=await send('fresh');
  assert.match(String(fresh.runtime_directory),new RegExp('^'+scenario.expected.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'/session-fresh-[a-f0-9]{12}$'));
  assert.equal(fresh.node_runtime_hash,binding);
  const continued=await send('continued','source');
  assert.equal(continued.runtime_directory,originalDirectory);
  assert.equal(continued.native_session_id,nativeId);assert.equal(continued.node_runtime_hash,binding);
  assert.deepEqual(admissions.map(item=>item.resume),[undefined,'source']);
  const original=db.prepare('SELECT runtime_directory,native_session_id,node_runtime_hash,agent_profile_json,node_snapshot_json FROM agent_sessions WHERE id=?').get('source')!;
  assert.deepEqual({...original},{runtime_directory:originalDirectory,native_session_id:nativeId,node_runtime_hash:binding,
    agent_profile_json:savedSnapshot,node_snapshot_json:configBytes});
  assert.equal(JSON.stringify(nodes.config('cloud')),configBytes,'layout allocation never rewrites the registered installation root');
});
