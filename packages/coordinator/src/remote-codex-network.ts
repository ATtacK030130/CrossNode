import type { ClientChannel } from 'ssh2';
import { compressedReader } from './remote-reader-cache.ts';
import { z } from 'zod';
import { fail } from '../../contracts/src/index.ts';
import { hash, canonical } from '../../p0-host/src/hash.ts';
import { readRemoteBundleText } from '../../platform/src/protected-runtime.ts';
import { agentProfileSchema } from '../../agent-host/src/profile.ts';
import type { AgentProfiles, AgentProfileRecord } from './agent-profiles.ts';
import { previewAgentProfile, type AgentRuntimeSnapshot } from './agent-runtime.ts';
import { nodeRuntimeHash, remoteCommand, sameRemoteExecutionUser, windowsFramedNodeStdinCommand, type Nodes } from './nodes.ts';

type Mode='auto'|'default'|'system';
const probe=z.object({http:z.boolean(),websocket:z.boolean(),ms:z.number().int().nonnegative().nullable()}).strict().nullable();
const report=z.object({standard:probe,system:probe,scope:z.string().regex(/^sha256:[a-f0-9]{64}$/).nullable(),
  platform:z.enum(['win32','linux']),user:z.string().min(1).max(256)}).strict();
type Report=z.infer<typeof report>;
export type RemoteProbe=(profile:AgentProfileRecord,snapshot:AgentRuntimeSnapshot,nodes:Nodes,manual:boolean,
  signal:AbortSignal)=>Promise<Report>;

export const checkRemoteCodex:RemoteProbe=async(profile,snapshot,nodes,manual,signal)=>{
  const {created_at,updated_at,archived_at,revision,...base}=profile;
  const input=agentProfileSchema.parse({...base,executable:snapshot.executable});
  const node=nodes.config(profile.node_id);
  const bundle=await readRemoteBundleText('crossnode-agent-diagnostics.mjs',
    new URL('../../../dist/remote/crossnode-agent-diagnostics.mjs',import.meta.url));
  if(Buffer.byteLength(bundle)>4*1024*1024)throw Error('Diagnostic size limit');
  const compressed=await compressedReader(bundle.replace('crossnodeCreateRequire(import.meta.url)',
    'crossnodeCreateRequire(process.cwd() + "/crossnode-agent-diagnostics.mjs")'));
  const source=`import{brotliDecompressSync}from'node:zlib';await import('data:text/javascript;base64,'+brotliDecompressSync(Buffer.from('${compressed}','base64'),{maxOutputLength:4194304}).toString('base64'));`;
  const args=['--input-type=module','-','--profile-base64',Buffer.from(JSON.stringify(input)).toString('base64'),
    '--codex-network',node.execution_user??node.username,manual?'manual':'auto'];
  const frame=node.remote_platform==='windows'?windowsFramedNodeStdinCommand(node,args,source,55000)
    :{command:remoteCommand(node,args),payload:source};
  signal.throwIfAborted();
  if(!nodes.live.has(node.id)||nodeRuntimeHash(nodes.config(node.id))!==snapshot.node_runtime_hash)
    throw Error('Node changed');
  return new Promise<Report>((resolve,reject)=>{
    let channel:ClientChannel|undefined,done=false,size=0;
    const buffers:Buffer[]=[];
    const finish=(value?:Report)=>{
      if(done)return;
      done=true;
      signal.removeEventListener('abort',cancel);
      try{channel?.close();}catch{}
      if(value)resolve(value);else reject(Error('Node network diagnostic unavailable'));
    };
    const cancel=()=>finish();
    signal.addEventListener('abort',cancel,{once:true});
    void nodes.exec(node.id,frame.command,{signal}).then(stream=>{
      channel=stream;
      stream.on('error',cancel);
      if(done){stream.close();return;}
      stream.stderr.resume();
      stream.on('data',(bytes:Buffer)=>{
        if(done)return;
        if((size+=bytes.length)>4096)finish();else buffers.push(Buffer.from(bytes));
      });
      stream.once('close',(code:number|null)=>{
        if(done)return;
        try{finish(code===0?report.parse(JSON.parse(Buffer.concat(buffers).toString('utf8'))):undefined);}
        catch{finish();}
      });
      stream.end(frame.payload);
    }).catch(cancel);
  });
};

