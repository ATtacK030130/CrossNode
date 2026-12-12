import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ConversationRuntimes, verifyLocalRuntimeStopped, recoverLocalDshHome } from '../packages/coordinator/src/conversation-runtimes.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import { runtimeBootIdentity } from '../packages/agent-host/src/runtime-lease.ts';
import { windowsExecutorPath, windowsExecution } from '../packages/p0-host/src/windows-executor.ts';

const boot = {source:'windows' as const, machine_id:'12345678-1234-1234-1234-123456789012',
  id:'same-boot', started_at:'2026-11-01T00:00:00.000Z'};
const lease = 'a'.repeat(48);
const prior = {pid:1234, created_at:'2026-11-02T01:00:00.000Z', executable:windowsExecutorPath};

async function fixture(t: {after: (fn:()=>Promise<void>)=>void}, legacy=false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-runtime-recovery-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const home=path.join(directory,'dsh-home'), runtime=path.join(directory,'runtime');
  await fs.mkdir(home);await fs.mkdir(runtime);
  // The marker is the adapter's own format; no real home or process is touched.
  await fs.writeFile(path.join(home,'.crossnode-home'), 'crossnode-dsh-controlled-home-v1\n');
  await fs.writeFile(path.join(home,'.crossnode-running'),JSON.stringify({version:1,lease,boot}));
  await fs.writeFile(path.join(runtime,'runtime-bootstrap.json'),JSON.stringify({protocol_version:3,
    parent_stdin:false,runtime_directory:runtime,control_lease:lease,local_boot_identity:boot}));
  if(legacy) await fs.writeFile(path.join(runtime,'runtime-command-'+lease+'.json'),JSON.stringify({input:{provider:'dsh',dsh_lease_id:lease,runtime:{dsh:{home}}}}));
  else await fs.writeFile(path.join(runtime,'runtime-owner.json'),JSON.stringify({version:1,directory:runtime,
    provider:'dsh',lease,dsh_home:home,boot,supervisor:prior}));
  return {input:{node_id:'local',provider:'dsh',runtime_directory:runtime,dsh_home:home},home,runtime};
}

test('a stopped local supervisor releases only its own stale DSH lease',async t=>{
  const f=await fixture(t);
  const result=await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>boot,
    observe:async()=>({supervisor:null,matching_workers:0})});
  assert.deepEqual(result,{stopped:true,reason:'OWNED_RUNTIME_STOPPED',lease_released:true});
  assert.equal(await fs.access(path.join(f.home,'.crossnode-running')).then(()=>true,()=>false),false);
});

test('a new DSH directory recovers the lease from its recorded old runtime, including after reboot',async t=>{
  const f=await fixture(t),fresh=path.join(f.runtime,'new-conversation');await fs.mkdir(fresh);
  const observed:string[]=[];
  const result=await recoverLocalDshHome({...f.input,runtime_directory:fresh},[fresh,f.runtime],{
    bootIdentity:async()=>({...boot,id:'later-boot',started_at:'2026-11-04T00:00:00.000Z'}),
    observe:async input=>{observed.push(input.runtime_directory);return{supervisor:null,matching_workers:0};}});
  assert.equal(result.stopped,true);assert.equal(result.lease_released,true);
  assert.deepEqual(observed,[f.runtime]);
  assert.equal(await fs.access(path.join(fresh,'runtime-bootstrap.json')).then(()=>true,()=>false),false,'recovery never publishes input or fabricates the new bootstrap');
  assert.equal(await fs.access(path.join(f.home,'.crossnode-running')).then(()=>true,()=>false),false);
});

