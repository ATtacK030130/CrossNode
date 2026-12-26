import path from 'node:path';
import { contextPolicyFor } from '../../contracts/src/context-policy.ts';
import { fail } from '../../contracts/src/index.ts';
import { CLAUDE_CHECKLIST_TOOLS } from '../../contracts/src/plan.ts';
import {
  normalizeUsageLimitResetIso,
  parseClaudeLimitLine,
  type UsageLimitFailureMeta,
  type UsageLimitWindow,
} from '../../contracts/src/usage-limit.ts';
import type { NativeControls } from './native-controls.ts';
import { claudeStartupCauses } from './claude-startup.ts';
import { claudeDisallowedToolsForOptions, type SwarmRuntimeControls } from './swarm-controls.ts';
import { claudeCrossnodeToolCheatSheet } from './native-tool-redirects.ts';

export const claudePermissionModes = ['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan'] as const;
export type ClaudeNativePermissionMode = (typeof claudePermissionModes)[number];
/** Called on the execution host, never using the coordinator's OS identity. */
export function assertClaudeExecutionPermission(mode: ClaudeNativePermissionMode, executionUid?: number) {
  if (executionUid === 0 && mode === 'bypassPermissions')
    throw Object.assign(new Error(claudeStartupCauses.CLAUDE_STARTUP_ROOT_BYPASS.message), {code:'CLAUDE_STARTUP_ROOT_BYPASS'});
}
export function claudeUsesNativeControls(controls?: NativeControls): boolean {
  return controls !== undefined && controls.permission_mode !== 'crossnode_read_only';
}
export function claudePermissionMode(controls?: NativeControls): ClaudeNativePermissionMode {
  const mode = controls?.permission_mode ?? 'default';
  if ((controls?.provider && controls.provider !== 'claude') ||
      controls?.approval_policy !== undefined || controls?.sandbox_mode !== undefined ||
      !(claudePermissionModes as readonly string[]).includes(mode) && mode !== 'crossnode_read_only')
    fail('INVALID_INPUT', 'The requested native controls do not belong to Claude Code.');
  if (mode === 'crossnode_read_only') return 'default';
  return mode as ClaudeNativePermissionMode;
}

