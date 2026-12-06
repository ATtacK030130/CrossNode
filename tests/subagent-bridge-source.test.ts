import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../packages/p0-host/src/store.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {LocalControl} from '../packages/p0-host/src/control.ts';
import {BridgeClient} from '../packages/mcp-bridge/src/client.ts';
import {RuntimeBridgeGate} from '../packages/agent-host/src/runtime-bridge-gate.ts';
import {invokeSchema, toolSchemas} from '../packages/contracts/src/index.ts';
import {createFixture} from '../scripts/fixture.ts';

const source={native_id:'child-a',parent_native_id:'root',title:'Check interface'};
const args=(key:string)=>({idempotency_key:key,files:[{path:key+'.txt',expected_hash:null,content:'Only after user approval'}]});

test('provenance stays outside strict tool arguments and cannot relabel an idempotent operation',()=>{
  const db=new Store(':memory:');
  try{
    const request=invokeSchema.parse({protocol_version:'0.1',tool:'changes_apply',arguments:args('one'),source});
    assert.deepEqual(request.source,source);
    assert.equal('source' in toolSchemas.changes_apply.parse(request.arguments),false);
    assert.throws(()=>toolSchemas.changes_apply.parse({...request.arguments,source}));
    const first=db.create('grant','changes_apply','one',request.arguments,request.arguments,source);
    const repeated=db.create('grant','changes_apply','one',request.arguments,request.arguments,{native_id:'child-b'});
    assert.equal(repeated.fresh,false);assert.equal(first.operation.request_hash,repeated.operation.request_hash);
    assert.deepEqual(db.operationSource(first.operation.id),source);
    assert.deepEqual(db.operationRequest(first.operation.id),request.arguments);
    const plain=db.create('grant','changes_apply','plain',args('plain'));
    db.create('grant','changes_apply','plain',args('plain'),args('plain'),source);
    assert.equal(db.operationSource(plain.operation.id),null);
    db.db.prepare('DELETE FROM operations WHERE id=?').run(first.operation.id);
    assert.equal(db.operationSource(first.operation.id),null);
  }finally{db.db.close();}
});

test('native source reaches Host operations through direct and HTTP runtime gates without widening permission',{timeout:15000},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-subagent-origin-'));
  const fixture=await createFixture(path.join(directory,'fixture'));
  const host=await Host.open(fixture.config);const endpoint=await host.listen();
  let gate:RuntimeBridgeGate|undefined;
  t.after(async()=>{
    await gate?.close();await host.close();
    const real=await fs.realpath(directory);
    assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('crossnode-subagent-origin-'));
    await fs.rm(real,{recursive:true});
  });
  const bridgeFile=path.join(directory,'bridge.json');
  const tokenFile=path.join(directory,'token');
  await fs.writeFile(tokenFile,fixture.token,{mode:0o600});
  await fs.writeFile(bridgeFile,JSON.stringify({endpoint,token_file:tokenFile}));
  const mcpFile=path.join(directory,'mcp.json');
  await fs.writeFile(mcpFile,JSON.stringify({mcpServers:{crossnode:{command:process.execPath,args:[],env:{CROSSNODE_BRIDGE_CONFIG:bridgeFile}}}}));
  gate=await RuntimeBridgeGate.open(path.join(directory,'runtime'),mcpFile);
  const direct=await gate.activate(mcpFile,new AbortController().signal);
  const proxied=new BridgeClient(JSON.parse(await fs.readFile(gate.bridgeConfig,'utf8')));
  for(const [name,bridge] of [['direct',direct],['proxied',proxied]] as const){
    const result=await bridge.call('changes_apply',args(name),{source}) as any;
    assert.equal(result.data.status,'succeeded');
    const opId=String(result.data.id);
    assert.deepEqual(host.store.operationSource(opId),source);
    assert.equal('source' in host.store.operationRequest(opId),false);
    assert.equal(await fs.readFile(path.join(fixture.config.workspace.root,name+'.txt'),'utf8'),'Only after user approval');
  }
  fixture.config.grants[0]!.modes=['read'];
  host.config.grants[0]!.modes=['read'];
  await assert.rejects(direct.call('changes_apply',args('unauthorized'),{source}),{code:'SCOPE_DENIED'});
  assert.equal(host.store.lookup(fixture.config.grants[0]!.id,'unauthorized'),null);
});
