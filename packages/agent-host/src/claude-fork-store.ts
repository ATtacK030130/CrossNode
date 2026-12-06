import {createReadStream,type Stats} from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import type {SessionStore,SessionStoreEntry} from '@anthropic-ai/claude-agent-sdk';
import {findClaudeHistoryFile} from './claude-fork-history.ts';
import {claudeForkError,type ClaudeForkStage} from './claude-fork-protocol.ts';

// The official SessionStore contract is alpha. The repository pins this SDK;
// differential tests must pass before updating it. SDK still selects the chain,
// retains tool/compact records, remaps UUIDs, and constructs every output entry.
export const CLAUDE_FORK_STORE_SDK_VERSION='0.3.312';
export type ClaudeForkProgress={stage:ClaudeForkStage;read_bytes?:number;written_bytes?:number;source_bytes?:number;entries?:number};
type Key=Parameters<SessionStore['load']>[0];

export class ClaudeForkStore implements SessionStore {
  readonly sourceSessionId:string;
  readonly sourceFile:string;
  readonly sourceBytes:number;
  readonly signal:AbortSignal;
  readonly progress:(value:ClaudeForkProgress)=>void;
  private sourceStat:Stats;
  private loading?:Promise<SessionStoreEntry[]>;
  private entries?:SessionStoreEntry[];
  private projectKey?:string;
  private temporary?:string;
  private appending=false;
  publishedSessionId?:string;
  loadCalls=0;
  sourceReads=0;

  private constructor(sessionId:string,file:string,stat:Stats,signal:AbortSignal,progress:(value:ClaudeForkProgress)=>void){
    this.sourceSessionId=sessionId;this.sourceFile=file;this.sourceStat=stat;this.sourceBytes=stat.size;this.signal=signal;this.progress=progress;
  }
  static async open(sessionId:string,signal:AbortSignal,progress:(value:ClaudeForkProgress)=>void){
    signal.throwIfAborted();
    const file=await findClaudeHistoryFile(sessionId);
    if(!file)throw claudeForkError('history_unavailable','reading_history');
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.size===0)
      throw claudeForkError('history_unavailable','reading_history');
    return new ClaudeForkStore(sessionId,file,stat,signal,progress);
  }
  private assertKey(key:Key){
    if(key.subpath!==undefined||!key.projectKey)throw claudeForkError('history_unavailable','reading_history');
    this.projectKey??=key.projectKey;
    if(key.projectKey!==this.projectKey)throw claudeForkError('history_unavailable','reading_history');
  }
  async load(key:Key):Promise<SessionStoreEntry[]|null>{
    this.signal.throwIfAborted();this.assertKey(key);
    if(key.sessionId!==this.sourceSessionId)return null;
    this.loadCalls++;
    return this.loading??=(this.readSource());
  }
  private async readSource(){
    this.sourceReads++;
    const entries:SessionStoreEntry[]=[];
    const stream=createReadStream(this.sourceFile,{encoding:'utf8',end:this.sourceBytes-1,signal:this.signal});
    const lines=createInterface({input:stream,crlfDelay:Infinity});
    let readBytes=0,lastReported=0;
    try{
      for await(const line of lines){
        this.signal.throwIfAborted();readBytes+=Buffer.byteLength(line)+1;
        if(line.trim()){
          // Match the SDK's JSONL parser: malformed non-message/torn lines are
          // ignored. Every valid record is passed through, including metadata.
          try{const value=JSON.parse(line);if(value&&typeof value==='object')entries.push(value);}catch{}
        }
        if(readBytes-lastReported>=1024*1024){lastReported=readBytes;this.progress({stage:'reading_history',read_bytes:Math.min(readBytes,this.sourceBytes),source_bytes:this.sourceBytes,entries:entries.length});}
      }
    }finally{lines.close();stream.destroy();}
    await this.assertSourceUnchanged();
    this.entries=entries;
    this.progress({stage:'reading_history',read_bytes:this.sourceBytes,source_bytes:this.sourceBytes,entries:entries.length});
    return entries;
  }
  rawEntries(){
    if(!this.entries)throw claudeForkError('history_read_failed','locating_anchor');
    return this.entries;
  }
  async assertSourceUnchanged(){
    this.signal.throwIfAborted();const stat=await fs.lstat(this.sourceFile);
    if(!stat.isFile()||stat.ino!==this.sourceStat.ino||stat.size!==this.sourceStat.size||stat.mtimeMs!==this.sourceStat.mtimeMs)
      throw claudeForkError('history_read_failed','reading_history');
  }
  async append(key:Key,entries:SessionStoreEntry[]){
    this.signal.throwIfAborted();this.assertKey(key);
    if(!/^[a-f0-9-]{36}$/i.test(key.sessionId)||key.sessionId===this.sourceSessionId||this.appending||this.publishedSessionId||!entries.length)
      throw claudeForkError('invalid_result','copying_history');
    this.appending=true;
    const directory=path.dirname(this.sourceFile),destination=path.join(directory,key.sessionId+'.jsonl');
    const temporary=path.join(directory,'.crossnode-fork-'+key.sessionId+'-'+randomUUID()+'.tmp');
    let handle:Awaited<ReturnType<typeof fs.open>>|undefined;
    try{
      await this.assertSourceUnchanged();
      handle=await fs.open(temporary,'wx',0o600);this.temporary=temporary;
      let buffers:Buffer[]=[],pending=0,written=0,count=0;
      const flush=async()=>{
        if(!pending)return;this.signal.throwIfAborted();
        const bytes=buffers.length===1?buffers[0]:Buffer.concat(buffers,pending);
        await handle!.writeFile(bytes);written+=bytes.length;buffers=[];pending=0;
        this.progress({stage:'copying_history',written_bytes:written,source_bytes:this.sourceBytes,entries:count});
      };
      for(const entry of entries){
        this.signal.throwIfAborted();const bytes=Buffer.from(JSON.stringify(entry)+'\n');
        buffers.push(bytes);pending+=bytes.length;count++;
        if(pending>=256*1024)await flush();
      }
      await flush();this.signal.throwIfAborted();await handle.sync();await handle.close();handle=undefined;
      await this.assertSourceUnchanged();this.signal.throwIfAborted();
      // A same-directory hard link is an atomic, exclusive publication: unlike
      // POSIX rename it can never overwrite an existing session. Until here no
      // partial *.jsonl is visible to the CLI or another fork operation.
      await fs.link(temporary,destination);this.publishedSessionId=key.sessionId;
      await fs.unlink(temporary);this.temporary=undefined;
    }finally{
      await handle?.close().catch(()=>{});
      if(this.temporary===temporary){await fs.unlink(temporary).catch(()=>{});this.temporary=undefined;}
      this.appending=false;
    }
  }
  async close(){
    // Only the unpublished file created by this instance is eligible. Never
    // clean another fork, an old timeout candidate, or the original history.
    if(this.temporary){const own=this.temporary;this.temporary=undefined;await fs.unlink(own).catch(()=>{});}
    this.entries=undefined;this.loading=undefined;
  }
}
