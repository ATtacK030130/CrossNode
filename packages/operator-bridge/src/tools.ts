import path from 'node:path';
import {
  getEventSequenceCursor,
  newOperatorId,
  OperatorRpcError,
  pollOperatorEvents,
  type OperatorEvent,
  type OperatorExecutor,
  type OperatorWaitForEventsOptions,
} from './client.ts';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function jsonTextResult(
  data: unknown,
  images: Array<{ data: string; mimeType: string }> = [],
): OperatorToolResult {
  const content: OperatorToolContentBlock[] = [
    { type: 'text', text: JSON.stringify(data, null, 2) },
  ];
  for (const img of images) {
    content.push({
      type: 'image',
      data: img.data,
      mimeType: img.mimeType,
    });
  }
  return { content };
}

function errorToolResult(error: unknown): OperatorToolResult {
  if (error instanceof OperatorRpcError) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: false,
              error: {
                code: error.code,
                message: error.message,
                request_id: error.requestId,
                http_status: error.httpStatus,
                outcome: error.outcome,
              },
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }
  const errObj = isRecord(error) ? error : null;
  const code =
    (errObj && typeof errObj.code === 'string' && errObj.code) || 'OPERATOR_TOOL_ERROR';
  const message =
    error instanceof Error
      ? error.message
      : errObj && typeof errObj.message === 'string'
        ? errObj.message
        : String(error);
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            ok: false,
            error: { code, message },
          },
          null,
          2,
        ),
      },
    ],
    isError: true,
  };
}

function requireField(args: Record<string, unknown>, key: string, label?: string): string {
  const val = asString(args[key]);
  if (!val) {
    throw new Error(`Missing required parameter "${label ?? key}".`);
  }
  return val;
}

async function waitEventsWithFallback(
  executor: OperatorExecutor,
  options: OperatorWaitForEventsOptions,
): Promise<'matched' | 'timeout'> {
  if (executor.waitForEvents) {
    return await executor.waitForEvents(options);
  }
  return await pollOperatorEvents(executor, options);
}

const CATALOG_PROFILE_KEYS = [
  'id',
  'name',
  'node_id',
  'provider',
  'executable',
  'executable_args',
  'model',
  'model_provider',
  'reasoning_effort',
  'subagent_policy',
  'web_search',
  'max_turns',
  'environment_keys',
  'native_config',
  'dsh',
] as const;

function sanitizeCatalogProfile(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of CATALOG_PROFILE_KEYS) {
    const val = raw[key];
    if (val !== undefined && val !== null) {
      out[key] = val;
    }
  }
  return out;
}

function extractInlineImagesAndRedact(
  input: unknown,
  collected: Array<{ data: string; mimeType: string }>,
): unknown {
  if (Array.isArray(input)) {
    return input.map((item) => extractInlineImagesAndRedact(item, collected));
  }
  if (!isRecord(input)) return input;

  // Direct MCP image content block
  if (
    input.type === 'image' &&
    typeof input.data === 'string' &&
    input.data.length > 0 &&
    typeof input.mimeType === 'string' &&
    input.mimeType.startsWith('image/')
  ) {
    collected.push({ data: input.data, mimeType: input.mimeType });
    return {
      ...input,
      data: `[attached as MCP image block (${input.data.length} base64 chars)]`,
    };
  }

  const mimeCandidate =
    (typeof input.mime_type === 'string' && input.mime_type) ||
    (typeof input.mimeType === 'string' && input.mimeType) ||
    'image/png';

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (
      (key === 'image_base64' || key === 'data_base64' || key === 'base64') &&
      typeof val === 'string' &&
      val.length > 0 &&
      mimeCandidate.startsWith('image/')
    ) {
      collected.push({ data: val, mimeType: mimeCandidate });
      out[key] = `[attached as MCP image block (${val.length} base64 chars)]`;
    } else {
      out[key] = extractInlineImagesAndRedact(val, collected);
    }
  }
  return out;
}

async function readArtifactAsBase64Image(
  executor: OperatorExecutor,
  projectId: string,
  artifact: Record<string, unknown>,
): Promise<{ data: string; mimeType: string } | null> {
  const artifactId = asString(artifact.id) ?? asString(artifact.artifact_id);
  const mimeType =
    (typeof artifact.mime_type === 'string' && artifact.mime_type) ||
    (typeof artifact.mimeType === 'string' && artifact.mimeType) ||
    '';
  const totalBytes = asNumber(artifact.bytes);
  if (!artifactId || !mimeType.startsWith('image/')) return null;
  if (totalBytes !== undefined && (totalBytes <= 0 || totalBytes > 4 * 1024 * 1024)) {
    return null;
  }

  try {
    const chunks: Buffer[] = [];
    let offset = 0;
    const chunkLimit = 262144;
    for (let step = 0; step < 32; step++) {
      const slice = await executor.invokeRpc<{
        content?: string;
        next_offset?: number | null;
      }>('artifacts.read', {
        project_id: projectId,
        artifact_id: artifactId,
        offset,
        limit: chunkLimit,
        encoding: 'base64',
      });
      if (!slice || typeof slice.content !== 'string') break;
      chunks.push(Buffer.from(slice.content, 'base64'));
      if (typeof slice.next_offset === 'number' && slice.next_offset > offset) {
        offset = slice.next_offset;
      } else {
        break;
      }
    }
    if (chunks.length === 0) return null;
    const combined = Buffer.concat(chunks);
    if (combined.length === 0) return null;
    return {
      data: combined.toString('base64'),
      mimeType,
    };
  } catch {
    return null;
  }
}

interface AttentionSnapshot {
  outcome:
    | 'turn_finished'
    | 'awaiting_question'
    | 'awaiting_approval'
    | 'usage_limit'
    | null;
  conversation: Record<string, unknown>;
  latestTurn: Record<string, unknown> | null;
  pendingQuestions: Array<Record<string, unknown>>;
  pendingApprovals: Array<Record<string, unknown>>;
}

const ACTIVE_TURN_STATUSES = new Set(['preparing', 'accepted', 'running', 'cancelling']);
const TERMINAL_TURN_STATUSES = new Set([
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
  'completed',
]);

function extractTurnsList(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) {
    return raw.filter(isRecord);
  }
  if (isRecord(raw)) {
    if (Array.isArray(raw.turns)) return raw.turns.filter(isRecord);
    if (Array.isArray(raw.messages)) return raw.messages.filter(isRecord);
  }
  return [];
}

async function inspectConversationState(
  executor: OperatorExecutor,
  projectId: string | undefined,
  conversationId: string,
  expectedTurnId: string | undefined,
  sawTurnFinishedEvent: boolean,
): Promise<AttentionSnapshot> {
  const convPromise = executor.invokeRpc<Record<string, unknown>>('conversations.get', {
    conversation_id: conversationId,
  });
  const msgsPromise = executor
    .invokeRpc<unknown>('conversations.messages', {
      conversation_id: conversationId,
      limit: 20,
    })
    .catch(() => []);
  const questionsPromise = projectId
    ? executor
        .invokeRpc<Array<Record<string, unknown>>>('questions.list', {
          project_id: projectId,
          conversation_id: conversationId,
          include_resolved: false,
          include_calls: true,
        })
        .catch(() => [])
    : Promise.resolve([]);
  const approvalsPromise = projectId
    ? executor
        .invokeRpc<Array<Record<string, unknown>>>('approvals.list', {
          project_id: projectId,
          conversation_id: conversationId,
          include_calls: true,
        })
        .catch(() => [])
    : Promise.resolve([]);

  const [conversation, rawMessages, rawQuestions, rawApprovals] = await Promise.all([
    convPromise,
    msgsPromise,
    questionsPromise,
    approvalsPromise,
  ]);

  const turns = extractTurnsList(rawMessages);
  let latestTurn: Record<string, unknown> | null = null;
  if (expectedTurnId) {
    latestTurn = turns.find((t) => t.id === expectedTurnId) ?? null;
  }
  if (!latestTurn && turns.length > 0) {
    latestTurn = turns[turns.length - 1] ?? null;
  }

  const activeSessionId = asString(conversation.active_session_id);
  const latestTurnSessionId = latestTurn ? asString(latestTurn.session_id) : undefined;

  const pendingQuestions = (Array.isArray(rawQuestions) ? rawQuestions : []).filter((q) => {
    if (!isRecord(q)) return false;
    const st = asString(q.status);
    if (st && st !== 'pending' && st !== 'unanswered') return false;
    const qConv = asString(q.conversation_id) ?? asString(q.host_conversation_id);
    if (qConv && qConv !== conversationId) return false;
    return true;
  });

  const pendingApprovals = (Array.isArray(rawApprovals) ? rawApprovals : []).filter((a) => {
    if (!isRecord(a)) return false;
    const st = asString(a.approval_state) ?? asString(a.state) ?? asString(a.status);
    if (st && st !== 'pending' && st !== 'awaiting' && !(st === 'approved' && a.execution_state === 'not_started')) {
      return false;
    }
    const aConv = asString(a.conversation_id) ?? asString(a.host_conversation_id);
    if (aConv && aConv !== conversationId) return false;
    const aSess = asString(a.session_id) ?? asString(a.source_session_id);
    if (!aConv && aSess && activeSessionId && aSess !== activeSessionId && aSess !== latestTurnSessionId) {
      return false;
    }
    return true;
  });

  if (pendingQuestions.length > 0) {
    return {
      outcome: 'awaiting_question',
      conversation,
      latestTurn,
      pendingQuestions,
      pendingApprovals,
    };
  }

  if (pendingApprovals.length > 0) {
    return {
      outcome: 'awaiting_approval',
      conversation,
      latestTurn,
      pendingQuestions,
      pendingApprovals,
    };
  }

  const usageState = isRecord(conversation.usage_limit_continue_state)
    ? conversation.usage_limit_continue_state
    : null;
  const turnError = latestTurn && isRecord(latestTurn.error) ? latestTurn.error : null;
  if (
    !activeSessionId &&
    ((usageState && usageState.state !== 'cancelled') ||
      (turnError && Boolean(turnError.usage_limit)))
  ) {
    return {
      outcome: 'usage_limit',
      conversation,
      latestTurn,
      pendingQuestions,
      pendingApprovals,
    };
  }

  const turnStatus = latestTurn ? asString(latestTurn.status) : undefined;
  const convStatus = asString(conversation.status);
  const turnDone =
    sawTurnFinishedEvent ||
    (turnStatus !== undefined && TERMINAL_TURN_STATUSES.has(turnStatus)) ||
    (!activeSessionId &&
      convStatus !== undefined &&
      !ACTIVE_TURN_STATUSES.has(convStatus) &&
      latestTurn !== null &&
      (!turnStatus || !ACTIVE_TURN_STATUSES.has(turnStatus)));

  if (turnDone) {
    return {
      outcome: 'turn_finished',
      conversation,
      latestTurn,
      pendingQuestions,
      pendingApprovals,
    };
  }

  return {
    outcome: null,
    conversation,
    latestTurn,
    pendingQuestions,
    pendingApprovals,
  };
}

async function waitForConversationAttentionOrDone(
  executor: OperatorExecutor,
  options: {
    projectId?: string;
    conversationId: string;
    turnId?: string;
    initialProjectSeq: number;
    initialSystemSeq: number;
    timeoutMs: number;
    signal?: AbortSignal;
  },
) {
  const clampedTimeout = Math.min(600_000, Math.max(50, Math.floor(options.timeoutMs)));
  const deadline = Date.now() + clampedTimeout;
  let projectSeq = options.initialProjectSeq;
  let systemSeq = options.initialSystemSeq;
  let sawTurnFinishedEvent = false;

  let snapshot = await inspectConversationState(
    executor,
    options.projectId,
    options.conversationId,
    options.turnId,
    sawTurnFinishedEvent,
  );

  while (!snapshot.outcome && Date.now() < deadline && !options.signal?.aborted) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    const activeSessionId = asString(snapshot.conversation.active_session_id);
    const sliceMs = Math.min(remaining, 4000);

    await waitEventsWithFallback(executor, {
      projectId: options.projectId,
      sessionId: activeSessionId,
      afterProjectSeq: projectSeq,
      afterSystemSeq: systemSeq,
      timeoutMs: sliceMs,
      signal: options.signal,
      onEvent: async (ev: OperatorEvent) => {
        if (ev.source === 'project' && ev.sequence > projectSeq) {
          projectSeq = ev.sequence;
        } else if (ev.source === 'system' && ev.sequence > systemSeq) {
          systemSeq = ev.sequence;
        }

        const payload = isRecord(ev.payload) ? ev.payload : null;
        const evConvId =
          (payload && asString(payload.conversation_id)) ||
          (payload && asString(payload.host_conversation_id));

        if (ev.kind === 'conversation.turn_finished') {
          if (!evConvId || evConvId === options.conversationId) {
            sawTurnFinishedEvent = true;
            return true;
          }
          return false;
        }

        const relevantKind =
          ev.kind.startsWith('question') ||
          ev.kind.includes('user_input') ||
          ev.kind.startsWith('approval') ||
          ev.kind.includes('usage_limit') ||
          ev.kind === 'session.succeeded' ||
          ev.kind === 'session.failed' ||
          ev.kind === 'session.cancelled' ||
          ev.kind === 'session.unknown' ||
          (ev.kind === 'conversation.updated' &&
            (!evConvId || evConvId === options.conversationId));

        if (!relevantKind) return false;
        if (evConvId && evConvId !== options.conversationId) return false;

        const checked = await inspectConversationState(
          executor,
          options.projectId,
          options.conversationId,
          options.turnId,
          sawTurnFinishedEvent,
        );
        snapshot = checked;
        return checked.outcome !== null;
      },
    });

    if (!snapshot.outcome) {
      snapshot = await inspectConversationState(
        executor,
        options.projectId,
        options.conversationId,
        options.turnId,
        sawTurnFinishedEvent,
      );
    }
  }

  const changesSummary = await executor
    .invokeRpc<unknown>('conversations.changes_summary', {
      conversation_id: options.conversationId,
    })
    .catch(() => null);

  return {
    wait_outcome: snapshot.outcome ?? 'timeout_still_running',
    conversation: snapshot.conversation,
    latest_turn: snapshot.latestTurn,
    pending_questions: snapshot.pendingQuestions,
    pending_approvals: snapshot.pendingApprovals,
    changes_summary: changesSummary,
  };
}

