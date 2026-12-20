import { randomUUID } from 'node:crypto';
import {
  parseRuntimeDiagnostic,
  type RuntimeDiagnostic,
  type RuntimeSubmissionState,
} from './runtime-diagnostic.ts';

/** Safe projection of the public SDK's JSON-RPC failure contract. Provider
 * response bodies and error.data may contain prompts or credentials and are
 * deliberately not copied into the public runtime diagnostic. */
export class DshRpcError extends Error {
  readonly code = 'DSH_RPC_REJECTED';
  readonly rpcCode: number | undefined;
  readonly method: string;
  readonly promptAccepted: boolean;
  readonly submissionState: RuntimeSubmissionState;
  readonly diagnostic?: RuntimeDiagnostic;
  constructor(
    method: string,
    error: unknown,
    promptAccepted: boolean,
    extra?: { submissionState?: RuntimeSubmissionState; diagnostic?: RuntimeDiagnostic },
  ) {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    const rpcCode = typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined;
    super(`DSH SDK request ${method} was rejected${rpcCode === undefined ? '' : ` (${rpcCode})`}.`);
    this.name = 'DshRpcError';
    this.rpcCode = rpcCode;
    this.method = method;
    this.promptAccepted = promptAccepted;
    this.submissionState = extra?.submissionState ?? (promptAccepted ? 'confirmed' : 'unknown');
    this.diagnostic = extra?.diagnostic;
  }
}

export class DshTransportError extends Error {
  readonly code: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly promptAccepted: boolean;
  readonly submissionState: RuntimeSubmissionState;
  readonly classifiedReason?: string;
  readonly moduleId?: string;
  readonly diagnostic?: RuntimeDiagnostic;
  constructor(
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    promptAccepted: boolean,
    extra?: {
      code?: string;
      reason?: string;
      moduleId?: string;
      submissionState?: RuntimeSubmissionState;
      diagnostic?: RuntimeDiagnostic;
    },
  ) {
    super(`DSH runtime closed before replying (exit ${exitCode ?? 'unknown'}${signal ? `, ${signal}` : ''}).`);
    this.name = 'DshTransportError';
    this.code = extra?.code ?? 'DSH_TRANSPORT_CLOSED';
    this.exitCode = exitCode;
    this.signal = signal;
    this.promptAccepted = promptAccepted;
    this.submissionState = extra?.submissionState ?? (promptAccepted ? 'confirmed' : 'unknown');
    this.classifiedReason = extra?.reason;
    this.moduleId = extra?.moduleId;
    this.diagnostic = extra?.diagnostic;
  }
}

export class DshInitializeTimeoutError extends Error {
  readonly code = 'DSH_INITIALIZE_TIMEOUT';
  readonly diagnostic?: RuntimeDiagnostic;
  constructor(diagnostic?: RuntimeDiagnostic) {
    super('DSH runtime timed out during SDK initialization or guard handshake.');
    this.name = 'DshInitializeTimeoutError';
    this.diagnostic = diagnostic;
  }
}

export class DshEventConsumerError extends Error {
  readonly code = 'DSH_EVENT_CONSUMER_FAILED';
  constructor() { super('DSH event consumer failed.'); this.name = 'DshEventConsumerError'; }
}

const KNOWN_DSH_TRANSPORT_CODES = new Set([
  'DSH_TRANSPORT_CLOSED',
  'DSH_PROFILE_INCOMPATIBLE',
  'DSH_NODE_VERSION_UNSUPPORTED',
  'DSH_VERSION_UNSUPPORTED',
]);

function makeDiagnosticId(): string {
  return 'diag_' + randomUUID().replaceAll('-', '').slice(0, 12);
}

