import * as fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type { Writable } from 'node:stream';
import {durableJournalFilename,durableOwnerFilename,durableMaxFrameBytes,readDurableBootstrap,parseDurableFrame} from './durable-runtime.ts';
import { RuntimeDirectorySignal } from './runtime-directory-signal.ts';
import { windowsProcessAlive, windowsProcessAliveFast } from './windows-control-platform.ts';

/** Backpressure may repeat for every chunk of a restored conversation. Remove
 * the losing listeners as well as the winning one, and let a detached reader
 * stop without waiting for a consumer that has stopped draining stdout. */
export function waitForObserverDrain(output: Writable, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      output.removeListener('drain', drained);
      output.removeListener('error', failed);
      output.removeListener('close', closed);
      signal.removeEventListener('abort', drained);
    };
    const drained = () => { cleanup(); resolve(); };
    const failed = (error: Error) => { cleanup(); reject(error); };
    const closed = () => failed(new Error('Durable observer output closed.'));
    output.once('drain', drained);
    output.once('error', failed);
    output.once('close', closed);
    signal.addEventListener('abort', drained, { once: true });
    if (output.destroyed) closed();
  });
}

export interface DurableRuntimeStreamOptions {
  filename: string;
  digest: string;
  seq: number;
  offset: number;
  signal: AbortSignal;
  /** New control clients can distinguish a real replay from an idle stream.
   * Legacy CLI readers keep their original frame order unless opted in. */
  reportProgress?: boolean;
  /** One newline-terminated JSON frame, including heartbeat frames. */
  write?: (line: string) => Promise<void>;
  /** Zero-copy UTF-8 Buffer writer (newline-terminated). Preferred when supplied. */
  writeBuffer?: (frame: Buffer) => Promise<void>;
}

/** A confirmed stopped predecessor can still occupy the owner file between
 * spawn and the new worker's first publication. The existing exclusive launch
 * claim binds exactly that predecessor; it is never a generic owner bypass. */
function awaitingOwnerHandoff(filename:string,digest:string,ownerBytes:Buffer):boolean{
  const bootstrap=readDurableBootstrap(filename,digest);
  const claimFile=path.join(bootstrap.runtime_directory,'runtime-launch-'+digest+'.json');
  try{
    const stat=fs.lstatSync(claimFile);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8192||
      process.platform!=='win32'&&(stat.mode&0o077)||process.getuid&&stat.uid!==process.getuid())return false;
    const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
    return claim.version===1&&claim.lease_sha256===digest&&
      claim.previous_owner_sha256===createHash('sha256').update(ownerBytes).digest('hex');
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
}

/** An independently cancellable reader for either a CLI observer or one
 * subscription in a shared service. It never owns the background runtime. */
