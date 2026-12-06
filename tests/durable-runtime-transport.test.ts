import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {openRemoteDurableRuntime} from '../packages/coordinator/src/remote-durable-runtime.ts';
import {nodeRuntimeHash,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {CrossnodeError} from '../packages/contracts/src/error.ts';

const makeFrame=(event:Record<string,unknown>,seq=1,previousOffset=0)=>{
  const base={version:1,lease_sha256:'a'.repeat(64),seq,frame:event};let offset=0,line='';
  while(true){line=JSON.stringify({...base,offset});const next=previousOffset+Buffer.byteLength(line)+1;if(next===offset)return line+'\n';offset=next;}
};
class Observer extends EventEmitter {
  stderr=new PassThrough();closed=false;
  close(){if(!this.closed){this.closed=true;queueMicrotask(()=>this.emit('close',0));}}
}
async function until(condition:()=>boolean){for(let i=0;i<100;i++){if(condition())return;await delay(5);}throw Error('Observer fixture timed out');}

test('durable startup publishes small private configs through stdin without SFTP ownership round trips',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'root',execution_user:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const lease='d'.repeat(48),hash=(await import('../packages/agent-host/src/durable-runtime.ts')).durableLeaseDigest(lease);
  const commands:string[]=[],configs:Array<{name:string;value:any}>=[];let reader:Observer|undefined,launches=0,tunnelsClosed=0;
  const nodes={config:()=>config,ensureConnected:async()=>{},sftp:()=>{throw Error('Initial small config publication must not require SFTP');},
    forward:async()=>({remotePort:20481,close:async()=>{tunnelsClosed++;}}),
    exec:async(_id:string,command:string)=>{
      commands.push(command);assert.ok(!command.includes(lease),'private lease must not enter process arguments');
      if(command.includes('--observe'))return reader=new Observer();
      const channel=Object.assign(new Observer(),{end(input?:string){queueMicrotask(()=>{
        let response:unknown;
        if(command.includes('const {name,value}')){configs.push(JSON.parse(input!));if(command.includes('const child=cp.spawn')){launches++;response={spawned:true};}else response={published:true};}
        else if(command.includes('const child=cp.spawn')){launches++;response={spawned:true};}
        else response={existing:false};
        channel.emit('data',Buffer.from(JSON.stringify(response)));channel.emit('close',0);
      });}});return channel;
    }} as unknown as Nodes;
  await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:hash,runner:'/worker.mjs',mcpScript:'/mcp.mjs'},
    signal:abort.signal,hostPort:12345,bootstrap:JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:'/home/dev/run'}),onFrame:()=>{}});
  try{
    await until(()=>!!reader);assert.equal(launches,1);assert.equal(commands.length,3);
    assert.equal(configs.length,1);assert.equal(configs[0].name,'runtime-bootstrap.json');assert.equal(configs[0].value.control_lease,lease);
    const observerArgs=commands.find(x=>x.includes('--observe'))!;
    assert.ok(observerArgs.includes('durable_observer_bound'),'endpoint publication shares the observer process');
    assert.ok(commands.filter(x=>!x.includes('--observe')).every(x=>x.includes("runuser -u 'dev'")));
  }finally{abort.abort();await until(()=>!!reader?.closed&&tunnelsClosed===1);}
});

test('readonly durable observation preserves split UTF8 and abort detaches without tools or cancellation',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'},channels:Observer[]=[],errors:Error[]=[],frames:Record<string,unknown>[]=[];
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async()=>{const channel=new Observer();channels.push(channel);return channel;},
    forward:()=>{throw Error('Readonly observation must not open a tool tunnel');},sftp:()=>{throw Error('Readonly observation must not write remote state');}} as unknown as Nodes;
  await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/worker.mjs',mcpScript:'/mcp.mjs'},signal:abort.signal,
    onFrame:frame=>frames.push(frame),onTerminal:error=>errors.push(error)});
  try{
    await until(()=>channels.length===1);
    const bytes=Buffer.from(makeFrame({type:'message',text:'中文🙂'}));
    for(const byte of bytes)channels[0].emit('data',Buffer.from([byte]));
    await until(()=>frames.length===1);assert.deepEqual(frames[0],{type:'message',text:'中文🙂'});
    abort.abort();await until(()=>channels[0].closed);assert.deepEqual(errors,[]);assert.equal(channels.length,1);
  }finally{abort.abort();}
});

