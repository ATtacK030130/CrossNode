import fs from 'node:fs/promises';
import {readFileSync,watch,type FSWatcher} from 'node:fs';
import path from 'node:path';
import type {Tool} from '@modelcontextprotocol/sdk/types.js';
import {BridgeClient} from './client.ts';
import {readToolHttpResponse} from './response-body.ts';
import {readExtensionTools,type ExtensionToolAlias} from './extension-tool-catalog.ts';
import {BridgeToolDiagnosticError} from './tool-diagnostics.ts';
import {CrossnodeError,fail,idempotencyKeySchema,IDEMPOTENCY_KEY_HINT} from '../../contracts/src/index.ts';
import {filterAgentToolNames,parseToolScope} from '../../contracts/src/tool-scope.ts';
import type {NativeAgentSource} from '../../contracts/src/native-subagents.ts';

export interface DiscoveredToolCatalog {
  tools: Tool[];
  allowedBuiltinTools?: string[];
  active?: boolean;
  unscopedBuiltinTools?: boolean;
}

export type AuthorizedBuiltinScope =
  | { status: 'scoped'; names: ReadonlySet<string> }
  | { status: 'unscoped' }
  | { status: 'unknown' };

/** Only after alias authorization. The nested arguments belong to the third party. */
function checkAliasKey(name:string,key:unknown){
  const parsed=idempotencyKeySchema.safeParse(key);
  if(!parsed.success)throw new BridgeToolDiagnosticError({
    code:'INVALID_REQUEST',executed:false,phase:'input_validation',tool:name,
    message:`Invalid arguments for ${name}: idempotency_key: ${IDEMPOTENCY_KEY_HINT}`,
    details:{issues:[{path:'idempotency_key',code:parsed.error.issues[0].code,expected:IDEMPOTENCY_KEY_HINT}]},
  });
}

