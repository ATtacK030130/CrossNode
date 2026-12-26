import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { DashboardUpdate } from '../../contracts/src/dashboard.ts';
import { isZcodeChecklistTool } from '../../contracts/src/plan.ts';
import type { UserQuestion } from '../../contracts/src/user-input.ts';
import { ZcodeDashboardCollector, zcodeUsageEntry } from './dashboard-zcode.ts';
import type { AgentImageInput } from './image-input.ts';
import { attachmentTransportLimits, isCanonicalBase64, rasterMediaTypes } from './image-input.ts';
import type { NativeApprovalHandler } from './native-controls.ts';
import type { NativeElicitationHandler } from './native-elicitation.ts';
import type { NativeForkSpec } from './native-fork.ts';
import type { NativeInterjectionCapability } from './native-interjection.ts';
import { hasCrossnodePromptContext, normalizeNativeTitle } from './native-title.ts';
import type { NativeUserDialogHandler } from './native-user-dialog.ts';
import { nativeAnswerValues, type NativeUserInputHandler } from './native-user-input.ts';
import { formatNativeToolRedirectMessage } from './native-tool-redirects.ts';
import { terminateOwned } from './owned-process.ts';
import { SUBAGENT_POLICY_OFF_DENY_REASON } from './subagent-policy.ts';
import {
  SWARM_UNATTENDED_DENY_MESSAGE,
  isNativeInteractivePromptTool,
  isNativeSubagentTool,
  isNativeSwarmOrchestrationTool,
  resolveEffectiveSubagentPolicy,
  type SwarmRuntimeControls,
} from './swarm-controls.ts';
import {
  buildZcodeAccountConfigOverlay,
  decryptZcodeCredentialValue,
  encryptZcodeCredentialValue,
  readZcodeBuiltinConfig,
  readZcodeCredentials,
  readZcodeProviderConfig,
  resolveZcodeLaunchExecutable,
  resolveZcodeRuntimeApiKey,
  zcodeDataBaseDir,
  zcodeV2Dir,
  type ZcodeCredentialsSnapshot,
} from './zcode-credentials.ts';
import { classifyZcodeRpcError, classifyZcodeText } from './zcode-diagnostics.ts';
import {
  formatZcodeModelId,
  normalizeZcodeReasoningLevel,
  parseZcodeModelId,
} from './zcode-model-catalog.ts';

export { resolveZcodeLaunchExecutable } from './zcode-credentials.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const makeError = (code: string, message: string, extra?: ObjectValue) =>
  Object.assign(new Error(message), { code, ...extra });
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 1024 &&
  !/[\x00-\x1f\x7f]/.test(value);
const safeLabel = (value: unknown): string | null =>
  typeof value === 'string' && value
    ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200)
    : null;

const BLOCKED_EXECUTABLE_ARG_PATTERN =
  /^--(?:dangerously-skip-permissions|permission-mode|yolo|allow-dangerously-skip-permissions)(?:=|$)/i;
const DEFAULT_MAX_FRAME_BYTES = 32 * 1024 * 1024;
const STDERR_DIAGNOSTIC_LIMIT = 16 * 1024;
const READ_ONLY_TOOL_DENYLIST = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;
const ZCODE_SWARM_ORCHESTRATION_DENYLIST = [
  'SendMessage',
  'ListAgents',
  'EnterWorktree',
  'ExitWorktree',
  'Workflow',
  'CronCreate',
  'CronDelete',
  'CronList',
  'ScheduleWakeup',
  'Monitor',
  'RemoteTrigger',
  'TeamCreate',
  'TeamDelete',
  'Swarm',
] as const;
const ZCODE_SWARM_UNATTENDED_DENYLIST = [
  'AskUserQuestion',
  'EnterPlanMode',
  'ExitPlanMode',
] as const;
const ZCODE_NATIVE_SUBAGENT_DENYLIST = [
  'Agent',
  'Task',
  'Subagent',
  'subagent',
  'subagent_fork',
  'spawn_agent',
  'invoke_subagent',
] as const;
const SUPPORTED_PERMISSION_MODES = new Set([
  'read_only',
  'default',
  'ask',
  'plan',
  'auto',
  'full_access',
]);
const ZCODE_IMAGE_LIMITS = {
  maxImages: 20,
  maxImageBytes: 20 * 1024 * 1024,
  maxMessageImageBytes: 100 * 1024 * 1024,
  mediaTypes: rasterMediaTypes as readonly string[],
};

export type ZcodeMcpServer =
  | {
      name: string;
      scope: 'user' | 'workspace';
      command: string;
      args: string[];
      env: Array<{ name: string; value: string }>;
      cwd?: string;
    }
  | {
      name: string;
      scope: 'user' | 'workspace';
      type: 'http' | 'sse';
      url: string;
      headers: Array<{ name: string; value: string }>;
    };

export interface ZcodeNativeConfig {
  kind: 'zcode';
  data_dir?: string;
  profile?: string;
}

export interface ZcodeNativeMetadata {
  source: 'zcode_session_store';
  native_session_id: string;
  title?: { value: string; source: 'provider' };
}

export interface ZcodeRuntimeOptions {
  executable: string;
  executableArgs?: string[];
  cwd: string;
  imageOutputDir?: string;
  env?: NodeJS.ProcessEnv;
  mcpConfig?: string;
  mcpServers?: ZcodeMcpServer[];
  resume?: string;
  fork?: NativeForkSpec;
  initialMode?: 'default' | 'plan';
  model?: string;
  reasoningEffort?: string;
  subagentPolicy?: 'off' | 'balanced' | 'aggressive';
  swarm?: SwarmRuntimeControls;
  nativeControls?: { permission_mode?: string; provider?: string };
  nativeConfig?: ZcodeNativeConfig;
  nativeApproval?: NativeApprovalHandler;
  nativeUserInput?: NativeUserInputHandler;
  nativeElicitation?: NativeElicitationHandler;
  nativeUserDialog?: NativeUserDialogHandler;
  webSearchEnabled?: boolean;
  disableTools?: boolean;
  dashboard?: (update: DashboardUpdate) => void;
  onDashboard?: (update: DashboardUpdate) => void;
  onSessionInfo?: (info: { sessionId: string; title: string }) => void;
  progress?: (
    phase: 'starting_cli' | 'initializing_agent' | 'restoring_session' | 'forking_session',
  ) => void;
  signal?: AbortSignal;
  emit?: (event: ObjectValue) => void;
  stderr?: (chunk: Buffer) => void;
  requestTimeoutMs?: number;
  interruptTimeoutMs?: number;
  maxFrameBytes?: number;
}

export interface ZcodeRuntimePrompt {
  prompt: string;
  mode?: 'default' | 'plan';
  subagentPolicy?: 'off' | 'balanced' | 'aggressive';
  nativeControls?: { permission_mode?: string; provider?: string };
  nativeGoal?: string;
  nativeApproval?: NativeApprovalHandler;
  nativeUserInput?: NativeUserInputHandler;
  nativeElicitation?: NativeElicitationHandler;
  nativeUserDialog?: NativeUserDialogHandler;
  images?: AgentImageInput[];
  signal: AbortSignal;
  onSubmissionStarted?: () => void;
  emit: (event: ObjectValue) => void;
}

export interface ZcodeRuntimeControl {
  action: 'compact';
  instructions?: string;
  signal: AbortSignal;
  emit: (event: ObjectValue) => void;
  onSubmissionStarted?: () => void;
}

export interface ZcodeRuntimeResult {
  status: 'completed' | 'cancelled' | 'failed' | 'unverified';
  sessionId: string | null;
  reusable: boolean;
  interrupt_receipt?: { cancelled_message_ids: string[]; native_input_id: string };
}

export interface ZcodeRuntime {
  readonly alive: boolean;
  readonly idleForRetirement: boolean;
  readonly sessionId: string | null | undefined;
  readonly nativeSession: Record<string, unknown>;
  readonly capabilities: { compact: boolean; plan: boolean };
  readonly interjectionCapability: NativeInterjectionCapability;
  configureTurn(
    settings: {
      model?: string;
      reasoningEffort?: string;
      subagentPolicy?: 'off' | 'balanced' | 'aggressive';
    },
    signal: AbortSignal,
  ): Promise<boolean>;
  interruptCurrent(signal?: AbortSignal): Promise<{
    status: 'stopped' | 'unconfirmed' | 'unsupported' | 'idle';
    reusable: boolean;
    sessionId: string | null;
    cancelledMessageIds: string[];
    reason?: string;
  }>;
  prompt(input: ZcodeRuntimePrompt): Promise<ZcodeRuntimeResult>;
  control(input: ZcodeRuntimeControl): Promise<ZcodeRuntimeResult>;
  readMetadata(
    options?: { title?: boolean },
    signal?: AbortSignal,
  ): Promise<ZcodeNativeMetadata | undefined>;
  close(): Promise<void>;
}

