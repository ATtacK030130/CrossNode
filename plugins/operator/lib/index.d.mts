import type { IncomingMessage, ServerResponse } from 'node:http';

export type PlatformPathOptions = {
  platform?: NodeJS.Platform;
  home?: string;
  environment?: NodeJS.ProcessEnv;
  requireWindowsLocalAppData?: boolean;
};

export function applicationDataDirectory(options?: PlatformPathOptions): string;
export function insidePath(root: string, target: string, platform?: NodeJS.Platform): boolean;

export type OperatorEndpointSource = 'arg' | 'env' | 'endpoint_file' | 'state_dir' | 'app_data';
export type OperatorTokenSource = 'arg' | 'env' | 'credentials_file';

export interface OperatorDiscoveryOptions {
  endpoint?: string;
  token?: string;
  endpointFile?: string;
  credentialsFile?: string;
  stateDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

export interface ResolvedOperatorConnection {
  endpoint: string;
  token: string;
  mcpHttpUrl: string;
  rpcUrl: string;
  eventsUrl: string;
  port?: number;
  stateDir?: string;
  pluginDir?: string;
  dataDir?: string;
  nodeCommand?: string;
  endpointSource: OperatorEndpointSource;
  tokenSource: OperatorTokenSource;
  endpointFile?: string;
  credentialsFile?: string;
  pid?: number;
}

export class OperatorDiscoveryError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export function normalizeOperatorEndpoint(rawEndpoint: string): string;
export function resolveOperatorConnection(
  options?: OperatorDiscoveryOptions,
): Promise<ResolvedOperatorConnection>;

export interface OperatorEvent {
  source: 'system' | 'project' | 'session';
  target?: string;
  sequence: number;
  kind: string;
  payload: unknown;
  created_at: string;
}

export interface OperatorWaitForEventsOptions {
  projectId?: string;
  sessionId?: string;
  afterProjectSeq?: number;
  afterSystemSeq?: number;
  afterSessionSeq?: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onEvent: (event: OperatorEvent) => boolean | Promise<boolean>;
}

export interface OperatorExecutor {
  endpoint: string;
  invokeRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    requestId?: string,
  ): Promise<T>;
  getSchema(): Promise<Record<string, unknown>>;
  waitForEvents?(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'>;
}

export interface OperatorInProcessContext {
  endpoint: string;
  principal?: { id: string; name: string };
  invoke: (
    method: string,
    params: Record<string, unknown>,
    requestId?: string,
  ) => Promise<unknown>;
  schema: () => unknown | Promise<unknown>;
  waitForEvents?: OperatorExecutor['waitForEvents'];
}

export class OperatorRpcError extends Error {
  readonly code: string;
  readonly requestId: string;
  readonly httpStatus: number | null;
  readonly outcome: 'rejected' | 'unknown';
  constructor(
    code: string,
    message: string,
    requestId: string,
    httpStatus?: number | null,
    outcome?: 'rejected' | 'unknown',
    options?: { cause?: unknown },
  );
}

export const KNOWN_PRE_EXECUTION_REJECTION_CODES: ReadonlySet<string>;
export function newOperatorId(prefix?: string): string;
export function newOperatorConversationId(tag?: string): string;
export function getEventSequenceCursor(
  executor: Pick<OperatorExecutor, 'invokeRpc'>,
  source: 'system' | 'project' | 'session',
  ids?: { projectId?: string; sessionId?: string },
): Promise<number>;
export function pollOperatorEvents(
  executor: Pick<OperatorExecutor, 'invokeRpc'>,
  options: OperatorWaitForEventsOptions,
  pollIntervalMs?: number,
): Promise<'matched' | 'timeout'>;

export interface OperatorHttpClientOptions {
  endpoint: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export class OperatorHttpClient implements OperatorExecutor {
  readonly endpoint: string;
  constructor(options: OperatorHttpClientOptions);
  static fromDiscovery(
    options?: OperatorDiscoveryOptions,
    fetchImpl?: typeof fetch,
  ): Promise<{ client: OperatorHttpClient; connection: ResolvedOperatorConnection }>;
  invokeRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    requestId?: string,
  ): Promise<T>;
  getSchema(): Promise<Record<string, unknown>>;
  waitForEvents(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'>;
}

export { OperatorHttpClient as OperatorClient };

export class LazyOperatorClient implements OperatorExecutor {
  constructor(options?: OperatorDiscoveryOptions, fetchImpl?: typeof fetch);
  get endpoint(): string;
  invokeRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    requestId?: string,
  ): Promise<T>;
  getSchema(): Promise<Record<string, unknown>>;
  waitForEvents(options: OperatorWaitForEventsOptions): Promise<'matched' | 'timeout'>;
}

export function createInProcessOperatorExecutor(ctx: OperatorInProcessContext): OperatorExecutor;
export function toOperatorExecutor(
  target: OperatorExecutor | OperatorInProcessContext,
): OperatorExecutor;

export type OperatorToolContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface OperatorToolResult {
  content: OperatorToolContentBlock[];
  isError?: boolean;
}

export interface OperatorJsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
  description?: string;
}

