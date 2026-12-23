import type { Backend } from './backend.ts';
import type { ConversationMcpStatus,ConversationMcpReconnectResult,NativeMcpReconnectResult,ConversationMcpReloadResult } from '../../contracts/src/native-mcp.ts';
import { nativeMcpReconnectResultSchema,nativeMcpReloadResultSchema } from '../../contracts/src/native-mcp.ts';
import { fail } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import { canonical,hash } from '../../p0-host/src/hash.ts';
import { durableNodeRuntimeMatches } from './nodes.ts';
import {nativeMcpOAuthResultSchema,type NativeMcpOAuthResult,type ConversationMcpOAuthResult} from '../../contracts/src/native-mcp-oauth.ts';
import {McpOAuthCallbacks} from './mcp-oauth-callback.ts';
import type {SessionDurableTurn} from './sessions.ts';

type Reconnect = {conversation_id:string;id:string;expected_revision:number;expected_session_id:string;expected_native_session_id:string;server_name:string};
/** Owner-only maintenance. It never issues a project capability or launches an Agent. */
export class ConversationMcp {
  private backend:Backend;
  private permissionChanging:(id:string)=>boolean;
  private callbacks:McpOAuthCallbacks;
  private closed=false;
  constructor(backend:Backend,permissionChanging:(id:string)=>boolean) {
    this.backend=backend;
    this.permissionChanging=permissionChanging;
    this.callbacks=new McpOAuthCallbacks(backend.nodes);
    backend.db.exec(`CREATE TABLE IF NOT EXISTS conversation_mcp_requests(
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,session_id TEXT NOT NULL,native_session_id TEXT NOT NULL,
      server_name TEXT NOT NULL,request_hash TEXT NOT NULL,status TEXT NOT NULL,result_json TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS conversation_mcp_pending ON conversation_mcp_requests(conversation_id,session_id,status);`);
    backend.db.exec(`CREATE TABLE IF NOT EXISTS conversation_mcp_reload_requests(
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,session_id TEXT NOT NULL,native_session_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,status TEXT NOT NULL,result_json TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);`);
    backend.db.exec(`CREATE TABLE IF NOT EXISTS conversation_mcp_oauth_requests(
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,session_id TEXT NOT NULL,native_session_id TEXT NOT NULL,
      server_name TEXT NOT NULL,request_hash TEXT NOT NULL,status TEXT NOT NULL,result_json TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);`);
    backend.sessions.conversationRuntimes.onMcpOAuthUpdate=(scope,result)=>{
      if(this.closed)return;
      const row=backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=? AND conversation_id=? AND session_id=?')
        .get(scope.id,scope.conversationId,scope.sessionId);
      if(row&&row.native_session_id===result.native_session_id&&row.server_name===result.server_name)this.saveOAuth(row,result);
    };
  }
  private signal(ms:number){return AbortSignal.any([AbortSignal.timeout(ms),this.backend.shutdownSignal]);}
  private context(id:string) {
    const conversation=this.backend.conversations.get(id),host=this.backend.requireOpen(conversation.project_id);
    const sessionId=conversation.active_session_id??conversation.last_session_id;
    const session=sessionId?this.backend.db.prepare('SELECT * FROM agent_sessions WHERE id=? AND project_id=?').get(sessionId,conversation.project_id):undefined;
    const nativeId=typeof session?.native_session_id==='string'?session.native_session_id:null;
    let reason:string|undefined;
    if(conversation.deleted||conversation.archived)reason='CONVERSATION_CLOSED';
    else if(!['claude','codex'].includes(conversation.agent_profile?.provider??''))reason='UNSUPPORTED_PROVIDER';
    else if(!session||!nativeId)reason='NO_RESIDENT_RUNTIME';
    else if(session.provider!==conversation.agent_profile?.provider)reason='UNSUPPORTED_PROVIDER';
    else {
      const profile=this.backend.agentProfiles.get(conversation.agent_profile_id);
      const snapshot=session.agent_profile_json?JSON.parse(String(session.agent_profile_json)):null;
      if(profile.archived_at)reason='AGENT_PROFILE_ARCHIVED';
      else if(snapshot && (snapshot.profile_id!==profile.id||!this.backend.agentProfiles.matchesSessionIdentityRevision(profile,Number(snapshot.profile_revision))))reason='RUNTIME_CONFIG_CHANGED';
      if(session.node_id!=='local'&&!durableNodeRuntimeMatches(this.backend.nodes,String(session.node_id),typeof session.node_runtime_hash==='string'?session.node_runtime_hash:null))reason='NODE_CONFIG_CHANGED';
    }
    return {conversation,host,sessionId,nativeId,session,reason};
  }
  private pending(conversationId:string,sessionId:string|null,nativeId:string|null) {
    return this.backend.db.prepare("SELECT * FROM conversation_mcp_requests WHERE conversation_id=? AND session_id=? AND native_session_id=? AND status IN ('accepted','unknown') ORDER BY created_at LIMIT 1").get(conversationId,sessionId,nativeId);
  }
  private blocker(context:ReturnType<ConversationMcp['context']>) {
    if(context.reason)return context.reason;
    const {conversation,host}=context;
    if(conversation.status==='unknown'||context.session?.status==='unknown')return 'STATE_UNKNOWN';
    if(conversation.active_session_id||conversation.cleanup_pending||this.permissionChanging(conversation.id))return 'RUNTIME_BUSY';
    const grants=this.backend.db.prepare('SELECT grant_id FROM conversation_turns WHERE conversation_id=? AND grant_id IS NOT NULL').all(conversation.id).map(row=>String(row.grant_id));
    if(host.store.db.prepare("SELECT 1 FROM operations WHERE grant_id IN (SELECT value FROM json_each(?)) AND status IN ('accepted','running') LIMIT 1").get(JSON.stringify(grants)))return 'PENDING_OPERATIONS';
    return undefined;
  }
  async status(conversationId:string):Promise<ConversationMcpStatus> {
    const context=this.context(conversationId),{conversation,sessionId,nativeId}=context;
    const pending=this.pending(conversationId,sessionId,nativeId);
    const pendingReload=this.backend.db.prepare("SELECT id FROM conversation_mcp_reload_requests WHERE conversation_id=? AND session_id=? AND native_session_id=? AND status IN ('pending','unknown') ORDER BY created_at LIMIT 1").get(conversationId,sessionId,nativeId);
    const pendingOAuth=this.backend.db.prepare("SELECT id FROM conversation_mcp_oauth_requests WHERE conversation_id=? AND native_session_id=? AND status IN ('pending','unknown') ORDER BY created_at").all(conversationId,nativeId).map(row=>String(row.id));
    const base={conversation_id:conversationId,conversation_revision:conversation.revision,session_id:sessionId,
      ...(pending?{pending_reconnect_id:String(pending.id)}:{}),...(pendingReload?{pending_reload_id:String(pendingReload.id)}:{}),...(pendingOAuth.length?{pending_oauth_ids:pendingOAuth}:{})};
    if(context.reason||!sessionId||!nativeId)return {...base,status:'unavailable',observed_at:new Date().toISOString(),native_session_id:nativeId,reconnect_allowed:false,servers:[],reason:context.reason??'NO_RESIDENT_RUNTIME'};
    const result=await this.backend.sessions.conversationRuntimes.readNativeMcp(conversationId,sessionId,nativeId,this.signal(6000));
    const current=this.context(conversationId);
    const changed=current.sessionId!==sessionId||current.nativeId!==nativeId||current.conversation.revision!==conversation.revision;
    const reason=changed?'CONVERSATION_CHANGED':pending?'MCP_RECONNECT_UNCONFIRMED':pendingReload?'MCP_RELOAD_UNCONFIRMED':this.blocker(current);
    return {...base,...result,...(reason?{reconnect_allowed:false,...(result.reload_allowed!==undefined?{reload_allowed:false}:{}),...(result.oauth_login_allowed!==undefined?{oauth_login_allowed:false}:{}),reason}:{})};
  }
  private saved(row:Record<string,unknown>):ConversationMcpReconnectResult {
    const result=row.result_json?nativeMcpReconnectResultSchema.parse(JSON.parse(String(row.result_json))):{
      status:'unknown' as const,native_session_id:String(row.native_session_id),server_name:String(row.server_name),reason:'MCP_RECONNECT_UNCONFIRMED'};
    return {...result,id:String(row.id),conversation_id:String(row.conversation_id),session_id:String(row.session_id)};
  }
  private save(row:Record<string,unknown>,result:NativeMcpReconnectResult) {
    const safe=nativeMcpReconnectResultSchema.parse(result);
    if(safe.native_session_id!==row.native_session_id||safe.server_name!==row.server_name)fail('INVALID_RESPONSE','The connection receipt belongs to another request.');
    this.backend.db.prepare('UPDATE conversation_mcp_requests SET status=?,result_json=?,updated_at=? WHERE id=?')
      .run(safe.status,JSON.stringify(safe),new Date().toISOString(),String(row.id));
    return {...safe,id:String(row.id),conversation_id:String(row.conversation_id),session_id:String(row.session_id)};
  }
  async reconnect(input:Reconnect):Promise<ConversationMcpReconnectResult> {
    let admitted=false;
    try {
      const digest=hash(canonical(input));
      const previous=this.backend.db.prepare('SELECT * FROM conversation_mcp_requests WHERE id=?').get(input.id);
      if(previous){
        if(previous.conversation_id!==input.conversation_id)fail('NOT_FOUND','Connection request not found.');
        if(previous.request_hash!==digest)fail('IDEMPOTENCY_CONFLICT','This connection request ID belongs to another intent.');
        return this.saved(previous);
      }
      const assertAuthorized=()=>{
        const context=this.context(input.conversation_id);
        if(context.conversation.revision!==input.expected_revision||context.sessionId!==input.expected_session_id||context.nativeId!==input.expected_native_session_id)
          fail('VERSION_CONFLICT','The conversation changed. Refresh its connection status.');
        const reason=this.blocker(context);if(reason)fail(reason,'The conversation cannot reconnect a native tool service in its current state.');
        const pending=this.pending(input.conversation_id,context.sessionId,context.nativeId);
        if(pending&&pending.id!==input.id)fail('STATE_UNKNOWN','Verify the original connection request before reconnecting again.');
      };
      assertAuthorized();
      const now=new Date().toISOString();
      this.backend.db.prepare('INSERT INTO conversation_mcp_requests VALUES(?,?,?,?,?,?,?,NULL,?,?)').run(input.id,input.conversation_id,input.expected_session_id,input.expected_native_session_id,input.server_name,digest,'accepted',now,now);
      admitted=true;
      const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_requests WHERE id=?').get(input.id)!;
      let result:NativeMcpReconnectResult;
      try {
        result=await this.backend.sessions.conversationRuntimes.reconnectNativeMcp(input.conversation_id,input.expected_session_id,input.expected_native_session_id,
          input.id,input.server_name,assertAuthorized,this.signal(31000));
      } catch {
        result={status:'unknown',native_session_id:input.expected_native_session_id,server_name:input.server_name,reason:'MCP_RECONNECT_UNCONFIRMED'};
      }
      return this.save(row,result);
    } catch(error){if(!admitted)markRequestRejected(error);throw error;}
  }
  async get(conversationId:string,id:string):Promise<ConversationMcpReconnectResult> {
    const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_requests WHERE id=? AND conversation_id=?').get(id,conversationId);
    if(!row)fail('NOT_FOUND','Connection request not found.');
    const context=this.context(conversationId);
    if(!['accepted','unknown'].includes(String(row.status)))return this.saved(row);
    if(context.reason||context.sessionId!==row.session_id||context.nativeId!==row.native_session_id)return this.saved(row);
    const result=await this.backend.sessions.conversationRuntimes.readNativeMcpReconnect(conversationId,String(row.session_id),String(row.native_session_id),id,String(row.server_name),this.signal(6000));
    return this.save(row,result);
  }
  private savedReload(row:Record<string,unknown>):ConversationMcpReloadResult {
    const result=row.result_json?nativeMcpReloadResultSchema.parse(JSON.parse(String(row.result_json))):
      {status:'unknown' as const,native_session_id:String(row.native_session_id),reason:'MCP_RELOAD_UNCONFIRMED'};
    return {...result,id:String(row.id),conversation_id:String(row.conversation_id),session_id:String(row.session_id)};
  }
  private saveReload(row:Record<string,unknown>,value:unknown):ConversationMcpReloadResult {
    const result=nativeMcpReloadResultSchema.parse(value);
    if(result.native_session_id!==row.native_session_id)fail('INVALID_RESPONSE','The configuration receipt belongs to another session.');
    this.backend.db.prepare('UPDATE conversation_mcp_reload_requests SET status=?,result_json=?,updated_at=? WHERE id=?')
      .run(result.status,JSON.stringify(result),new Date().toISOString(),String(row.id));
    return {...result,id:String(row.id),conversation_id:String(row.conversation_id),session_id:String(row.session_id)};
  }
  async reload(input:Omit<Reconnect,'server_name'>):Promise<ConversationMcpReloadResult> {
    let admitted=false;
    try {
      const digest=hash(canonical(input)),prior=this.backend.db.prepare('SELECT * FROM conversation_mcp_reload_requests WHERE id=?').get(input.id);
      if(prior){
        if(prior.conversation_id!==input.conversation_id)fail('NOT_FOUND','Reload request not found.');
        if(prior.request_hash!==digest)fail('IDEMPOTENCY_CONFLICT','This reload ID belongs to another request.');
        return this.savedReload(prior);
      }
      const authorized=()=>{
        const context=this.context(input.conversation_id);
        if(context.conversation.agent_profile?.provider!=='codex')fail('UNSUPPORTED_PROVIDER','This provider does not expose configuration reload.');
        if(context.conversation.revision!==input.expected_revision||context.sessionId!==input.expected_session_id||context.nativeId!==input.expected_native_session_id)
          fail('VERSION_CONFLICT','The conversation changed. Refresh its connection status.');
        const blocker=this.blocker(context);if(blocker)fail(blocker,'The conversation cannot reload native tool configuration in its current state.');
        const pending=this.backend.db.prepare("SELECT id FROM conversation_mcp_reload_requests WHERE conversation_id=? AND session_id=? AND status IN ('pending','unknown') AND id<>? LIMIT 1").get(input.conversation_id,input.expected_session_id,input.id);
        if(pending)fail('STATE_UNKNOWN','Check the original reload request before another reload.');
      };
      authorized();const now=new Date().toISOString();
      this.backend.db.prepare('INSERT INTO conversation_mcp_reload_requests VALUES(?,?,?,?,?,?,NULL,?,?)')
        .run(input.id,input.conversation_id,input.expected_session_id,input.expected_native_session_id,digest,'pending',now,now);
      admitted=true;const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_reload_requests WHERE id=?').get(input.id)!;
      const result=await this.backend.sessions.conversationRuntimes.reloadNativeMcp(input.conversation_id,input.expected_session_id,input.expected_native_session_id,
        input.id,authorized,this.signal(31000)).catch(()=>({status:'unknown',native_session_id:input.expected_native_session_id,reason:'MCP_RELOAD_UNCONFIRMED'}));
      return this.saveReload(row,result);
    }catch(error){if(!admitted)markRequestRejected(error);throw error;}
  }
  async getReload(conversationId:string,id:string):Promise<ConversationMcpReloadResult> {
    const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_reload_requests WHERE id=? AND conversation_id=?').get(id,conversationId);
    if(!row)fail('NOT_FOUND','Reload request not found.');
    if(!['pending','unknown'].includes(String(row.status)))return this.savedReload(row);
    const context=this.context(conversationId);
    if(context.reason||context.sessionId!==row.session_id||context.nativeId!==row.native_session_id)return this.savedReload(row);
    return this.saveReload(row,await this.backend.sessions.conversationRuntimes.readNativeMcpReload(conversationId,String(row.session_id),String(row.native_session_id),id,this.signal(6000)));
  }
  private savedOAuth(row:Record<string,unknown>):ConversationMcpOAuthResult {
    const result=row.result_json?nativeMcpOAuthResultSchema.parse(JSON.parse(String(row.result_json))):
      {status:'unknown' as const,native_session_id:String(row.native_session_id),server_name:String(row.server_name),reason:'MCP_OAUTH_UNCONFIRMED'};
    return {...result,id:String(row.id),conversation_id:String(row.conversation_id),session_id:String(row.session_id)};
  }
  private saveOAuth(row:Record<string,unknown>,value:NativeMcpOAuthResult):ConversationMcpOAuthResult {
    const result=nativeMcpOAuthResultSchema.parse(value);
    if(result.native_session_id!==row.native_session_id||result.server_name!==row.server_name)fail('INVALID_RESPONSE','The authorization receipt belongs to another request.');
    const latest=this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=?').get(String(row.id))!;
    // Completion may arrive before the initial login RPC returns its URL.
    if(['succeeded','failed','rejected'].includes(String(latest.status)))return this.savedOAuth(latest);
    const previous=this.savedOAuth(latest);
    const safe=result.status==='unknown'?{...result,...(previous.authorization_url?{authorization_url:previous.authorization_url}:{}),...(previous.login_id?{login_id:previous.login_id}:{})}:result;
    this.backend.db.prepare('UPDATE conversation_mcp_oauth_requests SET status=?,result_json=?,updated_at=? WHERE id=?')
      .run(safe.status,JSON.stringify(safe),new Date().toISOString(),String(row.id));
    if(safe.status!=='pending')void this.callbacks.close(String(row.id),['succeeded','failed'].includes(safe.status));
    return {...safe,id:String(row.id),conversation_id:String(row.conversation_id),session_id:String(row.session_id)};
  }
  private async presentOAuth(row:Record<string,unknown>):Promise<ConversationMcpOAuthResult> {
    const result=this.savedOAuth(row);
    const context=this.context(result.conversation_id);
    if(result.status!=='pending'||!result.authorization_url)return {...result,browser_ready:false,
      ...(result.status==='unknown'?{restart_allowed:!this.closed&&!context.reason&&context.nativeId===result.native_session_id&&
        context.conversation.agent_profile?.provider==='codex'&&!this.blocker(context)}:{})};
    if(this.closed||context.reason||context.nativeId!==result.native_session_id){await this.callbacks.close(result.id);return {...result,browser_ready:false,reason:'MCP_OAUTH_RUNTIME_CHANGED'};}
    const ready=await this.callbacks.ready(result.id,String(context.session!.node_id),context.conversation.project_id,result.authorization_url);
    // A terminal native notification can race callback preparation.
    const current=this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=?').get(result.id)!;
    if(current.status!=='pending'){void this.callbacks.close(result.id,true);return {...this.savedOAuth(current),browser_ready:false};}
    return {...result,...ready};
  }
  async loginOAuth(input:Reconnect):Promise<ConversationMcpOAuthResult> {
    let admitted=false;
    try {
      const digest=hash(canonical(input));
      const prior=this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=?').get(input.id);
      if(prior){
        if(prior.conversation_id!==input.conversation_id)fail('NOT_FOUND','Authorization request not found.');
        if(prior.request_hash!==digest)fail('IDEMPOTENCY_CONFLICT','This authorization request ID belongs to another intent.');
        return this.presentOAuth(prior);
      }
      const authorized=()=>{
        const context=this.context(input.conversation_id);
        if(context.conversation.agent_profile?.provider!=='codex')fail('UNSUPPORTED_PROVIDER','This provider does not expose native MCP login.');
        if(context.conversation.revision!==input.expected_revision||context.sessionId!==input.expected_session_id||context.nativeId!==input.expected_native_session_id)
          fail('VERSION_CONFLICT','The conversation changed. Refresh its connection status.');
        const reason=this.blocker(context);if(reason)fail(reason,'The conversation cannot start tool authorization in its current state.');
        const pending=this.backend.db.prepare("SELECT id FROM conversation_mcp_oauth_requests WHERE conversation_id=? AND native_session_id=? AND server_name=? AND status='pending' AND id<>? LIMIT 1")
          .get(input.conversation_id,input.expected_native_session_id,input.server_name,input.id);
        if(pending)fail('STATE_UNKNOWN','Check the original authorization request before starting another login for this service.');
      };
      authorized();const now=new Date().toISOString();
      this.backend.db.prepare('INSERT INTO conversation_mcp_oauth_requests VALUES(?,?,?,?,?,?,?,NULL,?,?)')
        .run(input.id,input.conversation_id,input.expected_session_id,input.expected_native_session_id,input.server_name,digest,'pending',now,now);
      admitted=true;
      const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=?').get(input.id)!;
      const result=await this.backend.sessions.conversationRuntimes.startNativeMcpOAuth(input.conversation_id,input.expected_session_id,input.expected_native_session_id,
        input.id,input.server_name,authorized,this.signal(31000)).catch(()=>({status:'unknown' as const,native_session_id:input.expected_native_session_id,server_name:input.server_name,reason:'MCP_OAUTH_UNCONFIRMED'}));
      this.saveOAuth(row,result);
      return this.presentOAuth(this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=?').get(input.id)!);
    }catch(error){if(!admitted)markRequestRejected(error);throw error;}
  }
  async getOAuth(conversationId:string,id:string):Promise<ConversationMcpOAuthResult> {
    const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=? AND conversation_id=?').get(id,conversationId);
    if(!row)fail('NOT_FOUND','Authorization request not found.');
    const context=this.context(conversationId);
    if(['pending','unknown'].includes(String(row.status))&&!context.reason&&context.nativeId===row.native_session_id){
      const result=await this.backend.sessions.conversationRuntimes.readNativeMcpOAuth(conversationId,String(row.session_id),String(row.native_session_id),id,String(row.server_name),this.signal(6000));
      this.saveOAuth(row,result);
    }
    return this.presentOAuth(this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=?').get(id)!);
  }
  /** Called inside the committed journal transaction after restart. It only
   * projects an existing attempt from its original worker lease. */
  reconcileOAuthFrame(record:SessionDurableTurn,frame:Record<string,any>):void {
    if(frame.type!=='crossnode.runtime.mcp_oauth'||typeof frame.lease!=='string'||hash(frame.lease)!=='sha256:'+record.lease_sha256)return;
    const parsed=nativeMcpOAuthResultSchema.safeParse(frame.result);if(!parsed.success)return;
    const row=this.backend.db.prepare('SELECT * FROM conversation_mcp_oauth_requests WHERE id=? AND conversation_id=? AND session_id=?').get(frame.id,record.conversation_id,frame.session_id);
    if(!row||row.server_name!==parsed.data.server_name||row.native_session_id!==parsed.data.native_session_id)return;
    const saved=this.backend.db.prepare('SELECT d.record_json,s.native_session_id,s.provider FROM session_durable_turns d JOIN agent_sessions s ON s.id=d.session_id WHERE d.session_id=?').get(frame.session_id);
    if(!saved||saved.provider!=='codex'||saved.native_session_id!==parsed.data.native_session_id)return;
    const original=JSON.parse(String(saved.record_json));
    if(original.lease_sha256!==record.lease_sha256||original.runtime_directory!==record.runtime_directory||
      original.node_id!==record.node_id||original.node_runtime_hash!==record.node_runtime_hash||
      original.conversation_id!==record.conversation_id||original.project_id!==record.project_id)return;
    this.saveOAuth(row,parsed.data);
  }
  async close(){this.closed=true;await this.callbacks.closeAll();}
}