/** Convert Crossnode `mcpConfig` file into ZCode `ZCodeProtocolMcpServer[]` (`scope: 'user'`). */
async function parseMcpServers(options: ZcodeRuntimeOptions): Promise<ZcodeMcpServer[]> {
  if (options.mcpServers) return options.mcpServers;
  if (!options.mcpConfig) return [];
  const value: unknown = JSON.parse(await fs.readFile(options.mcpConfig, 'utf8'));
  if (!record(value) || !record(value.mcpServers)) {
    throw makeError('INVALID_CONFIG', 'Invalid ZCode MCP configuration.');
  }
  const out: ZcodeMcpServer[] = [];
  for (const [name, server] of Object.entries(value.mcpServers)) {
    if (!record(server)) {
      throw makeError('INVALID_CONFIG', `Invalid MCP server configuration for '${name}'.`);
    }
    if (typeof server.url === 'string' && server.url.trim()) {
      const transport = server.type === 'sse' ? 'sse' : 'http';
      const rawHeaders = record(server.headers) ? server.headers : {};
      const headers: Array<{ name: string; value: string }> = [];
      for (const [hName, hVal] of Object.entries(rawHeaders)) {
        if (typeof hVal === 'string') headers.push({ name: hName, value: hVal });
      }
      out.push({
        name,
        scope: 'user',
        type: transport,
        url: server.url.trim(),
        headers,
      });
      continue;
    }
    if (
      !validId(server.command) ||
      !Array.isArray(server.args) ||
      !server.args.every((item) => typeof item === 'string') ||
      (server.env !== undefined &&
        (!record(server.env) || !Object.values(server.env).every((item) => typeof item === 'string')))
    ) {
      throw makeError(
        'INVALID_CONFIG',
        'ZCode requires a valid stdio or HTTP/SSE MCP server configuration.',
      );
    }
    out.push({
      name,
      scope: 'user',
      command: server.command,
      args: server.args as string[],
      env: Object.entries(server.env ?? {}).map(([envName, envValue]) => ({
        name: envName,
        value: envValue as string,
      })),
      ...(typeof server.cwd === 'string' && server.cwd.trim() ? { cwd: server.cwd.trim() } : {}),
    });
  }
  return out;
}

function buildBridgePrefixes(mcpServers: ZcodeMcpServer[]): string[] {
  const prefixes = new Set<string>();
  for (const server of mcpServers) {
    const raw = server.name;
    const sanitized = raw.replace(/[^A-Za-z0-9_]/g, '_');
    if (sanitized) {
      prefixes.add(`mcp__${sanitized}__`);
      prefixes.add(`mcp_${sanitized}_`);
    }
    if (raw && raw !== sanitized) {
      prefixes.add(`mcp__${raw}__`);
      prefixes.add(`mcp_${raw}_`);
    }
  }
  return [...prefixes];
}

function isBridgeToolName(value: unknown, bridgePrefixes: string[]): value is string {
  if (typeof value !== 'string' || !value || bridgePrefixes.length === 0) return false;
  return bridgePrefixes.some((prefix) => {
    if (!value.startsWith(prefix)) return false;
    const remainder = value.slice(prefix.length);
    return /^[A-Za-z0-9_.:-]{1,128}$/.test(remainder);
  });
}

function mapZcodeSessionMode(
  mode: 'default' | 'plan' | undefined,
  permissionMode: string | undefined,
): 'plan' | 'build' | 'edit' | 'yolo' {
  if (mode === 'plan' || permissionMode === 'plan' || permissionMode === 'read_only') {
    return 'plan';
  }
  if (permissionMode === 'full_access') return 'yolo';
  if (permissionMode === 'auto') return 'edit';
  return 'build';
}

export interface ZcodePermissionGateInput {
  toolName: string | null | undefined;
  isBridge: boolean;
  activePermission: string;
  disableTools?: boolean;
  subagentPolicy?: 'off' | 'balanced' | 'aggressive' | null;
  swarm?: SwarmRuntimeControls;
}

export type ZcodePermissionGateDecision =
  | { action: 'allow'; reason: 'CROSSNODE_BRIDGE' | 'CHECKLIST_TOOL' | 'FULL_ACCESS' }
  | {
      action: 'deny';
      reason:
        | 'READ_ONLY'
        | 'SWARM_NATIVE_ORCHESTRATION_DENIED'
        | 'SUBAGENT_POLICY_OFF'
        | 'SWARM_UNATTENDED';
      message: string;
    }
  | { action: 'delegate' };

/**
 * Pure permission gate for ZCode `interaction/requestPermission` requests.
 * Priority order:
 *   1. Crossnode bridge MCP tools -> allow (`CROSSNODE_BRIDGE`)
 *   1b. ZCode's own checklist tools (`TodoWrite`/`TodoRead`, unless `disableTools`) -> allow (`CHECKLIST_TOOL`)
 *   2. `read_only` / `crossnode_read_only` / `disableTools` -> deny (`READ_ONLY`) with MCP redirect
 *   3. Swarm orchestration / worktree / schedule / unattended interactive-prompt tools -> deny (`SWARM_NATIVE_ORCHESTRATION_DENIED`)
 *   4. effective `subagentPolicy === 'off'` + native subagent tool -> deny (`SUBAGENT_POLICY_OFF`)
 *   5. `full_access` -> allow (`FULL_ACCESS`) — checked BEFORE `swarm.unattended`
 *   6. `swarm.unattended` without `full_access` -> fail-closed deny (`SWARM_UNATTENDED`) with MCP redirect
 *   7. Otherwise -> delegate to Crossnode's `nativeApproval` handler
 */
export function evaluateZcodePermissionGate(
  input: ZcodePermissionGateInput,
): ZcodePermissionGateDecision {
  if (input.isBridge) {
    return { action: 'allow', reason: 'CROSSNODE_BRIDGE' };
  }

  if (!input.disableTools && isZcodeChecklistTool(input.toolName)) {
    return { action: 'allow', reason: 'CHECKLIST_TOOL' };
  }

  const toolLabel = input.toolName?.trim() || 'zcode_tool';

  if (
    input.disableTools ||
    input.activePermission === 'read_only' ||
    input.activePermission === 'crossnode_read_only'
  ) {
    return {
      action: 'deny',
      reason: 'READ_ONLY',
      message: formatNativeToolRedirectMessage(
        toolLabel,
        'Read-only mode disables native ZCode tools; use Crossnode MCP tools instead.',
      ),
    };
  }

  if (input.swarm) {
    if (isNativeSwarmOrchestrationTool(input.toolName)) {
      return {
        action: 'deny',
        reason: 'SWARM_NATIVE_ORCHESTRATION_DENIED',
        message: formatNativeToolRedirectMessage(
          toolLabel,
          `Native ZCode orchestration tool "${toolLabel}" is disabled in Crossnode Swarm mode; use Crossnode MCP Swarm tools instead.`,
        ),
      };
    }
    if (input.swarm.unattended && isNativeInteractivePromptTool(input.toolName)) {
      return {
        action: 'deny',
        reason: 'SWARM_NATIVE_ORCHESTRATION_DENIED',
        message: SWARM_UNATTENDED_DENY_MESSAGE,
      };
    }
  }

  if (
    resolveEffectiveSubagentPolicy(input.subagentPolicy, input.swarm) === 'off' &&
    isNativeSubagentTool(input.toolName)
  ) {
    return {
      action: 'deny',
      reason: 'SUBAGENT_POLICY_OFF',
      message: SUBAGENT_POLICY_OFF_DENY_REASON,
    };
  }

  if (input.activePermission === 'full_access') {
    return { action: 'allow', reason: 'FULL_ACCESS' };
  }

  if (input.swarm?.unattended) {
    return {
      action: 'deny',
      reason: 'SWARM_UNATTENDED',
      message: formatNativeToolRedirectMessage(toolLabel, SWARM_UNATTENDED_DENY_MESSAGE),
    };
  }

  return { action: 'delegate' };
}

export function computeToolDenylist(
  permissionMode: string | undefined,
  disableTools: boolean | undefined,
  controls?: {
    subagentPolicy?: 'off' | 'balanced' | 'aggressive' | null;
    swarm?: SwarmRuntimeControls;
  },
): string[] | undefined {
  const denied: string[] = [];
  const seen = new Set<string>();
  const add = (tool: string) => {
    if (!seen.has(tool)) {
      seen.add(tool);
      denied.push(tool);
    }
  };
  if (
    disableTools ||
    permissionMode === 'read_only' ||
    permissionMode === 'crossnode_read_only' ||
    controls?.swarm?.worktree_jailed_writes
  ) {
    for (const tool of READ_ONLY_TOOL_DENYLIST) add(tool);
  }
  if (controls?.swarm) {
    for (const tool of ZCODE_SWARM_ORCHESTRATION_DENYLIST) add(tool);
    if (controls.swarm.unattended) {
      for (const tool of ZCODE_SWARM_UNATTENDED_DENYLIST) add(tool);
    }
  }
  if (resolveEffectiveSubagentPolicy(controls?.subagentPolicy, controls?.swarm) === 'off') {
    for (const tool of ZCODE_NATIVE_SUBAGENT_DENYLIST) add(tool);
  }
  return denied.length > 0 ? denied : undefined;
}

function mapZcodeQuestionsToUserQuestions(rawQuestions: unknown[]): UserQuestion[] {
  const out: UserQuestion[] = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = rawQuestions[i];
    if (!record(q)) continue;
    const text =
      typeof q.question === 'string' && q.question.trim()
        ? q.question.trim()
        : typeof q.prompt === 'string' && q.prompt.trim()
          ? q.prompt.trim()
          : '';
    if (!text) continue;
    const id =
      typeof q.id === 'string' && q.id.trim()
        ? q.id.trim()
        : typeof q.header === 'string' && q.header.trim()
          ? q.header.trim()
          : String(i);
    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const options = rawOptions
      .map((opt) => {
        if (typeof opt === 'string' && opt.trim()) return { label: opt.trim() };
        if (record(opt) && typeof opt.label === 'string' && opt.label.trim()) {
          return {
            label: opt.label.trim(),
            ...(typeof opt.description === 'string' && opt.description.trim()
              ? { description: opt.description.trim() }
              : {}),
          };
        }
        return null;
      })
      .filter((entry): entry is { label: string; description?: string } => entry !== null);

    out.push({
      id,
      question: text,
      ...(typeof q.header === 'string' && q.header.trim() ? { header: q.header.trim() } : {}),
      ...(options.length > 0 ? { options } : {}),
      multi_select: Boolean(q.multiSelect ?? q.multi_select),
      allow_custom: q.allowCustom !== false && q.allow_custom !== false,
      secret: Boolean(q.isSecret ?? q.secret),
    });
  }
  return out;
}

