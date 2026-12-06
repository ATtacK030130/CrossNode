import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {managedClaudeInstallation} from './agent-executable-update.ts';
import {findClaudeHistoryFile} from './claude-fork-history.ts';
import {nativeForkSchema,type NativeForkSpec} from './native-fork.ts';
import {claudeForkError} from './claude-fork-protocol.ts';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const windows=[1,2,4,8,16].map(value=>value*1024*1024);
const record=(value:unknown):value is Record<string,any>=>!!value&&typeof value==='object'&&!Array.isArray(value);
type Snapshot={dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint};
const same=(a:Snapshot,b:Snapshot)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
export interface ClaudeNativeForkPlan {
  sourceSessionId:string;expectedChildSessionId:string;resumeSessionAt:string;resumeDropsTurn:string;
  sourceFile:string;sourceSnapshot:Snapshot;
}
export function supportsClaudeNativeForkVersion(version:unknown):boolean{
  if(typeof version!=='string')return false;
  const match=/^(\d+)\.(\d+)\.(\d+)$/.exec(version.replace(/\.exe$/i,''));
  if(!match)return false;
  const parts=match.slice(1).map(Number);if(!parts.every(Number.isSafeInteger))return false;
  return parts[0]>2||parts[0]===2&&(parts[1]>1||parts[1]===1&&parts[2]>=223);
}
/** Use the verified installer's concrete executable version. Custom wrappers,
 * copied launchers with no concrete version and unknown versions keep the
 * existing SDK helper; no extra CLI probe or speculative version cache. */
export async function supportsClaudeNativeForkExecutable(executable:string,args?:readonly string[]):Promise<boolean>{
  // The isolated native guard/context/reopen acceptance currently covers Linux.
  // Other platforms retain the verified SDK helper until separately accepted.
  if(process.platform!=='linux')return false;
  if(args?.length)return false;
  const managed=managedClaudeInstallation(executable);if(!managed)return false;
  try{
    const actual=await fs.realpath(executable),installed=managedClaudeInstallation(actual);
    const equal=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
    return !!installed?.version&&equal(installed.installationRoot,managed.installationRoot)&&
      equal(await fs.realpath(managed.installationRoot),managed.installationRoot)&&
      (await fs.stat(actual)).isFile()&&supportsClaudeNativeForkVersion(installed.version);
  }catch{return false;}
}
function independentInput(entry:Record<string,any>){
  if(entry.type!=='user'||entry.isMeta||entry.isSidechain||entry.teamName||entry.parent_tool_use_id!=null||entry.message?.role!=='user')return false;
  const content=entry.message.content;
  return typeof content==='string'||Array.isArray(content)&&content.some(block=>record(block)&&block.type!=='tool_result');
}
export interface ClaudeForkScanMetrics { read_bytes:number; parsed_records:number; windows:number }
/** Read each tail byte and parse each complete record once. The native guard
 * remains authoritative: it can discard one declared turn, never older ranges. */
