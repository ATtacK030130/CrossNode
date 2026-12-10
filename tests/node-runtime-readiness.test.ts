import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Nodes,cnsControlBinding,nodeRuntimeHash,nodeSchema} from '../packages/coordinator/src/nodes.ts';

test('runtime readiness is separate from SSH and does not change persisted node identity or session bindings',async()=>{
 const db=new DatabaseSync(':memory:'),nodes=new Nodes(db);
 const config={id:'n',name:'root login, dev execution',host:'example.test',username:'root',execution_user:'dev',
  host_key_sha256:'SHA256:'+'a'.repeat(43),remote_root:'/home/dev/legacy-install',remote_node:'/usr/bin/node'};
 try{
  nodes.register(config);const before=nodes.config('n'),binding=nodeRuntimeHash(before);
  assert.equal(nodes.get('n').runtime_readiness.state,'unchecked');
  nodes.setRuntimeReadiness('n',{state:'ready',user:'dev',directory:before.remote_root+'/runtime-dev'},binding);
  assert.equal(nodes.get('n').runtime_readiness.state,'unchecked');assert.equal(nodes.get('n').connected,false);
  nodes.live.set('n',{} as never);
  let serviceAlive=true;
  nodes.validateRuntimeReadiness=()=>serviceAlive;
  assert.equal(nodes.get('n').runtime_readiness.state,'ready');
  serviceAlive=false;
  assert.equal(nodes.get('n').runtime_readiness.state,'unchecked','an SSH connection alone does not certify CNS readiness');
  serviceAlive=true;
  assert.deepEqual(nodes.config('n'),before);assert.equal(nodeRuntimeHash(nodes.config('n')),binding);
  nodes.setRuntimeReadiness('n',{state:'failed',error:{code:'STALE',message:'stale check'}},'different-binding');
  assert.equal(nodes.get('n').runtime_readiness.state,'ready');
 }finally{nodes.live.delete('n');await nodes.close();db.close();}
});

test('nodeRuntimeHash and cnsControlBinding ignore undefined optional fields across persistence boundaries',async()=>{
 const db=new DatabaseSync(':memory:'),nodes=new Nodes(db);
 const parsedInMemory=nodeSchema.parse({
  id:'win-node',
  name:'Windows Remote',
  host:'10.0.0.5',
  port:2222,
  username:'admin',
  remote_platform:'windows',
  execution_user:undefined,
  host_key_sha256:'SHA256:'+'b'.repeat(43),
  private_key_file:undefined,
  remote_root:'C:/Users/admin/.crossnode',
  remote_node:'C:/Program Files/nodejs/node.exe',
 });
 try{
  nodes.register(parsedInMemory);
  const persisted=nodes.config('win-node');
  assert.equal(nodeRuntimeHash(parsedInMemory),nodeRuntimeHash(persisted));
  assert.equal(
   cnsControlBinding(parsedInMemory,nodes.clientInstanceId),
   cnsControlBinding(persisted,nodes.clientInstanceId),
  );
 }finally{await nodes.close();db.close();}
});