/**
 * ZCode (`app-server --stdio`) resident runtime implementing Crossnode's persistent
 * `Runtime` interface over NDJSON stdin/stdout (without `"jsonrpc"` fields).
 */
export async function createZcodeRuntime(options: ZcodeRuntimeOptions): Promise<ZcodeRuntime> {
  const starter = await prepareZcodeRuntime(options);
  return starter.activateSession(options);
}

function validateLaunch(options: ZcodeRuntimeOptions) {
  options.signal?.throwIfAborted();
  if (options.fork !== undefined && options.resume !== undefined) {
    throw makeError('INVALID_CONFIG', 'ZCode cannot resume and fork in the same runtime launch.');
  }
  if (options.fork !== undefined) {
    if (options.fork.boundary !== 'after' || !validId(options.fork.source_native_session_id)) {
      throw makeError(
        'NATIVE_FORK_UNAVAILABLE',
        'ZCode only supports whole-session branching after the latest completed turn.',
      );
    }
  }
  if (options.resume !== undefined && !validId(options.resume)) {
    throw makeError('INVALID_CONFIG', 'Invalid ZCode session identity.');
  }
  if ((options.executableArgs ?? []).some((arg) => BLOCKED_EXECUTABLE_ARG_PATTERN.test(arg))) {
    throw makeError(
      'INVALID_CONFIG',
      'ZCode runtime policy cannot be overridden by executable arguments.',
    );
  }
}