type State={
  profile:AgentProfileRecord; snapshot:AgentRuntimeSnapshot; binding:string;
  mode:Mode; revision:number; windows:boolean; eligible:boolean; connection:unknown;
  checked?:number; result?:Report; pending?:Promise<void>; abort:AbortController; lastFallback?:number;
};

/** Remote settings never consult the desktop registry. Only explicit choices
 * survive Host restart. Probe evidence belongs to the live node connection. */
export class RemoteCodexNetwork {
  private states=new Map<string,State>();
  private closed=false;
  private profiles:AgentProfiles;
  private nodes:Nodes;
  private change:(id:string)=>void;
  private probe:RemoteProbe;
  constructor(profiles:AgentProfiles,nodes:Nodes,change:(id:string)=>void,probe:RemoteProbe=checkRemoteCodex){
    this.profiles=profiles;this.nodes=nodes;this.change=change;this.probe=probe;
    profiles.db.exec(`CREATE TABLE IF NOT EXISTS agent_profile_remote_codex_network (
      profile_id TEXT PRIMARY KEY,binding TEXT NOT NULL,mode TEXT NOT NULL,revision INTEGER NOT NULL)`);
  }
  forget(id:string){this.states.get(id)?.abort.abort();this.states.delete(id);}
  disconnected(node:string){
    for(const [id,s] of this.states)if(s.profile.node_id===node)this.forget(id);
  }
  close(){this.closed=true;for(const id of this.states.keys())this.forget(id);}
  private state(id:string,revision?:number){
    const p=this.profiles.get(id);
    if(this.closed||p.archived_at||p.provider!=='codex'||p.node_id==='local')fail('INVALID_REQUEST','Choose an active remote Codex profile.');
    if(revision!==undefined&&revision!==p.revision)fail('VERSION_CONFLICT','Reload the changed profile.');
    const config=this.nodes.config(p.node_id);
    const live=this.nodes.live.get(p.node_id);
    const old=this.states.get(id);
    if(old&&p.revision===old.profile.revision&&old.snapshot.node_runtime_hash===nodeRuntimeHash(config)&&
      old.profile.node_id===p.node_id&&live===old.connection)return old;
    this.forget(id);
    const snapshot=previewAgentProfile(p,this.nodes);
    const binding=hash(canonical([p.node_id,snapshot.node_runtime_hash,snapshot.executable,p.executable_args,
      p.native_config,p.environment_keys]));
    const saved=this.profiles.db.prepare('SELECT binding,mode,revision FROM agent_profile_remote_codex_network WHERE profile_id=?').get(id);
    const windows=config.remote_platform==='windows';
    const mode=saved?.binding===binding?saved.mode:undefined;
    const eligible=!p.executable_args.length && (windows?/^.*[\\/]codex\.exe$/i:/\/codex$/).test(snapshot.executable);
    const s:State={profile:p,snapshot,binding,connection:live,windows,eligible,
      mode:mode==='default'||mode==='system'&&windows?mode:'auto',revision:Number(saved?.revision??0),abort:new AbortController()};
    this.states.set(id,s);
    return s;
  }
  private selected(s:State){
    if(!s.windows||!s.eligible)return;
    if(s.mode==='system')return 'system';
    if(!s.connection)return;
    if(s.mode!=='auto'||!s.checked||Date.now()-s.checked>30*60_000||
       s.profile.environment_keys.some(key=>/^(?:HTTPS?|ALL|NO)_PROXY$/i.test(key)))return;
    const r=s.result;
    return r?.standard && !r.standard.websocket && r.system?.http && r.system.websocket && r.scope ? r.scope : undefined;
  }
  route(snapshot:AgentRuntimeSnapshot){
    if(snapshot.node_id==='local'||snapshot.provider!=='codex'||this.closed)return;
    try{
      const s=this.state(snapshot.profile_id,snapshot.profile_revision);
      if(snapshot.node_id!==s.profile.node_id||snapshot.node_runtime_hash!==s.snapshot.node_runtime_hash||
        snapshot.executable!==s.snapshot.executable)return;
      return this.selected(s);
    }catch{return;}
  }
  private schedule(s:State,manual:boolean){
    if(!s.connection||!s.eligible||s.pending||this.closed)return;
    if(!manual&&(!s.windows||s.mode!=='auto'||s.profile.environment_keys.some(k=>/^(?:HTTPS?|ALL|NO)_PROXY$/i.test(k))))return;
    const signal=AbortSignal.any([s.abort.signal,AbortSignal.timeout(55000)]);
    const previous=this.selected(s);
    const id=s.profile.id;
    s.pending=(async()=>{
      let result:Report|undefined;
      try{
        const raw=await this.probe(s.profile,s.snapshot,this.nodes,manual,signal);
        const value=report.parse(raw);
        const config=this.nodes.config(s.profile.node_id);
        if(!signal.aborted&&sameRemoteExecutionUser(value.user,config.execution_user??config.username,config.remote_platform)
           && value.platform===(s.windows?'win32':'linux'))result=value;
      }catch{/* A failed or late result supplies no routing proof. */}
      if(s.abort.signal.aborted||this.states.get(id)!==s||this.state(id)!==s)return;
      s.checked=Date.now();s.result=result;
      if(previous!==this.selected(s))this.change(id);
    })().catch(()=>{}).finally(()=>{s.pending=undefined;});
  }
  selectedProfile(id:string){
    try{
      const s=this.state(id);
      if(!s.checked||Date.now()-s.checked>(s.result?30:5)*60_000)this.schedule(s,false);
    }catch{/* Offline profiles keep native defaults. */}
  }
  fallback(id:string,node:string,binding:string,revision?:number){
    try{
      const s=this.state(id);
      if(!s.connection || !s.eligible || s.snapshot.node_runtime_hash!==binding||s.profile.node_id!==node||s.profile.revision!==revision||s.mode!=='auto')return false;
      const now=Date.now(),last=s.lastFallback;s.lastFallback=now;
      if(last&&now-last<600000&&now-(s.checked??0)>300000)this.schedule(s,false);
      return true;
    }catch{/* The profile may no longer exist. */}
  }
  get(id:string){
    const s=this.state(id);
    return {supported:s.eligible,location:s.windows?'windows' as const:'linux' as const,mode:s.mode,revision:s.revision,
      effective:this.selected(s)?'system' as const:'default' as const,checking:!!s.pending,
      result:s.checked?{checked_at:s.checked,standard:s.result?.standard??null,system:s.result?.system??null}:null};
  }
  check(id:string,revision:number){
    const s=this.state(id,revision);
    if(!s.connection)fail('NODE_DISCONNECTED','Connect this node before checking Codex.');
    if(!s.eligible)fail('INVALID_REQUEST','A native Codex executable is required.');
    this.schedule(s,true);return this.get(id);
  }
  set(id:string,revision:number,expected:number,mode:Mode){
    const s=this.state(id,revision);
    if(!s.eligible||mode==='system'&&!s.windows)fail('INVALID_REQUEST','System proxy selection requires a Windows execution node.');
    if(expected!==s.revision)fail('VERSION_CONFLICT','Reload this profile network preference.');
    const previous=this.selected(s);
    this.profiles.db.prepare(`INSERT INTO agent_profile_remote_codex_network VALUES(?,?,?,?)
      ON CONFLICT(profile_id) DO UPDATE SET binding=excluded.binding,mode=excluded.mode,revision=excluded.revision`)
      .run(id,s.binding,mode,expected+1);
    this.forget(id);
    const next=this.state(id);
    if(mode!==s.mode || previous!==this.selected(next))this.change(id);
    if(mode==='auto')this.schedule(next,false);
    return this.get(id);
  }
}
