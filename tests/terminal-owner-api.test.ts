import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {WebSocket} from 'ws';
import {createFixture} from '../scripts/fixture.ts';
import {Host} from '../packages/p0-host/src/host.ts';
import {WorkbenchServer} from '../packages/workbench/server.ts';

async function setup(t:any){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'crossnode-terminal-owner-'));
 const fixture=await createFixture(path.join(directory,'fixture'));
 const host=await Host.open(fixture.config);await host.listen();
 const workbench=new WorkbenchServer(host,{connectionServiceDirectory:path.join(directory,'connections'),allowQuotaReads:false});
 const started=await workbench.listen();
 const login=await fetch(started.launch_url,{redirect:'manual'});
 const cookie=login.headers.get('set-cookie')!.split(';')[0];
 const sockets:WebSocket[]=[];
 t.after(async()=>{for(const ws of sockets)ws.terminate();await workbench.close();await host.close();const real=await fs.realpath(directory);assert.equal(path.dirname(real),await fs.realpath(os.tmpdir()));assert.ok(path.basename(real).startsWith('crossnode-terminal-owner-'));await fs.rm(real,{recursive:true});});
 const rpc=async(method:string,params:unknown)=>{
  const response=await fetch(started.endpoint+'/api/v1/rpc',{method:'POST',headers:{Cookie:cookie,Origin:started.endpoint,'Content-Type':'application/json','X-Crossnode-Control':'1'},body:JSON.stringify({api_version:'1',request_id:randomUUID(),method,params})});
  return await response.json() as any;
 };
 const call=async(method:string,params:unknown)=>{const value=await rpc(method,params);assert.equal(value.ok,true,JSON.stringify(value.error));return value.data;};
 await call('agent_profiles.create',{id:'terminal-agent',name:'Terminal fixture',provider:'claude',node_id:'local',executable:process.execPath});
 for(const id of ['chat','other'])await call('conversations.create',{id,project_id:fixture.config.workspace.id,agent_profile_id:'terminal-agent',expected_profile_revision:1});
 const scope={project_id:fixture.config.workspace.id,target:{kind:'conversation',id:'chat'}};
 const connect=(id:string,after=0,epoch='',origin=started.endpoint,auth=cookie,targetId='chat')=>{
  const query=new URLSearchParams({project_id:scope.project_id,target_kind:'conversation',target_id:targetId,after:String(after),epoch});
  const ws=new WebSocket(started.endpoint.replace('http:','ws:')+'/api/v1/terminals/'+id+'/stream?'+query,{headers:{Origin:origin,Cookie:auth}});sockets.push(ws);ws.on('error',()=>{});return ws;
 };
 return {scope,host,workbench,call,rpc,connect,cookie};
}
function channel(ws:WebSocket){
 const events:any[]=[];let closed=false;
 ws.on('message',data=>{const value=JSON.parse(String(data));events.push(value);if(value.type==='output'&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ack',seq:value.seq}));});
 ws.once('close',()=>{closed=true;});
 const until=async(predicate:(events:any[])=>boolean)=>{
  const deadline=Date.now()+12000;while(Date.now()<deadline){if(predicate(events))return;if(closed)throw new Error('Terminal socket closed: '+JSON.stringify(events));await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('Terminal event wait expired: '+JSON.stringify(events));
 };
 return {events,until};
}
test('Owner terminal defaults local, streams actual PTY, reattaches without replay and rejects duplicate input', {skip:process.platform!=='win32',timeout:30000},async t=>{
 const s=await setup(t);
 const page=await fetch(s.workbench.endpoint+'/',{headers:{Cookie:s.cookie}});
 const markup=await page.text();
 const nonce=/name="crossnode-style-nonce" content="([^"]+)"/.exec(markup)?.[1];
 assert.ok(nonce);
 assert.ok(page.headers.get('content-security-policy')?.includes("'nonce-"+nonce+"'"));
 assert.ok(!page.headers.get('content-security-policy')?.includes('unsafe-inline'));
 const targets=await s.call('terminals.targets',s.scope);assert.equal(targets.default_node_id,'local');assert.equal(targets.targets[0].node_id,'local');
 const terminal=await s.call('terminals.create',{...s.scope,id:'term',shell:'cmd',cols:100,rows:28});
 assert.equal(terminal.node_id,'local');assert.equal(terminal.status,'running');assert.equal(terminal.cwd,s.host.files.root);
 const same=await s.call('terminals.create',{...s.scope,id:'term',shell:'cmd',cols:100,rows:28});assert.equal(same.epoch,terminal.epoch);
 const ws=s.connect('term'),stream=channel(ws);await stream.until(events=>events.some(event=>event.type==='ready'));
 ws.send(JSON.stringify({type:'input',epoch:terminal.epoch,input_seq:1,data:'echo PTY_OWNER_TOKEN\r'}));
 await stream.until(events=>events.filter(event=>event.type==='output').map(event=>event.data).join('').includes('PTY_OWNER_TOKEN'));
 const last=stream.events.filter(event=>event.type==='output').at(-1)?.seq??0;
 ws.close();await new Promise(resolve=>ws.once('close',resolve));
 assert.equal((await s.call('terminals.get',{...s.scope,terminal_id:'term'})).status,'running');
 const next=s.connect('term',last,terminal.epoch),nextStream=channel(next);await nextStream.until(events=>events.some(event=>event.type==='ready'));
 assert.equal(nextStream.events.find(event=>event.type==='ready').terminal.epoch,terminal.epoch);
 next.send(JSON.stringify({type:'input',epoch:terminal.epoch,input_seq:1,data:'echo PTY_SECOND_TOKEN\r'}));
 await nextStream.until(events=>events.filter(event=>event.type==='output').map(event=>event.data).join('').includes('PTY_SECOND_TOKEN'));
 next.send(JSON.stringify({type:'input',epoch:terminal.epoch,input_seq:1,data:'echo MUST_NOT_REPLAY\r'}));
 await nextStream.until(events=>events.some(event=>event.type==='error'));
 assert.equal(nextStream.events.find(event=>event.type==='error').error.code,'TERMINAL_INPUT_SEQUENCE');
 assert.ok(!nextStream.events.filter(event=>event.type==='output').some(event=>event.data.includes('MUST_NOT_REPLAY')));
 await s.call('terminals.close',{...s.scope,terminal_id:'term'});
 assert.notEqual((await s.call('terminals.get',{...s.scope,terminal_id:'term'})).status,'running');
});
test('Terminal upgrades require same-origin Owner authentication and exact conversation scope',{skip:process.platform!=='win32',timeout:25000},async t=>{
 const s=await setup(t);
 await s.call('terminals.create',{...s.scope,id:'term',shell:'cmd'});
 async function rejected(ws:WebSocket){return new Promise<number>((resolve,reject)=>{ws.once('open',()=>reject(new Error('Unauthorized upgrade opened')));ws.once('unexpected-response',(_request,response)=>{response.resume();resolve(response.statusCode!);});ws.once('error',()=>{});});}
 assert.equal(await rejected(s.connect('term',0,'','http://foreign.invalid')),403);
 assert.equal(await rejected(s.connect('term',0,'',undefined,'')),403);
 assert.equal(await rejected(s.connect('term',0,'',undefined,undefined,'other')),403);
 const spoof=await s.rpc('terminals.create',{...s.scope,id:'wrong-node',node_id:'unrelated-server'});
 assert.equal(spoof.ok,false);assert.equal(spoof.error.code,'SCOPE_DENIED');
 const view=await s.rpc('terminals.preview',{...s.scope,terminal_id:'term',id:'forbidden',url:'file:///C:/Windows'});
 assert.equal(view.ok,false);assert.equal(view.error.code,'SCOPE_DENIED');
 assert.equal(s.workbench.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n,0);
});

test('a closed terminal reports its final state instead of masquerading as a reconnectable shell',{skip:process.platform!=='win32',timeout:15000},async t=>{
 const s=await setup(t);
 await s.call('terminals.create',{...s.scope,id:'closed-terminal',shell:'cmd'});
 await s.call('terminals.close',{...s.scope,terminal_id:'closed-terminal'});
 const stream=channel(s.connect('closed-terminal'));
 await stream.until(events=>events.some(event=>event.type==='error'));
 assert.equal(stream.events.find(event=>event.type==='state')?.terminal.status,'exited');
 assert.equal(stream.events.find(event=>event.type==='error')?.error.code,'TERMINAL_DISCONNECTED');
 assert.equal(stream.events.some(event=>event.type==='ready'),false);
});

test('concurrent Owner ensure calls reuse one live shell while plus explicitly creates another',{skip:process.platform!=='win32',timeout:20000},async t=>{
 const s=await setup(t);
 const [first,second]=await Promise.all(['open-a','open-b'].map(id=>s.call('terminals.ensure',{...s.scope,id,shell:'cmd'})));
 assert.equal(first.id,second.id);
 assert.equal(first.name,'Terminal 1');
 const extra=await s.call('terminals.create',{...s.scope,id:'explicit-plus',shell:'cmd'});
 assert.equal(extra.name,'Terminal 2');
 await s.call('terminals.close',{...s.scope,terminal_id:first.id});
 await s.call('terminals.close',{...s.scope,terminal_id:extra.id});
 const replay=await s.call('terminals.ensure',{...s.scope,id:'open-b',shell:'cmd'});
 assert.equal(replay.id,first.id);
 assert.equal(replay.status,'exited');
 const fresh=await s.call('terminals.ensure',{...s.scope,id:'new-opening',shell:'cmd'});
 assert.equal(fresh.name,'Terminal 1');
 assert.notEqual(fresh.id,first.id);
});
