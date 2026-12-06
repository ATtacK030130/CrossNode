import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {remoteDurableConfigScript} from '../packages/coordinator/src/remote-durable-config.ts';

test('private durable configurations publish atomically as execution user and reject unrelated paths or leases',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'crossnode-durable-config-'));
  t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('crossnode-durable-config-'));fs.rmSync(root,{recursive:true});});
  const lease='b'.repeat(48),leaseHash=crypto.createHash('sha256').update(lease).digest('hex');
  const record={runtime_directory:root,lease_sha256:leaseHash};
  const bootstrap={protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:root};
  let unsafe=false,failWrite=false;
  const io={...fs,lstatSync:(file:string)=>{
    const real=fs.lstatSync(file);return file===root?{...real,isDirectory:()=>true,isSymbolicLink:()=>false,uid:unsafe?2:1,mode:0o40700}:real;
  },readFileSync:(file:any,...args:any[])=>file===0?input:(fs.readFileSync as any)(file,...args),
    writeFileSync:(file:any,...args:any[])=>{if(failWrite)throw Error('Fixture write failed');return (fs.writeFileSync as any)(file,...args);}};
  let input='';const execute=(name:string,value:unknown)=>{
    input=JSON.stringify({name,value});const output:string[]=[];
    vm.runInNewContext(remoteDurableConfigScript,{require:(name:string)=>name==='fs'?io:name==='path'?path:crypto,Buffer,
      process:{argv:['node',Buffer.from(JSON.stringify(record)).toString('base64')],getuid:()=>1},console:{log:(line:string)=>output.push(line)}});
    assert.deepEqual(output,['{"published":true}']);
  };
  execute('runtime-bootstrap.json',bootstrap);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'runtime-bootstrap.json'),'utf8')),bootstrap);
  const endpoint='runtime-endpoint-'+leaseHash.slice(0,32)+'.json';
  execute(endpoint,{endpoint:'http://127.0.0.1:3456'});
  execute(endpoint,{endpoint:'http://127.0.0.1:4567'});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,endpoint),'utf8')),{endpoint:'http://127.0.0.1:4567'});
  assert.throws(()=>execute('../escape',{endpoint:'http://127.0.0.1:3456'}),/Invalid durable configuration/);
  assert.throws(()=>execute(endpoint,{endpoint:'https://example.com'}),/Invalid durable configuration/);
  assert.throws(()=>execute(endpoint,{endpoint:'http://127.0.0.1:65536'}),/Invalid durable configuration/);
  assert.throws(()=>execute('runtime-bootstrap.json',{...bootstrap,control_lease:'c'.repeat(48)}),/Invalid durable bootstrap/);
  unsafe=true;assert.throws(()=>execute(endpoint,{endpoint:'http://127.0.0.1:1234'}),/Invalid durable directory/);unsafe=false;
  failWrite=true;assert.throws(()=>execute(endpoint,{endpoint:'http://127.0.0.1:1234'}),/Fixture write failed/);
  assert.deepEqual(fs.readdirSync(root).sort(),['runtime-bootstrap.json',endpoint].sort());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,endpoint),'utf8')),{endpoint:'http://127.0.0.1:4567'},'failed staging preserves the previous endpoint');
});