test('new-directory recovery cannot bypass a live, foreign-home or missing old owner',async t=>{
  for(const mode of ['running','foreign-home','missing','wrong-lease']as const){
    const f=await fixture(t),fresh=path.join(f.runtime,'new');await fs.mkdir(fresh);
    const original=await fs.readFile(path.join(f.home,'.crossnode-running'),'utf8');
    if(mode==='foreign-home'){
      const file=path.join(f.runtime,'runtime-owner.json'),owner=JSON.parse(await fs.readFile(file,'utf8'));
      owner.dsh_home=path.join(f.home,'unrelated');await fs.writeFile(file,JSON.stringify(owner));
    }
    if(mode==='wrong-lease'){
      const file=path.join(f.runtime,'runtime-bootstrap.json'),record=JSON.parse(await fs.readFile(file,'utf8'));
      record.control_lease='b'.repeat(48);await fs.writeFile(file,JSON.stringify(record));
    }
    const result=await recoverLocalDshHome({...f.input,runtime_directory:fresh},mode==='missing'?[fresh]:[fresh,f.runtime],{
      bootIdentity:async()=>boot,observe:async()=>({supervisor:null,matching_workers:mode==='running'?1:0})});
    assert.equal(result.stopped,false,mode);
    assert.equal(await fs.readFile(path.join(f.home,'.crossnode-running'),'utf8'),original,mode);
  }
});

test('a replaced candidate and home lease cannot be released using the previously observed lease',async t=>{
  const f=await fixture(t),next='b'.repeat(48),replacement=JSON.stringify({version:1,lease:next,boot});
  const result=await recoverLocalDshHome(f.input,[f.runtime],{bootIdentity:async()=>{
    const file=path.join(f.runtime,'runtime-bootstrap.json'),b=JSON.parse(await fs.readFile(file,'utf8'));b.control_lease=next;
    await fs.writeFile(file,JSON.stringify(b));
    const ownerFile=path.join(f.runtime,'runtime-owner.json'),o=JSON.parse(await fs.readFile(ownerFile,'utf8'));o.lease=next;
    await fs.writeFile(ownerFile,JSON.stringify(o));await fs.writeFile(path.join(f.home,'.crossnode-running'),replacement);
    return boot;
  },observe:async()=>assert.fail('a changed lease must be rejected before process inspection')});
  assert.equal(result.stopped,false);
  assert.equal(await fs.readFile(path.join(f.home,'.crossnode-running'),'utf8'),replacement);
});

test('live process identity and matching DSH workers both prevent lease recovery',async t=>{
  const f=await fixture(t);
  for(const observed of [{supervisor:prior,matching_workers:0},{supervisor:null,matching_workers:1}]){
    assert.equal((await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>boot,
      observe:async()=>observed})).reason,'RUNTIME_STILL_RUNNING');
    await fs.access(path.join(f.home,'.crossnode-running'));
  }
});

test('PID reuse proves the old instance stopped without touching the new process',async t=>{
  const f=await fixture(t);
  assert.equal((await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>boot,
    observe:async()=>({supervisor:{...prior,created_at:'2026-11-02T02:00:00.000Z'},matching_workers:0})})).lease_released,true);
});

test('legacy DSH requires exact command, home, lease, boot and absent workers',async t=>{
  const f=await fixture(t,true);
  const deps={bootIdentity:async()=>boot,observe:async()=>({supervisor:null,matching_workers:0})};
  const command=path.join(f.runtime,'runtime-command-'+lease+'.json');
  const original=await fs.readFile(command);
  await fs.writeFile(command,JSON.stringify({input:{provider:'dsh',dsh_lease_id:'wrong',runtime:{dsh:{home:f.home}}}}));
  assert.equal((await verifyLocalRuntimeStopped(f.input,deps)).stopped,false);
  await fs.access(path.join(f.home,'.crossnode-running'));
  await fs.writeFile(command,original);
  assert.equal((await verifyLocalRuntimeStopped(f.input,{...deps,observe:async()=>({supervisor:null,matching_workers:1})})).stopped,false);
  assert.equal((await verifyLocalRuntimeStopped(f.input,deps)).lease_released,true);
});