test('a tool-enabled observer reports connected only after its bound receipt and never advances the journal cursor for it',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const reader=new Observer(),states:boolean[]=[],frames:unknown[]=[],errors:Error[]=[];
  const nodes={config:()=>config,ensureConnected:async()=>{},forward:async()=>({remotePort:23456,close:async()=>{}}),exec:async()=>reader} as unknown as Nodes;
  const transport=await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/old-worker.mjs',mcpScript:'/mcp.mjs'},hostPort:12345,signal:abort.signal,onFrame:x=>frames.push(x),onConnection:x=>states.push(x),onTerminal:x=>errors.push(x)});
  try{
    await until(()=>reader.listenerCount('data')>0);assert.deepEqual(states,[]);
    reader.emit('data',Buffer.from(JSON.stringify({durable_observer_bound:1,lease_sha256:'a'.repeat(64)})+'\n'));
    assert.deepEqual(states,[true]);assert.deepEqual(transport.cursor(),{seq:0,offset:0});assert.deepEqual(frames,[]);
    reader.emit('data',Buffer.from(makeFrame({type:'crossnode.runtime.ready'})));
    assert.equal(frames.length,1);assert.equal(transport.cursor().seq,1);assert.deepEqual(errors,[]);
  }finally{abort.abort();await until(()=>reader.closed);}
});

test('cancellation from a bound callback stops ready and late frames from the same observer packet',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const reader=new Observer(),frames:unknown[]=[];
  const nodes={config:()=>config,ensureConnected:async()=>{},forward:async()=>({remotePort:23456,close:async()=>{}}),exec:async()=>reader} as unknown as Nodes;
  const transport=await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/old-worker.mjs',mcpScript:'/mcp.mjs'},hostPort:12345,signal:abort.signal,onFrame:x=>frames.push(x),onConnection:connected=>{if(connected)abort.abort();}});
  await until(()=>reader.listenerCount('data')>0);
  reader.emit('data',Buffer.from(JSON.stringify({durable_observer_bound:1,lease_sha256:'a'.repeat(64)})+'\n'+makeFrame({type:'crossnode.runtime.ready'})));
  await until(()=>reader.closed);reader.emit('data',Buffer.from(makeFrame({type:'late'})));
  assert.deepEqual(frames,[]);assert.deepEqual(transport.cursor(),{seq:0,offset:0});
});

test('cancellation after a committed frame preserves that cursor and stops later frames in its packet',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const reader=new Observer(),frames:unknown[]=[];
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async()=>reader} as unknown as Nodes;
  const transport=await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/old-worker.mjs',mcpScript:'/mcp.mjs'},signal:abort.signal,onFrame:x=>{frames.push(x);abort.abort();}});
  await until(()=>reader.listenerCount('data')>0);
  const first=makeFrame({type:'committed'}),offset=JSON.parse(first).offset;
  reader.emit('data',Buffer.from(first+makeFrame({type:'not-delivered'},2,offset)));
  await until(()=>reader.closed);assert.deepEqual(frames,[{type:'committed'}]);assert.deepEqual(transport.cursor(),{seq:1,offset});
});

for(const mode of ['endpoint-refused','reader-refused','ready-before-bound','wrong-bound'] as const)test('observer startup rejection: '+mode,async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const reader=new Observer(),errors:Error[]=[],states:boolean[]=[],frames:unknown[]=[];let executions=0,closed=0;
  const nodes={config:()=>config,ensureConnected:async()=>{},forward:async()=>({remotePort:23456,close:async()=>{closed++;}}),exec:async()=>{executions++;return reader;}} as unknown as Nodes;
  await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/old-worker.mjs',mcpScript:'/mcp.mjs'},hostPort:12345,signal:abort.signal,onFrame:x=>frames.push(x),onConnection:x=>states.push(x),onTerminal:x=>errors.push(x)});
  try{
    await until(()=>reader.listenerCount('data')>0);
    if(mode==='reader-refused')reader.emit('data',Buffer.from(JSON.stringify({durable_observer_bound:1,lease_sha256:'a'.repeat(64)})+'\n'));
    if(mode==='ready-before-bound')reader.emit('data',Buffer.from(makeFrame({type:'crossnode.runtime.ready'})));
    else if(mode==='wrong-bound')reader.emit('data',Buffer.from(JSON.stringify({durable_observer_bound:1,lease_sha256:'c'.repeat(64)})+'\n'));
    else{reader.stderr.emit('data',Buffer.from('Error: '+(mode==='reader-refused'?'Durable observer reader failed':'Observer endpoint preparation failed')+'\n'));reader.emit('close',1);}
    await until(()=>errors.length===1&&closed===1);assert.equal(executions,1,'a definitive refusal must not reconnect forever');assert.deepEqual(frames,[]);
    assert.deepEqual(states,mode==='reader-refused'?[true]:[]);
  }finally{abort.abort();}
});