export function claudeLaunchSpec(options: {
  mcpConfig: string;
  model?: string;
  resume?: string;
  reasoningEffort?: string;
  webSearch?: 'disabled' | 'live';
  /** Legacy caller compatibility only; ordinary Agent runs never impose a turn cap. */
  maxTurns?: number;
  connectionTest?: boolean;
  nativeControls?: NativeControls;
  /** UID observed by the process launching Claude on its execution node. */
  executionUid?: number;
  swarm?: SwarmRuntimeControls;
}) {
  if (!path.isAbsolute(options.mcpConfig))
    fail('INVALID_CONFIG', 'MCP configuration path must be absolute.');
  const native = claudeUsesNativeControls(options.nativeControls) && !options.connectionTest;
  const nativeMode = !options.connectionTest ? claudePermissionMode(options.nativeControls) : undefined;
  if (native) assertClaudeExecutionPermission(nativeMode!, options.executionUid);
  const disallowedTools = options.connectionTest
    ? []
    : claudeDisallowedToolsForOptions({ webSearch: options.webSearch, swarm: options.swarm });
  const restrictedTools = options.connectionTest
    ? ''
    : [
        ...(options.swarm?.unattended ? [] : ['AskUserQuestion']),
        ...(options.webSearch === 'disabled' ? [] : ['WebSearch', 'WebFetch']),
        ...CLAUDE_CHECKLIST_TOOLS,
        // Without ToolSearch in a restricted --tools list the CLI loads every MCP schema up
        // front instead of deferring them (verified on CLI 2.1.340: 120 MCP tools cost ~36.8k
        // context tokens eagerly vs ~0 deferred). It only loads tool schemas; it runs nothing.
        'ToolSearch',
      ].join(',');
  // AskUserQuestion is removed for unattended Swarm workers, so never tell them to use it.
  const askUserAvailable = !options.swarm?.unattended;
  const toolMapPrompt = options.connectionTest
    ? ''
    : !native
      ? claudeCrossnodeToolCheatSheet('restricted') + '\n'
      : options.swarm?.worktree_jailed_writes
        ? claudeCrossnodeToolCheatSheet('worktree_jailed') + '\n'
        : '';
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    ...(native ? ['--permission-mode', nativeMode!, '--permission-prompt-tool=stdio',
      // This only enables switching to bypass; it does not activate bypass.
      ...(options.executionUid === 0 ? [] : ['--allow-dangerously-skip-permissions'])] : ['--restricted',
      ...(options.connectionTest ? ['--permission-prompts', 'none'] : ['--permission-prompt-tool=stdio'])]),
    '--strict-mcp-config',
    '--mcp-config',
    options.mcpConfig,
    // Checklist tools (TaskCreate/TaskUpdate/TaskList/TaskGet and legacy TodoWrite) only record the agent's own task list; they touch no project files.
    ...(native
      ? [
          ...(options.swarm ? ['--allowedTools', 'mcp__crossnode__*'] : []),
          ...(disallowedTools.length > 0 ? ['--disallowedTools', disallowedTools.join(',')] : []),
        ]
      : ['--tools',
    restrictedTools,
    '--allowedTools',
    options.connectionTest ? '' : 'mcp__crossnode__*',
    ...(options.connectionTest ? [] : [...CLAUDE_CHECKLIST_TOOLS, 'ToolSearch']),
    ...(options.connectionTest || options.webSearch === 'disabled'
      ? []
      : ['WebSearch', 'WebFetch']),
    ...(options.swarm && disallowedTools.length > 0
      ? ['--disallowedTools', disallowedTools.join(',')]
      : []),
    '--setting-sources',
    '']),
    // The isolated nonce diagnostic is not a user conversation. Never carry a
    // legacy profile's max_turns (or a hidden default) into ordinary execution.
    ...(options.connectionTest ? ['--max-turns', '1'] : []),
    '--append-system-prompt',
    options.connectionTest
      ? 'This is an isolated connection test. Return only the exact value on the user message line CROSSNODE_CONNECTION_TEST_NONCE=, without the prefix, quotes, markup, or explanation. Do not use tools, browse, or inspect files.'
      : (native
        ? 'Native tools operate on the Agent host; Crossnode tools operate on the project execution node, which can be a different computer (read workspace_info first). When agent_cwd_is_workspace is false, project files live on the execution node rather than this process cwd: always use Crossnode MCP tools (files_list, files_search, files_read, changes_apply, commands_exec) for project work instead of scanning the Agent host. Never infer the current workspace contents from user screenshots; verify with files_list or files_search. '
        : 'Project files live on the Crossnode execution node. Use only Crossnode tools for project file and command work. ') +
        toolMapPrompt +
        (askUserAvailable
          ? 'Use AskUserQuestion for choices or typed answers. '
          : 'You run unattended: do not wait for the user; report blockers or questions to your Swarm coordinator with swarm_post. ') +
        contextPolicyFor({ includeBrowser: options.swarm?.role !== 'worker' }),
  ];
  if (options.model) args.push('--model', options.model);
  if (options.reasoningEffort) args.push('--effort', options.reasoningEffort);
  if (options.resume) args.push('--resume', options.resume);
  return {
    executable: 'claude',
    args,
    prompt_transport: 'stdin',
  };
}

