import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Duplex,PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import type {ClientChannel} from 'ssh2';
import {ControlFrameDecoder,encodeControlFrame,type ControlFrame} from '../packages/agent-host/src/remote-control-protocol.ts';
import {openRemoteDurableRuntime,type RemoteDurableRuntimeRecord} from '../packages/coordinator/src/remote-durable-runtime.ts';
import {closeRemoteControlClients} from '../packages/coordinator/src/remote-controlled-runtime.ts';
import {nodeRuntimeHash,type Nodes} from '../packages/coordinator/src/nodes.ts';

class SlowChannel extends Duplex {
  stderr=new PassThrough();decoder=new ControlFrameDecoder();
  private handle:(frame:ControlFrame,channel:SlowChannel)=>void;
  constructor(handle:(frame:ControlFrame,channel:SlowChannel)=>void){super();this.handle=handle;}
  _read(){}
  _write(chunk:Buffer,_encoding:BufferEncoding,callback:(error?:Error|null)=>void){
    try{for(const frame of this.decoder.push(chunk))this.handle(frame,this);callback();}catch(error){callback(error as Error);}
  }
  close(){this.destroy();}
}
function line(record:RemoteDurableRuntimeRecord,text:string){
  let offset=0,bytes:Buffer;
  do{bytes=Buffer.from(JSON.stringify({version:1,lease_sha256:record.lease_sha256,seq:1,offset,frame:{type:'message',text}})+'\n');
    if(bytes.length===offset)return bytes;offset=bytes.length;
  }while(true);
}
async function until(check:()=>boolean){for(let n=0;n<200;n++){if(check())return;await delay(10);}throw Error('Slow frame fixture did not become ready.');}

test('continuous fragmented output beyond the heartbeat deadline preserves the shared connection and both subscriptions',
  {timeout:20000},async t=>{
    const root='/home/dev/slow-control',version='1'.repeat(64),abort=new AbortController();
    const config={id:'cloud',remote_platform:'linux',username:'dev',remote_node:'/usr/bin/node',remote_root:root};
    const channels:SlowChannel[]=[],subscribers=new Map<string,string>(),states:boolean[]=[],errors:Error[]=[],frames:string[]=[];
    let stops=0,retirements=0;
    const record=(letter:string):RemoteDurableRuntimeRecord=>({node_id:'cloud',node_runtime_hash:nodeRuntimeHash(config as any),project_id:'project-'+letter,
      runtime_directory:root+'/runtime-'+letter,lease_sha256:letter.repeat(64),runner:root+'/crossnode-persistent-session.mjs',mcpScript:root+'/crossnode-mcp.mjs',
      control_script:root+'/crossnode-control-service.mjs',control_version:version});
    const nodes={config:()=>config,ensureConnected:async()=>{},retireUnresponsiveChannel:()=>{retirements++;},exec:async()=>{
      const channel=new SlowChannel(({meta},current)=>queueMicrotask(()=>{
        if(current.destroyed||meta.type!=='request')return;
        let result:any={};
        if(meta.method==='hello')result={protocol:1,root,version,binding:nodeRuntimeHash(config as any),uid:1000,epoch:'slow-fixture',capabilities:['attach','unsubscribe','owner','request_stop']};
        if(meta.method==='attach'){subscribers.set(meta.params.record.runtime_directory,meta.params.subscription);result={bound:true};}
        if(meta.method==='request_stop')stops++;
        current.push(encodeControlFrame({type:'response',id:meta.id,ok:true,result}));
      }));channels.push(channel);return channel as unknown as ClientChannel;
    }} as unknown as Nodes;
    t.after(async()=>{abort.abort();await delay(20);closeRemoteControlClients(nodes);});
    const a=record('a'),b=record('b');
    const first=await openRemoteDurableRuntime({nodes,record:a,signal:abort.signal,onFrame:f=>frames.push(String(f.text)),onTerminal:e=>errors.push(e),onConnection:s=>states.push(s)});
    const second=await openRemoteDurableRuntime({nodes,record:b,signal:abort.signal,onFrame:f=>frames.push(String(f.text)),onTerminal:e=>errors.push(e),onConnection:s=>states.push(s)});
    await until(()=>states.filter(Boolean).length===2);
    assert.equal(channels.length,1);
    const payload='界'.repeat(400000),wire=encodeControlFrame({type:'event',subscription:subscribers.get(a.runtime_directory),event:'data'},line(a,payload));
    const pieces=20,step=Math.ceil(wire.length/pieces),started=performance.now();
    for(let offset=0;offset<wire.length;offset+=step){
      assert.equal(channels[0].destroyed,false,'active byte transfer must not be quarantined as a missing heartbeat');
      channels[0].push(wire.subarray(offset,offset+step));
      if(offset+step<wire.length)await delay(500);
    }
    assert.ok(performance.now()-started>9000,'the real interval watchdog must run beyond its 8s deadline');
    await until(()=>frames.length===1);
    channels[0].push(encodeControlFrame({type:'event',subscription:subscribers.get(b.runtime_directory),event:'data'},line(b,'second-session')));
    await until(()=>frames.length===2);
    assert.equal(frames[0],payload);assert.equal(frames[1],'second-session');
    assert.equal(first.cursor().seq,1);assert.equal(second.cursor().seq,1);
    assert.equal(channels.length,1);assert.equal(retirements,0);assert.equal(stops,0);assert.deepEqual(errors,[]);
    assert.equal(states.filter(value=>!value).length,0);
  });
