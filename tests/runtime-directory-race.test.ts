import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {SFTPWrapper} from 'ssh2';
import {ensureRemoteDirectory} from '../packages/coordinator/src/onboarding-remote.ts';

test('concurrent mkdir winner is rechecked without claiming ownership of its creation',async()=>{
 let exists=false,owned=0;
 const sftp=Object.assign(new EventEmitter(),{
  lstat(_p:string,cb:Function){queueMicrotask(()=>cb(exists?null:{code:2},exists?{mode:0o40700}:undefined));},
  mkdir(_p:string,_o:unknown,cb:Function){exists=true;queueMicrotask(()=>cb({code:4}));},
 }) as unknown as SFTPWrapper;
 await ensureRemoteDirectory(sftp,'/cache',new AbortController().signal,async()=>{owned++;});
 assert.equal(owned,0);
});

test('failed mkdir cannot accept a symlink or hide an unresolved creation error',async()=>{
 for(const mode of [0o120777,null]) {
  let attempted=false;const original=Object.assign(new Error('denied'),{code:4});
  const sftp=Object.assign(new EventEmitter(),{
   lstat(_p:string,cb:Function){queueMicrotask(()=>cb(attempted&&mode?null:{code:2},attempted&&mode?{mode}:undefined));},
   mkdir(_p:string,_o:unknown,cb:Function){attempted=true;queueMicrotask(()=>cb(original));},
  }) as unknown as SFTPWrapper;
  await assert.rejects(ensureRemoteDirectory(sftp,'/cache',new AbortController().signal),mode?{code:'UNSAFE_REMOTE_PATH'}:original);
 }
});