type ClaudeFailure = { code: string; message: string; usage_limit?: UsageLimitFailureMeta };
const nativeFailures: Record<string, ClaudeFailure> = {
  authentication_failed: {code:'CLAUDE_AUTHENTICATION_FAILED',message:'Claude 认证失败，请检查该节点执行用户的登录状态；原会话上下文仍保留。'},
  cloud_credential_error: {code:'CLAUDE_CLOUD_CREDENTIAL_ERROR',message:'Claude 无法取得当前云服务凭据，请检查该节点执行用户的云服务登录状态；原会话上下文仍保留。'},
  oauth_org_not_allowed: {code:'CLAUDE_ORGANIZATION_ACCESS_DENIED',message:'Claude 当前登录账号无权访问所选组织，请检查账号与组织授权。'},
  account_on_hold: {code:'CLAUDE_ACCOUNT_RESTRICTED',message:'Claude 返回账号受限，请到官方账号页面核对状态。'},
  verification_required: {code:'CLAUDE_ACCOUNT_RESTRICTED',message:'Claude 要求完成账号验证，请到官方账号页面核对状态。'},
  billing_error: {code:'CLAUDE_BILLING_ERROR',message:'Claude 模型服务返回付费或余额问题，请检查账号的订阅与账单。'},
  rate_limit: {code:'CLAUDE_RATE_LIMITED',message:'Claude 模型服务达到用量或速率上限，请等待恢复或选择其他可用模型；原会话上下文仍保留。'},
  overloaded: {code:'CLAUDE_PROVIDER_FAILED',message:'Claude 模型服务暂时过载，未能完成本轮回复；原会话上下文仍保留。'},
  invalid_request: {code:'CLAUDE_MODEL_REQUEST_REJECTED',message:'Claude 模型服务拒绝了本轮请求，请检查所选模型及请求配置；原会话上下文仍保留。'},
  model_not_found: {code:'CLAUDE_MODEL_UNAVAILABLE',message:'Claude 所选模型不存在或当前账号无权使用，请检查模型选择。'},
  server_error: {code:'CLAUDE_PROVIDER_FAILED',message:'Claude 模型服务返回服务器错误，未能完成本轮回复；原会话上下文仍保留。'},
  max_output_tokens: {code:'CLAUDE_PROVIDER_FAILED',message:'Claude 本轮输出达到模型上限，回复未完成；原会话上下文仍保留。'},
  unknown: {code:'CLAUDE_PROVIDER_FAILED',message:'Claude 模型服务未能完成本轮回复，未提供可识别的错误类别；原会话上下文仍保留。'},
};
function inputIds(event: Record<string, unknown>): string[] {
  return Array.isArray(event.user_message_uuids)
    ? event.user_message_uuids.filter((id): id is string => typeof id === 'string')
    : typeof event.user_message_uuid === 'string' ? [event.user_message_uuid] : [];
}

function correlatedNativeError(sessionId: unknown, ids: string[], candidates: readonly unknown[]) {
  return candidates.find(candidate=>{
    if (!candidate || typeof candidate !== 'object') return false;
    const event=candidate as Record<string,unknown>;
    const hasKnownError =
      (typeof event.error==='string' && Object.hasOwn(nativeFailures,event.error)) ||
      event.api_error === 'connection_failed';
    return event.type==='assistant' && event.is_api_error_message!==false &&
      typeof sessionId==='string' && event.session_id===sessionId &&
      !event.parent_tool_use_id && !event.agent_id && ids.length>0 && inputIds(event).some(id=>ids.includes(id)) &&
      hasKnownError;
  }) as Record<string,unknown>|undefined;
}

/** A retired queued input can fail before the aggregate worker result arrives. */
export function claudeNativeInputError(sessionId: unknown, ids: unknown, candidates: readonly unknown[]): ClaudeFailure | undefined {
  if (!Array.isArray(ids) || ids.some(id=>typeof id!=='string')) return;
  const event=correlatedNativeError(sessionId,ids,candidates);
  if (!event) return;
  if (event.api_error === 'connection_failed') {
    return {
      code: 'CLAUDE_MODEL_CONNECTION_FAILED',
      message: 'Claude 与模型服务的连接失败，请检查执行节点的网络或代理设置；本轮回复未完成，这不表示工具未执行，原会话上下文仍保留。',
    };
  }
  if (event.error === 'rate_limit') {
    const usage_limit = claudeRateLimitMeta(candidates, '');
    return { ...nativeFailures.rate_limit, ...(usage_limit ? { usage_limit } : {}) };
  }
  return {...nativeFailures[event.error as string]};
}

const CLAUDE_LIMIT_WINDOWS: Record<string, UsageLimitWindow> = {
  five_hour: 'session',
  seven_day: 'weekly',
  seven_day_opus: 'weekly_model',
  seven_day_sonnet: 'weekly_model',
  seven_day_overage_included: 'weekly_model',
  overage: 'credits',
};

