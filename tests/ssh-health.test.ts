import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createTcpServer, connect, type Socket } from 'node:net';
import ssh2 from 'ssh2';
import { SshProgressHealth, sshProgressConnectOptions, SSH_PROGRESS_TIMEOUT_MS } from '../packages/coordinator/src/ssh-health.ts';

test('window confirmations keep a slow upload alive beyond several former keepalive deadlines', t => {
  let now=0,failures=0;
  const health=new SshProgressHealth(()=>failures++,()=>now);t.after(()=>health.stop());health.start();
  for(now=10_000;now<=180_000;now+=10_000){
    health.observe('Outbound: Sending ping (GLOBAL_REQUEST: keepalive@openssh.com)');
    health.observe('Inbound: CHANNEL_WINDOW_ADJUST (r:1, 131072)');health.check();
  }
  assert.equal(failures,0,'a delayed ping response does not negate proven upload progress');
  now+=SSH_PROGRESS_TIMEOUT_MS;health.check();assert.equal(failures,1);
});

test('downstream application heartbeats cannot conceal an upstream blackhole', t => {
  let now=0,failures=0;
  const health=new SshProgressHealth(()=>failures++,()=>now);t.after(()=>health.stop());health.start();
  for(now=500;now<SSH_PROGRESS_TIMEOUT_MS;now+=500){
    health.observe('Inbound: CHANNEL_DATA (r:0, 123)');health.check();assert.equal(failures,0);
  }
  health.observe('Inbound: CHANNEL_DATA (r:0, 123)');health.check();
  assert.equal(failures,1);now+=60_000;health.check();assert.equal(failures,1,'termination is reported once');
});

test('small acknowledged chunks and idle ping replies count without waiting for a full SSH window', t => {
  let now=0,failures=0;
  const health=new SshProgressHealth(()=>failures++,()=>now);t.after(()=>health.stop());health.start();
  const acknowledgements=[
    'Inbound: CHANNEL_OPEN (s:7, forwarded-tcpip)',
    'Inbound: CHANNEL_OPEN_CONFIRMATION (r:3, s:8)',
    'Inbound: CHANNEL_SUCCESS (r:3)',
    'Inbound: CHANNEL_EOF (r:3)',
    'Inbound: CHANNEL_CLOSE (r:3)',
    'Inbound: REQUEST_SUCCESS',
    'Inbound: Received REQUEST_FAILURE',
  ];
  for(const line of acknowledgements){now+=35_000;health.observe(line);health.check();}
  assert.equal(failures,0);health.stop();now+=100_000;health.check();assert.equal(failures,0);
});

test('outbound bytes, socket activity text, and malformed metadata are not peer acknowledgements', t => {
  let now=0,failures=0;
  const health=new SshProgressHealth(()=>failures++,()=>now);t.after(()=>health.stop());health.start();now=SSH_PROGRESS_TIMEOUT_MS-1;
  for(const line of ['Outbound: Sending CHANNEL_DATA (r:1, 32768)','Socket connected','Inbound: CHANNEL_WINDOW_ADJUST (r:1, 0)','anything Inbound: REQUEST_SUCCESS','Inbound: CHANNEL_DATA (r:0, 10000)'])health.observe(line);
  now=SSH_PROGRESS_TIMEOUT_MS;health.check();assert.equal(failures,1);
});

