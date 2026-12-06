import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import * as fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { brotliCompressSync } from 'node:zlib';
import { AgentAccounts, compressedAccountRunner } from '../packages/coordinator/src/agent-account.ts';
import { projectClaudeAccount, readClaudeAccount, unavailableClaudeAccount } from '../packages/agent-host/src/claude-account.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';

const account=(email='one@example.invalid',subscription='pro')=>projectClaudeAccount({loggedIn:true,authMethod:'claude.ai',email,subscriptionType:subscription},0,process.env);
test('compressed account transport preserves stdin module/arguments and refuses altered source before execution',async()=>{
  const source=`import {createRequire} from 'node:module';const require=createRequire(import.meta.url);
console.log(JSON.stringify({args:process.argv.slice(2),module:require('node:path').sep.length>0}));`+'\n// fixture padding'.repeat(5000);
  const packed=compressedAccountRunner(source);
  assert.ok(packed.payload.length<Buffer.byteLength(source)/10);
  const run=(payload:Buffer)=>new Promise<{code:number|null;stdout:string}>(resolve=>{
    const child=spawn(process.execPath,['--input-type=module','--eval',packed.bootstrap,'--','--profile-base64','test','--account'],{stdio:['pipe','pipe','pipe']});
    let stdout='';child.stdout.on('data',b=>stdout+=b);child.stderr.resume();
    child.once('close',code=>resolve({code,stdout}));child.stdin.end(payload);
  });
  const valid=await run(packed.payload);assert.equal(valid.code,0);
  assert.deepEqual(JSON.parse(valid.stdout),{args:['--profile-base64','test','--account'],module:true});
  const changed=await run(brotliCompressSync(Buffer.from(source.replace('module:','changed:'))));
  assert.equal(changed.code,1);assert.equal(changed.stdout,'');
  const invalid=await run(Buffer.from('invalid compressed data'));
  assert.equal(invalid.code,1);assert.equal(invalid.stdout,'');
});
test('account projection allows only public requested fields and clears logout/API subscription',()=>{
  const result=projectClaudeAccount({loggedIn:true,authMethod:'claude.ai',email:'one@example.invalid',subscriptionType:'ultra',accessToken:'SECRET',organization:'PRIVATE'},0,process.env);
  assert.equal(result.subscription,'ultra');assert.equal(JSON.stringify(result).includes('SECRET'),false);assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
  const out=projectClaudeAccount({loggedIn:false,authMethod:'none',email:'old@example.invalid',subscriptionType:'max'},1,process.env);
  assert.equal(out.status,'unauthenticated');assert.equal(out.email,null);assert.equal(out.subscription,null);
  const api=projectClaudeAccount({loggedIn:true,authMethod:'api_key',email:'old@example.invalid',subscriptionType:'max'},0,process.env);
  assert.equal(api.email,null);assert.equal(api.subscription,null);
  assert.equal(projectClaudeAccount({loggedIn:true,authMethod:'claude.ai'},1,process.env).status,'unavailable');
  assert.equal(projectClaudeAccount({loggedIn:true,authMethod:'claude.ai',configDirectory:path.join(os.tmpdir(),'wrong-account')},0,process.env).status,'unavailable');
});

test('cache shares concurrent reads, forces same-path account switch, and removes old data after logout',async()=>{
  const cache=new AgentAccounts();let calls=0;let result=account();const reader=async()=>{calls++;await Promise.resolve();return result;};
  const [a,b]=await Promise.all([cache.read('p','scope',()=> 'scope',reader),cache.read('p','scope',()=> 'scope',reader,true)]);
  assert.equal(calls,1);assert.deepEqual(a,b);
  result=account('two@example.invalid','max');
  assert.equal((await cache.read('p','scope',()=> 'scope',reader)).email,'one@example.invalid');
  assert.equal((await cache.read('p','scope',()=> 'scope',reader,true)).email,'two@example.invalid');
  result=projectClaudeAccount({loggedIn:false,authMethod:'none'},1,process.env);
  const loggedOut=await cache.read('p','scope',()=> 'scope',reader,true);
  assert.equal(loggedOut.email,null);assert.equal(loggedOut.subscription,null);assert.equal(loggedOut.stale,false);
});

test('failure retains explicitly stale data only in same identity; late response cannot contaminate new identity',async()=>{
  const cache=new AgentAccounts();let key='old';await cache.read('p',key,()=>key,async()=>account());
  const failed=await cache.read('p',key,()=>key,async()=>unavailableClaudeAccount('ACCOUNT_READ_FAILED'),true);
  assert.equal(failed.stale,true);assert.equal(failed.status,'unavailable');assert.equal(failed.email,'one@example.invalid');
  let release!:(value:ReturnType<typeof account>)=>void;
  const old=cache.read('p',key,()=>key,()=>new Promise(resolve=>{release=resolve;}),true);
  await Promise.resolve();key='new';
  const fresh=await cache.read('p',key,()=>key,async()=>account('new@example.invalid'));
  release(account('late@example.invalid'));
  assert.equal((await old).reason,'ACCOUNT_SCOPE_CHANGED');assert.equal((await old).email,null);
  assert.equal(fresh.email,'new@example.invalid');
  key='different';
  assert.equal((await cache.read('p',key,()=>key,async()=>unavailableClaudeAccount('ACCOUNT_READ_FAILED'))).email,null);
});

test('native reader calls only auth status and rereads externally changed credentials without touching session state',async(t)=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-account-test-'));
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(directory)),await fs.realpath(os.tmpdir()));await fs.rm(directory,{recursive:true});});
  const cli=path.join(directory,'cli.mjs'),data=path.join(directory,'account.json'),log=path.join(directory,'calls.jsonl');
  await fs.writeFile(cli,`import fs from 'node:fs';const args=process.argv.slice(2);if(args.join(' ')!=='auth status')throw Error('Forbidden model/session call');fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');const a=JSON.parse(fs.readFileSync(${JSON.stringify(data)},'utf8'));console.log(JSON.stringify(a));process.exitCode=a.loggedIn?0:1;`);
  const profile=agentProfileSchema.parse({id:'account-fixture',name:'Fixture',provider:'claude',node_id:'local',executable:process.execPath,executable_args:[cli]});
  await fs.writeFile(data,JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'a@example.invalid',subscriptionType:'pro'}));
  assert.equal((await readClaudeAccount(profile)).email,'a@example.invalid');
  await fs.writeFile(data,JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'b@example.invalid',subscriptionType:'max'}));
  const second=await readClaudeAccount(profile);assert.equal(second.email,'b@example.invalid');assert.equal(second.subscription,'max');
  await fs.writeFile(data,JSON.stringify({loggedIn:false,authMethod:'none'}));
  assert.equal((await readClaudeAccount(profile)).status,'unauthenticated');
  assert.equal((await fs.readFile(log,'utf8')).trim().split('\n').length,3);
});