function claudeRateLimitMeta(candidates: readonly unknown[], text: string): UsageLimitFailureMeta | undefined {
  let maxResetMs = 0;
  let window: UsageLimitWindow | undefined;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const event = candidate as Record<string, unknown>;
    if (event.type !== 'rate_limit_event') continue;
    const info = event.rate_limit_info;
    if (!info || typeof info !== 'object') continue;
    const rec = info as Record<string, unknown>;
    const usingOverage =
      rec.isUsingOverage === true ||
      rec.overageInUse === true ||
      rec.overageStatus === 'allowed' ||
      rec.overageStatus === 'allowed_warning';
    if (rec.status !== 'rejected' || usingOverage) continue;
    const mapped = typeof rec.rateLimitType === 'string' ? CLAUDE_LIMIT_WINDOWS[rec.rateLimitType] : undefined;
    const resetIso = normalizeUsageLimitResetIso(rec.resetsAt);
    if (resetIso) {
      const ms = Date.parse(resetIso);
      if (ms > maxResetMs) {
        maxResetMs = ms;
        if (mapped) window = mapped;
      }
    } else if (mapped && !window) {
      window = mapped;
    }
  }
  const fromLine = parseClaudeLimitLine(text);
  const resets_at = maxResetMs > 0
    ? new Date(maxResetMs).toISOString()
    : (fromLine?.resets_at ?? undefined);
  const resolvedWindow = window ?? fromLine?.window;
  if (!resolvedWindow && !resets_at && !fromLine?.detail) return undefined;
  return {
    ...(resolvedWindow ? { window: resolvedWindow } : {}),
    ...(resets_at ? { resets_at } : {}),
    ...(fromLine?.detail ? { detail: fromLine.detail } : {}),
  };
}

