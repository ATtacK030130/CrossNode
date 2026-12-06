import type {Nodes} from './nodes.ts';

type Forward={localPort:number;close(options?:{drain?:boolean}):Promise<void>};
/** Bind the native loopback callback at its exact local port. The authorization
 * URL (including state, path and redirect_uri) is never rewritten. */
export class McpOAuthCallbacks {
  private forwards=new Map<string,{url:string;node:string;work:Promise<Forward>;abort:AbortController}>();
  private closed=false;
  private nodes:Pick<Nodes,'forwardToRemote'>;
  constructor(nodes:Pick<Nodes,'forwardToRemote'>){this.nodes=nodes;}
  async ready(id:string,node:string,project:string,url:string):Promise<{browser_ready:boolean;reason?:string}> {
    if(this.closed)return {browser_ready:false,reason:'MCP_OAUTH_CALLBACK_UNAVAILABLE'};
    if(node==='local')return {browser_ready:true};
    let callback:URL;
    try {
      const redirect=new URL(url).searchParams.get('redirect_uri');
      if(!redirect)return {browser_ready:true};
      callback=new URL(redirect);
    }catch{return {browser_ready:false,reason:'MCP_OAUTH_CALLBACK_INVALID'};}
    // Hosted callbacks already address their server. Only native loopback
    // callbacks need a local listener over the existing authenticated SSH link.
    const host=callback.hostname==='[::1]'?'::1':callback.hostname;
    if(!['127.0.0.1','::1','localhost'].includes(host))return {browser_ready:true};
    if(!['http:','https:'].includes(callback.protocol)||callback.username||callback.password)
      return {browser_ready:false,reason:'MCP_OAUTH_CALLBACK_INVALID'};
    const port=Number(callback.port||(callback.protocol==='https:'?'443':'80'));
    let entry=this.forwards.get(id);
    if(entry&&(entry.url!==url||entry.node!==node)){await this.close(id);entry=undefined;}
    if(!entry){
      const abort=new AbortController();
      // Codex currently emits numeric loopback addresses. localhost is the
      // equivalent IPv4 loopback target accepted by its default callback server.
      const work=this.nodes.forwardToRemote(node,port,{project_id:project,host:host==='::1'?'::1':'127.0.0.1',local_port:port,signal:abort.signal});
      entry={url,node,work,abort};this.forwards.set(id,entry);
    }
    try {
      const forward=await entry.work;
      if(this.closed||entry.abort.signal.aborted||this.forwards.get(id)!==entry){await forward.close();return {browser_ready:false,reason:'MCP_OAUTH_CALLBACK_UNAVAILABLE'};}
      return {browser_ready:true};
    }catch{
      if(this.forwards.get(id)===entry)this.forwards.delete(id);
      return {browser_ready:false,reason:'MCP_OAUTH_CALLBACK_UNAVAILABLE'};
    }
  }
  async close(id:string,drain=false){
    const entry=this.forwards.get(id);if(!entry)return;
    if(!drain)entry.abort.abort();
    const forward=await entry.work.catch(()=>null);await forward?.close({drain});
    if(this.forwards.get(id)===entry)this.forwards.delete(id);
  }
  async closeAll(){this.closed=true;await Promise.all([...this.forwards.keys()].map(id=>this.close(id)));}
}
