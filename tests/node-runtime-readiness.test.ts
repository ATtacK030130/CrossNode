import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Nodes,nodeRuntimeHash} from '../packages/coordinator/src/nodes.ts';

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
