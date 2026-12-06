import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveLocalRunnerSpawn } from '../../platform/src/protected-runtime.ts';
import { nativeForkSchema, type NativeForkSpec } from './native-fork.ts';
import {claudeForkError, claudeForkProcessFailure, parseClaudeForkOutput, ClaudeForkProgressClock} from './claude-fork-protocol.ts';

/** A separate process gives SDK transcript helpers the exact execution-node config directory. */
export async function forkClaudeSession(fork: NativeForkSpec, environment: NodeJS.ProcessEnv,
  signal?: AbortSignal): Promise<string | undefined> {
  nativeForkSchema.parse(fork);
  if(signal?.aborted)throw Object.assign(new Error('Claude session fork was cancelled before message submission.'),{code:'CANCELLED'});
  const helper = fileURLToPath(new URL(import.meta.url.endsWith('.ts')
    ? './claude-fork-runner.ts' : './crossnode-claude-fork.mjs', import.meta.url));
  const target = resolveLocalRunnerSpawn('crossnode-claude-fork', [], helper);
  const result = await new Promise<string>((resolve, reject) => {
    const started=performance.now(),timeoutMs=30000,clock=new ClaudeForkProgressClock();
    const child = spawn(target.executable, target.args, {env:environment,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let buffer='',lastStage:ReturnType<typeof parseClaudeForkOutput>['stage'],lastReason:ReturnType<typeof parseClaudeForkOutput>['reason'];
    let response:ReturnType<typeof parseClaudeForkOutput>['result'],timedOut=false,invalid=false,spawnFailed=false;
    let idle:ReturnType<typeof setTimeout>,force:ReturnType<typeof setTimeout>|undefined;
    const stop=()=>{child.kill('SIGTERM');force??=setTimeout(()=>child.kill('SIGKILL'),5000);force.unref();};
    const arm=()=>{clearTimeout(idle);idle=setTimeout(()=>{timedOut=true;stop();},timeoutMs);};
    const receive=(line:string)=>{
      const value=parseClaudeForkOutput(line);
      if(value.stage)lastStage=value.stage;if(value.reason)lastReason=value.reason;if(value.result)response=value.result;
      let raw:unknown;try{raw=JSON.parse(line);}catch{return;}
      if(clock.advance(raw))arm();
    };
    arm();child.stdout.setEncoding('utf8');
    child.stdout.on('data',(bytes:string)=>{
      buffer+=bytes;
      for(;;){const end=buffer.indexOf('\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
        if(line.length>8192){invalid=true;stop();return;}receive(line);}
      if(buffer.length>8192){invalid=true;stop();}
    });
    // Drain without retaining or forwarding SDK stderr; it can contain paths,
    // source content and credentials. Fixed IPC metadata carries diagnostics.
    child.stderr.resume();
    child.once('error',()=>{spawnFailed=true;});
    const cancel=()=>stop();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    child.once('close',(code)=>{
      clearTimeout(idle);clearTimeout(force);signal?.removeEventListener('abort',cancel);
      if(buffer.trim()&&buffer.length<=8192)receive(buffer);clearTimeout(idle);
      const safe=JSON.stringify({...(lastStage?{stage:lastStage}:{}),...(lastReason?{error:{reason:lastReason}}:{})});
      if(invalid&&!signal?.aborted&&!timedOut){reject(claudeForkError('invalid_result',lastStage));return;}
      if(signal?.aborted||timedOut||code!==0||spawnFailed){
        reject(claudeForkProcessFailure({...(timedOut?{killed:true,signal:'SIGTERM'}:{}),...(spawnFailed?{code:'ENOENT'}:{})},
          safe,performance.now()-started,timeoutMs,!!signal?.aborted));return;
      }
      resolve(JSON.stringify({...response,...(lastStage?{stage:lastStage}:{}),...(lastReason?{error:{reason:lastReason}}:{})}));
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(JSON.stringify({ fork }));
  });
  const parsed=parseClaudeForkOutput(result);
  if(parsed.reason)throw claudeForkError(parsed.reason,parsed.stage);
  const response=parsed.result;
  if(!response)throw claudeForkError('invalid_result',parsed.stage);
  if (response.empty === true) return undefined;
  if (typeof response.session_id !== 'string' || !/^[a-f0-9-]{36}$/i.test(response.session_id)
    || response.session_id === fork.source_native_session_id) throw claudeForkError('invalid_result',parsed.stage);
  return response.session_id;
}
