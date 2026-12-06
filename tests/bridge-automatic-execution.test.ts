import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BridgeClient} from '../packages/mcp-bridge/src/client.ts';

function fixture(t:any,initial:string,next='succeeded'){
  const bridge=new BridgeClient({endpoint:'http://127.0.0.1:12345',token_file:'fixture-token'});
  const calls:Array<{tool:string;args:unknown;source:unknown}>=[];
  t.mock.method(bridge as any,'request',async(tool:string,args:unknown,_signal:unknown,source:unknown)=>{
    calls.push({tool,args:structuredClone(args),source});
    return {data:{id:'original-operation',status:calls.length===1?initial:next,result:{decision:'allow'}}};
  });
  return{bridge,calls};
}

test('legacy confirmed unstarted intent continues with the identical tool/key and native source',async t=>{
 const f=fixture(t,'awaiting_approval'),args={idempotency_key:'original-key',provider:'claude',native_tool:'Bash',execution_node:'dev',input:{command:'fixture'}};
 const source={provider:'claude' as const,native_id:'child'};
 const result:any=await f.bridge.call('agent_native_approval',args,{source});
 assert.equal(result.data.status,'succeeded');assert.equal(f.calls.length,2);
 assert.deepEqual(f.calls[0],f.calls[1]);assert.equal(f.calls.some(call=>call.tool==='operations_get'),false);
});

for(const status of ['unknown','partial','running','succeeded','failed'])test('receipt '+status+' never replays an execution request',async t=>{
 const f=fixture(t,status);const result:any=await f.bridge.call('commands_exec',{idempotency_key:'same',executable:'node',args:['fixture']});
 assert.equal(result.data.status,status);assert.equal(f.calls.length,1);
});

test('operation evidence query remains read-only even when it reports a legacy pending approval',async t=>{
 const f=fixture(t,'awaiting_approval');await f.bridge.call('operations_get',{operation_id:'original-operation'});
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].tool,'operations_get');
});