test('cold forward acquisition overlaps inspection and a rejected launch cleans a late owned forward',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'},lease='c'.repeat(48);
  const hash=(await import('../packages/agent-host/src/durable-runtime.ts')).durableLeaseDigest(lease);
  let forwardStarted=false,inspection=false,closed=0,resolveForward!:(value:any)=>void;
  const nodes={config:()=>config,ensureConnected:async()=>{},
    forward:async()=>{forwardStarted=true;return new Promise(resolve=>{resolveForward=resolve;});},
    exec:async()=>{inspection=true;assert.equal(forwardStarted,true);const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{channel.stderr.emit('data',Buffer.from('Error: Invalid prior durable file\n'));channel.emit('close',1);});}});return channel;},
  } as unknown as Nodes;
  const pending=assert.rejects(openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:hash,runner:'/worker.mjs',mcpScript:'/mcp.mjs'},hostPort:12345,signal:abort.signal,
    bootstrap:JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:'/home/dev/run'}),onFrame:()=>{throw Error('No observation is allowed after rejection');}}),{code:'RUNTIME_OWNER_UNVERIFIED'});
  await until(()=>inspection);await delay(5);resolveForward({remotePort:23456,close:async()=>{closed++;}});await pending;assert.equal(closed,1);
});

test('node configuration changed while binding cannot dispatch the observer with stale identity',async()=>{
  const abort=new AbortController(),original={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  let config=original,closed=0,executions=0;const errors:Error[]=[];
  const nodes={config:()=>config,ensureConnected:async()=>{},
    forward:async()=>{config={...original,remote_root:'/home/changed'};return{remotePort:23456,close:async()=>{closed++;}};},
    exec:async()=>{executions++;throw Error('Stale observer must not be dispatched');},
  } as unknown as Nodes;
  await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(original as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/worker.mjs',mcpScript:'/mcp.mjs'},hostPort:12345,signal:abort.signal,onFrame:()=>{},onTerminal:error=>errors.push(error)});
  try{await until(()=>errors.length===1&&closed===1);assert.equal((errors[0] as CrossnodeError).code,'NODE_CONFIG_CHANGED');assert.equal(executions,0);}
  finally{abort.abort();}
});

test('an unreachable SSH attempt stays in transport recovery and never declares the durable worker dead',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  let attempts=0,channel:Observer|undefined;const errors:Error[]=[],states:boolean[]=[];
  const nodes={config:()=>config,ensureConnected:async()=>{if(++attempts===1)throw new CrossnodeError('SSH_TIMEOUT','Fixture network outage');},exec:async()=>channel=new Observer()} as unknown as Nodes;
  await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/worker.mjs',mcpScript:'/mcp.mjs'},signal:abort.signal,
    onFrame:()=>{},onTerminal:error=>errors.push(error),onConnection:state=>states.push(state)});
  try{await until(()=>!!channel);assert.deepEqual(errors,[]);assert.ok(states.includes(false));assert.ok(attempts>=2);}
  finally{abort.abort();await until(()=>channel?.closed===true);}
});

test('a failed stop publication retains ownership and a later explicit stop can still be verified',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const observer=new Observer();let failed=true,publications=0,verifications=0;
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async(_node:string,command:string)=>{
    if(command.includes('--observe'))return observer;
    const publication=command.includes('const target=');
    if(publication){publications++;if(failed){failed=false;throw new CrossnodeError('DISCONNECTED','Fixture stop acknowledgement lost');}}
    const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{
      channel.emit('data',Buffer.from(JSON.stringify(publication?{published:true}:{owner:{lease_sha256:'a'.repeat(64),state:'closed'},alive:false})));
      channel.emit('close',0);
    });}});
    return channel;
  }} as unknown as Nodes;
  const transport=await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/worker.mjs',mcpScript:'/mcp.mjs'},signal:abort.signal,
    onFrame:()=>{},verifyStopped:async()=>{assert.equal(observer.closed,true);verifications++;return{stopped:true};}});
  try{
    await until(()=>observer.listenerCount('data')>0);
    await assert.rejects(transport.close(),{code:'RUNTIME_TERMINATION_UNCONFIRMED'});
    await transport.close();assert.equal(publications,2);assert.equal(verifications,1);
  }finally{abort.abort();}
});

