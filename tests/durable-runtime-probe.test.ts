import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {durableLeaseDigest} from '../packages/agent-host/src/durable-runtime.ts';
import {probeRemoteRuntimeStopped} from '../packages/agent-host/src/runtime-recovery-probe.ts';

test('durable remote cleanup requires a private matching owner and all owned processes absent',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'durable-runtime-probe-'));await fs.chmod(root,0o700);
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const lease='b'.repeat(48),input={provider:'claude',runtime_directory:root};
  await fs.writeFile(path.join(root,'runtime-bootstrap.json'),JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,
    control_lease:lease,runtime_directory:root,command_file:path.join(root,'runtime-command-'+lease+'.json')}),{mode:0o600});
  const options={platform:'linux',uid:(await fs.stat(root)).uid,scan:async()=>false};
  assert.equal((await probeRemoteRuntimeStopped(input,options)).stopped,false,'absence of an owner is not a durable stop receipt');
  const ownerFile=path.join(root,'runtime-durable-owner.json');
  const owner={version:1,lease_sha256:durableLeaseDigest(lease),pid:123,state:'closed'};
  await fs.writeFile(ownerFile,JSON.stringify(owner),{mode:0o600});
  assert.equal((await probeRemoteRuntimeStopped(input,{...options,scan:async()=>true})).reason,'RUNTIME_STILL_RUNNING','a closed worker never hides a remaining provider or observer');
  assert.equal((await probeRemoteRuntimeStopped(input,options)).stopped,true);
  await fs.writeFile(ownerFile,JSON.stringify({...owner,lease_sha256:'c'.repeat(64)}));
  assert.equal((await probeRemoteRuntimeStopped(input,options)).stopped,false,'another lease never proves this worker stopped');
});
