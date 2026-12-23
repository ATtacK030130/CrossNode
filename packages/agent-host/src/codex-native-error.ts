import { parseCodexResetTime, type UsageLimitFailureMeta } from '../../contracts/src/usage-limit.ts';

type ObjectValue=Record<string,unknown>;
const record=(value:unknown):value is ObjectValue=>!!value&&typeof value==='object'&&!Array.isArray(value);
const reasons:Record<string,{code:string;label:string}>={
  contextWindowExceeded:{code:'CODEX_CONTEXT_LIMIT',label:'Codex 上下文超过模型容量'},
  sessionBudgetExceeded:{code:'CODEX_SESSION_BUDGET_EXCEEDED',label:'Codex 会话预算已用尽'},
  usageLimitExceeded:{code:'CODEX_USAGE_LIMIT',label:'Codex 账号用量已达上限'},
  rateLimitExceeded:{code:'CODEX_RATE_LIMITED',label:'Codex 请求受到速率限制'},
  flexUnavailable:{code:'CODEX_FLEX_UNAVAILABLE',label:'Codex Flex 服务暂不可用'},
  serverOverloaded:{code:'CODEX_SERVER_OVERLOADED',label:'Codex 模型服务暂时过载'},
  modelNotFound:{code:'CODEX_MODEL_UNAVAILABLE',label:'Codex 无法使用所选模型'},
  policyCapacityUnavailable:{code:'CODEX_POLICY_CAPACITY_UNAVAILABLE',label:'Codex 当前策略容量不可用'},
  cyberPolicy:{code:'CODEX_POLICY_REJECTED',label:'Codex 模型服务拒绝了本轮请求'},
  misalignmentPolicyViolation:{code:'CODEX_POLICY_REJECTED',label:'Codex 模型服务拒绝了本轮请求'},
  tooManyDenials:{code:'CODEX_TOO_MANY_DENIALS',label:'Codex 因多次操作被拒绝而结束本轮'},
  internalServerError:{code:'CODEX_PROVIDER_FAILED',label:'Codex 模型服务发生错误'},
  unauthorized:{code:'CODEX_AUTHENTICATION_FAILED',label:'Codex 认证失败'},
  badRequest:{code:'CODEX_REQUEST_REJECTED',label:'Codex 模型服务拒绝了请求参数'},
  threadRollbackFailed:{code:'CODEX_ROLLBACK_FAILED',label:'Codex 原生线程回滚失败'},
  sandboxError:{code:'CODEX_SANDBOX_FAILED',label:'Codex 执行环境发生错误'},
  httpConnectionFailed:{code:'CODEX_MODEL_CONNECTION_FAILED',label:'Codex 无法连接模型服务'},
  responseStreamConnectionFailed:{code:'CODEX_MODEL_CONNECTION_FAILED',label:'Codex 无法建立模型输出连接'},
  responseStreamDisconnected:{code:'CODEX_MODEL_CONNECTION_LOST',label:'Codex 与模型服务的输出连接中断'},
  responseTooManyFailedAttempts:{code:'CODEX_MODEL_RETRIES_EXHAUSTED',label:'Codex 模型请求重试后仍未成功'},
  activeTurnNotSteerable:{code:'CODEX_TURN_NOT_STEERABLE',label:'Codex 当前轮次不接受插话'},
};

/** Codex passes a provider 400 body through verbatim, or after its own remote
 * compaction prefix. Only the code in that body counts, never matching prose. */
export function codexContextUnreadable(error:unknown):boolean {
  return record(error)&&[error.message,error.additionalDetails].some(value=>{
    if(typeof value!=='string')return false;
    try {
      const body:unknown=JSON.parse(value.trim().replace(/^Error running remote compact task:\s*/,''));
      return record(body)&&record(body.error)&&body.error.code==='invalid_encrypted_content';
    }catch{ return false; }
  });
}

