import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {nativeMcpOAuthResultSchema,type NativeMcpOAuthResult} from '../../contracts/src/native-mcp-oauth.ts';
import {readPrivate,type RuntimeMcpRequest} from './runtime-mcp-inbox.ts';

const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const terminal=(result:NativeMcpOAuthResult)=>['succeeded','failed','rejected'].includes(result.status);
type Receipt={request:RuntimeMcpRequest;digest:string;file:string;pending:Promise<void>;last?:NativeMcpOAuthResult};

/** Login is submitted once. Native completion updates the same private receipt,
 * including when the UI is closed or the Host is temporarily disconnected. */
export class RuntimeMcpOAuthInbox {
  private receipts=new Map<string,Receipt>();
  private options:{
    directory:string;lease:string;emit:(value:unknown)=>void;
    login?:(request:RuntimeMcpRequest,signal:AbortSignal)=>Promise<NativeMcpOAuthResult>;
  };
  constructor(options:RuntimeMcpOAuthInbox['options']){this.options=options;}
  async update(id:string,value:NativeMcpOAuthResult):Promise<void> {
    const receipt=this.receipts.get(id);
    if(!receipt)return;
    const safe=nativeMcpOAuthResultSchema.parse(value);
    if(safe.native_session_id!==receipt.request.expected_native_session_id||safe.server_name!==receipt.request.server_name)
      throw new Error('OAuth receipt identity mismatch.');
    const task=receipt.pending.catch(()=>{}).then(async()=>{
      if(receipt.last&&terminal(receipt.last))return;
      const temporary=receipt.file+'.'+randomUUID()+'.tmp';
      const out=await fs.open(temporary,'wx',0o600);
      try{await out.writeFile(JSON.stringify({version:1,request_sha256:receipt.digest,result:safe}));await out.sync();}
      finally{await out.close();}
      await fs.rename(temporary,receipt.file);
      receipt.last=safe;
      this.options.emit({type:'crossnode.runtime.mcp_oauth',lease:this.options.lease,
        session_id:receipt.request.session_id,id,result:safe});
    });
    receipt.pending=task;
    await task;
  }
  async flush(){await Promise.allSettled([...this.receipts.values()].map(receipt=>receipt.pending));}
  async deliver(request:RuntimeMcpRequest,signal:AbortSignal):Promise<NativeMcpOAuthResult>{
    const reply=(status:'unknown'|'rejected',reason:string):NativeMcpOAuthResult=>({status,reason,
      native_session_id:request.expected_native_session_id??null,server_name:request.server_name!});
    const digest=sha(JSON.stringify(['mcp_oauth_login',request.lease,request.session_id,request.id,request.expected_native_session_id,request.server_name]));
    const base=path.join(this.options.directory,'runtime-mcp-oauth-'+sha(request.lease).slice(0,32)+'-'+sha(request.id));
    const file=base+'-result.json',claimFile=base+'-claim.json';
    try {
      await this.receipts.get(request.id)?.pending;
      const saved=await readPrivate(file);
      if(saved){
        if(saved.request_sha256!==digest)return reply('rejected','IDEMPOTENCY_CONFLICT');
        const result=nativeMcpOAuthResultSchema.parse(saved.result);
        if(result.native_session_id!==request.expected_native_session_id||result.server_name!==request.server_name)
          return reply('unknown','NATIVE_MCP_OAUTH_RECEIPT_INVALID');
        return result;
      }
      const claim=await readPrivate(claimFile);
      if(claim)return reply(claim.request_sha256===digest?'unknown':'rejected',claim.request_sha256===digest?'NATIVE_MCP_OAUTH_UNCONFIRMED':'IDEMPOTENCY_CONFLICT');
      if(request.action==='mcp_oauth_result')return reply('unknown','NATIVE_MCP_OAUTH_RECEIPT_UNAVAILABLE');
      if(signal.aborted||request.expires_at<=Date.now())return reply('rejected','CONTROL_EXPIRED');
      if(!this.options.login)return reply('rejected','NATIVE_MCP_OAUTH_UNSUPPORTED');
      let handle;
      try{handle=await fs.open(claimFile,'wx',0o600);}
      catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return reply('unknown','NATIVE_MCP_OAUTH_UNCONFIRMED');throw error;}
      try{await handle.writeFile(JSON.stringify({version:1,request_sha256:digest}));await handle.sync();}
      finally{await handle.close();}
      const receipt:Receipt={request,digest,file,pending:Promise.resolve()};
      this.receipts.set(request.id,receipt);
      let result:NativeMcpOAuthResult;
      try{result=signal.aborted||request.expires_at<=Date.now()?reply('rejected','CONTROL_EXPIRED'):
        nativeMcpOAuthResultSchema.parse(await this.options.login(request,signal));}
      catch{result=reply('unknown','NATIVE_MCP_OAUTH_UNCONFIRMED');}
      await this.update(request.id,result);
      return receipt.last??reply('unknown','NATIVE_MCP_OAUTH_RECEIPT_UNAVAILABLE');
    }catch{return reply('unknown','NATIVE_MCP_OAUTH_RECEIPT_UNAVAILABLE');}
  }
}
