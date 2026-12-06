import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Files} from '../packages/p0-host/src/files.ts';
import {Store} from '../packages/p0-host/src/store.ts';
import {hash} from '../packages/p0-host/src/hash.ts';
async function setup(t:TestContext) {
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-parent-create-'));
 const root=path.join(base,'project');await fs.mkdir(root);const files=await Files.open(root),store=new Store(path.join(base,'store.sqlite'));
 t.after(async()=>{store.close();const real=await fs.realpath(base);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert.ok(path.basename(real).startsWith('crossnode-parent-create-'));await fs.rm(real,{recursive:true});});
 return {root,base,files,store};
}
test('preview is read-only and authorized apply creates nested parents with file restore intact',async t=>{
 const f=await setup(t);const prepared=await f.files.prepare([{path:'new/deep/a.txt',expected_hash:null,content:'hello'}]);
 await assert.rejects(fs.stat(path.join(f.root,'new')),{code:'ENOENT'});
 const op=f.store.create('fixture','changes_apply','create',{}).operation;
 await f.files.apply(prepared,op.id,f.store);
 assert.equal(await fs.readFile(path.join(f.root,'new/deep/a.txt'),'utf8'),'hello');
 assert.equal(f.store.changes(op.id)[0].status,'applied');
 await f.files.replace('new/deep/a.txt',hash(Buffer.from('hello')),null);
 await assert.rejects(fs.stat(path.join(f.root,'new/deep/a.txt')),{code:'ENOENT'});
 assert.equal((await fs.stat(path.join(f.root,'new/deep'))).isDirectory(),true,'restore only restores files, not directory ownership');
});
test('missing parents do not weaken path exclusions, existing-file hashes or directory validation',async t=>{
 const f=await setup(t);
 for(const name of ['../escape/a.txt','new/.ssh/a.txt','new/.env/a.txt'])await assert.rejects(f.files.prepare([{path:name,expected_hash:null,content:'x'}]),{code:'SCOPE_DENIED'});
 await fs.writeFile(path.join(f.root,'occupied'),'x');
 await assert.rejects(f.files.prepare([{path:'occupied/a.txt',expected_hash:null,content:'x'}]),{code:'PATH_UNSUPPORTED'});
 await assert.rejects(f.files.replace('missing/a.txt',hash(Buffer.from('old')),Buffer.from('new')),{code:'VERSION_CONFLICT'});
 await assert.rejects(fs.stat(path.join(f.root,'missing')),{code:'ENOENT'});
});
test('junction or symbolic-link parents are rejected both during preview and after preview',async t=>{
 const f=await setup(t);const outside=path.join(f.base,'outside');await fs.mkdir(outside);
 const prepared=await f.files.prepare([{path:'new/a.txt',expected_hash:null,content:'x'}]);
 await fs.symlink(outside,path.join(f.root,'new'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.files.prepare([{path:'new/a.txt',expected_hash:null,content:'x'}]),{code:'PATH_UNSUPPORTED'});
 const op=f.store.create('fixture','changes_apply','link',{}).operation;
 await assert.rejects(f.files.apply(prepared,op.id,f.store),{code:'PATH_UNSUPPORTED'});
 assert.deepEqual(await fs.readdir(outside),[]);
});
test('failed creation removes only its own empty directories and preserves existing parents',async t=>{
 const f=await setup(t);await fs.mkdir(path.join(f.root,'existing'));
 const read=f.files.readBytes.bind(f.files);let count=0;
 t.mock.method(f.files,'readBytes',async(input:string)=>{if(++count===2)throw Object.assign(Error('Injected write-time conflict'),{code:'VERSION_CONFLICT'});return read(input);});
 await assert.rejects(f.files.replace('existing/new/deep/a.txt',null,Buffer.from('x')),{code:'VERSION_CONFLICT'});
 assert.deepEqual(await fs.readdir(path.join(f.root,'existing')),[]);
});
test('failed creation retains another writer file and never recursively cleans directories',async t=>{
 const f=await setup(t);const read=f.files.readBytes.bind(f.files);let count=0;
 t.mock.method(f.files,'readBytes',async(input:string)=>{if(++count===2)await fs.writeFile(path.join(f.root,'new/deep/other.txt'),'owned by someone else');if(count===2)throw Object.assign(Error('Injected conflict'),{code:'VERSION_CONFLICT'});return read(input);});
 await assert.rejects(f.files.replace('new/deep/a.txt',null,Buffer.from('x')),{code:'VERSION_CONFLICT'});
 assert.equal(await fs.readFile(path.join(f.root,'new/deep/other.txt'),'utf8'),'owned by someone else');
 assert.deepEqual(await fs.readdir(path.join(f.root,'new/deep')),['other.txt']);
});
