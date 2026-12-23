import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DashboardUpdate } from '../../contracts/src/dashboard.ts';
import type { UserQuestion } from '../../contracts/src/user-input.ts';
import { PiDashboardCollector } from './dashboard-pi.ts';
import type { AgentImageInput } from './image-input.ts';
import { attachmentTransportLimits, isCanonicalBase64, rasterMediaTypes } from './image-input.ts';
import type { NativeApprovalHandler } from './native-controls.ts';
import type { NativeElicitationHandler } from './native-elicitation.ts';
import type { NativeForkSpec } from './native-fork.ts';
import {
  awaitInterjectionReceipt,
  rejectedInterjection,
  type NativeInterjectionCapability,
  type NativeInterjectionInput,
  type NativeInterjectionResult,
} from './native-interjection.ts';
import { NativeLineBuffer } from './native-line-buffer.ts';
import { hasCrossnodePromptContext, normalizeNativeTitle } from './native-title.ts';
import {
  buildEmbeddedRedirectReasonMap,
  formatNativeToolRedirectMessage,
} from './native-tool-redirects.ts';
import type { NativeUserDialogHandler } from './native-user-dialog.ts';
import { nativeAnswerValues, type NativeUserInputHandler } from './native-user-input.ts';
import { terminateOwned } from './owned-process.ts';
import { classifyPiRpcError, classifyPiText } from './pi-diagnostics.ts';
import {
  piAgentDirectory,
  resolvePiLaunchExecutable,
  resolvePiProxyEnv,
  type PiLaunchExecutable,
} from './pi-launch.ts';
export { piAgentDirectory, resolvePiLaunchExecutable, type PiLaunchExecutable };
import {
  formatPiModelId,
  normalizePiThinkingLevel,
  parsePiModelId,
} from './pi-model-catalog.ts';
import { SUBAGENT_POLICY_OFF_DENY_REASON } from './subagent-policy.ts';
import {
  SWARM_UNATTENDED_DENY_MESSAGE,
  isNativeInteractivePromptTool,
  isNativeSubagentTool,
  isNativeSwarmOrchestrationTool,
  resolveEffectiveSubagentPolicy,
  type SwarmRuntimeControls,
} from './swarm-controls.ts';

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
  /^--(?:approve|no-approve|no-extensions|no-mcp|no-builtin-tools|no-tools|tools|exclude-tools|mode|extension|agent-dir|session-dir|session|no-session|yolo|dangerously-skip-permissions)(?:=|$)/i;
const DEFAULT_MAX_FRAME_BYTES = 32 * 1024 * 1024;
const STDERR_DIAGNOSTIC_LIMIT = 16 * 1024;
const SUPPORTED_PERMISSION_MODES = new Set([
  'read_only',
  'default',
  'ask',
  'plan',
  'auto',
  'full_access',
]);
const PI_IMAGE_LIMITS = {
  maxImages: 20,
  maxImageBytes: 20 * 1024 * 1024,
  maxMessageImageBytes: 100 * 1024 * 1024,
  mediaTypes: rasterMediaTypes as readonly string[],
};

export interface PiNativeConfig {
  kind: 'pi';
  agent_dir?: string;
  session_dir?: string;
}

export interface PiNativeMetadata {
  source: 'pi_session_store';
  native_session_id: string;
  title?: { value: string; source: 'provider' };
}

export type PiMcpServerConfig =
  | {
      name: string;
      command: string;
      args: string[];
      env?: Record<string, string>;
      cwd?: string;
      exposure: 'direct';
    }
  | {
      name: string;
      type: 'streamable-http';
      url: string;
      headers?: Record<string, string>;
      exposure: 'direct';
    };

