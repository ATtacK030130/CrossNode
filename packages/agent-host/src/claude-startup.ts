/** Claude's structured startup refusals, never its stderr or account details.
 * https://code.claude.com/docs/en/agent-sdk/typescript#startup_failure_reason
 */
export const claudeStartupCauses: Record<string, {reason: string; message: string}> = {
  NATIVE_FORK_REJECTED: {reason:'native_fork_rejected',message:'Claude 拒绝从该位置建立分支，因为截断范围包含未确认的其它消息或结果。原上下文已保留，本次没有向模型发送消息。请重新核对分支位置，不要重复提交同一分支请求。'},
  NATIVE_SESSION_NOT_FOUND: {reason: 'native_session_not_found', message: '执行节点上没有找到这个对话的原生会话，本轮消息未发送。可以恢复原来的账号目录后重试，或改用新上下文。'},
  CLAUDE_STARTUP_FAILED: {reason: 'claude_startup_failed', message: 'Claude Code 拒绝启动。请检查其原生配置与运行环境；Crossnode 不会自动重发消息。'},
  CLAUDE_STARTUP_CONFIGURATION: {reason: 'claude_startup_configuration', message: 'Claude Code 的配置文件或代理设置无效，请修复原生配置后重试。'},
  CLAUDE_STARTUP_POLICY: {reason: 'claude_startup_policy', message: 'Claude Code 的账号或管理员策略不允许启动，请检查登录状态、服务选择和组织配置。'},
  CLAUDE_STARTUP_POLICY_UNAVAILABLE: {reason: 'claude_startup_policy_unavailable', message: 'Claude Code 暂时无法获取必需的组织策略，请检查云端到服务商的连接。'},
  CLAUDE_STARTUP_ENVIRONMENT: {reason: 'claude_startup_environment', message: 'Claude Code 所需的工作目录、临时目录或命令环境不可用，请检查云端运行环境。'},
  CLAUDE_STARTUP_SESSION_BUSY: {reason: 'claude_startup_session_busy', message: '这个 Claude 会话仍被原生后台任务占用。请先确认原任务状态，Crossnode 不会另开进程重放消息。'},
  CLAUDE_STARTUP_WORKTREE: {reason: 'claude_startup_worktree', message: 'Claude Code 无法验证或恢复会话工作树。请检查原工作树；不会自动切换目录恢复。'},
  CLAUDE_STARTUP_VERSION: {reason: 'claude_startup_version', message: 'Claude Code 版本低于服务商要求，请更新云端 Claude Code 后重试。'},
  CLAUDE_STARTUP_PERMISSIONS: {reason: 'claude_startup_permissions', message: 'Claude Code 拒绝当前运行身份或所需沙箱不可用，请检查运行身份和权限配置。'},
  CLAUDE_STARTUP_ROOT_BYPASS: {reason:'claude_root_bypass',message:'Claude Code 不允许 root 用户启用 Bypass permissions。可保留 root 登录 SSH，并将节点执行用户改为 crossnode 或 dev 等普通用户，妥善配置其 Claude 登录与会话目录；或使用正常审批模式。本次没有向模型发送消息。'},
  CLAUDE_STARTUP_SANDBOX_UNAVAILABLE: {reason:'claude_sandbox_unavailable',message:'Claude Code 要求的沙箱无法启动。请检查执行节点的沙箱依赖和原生配置；Crossnode 不会自动关闭沙箱要求。'},
};

/** The caller enables this only for its native fork before initialize ACK.
 * A refusal after input submission must not change general unknown-delivery
 * accounting. Match only the CLI's fixed prefix, never expose its raw suffix. */
export function claudeNativeForkFailure(frame:Record<string,any>):(Error&{code:string})|undefined{
  if(frame.type!=='result'||frame.subtype!=='error_during_execution'||frame.is_error!==true||!Array.isArray(frame.errors))return;
  if(frame.errors.some(value=>typeof value==='string'&&value.startsWith('Resume rejected by --resume-drops-turn:')))
    return Object.assign(new Error(claudeStartupCauses.NATIVE_FORK_REJECTED.message),{code:'NATIVE_FORK_REJECTED'});
  if(frame.errors.some(value=>typeof value==='string'&&value.startsWith('No message found with message.uuid of:')))
    return Object.assign(new Error('Claude could not locate the exact native fork boundary.'),{code:'NATIVE_FORK_UNAVAILABLE',reason:'anchor_not_found',stage:'locating_anchor'});
}

const reasonCodes: Record<string, string> = {
  resume_target_not_found: 'NATIVE_SESSION_NOT_FOUND',
  config_file_invalid: 'CLAUDE_STARTUP_CONFIGURATION',
  proxy_invalid: 'CLAUDE_STARTUP_CONFIGURATION',
  managed_settings_invalid: 'CLAUDE_STARTUP_CONFIGURATION',
  org_pin_api_key_conflict: 'CLAUDE_STARTUP_POLICY',
  provider_not_allowed: 'CLAUDE_STARTUP_POLICY',
  org_pin_mismatch: 'CLAUDE_STARTUP_POLICY',
  gateway_signin_required: 'CLAUDE_STARTUP_POLICY',
  gateway_access_denied: 'CLAUDE_STARTUP_POLICY',
  org_config_refused: 'CLAUDE_STARTUP_POLICY',
  org_verify_failed: 'CLAUDE_STARTUP_POLICY_UNAVAILABLE',
  remote_settings_required_unavailable: 'CLAUDE_STARTUP_POLICY_UNAVAILABLE',
  org_config_required_unavailable: 'CLAUDE_STARTUP_POLICY_UNAVAILABLE',
  temp_dir_unusable: 'CLAUDE_STARTUP_ENVIRONMENT',
  cwd_unavailable: 'CLAUDE_STARTUP_ENVIRONMENT',
  shell_tool_missing: 'CLAUDE_STARTUP_ENVIRONMENT',
  session_held_by_background: 'CLAUDE_STARTUP_SESSION_BUSY',
  worktree_resume_refused: 'CLAUDE_STARTUP_WORKTREE',
  worktree_unverified: 'CLAUDE_STARTUP_WORKTREE',
  cli_version_too_old: 'CLAUDE_STARTUP_VERSION',
  bypass_root: 'CLAUDE_STARTUP_ROOT_BYPASS',
  sandbox_required_unavailable: 'CLAUDE_STARTUP_SANDBOX_UNAVAILABLE',
};

export function claudeStartupFailure(frame: Record<string, any>): (Error & {code: string}) | undefined {
  if (frame.type !== 'result' || frame.subtype !== 'error_during_execution' || frame.is_error !== true ||
      typeof frame.startup_failure_reason !== 'string' || !frame.startup_failure_reason) return;
  const reason = frame.startup_failure_reason;
  const code = Object.hasOwn(reasonCodes, reason) ? reasonCodes[reason] : 'CLAUDE_STARTUP_FAILED';
  return Object.assign(new Error(claudeStartupCauses[code].message), {code});
}
