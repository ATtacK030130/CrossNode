import {spawn} from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {fail} from '../../contracts/src/index.ts';
import {findPowerShell7} from '../../p0-host/src/command-shell.ts';

export interface TerminalTransport {
  write(data:string):Promise<void>;
  resize(cols:number,rows:number):Promise<void>;
  pause():void;
  resume():void;
  close():Promise<void>;
}
export interface LocalTerminalOptions {
  cwd:string;cols:number;rows:number;shell?:string;signal?:AbortSignal;
  onData(data:Buffer):void;
  onExit(result:{code:number|null;signal?:string}):void;
  onError?(error:Error):void;
}
export interface LocalTerminalResult {transport:TerminalTransport;shell:string;user:string;cwd:string;pid?:number}

const nativeFolder=fileURLToPath(new URL('../../../dist/native/',import.meta.url));
const failure=(code:string,message:string)=>Object.assign(new Error(message),{code});
const hasFile=async(file:string)=>fs.stat(file).then(stat=>stat.isFile(),()=>false);
function dimensions(cols:number,rows:number){
  if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<1||rows<1||cols>32767||rows>32767)
    fail('INVALID_INPUT','Terminal dimensions are invalid.');
}

/** Inherit the human's shell environment, never the Workbench control capability. */
export function localTerminalEnvironment(source:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  const env:NodeJS.ProcessEnv={};
  for(const [key,value] of Object.entries(source))
    if(value!==undefined&&!/^(CROSSNODE_|TAURI_|CODEX_(?:THREAD|TURN|SANDBOX|INTERNAL|MANAGED|BEARER_TOKEN|CAPABILITY))/i.test(key)
      &&!['NODE_CHANNEL_FD','NODE_UNIQUE_ID'].includes(key.toUpperCase()))env[key]=value;
  env.TERM='xterm-256color';env.COLORTERM='truecolor';
  return env;
}

export async function localTerminalShell(shell='default',env=localTerminalEnvironment(),options:{platform?:NodeJS.Platform;available?:(file:string)=>Promise<boolean>}={}){
  const platform=options.platform??process.platform;
  if(platform==='darwin'||platform==='linux'){
    if(!['default','zsh','bash','sh'].includes(shell))fail('INVALID_INPUT','Select an installed terminal shell.');
    const available=options.available??(async(file:string)=>fs.access(file,fs.constants.X_OK).then(()=>hasFile(file),()=>false));
    const candidates=shell==='default'
      ?(platform==='darwin'?[env.SHELL,'/bin/zsh','/bin/bash','/bin/sh']:[env.SHELL,'/bin/bash','/usr/bin/bash','/bin/zsh','/usr/bin/zsh','/bin/sh','/usr/bin/sh'])
      :(platform==='darwin'?['/bin/'+shell]:['/bin/'+shell,'/usr/bin/'+shell]);
    for(const executable of candidates){
      if(!executable||!path.posix.isAbsolute(executable)||/[\x00-\x1f\x7f]/.test(executable)||!await available(executable))continue;
      return {executable,args:['-l'],name:path.posix.basename(executable)};
    }
    fail('NOT_FOUND','The selected terminal shell is unavailable.');
  }
  if(platform!=='win32')fail('UNSUPPORTED','Local interactive terminals require Windows, macOS, or Linux.');
  if(!['default','powershell','pwsh','cmd'].includes(shell))fail('INVALID_INPUT','Select an installed terminal shell.');
  const variable=(name:string)=>Object.entries(env).find(([key])=>key.toUpperCase()===name)?.[1];
  const system=variable('SYSTEMROOT')??'C:\\Windows';
  const powershell=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
  if(shell==='default'||shell==='pwsh'){
    const executable=await findPowerShell7(env);
    if(executable)return {executable,args:['-NoLogo'],name:'pwsh'};
    if(shell==='pwsh')fail('NOT_FOUND','PowerShell 7 is not installed.');
  }
  const executable=shell==='cmd'?path.join(system,'System32','cmd.exe'):powershell;
  if(!await hasFile(executable))fail('NOT_FOUND','The selected terminal shell is unavailable.');
  return {executable,args:shell==='cmd'?['/D','/Q']:['-NoLogo'],name:shell==='cmd'?'cmd':'powershell'};
}