export interface PiRuntimeOptions {
  executable: string;
  executableArgs?: string[];
  cwd: string;
  imageOutputDir?: string;
  env?: NodeJS.ProcessEnv;
  mcpConfig?: string;
  mcpServers?: PiMcpServerConfig[];
  resume?: string;
  fork?: NativeForkSpec;
  initialMode?: 'default' | 'plan';
  model?: string;
  reasoningEffort?: string;
  subagentPolicy?: 'off' | 'balanced' | 'aggressive';
  swarm?: SwarmRuntimeControls;
  nativeControls?: { permission_mode?: string; provider?: string };
  nativeConfig?: PiNativeConfig;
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

export interface PiRuntimePrompt {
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

export interface PiRuntimeControl {
  action: 'compact';
  instructions?: string;
  signal: AbortSignal;
  emit: (event: ObjectValue) => void;
  onSubmissionStarted?: () => void;
}

export interface PiRuntimeResult {
  status: 'completed' | 'cancelled' | 'failed' | 'unverified';
  sessionId: string | null;
  reusable: boolean;
  interrupt_receipt?: { cancelled_message_ids: string[]; native_input_id: string };
}

export interface PiRuntime {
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
  interject(input: NativeInterjectionInput): Promise<NativeInterjectionResult>;
  interruptCurrent(signal?: AbortSignal): Promise<{
    status: 'stopped' | 'unconfirmed' | 'unsupported' | 'idle';
    reusable: boolean;
    sessionId: string | null;
    cancelledMessageIds: string[];
    reason?: string;
  }>;
  prompt(input: PiRuntimePrompt): Promise<PiRuntimeResult>;
  control(input: PiRuntimeControl): Promise<PiRuntimeResult>;
  readMetadata(
    options?: { title?: boolean },
    signal?: AbortSignal,
  ): Promise<PiNativeMetadata | undefined>;
  close(): Promise<void>;
}

/** Convert Crossnode `mcpConfig` file into Pi `registerMcpServer` configs (`exposure: 'direct'`). */
async function parseMcpServers(options: PiRuntimeOptions): Promise<PiMcpServerConfig[]> {
  if (options.mcpServers) return options.mcpServers;
  if (!options.mcpConfig) return [];
  const value: unknown = JSON.parse(await fs.readFile(options.mcpConfig, 'utf8'));
  if (!record(value) || !record(value.mcpServers)) {
    throw makeError('INVALID_CONFIG', 'Invalid Pi MCP configuration.');
  }
  const out: PiMcpServerConfig[] = [];
  for (const [name, server] of Object.entries(value.mcpServers)) {
    if (!record(server)) {
      throw makeError('INVALID_CONFIG', `Invalid MCP server configuration for '${name}'.`);
    }
    if (typeof server.url === 'string' && server.url.trim()) {
      if (server.type === 'sse') {
        throw makeError(
          'INVALID_CONFIG',
          `Pi does not support legacy SSE MCP transport for '${name}'; use streamable HTTP or stdio.`,
        );
      }
      const headers: Record<string, string> = {};
      if (record(server.headers)) {
        for (const [hName, hVal] of Object.entries(server.headers)) {
          if (typeof hVal === 'string') headers[hName] = hVal;
        }
      }
      out.push({
        name,
        type: 'streamable-http',
        url: server.url.trim(),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        exposure: 'direct',
      });
      continue;
    }
    if (
      !validId(server.command) ||
      !Array.isArray(server.args) ||
      !server.args.every((item) => typeof item === 'string') ||
      (server.env !== undefined &&
        (!record(server.env) ||
          !Object.values(server.env).every((item) => typeof item === 'string')))
    ) {
      throw makeError(
        'INVALID_CONFIG',
        'Pi requires a valid stdio or streamable HTTP MCP server configuration.',
      );
    }
    const envMap: Record<string, string> = {};
    if (record(server.env)) {
      for (const [k, v] of Object.entries(server.env)) {
        if (typeof v === 'string') envMap[k] = v;
      }
    }
    out.push({
      name,
      command: server.command,
      args: server.args as string[],
      ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
      ...(typeof server.cwd === 'string' && server.cwd.trim() ? { cwd: server.cwd.trim() } : {}),
      exposure: 'direct',
    });
  }
  return out;
}

function buildBridgePrefixes(mcpServers: PiMcpServerConfig[]): string[] {
  const prefixes = new Set<string>();
  for (const server of mcpServers) {
    const raw = server.name;
    const sanitized = raw.replace(/[^A-Za-z0-9_]/g, '_');
    if (sanitized) prefixes.add(`mcp__${sanitized}__`);
    if (raw && raw !== sanitized) prefixes.add(`mcp__${raw}__`);
  }
  return [...prefixes];
}

export interface PiPermissionGateInput {
  toolName: string | null | undefined;
  isBridge: boolean;
  activePermission: string;
  disableTools?: boolean;
  subagentPolicy?: 'off' | 'balanced' | 'aggressive' | null;
  swarm?: SwarmRuntimeControls;
}

export type PiPermissionGateDecision =
  | { action: 'allow'; reason: 'CROSSNODE_BRIDGE' | 'FULL_ACCESS' }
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
 * Pure 7-step Crossnode permission gate for Pi native tools, matching MiniMax/Grok/ZCode order:
 * 1. Crossnode bridge MCP tools -> allow
 * 2. disableTools / read_only / crossnode_read_only -> deny with MCP redirect hint
 * 3. Swarm mode native orchestration / worktree / schedule tools -> deny
 * 4. effective subagentPolicy === 'off' native subagent tools -> deny
 * 5. Swarm unattended interactive prompt tools -> deny
 * 6. full_access -> allow
 * 7. default / ask / plan / auto -> delegate
 */
export function evaluatePiPermissionGate(input: PiPermissionGateInput): PiPermissionGateDecision {
  if (input.isBridge) {
    return { action: 'allow', reason: 'CROSSNODE_BRIDGE' };
  }
  const name = typeof input.toolName === 'string' ? input.toolName.trim() : '';
  if (
    input.disableTools ||
    input.activePermission === 'read_only' ||
    input.activePermission === 'crossnode_read_only'
  ) {
    return {
      action: 'deny',
      reason: 'READ_ONLY',
      message: formatNativeToolRedirectMessage(name, 'read_only'),
    };
  }
  if (input.swarm && isNativeSwarmOrchestrationTool(name)) {
    return {
      action: 'deny',
      reason: 'SWARM_NATIVE_ORCHESTRATION_DENIED',
      message:
        'Native orchestration, workflow, worktree, and scheduling tools are disabled in Crossnode Swarm mode; use Crossnode Swarm MCP tools instead.',
    };
  }
  if (input.swarm?.unattended && isNativeInteractivePromptTool(name)) {
    return {
      action: 'deny',
      reason: 'SWARM_NATIVE_ORCHESTRATION_DENIED',
      message: SWARM_UNATTENDED_DENY_MESSAGE,
    };
  }
  if (resolveEffectiveSubagentPolicy(input.subagentPolicy, input.swarm) === 'off' && isNativeSubagentTool(name)) {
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
      message: formatNativeToolRedirectMessage(name, SWARM_UNATTENDED_DENY_MESSAGE),
    };
  }
  return { action: 'delegate' };
}

const READ_INSPECTION_TOOLS = new Set(['read', 'grep', 'find', 'ls']);
const WRITE_EXEC_TOOLS = new Set(['bash', 'powershell', 'edit', 'write', 'codemode']);

/**
 * Self-contained managed Pi extension materialized into a private 0o600 temp file.
 * Registers Crossnode's MCP bridge via Pi's native `pi.registerMcpServer(..., { exposure: 'direct' })`
 * and enforces Crossnode's 7-step `tool_call` permission gate dynamically per turn.
 */
export function buildManagedPiExtensionSource(): string {
  const redirectReasons = JSON.stringify(buildEmbeddedRedirectReasonMap());
  return `import fs from 'node:fs';

const REDIRECTS = ${redirectReasons};
const READ_INSPECTION = new Set(${JSON.stringify([...READ_INSPECTION_TOOLS])});
const WRITE_EXEC = new Set(${JSON.stringify([...WRITE_EXEC_TOOLS])});
const SWARM_ORCH_RE = /^(?:swarm|send_?message|list_?agents|enter_?worktree|exit_?worktree|run_?workflow|workflow(?:\\.[a-z_]+)?|schedule|cron_?(?:create|delete|list)|team_?(?:create|delete)|define_?subagent|manage_?subagents)$/i;
const SUBAGENT_RE = /^(?:agent|task|subagent|subagent_fork|spawn_agent|invoke_subagent)$/i;
const INTERACTIVE_RE = /^(?:questionnaire|ask_?user(?:_?question)?|ask_?question|request_?user_?input|user_?input|enter_?plan_?mode|exit_?plan_?mode)$/i;

function readPolicy() {
  const cfgPath = process.env.CROSSNODE_PI_EXT_CONFIG;
  if (!cfgPath) return null;
  try { return JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch { return null; }
}

function redirectMsg(toolName, fallback) {
  const key = String(toolName || '').toLowerCase();
  return REDIRECTS[key] || fallback || ('Native tool "' + (toolName || 'unknown') + '" is disabled in read_only mode; use Crossnode MCP tools instead.');
}

export default function crossnodePiBridge(pi) {
  const initial = readPolicy();
  if (initial && Array.isArray(initial.mcpServers)) {
    for (const srv of initial.mcpServers) {
      if (!srv || typeof srv.name !== 'string') continue;
      const { name, ...cfg } = srv;
      if (typeof pi.registerMcpServer === 'function') {
        pi.registerMcpServer(name, cfg);
      }
    }
  }

  pi.on('tool_call', async (event, ctx) => {
    const policy = readPolicy();
    if (!policy) {
      return { block: true, reason: 'Crossnode policy configuration is unavailable; tool call blocked.' };
    }
    const toolName = typeof event?.toolName === 'string' ? event.toolName.trim() : '';
    const prefixes = Array.isArray(policy.bridgePrefixes) ? policy.bridgePrefixes : [];
    if (prefixes.some((p) => toolName.startsWith(p))) {
      return undefined;
    }
    const perm = String(policy.activePermission || 'default');
    if (policy.disableTools || perm === 'read_only' || perm === 'crossnode_read_only') {
      return { block: true, reason: redirectMsg(toolName) };
    }
    if (policy.swarm && SWARM_ORCH_RE.test(toolName)) {
      return { block: true, reason: 'Native orchestration tools are disabled in Crossnode Swarm mode; use Crossnode Swarm MCP tools instead.' };
    }
    if (policy.swarm?.unattended && INTERACTIVE_RE.test(toolName)) {
      return { block: true, reason: ${JSON.stringify(SWARM_UNATTENDED_DENY_MESSAGE)} };
    }
    if (policy.subagentPolicy === 'off' && SUBAGENT_RE.test(toolName)) {
      return { block: true, reason: ${JSON.stringify(SUBAGENT_POLICY_OFF_DENY_REASON)} };
    }
    if (perm === 'full_access') {
      return undefined;
    }
    if (policy.swarm?.unattended) {
      return { block: true, reason: redirectMsg(toolName, ${JSON.stringify(SWARM_UNATTENDED_DENY_MESSAGE)}) };
    }
    if (policy.mode === 'plan' || perm === 'plan') {
      if (WRITE_EXEC.has(toolName.toLowerCase())) {
        return { block: true, reason: 'Write and execution tools are blocked in plan mode.' };
      }
      return undefined;
    }
    if (perm === 'auto') {
      const lower = toolName.toLowerCase();
      if (READ_INSPECTION.has(lower) || lower === 'edit' || lower === 'write') {
        return undefined;
      }
    }
    if (perm === 'default' && READ_INSPECTION.has(toolName.toLowerCase())) {
      return undefined;
    }
    if (ctx?.ui && typeof ctx.ui.select === 'function') {
      const preview = JSON.stringify({ toolName, input: event?.input ?? {} }).slice(0, 1200);
      const choice = await ctx.ui.select('__CROSSNODE_APPROVAL__:' + preview, ['Allow', 'Deny']);
      if (choice === 'Allow') return undefined;
      return { block: true, reason: 'Denied by Crossnode permission approval.' };
    }
    return { block: true, reason: 'Approval handler unavailable for native tool "' + toolName + '".' };
  });
}
`;
}

/**
 * Check Pi's effective `<agent-dir>/mcp.json` strictly for exact server-name collisions
 * with Crossnode's managed MCP registrations (since Pi's `<agent-dir>/mcp.json` takes
 * precedence over `pi.registerMcpServer`; project `.pi/mcp.json` is skipped by `--no-approve`).
 * Non-colliding user MCP entries are never rejected or modified.
 */
async function assertNoPiMcpNameCollision(
  mcpServers: PiMcpServerConfig[],
  agentDir: string | null,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (mcpServers.length === 0) return;
  const managedNames = new Set(mcpServers.map((s) => s.name));
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const effectiveAgentDir = agentDir ?? path.join(home, '.pi', 'agent');
  const filePath = path.join(effectiveAgentDir, 'mcp.json');
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch {
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!record(parsed)) return;
  const map = record(parsed.mcpServers)
    ? parsed.mcpServers
    : record(parsed.servers)
      ? parsed.servers
      : null;
  if (!map) return;
  for (const key of Object.keys(map)) {
    if (managedNames.has(key)) {
      throw makeError(
        'CONFIGURATION_ERROR',
        `Pi mcp.json (${filePath}) defines a server named "${key}" that overrides Crossnode's managed MCP bridge. Rename/remove "${key}" in mcp.json or configure a dedicated Pi agent_dir.`,
      );
    }
  }
}

function validateLaunch(options: PiRuntimeOptions) {
  if (!options.executable.trim()) {
    throw makeError('EXECUTABLE_REQUIRED', 'Pi executable path is required.');
  }
  if (!path.isAbsolute(options.cwd)) {
    throw makeError('INVALID_CONFIG', 'Pi working directory must be absolute.');
  }
  if (options.resume !== undefined && !validId(options.resume)) {
    throw makeError('INVALID_CONFIG', 'Invalid Pi session identity.');
  }
  if ((options.executableArgs ?? []).some((arg) => BLOCKED_EXECUTABLE_ARG_PATTERN.test(arg))) {
    throw makeError(
      'INVALID_CONFIG',
      'Pi runtime policy cannot be overridden by executable arguments.',
    );
  }
}

/** A parked Pi RPC process completes `get_state` + `get_available_models` before activation. */
export async function preparePiRuntime(options: PiRuntimeOptions) {
  validateLaunch(options);
  let activated = false;
  let claimed = false;
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };

