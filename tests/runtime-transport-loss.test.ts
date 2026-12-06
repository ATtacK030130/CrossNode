import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import type {Client} from 'ssh2';
import {Nodes} from '../packages/coordinator/src/nodes.ts';
import {SshPool} from '../packages/coordinator/src/ssh-pool.ts';
import {runtimeTransportLoss,readRuntimeTransportDiagnostic,sshTransportClose} from '../packages/coordinator/src/runtime-transport-loss.ts';

test('transport diagnostics retain only known codes, phases and process metadata',()=>{
  const secret='PRIVATE_TOKEN_AND_COMMAND';
  const error=Object.assign(new Error(secret),{code:'ECONNRESET',level:'client-socket',stack:secret,password:secret});
  const event=runtimeTransportLoss(sshTransportClose(error,true),{phase:'waiting_model',accepted:true,lastFrameAt:Date.now()-50});
  assert.equal(event.reason,'transport_io_error');assert.equal(event.underlying_code,'ECONNRESET');
  assert.equal(event.level,'client-socket');assert.equal(event.command_accepted,true);
  assert.ok(event.silence_ms!>=50);
  const diagnostic=readRuntimeTransportDiagnostic({...event,password:secret,message:secret});
  assert.ok(diagnostic);assert.equal('type' in diagnostic,false);
  assert.doesNotMatch(JSON.stringify(diagnostic),/PRIVATE/);
  assert.equal(readRuntimeTransportDiagnostic({...event,underlying_code:secret}),undefined);
  assert.equal(readRuntimeTransportDiagnostic({...event,phase:secret}),undefined);
  assert.equal(readRuntimeTransportDiagnostic({...event,source:secret}),undefined);
  assert.equal(readRuntimeTransportDiagnostic({...event,diagnostic_version:2}),undefined);
  assert.equal(runtimeTransportLoss(sshTransportClose({code:'ETIMEDOUT'}),{phase:'running',accepted:false}).reason,'ssh_timeout');
  const killed=runtimeTransportLoss({source:'worker_channel',signal:'SIGKILL'},{phase:'submitting_message',accepted:true});
  assert.equal(killed.reason,'worker_signalled');assert.equal(killed.signal,'SIGKILL');
  const exited=runtimeTransportLoss({source:'worker_process',exit_code:137},{phase:'running',accepted:true});
  assert.equal(exited.reason,'worker_exited');assert.equal(exited.exit_code,137);
  assert.doesNotMatch(JSON.stringify(runtimeTransportLoss({source:'worker_channel',signal:secret,error:{code:secret,level:secret}},
    {phase:'running',accepted:true})),/PRIVATE/);
});

test('SSH exec error holds its active lease until channel close and records connection error before close',async t=>{
  const db=new DatabaseSync(':memory:'),nodes=new Nodes(db),socket=new EventEmitter() as any;
  const channel=new EventEmitter() as any;channel.close=()=>channel.emit('close');
  socket.destroy=()=>socket.emit('close');socket.end=socket.destroy;
  socket.exec=(_command:string,cb:Function)=>cb(null,channel);
  const pool=new SshPool(async()=>socket as Client,{min_idle:0,idle_timeout_ms:1000});
  pool.adopt(socket as Client);(nodes as any).pools.set('remote',pool);
  t.after(()=>{pool.close();db.close();});
  const diagnostics:unknown[]=[];
  await nodes.exec('remote','synthetic-no-model',{on_disconnect:reason=>diagnostics.push(reason)});
  channel.emit('error',Object.assign(new Error('private'),{code:'EPIPE'}));
  assert.equal(pool.snapshot().active_channels,1,'channel error does not prove the remote process ended');
  (pool as any).entries[0].idle=-10000;(pool as any).reap();
  assert.equal(pool.snapshot().connections,1,'idle retirement cannot close this active command');
  socket.emit('error',Object.assign(new Error('PRIVATE_CREDENTIAL'),{code:'ECONNRESET',level:'client-socket'}));
  assert.deepEqual(diagnostics,[{source:'ssh_connection',underlying_code:'ECONNRESET',level:'client-socket',had_error:true}]);
  channel.emit('close');socket.emit('close',true);
  assert.equal(pool.snapshot().active_channels,0);assert.equal(diagnostics.length,1);
});

test('SSH exec opening cancellation releases only its lease and fences a late acknowledgement',async t=>{
  const db=new DatabaseSync(':memory:'),nodes=new Nodes(db),socket=new EventEmitter() as any;
  let callback!:Function,lateClosed=0;
  socket.destroy=()=>socket.emit('close');socket.end=socket.destroy;
  socket.exec=(_command:string,cb:Function)=>{callback=cb;};
  const pool=new SshPool(async()=>socket as Client);pool.adopt(socket as Client);(nodes as any).pools.set('remote',pool);
  t.after(()=>{pool.close();db.close();});
  const abort=new AbortController(),opening=nodes.exec('remote','never-replay',{signal:abort.signal});
  await new Promise(resolve=>setImmediate(resolve));abort.abort();await assert.rejects(opening,{code:'CANCELLED'});
  assert.equal(pool.snapshot().active_channels,0);assert.equal(pool.snapshot().connections,1);
  const late=new EventEmitter() as any;late.close=()=>{lateClosed++;};callback(null,late);
  assert.equal(lateClosed,1);assert.equal(pool.snapshot().active_channels,0);
});
