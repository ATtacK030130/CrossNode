import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {createServer,request} from 'node:http';
import {connect,type Socket} from 'node:net';
import {Nodes} from '../packages/coordinator/src/nodes.ts';

test('native OAuth callback binds its exact port and drains the already accepted HTTP response',async t=>{
  const db=new DatabaseSync(':memory:'),nodes=new Nodes(db);
  let received!:()=>void,finish!:()=>void;
  const callback=new Promise<void>(resolve=>{received=resolve;});
  const responseReady=new Promise<void>(resolve=>{finish=resolve;});
  const sockets=new Set<Socket>();
  const server=createServer(async(_request,response)=>{response.setHeader('connection','close');received();await responseReady;response.end('Native OAuth completed.');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.2',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const destination=address.port;
  (nodes as any).live.set('fixture',{forwardOut:(_source:string,_port:number,host:string,port:number,reply:(error:unknown,socket:Socket)=>void)=>{
    assert.equal(host,'127.0.0.1');assert.equal(port,destination);
    const socket=connect({host:'127.0.0.2',port},()=>reply(null,socket));sockets.add(socket);socket.once('close',()=>sockets.delete(socket));
  },end:()=>{for(const socket of sockets)socket.destroy();}});
  const forward=await nodes.forwardToRemote('fixture',destination,{host:'127.0.0.1',local_port:destination});
  t.after(async()=>{await forward.close();nodes.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  assert.equal(forward.localPort,destination);
  const body=new Promise<string>((resolve,reject)=>{const req=request({host:'127.0.0.1',port:destination,path:'/callback/owned?state=unchanged',headers:{connection:'close'}},res=>{let bytes='';res.on('data',chunk=>{bytes+=chunk;});res.on('end',()=>resolve(bytes));res.on('error',reject);});req.on('error',reject);req.end();});
  await callback;
  let drained=false;const draining=forward.close({drain:true}).then(()=>{drained=true;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(drained,false,'The completion notification must not discard the browser response.');
  finish();assert.equal(await body,'Native OAuth completed.');await draining;
  assert.equal(sockets.size,0);
});

test('an occupied callback port is reported and never replaced with a random port',async t=>{
  const db=new DatabaseSync(':memory:'),nodes=new Nodes(db),server=createServer();
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  t.after(async()=>{nodes.close();await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();});
  await assert.rejects(nodes.forwardToRemote('fixture',address.port,{local_port:address.port}),{code:'EADDRINUSE'});
  await assert.rejects(nodes.forwardToRemote('fixture',address.port,{local_port:0}),{code:'INVALID_REQUEST'});
});