  const [launch, initialMcpServers, proxyEnv] = await Promise.all([
    resolvePiLaunchExecutable(options.executable, options.executableArgs, baseEnv),
    parseMcpServers(options),
    resolvePiProxyEnv(baseEnv),
  ]);
  const agentDir = piAgentDirectory(options.nativeConfig, baseEnv);
  await assertNoPiMcpNameCollision(initialMcpServers, agentDir, baseEnv);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-pi-ext-'));
  const extPath = path.join(tempDir, 'crossnode-pi-bridge.mjs');
  const policyPath = path.join(tempDir, 'policy.json');
  const initialPermission = options.nativeControls?.permission_mode ?? 'default';
  const bridgePrefixes = buildBridgePrefixes(initialMcpServers);

  const writePolicy = async (policy: {
    activePermission: string;
    mode?: 'default' | 'plan';
    disableTools?: boolean;
    subagentPolicy?: 'off' | 'balanced' | 'aggressive';
    swarm?: SwarmRuntimeControls;
  }) => {
    const payload = JSON.stringify({
      mcpServers: initialMcpServers,
      bridgePrefixes,
      activePermission: policy.activePermission,
      mode: policy.mode ?? 'default',
      disableTools: policy.disableTools === true,
      subagentPolicy: resolveEffectiveSubagentPolicy(policy.subagentPolicy, policy.swarm),
      swarm: policy.swarm ?? null,
    });
    const tmpFile = `${policyPath}.${randomUUID()}.tmp`;
    await fs.writeFile(tmpFile, payload, { mode: 0o600 });
    await fs.rename(tmpFile, policyPath);
  };

  await fs.writeFile(extPath, buildManagedPiExtensionSource(), { mode: 0o600 });
  await writePolicy({
    activePermission: initialPermission,
    mode: options.initialMode,
    disableTools: options.disableTools,
    subagentPolicy: options.subagentPolicy,
    swarm: options.swarm,
  });

  const childEnv: NodeJS.ProcessEnv = {
    ...proxyEnv,
    ...baseEnv,
    CROSSNODE_PI_EXT_CONFIG: policyPath,
  };

  const rpcArgs: string[] = [
    ...launch.executableArgs,
    '--mode',
    'rpc',
    '--no-approve',
    '--no-extensions',
  ];

  if (agentDir) rpcArgs.push('--agent-dir', agentDir);
  if (options.nativeConfig?.session_dir?.trim()) {
    rpcArgs.push('--session-dir', path.resolve(options.nativeConfig.session_dir.trim()));
  }
  if (options.resume) {
    rpcArgs.push('--session', options.resume);
  }

  const readOnlyOrDisabled =
    options.disableTools === true ||
    initialPermission === 'read_only' ||
    initialPermission === 'crossnode_read_only';

  if (options.disableTools && initialMcpServers.length === 0) {
    rpcArgs.push('--no-mcp', '--no-builtin-tools', '--no-tools');
  } else {
    rpcArgs.push('-e', 'builtin:mcp', '-e', extPath, '--no-builtin-tools');
    if (options.disableTools) {
      rpcArgs.push('--no-tools');
    } else {
      const allowedToolPatterns =
        bridgePrefixes.length > 0
          ? bridgePrefixes.map((p) => `${p}*`)
          : ['mcp__crossnode__*'];
      rpcArgs.push('--tools', allowedToolPatterns.join(','));
    }
  }

  options.signal?.throwIfAborted();
  options.progress?.('starting_cli');

