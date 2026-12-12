import type {ClientChannel} from 'ssh2';
import {CrossnodeError} from '../../contracts/src/error.ts';
import {attachmentTransportLimits} from '../../agent-host/src/image-input.ts';
import {RemoteRuntimeFileError} from './remote-runtime-files.ts';

const commandLimit=Math.ceil(attachmentTransportLimits.imageTotalBytes/3)*4+4*1024*1024;
/** One SSH channel stages private bytes, then waits for an explicit local
 * commit. Neither staging nor its acknowledgement can admit a model command. */
export const remoteDurableTurnScript=String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const q=JSON.parse(Buffer.from(process.argv[1],'base64').toString()),root=q.runtime_directory;
const pending=[],input=process.stdin[Symbol.asyncIterator]();let chunk=Buffer.alloc(0),offset=0,timer;
const timeout=()=>{clearTimeout(timer);timer=setTimeout(()=>process.stdin.destroy(Error('Input timed out')),60000);};
const next=async()=>{if(offset<chunk.length)return;timeout();const item=await input.next();if(item.done)throw Error('Input ended before commit');chunk=Buffer.from(item.value);offset=0;};
const line=async()=>{let value='';while(true){await next();const end=chunk.indexOf(10,offset),stop=end<0?chunk.length:end;value+=chunk.subarray(offset,stop).toString('utf8');offset=end<0?stop:end+1;if(Buffer.byteLength(value)>16384)throw Error('Header exceeds bound');if(end>=0)return value;}};
const directory=()=>{const d=fs.lstatSync(root);if(!d.isDirectory()||d.isSymbolicLink()||(d.mode&0o077)||d.uid!==process.getuid())throw Error('Invalid durable directory');};
const bootstrap=()=>{directory();const file=path.join(root,'runtime-bootstrap.json'),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384||(s.mode&0o077)||s.uid!==process.getuid())throw Error('Invalid durable bootstrap');const bytes=fs.readFileSync(file),b=JSON.parse(bytes);if(b.durable!==true||b.runtime_directory!==root||crypto.createHash('sha256').update(b.control_lease).digest('hex')!==q.lease_sha256||path.dirname(b.command_file)!==root)throw Error('Durable owner changed');return {b,hash:crypto.createHash('sha256').update(bytes).digest('hex')};};
(async()=>{
 timeout();const owned=bootstrap(),header=JSON.parse(await line());
 if(header.version!==1||!Array.isArray(header.files)||header.files.length!==4)throw Error('Invalid durable turn');
 const names=new Set();let total=0;
 for(let i=0;i<header.files.length;i++){
  const f=header.files[i],isCommand=i===3;
  if(typeof f.name!=='string'||f.name.length>512||f.name.includes('\\')||f.name.includes('\0')||path.basename(f.name)!==f.name||f.name==='.'||f.name==='..'||names.has(f.name)||!Number.isSafeInteger(f.size)||f.size<0||f.size>(isCommand?${commandLimit}:1048576))throw Error('Invalid durable turn file');
  if(isCommand?path.join(root,f.name)!==owned.b.command_file:!/^.+\.(token|bridge\.json|mcp\.json)$/.test(f.name))throw Error('Invalid durable turn file');
  names.add(f.name);total+=f.size;
 }
 const token=header.files[0].name;if(!token.endsWith('.token')||header.files[1].name!==token.slice(0,-6)+'.bridge.json'||header.files[2].name!==token.slice(0,-6)+'.mcp.json')throw Error('Invalid durable turn binding');
 const nonce=crypto.randomBytes(16).toString('hex');
 for(const f of header.files){
  const destination=path.join(root,f.name),temporary=destination+'.'+nonce+'.tmp',fd=fs.openSync(temporary,'wx',0o600);pending.push({temporary,destination});
  try{let remaining=f.size;while(remaining){await next();const count=Math.min(remaining,chunk.length-offset);let written=0;while(written<count)written+=fs.writeSync(fd,chunk,offset+written,count-written);offset+=count;remaining-=count;}fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 }
 process.stdout.write(JSON.stringify({staged:nonce})+'\n');
 const commit=JSON.parse(await line());if(commit.commit!==nonce||bootstrap().hash!==owned.hash)throw Error('Durable commit binding changed');
 // The final rename is the only admission boundary. No retry lives here.
 for(const item of pending)fs.renameSync(item.temporary,item.destination);
 process.stdout.write(JSON.stringify({committed:nonce})+'\n');
})().catch(()=>{process.stderr.write('Durable turn publication failed.\n');process.exitCode=1;}).finally(()=>{
 clearTimeout(timer);for(const item of pending){try{fs.unlinkSync(item.temporary);}catch(e){if(e.code!=='ENOENT')process.exitCode=1;}}process.stdin.destroy();
});
`;

type TurnFile={name:string;bytes:string|Buffer};
export async function publishRemoteDurableTurn(options:{
  open():Promise<ClientChannel>;signal:AbortSignal;files:TurnFile[];command:TurnFile;
  onPrepared():void;beforePublish():void;
}):Promise<void>{
  const all=[...options.files,options.command];
  const lengths=all.map(f=>Buffer.isBuffer(f.bytes)?f.bytes.length:Buffer.byteLength(f.bytes));
  if(all.length!==4||lengths.some((size,index)=>size>(index===3?commandLimit:1024*1024)))
    throw new RemoteRuntimeFileError('prepare',new Error('Durable turn exceeds file bounds'));
  let channel:ClientChannel|undefined,publishing=false,committed=false,settled=false,pending='',nonce:string|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let resolve!:()=>void,reject!:(error:unknown)=>void;
  const done=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});void done.catch(()=>{});
  const finish=(error?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);options.signal.removeEventListener('abort',abort);
    if(error){channel?.close();reject(error instanceof RemoteRuntimeFileError?error:new RemoteRuntimeFileError(publishing?'publish':'prepare',error));}else resolve();};
  const touch=()=>{clearTimeout(timer);timer=setTimeout(()=>finish(new CrossnodeError('DISCONNECTED','Durable turn publication timed out.')),60000);};
  const abort=()=>finish(new CrossnodeError('CANCELLED','Durable turn publication cancelled.'));
  options.signal.addEventListener('abort',abort,{once:true});
  try{
    options.signal.throwIfAborted();touch();channel=await options.open();
    if(settled){channel.close();return await done;}
    const current=channel;
    current.stderr.resume();
    current.once('error',(error:Error)=>finish(error));
    current.once('close',(code?:number)=>finish(committed&&code===0?undefined:new CrossnodeError('DISCONNECTED','Durable turn publication was not confirmed.')));
    current.on('data',(bytes:Buffer)=>{
      if(settled)return;touch();pending+=bytes.toString('utf8');if(pending.length>16384){finish(new Error('Invalid durable acknowledgement'));return;}
      try{let newline:number;while((newline=pending.indexOf('\n'))>=0){const frame=JSON.parse(pending.slice(0,newline));pending=pending.slice(newline+1);
        if(nonce===undefined&&typeof frame.staged==='string'&&/^[a-f0-9]{32}$/.test(frame.staged)){
          nonce=frame.staged;options.signal.throwIfAborted();options.onPrepared();options.signal.throwIfAborted();options.beforePublish();options.signal.throwIfAborted();
          if(settled)return;
          publishing=true;current.end(JSON.stringify({commit:nonce})+'\n');
        }else if(publishing&&!committed&&frame.committed===nonce)committed=true;
        else throw Error('Invalid durable acknowledgement');
      }}catch(error){finish(error);}
    });
    const write=async(bytes:Buffer|string)=>{
      if(settled)return await done;options.signal.throwIfAborted();touch();
      await Promise.race([done,new Promise<void>((yes,no)=>current.write(bytes,error=>error?no(error):yes()))]);
    };
    await write(JSON.stringify({version:1,files:all.map((f,i)=>({name:f.name,size:lengths[i]}))})+'\n');
    // Preserve the 256 KiB window on the SSH fallback while respecting the
    // 64 KiB per-write bound. Buffer views share storage. Commit still requires
    // the remote staged receipt and the final local publication check.
    const chunk = 64 * 1024;
    for (const file of all) {
      const bytes = Buffer.isBuffer(file.bytes) ? file.bytes : Buffer.from(file.bytes);
      for (let offset = 0; offset < bytes.length;) {
        const batch: Promise<void>[] = [];
        for (let i = 0; i < 4 && offset < bytes.length; i++, offset += chunk)
          batch.push(write(bytes.subarray(offset, offset + chunk)));
        await Promise.all(batch);
      }
    }
    await done;
  }catch(error){finish(error);await done;}
  finally{clearTimeout(timer);options.signal.removeEventListener('abort',abort);channel?.close();}
}
