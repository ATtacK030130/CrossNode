import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nodeRuntimeHash,type Nodes} from '../packages/coordinator/src/nodes.ts';
import {acquireRemoteToolForward,type RemoteToolForwardOptions} from '../packages/coordinator/src/remote-tool-forwards.ts';
import type {SshTransportClose} from '../packages/coordinator/src/runtime-transport-loss.ts';

const reason:SshTransportClose={source:'ssh_connection',underlying_code:'ECONNRESET',had_error:true};
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
function fixture(){
  const config:any={id:'cloud',remote_node:'/usr/bin/node',remote_root:'/home/dev/crossnode',username:'dev',remote_platform:'linux'};
  type Call={id:string;localPort:number;requestedPort:number;options:any;closes:number;remotePort:number;resolve:()=>void;reject:(error:unknown)=>void};
  const calls:Call[]=[];
  const nodes={config:(id:string)=>({...config,id}),forward:(id:string,localPort:number,requestedPort:number,options:any)=>new Promise<any>((resolve,reject)=>{
    const call:Call={id,localPort,requestedPort,options,closes:0,remotePort:41000+calls.length,
      resolve:()=>resolve({remotePort:call.remotePort,close:async()=>{call.closes++;}}),reject};calls.push(call);
  })} as unknown as Nodes;
  const options=(overrides:Partial<RemoteToolForwardOptions>={}):RemoteToolForwardOptions=>({nodes,nodeId:'cloud',nodeRuntimeHash:nodeRuntimeHash(nodes.config('cloud')),
    projectId:'project-a',hostPort:12345,signal:new AbortController().signal,...overrides});
  return{nodes,config,calls,options};
}

test('concurrent conversations reuse one project tunnel and the last release closes it once',async()=>{
  const f=fixture(),a=acquireRemoteToolForward(f.options()),b=acquireRemoteToolForward(f.options());
  await tick();assert.equal(f.calls.length,1);assert.equal(f.calls[0].options.project_id,'project-a');
  assert.equal(f.calls[0].requestedPort,0);f.calls[0].resolve();
  const [one,two]=await Promise.all([a,b]);assert.equal(one.remotePort,two.remotePort);
  await one.close();await one.close();assert.equal(f.calls[0].closes,0);
  const three=await acquireRemoteToolForward(f.options());assert.equal(f.calls.length,1);
  await two.close();assert.equal(f.calls[0].closes,0);await three.close();await three.close();assert.equal(f.calls[0].closes,1);
});

test('one waiting borrower can cancel without aborting another borrower opening the same tunnel',async()=>{
  const f=fixture(),abort=new AbortController();
  const one=acquireRemoteToolForward(f.options({signal:abort.signal})),rejected=assert.rejects(one,{code:'CANCELLED'});
  const two=acquireRemoteToolForward(f.options());await tick();abort.abort();await rejected;
  assert.equal(f.calls[0].options.signal.aborted,false);f.calls[0].resolve();const handle=await two;
  assert.equal(f.calls[0].closes,0);await handle.close();assert.equal(f.calls[0].closes,1);
});

test('all cancelled borrowers retire their opening and a late success is closed without touching the next generation',async()=>{
  const f=fixture(),a=new AbortController(),b=new AbortController();
  const one=acquireRemoteToolForward(f.options({signal:a.signal})),two=acquireRemoteToolForward(f.options({signal:b.signal}));
  const checks=Promise.all([assert.rejects(one,{code:'CANCELLED'}),assert.rejects(two,{code:'CANCELLED'})]);
  await tick();a.abort();b.abort();await checks;assert.equal(f.calls[0].options.signal.aborted,true);
  const next=acquireRemoteToolForward(f.options());await tick();assert.equal(f.calls.length,2);
  f.calls[0].resolve();await tick();assert.equal(f.calls[0].closes,1);assert.equal(f.calls[1].closes,0);
  f.calls[1].resolve();const handle=await next;await handle.close();assert.equal(f.calls[1].closes,1);
});

test('cancelling one active borrower releases only its reference and sends no disconnect notification',async()=>{
  const f=fixture(),abort=new AbortController();let notifications=0;
  const a=acquireRemoteToolForward(f.options({signal:abort.signal,onDisconnect:()=>notifications++}));
  const b=acquireRemoteToolForward(f.options({onDisconnect:()=>notifications++}));
  await tick();f.calls[0].resolve();const [one,two]=await Promise.all([a,b]);
  abort.abort();await one.close();assert.equal(f.calls[0].closes,0);assert.equal(notifications,0);
  await two.close();assert.equal(f.calls[0].closes,1);assert.equal(notifications,0);
});