  const child = spawn(launch.executable, rpcArgs, {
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
  let sessionFile: string | undefined;
  let observedSessionTitle: string | null = null;
  let currentSubagentPolicy = options.subagentPolicy;
  let stderrTail = '';
  const nativeSession: Record<string, unknown> = {};
  let dashboard: PiDashboardCollector | undefined;

  interface Turn {
    options: PiRuntimePrompt;
    abort: AbortController;
    done: Promise<PiRuntimeResult>;
    resolveTurn: (result: PiRuntimeResult) => void;
    rejectTurn: (cause: unknown) => void;
    settled: boolean;
    kind: 'prompt' | 'compact';
    cancelling: boolean;
    nativeInputId: string;
    promptSha256?: string;
    assistantError?: { code: string; message: string };
    blockedTools: string[];
    toolNames: Map<string, string>;
    startedAt: number;
  }

  let active: Turn | undefined;
  const pending = new Map<
    string,
    {
      resolve(value: ObjectValue): void;
      reject(reason: unknown): void;
      onResponse?: (value: ObjectValue) => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  const activeUiCancels = new Map<string, () => void>();

  const reportedSessionModelId = (): string | undefined => {
    const st = record(nativeSession.state) ? nativeSession.state : {};
    const m = record(st.model) ? st.model : undefined;
    if (
      m &&
      typeof m.provider === 'string' &&
      typeof m.id === 'string' &&
      m.provider !== 'unknown' &&
      m.id !== 'unknown'
    ) {
      return formatPiModelId(m.provider, m.id);
    }
    return undefined;
  };

  const currentModelId = (): string | undefined => reportedSessionModelId() ?? options.model;

  const currentContextWindow = (): number | undefined => {
    const st = record(nativeSession.state) ? nativeSession.state : {};
    const m = record(st.model) ? st.model : undefined;
    return typeof m?.contextWindow === 'number' && m.contextWindow > 0
      ? m.contextWindow
      : undefined;
  };

  const defaultModelProvider = (): string | undefined => {
    const st = record(nativeSession.state) ? nativeSession.state : {};
    const m = record(st.model) ? st.model : undefined;
    if (typeof m?.provider === 'string' && m.provider && m.provider !== 'unknown') {
      return m.provider;
    }
    const models = Array.isArray(nativeSession.models) ? nativeSession.models : [];
    const first = models.find((item) => record(item) && typeof item.provider === 'string') as
      | ObjectValue
      | undefined;
    return typeof first?.provider === 'string' ? first.provider : undefined;
  };

  const updateStateFromRpc = (data: unknown) => {
    if (!record(data)) return;
    nativeSession.state = data;
    if (typeof data.sessionId === 'string' && data.sessionId) {
      sessionId = data.sessionId;
      nativeSession.sessionId = sessionId;
    }
    if (typeof data.sessionFile === 'string' && data.sessionFile) {
      sessionFile = data.sessionFile;
      nativeSession.sessionFile = sessionFile;
      dashboard?.setSessionFile(sessionFile);
    }
    if (typeof data.sessionName === 'string') {
      const normalized = normalizeNativeTitle(data.sessionName);
      if (normalized && !hasCrossnodePromptContext(data.sessionName)) {
        observedSessionTitle = normalized;
      }
    }
  };

  const finishPending = (cause: unknown) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(cause);
    }
    pending.clear();
    for (const cancel of activeUiCancels.values()) cancel();
    activeUiCancels.clear();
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
    finishPending(makeError('RUNTIME_TRANSPORT_LOST', `Pi stdin error: ${cause.message}`));
  });

  child.once('error', (cause: NodeJS.ErrnoException) => {
    poisoned = true;
    const code =
      cause.code === 'ENOENT' || cause.code === 'EACCES'
        ? 'EXECUTABLE_UNAVAILABLE'
        : 'RUNTIME_TRANSPORT_LOST';
    finishPending(makeError(code, `Pi process error: ${cause.message}`));
    resolveProcessClosed();
  });

  child.once('close', (exitCode, exitSignal) => {
    if (!closed) {
      poisoned = true;
      const classified = classifyPiText(stderrTail);
      const code = classified ?? 'RUNTIME_TRANSPORT_LOST';
      finishPending(
        makeError(
          code,
          `Pi RPC process exited unexpectedly (code=${exitCode ?? 'null'}, signal=${exitSignal ?? 'null'}).`,
        ),
      );
    }
    resolveProcessClosed();
  });

  const sendRaw = (frame: ObjectValue, onWrite?: () => void) => {
    if (closed || poisoned || child.stdin.destroyed) {
      throw makeError('RUNTIME_TRANSPORT_LOST', 'Pi transport is closed.');
    }
    const serialized = JSON.stringify(frame) + '\n';
    child.stdin.write(serialized);
    onWrite?.();
  };