/** Keep the public SDK explanation, not raw provider configuration or headers. */
function diagnostic(value:unknown):string {
  if(typeof value!=='string')return '';
  return value
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g,'')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/gi,'$1 [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,'[redacted]')
    .replace(/\bgAAA[A-Za-z0-9_.=-]+/g,'[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,'[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client_secret)["']?\s*[:=]\s*)"(?:\\.|[^"\\])*"/gi,'$1"[redacted]"')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client_secret)["']?\s*[:=]\s*)'(?:\\.|[^'\\])*'/gi,"$1'[redacted]'")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client_secret)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi,'$1[redacted]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[redacted]@')
    .trim().slice(0,3000);
}

/** A retry notification is not terminal. Only the native terminal error may
 * describe a failed/interrupted turn; successful turns never inherit it. */
export function codexNativeTurnError(native:unknown):{code:string;message:string;usage_limit?:UsageLimitFailureMeta}|undefined {
  if(!record(native)||native.method!=='turn/completed'||!record(native.params)||!record(native.params.turn))return;
  const turn=native.params.turn;
  if(!['failed','interrupted'].includes(String(turn.status))||!record(turn.error))return;
  const error=turn.error,info=error.codexErrorInfo;
  // Fixed text: the provider explanation quotes part of the ciphertext.
  if(codexContextUnreadable(error))return {code:'NATIVE_CONTEXT_UNREADABLE',
    message:'当前账号或服务商无法读取这段会话中的加密内容，本轮未完成。原会话仍保留，可以切回原来的账号或服务商后重试，或改用新上下文。'};
  const kind=typeof info==='string'?info:record(info)&&Object.keys(info).length===1?Object.keys(info)[0]:undefined;
  let reason=kind&&Object.hasOwn(reasons,kind)?reasons[kind]:{code:'CODEX_TURN_FAILED',label:'Codex 未能完成本轮回复'};
  const extra=kind&&record(info)&&record(info[kind])?info[kind]:undefined;
  const status=extra?.httpStatusCode;
  const http=typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?`（HTTP ${status}）`:'';
  let explanationMessage=error.message;
  // Both supported CLIs also expose provider JSON as the public message with
  // codexErrorInfo=other. Show its explicit explanation instead of a JSON blob.
  if(typeof error.message==='string'&&error.message.trimStart().startsWith('{')) {
    try {
      const body:unknown=JSON.parse(error.message);
      if(record(body)&&record(body.error)&&typeof body.error.message==='string') {
        explanationMessage=body.error.message;
        if(!kind||kind==='other') {
          if(body.error.type==='invalid_request_error')reason=reasons.badRequest;
          else if(body.error.type==='authentication_error')reason=reasons.unauthorized;
          else if(body.error.type==='rate_limit_error')reason=reasons.rateLimitExceeded;
        }
      }
    }catch{ /* Preserve a non-JSON native explanation as text. */ }
  }
  if(status===401)reason=reasons.unauthorized;
  else if(status===403)reason={code:'CODEX_ACCESS_DENIED',label:'Codex 模型服务拒绝访问'};
  else if(status===429)reason=reasons.rateLimitExceeded;
  const message=diagnostic(explanationMessage),details=diagnostic(error.additionalDetails);
  const explanation=[message,...(details&&details!==message?[details]:[])].filter(Boolean).join('\n');
  let usage_limit: UsageLimitFailureMeta | undefined;
  if (reason.code === 'CODEX_USAGE_LIMIT' || reason.code === 'CODEX_RATE_LIMITED') {
    const resets_at = parseCodexResetTime(explanation);
    const window = /\bweekly\b/i.test(explanation)
      ? 'weekly'
      : /\bcredit/i.test(explanation)
        ? 'credits'
        : /\b(?:5[- ]?hour|session)\b/i.test(explanation)
          ? 'session'
          : undefined;
    if (reason.code === 'CODEX_USAGE_LIMIT' || resets_at || window) {
      usage_limit = {
        ...(window ? { window } : {}),
        ...(resets_at ? { resets_at } : {}),
        ...(explanation ? { detail: explanation.slice(0, 512) } : {}),
      };
    }
  }
  return {
    code: reason.code,
    message: (reason.label+http+(explanation?'：'+explanation:'。')).slice(0,4096),
    ...(usage_limit ? { usage_limit } : {}),
  };
}
