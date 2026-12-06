import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createServer as createHttpServer} from 'node:http';
import {connect as tcpConnect,type Socket} from 'node:net';
import {once} from 'node:events';
import ssh2 from 'ssh2';
import {Nodes} from '../packages/coordinator/src/nodes.ts';

async function until(predicate:()=>boolean){const deadline=Date.now()+2500;while(!predicate()){if(Date.now()>deadline)throw Error('Synthetic SSH condition timed out');await new Promise(resolve=>setTimeout(resolve,10));}}
async function fixture(t:TestContext){
  const keys={private:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs1'}).toString()};
  const parsed=ssh2.utils.parseKey(keys.private);if(parsed instanceof Error)throw parsed;
  const db=new DatabaseSync(':memory:');const nodes=new Nodes(db);
  const clients=new Set<ssh2.Connection>(),channels=new Set<ssh2.ServerChannel>(),upstreams=new Set<Socket>();
  const ptys:Array<{cols:number;rows:number;term:string}>=[],sizes:Array<{cols:number;rows:number}>=[],commands:string[]=[],forwards:Array<{destIP:string;destPort:number}>=[];
  let authenticationCount=0,delayForward=false,acceptDelayed:(()=>void)|undefined;
  const own=(channel:ssh2.ServerChannel)=>{channels.add(channel);channel.on('error',()=>{});channel.once('close',()=>channels.delete(channel));return channel;};
  const server=new ssh2.Server({hostKeys:[keys.private]},connection=>{
    clients.add(connection);connection.on('error',()=>{});connection.once('close',()=>clients.delete(connection));
    connection.on('authentication',ctx=>{if(ctx.method==='password'&&ctx.username==='fixture'&&ctx.password==='synthetic-terminal-only'){authenticationCount++;ctx.accept();}else ctx.reject();});
    connection.on('ready',()=>{
      connection.on('session',accept=>{
        const session=accept();
        session.on('pty',(ok,_reject,info)=>{ptys.push({cols:info.cols,rows:info.rows,term:info.term});ok();});
        session.on('window-change',(ok,_reject,info)=>{sizes.push({cols:info.cols,rows:info.rows});ok?.();});
        session.on('exec',(acceptExec,_reject,info)=>{
          commands.push(info.command);const channel=own(acceptExec());
          if(info.command==='control-check'){channel.end('control-ok');channel.exit(0);return;}
          channel.on('data',(data:Buffer)=>channel.write('typed:'+data.toString('utf8')));
          channel.write('terminal-ready\r\n');
        });
      });
      connection.on('tcpip',(accept,_reject,info)=>{
        forwards.push({destIP:info.destIP,destPort:info.destPort});
        const open=()=>{
          const channel=own(accept());
          const upstream=tcpConnect({host:info.destIP,port:info.destPort});upstreams.add(upstream);
          upstream.on('error',()=>channel.destroy());upstream.once('close',()=>{upstreams.delete(upstream);channel.unpipe(upstream);channel.resume();channel.destroy();});
          channel.once('close',()=>upstream.destroy());channel.pipe(upstream).pipe(channel);
        };
        if(delayForward)acceptDelayed=open;else open();
      });
    });
  });
  server.on('error',()=>{});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  nodes.register({id:'server',name:'Synthetic SSH',host:'127.0.0.1',port:address.port,username:'fixture',execution_user:'worker',
    host_key_sha256:'SHA256:'+createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/,''),remote_root:'/tmp/fixture'});
  nodes.configurePool('server',0,{max_connections:1,channels_per_connection:8});
  await nodes.connect('server',{password:'synthetic-terminal-only'});
  t.after(async()=>{nodes.close();for(const channel of channels)channel.destroy();for(const socket of upstreams)socket.destroy();for(const client of clients)client.end();await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  return {nodes,ptys,sizes,commands,forwards,channels,upstreams,get authentications(){return authenticationCount;},
    delay(){delayForward=true;},release(){assert.ok(acceptDelayed);acceptDelayed();acceptDelayed=undefined;},get pending(){return !!acceptDelayed;}};
}

test('real synthetic SSH PTY transmits input/resize and leaves pooled control connection alive', {timeout:15000},async t=>{
  const f=await fixture(t);const original=f.nodes.client('server');
  const terminal=await f.nodes.openTerminal('server',{project_id:'project',cols:100,rows:30});let output='';terminal.on('data',(data:Buffer)=>output+=data.toString());terminal.on('error',()=>{});
  terminal.write('hello\r');terminal.setWindow(48,132,0,0);
  await until(()=>output.includes('typed:hello\r')&&f.sizes.length===1);
  assert.deepEqual(f.ptys,[{cols:100,rows:30,term:'xterm-256color'}]);
  assert.deepEqual(f.sizes,[{cols:132,rows:48}]);assert.equal(f.commands[0],"exec runuser -l 'worker'");
  const closed=once(terminal,'close');terminal.close();await closed;
  await until(()=>f.nodes.poolStatus('server').active_channels===0);
  const control=await f.nodes.exec('server','control-check',{project_id:'project'});let text='';control.on('data',(data:Buffer)=>text+=data.toString());await once(control,'close');
  assert.equal(text,'control-ok');assert.equal(f.nodes.client('server'),original);assert.equal(f.authentications,1);
});

test('real synthetic SSH forwardOut serves only requested loopback endpoint and cleans owned channels', {timeout:15000},async t=>{
  const f=await fixture(t);const http=createHttpServer((_req,res)=>{res.setHeader('connection','close');res.end('synthetic-preview');});
  await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{http.closeAllConnections();http.close(()=>resolve());}));
  const address=http.address();assert.ok(address&&typeof address!=='string');
  const forward=await f.nodes.forwardToRemote('server',address.port,{project_id:'project'});t.after(()=>forward.close());
  const response=await fetch('http://127.0.0.1:'+forward.localPort+'/');assert.equal(await response.text(),'synthetic-preview');
  assert.deepEqual(f.forwards,[{destIP:'127.0.0.1',destPort:address.port}]);await forward.close();
  await until(()=>f.nodes.poolStatus('server').active_channels===0&&f.channels.size===0&&f.upstreams.size===0).catch(error=>{
    throw new Error(String(error)+' '+JSON.stringify({pool:f.nodes.poolStatus('server').active_channels,channels:[...f.channels].map((c:any)=>({incoming:c.incoming?.state,outgoing:c.outgoing?.state,readable:c.readable})),upstreams:f.upstreams.size}));
  });
  assert.equal(f.authentications,1);assert.equal(f.nodes.get('server').connected,true);
  const socket=tcpConnect({host:'127.0.0.1',port:forward.localPort});const [error]=await once(socket,'error');assert.equal((error as NodeJS.ErrnoException).code,'ECONNREFUSED');socket.destroy();
});

