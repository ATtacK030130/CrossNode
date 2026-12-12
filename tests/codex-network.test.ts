import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AgentProfiles} from '../packages/coordinator/src/agent-profiles.ts';
import {CodexNetwork, readCodexProbe} from '../packages/coordinator/src/codex-network.ts';
import {previewAgentProfile} from '../packages/coordinator/src/agent-runtime.ts';

test('Codex doctor accepts only proven WebSocket upgrades and keeps no raw diagnostic data',()=>{
  const json=(status:string, result?:string)=>JSON.stringify({checks:{
    'network.provider_reachability':{status:'ok'},
    'network.websocket_reachability':{status,durationMs:1135,details:{'handshake result':result, endpoint:'PRIVATE'}},
  }});
  assert.deepEqual(readCodexProbe(json('ok','HTTP 101 Switching Protocols')),{http:true,websocket:true,ms:1135});
  assert.deepEqual(readCodexProbe(json('warning','HTTP 101 Switching Protocols')),{http:true,websocket:false,ms:1135});
  assert.equal(readCodexProbe(json('ok')),null);
  assert.equal(readCodexProbe('{}'),null);
  assert.equal(readCodexProbe('broken'),null);
});

const yes={http:true,websocket:true,ms:1300},no={http:true,websocket:false,ms:180};
async function fixture(t:TestContext) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cn-code-route-'));
  const executable=path.join(dir,'codex.exe');
  await fs.writeFile(executable,'fixture only');
  const db=new DatabaseSync(':memory:');
  const profiles=new AgentProfiles(db);
  const profile=profiles.create({id:'codex-test',name:'Local',provider:'codex',node_id:'local',executable});
  const snapshot=previewAgentProfile(profile,{} as any);
  const calls:boolean[]=[];
  let server='127.0.0.1:1379';
  let answer=async(system:boolean):Promise<typeof yes|null>=>system?yes:no;
  const create=()=>new CodexNetwork(profiles,{platform:'win32',proxy:async()=>({enabled:!!server,server}),
    probe:async(_p,_e,system)=>{calls.push(system);return answer(system)}});
  let network=create();
  const get=()=>network.get(profile.id);
  async function done(){
    await network.refresh();
    for(let i=0;i<200&&get().checking;i++)await delay(5);
    assert.equal(get().checking,false);
    return get();
  }
  t.after(async()=>{
    network.close();db.close();await fs.unlink(executable);await fs.rmdir(dir);
  });
  return {get network(){return network},profile,snapshot,calls,done,get,
    restart:()=>{network.close();network=create();network.start()},
    answer:(fn:typeof answer)=>{answer=fn},proxy:(s:string)=>{server=s}};
}

test('automatic routing is cached, scoped, invalidated on proxy change and never probed on send',async t=>{
  const f=await fixture(t);
  f.network.start();
  assert.equal((await f.done()).effective,'system');
  const key=f.network.route(f.snapshot);
  assert.ok(key);
  for(let i=0;i<100;i++)assert.equal(f.network.route(f.snapshot),key);
  assert.equal(f.network.route({...f.snapshot,node_id:'other'}),undefined);
  assert.equal(f.network.route({...f.snapshot,executable:'other'}),undefined);
  f.restart();
  assert.equal((await f.done()).effective,'system');
  assert.deepEqual(f.calls,[false,true]);
  f.proxy('127.0.0.1:1380');
  await f.done();
  assert.notEqual(f.network.route(f.snapshot),key);
  assert.deepEqual(f.calls,[false,true,false,true]);
  f.proxy('');
  assert.equal((await f.done()).effective,'default');
  f.proxy('proxy.invalid:1234');
  await f.done();
  assert.equal(f.calls.length,4);
});

test('manual testing does not override automatic eligibility or run extra checks on ordinary refresh',async t=>{
  const f=await fixture(t);
  f.proxy('external.invalid:1234');
  f.network.start();
  await f.done();assert.deepEqual(f.calls,[]);
  await f.network.check(f.profile.id,1);
  const tested=await f.done();
  assert.equal(tested.result?.system?.websocket,true);
  assert.equal(tested.effective,'default');
  assert.equal(f.network.route(f.snapshot),undefined);
  assert.equal(f.network.set(f.profile.id,1,0,'system').effective,'system');
  assert.equal(f.network.set(f.profile.id,1,1,'auto').effective,'default');
  assert.deepEqual(f.calls,[false,true]);
});

test('first Windows proxy observation keeps an already parked explicit system Worker valid',async t=>{
  const f=await fixture(t);
  f.network.start();
  f.network.set(f.profile.id,1,0,'system');
  const first=f.network.route(f.snapshot);
  assert.ok(first);
  await f.done();
  assert.equal(f.network.route(f.snapshot),first);
  f.proxy('127.0.0.1:1381');
  await f.done();
  assert.notEqual(f.network.route(f.snapshot),first);
});

test('a binary replacement invalidates the old decision even while the proxy address is unchanged',async t=>{
  const f=await fixture(t);f.network.start();
  assert.equal((await f.done()).effective,'system');
  await f.done();assert.deepEqual(f.calls,[false,true]);
  await fs.appendFile(f.profile.executable!,'updated');
  f.answer(async()=>yes);
  assert.equal((await f.done()).effective,'default');
  assert.deepEqual(f.calls,[false,true,false]);
  await f.network.check(f.profile.id,1);
  assert.equal((await f.done()).effective,'default');
  assert.deepEqual(f.calls,[false,true,false,false,true]);
});

test('manual choice wins against late checks and profile preference version conflicts',async t=>{
  const f=await fixture(t);
  let release!:()=>void;
  const held=new Promise<void>(r=>{release=r});
  f.answer(async system=>{await held;return system?yes:no});
  f.network.start();await f.network.refresh();
  assert.equal(f.get().checking,true);
  assert.equal(f.network.route(f.snapshot),undefined);
  f.network.set(f.profile.id,1,0,'default');
  release();await delay(20);
  assert.equal(f.get().effective,'default');
  assert.equal(f.get().result,null);
  assert.throws(()=>f.network.set(f.profile.id,1,0,'system'),{code:'VERSION_CONFLICT'});
  f.network.set(f.profile.id,1,1,'system');
  f.restart();await f.done();
  assert.equal(f.get().mode,'system');
  assert.ok(f.network.route(f.snapshot));
});

test('healthy defaults need only one check, two fallback alerts trigger a bounded recheck',async t=>{
  const f=await fixture(t);
  f.answer(async()=>yes);f.network.start();
  assert.equal((await f.done()).effective,'default');
  assert.deepEqual(f.calls,[false]);
  f.answer(async system=>system?yes:no);
  f.network.fallback(f.profile.id);
  assert.equal(f.calls.length,1);
  f.network.fallback(f.profile.id);
  assert.equal((await f.done()).effective,'system');
  for(let i=0;i<5;i++)f.network.fallback(f.profile.id);
  assert.deepEqual(f.calls,[false,false,true]);
  f.answer(async system=>system?{...yes,http:false}:no);
  await f.network.check(f.profile.id,1);
  assert.equal((await f.done()).effective,'default');
});