export async function streamDurableRuntime(options:DurableRuntimeStreamOptions):Promise<void>{
  const {filename,digest,signal}=options;
  let {seq,offset}=options;
  if(!Number.isSafeInteger(seq)||seq<0||!Number.isSafeInteger(offset)||offset<0||(seq===0)!==(offset===0))throw new Error('Invalid observer cursor.');
  if(signal.aborted)return;
  const bootstrap=readDurableBootstrap(filename,digest),directory=bootstrap.runtime_directory,journalName=durableJournalFilename(digest);
  let fd:number|undefined,pendingChunks:Buffer[]=[],pendingBytes=0,readOffset=offset,lastWrite=performance.now(),lastWinIdentityCheck=0;
  let handoffDeadline:number|undefined,reportedCatchup:boolean|undefined;
  const changes=new RuntimeDirectorySignal(directory,[journalName,durableOwnerFilename]);
  const stop=()=>changes.close();
  signal.addEventListener('abort',stop,{once:true});
  // A subscriber can detach while its output is backpressured. Remove the
  // abort listener after each completed write; no losing waiters accumulate.
  const emit=async(item:string|Buffer)=>{
    if(signal.aborted)return;
    await new Promise<void>((resolve,reject)=>{
      let settled=false;
      const done=(failed=false,error?:unknown)=>{if(settled)return;settled=true;signal.removeEventListener('abort',cancel);failed?reject(error):resolve();};
      const cancel=()=>done();
      signal.addEventListener('abort',cancel,{once:true});
      if(signal.aborted){cancel();return;}
      try{
        const work=options.writeBuffer
          ?options.writeBuffer(Buffer.isBuffer(item)?item:Buffer.from(item))
          :options.write
            ?options.write(Buffer.isBuffer(item)?item.toString('utf8'):item)
            :Promise.reject(new Error('Durable observer requires write or writeBuffer.'));
        Promise.resolve(work).then(()=>done(),error=>done(true,error));
      }catch(error){done(true,error);}
    });
    lastWrite=performance.now();
  };
  const openJournal=()=>{
    try{const file=path.join(directory,journalName),stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||
        (process.platform!=='win32'&&(stat.mode&0o077))||(process.getuid&&stat.uid!==process.getuid()))throw new Error('Invalid durable journal.');
      return fs.openSync(file,'r');
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  };
  const progress=async(caughtUp:boolean)=>{
    await emit(JSON.stringify({durable_heartbeat:1,lease_sha256:digest,cursor:{seq,offset},caught_up:caughtUp})+'\n');
    reportedCatchup=caughtUp;
  };
  try{
    while(!signal.aborted){
      const observedRevision=changes.revision;
      if(fd===undefined)fd=openJournal();
      if(fd!==undefined){
        const stat=fs.fstatSync(fd);if(stat.size<readOffset)throw new Error('Durable journal was truncated.');
        if(options.reportProgress&&reportedCatchup===undefined&&stat.size>readOffset)await progress(false);
        while(stat.size>readOffset&&!signal.aborted){
          const bytes=Buffer.allocUnsafe(Math.min(256*1024,stat.size-readOffset)),read=fs.readSync(fd,bytes,0,bytes.length,readOffset);
          if(!read)break;readOffset+=read;
          const slice=bytes.subarray(0,read);
          let start=0,newline:number;
          // Scan only the newly read slice (O(N)) and assemble multi-chunk frames
          // once at newline boundaries instead of quadratic Buffer.concat per read.
          while((newline=slice.indexOf(10,start))>=0&&!signal.aborted){
            const segment=slice.subarray(start,newline+1);
            const totalLen=pendingBytes+segment.length;
            if(totalLen-1>durableMaxFrameBytes)throw new Error('Durable journal frame exceeds its bound.');
            let lineWithNewline:Buffer;
            if(pendingChunks.length===0){
              lineWithNewline=segment;
            }else{
              pendingChunks.push(segment);
              lineWithNewline=Buffer.concat(pendingChunks,totalLen);
              pendingChunks=[];pendingBytes=0;
            }
            const line=lineWithNewline.toString('utf8',0,lineWithNewline.length-1);
            const value=parseDurableFrame(line,digest,{seq,offset},lineWithNewline.length-1);
            seq=value.seq;offset=value.offset;start=newline+1;
            await emit(options.writeBuffer?lineWithNewline:line+'\n');
          }
          if(!signal.aborted&&start<slice.length){
            const remainder=slice.subarray(start);
            pendingBytes+=remainder.length;
            if(pendingBytes>durableMaxFrameBytes)throw new Error('Durable journal frame exceeds its bound.');
            pendingChunks.push(remainder);
          }
        }
      }
      if(signal.aborted)break;
      let ended=false;
      try{const ownerBytes=fs.readFileSync(path.join(directory,durableOwnerFilename)),owner=JSON.parse(ownerBytes.toString('utf8'));
        const handoff=owner.lease_sha256!==digest&&seq===0&&awaitingOwnerHandoff(filename,digest,ownerBytes);
        if(owner.lease_sha256!==digest&&!handoff)throw new Error('Durable owner changed.');
        if(handoff){
          handoffDeadline??=performance.now()+15000;
          if(performance.now()>=handoffDeadline)throw Object.assign(
            new Error('The replacement worker did not publish its ownership before the startup deadline.'),
            {code:'RUNTIME_READY_TIMEOUT'});
        }
        ended=!handoff&&owner.state==='closed';
        if(!handoff&&!ended&&process.platform==='linux')try{
          const v=fs.readFileSync('/proc/'+owner.pid+'/stat','utf8');
          ended=v.slice(v.lastIndexOf(')')+2).trim().split(/\s+/)[19]!==owner.start_ticks||
            fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()!==owner.boot_id;
        }catch(error){if(['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code??''))ended=true;else throw error;}
        else if(!handoff&&!ended&&process.platform==='win32'){
          if(!Number.isSafeInteger(owner.pid)||owner.pid<1||!windowsProcessAliveFast(owner.pid)){ended=true;}
          else if(performance.now()-lastWinIdentityCheck>=10000){
            lastWinIdentityCheck=performance.now();
            if(!windowsProcessAlive(owner))ended=true;
          }
        }
      }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      // Closing is published after the last append. An append may have happened
      // after the size snapshot above, including while stdout was backpressured.
      // Drain those persisted frames before treating the owner's close as EOF.
      if(ended){
        // The journal may also have appeared between this iteration's initial
        // ENOENT and the owner's close. Reopen with the same ownership checks.
        if(fd===undefined)fd=openJournal();
        if(fd===undefined)throw new Error('Durable journal is missing for a stopped owner.');
        if(fs.fstatSync(fd).size>readOffset)continue;
        if(pendingBytes>0)throw new Error('Durable journal ended with an incomplete frame.');
        if(options.reportProgress&&reportedCatchup!==true)await progress(true);
        break;
      }
      // watch drives the hot path. This fallback detects a killed owner even
      // when a network filesystem misses notifications; it is not per-event RPC.
      // Data already proves liveness. Heartbeats use the same awaited writer,
      // so they cannot bypass backpressure or race another frame on this stream.
      // Replay is scoped to this attachment's initial catch-up. Once caught
      // up, a concurrently appended live frame (including a partial write)
      // must not turn normal streaming back into a synchronization phase.
      if(options.reportProgress&&reportedCatchup!==true){
        const caughtUp=pendingBytes===0&&(fd===undefined?offset===0:fs.fstatSync(fd).size===readOffset);
        if(reportedCatchup!==caughtUp||performance.now()-lastWrite>=2000)await progress(caughtUp);
      }else if(performance.now()-lastWrite>=2000)
        await emit(JSON.stringify({durable_heartbeat:1,lease_sha256:digest})+'\n');
      await changes.wait(observedRevision,signal);
    }
  }finally{
    signal.removeEventListener('abort',stop);changes.close();if(fd!==undefined)fs.closeSync(fd);
  }
}

/** Expendable SSH CLI reader. Only this wrapper owns process I/O and signals. */
export async function observeDurableRuntime(filename:string,digest:string,seq:number,offset:number){
  const abort=new AbortController(),stop=()=>abort.abort();
  process.once('SIGHUP',stop);process.once('SIGTERM',stop);process.stdout.on('error',stop);
  // Closing an observer's stdin only detaches it, never its provider or worker.
  process.stdin.resume();process.stdin.once('end',stop);
  try{
    await streamDurableRuntime({filename,digest,seq,offset,signal:abort.signal,
      write:async line=>{if(!process.stdout.write(line))await waitForObserverDrain(process.stdout,abort.signal);}});
  }finally{
    abort.abort();process.stdin.pause();
    process.removeListener('SIGHUP',stop);process.removeListener('SIGTERM',stop);
    process.stdout.removeListener('error',stop);process.stdin.removeListener('end',stop);
  }
}
