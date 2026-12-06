import { test } from 'node:test';
import assert from 'node:assert/strict';
import { managedAgentInstallation, resolveAgentExecutableUpdate } from '../packages/agent-host/src/agent-executable-update.ts';

const old = '/home/dev/.local/share/claude/versions/2.1.308';
const current = '/home/dev/.local/share/claude/versions/2.1.311';
const stable = '/home/dev/.local/bin/claude';
function filesystem(target=current, denied=false) {
  return {
    realpath: async (name:string) => name === stable ? target : name,
    stat: async () => ({isFile:()=>true,size:300000000}),
    access: async () => {if(denied)throw Object.assign(Error('denied'),{code:'EACCES'});},
  } as unknown as NonNullable<NonNullable<Parameters<typeof resolveAgentExecutableUpdate>[1]>['filesystem']>;
}
test('managed path identity is shared by stable entry and versions, but never another home or custom executable',()=>{
  assert.equal(managedAgentInstallation('claude',old)?.installationRoot,managedAgentInstallation('claude',stable)?.installationRoot);
  assert.notEqual(managedAgentInstallation('claude',old)?.installationRoot,managedAgentInstallation('claude',old.replace('/dev/','/other/'))?.installationRoot);
  for(const candidate of ['/usr/local/bin/claude','/home/dev/custom/claude','/home/dev/.local/share/claude/versions/script','/home/dev/.local/share/claude/versions/../2.1.308','claude'])
    assert.equal(managedAgentInstallation('claude',candidate),undefined);
  assert.equal(managedAgentInstallation('dsh',old),undefined);
});
test('deleted or present version entries both follow the verified installation launcher',async()=>{
  // Resolution deliberately never requires the removed old binary to exist.
  const result=await resolveAgentExecutableUpdate({provider:'claude',executable:old},{platform:'linux',filesystem:filesystem()});
  assert.equal(result.executable,stable);assert.equal(result.changed,true);
  assert.equal(result.reason,'managed_installation_entry');
});
test('wrong-installation, custom, unavailable and redirected launchers cannot replace the registered executable',async()=>{
  for(const target of [current.replace('/dev/','/other/'),'/usr/local/bin/claude',stable]) {
    const result=await resolveAgentExecutableUpdate({provider:'claude',executable:old},{platform:'linux',filesystem:filesystem(target)});
    assert.equal(result.executable,old);assert.equal(result.changed,false);
  }
  assert.equal((await resolveAgentExecutableUpdate({provider:'claude',executable:old},{platform:'linux',filesystem:filesystem(current,true)})).changed,false);
  const missing={...filesystem(),realpath:async()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});}};
  assert.equal((await resolveAgentExecutableUpdate({provider:'claude',executable:old},{platform:'linux',filesystem:missing})).changed,false);
});
test('explicit wrappers, other providers, and already stable paths keep their exact launch configuration',async()=>{
  for(const input of [{provider:'claude',executable:old,executable_args:['--custom']},{provider:'codex',executable:old},{provider:'dsh',executable:old},{provider:'claude',executable:stable}]) {
    const result=await resolveAgentExecutableUpdate(input,{platform:'linux',filesystem:filesystem()});
    assert.deepEqual(result,{executable:input.executable,changed:false});
  }
});
test('Windows native installer versions preserve case-insensitive installation identity and stable exe entry',async()=>{
  const oldWin='C:\\Users\\Dev\\.local\\share\\claude\\versions\\2.1.308.exe';
  const launcher='C:\\Users\\Dev\\.local\\bin\\claude.exe';
  const target='C:\\Users\\Dev\\.local\\share\\claude\\versions\\2.1.311.exe';
  assert.equal(managedAgentInstallation('claude',oldWin)?.installationRoot,managedAgentInstallation('claude',launcher.toLowerCase())?.installationRoot);
  const disk={...filesystem(),realpath:async(name:string)=>name===launcher?target:name};
  const result=await resolveAgentExecutableUpdate({provider:'claude',executable:oldWin},{platform:'win32',filesystem:disk});
  assert.equal(result.executable,launcher);assert.equal(result.changed,true);
  assert.equal(managedAgentInstallation('claude','\\\\server\\share\\.local\\bin\\claude.exe'),undefined);
});
test('macOS native installer uses the same verified home-local entry',async()=>{
  const previous='/Users/dev/.local/share/claude/versions/2.1.308';
  const launcher='/Users/dev/.local/bin/claude';
  const disk={...filesystem(),realpath:async(name:string)=>name===launcher?'/Users/dev/.local/share/claude/versions/2.1.311':name};
  assert.equal((await resolveAgentExecutableUpdate({provider:'claude',executable:previous},{platform:'darwin',filesystem:disk})).executable,launcher);
});

function windowsCopy(hardlink=false) {
  const old='C:\\Users\\Dev\\.local\\share\\claude\\versions\\2.1.308';
  const stable='C:\\Users\\Dev\\.local\\bin\\claude.exe';
  let stamp=1,hashes=0,match=true,names=['2.1.310','2.1.311'];
  const disk={realpath:async(name:string)=>name,access:async()=>{},
    stat:async(name:string)=>({isFile:()=>true,size:2048,dev:1,ino:hardlink?2:name===stable?2:3,mtimeMs:stamp}),
    readdir:async()=>names,fingerprint:async(name:string)=>{hashes++;return match||name===stable?'same':'other';}};
  return{old,stable,disk,hashes:()=>hashes,change:()=>stamp++,mismatch:()=>{match=false;stamp++;},overflow:()=>{names=Array.from({length:65},(_,i)=>`2.1.${i}`)}};
}
test('Windows hardlinked launcher proves identity without hashing and copied launcher caches matching bytes',async()=>{
  const linked=windowsCopy(true);
  assert.equal((await resolveAgentExecutableUpdate({provider:'claude',executable:linked.old},{platform:'win32',filesystem:linked.disk})).executable,linked.stable);
  assert.equal(linked.hashes(),0);
  const copied=windowsCopy();const resolve=()=>resolveAgentExecutableUpdate({provider:'claude',executable:copied.old},{platform:'win32',filesystem:copied.disk});
  assert.equal((await resolve()).changed,true);assert.equal(copied.hashes(),2);
  assert.equal((await resolve()).changed,true);assert.equal(copied.hashes(),2,'unchanged stat signatures reuse verified bytes');
  copied.change();assert.equal((await resolve()).changed,true);assert.equal(copied.hashes(),4);
  copied.mismatch();assert.equal((await resolve()).changed,false,'changed launcher must be verified again');
});
test('Windows copy verification refuses oversized candidate sets and unrelated bytes',async()=>{
  const f=windowsCopy();f.overflow();
  assert.equal((await resolveAgentExecutableUpdate({provider:'claude',executable:f.old},{platform:'win32',filesystem:f.disk})).changed,false);
  assert.equal(f.hashes(),0);
  const different=windowsCopy();different.mismatch();
  assert.equal((await resolveAgentExecutableUpdate({provider:'claude',executable:different.old},{platform:'win32',filesystem:different.disk})).changed,false);
});