test('unavailable OS evidence, mismatched machines and remote nodes remain recoverable blockers',async t=>{
  const f=await fixture(t);
  const observe=async()=>({supervisor:null,matching_workers:0});
  assert.equal((await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>null,observe})).stopped,false);
  assert.equal((await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>({...boot,machine_id:'other'}),observe})).stopped,false);
  assert.equal((await verifyLocalRuntimeStopped({...f.input,node_id:'remote'})).reason,'REMOTE_RUNTIME_UNCONFIRMED');
  await fs.access(path.join(f.home,'.crossnode-running'));
});

test('a replacement home lease is never removed by an older runtime receipt',async t=>{
  const f=await fixture(t);
  const replacement=JSON.stringify({version:1,lease:'b'.repeat(48),boot});
  await fs.writeFile(path.join(f.home,'.crossnode-running'),replacement);
  const result=await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>boot,
    observe:async()=>({supervisor:null,matching_workers:0})});
  assert.equal(result.lease_released,false);
  assert.equal(result.stopped,false);
  assert.equal(result.reason,'RUNTIME_HOME_IN_USE');
  assert.equal(await fs.readFile(path.join(f.home,'.crossnode-running'),'utf8'),replacement);
});

async function cimCreatedAt(pid: number) {
  const {stdout}=await promisify(execFile)('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile','-NonInteractive','-Command',`(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CreationDate.ToUniversalTime().ToString('o',[Globalization.CultureInfo]::InvariantCulture)`],
    {windowsHide:true,timeout:5000,encoding:'utf8'});
  return stdout.trim();
}

test('real Windows supervisor evidence blocks a live worker and permits recovery after its Job closes',
  {skip:process.platform!=='win32',timeout:15000},async t=>{
    const f=await fixture(t);
    const running=windowsExecution(process.execPath,['-e','setInterval(()=>{},1000)',
      path.join(f.runtime,'runtime-bootstrap.json')],f.runtime,process.env,()=>{});
    const closed=new Promise<void>(resolve=>running.child.once('close',()=>resolve()));
    t.after(async()=>{if(running.child.exitCode===null){running.child.stdin.end('C');await closed;}});
    const created_at=await cimCreatedAt(running.child.pid!);
    const filename=path.join(f.runtime,'runtime-owner.json');
    const owner=JSON.parse(await fs.readFile(filename,'utf8'));
    owner.supervisor={pid:running.child.pid,created_at,executable:windowsExecutorPath};
    await fs.writeFile(filename,JSON.stringify(owner));
    assert.equal((await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>boot})).reason,'RUNTIME_STILL_RUNNING');
    running.child.stdin.end('C');await closed;
    assert.equal((await verifyLocalRuntimeStopped(f.input,{bootIdentity:async()=>boot})).lease_released,true);
  });

for(const provider of ['claude','codex']) test(`legacy local ${provider} starts without requiring new owner evidence`,
  {skip:process.platform!=='win32',timeout:15000},async t=>{
    const f=await fixture(t,true);
    await fs.rm(path.join(f.home,'.crossnode-running'));
    const entry={key:'legacy-'+provider,binding:'fixture',node:'local',provider,directory:f.runtime,
      lease:'b'.repeat(48),alive:true,preparing:true,idleAt:Date.now(),intentionalStop:false,
      shutdown:async()=>{},readyResolve:()=>{},readyReject:()=>{},
      host:{server:{address:()=>({port:12345})},shutdownHooks:new Set()}};
    const pool=new ConversationRuntimes({} as Nodes) as any;
    const transport=await pool.start(entry,process.env,new AbortController().signal);
    entry.preparing=false;
    Object.assign(entry,{transport});
    t.after(()=>pool.drop(entry,true));
    const owner=JSON.parse(await fs.readFile(path.join(f.runtime,'runtime-owner.json'),'utf8'));
    assert.equal(owner.provider,provider);
    assert.equal(owner.lease,entry.lease);
    // Isolate the supervisor check: the worker scan must not mask a timestamp mismatch.
    assert.equal(owner.supervisor.created_at, await cimCreatedAt(owner.supervisor.pid));
    await pool.drop(entry,true);
    assert.equal(await fs.access(path.join(f.runtime,'runtime-owner.json')).then(()=>true,()=>false),false);
  });

