import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import { resolveDefaultWorkbenchConfig, defaultWorkbenchBase } from '../scripts/workbench-storage.ts';
import { createFixture } from '../scripts/fixture.ts';
import { Host, readConfig } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { acquireHostLock } from '../packages/p0-host/src/lock.ts';

async function setup(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-workbench-storage-'));
  const source = path.join(root,'source'), oldBase = path.join(source,'.crossnode','workbench');
  const dataRoot = path.join(root,'private','workbenches');
  await fs.mkdir(path.dirname(oldBase),{recursive:true});
  const fixture = await createFixture(oldBase);
  t.after(async () => {
    const actual = await fs.realpath(root);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-workbench-storage-'));
    await fs.rm(actual,{recursive:true});
  });
  const host = await Host.open(fixture.config); await host.listen();
  const backend = new Backend(host,{connectionServiceDirectory:path.join(root,'connections')});
  const call = async (method: string, params: Record<string,unknown>) =>
    (await backend.invoke({api_version:'1',request_id:randomUUID(),method,params}) as any).data;
  const external = path.join(root,'real-project'); await fs.mkdir(external);
  await fs.writeFile(path.join(external,'keep.txt'),'original user project');
  await call('projects.register',{id:'real-project',name:'Real',root:external});
  const vault = path.join(fixture.state,'ssh-credentials'); await fs.mkdir(vault);
  const credential = path.join(vault,'opaque.json'), credentialBytes = Buffer.from('opaque encrypted credential fixture');
  await fs.writeFile(credential,credentialBytes);
  const runtime = path.join(fixture.state,'coordinator','agent-runs','old-runtime');
  await fs.mkdir(runtime,{recursive:true});await fs.writeFile(path.join(runtime,'retained.txt'),'runtime context');
  const request = JSON.stringify({prompt:'saved history',old_path:runtime});
  for (const [id,node] of [['local-history','local'],['remote-history','remote-node']])
    backend.db.prepare(`INSERT INTO agent_sessions(id,project_id,node_id,grant_id,provider,key,request_hash,request_json,status,native_session_id,created_at,updated_at,runtime_directory)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,fixture.config.workspace.id,node,'synthetic-grant','codex',id,'immutable-request-hash',request,'succeeded','saved-native-'+id,'2026-01-01','2026-01-01',runtime);
  backend.db.prepare('INSERT INTO management_requests VALUES(?,?,?,?)').run('old-request','untouched-hash','completed',JSON.stringify({old_path:runtime}));
  const artifact = await backend.artifacts.capture(host,'attachment.txt',Buffer.from('retained attachment'));
  const backupPath = path.join(fixture.state,'backups','saved');await fs.mkdir(backupPath,{recursive:true});
  await fs.writeFile(path.join(backupPath,'manifest.json'),JSON.stringify({old_path:runtime}));
  backend.db.prepare('INSERT INTO backups VALUES(?,?,?,?)').run('saved-backup',backupPath,'unchanged-manifest-hash','2026-01-01');
  const close = async () => {await backend.close();await host.close();};
  t.after(close);
  return {root,source,oldBase,dataRoot,fixture,host,backend,external,credential,credentialBytes,runtime,request,artifact,close,
    destination:defaultWorkbenchBase(source,dataRoot),resolve:()=>resolveDefaultWorkbenchConfig(source,{dataRoot})};
}

test('default migration preserves data and grants, remaps live locations, and permits opening the source project',async t=>{
  const f=await setup(t);await f.close();
  const target=await f.resolve(),config=await readConfig(target);
  assert.equal(config.state_dir,path.join(f.destination,'state'));
  assert.equal(config.workspace.root,path.join(f.destination,'project'));
  assert.deepEqual(await fs.readFile(path.join(config.state_dir,'ssh-credentials','opaque.json')),f.credentialBytes);
  assert.equal(await fs.stat(f.credential).then(()=>true,()=>false),false);
  assert.equal(await fs.readFile(path.join(config.state_dir,'artifacts',f.artifact.id),'utf8'),'retained attachment');
  assert.equal(await fs.readFile(path.join(f.external,'keep.txt'),'utf8'),'original user project');
  const host=await Host.open(config);await host.listen();
  const backend=new Backend(host,{connectionServiceDirectory:path.join(f.root,'connections')});
  try {
    const local=backend.db.prepare('SELECT * FROM agent_sessions WHERE id=?').get('local-history')!;
    assert.equal(local.runtime_directory,path.join(config.state_dir,'coordinator','agent-runs','old-runtime'));
    assert.equal(local.request_json,f.request);assert.equal(local.request_hash,'immutable-request-hash');assert.equal(local.native_session_id,'saved-native-local-history');
    assert.equal(backend.db.prepare('SELECT runtime_directory FROM agent_sessions WHERE id=?').get('remote-history')!.runtime_directory,f.runtime);
    assert.equal(backend.db.prepare('SELECT request_hash FROM management_requests WHERE request_id=?').get('old-request')!.request_hash,'untouched-hash');
    const backup=backend.db.prepare('SELECT * FROM backups WHERE id=?').get('saved-backup')!;
    assert.equal(backup.directory,path.join(config.state_dir,'backups','saved'));assert.equal(backup.manifest_hash,'unchanged-manifest-hash');
    assert.equal(JSON.parse(await fs.readFile(path.join(String(backup.directory),'manifest.json'),'utf8')).old_path,f.runtime);
    const real=JSON.parse(String(backend.db.prepare('SELECT config_json FROM projects WHERE id=?').get('real-project')!.config_json));
    assert.equal(real.workspace.root,f.external);assert.equal(real.state_dir,path.join(config.state_dir,'coordinator','real-project'));
    const response=await backend.invoke({api_version:'1',request_id:randomUUID(),method:'projects.register',params:{id:'source-project',name:'Source',root:f.source}}) as any;
    assert.equal(response.data.root,f.source);
    await assert.rejects(backend.requireOpen('source-project').files.read('.crossnode/workbench/host.json'),{code:'SCOPE_DENIED'});
  } finally {await backend.close();await host.close();}
  const stub=await readConfig(path.join(f.oldBase,'host.json'));assert.equal(stub.state_dir,config.state_dir);
  assert.equal(await f.resolve(),target,'repeat launches use the migrated history');
});

test('an active default Host or registered project prevents migration without moving data',async t=>{
  const f=await setup(t);
  await assert.rejects(f.resolve(),{code:'BUSY'});
  assert.deepEqual(await fs.readFile(f.credential),f.credentialBytes);
  assert.equal(await fs.stat(f.destination).then(()=>true,()=>false),false);
  await f.close();
  const lock=await acquireHostLock(path.join(f.fixture.state,'coordinator','real-project'));
  try {await assert.rejects(f.resolve(),{code:'BUSY'});assert.deepEqual(await fs.readFile(f.credential),f.credentialBytes);}
  finally {await lock.close();}
  assert.ok(await f.resolve());
});

test('interrupted cleanup resumes the committed migration instead of copying or initializing history again',async t=>{
  const f=await setup(t);await f.close();
  const unlink=fs.unlink.bind(fs);let once=true;
  const mocked=t.mock.method(fs,'unlink',async(file:any)=>{
    if(String(file)===f.credential&&once){once=false;throw Object.assign(new Error('synthetic interrupted cleanup'),{code:'EACCES'});}
    return unlink(file);
  });
  syncBuiltinESMExports();
  t.after(()=>{mocked.mock.restore();syncBuiltinESMExports();});
  await assert.rejects(f.resolve(),/synthetic interrupted cleanup/);
  mocked.mock.restore();syncBuiltinESMExports();
  await assert.rejects(readConfig(path.join(f.oldBase, 'host.json')), 'old launchers must not open partially cleaned storage');
  assert.deepEqual(await fs.readFile(f.credential),f.credentialBytes);
  const destinationFile=path.join(f.destination,'state','catalogue.sqlite');
  const db=new DatabaseSync(destinationFile);db.prepare('INSERT INTO management_requests VALUES(?,?,?,?)').run('after-commit','sentinel','completed','{}');db.close();
  await f.resolve();
  const retained=new DatabaseSync(destinationFile,{readOnly:true});
  try {assert.equal(retained.prepare('SELECT request_hash FROM management_requests WHERE request_id=?').get('after-commit')!.request_hash,'sentinel');} finally {retained.close();}
  assert.equal(await fs.stat(f.credential).then(()=>true,()=>false),false);
});

test('interruption before publication leaves the original history usable and the next attempt recopies it',async t=>{
  const f=await setup(t);await f.close();
  const rename=fs.rename.bind(fs);
  const mocked=t.mock.method(fs,'rename',async(from:any,to:any)=>{
    if(String(from)===f.destination+'.staging'&&String(to)===f.destination)
      throw Object.assign(new Error('synthetic interrupted publication'),{code:'EACCES'});
    return rename(from,to);
  });
  syncBuiltinESMExports();
  t.after(()=>{mocked.mock.restore();syncBuiltinESMExports();});
  await assert.rejects(f.resolve(),/synthetic interrupted publication/);
  mocked.mock.restore();syncBuiltinESMExports();
  assert.equal((await readConfig(path.join(f.oldBase,'host.json'))).state_dir,f.fixture.state);
  assert.deepEqual(await fs.readFile(f.credential),f.credentialBytes);
  assert.equal(await fs.stat(f.destination).then(()=>true,()=>false),false);
  const oldDb=new DatabaseSync(path.join(f.fixture.state,'catalogue.sqlite'));
  oldDb.prepare('INSERT INTO management_requests VALUES(?,?,?,?)').run('before-retry','retained','completed','{}');oldDb.close();
  await f.resolve();
  const db=new DatabaseSync(path.join(f.destination,'state','catalogue.sqlite'),{readOnly:true});
  try {assert.equal(db.prepare('SELECT request_hash FROM management_requests WHERE request_id=?').get('before-retry')!.request_hash,'retained');}
  finally {db.close();}
});

test('fresh default storage is outside source and distinct checkouts do not share a catalogue',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-workbench-storage-'));
  t.after(async()=>{const actual=await fs.realpath(root);assert.equal(path.dirname(actual),await fs.realpath(os.tmpdir()));assert.ok(path.basename(actual).startsWith('crossnode-workbench-storage-'));await fs.rm(actual,{recursive:true});});
  const source=path.join(root,'source'),other=path.join(root,'other');await fs.mkdir(source);await fs.mkdir(other);
  const dataRoot=path.join(root,'private');
  const first=await resolveDefaultWorkbenchConfig(source,{dataRoot});
  const second=await resolveDefaultWorkbenchConfig(other,{dataRoot});
  assert.notEqual(first,second);assert.equal(path.relative(source,first).startsWith('..'),true);
  assert.equal(await resolveDefaultWorkbenchConfig(source,{dataRoot}),first);
  await assert.rejects(resolveDefaultWorkbenchConfig(source,{dataRoot:path.join(source,'bad')}),{code:'INVALID_CONFIG'});
});