test('legacy SSH stop preserves a verified owner anchor without consuming or replaying the journal',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const context={version:1,lease_sha256:'a'.repeat(64),command_id:'current-turn',native_session_id:'confirmed-native',
    message_id:'confirmed-message',prompt_sha256:'sha256:'+'b'.repeat(64),anchor_seq:7};
  const observer=new Observer();let observations=0,verifications=0;
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async(_node:string,command:string)=>{
    if(command.includes('--observe')){observations++;return observer;}
    const publication=command.includes('const target=');
    const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{
      channel.emit('data',Buffer.from(JSON.stringify(publication?{published:true}:{owner:{lease_sha256:context.lease_sha256,state:'closed',context},alive:false})));
      channel.emit('close',0);
    });}});return channel;
  }} as unknown as Nodes;
  const transport=await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:context.lease_sha256,runner:'/worker.mjs',mcpScript:'/mcp.mjs'},signal:abort.signal,
    onFrame:()=>{throw Error('stop must not require journal consumption');},verifyStopped:async()=>{assert(observer.closed);verifications++;return{stopped:true};}});
  try {
    await until(()=>observer.listenerCount('data')>0);
    assert.deepEqual(await transport.close(),{context});
    assert.equal(verifications,1);assert.equal(observations,1);
    assert.deepEqual(transport.cursor(),{seq:0,offset:0});
  }finally{abort.abort();}
});

test('startup cancellation after ambiguous launch returns an owned handle that can deliver stop independently',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  const lease='b'.repeat(48),digest=(await import('../packages/agent-host/src/durable-runtime.ts')).durableLeaseDigest(lease),errors:Error[]=[];
  let launches=0,stops=0;
  const sftp=Object.assign(new EventEmitter(),{writeFile(_name:string,_bytes:unknown,_options:unknown,done:()=>void){queueMicrotask(done);},end(){sftp.emit('close');}});
  const nodes={config:()=>config,ensureConnected:async()=>{},sftp:async()=>sftp,exec:async(_node:string,command:string)=>{
    if(command.includes('const child=cp.spawn')){launches++;abort.abort();throw new CrossnodeError('CANCELLED','Fixture abort raced launch acknowledgement');}
    const publication=command.includes('const target=');if(publication)stops++;
    const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{
      const value=command.includes('Prior durable')?{existing:false}:publication||command.includes('const {name,value}')?{published:true}:{owner:{lease_sha256:digest,state:'closed'},alive:false};
      channel.emit('data',Buffer.from(JSON.stringify(value)));channel.emit('close',0);
    });}});return channel;
  }} as unknown as Nodes;
  const handle=await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:digest,runner:'/worker.mjs',mcpScript:'/mcp.mjs'},signal:abort.signal,
    bootstrap:JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:'/home/dev/run',command_file:'/home/dev/run/runtime-command-'+lease+'.json'}),
    onFrame:()=>{},onTerminal:error=>errors.push(error),verifyStopped:async()=>({stopped:true})});
  assert.equal(launches,1);assert.equal(errors.length,1);assert.equal((errors[0] as CrossnodeError).code,'CANCELLED');
  await handle.close();assert.equal(stops,1);assert.equal(launches,1);
});

test('a tool tunnel lost while its healthy observer is opening is rebound before delivering tool calls',async()=>{
  const abort=new AbortController(),config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'};
  let tunnels=0,notify=()=>{};const channels:Observer[]=[],errors:Error[]=[];
  const sftp=Object.assign(new EventEmitter(),{
    writeFile(_n:string,_b:unknown,_o:unknown,done:()=>void){queueMicrotask(done);},rename(_a:string,_b:string,done:()=>void){queueMicrotask(done);},
    unlink(_n:string,done:()=>void){queueMicrotask(done);},end(){sftp.emit('close');},
  });
  const nodes={config:()=>config,ensureConnected:async()=>{},sftp:async()=>sftp,
    forward:async(_id:string,_local:number,_remote:number,options:{on_disconnect:()=>void})=>{tunnels++;notify=options.on_disconnect;return{remotePort:2000+tunnels,close:async()=>{}};},
    exec:async(_node:string,command:string)=>{
      if(command.includes('const {name,value}')){
        const config=Object.assign(new Observer(),{end(){queueMicrotask(()=>{config.emit('data',Buffer.from('{"published":true}'));config.emit('close',0);});}});return config;
      }
      const channel=new Observer();channels.push(channel);if(channels.length===1)notify();return channel;
    },
  } as unknown as Nodes;
  await openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:'a'.repeat(64),runner:'/worker.mjs',mcpScript:'/mcp.mjs'},hostPort:12345,signal:abort.signal,
    onFrame:()=>{},onTerminal:error=>errors.push(error)});
  try{await until(()=>channels.length===2);assert.equal(channels[0].closed,true);assert.equal(tunnels,2);assert.deepEqual(errors,[]);}
  finally{abort.abort();await until(()=>channels[1]?.closed===true);}
});

