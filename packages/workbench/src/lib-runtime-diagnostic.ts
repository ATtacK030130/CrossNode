import { t } from './lib-i18n.ts';

export type RuntimeSubmissionState = 'not_submitted' | 'confirmed' | 'unknown';
export type RuntimeCompatibilityStatus = 'compatible' | 'unverified' | 'incompatible';
/** Versioned, backend-sanitised runtime diagnostic (v1). Never carries raw stderr. */
export type RuntimeDiagnostic = {
  version: 1;
  provider: string;
  phase?: string;
  code?: string;
  underlying_code?: string;
  reason?: string;
  dsh_version?: string;
  node_version?: string;
  required_node_range?: string;
  supported_range?: string;
  compatibility?: RuntimeCompatibilityStatus;
  adapter_recipe?: string;
  launch_mode?: 'embedded_sdk' | 'controlled_cli';
  module_id?: string;
  sdk_method?: string;
  rpc_code?: number | string;
  exit_code?: number | null;
  exit_signal?: string | null;
  submission_state: RuntimeSubmissionState;
  diagnostic_id?: string;
};

const STRING_FIELDS = ['phase', 'code', 'underlying_code', 'reason', 'dsh_version', 'node_version', 'required_node_range',
  'supported_range', 'adapter_recipe', 'module_id', 'sdk_method', 'diagnostic_id'] as const;
const SUBMISSION = new Set(['not_submitted', 'confirmed', 'unknown']);
const COMPATIBILITY = new Set(['compatible', 'unverified', 'incompatible']);
const clip = (value: string) => value.length > 400 ? value.slice(0, 399) + '…' : value;

/**
 * Copies only the v1 whitelist out of a backend object. Also accepts the legacy flat
 * `crossnode.error` fields; a missing or unknown submission state reads as `unknown`.
 */
export function readRuntimeDiagnostic(value: unknown, provider = ''): RuntimeDiagnostic | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const source = value as Record<string, unknown>;
  const out: RuntimeDiagnostic = {
    version: 1,
    provider: typeof source.provider === 'string' ? source.provider : provider,
    submission_state: SUBMISSION.has(source.submission_state as string) ? source.submission_state as RuntimeSubmissionState : 'unknown',
  };
  for (const key of STRING_FIELDS) {
    const field = source[key];
    if (typeof field === 'string' && field) out[key] = clip(field);
  }
  if (COMPATIBILITY.has(source.compatibility as string)) out.compatibility = source.compatibility as RuntimeCompatibilityStatus;
  if (source.launch_mode === 'embedded_sdk' || source.launch_mode === 'controlled_cli') out.launch_mode = source.launch_mode;
  if (typeof source.rpc_code === 'number' || typeof source.rpc_code === 'string') out.rpc_code = source.rpc_code;
  if (typeof source.exit_code === 'number') out.exit_code = source.exit_code;
  if (typeof source.exit_signal === 'string' && source.exit_signal) out.exit_signal = source.exit_signal;
  return out;
}

/** `session.result.error.diagnostic`, the same object live and on replay. */
export function resultRuntimeDiagnostic(result: unknown) {
  const error = result && typeof result === 'object' ? (result as { error?: unknown }).error : undefined;
  return error && typeof error === 'object' ? readRuntimeDiagnostic((error as { diagnostic?: unknown }).diagnostic) : undefined;
}

/** Text for "Copy diagnostics": the whitelisted object only. */
export const runtimeDiagnosticText = (diagnostic: RuntimeDiagnostic) => JSON.stringify(diagnostic, null, 2);

export function runtimePhaseLabel(phase: string | undefined) {
  const labels: Record<string, string> = {
    preparing_bridge: t('连接 MCP 工具', 'Connect MCP tools'),
    forking_session: t('准备会话分支', 'Prepare conversation branch'),
    checking_configuration: t('检查配置', 'Check configuration'),
    preparing_agent: t('准备 Agent', 'Prepare Agent'),
    starting_cli: t('启动 Agent', 'Start Agent'),
    initializing_agent: t('初始化 Agent', 'Initialize Agent'),
    restoring_session: t('恢复会话', 'Resume session'),
    submitting_message: t('发送消息', 'Send message'),
    waiting_model: t('等待模型', 'Waiting for model'),
    running: t('执行中', 'Running'),
  };
  return phase ? labels[phase] ?? phase : '';
}

/** Only `not_submitted` invites a manual retry; anything unproven stays "unconfirmed". */
export function submissionStateText(state: RuntimeSubmissionState) {
  if (state === 'not_submitted') return t('本轮未提交给模型，可手动重试', 'This turn was not sent to the model; you can retry manually');
  if (state === 'confirmed') return t('SDK 已接收本轮消息', 'The SDK accepted this turn');
  return t('提交状态未确认', 'Submission state unconfirmed');
}

export function compatibilityLabel(status: RuntimeCompatibilityStatus | undefined) {
  if (status === 'compatible') return t('兼容', 'Compatible');
  if (status === 'incompatible') return t('不兼容', 'Incompatible');
  return t('未验证', 'Unverified');
}

const withRange = (value: string | undefined, range: string | undefined, rangeLabel: string) =>
  [value, range ? `(${rangeLabel} ${range})` : ''].filter(Boolean).join(' ');

/** Structured facts for the expanded error row and compatibility card, in display order. */
export function runtimeDiagnosticFacts(diagnostic: RuntimeDiagnostic): Array<[label: string, value: string]> {
  const codes = [diagnostic.code, diagnostic.underlying_code].filter(Boolean).join(' / ');
  const exit = [typeof diagnostic.exit_code === 'number' ? String(diagnostic.exit_code) : '', diagnostic.exit_signal ?? ''].filter(Boolean).join(' / ');
  const sdk = [diagnostic.module_id, diagnostic.sdk_method, diagnostic.rpc_code === undefined ? '' : String(diagnostic.rpc_code)].filter(Boolean).join(' · ');
  const rows: Array<[string, string]> = [
    [t('阶段', 'Phase'), runtimePhaseLabel(diagnostic.phase)],
    [t('错误码', 'Error code'), codes],
    [t('退出码 / 信号', 'Exit code / signal'), exit],
    [t('DSH 版本', 'DSH version'), withRange(diagnostic.dsh_version, diagnostic.supported_range, t('支持', 'supported'))],
    [t('Node 版本', 'Node version'), withRange(diagnostic.node_version, diagnostic.required_node_range, t('要求', 'requires'))],
    [t('适配模板', 'Adapter recipe'), diagnostic.adapter_recipe ?? ''],
    [t('启动方式', 'Launch mode'), diagnostic.launch_mode === 'embedded_sdk' ? t('内嵌 SDK', 'Embedded SDK')
      : diagnostic.launch_mode === 'controlled_cli' ? t('受控 CLI', 'Controlled CLI') : ''],
    [t('SDK 调用', 'SDK call'), sdk],
  ];
  return rows.filter(([, value]) => !!value);
}

/** A runtime/profile problem the Agent page can check without a model call. */
export const runtimeNeedsPreflight = (diagnostic: RuntimeDiagnostic) =>
  diagnostic.compatibility === 'incompatible' || /^DSH_(PROFILE_INCOMPATIBLE|NODE_VERSION_UNSUPPORTED|VERSION_UNSUPPORTED)$/.test(diagnostic.code ?? '');
