import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket, WebSocketServer } from 'ws';

let wsModule: Promise<typeof import('ws')> | undefined;
function loadWs(): Promise<typeof import('ws')> {
  return (wsModule ??= import('ws'));
}
import { z } from 'zod';
import { id, fail, publicError } from '../contracts/src/index.ts';
import { browserTaskTargetSchema } from '../coordinator/src/task-browser-contracts.ts';
import type { Backend } from '../coordinator/src/backend.ts';

const incoming = z.discriminatedUnion('type',[
  z.object({type:z.literal('input'),epoch:z.string().min(1).max(100),input_seq:z.number().int().positive(),data:z.string().max(65536)}).strict(),
  z.object({type:z.literal('resize'),cols:z.number().int().min(2).max(1000),rows:z.number().int().min(1).max(1000)}).strict(),
  z.object({type:z.literal('ack'),seq:z.number().int().nonnegative()}).strict(),
]);

/** Same-origin Owner stream. It never appears in an Agent's MCP tool catalogue. */
export class TerminalStreams {
  private sockets?: WebSocketServer;
  private closing = false;
  async upgrade(backend:Backend,url:URL,request:IncomingMessage,socket:Duplex,head:Buffer,
    guard?: (method:string,params:Record<string,unknown>)=>void) {
    if(this.closing)fail('BUSY','The terminal service is stopping.');
    const match=/^\/api\/v1\/terminals\/([a-zA-Z0-9_-]+)\/stream$/.exec(url.pathname);
    if(!match)fail('NOT_FOUND','Unknown terminal stream.');
    const scope={project_id:id.parse(url.searchParams.get('project_id')),
      target:browserTaskTargetSchema.parse({kind:url.searchParams.get('target_kind'),id:url.searchParams.get('target_id')})};
    const terminalId=id.parse(match[1]);
    const after=z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(url.searchParams.get('after')??'0');
    const epoch=url.searchParams.get('epoch')??undefined;
    if(epoch && epoch.length>100)fail('INVALID_REQUEST','Invalid terminal epoch.');
    guard?.('terminals.get',{...scope,terminal_id:terminalId});
    await backend.terminals.get({...scope,terminal_id:terminalId});
    const { WebSocket, WebSocketServer } = await loadWs();
    if(socket.destroyed || this.closing)return;
    const sockets = (this.sockets ??= new WebSocketServer({noServer:true,maxPayload:512*1024,perMessageDeflate:false}));
    sockets.handleUpgrade(request,socket,head,ws=>{
      sockets.emit('connection',ws,request);
      void this.connect(backend,ws,WebSocket.OPEN,scope,terminalId,after,epoch,guard).catch(async error=>{
        const safe=publicError(error);
        // A valid old record is not a reconnectable PTY. Publish its terminal
        // state so a stale view cannot keep presenting this as network startup.
        if(safe.code==='TERMINAL_DISCONNECTED'){
          const terminal=await backend.terminals.get({...scope,terminal_id:terminalId}).catch(()=>undefined);
          if(terminal&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'state',terminal}));
        }
        if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'error',error:safe}));
        ws.close(safe.code==='TERMINAL_DISCONNECTED'?1000:1008,'Terminal unavailable');
      });
    });
  }
  private async connect(backend:Backend,ws:WebSocket,wsOpen:number,scope:{project_id:string;target:{kind:'conversation'|'team_conversation';id:string}},terminalId:string,after:number,epoch?:string,
    guard?: (method:string,params:Record<string,unknown>)=>void) {
    let attached:Awaited<ReturnType<Backend['terminals']['attach']>>|undefined;
    let closed=false,ready=false,alive=true,lastSent=after;
    let queuedBytes=0;
    const queued:unknown[]=[];
    const send=(event:any)=>{
      if(closed || ws.readyState!==wsOpen)return;
      if(!ready){queued.push(event);return;}
      if(event.type==='output'){
        if(event.seq<=lastSent)return;
        lastSent=event.seq;
      }
      if(ws.bufferedAmount>8*1024*1024){ws.close(1013,'Reconnect to resume output');return;}
      ws.send(JSON.stringify(event));
      if(event.type==='detached')ws.close(1000,'Terminal view replaced');
    };
    const heartbeat=setInterval(()=>{if(!alive){ws.terminate();return;}alive=false;ws.ping();},25000);
    heartbeat.unref();
    ws.on('pong',()=>{alive=true;});
    const cleanup=()=>{if(closed)return;closed=true;clearInterval(heartbeat);queued.length=0;attached?.detach();};
    ws.once('close',cleanup);ws.once('error',cleanup);
    let chain=Promise.resolve();
    ws.on('message',(data,binary)=>{
      const size=data instanceof ArrayBuffer?data.byteLength:Array.isArray(data)?data.reduce((sum,b)=>sum+b.length,0):data.length;
      if(binary || queuedBytes+size>1024*1024){ws.close(1008,'Invalid terminal input');return;}
      let message:z.infer<typeof incoming>;
      try {
        if(!attached || !ready)fail('BUSY','Wait for the terminal ready message.');
        message=incoming.parse(JSON.parse(data.toString()));
        guard?.(message.type==='input'?'terminals.input':message.type==='resize'?'terminals.resize':'terminals.get',{...scope,terminal_id:terminalId});
        // ACKs must never wait behind a large stdin write: the writer may be
        // waiting for the very stdout backpressure that this ACK releases.
        if(message.type==='ack'){attached.ack(message.seq);return;}
      }catch(error){send({type:'error',error:publicError(error)});ws.close(1008,'Terminal input rejected');return;}
      queuedBytes+=size;
      chain=chain.then(async()=>{
        if(closed)return;
        if(!attached)fail('BUSY','Wait for the terminal ready message.');
        if(message.type==='input'){
          await attached.write({epoch:message.epoch,input_seq:message.input_seq,data:message.data});
          send({type:'input_ack',epoch:message.epoch,input_seq:message.input_seq});
        }
        else if(message.type==='resize')await attached.resize(message.cols,message.rows);
      }).catch(error=>{send({type:'error',error:publicError(error)});ws.close(1008,'Terminal input rejected');})
        .finally(()=>{queuedBytes-=size;});
    });
    try {
      attached=await backend.terminals.attach({...scope,terminal_id:terminalId,after_seq:after,epoch},send);
      if(closed){attached.detach();return;}
      const terminal=await backend.terminals.get({...scope,terminal_id:terminalId});
      if(closed){attached.detach();return;}
      lastSent=attached.gap?0:after;
      ws.send(JSON.stringify({type:'ready',attachment_id:attached.attachment_id,epoch:attached.epoch,terminal,gap:attached.gap}));
      ready=true;
      for(const frame of attached.replay)send(frame);
      for(const event of queued)send(event);
      queued.length=0;
    }catch(error){cleanup();throw error;}
  }
  close() {
    this.closing=true;
    if(!this.sockets)return;
    for(const socket of this.sockets.clients)socket.terminate();
    this.sockets.close();
  }
}
