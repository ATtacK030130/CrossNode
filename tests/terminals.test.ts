import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import type {Client} from 'ssh2';
import {Terminals} from '../packages/coordinator/src/terminals.ts';
import {Nodes} from '../packages/coordinator/src/nodes.ts';
import {SshPool} from '../packages/coordinator/src/ssh-pool.ts';
import type {LocalTerminalOptions} from '../packages/coordinator/src/local-terminal.ts';

const scope={project_id:'project',target:{kind:'conversation' as const,id:'chat'}};
async function fixture(t:any){
  const db=new DatabaseSync(':memory:');
  const calls:{input:string[];pause:number;resume:number;close:number;local:number;remote:number;connect:number;options?:LocalTerminalOptions}={input:[],pause:0,resume:0,close:0,local:0,remote:0,connect:0};
  const open=async(options:LocalTerminalOptions)=>{calls.options=options;return {shell:'pwsh',user:'owner',cwd:options.cwd,transport:{async write(value:string){calls.input.push(value);},async resize(){},pause(){calls.pause++;},resume(){calls.resume++;},async close(){calls.close++;options.onExit({code:null});}}};};
  const ports={nodes:{} as Nodes,resolveTarget:()=>({local_root:path.resolve('.scratch'),targets:[{node_id:'server',name:'Server',connected:false,username:'worker'}]}),
    ensureConnected:async()=>{calls.connect++;},openLocal:async(options:LocalTerminalOptions)=>{calls.local++;return open(options);},openRemote:async(_id:string,options:LocalTerminalOptions)=>{calls.remote++;return {...await open(options),shell:'login shell',user:'worker',cwd:'~'};}};
  const service=new Terminals(db,ports);t.after(async()=>{await service.closeAll();db.close();});return {service,calls,db,ports};
}

