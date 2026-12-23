import { t } from './lib-i18n.ts';
import { parseToolResultJson } from './lib-browser-tool-error.ts';

export interface FailurePresentation {
  category:
    | 'invalid_input'
    | 'command_failed'
    | 'permission_denied'
    | 'connection_lost'
    | 'authentication'
    | 'cancelled'
    | 'workspace_blocked'
    | 'busy'
    | 'tool_routed'
    | 'file_conflict'
    | 'runtime_failed';
  label: string;
  reason: string;
  /** Present only when native validation or an explicit pre-execution receipt proves it. */
  notExecuted?: true;
}
type Rec = Record<string, unknown>;
const record = (value: unknown): value is Rec => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' ? value : '';
const permissionCodes = new Set(['SCOPE_DENIED', 'GRANT_REVOKED', 'GRANT_EXPIRED', 'PERMISSION_DENIED', 'APPROVAL_DENIED', 'CLAUDE_ORGANIZATION_ACCESS_DENIED']);
const connectionCodes = new Set(['DISCONNECTED', 'NODE_DISCONNECTED', 'RUNTIME_TRANSPORT_LOST', 'TRANSPORT_UNKNOWN',
  'MODEL_CONNECTION_FAILED', 'CLAUDE_MODEL_CONNECTION_FAILED', 'SSH_TIMEOUT', 'SSH_CONNECTION_RESET', 'SSH_CONNECTION_REFUSED', 'SSH_NETWORK_UNREACHABLE', 'SSH_CONNECT_FAILED']);

/** Agent runtime failures: the reason is fixed text; codes and versions live in the expanded diagnostic. */
function runtimePresentation(code: string): FailurePresentation | undefined {
  const runtime: Record<string, [string, string]> = {
    PERSISTENT_RUNTIME_FAILED: [t('运行环境异常', 'Runtime failed'), t('Agent 常驻进程意外结束', 'The persistent Agent runtime stopped unexpectedly')],
    DSH_SESSION_FAILED: [t('DSH 会话失败', 'DSH session failed'), t('DSH 未能运行本轮会话', 'DSH could not run this turn')],
    DSH_PROFILE_INCOMPATIBLE: [t('配置不兼容', 'Profile incompatible'), t('Agent 配置与当前 DSH 版本不兼容', 'The Agent profile does not match this DSH version')],
    DSH_NODE_VERSION_UNSUPPORTED: [t('Node 版本过低', 'Node version unsupported'), t('当前 DSH 需要更新的 Node.js', 'This DSH version needs a newer Node.js')],
    DSH_VERSION_UNSUPPORTED: [t('DSH 版本不受支持', 'DSH version unsupported'), t('当前 DSH 版本不在支持范围内', 'This DSH version is outside the supported range')],
    DSH_INITIALIZE_TIMEOUT: [t('DSH 初始化超时', 'DSH initialization timed out'), t('DSH 未在时限内完成初始化', 'DSH did not finish initializing in time')],
    NATIVE_CONTEXT_UNREADABLE: [t('会话加密内容无法读取', 'Encrypted session content unreadable'),
      t('当前账号或服务商无法读取这段会话中的加密内容，本轮未完成。原会话仍保留，可以切回原来的账号或服务商后重试，或改用新上下文。',
        'The current account or provider cannot read the encrypted content in this session, so this turn did not finish. The session is kept. Switch back to the original account or provider and retry, or start a new context.')],
    DSH_TRANSPORT_CLOSED: [t('DSH 连接中断', 'DSH connection closed'), t('与 DSH 进程的通信意外断开', 'Communication with the DSH process closed unexpectedly')],
  };
  const entry = runtime[code];
  return entry ? { category: 'runtime_failed', label: entry[0], reason: entry[1] } : undefined;
}

