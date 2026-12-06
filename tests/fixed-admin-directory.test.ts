import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {PassThrough} from 'node:stream';
import {fixedAdminDirectoryCommand,fixedAdminDirectoryScript,ensureFixedAdminDirectory} from '../packages/coordinator/src/fixed-admin-directory.ts';
import {shellQuote,type Nodes} from '../packages/coordinator/src/nodes.ts';

test('the privileged preparation envelope contains fixed system programs and only an allowed exact child',()=>{
  const config={remote_root:'/srv/crossnode',username:'root',execution_user:'dev',remote_node:'/home/dev/portable/node'};
  const command=fixedAdminDirectoryCommand(config,'runtime-dev');
  assert.ok(command.startsWith("'/bin/sh' '-c' "));assert.equal(command.includes(config.remote_node),false);
  assert.match(fixedAdminDirectoryScript,/exec 9< "\$base"/);assert.match(fixedAdminDirectoryScript,/exec 8< "\$target"/);
  assert.match(fixedAdminDirectoryScript,/chown --dereference -- "\$uid:\$gid" \/proc\/self\/fd\/8/);
  assert.doesNotMatch(fixedAdminDirectoryScript,/chown[^\n]*\$target|chown[^\n]*\$base|chown[^\n]* -R/);
  assert.throws(()=>fixedAdminDirectoryCommand(config,'old-session'));
  assert.throws(()=>fixedAdminDirectoryCommand({...config,remote_root:'/srv/../other'},'runtime-bundles'));
  assert.throws(()=>fixedAdminDirectoryCommand({...config,execution_user:'dev;id'},'runtime-dev;id'));
});

test('legacy root spellings are normalized only as filesystem arguments without changing persisted node configuration',()=>{
  for(const remote_root of ['/srv//crossnode','/srv/./crossnode']){
    const config={remote_root,username:'root',execution_user:'dev'};const before={...config};
    const command=fixedAdminDirectoryCommand(config,'runtime-bundles');
    assert.deepEqual(config,before);
    assert.ok(command.endsWith([ '/srv/crossnode','runtime-bundles','root','dev'].map(shellQuote).join(' ')));
  }
});

const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'/bin/sh';
test('the fixed administrator script has valid system-shell syntax',{skip:!fs.existsSync(bash)},()=>{
  execFileSync(bash,['-n','-c',fixedAdminDirectoryScript],{stdio:'pipe',windowsHide:true});
});

const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
function fixture(){
  const config:any={id:'n',host:'example',port:22,username:'root',execution_user:'dev',remote_root:'/srv/crossnode',remote_node:'/home/dev/node',host_key_sha256:'SHA256:'+'a'.repeat(43)};
  const channels:Array<any>=[];
  const nodes={config:()=>({...config}),client:()=>({exec:(command:string,ready:any)=>{
    assert.equal(command.includes(config.remote_node),false);
    const channel=Object.assign(new PassThrough(),{stderr:new PassThrough(),terminated:false,close(){},signal(){this.terminated=true;}});
    channels.push(channel);ready(null,channel);
  }})} as unknown as Nodes;
  return{nodes,config,channels,options:(signal=new AbortController().signal)=>({nodes,nodeId:'n',child:'runtime-bundles',signal})};
}

test('concurrent bundle preparations share only the in-flight administrator operation and one cancellation does not cancel another',async()=>{
  const f=fixture(),abort=new AbortController(),a=ensureFixedAdminDirectory(f.options(abort.signal)),b=ensureFixedAdminDirectory(f.options());
  const cancelled=assert.rejects(a,{code:'CANCELLED'});await tick();assert.equal(f.channels.length,1);abort.abort();await cancelled;assert.equal(f.channels[0].terminated,false);
  f.channels[0].emit('close',0);await b;
  const again=ensureFixedAdminDirectory(f.options());await tick();assert.equal(f.channels.length,2,'success does not skip a later directory ownership check');f.channels[1].emit('close',0);await again;
});

test('all cancelled administrator borrowers cannot settle a replacement and configuration drift cannot return success',async()=>{
  const f=fixture(),abort=new AbortController(),a=ensureFixedAdminDirectory(f.options(abort.signal)),cancelled=assert.rejects(a,{code:'CANCELLED'});
  await tick();abort.abort();await cancelled;assert.equal(f.channels[0].terminated,true);
  const b=ensureFixedAdminDirectory(f.options()),changed=assert.rejects(b,{code:'NODE_CONFIG_CHANGED'});await tick();assert.equal(f.channels.length,2);
  f.channels[0].emit('close',0);f.config.remote_node='/home/dev/new-node';f.channels[1].emit('close',0);await changed;
});

test('private legacy group metadata is not an ownership rejection and new directories still receive the target UID and GID',()=>{
  assert.doesNotMatch(fixedAdminDirectoryScript,/\[ "\$child_gid" = "\$gid" \]/);
  assert.match(fixedAdminDirectoryScript,/\[ "\$child_uid" = "\$uid" \]/);
  assert.match(fixedAdminDirectoryScript,/\[ "\$child_mode" = 700 \]/);
  assert.match(fixedAdminDirectoryScript,/chown --dereference -- "\$uid:\$gid" \/proc\/self\/fd\/8/);
});