test('cancelled forward closes its listener and late SSH open instead of leaking pool capacity', {timeout:15000},async t=>{
  const f=await fixture(t);f.delay();const http=createHttpServer((_req,res)=>res.end('late'));
  await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{http.closeAllConnections();http.close(()=>resolve());}));
  const address=http.address();assert.ok(address&&typeof address!=='string');const abort=new AbortController();
  const forward=await f.nodes.forwardToRemote('server',address.port,{project_id:'project',signal:abort.signal});t.after(()=>forward.close());
  const socket=tcpConnect({host:'127.0.0.1',port:forward.localPort});socket.on('error',()=>{});await once(socket,'connect');socket.write('GET / HTTP/1.0\r\n\r\n');
  await until(()=>f.pending);abort.abort();await forward.close();await until(()=>socket.destroyed);
  // Assert before the server answers: cancellation cannot retain a channel
  // lease indefinitely just because the peer never confirms forwardOut.
  await until(()=>f.nodes.poolStatus('server').active_channels===0);
  assert.equal(f.pending,true);
  f.release();await until(()=>f.nodes.poolStatus('server').active_channels===0&&f.channels.size===0&&f.upstreams.size===0);
  assert.equal(f.nodes.get('server').connected,true);assert.equal(f.authentications,1);
});

test('closing only the browser socket releases a pending SSH open and its late reply', {timeout:15000},async t=>{
  const f=await fixture(t);f.delay();const http=createHttpServer((_req,res)=>res.end('late'));
  await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>{http.closeAllConnections();http.close(()=>resolve());}));
  const address=http.address();assert.ok(address&&typeof address!=='string');
  const forward=await f.nodes.forwardToRemote('server',address.port,{project_id:'project'});t.after(()=>forward.close());
  const socket=tcpConnect({host:'127.0.0.1',port:forward.localPort});socket.on('error',()=>{});await once(socket,'connect');
  socket.write('GET / HTTP/1.0\r\n\r\n');
  await until(()=>f.pending);assert.equal(f.nodes.poolStatus('server').active_channels,1);
  socket.destroy();
  await until(()=>f.nodes.poolStatus('server').active_channels===0);
  assert.equal(f.pending,true,'SSH has not answered, but the browser no longer owns the lease');
  f.release();await until(()=>f.nodes.poolStatus('server').active_channels===0&&f.channels.size===0&&f.upstreams.size===0);
  assert.equal(f.nodes.get('server').connected,true);assert.equal(f.authentications,1);
});

test('delayed SSH preview preserves ordered binary upload across the initial-buffer watermark', {timeout:15000},async t=>{
  const f=await fixture(t);f.delay();
  const body=Buffer.alloc(256*1024+37);for(let i=0;i<body.length;i++)body[i]=(i*73+(i>>>8))&255;
  const expected=createHash('sha256').update(body).digest('hex');
  let received=Buffer.alloc(0);
  const http=createHttpServer((req,res)=>{
    const chunks:Buffer[]=[];req.on('data',chunk=>chunks.push(chunk));
    req.on('end',()=>{received=Buffer.concat(chunks);res.setHeader('connection','close');res.end(createHash('sha256').update(received).digest('hex'));});
  });
  await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>{http.closeAllConnections();http.close(()=>resolve());}));
  const address=http.address();assert.ok(address&&typeof address!=='string');
  const forward=await f.nodes.forwardToRemote('server',address.port,{project_id:'project'});t.after(()=>forward.close());
  const response=fetch('http://127.0.0.1:'+forward.localPort+'/',{method:'POST',body,signal:AbortSignal.timeout(8000)});
  await until(()=>f.pending);
  // Let the real TCP socket accumulate the initial bytes before admitting SSH.
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(received.length,0,'upstream cannot consume the pre-channel request');
  f.release();
  assert.equal(await(await response).text(),expected);
  assert.deepEqual(received,body,'initial buffered bytes and later backpressured chunks retain exact order');
  await until(()=>f.nodes.poolStatus('server').active_channels===0&&f.channels.size===0&&f.upstreams.size===0);
});