test('terminals default local, reuse identical creates, isolate scopes and do not auto-connect remote on list',async t=>{
  const {service,calls}=await fixture(t);
  assert.equal((await service.targets(scope)).default_node_id,'local');
  assert.equal(calls.connect,0);
  const created=await service.create({...scope,id:'terminal'});
  assert.equal(created.node_id,'local');assert.equal(created.cwd,path.resolve('.scratch'));assert.equal(calls.local,1);
  assert.deepEqual(await service.create({...scope,id:'terminal'}),created);assert.equal(calls.local,1);
  await assert.rejects(service.create({...scope,id:'terminal',cols:80}),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(service.get({...scope,target:{kind:'conversation',id:'other'},terminal_id:'terminal'}),{code:'SCOPE_DENIED'});
  await assert.rejects(service.create({...scope,id:'remote',node_id:'unrelated'}),{code:'SCOPE_DENIED'});
  assert.equal(calls.connect,0);
});

test('remote creation uses saved connection path and account home instead of Windows project paths',async t=>{
  const {service,calls}=await fixture(t);
  await assert.rejects(service.create({...scope,id:'bad',node_id:'server',cwd:'C:\\project'}),{code:'INVALID_REQUEST'});
  const record=await service.create({...scope,id:'remote',node_id:'server'});
  assert.equal(calls.connect,1);assert.equal(calls.remote,1);assert.equal(record.cwd,'~');assert.equal(record.username,'worker');
  assert.equal(service.isNodeBusy('server'),true);
  await service.closeNode('server');assert.equal(service.isNodeBusy('server'),false);assert.equal(calls.close,1);
});

test('concurrent ensures atomically share one starting PTY while explicit create still opens another',async t=>{
  const {service,calls,ports,db}=await fixture(t);
  const open=ports.openLocal;let release!:()=>void,attempts=0;
  const held=new Promise<void>(resolve=>{release=resolve;});
  ports.openLocal=async options=>{attempts++;await held;return open(options);};
  const requests=Array.from({length:8},(_,i)=>service.ensure({...scope,id:'ensure-'+i}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempts,1);
  assert.equal((await service.list(scope)).terminals[0].status,'starting');
  const sameRequest=service.ensure({...scope,id:'ensure-0'});
  release();
  const results=await Promise.all([...requests,sameRequest]);
  assert.deepEqual([...new Set(results.map(result=>result.id))],['ensure-0']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_terminals').get()!.n,1);
  assert.equal(calls.local,1);assert.deepEqual(calls.input,[]);
  const second=await service.create({...scope,id:'explicit-second'});
  assert.equal(second.name,'Terminal 2');assert.equal(calls.local,2);
  assert.equal((await service.ensure({...scope,id:'ensure-later'})).id,'ensure-0');
});

test('ensure reuse is isolated by project, target kind, target ID and node',async t=>{
  const {service,calls}=await fixture(t);
  const inputs=[{...scope,id:'local'},
    {...scope,id:'remote',node_id:'server'},
    {...scope,id:'other-project',project_id:'other'},
    {...scope,id:'other-chat',target:{kind:'conversation',id:'other'}},
    {...scope,id:'team-chat',target:{kind:'team_conversation',id:'chat'}}];
  const records=await Promise.all(inputs.map(input=>service.ensure(input)));
  assert.equal(new Set(records.map(record=>record.id)).size,5);
  assert.deepEqual(records.map(record=>record.name),Array(5).fill('Terminal 1'));
  assert.equal(calls.local,4);assert.equal(calls.remote,1);
  await assert.rejects(service.ensure({...scope,id:'bad',node_id:'unrelated'}),{code:'SCOPE_DENIED'});
});

test('ensure honors explicit shell and normalized starting directory without changing existing sessions',async t=>{
  const {service,calls,ports}=await fixture(t);const open=ports.openLocal;
  ports.openLocal=async options=>({...await open(options),shell:options.shell&&options.shell!=='default'?options.shell:'pwsh'});
  const first=await service.ensure({...scope,id:'default'});
  const cmd=await service.ensure({...scope,id:'cmd',shell:'cmd'});
  assert.notEqual(cmd.id,first.id);assert.equal(cmd.shell,'cmd');
  assert.equal((await service.ensure({...scope,id:'cmd-again',shell:'cmd'})).id,cmd.id);
  const elsewhere=path.resolve('.scratch/other');
  const differentDirectory=await service.ensure({...scope,id:'different-directory',cwd:elsewhere});
  assert.notEqual(differentDirectory.id,first.id);
  assert.equal((await service.ensure({...scope,id:'same-directory',cwd:elsewhere+path.sep+'.'})).id,differentDirectory.id);
  assert.equal((await service.ensure({...scope,id:'unspecified'})).id,first.id);
  assert.equal((await service.ensure({...scope,id:'default-shell',shell:'default'})).id,first.id);
  assert.equal(calls.local,3);assert.deepEqual(calls.input,[]);
});

test('ensure preserves explicit shell matching while the first terminal is still starting',async t=>{
  const {service,calls,ports}=await fixture(t);const open=ports.openLocal;let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  ports.openLocal=async options=>{await held;return {...await open(options),shell:options.shell??'pwsh'};};
  const cmd=service.ensure({...scope,id:'cmd-first',shell:'cmd'});
  const cmdAgain=service.ensure({...scope,id:'cmd-reuse',shell:'cmd'});
  const pwsh=service.ensure({...scope,id:'pwsh-separate',shell:'pwsh'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await service.list(scope)).terminals.length,2);
  release();
  const [a,b,c]=await Promise.all([cmd,cmdAgain,pwsh]);
  assert.equal(a.id,b.id);assert.notEqual(a.id,c.id);assert.equal(calls.local,2);
});

test('ensure request receipts survive closure and restart without creating a replacement on retry',async t=>{
  const {service,calls,db,ports}=await fixture(t);
  await service.ensure({...scope,id:'first'});
  assert.equal((await service.ensure({...scope,id:'alias'})).id,'first');
  await service.close({...scope,terminal_id:'first'});
  const fresh=await service.ensure({...scope,id:'new-request'});
  assert.equal(fresh.name,'Terminal 1');assert.equal(calls.local,2);
  for(const id of ['first','alias']){
    const retry=await service.ensure({...scope,id});
    assert.equal(retry.id,'first');assert.equal(retry.status,'exited');
  }
  await assert.rejects(service.ensure({...scope,id:'alias',cols:80}),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(service.create({...scope,id:'alias'}),{code:'IDEMPOTENCY_CONFLICT'});
  await service.closeAll();
  const restored=new Terminals(db,ports);
  assert.equal((await restored.ensure({...scope,id:'alias'})).id,'first');
  assert.equal(calls.local,2);
  await restored.closeAll();
});

test('ensure failed and aborted starts do not leave a lock or replay uncertain requests',async t=>{
  const {service,calls,ports}=await fixture(t);const open=ports.openLocal;
  ports.openLocal=async()=>{throw Object.assign(new Error('synthetic failure'),{code:'TEST_START_FAILED'});};
  await assert.rejects(service.ensure({...scope,id:'failed'}),/synthetic failure/);
  assert.equal((await service.ensure({...scope,id:'failed'})).status,'failed');
  ports.openLocal=async options=>{
    await new Promise<void>((_resolve,reject)=>options.signal!.addEventListener('abort',()=>reject(new Error('synthetic cancelled')),{once:true}));
    return open(options);
  };
  const pending=service.ensure({...scope,id:'cancelled'});void pending.catch(()=>{});
  await new Promise(resolve=>setImmediate(resolve));
  await service.close({...scope,terminal_id:'cancelled'});
  await assert.rejects(pending,/synthetic cancelled/);
  ports.openLocal=open;
  const next=await service.ensure({...scope,id:'new'});
  assert.equal(next.name,'Terminal 1');assert.equal(calls.local,1);
  assert.equal((await service.ensure({...scope,id:'cancelled'})).id,'cancelled');
  assert.equal(calls.local,1);assert.deepEqual(calls.input,[]);
});

test('terminal numbering fills active-node gaps and never renames surviving terminals',async t=>{
  const {service,calls}=await fixture(t);
  assert.equal((await service.create({...scope,id:'one'})).name,'Terminal 1');
  assert.equal((await service.create({...scope,id:'two'})).name,'Terminal 2');
  assert.equal((await service.create({...scope,id:'remote',node_id:'server'})).name,'Terminal 1');
  await service.close({...scope,terminal_id:'one'});
  assert.equal((await service.create({...scope,id:'replacement'})).name,'Terminal 1');
  assert.equal((await service.get({...scope,terminal_id:'two'})).name,'Terminal 2');
  calls.options!.onExit({code:0});
  assert.equal((await service.create({...scope,id:'after-natural-exit'})).name,'Terminal 1');
  assert.equal((await service.list(scope)).terminals.length,5,'metadata retains closed history');
});

test('lifecycle closure reasons survive restart while explicit user close remains exited',async t=>{
  const {service,db,ports}=await fixture(t);
  await service.create({...scope,id:'explicit'});await service.close({...scope,terminal_id:'explicit'});
  await service.create({...scope,id:'node',node_id:'server'});await service.closeNode('server');
  await service.create({...scope,id:'project'});await service.closeProject(scope.project_id);
  await service.create({...scope,id:'app'});await service.closeAll();
  const restored=new Terminals(db,ports);
  assert.equal((await restored.get({...scope,terminal_id:'explicit'})).status,'exited');
  assert.equal((await restored.get({...scope,terminal_id:'explicit'})).error,undefined);
  for(const [id,reason]of [['node','TERMINAL_NODE_DISCONNECTED'],['project','TERMINAL_PROJECT_CLOSED'],['app','TERMINAL_APP_CLOSED']]){
    const record=await restored.get({...scope,terminal_id:id});
    assert.equal(record.status,'disconnected');assert.equal(record.error?.code,reason);
  }
  await restored.closeAll();
});

test('explicitly closing restart history marks it exited without reopening a PTY',async t=>{
  const {service,calls,db,ports}=await fixture(t);
  await service.ensure({...scope,id:'historical'});await service.closeAll();
  const restored=new Terminals(db,ports);
  const history=await restored.get({...scope,terminal_id:'historical'});
  assert.equal(history.status,'disconnected');assert.equal(history.error?.code,'TERMINAL_APP_CLOSED');
  assert.equal((await restored.close({...scope,terminal_id:'historical'})).status,'exited');
  assert.equal((await restored.get({...scope,terminal_id:'historical'})).status,'exited');
  assert.equal((await restored.ensure({...scope,id:'historical'})).status,'exited');
  const restartedAgain=new Terminals(db,ports);
  assert.equal((await restartedAgain.get({...scope,terminal_id:'historical'})).status,'exited');
  assert.equal(calls.local,1);assert.equal(calls.close,1);assert.deepEqual(calls.input,[]);
  await restored.closeAll();await restartedAgain.closeAll();
});

test('terminal attach replays ordered UTF8 output and never retries or replays keyboard input',async t=>{
  const {service,calls}=await fixture(t);const created=await service.create({...scope,id:'terminal'});
  const bytes=Buffer.from('中文\r\n');calls.options!.onData(bytes.subarray(0,2));calls.options!.onData(bytes.subarray(2));
  const events:any[]=[];const a=await service.attach({...scope,terminal_id:'terminal'},event=>events.push(event));
  assert.equal(a.replay.map(frame=>frame.data).join(''),'中文\r\n');assert.equal(a.replay.at(-1)?.seq,bytes.length);
  await a.write({epoch:created.epoch,input_seq:1,data:'echo hello\r'});
  await assert.rejects(a.write({epoch:created.epoch,input_seq:1,data:'echo hello\r'}),{code:'TERMINAL_INPUT_SEQUENCE'});
  await assert.rejects(a.write({epoch:'old-epoch',input_seq:2,data:'forbidden'}),{code:'TERMINAL_INPUT_SEQUENCE'});
  const b=await service.attach({...scope,terminal_id:'terminal',epoch:created.epoch,after_seq:bytes.length},()=>{});
  assert.equal(b.replay.length,0);assert.equal(events.at(-1).type,'detached');
  await assert.rejects(a.write({epoch:created.epoch,input_seq:2,data:'old socket'}),{code:'TERMINAL_DETACHED'});
  await b.write({epoch:created.epoch,input_seq:1,data:'new socket'});
  assert.deepEqual(calls.input,['echo hello\r','new socket']);b.detach();assert.equal(calls.close,0);
});

test('terminal output backpressure releases on ACK/detach and bounded replay announces gaps',async t=>{
  const {service,calls}=await fixture(t);const record=await service.create({...scope,id:'terminal'});
  const a=await service.attach({...scope,terminal_id:'terminal'},()=>{});
  calls.options!.onData(Buffer.alloc(600*1024,65));assert.equal(calls.pause,1);
  a.ack((await service.get({...scope,terminal_id:'terminal'})).last_seq);assert.equal(calls.resume,1);
  calls.options!.onData(Buffer.alloc(600*1024,66));assert.equal(calls.pause,2);a.detach();assert.equal(calls.resume,2);
  calls.options!.onData(Buffer.alloc(5*1024*1024,67));
  const b=await service.attach({...scope,terminal_id:'terminal',epoch:record.epoch,after_seq:1},()=>{});
  assert.equal(b.gap,true);assert.ok(b.replay.reduce((sum,frame)=>sum+Buffer.byteLength(frame.data),0)<=4*1024*1024);
  await service.close({...scope,terminal_id:'terminal'});assert.equal(calls.close,1);
  await assert.rejects(service.attach({...scope,terminal_id:'terminal'},()=>{}),{code:'TERMINAL_DISCONNECTED'});
});

test('backend restart keeps terminal metadata but never recreates shell or restores secret transcript',async t=>{
  const {service,calls,db,ports}=await fixture(t);await service.create({...scope,id:'terminal'});
  calls.options!.onData(Buffer.from('private-terminal-output'));
  const rows=JSON.stringify(db.prepare('SELECT * FROM user_terminals').all());assert.equal(rows.includes('private-terminal-output'),false);
  const restored=new Terminals(db,ports);assert.equal((await restored.get({...scope,terminal_id:'terminal'})).status,'disconnected');
  assert.equal(calls.local,1);await assert.rejects(restored.attach({...scope,terminal_id:'terminal'},()=>{}),{code:'TERMINAL_DISCONNECTED'});await restored.closeAll();
});

test('SSH terminal requests PTY for execution user and releases only its channel lease',async()=>{
  const channel=new EventEmitter() as any;channel.close=()=>channel.emit('close');let released=0,captured:any;
  const client={exec:(command:string,options:unknown,callback:Function)=>{captured={command,options};callback(null,channel);}};
  const nodes=Object.create(Nodes.prototype) as any;
  nodes.config=()=>({username:'root',execution_user:'worker'});nodes.pools=new Map([['server',{acquire:async()=>({client,release:()=>released++})}]]);
  assert.equal(await nodes.openTerminal('server',{project_id:'project',cols:120,rows:40}),channel);
  assert.equal(captured.command,"exec runuser -l 'worker'");assert.deepEqual(captured.options,{pty:{term:'xterm-256color',cols:120,rows:40}});
  channel.emit('error',new Error('lost'));channel.emit('close');assert.equal(released,1);
});

test('interactive SSH leases reserve control capacity and cannot head-block a stop request',async t=>{
  class Socket extends EventEmitter{end(){this.emit('close');return this;}destroy(){return this.end();}}
  const pool=new SshPool(async()=>new Socket() as unknown as Client,{max_connections:1,channels_per_connection:2});t.after(()=>pool.close());
  pool.adopt(new Socket() as unknown as Client);const first=await pool.acquire('one','interactive');
  const abort=new AbortController();const second=pool.acquire('two','interactive',abort.signal);let admitted=false;void second.then(()=>{admitted=true;},()=>{});
  const control=await pool.acquire('stop','control');assert.equal(admitted,false);control.release();first.release();(await second).release();
});
