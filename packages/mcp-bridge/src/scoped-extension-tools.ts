import fs from 'node:fs/promises';
import {readFileSync,watch,type FSWatcher} from 'node:fs';
import path from 'node:path';
import type {Tool} from '@modelcontextprotocol/sdk/types.js';
import {BridgeClient} from './client.ts';
import {readToolHttpResponse} from './response-body.ts';
import {readExtensionTools,type ExtensionToolAlias} from './extension-tool-catalog.ts';
import {CrossnodeError,fail} from '../../contracts/src/index.ts';
import {filterAgentToolNames,parseToolScope} from '../../contracts/src/tool-scope.ts';
import type {NativeAgentSource} from '../../contracts/src/native-subagents.ts';

export interface DiscoveredToolCatalog {
  tools: Tool[];
  allowedBuiltinTools?: string[];
}

/** Catalog state is local to this MCP connection and its owned gate epoch. */
export class ScopedExtensionTools {
  private generation:number|undefined;
  private aliases=new Map<string,ExtensionToolAlias>();
  private advertised=new Set<string>();
  private watcher?:FSWatcher;
  private pollTimer?:ReturnType<typeof setInterval>;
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
    try{this.lastSignalValue=readFileSync(signalFile,'utf8').trim();}catch{this.lastSignalValue='';}
    this.attachWatcher();
    const pollIntervalMs=options.pollIntervalMs??250;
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
        if(name!==null&&name.toString()!==base)return;
        void this.pollSignal();
      });
      this.watcher.unref?.();
    }catch{
      this.scheduleRewatch();
      return;
    }
    this.watcher.on('error',()=>{
      this.watcher?.close();
      this.watcher=undefined;
      this.scheduleRewatch();
      void this.pollSignal();
    });
  }
  private scheduleRewatch(){
    if(this.watchClosed||!this.watchFile||this.rewatchTimer)return;
    this.rewatchTimer=setTimeout(()=>{
      this.rewatchTimer=undefined;
      this.attachWatcher();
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
        let value='';
        try{value=(await fs.readFile(this.watchFile,'utf8')).trim();}catch{continue;}
        if(!value||value===this.lastSignalValue)continue;
        this.lastSignalValue=value;
        this.revision++;this.generation=undefined;this.aliases.clear();this.advertised.clear();
        this.onChanged?.();
      }while(this.pollQueued&&!this.watchClosed);
    }finally{
      this.polling=false;
    }
  }
  private stopWatch(){
    this.watcher?.close();
    this.watcher=undefined;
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
      const allowedBuiltinTools=Array.isArray(result.allowed_builtin_tools)
        ? result.allowed_builtin_tools.filter((name:unknown):name is string=>typeof name==='string')
        : undefined;
      return {tools:result.tools,allowedBuiltinTools};
    }
    // Older one-shot bridges have one immutable capability for their lifetime.
    const [aliases,allowedBuiltinTools]=await Promise.all([
      readExtensionTools(args=>this.client.call('extensions_list',args,{signal})),
      this.client.call('workspace_info',{},{signal})
        .then(result=>{
          const data=(result as {data?:{tool_scope?:unknown}} | null)?.data;
          const scope=parseToolScope(data?.tool_scope);
          return scope?filterAgentToolNames(scope):undefined;
        })
        .catch(()=>undefined),
    ]);
    this.aliases=new Map(aliases.map(item=>[item.definition.name,item]));
    this.advertised=new Set(this.aliases.keys());
    return {tools:aliases.map(item=>item.definition),allowedBuiltinTools};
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
      return this.request('/v1/extension-tool',{name,arguments:input,generation:current.generation,...(source?{source}:{})},signal);
    }
    if(!this.advertised.has(name))fail('SCOPE_DENIED','This tool was not advertised in the current scope; refresh the tool list.');
    const item=this.aliases.get(name)!;
    if(Object.keys(input).some(key=>!['arguments','idempotency_key'].includes(key)))fail('INVALID_INPUT','Expected arguments and idempotency_key.');
    return this.client.call('mcp_call',{extension_id:item.extension_id,tool:item.tool,arguments:input.arguments,
      idempotency_key:input.idempotency_key},{signal,...(source?{source}:{})});
  }
}
