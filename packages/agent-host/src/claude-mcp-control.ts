import { randomUUID } from 'node:crypto';
import { nativeMcpServerSchema, type NativeMcpStatusResult, type NativeMcpReconnectResult } from '../../contracts/src/native-mcp.ts';

const error = (code:string) => Object.assign(new Error('The native MCP control response could not be confirmed.'),{code});
export const unavailableMcpStatus = (id:string|null,reason:string):NativeMcpStatusResult => ({
  status:'unavailable',observed_at:new Date().toISOString(),native_session_id:id,reconnect_allowed:false,reason,servers:[],
});

/** Own these responses even after timeout: their native payload may contain credentials. */
export class ClaudeMcpControl {
  private prefix='crossnode-mcp-'+randomUUID()+'-';
  private sequence=0;
  private requests=new Map<string,{finish:(value?:unknown,reason?:string)=>void}>();
  private closed=false;
  uncertain=false;
  private options:{send:(frame:unknown)=>void;session:()=>string|null;blocked:()=>string|undefined;timeoutMs?:number};
  constructor(options:ClaudeMcpControl['options']){this.options=options;}
  get pending(){return this.requests.size>0;}
  owns(frame:Record<string,any>){return frame.type==='control_response'&&typeof frame.response?.request_id==='string'&&frame.response.request_id.startsWith(this.prefix);}
  receive(frame:Record<string,any>){
    if(!this.owns(frame))return false;
    const request=this.requests.get(frame.response.request_id);
    if(request) request.finish(frame.response.response,frame.response.subtype==='success'?undefined:'NATIVE_MCP_CONTROL_REJECTED');
    return true;
  }
  close(){this.closed=true;for(const request of this.requests.values())request.finish(undefined,'NATIVE_RUNTIME_EXITED');}
  private request(request:Record<string,unknown>,signal?:AbortSignal,submitted?:()=>void):Promise<unknown>{
    if(this.closed||signal?.aborted)return Promise.reject(error('NATIVE_MCP_CONTROL_CANCELLED'));
    return new Promise((resolve,reject)=>{
      const id=this.prefix+(++this.sequence);let settled=false;
      const finish=(value?:unknown,reason?:string)=>{
        if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);this.requests.delete(id);
        reason?reject(error(reason)):resolve(value);
      };
      const cancel=()=>finish(undefined,'NATIVE_MCP_CONTROL_UNCONFIRMED');
      const timer=setTimeout(cancel,this.options.timeoutMs??10000);
      this.requests.set(id,{finish});signal?.addEventListener('abort',cancel,{once:true});
      if(signal?.aborted){cancel();return;}
      try{submitted?.();this.options.send({type:'control_request',request_id:id,request});}catch{cancel();}
    });
  }
  async read(signal?:AbortSignal):Promise<NativeMcpStatusResult>{
    const native=this.options.session();
    try{
      const value=await this.request({subtype:'mcp_status'},signal) as {mcpServers?:unknown};
      if(this.options.session()!==native||this.closed||signal?.aborted)return unavailableMcpStatus(native,'NATIVE_CONTEXT_CHANGED');
      if(!Array.isArray(value?.mcpServers)||value.mcpServers.length>256) return unavailableMcpStatus(native,'NATIVE_MCP_STATUS_INVALID');
      const servers=[];
      for(const raw of value.mcpServers){
        // Names are identifiers, not URLs or diagnostic prose. Omit every other native field.
        if(typeof raw?.name!=='string'||/[\x00-\x1f\x7f]|:\/\//.test(raw.name))return unavailableMcpStatus(native,'NATIVE_MCP_STATUS_INVALID');
        const source=nativeMcpServerSchema.shape.source.safeParse(raw.source);
        const row=nativeMcpServerSchema.safeParse({name:raw.name,status:raw.status,source:source.success?source.data:'unknown'});
        if(!row.success)return unavailableMcpStatus(native,'NATIVE_MCP_STATUS_INVALID');
        servers.push(row.data);
      }
      const reason=this.uncertain?'NATIVE_MCP_RECONNECT_UNCONFIRMED':this.options.blocked();
      return {status:'available',native_session_id:native,observed_at:new Date().toISOString(),servers,reconnect_allowed:!reason,...(reason?{reason}:{})};
    }catch(e){return unavailableMcpStatus(native,(e as {code?:string}).code??'NATIVE_MCP_STATUS_UNAVAILABLE');}
  }
  async reconnect(serverName:string,signal?:AbortSignal):Promise<NativeMcpReconnectResult>{
    const native=this.options.session();
    const result=(status:NativeMcpReconnectResult['status'],reason?:string,snapshot?:NativeMcpStatusResult):NativeMcpReconnectResult=>
      ({status,native_session_id:native,server_name:serverName,...(reason?{reason}:{}),...(snapshot?{snapshot}:{})});
    const blocked=this.uncertain?'NATIVE_MCP_RECONNECT_UNCONFIRMED':this.options.blocked();
    if(blocked)return result('rejected',blocked);
    const before=await this.read(signal);
    if(before.status!=='available')return result('rejected',before.reason??'NATIVE_MCP_STATUS_UNAVAILABLE',before);
    const matching=before.servers.filter(s=>s.name===serverName);
    if(matching.length!==1)return result('rejected',matching.length?'NATIVE_MCP_NAME_AMBIGUOUS':'NATIVE_MCP_SERVER_NOT_FOUND',before);
    if(matching[0].status!=='failed')return result('rejected','NATIVE_MCP_SERVER_NOT_FAILED',before);
    if(this.options.session()!==native||signal?.aborted||this.options.blocked())return result('rejected','NATIVE_MCP_RUNTIME_BUSY');
    let submitted=false;
    try{
      await this.request({subtype:'mcp_reconnect',serverName},signal,()=>{submitted=true;});
      const after=await this.read(signal);
      if(after.status!=='available'||after.native_session_id!==native){this.uncertain=true;return result('unknown','NATIVE_MCP_RECONNECT_UNCONFIRMED',after);}
      const matching=after.servers.filter(s=>s.name===serverName);
      if(matching.length!==1){this.uncertain=true;return result('unknown','NATIVE_MCP_STATUS_INVALID',after);}
      return result(matching[0].status==='connected'?'connected':'not_connected',undefined,after);
    }catch(e){
      // Even an explicit error may follow partial native reinitialization.
      if(submitted)this.uncertain=true;
      return result(submitted?'unknown':'rejected',(e as {code?:string}).code??'NATIVE_MCP_RECONNECT_UNCONFIRMED');
    }
  }
}
