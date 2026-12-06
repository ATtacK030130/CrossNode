import { nativeMcpServerSchema, type NativeMcpServer, type NativeMcpStatusResult,
  type NativeMcpReloadResult } from '../../contracts/src/native-mcp.ts';

type RecordValue = Record<string, any>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);
const name = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
const states: Record<string, NativeMcpServer['status']> = {
  notStarted:'pending', starting:'pending', connected:'connected', authenticationRequired:'needs-auth',
  failed:'failed', cancelled:'unknown', disabled:'disabled',
};
const startupStates: Record<string, NativeMcpServer['status']> = {
  starting:'pending', ready:'connected', failed:'failed', cancelled:'unknown',
};

/** The inventory and OAuth status are not proof that a thread is connected. */
export function projectCodexMcpServer(value: unknown, startup?: NativeMcpServer['status']): NativeMcpServer {
  if (!record(value) || !name(value.name)) throw new Error('Invalid MCP server identity.');
  const status = typeof value.runtimeStatus === 'string' ? Object.hasOwn(states,value.runtimeStatus) ? states[value.runtimeStatus] : 'unknown'
    : Object.hasOwn(value,'runtimeStatus') ? 'unknown' : startup ?? 'unknown';
  return nativeMcpServerSchema.parse({name:value.name,status,
    source:typeof value.pluginId === 'string' && value.pluginId ? 'plugin' : 'agent'});
}

/** Codex reload is process-wide and only acknowledges queuing a refresh. It is
 * not the Claude per-server reconnect contract and never starts OAuth or a turn. */
