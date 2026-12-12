import {readRuntimeStopDiagnostic, type RuntimeStopDiagnostic} from '../../contracts/src/runtime-stop-diagnostic.ts';

/** Fixed, non-secret startup facts shared by the SSH launcher and Host. No
 * paths, arbitrary stderr, environment values or exception messages cross it. */
export const controlStartupMessages={
  RUNTIME_ROOT_UNSAFE:'云端安装目录的路径、归属或权限不符合运行要求。',
  RUNTIME_ROOT_UNTRUSTED:'云端安装目录的路径、归属或权限不符合运行要求。',
  RUNTIME_DIRECTORY_UNPREPARED:'执行用户的私有运行目录尚未准备完成。',
  RUNTIME_DIRECTORY_NOT_WRITABLE:'执行用户无法写入指定的运行目录。',
  EXECUTION_USER_MISMATCH:'云端实际执行用户与节点配置不一致。',
  RUNTIME_OWNER_UNVERIFIED:'云端控制服务的目录或进程归属未通过检查。',
  CONTROL_VERSION_MISMATCH:'云端控制组件校验失败，需要重新准备组件。',
  CONTROL_START_PERMISSION_DENIED:'执行用户无权访问云端控制服务所需的目录或组件。',
  CONTROL_COMPONENT_MISSING:'云端控制组件或所需目录不存在。',
  CONTROL_START_FAILED:'云端控制服务未能完成初始化。',
  CONTROL_CONNECT_TIMEOUT:'云端控制服务未在启动期限内就绪。',
  REMOTE_PLATFORM_UNSUPPORTED:'此平台不支持当前云端控制服务。',
  RUNTIME_DISK_FULL:'云端磁盘空间不足，无法启动或写入控制服务状态。',
  INVALID_REQUEST:'云端控制服务的启动参数无效。',
} as const;
export type ControlStartupCode=keyof typeof controlStartupMessages;
export type ControlStartupPhase='proxy_bootstrap'|'daemon_bootstrap';
export type ControlStartupDiagnostic={type:'crossnode.control.startup_error';version:1;provider:'crossnode-control';phase:ControlStartupPhase;code:ControlStartupCode};
export function controlStartupDiagnostic(error:unknown,phase:ControlStartupPhase):ControlStartupDiagnostic{
  const original=(error as {code?:unknown}|undefined)?.code;
  const code=typeof original==='string'&&Object.hasOwn(controlStartupMessages,original)?original as ControlStartupCode:
    original==='EACCES'||original==='EPERM'?'CONTROL_START_PERMISSION_DENIED':
    original==='ENOSPC'||original==='EDQUOT'?'RUNTIME_DISK_FULL':
    original==='ENOENT'?'CONTROL_COMPONENT_MISSING':'CONTROL_START_FAILED';
  return{type:'crossnode.control.startup_error',version:1,provider:'crossnode-control',phase,code};
}

/** Fixed, sanitized runtime RPC failure codes and messages. Raw OS paths,
 * credentials, environment values and exception strings never cross this boundary. */
