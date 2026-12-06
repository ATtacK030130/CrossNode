import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {SessionImageOutputs} from '../packages/coordinator/src/session-image-output.ts';
import {Artifacts} from '../packages/coordinator/src/artifacts.ts';
import type {Host} from '../packages/p0-host/src/host.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';
import type {AssistantOutputImage} from '../packages/contracts/src/assistant-output.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBdUAAAAASUVORK5CYII=','base64');
async function fixture(t:import('node:test').TestContext){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-output-test-'));
  const db=new DatabaseSync(':memory:');
  t.after(async()=>{db.close();await fs.rm(directory,{recursive:true,force:true});});
  const host={config:{state_dir:path.join(directory,'state'),workspace:{id:'project'}}} as Host;
  const artifacts=new Artifacts(db),updates:AssistantOutputImage[]=[];
  let onUpdate: ((image:AssistantOutputImage)=>void) | undefined;
  const abort=new AbortController();
  const receiver=new SessionImageOutputs({host,artifacts,nodes:{} as Nodes,nodeId:'local',directory,signal:abort.signal,
    publish:image=>{updates.push(image);onUpdate?.(image);}});
  const filename='crossnode-output-'+ '1'.repeat(32)+'.png';
  await fs.writeFile(path.join(directory,filename),png);
  const source={filename,mime_type:'image/png',bytes:png.length,sha256:'sha256:'+createHash('sha256').update(png).digest('hex')};
  return {directory,host,artifacts,updates,abort,receiver,source,db,
    waitFor:(predicate:(image:AssistantOutputImage)=>boolean)=>new Promise<void>(resolve=>{onUpdate=image=>{if(predicate(image))resolve();};})};
}
test('generated output is stored once and survives without base64 in events',async t=>{
  const f=await fixture(t);
  f.receiver.accept({id:'image',status:'generating'});
  assert.equal(f.updates[0].status,'generating');
  f.receiver.accept({id:'image',status:'completed',source:f.source});
  f.receiver.accept({id:'image',status:'completed',source:f.source});
  await f.receiver.finish('completed');
  const image=f.updates.at(-1)!;
  assert.equal(image.status,'completed');
  assert.match(image.asset!.asset_url,/^\/api\/v1\/attachments\/artifact_[a-f0-9-]+\?project_id=project$/);
  assert.deepEqual((await f.artifacts.readBytes(f.host,image.asset!.artifact_id)).bytes,png);
  assert.equal(f.artifacts.list('project').length,1);
  assert.doesNotMatch(JSON.stringify(f.updates),/image_base64|data:image|iVBOR/);
  await assert.rejects(fs.stat(path.join(f.directory,f.source.filename)),{code:'ENOENT'});
});
test('hash mismatch creates no artifact and does not break remaining messages',async t=>{
  const f=await fixture(t);
  f.receiver.accept({id:'bad',status:'completed',source:{...f.source,sha256:'sha256:'+'0'.repeat(64)}});
  await f.receiver.finish('completed');
  assert.equal(f.updates.at(-1)?.status,'unavailable');
  assert.equal(f.artifacts.list('project').length,0);
  assert.deepEqual(await fs.readdir(path.join(f.host.config.state_dir,'artifacts')),[]);
});
test('path traversal and non-raster sidecars cannot enter the image store',async t=>{
  const f=await fixture(t);
  f.receiver.accept({id:'escape',status:'completed',source:{...f.source,filename:'../secret.png'}});
  assert.equal(f.updates.length,0);
  const html=Buffer.from('<html>This is not an image</html>');
  await fs.writeFile(path.join(f.directory,f.source.filename),html);
  f.receiver.accept({id:'html',status:'completed',source:{...f.source,bytes:html.length,sha256:'sha256:'+createHash('sha256').update(html).digest('hex')}});
  await f.receiver.finish('completed');
  assert.equal(f.updates.at(-1)?.status,'unavailable');
  assert.equal(f.artifacts.list('project').length,0);
});
test('cancel and generation failure settle cards without fabricating successful images',async t=>{
  const f=await fixture(t);
  f.receiver.accept({id:'pending',status:'generating'});
  f.receiver.accept({id:'failed',status:'failed',error:{code:'NATIVE_FAILURE',message:'Generation failed'}});
  f.receiver.accept({id:'cancel',status:'completed',source:f.source});
  f.abort.abort();
  await f.receiver.finish('cancelled');
  const latest=new Map(f.updates.map(x=>[x.id,x]));
  assert.equal(latest.get('pending')?.status,'cancelled');
  assert.equal(latest.get('cancel')?.status,'cancelled');
  assert.equal(latest.get('failed')?.status,'failed');
  assert.equal(f.artifacts.list('project').length,0);
});
test('a verified preview remains available when the image is interrupted',async t=>{
  const f=await fixture(t);
  const ready=f.waitFor(image=>!!image.preview);
  f.receiver.accept({id:'partial',status:'generating',source:f.source,preview:true});
  await ready;
  await f.receiver.finish('failed');
  const image=f.updates.at(-1)!;
  assert.equal(image.status,'failed');
  assert.ok(image.preview);
  assert.equal(image.asset,undefined);
});
