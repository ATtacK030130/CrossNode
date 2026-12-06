import {test} from 'node:test';import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {remoteNodeDownloadScript,installNodeOnServer,resolveNodeReleaseOnServer} from '../packages/coordinator/src/remote-node-installer.ts';
import type {Nodes} from '../packages/coordinator/src/nodes.ts';
const release={version:'v24.1.0',architecture:'x64' as const,filename:'node-v24.1.0-linux-x64.tar.gz',sha256:'a'.repeat(64),source:'https://nodejs.org/dist/v24.1.0/node-v24.1.0-linux-x64.tar.gz'};
function harness(outputs:Array<{text:string,code?:number}>){const commands:string[]=[];const nodes={client(){return{exec(command:string,cb:(e:null,s:any)=>void){commands.push(command);const stream=new PassThrough() as any;stream.stderr=new PassThrough();stream.close=()=>{};const out=outputs.shift();cb(null,stream);queueMicrotask(()=>{stream.emit('data',Buffer.from(out?.text??''));stream.emit('close',out?.code??0);});}}}} as unknown as Nodes;return{nodes,commands};}
test('official download script pins URL/protocol and never pipes scripts into a shell',()=>{
 const script=remoteNodeDownloadScript(release,'/owned/runtime/.download');assert.match(script,/--proto '=https'/);assert.match(script,/--max-redirect=0/);assert.match(script,/sha256sum/);assert.doesNotMatch(script,/\|\s*(bash|sh)\b|--insecure|no-check-certificate|sudo|apt /);
 assert.throws(()=>remoteNodeDownloadScript({...release,source:'https://example.com/node.tar.gz'},'/owned/runtime/.download'));
 assert.throws(()=>remoteNodeDownloadScript({...release,version:'v24.1.0;echo bad'},'/owned/runtime/.download'));
});
test('server can resolve official metadata when desktop network is unavailable',async()=>{
 const h=harness([{text:release.sha256+'  '+release.filename+'\n'}]);
 const result=await resolveNodeReleaseOnServer({nodes:h.nodes,id:'fixture',architecture:'x64',username:'root',signal:new AbortController().signal});
 assert.deepEqual(result,release);assert.match(h.commands[0],/latest-v24\.x\/SHASUMS256\.txt/);assert.doesNotMatch(h.commands[0],/--insecure|rm |mkdir /);
});
test('remote install validates archive before extraction and publishes executable without overwrite',async()=>{
 const h=harness([{text:'downloaded'},{text:'verified'},{text:'b'.repeat(64)+'  /owned/node/bin/node\n'},{text:''}]);const phases:string[]=[];
 const result=await installNodeOnServer({nodes:h.nodes,id:'fixture',root:'/owned/runtime',release,username:'root',signal:new AbortController().signal,progress:p=>phases.push(p.phase)});
 assert.equal(result?.node_sha256,'b'.repeat(64));assert.deepEqual(phases,['remote_downloading','remote_verifying','remote_extracting']);
 assert.match(h.commands[1],/sha256sum -c/);assert.match(h.commands[2],/tar -xOzf/);assert.match(h.commands[2],/node-v24\.1\.0-linux-x64\/bin\/node/);assert.match(h.commands[2],/ln --/);assert.doesNotMatch(h.commands.join('\n'),/rm -rf/);
});
test('definite remote download failure permits local fallback; uncertain SSH command failure does not',async()=>{
 const h=harness([{text:'failed'},{text:''}]);assert.equal(await installNodeOnServer({nodes:h.nodes,id:'fixture',root:'/owned/runtime',release,username:'root',signal:new AbortController().signal}),null);assert.equal(h.commands.length,2);
 const broken=harness([{text:'',code:1},{text:''}]);await assert.rejects(installNodeOnServer({nodes:broken.nodes,id:'fixture',root:'/owned/runtime',release,username:'root',signal:new AbortController().signal}));assert.equal(broken.commands.length,2);
});
