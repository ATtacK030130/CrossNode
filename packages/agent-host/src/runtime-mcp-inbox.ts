import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { nativeMcpReconnectResultSchema, nativeMcpStatusResultSchema, nativeMcpReloadResultSchema, type NativeMcpReloadResult, type NativeMcpReconnectResult, type NativeMcpStatusResult } from '../../contracts/src/native-mcp.ts';
import { unavailableMcpStatus } from './claude-mcp-control.ts';

export interface RuntimeMcpRequest { lease:string;session_id:string;id:string;action?:string;expected_native_session_id?:string;server_name?:string;expires_at:number }
export interface RuntimeMcpCallbacks {
  mcpReload?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMcpReloadResult>;
  mcpStatus?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMcpStatusResult>;
  mcpReconnect?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMcpReconnectResult>;
}
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
export async function readPrivate(file:string){
  try{
    const s=await fs.lstat(file);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>256*1024||(process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)!==0)))throw Error('Invalid private receipt');
    const value=JSON.parse(await fs.readFile(file,'utf8'));
    if(value?.version!==1)throw Error('Invalid private receipt version');
    return value;
  }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
}
export class RuntimeMcpInbox {
  private options:{directory:string;lease:string}&RuntimeMcpCallbacks;
  constructor(options:RuntimeMcpInbox['options']){this.options=options;}
  async deliver(request:RuntimeMcpRequest,signal:AbortSignal):Promise<NativeMcpStatusResult|NativeMcpReconnectResult|NativeMcpReloadResult>{
    const native=request.expected_native_session_id??null;
    if(request.action==='mcp_status'){
      if(signal.aborted||request.expires_at<=Date.now())return unavailableMcpStatus(native,'CONTROL_EXPIRED');
      try{const result=await this.options.mcpStatus?.(request,signal);return nativeMcpStatusResultSchema.parse(result);}
      catch{return unavailableMcpStatus(native,'NATIVE_MCP_STATUS_UNAVAILABLE');}
    }
    const reload=request.action==='mcp_reload'||request.action==='mcp_reload_result';
    const schema=reload?nativeMcpReloadResultSchema:nativeMcpReconnectResultSchema;
    const reply=(status:'rejected'|'unknown',reason:string):NativeMcpReconnectResult|NativeMcpReloadResult=>({status,native_session_id:native,...(reload?{}:{server_name:request.server_name!}),reason});
    const digest=sha(JSON.stringify([reload?'mcp_reload':'mcp_reconnect',request.lease,request.session_id,request.id,native,request.server_name]));
    const base=path.join(this.options.directory,'runtime-mcp-'+sha(request.lease).slice(0,32)+'-'+sha(request.id));
    const resultFile=base+'-result.json',claimFile=base+'-claim.json';
    try{
      const saved=await readPrivate(resultFile);
      if(saved){
        if(saved.request_sha256!==digest)return reply('rejected','IDEMPOTENCY_CONFLICT');
        return schema.parse(saved.result);
      }
      const claim=await readPrivate(claimFile);
      if(claim)return reply(claim.request_sha256===digest?'unknown':'rejected',claim.request_sha256===digest?'NATIVE_MCP_RECONNECT_UNCONFIRMED':'IDEMPOTENCY_CONFLICT');
      // Read-only reconciliation never creates a claim or invokes a native request.
      if(request.action==='mcp_reconnect_result'||request.action==='mcp_reload_result')return reply('unknown','NATIVE_MCP_RECEIPT_UNAVAILABLE');
      if(signal.aborted||request.expires_at<=Date.now())return reply('rejected','CONTROL_EXPIRED');
      let handle;
      try{handle=await fs.open(claimFile,'wx',0o600);}
      catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return reply('unknown','NATIVE_MCP_RECONNECT_UNCONFIRMED');throw e;}
      try{await handle.writeFile(JSON.stringify({version:1,request_sha256:digest}));await handle.sync();}finally{await handle.close();}
      let result:NativeMcpReconnectResult|NativeMcpReloadResult;
      try{
        result=signal.aborted||request.expires_at<=Date.now()?reply('rejected','CONTROL_EXPIRED'):
          schema.parse(await (reload?this.options.mcpReload?.(request,signal):this.options.mcpReconnect?.(request,signal)));
      }catch{result=reply('unknown','NATIVE_MCP_RECONNECT_UNCONFIRMED');}
      const temporary=resultFile+'.'+randomUUID()+'.tmp';
      const out=await fs.open(temporary,'wx',0o600);
      try{await out.writeFile(JSON.stringify({version:1,request_sha256:digest,result}));await out.sync();}finally{await out.close();}
      await fs.rename(temporary,resultFile);
      return result;
    }catch{return reply('unknown','NATIVE_MCP_RECEIPT_UNAVAILABLE');}
  }
}