test('changing provider verifies a stopped prior owner using its own binding, and the observer does not match itself',
  {skip:process.platform!=='win32',timeout:15000},async t=>{
    const f=await fixture(t);
    const currentBoot=await runtimeBootIdentity();assert.ok(currentBoot);
    const filename=path.join(f.runtime,'runtime-owner.json');
    const owner=JSON.parse(await fs.readFile(filename,'utf8'));
    owner.boot=currentBoot;owner.supervisor.pid=2147483000;
    await fs.writeFile(filename,JSON.stringify(owner));
    const entry={key:'changed-provider',binding:'fixture',node:'local',provider:'claude',directory:f.runtime,
      lease:'c'.repeat(48),alive:true,preparing:true,idleAt:Date.now(),intentionalStop:false,
      shutdown:async()=>{},readyResolve:()=>{},readyReject:()=>{},
      host:{server:{address:()=>({port:12345})},shutdownHooks:new Set()}};
    const pool=new ConversationRuntimes({} as Nodes) as any;
    const transport=await pool.start(entry,process.env,new AbortController().signal);
    entry.preparing=false;Object.assign(entry,{transport});t.after(()=>pool.drop(entry,true));
    assert.equal(await fs.access(path.join(f.home,'.crossnode-running')).then(()=>true,()=>false),false);
    assert.equal(JSON.parse(await fs.readFile(filename,'utf8')).provider,'claude');
    await pool.drop(entry,true);
  });

test('real Windows DSH startup in a fresh directory recovers only its stopped prior home owner without a model call',
  {skip:process.platform!=='win32',timeout:15000},async t=>{
    const f=await fixture(t),currentBoot=await runtimeBootIdentity();assert.ok(currentBoot);
    const oldFile=path.join(f.runtime,'runtime-owner.json'),old=JSON.parse(await fs.readFile(oldFile,'utf8'));
    old.boot=currentBoot;old.supervisor.pid=2147483000;await fs.writeFile(oldFile,JSON.stringify(old));
    const fresh=path.join(f.runtime,'fresh-runtime');await fs.mkdir(fresh);
    const pool=new ConversationRuntimes({}as Nodes)as any;
    const homes:string[]=[];pool.localDshRecoveryDirectories=(home:string)=>{homes.push(home);return[f.runtime];};
    const entry={key:'fresh-dsh',binding:'fixture',node:'local',provider:'dsh',directory:fresh,dshHome:f.home,
      lease:'c'.repeat(48),alive:true,preparing:true,idleAt:Date.now(),intentionalStop:false,
      shutdown:async()=>{},readyResolve:()=>{},readyReject:()=>{},
      host:{server:{address:()=>({port:12345})},shutdownHooks:new Set()}};
    const transport=await pool.start(entry,process.env,new AbortController().signal);
    entry.preparing=false;Object.assign(entry,{transport});t.after(()=>pool.drop(entry,true));
    assert.deepEqual(homes,[f.home]);
    assert.equal(await fs.access(path.join(f.home,'.crossnode-running')).then(()=>true,()=>false),false);
    const newOwner=JSON.parse(await fs.readFile(path.join(fresh,'runtime-owner.json'),'utf8'));
    assert.equal(newOwner.provider,'dsh');assert.equal(newOwner.lease,entry.lease);
    assert.equal((await fs.readdir(fresh)).some(name=>name.startsWith('runtime-command-')),false,'no command or model request was published');
    await pool.drop(entry,true);
  });