/** Presentation only: never changes execution status, permissions, retries or recovery. */
export function errorPresentation(error: { code: string; message: string }, options: { uncertain?: boolean; rejected?: boolean } = {}): FailurePresentation | undefined {
  const runtime = runtimePresentation(error.code);
  if (runtime) return runtime;
  if (error.code === 'SSH_HOST_KEY_MISMATCH')
    return {
      category: 'authentication',
      label: options.uncertain
        ? t('主机指纹不符 · 结果未确认', 'Host fingerprint mismatch · outcome unconfirmed')
        : t('主机指纹不符', 'Host fingerprint mismatch'),
      reason: error.message,
      ...(options.rejected && !options.uncertain ? { notExecuted: true } : {}),
    };
  if (['AUTH_REQUIRED', 'AUTHENTICATION_REQUIRED', 'AUTHENTICATION_FAILED', 'SSH_AUTH_FAILED', 'CLAUDE_AUTHENTICATION_FAILED', 'CLAUDE_CLOUD_CREDENTIAL_ERROR', 'CODEX_AUTHENTICATION_FAILED'].includes(error.code))
    return { category: 'authentication', label: t('认证失败', 'Authentication failed'), reason: error.message };
  if (permissionCodes.has(error.code))
    return { category: 'permission_denied', label: options.uncertain
      ? t('权限异常 · 结果未确认', 'Permission issue · outcome unconfirmed')
      : t('权限拒绝', 'Permission denied'), reason: error.message };
  if (connectionCodes.has(error.code))
    return { category: 'connection_lost', label: options.uncertain
      ? t('连接中断 · 结果未确认', 'Connection interrupted · outcome unconfirmed')
      : t('连接中断', 'Connection interrupted'), reason: error.message };
  if (error.code === 'INVALID_REQUEST')
    return { category: 'invalid_input', label: options.rejected && !options.uncertain
      ? t('参数格式错误 · 未执行', 'Invalid parameters · not executed')
      : t('参数错误', 'Invalid parameters'), reason: error.message,
      ...(options.rejected && !options.uncertain ? { notExecuted: true } : {}) };
  if (error.code === 'NOT_FOUND')
    return { category: 'invalid_input', label: options.rejected && !options.uncertain
      ? t('未找到目标 · 未执行', 'Target not found · not executed')
      : t('未找到目标', 'Not found'), reason: error.message,
      ...(options.rejected && !options.uncertain ? { notExecuted: true } : {}) };
  if (error.code === 'VERSION_CONFLICT' && /already registered as a project/i.test(error.message))
    return {
      category: 'invalid_input',
      label: t('项目已存在', 'Project already open'),
      reason: error.message,
      ...(options.rejected && !options.uncertain ? { notExecuted: true } : {}),
    };
  if (error.code === 'VERSION_CONFLICT' && !options.uncertain) {
    if (/already exists/i.test(error.message) && /nothing was written|create-only/i.test(error.message))
      return {
        category: 'file_conflict',
        label: t('文件已存在', 'Already exists'),
        reason: t('未写入（新建模式不覆盖）', 'Not written (create-only)'),
        notExecuted: true,
      };
    if (/no longer exists/i.test(error.message) && /nothing was written/i.test(error.message))
      return {
        category: 'file_conflict',
        label: t('目标文件不存在', 'Target missing'),
        reason: t('未写入（文件已不存在）', 'Not written (file missing)'),
        notExecuted: true,
      };
    if (/nothing was written/i.test(error.message))
      return {
        category: 'file_conflict',
        label: t('文件已变更', 'File changed'),
        reason: t('未写入（版本已过期）', 'Not written (stale version)'),
        notExecuted: true,
      };
    return {
      category: 'file_conflict',
      label: t('版本冲突', 'Version conflict'),
      reason: error.message,
    };
  }
}

function extractPlainFailureText(result: unknown, depth = 0): string {
  if (depth > 4 || result === null || result === undefined) return '';
  if (typeof result === 'string') return result;
  if (Array.isArray(result)) {
    for (const item of result) {
      const found = extractPlainFailureText(item, depth + 1);
      if (found) return found;
    }
    return '';
  }
  if (record(result)) {
    if (typeof result.text === 'string' && result.text.trim()) return result.text;
    if (result.content !== undefined) return extractPlainFailureText(result.content, depth + 1);
    if (typeof result.message === 'string' && result.message.trim()) return result.message;
  }
  return '';
}

function hookRedirectPresentation(result: unknown): FailurePresentation | undefined {
  const raw = extractPlainFailureText(result).trim();
  if (!raw) return;
  const match = /^(?:Encountered error in step execution:\s*)?tool call denied by pre-tool hook:\s*([\s\S]+)$/i.exec(raw);
  if (!match) return;
  const body = match[1].trim();
  const mcpTool = /\bUse\s+`([a-z0-9_]+)`/i.exec(body)?.[1];
  const isRoute = /routed through Crossnode MCP|handled by Crossnode MCP|Native local tools are disabled/i.test(body);
  if (isRoute) {
    return {
      category: 'tool_routed',
      label: t('已由 Crossnode 拦截', 'Blocked by Crossnode'),
      reason: mcpTool
        ? t('改用 {tool}', 'Use {tool}', { tool: mcpTool })
        : t('改用 Crossnode MCP 工具', 'Use Crossnode MCP tools'),
      notExecuted: true,
    };
  }
  const clipped = body.split('\n')[0].trim();
  return {
    category: 'permission_denied',
    label: t('已由规则拦截', 'Blocked by policy'),
    reason: clipped.length > 160 ? clipped.slice(0, 159) + '…' : clipped,
    notExecuted: true,
  };
}

function jsonFailureReason(input: unknown): string | undefined {
  const unparsed = record(input) && record(input.__unparsedToolInput) ? input.__unparsedToolInput : undefined;
  if (!unparsed || typeof unparsed.raw !== 'string') return;
  // This exact native tool block carries the raw arguments. Never guess from a
  // clipped "first 200 bytes" diagnostic or repair and submit a write request.
  if (typeof unparsed.len === 'number' && new TextEncoder().encode(unparsed.raw).length !== unparsed.len) return;
  try { JSON.parse(unparsed.raw); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    const position = message.match(/position (\d+)/)?.[1];
    const location = position === undefined ? '' : t('（第 {position} 个字符）', ' (character {position})', { position: Number(position) + 1 });
    // JSON.parse messages can contain fragments of sensitive input. Use only
    // the numeric location and fixed descriptions in the collapsed row.
    if (/non-whitespace character after JSON/.test(message))
      return t('JSON 末尾有多余内容', 'Extra content after the JSON value') + location;
    if (/Unexpected end|unterminated/i.test(message))
      return t('JSON 内容不完整', 'Incomplete JSON input') + location;
    return t('JSON 语法错误', 'Invalid JSON syntax') + location;
  }
}