const SWARM_BUSY_MEMBER_STATES = new Set(['working', 'queued', 'spawning', 'killing']);

function classifySwarmSnapshotOutcome(snapshot: Record<string, unknown>): string | null {
  const swarm = isRecord(snapshot.swarm) ? snapshot.swarm : snapshot;
  const status = asString(swarm.status);
  const budget = isRecord(snapshot.budget) ? snapshot.budget : null;
  const landings = Array.isArray(snapshot.landings) ? snapshot.landings.filter(isRecord) : [];
  const members = Array.isArray(snapshot.members) ? snapshot.members.filter(isRecord) : [];

  if (status === 'paused') return 'paused';
  if (status === 'budget_exhausted' || budget?.exhausted === true) return 'budget_exhausted';
  if (
    landings.some((l) => {
      const lst = asString(l.status);
      return lst === 'held_for_user' || lst === 'conflict' || lst === 'failed';
    })
  ) {
    return 'held_for_user';
  }
  if (
    members.some((m) => {
      const mst = asString(m.member_state);
      return mst === 'failed' || mst === 'unknown';
    })
  ) {
    return 'member_failed_or_unknown';
  }
  if (status === 'closed' || status === 'shutdown' || status === 'completed' || status === 'failed') {
    return status;
  }

  const liveMembers = members.filter((m) => asString(m.member_state) !== 'killed');
  if (
    liveMembers.length > 0 &&
    liveMembers.every((m) => !SWARM_BUSY_MEMBER_STATES.has(asString(m.member_state) ?? ''))
  ) {
    return 'settled';
  }
  return null;
}

async function waitForSwarmAttentionOrSettled(
  executor: OperatorExecutor,
  options: {
    projectId?: string;
    swarmId: string;
    initialProjectSeq: number;
    initialSystemSeq: number;
    timeoutMs: number;
    signal?: AbortSignal;
  },
) {
  const clampedTimeout = Math.min(600_000, Math.max(50, Math.floor(options.timeoutMs)));
  const deadline = Date.now() + clampedTimeout;
  let projectSeq = options.initialProjectSeq;
  let systemSeq = options.initialSystemSeq;

  let snapshot = await executor.invokeRpc<Record<string, unknown>>('swarm.snapshot', {
    swarm_id: options.swarmId,
    recent_messages_limit: 30,
  });
  let outcome = classifySwarmSnapshotOutcome(snapshot);

  while (!outcome && Date.now() < deadline && !options.signal?.aborted) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const projectId =
      options.projectId ??
      (isRecord(snapshot.swarm) ? asString(snapshot.swarm.project_id) : undefined);

    await waitEventsWithFallback(executor, {
      projectId,
      afterProjectSeq: projectSeq,
      afterSystemSeq: systemSeq,
      timeoutMs: Math.min(remaining, 4000),
      signal: options.signal,
      onEvent: async (ev: OperatorEvent) => {
        if (ev.source === 'project' && ev.sequence > projectSeq) {
          projectSeq = ev.sequence;
        } else if (ev.source === 'system' && ev.sequence > systemSeq) {
          systemSeq = ev.sequence;
        }
        if (!ev.kind.startsWith('swarm') && !ev.kind.startsWith('session.')) {
          return false;
        }
        snapshot = await executor.invokeRpc<Record<string, unknown>>('swarm.snapshot', {
          swarm_id: options.swarmId,
          recent_messages_limit: 30,
        });
        outcome = classifySwarmSnapshotOutcome(snapshot);
        return outcome !== null;
      },
    });

    if (!outcome) {
      snapshot = await executor.invokeRpc<Record<string, unknown>>('swarm.snapshot', {
        swarm_id: options.swarmId,
        recent_messages_limit: 30,
      });
      outcome = classifySwarmSnapshotOutcome(snapshot);
    }
  }

  return {
    wait_outcome: outcome ?? 'timeout_still_running',
    snapshot,
  };
}

function buildConversationSettings(
  permissionMode: string,
  customSettings?: Record<string, unknown>,
): Record<string, unknown> {
  const baseAuth: Record<string, unknown> = {
    permission_mode: permissionMode,
    ...(permissionMode === 'full_access' ? { full_access_confirmed: true } : {}),
    modes: permissionMode === 'read_only' ? ['read'] : ['read', 'edit', 'execute'],
  };
  if (!customSettings) {
    return { authorization: baseAuth };
  }
  const existingAuth = isRecord(customSettings.authorization)
    ? customSettings.authorization
    : {};
  return {
    ...customSettings,
    authorization: {
      ...baseAuth,
      ...existingAuth,
    },
  };
}

function buildRuntimeOptions(args: Record<string, unknown>): Record<string, unknown> | undefined {
  const explicit = isRecord(args.runtime_options) ? { ...args.runtime_options } : {};
  const model = asString(args.model);
  const reasoningEffort = asString(args.reasoning_effort);
  const modelProvider = asString(args.model_provider);
  const subagentPolicy = asString(args.subagent_policy);
  const webSearch = asString(args.web_search);
  if (model !== undefined) explicit.model = model;
  if (reasoningEffort !== undefined) explicit.reasoning_effort = reasoningEffort;
  if (modelProvider !== undefined) explicit.model_provider = modelProvider;
  if (subagentPolicy !== undefined) explicit.subagent_policy = subagentPolicy;
  if (webSearch !== undefined) explicit.web_search = webSearch;
  return Object.keys(explicit).length > 0 ? explicit : undefined;
}