export class CodexMcpControl {
  private readonly options: {
    rpc:(method:string,params:unknown)=>Promise<unknown>;
    session:()=>string|null;
    blocked:()=>string|undefined;
  };
  private readonly stopped = new AbortController();
  private discovered?: {session:string;names:string[]};
  private startup = new Map<string, Map<string,NativeMcpServer['status']>>();
  private reading?: Promise<NativeMcpStatusResult>;
  private reloading?: Promise<NativeMcpReloadResult>;
  private generation = 0;
  constructor(options:CodexMcpControl['options']) { this.options=options; }
  get pending() { return !!this.reloading; }
  close() { this.stopped.abort(); this.discovered=undefined; this.startup.clear(); }
  observe(message:RecordValue) {
    if(message.method!=='mcpServer/startupStatus/updated')return false;
    const p=message.params;
    // Global notifications do not establish any particular thread's connection.
    if(!record(p) || !name(p.name) || typeof p.threadId!=='string' || !p.threadId || !Object.hasOwn(startupStates,p.status))return true;
    if(this.options.session() && p.threadId!==this.options.session())return true;
    let entries=this.startup.get(p.threadId);
    if(!entries) { entries=new Map();this.startup.set(p.threadId,entries); }
    entries.set(p.name,p.failureReason==='reauthenticationRequired'?'needs-auth':startupStates[p.status]);
    if(this.discovered?.session===p.threadId && !this.discovered.names.includes(p.name))this.discovered.names.push(p.name);
    return true;
  }
  private unavailable(session:string|null,reason:string):NativeMcpStatusResult {
    return {status:'unavailable',observed_at:new Date().toISOString(),native_session_id:session,
      reconnect_allowed:false,reload_allowed:false,reload_scope:'all',reason,servers:[]};
  }
  private async wait<T>(task:Promise<T>,signal?:AbortSignal):Promise<T> {
    const stop=signal?AbortSignal.any([signal,this.stopped.signal]):this.stopped.signal;
    stop.throwIfAborted();
    return new Promise<T>((resolve,reject)=>{
      const abort=()=>reject(new Error('Native MCP observation cancelled.'));
      stop.addEventListener('abort',abort,{once:true});
      if(stop.aborted)abort();
      void task.then(resolve,reject).finally(()=>stop.removeEventListener('abort',abort));
    });
  }
  private async page(session:string,serverName?:string) {
    let cursor:string|undefined;
    const seenCursors=new Set<string>(),servers:NativeMcpServer[]=[],names=new Set<string>();
    for(;;) {
      const page=await this.wait(this.options.rpc('mcpServerStatus/list',{
        threadId:session,detail:'toolsAndAuthOnly',limit:100,...(serverName?{serverName}:{}),...(cursor?{cursor}:{})}));
      if(!record(page)||!Array.isArray(page.data))throw new Error('Invalid MCP inventory page.');
      for(const raw of page.data) {
        const row=projectCodexMcpServer(raw,this.startup.get(session)?.get(raw?.name));
        if(names.has(row.name)||serverName&&row.name!==serverName)throw new Error('MCP inventory identity changed.');
        names.add(row.name);servers.push(row);
      }
      if(page.nextCursor==null)break;
      if(typeof page.nextCursor!=='string'||!page.nextCursor||seenCursors.has(page.nextCursor))throw new Error('Invalid MCP inventory cursor.');
      cursor=page.nextCursor;seenCursors.add(cursor);
    }
    return servers;
  }
  async read(signal?:AbortSignal):Promise<NativeMcpStatusResult> {
    const session=this.options.session();
    const blocked=this.options.blocked();
    if(blocked==='NATIVE_MCP_DISABLED'||blocked==='NATIVE_RUNTIME_EXITED')return this.unavailable(session,blocked);
    if(!session||this.stopped.signal.aborted||signal?.aborted)return this.unavailable(session,'NATIVE_MCP_STATUS_UNAVAILABLE');
    if(!this.reading) {
      const generation=this.generation;
      const task=(async():Promise<NativeMcpStatusResult>=>{
        try {
          let servers:NativeMcpServer[];
          if(this.discovered?.session===session) {
            // Bulk discovery starts temporary MCP clients in the current Codex.
            // Once names are known, serverName+threadId reuses owned connections.
            const names=[...this.discovered.names];servers=[];
            for(const serverName of names)servers.push(...await this.page(session,serverName));
          } else servers=await this.page(session);
          if(this.stopped.signal.aborted||session!==this.options.session()||generation!==this.generation)
            return this.unavailable(session,'NATIVE_CONTEXT_CHANGED');
          this.discovered={session,names:servers.map(row=>row.name)};
          const reason=this.options.blocked() ?? (this.pending?'NATIVE_MCP_RUNTIME_BUSY':undefined);
          return {status:'available',observed_at:new Date().toISOString(),native_session_id:session,
            reconnect_allowed:false,reload_scope:'all',reload_allowed:!reason,...(reason?{reason}:{}),servers};
        } catch(error) {
          const reason=(error as {rpcCode?:number}).rpcCode===-32601?'NATIVE_MCP_CONTROL_UNSUPPORTED':'NATIVE_MCP_STATUS_UNAVAILABLE';
          return this.unavailable(session,reason);
        }
      })();
      this.reading=task;void task.finally(()=>{if(this.reading===task)this.reading=undefined;});
    }
    try { return structuredClone(await this.wait(this.reading,signal)); }
    catch { return this.unavailable(session,'NATIVE_MCP_STATUS_UNAVAILABLE'); }
  }
  async reload(signal?:AbortSignal):Promise<NativeMcpReloadResult> {
    const session=this.options.session();
    const result=(status:NativeMcpReloadResult['status'],reason?:string):NativeMcpReloadResult=>
      ({status,native_session_id:session,...(reason?{reason}:{})});
    if(this.reloading)return this.wait(this.reloading,signal).catch(()=>result('unknown','NATIVE_MCP_RELOAD_UNCONFIRMED'));
    const blocked=this.options.blocked();
    if(blocked||!session||this.stopped.signal.aborted||signal?.aborted)
      return result('rejected',blocked??'NATIVE_MCP_RUNTIME_UNAVAILABLE');
    const task=(async()=>{
      this.generation++;this.discovered=undefined;this.startup.delete(session);
      try {
        // params is null in the public schema. There is no serverName selector.
        const receipt=await this.wait(this.options.rpc('config/mcpServer/reload',null),signal);
        if(!record(receipt)||this.stopped.signal.aborted||this.options.session()!==session)
          return result('unknown','NATIVE_MCP_RELOAD_UNCONFIRMED');
        return result('accepted');
      } catch(error) {
        return (error as {rpcCode?:number}).rpcCode===-32601
          ? result('rejected','NATIVE_MCP_CONTROL_UNSUPPORTED')
          : result('unknown','NATIVE_MCP_RELOAD_UNCONFIRMED');
      }
    })();
    this.reloading=task;void task.finally(()=>{if(this.reloading===task)this.reloading=undefined;});
    return task;
  }
}