  const request = (
    type: string,
    params: ObjectValue = {},
    timeout = defaultRequestTimeoutMs,
    submitted?: (requestId: string) => void,
    onResponse?: (value: ObjectValue) => void,
    fatalTimeout = true,
  ): Promise<ObjectValue> => {
    const requestId = `pi-req-${++sequence}`;
    return new Promise((resolve, reject) => {
      const entry: {
        resolve(value: ObjectValue): void;
        reject(reason: unknown): void;
        onResponse?: (value: ObjectValue) => void;
        timer?: ReturnType<typeof setTimeout>;
      } = { resolve, reject, onResponse };
      if (timeout > 0) {
        entry.timer = setTimeout(() => {
          pending.delete(requestId);
          const timeoutErr = makeError(
            'PI_REQUEST_TIMEOUT',
            `Pi request '${type}' did not complete in time.`,
          );
          if (fatalTimeout) {
            poisoned = true;
            reject(timeoutErr);
            finishPending(timeoutErr);
            void terminateOwned(child).catch(() => {});
          } else {
            reject(timeoutErr);
          }
        }, timeout);
        entry.timer.unref?.();
      }
      pending.set(requestId, entry);
      try {
        sendRaw({ id: requestId, type, ...params }, () => submitted?.(requestId));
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
    emit({ method: 'crossnode/pi', params: { event, sessionId, ...extra } });

  const emitSessionUpdate = (update: ObjectValue) => {
    if (!sessionId) return;
    emit({ method: 'session/update', params: { sessionId, update } });
  };

  const mapDiagnosticError = (cause: unknown): unknown => {
    const classified = classifyPiRpcError(cause) ?? classifyPiText(stderrTail);
    if (classified === 'AUTHENTICATION_REQUIRED') {
      return makeError(
        'AUTHENTICATION_REQUIRED',
        'Pi authentication is required. Run `pi auth login <provider>` or configure a provider API key.',
      );
    }
    if (classified === 'PI_RATE_LIMITED') {
      return makeError('PI_RATE_LIMITED', 'Pi model request was rate limited.');
    }
    if (classified === 'CONFIGURATION_ERROR') {
      const msg = cause instanceof Error ? cause.message : 'Pi model or provider configuration error.';
      return makeError('CONFIGURATION_ERROR', msg);
    }
    if (classified === 'NETWORK_UNREACHABLE') {
      return makeError(
        'NETWORK_UNREACHABLE',
        'Pi could not reach upstream model services; check network or proxy settings.',
      );
    }
    if (classified === 'SESSION_UNAVAILABLE') {
      return makeError('SESSION_UNAVAILABLE', 'Pi session is unavailable.');
    }
    if (classified === 'CONVERSATION_BUSY') {
      return makeError('CONVERSATION_BUSY', 'Pi session already has an active prompt.');
    }
    if (classified === 'REQUEST_TIMEOUT') {
      return makeError('REQUEST_TIMEOUT', 'Pi request timed out.');
    }
    return cause;
  };

  const sendUiResponse = (payload: ObjectValue) => {
    if (closed || poisoned) return;
    try {
      sendRaw({ type: 'extension_ui_response', ...payload });
    } catch {
      /* Transport closed before reply could flush. */
    }
  };

  const handleExtensionUiRequest = (frame: ObjectValue) => {
    const id = typeof frame.id === 'string' ? frame.id : '';
    const method = typeof frame.method === 'string' ? frame.method : '';
    // Fire-and-forget methods expect no response
    if (
      method === 'notify' ||
      method === 'setStatus' ||
      method === 'setWidget' ||
      method === 'setTitle' ||
      method === 'set_editor_text'
    ) {
      if (method === 'setTitle' && typeof frame.title === 'string') {
        const normalized = normalizeNativeTitle(frame.title);
        if (normalized && !hasCrossnodePromptContext(frame.title)) {
          observedSessionTitle = normalized;
          emitSessionUpdate({ sessionUpdate: 'session_info_update', title: normalized });
          if (sessionId) options.onSessionInfo?.({ sessionId, title: normalized });
        }
      }
      return;
    }
    if (!id) return;

    const turn = active;
    let answered = false;
    const reply = (payload: ObjectValue) => {
      if (answered) return;
      answered = true;
      activeUiCancels.delete(id);
      sendUiResponse({ id, ...payload });
    };
    const cancel = () => reply({ cancelled: true });

    if (!turn || turn.cancelling) {
      cancel();
      return;
    }

    const reqSignal = AbortSignal.any([turn.options.signal, turn.abort.signal]);
    const title = typeof frame.title === 'string' ? frame.title : '';

    // Managed extension approval bridge
    if (method === 'select' && title.startsWith('__CROSSNODE_APPROVAL__:')) {
      let toolName = 'unknown';
      let toolInput: unknown = {};
      try {
        const parsed = JSON.parse(title.slice('__CROSSNODE_APPROVAL__:'.length));
        if (record(parsed)) {
          if (typeof parsed.toolName === 'string') toolName = parsed.toolName;
          toolInput = parsed.input ?? {};
        }
      } catch {
        /* fallback to defaults */
      }
      const approvalHandler = turn.options.nativeApproval ?? options.nativeApproval;
      if (!approvalHandler || options.swarm?.unattended) {
        reply({ value: 'Deny' });
        return;
      }
      activeUiCancels.set(id, cancel);
      void approvalHandler(
        {
          request_id: `${sessionId ?? 'pi'}:${id}`,
          tool_name: toolName,
          input: toolInput,
        },
        reqSignal,
      ).then(
        (decision) => {
          if (answered || reqSignal.aborted) {
            cancel();
            return;
          }
          if (decision.behavior === 'allow') {
            lifecycle('native_permission_allowed', { tool: safeLabel(toolName), reason: 'USER_APPROVED' });
            reply({ value: 'Allow' });
          } else {
            turn.blockedTools.push(safeLabel(toolName) ?? id);
            lifecycle('native_permission_blocked', { tool: safeLabel(toolName), reason: 'USER_DENIED' });
            reply({ value: 'Deny' });
          }
        },
        () => reply({ value: 'Deny' }),
      );
      return;
    }

    // Other interactive dialogs (`select` / `confirm` / `input` / `editor`)
    const userInputHandler = turn.options.nativeUserInput ?? options.nativeUserInput;
    if (!userInputHandler || options.swarm?.unattended) {
      cancel();
      return;
    }

    const qOptions =
      method === 'select' && Array.isArray(frame.options)
        ? (frame.options as unknown[]).filter((x): x is string => typeof x === 'string')
        : method === 'confirm'
          ? ['Yes', 'No']
          : [];
    const question: UserQuestion = {
      id: 'q1',
      header: method,
      question: title || (typeof frame.message === 'string' ? frame.message : 'Input required'),
      options: qOptions.map((opt) => ({ label: opt, description: '' })),
      multi_select: false,
      allow_custom: method === 'input' || method === 'editor',
      secret: false,
    };

    activeUiCancels.set(id, cancel);
    void userInputHandler(
      {
        request_id: `${sessionId ?? 'pi'}:${id}`,
        tool_name: `pi:${method}`,
        questions: [question],
      },
      reqSignal,
    ).then(
      (answers) => {
        if (answered || reqSignal.aborted) {
          cancel();
          return;
        }
        const vals = answers[0] ? nativeAnswerValues(answers[0]) : [];
        if (vals.length === 0) {
          cancel();
          return;
        }
        if (method === 'confirm') {
          reply({ confirmed: /^(?:yes|true|allow|ok)$/i.test(vals[0]!) });
        } else {
          reply({ value: vals.join('\n') });
        }
      },
      () => cancel(),
    );
  };

  const handleSessionEvent = (ev: ObjectValue) => {
    const type = typeof ev.type === 'string' ? ev.type : '';
    if (!type) return;

    if (type === 'message_update' && record(ev.assistantMessageEvent)) {
      const ame = ev.assistantMessageEvent;
      if (ame.type === 'text_delta' && typeof ame.delta === 'string' && ame.delta) {
        dashboard?.observeDelta(ame.delta);
        emitSessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: ame.delta },
        });
      } else if (ame.type === 'thinking_delta' && typeof ame.delta === 'string' && ame.delta) {
        dashboard?.observeDelta(ame.delta);
        emitSessionUpdate({
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: ame.delta },
        });
      }
      return;
    }

    if (type === 'auto_retry_start') {
      // The receipt first returns the activity to waiting (a runtimeProgress hint alone is dropped while
      // the reply is still marked as responding); the progress frame then carries the retry count.
      lifecycle('retry_scheduled');
      const whole = (value: unknown) =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
      const attempt = whole(ev.attempt);
      const maxRetries = whole(ev.maxAttempts);
      emit({
        method: 'crossnode/runtimeProgress',
        params: {
          phase: 'waiting_model',
          provider: 'pi',
          api_retry: {
            ...(attempt === undefined ? {} : { attempt }),
            ...(maxRetries === undefined ? {} : { max_retries: maxRetries }),
          },
        },
      });
      return;
    }

    if (type === 'auto_retry_end') {
      if (ev.success === true && active) {
        active.assistantError = undefined;
      }
      return;
    }

    if (type === 'message_end' && record(ev.message)) {
      const msg = ev.message;
      if (msg.role === 'assistant') {
        dashboard?.observeAssistantMessageEnd(msg, currentContextWindow());
        if (active && record(msg.usage)) {
          const usage = msg.usage;
          const tokens = (value: unknown) =>
            typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
          const counts = {
            inputTokens: tokens(usage.input),
            outputTokens: tokens(usage.output),
            cacheReadTokens: tokens(usage.cacheRead),
            cacheWriteTokens: tokens(usage.cacheWrite),
          };
          // One receipt per model request, so the live status line can add them up.
          if (Object.values(counts).some((value) => value > 0)) lifecycle('message_usage', { counts });
        }
        if (active) {
          if (msg.stopReason === 'error') {
            const errText =
              typeof msg.errorMessage === 'string' && msg.errorMessage
                ? msg.errorMessage
                : 'Pi model turn failed.';
            const classified = classifyPiText(errText) ?? classifyPiText(stderrTail);
            active.assistantError = { code: classified ?? 'PI_TURN_FAILED', message: errText };
          } else {
            active.assistantError = undefined;
          }
        }
      }
      return;
    }

    if (type === 'tool_execution_start') {
      const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : null;
      const toolName = typeof ev.toolName === 'string' ? ev.toolName : null;
      if (toolCallId && toolName && active) active.toolNames.set(toolCallId, toolName);
      dashboard?.observeToolCall(toolCallId ?? undefined, {
        name: toolName,
        ...(ev.args !== undefined ? { args: ev.args } : {}),
      });
      emitSessionUpdate({
        sessionUpdate: 'tool_call',
        status: 'in_progress',
        toolCallId,
        name: toolName,
        title: toolName ?? 'tool',
        ...(ev.args !== undefined ? { rawInput: ev.args } : {}),
      });
      return;
    }

    if (type === 'tool_execution_update') {
      const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : null;
      const toolName =
        typeof ev.toolName === 'string'
          ? ev.toolName
          : (toolCallId ? active?.toolNames.get(toolCallId) : null) ?? null;
      emitSessionUpdate({
        sessionUpdate: 'tool_call_update',
        status: 'in_progress',
        toolCallId,
        ...(toolName ? { name: toolName, title: toolName } : {}),
        ...(ev.partialResult !== undefined ? { rawOutput: ev.partialResult } : {}),
      });
      return;
    }

    if (type === 'tool_execution_end') {
      const toolCallId = typeof ev.toolCallId === 'string' ? ev.toolCallId : null;
      const toolName =
        typeof ev.toolName === 'string'
          ? ev.toolName
          : (toolCallId ? active?.toolNames.get(toolCallId) : null) ?? null;
      dashboard?.observeToolResult(toolCallId ?? undefined, ev.result ?? '');
      emitSessionUpdate({
        sessionUpdate: 'tool_call_update',
        status: ev.isError === true ? 'failed' : 'completed',
        toolCallId,
        ...(toolName ? { name: toolName, title: toolName } : {}),
        ...(ev.result !== undefined ? { rawOutput: ev.result } : {}),
      });
      return;
    }

    // Pi before 1.x named these events auto_compaction_*.
    if (type === 'compaction_start' || type === 'auto_compaction_start') {
      lifecycle('compaction_started');
      return;
    }

    if (type === 'compaction_end' || type === 'auto_compaction_end') {
      // An aborted or failed compaction leaves the context as it was: Pi then omits the result.
      const compacted =
        ev.aborted !== true && (type === 'auto_compaction_end' || record(ev.result));
      // control('compact') resets the dashboard itself once Pi confirms the command.
      if (compacted && active?.kind !== 'compact') dashboard?.onCompacted();
      lifecycle('compaction_finished', { compacted });
      return;
    }

    if (type === 'agent_settled') {
      const turn = active;
      if (!turn || turn.settled || turn.kind !== 'prompt') return;
      const aborted = ev.aborted === true;
      const status: PiRuntimeResult['status'] = aborted
        ? 'cancelled'
        : turn.assistantError
          ? 'failed'
          : 'completed';
      const stopReason =
        status === 'completed' ? 'end_turn' : status === 'cancelled' ? 'cancelled' : 'error';

      if (status === 'completed') dashboard?.finishTurn();
      else dashboard?.abortTurn();

      lifecycle('turn_finished', {
        status,
        stopReason,
        ...(turn.assistantError ? { error: turn.assistantError } : {}),
      });
      turn.settled = true;
      turn.resolveTurn({
        status,
        sessionId: sessionId ?? null,
        reusable: !poisoned && !closed,
        ...(status === 'cancelled'
          ? {
              interrupt_receipt: {
                cancelled_message_ids: [turn.nativeInputId],
                native_input_id: turn.nativeInputId,
              },
            }
          : {}),
      });
    }
  };