for(const [stderr,expectedCode] of [
  ['Error: Prior durable runtime is not confirmed closed\n','RUNTIME_RECOVERY_PENDING'],
  ['Error: Invalid prior durable file\n','RUNTIME_OWNER_UNVERIFIED'],
  ['Error: private-path-and-token-MUST-NOT-LEAK\n','RUNTIME_COMMAND_FAILED'],
]){
  test(`a definitive startup rejection keeps ${expectedCode} instead of pretending the observer disconnected`,async()=>{
    const config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'},lease='b'.repeat(48);
    const digest=(await import('../packages/agent-host/src/durable-runtime.ts')).durableLeaseDigest(lease);
    const nodes={config:()=>config,ensureConnected:async()=>{},exec:async()=>{
      const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{
        channel.stderr.emit('data',Buffer.from(stderr));channel.emit('close',1);
      });}});return channel;
    },sftp:()=>{throw Error('Rejected inspection must not overwrite the old bootstrap');}} as unknown as Nodes;
    await assert.rejects(openRemoteDurableRuntime({nodes,
      record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:digest,runner:'/worker',mcpScript:'/mcp'},
      signal:new AbortController().signal,
      bootstrap:JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:'/home/dev/run'}),
      onFrame:()=>{},
    }),error=>error instanceof CrossnodeError&&error.code===expectedCode&&!error.message.includes('MUST-NOT-LEAK'));
  });
}

test('a saved running marker reaches independent process verification before any replacement',async()=>{
  const config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'},lease='b'.repeat(48);
  const digest=(await import('../packages/agent-host/src/durable-runtime.ts')).durableLeaseDigest(lease);let verified=0;
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async()=>{
    const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{channel.emit('data',Buffer.from('{"existing":true}'));channel.emit('close',0);});}});return channel;
  },sftp:()=>{throw Error('Unconfirmed live ownership must not overwrite the bootstrap');}} as unknown as Nodes;
  await assert.rejects(openRemoteDurableRuntime({nodes,
    record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:digest,runner:'/worker',mcpScript:'/mcp'},
    signal:new AbortController().signal,
    bootstrap:JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:'/home/dev/run'}),
    onFrame:()=>{},verifyStopped:async()=>{verified++;return{stopped:false};},
  }),{code:'RUNTIME_RECOVERY_PENDING'});
  assert.equal(verified,1);
});

test('definitive combined bootstrap preparation failure is rejected before observer attachment',async()=>{
  const config={remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:'/home/dev'},lease='b'.repeat(48);
  const digest=(await import('../packages/agent-host/src/durable-runtime.ts')).durableLeaseDigest(lease);let calls=0;
  const nodes={config:()=>config,ensureConnected:async()=>{},exec:async(_id:string,command:string)=>{
    calls++;assert.ok(!command.includes('--observe'));const prepare=command.includes('Durable bootstrap preparation failed');
    const channel=Object.assign(new Observer(),{end(){queueMicrotask(()=>{
      if(prepare){channel.stderr.emit('data',Buffer.from('Error: Durable bootstrap preparation failed\n'));channel.emit('close',1);}
      else{channel.emit('data',Buffer.from('{"existing":false}'));channel.emit('close',0);}
    });}});return channel;
  }} as unknown as Nodes;
  await assert.rejects(openRemoteDurableRuntime({nodes,record:{node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'p',runtime_directory:'/home/dev/run',lease_sha256:digest,runner:'/worker',mcpScript:'/mcp'},
    signal:new AbortController().signal,bootstrap:JSON.stringify({protocol_version:3,durable:true,parent_stdin:false,control_lease:lease,runtime_directory:'/home/dev/run'}),onFrame:()=>{}}),{code:'RUNTIME_FILE_PREPARATION_FAILED'});
  assert.equal(calls,2);
});