test('pinned ssh2 public debug metadata confirms real channel progress and keepalive replies', { timeout:10_000 }, async t => {
  const keys=ssh2.utils.generateKeyPairSync('ed25519');
  const peers=new Set<ssh2.Connection>();
  const server=new ssh2.Server({hostKeys:[keys.private]},peer=>{
    peers.add(peer);peer.on('error',()=>{});peer.once('close',()=>peers.delete(peer));
    peer.on('authentication',context=>context.accept());
    peer.on('session',accept=>{
      const session=accept();session.on('exec',acceptExec=>{
        const stream=acceptExec();let bytes=0;
        stream.on('data',(chunk:Buffer)=>{bytes+=chunk.length;});
        stream.on('end',()=>{stream.end(String(bytes));stream.exit(0);});
      });
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const client=new ssh2.Client(),observed:string[]=[];
  t.after(async()=>{client.destroy();for(const peer of peers)peer.end();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const options=sshProgressConnectOptions(client);
  client.on('error',()=>{});
  const ready=once(client,'ready');
  client.connect({host:'127.0.0.1',port:address.port,username:'synthetic',password:'fixture',hostVerifier:()=>true,
    ...options,keepaliveInterval:50,debug:line=>{options.debug!(line);if(line.startsWith('Inbound:'))observed.push(line);}});
  await ready;
  const channel=await new Promise<ssh2.ClientChannel>((resolve,reject)=>client.exec('fixture',(error,stream)=>error?reject(error):resolve(stream)));
  let result='';channel.on('data',(bytes:Buffer)=>result+=bytes.toString());
  const closed=once(channel,'close');channel.end(Buffer.alloc(3*1024*1024));await closed;
  assert.equal(result,String(3*1024*1024));
  const until=Date.now()+1500;
  while(!observed.some(line=>line==='Inbound: Received REQUEST_FAILURE')&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(observed.some(line=>/^Inbound: CHANNEL_WINDOW_ADJUST \(r:\d+, [1-9]\d*\)$/.test(line)));
  assert.ok(observed.some(line=>/^Inbound: CHANNEL_OPEN_CONFIRMATION/.test(line)));
  assert.ok(observed.some(line=>/^Inbound: CHANNEL_CLOSE/.test(line)));
  assert.ok(observed.includes('Inbound: Received REQUEST_FAILURE'),'actual ssh2 keepalive reply format remains supported');
});

test('actual SSH upstream blackhole closes while downstream heartbeat bytes still arrive', { timeout:8_000 }, async t => {
  let now=0,dropUploads=false,heartbeats=0;
  t.mock.method(performance,'now',()=>now);
  const keys=ssh2.utils.generateKeyPairSync('ed25519'),peers=new Set<ssh2.Connection>(),sockets=new Set<Socket>();
  const timers=new Set<ReturnType<typeof setInterval>>();
  const server=new ssh2.Server({hostKeys:[keys.private]},peer=>{
    peers.add(peer);peer.on('error',()=>{});peer.once('close',()=>peers.delete(peer));
    peer.on('authentication',context=>context.accept());
    peer.on('session',accept=>accept().on('exec',acceptExec=>{
      const stream=acceptExec(),heartbeat=setInterval(()=>stream.write('heartbeat\n'),20);
      timers.add(heartbeat);
      stream.on('error',()=>{});stream.once('close',()=>clearInterval(heartbeat));
    }));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const proxy=createTcpServer(downstream=>{
    const upstream=connect(address.port,'127.0.0.1');sockets.add(downstream);sockets.add(upstream);
    downstream.on('data',chunk=>{if(!dropUploads)upstream.write(chunk);});upstream.pipe(downstream);
    for(const socket of [downstream,upstream]){socket.on('error',()=>{});socket.on('close',()=>{downstream.destroy();upstream.destroy();});}
  });
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const proxyAddress=proxy.address();assert.ok(proxyAddress&&typeof proxyAddress!=='string');
  const client=new ssh2.Client();
  t.after(async()=>{for(const timer of timers)clearInterval(timer);client.destroy();for(const socket of sockets)socket.destroy();for(const peer of peers)peer.end();
    await Promise.all([new Promise<void>(resolve=>proxy.close(()=>resolve())),new Promise<void>(resolve=>server.close(()=>resolve()))]);});
  const options=sshProgressConnectOptions(client),ready=once(client,'ready');
  client.connect({host:'127.0.0.1',port:proxyAddress.port,username:'synthetic',password:'fixture',hostVerifier:()=>true,...options,keepaliveInterval:20});
  await ready;
  const channel=await new Promise<ssh2.ClientChannel>((resolve,reject)=>client.exec('fixture',(error,stream)=>error?reject(error):resolve(stream)));
  channel.on('error',()=>{});channel.on('data',()=>heartbeats++);
  await once(channel,'data');
  const stalled=once(client,'error'),closed=once(client,'close').catch(()=>{});
  dropUploads=true;
  // Drain replies that were already in the local kernel before the fault.
  await new Promise(resolve=>setTimeout(resolve,100));
  now=SSH_PROGRESS_TIMEOUT_MS+1;
  const [error]=await stalled;await closed;
  assert.equal(error.level,'client-timeout');
  assert.match(error.message,/stopped acknowledging transport progress/);
  assert.ok(heartbeats>2,'the downstream direction stayed active until health termination');
});