  const receive = (value: unknown) => {
    if (!record(value)) return;
    const type = typeof value.type === 'string' ? value.type : '';
    if (type === 'response') {
      const id = typeof value.id === 'string' ? value.id : undefined;
      if (!id) return;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.onResponse?.(value);
      entry.resolve(value);
      return;
    }
    if (type === 'extension_ui_request') {
      handleExtensionUiRequest(value);
      return;
    }
    if (activated) {
      handleSessionEvent(value);
    }
  };

  const lineBuffer = new NativeLineBuffer();
  child.stdout.on('data', (chunk: Buffer) => {
    if (poisoned) return;
    lineBuffer.push(chunk);
    for (;;) {
      const line = lineBuffer.next();
      if (!line) break;
      if (line.bytes > maxFrameBytes) {
        poisoned = true;
        finishPending(makeError('PI_FRAME_LIMIT', 'Pi output frame exceeded 32 MiB limit.'));
        void terminateOwned(child).catch(() => {});
        return;
      }
      const raw = line.text.replace(/\r$/, '').trim();
      if (!raw) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        poisoned = true;
        finishPending(makeError('PI_PROTOCOL_ERROR', 'Pi RPC emitted invalid JSON.'));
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

  const notifyAbort = () => {
    const turn = active;
    if (!turn || turn.cancelling) return;
    turn.cancelling = true;
    turn.abort.abort();
    for (const cancel of activeUiCancels.values()) cancel();
    activeUiCancels.clear();
    const timeout = options.interruptTimeoutMs ?? 5000;
    // Write clear_queue and abort back-to-back without waiting on clear_queue's reply;
    // cancellation is still confirmed exclusively by agent_settled(aborted: true).
    void request('clear_queue', {}, timeout, undefined, undefined, false).catch(() => {});
    void request('abort', {}, timeout, undefined, undefined, false).catch(() => {});
  };

  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      closed = true;
      dashboard?.close();
      for (const cancel of activeUiCancels.values()) cancel();
      activeUiCancels.clear();
      finishPending(makeError('RUNTIME_CLOSED', 'Pi runtime was closed.'));
      try {
        if (!child.stdin.destroyed) child.stdin.end();
      } catch {
        /* ignore */
      }
      await terminateOwned(child, { gracefulMs: 1500 }).catch(() => {});
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        processClosed,
        new Promise<void>((done) => {
          closeTimer = setTimeout(done, 1000);
          closeTimer.unref?.();
        }),
      ]);
      clearTimeout(closeTimer);
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    })();
    return closing;
  };

  const refreshStateAndLevels = async () => {
    const stateRes = await request('get_state');
    if (stateRes.success === true && record(stateRes.data)) {
      updateStateFromRpc(stateRes.data);
    }
    const levelsRes = await request(
      'get_available_thinking_levels',
      {},
      defaultRequestTimeoutMs,
      undefined,
      undefined,
      false,
    ).catch(() => null);
    if (levelsRes?.success === true && record(levelsRes.data) && Array.isArray(levelsRes.data.levels)) {
      nativeSession.thinkingLevels = levelsRes.data.levels;
    }
  };

  const applyModelAndThinking = async (
    modelSpec?: string,
    reasoningEffort?: string,
    signal?: AbortSignal,
    strict = false,
  ): Promise<boolean> => {
    signal?.throwIfAborted();
    let expectedModelId: string | undefined;
    if (modelSpec !== undefined) {
      const parsed = parsePiModelId(modelSpec, defaultModelProvider());
      if (!parsed) {
        if (strict) {
          throw makeError(
            'CONFIGURATION_ERROR',
            `Pi model "${safeLabel(modelSpec) ?? 'unknown'}" could not be resolved to a provider/model pair.`,
          );
        }
        return false;
      }
      expectedModelId = formatPiModelId(parsed.provider, parsed.modelId);
      if (reportedSessionModelId() !== expectedModelId) {
        const res = await request('set_model', {
          provider: parsed.provider,
          modelId: parsed.modelId,
        });
        if (res.success !== true) {
          if (strict) {
            throw makeError(
              'CONFIGURATION_ERROR',
              typeof res.error === 'string' && res.error
                ? res.error
                : `Pi failed to select requested model "${expectedModelId}".`,
            );
          }
          return false;
        }
      }
    }
    signal?.throwIfAborted();
    if (reasoningEffort !== undefined) {
      const normalized = normalizePiThinkingLevel(reasoningEffort);
      if (!normalized) {
        if (strict) {
          throw makeError(
            'CONFIGURATION_ERROR',
            `Unsupported Pi thinking level "${safeLabel(reasoningEffort) ?? 'unknown'}".`,
          );
        }
        return false;
      }
      const res = await request('set_thinking_level', { level: normalized });
      if (res.success !== true) {
        if (strict) {
          throw makeError(
            'CONFIGURATION_ERROR',
            typeof res.error === 'string' && res.error
              ? res.error
              : `Pi failed to set thinking level "${normalized}".`,
          );
        }
        return false;
      }
    }
    // Always read back get_state so clamped thinkingLevel and resolved model stay authoritative.
    await refreshStateAndLevels();
    if (expectedModelId && reportedSessionModelId() !== expectedModelId) {
      if (strict) {
        throw makeError(
          'CONFIGURATION_ERROR',
          `Pi did not confirm requested model "${expectedModelId}" (active: "${reportedSessionModelId() ?? 'unknown'}").`,
        );
      }
      return false;
    }
    return true;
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
      throw makeError('RUNTIME_TRANSPORT_LOST', 'Pi runtime is unavailable.');
    }
    if (active || preparingPrompt || configuring) {
      throw makeError('CONVERSATION_BUSY', 'Pi runtime is busy.');
    }
    configuring = true;
    try {
      const ok = await applyModelAndThinking(settings.model, settings.reasoningEffort, signal);
      if (settings.subagentPolicy !== undefined) {
        currentSubagentPolicy = settings.subagentPolicy;
      }
      return ok;
    } catch {
      return false;
    } finally {
      configuring = false;
    }
  };

  const cancelStart = () => {
    void close().catch(() => {});
  };
  const ready = () =>
    !closed && !closing && !poisoned && child.exitCode === null && child.signalCode === null;
  options.signal?.addEventListener('abort', cancelStart, { once: true });

  try {
    options.signal?.throwIfAborted();
    options.progress?.('initializing_agent');
    const [stateRes, modelsRes, levelsRes] = await Promise.all([
      request('get_state'),
      request('get_available_models', {}, defaultRequestTimeoutMs, undefined, undefined, false).catch(
        (): ObjectValue => ({ success: false }),
      ),
      request(
        'get_available_thinking_levels',
        {},
        defaultRequestTimeoutMs,
        undefined,
        undefined,
        false,
      ).catch((): ObjectValue => ({ success: false })),
    ]);
    if (stateRes.success !== true || !record(stateRes.data)) {
      throw makeError(
        'PI_PROTOCOL_ERROR',
        typeof stateRes.error === 'string' ? stateRes.error : 'Pi get_state handshake failed.',
      );
    }
    updateStateFromRpc(stateRes.data);
    if (modelsRes.success === true && record(modelsRes.data) && Array.isArray(modelsRes.data.models)) {
      nativeSession.models = modelsRes.data.models;
    }
    if (
      levelsRes.success === true &&
      record(levelsRes.data) &&
      Array.isArray(levelsRes.data.levels)
    ) {
      nativeSession.thinkingLevels = levelsRes.data.levels;
    }
    options.signal?.throwIfAborted();
  } catch (cause) {
    initializing = false;
    await close().catch(() => {});
    options.signal?.throwIfAborted();
    throw mapDiagnosticError(cause);
  } finally {
    options.signal?.removeEventListener('abort', cancelStart);
  }

  const activateSession = async (next: PiRuntimeOptions): Promise<PiRuntime> => {
    if (claimed || !ready()) throw makeError('RUNTIME_CLOSED', 'Pi starter is no longer available.');
    claimed = true;
    if (next.cwd !== options.cwd) {
      await close().catch(() => {});
      throw makeError('RUNTIME_CLOSED', 'Pi launch directory changed.');
    }
    if ((next.mcpConfig ?? null) !== (options.mcpConfig ?? null)) {
      await close().catch(() => {});
      throw makeError('RUNTIME_CLOSED', 'Pi MCP bridge configuration changed before activation.');
    }
    if (next.resume && next.resume !== options.resume && !path.isAbsolute(next.resume)) {
      await close().catch(() => {});
      throw makeError('RUNTIME_CLOSED', 'Pi session binding changed before activation.');
    }
    options = next;
    validateLaunch(options);
    next.signal?.addEventListener('abort', cancelStart, { once: true });
    try {
      next.signal?.throwIfAborted();
      currentSubagentPolicy = options.subagentPolicy;
      const emitDashboard = options.dashboard ?? options.onDashboard;
      if (emitDashboard) {
        dashboard = new PiDashboardCollector(emitDashboard, currentModelId);
        if (sessionFile) dashboard.setSessionFile(sessionFile);
      }
      activated = true;

      if (options.resume && sessionId !== options.resume) {
        // If parked starter does not hold the requested session, switch when a path is supplied;
        // otherwise reject so caller launches fresh with `--session <id>`.
        if (path.isAbsolute(options.resume)) {
          options.progress?.('restoring_session');
          const sw = await request('switch_session', { sessionPath: options.resume });
          if (sw.success !== true || (record(sw.data) && sw.data.cancelled === true)) {
            throw makeError('SESSION_UNAVAILABLE', 'Pi failed to switch to requested session.');
          }
          await refreshStateAndLevels();
        } else {
          throw makeError('NATIVE_SESSION_MISMATCH', 'Pi did not confirm the requested session.');
        }
      }

      if (!sessionId) {
        throw makeError('PI_PROTOCOL_ERROR', 'Pi did not return a session ID.');
      }

      if (options.model !== undefined || options.reasoningEffort !== undefined) {
        await applyModelAndThinking(options.model, options.reasoningEffort, options.signal, true);
      }

      dashboard?.setSession(sessionId);
      if (sessionFile) dashboard?.setSessionFile(sessionFile);
      initializing = false;
      options.signal?.throwIfAborted();
      return runtime;
    } catch (cause) {
      initializing = false;
      await close().catch(() => {});
      next.signal?.throwIfAborted();
      throw mapDiagnosticError(cause);
    } finally {
      next.signal?.removeEventListener('abort', cancelStart);
    }
  };

  const runtime: PiRuntime = {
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
    interjectionCapability: { supported: true },
    configureTurn,
    async interject(input: NativeInterjectionInput): Promise<NativeInterjectionResult> {
      if (closed || poisoned || !sessionId || !active || active.settled || active.cancelling) {
        return rejectedInterjection('NO_ACTIVE_TURN');
      }
      if (input.signal.aborted) {
        return rejectedInterjection('INTERJECTION_CANCELLED');
      }
      let written = false;
      try {
        const res = await awaitInterjectionReceipt(
          request(
            'steer',
            { message: input.text },
            options.interruptTimeoutMs ?? 5000,
            () => {
              written = true;
            },
            undefined,
            false,
          ),
          input.signal,
        );
        if (res.success === true) {
          lifecycle('interjection_accepted', { nativeInputId: input.id });
          return {
            status: 'accepted',
            delivery: 'current_turn',
            native_message_id: input.id,
          };
        }
        return rejectedInterjection('PI_STEER_REJECTED');
      } catch (cause) {
        if (cause instanceof Error && cause.message === 'INTERJECTION_CANCELLED') {
          return { status: 'unknown', delivery: 'current_turn', reason: 'INTERJECTION_CANCELLED' };
        }
        const code = record(cause) && typeof cause.code === 'string' ? cause.code : undefined;
        if (written) {
          return {
            status: 'unknown',
            delivery: 'current_turn',
            reason:
              code === 'PI_REQUEST_TIMEOUT'
                ? 'PI_STEER_TIMEOUT'
                : code === 'RUNTIME_TRANSPORT_LOST'
                  ? 'RUNTIME_TRANSPORT_LOST'
                  : 'PI_STEER_UNCONFIRMED',
          };
        }
        return rejectedInterjection('PI_STEER_FAILED');
      }
    },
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
      notifyAbort();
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
        throw makeError('RUNTIME_TRANSPORT_LOST', 'Pi runtime is unavailable.');
      }
      if (active) {
        throw makeError('CONVERSATION_BUSY', 'Pi already has an active prompt.');
      }
      if (preparingPrompt || configuring) {
        throw makeError('CONVERSATION_BUSY', 'Pi is preparing another prompt or configuration.');
      }

      preparingPrompt = true;
      try {
        const controls = input.nativeControls ?? options.nativeControls;
        if (controls?.provider && controls.provider !== 'pi') {
          throw makeError('INVALID_CONFIG', 'Native settings belong to another Agent.');
        }
        if (input.nativeGoal !== undefined) {
          throw makeError(
            'SESSION_CONTROL_UNSUPPORTED',
            'Pi native goals are not supported in Crossnode.',
          );
        }
        const selectedPermission =
          input.nativeControls?.permission_mode ??
          options.nativeControls?.permission_mode ??
          'default';
        if (!SUPPORTED_PERMISSION_MODES.has(selectedPermission)) {
          throw makeError(
            'SESSION_CONTROL_UNSUPPORTED',
            `Unsupported Pi permission mode: ${selectedPermission}.`,
          );
        }

        await writePolicy({
          activePermission: selectedPermission,
          mode: input.mode ?? options.initialMode,
          disableTools: options.disableTools,
          subagentPolicy: input.subagentPolicy ?? currentSubagentPolicy,
          swarm: options.swarm,
        });
        input.signal.throwIfAborted();

        const images: ObjectValue[] = [];
        if (input.images?.length) {
          const maxImageTotal = Math.min(
            PI_IMAGE_LIMITS.maxMessageImageBytes,
            attachmentTransportLimits.imageTotalBytes,
          );
          if (input.images.length > PI_IMAGE_LIMITS.maxImages) {
            throw makeError('INVALID_CONFIG', 'Pi prompt exceeds maximum image count.');
          }
          let imageBytes = 0;
          for (const image of input.images) {
            if (
              !PI_IMAGE_LIMITS.mediaTypes.includes(image.mime_type) ||
              !isCanonicalBase64(image.image_base64)
            ) {
              throw makeError('INVALID_CONFIG', 'Invalid Pi image input.');
            }
            const bytes = Buffer.from(image.image_base64, 'base64');
            imageBytes += bytes.length;
            if (
              bytes.length !== image.bytes ||
              bytes.length > PI_IMAGE_LIMITS.maxImageBytes ||
              imageBytes > maxImageTotal ||
              'sha256:' + createHash('sha256').update(bytes).digest('hex') !== image.sha256
            ) {
              throw makeError(
                'INVALID_CONFIG',
                'Pi image failed byte, hash, or transport validation.',
              );
            }
            images.push({
              type: 'image',
              data: image.image_base64,
              mimeType: image.mime_type,
            });
          }
        }

        let resolveTurn!: (result: PiRuntimeResult) => void;
        let rejectTurn!: (cause: unknown) => void;
        const done = new Promise<PiRuntimeResult>((resolve, reject) => {
          resolveTurn = resolve;
          rejectTurn = reject;
        });
        void done.catch(() => {});

        const promptHash = 'sha256:' + createHash('sha256').update(input.prompt).digest('hex');
        const inputId = `pi-prompt:${randomUUID()}`;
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
          notifyAbort();
          cancelTimer = setTimeout(() => {
            if (active !== turn || turn.settled) return;
            poisoned = true;
            finishPending(
              makeError('NATIVE_CANCEL_UNCONFIRMED', 'Pi did not confirm cancellation.'),
            );
          }, options.interruptTimeoutMs ?? 5000);
        };
        input.signal.addEventListener('abort', onAbort, { once: true });

        lifecycle('session_started');
        dashboard?.beginTurn(sessionId);
        dashboard?.observeUserPrompt(input.prompt, input.images?.length);

        try {
          let ackDisposition = 'started';
          const res = await request(
            'prompt',
            {
              message: input.prompt,
              ...(images.length > 0 ? { images } : {}),
            },
            defaultRequestTimeoutMs,
            () => {
              input.onSubmissionStarted?.();
              lifecycle('turn_started', { nativeInputId: inputId });
            },
            (ack) => {
              if (ack.success !== true) return;
              ackDisposition =
                record(ack.data) && typeof ack.data.disposition === 'string'
                  ? ack.data.disposition
                  : 'started';
              lifecycle('turn_accepted', { nativeInputId: inputId, disposition: ackDisposition });
              // Only emit a durable promptAnchor when the prompt actually entered the session turn.
              // `handled` (consumed by an extension) and `queued` (not yet admitted) do not establish context.
              if (ackDisposition === 'started' && sessionId) {
                emit({
                  method: 'crossnode/promptAnchor',
                  params: {
                    provider: 'pi',
                    native_session_id: sessionId,
                    message_id: inputId,
                    prompt_sha256: promptHash,
                  },
                });
              }
            },
          );
          if (res.success !== true) {
            throw makeError(
              'PI_RPC_ERROR',
              typeof res.error === 'string' ? res.error : 'Pi rejected the prompt.',
            );
          }

          if (ackDisposition === 'handled' && !turn.settled) {
            dashboard?.finishTurn();
            lifecycle('turn_finished', { status: 'completed', stopReason: 'end_turn' });
            turn.settled = true;
            const immediate: PiRuntimeResult = {
              status: 'completed',
              sessionId: sessionId ?? null,
              reusable: !poisoned && !closed,
            };
            turn.resolveTurn(immediate);
            return immediate;
          }

          const finalResult = await done;
          if (!closed && !poisoned && dashboard) {
            const statsRes = await request(
              'get_session_stats',
              {},
              5000,
              undefined,
              undefined,
              false,
            ).catch(() => null);
            if (statsRes?.success === true && record(statsRes.data)) {
              dashboard.observeSessionStats(statsRes.data);
            }
          }
          return finalResult;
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
          for (const cancel of activeUiCancels.values()) cancel();
          activeUiCancels.clear();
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
          `Unsupported Pi control action: ${String(input.action)}.`,
        );
      }
      if (closed || poisoned || !sessionId) {
        throw makeError('RUNTIME_TRANSPORT_LOST', 'Pi runtime is unavailable.');
      }
      if (active || preparingPrompt || configuring) {
        throw makeError('CONVERSATION_BUSY', 'Pi runtime is busy.');
      }

      preparingPrompt = true;
      try {
        let resolveTurn!: (result: PiRuntimeResult) => void;
        let rejectTurn!: (cause: unknown) => void;
        const done = new Promise<PiRuntimeResult>((resolve, reject) => {
          resolveTurn = resolve;
          rejectTurn = reject;
        });
        void done.catch(() => {});

        const inputId = `pi-compact:${randomUUID()}`;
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

        lifecycle('session_started');
        dashboard?.beginTurn(sessionId);

        try {
          const res = await request(
            'compact',
            {
              ...(input.instructions?.trim()
                ? { customInstructions: input.instructions.trim() }
                : {}),
            },
            0,
            () => {
              input.onSubmissionStarted?.();
              lifecycle('turn_started', { nativeInputId: inputId, control: 'compact' });
            },
          );
          if (res.success !== true) {
            throw makeError(
              'PI_RPC_ERROR',
              typeof res.error === 'string' ? res.error : 'Pi compaction failed.',
            );
          }
          dashboard?.onCompacted();
          if (!closed && !poisoned && dashboard) {
            const statsRes = await request(
              'get_session_stats',
              {},
              5000,
              undefined,
              undefined,
              false,
            ).catch(() => null);
            if (statsRes?.success === true && record(statsRes.data)) {
              dashboard.observeSessionStats(statsRes.data, true);
            }
          }
          dashboard?.finishTurn();
          lifecycle('turn_finished', {
            status: 'completed',
            stopReason: 'end_turn',
            control: 'compact',
          });
          turn.settled = true;
          const final: PiRuntimeResult = {
            status: 'completed',
            sessionId: sessionId ?? null,
            reusable: !poisoned && !closed,
          };
          turn.resolveTurn(final);
          return final;
        } catch (cause) {
          dashboard?.abortTurn();
          const mapped = mapDiagnosticError(cause);
          if (!turn.settled) {
            turn.settled = true;
            turn.rejectTurn(mapped);
          }
          throw mapped;
        } finally {
          turn.abort.abort();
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
      const title =
        selection.title && observedSessionTitle
          ? { value: observedSessionTitle, source: 'provider' as const }
          : undefined;
      return {
        source: 'pi_session_store',
        native_session_id: sessionId,
        ...(title ? { title } : {}),
      };
    },
    close,
  };

  return {
    get alive() {
      return !claimed && ready();
    },
    sessionId: undefined,
    activateSession,
    close,
  };
}

export async function createPiRuntime(options: PiRuntimeOptions): Promise<PiRuntime> {
  const prepared = await preparePiRuntime(options);
  return prepared.activateSession(options);
}
