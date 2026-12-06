import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCodexPermissionProfiles, codexPermissionProfilesSchema } from '../packages/agent-host/src/codex-permission-profiles.ts';

test('native permission profiles read every page and preserve exact identities, descriptions and allowed facts', async () => {
  const calls: Array<{method:string;params:Record<string,unknown>}> = [];
  const pages = [
    {data:[{id:':read-only',allowed:true,description:null,privateConfig:{secret:'not projected'}}],nextCursor:'opaque'},
    {data:[{id:'custom-workspace',allowed:false,description:'Project profile'}],nextCursor:null},
  ];
  const result = await readCodexPermissionProfiles(async (method,params) => {
    calls.push({method,params}); return pages[calls.length-1];
  }, '/remote/project');
  assert.deepEqual(result,{status:'available',profiles:[{id:':read-only',allowed:true},{id:'custom-workspace',allowed:false,description:'Project profile'}]});
  assert.deepEqual(calls,[
    {method:'permissionProfile/list',params:{cwd:'/remote/project',limit:100}},
    {method:'permissionProfile/list',params:{cwd:'/remote/project',limit:100,cursor:'opaque'}},
  ]);
  assert.equal(codexPermissionProfilesSchema.safeParse(result).success,true);
  assert.doesNotMatch(JSON.stringify(result),/secret|privateConfig|sandbox|grant/);
});

test('a partially read directory is never returned as a complete set after a failed later page', async () => {
  let calls=0;
  const result=await readCodexPermissionProfiles(async()=>{
    if(++calls===1)return{data:[{id:'first',allowed:true}],nextCursor:'next'};
    throw new Error('private server failure');
  },'/project');
  assert.deepEqual(result,{status:'unavailable',profiles:[],reason:'NATIVE_PERMISSION_PROFILES_UNAVAILABLE'});
});

test('empty native profile sets remain valid and unsupported older servers are distinguished', async () => {
  assert.deepEqual(await readCodexPermissionProfiles(async()=>({data:[]}),'/project'),{status:'available',profiles:[]});
  assert.equal((await readCodexPermissionProfiles(async()=>{throw Object.assign(new Error('method not found'),{rpcCode:-32601});},'/project')).reason,'NATIVE_PERMISSION_PROFILES_UNSUPPORTED');
});

test('malformed profiles and repeated pagination fail without inventing permissions or looping', async () => {
  for(const value of [null,{data:{}},{data:[{id:'a',allowed:'yes'}]},{data:[{id:'a',allowed:true,description:3}]},
    {data:[{id:'a',allowed:true},{id:'a',allowed:false}]},{data:[],nextCursor:12}]) {
    assert.equal((await readCodexPermissionProfiles(async()=>value,'/project')).reason,'NATIVE_PERMISSION_PROFILES_INVALID');
  }
  let calls=0;
  const result=await readCodexPermissionProfiles(async()=>{calls++;return{data:[],nextCursor:'same'};},'/project');
  assert.equal(calls,2);assert.equal(result.reason,'NATIVE_PERMISSION_PROFILES_INVALID');
});

test('cancelling an in-flight profile read abandons its result without another request', async () => {
  const abort=new AbortController();let calls=0,answer!:(value:unknown)=>void;
  const reading=readCodexPermissionProfiles(async()=>{calls++;return new Promise(resolve=>{answer=resolve;});},'/project',abort.signal);
  const rejected=assert.rejects(reading,{name:'AbortError'});abort.abort();await rejected;
  answer({data:[{id:'late',allowed:true}]});await Promise.resolve();assert.equal(calls,1);
  await assert.rejects(readCodexPermissionProfiles(async()=>{calls++;return{data:[]};},'/project',abort.signal),{name:'AbortError'});
  assert.equal(calls,1);
});