export interface OperatorToolDefinition {
  name: string;
  description: string;
  inputSchema: OperatorJsonSchema;
  execute: (
    args: Record<string, unknown>,
    executor: OperatorExecutor,
    signal?: AbortSignal,
  ) => Promise<OperatorToolResult>;
}

export const OPERATOR_TOOLS: readonly OperatorToolDefinition[];
export function listOperatorTools(): Array<{
  name: string;
  description: string;
  inputSchema: OperatorJsonSchema;
}>;
export function getOperatorTool(name: string): OperatorToolDefinition | undefined;
export function executeOperatorTool(
  name: string,
  args: Record<string, unknown> | undefined,
  executor: OperatorExecutor,
  signal?: AbortSignal,
): Promise<OperatorToolResult>;

export function handleOperatorMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  executorOrContext: OperatorExecutor | OperatorInProcessContext,
  options?: { signal?: AbortSignal },
): Promise<void>;

export interface OperatorCliIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
  executor?: OperatorExecutor;
}

export function runOperatorCli(argv: readonly string[], io?: OperatorCliIo): Promise<number>;

export interface SwarmStandbySnapshotLike {
  swarm: {
    status: string;
    attention_reason?: string | null;
    overview?: { workstreams?: ReadonlyArray<{ status: string; owner?: string | null }> } | null;
  };
  members: ReadonlyArray<{
    name?: string;
    role?: string;
    member_state: string;
    runtime_state?: string | null;
    pending_wake_seq?: number;
    delivered_seq?: number;
  }>;
  landings?: ReadonlyArray<{ status: string }>;
  active_loop_edges?: ReadonlyArray<{ paused: boolean }>;
  budget?: { exhausted?: boolean };
}

export const FINISHED_WORKSTREAM_STATUSES: ReadonlySet<string>;
export const TERMINAL_WORKSTREAM_STATUSES: ReadonlySet<string>;
export function countSwarmAttentionItems(snapshot: SwarmStandbySnapshotLike): number;
export function isSwarmSettled(snapshot: SwarmStandbySnapshotLike): boolean;
export function isSwarmRoundStandby(
  snapshot: SwarmStandbySnapshotLike | null | undefined,
): boolean;

export type OperatorWebhookEventType =
  | 'turn_finished'
  | 'question_asked'
  | 'approval_requested'
  | 'swarm_attention'
  | 'swarm_settled'
  | 'usage_limit';

export const OPERATOR_WEBHOOK_EVENTS: readonly OperatorWebhookEventType[];
export function normalizeWebhookEventsList(events: unknown): OperatorWebhookEventType[];
export function classifyOperatorWebhookEvent(event: {
  kind: string;
  payload?: unknown;
}): OperatorWebhookEventType | null;
export function isOperatorReadOnlyRpc(method: string, params?: Record<string, unknown>): boolean;
export function summarizeOperatorActivity(
  method: string,
  params?: Record<string, unknown>,
): string;