export async function resolveRecentClaudeFork(file:string,sourceId:string,messageId:string,signal?:AbortSignal,
  boundary?:'after',metrics?:ClaudeForkScanMetrics):Promise<Omit<ClaudeNativeForkPlan,'expectedChildSessionId'>|undefined>{
  if(!uuid.test(sourceId)||!uuid.test(messageId))return;
  let handle:Awaited<ReturnType<typeof fs.open>>|undefined;
  try{
    signal?.throwIfAborted();const initial=await fs.lstat(file,{bigint:true});if(!initial.isFile())return;
    handle=await fs.open(file,'r');const opened=await handle.stat({bigint:true});if(!same(initial,opened))return;
    const size=Number(opened.size);if(!Number.isSafeInteger(size)||size<=0)return;
    type Node={id:string;parent:unknown;offset:number;input:boolean;session:unknown};
    const nodes=new Map<string,Node>(),inputs:Node[]=[];
    let offset=size,pending=Buffer.alloc(0),matches=0,target:Node|undefined;
    for(const maximum of windows){
      signal?.throwIfAborted();const start=Math.max(0,size-maximum),bytes=Buffer.allocUnsafe(offset-start);
      let filled=0;while(filled<bytes.length){signal?.throwIfAborted();const read=await handle.read(bytes,filled,bytes.length-filled,start+filled);if(!read.bytesRead)return;filled+=read.bytesRead;if(metrics)metrics.read_bytes+=read.bytesRead;}
      if(metrics)metrics.windows++;
      if(offset===size&&bytes.at(-1)!==10)return;
      const batch=pending.length?Buffer.concat([bytes,pending]):bytes;
      let end=offset===size?batch.length-1:batch.length;
      while(end>0){
        const previous=batch.lastIndexOf(10,end-1);
        if(previous<0&&start>0)break;
        const first=previous+1,line=new TextDecoder('utf-8',{fatal:true}).decode(batch.subarray(first,end));
        if(line.trim()){
          const entry:unknown=JSON.parse(line);if(!record(entry))return;
          if(metrics)metrics.parsed_records++;
          if(entry.uuid===messageId)matches++;
          if(matches>1)return;
          const input=independentInput(entry);
          if(typeof entry.uuid==='string'&&uuid.test(entry.uuid)&&!entry.isSidechain&&!entry.teamName&&entry.parent_tool_use_id==null){
            if(nodes.has(entry.uuid))return;
            const node={id:entry.uuid,parent:entry.parentUuid,offset:start+first,input,session:entry.sessionId};
            nodes.set(node.id,node);if(input)inputs.push(node);if(node.id===messageId)target=node;
          }
        }
        end=previous<0?0:previous;
      }
      pending=end?Buffer.from(batch.subarray(0,end)):Buffer.alloc(0);offset=start;
      if(target){
        if(target.session!==sourceId||!target.input)return;
        const later=inputs.filter(node=>node.offset>target!.offset);
        let resumeSessionAt:unknown=target.parent,resumeDropsTurn=messageId;
        if(boundary==='after'){
          if(later.length>1)return;
          const parents=new Set<unknown>();
          for(const node of nodes.values())if(node.session===sourceId&&node.offset>target.offset){
            if(parents.has(node.parent))return;
            parents.add(node.parent);
          }
          if(later.length){resumeSessionAt=later[0].parent;resumeDropsTurn=later[0].id;}
          else resumeSessionAt=[...nodes.values()].filter(node=>node.session===sourceId&&node.offset>=target!.offset)
            .sort((a,b)=>b.offset-a.offset)[0]?.id;
          const seen=new Set<string>();let cursor=typeof resumeSessionAt==='string'?nodes.get(resumeSessionAt):undefined;
          while(cursor&&cursor.id!==messageId){
            if(seen.has(cursor.id)||cursor.input||cursor.session!==sourceId)return;
            seen.add(cursor.id);cursor=typeof cursor.parent==='string'?nodes.get(cursor.parent):undefined;
          }
          if(!cursor)return;
          seen.add(messageId);
          // A sibling chain cannot be silently chosen as the selected turn's end.
          if([...nodes.values()].some(node=>node.session===sourceId&&node.offset>target!.offset&&
              node.offset<=(nodes.get(String(resumeSessionAt))?.offset??-1)&&!seen.has(node.id)))return;
        }else if(later.length)return;
        if(typeof resumeSessionAt!=='string'||!uuid.test(resumeSessionAt)||
            boundary!=='after'&&resumeSessionAt===messageId)return;
        if(!same(initial,await handle.stat({bigint:true}))||!same(initial,await fs.lstat(file,{bigint:true})))return;
        return {sourceSessionId:sourceId,resumeSessionAt,resumeDropsTurn,sourceFile:file,sourceSnapshot:initial};
      }
      // Once newer independent input proves the target outside the guarded
      // range, stop scanning and use the unchanged SDK history-copy fallback.
      if(inputs.length>(boundary==='after'?1:0))return;
      if(start===0)return;
    }
  }catch(error){if(signal?.aborted)throw error;}
  finally{await handle?.close().catch(()=>{});}
}
export async function prepareClaudeNativeFork(fork:NativeForkSpec,options:{executable:string;executableArgs?:readonly string[];environment:NodeJS.ProcessEnv;signal?:AbortSignal}):Promise<ClaudeNativeForkPlan|undefined>{
  nativeForkSchema.parse(fork);options.signal?.throwIfAborted();
  if(!fork.before_message_id||!await supportsClaudeNativeForkExecutable(options.executable,options.executableArgs))return;
  const root=options.environment.CLAUDE_CONFIG_DIR||path.join(options.environment.HOME||options.environment.USERPROFILE||os.homedir(),'.claude');
  let source:string|undefined;
  try{source=await findClaudeHistoryFile(fork.source_native_session_id,root);}catch{options.signal?.throwIfAborted();return;}
  if(!source)return;
  const boundary=await resolveRecentClaudeFork(source,fork.source_native_session_id,fork.before_message_id,options.signal,fork.boundary);
  options.signal?.throwIfAborted();return boundary?{...boundary,expectedChildSessionId:randomUUID()}:undefined;
}
export async function assertClaudeNativeForkSource(plan:ClaudeNativeForkPlan,signal?:AbortSignal){
  signal?.throwIfAborted();
  if(!same(plan.sourceSnapshot,await fs.lstat(plan.sourceFile,{bigint:true})))throw claudeForkError('history_read_failed','locating_anchor');
}