function nativeValidation(textValue: string, input: unknown): FailurePresentation | undefined {
  const value = textValue.trim().replace(/^<tool_use_error>/, '').replace(/<\/tool_use_error>$/, '').trim();
  if (!value.startsWith('InputValidationError:')) return;
  if (/could not be parsed as JSON|JSON parse failed/i.test(value))
    return { category: 'invalid_input', label: t('参数格式错误 · 未执行', 'Invalid parameters · not executed'),
      reason: jsonFailureReason(input) ?? t('工具调用参数不是有效 JSON', 'Tool arguments are not valid JSON'), notExecuted: true };
  // Native schema diagnostics contain the field path/type. Omit echoed input
  // and generic advice, while retaining the original complete tool result.
  const reason = value.replace(/^InputValidationError:\s*/, '').split(/\nYou sent|\nCommon causes:/)[0].trim();
  return { category: 'invalid_input', label: t('参数格式错误 · 未执行', 'Invalid parameters · not executed'),
    reason: reason || t('工具参数不符合接口要求', 'Tool arguments do not match the required schema'), notExecuted: true };
}

function failureFacts(result: unknown): { error?: { code: string; message: string }; run?: Rec; status?: string; inputRejected?: boolean; workspaceRejected?: boolean } {
  let value = result;
  if (typeof value === 'string') { try { value = parseToolResultJson(value); } catch { return {}; } }
  if (!record(value)) return {};
  const data = record(value.data) ? value.data : value;
  const run = record(data.result) ? data.result : data;
  const error = record(value.error) ? value.error : record(data.error) ? data.error : record(run.error) ? run.error : undefined;
  return { error: error ? { code: text(error.code), message: text(error.message) } : undefined, run, status: text(data.status),
    inputRejected: value.executed === false && value.phase === 'input_validation',
    workspaceRejected: run.executed === false && run.phase === 'workspace_preflight' };
}

function firstStderrLine(rawStderr: string, stepOutput?: string): string | undefined {
  let source = rawStderr.trim();
  if (!source && typeof stepOutput === 'string') {
    const match = /(?:^|\n)\[stderr\]\n([\s\S]*)$/.exec(stepOutput);
    if (match) source = match[1].trim();
  }
  const line = source.split('\n').find(entry => entry.trim())?.trim();
  if (!line) return undefined;
  return line.length > 200 ? line.slice(0, 200) + '…' : line;
}

/** Called only for a step already classified failed/incomplete by existing logic. */
export function toolFailurePresentation(result: unknown, input: unknown, status: string, isError = false, output?: string): FailurePresentation | undefined {
  if (status !== 'failed' && status !== 'incomplete') return;
  const facts = failureFacts(result);
  const uncertain = status === 'incomplete' || facts.status === 'unknown' || facts.status === 'partial';
  if (!uncertain && facts.workspaceRejected && facts.error?.code === 'STATE_UNKNOWN')
    return { category: 'workspace_blocked', label: t('项目状态待核实 · 本次未执行', 'Project state needs review · not executed'),
      reason: facts.error.message, notExecuted: true };
  if (!uncertain && facts.workspaceRejected && facts.error?.code === 'BUSY')
    return { category: 'busy', label: t('项目暂忙 · 本次未执行', 'Project busy · not executed'),
      reason: facts.error.message, notExecuted: true };
  if (facts.status === 'cancelled')
    return { category: 'cancelled', label: t('已取消', 'Cancelled'), reason: facts.error?.message || t('本次操作已取消', 'This operation was cancelled') };
  if (isError && !uncertain) {
    const redirected = hookRedirectPresentation(result);
    if (redirected) return redirected;
  }
  if (typeof result === 'string' && isError && !uncertain) {
    const validation = nativeValidation(result, input);
    if (validation) return validation;
  }
  if (!uncertain && typeof facts.run?.exit_code === 'number' && facts.run.exit_code !== 0) {
    const line = firstStderrLine(text(facts.run.stderr), output);
    return { category: 'command_failed', label: t('命令执行失败', 'Command failed'),
      reason: t('退出码 {code}', 'Exit code {code}', { code: facts.run.exit_code }) + (line ? ' · ' + line : '') };
  }
  if (facts.error) {
    const presentation = errorPresentation(facts.error, { uncertain, rejected: facts.inputRejected });
    if (presentation) return presentation;
  }
  if (facts.status === 'denied')
    return { category: 'permission_denied', label: t('权限拒绝', 'Permission denied'), reason: t('本次操作未获授权', 'This operation was not authorized') };
}
