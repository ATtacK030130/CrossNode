import { nativeMcpOAuthResultSchema, nativeMcpOAuthUrlSchema,
  type NativeMcpOAuthResult } from '../../contracts/src/native-mcp-oauth.ts';

type Value=Record<string,any>;
const record=(value:unknown):value is Value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const terminal=(value:NativeMcpOAuthResult)=>['succeeded','failed','rejected'].includes(value.status);
interface Attempt {
  id:string;identity:string;session:string;name:string;
  result:NativeMcpOAuthResult;
  acknowledged:boolean;
  notifications:Value[];
  task?:Promise<NativeMcpOAuthResult>;
}
export interface CodexMcpOAuthStartOptions {
  signal?:AbortSignal;
  scopes?:string[];
  clientRegistration?:'auto'|'cimd'|'dcr';
  timeoutSecs?:number;
}

/** Native MCP OAuth owns the callback listener, PKCE and credential storage.
 * The client only starts an explicitly requested attempt and correlates its
 * response/completion. There is no MCP OAuth cancellation RPC in these SDKs. */
export class CodexMcpOAuth {
  private attempts=new Map<string,Attempt>();
  private stopped=false;
  private options:{
    rpc:(method:string,params:unknown)=>Promise<unknown>;
    session:()=>string|null;
    blocked:()=>string|undefined;
    onUpdate?:(requestId:string,result:NativeMcpOAuthResult)=>void;
  };
  constructor(options:CodexMcpOAuth['options']){this.options=options;}
  get(requestId:string):NativeMcpOAuthResult|undefined {
    const attempt=this.attempts.get(requestId);
    return attempt?structuredClone(attempt.result):undefined;
  }
  get pending(){return [...this.attempts.values()].some(a=>!terminal(a.result));}
  private save(attempt:Attempt,result:NativeMcpOAuthResult) {
    attempt.result=nativeMcpOAuthResultSchema.parse(result);
    try {this.options.onUpdate?.(attempt.id,structuredClone(attempt.result));}
    catch { /* Persistence/transport owner observes its own failure; do not retry OAuth. */ }
  }
  private unknown(attempt:Attempt,reason:string) {
    if(terminal(attempt.result))return;
    this.save(attempt,{...attempt.result,status:'unknown',reason});
  }
  private response(attempt:Attempt,value:unknown) {
    if(this.stopped)return;
    if(!record(value)||!nativeMcpOAuthUrlSchema.safeParse(value.authorizationUrl).success||
      value.loginId!=null&&(typeof value.loginId!=='string'||!value.loginId)) {
      this.unknown(attempt,'NATIVE_MCP_OAUTH_RECEIPT_INVALID');return;
    }
    attempt.acknowledged=true;
    this.save(attempt,{status:'pending',native_session_id:attempt.session,server_name:attempt.name,
      authorization_url:value.authorizationUrl,...(typeof value.loginId==='string'?{login_id:value.loginId}:{})});
    for(const notification of attempt.notifications.splice(0))this.complete(attempt,notification);
  }
  private complete(attempt:Attempt,p:Value) {
    if(this.stopped||terminal(attempt.result)||!attempt.acknowledged)return;
    if(attempt.result.login_id) {
      if(p.loginId!==attempt.result.login_id)return;
    } else {
      // A legacy notification cannot distinguish simultaneous logins to the
      // same server/thread. Only an unambiguous original attempt can settle.
      if(p.loginId!=null||p.threadId!==attempt.session)return;
      const matching=[...this.attempts.values()].filter(a=>a.session===attempt.session&&a.name===attempt.name&&!terminal(a.result));
      if(matching.length!==1) {
        for(const other of matching)this.unknown(other,'NATIVE_MCP_OAUTH_CORRELATION_UNCONFIRMED');
        return;
      }
    }
    this.save(attempt,{status:p.success?'succeeded':'failed',native_session_id:attempt.session,server_name:attempt.name,
      ...(attempt.result.login_id?{login_id:attempt.result.login_id}:{}),
      ...(!p.success?{reason:typeof p.error==='string'&&/timed?\s*out|timeout/i.test(p.error)
        ?'NATIVE_MCP_OAUTH_TIMEOUT':'NATIVE_MCP_OAUTH_FAILED'}:{})});
  }
  /** Consume these notifications even when unmatched: raw error strings may
   * contain callback URLs and must never be projected as assistant output. */
  observe(message:unknown):boolean {
    if(!record(message)||message.method!=='mcpServer/oauthLogin/completed')return false;
    const p=message.params;
    if(this.stopped||!record(p)||typeof p.name!=='string'||typeof p.success!=='boolean')return true;
    for(const attempt of this.attempts.values()) {
      // App-scoped/plugin completions may use a null thread. Only an exact
      // native login ID can bind those to a thread-owned client request.
      if(terminal(attempt.result)||p.name!==attempt.name||
        p.threadId!=null&&p.threadId!==attempt.session)continue;
      if(!attempt.acknowledged)attempt.notifications.push({name:p.name,threadId:p.threadId,loginId:p.loginId,success:p.success,error:p.error});
      else this.complete(attempt,p);
    }
    return true;
  }
  close() {
    if(this.stopped)return;
    this.stopped=true;
    for(const attempt of this.attempts.values())if(!terminal(attempt.result))
      this.save(attempt,{status:'unknown',native_session_id:attempt.session,server_name:attempt.name,
        ...(attempt.result.login_id?{login_id:attempt.result.login_id}:{}),reason:'NATIVE_MCP_OAUTH_RUNTIME_CLOSED'});
  }
  private wait(attempt:Attempt,task:Promise<NativeMcpOAuthResult>,signal?:AbortSignal):Promise<NativeMcpOAuthResult> {
    if(!signal)return task;
    return new Promise(resolve=>{
      const abort=()=>{
        signal.removeEventListener('abort',abort);
        this.unknown(attempt,'NATIVE_MCP_OAUTH_WAIT_ABANDONED');
        resolve(this.get(attempt.id)!);
      };
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();
      void task.then(value=>{signal.removeEventListener('abort',abort);resolve(value);});
    });
  }
  async start(requestId:string,serverName:string,options:CodexMcpOAuthStartOptions={}):Promise<NativeMcpOAuthResult> {
    const session=this.options.session();
    const base={native_session_id:session,server_name:serverName};
    const identity=JSON.stringify({session,serverName,scopes:options.scopes,clientRegistration:options.clientRegistration,timeoutSecs:options.timeoutSecs});
    const previous=this.attempts.get(requestId);
    if(previous) {
      if(previous.identity!==identity)return{...base,status:'rejected',reason:'IDEMPOTENCY_CONFLICT'};
      return previous.task?this.wait(previous,previous.task,options.signal):this.get(requestId)!;
    }
    const blocked=this.options.blocked();
    if(!session||blocked||this.stopped||options.signal?.aborted)
      return{...base,status:'rejected',reason:blocked??'NATIVE_MCP_OAUTH_UNAVAILABLE'};
    const attempt:Attempt={id:requestId,identity,session,name:serverName,acknowledged:false,notifications:[],
      result:{...base,status:'unknown',reason:'NATIVE_MCP_OAUTH_STARTING'}};
    this.attempts.set(requestId,attempt);
    const task=(async()=>{
      try {
        const reply=await this.options.rpc('mcpServer/oauth/login',{name:serverName,threadId:session,
          ...(options.scopes?{scopes:options.scopes}:{}),
          ...(options.clientRegistration?{clientRegistration:options.clientRegistration}:{}),
          ...(options.timeoutSecs===undefined?{}:{timeoutSecs:options.timeoutSecs})});
        this.response(attempt,reply);
      } catch(error) {
        if(!this.stopped&&!terminal(attempt.result)) {
          const code=record(error)?error.rpcCode??error.code:undefined;
          this.save(attempt,{...base,status:typeof code==='number'?'rejected':'unknown',
            reason:code===-32601?'NATIVE_MCP_OAUTH_UNSUPPORTED':typeof code==='number'?'NATIVE_MCP_OAUTH_REJECTED':'NATIVE_MCP_OAUTH_UNCONFIRMED'});
        }
      }
      return this.get(requestId)!;
    })();
    attempt.task=task;
    void task.then(()=>{attempt.task=undefined;});
    return this.wait(attempt,task,options.signal);
  }
}