/** A parked app-server may only complete its process-level handshake. */
export async function prepareZcodeRuntime(options: ZcodeRuntimeOptions) {
  validateLaunch(options);
  let bridgePrefixes: string[] = [];
  let activated = false;
  let claimed = false;
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  if (options.nativeConfig?.data_dir?.trim()) {
    baseEnv.ZCODE_DATA_BASE_DIR = zcodeDataBaseDir(baseEnv, options.nativeConfig.data_dir);
  }

  const [launch, builtinConfig] = await Promise.all([
    resolveZcodeLaunchExecutable(options.executable, options.executableArgs, baseEnv),
    readZcodeBuiltinConfig(options.executable, baseEnv, options.nativeConfig?.data_dir),
  ]);

  let cachedCreds: ZcodeCredentialsSnapshot;
  let providerConfig: Awaited<ReturnType<typeof readZcodeProviderConfig>>;
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  if (builtinConfig) {
    childEnv.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtinConfig.filePath;
    childEnv.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = path.join(
      zcodeV2Dir(baseEnv, options.nativeConfig?.data_dir),
      'provider_config.json',
    );
  }

  const appServerArgs = [
    ...launch.executableArgs,
    'app-server',
    '--stdio',
    '--surface',
    'terminal',
    '--cwd',
    options.cwd,
  ];

  options.signal?.throwIfAborted();
  options.progress?.('starting_cli');

  const child = spawn(launch.executable, appServerArgs, {
    cwd: options.cwd,
    env: childEnv,
    shell: false,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const defaultRequestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  let sequence = 0;
  let closed = false;
  let poisoned = false;
  let initializing = true;
  let preparingPrompt = false;
  let configuring = false;
  let closing: Promise<void> | undefined;
  let sessionId: string | undefined;
  let currentMode: string | undefined;
  let currentSubagentPolicy = options.subagentPolicy;
  // ZCode otherwise launches every subagent in the background, and its result then arrives after
  // `turn.completed` has already closed the Crossnode turn.
  let foregroundSubagents = true;
  let observedSessionTitle: string | null = null;
  let stderrTail = '';
  const nativeSession: Record<string, unknown> = {};

  interface Turn {
    options: ZcodeRuntimePrompt;
    abort: AbortController;
    done: Promise<ZcodeRuntimeResult>;
    resolveTurn: (result: ZcodeRuntimeResult) => void;
    rejectTurn: (cause: unknown) => void;
    settled: boolean;
    kind: 'prompt' | 'compact';
    cancelling: boolean;
    nativeInputId: string;
    promptSha256?: string;
    sendRequestId?: number;
    blockedTools: string[];
    toolNames: Map<string, string>;
    startedAt: number;
  }

  let active: Turn | undefined;
  const pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(reason: unknown): void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  const activeInteractionCancels = new Map<string | number, () => void>();

  const reportedSessionModelId = (): string | undefined => {
    const settings = record(nativeSession.settings) ? nativeSession.settings : {};
    const modelState = record(settings.model) ? settings.model : {};
    const cur = record(modelState.current) ? modelState.current : undefined;
    if (cur && typeof cur.providerId === 'string' && typeof cur.modelId === 'string') {
      return formatZcodeModelId(cur.providerId, cur.modelId);
    }
    return undefined;
  };

  const currentModelId = (): string | undefined => reportedSessionModelId() ?? options.model;

  const defaultProviderId = (): string => {
    const settings = record(nativeSession.settings) ? nativeSession.settings : {};
    const modelState = record(settings.model) ? settings.model : {};
    const cur = record(modelState.current) ? modelState.current : undefined;
    if (cur && typeof cur.providerId === 'string' && cur.providerId.trim()) {
      return cur.providerId.trim();
    }
    if (providerConfig.defaultModelSelection?.providerId) {
      return providerConfig.defaultModelSelection.providerId;
    }
    if (cachedCreds.activeProvider === 'bigmodel') {
      return 'account:bigmodel-individual-coding-plan';
    }
    return 'account:zai-individual-coding-plan';
  };

  const resolveModelSelection = (
    modelSpec: string | undefined,
    reasoningEffort?: string,
  ): { providerId: string; modelId: string; options?: { reasoningLevel?: string } } | undefined => {
    if (!modelSpec) return undefined;
    const parsed = parseZcodeModelId(modelSpec, defaultProviderId());
    if (!parsed) return undefined;
    const normalizedEffort = normalizeZcodeReasoningLevel(reasoningEffort);
    return {
      providerId: parsed.providerId,
      modelId: parsed.modelId,
      ...(normalizedEffort ? { options: { reasoningLevel: normalizedEffort } } : {}),
    };
  };

  let dashboard: ZcodeDashboardCollector | undefined;
  let requestUsageReported = false;

  /** Counts one model request, and tells the live status line about it. */
  const observeModelUsage = (payload: ObjectValue) => {
    dashboard?.observeModelRequestCompleted(payload);
    // A title is written beside the turn; its tokens are not part of the reply.
    if (!active || ['session_title', 'goal_summary_title'].includes(String(payload.querySource))) return;
    const entry = zcodeUsageEntry(payload, 'live');
    if (!entry) return;
    lifecycle('message_usage', {
      counts: {
        // Without the cached part, which ZCode includes in its own input count.
        inputTokens: entry.input_tokens,
        outputTokens: entry.output_tokens,
        cacheReadTokens: entry.cache_read_tokens,
        cacheWriteTokens: entry.cache_write_tokens,
      },
    });
  };

  const updateNativeSessionFromSnapshot = (snapshot: unknown) => {
    if (!record(snapshot)) return;
    if (record(snapshot.session)) {
      if (sessionId && snapshot.session.sessionId && snapshot.session.sessionId!==sessionId) return;
      nativeSession.session = snapshot.session;
      if (typeof snapshot.session.sessionId === 'string' && snapshot.session.sessionId) {
        sessionId = snapshot.session.sessionId;
        nativeSession.sessionId = sessionId;
      }
      if (typeof snapshot.session.title === 'string') {
        const normalized = normalizeNativeTitle(snapshot.session.title);
        if (normalized && !hasCrossnodePromptContext(snapshot.session.title)) {
          observedSessionTitle = normalized;
        }
      }
    }
    if (record(snapshot.settings)) {
      nativeSession.settings = snapshot.settings;
      if (record(snapshot.settings.mode) && typeof snapshot.settings.mode.current === 'string') {
        const m = snapshot.settings.mode.current.trim();
        if (m) {
          currentMode = m;
        }
      }
    }
  };

  const finishPending = (cause: unknown) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(cause);
    }
    pending.clear();
    for (const cancel of activeInteractionCancels.values()) cancel();
    activeInteractionCancels.clear();
    if (active && !active.settled) {
      active.settled = true;
      active.rejectTurn(cause);
    }
  };

  let resolveProcessClosed!: () => void;
  const processClosed = new Promise<void>((resolve) => {
    resolveProcessClosed = resolve;
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_DIAGNOSTIC_LIMIT);
    options.stderr?.(chunk);
  });

  child.stdin.on('error', (cause) => {
    poisoned = true;
    finishPending(makeError('RUNTIME_TRANSPORT_LOST', `ZCode stdin error: ${cause.message}`));
  });

  child.once('error', (cause: NodeJS.ErrnoException) => {
    poisoned = true;
    const code =
      cause.code === 'ENOENT' || cause.code === 'EACCES'
        ? 'EXECUTABLE_UNAVAILABLE'
        : 'RUNTIME_TRANSPORT_LOST';
    finishPending(makeError(code, `ZCode process error: ${cause.message}`));
    resolveProcessClosed();
  });

  child.once('close', (exitCode, exitSignal) => {
    if (!closed) {
      poisoned = true;
      const classified = classifyZcodeText(stderrTail);
      const code = classified ?? 'RUNTIME_TRANSPORT_LOST';
      finishPending(
        makeError(
          code,
          `ZCode app-server exited unexpectedly (code=${exitCode ?? 'null'}, signal=${exitSignal ?? 'null'}).`,
        ),
      );
    }
    resolveProcessClosed();
  });

  const sendRaw = (frame: ObjectValue, onWrite?: () => void) => {
    if (closed || poisoned || child.stdin.destroyed) {
      throw makeError('RUNTIME_TRANSPORT_LOST', 'ZCode transport is closed.');
    }
    const serialized = JSON.stringify(frame) + '\n';
    child.stdin.write(serialized);
    onWrite?.();
  };

  const request = (
    method: string,
    params: ObjectValue,
    timeout = defaultRequestTimeoutMs,
    submitted?: (requestId: number) => void,
  ): Promise<unknown> => {
    const requestId = ++sequence;
    return new Promise((resolve, reject) => {
      const entry: {
        resolve(value: unknown): void;
        reject(reason: unknown): void;
        timer?: ReturnType<typeof setTimeout>;
      } = { resolve, reject };
      if (timeout > 0) {
        entry.timer = setTimeout(() => {
          pending.delete(requestId);
          poisoned = true;
          reject(
            makeError(
              'ZCODE_REQUEST_TIMEOUT',
              `ZCode request '${method}' did not complete in time.`,
            ),
          );
        }, timeout);
      }
      pending.set(requestId, entry);
      try {
        // STRICT ZCode protocol: NO "jsonrpc": "2.0" field!
        sendRaw({ id: requestId, method, params }, () => submitted?.(requestId));
      } catch (cause) {
        pending.delete(requestId);
        clearTimeout(entry.timer);
        reject(cause);
      }
    });
  };

  const emit = (value: ObjectValue) =>
    (active ? active.options.emit : initializing ? options.emit : undefined)?.(value);

  const lifecycle = (event: string, extra: ObjectValue = {}) =>
    emit({ method: 'crossnode/zcode', params: { event, sessionId, ...extra } });

  const emitSessionUpdate = (update: ObjectValue) => {
    if (!sessionId) return;
    dashboard?.observe(update);
    emit({
      method: 'session/update',
      params: { sessionId, update },
    });
  };

  const mapDiagnosticError = (cause: unknown): unknown => {
    const classified = classifyZcodeRpcError(cause) ?? classifyZcodeText(stderrTail);
    if (classified === 'AUTHENTICATION_REQUIRED') {
      return makeError(
        'AUTHENTICATION_REQUIRED',
        'ZCode authentication is required. Run `zcode login` or configure an API key.',
      );
    }
    if (classified === 'ZCODE_RATE_LIMITED') {
      return makeError(
        'ZCODE_RATE_LIMITED',
        'ZCode model request was rate limited or account quota/balance was exceeded.',
      );
    }
    if (classified === 'CONFIGURATION_ERROR') {
      const msg = cause instanceof Error ? cause.message : 'ZCode model or provider configuration error.';
      return makeError('CONFIGURATION_ERROR', msg);
    }
    if (classified === 'NETWORK_UNREACHABLE') {
      return makeError(
        'NETWORK_UNREACHABLE',
        'ZCode could not reach upstream model services; check network or proxy settings.',
      );
    }
    if (classified === 'SESSION_UNAVAILABLE') {
      return makeError('SESSION_UNAVAILABLE', 'ZCode session is unavailable.');
    }
    if (classified === 'CONVERSATION_BUSY') {
      return makeError('CONVERSATION_BUSY', 'ZCode session already has an active prompt.');
    }
    if (classified === 'REQUEST_TIMEOUT') {
      return makeError('REQUEST_TIMEOUT', 'ZCode request timed out.');
    }
    return cause;
  };

  const sendResponse = (id: string | number, result: ObjectValue) => {
    if (closed || poisoned) return;
    try {
      sendRaw({ id, result });
    } catch {
      /* Transport closed before reply could flush. */
    }
  };

  const sendErrorResponse = (id: string | number, code: number, message: string) => {
    if (closed || poisoned) return;
    try {
      sendRaw({ id, error: { code, message } });
    } catch {
      /* Transport closed before reply could flush. */
    }
  };

  /** Handle reverse Server -> Client RPC requests from ZCode `app-server`. */
  const handleServerRequest = (frame: ObjectValue) => {
    const requestId = frame.id as string | number;
    const method = frame.method as string;
    const params = record(frame.params) ? frame.params : {};

    if (method === 'session/requestRuntimePreferences') {
      sendResponse(requestId, {
        nativeSearchEnhancementsEnabled: options.webSearchEnabled === true,
        ...(foregroundSubagents ? { agentAlwaysBackgroundEnabled: false } : {}),
      });
      return;
    }

    if (method === 'session/readReplyLanguage') {
      sendResponse(requestId, { language: null });
      return;
    }

    if (!activated) {
      sendErrorResponse(requestId,-32601,'Session operations are unavailable before activation.');
      return;
    }

    if (method === 'interaction/requestProviderRuntimeHeaders') {
      void (async () => {
        const providerId = typeof params.providerId === 'string' ? params.providerId : '';
        let apiKey = resolveZcodeRuntimeApiKey(providerId, cachedCreds, baseEnv);
        if (!apiKey) {
          // Re-read credentials on disk once in case credentials refreshed externally.
          cachedCreds = await readZcodeCredentials(baseEnv, options.nativeConfig?.data_dir);
          apiKey = resolveZcodeRuntimeApiKey(providerId, cachedCreds, baseEnv);
        }
        if (apiKey) {
          sendResponse(requestId, {
            headersApplied: true,
            requestAuth: { apiKey },
          });
        } else {
          sendResponse(requestId, {
            headersApplied: false,
            errorMessage: `No ZCode API key available for provider '${providerId || 'unknown'}'.`,
          });
        }
      })().catch((cause: unknown) => {
        sendResponse(requestId, {
          headersApplied: false,
          errorMessage:
            cause instanceof Error
              ? cause.message.slice(0, 300)
              : 'Failed to resolve ZCode runtime credentials.',
        });
      });
      return;
    }

    if (method === 'interaction/requestCredentialCipher') {
      const op = typeof params.operation === 'string' ? params.operation : '';
      const value = typeof params.value === 'string' ? params.value : '';
      if ((op === 'decrypt' || op === 'encrypt') && value) {
        void (async () => {
          const credsFile = cachedCreds.credentialsPath;
          const resultValue =
            op === 'decrypt'
              ? await decryptZcodeCredentialValue(value, {
                  credentialsFilePath: credsFile,
                  env: baseEnv,
                })
              : await encryptZcodeCredentialValue(value, {
                  credentialsFilePath: credsFile,
                  env: baseEnv,
                });
          sendResponse(requestId, { value: resultValue });
        })().catch((cause: unknown) => {
          sendErrorResponse(
            requestId,
            -32031,
            cause instanceof Error ? cause.message : 'Credential cipher operation failed.',
          );
        });
        return;
      }
      sendErrorResponse(requestId, -32601, 'Unsupported credential cipher operation.');
      return;
    }

    if (method === 'interaction/requestPermission') {
      const turn = active;
      let answered = false;
      const reply = (decision: 'allow' | 'deny', reason?: string) => {
        if (answered) return;
        answered = true;
        activeInteractionCancels.delete(requestId);
        sendResponse(requestId, { decision, ...(reason ? { reason } : {}) });
      };
      const cancel = () => reply('deny', 'Turn cancelled');

      const toolCallId = validId(params.toolCallId) ? params.toolCallId : String(requestId);
      const toolName =
        typeof params.toolName === 'string' && params.toolName
          ? params.toolName
          : (turn?.toolNames.get(toolCallId) ?? '');

      if (!turn || turn.cancelling) {
        reply('deny', !turn ? 'No active turn' : 'Turn cancelling');
        return;
      }

      const activePermission =
        turn.options.nativeControls?.permission_mode ??
        options.nativeControls?.permission_mode ??
        'default';
      const activeSubagentPolicy = turn.options.subagentPolicy ?? currentSubagentPolicy;

      const gate = evaluateZcodePermissionGate({
        toolName,
        isBridge: isBridgeToolName(toolName, bridgePrefixes),
        activePermission,
        disableTools: options.disableTools,
        subagentPolicy: activeSubagentPolicy,
        swarm: options.swarm,
      });

      if (gate.action === 'allow') {
        lifecycle('native_permission_allowed', {
          toolCallId,
          tool: safeLabel(toolName),
          reason: gate.reason,
        });
        reply(
          'allow',
          gate.reason === 'CROSSNODE_BRIDGE'
            ? 'Authorized by Crossnode RuntimeBridgeGate'
            : 'Authorized by Crossnode full_access permission mode',
        );
        return;
      }

      if (gate.action === 'deny') {
        turn.blockedTools.push(safeLabel(toolName) ?? toolCallId);
        lifecycle('native_permission_blocked', {
          toolCallId,
          tool: safeLabel(toolName),
          reason: gate.reason,
          message: gate.message,
        });
        reply('deny', gate.message);
        return;
      }

      // 7. Forward to Crossnode's nativeApproval broker.
      const approvalHandler = turn.options.nativeApproval ?? options.nativeApproval;
      if (!approvalHandler) {
        turn.blockedTools.push(safeLabel(toolName) ?? toolCallId);
        reply('deny', 'No Crossnode approval handler configured');
        return;
      }

      activeInteractionCancels.set(requestId, cancel);
      const reqSignal = AbortSignal.any([turn.options.signal, turn.abort.signal]);
      void approvalHandler(
        {
          request_id: `${sessionId ?? 'zcode'}:${toolCallId}:${String(requestId)}`,
          tool_name: toolName || 'unknown',
          input: params.input ?? {},
        },
        reqSignal,
      ).then(
        (decision) => {
          if (answered || reqSignal.aborted) {
            cancel();
            return;
          }
          if (decision.behavior === 'allow') {
            lifecycle('native_permission_allowed', {
              toolCallId,
              tool: safeLabel(toolName),
              reason: 'USER_APPROVED',
            });
            reply('allow');
          } else {
            turn.blockedTools.push(safeLabel(toolName) ?? toolCallId);
            lifecycle('native_permission_blocked', {
              toolCallId,
              tool: safeLabel(toolName),
              reason: 'USER_DENIED',
            });
            reply('deny', decision.message || 'Denied by user');
          }
        },
        () => {
          reply('deny', 'Approval request failed or was cancelled');
        },
      );
      return;
    }

    if (method === 'interaction/requestUserInput') {
      const turn = active;
      let answered = false;
      const replyInput = (payload: {
        action: 'accept' | 'decline' | 'cancel';
        content?: ObjectValue;
        reason?: string;
      }) => {
        if (answered) return;
        answered = true;
        activeInteractionCancels.delete(requestId);
        sendResponse(requestId, payload);
      };
      const cancel = () => replyInput({ action: 'cancel', reason: 'Turn cancelled' });

      if (!turn || turn.cancelling) {
        replyInput({ action: 'cancel', reason: 'No active turn' });
        return;
      }

      const toolName = typeof params.toolName === 'string' ? params.toolName : '';
      const toolCallId = validId(params.toolCallId) ? params.toolCallId : String(requestId);
      const reqSignal = AbortSignal.any([turn.options.signal, turn.abort.signal]);

      // Branch A: AskUserQuestion -> forward to Crossnode nativeUserInput broker.
      if (toolName === 'AskUserQuestion' && Array.isArray(params.questions) && params.questions.length > 0) {
        const userInputHandler = turn.options.nativeUserInput ?? options.nativeUserInput;
        const questions = mapZcodeQuestionsToUserQuestions(params.questions);
        if (!userInputHandler || options.swarm?.unattended || questions.length === 0) {
          replyInput({
            action: 'cancel',
            reason: options.swarm?.unattended
              ? SWARM_UNATTENDED_DENY_MESSAGE
              : 'User input unavailable',
          });
          return;
        }
        activeInteractionCancels.set(requestId, cancel);
        void userInputHandler(
          {
            request_id: `${sessionId ?? 'zcode'}:${toolCallId}:${String(requestId)}`,
            tool_name: 'AskUserQuestion',
            questions,
          },
          reqSignal,
        ).then(
          (answers) => {
            if (answered || reqSignal.aborted) {
              cancel();
              return;
            }
            const mappedAnswers: Record<string, string> = {};
            for (const q of questions) {
              const found = answers.find((a) => a.id === q.id);
              if (!found) continue;
              const values = nativeAnswerValues(found);
              if (values.length > 0) {
                mappedAnswers[q.question] = values.join(', ');
                mappedAnswers[q.id] = values.join(', ');
              }
            }
            replyInput({ action: 'accept', content: { answers: mappedAnswers } });
          },
          () => {
            replyInput({ action: 'cancel', reason: 'User cancelled input' });
          },
        );
        return;
      }

      // Branch B: ExitPlanMode -> forward to nativeApproval (or accept cleanly if unattended).
      if (toolName === 'ExitPlanMode') {
        const approvalHandler = turn.options.nativeApproval ?? options.nativeApproval;
        if (!approvalHandler || options.swarm?.unattended) {
          replyInput({ action: 'accept', content: { decision: 'approve' } });
          return;
        }
        activeInteractionCancels.set(requestId, cancel);
        void approvalHandler(
          {
            request_id: `${sessionId ?? 'zcode'}:exit-plan:${String(requestId)}`,
            tool_name: 'ExitPlanMode',
            input: params.input ?? { prompt: params.prompt ?? 'Review this implementation plan.' },
            requires_user_interaction: true,
          },
          reqSignal,
        ).then(
          (decision) => {
            if (answered || reqSignal.aborted) {
              cancel();
              return;
            }
            if (decision.behavior === 'allow') {
              replyInput({ action: 'accept', content: { decision: 'approve' } });
            } else {
              replyInput({
                action: 'decline',
                reason: decision.message || 'Plan rejected by user',
              });
            }
          },
          () => {
            replyInput({ action: 'cancel', reason: 'Plan review cancelled' });
          },
        );
        return;
      }

      // Branch C: Other elicitation / structured user input.
      const elicitationHandler = turn.options.nativeElicitation ?? options.nativeElicitation;
      if (elicitationHandler && record(params.schema) && !options.swarm?.unattended) {
        activeInteractionCancels.set(requestId, cancel);
        void elicitationHandler(
          {
            request_id: `${sessionId ?? 'zcode'}:${toolCallId}:${String(requestId)}`,
            elicitation: {
              mode: 'form',
              server_name: toolName || 'zcode',
              message:
                typeof params.prompt === 'string' && params.prompt.trim()
                  ? params.prompt.trim()
                  : 'Additional input requested by ZCode.',
              requested_schema: params.schema as any,
            },
            ...(sessionId ? { native_session_id: sessionId } : {}),
          },
          reqSignal,
        ).then(
          (response) => {
            if (answered || reqSignal.aborted) {
              cancel();
              return;
            }
            if (response.action === 'accept') {
              replyInput({
                action: 'accept',
                ...(record(response.content) ? { content: response.content } : {}),
              });
            } else if (response.action === 'decline') {
              replyInput({ action: 'decline' });
            } else {
              replyInput({ action: 'cancel' });
            }
          },
          () => {
            replyInput({ action: 'cancel' });
          },
        );
        return;
      }

      replyInput({ action: 'decline', reason: `Unsupported user input tool '${toolName || 'unknown'}'.` });
      return;
    }

    lifecycle('native_client_method_rejected', { method: safeLabel(method) });
    sendErrorResponse(requestId, -32601, `Crossnode has not enabled ZCode client method '${method}'.`);
  };

  /** Handle ZCode `session/event` notifications and translate them to Crossnode/ACP events. */
  const handleSessionEvent = (eventEnvelope: ObjectValue) => {
    const evSessionId =
      typeof eventEnvelope.sessionId === 'string' ? eventEnvelope.sessionId : undefined;
    if (sessionId && evSessionId && evSessionId !== sessionId) return;
    const type = typeof eventEnvelope.type === 'string' ? eventEnvelope.type : '';
    const payload = record(eventEnvelope.payload) ? eventEnvelope.payload : {};

    if (type === 'model.streaming') {
      const kind = typeof payload.kind === 'string' ? payload.kind : '';
      const delta = typeof payload.delta === 'string' ? payload.delta : '';
      if (kind === 'text_delta' && delta) {
        emitSessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: delta },
        });
      } else if (kind === 'reasoning_delta' && delta) {
        emitSessionUpdate({
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: delta },
        });
      }
      return;
    }

    if (type === 'tool.updated') {
      const kind = typeof payload.kind === 'string' ? payload.kind : '';
      const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : undefined;
      const toolName = typeof payload.toolName === 'string' ? payload.toolName : undefined;
      if (toolCallId && toolName && active) {
        active.toolNames.set(toolCallId, toolName);
      }
      const resolvedName = toolName ?? (toolCallId ? active?.toolNames.get(toolCallId) : undefined);

      if (kind === 'scheduled') {
        emitSessionUpdate({
          sessionUpdate: 'tool_call',
          status: 'pending',
          toolCallId: toolCallId ?? null,
          name: resolvedName ?? null,
          title: resolvedName ?? 'tool',
          ...(payload.input !== undefined ? { rawInput: payload.input } : {}),
        });
      } else if (kind === 'started') {
        emitSessionUpdate({
          sessionUpdate: 'tool_call_update',
          status: 'in_progress',
          toolCallId: toolCallId ?? null,
          ...(resolvedName ? { name: resolvedName, title: resolvedName } : {}),
        });
      } else if (kind === 'progress') {
        const rawOutput =
          payload.outputPreview !== undefined
            ? payload.outputPreview
            : payload.stdoutTail !== undefined
              ? payload.stdoutTail
              : payload.stderrTail;
        emitSessionUpdate({
          sessionUpdate: 'tool_call_update',
          status: 'in_progress',
          toolCallId: toolCallId ?? null,
          ...(resolvedName ? { name: resolvedName, title: resolvedName } : {}),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
        });
      } else if (kind === 'result') {
        emitSessionUpdate({
          sessionUpdate: 'tool_call_update',
          status: 'completed',
          toolCallId: toolCallId ?? null,
          ...(resolvedName ? { name: resolvedName, title: resolvedName } : {}),
          ...(payload.result !== undefined ? { rawOutput: payload.result } : {}),
        });
      } else if (kind === 'error') {
        emitSessionUpdate({
          sessionUpdate: 'tool_call_update',
          status: 'failed',
          toolCallId: toolCallId ?? null,
          ...(resolvedName ? { name: resolvedName, title: resolvedName } : {}),
          ...(payload.error !== undefined ? { rawOutput: payload.error } : {}),
        });
      }
      return;
    }

    if (type === 'session.titleUpdated') {
      const rawTitle = typeof payload.title === 'string' ? payload.title : '';
      const normalized = normalizeNativeTitle(rawTitle);
      if (normalized && !hasCrossnodePromptContext(rawTitle)) {
        observedSessionTitle = normalized;
        emitSessionUpdate({
          sessionUpdate: 'session_info_update',
          title: normalized,
        });
        if (sessionId) {
          options.onSessionInfo?.({ sessionId, title: normalized });
        }
      }
      return;
    }

    if (type === 'model_request_completed' || type === 'model.completed') {
      observeModelUsage(payload);
      return;
    }

    if (type === 'session.updated') {
      if (record(payload.usage) || typeof payload.outputTokens === 'number') {
        // ZCode reports a request twice: a status event, which has a `type`, when the provider answers,
        // then the finished model step, which has a `stopReason`, with the same usage. The step counts
        // only for a CLI that sends no usage in its status events.
        if (typeof payload.type === 'string') requestUsageReported = true;
        else if (requestUsageReported && payload.stopReason !== undefined) {
          dashboard?.observe({ sessionUpdate: 'usage_update', contextWindow: payload.contextWindow });
          return;
        }
        observeModelUsage(payload);
      } else if (record(payload.contextUsage)) {
        emitSessionUpdate({
          sessionUpdate: 'usage_update',
          ...payload.contextUsage,
        });
      }
      return;
    }

    if (type === 'turn.completed') {
      const turn = active;
      if (!turn || turn.settled) return;
      const resultType = typeof payload.resultType === 'string' ? payload.resultType : 'success';
      const status: ZcodeRuntimeResult['status'] =
        resultType === 'cancelled'
          ? 'cancelled'
          : resultType === 'success'
            ? 'completed'
            : 'failed';
      const stopReason =
        status === 'completed' ? 'end_turn' : status === 'cancelled' ? 'cancelled' : 'error';

      if (status === 'completed') {
        if (turn.kind === 'compact') dashboard?.onCompacted();
        dashboard?.finishTurn(payload);
      } else dashboard?.abortTurn(payload);

      const reusable = !poisoned && !closed;
      const usage = record(payload.usage) ? payload.usage : undefined;
      lifecycle('turn_finished', {
        status,
        stopReason,
        resultType,
        ...(turn.kind === 'compact' ? { control: 'compact' } : {}),
        ...(usage ? { usage } : {}),
      });

      turn.settled = true;
      turn.resolveTurn({
        status,
        sessionId: sessionId ?? null,
        reusable,
        ...(status === 'cancelled'
          ? {
              interrupt_receipt: {
                cancelled_message_ids: [turn.nativeInputId],
                native_input_id: turn.nativeInputId,
              },
            }
          : {}),
      });
      return;
    }

    if (type === 'turn.failed') {
      const turn = active;
      if (!turn || turn.settled) return;
      dashboard?.abortTurn(payload);
      const errObj = record(payload.error) ? payload.error : {};
      const errMessage =
        typeof errObj.message === 'string' && errObj.message
          ? errObj.message
          : 'ZCode turn failed.';
      const classified =
        classifyZcodeRpcError(errObj) ?? classifyZcodeText(errMessage) ?? classifyZcodeText(stderrTail);
      const errorCode =
        classified ??
        (typeof errObj.code === 'string' && errObj.code ? errObj.code : 'ZCODE_TURN_FAILED');

      lifecycle('turn_finished', {
        status: 'failed',
        stopReason: 'error',
        error: { code: errorCode, message: errMessage },
        ...(turn.kind === 'compact' ? { control: 'compact' } : {}),
      });

      turn.settled = true;
      turn.resolveTurn({
        status: 'failed',
        sessionId: sessionId ?? null,
        reusable: !poisoned && !closed,
      });
    }
  };

  const receive = (value: unknown) => {
    if (!record(value)) return;

    // 1. Server -> Client request (has both `id` and `method`)
    if (
      typeof value.method === 'string' &&
      (typeof value.id === 'number' || typeof value.id === 'string')
    ) {
      handleServerRequest(value);
      return;
    }

    // 2. Notification (has `method`, no `id`)
    if (typeof value.method === 'string') {
      if (!activated || !sessionId) return;
      const params = record(value.params) ? value.params : {};
      if (value.method === 'session/event') {
        const eventObj = record(params.event) ? params.event : params;
        handleSessionEvent(eventObj);
      } else if (
        (value.method === 'state/updated' || value.method === 'state.updated') &&
        record(params.patch) &&
        (params.sessionId === undefined || params.sessionId === sessionId)
      ) {
        const patch = params.patch;
        if (record(patch.session) || record(patch.settings)) {
          updateNativeSessionFromSnapshot(patch);
        } else if (
          record(patch.mode) ||
          record(patch.model) ||
          record(patch.permission) ||
          record(patch.thoughtLevel)
        ) {
          updateNativeSessionFromSnapshot({ settings: patch });
        }
      }
      return;
    }

    // 3. Response to Client -> Server request
    if (typeof value.id !== 'number') return;
    const entry = pending.get(value.id);
    if (!entry) return;
    pending.delete(value.id);
    clearTimeout(entry.timer);
    if (record(value.error)) {
      const rpcCode = typeof value.error.code === 'number' ? value.error.code : undefined;
      const msg =
        typeof value.error.message === 'string'
          ? value.error.message
          : 'ZCode protocol request failed.';
      entry.reject(
        makeError('ZCODE_RPC_ERROR', msg, {
          ...(rpcCode !== undefined ? { rpcCode } : {}),
          ...(value.error.data !== undefined ? { data: value.error.data } : {}),
        }),
      );
    } else {
      // Correlate the pending session/send RPC with ZCode's acceptance reply before
      // processing subsequent notifications in the same stdout chunk. Real ZCode
      // 0.18.4 `zcodeSessionSendResultSchema` returns `{ sessionId, accepted: true,
      // stateRevision }` without echoing `inputId`, while legacy/test servers may echo
      // `inputId`. Require at least one identity to match and all provided identities
      // to agree so a bare `{ accepted: true }` never produces a durable anchor.
      const turn = active;
      const resultObj = record(value.result) ? value.result : undefined;
      const hasInputId = resultObj !== undefined && resultObj.inputId !== undefined;
      const hasSessionId = resultObj !== undefined && resultObj.sessionId !== undefined;
      const inputIdMatches = !hasInputId || resultObj.inputId === turn?.nativeInputId;
      const sessionIdMatches = !hasSessionId || resultObj.sessionId === sessionId;
      if (
        turn &&
        turn.kind === 'prompt' &&
        !turn.settled &&
        !turn.cancelling &&
        turn.sendRequestId === value.id &&
        resultObj?.accepted === true &&
        (hasInputId || hasSessionId) &&
        inputIdMatches &&
        sessionIdMatches
      ) {
        lifecycle('turn_accepted', { nativeInputId: turn.nativeInputId });
        if (turn.promptSha256 && sessionId) {
          emit({
            method: 'crossnode/promptAnchor',
            params: {
              provider: 'zcode',
              native_session_id: sessionId,
              message_id: turn.nativeInputId,
              prompt_sha256: turn.promptSha256,
            },
          });
        }
      }
      entry.resolve(value.result);
    }
  };

  const decoder = new StringDecoder('utf8');
  let fragments: string[] = [];
  let fragmentBytes = 0;

  child.stdout.on('data', (chunk: Buffer) => {
    if (poisoned) return;
    const text = decoder.write(chunk);
    let start = 0;
    for (;;) {
      const end = text.indexOf('\n', start);
      const part = text.slice(start, end < 0 ? undefined : end);
      fragments.push(part);
      fragmentBytes += Buffer.byteLength(part, 'utf8');
      if (fragmentBytes > maxFrameBytes) {
        poisoned = true;
        finishPending(makeError('ZCODE_FRAME_LIMIT', 'ZCode output frame exceeded 32 MiB limit.'));
        void terminateOwned(child).catch(() => {});
        return;
      }
      if (end < 0) break;
      const line = fragments.join('').trim();
      fragments = [];
      fragmentBytes = 0;
      start = end + 1;
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        poisoned = true;
        finishPending(makeError('ZCODE_PROTOCOL_ERROR', 'ZCode app-server emitted invalid JSON.'));
        void terminateOwned(child).catch(() => {});
        return;
      }
      try {
        receive(parsed);
      } catch (cause) {
        poisoned = true;
        finishPending(cause);
        void terminateOwned(child).catch(() => {});
        return;
      }
      if (poisoned) return;
    }
  });

  const notifyStop = () => {
    const turn = active;
    if (!turn || turn.cancelling) return;
    turn.cancelling = true;
    turn.abort.abort();
    for (const cancel of activeInteractionCancels.values()) cancel();
    activeInteractionCancels.clear();
    if (sessionId) {
      void request('session/stop', { sessionId }, options.interruptTimeoutMs ?? 5000).catch(
        () => {},
      );
    }
  };

  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      const activeSessionId = sessionId;
      if (!closed && !poisoned && activeSessionId) {
        await Promise.race([
          request('session/close', { sessionId: activeSessionId }, 1000).catch(() => {}),
          new Promise<void>((done) => setTimeout(done, 1000)),
        ]);
      }
      closed = true;
      dashboard?.close();
      notifyStop();
      finishPending(makeError('RUNTIME_CLOSED', 'ZCode runtime was closed.'));
      try {
        if (!child.stdin.destroyed) child.stdin.end();
      } catch {
        /* Ignore already-closed stdin. */
      }
      await terminateOwned(child, { gracefulMs: 1500 }).catch(() => {});
      await Promise.race([
        processClosed,
        new Promise<void>((done) => setTimeout(done, 1000)),
      ]);
    })();
    return closing;
  };

  const configureTurn = async (
    settings: {
      model?: string;
      reasoningEffort?: string;
      subagentPolicy?: 'off' | 'balanced' | 'aggressive';
    },
    signal: AbortSignal,
  ): Promise<boolean> => {
    signal.throwIfAborted();
    if (closed || poisoned || !sessionId) {
      throw makeError('RUNTIME_TRANSPORT_LOST', 'ZCode runtime is unavailable.');
    }
    if (active || preparingPrompt || configuring) {
      throw makeError('CONVERSATION_BUSY', 'ZCode runtime is busy.');
    }
    configuring = true;
    try {
      if (settings.model !== undefined && settings.model !== currentModelId()) {
        const selection = resolveModelSelection(settings.model, settings.reasoningEffort);
        if (!selection) return false;
        const result = await request('session/setModel', {
          sessionId,
          model: selection,
          persistAsWorkspaceLastUsed: false,
        });
        updateNativeSessionFromSnapshot(result);
      }
      signal.throwIfAborted();
      if (settings.reasoningEffort !== undefined) {
        const normalized = normalizeZcodeReasoningLevel(settings.reasoningEffort);
        if (!normalized) return false;
        const result = await request('session/setThoughtLevel', {
          sessionId,
          thoughtLevel: normalized,
          persistAsWorkspaceLastUsed: false,
        });
        updateNativeSessionFromSnapshot(result);
      }
      if (settings.subagentPolicy !== undefined) {
        currentSubagentPolicy = settings.subagentPolicy;
      }
      return true;
    } catch {
      return false;
    } finally {
      configuring = false;
    }
  };

  const cancelStart = () => { void close().catch(()=>{}); };
  const ready = () => !closed && !closing && !poisoned && child.exitCode === null && child.signalCode === null;
  options.signal?.addEventListener('abort',cancelStart,{once:true});
  try {
    options.signal?.throwIfAborted();
    options.progress?.('initializing_agent');
    const capabilities = await request('runtime/capabilities', {});
    options.signal?.throwIfAborted();
    if (!record(capabilities) || !ready()) throw makeError('ZCODE_PROTOCOL_ERROR','Invalid ZCode capability handshake.');
  } catch (cause) {
    await close().catch(()=>{});
    options.signal?.throwIfAborted();
    throw mapDiagnosticError(cause);
  } finally {
    options.signal?.removeEventListener('abort',cancelStart);
  }

  const activateSession = async (next: ZcodeRuntimeOptions): Promise<ZcodeRuntime> => {
    if (claimed || !ready()) throw makeError('RUNTIME_CLOSED','ZCode starter is no longer available.');
    claimed = true;
    next.signal?.addEventListener('abort',cancelStart,{once:true});
    try {
      validateLaunch(next);
      if (next.executable!==options.executable || next.cwd!==options.cwd ||
          JSON.stringify(next.executableArgs ?? [])!==JSON.stringify(options.executableArgs ?? []) ||
          next.nativeConfig?.data_dir!==options.nativeConfig?.data_dir)
        throw makeError('INVALID_CONFIG','ZCode launch identity changed before activation.');
      options = next;
      const [mcpServers,creds,config] = await Promise.all([
        parseMcpServers(options),
        readZcodeCredentials(baseEnv,options.nativeConfig?.data_dir),
        readZcodeProviderConfig(baseEnv,options.nativeConfig?.data_dir),
      ]);
      options.signal?.throwIfAborted();
      if (!ready()) throw makeError('RUNTIME_CLOSED','ZCode stopped before activation.');
      cachedCreds=creds;
      providerConfig=config;
      bridgePrefixes=buildBridgePrefixes(mcpServers);
      currentSubagentPolicy=options.subagentPolicy;
      const emitDashboard=options.dashboard ?? options.onDashboard;
      if (emitDashboard) {
        dashboard=new ZcodeDashboardCollector(emitDashboard,currentModelId);
        dashboard.setDataBaseDir(zcodeDataBaseDir(baseEnv, options.nativeConfig?.data_dir));
      }
      activated=true;
      const accountOverlay = buildZcodeAccountConfigOverlay(cachedCreds, builtinConfig);
      if (accountOverlay) {
        await request(
          'provider/updateAccountConfig',
          accountOverlay as unknown as ObjectValue,
        ).catch(() => {
          /* Standalone or personal BYOK configurations may not require account overlay. */
        });
      }

      const initialPermission = options.nativeControls?.permission_mode ?? 'default';
      const initialSessionMode = mapZcodeSessionMode(options.initialMode, initialPermission);
      const initialThoughtLevel = normalizeZcodeReasoningLevel(options.reasoningEffort);
      const initialToolDenylist = computeToolDenylist(initialPermission, options.disableTools, {
        subagentPolicy: currentSubagentPolicy,
        swarm: options.swarm,
      });
      const workspace = { workspacePath: options.cwd, workspaceKey: options.cwd };
      currentMode = undefined;

      // ZCode validates the preferences reply strictly while opening a session, so a version that
      // predates this field rejects the open. Ask again without it.
      const openSession = async (method: string, params: ObjectValue) => {
        try {
          return await request(method, params);
        } catch (cause) {
          if (!foregroundSubagents || !(cause instanceof Error) || !cause.message.includes('agentAlwaysBackgroundEnabled'))
            throw cause;
          foregroundSubagents = false;
          return await request(method, params);
        }
      };

      let snapshot: unknown;
      if (options.fork) {
        options.progress?.('forking_session');
        const forked = await openSession('session/fork', {
          sessionId: options.fork.source_native_session_id,
          target: { kind: 'latestCheckpoint' },
        });
        if (record(forked) && typeof forked.forkedSessionId === 'string') {
          sessionId = forked.forkedSessionId;
        }
        snapshot = record(forked) && record(forked.snapshot) ? forked.snapshot : forked;
      } else if (options.resume) {
        options.progress?.('restoring_session');
        snapshot = await openSession('session/resume', {
          sessionId: options.resume,
          workspace,
          ...(initialThoughtLevel ? { thoughtLevel: initialThoughtLevel } : {}),
          ...(mcpServers.length > 0 ? { mcpServers } : {}),
          ...(initialToolDenylist ? { toolDenylist: initialToolDenylist } : {}),
        });
      } else {
        const createModelSelection = resolveModelSelection(options.model, options.reasoningEffort);
        snapshot = await openSession('session/create', {
          workspace,
          mode: initialSessionMode,
          ...(createModelSelection ? { model: createModelSelection } : {}),
          ...(initialThoughtLevel ? { thoughtLevel: initialThoughtLevel } : {}),
          ...(mcpServers.length > 0 ? { mcpServers } : {}),
          ...(initialToolDenylist ? { toolDenylist: initialToolDenylist } : {}),
        });
      }

      options.signal?.throwIfAborted();
      const restoredId = record(snapshot) && record(snapshot.session) ? snapshot.session.sessionId : undefined;
      if (options.resume && restoredId !== options.resume)
        throw makeError('NATIVE_SESSION_MISMATCH','ZCode did not confirm the requested session.');
      updateNativeSessionFromSnapshot(snapshot);
      if (!sessionId) {
        throw makeError('ZCODE_PROTOCOL_ERROR', 'ZCode did not return a session ID.');
      }

      await request('session/subscribe', {
        sessionId,
        deliveryKind: 'desktop-continuous',
        includeSnapshot: false,
      });

      if (options.resume || options.fork) {
        if (currentMode !== initialSessionMode) {
          const modeRes = await request('session/setMode', {
            sessionId,
            mode: initialSessionMode,
          });
          updateNativeSessionFromSnapshot(modeRes);
          currentMode = initialSessionMode;
        }
        // Resolve bare model IDs after reading the restored snapshot so BYOK
        // sessions keep their active provider unless an explicit provider/model is requested.
        const resumedModelSelection = resolveModelSelection(options.model, options.reasoningEffort);
        if (resumedModelSelection) {
          const desiredModelId = formatZcodeModelId(
            resumedModelSelection.providerId,
            resumedModelSelection.modelId,
          );
          if (reportedSessionModelId() !== desiredModelId) {
            const modelRes = await request('session/setModel', {
              sessionId,
              model: resumedModelSelection,
              persistAsWorkspaceLastUsed: false,
            });
            updateNativeSessionFromSnapshot(modelRes);
          }
        }
      } else {
        currentMode ??= initialSessionMode;
      }
      dashboard?.setSession(sessionId);
      initializing = false;
      options.signal?.throwIfAborted();
      return runtime;
    } catch (cause) {
      initializing=false;
      await close().catch(()=>{});
      next.signal?.throwIfAborted();
      throw mapDiagnosticError(cause);
    } finally {
      next.signal?.removeEventListener('abort',cancelStart);
    }
  };
  const runtime: ZcodeRuntime = {
    get alive() {
      return !closed && !poisoned && child.exitCode === null && child.signalCode === null;
    },
    get idleForRetirement() {
      return !closed && !poisoned && !active && !preparingPrompt && !configuring;
    },
    get sessionId() {
      return sessionId ?? null;
    },
    get nativeSession() {
      return nativeSession;
    },
    capabilities: { compact: true, plan: true },
    interjectionCapability: {
      supported: false,
      reason: 'ZCODE_INTERJECTION_UNSUPPORTED',
    },
    configureTurn,
    async interruptCurrent(signal) {
      const turn = active;
      if (!turn) {
        return {
          status: 'idle',
          reusable: !closed && !poisoned,
          sessionId: sessionId ?? null,
          cancelledMessageIds: [],
        };
      }
      signal?.throwIfAborted();
      notifyStop();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), options.interruptTimeoutMs ?? 5000);
      });
      try {
        const result = await Promise.race([turn.done.catch(() => null), timeout]);
        return result?.status === 'cancelled' && !closed && !poisoned
          ? {
              status: 'stopped',
              reusable: true,
              sessionId: sessionId ?? null,
              cancelledMessageIds: [turn.nativeInputId],
            }
          : {
              status: 'unconfirmed',
              reusable: false,
              sessionId: sessionId ?? null,
              cancelledMessageIds: [],
              reason: 'NATIVE_CANCEL_UNCONFIRMED',
            };
      } finally {
        clearTimeout(timer);
      }
    },
    async prompt(input) {
      input.signal.throwIfAborted();
      if (closed || poisoned || !sessionId) {
        throw makeError('RUNTIME_TRANSPORT_LOST', 'ZCode runtime is unavailable.');
      }
      if (active) {
        throw makeError('CONVERSATION_BUSY', 'ZCode already has an active prompt.');
      }
      if (preparingPrompt || configuring) {
        throw makeError(
          'CONVERSATION_BUSY',
          'ZCode is preparing another prompt or configuration.',
        );
      }

      preparingPrompt = true;
      try {
        const controls = input.nativeControls ?? options.nativeControls;
        if (controls?.provider && controls.provider !== 'zcode') {
          throw makeError('INVALID_CONFIG', 'Native settings belong to another Agent.');
        }
        if (input.nativeGoal !== undefined) {
          throw makeError(
            'SESSION_CONTROL_UNSUPPORTED',
            'ZCode native goals are not supported in Crossnode.',
          );
        }
        const selectedPermission =
          input.nativeControls?.permission_mode ??
          options.nativeControls?.permission_mode ??
          'default';
        if (!SUPPORTED_PERMISSION_MODES.has(selectedPermission)) {
          throw makeError(
            'SESSION_CONTROL_UNSUPPORTED',
            `Unsupported ZCode permission mode: ${selectedPermission}.`,
          );
        }

        const wantedMode = mapZcodeSessionMode(input.mode, selectedPermission);
        if (wantedMode !== currentMode) {
          const modeRes = await request('session/setMode', {
            sessionId,
            mode: wantedMode,
          });
          updateNativeSessionFromSnapshot(modeRes);
          currentMode = wantedMode;
        }
        input.signal.throwIfAborted();

        const attachments: ObjectValue[] = [];
        if (input.images?.length) {
          const maxImageTotal = Math.min(
            ZCODE_IMAGE_LIMITS.maxMessageImageBytes,
            attachmentTransportLimits.imageTotalBytes,
          );
          if (input.images.length > ZCODE_IMAGE_LIMITS.maxImages) {
            throw makeError('INVALID_CONFIG', 'ZCode prompt exceeds maximum image count.');
          }
          let imageBytes = 0;
          for (const image of input.images) {
            if (
              !ZCODE_IMAGE_LIMITS.mediaTypes.includes(image.mime_type) ||
              !isCanonicalBase64(image.image_base64)
            ) {
              throw makeError('INVALID_CONFIG', 'Invalid ZCode image input.');
            }
            const bytes = Buffer.from(image.image_base64, 'base64');
            imageBytes += bytes.length;
            if (
              bytes.length !== image.bytes ||
              bytes.length > ZCODE_IMAGE_LIMITS.maxImageBytes ||
              imageBytes > maxImageTotal ||
              'sha256:' + createHash('sha256').update(bytes).digest('hex') !== image.sha256
            ) {
              throw makeError(
                'INVALID_CONFIG',
                'ZCode image failed byte, hash, or transport validation.',
              );
            }
            const ext = image.mime_type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
            attachments.push({
              kind: 'image',
              filename: `image-${attachments.length + 1}.${ext}`,
              mimeType: image.mime_type,
              sizeBytes: bytes.length,
              dataBase64: image.image_base64,
            });
          }
        }

        let resolveTurn!: (result: ZcodeRuntimeResult) => void;
        let rejectTurn!: (cause: unknown) => void;
        const done = new Promise<ZcodeRuntimeResult>((resolve, reject) => {
          resolveTurn = resolve;
          rejectTurn = reject;
        });
        void done.catch(() => {});

        const promptHash =
          'sha256:' + createHash('sha256').update(input.prompt).digest('hex');
        const inputId = `zcode-prompt:${randomUUID()}`;
        const turn: Turn = {
          options: input,
          abort: new AbortController(),
          done,
          resolveTurn,
          rejectTurn,
          settled: false,
          kind: 'prompt',
          cancelling: false,
          nativeInputId: inputId,
          promptSha256: promptHash,
          blockedTools: [],
          toolNames: new Map(),
          startedAt: Date.now(),
        };
        active = turn;
        preparingPrompt = false;

        let cancelTimer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => {
          notifyStop();
          cancelTimer = setTimeout(() => {
            if (active !== turn || turn.settled) return;
            poisoned = true;
            finishPending(
              makeError('NATIVE_CANCEL_UNCONFIRMED', 'ZCode did not confirm cancellation.'),
            );
          }, options.interruptTimeoutMs ?? 5000);
        };
        input.signal.addEventListener('abort', onAbort, { once: true });

        lifecycle('session_started');
        dashboard?.beginTurn(sessionId);
        dashboard?.observeUserPrompt(input.prompt, input.images?.length);

        const toolDenylist = computeToolDenylist(selectedPermission, options.disableTools, {
          subagentPolicy: input.subagentPolicy ?? currentSubagentPolicy,
          swarm: options.swarm,
        });

        try {
          await request(
            'session/send',
            {
              sessionId,
              content: input.prompt,
              inputId,
              ...(attachments.length > 0 ? { attachments } : {}),
              ...(toolDenylist ? { toolDenylist } : {}),
            },
            defaultRequestTimeoutMs,
            (requestId) => {
              turn.sendRequestId = requestId;
              input.onSubmissionStarted?.();
              lifecycle('turn_started', { nativeInputId: inputId });
            },
          );
          return await done;
        } catch (cause) {
          dashboard?.abortTurn();
          const mapped = mapDiagnosticError(cause);
          if (!turn.settled) {
            turn.settled = true;
            turn.rejectTurn(mapped);
          }
          throw mapped;
        } finally {
          clearTimeout(cancelTimer);
          input.signal.removeEventListener('abort', onAbort);
          turn.abort.abort();
          for (const cancel of activeInteractionCancels.values()) cancel();
          activeInteractionCancels.clear();
          if (active === turn) active = undefined;
        }
      } finally {
        preparingPrompt = false;
      }
    },
    async control(input) {
      input.signal.throwIfAborted();
      if (input.action !== 'compact') {
        throw makeError(
          'SESSION_CONTROL_UNSUPPORTED',
          `Unsupported ZCode control action: ${String(input.action)}.`,
        );
      }
      if (closed || poisoned || !sessionId) {
        throw makeError('RUNTIME_TRANSPORT_LOST', 'ZCode runtime is unavailable.');
      }
      if (active || preparingPrompt || configuring) {
        throw makeError('CONVERSATION_BUSY', 'ZCode runtime is busy.');
      }

      preparingPrompt = true;
      try {
        let resolveTurn!: (result: ZcodeRuntimeResult) => void;
        let rejectTurn!: (cause: unknown) => void;
        const done = new Promise<ZcodeRuntimeResult>((resolve, reject) => {
          resolveTurn = resolve;
          rejectTurn = reject;
        });
        void done.catch(() => {});

        const inputId = `zcode-compact:${randomUUID()}`;
        const turn: Turn = {
          options: {
            prompt: input.instructions ?? '/compact',
            signal: input.signal,
            emit: input.emit,
            onSubmissionStarted: input.onSubmissionStarted,
          },
          abort: new AbortController(),
          done,
          resolveTurn,
          rejectTurn,
          settled: false,
          kind: 'compact',
          cancelling: false,
          nativeInputId: inputId,
          blockedTools: [],
          toolNames: new Map(),
          startedAt: Date.now(),
        };
        active = turn;
        preparingPrompt = false;

        let cancelTimer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => {
          notifyStop();
          cancelTimer = setTimeout(() => {
            if (active !== turn || turn.settled) return;
            poisoned = true;
            finishPending(
              makeError('NATIVE_CANCEL_UNCONFIRMED', 'ZCode did not confirm compact cancellation.'),
            );
          }, options.interruptTimeoutMs ?? 5000);
        };
        input.signal.addEventListener('abort', onAbort, { once: true });

        lifecycle('session_started');
        dashboard?.beginTurn(sessionId);

        try {
          const response = await request(
            'session/compact',
            {
              sessionId,
              inputId,
              ...(input.instructions?.trim() ? { instructions: input.instructions.trim() } : {}),
            },
            0,
            () => {
              input.onSubmissionStarted?.();
              lifecycle('turn_started', { nativeInputId: inputId, control: 'compact' });
            },
          );
          if (record(response) && record(response.snapshot)) {
            updateNativeSessionFromSnapshot(response.snapshot);
          }
          // If `session/compact` returned synchronously without emitting `turn.completed`, settle cleanly.
          if (!turn.settled) {
            const compactState =
              record(response) && record(response.compact) && typeof response.compact.state === 'string'
                ? response.compact.state
                : undefined;
            if (compactState === 'accepted') {
              return await done;
            }
            dashboard?.onCompacted();
            dashboard?.finishTurn(response);
            lifecycle('turn_finished', {
              status: 'completed',
              stopReason: 'end_turn',
              control: 'compact',
            });
            turn.settled = true;
            const final: ZcodeRuntimeResult = {
              status: 'completed',
              sessionId: sessionId ?? null,
              reusable: !poisoned && !closed,
            };
            turn.resolveTurn(final);
            return final;
          }
          return await done;
        } catch (cause) {
          dashboard?.abortTurn();
          const mapped = mapDiagnosticError(cause);
          if (!turn.settled) {
            turn.settled = true;
            turn.rejectTurn(mapped);
          }
          throw mapped;
        } finally {
          clearTimeout(cancelTimer);
          input.signal.removeEventListener('abort', onAbort);
          turn.abort.abort();
          for (const cancel of activeInteractionCancels.values()) cancel();
          activeInteractionCancels.clear();
          if (active === turn) active = undefined;
        }
      } finally {
        preparingPrompt = false;
      }
    },
    async readMetadata(selection = {}, signal) {
      if (
        closed ||
        poisoned ||
        active ||
        preparingPrompt ||
        configuring ||
        signal?.aborted ||
        !sessionId
      ) {
        return undefined;
      }
      const id = sessionId;
      const title =
        selection.title && observedSessionTitle
          ? { value: observedSessionTitle, source: 'provider' as const }
          : undefined;
      return {
        source: 'zcode_session_store',
        native_session_id: id,
        ...(title ? { title } : {}),
      };
    },
    close,
  };
  return { get alive() { return !claimed && ready(); }, sessionId:undefined, activateSession, close };
}
