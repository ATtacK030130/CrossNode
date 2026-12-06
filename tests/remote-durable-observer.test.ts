import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {remoteDurableObserverScript} from '../packages/coordinator/src/remote-durable-observer.ts';

test('one observer process publishes its private endpoint and imports the old argv protocol without consuming stdin',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-observer-bind-'));await fs.chmod(root,0o700);
  t.after(async()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('crossnode-observer-bind-'));await fs.rm(root,{recursive:true});});
  const lease='c'.repeat(48),digest=createHash('sha256').update(lease).digest('hex');
  const bootstrap=path.join(root,'runtime-bootstrap.json'),endpoint=path.join(root,'runtime-endpoint-'+digest.slice(0,32)+'.json');
  await fs.writeFile(bootstrap,JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,runtime_directory:root,control_lease:lease}),{mode:0o600});
  const runner=path.join(root,'old-runner.mjs');
  await fs.writeFile(runner,`import fs from 'node:fs';
if(process.argv[2]!=='--observe')throw Error('Only the original observer protocol is supported');
console.log(JSON.stringify({legacy_observer:true,args:process.argv.slice(2),endpoint:JSON.parse(fs.readFileSync(${JSON.stringify(endpoint)},'utf8'))}));
process.stdin.once('end',()=>process.exit(0));process.stdin.resume();`);
  // Windows does not expose POSIX uid/mode. Keep actual files/rename/import,
  // adapting only those platform-specific ownership facts for this fixture.
  const shim=path.join(root,'platform.cjs');await fs.writeFile(shim,`if(process.platform==='win32'){process.getuid=()=>0;const fs=require('fs'),stat=fs.lstatSync;fs.lstatSync=(...a)=>{const s=stat(...a);s.uid=0;s.mode=s.isDirectory()?0o40700:0o100600;return s;};}`);
  const record={runtime_directory:root,lease_sha256:digest,runner,seq:0,offset:0,endpoint:'http://127.0.0.1:24351'};
  const run=async(q:typeof record,leaveOpen=false)=>{
    const child=spawn(process.execPath,['-r',shim,'-e',remoteDurableObserverScript,Buffer.from(JSON.stringify(q)).toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='',closed=false;child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
    const done=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',code=>{closed=true;resolve(code);});});
    const timer=setTimeout(()=>child.kill(),5000);
    try{
      if(leaveOpen){for(let i=0;i<200&&!stdout.includes('legacy_observer');i++)await delay(10);assert.ok(stdout.includes('legacy_observer'),stderr);assert.equal(closed,false,'reader stdin must stay alive after endpoint publication');child.stdin.end();}
      const code=await done;return{code,stdout,stderr};
    }finally{clearTimeout(timer);if(!closed)child.kill();await done;}
  };
  const valid=await run(record,true);assert.equal(valid.code,0,valid.stderr);
  const frames=valid.stdout.trim().split('\n').map(x=>JSON.parse(x));
  assert.deepEqual(frames[0],{durable_observer_bound:1,lease_sha256:digest});
  assert.deepEqual(frames[1].args,['--observe',bootstrap,digest,'0','0']);
  assert.deepEqual(frames[1].endpoint,{endpoint:record.endpoint});
  assert.equal(valid.stdout.includes(lease),false);
  for(const invalid of [{...record,lease_sha256:'b'.repeat(64)}, {...record,endpoint:'https://example.org'}, {...record,seq:1}]){
    const result=await run(invalid);assert.equal(result.code,1);assert.equal(result.stdout,'');assert.doesNotMatch(result.stderr,/legacy_observer|PRIVATE/);
    assert.deepEqual(JSON.parse(await fs.readFile(endpoint,'utf8')),{endpoint:record.endpoint});
  }
  const failed=await run({...record,runner:path.join(root,'missing.mjs')});assert.equal(failed.code,1);
  assert.deepEqual(failed.stdout.trim().split('\n').map(x=>JSON.parse(x)),[{durable_observer_bound:1,lease_sha256:digest}]);
  assert.equal(failed.stderr,'Error: Durable observer reader failed\n');
  assert.equal((await fs.readdir(root)).some(n=>n.endsWith('.tmp')),false);
});