/** Catalog state is local to this MCP connection and its owned gate epoch. */
export class ScopedExtensionTools {
  private generation:number|undefined;
  private aliases=new Map<string,ExtensionToolAlias>();
  private advertised=new Set<string>();
  private authorizedScope:AuthorizedBuiltinScope={status:'unknown'};
  private authorizedRevision:number|undefined;
  private legacyOneShotWorkspaceReady=false;
  private watcher?:FSWatcher;
  private pollTimer?:ReturnType<typeof setInterval>;
  private pollIntervalMs?:number;
  private rewatchTimer?:ReturnType<typeof setTimeout>;
  private watchFile?:string;
  private onChanged?:()=>void;
  private lastSignalValue='';
  private watchClosed=false;
  private polling=false;
  private pollQueued=false;
  private rewatchDelayMs=500;
  private revision=0;
  private client:BridgeClient;
  private localGate:boolean;
  constructor(client:BridgeClient,localGate:boolean){this.client=client;this.localGate=localGate;}
  watch(signalFile:string|undefined,changed:()=>void,options:{pollIntervalMs?:number;rewatchDelayMs?:number}={}){
    if(!this.localGate||!signalFile)return;
    this.stopWatch();
    this.watchClosed=false;
    this.watchFile=signalFile;
    this.onChanged=changed;
    this.rewatchDelayMs=options.rewatchDelayMs??500;
    this.pollIntervalMs=options.pollIntervalMs;
    this.attachWatcher();
    try{this.lastSignalValue=readFileSync(signalFile,'utf8').trim();}catch{this.lastSignalValue='';}
    this.resetPolling();
  }
  private resetPolling(){
    if(this.pollTimer){clearInterval(this.pollTimer);this.pollTimer=undefined;}
    // Keep missed events within the gate's 2.5s refresh window. While the
    // directory cannot be watched use the original short polling interval.
    const pollIntervalMs=this.pollIntervalMs??(this.watcher?1000:250);
    if(pollIntervalMs>0){
      this.pollTimer=setInterval(()=>{void this.pollSignal();},pollIntervalMs);
      this.pollTimer.unref();
    }
  }
  private attachWatcher(){
    if(this.watchClosed||!this.watchFile||this.watcher)return;
    const signalFile=this.watchFile;
    const base=path.basename(signalFile);
    try{
      this.watcher=watch(path.dirname(signalFile),(_event,name)=>{
        if(name!=null&&name.toString()!==base)return;
        void this.pollSignal();
      });
      this.watcher.unref?.();
    }catch{
      this.scheduleRewatch();
      return;
    }
    const watcher=this.watcher;
    const lost=()=>{
      if(this.watcher!==watcher)return;
      this.watcher=undefined;
      watcher.close();
      this.resetPolling();
      this.scheduleRewatch();
      void this.pollSignal();
    };
    watcher.on('error',lost);
    watcher.once('close',lost);
  }
  private scheduleRewatch(){
    if(this.watchClosed||!this.watchFile||this.rewatchTimer)return;
    this.rewatchTimer=setTimeout(()=>{
      this.rewatchTimer=undefined;
      this.attachWatcher();
      if(this.watcher){
        this.resetPolling();
        void this.pollSignal();
      }
    },this.rewatchDelayMs);
    this.rewatchTimer.unref();
  }
  private async pollSignal(){
    if(this.watchClosed||!this.watchFile)return;
    if(this.polling){this.pollQueued=true;return;}
    this.polling=true;
    try{
      do{
        this.pollQueued=false;
        const file:string=this.watchFile;
        let value='';
        try{value=(await fs.readFile(file,'utf8')).trim();}catch{continue;}
        if(this.watchClosed||file!==this.watchFile||!value||value===this.lastSignalValue)continue;
        this.lastSignalValue=value;
        this.revision++;this.generation=undefined;this.aliases.clear();this.advertised.clear();
        this.authorizedScope={status:'unknown'};this.authorizedRevision=undefined;
        this.onChanged?.();
      }while(this.pollQueued&&!this.watchClosed);
    }finally{
      this.polling=false;
    }
  }
  private stopWatch(){
    const watcher=this.watcher;
    this.watcher=undefined;
    watcher?.close();
    if(this.pollTimer){clearInterval(this.pollTimer);this.pollTimer=undefined;}
    if(this.rewatchTimer){clearTimeout(this.rewatchTimer);this.rewatchTimer=undefined;}
  }
  close(){this.watchClosed=true;this.stopWatch();}
  private async request(route:string,body:unknown,signal?:AbortSignal,discovery=false){
    const token=(await fs.readFile(this.client.config.token_file,'utf8')).trim();
    try{
      const {response,bytes}=await readToolHttpResponse((await this.client.endpoint())+route,{
        body:JSON.stringify(body),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},signal,
        ...(discovery?{idleTimeoutMs:15000,maxResponseBytes:4*1024*1024}:{})});
      const value=JSON.parse(bytes.toString('utf8'));
      if(!response.ok||value?.ok!==true)throw new CrossnodeError(value?.error?.code??'INVALID_RESPONSE',value?.error?.message??'Tool catalog response was not confirmed.');
      return value.result;
    }catch(error){
      if(error instanceof CrossnodeError)throw error;
      if(signal?.aborted)throw new CrossnodeError('CANCELLED','Tool request cancelled.');
      throw new CrossnodeError('TRANSPORT_UNKNOWN','The original tool response is unconfirmed. Preserve the idempotency key; do not invent another intent.');
    }
  }
  async discover(signal?:AbortSignal,retry=true):Promise<DiscoveredToolCatalog>{
    const revision=this.revision;
    if(this.localGate){
      const result=await this.request('/v1/tool-catalog',{},signal,true);
      if(!Number.isSafeInteger(result?.generation)||!Array.isArray(result.tools))fail('INVALID_RESPONSE','Invalid scoped tool catalog.');
      if(revision!==this.revision){
        if(retry)return this.discover(signal,false);
        fail('GRANT_REVOKED','Tool scope changed during discovery; refresh the tool list.');
      }
      this.generation=result.generation;this.advertised=new Set(result.tools.map((tool:Tool)=>tool.name));
      const active=result.active===true;
      const unscopedBuiltinTools=result.unscoped_builtin_tools===true;
      const hasValidAllowed=Array.isArray(result.allowed_builtin_tools)&&
        result.allowed_builtin_tools.every((name:unknown)=>typeof name==='string');
      const allowedBuiltinTools=hasValidAllowed
        ? (result.allowed_builtin_tools as string[])
        : undefined;
      // Never accept parked (active !== true) or missing/invalid scope as current authorization.
      if(active&&allowedBuiltinTools!==undefined){
        this.authorizedScope={status:'scoped',names:new Set(allowedBuiltinTools)};
        this.authorizedRevision=revision;
      }else if(active&&unscopedBuiltinTools){
        this.authorizedScope={status:'unscoped'};
        this.authorizedRevision=revision;
      }else{
        this.authorizedScope={status:'unknown'};
        this.authorizedRevision=undefined;
      }
      return {tools:result.tools,allowedBuiltinTools,active,unscopedBuiltinTools};
    }
    // Older one-shot bridges have one immutable capability for their lifetime.
    // Resolve workspace_info and extension discovery independently so an
    // unavailable extensions_list still preserves the proven builtin scope,
    // while missing/invalid tool_scope stays 'unknown' (never elevated to unscoped).
    const [aliasesResult, workspaceResult]=await Promise.allSettled([
      readExtensionTools(args=>this.client.call('extensions_list',args,{signal})),
      this.client.call('workspace_info',{},{signal}),
    ]);
    if(workspaceResult.status!=='fulfilled'){
      throw workspaceResult.reason;
    }
    this.legacyOneShotWorkspaceReady=true;
    const workspaceData=(workspaceResult.value as {data?:{tool_scope?:unknown}} | null)?.data;
    const parsedScope=parseToolScope(workspaceData?.tool_scope);
    const allowedBuiltinTools=parsedScope?filterAgentToolNames(parsedScope):undefined;
    if(allowedBuiltinTools!==undefined){
      this.authorizedScope={status:'scoped',names:new Set(allowedBuiltinTools)};
      this.authorizedRevision=revision;
    }else{
      this.authorizedScope={status:'unknown'};
      this.authorizedRevision=undefined;
    }
    if(aliasesResult.status!=='fulfilled'){
      throw aliasesResult.reason;
    }
    const aliases=aliasesResult.value;
    this.aliases=new Map(aliases.map(item=>[item.definition.name,item]));
    this.advertised=new Set(this.aliases.keys());
    return {tools:aliases.map(item=>item.definition),allowedBuiltinTools,active:true};
  }
  isLocalGate():boolean{return this.localGate;}
  isLegacyOneShotWorkspaceReady():boolean{return !this.localGate&&this.legacyOneShotWorkspaceReady;}
  currentAuthorizedScope():AuthorizedBuiltinScope{
    if(this.authorizedRevision!==this.revision)return {status:'unknown'};
    return this.authorizedScope;
  }
  advertisedExtensionNames():string[]{
    if(this.authorizedRevision!==this.revision)return [];
    return [...this.advertised];
  }
  /** Synchronously prove the active turn's authorized scope against the local gate
   * via the side-effect-free `/v1/tool-scope` route (never confirms MCP tools/list
   * refresh or mutates advertised catalog state). */
  async verifyActiveScope(signal?:AbortSignal):Promise<{scope:AuthorizedBuiltinScope;extensionNames:string[]}>{
    if(!this.localGate){
      return {scope:this.currentAuthorizedScope(),extensionNames:this.advertisedExtensionNames()};
    }
    try{
      const result=await this.request('/v1/tool-scope',{},signal,true);
      if(!Number.isSafeInteger(result?.generation)||result.active!==true){
        return {scope:{status:'unknown'},extensionNames:[]};
      }
      const extensionNames=Array.isArray(result.tool_names)
        ? result.tool_names.filter((name:unknown):name is string=>typeof name==='string')
        : [];
      if(Array.isArray(result.allowed_builtin_tools)&&
         result.allowed_builtin_tools.every((name:unknown)=>typeof name==='string')){
        return {
          scope:{status:'scoped',names:new Set(result.allowed_builtin_tools as string[])},
          extensionNames,
        };
      }
      if(result.unscoped_builtin_tools===true){
        return {scope:{status:'unscoped'},extensionNames};
      }
      return {scope:{status:'unknown'},extensionNames:[]};
    }catch{
      return {scope:{status:'unknown'},extensionNames:[]};
    }
  }
  async list(signal?:AbortSignal,retry=true):Promise<Tool[]>{
    return (await this.discover(signal,retry)).tools;
  }
  async call(name:string,input:Record<string,unknown>,signal?:AbortSignal,source?:NativeAgentSource){
    if(this.localGate){
      // A cached definition is not a capability. Validate its exact alias with
      // the current gate epoch without transferring every tool's schema.
      // Never retry the invocation or alter its intent key.
      const current=await this.request('/v1/tool-alias',{name},signal,true);
      if(current?.active!==true)fail('GRANT_REVOKED','No active turn owns this tool.');
      if(!Number.isSafeInteger(current.generation)||current.name!==name)fail('INVALID_RESPONSE','Invalid scoped tool validation.');
      checkAliasKey(name,input.idempotency_key);
      return this.request('/v1/extension-tool',{name,arguments:input,generation:current.generation,...(source?{source}:{})},signal);
    }
    if(!this.advertised.has(name))fail('SCOPE_DENIED','This tool was not advertised in the current scope; refresh the tool list.');
    const item=this.aliases.get(name)!;
    if(Object.keys(input).some(key=>!['arguments','idempotency_key'].includes(key)))fail('INVALID_INPUT','Expected arguments and idempotency_key.');
    checkAliasKey(name,input.idempotency_key);
    return this.client.call('mcp_call',{extension_id:item.extension_id,tool:item.tool,arguments:input.arguments,
      idempotency_key:input.idempotency_key},{signal,...(source?{source}:{})});
  }
}