test('disconnect notifies each borrower once and old callbacks or close calls cannot retire a replacement',async()=>{
  const f=fixture(),seen:string[]=[];
  const a=acquireRemoteToolForward(f.options({onDisconnect:value=>{assert.deepEqual(value,reason);seen.push('a');throw Error('observer failure');}}));
  const b=acquireRemoteToolForward(f.options({onDisconnect:()=>seen.push('b')}));
  await tick();f.calls[0].resolve();const [one,two]=await Promise.all([a,b]);f.calls[0].options.on_disconnect(reason);await tick();
  assert.deepEqual(seen,['a','b']);assert.equal(f.calls[0].closes,1);
  const next=acquireRemoteToolForward(f.options({onDisconnect:()=>seen.push('new')}));await tick();f.calls[1].resolve();const replacement=await next;
  f.calls[0].options.on_disconnect(reason);await one.close();await two.close();assert.deepEqual(seen,['a','b']);assert.equal(f.calls[1].closes,0);
  await replacement.close();assert.equal(f.calls[1].closes,1);
});

test('disconnect during opening rejects that generation and closes its late handle',async()=>{
  const f=fixture();let notifications=0;
  const opening=acquireRemoteToolForward(f.options({onDisconnect:()=>notifications++}));const checked=assert.rejects(opening,{code:'DISCONNECTED'});
  await tick();f.calls[0].options.on_disconnect(reason);await checked;assert.equal(notifications,1);
  f.calls[0].resolve();await tick();assert.equal(f.calls[0].closes,1);f.calls[0].options.on_disconnect(reason);assert.equal(notifications,1);
});

test('project, Host port, node identity and Nodes instance keep separate forwarding ownership',async()=>{
  const f=fixture(),other=fixture();
  const requests=[acquireRemoteToolForward(f.options()),acquireRemoteToolForward(f.options({projectId:'project-b'})),
    acquireRemoteToolForward(f.options({hostPort:12346})),acquireRemoteToolForward(f.options({nodeId:'another',nodeRuntimeHash:nodeRuntimeHash(f.nodes.config('another'))})),
    acquireRemoteToolForward(other.options())];
  await tick();assert.equal(f.calls.length,4);assert.equal(other.calls.length,1);
  for(const call of [...f.calls,...other.calls])call.resolve();const handles=await Promise.all(requests);
  await Promise.all(handles.map(handle=>handle.close()));assert.deepEqual([...f.calls,...other.calls].map(call=>call.closes),[1,1,1,1,1]);
});

test('changed node configuration rejects old requests but old handles remain independently releasable',async()=>{
  const f=fixture(),oldOptions=f.options(),oldOpening=acquireRemoteToolForward(oldOptions);await tick();f.calls[0].resolve();const old=await oldOpening;
  f.config.remote_node='/usr/local/bin/node';
  await assert.rejects(acquireRemoteToolForward(oldOptions),{code:'NODE_CONFIG_CHANGED'});assert.equal(f.calls.length,1);assert.equal(f.calls[0].closes,0);
  const updated=acquireRemoteToolForward(f.options());await tick();assert.equal(f.calls.length,2);f.calls[1].resolve();const current=await updated;
  await old.close();assert.equal(f.calls[0].closes,1);assert.equal(f.calls[1].closes,0);await current.close();
});

test('configuration drift while opening rejects every waiting borrower and closes the stale route',async()=>{
  const f=fixture(),one=acquireRemoteToolForward(f.options()),two=acquireRemoteToolForward(f.options());
  const checked=Promise.all([assert.rejects(one,{code:'NODE_CONFIG_CHANGED'}),assert.rejects(two,{code:'NODE_CONFIG_CHANGED'})]);
  await tick();f.config.remote_root='/home/dev/changed';f.calls[0].resolve();await checked;await tick();assert.equal(f.calls[0].closes,1);
});

test('an already cancelled request does not create a forward or connect a node',async()=>{
  const f=fixture(),abort=new AbortController();abort.abort();
  await assert.rejects(acquireRemoteToolForward(f.options({signal:abort.signal})),{code:'CANCELLED'});await tick();assert.equal(f.calls.length,0);
});

test('cancelling every borrower before dispatch avoids opening any SSH forward',async()=>{
  const f=fixture(),abort=new AbortController(),opening=acquireRemoteToolForward(f.options({signal:abort.signal}));
  const checked=assert.rejects(opening,{code:'CANCELLED'});abort.abort();await checked;await tick();assert.equal(f.calls.length,0);
});

test('forward opening failures settle all borrowers and a later caller may make one new attempt',async()=>{
  const f=fixture(),one=acquireRemoteToolForward(f.options()),two=acquireRemoteToolForward(f.options());
  const checked=Promise.all([assert.rejects(one,{code:'NODE_STOPPED'}),assert.rejects(two,{code:'NODE_STOPPED'})]);
  await tick();f.calls[0].reject(Object.assign(Error('manual stop retained'),{code:'NODE_STOPPED'}));await checked;
  const next=acquireRemoteToolForward(f.options());await tick();assert.equal(f.calls.length,2);f.calls[1].resolve();await(await next).close();
});
