import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { AgentProfiles } from '../packages/coordinator/src/agent-profiles.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { CodexNetwork } from '../packages/coordinator/src/codex-network.ts';
import { checkRemoteCodex, type RemoteProbe } from '../packages/coordinator/src/remote-codex-network.ts';

const ok={http:true,websocket:true,ms:55};
const evidence={standard:{...ok,websocket:false},system:ok,scope:'sha256:'+'f'.repeat(64),user:'dev',platform:'win32' as const};
function fixture(t:TestContext,remoteProbe:RemoteProbe,windows=true,explicit=false){
  const db=new DatabaseSync(':memory:');
  const profiles=new AgentProfiles(db);
  const profile=profiles.create({id:'fixture',name:'Cloud',node_id:'cloud',provider:'codex',
    executable:windows?'C:/native/codex.exe':'/usr/local/bin/codex',environment_keys:explicit?['HTTPS_PROXY']:[]});
  const config={id:'cloud',username:'dev',host:'isolated.invalid',port:22,execution_user:'dev',
    remote_root:windows?'C:/owned':'/owned',remote_platform:windows?'windows':'linux',remote_node:process.execPath};
  const nodes={config:()=>config,live:new Map([['cloud',{}]])} as any;
  let local=0;
  const network=new CodexNetwork(profiles,{platform:'win32',nodes,remoteProbe,
    proxy:async()=>{local++;return {enabled:true,server:'127.0.0.1:1'}}});
  const id=profile.id,snapshot=previewAgentProfile(profile,nodes);
  t.after(()=>{network.close();db.close();assert.equal(local,0);});
  const get=()=>network.get(id);
  const done=async()=>{
    for(let i=0;i<200&&get().checking;i++)await delay(5);
    assert.equal(get().checking,false);return get();
  };
  return {network,profile,nodes,config,snapshot,id,get,done};
}

test('Windows selection checks one node in the background, never its desktop, and invalidates on reconnect',async t=>{
  let calls=0;
  const f=fixture(t,async()=>{calls++;return evidence});
  f.network.start();
  f.network.remote!.selectedProfile(f.id);
  for(let i=0;i<100;i++)assert.equal(f.network.route(f.snapshot),undefined);
  assert.equal((await f.done()).effective,'system');
  assert.equal(f.network.route(f.snapshot),evidence.scope);
  assert.equal(f.network.route({...f.snapshot,node_id:'another'}),undefined);
  assert.equal(f.network.route({...f.snapshot,profile_revision:2}),undefined);
  f.network.remote!.selectedProfile(f.id);
  assert.equal(calls,1);
  assert.ok(!JSON.stringify(f.get()).includes(evidence.scope));
  f.nodes.live.set('cloud',{});
  assert.equal(f.network.route(f.snapshot),undefined);
  f.network.remote!.selectedProfile(f.id);
  assert.equal((await f.done()).effective,'system');
  f.config.execution_user='other';
  assert.equal(f.network.route(f.snapshot),undefined);
  assert.equal(f.get().result,null);
});
test('explicit choices fence delayed probes and never migrate to a replacement node',async t=>{
  let release!:()=>void;
  const held=new Promise<void>(ok=>{release=ok});
  const f=fixture(t,async()=>{await held;return evidence});
  f.network.remote!.selectedProfile(f.id);
  assert.equal(f.get().checking,true);
  f.network.set(f.id,1,0,'default');release();await delay(10);
  assert.equal(f.network.route(f.snapshot),undefined);
  assert.equal(f.get().result,null);
  assert.throws(()=>f.network.set(f.id,1,0,'system'),{code:'VERSION_CONFLICT'});
  assert.equal(f.network.set(f.id,1,1,'system').effective,'system');
  assert.equal(f.network.route(f.snapshot),'system');
  f.config.host='changed.invalid';
  assert.equal(f.get().mode,'auto');
  assert.equal(f.network.route(f.snapshot),undefined);
});
test('failure, explicit proxy environment or missing evidence never enables automatic proxy routing',async t=>{
  for(const value of [{...evidence,standard:ok},{...evidence,user:'other'},{...evidence,system:{...ok,http:false}},
      {...evidence,system:{...ok,websocket:false}},{...evidence,scope:null},{...evidence,platform:'linux' as const}]){
    const f=fixture(t,async()=>value);
    await f.network.check(f.id,1);
    assert.equal((await f.done()).effective,'default');
  }
  let calls=0;
  const f=fixture(t,async()=>{calls++;return evidence},true,true);
  f.network.remote!.selectedProfile(f.id);
  assert.equal(calls,0);
  await f.network.check(f.id,1);
  assert.equal((await f.done()).effective,'default');
});
test('Linux uses only native routing, manual diagnostics and bounded retention of successful fallback',async t=>{
  let calls=0;
  const f=fixture(t,async()=>{calls++;return {...evidence,platform:'linux',system:null,scope:null}},false);
  f.network.remote!.selectedProfile(f.id);
  assert.equal(calls,0);
  assert.equal(f.network.remote!.fallback(f.id,'cloud',f.snapshot.node_runtime_hash!,1),true);
  assert.throws(()=>f.network.set(f.id,1,0,'system'),{code:'INVALID_REQUEST'});
  await f.network.check(f.id,1);
  assert.deepEqual((await f.done()).result?.standard,evidence.standard);
  f.network.set(f.id,1,0,'default');
  assert.equal(f.network.remote!.fallback(f.id,'cloud',f.snapshot.node_runtime_hash!,1),false);
  f.nodes.live.clear();
  await assert.rejects(f.network.check(f.id,1),{code:'NODE_DISCONNECTED'});
});

test('bundled execution-node diagnostic honors proxy references without starting a CLI or exposing settings',async t=>{
  const f=fixture(t,async()=>evidence,process.platform==='win32',true);
  f.config.username=f.config.execution_user=os.userInfo().username;
  const snapshot=previewAgentProfile(f.profile,f.nodes);
  // Run the same Node stdin bundle in a synthetic channel. The nonexistent
  // executable cannot be probed because the profile explicitly owns its proxy.
  f.nodes.exec=async()=>{
    const stream=new EventEmitter() as any;
    const args=['--input-type=module','-','--profile-base64',Buffer.from(JSON.stringify({
      id:'isolated',name:'Isolated',provider:'codex',node_id:'cloud',executable:snapshot.executable,
      environment_keys:['HTTPS_PROXY']})).toString('base64'),'--codex-network',os.userInfo().username,'auto'];
    const child=spawn(process.execPath,args,{windowsHide:true,stdio:['pipe','pipe','pipe']});
    stream.stderr=child.stderr;
    child.stdout.on('data',chunk=>stream.emit('data',chunk));child.on('close',code=>stream.emit('close',code));
    stream.close=()=>{if(child.exitCode===null)child.kill()};
    stream.end=(body:Buffer|string)=>{
      const bytes=Buffer.from(body);
      const data=process.platform==='win32'?bytes.subarray(bytes.indexOf(10)+1):bytes;
      child.stdin.end(data);
    };
    return stream;
  };
  const actual=await checkRemoteCodex(f.profile,snapshot,f.nodes,false,AbortSignal.timeout(15000));
  assert.deepEqual(actual,{platform:process.platform,user:os.userInfo().username,standard:null,system:null,scope:null});
});
