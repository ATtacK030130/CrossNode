import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {forkClaudeSession} from '../packages/agent-host/src/claude-fork.ts';
import {ClaudeForkStore,CLAUDE_FORK_STORE_SDK_VERSION} from '../packages/agent-host/src/claude-fork-store.ts';

async function fixture(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-fork-store-')),project=path.join(root,'projects','-fixture');
  await fs.mkdir(project,{recursive:true});const native=randomUUID(),ids=Array.from({length:12},()=>randomUUID());
  t.after(async()=>{assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));assert.ok(path.basename(root).startsWith('crossnode-fork-store-'));await fs.rm(root,{recursive:true,force:true});});
  const entry=(index:number,type:string,content:unknown,parent:string|null=index?ids[index-1]:null)=>({type,uuid:ids[index],parentUuid:parent,sessionId:native,cwd:root,isSidechain:false,
    timestamp:new Date(1700000000000+index).toISOString(),message:{role:type==='user'?'user':'assistant',content}});
  const rows:any[]=[entry(0,'user','first input'),entry(1,'assistant',[{type:'tool_use',id:'tool-1',name:'read',input:{}}]),
    entry(2,'user',[{type:'tool_result',tool_use_id:'tool-1',content:'complete tool output'}]),entry(3,'assistant','final answer'),
    {...entry(4,'system',undefined),subtype:'informational'},entry(5,'user','replace this input'),entry(6,'assistant','excluded answer')];
  rows[1].message.id='assistant-parts-1';
  rows.push({type:'atis-latch',sessionId:native,atis:'verified'},{type:'tools-used',sessionId:native,tools:['read']},
    {type:'content-replacement',sessionId:native,replacements:[{messageUuid:ids[0],fixture:'replacement-metadata'}]},
    {type:'relocated',sessionId:native,relocatedCwd:'/different/original/cwd'});
  const source=path.join(project,native+'.jsonl');
  return {root,project,native,ids,entry,rows,source,env:{...process.env,CLAUDE_CONFIG_DIR:root}};
}
function normalize(rows:any[],child:string,sourceRows:any[]){
  const ids=new Map(rows.filter(row=>typeof row.uuid==='string').map((row,index)=>[row.uuid,'generated-'+index]));
  ids.set(child,'fork-session');
  const timestamps=new Set(sourceRows.map(row=>row.timestamp));
  const visit=(value:any,key?:string):any=>{
    if(typeof value==='string')return key==='timestamp'&&!timestamps.has(value)?'fork-created-time':ids.get(value)??value;
    if(Array.isArray(value))return value.map(item=>visit(item));
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([name,item])=>[name,visit(item,name)]));
    return value;
  };
  return visit(rows);
}
async function defaultSdkFork(native:string,predecessor:string,env:NodeJS.ProcessEnv){
  const sdk=pathToFileURL(path.resolve('node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs')).href;
  return new Promise<string>((resolve,reject)=>{
    execFile(process.execPath,['--input-type=module','-e',
      'const {forkSession}=await import(process.argv[1]);console.log(JSON.stringify(await forkSession(process.argv[2],{upToMessageId:process.argv[3]})));',sdk,native,predecessor],
      {env,windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:8192},(error,stdout)=>error?reject(error):resolve(JSON.parse(stdout).sessionId));
  });
}