export const OPERATOR_TOOLS: readonly OperatorToolDefinition[] = [
  // 1. cn_overview
  {
    name: 'cn_overview',
    description:
      'One-stop global situation overview of Crossnode: lists all projects, available Agent profiles (Claude, Codex, Antigravity, DSH, Grok, MiniMax, etc.), real-time 5h/weekly quota readings across profiles, pending owner attention counts, active conversations, and active Swarms.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Optional project_id to focus active conversation/swarm summaries on.',
        },
        refresh_quota: {
          type: 'boolean',
          description: 'Set true to actively refresh profile quota readings instead of using cached snapshots.',
        },
      },
      additionalProperties: false,
    },
    async execute(args, executor) {
      const filterProjectId = asString(args.project_id);
      const refreshQuota = asBoolean(args.refresh_quota) ?? false;

      const [projects, profiles, pendingSummary, directDashboard] = await Promise.all([
        executor.invokeRpc<Array<Record<string, unknown>>>('projects.list', {}),
        executor
          .invokeRpc<Array<Record<string, unknown>>>('agent_profiles.list', {
            include_archived: false,
          })
          .catch(() => []),
        executor.invokeRpc<unknown>('pending.summary', {}).catch(() => null),
        executor.invokeRpc<unknown>('dashboard.get', {}).catch(() => null),
      ]);

      const projectList = Array.isArray(projects) ? projects : [];
      const profileList = Array.isArray(profiles) ? profiles : [];
      const openProjects = projectList.filter(
        (p) => p.open === true && (!filterProjectId || p.id === filterProjectId),
      );

      const perProjectActivity = await Promise.all(
        openProjects.map(async (proj) => {
          const projectId = String(proj.id);
          const [conversations, swarms] = await Promise.all([
            executor
              .invokeRpc<Array<Record<string, unknown>>>('conversations.list', {
                project_id: projectId,
                include_archived: false,
                limit: 50,
              })
              .catch(() => []),
            executor
              .invokeRpc<Array<Record<string, unknown>>>('swarm.list', {
                project_id: projectId,
                include_closed: false,
              })
              .catch(() => []),
          ]);
          const convList = Array.isArray(conversations) ? conversations : [];
          const activeConversations = convList.filter(
            (c) =>
              Boolean(c.active_session_id) ||
              ACTIVE_TURN_STATUSES.has(asString(c.status) ?? '') ||
              (asString(c.attention) && asString(c.attention) !== 'none'),
          );
          const swarmList = (Array.isArray(swarms) ? swarms : []).filter((s) => {
            const st = asString(s.status);
            return st !== 'closed' && st !== 'shutdown';
          });
          return {
            project_id: projectId,
            project_name: proj.name,
            root: proj.root,
            total_conversations: convList.length,
            first_conversation_id: convList[0]?.id ?? null,
            active_conversations: activeConversations.map((c) => ({
              id: c.id,
              title: c.title,
              agent_profile_id: c.agent_profile_id,
              checkout_id: c.checkout_id,
              status: c.status,
              attention: c.attention,
              active_session_id: c.active_session_id,
              updated_at: c.updated_at,
            })),
            active_swarms: swarmList.map((s) => ({
              id: s.id,
              title: s.title,
              status: s.status,
              host_conversation_id: s.host_conversation_id,
              epoch: s.epoch,
              updated_at: s.updated_at,
            })),
          };
        }),
      );

      let quotaSnapshot: unknown = directDashboard;
      const anchorProject = openProjects[0];
      if (!quotaSnapshot && anchorProject) {
        const anchorProjectId = String(anchorProject.id);
        const firstConvId = asString(perProjectActivity[0]?.first_conversation_id);
        if (firstConvId && profileList.length === 0) {
          quotaSnapshot = await executor
            .invokeRpc<unknown>('dashboard.get', {
              project_id: anchorProjectId,
              conversation_id: firstConvId,
            })
            .catch(() => null);
        } else if (profileList.length > 0) {
          const profileQuotas = await Promise.all(
            profileList.map(async (prof) => {
              const profId = String(prof.id);
              const snap = await executor
                .invokeRpc<unknown>('dashboard.profile_quota', {
                  project_id: anchorProjectId,
                  agent_profile_id: profId,
                  refresh: refreshQuota,
                })
                .catch(() => null);
              return {
                agent_profile_id: profId,
                name: prof.name,
                provider: prof.provider,
                dashboard: snap,
              };
            }),
          );
          quotaSnapshot = { by_profile: profileQuotas };
        }
      }

      return jsonTextResult({
        endpoint: executor.endpoint,
        projects: projectList,
        agent_profiles: profileList,
        quota: quotaSnapshot,
        pending_summary: pendingSummary,
        open_projects_activity: perProjectActivity,
      });
    },
  },

  // 2. cn_inbox
  {
    name: 'cn_inbox',
    description:
      'Aggregate all pending items requiring owner/operator decision across open projects (or a specified project_id): unanswered questions, pending external-write/command approvals, unknown-outcome operations needing side-effect reconciliation, and Swarms needing intervention (paused, budget_exhausted, held_for_user landing, or unknown/failed members).',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Optional project_id to restrict inbox aggregation to one project.',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional conversation_id filter for questions and approvals.',
        },
      },
      additionalProperties: false,
    },
    async execute(args, executor) {
      const targetProjectId = asString(args.project_id);
      const conversationId = asString(args.conversation_id);

      let projectIds: string[] = [];
      if (targetProjectId) {
        projectIds = [targetProjectId];
      } else {
        const projects = await executor.invokeRpc<Array<Record<string, unknown>>>(
          'projects.list',
          {},
        );
        projectIds = (Array.isArray(projects) ? projects : [])
          .filter((p) => p.open === true && typeof p.id === 'string')
          .map((p) => String(p.id));
      }

      const questions: Array<Record<string, unknown>> = [];
      const approvals: Array<Record<string, unknown>> = [];
      const unknownOperations: Array<Record<string, unknown>> = [];
      const attentionSwarms: Array<Record<string, unknown>> = [];

      await Promise.all(
        projectIds.map(async (projectId) => {
          const [projQuestions, projApprovals, projOps, projSwarms] = await Promise.all([
            executor
              .invokeRpc<Array<Record<string, unknown>>>('questions.list', {
                project_id: projectId,
                ...(conversationId ? { conversation_id: conversationId } : {}),
                include_resolved: false,
                include_calls: true,
              })
              .catch(() => []),
            executor
              .invokeRpc<Array<Record<string, unknown>>>('approvals.list', {
                project_id: projectId,
                ...(conversationId ? { conversation_id: conversationId } : {}),
                include_calls: true,
              })
              .catch(() => []),
            executor
              .invokeRpc<Array<Record<string, unknown>>>('operations.list', {
                project_id: projectId,
                limit: 100,
              })
              .catch(() => []),
            executor
              .invokeRpc<Array<Record<string, unknown>>>('swarm.list', {
                project_id: projectId,
                include_closed: false,
              })
              .catch(() => []),
          ]);

          for (const q of Array.isArray(projQuestions) ? projQuestions : []) {
            if (!isRecord(q)) continue;
            const st = asString(q.status);
            if (!st || st === 'pending' || st === 'unanswered') {
              questions.push({ project_id: projectId, ...q });
            }
          }

          for (const a of Array.isArray(projApprovals) ? projApprovals : []) {
            if (!isRecord(a)) continue;
            const st = asString(a.approval_state) ?? asString(a.state) ?? asString(a.status);
            if (
              !st ||
              st === 'pending' ||
              st === 'awaiting' ||
              (st === 'approved' && a.execution_state === 'not_started')
            ) {
              approvals.push({ project_id: projectId, ...a });
            }
          }

          for (const op of Array.isArray(projOps) ? projOps : []) {
            if (!isRecord(op)) continue;
            if (op.status === 'unknown' && !op.reconciliation) {
              unknownOperations.push({ project_id: projectId, ...op });
            }
          }

          const openSwarms = (Array.isArray(projSwarms) ? projSwarms : []).filter((s) => {
            const st = asString(s.status);
            return st !== 'closed' && st !== 'shutdown';
          });
          const snapshots = await Promise.all(
            openSwarms.map(async (s) => {
              const swarmId = asString(s.id);
              if (!swarmId) return null;
              const snap = await executor
                .invokeRpc<Record<string, unknown>>('swarm.snapshot', {
                  swarm_id: swarmId,
                  recent_messages_limit: 10,
                })
                .catch(() => null);
              return { summary: s, snapshot: snap };
            }),
          );

          for (const entry of snapshots) {
            if (!entry) continue;
            const { summary, snapshot } = entry;
            const swarmRecord = snapshot && isRecord(snapshot.swarm) ? snapshot.swarm : summary;
            const status = asString(swarmRecord.status);
            const budget = snapshot && isRecord(snapshot.budget) ? snapshot.budget : null;
            const landings =
              snapshot && Array.isArray(snapshot.landings)
                ? snapshot.landings.filter(isRecord)
                : [];
            const members =
              snapshot && Array.isArray(snapshot.members)
                ? snapshot.members.filter(isRecord)
                : [];

            const heldLandings = landings.filter((l) => {
              const lst = asString(l.status);
              return lst === 'held_for_user' || lst === 'conflict' || lst === 'failed';
            });
            const unknownOrFailedMembers = members.filter((m) => {
              const mst = asString(m.member_state);
              return mst === 'unknown' || mst === 'failed';
            });
            const budgetExhausted =
              status === 'budget_exhausted' || budget?.exhausted === true;
            const isPaused = status === 'paused';

            if (
              isPaused ||
              budgetExhausted ||
              heldLandings.length > 0 ||
              unknownOrFailedMembers.length > 0 ||
              status === 'failed'
            ) {
              attentionSwarms.push({
                project_id: projectId,
                swarm_id: swarmRecord.id ?? summary.id,
                title: swarmRecord.title ?? summary.title,
                status,
                reasons: [
                  ...(isPaused ? ['paused'] : []),
                  ...(budgetExhausted ? ['budget_exhausted'] : []),
                  ...(heldLandings.length > 0 ? ['landing_held_for_user'] : []),
                  ...(unknownOrFailedMembers.length > 0 ? ['unknown_or_failed_members'] : []),
                ],
                held_landings: heldLandings,
                unknown_or_failed_members: unknownOrFailedMembers.map((m) => ({
                  name: m.name,
                  member_state: m.member_state,
                  last_error: m.last_error,
                })),
                budget,
              });
            }
          }
        }),
      );

      return jsonTextResult({
        total_attention_items:
          questions.length +
          approvals.length +
          unknownOperations.length +
          attentionSwarms.length,
        questions,
        approvals,
        unknown_operations: unknownOperations,
        attention_swarms: attentionSwarms,
      });
    },
  },

  // 3. cn_decide
  {
    name: 'cn_decide',
    description:
      'Unified decision & resolution tool for pending Crossnode items (automatically performs pre-flight reads/hashes/revalidations): answer or cancel questions, allow/deny approvals, inspect/reconcile unknown operations, confirm/abort held Swarm landings, refill Swarm wake budgets, or reconcile unknown Swarm members.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [
            'question',
            'approval',
            'operation_reconcile',
            'swarm_landing',
            'swarm_budget',
            'swarm_unknown_member',
          ],
          description: 'Category of pending item to resolve.',
        },
        project_id: {
          type: 'string',
          description: 'Project ID (required for question, approval, operation_reconcile, swarm_landing).',
        },
        question_id: { type: 'string', description: 'Question ID for kind="question".' },
        answers: {
          type: 'array',
          description: 'Structured answers [{ id, selected?: string[], custom?: string }] for kind="question".',
          items: { type: 'object' },
        },
        answer: {
          type: 'string',
          description: 'Single-string convenience answer (auto-mapped to question item option or custom text).',
        },
        selected: {
          type: 'array',
          items: { type: 'string' },
          description: 'Convenience option labels selected for single-question prompts.',
        },
        custom: {
          type: 'string',
          description: 'Convenience custom free-text response for single-question prompts.',
        },
        elicitation_response: {
          type: 'object',
          description: 'MCP elicitation response { action: "accept"|"decline"|"cancel", content?: {...} }.',
        },
        cancel: {
          type: 'boolean',
          description: 'Set true to cancel a pending question.',
        },
        operation_id: {
          type: 'string',
          description: 'Operation ID for kind="approval" or kind="operation_reconcile".',
        },
        decision: {
          type: 'string',
          description:
            'Decision action: "allow"|"deny" for approval; "confirm"|"abort" for swarm_landing; "cancel" for question.',
        },
        approved: {
          type: 'boolean',
          description: 'Boolean alias for approval decision (true = allow, false = deny).',
        },
        note: {
          type: 'string',
          description: 'Audit/decision note.',
        },
        preview_only: {
          type: 'boolean',
          description: 'For kind="operation_reconcile": inspect diff/hashes only without committing reconciliation.',
        },
        inspection_hash: {
          type: 'string',
          description: 'Optional explicit inspection_hash for operation_reconcile (auto-fetched when omitted).',
        },
        swarm_id: {
          type: 'string',
          description: 'Swarm ID for swarm_landing, swarm_budget, or swarm_unknown_member.',
        },
        landing_id: {
          type: 'string',
          description: 'Landing ID for swarm_landing (auto-detected from held_for_user landings if omitted).',
        },
        overwrite_primary_conflicts: {
          type: 'boolean',
          description: 'Allow overwriting conflicting files on primary checkout when confirming swarm_landing.',
        },
        extra_wakes: {
          type: 'number',
          description: 'Extra wake budget to add for swarm_budget.',
        },
        open_new_epoch: {
          type: 'boolean',
          description: 'Open a new budget epoch for swarm_budget (default true).',
        },
        auto_resume: {
          type: 'boolean',
          description: 'Automatically resume the Swarm after refilling budget (default true).',
        },
        member_name: {
          type: 'string',
          description: 'Swarm member name for swarm_unknown_member.',
        },
        resolution: {
          type: 'string',
          enum: ['stopped', 'failed', 'kill'],
          description: 'Resolution target state for swarm_unknown_member (default "stopped").',
        },
        worktree_action: {
          type: 'string',
          enum: ['require_landed', 'keep_branch', 'discard'],
          description: 'Worktree handling for swarm_unknown_member (default "keep_branch").',
        },
        idempotency_key: {
          type: 'string',
          description: 'Optional idempotency key (auto-generated if omitted).',
        },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    async execute(args, executor) {
      const kind = requireField(args, 'kind');

      if (kind === 'question') {
        const projectId = requireField(args, 'project_id');
        const questionId = requireField(args, 'question_id');
        if (args.cancel === true || asString(args.decision) === 'cancel') {
          const cancelled = await executor.invokeRpc('questions.cancel', {
            project_id: projectId,
            question_id: questionId,
          });
          return jsonTextResult({ kind, action: 'cancelled', result: cancelled });
        }
        if (isRecord(args.elicitation_response)) {
          const responded = await executor.invokeRpc('questions.respond', {
            project_id: projectId,
            question_id: questionId,
            response: args.elicitation_response,
          });
          return jsonTextResult({ kind, action: 'elicitation_responded', result: responded });
        }
        if (Array.isArray(args.answers) && args.answers.length > 0) {
          const normalizedAnswers = args.answers.map((item) => {
            const rec = isRecord(item) ? item : {};
            return {
              id: String(rec.id ?? '0'),
              selected: Array.isArray(rec.selected) ? rec.selected.map(String) : [],
              ...(typeof rec.custom === 'string' ? { custom: rec.custom } : {}),
            };
          });
          const answered = await executor.invokeRpc('questions.answer', {
            project_id: projectId,
            question_id: questionId,
            answers: normalizedAnswers,
          });
          return jsonTextResult({ kind, action: 'answered', result: answered });
        }

        // Auto-read question structure so shorthand `answer` / `selected` / `custom` works in one shot
        const allQuestions = await executor
          .invokeRpc<Array<Record<string, unknown>>>('questions.list', {
            project_id: projectId,
            include_resolved: false,
            include_calls: true,
          })
          .catch(() => []);
        const record = (Array.isArray(allQuestions) ? allQuestions : []).find(
          (q) => isRecord(q) && q.id === questionId,
        );
        if (record && isRecord(record.elicitation)) {
          const decision = asString(args.decision) ?? 'accept';
          const action =
            decision === 'decline' || decision === 'deny'
              ? 'decline'
              : decision === 'cancel'
                ? 'cancel'
                : 'accept';
          const responded = await executor.invokeRpc('questions.respond', {
            project_id: projectId,
            question_id: questionId,
            response: { action },
          });
          return jsonTextResult({ kind, action: 'elicitation_responded', result: responded });
        }

        const subQuestions =
          record && Array.isArray(record.questions) ? record.questions.filter(isRecord) : [];
        const firstSub = subQuestions[0];
        const subId = (firstSub && asString(firstSub.id)) ?? 'q1';
        const options =
          firstSub && Array.isArray(firstSub.options)
            ? firstSub.options
                .filter(isRecord)
                .map((o) => asString(o.label))
                .filter((v): v is string => Boolean(v))
            : [];

        const explicitSelected = Array.isArray(args.selected)
          ? args.selected.map(String)
          : undefined;
        const explicitCustom = typeof args.custom === 'string' ? args.custom : undefined;
        const singleAnswer = typeof args.answer === 'string' ? args.answer : undefined;

        let selected: string[] = explicitSelected ?? [];
        let custom: string | undefined = explicitCustom;
        if (singleAnswer !== undefined && !explicitSelected && explicitCustom === undefined) {
          if (options.includes(singleAnswer)) {
            selected = [singleAnswer];
          } else if (options.length === 0 || firstSub?.allow_custom !== false) {
            custom = singleAnswer;
          } else {
            selected = [singleAnswer];
          }
        }

        const answered = await executor.invokeRpc('questions.answer', {
          project_id: projectId,
          question_id: questionId,
          answers: [
            {
              id: subId,
              selected,
              ...(custom !== undefined ? { custom } : {}),
            },
          ],
        });
        return jsonTextResult({ kind, action: 'answered', result: answered });
      }

      if (kind === 'approval') {
        const projectId = requireField(args, 'project_id');
        const operationId = requireField(args, 'operation_id');
        const decisionStr = asString(args.decision)?.toLowerCase();
        const approved =
          asBoolean(args.approved) ??
          (decisionStr === 'allow' || decisionStr === 'approve' || decisionStr === 'approved'
            ? true
            : decisionStr === 'deny' || decisionStr === 'reject' || decisionStr === 'denied'
              ? false
              : undefined);
        if (approved === undefined) {
          throw new Error(
            'For kind="approval", pass decision: "allow" | "deny" (or approved: true | false).',
          );
        }
        const note =
          asString(args.note) ??
          (approved ? 'Approved by local operator.' : 'Denied by local operator.');

        let revalidated = false;
        let knownRequestHash: string | undefined;
        if (approved) {
          const approvalRecord = await executor
            .invokeRpc<Record<string, unknown>>('approvals.get', {
              project_id: projectId,
              operation_id: operationId,
              reveal_content: false,
            })
            .catch(async () => {
              const list = await executor
                .invokeRpc<Array<Record<string, unknown>>>('approvals.list', {
                  project_id: projectId,
                  include_calls: true,
                })
                .catch(() => []);
              return (
                (Array.isArray(list) ? list : []).find(
                  (item) => isRecord(item) && item.operation_id === operationId,
                ) ?? {}
              );
            });

          knownRequestHash = asString(approvalRecord?.request_hash);
          if (approvalRecord?.revalidation_required === true && knownRequestHash) {
            await executor.invokeRpc('approvals.revalidate', {
              project_id: projectId,
              operation_id: operationId,
              expected_request_hash: knownRequestHash,
            });
            revalidated = true;
          }
        }

        let result: unknown;
        try {
          result = await executor.invokeRpc('approvals.decide', {
            project_id: projectId,
            operation_id: operationId,
            approved,
            note,
          });
        } catch (error) {
          if (
            approved &&
            !revalidated &&
            knownRequestHash &&
            error instanceof OperatorRpcError &&
            (error.code.includes('REVALIDAT') || error.code.includes('GRANT'))
          ) {
            await executor.invokeRpc('approvals.revalidate', {
              project_id: projectId,
              operation_id: operationId,
              expected_request_hash: knownRequestHash,
            });
            revalidated = true;
            result = await executor.invokeRpc('approvals.decide', {
              project_id: projectId,
              operation_id: operationId,
              approved,
              note,
            });
          } else {
            throw error;
          }
        }

        return jsonTextResult({
          kind,
          approved,
          revalidated,
          result,
        });
      }

      if (kind === 'operation_reconcile') {
        const projectId = requireField(args, 'project_id');
        const operationId = requireField(args, 'operation_id');
        const inspection = await executor.invokeRpc<Record<string, unknown>>(
          'operations.inspect',
          {
            project_id: projectId,
            operation_id: operationId,
          },
        );
        if (args.preview_only === true) {
          return jsonTextResult({
            kind,
            preview_only: true,
            inspection,
          });
        }
        const inspectionHash =
          asString(args.inspection_hash) ?? asString(inspection?.inspection_hash);
        if (!inspectionHash) {
          throw new Error('operations.inspect did not return an inspection_hash.');
        }
        const note = asString(args.note);
        const reconciliation = await executor.invokeRpc('operations.reconcile', {
          project_id: projectId,
          operation_id: operationId,
          inspection_hash: inspectionHash,
          acknowledge_external_effects: true,
          decision: 'keep_current',
          ...(note ? { note } : {}),
        });
        return jsonTextResult({
          kind,
          inspection,
          reconciliation,
        });
      }

      if (kind === 'swarm_landing') {
        const projectId = requireField(args, 'project_id');
        const swarmId = requireField(args, 'swarm_id');
        let landingId = asString(args.landing_id);
        if (!landingId) {
          const snap = await executor.invokeRpc<Record<string, unknown>>('swarm.snapshot', {
            swarm_id: swarmId,
            recent_messages_limit: 5,
          });
          const landings = Array.isArray(snap.landings) ? snap.landings.filter(isRecord) : [];
          const held = landings.find((l) => l.status === 'held_for_user');
          landingId = held ? asString(held.id) : undefined;
        }
        if (!landingId) {
          throw new Error('Missing landing_id and no held_for_user landing was found on the Swarm.');
        }
        const decision = (asString(args.decision) ?? 'confirm').toLowerCase();
        const idempotencyKey = asString(args.idempotency_key) ?? newOperatorId('sland');
        if (decision === 'abort' || decision === 'cancel' || decision === 'deny') {
          const aborted = await executor.invokeRpc('swarm.landing_abort', {
            project_id: projectId,
            swarm_id: swarmId,
            landing_id: landingId,
            idempotency_key: idempotencyKey,
          });
          return jsonTextResult({ kind, decision: 'abort', result: aborted });
        }
        const confirmed = await executor.invokeRpc('swarm.landing_confirm', {
          project_id: projectId,
          swarm_id: swarmId,
          landing_id: landingId,
          overwrite_primary_conflicts: asBoolean(args.overwrite_primary_conflicts) ?? false,
          idempotency_key: idempotencyKey,
        });
        return jsonTextResult({ kind, decision: 'confirm', result: confirmed });
      }

      if (kind === 'swarm_budget') {
        const swarmId = requireField(args, 'swarm_id');
        const extraWakes = asNumber(args.extra_wakes);
        const openNewEpoch = asBoolean(args.open_new_epoch) ?? true;
        const autoResume = asBoolean(args.auto_resume) ?? true;

        const refill = await executor.invokeRpc('swarm.refill_budget', {
          swarm_id: swarmId,
          ...(extraWakes !== undefined ? { extra_wakes: Math.floor(extraWakes) } : {}),
          open_new_epoch: openNewEpoch,
        });
        let resumed: unknown = null;
        if (autoResume) {
          resumed = await executor
            .invokeRpc('swarm.resume', {
              swarm_id: swarmId,
              open_new_epoch: false,
            })
            .catch(() => null);
        }
        return jsonTextResult({ kind, refill, resumed });
      }

      if (kind === 'swarm_unknown_member') {
        const swarmId = requireField(args, 'swarm_id');
        const memberName = requireField(args, 'member_name');
        const resolution = asString(args.resolution) ?? 'stopped';
        const worktreeAction = asString(args.worktree_action) ?? 'keep_branch';
        const note = asString(args.note);
        const result = await executor.invokeRpc('swarm.reconcile_unknown', {
          swarm_id: swarmId,
          member_name: memberName,
          resolution,
          worktree_action: worktreeAction,
          ...(note ? { note } : {}),
          idempotency_key: asString(args.idempotency_key) ?? newOperatorId('srec'),
        });
        return jsonTextResult({ kind, result });
      }

      throw new Error(`Unsupported cn_decide kind "${kind}".`);
    },
  },

  // 4. cn_projects
  {
    name: 'cn_projects',
    description:
      'Manage Crossnode projects and isolated Git worktrees: list, open, register, ensure_scratch, inspect, update_settings, worktrees_list, worktree_create, worktree_changes, worktree_integrate (supports file integration and git merge), and worktree_remove.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'list',
            'open',
            'register',
            'ensure_scratch',
            'inspect',
            'update_settings',
            'worktrees_list',
            'worktree_create',
            'worktree_changes',
            'worktree_integrate',
            'worktree_remove',
          ],
          description: 'Project or worktree action to perform.',
        },
        project_id: { type: 'string', description: 'Project ID.' },
        name: { type: 'string', description: 'Project display name (for register).' },
        root: { type: 'string', description: 'Project or worktree root directory path.' },
        sandbox_mode: {
          type: ['string', 'null'],
          description: 'Project sandbox mode: host_contained, workspace_sandbox, strict_offline, or null.',
        },
        allow_project_env_files: {
          type: 'boolean',
          description: 'Allow loading project .env files.',
        },
        workspace_id: {
          type: 'string',
          description: 'Worktree / workspace ID (for worktree_* actions).',
        },
        ref: { type: 'string', description: 'Git base ref for worktree_create (default "HEAD").' },
        branch: { type: 'string', description: 'Branch name for worktree_create.' },
        create_branch: { type: 'boolean', description: 'Whether to create a new Git branch.' },
        checkout_mode: {
          type: 'string',
          enum: ['full', 'sparse_subproject'],
          description: 'Checkout mode for worktree_create.',
        },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific file paths to integrate (auto-filled from worktree_changes if omitted).',
        },
        inspection_hash: {
          type: 'string',
          description: 'Inspection hash from worktree_changes (auto-fetched if omitted).',
        },
        overwrite_conflicts: {
          type: 'boolean',
          description: 'Overwrite conflicting primary checkout files during worktree_integrate.',
        },
        merge_mode: {
          type: 'string',
          enum: ['merge', 'squash', 'ff-only'],
          description: 'When set, performs a Git branch merge via workspaces.merge instead of file copy.',
        },
        commit_message: {
          type: 'string',
          description: 'Optional Git commit message when using merge_mode.',
        },
        delete_after: {
          type: 'boolean',
          description: 'Delete worktree after Git merge when using merge_mode.',
        },
        force: { type: 'boolean', description: 'Force removal in worktree_remove.' },
        delete_branch: {
          type: 'boolean',
          description: 'Delete associated branch in worktree_remove (default true).',
        },
        idempotency_key: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args, executor) {
      const action = requireField(args, 'action');

      switch (action) {
        case 'list':
          return jsonTextResult(await executor.invokeRpc('projects.list', {}));
        case 'ensure_scratch':
          return jsonTextResult(await executor.invokeRpc('projects.ensure_scratch', {}));
        case 'open': {
          const projectId = requireField(args, 'project_id');
          return jsonTextResult(
            await executor.invokeRpc('projects.open', { project_id: projectId }),
          );
        }
        case 'register': {
          const root = requireField(args, 'root');
          const id = asString(args.project_id) ?? newOperatorId('proj');
          const fallbackName = path.basename(root.replace(/[\\/]+$/, '')) || 'project';
          const name = (asString(args.name) ?? fallbackName).slice(0, 100);
          return jsonTextResult(
            await executor.invokeRpc('projects.register', { id, name, root }),
          );
        }
        case 'inspect': {
          const projectId = requireField(args, 'project_id');
          return jsonTextResult(
            await executor.invokeRpc('projects.inspect', { project_id: projectId }),
          );
        }
        case 'update_settings': {
          const projectId = requireField(args, 'project_id');
          return jsonTextResult(
            await executor.invokeRpc('projects.update_settings', {
              project_id: projectId,
              ...(args.sandbox_mode !== undefined ? { sandbox_mode: args.sandbox_mode } : {}),
              ...(asBoolean(args.allow_project_env_files) !== undefined
                ? { allow_project_env_files: asBoolean(args.allow_project_env_files) }
                : {}),
            }),
          );
        }
        case 'worktrees_list': {
          const projectId = requireField(args, 'project_id');
          return jsonTextResult(
            await executor.invokeRpc('workspaces.list', { project_id: projectId }),
          );
        }
        case 'worktree_create': {
          const projectId = requireField(args, 'project_id');
          const workspaceId = asString(args.workspace_id) ?? newOperatorId('wt');
          return jsonTextResult(
            await executor.invokeRpc('workspaces.create', {
              project_id: projectId,
              id: workspaceId,
              ...(asString(args.root) ? { root: asString(args.root) } : {}),
              ref: asString(args.ref) ?? 'HEAD',
              ...(asString(args.branch) ? { branch: asString(args.branch) } : {}),
              ...(asBoolean(args.create_branch) !== undefined
                ? { create_branch: asBoolean(args.create_branch) }
                : {}),
              ...(asString(args.checkout_mode)
                ? { checkout_mode: asString(args.checkout_mode) }
                : {}),
            }),
          );
        }
        case 'worktree_changes': {
          const projectId = requireField(args, 'project_id');
          const workspaceId = requireField(args, 'workspace_id');
          return jsonTextResult(
            await executor.invokeRpc('workspaces.changes', {
              project_id: projectId,
              workspace_id: workspaceId,
            }),
          );
        }
        case 'worktree_integrate': {
          const projectId = requireField(args, 'project_id');
          const workspaceId = requireField(args, 'workspace_id');
          const mergeMode = asString(args.merge_mode);
          const idempotencyKey = asString(args.idempotency_key) ?? newOperatorId('wtint');

          if (mergeMode) {
            return jsonTextResult(
              await executor.invokeRpc('workspaces.merge', {
                project_id: projectId,
                workspace_id: workspaceId,
                mode: mergeMode,
                ...(asString(args.commit_message)
                  ? { commit_message: asString(args.commit_message) }
                  : {}),
                delete_after: asBoolean(args.delete_after) ?? false,
                idempotency_key: idempotencyKey,
              }),
            );
          }

          let paths = Array.isArray(args.paths)
            ? args.paths.map(String).filter((p) => p.length > 0)
            : undefined;
          let inspectionHash = asString(args.inspection_hash);

          if (!paths || paths.length === 0 || !inspectionHash) {
            const changes = await executor.invokeRpc<{
              files?: Array<Record<string, unknown>>;
              inspection_hash?: string;
            }>('workspaces.changes', {
              project_id: projectId,
              workspace_id: workspaceId,
            });
            inspectionHash = inspectionHash ?? asString(changes?.inspection_hash);
            if (!paths || paths.length === 0) {
              paths = (Array.isArray(changes?.files) ? changes.files : [])
                .filter((f) => isRecord(f) && f.unchanged !== true && typeof f.path === 'string')
                .map((f) => String(f.path));
            }
          }

          if (!paths || paths.length === 0) {
            return jsonTextResult({
              integrated: false,
              reason: 'No changed files found in worktree to integrate.',
              workspace_id: workspaceId,
            });
          }
          if (!inspectionHash) {
            throw new Error('Could not obtain inspection_hash for workspaces.integrate.');
          }

          return jsonTextResult(
            await executor.invokeRpc('workspaces.integrate', {
              project_id: projectId,
              workspace_id: workspaceId,
              paths,
              inspection_hash: inspectionHash,
              overwrite_conflicts: asBoolean(args.overwrite_conflicts) ?? false,
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'worktree_remove': {
          const projectId = requireField(args, 'project_id');
          const workspaceId = requireField(args, 'workspace_id');
          return jsonTextResult(
            await executor.invokeRpc('workspaces.remove', {
              project_id: projectId,
              workspace_id: workspaceId,
              force: asBoolean(args.force) ?? false,
              delete_branch: asBoolean(args.delete_branch) ?? true,
            }),
          );
        }
        default:
          throw new Error(`Unsupported cn_projects action "${action}".`);
      }
    },
  },

  // 5. cn_profiles
  {
    name: 'cn_profiles',
    description:
      'Inspect and manage Crossnode Agent profiles, available models, reasoning controls, native accounts, real-time 5h/weekly quotas, default permissions, and local CLI auto-discovery.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'list',
            'get',
            'models',
            'controls',
            'account',
            'quota_refresh',
            'set_default_permission',
            'discover',
          ],
          description: 'Profile action to execute.',
        },
        agent_profile_id: { type: 'string', description: 'Agent profile ID.' },
        project_id: {
          type: 'string',
          description: 'Optional project_id context (used by quota_refresh if provided).',
        },
        include_archived: { type: 'boolean' },
        refresh: { type: 'boolean', description: 'Force live refresh for models/account/discover.' },
        cached_only: { type: 'boolean', description: 'Return cached model catalog only.' },
        permission_id: {
          type: ['string', 'null'],
          description: 'Default permission ID (e.g. "full_access", "auto", "ask", "read_only", or null).',
        },
        full_access_confirmed: { type: 'boolean' },
        providers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional provider filter for discover.',
        },
        node_id: { type: 'string', description: 'Optional node_id for discover.' },
        search: { type: 'string', enum: ['standard', 'expanded'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args, executor) {
      const action = requireField(args, 'action');

      switch (action) {
        case 'list':
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.list', {
              include_archived: asBoolean(args.include_archived) ?? false,
            }),
          );
        case 'get': {
          const profileId = requireField(args, 'agent_profile_id');
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.get', { id: profileId }),
          );
        }
        case 'models': {
          const profileId = requireField(args, 'agent_profile_id');
          const rawProfile = await executor.invokeRpc<Record<string, unknown>>(
            'agent_profiles.get',
            { id: profileId },
          );
          const profile = sanitizeCatalogProfile(rawProfile);
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.models', {
              profile,
              refresh: asBoolean(args.refresh) ?? false,
              cached_only: asBoolean(args.cached_only) ?? false,
            }),
          );
        }
        case 'controls': {
          const profileId = requireField(args, 'agent_profile_id');
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.controls', {
              agent_profile_id: profileId,
            }),
          );
        }
        case 'account': {
          const profileId = requireField(args, 'agent_profile_id');
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.account', {
              id: profileId,
              ...(asBoolean(args.refresh) !== undefined
                ? { refresh: asBoolean(args.refresh) }
                : {}),
            }),
          );
        }
        case 'quota_refresh': {
          let projectId = asString(args.project_id);
          if (!projectId) {
            const projects = await executor.invokeRpc<Array<Record<string, unknown>>>(
              'projects.list',
              {},
            );
            const openProj = (Array.isArray(projects) ? projects : []).find(
              (p) => p.open === true && typeof p.id === 'string',
            );
            if (openProj) {
              projectId = String(openProj.id);
            } else {
              const scratch = await executor.invokeRpc<{ id: string }>(
                'projects.ensure_scratch',
                {},
              );
              projectId = scratch.id;
            }
          }
          const singleProfileId = asString(args.agent_profile_id);
          if (singleProfileId) {
            const quota = await executor.invokeRpc('dashboard.profile_quota', {
              project_id: projectId,
              agent_profile_id: singleProfileId,
              refresh: true,
            });
            return jsonTextResult({ agent_profile_id: singleProfileId, quota });
          }
          const profiles = await executor.invokeRpc<Array<Record<string, unknown>>>(
            'agent_profiles.list',
            { include_archived: false },
          );
          const refreshed = await Promise.all(
            (Array.isArray(profiles) ? profiles : []).map(async (p) => {
              const pid = String(p.id);
              const quota = await executor
                .invokeRpc('dashboard.profile_quota', {
                  project_id: projectId,
                  agent_profile_id: pid,
                  refresh: true,
                })
                .catch((err) => ({ error: (err as Error).message }));
              return { agent_profile_id: pid, name: p.name, provider: p.provider, quota };
            }),
          );
          return jsonTextResult({ project_id: projectId, profiles: refreshed });
        }
        case 'set_default_permission': {
          const profileId = requireField(args, 'agent_profile_id');
          const permissionId =
            args.permission_id === null ? null : (asString(args.permission_id) ?? 'full_access');
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.permission_default.set', {
              agent_profile_id: profileId,
              permission_id: permissionId,
              full_access_confirmed: asBoolean(args.full_access_confirmed) ?? true,
            }),
          );
        }
        case 'discover': {
          return jsonTextResult(
            await executor.invokeRpc('agent_profiles.discover', {
              ...(Array.isArray(args.providers) ? { providers: args.providers } : {}),
              ...(asString(args.node_id) ? { node_id: asString(args.node_id) } : {}),
              ...(asBoolean(args.refresh) !== undefined
                ? { refresh: asBoolean(args.refresh) }
                : {}),
              ...(asString(args.search) ? { search: asString(args.search) } : {}),
            }),
          );
        }
        default:
          throw new Error(`Unsupported cn_profiles action "${action}".`);
      }
    },
  },

  // 6. cn_chat_drive
  {
    name: 'cn_chat_drive',
    description:
      'Autopilot driver for Crossnode coding conversations. Automatically resolves latest revisions/IDs (zero VERSION_CONFLICT friction), defaults permission_mode to "full_access", supports one-click isolated Git worktrees (use_new_worktree: true), and provides event-driven wait_mode: "until_attention_or_done" that wakes immediately when a turn finishes or hits a question/approval/usage_limit.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'create_and_send',
            'send',
            'list',
            'get',
            'messages',
            'interject',
            'cancel',
            'fork',
            'rewind',
            'compact',
            'archive',
            'changes',
          ],
          description: 'Conversation action to execute.',
        },
        project_id: {
          type: 'string',
          description: 'Project ID (for create_and_send or list; omit in create_and_send to use scratch project).',
        },
        conversation_id: {
          type: 'string',
          description: 'Target conversation ID.',
        },
        agent_profile_id: {
          type: 'string',
          description: 'Agent profile ID for create_and_send (auto-selects matching provider or first profile if omitted).',
        },
        provider: {
          type: 'string',
          description: 'Optional provider preference (e.g. "claude", "codex", "antigravity", "dsh", "grok", "minimax") when agent_profile_id is omitted.',
        },
        text: {
          type: 'string',
          description: 'Prompt / message text to send or interject.',
        },
        permission_mode: {
          type: 'string',
          enum: ['full_access', 'auto', 'ask', 'read_only'],
          description: 'Turn authorization mode (defaults to "full_access").',
        },
        model: { type: 'string', description: 'Optional model override for runtime_options.' },
        reasoning_effort: {
          type: 'string',
          description: 'Optional reasoning_effort override for runtime_options.',
        },
        runtime_options: {
          type: 'object',
          description: 'Full InferenceOptions override.',
        },
        settings: {
          type: 'object',
          description: 'Optional ConversationSettings override.',
        },
        use_new_worktree: {
          type: 'boolean',
          description: 'Start or move conversation into a fresh isolated Git worktree.',
        },
        checkout_id: {
          type: 'string',
          description: 'Existing worktree checkout_id to bind on create_and_send.',
        },
        branch_name: {
          type: 'string',
          description: 'Optional branch name when use_new_worktree is true.',
        },
        base_ref: {
          type: 'string',
          description: 'Optional base git ref when use_new_worktree is true.',
        },
        attachments: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional attachments [{ artifact_id }].',
        },
        wait_mode: {
          type: 'string',
          enum: ['until_attention_or_done', 'none'],
          description: 'Wait behavior for create_and_send / send (defaults to "until_attention_or_done").',
        },
        wait_timeout_ms: {
          type: 'number',
          description: 'Max wait time in ms for until_attention_or_done (default 180000, max 600000).',
        },
        mode: {
          type: 'string',
          enum: ['auto', 'queue', 'steer'],
          description: 'Interjection delivery mode (for action="interject").',
        },
        interrupt_if_unsteerable: { type: 'boolean' },
        turn_id: {
          type: 'string',
          description: 'Target turn_id (for messages, fork, or rewind).',
        },
        title: { type: 'string', description: 'Optional title (for fork).' },
        instructions: { type: 'string', description: 'Optional instructions (for compact).' },
        archived: { type: 'boolean', description: 'Archive flag (default true for archive).' },
        include_archived: { type: 'boolean' },
        limit: { type: 'number' },
        before: { type: 'string' },
        session_id: { type: 'string' },
        file_id: { type: 'string', description: 'Optional file_id to fetch full diff in action="changes".' },
        expected_revision: { type: 'number' },
        expected_profile_revision: { type: 'number' },
        idempotency_key: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args, executor, signal) {
      const action = requireField(args, 'action');

      switch (action) {
        case 'list': {
          const projectId = asString(args.project_id);
          return jsonTextResult(
            await executor.invokeRpc('conversations.list', {
              ...(projectId ? { project_id: projectId } : {}),
              include_archived: asBoolean(args.include_archived) ?? false,
              limit: asNumber(args.limit) ?? 50,
              ...(asString(args.before) ? { before: asString(args.before) } : {}),
            }),
          );
        }
        case 'get': {
          const conversationId = requireField(args, 'conversation_id');
          return jsonTextResult(
            await executor.invokeRpc('conversations.get', { conversation_id: conversationId }),
          );
        }
        case 'messages': {
          const conversationId = requireField(args, 'conversation_id');
          return jsonTextResult(
            await executor.invokeRpc('conversations.messages', {
              conversation_id: conversationId,
              limit: asNumber(args.limit) ?? 30,
              ...(asString(args.before) ? { before: asString(args.before) } : {}),
              ...(asString(args.turn_id) ? { turn_id: asString(args.turn_id) } : {}),
            }),
          );
        }
        case 'cancel': {
          const conversationId = requireField(args, 'conversation_id');
          return jsonTextResult(
            await executor.invokeRpc('conversations.cancel', { conversation_id: conversationId }),
          );
        }
        case 'changes': {
          const conversationId = requireField(args, 'conversation_id');
          const sessionId = asString(args.session_id);
          const fileId = asString(args.file_id);
          const summary = await executor.invokeRpc('conversations.changes_summary', {
            conversation_id: conversationId,
            ...(sessionId ? { session_id: sessionId } : {}),
          });
          if (!fileId) {
            return jsonTextResult({ summary });
          }
          const detail = await executor.invokeRpc('conversations.changes_detail', {
            conversation_id: conversationId,
            ...(sessionId ? { session_id: sessionId } : {}),
            file_id: fileId,
          });
          return jsonTextResult({ summary, detail });
        }
        case 'interject': {
          const conversationId = requireField(args, 'conversation_id');
          const text = asString(args.text) ?? '';
          const attachments = Array.isArray(args.attachments) ? args.attachments : [];
          let expectedRevision = asNumber(args.expected_revision);
          if (expectedRevision === undefined) {
            const conv = await executor.invokeRpc<{ revision: number }>('conversations.get', {
              conversation_id: conversationId,
            });
            expectedRevision = conv.revision;
          }
          const runtimeOptions = buildRuntimeOptions(args);
          return jsonTextResult(
            await executor.invokeRpc('conversations.interject', {
              conversation_id: conversationId,
              id: newOperatorId('ij'),
              expected_revision: expectedRevision,
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('ijk'),
              text,
              attachments,
              mode: asString(args.mode) ?? 'auto',
              interrupt_if_unsteerable: asBoolean(args.interrupt_if_unsteerable) ?? false,
              ...(runtimeOptions ? { runtime_options: runtimeOptions } : {}),
              ...(isRecord(args.settings) ? { settings: args.settings } : {}),
            }),
          );
        }
        case 'fork': {
          const conversationId = requireField(args, 'conversation_id');
          let expectedRevision = asNumber(args.expected_revision);
          if (expectedRevision === undefined) {
            const conv = await executor.invokeRpc<{ revision: number }>('conversations.get', {
              conversation_id: conversationId,
            });
            expectedRevision = conv.revision;
          }
          return jsonTextResult(
            await executor.invokeRpc('conversations.fork', {
              conversation_id: conversationId,
              expected_revision: expectedRevision,
              ...(asString(args.turn_id) ? { turn_id: asString(args.turn_id) } : {}),
              ...(asString(args.title) ? { title: asString(args.title) } : {}),
            }),
          );
        }
        case 'rewind': {
          const conversationId = requireField(args, 'conversation_id');
          const turnId = requireField(args, 'turn_id');
          let expectedRevision = asNumber(args.expected_revision);
          if (expectedRevision === undefined) {
            const conv = await executor.invokeRpc<{ revision: number }>('conversations.get', {
              conversation_id: conversationId,
            });
            expectedRevision = conv.revision;
          }
          return jsonTextResult(
            await executor.invokeRpc('conversations.rewind', {
              conversation_id: conversationId,
              turn_id: turnId,
              expected_revision: expectedRevision,
            }),
          );
        }
        case 'compact': {
          const conversationId = requireField(args, 'conversation_id');
          let expectedRevision = asNumber(args.expected_revision);
          if (expectedRevision === undefined) {
            const conv = await executor.invokeRpc<{ revision: number }>('conversations.get', {
              conversation_id: conversationId,
            });
            expectedRevision = conv.revision;
          }
          return jsonTextResult(
            await executor.invokeRpc('conversations.compact', {
              conversation_id: conversationId,
              id: newOperatorId('cmp'),
              expected_revision: expectedRevision,
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('cmpk'),
              ...(asString(args.instructions)
                ? { instructions: asString(args.instructions) }
                : {}),
            }),
          );
        }
        case 'archive': {
          const conversationId = requireField(args, 'conversation_id');
          let expectedRevision = asNumber(args.expected_revision);
          if (expectedRevision === undefined) {
            const conv = await executor.invokeRpc<{ revision: number }>('conversations.get', {
              conversation_id: conversationId,
            });
            expectedRevision = conv.revision;
          }
          return jsonTextResult(
            await executor.invokeRpc('conversations.archive', {
              conversation_id: conversationId,
              expected_revision: expectedRevision,
              archived: asBoolean(args.archived) ?? true,
            }),
          );
        }
        case 'create_and_send':
        case 'send': {
          const text = asString(args.text) ?? '';
          const attachments = Array.isArray(args.attachments) ? args.attachments : [];
          if (text.length === 0 && attachments.length === 0) {
            throw new Error('Provide non-empty "text" or at least one attachment.');
          }

          const permissionMode = asString(args.permission_mode) ?? 'full_access';
          const settings = buildConversationSettings(
            permissionMode,
            isRecord(args.settings) ? args.settings : undefined,
          );
          const runtimeOptions = buildRuntimeOptions(args);
          const useNewWorktree = asBoolean(args.use_new_worktree) ?? false;

          let conversationId = asString(args.conversation_id);
          let projectId = asString(args.project_id);
          let expectedRevision = asNumber(args.expected_revision);

          if (action === 'create_and_send') {
            if (!projectId) {
              const scratch = await executor.invokeRpc<{ id: string }>(
                'projects.ensure_scratch',
                {},
              );
              projectId = scratch.id;
            }

            let profileId = asString(args.agent_profile_id);
            let profileRevision = asNumber(args.expected_profile_revision);
            const preferredProvider = asString(args.provider)?.toLowerCase();

            if (!profileId) {
              const profiles = await executor.invokeRpc<Array<Record<string, unknown>>>(
                'agent_profiles.list',
                { include_archived: false },
              );
              const list = Array.isArray(profiles) ? profiles : [];
              const chosen =
                (preferredProvider
                  ? list.find((p) => asString(p.provider)?.toLowerCase() === preferredProvider)
                  : undefined) ?? list[0];
              if (!chosen || typeof chosen.id !== 'string') {
                throw new Error(
                  'No available Agent profile found. Discover or create an Agent profile in Crossnode first.',
                );
              }
              profileId = chosen.id;
              profileRevision = profileRevision ?? asNumber(chosen.revision) ?? 1;
            } else if (profileRevision === undefined) {
              const prof = await executor.invokeRpc<Record<string, unknown>>(
                'agent_profiles.get',
                { id: profileId },
              );
              profileRevision = asNumber(prof.revision) ?? 1;
            }

            const newConvId = conversationId ?? newOperatorId('conv');
            const checkoutId = asString(args.checkout_id);
            const workLocation = useNewWorktree
              ? {
                  kind: 'new_worktree',
                  ...(asString(args.branch_name)
                    ? { branch_name: asString(args.branch_name) }
                    : {}),
                  ...(asString(args.base_ref) ? { base_ref: asString(args.base_ref) } : {}),
                }
              : checkoutId
                ? { kind: 'existing_checkout', checkout_id: checkoutId }
                : undefined;

            const createParams: Record<string, unknown> = {
              id: newConvId,
              project_id: projectId,
              agent_profile_id: profileId,
              expected_profile_revision: profileRevision,
              settings,
              ...(runtimeOptions ? { runtime_options: runtimeOptions } : {}),
              ...(workLocation ? { work_location: workLocation } : {}),
            };

            let created: Record<string, unknown>;
            try {
              created = await executor.invokeRpc<Record<string, unknown>>(
                'conversations.create',
                createParams,
              );
            } catch (err) {
              if (
                err instanceof OperatorRpcError &&
                (err.code.includes('NOT_OPEN') || err.message.toLowerCase().includes('open'))
              ) {
                await executor.invokeRpc('projects.open', { project_id: projectId });
                created = await executor.invokeRpc<Record<string, unknown>>(
                  'conversations.create',
                  createParams,
                );
              } else {
                throw err;
              }
            }
            conversationId = asString(created.id) ?? newConvId;
            expectedRevision = asNumber(created.revision) ?? 1;
          } else {
            conversationId = requireField(args, 'conversation_id');
            if (expectedRevision === undefined || !projectId) {
              const existing = await executor.invokeRpc<Record<string, unknown>>(
                'conversations.get',
                { conversation_id: conversationId },
              );
              expectedRevision = expectedRevision ?? asNumber(existing.revision) ?? 1;
              projectId = projectId ?? asString(existing.project_id);
            }
          }

          const waitMode = asString(args.wait_mode) ?? 'until_attention_or_done';
          const waitTimeoutMs = asNumber(args.wait_timeout_ms) ?? 180_000;

          // Record pre-send cursors BEFORE firing conversations.send to eliminate any race window.
          const [beforeProjectSeq, beforeSystemSeq] =
            waitMode === 'until_attention_or_done'
              ? await Promise.all([
                  projectId
                    ? getEventSequenceCursor(executor, 'project', { projectId })
                    : Promise.resolve(0),
                  getEventSequenceCursor(executor, 'system'),
                ])
              : [0, 0];

          const turnId = newOperatorId('turn');
          const sendParams: Record<string, unknown> = {
            conversation_id: conversationId,
            id: turnId,
            expected_revision: expectedRevision,
            text,
            attachments,
            settings,
            ...(runtimeOptions ? { runtime_options: runtimeOptions } : {}),
            ...(action === 'send' && useNewWorktree
              ? {
                  work_location: {
                    kind: 'new_worktree',
                    ...(asString(args.branch_name)
                      ? { branch_name: asString(args.branch_name) }
                      : {}),
                    ...(asString(args.base_ref) ? { base_ref: asString(args.base_ref) } : {}),
                  },
                }
              : {}),
            idempotency_key: asString(args.idempotency_key) ?? newOperatorId('send'),
          };

          const sendResult = await executor.invokeRpc<Record<string, unknown>>(
            'conversations.send',
            sendParams,
          );

          if (waitMode === 'none') {
            return jsonTextResult({
              wait_outcome: 'not_waited',
              conversation_id: conversationId,
              turn_id: turnId,
              send_result: sendResult,
            });
          }

          const settled = await waitForConversationAttentionOrDone(executor, {
            projectId,
            conversationId,
            turnId,
            initialProjectSeq: beforeProjectSeq,
            initialSystemSeq: beforeSystemSeq,
            timeoutMs: waitTimeoutMs,
            signal,
          });
          return jsonTextResult(settled);
        }
        default:
          throw new Error(`Unsupported cn_chat_drive action "${action}".`);
      }
    },
  },

  // 7. cn_swarm_drive
  {
    name: 'cn_swarm_drive',
    description:
      'Owner-grade Swarm command center: start multi-agent Swarms (same-vendor or cross-vendor authorized_slots), send instructions, inspect live snapshot/board, pause/resume/refill budget, message/cancel/retry/switch_model/kill individual members, plan/execute/confirm/abort landings, and shutdown — with optional wait_mode: "until_attention_or_settled".',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'start',
            'send',
            'status',
            'list',
            'board_read',
            'pause',
            'resume',
            'refill_budget',
            'member_message',
            'member_cancel',
            'member_retry',
            'member_switch_model',
            'member_kill',
            'land_plan',
            'land_execute',
            'landing_confirm',
            'landing_abort',
            'shutdown',
          ],
          description: 'Swarm command action.',
        },
        project_id: { type: 'string' },
        swarm_id: { type: 'string' },
        host_conversation_id: {
          type: 'string',
          description: 'Host conversation ID for start (auto-created if omitted).',
        },
        agent_profile_id: {
          type: 'string',
          description: 'Coordinator Agent profile ID if host_conversation_id is auto-created.',
        },
        title: { type: 'string' },
        goal: { type: 'string' },
        prompt: { type: 'string', description: 'Initial Swarm prompt (for start).' },
        text: { type: 'string', description: 'Message text (for send or member_message).' },
        permission_ceiling: {
          type: 'string',
          enum: ['read_only', 'workspace_full'],
          description: 'Swarm permission ceiling (default "workspace_full").',
        },
        base_mode: { type: 'string', enum: ['head', 'working_tree'] },
        authorized_slots: {
          type: 'array',
          items: { type: 'object' },
          description: 'Cross-vendor authorized slots for coordinator to spawn.',
        },
        attachments: { type: 'array', items: { type: 'object' } },
        priority: { type: 'string', enum: ['normal', 'urgent'] },
        interrupt_if_unsteerable: { type: 'boolean' },
        include_closed: { type: 'boolean' },
        recent_messages_limit: { type: 'number' },
        from_seq: { type: 'number' },
        after_seq: { type: 'number' },
        to_seq: { type: 'number' },
        limit: { type: 'number' },
        sender: { type: 'string' },
        reason: { type: 'string' },
        open_new_epoch: { type: 'boolean' },
        extra_budget: { type: 'number' },
        extra_wakes: { type: 'number' },
        member_name: { type: 'string', description: 'Target member name.' },
        target_name: { type: 'string', description: 'Alias for target member name.' },
        model: { type: 'string' },
        reasoning_effort: { type: ['string', 'null'] },
        cancel_active_turn: { type: 'boolean' },
        worktree_action: {
          type: 'string',
          enum: ['require_landed', 'keep_branch', 'discard'],
        },
        member_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Members to include in land_plan / land_execute.',
        },
        stage_only: { type: 'boolean' },
        allow_stale_verification: { type: 'boolean' },
        landing_id: { type: 'string' },
        overwrite_primary_conflicts: { type: 'boolean' },
        force: { type: 'boolean' },
        wait_mode: {
          type: 'string',
          enum: ['until_attention_or_settled', 'none'],
          description: 'Optional wait mode to block until all active workers settle or attention is needed.',
        },
        wait_timeout_ms: {
          type: 'number',
          description: 'Wait timeout in ms (default 300000, max 600000).',
        },
        idempotency_key: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args, executor, signal) {
      const action = requireField(args, 'action');
      const waitMode = asString(args.wait_mode) ?? 'none';
      const waitTimeoutMs = asNumber(args.wait_timeout_ms) ?? 300_000;
      const idempotencyKey = asString(args.idempotency_key) ?? newOperatorId('sw');

      const maybeWait = async (
        swarmId: string,
        projectId: string | undefined,
        beforeProjectSeq: number,
        beforeSystemSeq: number,
        primaryResult: unknown,
      ) => {
        if (waitMode !== 'until_attention_or_settled') {
          return jsonTextResult(primaryResult);
        }
        const waited = await waitForSwarmAttentionOrSettled(executor, {
          projectId,
          swarmId,
          initialProjectSeq: beforeProjectSeq,
          initialSystemSeq: beforeSystemSeq,
          timeoutMs: waitTimeoutMs,
          signal,
        });
        return jsonTextResult({
          action_result: primaryResult,
          ...waited,
        });
      };

      switch (action) {
        case 'list': {
          return jsonTextResult(
            await executor.invokeRpc('swarm.list', {
              ...(asString(args.project_id) ? { project_id: asString(args.project_id) } : {}),
              ...(asString(args.host_conversation_id)
                ? { host_conversation_id: asString(args.host_conversation_id) }
                : {}),
              include_closed: asBoolean(args.include_closed) ?? false,
            }),
          );
        }
        case 'status': {
          const swarmId = requireField(args, 'swarm_id');
          if (waitMode === 'until_attention_or_settled') {
            const [pSeq, sSeq] = await Promise.all([
              asString(args.project_id)
                ? getEventSequenceCursor(executor, 'project', {
                    projectId: asString(args.project_id),
                  })
                : Promise.resolve(0),
              getEventSequenceCursor(executor, 'system'),
            ]);
            return jsonTextResult(
              await waitForSwarmAttentionOrSettled(executor, {
                projectId: asString(args.project_id),
                swarmId,
                initialProjectSeq: pSeq,
                initialSystemSeq: sSeq,
                timeoutMs: waitTimeoutMs,
                signal,
              }),
            );
          }
          return jsonTextResult(
            await executor.invokeRpc('swarm.snapshot', {
              swarm_id: swarmId,
              recent_messages_limit: asNumber(args.recent_messages_limit) ?? 50,
            }),
          );
        }
        case 'board_read': {
          const swarmId = requireField(args, 'swarm_id');
          return jsonTextResult(
            await executor.invokeRpc('swarm.board_read', {
              swarm_id: swarmId,
              ...(asNumber(args.from_seq) !== undefined
                ? { from_seq: asNumber(args.from_seq) }
                : {}),
              ...(asNumber(args.after_seq) !== undefined
                ? { after_seq: asNumber(args.after_seq) }
                : {}),
              ...(asNumber(args.to_seq) !== undefined ? { to_seq: asNumber(args.to_seq) } : {}),
              limit: asNumber(args.limit) ?? 50,
              ...(asString(args.sender) ? { sender: asString(args.sender) } : {}),
            }),
          );
        }
        case 'start': {
          const projectId = requireField(args, 'project_id');
          const prompt = asString(args.prompt) ?? asString(args.text) ?? '';
          const attachments = Array.isArray(args.attachments) ? args.attachments : [];
          let hostConvId = asString(args.host_conversation_id);
          if (!hostConvId) {
            let profileId = asString(args.agent_profile_id);
            let profileRev = 1;
            if (!profileId) {
              const profiles = await executor.invokeRpc<Array<Record<string, unknown>>>(
                'agent_profiles.list',
                { include_archived: false },
              );
              const first = (Array.isArray(profiles) ? profiles : [])[0];
              if (!first || typeof first.id !== 'string') {
                throw new Error('No Agent profile available to host Swarm.');
              }
              profileId = first.id;
              profileRev = asNumber(first.revision) ?? 1;
            } else {
              const prof = await executor.invokeRpc<Record<string, unknown>>(
                'agent_profiles.get',
                { id: profileId },
              );
              profileRev = asNumber(prof.revision) ?? 1;
            }
            const createdConv = await executor.invokeRpc<Record<string, unknown>>(
              'conversations.create',
              {
                id: newOperatorId('sconv'),
                project_id: projectId,
                agent_profile_id: profileId,
                expected_profile_revision: profileRev,
                settings: buildConversationSettings('full_access'),
              },
            );
            hostConvId = String(createdConv.id);
          }

          const ceiling = asString(args.permission_ceiling) ?? 'workspace_full';
          const [beforePSeq, beforeSSeq] =
            waitMode === 'until_attention_or_settled'
              ? await Promise.all([
                  getEventSequenceCursor(executor, 'project', { projectId }),
                  getEventSequenceCursor(executor, 'system'),
                ])
              : [0, 0];

          const started = await executor.invokeRpc<Record<string, unknown>>('swarm.start', {
            project_id: projectId,
            host_conversation_id: hostConvId,
            ...(asString(args.title) ? { title: asString(args.title) } : {}),
            ...(asString(args.goal) ? { goal: asString(args.goal) } : {}),
            prompt,
            attachments,
            permission_ceiling: ceiling,
            ...(ceiling === 'workspace_full' ? { write_ceiling_confirmed: true } : {}),
            base_mode: asString(args.base_mode) ?? 'head',
            authorized_slots: Array.isArray(args.authorized_slots) ? args.authorized_slots : [],
            idempotency_key: idempotencyKey,
          });
          const swarmId =
            asString(started.swarm_id) ??
            (isRecord(started.swarm) ? asString(started.swarm.id) : undefined) ??
            asString(started.id);
          if (swarmId) {
            return await maybeWait(swarmId, projectId, beforePSeq, beforeSSeq, started);
          }
          return jsonTextResult(started);
        }
        case 'send': {
          const swarmId = requireField(args, 'swarm_id');
          const text = asString(args.text) ?? asString(args.prompt) ?? '';
          const [beforePSeq, beforeSSeq] =
            waitMode === 'until_attention_or_settled'
              ? await Promise.all([
                  asString(args.project_id)
                    ? getEventSequenceCursor(executor, 'project', {
                        projectId: asString(args.project_id),
                      })
                    : Promise.resolve(0),
                  getEventSequenceCursor(executor, 'system'),
                ])
              : [0, 0];
          const sent = await executor.invokeRpc('swarm.send', {
            swarm_id: swarmId,
            text,
            attachments: Array.isArray(args.attachments) ? args.attachments : [],
            priority: asString(args.priority) ?? 'normal',
            interrupt_if_unsteerable: asBoolean(args.interrupt_if_unsteerable) ?? false,
            authorized_slots: Array.isArray(args.authorized_slots) ? args.authorized_slots : [],
            idempotency_key: idempotencyKey,
          });
          return await maybeWait(
            swarmId,
            asString(args.project_id),
            beforePSeq,
            beforeSSeq,
            sent,
          );
        }
        case 'pause': {
          const swarmId = requireField(args, 'swarm_id');
          return jsonTextResult(
            await executor.invokeRpc('swarm.pause', {
              swarm_id: swarmId,
              ...(asString(args.reason) ? { reason: asString(args.reason) } : {}),
            }),
          );
        }
        case 'resume': {
          const swarmId = requireField(args, 'swarm_id');
          const [beforePSeq, beforeSSeq] =
            waitMode === 'until_attention_or_settled'
              ? await Promise.all([
                  asString(args.project_id)
                    ? getEventSequenceCursor(executor, 'project', {
                        projectId: asString(args.project_id),
                      })
                    : Promise.resolve(0),
                  getEventSequenceCursor(executor, 'system'),
                ])
              : [0, 0];
          const resumed = await executor.invokeRpc('swarm.resume', {
            swarm_id: swarmId,
            open_new_epoch: asBoolean(args.open_new_epoch) ?? false,
            ...(asNumber(args.extra_budget) !== undefined
              ? { extra_budget: asNumber(args.extra_budget) }
              : {}),
          });
          return await maybeWait(
            swarmId,
            asString(args.project_id),
            beforePSeq,
            beforeSSeq,
            resumed,
          );
        }
        case 'refill_budget': {
          const swarmId = requireField(args, 'swarm_id');
          return jsonTextResult(
            await executor.invokeRpc('swarm.refill_budget', {
              swarm_id: swarmId,
              ...(asNumber(args.extra_wakes) !== undefined
                ? { extra_wakes: asNumber(args.extra_wakes) }
                : {}),
              open_new_epoch: asBoolean(args.open_new_epoch) ?? true,
            }),
          );
        }
        case 'member_message': {
          const swarmId = requireField(args, 'swarm_id');
          const memberName =
            asString(args.member_name) ?? requireField(args, 'target_name', 'member_name');
          const [beforePSeq, beforeSSeq] =
            waitMode === 'until_attention_or_settled'
              ? await Promise.all([
                  asString(args.project_id)
                    ? getEventSequenceCursor(executor, 'project', {
                        projectId: asString(args.project_id),
                      })
                    : Promise.resolve(0),
                  getEventSequenceCursor(executor, 'system'),
                ])
              : [0, 0];
          const res = await executor.invokeRpc('swarm.member_message', {
            swarm_id: swarmId,
            member_name: memberName,
            text: asString(args.text) ?? '',
            attachments: Array.isArray(args.attachments) ? args.attachments : [],
            priority: asString(args.priority) ?? 'urgent',
            interrupt_if_unsteerable: asBoolean(args.interrupt_if_unsteerable) ?? false,
            idempotency_key: idempotencyKey,
          });
          return await maybeWait(
            swarmId,
            asString(args.project_id),
            beforePSeq,
            beforeSSeq,
            res,
          );
        }
        case 'member_cancel': {
          const swarmId = requireField(args, 'swarm_id');
          const targetName =
            asString(args.target_name) ?? requireField(args, 'member_name', 'target_name');
          return jsonTextResult(
            await executor.invokeRpc('swarm.member_cancel', {
              swarm_id: swarmId,
              target_name: targetName,
              reason: asString(args.reason) ?? 'Cancelled by operator.',
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'member_retry': {
          const swarmId = requireField(args, 'swarm_id');
          const targetName =
            asString(args.target_name) ?? requireField(args, 'member_name', 'target_name');
          const res = await executor.invokeRpc('swarm.member_retry', {
            swarm_id: swarmId,
            target_name: targetName,
            idempotency_key: idempotencyKey,
          });
          return jsonTextResult(res);
        }
        case 'member_switch_model': {
          const swarmId = requireField(args, 'swarm_id');
          const targetName =
            asString(args.target_name) ?? requireField(args, 'member_name', 'target_name');
          return jsonTextResult(
            await executor.invokeRpc('swarm.member_switch_model', {
              swarm_id: swarmId,
              target_name: targetName,
              ...(asString(args.model) ? { model: asString(args.model) } : {}),
              ...(args.reasoning_effort !== undefined
                ? { reasoning_effort: args.reasoning_effort }
                : {}),
              ...(asBoolean(args.cancel_active_turn) !== undefined
                ? { cancel_active_turn: asBoolean(args.cancel_active_turn) }
                : {}),
              reason: asString(args.reason) ?? 'Switched by operator.',
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'member_kill': {
          const swarmId = requireField(args, 'swarm_id');
          const targetName =
            asString(args.target_name) ?? requireField(args, 'member_name', 'target_name');
          return jsonTextResult(
            await executor.invokeRpc('swarm.member_kill', {
              swarm_id: swarmId,
              target_name: targetName,
              worktree_action: asString(args.worktree_action) ?? 'require_landed',
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'land_plan': {
          const swarmId = requireField(args, 'swarm_id');
          const memberNames = Array.isArray(args.member_names)
            ? args.member_names.map(String)
            : [];
          return jsonTextResult(
            await executor.invokeRpc('swarm.land_plan', {
              swarm_id: swarmId,
              member_names: memberNames,
            }),
          );
        }
        case 'land_execute': {
          const swarmId = requireField(args, 'swarm_id');
          const memberNames = Array.isArray(args.member_names)
            ? args.member_names.map(String)
            : [];
          return jsonTextResult(
            await executor.invokeRpc('swarm.land_execute', {
              swarm_id: swarmId,
              member_names: memberNames,
              stage_only: asBoolean(args.stage_only) ?? false,
              allow_stale_verification: asBoolean(args.allow_stale_verification) ?? false,
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'landing_confirm': {
          const projectId = requireField(args, 'project_id');
          const swarmId = requireField(args, 'swarm_id');
          const landingId = requireField(args, 'landing_id');
          return jsonTextResult(
            await executor.invokeRpc('swarm.landing_confirm', {
              project_id: projectId,
              swarm_id: swarmId,
              landing_id: landingId,
              overwrite_primary_conflicts: asBoolean(args.overwrite_primary_conflicts) ?? false,
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'landing_abort': {
          const projectId = requireField(args, 'project_id');
          const swarmId = requireField(args, 'swarm_id');
          const landingId = requireField(args, 'landing_id');
          return jsonTextResult(
            await executor.invokeRpc('swarm.landing_abort', {
              project_id: projectId,
              swarm_id: swarmId,
              landing_id: landingId,
              idempotency_key: idempotencyKey,
            }),
          );
        }
        case 'shutdown': {
          const swarmId = requireField(args, 'swarm_id');
          return jsonTextResult(
            await executor.invokeRpc('swarm.shutdown', {
              swarm_id: swarmId,
              ...(asString(args.reason) ? { reason: asString(args.reason) } : {}),
              force: asBoolean(args.force) ?? false,
              idempotency_key: idempotencyKey,
            }),
          );
        }
        default:
          throw new Error(`Unsupported cn_swarm_drive action "${action}".`);
      }
    },
  },

  // 8. cn_verify
  {
    name: 'cn_verify',
    description:
      'Code, node command/file execution, terminal preview, and browser visual screenshot verification. Automatically attaches screenshots and image reads as native MCP { type: "image", data, mimeType } blocks for multimodal vision models.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'git_status',
            'git_diff',
            'changes_detail',
            'node_tool',
            'browser_open',
            'browser_navigate',
            'browser_snapshot',
            'browser_action',
            'browser_screenshot',
            'terminal_preview',
          ],
          description: 'Verification action to perform.',
        },
        project_id: { type: 'string', description: 'Project ID.' },
        workspace_id: { type: 'string', description: 'Optional worktree workspace_id for git_status/git_diff.' },
        include_stats: { type: 'boolean' },
        path: { type: 'string', description: 'Optional file path filter for git_diff.' },
        staged: { type: 'boolean' },
        conversation_id: { type: 'string', description: 'Conversation ID for changes_detail, task_browsers, or terminals.' },
        session_id: { type: 'string' },
        file_id: { type: 'string', description: 'File ID for changes_detail (omit to list summary).' },
        tool: {
          type: 'string',
          description: 'Underlying execution-node tool name for action="node_tool" (e.g. "commands_exec", "files_read", "files_search", "changes_apply", "images_read").',
        },
        arguments: {
          type: 'object',
          description: 'Arguments object passed to tools.invoke for action="node_tool".',
        },
        browser_id: { type: 'string' },
        service_id: { type: 'string' },
        url: { type: 'string' },
        channel: { type: 'string', enum: ['msedge', 'chrome'] },
        width: { type: 'number' },
        height: { type: 'number' },
        browser_action: {
          type: 'string',
          enum: ['click', 'fill', 'select', 'press'],
          description: 'DOM interaction verb for action="browser_action".',
        },
        selector: { type: 'string' },
        value: { type: 'string' },
        snapshot_options: { type: 'object' },
        terminal_op: {
          type: 'string',
          enum: ['list', 'ensure', 'preview'],
          description: 'Sub-operation for action="terminal_preview".',
        },
        terminal_id: { type: 'string' },
        node_id: { type: 'string' },
        shell: { type: 'string' },
        cwd: { type: 'string' },
        idempotency_key: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args, executor) {
      const action = requireField(args, 'action');

      switch (action) {
        case 'git_status': {
          const projectId = requireField(args, 'project_id');
          return jsonTextResult(
            await executor.invokeRpc('git.status', {
              project_id: projectId,
              ...(asString(args.workspace_id)
                ? { workspace_id: asString(args.workspace_id) }
                : {}),
              include_stats: asBoolean(args.include_stats) ?? true,
            }),
          );
        }
        case 'git_diff': {
          const projectId = requireField(args, 'project_id');
          return jsonTextResult(
            await executor.invokeRpc('git.diff', {
              project_id: projectId,
              ...(asString(args.workspace_id)
                ? { workspace_id: asString(args.workspace_id) }
                : {}),
              ...(asString(args.path) ? { path: asString(args.path) } : {}),
              staged: asBoolean(args.staged) ?? false,
            }),
          );
        }
        case 'changes_detail': {
          const conversationId = requireField(args, 'conversation_id');
          const sessionId = asString(args.session_id);
          const fileId = asString(args.file_id);
          if (!fileId) {
            return jsonTextResult(
              await executor.invokeRpc('conversations.changes_summary', {
                conversation_id: conversationId,
                ...(sessionId ? { session_id: sessionId } : {}),
              }),
            );
          }
          return jsonTextResult(
            await executor.invokeRpc('conversations.changes_detail', {
              conversation_id: conversationId,
              ...(sessionId ? { session_id: sessionId } : {}),
              file_id: fileId,
            }),
          );
        }
        case 'node_tool': {
          const projectId = requireField(args, 'project_id');
          const toolName = requireField(args, 'tool');
          const toolArgs = isRecord(args.arguments) ? args.arguments : {};
          const rawResult = await executor.invokeRpc('tools.invoke', {
            project_id: projectId,
            request: {
              protocol_version: '0.1',
              tool: toolName,
              arguments: toolArgs,
            },
          });
          const images: Array<{ data: string; mimeType: string }> = [];
          const sanitized = extractInlineImagesAndRedact(rawResult, images);
          return jsonTextResult(sanitized, images);
        }
        case 'browser_open': {
          const projectId = requireField(args, 'project_id');
          const browserId = asString(args.browser_id) ?? newOperatorId('br');
          const conversationId = asString(args.conversation_id);
          const serviceId = asString(args.service_id);
          const url = asString(args.url);

          if (conversationId) {
            return jsonTextResult(
              await executor.invokeRpc('task_browsers.open', {
                project_id: projectId,
                target: { kind: 'conversation', id: conversationId },
                id: browserId,
                ...(url ? { url } : {}),
                ...(serviceId ? { service_id: serviceId } : {}),
                ...(asNumber(args.width) ? { width: asNumber(args.width) } : {}),
                ...(asNumber(args.height) ? { height: asNumber(args.height) } : {}),
              }),
            );
          }
          if (serviceId) {
            return jsonTextResult(
              await executor.invokeRpc('browsers.create', {
                project_id: projectId,
                id: browserId,
                service_id: serviceId,
                channel: asString(args.channel) ?? 'msedge',
                width: asNumber(args.width) ?? 1280,
                height: asNumber(args.height) ?? 800,
              }),
            );
          }
          return jsonTextResult(
            await executor.invokeRpc('tools.invoke', {
              project_id: projectId,
              request: {
                protocol_version: '0.1',
                tool: 'browser_open',
                arguments: {
                  ...(url ? { url } : {}),
                  ...(asNumber(args.width) ? { width: asNumber(args.width) } : {}),
                  ...(asNumber(args.height) ? { height: asNumber(args.height) } : {}),
                },
              },
            }),
          );
        }
        case 'browser_navigate': {
          const projectId = requireField(args, 'project_id');
          const browserId = requireField(args, 'browser_id');
          const url = requireField(args, 'url');
          return jsonTextResult(
            await executor.invokeRpc('browsers.navigate', {
              project_id: projectId,
              browser_id: browserId,
              url,
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('bnav'),
              ...(isRecord(args.snapshot_options) ? { snapshot: args.snapshot_options } : {}),
            }),
          );
        }
        case 'browser_snapshot': {
          const projectId = requireField(args, 'project_id');
          const browserId = requireField(args, 'browser_id');
          const extra = isRecord(args.snapshot_options) ? args.snapshot_options : {};
          return jsonTextResult(
            await executor.invokeRpc('browsers.snapshot', {
              project_id: projectId,
              browser_id: browserId,
              ...extra,
            }),
          );
        }
        case 'browser_action': {
          const projectId = requireField(args, 'project_id');
          const browserId = requireField(args, 'browser_id');
          const selector = requireField(args, 'selector');
          return jsonTextResult(
            await executor.invokeRpc('browsers.action', {
              project_id: projectId,
              browser_id: browserId,
              action: asString(args.browser_action) ?? 'click',
              selector,
              ...(typeof args.value === 'string' ? { value: args.value } : {}),
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('bact'),
              ...(isRecord(args.snapshot_options) ? { snapshot: args.snapshot_options } : {}),
            }),
          );
        }
        case 'browser_screenshot': {
          const projectId = requireField(args, 'project_id');
          const browserId = asString(args.browser_id);
          const rawResult = browserId
            ? await executor.invokeRpc('browsers.screenshot', {
                project_id: projectId,
                browser_id: browserId,
              })
            : await executor.invokeRpc('tools.invoke', {
                project_id: projectId,
                request: {
                  protocol_version: '0.1',
                  tool: 'browser_screenshot',
                  arguments: isRecord(args.arguments) ? args.arguments : {},
                },
              });

          const images: Array<{ data: string; mimeType: string }> = [];
          const sanitized = extractInlineImagesAndRedact(rawResult, images);

          // When browsers.screenshot returns an Artifact metadata record without inline base64,
          // automatically stream the bytes via artifacts.read so MCP vision clients get the image!
          if (images.length === 0 && isRecord(rawResult)) {
            const artifactImg = await readArtifactAsBase64Image(executor, projectId, rawResult);
            if (artifactImg) {
              images.push(artifactImg);
            }
          }

          return jsonTextResult(sanitized, images);
        }
        case 'terminal_preview': {
          const projectId = requireField(args, 'project_id');
          const conversationId = requireField(args, 'conversation_id');
          const target = { kind: 'conversation', id: conversationId };
          const url = asString(args.url);
          const op = asString(args.terminal_op) ?? (url ? 'preview' : 'list');

          if (op === 'list') {
            return jsonTextResult(
              await executor.invokeRpc('terminals.list', { project_id: projectId, target }),
            );
          }
          if (op === 'ensure') {
            return jsonTextResult(
              await executor.invokeRpc('terminals.ensure', {
                project_id: projectId,
                target,
                id: asString(args.terminal_id) ?? newOperatorId('term'),
                node_id: asString(args.node_id) ?? 'local',
                ...(asString(args.shell) ? { shell: asString(args.shell) } : {}),
                ...(asString(args.cwd) ? { cwd: asString(args.cwd) } : {}),
              }),
            );
          }
          if (op === 'preview') {
            const previewUrl = requireField(args, 'url');
            let terminalId = asString(args.terminal_id);
            if (!terminalId) {
              const ensured = await executor.invokeRpc<Record<string, unknown>>(
                'terminals.ensure',
                {
                  project_id: projectId,
                  target,
                  id: newOperatorId('term'),
                  node_id: asString(args.node_id) ?? 'local',
                },
              );
              terminalId = String(ensured.id);
            }
            return jsonTextResult(
              await executor.invokeRpc('terminals.preview', {
                project_id: projectId,
                target,
                terminal_id: terminalId,
                id: newOperatorId('tprev'),
                url: previewUrl,
              }),
            );
          }
          throw new Error(`Unsupported terminal_op "${op}".`);
        }
        default:
          throw new Error(`Unsupported cn_verify action "${action}".`);
      }
    },
  },

  // 9. cn_memory_history
  {
    name: 'cn_memory_history',
    description:
      'Cross-project historical conversation/Swarm full-text search (history.search, history.get) and persistent Crossnode memory management (memory.list, memory.get, memory.upsert, memory.archive, memory.restore, memory.revert, memory.promote_swarm_decisions).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'history_search',
            'history_get',
            'memory_list',
            'memory_get',
            'memory_upsert',
            'memory_archive',
            'memory_restore',
            'memory_revert',
            'memory_promote_swarm_decisions',
          ],
          description: 'History or memory action.',
        },
        project_id: { type: 'string' },
        query: { type: 'string' },
        kinds: {
          type: 'array',
          items: { type: 'string', enum: ['conversation_turn', 'swarm_board', 'swarm_decision'] },
        },
        include_archived: { type: 'boolean' },
        doc_id: { type: 'string' },
        offset: { type: 'number' },
        limit: { type: 'number' },
        id: { type: 'string' },
        entry_id: { type: 'string' },
        scope_kind: { type: 'string', enum: ['project', 'profile', 'global'] },
        scope_id: { type: 'string' },
        agent_profile_id: { type: 'string' },
        slug: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        content: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        reason: { type: 'string' },
        expected_rev: { type: 'number' },
        target_rev: { type: 'number' },
        swarm_id: { type: 'string' },
        swarm_title: { type: 'string' },
        idempotency_key: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(args, executor) {
      const action = requireField(args, 'action');

      switch (action) {
        case 'history_search': {
          const query = requireField(args, 'query');
          return jsonTextResult(
            await executor.invokeRpc('history.search', {
              ...(asString(args.project_id) ? { project_id: asString(args.project_id) } : {}),
              query,
              ...(Array.isArray(args.kinds) ? { kinds: args.kinds } : {}),
              include_archived: asBoolean(args.include_archived) ?? true,
              limit: asNumber(args.limit) ?? 20,
              offset: asNumber(args.offset) ?? 0,
            }),
          );
        }
        case 'history_get': {
          const docId = requireField(args, 'doc_id');
          return jsonTextResult(
            await executor.invokeRpc('history.get', {
              ...(asString(args.project_id) ? { project_id: asString(args.project_id) } : {}),
              doc_id: docId,
              offset: asNumber(args.offset) ?? 0,
              limit: asNumber(args.limit) ?? 8192,
            }),
          );
        }
        case 'memory_list': {
          return jsonTextResult(
            await executor.invokeRpc('memory.list', {
              ...(asString(args.scope_kind) ? { scope_kind: asString(args.scope_kind) } : {}),
              ...(asString(args.scope_id) ? { scope_id: asString(args.scope_id) } : {}),
              ...(asString(args.project_id) ? { project_id: asString(args.project_id) } : {}),
              ...(asString(args.agent_profile_id)
                ? { agent_profile_id: asString(args.agent_profile_id) }
                : {}),
              include_archived: asBoolean(args.include_archived) ?? false,
              ...(asString(args.query) ? { query: asString(args.query) } : {}),
              limit: asNumber(args.limit) ?? 100,
            }),
          );
        }
        case 'memory_get': {
          return jsonTextResult(
            await executor.invokeRpc('memory.get', {
              ...(asString(args.id) ? { id: asString(args.id) } : {}),
              ...(asString(args.scope_kind) ? { scope_kind: asString(args.scope_kind) } : {}),
              ...(asString(args.scope_id) ? { scope_id: asString(args.scope_id) } : {}),
              ...(asString(args.slug) ? { slug: asString(args.slug) } : {}),
            }),
          );
        }
        case 'memory_upsert': {
          return jsonTextResult(
            await executor.invokeRpc('memory.upsert', {
              scope_kind: requireField(args, 'scope_kind'),
              ...(asString(args.scope_id) ? { scope_id: asString(args.scope_id) } : {}),
              slug: requireField(args, 'slug'),
              title: requireField(args, 'title'),
              summary: requireField(args, 'summary'),
              content: requireField(args, 'content'),
              tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
              ...(asString(args.reason) ? { reason: asString(args.reason) } : {}),
              ...(asNumber(args.expected_rev) !== undefined
                ? { expected_rev: asNumber(args.expected_rev) }
                : {}),
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('mem'),
            }),
          );
        }
        case 'memory_archive': {
          return jsonTextResult(
            await executor.invokeRpc('memory.archive', {
              entry_id: requireField(args, 'entry_id'),
              ...(asNumber(args.expected_rev) !== undefined
                ? { expected_rev: asNumber(args.expected_rev) }
                : {}),
              ...(asString(args.reason) ? { reason: asString(args.reason) } : {}),
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('memarch'),
            }),
          );
        }
        case 'memory_restore': {
          return jsonTextResult(
            await executor.invokeRpc('memory.restore', {
              entry_id: requireField(args, 'entry_id'),
              ...(asString(args.reason) ? { reason: asString(args.reason) } : {}),
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('memrest'),
            }),
          );
        }
        case 'memory_revert': {
          return jsonTextResult(
            await executor.invokeRpc('memory.revert', {
              ...(asString(args.entry_id) ? { entry_id: asString(args.entry_id) } : {}),
              ...(asString(args.scope_kind) ? { scope_kind: asString(args.scope_kind) } : {}),
              ...(asString(args.scope_id) ? { scope_id: asString(args.scope_id) } : {}),
              ...(asString(args.slug) ? { slug: asString(args.slug) } : {}),
              ...(asNumber(args.target_rev) !== undefined
                ? { target_rev: asNumber(args.target_rev) }
                : {}),
              ...(asNumber(args.expected_rev) !== undefined
                ? { expected_rev: asNumber(args.expected_rev) }
                : {}),
              ...(asString(args.reason) ? { reason: asString(args.reason) } : {}),
              idempotency_key: asString(args.idempotency_key) ?? newOperatorId('memrev'),
            }),
          );
        }
        case 'memory_promote_swarm_decisions': {
          return jsonTextResult(
            await executor.invokeRpc('memory.promote_swarm_decisions', {
              project_id: requireField(args, 'project_id'),
              swarm_id: requireField(args, 'swarm_id'),
              ...(asString(args.swarm_title) ? { swarm_title: asString(args.swarm_title) } : {}),
            }),
          );
        }
        default:
          throw new Error(`Unsupported cn_memory_history action "${action}".`);
      }
    },
  },

  // 10. cn_rpc_schema
  {
    name: 'cn_rpc_schema',
    description:
      'Browse and inspect the live JSON Schema of all 250+ Crossnode Owner RPC procedures. Omit parameters to view grouped namespaces, pass "prefix" (e.g. "nodes.", "plugins.", "skills.") to list matching methods, or pass an exact "method" to inspect its full JSON Schema.',
    inputSchema: {
      type: 'object',
      properties: {
        method: {
          type: 'string',
          description: 'Exact RPC procedure name (e.g. "nodes.connect", "plugins.install") to get full input JSON Schema.',
        },
        prefix: {
          type: 'string',
          description: 'Namespace or substring filter (e.g. "nodes", "skills", "operator").',
        },
      },
      additionalProperties: false,
    },
    async execute(args, executor) {
      const schemaDoc = await executor.getSchema();
      const procedures = isRecord(schemaDoc.procedures) ? schemaDoc.procedures : {};
      const allNames = Object.keys(procedures).sort();

      const exactMethod = asString(args.method);
      if (exactMethod) {
        if (Object.hasOwn(procedures, exactMethod)) {
          return jsonTextResult({
            api_version: schemaDoc.api_version ?? '1',
            method: exactMethod,
            schema: procedures[exactMethod],
          });
        }
        const suggestions = allNames.filter((name) =>
          name.toLowerCase().includes(exactMethod.toLowerCase()),
        );
        return jsonTextResult({
          found: false,
          method: exactMethod,
          suggestions: suggestions.slice(0, 40),
        });
      }

      const prefix = asString(args.prefix);
      if (prefix) {
        const needle = prefix.toLowerCase();
        const matches = allNames.filter(
          (name) =>
            name.toLowerCase().startsWith(needle) || name.toLowerCase().includes(needle),
        );
        return jsonTextResult({
          total_matches: matches.length,
          prefix,
          methods: matches,
        });
      }

      const groups: Record<string, string[]> = {};
      for (const name of allNames) {
        const dotIdx = name.indexOf('.');
        const group = dotIdx > 0 ? name.slice(0, dotIdx) : 'root';
        groups[group] ??= [];
        groups[group]!.push(name);
      }

      return jsonTextResult({
        api_version: schemaDoc.api_version ?? '1',
        total_procedures: allNames.length,
        groups,
      });
    },
  },

  // 11. cn_rpc_call
  {
    name: 'cn_rpc_call',
    description:
      '100% full-capability Owner RPC escape hatch! Invoke ANY public RPC method on Crossnode WorkbenchServer (SSH node onboarding, plugins, skills installation, system preferences, backups, character animations, operator settings, background tasks, etc.) with zero artificial restrictions.',
    inputSchema: {
      type: 'object',
      properties: {
        method: {
          type: 'string',
          description: 'Exact Crossnode Owner RPC method name (discoverable via cn_rpc_schema).',
        },
        params: {
          type: 'object',
          description: 'RPC params object matching the procedure schema (defaults to {}).',
        },
        request_id: {
          type: 'string',
          description: 'Optional deterministic request_id (1-100 ASCII alphanumeric/_/- chars).',
        },
      },
      required: ['method'],
      additionalProperties: false,
    },
    async execute(args, executor) {
      const method = requireField(args, 'method');
      const params = isRecord(args.params) ? args.params : {};
      const requestId = asString(args.request_id);
      const data = await executor.invokeRpc(method, params, requestId);
      return jsonTextResult({
        ok: true,
        method,
        data,
      });
    },
  },
];

const TOOLS_BY_NAME = new Map<string, OperatorToolDefinition>(
  OPERATOR_TOOLS.map((tool) => [tool.name, tool]),
);

export function listOperatorTools(): Array<{
  name: string;
  description: string;
  inputSchema: OperatorJsonSchema;
}> {
  return OPERATOR_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
}

export function getOperatorTool(name: string): OperatorToolDefinition | undefined {
  return TOOLS_BY_NAME.get(name);
}

export async function executeOperatorTool(
  name: string,
  args: Record<string, unknown> | undefined,
  executor: OperatorExecutor,
  signal?: AbortSignal,
): Promise<OperatorToolResult> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: false,
              error: {
                code: 'UNKNOWN_TOOL',
                message: `Unknown Crossnode operator tool "${name}". Available tools: ${OPERATOR_TOOLS.map((t) => t.name).join(', ')}.`,
              },
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }
  try {
    const safeArgs = isRecord(args) ? args : {};
    return await tool.execute(safeArgs, executor, signal);
  } catch (error) {
    return errorToolResult(error);
  }
}