const CLAUDE_CONNECTION_ERROR_RE =
  /^(?:API Error:\s*)?(?:Unable to connect to API(?:\s*\([^)\r\n]{1,120}\)|\s*:\s*[^\r\n]{1,160})?|Connection error\.?(?:\s*[:(][^\r\n]{1,160})?|API connection error\.?(?:\s*[:(][^\r\n]{1,160})?|Request timed out\.?|Failed to connect to proxy[^\r\n]{0,120}|Proxy connection failed[^\r\n]{0,120}|(?:TypeError:\s*)?fetch failed(?:\s*\([^)\r\n]{1,120}\))?|(?:Error:\s*)?socket hang up(?:\s*[:(][^\r\n]{1,160})?|Connection refused(?:\s*[:(][^\r\n]{1,160})?|connect E(?:CONNREFUSED|TIMEDOUT|HOSTUNREACH|NETUNREACH|CONNRESET)\b[^\r\n]{0,160}|getaddrinfo E(?:NOTFOUND|AI_AGAIN)\b[^\r\n]{0,160}|(?:ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ERR_PROXY_CONNECTION_FAILED|ConnectionRefused|FailedToOpenSocket|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|CERT_UNTRUSTED)(?:\s*[:(][^\r\n]{1,160})?)$/i;

const CLAUDE_CONNECTION_REFUSED_OR_PROXY_RE =
  /\b(?:ECONNREFUSED|ConnectionRefused|Connection refused|ERR_PROXY_CONNECTION_FAILED|FailedToOpenSocket)\b|\bproxy\b/i;
const CLAUDE_CONNECTION_DNS_OR_UNREACHABLE_RE =
  /\b(?:ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)\b/i;
const CLAUDE_CONNECTION_TLS_RE =
  /\b(?:UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|CERT_UNTRUSTED)\b/i;

/** Classify fixed Claude CLI/SDK network, proxy, DNS, or TLS connection errors without leaking raw text. */
export function classifyClaudeConnectionFailure(text: string): ClaudeFailure | undefined {
  const trimmed = text.trim();
  if (!trimmed || !CLAUDE_CONNECTION_ERROR_RE.test(trimmed)) return undefined;
  if (CLAUDE_CONNECTION_REFUSED_OR_PROXY_RE.test(trimmed)) {
    return {
      code: 'CLAUDE_MODEL_CONNECTION_FAILED',
      message: 'Claude 无法连接到模型服务（连接被拒绝或代理不可达），请检查网络、代理（HTTP_PROXY/HTTPS_PROXY）或本地代理服务是否已启动；这不表示工具未执行，原会话上下文仍保留。',
    };
  }
  if (CLAUDE_CONNECTION_DNS_OR_UNREACHABLE_RE.test(trimmed)) {
    return {
      code: 'CLAUDE_MODEL_CONNECTION_FAILED',
      message: 'Claude 无法解析或访问模型服务地址（DNS 失败或网络不可达），请检查节点网络与代理设置；这不表示工具未执行，原会话上下文仍保留。',
    };
  }
  if (CLAUDE_CONNECTION_TLS_RE.test(trimmed)) {
    return {
      code: 'CLAUDE_MODEL_CONNECTION_FAILED',
      message: 'Claude 与模型服务的 TLS 证书校验失败，请检查代理证书或 CA 配置（NODE_EXTRA_CA_CERTS / SSL_CERT_FILE）；这不表示工具未执行，原会话上下文仍保留。',
    };
  }
  return {
    code: 'CLAUDE_MODEL_CONNECTION_FAILED',
    message: 'Claude 与模型服务的连接失败，请检查执行节点的网络或代理设置；本轮回复未完成，这不表示工具未执行，原会话上下文仍保留。',
  };
}

function claudeResultConnectionFailure(result: Record<string, unknown>, text: string): ClaudeFailure | undefined {
  const direct = classifyClaudeConnectionFailure(text);
  if (direct) return direct;
  if (Array.isArray(result.errors)) {
    for (const entry of result.errors) {
      if (typeof entry !== 'string') continue;
      const matched = classifyClaudeConnectionFailure(entry);
      if (matched) return matched;
    }
  }
  return undefined;
}

function hasCorrelatedConnectionRetry(sessionId: unknown, candidates: readonly unknown[]): boolean {
  return candidates.some((candidate) => {
    if (!candidate || typeof candidate !== 'object') return false;
    const event = candidate as Record<string, unknown>;
    if (event.type !== 'system' || event.subtype !== 'api_retry') return false;
    if (typeof sessionId === 'string' && typeof event.session_id === 'string' && event.session_id !== sessionId)
      return false;
    return event.error_status === null;
  });
}

/** Presentation only: native failure metadata, correlated to the failed input.
 * Never copy arbitrary assistant/result text into a public error message. */
export function claudeNativeResultError(value: unknown, candidates: readonly unknown[] = []): ClaudeFailure | undefined {
  if (!value || typeof value !== 'object') return;
  const result=value as Record<string,unknown>;
  if (result.type !== 'result' || result.is_error !== true) return;
  const text=typeof result.result==='string'?result.result:'';
  const limitFromLine = parseClaudeLimitLine(text);
  if (result.terminal_reason !== 'api_error') {
    if (
      result.api_error === 'connection_failed' &&
      result.terminal_reason !== 'aborted_streaming' &&
      result.terminal_reason !== 'refusal'
    ) {
      return (
        claudeResultConnectionFailure(result, text) ?? {
          code: 'CLAUDE_MODEL_CONNECTION_FAILED',
          message: 'Claude 与模型服务的连接失败，请检查执行节点的网络或代理设置；本轮回复未完成，这不表示工具未执行，原会话上下文仍保留。',
        }
      );
    }
    if (limitFromLine && (result.api_error_status == null || result.api_error_status === 429)) {
      const usage_limit = claudeRateLimitMeta(candidates, text) ?? limitFromLine;
      return { ...nativeFailures.rate_limit, ...(usage_limit ? { usage_limit } : {}) };
    }
    if (result.terminal_reason === undefined && result.api_error_status == null) {
      const connectionFailure = claudeResultConnectionFailure(result, text);
      if (connectionFailure) return connectionFailure;
    }
    return;
  }
  const ids=inputIds(result);
  const assistant=correlatedNativeError(result.session_id,ids,candidates);
  const code=typeof assistant?.error==='string'&&Object.hasOwn(nativeFailures,assistant.error)?assistant.error:undefined;
  // These are fixed native diagnostics, not model-generated prose. The older
  // protocol may omit its assistant frame; the failed API terminal still owns them.
  if ((!code || code==='authentication_failed') && text==='Failed to authenticate: OAuth session expired and could not be refreshed')
    return {code:'CLAUDE_AUTHENTICATION_FAILED',message:'Claude 的 OAuth 登录已过期且刷新失败，请在该节点执行用户下重新登录；原会话上下文仍保留。'};
  if (!code || code === 'authentication_failed') {
    if (result.api_error_status === 401 || assistant?.api_error_status === 401)
      return {code:'CLAUDE_AUTHENTICATION_FAILED',message:'Claude 模型服务拒绝了凭据（HTTP 401），请核对该 Agent 的服务地址和认证配置；原会话上下文仍保留。'};
    if (result.api_error === 'no_credential' || assistant?.api_error === 'no_credential')
      return {code:'CLAUDE_AUTHENTICATION_FAILED',message:'Claude 未找到可用凭据，此次模型请求未发出。请检查该 Agent 的配置目录、环境变量或节点登录状态；原会话上下文仍保留。'};
  }
  if (result.api_error === 'connection_failed' || assistant?.api_error === 'connection_failed') {
    return (
      claudeResultConnectionFailure(result, text) ?? {
        code: 'CLAUDE_MODEL_CONNECTION_FAILED',
        message: 'Claude 与模型服务的连接失败，请检查执行节点的网络或代理设置；本轮回复未完成，这不表示工具未执行，原会话上下文仍保留。',
      }
    );
  }
  if (!code || code==='unknown') {
    const connectionFailure = claudeResultConnectionFailure(result, text);
    if (connectionFailure) return connectionFailure;
    if (result.api_error_status == null && hasCorrelatedConnectionRetry(result.session_id, candidates))
      return {
        code: 'CLAUDE_MODEL_CONNECTION_FAILED',
        message: 'Claude 与模型服务的连接多次重试失败，请检查执行节点的网络或代理设置；本轮回复未完成，这不表示工具未执行，原会话上下文仍保留。',
      };
  }
  if (code) {
    if (code === 'rate_limit') {
      const usage_limit = claudeRateLimitMeta(candidates, text);
      return { ...nativeFailures.rate_limit, ...(usage_limit ? { usage_limit } : {}) };
    }
    return {...nativeFailures[code]};
  }
  if (result.api_error_status===403)
    return {code:'CLAUDE_ORGANIZATION_ACCESS_DENIED',message:'Claude 模型服务拒绝了当前账号的访问请求（HTTP 403），请核对服务访问权限。'};
  if (result.api_error_status===429 || limitFromLine) {
    const usage_limit = claudeRateLimitMeta(candidates, text) ?? limitFromLine ?? undefined;
    return { ...nativeFailures.rate_limit, ...(usage_limit ? { usage_limit } : {}) };
  }
  if (typeof result.api_error_status==='number' && result.api_error_status>=500 && result.api_error_status<=599)
    return {code:'CLAUDE_PROVIDER_FAILED',message:`Claude 模型服务返回服务器错误（HTTP ${result.api_error_status}），本轮回复未完成；原会话上下文仍保留。`};
}

export function normalizeClaudeEvent(value: unknown, precedingNativeErrors: readonly unknown[] = []): {
  kind:string;status?:string;native_session_id?:string|null;native_type?:string;error?:ClaudeFailure;
} {
  if (!value || typeof value !== 'object') return { kind: 'unrecognized' };
  const event = value as Record<string, unknown>;
  if (event.type === 'result') {
    const error=claudeNativeResultError(event,precedingNativeErrors);
    return {
      kind: 'turn.finished',
      status:
        event.is_error === true
          ? 'failed'
          : event.subtype === 'success'
            ? 'completed'
            : 'unverified',
      native_session_id: typeof event.session_id === 'string' ? event.session_id : null,
      ...(error ? {error} : {}),
    };
  }
  if (event.type === 'system' && event.subtype === 'init')
    return {
      kind: 'session.started',
      native_session_id: typeof event.session_id === 'string' ? event.session_id : null,
    };
  if (event.type === 'stream_event') return { kind: 'stream.event' };
  // The supported stream-json protocol has no locally confirmed title event.
  // Assistant/result text and unknown metadata must not be guessed into a title.
  return {
    kind: 'native.event',
    native_type: typeof event.type === 'string' ? event.type : 'unknown',
  };
}
