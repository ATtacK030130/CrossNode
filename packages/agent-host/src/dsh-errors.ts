/** Safe projection of the public SDK's JSON-RPC failure contract. Provider
 * response bodies and error.data may contain prompts or credentials and are
 * deliberately not copied into the public runtime diagnostic. */
export class DshRpcError extends Error {
  readonly code = 'DSH_RPC_REJECTED';
  readonly rpcCode: number | undefined;
  readonly method: string;
  readonly promptAccepted: boolean;
  constructor(method: string, error: unknown, promptAccepted: boolean) {
    const code = error && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
    const rpcCode = typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined;
    super(`DSH SDK request ${method} was rejected${rpcCode === undefined ? '' : ` (${rpcCode})`}.`);
    this.name = 'DshRpcError';
    this.rpcCode = rpcCode;
    this.method = method;
    this.promptAccepted = promptAccepted;
  }
}

export class DshTransportError extends Error {
  readonly code = 'DSH_TRANSPORT_CLOSED';
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly promptAccepted: boolean;
  constructor(exitCode: number | null, signal: NodeJS.Signals | null, promptAccepted: boolean) {
    super(`DSH runtime closed before replying (exit ${exitCode ?? 'unknown'}${signal ? `, ${signal}` : ''}).`);
    this.name = 'DshTransportError';
    this.exitCode = exitCode;
    this.signal = signal;
    this.promptAccepted = promptAccepted;
  }
}

export class DshEventConsumerError extends Error {
  readonly code = 'DSH_EVENT_CONSUMER_FAILED';
  constructor() { super('DSH event consumer failed.'); this.name = 'DshEventConsumerError'; }
}

export function dshFailureDiagnostic(error: unknown) {
  // The coordinator rebuilds diagnostics after crossing the runner boundary.
  // Validate only protocol facts; never trust a remote message/stack verbatim.
  if (!(error instanceof Error) && error && typeof error === 'object') {
    const value = error as Record<string, unknown>;
    if (value.code === 'DSH_EVENT_CONSUMER_FAILED') error = new DshEventConsumerError();
    if (value.code === 'DSH_RPC_REJECTED' && typeof value.sdk_method === 'string' && sdkMethods.has(value.sdk_method) &&
        (value.rpc_code === undefined || typeof value.rpc_code === 'number' && Number.isSafeInteger(value.rpc_code)) &&
        typeof value.prompt_receipt_confirmed === 'boolean')
      error = new DshRpcError(value.sdk_method, {code:value.rpc_code}, value.prompt_receipt_confirmed);
    if (value.code === 'DSH_TRANSPORT_CLOSED' &&
        (value.exit_code === null || typeof value.exit_code === 'number' && Number.isSafeInteger(value.exit_code)) &&
        (value.exit_signal === null || typeof value.exit_signal === 'string' && signals.has(value.exit_signal)) &&
        typeof value.prompt_receipt_confirmed === 'boolean')
      error = new DshTransportError(value.exit_code as number | null, value.exit_signal as NodeJS.Signals | null, value.prompt_receipt_confirmed);
  }
  if (error instanceof DshRpcError) {
    const reason = error.rpcCode === -32601 ? 'sdk_method_unavailable'
      : error.rpcCode === -32602 ? 'sdk_parameters_rejected'
        : error.rpcCode === -32603 ? 'sdk_request_failed' : 'sdk_request_rejected';
    const detail = error.rpcCode === -32601 ? '当前 SDK 不支持此接口'
      : error.rpcCode === -32602 ? 'SDK 拒绝了接口参数'
        : error.rpcCode === -32603 ? 'SDK 处理请求时发生内部错误' : 'SDK 拒绝了请求';
    return { underlying_code: error.code, reason, sdk_method: error.method,
      ...(error.rpcCode === undefined ? {} : {rpc_code: error.rpcCode}),
      prompt_receipt_confirmed: error.promptAccepted,
      message: `DeepSeek ${error.method}：${detail}${error.rpcCode === undefined ? '' : `（${error.rpcCode}）`}。原会话上下文仍保留。` };
  }
  if (error instanceof DshTransportError) return {
    underlying_code: error.code, reason: 'sdk_process_exited', exit_code: error.exitCode,
    exit_signal: error.signal, prompt_receipt_confirmed: error.promptAccepted,
    message: `DeepSeek 运行进程在回复完成前退出（退出码 ${error.exitCode ?? '未知'}${error.signal ? `，${error.signal}` : ''}），原会话上下文仍保留。`,
  };
  if (error instanceof DshEventConsumerError) return {
    underlying_code: error.code, reason: 'sdk_event_consumer_failed',
    message: 'Crossnode 处理 DeepSeek 的事件时发生错误，本轮结果尚未确认，原会话上下文仍保留。',
  };
  return undefined;
}

const sdkMethods = new Set(['initialize', 'shutdown', 'session/resume', 'session/fork', 'session/prompt', 'session/query', 'session/wait', 'session/steer',
  'crossnode/stopSubagent', 'crossnode/compact', 'crossnode/setMode', 'crossnode/setPermissions', 'crossnode/syncControls', 'crossnode/waitChildren']);
const signals = new Set(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGILL', 'SIGABRT', 'SIGFPE', 'SIGKILL', 'SIGSEGV', 'SIGPIPE', 'SIGTERM', 'SIGBUS']);