export function terminalHelperFilename(file:unknown,platform:NodeJS.Platform=process.platform):file is string{
  return typeof file==='string'&&(platform==='win32'?/^crossnode-terminal-[a-f0-9]{16}\.exe$/:/^crossnode-terminal-[a-f0-9]{16}$/).test(file);
}
async function helperPath(){
  let manifest:{file?:unknown;sha256?:unknown};
  try{manifest=JSON.parse(await fs.readFile(path.join(nativeFolder,'crossnode-terminal.json'),'utf8'));}
  catch{fail('TERMINAL_UNAVAILABLE','Build the native terminal helper before opening a local terminal.');}
  if(!terminalHelperFilename(manifest.file)||typeof manifest.sha256!=='string'||!/^[a-f0-9]{64}$/.test(manifest.sha256))
    fail('TERMINAL_UNAVAILABLE','The native terminal helper manifest is invalid.');
  const filename=path.join(nativeFolder,manifest.file),bytes=await fs.readFile(filename);
  if(createHash('sha256').update(bytes).digest('hex')!==manifest.sha256)fail('TERMINAL_UNAVAILABLE','The native terminal helper integrity check failed.');
  return filename;
}

/** Independent ConPTY/Unix PTY; the parent owns its job/session lifetime. */
export async function startLocalTerminal(options:LocalTerminalOptions):Promise<LocalTerminalResult>{
  options.signal?.throwIfAborted();dimensions(options.cols,options.rows);
  if(!path.isAbsolute(options.cwd)||!await fs.stat(options.cwd).then(stat=>stat.isDirectory(),()=>false))
    fail('NOT_FOUND','The terminal working directory does not exist.');
  const env=localTerminalEnvironment(),shell=await localTerminalShell(options.shell,env),helper=await helperPath();
  options.signal?.throwIfAborted();
  const child=spawn(helper,[],{cwd:options.cwd,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
  let ready=false,closed=false,closing=false,pid:number|undefined,exitCode:number|null=null,exitSignal:string|undefined;
  let failed:Error|undefined,sequence=0,buffer='',queuedBytes=0;
  const decoder=new StringDecoder('utf8');
  const pending=new Map<number,{resolve():void;reject(error:Error):void}>();
  let readyResolve!:()=>void,readyReject!:(error:Error)=>void,doneResolve!:()=>void;
  const initialized=new Promise<void>((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  const done=new Promise<void>(resolve=>{doneResolve=resolve;});
  void initialized.catch(()=>{});
  const settleError=(error:Error)=>{
    failed??=error;readyReject(error);for(const item of pending.values())item.reject(error);pending.clear();
    if(!closing){closing=true;child.stdout.resume();child.stdin.end();}
  };
  const timeout=setTimeout(()=>{settleError(failure('TERMINAL_START_FAILED','Native terminal initialization did not complete.'));child.kill();},15000);timeout.unref();
  const send=(message:Record<string,unknown>,ack=true):Promise<void>=>{
    if(closed||closing)return Promise.reject(failed??failure('TERMINAL_CLOSED','The terminal has closed.'));
    const id=++sequence,text=JSON.stringify({...message,...(ack?{id}:{})})+'\n';
    if(queuedBytes+Buffer.byteLength(text)>1024*1024)return Promise.reject(failure('TERMINAL_BACKPRESSURE','The terminal input buffer is full. Wait for delivery before sending more input.'));
    queuedBytes+=Buffer.byteLength(text);
    return new Promise<void>((resolve,reject)=>{
      if(ack)pending.set(id,{resolve,reject});
      child.stdin.write(text,error=>{
        queuedBytes-=Buffer.byteLength(text);
        if(error){pending.delete(id);reject(error);settleError(error);}
        else if(!ack)resolve();
      });
    });
  };
  const close=async()=>{
    if(closed)return;
    if(!closing){closing=true;child.stdout.resume();child.stdin.end(JSON.stringify({type:'close'})+'\n');}
    const force=setTimeout(()=>child.kill(),2500);force.unref();
    await done;clearTimeout(force);
  };
  const abort=()=>{void close();};options.signal?.addEventListener('abort',abort,{once:true});
  child.stdin.on('error',error=>{if(!closing)settleError(error);});
  child.once('error',settleError);
  child.stderr.on('data',()=>{}); // Helper diagnostics are structured; do not echo inherited environment or shell content.
  child.stdout.on('data',(chunk:Buffer)=>{
    buffer+=decoder.write(chunk);
    if(buffer.length>1024*1024){settleError(failure('TERMINAL_PROTOCOL','Native terminal frame exceeded its transport size.'));return;}
    let newline;
    while((newline=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);
      try{
        const message=JSON.parse(line);
        if(message.type==='ready'&&!ready&&Number.isSafeInteger(message.pid)&&message.pid>0){ready=true;pid=message.pid;clearTimeout(timeout);readyResolve();}
        else if(message.type==='data'&&typeof message.data==='string'&&/^[A-Za-z0-9+/]*={0,2}$/.test(message.data))options.onData(Buffer.from(message.data,'base64'));
        else if(message.type==='ack'&&Number.isSafeInteger(message.id)){pending.get(message.id)?.resolve();pending.delete(message.id);}
        else if(message.type==='exit'&&Number.isInteger(message.code)){exitCode=message.code;}
        else if(message.type==='error')settleError(failure(message.code==='PTY_START_FAILED'?'TERMINAL_START_FAILED':'TERMINAL_IO_FAILED','Native terminal failed'+(Number.isInteger(message.os_error)?` (${process.platform==='win32'?'Windows':'POSIX'} ${message.os_error})`:'')+'.'));
        else settleError(failure('TERMINAL_PROTOCOL','Invalid native terminal response.'));
      }catch(error){settleError(error instanceof Error?error:failure('TERMINAL_PROTOCOL','Invalid terminal frame.'));}
    }
  });
  child.once('close',(_code,signal)=>{
    closed=true;clearTimeout(timeout);options.signal?.removeEventListener('abort',abort);
    exitSignal=signal??(closing?'closed':undefined);
    if(!ready)readyReject(failed??failure('TERMINAL_START_FAILED','The native terminal exited before initialization.'));
    const error=failed??failure('TERMINAL_CLOSED','The terminal closed before completing this request.');
    for(const item of pending.values())item.reject(error);pending.clear();
    // A consumer shutting down its own store cannot strand the helper close wait
    // or turn a terminal exit event into an unhandled process-wide exception.
    try{if(failed)options.onError?.(failed);}catch{}
    try{options.onExit({code:exitCode,signal:exitSignal});}catch{}
    doneResolve();
  });
  try{
    await send({type:'start',executable:shell.executable,args:shell.args,cwd:options.cwd,cols:options.cols,rows:options.rows},false);
    await initialized;options.signal?.throwIfAborted();
    return {shell:shell.name,user:os.userInfo().username,cwd:options.cwd,pid,transport:{
      async write(data){if(typeof data!=='string')throw failure('INVALID_INPUT','Terminal input must be text.');await send({type:'input',data:Buffer.from(data,'utf8').toString('base64')});},
      async resize(cols,rows){dimensions(cols,rows);await send({type:'resize',cols,rows});},
      pause(){child.stdout.pause();},resume(){child.stdout.resume();},close,
    }};
  }catch(error){await close();throw error;}
}