for(const mode of ['system-before','after-tools','old-compact-branch','preserved-compact','sidecar-title'] as const)
test('official SessionStore fork matches every default SDK entry and metadata: '+mode,async t=>{
  const f=await fixture(t);
  if(mode==='old-compact-branch'){
    f.rows.splice(4,0,{...f.entry(7,'assistant','unrelated branch',null)});
    f.rows.push({type:'progress',padding:'x'.repeat(6*1024*1024)},
      {...f.entry(8,'system',undefined,null),subtype:'compact_boundary'},f.entry(9,'user','later compact summary',f.ids[8]),f.entry(10,'assistant','later compact answer',f.ids[9]));
  }
  if(mode==='preserved-compact'){
    const compact={...f.entry(7,'system',undefined,null),subtype:'compact_boundary',compactMetadata:{preservedSegment:{headUuid:f.ids[1],tailUuid:f.ids[3],anchorUuid:f.ids[7]}}};
    f.rows.splice(4,0,compact);f.rows[5].parentUuid=f.ids[7];
  }
  if(mode==='sidecar-title'){
    await fs.mkdir(path.join(f.project,f.native));
    await fs.writeFile(path.join(f.project,f.native,'custom-title.json'),JSON.stringify({customTitle:'Saved native title'}));
  }
  await fs.writeFile(f.source,f.rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const original=await fs.readFile(f.source);
  const old=await defaultSdkFork(f.native,f.ids[4],f.env);
  const next=await forkClaudeSession({source_native_session_id:f.native,before_message_id:mode==='after-tools'?f.ids[0]:f.ids[5],...(mode==='after-tools'?{boundary:'after' as const}:{})},f.env);
  assert.ok(next&&next!==old&&next!==f.native);
  const read=async(id:string)=>(await fs.readFile(path.join(f.project,id+'.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(normalize(await read(next),next,f.rows),normalize(await read(old),old,f.rows));
  assert.ok((await fs.readFile(f.source)).equals(original));
});

test('streaming store parses once, publishes exclusively, and preserves pre-existing candidates',async t=>{
  const f=await fixture(t);await fs.writeFile(f.source,f.rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const old=process.env.CLAUDE_CONFIG_DIR;process.env.CLAUDE_CONFIG_DIR=f.root;
  t.after(()=>{if(old===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=old;});
  const controller=new AbortController(),store=await ClaudeForkStore.open(f.native,controller.signal,()=>{});t.after(()=>store.close());
  const key={projectKey:'fixture',sessionId:f.native};
  const one=await store.load(key),two=await store.load(key);assert.equal(one,two);assert.equal(store.sourceReads,1);
  const candidate=randomUUID(),existing=path.join(f.project,candidate+'.jsonl');await fs.writeFile(existing,'original partial candidate');
  await assert.rejects(store.append({projectKey:'fixture',sessionId:candidate},f.rows),{code:'EEXIST'});
  assert.equal(await fs.readFile(existing,'utf8'),'original partial candidate');
  assert.ok(!(await fs.readdir(f.project)).some(name=>name.endsWith('.tmp')));
  await assert.rejects(store.append(key,f.rows),{code:'NATIVE_FORK_UNAVAILABLE'});
});

test('cancel during real writes removes only its unpublished temporary file',async t=>{
  const f=await fixture(t);await fs.writeFile(f.source,f.rows.map(row=>JSON.stringify(row)).join('\n')+'\n');const original=await fs.readFile(f.source);
  const old=process.env.CLAUDE_CONFIG_DIR;process.env.CLAUDE_CONFIG_DIR=f.root;
  t.after(()=>{if(old===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=old;});
  const abort=new AbortController(),target=randomUUID();
  const store=await ClaudeForkStore.open(f.native,abort.signal,value=>{if((value.written_bytes??0)>0)abort.abort();});t.after(()=>store.close());
  await assert.rejects(store.append({projectKey:'fixture',sessionId:target},Array.from({length:4},()=>({type:'assistant',padding:'x'.repeat(300000)}))));
  assert.ok((await fs.readFile(f.source)).equals(original));
  assert.deepEqual(await fs.readdir(f.project),[f.native+'.jsonl']);
});

test('cancel during the source stream leaves the original history untouched',async t=>{
  const f=await fixture(t);f.rows.push({type:'progress',padding:'x'.repeat(2*1024*1024)});
  await fs.writeFile(f.source,f.rows.map(row=>JSON.stringify(row)).join('\n')+'\n');const original=await fs.readFile(f.source);
  const old=process.env.CLAUDE_CONFIG_DIR;process.env.CLAUDE_CONFIG_DIR=f.root;
  t.after(()=>{if(old===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=old;});
  const abort=new AbortController(),store=await ClaudeForkStore.open(f.native,abort.signal,value=>{if((value.read_bytes??0)>0)abort.abort();});t.after(()=>store.close());
  await assert.rejects(store.load({projectKey:'fixture',sessionId:f.native}));
  assert.ok((await fs.readFile(f.source)).equals(original));assert.deepEqual(await fs.readdir(f.project),[f.native+'.jsonl']);
});

test('a changed source snapshot is rejected before any fork publication',async t=>{
  const f=await fixture(t);await fs.writeFile(f.source,f.rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const old=process.env.CLAUDE_CONFIG_DIR;process.env.CLAUDE_CONFIG_DIR=f.root;
  t.after(()=>{if(old===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=old;});
  const store=await ClaudeForkStore.open(f.native,new AbortController().signal,()=>{});t.after(()=>store.close());
  await store.load({projectKey:'fixture',sessionId:f.native});await fs.appendFile(f.source,'{"type":"progress"}\n');
  await assert.rejects(store.append({projectKey:'fixture',sessionId:randomUUID()},f.rows),{code:'NATIVE_FORK_UNAVAILABLE',reason:'history_read_failed'});
  assert.deepEqual(await fs.readdir(f.project),[f.native+'.jsonl']);
});

test('the tested alpha store API remains on the pinned SDK version',async()=>{
  const pkg=JSON.parse(await fs.readFile('node_modules/@anthropic-ai/claude-agent-sdk/package.json','utf8'));
  assert.equal(pkg.version,CLAUDE_FORK_STORE_SDK_VERSION);
});