export const controlRuntimeMessages={
  CONTROL_PROTOCOL_INVALID:'云端控制协议帧校验失败。',
  INVALID_REQUEST:'云端控制请求参数无效。',
  SCOPE_DENIED:'云端控制请求超出当前会话租约或授权范围。',
  BUSY:'云端控制服务或目标会话目录当前正忙。',
  IDEMPOTENCY_CONFLICT:'控制请求编号或命令回执发生幂等冲突，未重复执行。',
  RUNTIME_OWNER_UNVERIFIED:'云端会话进程或运行目录的归属校验未通过。',
  RUNTIME_ROOT_UNSAFE:'云端安装目录的路径、归属或权限不符合运行要求。',
  RUNTIME_DIRECTORY_UNPREPARED:'执行用户的私有运行目录尚未准备完成。',
  RUNTIME_RECOVERY_PENDING:'旧云端会话尚未确认停止，已保留原有归属。',
  RUNTIME_STILL_RUNNING:'旧云端会话仍有进程在运行。',
  REMOTE_RUNTIME_UNCONFIRMED:'旧云端会话进程校验未完成，已保留原有归属。',
  RUNTIME_COMMAND_FAILED:'云端会话进程启动或执行失败。',
  RUNTIME_FILE_PREPARATION_FAILED:'云端会话运行文件准备失败。',
  RUNTIME_READY_TIMEOUT:'云端会话未在预期时间内就绪。',
  CANCELLED:'云端控制操作已取消。',
  RUNTIME_BUNDLE_CHANGED:'云端运行组件已变化或校验未通过，需要重新准备组件。',
  RUNTIME_DISK_FULL:'云端磁盘空间不足，无法完成运行控制操作。',
  RUNTIME_PERMISSION_DENIED:'执行用户缺少访问云端运行目录或文件所需的权限。',
  RUNTIME_READONLY_FILESYSTEM:'云端运行目录所在文件系统处于只读状态。',
  RUNTIME_RESOURCE_EXHAUSTED:'云端控制服务打开的文件或系统资源已达上限。',
  RUNTIME_IO_ERROR:'云端运行目录发生文件读写错误。',
  RUNTIME_CONTROL_FAILED:'云端控制服务拒绝了该请求。',
} as const;
export type ControlRuntimeCode=keyof typeof controlRuntimeMessages;
export const controlRuntimePhases=['validation','verify_bundle','inspect','owner','start','attach','unsubscribe','stage','stage_chunk','stage_finish','publish_turn','commit','discard','request_stop','request_idle_stop','write','remove','diagnostics','stream','daemon_runtime'] as const;
export type ControlRuntimePhase=typeof controlRuntimePhases[number];
const runtimePhaseSet=new Set<string>(controlRuntimePhases);
export function isControlRuntimePhase(value:unknown):value is ControlRuntimePhase{
  return typeof value==='string'&&runtimePhaseSet.has(value);
}
export function mapControlRuntimeErrorCode(error:unknown):ControlRuntimeCode{
  const raw=(error as {code?:unknown}|undefined)?.code;
  if(typeof raw==='string'){
    if(Object.hasOwn(controlRuntimeMessages,raw))return raw as ControlRuntimeCode;
    if(raw==='ENOSPC'||raw==='EDQUOT')return 'RUNTIME_DISK_FULL';
    if(raw==='EACCES'||raw==='EPERM')return 'RUNTIME_PERMISSION_DENIED';
    if(raw==='EROFS')return 'RUNTIME_READONLY_FILESYSTEM';
    if(raw==='EMFILE'||raw==='ENFILE')return 'RUNTIME_RESOURCE_EXHAUSTED';
    if(raw==='EIO')return 'RUNTIME_IO_ERROR';
  }
  return 'RUNTIME_CONTROL_FAILED';
}
export function sanitizeControlFailure(error:unknown,phase?:ControlRuntimePhase):{code:ControlRuntimeCode;message:string;phase?:ControlRuntimePhase;diagnostic?:RuntimeStopDiagnostic}{
  const code=mapControlRuntimeErrorCode(error);
  const diagnostic=code==='REMOTE_RUNTIME_UNCONFIRMED'||code==='RUNTIME_STILL_RUNNING'
    ?readRuntimeStopDiagnostic((error as {diagnostic?:unknown}|undefined)?.diagnostic):undefined;
  return{code,message:'Remote runtime control was rejected.',...(phase&&runtimePhaseSet.has(phase)?{phase}:{}),...(diagnostic?{diagnostic}:{})};
}
export function controlFailureMessage(code:string):string{
  if(Object.hasOwn(controlStartupMessages,code))return controlStartupMessages[code as ControlStartupCode];
  if(Object.hasOwn(controlRuntimeMessages,code))return controlRuntimeMessages[code as ControlRuntimeCode];
  return 'Cloud control service rejected the request.';
}
export function parseControlStartupDiagnostic(value:unknown):ControlStartupDiagnostic|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const row=value as Record<string,unknown>;
  if(Object.keys(row).length!==5||row.type!=='crossnode.control.startup_error'||row.version!==1||row.provider!=='crossnode-control'||
    typeof row.phase!=='string'||!['proxy_bootstrap','daemon_bootstrap'].includes(row.phase)||typeof row.code!=='string'||!Object.hasOwn(controlStartupMessages,row.code))return;
  return{type:'crossnode.control.startup_error',version:1,provider:'crossnode-control',phase:row.phase as ControlStartupPhase,code:row.code as ControlStartupCode};
}
/** Bounded, line-framed decoding; unstructured shell/provider output is never
 * reinterpreted as a safe diagnostic and never appears in the user message. */
export class ControlStartupDiagnosticReader{
  private bytes=0;private pending=Buffer.alloc(0);
  push(bytes:Buffer):ControlStartupDiagnostic|undefined{
    this.bytes+=bytes.length;if(this.bytes>8192){this.pending=Buffer.alloc(0);return;}
    this.pending=Buffer.concat([this.pending,bytes]);let newline:number;
    while((newline=this.pending.indexOf(10))>=0){
      const line=this.pending.subarray(0,newline);this.pending=this.pending.subarray(newline+1);
      if(line.length>1024)continue;
      try{const diagnostic=parseControlStartupDiagnostic(JSON.parse(line.toString('utf8')));if(diagnostic)return diagnostic;}catch{}
    }
  }
}