function transportMessage(error: DshTransportError): string {
  if (error.code === 'DSH_PROFILE_INCOMPATIBLE') {
    const mod = error.moduleId ? `（${error.moduleId}）` : '';
    return `DeepSeek 隔离 Profile 插件接口与当前 DSH 版本不兼容${mod}，初始化未能完成，原会话上下文仍保留。`;
  }
  if (error.code === 'DSH_NODE_VERSION_UNSUPPORTED') {
    const req = error.diagnostic?.required_node_range ? `（需要 ${error.diagnostic.required_node_range}）` : '';
    return `当前 Node.js 运行时版本不满足 DeepSeek Harness 要求${req}，原会话上下文仍保留。`;
  }
  if (error.code === 'DSH_VERSION_UNSUPPORTED') {
    return '当前安装的 DeepSeek Harness 版本不受支持或缺少必需的 SDK 模块，原会话上下文仍保留。';
  }
  return `DeepSeek 运行进程在回复完成前退出（退出码 ${error.exitCode ?? '未知'}${error.signal ? `，${error.signal}` : ''}），原会话上下文仍保留。`;
}

export function dshFailureDiagnostic(error: unknown) {
  // The coordinator rebuilds diagnostics after crossing the runner boundary.
  // Validate only protocol facts; never trust a remote message/stack verbatim.
  let parsedDiagnostic: RuntimeDiagnostic | undefined;
  if (!(error instanceof Error) && error && typeof error === 'object') {
    const value = error as Record<string, unknown>;
    const candidate = parseRuntimeDiagnostic(value.diagnostic);
    parsedDiagnostic = candidate?.provider === 'dsh' ? candidate : undefined;
    if (value.code === 'DSH_EVENT_CONSUMER_FAILED') error = new DshEventConsumerError();
    if (value.code === 'DSH_INITIALIZE_TIMEOUT') error = new DshInitializeTimeoutError(parsedDiagnostic);
    if (value.code === 'DSH_RPC_REJECTED' && typeof value.sdk_method === 'string' && sdkMethods.has(value.sdk_method) &&
        (value.rpc_code === undefined || typeof value.rpc_code === 'number' && Number.isSafeInteger(value.rpc_code)) &&
        typeof value.prompt_receipt_confirmed === 'boolean')
      error = new DshRpcError(value.sdk_method, { code: value.rpc_code }, value.prompt_receipt_confirmed, {
        submissionState: parsedDiagnostic?.submission_state,
        diagnostic: parsedDiagnostic,
      });
    if (typeof value.code === 'string' && KNOWN_DSH_TRANSPORT_CODES.has(value.code) &&
        (value.exit_code === null || value.exit_code === undefined || typeof value.exit_code === 'number' && Number.isSafeInteger(value.exit_code)) &&
        (value.exit_signal === null || value.exit_signal === undefined || typeof value.exit_signal === 'string' && signals.has(value.exit_signal)) &&
        typeof value.prompt_receipt_confirmed === 'boolean')
      error = new DshTransportError(
        (value.exit_code as number | null | undefined) ?? null,
        (value.exit_signal as NodeJS.Signals | null | undefined) ?? null,
        value.prompt_receipt_confirmed,
        {
          code: value.code,
          reason: parsedDiagnostic?.reason === 'executor_guard_incompatible' ? parsedDiagnostic.reason : undefined,
          moduleId: parsedDiagnostic?.module_id,
          submissionState: parsedDiagnostic?.submission_state,
          diagnostic: parsedDiagnostic,
        },
      );
  }
  if (error instanceof DshInitializeTimeoutError) {
    const diagnostic: RuntimeDiagnostic = {
      ...(error.diagnostic ?? { version: 1, provider: 'dsh', submission_state: 'not_submitted' }),
      version: 1,
      provider: 'dsh',
      underlying_code: error.code,
      reason: 'sdk_initialize_timeout',
      submission_state: error.diagnostic?.submission_state ?? 'not_submitted',
      diagnostic_id: error.diagnostic?.diagnostic_id ?? makeDiagnosticId(),
    };
    return {
      underlying_code: error.code,
      reason: 'sdk_initialize_timeout',
      prompt_receipt_confirmed: false,
      diagnostic,
      message: 'DeepSeek SDK 初始化或安全护栏握手超时，本轮未提交给模型，原会话上下文仍保留。',
    };
  }
  if (error instanceof DshRpcError) {
    const reason = error.rpcCode === -32601 ? 'sdk_method_unavailable'
      : error.rpcCode === -32602 ? 'sdk_parameters_rejected'
        : error.rpcCode === -32603 ? 'sdk_request_failed' : 'sdk_request_rejected';
    const detail = error.rpcCode === -32601 ? '当前 SDK 不支持此接口'
      : error.rpcCode === -32602 ? 'SDK 拒绝了接口参数'
        : error.rpcCode === -32603 ? 'SDK 处理请求时发生内部错误' : 'SDK 拒绝了请求';
    const diagnostic: RuntimeDiagnostic = {
      ...(error.diagnostic ?? { version: 1, provider: 'dsh', submission_state: error.submissionState }),
      version: 1,
      provider: 'dsh',
      underlying_code: error.code,
      reason,
      sdk_method: error.method,
      ...(error.rpcCode === undefined ? {} : { rpc_code: error.rpcCode }),
      submission_state: error.diagnostic?.submission_state ?? error.submissionState,
      diagnostic_id: error.diagnostic?.diagnostic_id ?? makeDiagnosticId(),
    };
    return {
      underlying_code: error.code,
      reason,
      sdk_method: error.method,
      ...(error.rpcCode === undefined ? {} : { rpc_code: error.rpcCode }),
      prompt_receipt_confirmed: error.promptAccepted,
      diagnostic,
      message: `DeepSeek ${error.method}：${detail}${error.rpcCode === undefined ? '' : `（${error.rpcCode}）`}。原会话上下文仍保留。`,
    };
  }
  if (error instanceof DshTransportError) {
    const reason = error.classifiedReason
      ?? (error.code === 'DSH_PROFILE_INCOMPATIBLE' ? 'plugin_interface_incompatible'
        : error.code === 'DSH_NODE_VERSION_UNSUPPORTED' ? 'node_version_unsupported'
          : error.code === 'DSH_VERSION_UNSUPPORTED' ? 'runtime_version_unsupported'
            : 'sdk_process_exited');
    const diagnostic: RuntimeDiagnostic = {
      ...(error.diagnostic ?? { version: 1, provider: 'dsh', submission_state: error.submissionState }),
      version: 1,
      provider: 'dsh',
      underlying_code: error.code,
      reason,
      exit_code: error.exitCode,
      exit_signal: error.signal,
      ...(error.code === 'DSH_TRANSPORT_CLOSED' ? {} : { compatibility: 'incompatible' as const }),
      ...(error.moduleId ? { module_id: error.moduleId } : {}),
      submission_state: error.diagnostic?.submission_state ?? error.submissionState,
      diagnostic_id: error.diagnostic?.diagnostic_id ?? makeDiagnosticId(),
    };
    return {
      underlying_code: error.code,
      reason,
      exit_code: error.exitCode,
      exit_signal: error.signal,
      prompt_receipt_confirmed: error.promptAccepted,
      diagnostic,
      message: transportMessage(error),
    };
  }
  if (error instanceof DshEventConsumerError) {
    const diagnostic: RuntimeDiagnostic = {
      version: 1,
      provider: 'dsh',
      underlying_code: error.code,
      reason: 'sdk_event_consumer_failed',
      submission_state: parsedDiagnostic?.submission_state ?? 'unknown',
      diagnostic_id: parsedDiagnostic?.diagnostic_id ?? makeDiagnosticId(),
    };
    return {
      underlying_code: error.code,
      reason: 'sdk_event_consumer_failed',
      diagnostic,
      message: 'Crossnode 处理 DeepSeek 的事件时发生错误，本轮结果尚未确认，原会话上下文仍保留。',
    };
  }
  return undefined;
}

const sdkMethods = new Set(['initialize', 'shutdown', 'session/resume', 'session/fork', 'session/prompt', 'session/query', 'session/wait', 'session/steer',
  'crossnode/stopSubagent', 'crossnode/setSubagentPolicy', 'crossnode/compact', 'crossnode/setMode', 'crossnode/setPermissions', 'crossnode/syncControls', 'crossnode/waitChildren']);
const signals = new Set(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGILL', 'SIGABRT', 'SIGFPE', 'SIGKILL', 'SIGSEGV', 'SIGPIPE', 'SIGTERM', 'SIGBUS']);
