import assert from 'node:assert/strict';
import {test} from 'node:test';
import {testPng,testPngFrame} from './fixtures/png.ts';
import {packTurnImages,readImageManifest,TurnImageCache} from '../packages/agent-host/src/turn-image-cache.ts';

const lease='c'.repeat(48);
const image=(n:number)=>{
 const {offset_ms,actual_offset_ms,...data}=testPngFrame(testPng(n));
 return data;
};
const wire=(images:unknown[])=>({id:'two',input:{provider:'claude',dsh_lease_id:lease,resume:'original',image_refs:true,images}});
const fixture=()=>{
 const a=image(1024),b=image(1200),cache=new TurnImageCache(lease);
 const sent=packTurnImages([a]);
 const ack=cache.finish('original',[a]);
 const known=readImageManifest(ack,sent.keys);
 assert.ok(known);
 return {a,b,cache,known};
};

test('only missing images cross the wire, expanded order and original claim bytes are exact',()=>{
 const {a,b,cache,known}=fixture(),images=[a,b,b,a];
 const packed=packTurnImages(images,known.keys),body=wire(packed.wire);
 const raw=JSON.stringify(body);
 assert.equal(packed.references,3);
 assert.equal(packed.saved,Buffer.byteLength(JSON.stringify(images))-Buffer.byteLength(JSON.stringify(packed.wire)));
 assert.deepEqual(packed.wire.map(x=>'image_base64' in x),[false,true,false,false]);
 assert.deepEqual(cache.expand(body),wire(images));
 assert.equal(JSON.stringify(body),raw);
 assert.deepEqual(cache.finish('original',[]),{session:'original'});
 assert.deepEqual(readImageManifest({session:'original'},[],known),known);
 assert.equal(readImageManifest({session:'original',indices:[999]},packed.keys),undefined);
 assert.equal(cache.finish(undefined,[]),undefined);
 assert.throws(()=>cache.expand(body));
});

test('a missing reference, lease change, changed image, fork or wrong native session cannot reuse prior pixels',()=>{
 const {a,cache,known}=fixture();
 const msg=wire(packTurnImages([a],known.keys).wire);
 for (const patch of [{resume:'another'},{dsh_lease_id:'x'},{fork:{}},{resume:undefined}])
   assert.throws(()=>cache.expand({...msg,input:{...msg.input,...patch}}));
 for (const patch of [{bytes:a.bytes-1},{mime_type:'image/webp'},{sha256:'sha256:'+'1'.repeat(64)},{image_base64:a.image_base64}])
   assert.throws(()=>cache.expand(wire([{...msg.input.images[0] as object,...patch}])));
 assert.throws(()=>new TurnImageCache(lease).expand(msg));
 assert.throws(()=>cache.expand(wire([{...a,image_base64:'corrupt'}])));
 assert.throws(()=>cache.expand(wire(Array(1501).fill(msg.input.images[0]))));
 assert.throws(()=>cache.expand({input:{...msg.input,provider:'minimax',images:Array(21).fill(msg.input.images[0])}}));
});

test('retention is bounded by count and encoded size, not input order or provider limits',()=>{
 const {cache}=fixture();
 const many=Array.from({length:40},(_,i)=>image(800+i));
 assert.equal(cache.finish('original',many)?.indices?.length,32);
 const large=[image(7*1024*1024),image(7*1024*1024+1),image(800)];
 assert.deepEqual(cache.finish('original',large)?.indices,[0,2]);
 assert.equal(cache.finish('other',[]),undefined);
});