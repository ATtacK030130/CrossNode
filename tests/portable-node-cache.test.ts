import {test} from 'node:test';import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {createHash}from'node:crypto';import {gzipSync}from'node:zlib';
import {downloadPortableNode,resolvePortableNodeRelease}from'../packages/coordinator/src/portable-node.ts';
function archive(){const elf=Buffer.alloc(96);Buffer.from([127,69,76,70,2,1]).copy(elf);elf.writeUInt16LE(62,18);const h=Buffer.alloc(512);h.write('node-v24.1.0-linux-x64/bin/node');h.write('0000700\0',100);h.write(elf.length.toString(8).padStart(11,'0')+'\0',124);h.fill(32,148,156);h[156]=48;const sum=h.reduce((a,b)=>a+b,0);h.write(sum.toString(8).padStart(6,'0')+'\0 ',148);return{elf,bytes:gzipSync(Buffer.concat([h,elf,Buffer.alloc(512-elf.length),Buffer.alloc(1024)]))};}
const fixture=archive();const release={version:'v24.1.0',architecture:'x64' as const,filename:'node-v24.1.0-linux-x64.tar.gz',sha256:createHash('sha256').update(fixture.bytes).digest('hex'),source:'https://nodejs.org/dist/v24.1.0/node-v24.1.0-linux-x64.tar.gz'};
async function directory(t:any){const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-portable-cache-'));t.after(async()=>{const resolved=await fs.realpath(root);assert.equal(path.dirname(resolved),await fs.realpath(os.tmpdir()));assert.ok(path.basename(resolved).startsWith('crossnode-portable-cache-'));await fs.rm(resolved,{recursive:true,force:true});});return root;}
test('persistent archive cache prevents repeated downloads and verifies corruption before reuse',async t=>{
 const cacheDirectory=await directory(t);let downloads=0;const fetcher=(async()=>{downloads++;return new Response(fixture.bytes)})as typeof fetch;
 const opts={cacheDirectory,fetch:fetcher,release};const first=await downloadPortableNode('x64',new AbortController().signal,undefined,opts);assert.ok(first.node_bytes.equals(fixture.elf));assert.equal(downloads,1);
 const second=await downloadPortableNode('x64',new AbortController().signal,undefined,opts);assert.equal(second.cache_hit,true);assert.equal(downloads,1);
 const stored=path.join(cacheDirectory,release.filename+'.'+release.sha256);await fs.writeFile(stored,'corrupt');
 const repaired=await downloadPortableNode('x64',new AbortController().signal,undefined,opts);assert.equal(repaired.cache_hit,false);assert.equal(downloads,2);assert.ok(repaired.bytes.equals(fixture.bytes));assert.equal((await fs.readdir(cacheDirectory)).some(n=>n.endsWith('.tmp')),false);
});
test('concurrent consumers share one download and cancelling one does not cancel the other',async t=>{
 const cacheDirectory=await directory(t);let downloads=0;let continueDownload!:()=>void;let started!:()=>void;const begin=new Promise<void>(r=>started=r);const gate=new Promise<void>(r=>continueDownload=r);
 const fetcher=(async()=>{downloads++;return new Response(new ReadableStream({async start(controller){controller.enqueue(fixture.bytes.subarray(0,20));started();await gate;controller.enqueue(fixture.bytes.subarray(20));controller.close();}}))})as typeof fetch;
 const a=new AbortController();const b=new AbortController();const opts={cacheDirectory,release,fetch:fetcher};const first=downloadPortableNode('x64',a.signal,undefined,opts);const rejected=assert.rejects(first);await begin;
 const second=downloadPortableNode('x64',b.signal,undefined,opts);await new Promise(r=>setImmediate(r));a.abort();continueDownload();await rejected;assert.ok((await second).node_bytes.equals(fixture.elf));assert.equal(downloads,1);
 assert.equal((await downloadPortableNode('x64',new AbortController().signal,undefined,opts)).cache_hit,true);
});
test('failed or cancelled downloads do not publish usable cache artifacts',async t=>{
 const cacheDirectory=await directory(t);const opts={cacheDirectory,release,fetch:(async()=>new Response(Buffer.from('corrupt data')))as typeof fetch};
 await assert.rejects(downloadPortableNode('x64',new AbortController().signal,undefined,opts),{code:'NODE_CHECKSUM_MISMATCH'});assert.deepEqual(await fs.readdir(cacheDirectory),[]);
 const aborted=new AbortController();aborted.abort();await assert.rejects(downloadPortableNode('x64',aborted.signal,undefined,opts));assert.deepEqual(await fs.readdir(cacheDirectory),[]);
});
test('saved official metadata remains usable offline without downloading an archive',async t=>{
 const cacheDirectory=await directory(t);const fetcher=(async()=>new Response(release.sha256+'  '+release.filename+'\n'))as typeof fetch;
 assert.deepEqual(await resolvePortableNodeRelease('x64',new AbortController().signal,undefined,{cacheDirectory,fetch:fetcher}),release);
 const receipt=path.join(cacheDirectory,'latest-linux-x64.json');const saved=JSON.parse(await fs.readFile(receipt,'utf8'));saved.checked_at=Date.now()-86400000;await fs.writeFile(receipt,JSON.stringify(saved));
 const phases:string[]=[];let attempted=false;const offline=(async()=>{attempted=true;throw Error('Offline')})as typeof fetch;
 assert.deepEqual(await resolvePortableNodeRelease('x64',new AbortController().signal,p=>phases.push(p.phase),{cacheDirectory,fetch:offline}),release);assert.ok(phases.includes('cached_metadata'));assert.equal(attempted,true);
});
test('cancelling the last active download cleans temporary data and a later request can retry',async t=>{
 const cacheDirectory=await directory(t);let began!:()=>void;const started=new Promise<void>(r=>began=r);let count=0;
 const fetcher=(async()=>{count++;return count===1?new Response(new ReadableStream({start(c){c.enqueue(fixture.bytes.subarray(0,10));began();}})):new Response(fixture.bytes);})as typeof fetch;
 const abort=new AbortController();const opts={cacheDirectory,release,fetch:fetcher};const first=downloadPortableNode('x64',abort.signal,undefined,opts);const rejected=assert.rejects(first);await started;abort.abort();await rejected;
 const next=await downloadPortableNode('x64',new AbortController().signal,undefined,opts);assert.ok(next.node_bytes.equals(fixture.elf));assert.equal(count,2);
 for(let i=0;i<50&&(await fs.readdir(cacheDirectory)).some(n=>n.endsWith('.tmp'));i++)await new Promise(r=>setTimeout(r,10));
 assert.equal((await fs.readdir(cacheDirectory)).some(n=>n.endsWith('.tmp')),false);
});
