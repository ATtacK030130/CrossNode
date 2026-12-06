import type {Nodes} from './nodes.ts';
import type {LocalTerminalOptions,LocalTerminalResult} from './local-terminal.ts';

/** Owns one SSH PTY channel, never the shared SSH transport. */
export async function startRemoteTerminal(nodes:Nodes,nodeId:string,options:LocalTerminalOptions & {project_id:string}):Promise<LocalTerminalResult>{
  if(options.shell && options.shell!=='default')throw Object.assign(new Error('Remote terminals use the configured account login shell.'),{code:'UNSUPPORTED_SHELL'});
  const config=nodes.config(nodeId);
  const channel=await nodes.openTerminal(nodeId,{project_id:options.project_id,signal:options.signal,cols:options.cols,rows:options.rows});
  let finished=false,code:number|null=null,signal:string|undefined;
  const done=()=>{if(finished)return;finished=true;options.onExit({code,signal});};
  channel.on('data',(data:Buffer)=>options.onData(data));
  channel.stderr.on('data',(data:Buffer)=>options.onData(data));
  channel.on('exit',(value:number|null, sig:string)=>{code=typeof value==='number'?value:null;signal=sig;});
  channel.on('error',(error:Error)=>options.onError?.(error));
  channel.once('close',done);
  let closing:Promise<void>|undefined;
  return {shell:'login shell',user:config.execution_user??config.username,cwd:'~',transport:{
    write(data){return new Promise<void>((resolve,reject)=>{if(finished){reject(new Error('Terminal has closed.'));return;}channel.write(data,error=>error?reject(error):resolve());});},
    async resize(cols,rows){if(!finished)channel.setWindow(rows,cols,0,0);},
    pause(){channel.pause();channel.stderr.pause();},resume(){channel.resume();channel.stderr.resume();},
    close(){return closing??=new Promise<void>(resolve=>{if(finished){resolve();return;}const timer=setTimeout(()=>{channel.destroy();done();resolve();},1500);timer.unref();channel.once('close',()=>{clearTimeout(timer);resolve();});channel.resume();channel.close();});},
  }};
}
