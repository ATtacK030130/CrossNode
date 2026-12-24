import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { fail, id } from '../../contracts/src/index.ts';
import { markRequestRejected } from '../../contracts/src/request-outcome.ts';
import type { Backend } from './backend.ts';
import { classifySessionInterruption } from './session-recovery.ts';

export type BackgroundTaskTier = 'running' | 'waiting' | 'resident';

export type BackgroundTaskCategory =
  | 'command'
  | 'service'
  | 'terminal'
  | 'model_turn'
  | 'compact'
  | 'subagent'
  | 'swarm_member'
  | 'background_wait'
  | 'browser'
  | 'connection'
  | 'workflow';

export type BackgroundTaskStatus =
  | 'running'
  | 'waiting'
  | 'reconnecting'
  | 'cancelling';

export type BackgroundTaskAction = 'stop';

export type BackgroundTaskStopOutcome = 'stopped' | 'accepted' | 'rejected';

export interface BackgroundTaskNavigation {
  kind:
    | 'conversation'
    | 'swarm'
    | 'browser'
    | 'terminal'
    | 'services'
    | 'agents'
    | 'nodes'
    | 'extensions'
    | 'team_conversation';
  project_id?: string | null;
  node_id?: string | null;
  conversation_id?: string | null;
  team_conversation_id?: string | null;
  swarm_id?: string | null;
  member_name?: string | null;
  browser_id?: string | null;
  terminal_id?: string | null;
  service_id?: string | null;
  subagent_id?: string | null;
  /** Open the member's chat on the subagents it has running. */
  running_subagents?: boolean;
}

export interface BackgroundTaskItem {
  id: string;
  tier: BackgroundTaskTier;
  kind: BackgroundTaskCategory;
  status: BackgroundTaskStatus;
  title: string;
  subtitle: string | null;
  project_id: string | null;
  project_name: string | null;
  node_id?: string | null;
  node_name?: string | null;
  node_connected?: boolean | null;
  parent_task_id?: string | null;
  started_at: string | null;
  provider?: string | null;
  model?: string | null;
  conversation_id?: string | null;
  conversation_title?: string | null;
  session_id?: string | null;
  attempt_id?: string | null;
  attempt_seq?: number | null;
  swarm_id?: string | null;
  member_name?: string | null;
  browser?: {
    browser_id: string;
    url: string;
    hostname: string;
  } | null;
  service?: {
    service_id: string;
    url: string;
    profile_id: string;
  } | null;
  can_stop: boolean;
  navigation: BackgroundTaskNavigation | null;
}

export interface BackgroundTasksListResult {
  tasks: BackgroundTaskItem[];
  generated_at: string;
}

export interface BackgroundTaskStopResult {
  task_id: string;
  action: BackgroundTaskAction;
  outcome: BackgroundTaskStopOutcome;
  stopped: boolean;
  reason?: string | null;
}

export const backgroundTaskProcedures = {
  'background_tasks.list': z
    .object({
      project_id: id.optional(),
    })
    .strict(),
  'background_tasks.stop': z
    .object({
      task_id: z.string().min(1).max(240),
      action: z.enum(['stop']).default('stop'),
      project_id: id.optional(),
      expected_session_id: id.optional(),
      attempt_id: z.string().min(1).max(200).optional(),
      attempt_seq: z.number().int().min(1).optional(),
    })
    .strict(),
} as const;

const PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  dsh: 'DeepSeek',
  minimax: 'MiniMax',
  zcode: 'ZCode',
  grok: 'Grok',
  pi: 'Pi',
};

function providerLabel(provider: string | null | undefined): string {
  if (!provider) return 'Agent';
  return PROVIDER_NAMES[provider] ?? provider;
}

function summarizeOneLine(text: string | null | undefined, maxChars = 68): string {
  if (!text) return '';
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length <= maxChars ? clean : clean.slice(0, maxChars - 1).trimEnd() + '…';
}

function extractHostname(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'file:') {
      return path.basename(decodeURIComponent(parsed.pathname)) || 'file';
    }
    return parsed.host || parsed.hostname || '';
  } catch {
    return '';
  }
}

function formatCommandSummary(payload: Record<string, unknown> | null, fallbackTool: string): string {
  if (!payload) return fallbackTool;
  if (typeof payload.command === 'string' && payload.command.trim()) {
    return summarizeOneLine(payload.command, 72);
  }
  const exe = typeof payload.executable === 'string' ? payload.executable.trim() : '';
  const args = Array.isArray(payload.args)
    ? payload.args.filter((item): item is string => typeof item === 'string')
    : [];
  if (exe) {
    const base = path.basename(exe);
    if (/^(cmd|cmd\.exe)$/i.test(base)) {
      const cIdx = args.findIndex((a) => /^\/c$/i.test(a));
      if (cIdx >= 0 && args[cIdx + 1]) return summarizeOneLine(args.slice(cIdx + 1).join(' '), 72);
    }
    if (/^(powershell|powershell\.exe|pwsh|pwsh\.exe)$/i.test(base)) {
      const cmdIdx = args.findIndex((a) => /^-(Command|c)$/i.test(a));
      if (cmdIdx >= 0 && args[cmdIdx + 1]) return summarizeOneLine(args[cmdIdx + 1], 72);
    }
    if (/^(bash|sh|zsh)$/i.test(base)) {
      const cIdx = args.findIndex((a) => /^-[a-z]*c$/i.test(a));
      if (cIdx >= 0 && args[cIdx + 1]) return summarizeOneLine(args[cIdx + 1], 72);
    }
    return summarizeOneLine([base, ...args].join(' '), 72);
  }
  if (typeof payload.profile_id === 'string' && payload.profile_id.trim()) {
    return payload.profile_id.trim();
  }
  return fallbackTool;
}

/** A member with hundreds of subagents must not push every other activity out of the list. */
const MEMBER_SUBAGENT_ROWS = 3;

interface SessionConversationBinding {
  conversation_id: string | null;
  conversation_title: string | null;
  team_conversation_id: string | null;
  turn_kind: string | null;
  sidecar_label: string | null;
}

function resolveSessionBinding(backend: Backend, sessionId: string): SessionConversationBinding {
  const turn = backend.db
    .prepare(
      `SELECT t.conversation_id, t.kind, c.title, c.sidecar_of
       FROM conversation_turns t
       LEFT JOIN conversations c ON c.id = t.conversation_id
       WHERE t.id = ?`,
    )
    .get(sessionId) as
    | {
        conversation_id?: unknown;
        kind?: unknown;
        title?: unknown;
        sidecar_of?: unknown;
      }
    | undefined;

  if (turn?.conversation_id) {
    const convId = String(turn.conversation_id);
    const sidecarOf = turn.sidecar_of ? String(turn.sidecar_of) : null;
    if (sidecarOf) {
      const hostConv = backend.db
        .prepare('SELECT title FROM conversations WHERE id=?')
        .get(sidecarOf) as { title?: unknown } | undefined;
      const hostTitle = hostConv?.title ? String(hostConv.title) : null;
      let sidecarLabel: string | null = null;
      const call = backend.db
        .prepare(
          `SELECT COALESCE(json_extract(ap.config_json, '$.name'), r.agent_profile_id) AS agent_name
           FROM conversation_call_runs r
           LEFT JOIN agent_profiles ap ON ap.id = r.agent_profile_id
           WHERE r.sidecar_turn_id=? OR r.sidecar_conversation_id=?
           LIMIT 1`,
        )
        .get(sessionId, convId) as { agent_name?: unknown } | undefined;
      if (call?.agent_name) sidecarLabel = `@${String(call.agent_name)}`;
      if (!sidecarLabel) {
        const sq = backend.db
          .prepare('SELECT title FROM conversation_side_questions WHERE sidecar_conversation_id=? LIMIT 1')
          .get(convId) as { title?: unknown } | undefined;
        if (sq) {
          const title = sq.title ? String(sq.title).trim() : '';
          sidecarLabel = title || '旁路提问';
        }
      }
      return {
        conversation_id: sidecarOf,
        conversation_title: hostTitle,
        team_conversation_id: null,
        turn_kind: turn.kind ? String(turn.kind) : null,
        sidecar_label: sidecarLabel,
      };
    }
    return {
      conversation_id: convId,
      conversation_title: turn.title ? String(turn.title) : null,
      team_conversation_id: null,
      turn_kind: turn.kind ? String(turn.kind) : null,
      sidecar_label: null,
    };
  }

  const teamRow = backend.db
    .prepare(
      `SELECT tc.id AS team_conversation_id, json_extract(tc.payload_json, '$.title') AS title
       FROM team_jobs tj
       JOIN team_conversations tc ON json_extract(tc.payload_json, '$.team_id') = tj.team_id
       WHERE tj.session_id = ?
       LIMIT 1`,
    )
    .get(sessionId) as { team_conversation_id?: unknown; title?: unknown } | undefined;
  if (teamRow?.team_conversation_id) {
    return {
      conversation_id: null,
      conversation_title: teamRow.title ? String(teamRow.title) : null,
      team_conversation_id: String(teamRow.team_conversation_id),
      turn_kind: null,
      sidecar_label: null,
    };
  }

  const mappedConvId = backend.sessions.conversationForSession?.(sessionId) ?? null;
  if (mappedConvId) {
    const row = backend.db
      .prepare('SELECT title, sidecar_of FROM conversations WHERE id=?')
      .get(mappedConvId) as { title?: unknown; sidecar_of?: unknown } | undefined;
    const effectiveId = row?.sidecar_of ? String(row.sidecar_of) : mappedConvId;
    const effectiveTitle =
      row?.sidecar_of
        ? ((backend.db.prepare('SELECT title FROM conversations WHERE id=?').get(effectiveId) as { title?: unknown } | undefined)?.title as string | undefined) ?? null
        : row?.title
          ? String(row.title)
          : null;
    return {
      conversation_id: effectiveId,
      conversation_title: effectiveTitle ? String(effectiveTitle) : null,
      team_conversation_id: null,
      turn_kind: null,
      sidecar_label: null,
    };
  }

  return {
    conversation_id: null,
    conversation_title: null,
    team_conversation_id: null,
    turn_kind: null,
    sidecar_label: null,
  };
}

function parseTaskTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

const TIER_ORDER: Record<BackgroundTaskTier, number> = {
  running: 0,
  waiting: 1,
  resident: 2,
};

const TERMINAL_SESSION_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);

interface NodeMeta {
  node_id: string;
  node_name: string | null;
  node_connected: boolean;
}

/**
 * Fast, read-only snapshot of live background activities across Crossnode,
 * grouped into `running` (active execution), `waiting` (continuations & user attention),
 * and `resident` (dev services, terminals, idle managed browsers).
 * Never acquires write locks or mutates SQLite state.
 */
export function listBackgroundTasks(
  backend: Backend,
  input: { project_id?: string } = {},
): BackgroundTasksListResult {
  const filterProjectId = input.project_id;
  if (filterProjectId) {
    try {
      backend.project(filterProjectId);
    } catch (error) {
      markRequestRejected(error);
      throw error;
    }
  }

  const remoteNodes = new Map<string, { name: string; connected: boolean }>();
  for (const node of backend.nodes.list()) {
    remoteNodes.set(node.id, { name: node.name || node.id, connected: Boolean(node.connected) });
  }

  const projectNames = new Map<string, string>();
  const projectNodeIds = new Map<string, string>();
  for (const row of backend.db
    .prepare('SELECT id, name FROM projects WHERE id NOT IN (SELECT project_id FROM project_removals)')
    .all() as Array<{ id: unknown; name: unknown }>) {
    const pid = String(row.id);
    projectNames.set(pid, String(row.name));
    const cfgNodeId = backend.config(pid).node_id;
    projectNodeIds.set(pid, cfgNodeId && remoteNodes.has(cfgNodeId) ? cfgNodeId : 'local');
  }

  const nodeMetaFor = (rawNodeId: string | null | undefined, projectId?: string | null): NodeMeta => {
    const nodeId = rawNodeId || (projectId ? projectNodeIds.get(projectId) : undefined) || 'local';
    if (nodeId === 'local' || nodeId.startsWith('local-')) {
      return { node_id: 'local', node_name: null, node_connected: true };
    }
    const info = remoteNodes.get(nodeId);
    return {
      node_id: nodeId,
      node_name: info?.name ?? nodeId,
      node_connected: info ? info.connected : false,
    };
  };

  const includeProject = (projectId: string): boolean => {
    if (filterProjectId && projectId !== filterProjectId) return false;
    return projectNames.has(projectId);
  };

  const multiProject = !filterProjectId && projectNames.size > 1;
  const formatSubtitle = (
    projectId: string | null,
    node: NodeMeta,
    detail: string | null,
  ): string | null => {
    const parts: string[] = [];
    const pName = projectId ? projectNames.get(projectId) ?? null : null;
    if (multiProject && pName) parts.push(pName);
    if (node.node_id !== 'local' && node.node_name) {
      parts.push(node.node_connected ? node.node_name : `${node.node_name} (离线)`);
    }
    if (detail) parts.push(detail);
    return parts.length > 0 ? parts.join(' · ') : null;
  };

  const tasks: BackgroundTaskItem[] = [];
  const claimedSessionIds = new Set<string>();
  const seenSessionIds = new Set<string>();
  const activeSessionTaskId = new Map<string, string>();

  // 1. Active Swarm members (`swarm_member`) — collected first to deduplicate underlying `sessions.live` turns.
  const swarmRows = (filterProjectId
    ? backend.db
        .prepare(
          `SELECT s.id AS swarm_id, s.project_id, s.host_conversation_id, s.title AS swarm_title,
                  m.name AS member_name, m.role, m.provider, m.model, m.node_id, m.active_session_id,
                  m.member_state, m.runtime_state, m.updated_at
           FROM swarm_members m
           JOIN swarms s ON s.id = m.swarm_id
           WHERE s.project_id = ?
             AND s.status IN ('active', 'paused', 'needs_attention')
             AND (m.member_state IN ('working', 'killing') OR m.runtime_state = 'reconnecting')`,
        )
        .all(filterProjectId)
    : backend.db
        .prepare(
          `SELECT s.id AS swarm_id, s.project_id, s.host_conversation_id, s.title AS swarm_title,
                  m.name AS member_name, m.role, m.provider, m.model, m.node_id, m.active_session_id,
                  m.member_state, m.runtime_state, m.updated_at
           FROM swarm_members m
           JOIN swarms s ON s.id = m.swarm_id
           WHERE s.status IN ('active', 'paused', 'needs_attention')
             AND (m.member_state IN ('working', 'killing') OR m.runtime_state = 'reconnecting')`,
        )
        .all()) as Array<Record<string, unknown>>;

  for (const row of swarmRows) {
    const projectId = String(row.project_id);
    if (!includeProject(projectId)) continue;
    const swarmId = String(row.swarm_id);
    const memberName = String(row.member_name);
    const hostConvId = String(row.host_conversation_id);
    const activeSessionId = row.active_session_id ? String(row.active_session_id) : null;
    const taskId = `swarm_member:${swarmId}:${memberName}`;
    if (activeSessionId) {
      claimedSessionIds.add(activeSessionId);
      activeSessionTaskId.set(activeSessionId, taskId);
    }

    const live = activeSessionId ? backend.sessions.live.get(activeSessionId) : undefined;
    let startedAt = row.updated_at ? String(row.updated_at) : null;
    if (activeSessionId) {
      const sessRow = backend.db
        .prepare('SELECT created_at FROM agent_sessions WHERE id=?')
        .get(activeSessionId) as { created_at?: unknown } | undefined;
      if (sessRow?.created_at) startedAt = String(sessRow.created_at);
    }
    const hostConvRow = backend.db
      .prepare('SELECT title FROM conversations WHERE id=?')
      .get(hostConvId) as { title?: unknown } | undefined;
    const hostConvTitle = hostConvRow?.title ? String(hostConvRow.title).trim() : '';
    const swarmTitle = row.swarm_title ? String(row.swarm_title).trim() : '';
    const contextLabel = swarmTitle || hostConvTitle;

    const memberState = String(row.member_state);
    const runtimeState = String(row.runtime_state);
    const node = nodeMetaFor(row.node_id ? String(row.node_id) : null, projectId);
    const sessionReconnecting = activeSessionId ? backend.sessions.connectionPhase(activeSessionId) !== null : false;
    let status: BackgroundTaskStatus = 'running';
    if (memberState === 'killing' || live?.cancelled) status = 'cancelling';
    else if (runtimeState === 'reconnecting' || sessionReconnecting || (node.node_id !== 'local' && !node.node_connected)) {
      status = 'reconnecting';
    } else if (live?.waiting_for_approval || live?.waiting_for_input) {
      status = 'waiting';
    }

    const provider = String(row.provider);
    const model = row.model ? String(row.model) : null;
    const roleText = row.role === 'coordinator' ? 'Coordinator' : 'Worker';
    const detailParts = [providerLabel(provider), ...(model ? [model] : []), roleText];

    tasks.push({
      id: taskId,
      tier: status === 'waiting' ? 'waiting' : 'running',
      kind: 'swarm_member',
      status,
      title: contextLabel ? `@${memberName} · ${summarizeOneLine(contextLabel, 48)}` : `@${memberName}`,
      subtitle: formatSubtitle(projectId, node, detailParts.join(' · ')),
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? null,
      ...node,
      started_at: startedAt,
      provider,
      model,
      conversation_id: hostConvId,
      conversation_title: hostConvTitle || null,
      session_id: activeSessionId,
      swarm_id: swarmId,
      member_name: memberName,
      can_stop: status !== 'cancelling',
      navigation: {
        kind: 'swarm',
        project_id: projectId,
        conversation_id: hostConvId,
        swarm_id: swarmId,
        member_name: memberName,
      },
    });
  }

  // 2. Live model turns & compactions (`model_turn` / `compact`) + pending remote durable turns/compacts.
  for (const [sessionId, live] of backend.sessions.live.entries()) {
    seenSessionIds.add(sessionId);
    if (claimedSessionIds.has(sessionId)) continue;
    const row = backend.db
      .prepare(
        'SELECT project_id, node_id, provider, request_json, status, created_at FROM agent_sessions WHERE id=?',
      )
      .get(sessionId) as
      | {
          project_id?: unknown;
          node_id?: unknown;
          provider?: unknown;
          request_json?: unknown;
          status?: unknown;
          created_at?: unknown;
        }
      | undefined;
    const projectId = row?.project_id ? String(row.project_id) : live.host?.config?.workspace?.id ?? '';
    if (!projectId || !includeProject(projectId)) continue;

    const req = row?.request_json
      ? (JSON.parse(String(row.request_json)) as {
          control?: unknown;
          model?: unknown;
          prompt?: unknown;
          runtime_options?: { model?: unknown };
        })
      : null;
    const provider = row?.provider ? String(row.provider) : null;
    const model =
      typeof req?.runtime_options?.model === 'string'
        ? req.runtime_options.model
        : typeof req?.model === 'string'
          ? req.model
          : null;
    const binding = resolveSessionBinding(backend, sessionId);
    const isCompact =
      req?.control === 'compact' ||
      binding.turn_kind === 'compact' ||
      Boolean(backend.sessions.conversationRuntimes.isDurableCompact?.(sessionId));

    const rowStatus = row?.status ? String(row.status) : live.status;
    const schedulerState = backend.sessions.scheduler.session(sessionId)?.state;
    const node = nodeMetaFor(row?.node_id ? String(row.node_id) : null, projectId);
    const connPhase = backend.sessions.connectionPhase(sessionId);
    let status: BackgroundTaskStatus = 'running';
    if (live.cancelled || rowStatus === 'cancelling') status = 'cancelling';
    else if (live.durableCompactDisconnected || connPhase !== null) status = 'reconnecting';
    else if (
      live.waiting_for_approval ||
      live.waiting_for_input ||
      (rowStatus === 'accepted' && schedulerState === 'queued')
    ) {
      status = 'waiting';
    }

    const baseTitle =
      binding.conversation_title?.trim() ||
      (typeof req?.prompt === 'string' ? summarizeOneLine(req.prompt, 52) : '') ||
      (isCompact ? '上下文压缩' : `${providerLabel(provider)} 会话`);
    const title = binding.sidecar_label
      ? `${binding.sidecar_label} · ${summarizeOneLine(baseTitle, 44)}`
      : isCompact
        ? `压缩上下文 · ${summarizeOneLine(baseTitle, 46)}`
        : summarizeOneLine(baseTitle, 64);

    const subtitleParts = [providerLabel(provider), ...(model ? [model] : [])];
    const taskId = `session:${projectId}:${sessionId}`;
    activeSessionTaskId.set(sessionId, taskId);

    tasks.push({
      id: taskId,
      tier: status === 'waiting' ? 'waiting' : 'running',
      kind: isCompact ? 'compact' : 'model_turn',
      status,
      title,
      subtitle: formatSubtitle(projectId, node, subtitleParts.join(' · ')),
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? null,
      ...node,
      started_at: row?.created_at ? String(row.created_at) : live.last_activity_at ?? null,
      provider,
      model,
      conversation_id: binding.conversation_id,
      conversation_title: binding.conversation_title,
      session_id: sessionId,
      can_stop: status !== 'cancelling',
      navigation: binding.conversation_id
        ? {
            kind: 'conversation',
            project_id: projectId,
            conversation_id: binding.conversation_id,
          }
        : binding.team_conversation_id
          ? {
              kind: 'team_conversation',
              project_id: projectId,
              team_conversation_id: binding.team_conversation_id,
            }
          : null,
    });
  }

  const durableRows = backend.db
    .prepare(
      `SELECT d.session_id, d.node_id AS durable_node_id, d.state, d.record_json, d.updated_at,
              s.project_id, s.node_id AS session_node_id, s.provider, s.request_json, s.created_at
       FROM session_durable_turns d
       LEFT JOIN agent_sessions s ON s.id = d.session_id
       WHERE d.state IN ('pending', 'cancel_requested')
         AND (s.status IS NULL OR s.status IN ('accepted', 'preparing', 'running', 'cancelling'))`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const row of durableRows) {
    const sessionId = String(row.session_id);
    if (seenSessionIds.has(sessionId) || claimedSessionIds.has(sessionId)) continue;
    seenSessionIds.add(sessionId);

    const durableRec = row.record_json
      ? (JSON.parse(String(row.record_json)) as {
          project_id?: string;
          node_id?: string;
          conversation_id?: string;
          created_at?: string;
        })
      : null;
    const projectId = row.project_id
      ? String(row.project_id)
      : durableRec?.project_id
        ? String(durableRec.project_id)
        : '';
    if (!projectId || !includeProject(projectId)) continue;

    const req = row.request_json
      ? (JSON.parse(String(row.request_json)) as {
          control?: unknown;
          model?: unknown;
          runtime_options?: { model?: unknown };
        })
      : null;
    const provider = row.provider ? String(row.provider) : null;
    const model =
      typeof req?.runtime_options?.model === 'string'
        ? req.runtime_options.model
        : typeof req?.model === 'string'
          ? req.model
          : null;
    const binding = resolveSessionBinding(backend, sessionId);
    const convId = binding.conversation_id ?? durableRec?.conversation_id ?? null;
    const isCompact = req?.control === 'compact' || binding.turn_kind === 'compact';
    const stateStr = String(row.state);
    const status: BackgroundTaskStatus =
      stateStr === 'cancel_requested' ? 'cancelling' : 'reconnecting';
    const rawNodeId = row.durable_node_id
      ? String(row.durable_node_id)
      : row.session_node_id
        ? String(row.session_node_id)
        : durableRec?.node_id ?? null;
    const node = nodeMetaFor(rawNodeId, projectId);
    const baseTitle =
      binding.conversation_title?.trim() || `${providerLabel(provider)} 远端持久回合`;
    const taskId = `session:${projectId}:${sessionId}`;
    activeSessionTaskId.set(sessionId, taskId);

    tasks.push({
      id: taskId,
      tier: 'running',
      kind: isCompact ? 'compact' : 'model_turn',
      status,
      title: summarizeOneLine(baseTitle, 64),
      subtitle: formatSubtitle(
        projectId,
        node,
        [providerLabel(provider), ...(model ? [model] : [])].join(' · '),
      ),
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? null,
      ...node,
      started_at: row.created_at
        ? String(row.created_at)
        : durableRec?.created_at ?? (row.updated_at ? String(row.updated_at) : null),
      provider,
      model,
      conversation_id: convId,
      conversation_title: binding.conversation_title,
      session_id: sessionId,
      can_stop: stateStr !== 'cancel_requested',
      navigation: convId
        ? { kind: 'conversation', project_id: projectId, conversation_id: convId }
        : null,
    });
  }

  // Standalone recovering compact jobs have no live session or durable turn record;
  // Sessions.cancel() cannot cancel them directly, so expose them honestly as non-stoppable.
  const compactRows = backend.db
    .prepare(
      `SELECT c.session_id, c.node_id AS compact_node_id, c.created_at,
              s.project_id, s.node_id AS session_node_id, s.provider, s.status AS session_status, s.result_json
       FROM session_compact_jobs c
       LEFT JOIN agent_sessions s ON s.id = c.session_id
       WHERE c.state = 'pending'
         AND s.status IN ('accepted', 'preparing', 'running', 'cancelling', 'unknown')`,
    )
    .all() as Array<Record<string, unknown>>;

  for (const row of compactRows) {
    const sessionId = String(row.session_id);
    if (seenSessionIds.has(sessionId) || claimedSessionIds.has(sessionId)) continue;
    if (String(row.session_status) === 'unknown' && typeof row.result_json === 'string' && row.result_json) {
      try {
        const original = JSON.parse(row.result_json) as { interrupted_by_restart?: unknown } | null;
        if (
          original &&
          classifySessionInterruption(original, original.interrupted_by_restart === true) === 'unclassified'
        ) {
          continue;
        }
      } catch {
        /* Keep unparseable evidence conservative. */
      }
    }
    seenSessionIds.add(sessionId);
    const projectId = row.project_id ? String(row.project_id) : '';
    if (!projectId || !includeProject(projectId)) continue;
    const provider = row.provider ? String(row.provider) : null;
    const binding = resolveSessionBinding(backend, sessionId);
    const rawNodeId = row.compact_node_id
      ? String(row.compact_node_id)
      : row.session_node_id
        ? String(row.session_node_id)
        : null;
    const node = nodeMetaFor(rawNodeId, projectId);
    const taskId = `session:${projectId}:${sessionId}`;
    activeSessionTaskId.set(sessionId, taskId);

    tasks.push({
      id: taskId,
      tier: 'running',
      kind: 'compact',
      status: 'reconnecting',
      title: `压缩上下文 · ${summarizeOneLine(binding.conversation_title || providerLabel(provider), 46)}`,
      subtitle: formatSubtitle(projectId, node, providerLabel(provider)),
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? null,
      ...node,
      started_at: row.created_at ? String(row.created_at) : null,
      provider,
      conversation_id: binding.conversation_id,
      conversation_title: binding.conversation_title,
      session_id: sessionId,
      can_stop: false,
      navigation: binding.conversation_id
        ? { kind: 'conversation', project_id: projectId, conversation_id: binding.conversation_id }
        : null,
    });
  }

  // 3. Managed dev services (`service`, resident), running host commands (`command`, running),
  //    and interactive terminals (`terminal`, resident).
  const operationSummaryById = new Map<string, string>();
  for (const [projectId, host] of backend.hosts.entries()) {
    if (!includeProject(projectId)) continue;
    const node = nodeMetaFor(null, projectId);

    const serviceOperationIds = new Set<string>();
    const activeServices = backend.services.list(host);
    for (const svc of activeServices) {
      const op = svc.operation;
      if (!op || (op.status !== 'running' && op.status !== 'accepted')) continue;
      serviceOperationIds.add(op.id);
      const svcHost = extractHostname(svc.url);
      tasks.push({
        id: `service:${projectId}:${svc.id}`,
        tier: 'resident',
        kind: 'service',
        status: op.status === 'accepted' ? 'waiting' : 'running',
        title: summarizeOneLine(svc.profile_id || svc.id, 56),
        subtitle: formatSubtitle(projectId, node, svcHost || svc.profile_id || '托管服务'),
        project_id: projectId,
        project_name: projectNames.get(projectId) ?? null,
        ...node,
        started_at: op.created_at ?? null,
        service: {
          service_id: svc.id,
          url: svc.url,
          profile_id: svc.profile_id,
        },
        can_stop: true,
        navigation: {
          kind: 'services',
          project_id: projectId,
          service_id: svc.id,
        },
      });
    }

    const opRows = host.store.db
      .prepare(
        `SELECT o.id, o.grant_id, o.tool, o.status, o.created_at, r.payload_json
         FROM operations o
         LEFT JOIN operation_requests r ON r.operation_id = o.id
         WHERE o.status IN ('accepted', 'running')
           AND o.tool IN ('commands_exec', 'commands_start')
         ORDER BY o.created_at DESC`,
      )
      .all() as Array<{
      id: unknown;
      grant_id: unknown;
      tool: unknown;
      status: unknown;
      created_at: unknown;
      payload_json?: unknown;
    }>;

    const seenOpIds = new Set<string>();
    for (const row of opRows) {
      const opId = String(row.id);
      if (serviceOperationIds.has(opId) || seenOpIds.has(opId)) continue;
      seenOpIds.add(opId);

      const payload =
        typeof row.payload_json === 'string' && row.payload_json
          ? (JSON.parse(row.payload_json) as Record<string, unknown>)
          : null;
      const grantId = String(row.grant_id);
      const grant = host.config.grants.find((g) => g.id === grantId);
      const sessionId = grant?.session_id ?? null;
      const binding = sessionId ? resolveSessionBinding(backend, sessionId) : null;
      const liveOwned = host.commands.running.has(opId);
      const cmdTitle = formatCommandSummary(payload, String(row.tool));
      operationSummaryById.set(opId, cmdTitle);
      const parentTaskId = sessionId ? activeSessionTaskId.get(sessionId) ?? null : null;
      const subParts: string[] = [];
      if (binding?.conversation_title) subParts.push(summarizeOneLine(binding.conversation_title, 32));
      else if (typeof payload?.cwd === 'string' && payload.cwd.trim()) subParts.push(path.basename(payload.cwd));

      const status: BackgroundTaskStatus = String(row.status) === 'accepted' ? 'waiting' : 'running';
      tasks.push({
        id: `command:${projectId}:${opId}`,
        tier: status === 'waiting' ? 'waiting' : 'running',
        kind: 'command',
        status,
        title: cmdTitle,
        subtitle: formatSubtitle(projectId, node, subParts.join(' · ') || null),
        project_id: projectId,
        project_name: projectNames.get(projectId) ?? null,
        ...node,
        parent_task_id: parentTaskId,
        started_at: String(row.created_at),
        conversation_id: binding?.conversation_id ?? null,
        conversation_title: binding?.conversation_title ?? null,
        session_id: sessionId,
        can_stop: liveOwned,
        navigation: binding?.conversation_id
          ? {
              kind: 'conversation',
              project_id: projectId,
              conversation_id: binding.conversation_id,
            }
          : binding?.team_conversation_id
            ? {
                kind: 'team_conversation',
                project_id: projectId,
                team_conversation_id: binding.team_conversation_id,
              }
            : {
                kind: 'services',
                project_id: projectId,
              },
      });
    }

    for (const opId of host.commands.running.keys()) {
      if (serviceOperationIds.has(opId) || seenOpIds.has(opId)) continue;
      let opCreatedAt: string | null = null;
      let payload: Record<string, unknown> | null = null;
      const existing = host.store.db
        .prepare('SELECT created_at FROM operations WHERE id=?')
        .get(opId) as { created_at?: unknown } | undefined;
      if (existing?.created_at) {
        opCreatedAt = String(existing.created_at);
        payload = (host.store.operationRequest(opId) as Record<string, unknown> | null) ?? null;
      }
      const cmdTitle = formatCommandSummary(payload, opId);
      operationSummaryById.set(opId, cmdTitle);
      tasks.push({
        id: `command:${projectId}:${opId}`,
        tier: 'running',
        kind: 'command',
        status: 'running',
        title: cmdTitle,
        subtitle: formatSubtitle(projectId, node, null),
        project_id: projectId,
        project_name: projectNames.get(projectId) ?? null,
        ...node,
        started_at: opCreatedAt,
        can_stop: true,
        navigation: { kind: 'services', project_id: projectId },
      });
    }
  }

  for (const term of backend.terminals.listActive(filterProjectId)) {
    if (!includeProject(term.project_id)) continue;
    const convId = term.target.kind === 'conversation' ? term.target.id : null;
    const teamConvId = term.target.kind === 'team_conversation' ? term.target.id : null;
    const shellLabel = term.shell && term.shell !== 'default' ? path.basename(term.shell) : 'shell';
    const node = nodeMetaFor(term.node_id ?? null, term.project_id);
    tasks.push({
      id: `terminal:${term.project_id}:${term.id}`,
      tier: 'resident',
      kind: 'terminal',
      status: 'running',
      title: `${term.name} · ${shellLabel}`,
      subtitle: formatSubtitle(term.project_id, node, term.cwd ? path.basename(term.cwd) || term.cwd : null),
      project_id: term.project_id,
      project_name: projectNames.get(term.project_id) ?? null,
      ...node,
      started_at: term.created_at,
      conversation_id: convId,
      can_stop: true,
      navigation: {
        kind: 'terminal',
        project_id: term.project_id,
        node_id: node.node_id,
        conversation_id: convId,
        team_conversation_id: teamConvId,
        terminal_id: term.id,
      },
    });
  }

  // 4. Waiting background command continuations (`ConversationBackground`, waiting tier).
  for (const cont of backend.conversations.background.listActive()) {
    const convRow = backend.db
      .prepare('SELECT project_id, title, sidecar_of FROM conversations WHERE id=?')
      .get(cont.conversation_id) as { project_id?: unknown; title?: unknown; sidecar_of?: unknown } | undefined;
    const projectId = convRow?.project_id ? String(convRow.project_id) : '';
    if (!projectId || !includeProject(projectId)) continue;
    const effectiveConvId = convRow?.sidecar_of ? String(convRow.sidecar_of) : cont.conversation_id;
    const convTitle = convRow?.title ? String(convRow.title).trim() : '';
    const sourceSessionRow = backend.db
      .prepare('SELECT node_id FROM agent_sessions WHERE id=?')
      .get(cont.source_session_id) as { node_id?: unknown } | undefined;
    const node = nodeMetaFor(
      sourceSessionRow?.node_id ? String(sourceSessionRow.node_id) : null,
      projectId,
    );
    const firstOpSummary = cont.operation_ids.map((oid) => operationSummaryById.get(oid)).find(Boolean);
    const opCount = cont.operation_ids.length;
    const detail = firstOpSummary
      ? opCount > 1
        ? `等待 ${summarizeOneLine(firstOpSummary, 32)} 等 ${opCount} 条命令完成后继续`
        : `等待 ${summarizeOneLine(firstOpSummary, 38)} 完成后继续`
      : opCount > 1
        ? `等待 ${opCount} 条后台命令完成后自动续接`
        : '等待后台命令完成后自动续接';

    tasks.push({
      id: `background_wait:${projectId}:${cont.source_session_id}`,
      tier: 'waiting',
      kind: 'background_wait',
      status: 'waiting',
      title: convTitle ? `待续接 · ${summarizeOneLine(convTitle, 48)}` : '等待后台命令完成后继续',
      subtitle: formatSubtitle(projectId, node, detail),
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? null,
      ...node,
      started_at: cont.created_at,
      conversation_id: effectiveConvId,
      conversation_title: convTitle || null,
      session_id: cont.source_session_id,
      can_stop: true,
      navigation: {
        kind: 'conversation',
        project_id: projectId,
        conversation_id: effectiveConvId,
      },
    });
  }

  // 5. Native subagents (`subagent`) across open projects.
  const targetProjectIds = filterProjectId ? [filterProjectId] : [...projectNames.keys()];
  const swarmHosts = new Map<string, string | null>();
  const swarmHostConversation = (swarmId: string): string | null => {
    let host = swarmHosts.get(swarmId);
    if (host === undefined) {
      const row = backend.db.prepare('SELECT host_conversation_id FROM swarms WHERE id=?').get(swarmId);
      swarmHosts.set(swarmId, host = row?.host_conversation_id ? String(row.host_conversation_id) : null);
    }
    return host;
  };
  for (const projectId of targetProjectIds) {
    if (!includeProject(projectId)) continue;
    const runningByMember = new Map<string, BackgroundTaskItem[]>();
    for (const rec of backend.subagents.list({ project_id: projectId, running: true })) {
      const member = rec.conversation_id || rec.team_id ? null : backend.subagents.swarmMember(rec.session_id);
      const memberHost = member ? swarmHostConversation(member.swarm_id) : null;
      const sessRow = backend.db
        .prepare('SELECT node_id FROM agent_sessions WHERE id=?')
        .get(rec.session_id) as { node_id?: unknown } | undefined;
      const node = nodeMetaFor(sessRow?.node_id ? String(sessRow.node_id) : null, projectId);
      let status: BackgroundTaskStatus = 'running';
      if (rec.observation_state === 'reconnecting' || rec.observation_state === 'disconnected') {
        status = 'reconnecting';
      } else if (rec.stop_state?.status === 'accepted') {
        status = 'cancelling';
      } else if (rec.status === 'waiting_approval' || rec.status === 'waiting_input') {
        status = 'waiting';
      }
      const subParts = [providerLabel(rec.provider)];
      if (rec.model) subParts.push(rec.model);
      if (rec.activity?.trim()) subParts.push(summarizeOneLine(rec.activity, 28));

      const item: BackgroundTaskItem = {
        id: `subagent:${projectId}:${rec.id}`,
        tier: status === 'waiting' ? 'waiting' : 'running',
        kind: 'subagent',
        status,
        title: summarizeOneLine(rec.title, 64),
        subtitle: formatSubtitle(projectId, node, member ? `@${member.member_name} 的子任务` : subParts.join(' · ')),
        project_id: projectId,
        project_name: projectNames.get(projectId) ?? null,
        ...node,
        ...(member
          ? {
              parent_task_id: activeSessionTaskId.get(rec.session_id) ?? null,
              swarm_id: member.swarm_id,
              member_name: member.member_name,
            }
          : {}),
        started_at: rec.started_at,
        provider: rec.provider,
        model: rec.model,
        conversation_id: rec.conversation_id,
        session_id: rec.session_id,
        attempt_id: rec.attempt_id ?? null,
        attempt_seq: rec.attempt_seq ?? 1,
        can_stop: Boolean(rec.can_stop) && status !== 'cancelling',
        navigation: rec.conversation_id
          ? {
              kind: 'conversation',
              project_id: projectId,
              conversation_id: rec.conversation_id,
              subagent_id: rec.id,
            }
          : rec.team_id
            ? {
                kind: 'team_conversation',
                project_id: projectId,
                team_conversation_id: rec.team_id,
                subagent_id: rec.id,
              }
            : member && memberHost
              ? {
                  kind: 'swarm',
                  project_id: projectId,
                  conversation_id: memberHost,
                  swarm_id: member.swarm_id,
                  member_name: member.member_name,
                  subagent_id: rec.id,
                }
              : null,
      };
      if (!member || item.tier !== 'running') {
        tasks.push(item);
        continue;
      }
      const key = JSON.stringify([member.swarm_id, member.member_name]);
      const siblings = runningByMember.get(key);
      if (siblings) siblings.push(item);
      else runningByMember.set(key, [item]);
    }
    for (const items of runningByMember.values()) {
      items.sort((a, b) => parseTaskTimestamp(b.started_at) - parseTaskTimestamp(a.started_at) || a.id.localeCompare(b.id));
      tasks.push(...items.slice(0, MEMBER_SUBAGENT_ROWS));
      const rest = items.length - MEMBER_SUBAGENT_ROWS;
      if (rest <= 0) continue;
      const first = items[0]!;
      tasks.push({
        id: `subagent_more:${projectId}:${first.swarm_id}:${first.member_name}`,
        tier: 'running',
        kind: 'subagent',
        status: 'running',
        title: `另有 ${rest} 个子任务运行中`,
        subtitle: `@${first.member_name} 的子任务`,
        project_id: projectId,
        project_name: first.project_name,
        node_id: first.node_id,
        node_name: first.node_name,
        node_connected: first.node_connected,
        parent_task_id: items.find((item) => item.parent_task_id)?.parent_task_id ?? null,
        swarm_id: first.swarm_id,
        member_name: first.member_name,
        // No start time of its own, which also sorts it after the rows it stands behind.
        started_at: null,
        can_stop: false,
        navigation: first.navigation ? { ...first.navigation, subagent_id: null, running_subagents: true } : null,
      });
    }
  }

  // 6. Managed browsers (`browser`): pending JS dialog goes to `waiting`, normal open tabs go to `resident`.
  const claimedBrowserIds = new Set<string>();
  const resolveBrowserTarget = (
    projectId: string,
    browserId: string,
  ): { conversation_id: string | null; team_conversation_id: string | null } => {
    const row = backend.db
      .prepare('SELECT kind, target_id FROM task_browser_tabs WHERE project_id=? AND browser_id=? LIMIT 1')
      .get(projectId, browserId) as { kind?: unknown; target_id?: unknown } | undefined;
    if (!row?.target_id) return { conversation_id: null, team_conversation_id: null };
    return row.kind === 'team_conversation'
      ? { conversation_id: null, team_conversation_id: String(row.target_id) }
      : { conversation_id: String(row.target_id), team_conversation_id: null };
  };

  for (const [browserId, surface] of backend.browsers.live.entries()) {
    if (claimedBrowserIds.has(browserId)) continue;
    const projectId = surface.project_id;
    if (!includeProject(projectId)) continue;
    claimedBrowserIds.add(browserId);

    const state = surface.interaction.state();
    const url = state.display_url || state.url || surface.origin;
    const hostname = extractHostname(url);
    const target = resolveBrowserTarget(projectId, browserId);
    const node = nodeMetaFor(null, projectId);
    const instanceRow = backend.db
      .prepare('SELECT created_at FROM browser_instances WHERE id=?')
      .get(browserId) as { created_at?: unknown } | undefined;

    const pendingDialog = surface.observer.getPendingDialog();
    const needsHuman = pendingDialog !== null;
    const status: BackgroundTaskStatus = needsHuman ? 'waiting' : 'running';
    const rawTitle = state.title?.trim() || hostname || browserId;
    const browserDetail = pendingDialog
      ? `等待处理弹窗 (${pendingDialog.type})`
      : hostname || (surface.navigation_mode === 'service' ? '本地预览' : '网页');

    tasks.push({
      id: `browser:${projectId}:${browserId}`,
      tier: needsHuman ? 'waiting' : 'resident',
      kind: 'browser',
      status,
      title: summarizeOneLine(rawTitle, 60),
      subtitle: formatSubtitle(projectId, node, browserDetail),
      project_id: projectId,
      project_name: projectNames.get(projectId) ?? null,
      ...node,
      started_at: instanceRow?.created_at ? String(instanceRow.created_at) : null,
      conversation_id: target.conversation_id,
      browser: {
        browser_id: browserId,
        url,
        hostname,
      },
      can_stop: true,
      navigation: {
        kind: 'browser',
        project_id: projectId,
        conversation_id: target.conversation_id,
        team_conversation_id: target.team_conversation_id,
        browser_id: browserId,
      },
    });
  }

  for (const creating of backend.browsers.activeCreations()) {
    if (claimedBrowserIds.has(creating.browser_id) || !includeProject(creating.project_id)) continue;
    const target = resolveBrowserTarget(creating.project_id, creating.browser_id);
    const node = nodeMetaFor(null, creating.project_id);
    tasks.push({
      id: `browser:${creating.project_id}:${creating.browser_id}`,
      tier: 'resident',
      kind: 'browser',
      status: 'running',
      title: '正在启动浏览器页面…',
      subtitle: formatSubtitle(creating.project_id, node, creating.browser_id),
      project_id: creating.project_id,
      project_name: projectNames.get(creating.project_id) ?? null,
      ...node,
      started_at: null,
      conversation_id: target.conversation_id,
      can_stop: true,
      navigation: {
        kind: 'browser',
        project_id: creating.project_id,
        conversation_id: target.conversation_id,
        team_conversation_id: target.team_conversation_id,
        browser_id: creating.browser_id,
      },
    });
  }

  // 7. Connection probes, node onboarding, discovery, skill installs & CLI sign-ins (`connection` / `workflow`).
  if (!filterProjectId) {
    for (const test of backend.agentTests.listActive()) {
      const node = nodeMetaFor(test.node_id, null);
      tasks.push({
        id: `agent_test:${test.id}`,
        tier: 'running',
        kind: 'connection',
        status: test.state === 'cancelling' ? 'cancelling' : 'running',
        title: `${providerLabel(test.provider)} 连接测试`,
        subtitle: formatSubtitle(null, node, test.mode === 'inference' ? '模型推理验证' : '配置探测'),
        project_id: null,
        project_name: null,
        ...node,
        started_at: test.created_at,
        provider: test.provider,
        model: test.model,
        can_stop: test.state !== 'cancelling',
        navigation: { kind: 'agents' },
      });
    }

    for (const onboarding of backend.nodeOnboarding.listActive()) {
      const waitingUser = onboarding.state === 'choosing_user' || onboarding.state === 'needs_setup';
      tasks.push({
        id: `onboarding:${onboarding.id}`,
        tier: waitingUser ? 'waiting' : 'running',
        kind: 'connection',
        status: waitingUser ? 'waiting' : 'running',
        title: `节点接入 · ${onboarding.name || onboarding.host}`,
        subtitle: `${onboarding.username}@${onboarding.host}:${onboarding.port}`,
        project_id: null,
        project_name: null,
        node_id: onboarding.host,
        node_name: onboarding.name || onboarding.host,
        node_connected: true,
        started_at: onboarding.created_at,
        can_stop: true,
        navigation: { kind: 'nodes' },
      });
    }

    for (const scan of backend.agentDiscovery.listActive()) {
      const node = nodeMetaFor(scan.node_id, null);
      tasks.push({
        id: `discovery:${scan.scan_id}`,
        tier: 'running',
        kind: 'connection',
        status: 'running',
        title: `扫描节点 Agent · ${node.node_name ?? scan.node_id}`,
        subtitle: formatSubtitle(null, node, scan.node_id === 'local' ? 'local' : null),
        project_id: null,
        project_name: null,
        ...node,
        started_at: scan.updated_at,
        can_stop: true,
        navigation: { kind: 'agents' },
      });
    }

    for (const login of backend.antigravityLogins.listActive()) {
      const waitingCode = login.state === 'awaiting_code';
      const node = nodeMetaFor(login.node_id, null);
      tasks.push({
        id: `antigravity_login:${login.id}`,
        tier: waitingCode ? 'waiting' : 'running',
        kind: 'connection',
        status: waitingCode ? 'waiting' : 'running',
        title: 'Antigravity CLI 登录认证',
        subtitle: formatSubtitle(null, node, waitingCode ? '等待输入授权码' : '正在验证登录'),
        project_id: null,
        project_name: null,
        ...node,
        started_at: login.started_at,
        provider: 'antigravity',
        can_stop: true,
        navigation: { kind: 'agents' },
      });
    }
  }

  for (const job of backend.skillInstalls.listActive()) {
    const jobProjectId = job.scope?.type === 'project' ? job.scope.target_id : null;
    if (filterProjectId && jobProjectId !== filterProjectId) continue;
    const waitingAuth = job.state === 'authentication_required';
    const node = nodeMetaFor(null, jobProjectId);
    tasks.push({
      id: `skill_install:${job.id}`,
      tier: waitingAuth ? 'waiting' : 'running',
      kind: 'workflow',
      status: waitingAuth ? 'waiting' : 'running',
      title: `安装技能 · ${summarizeOneLine(job.name || job.source, 46)}`,
      subtitle: formatSubtitle(
        jobProjectId,
        node,
        waitingAuth ? '等待浏览器授权' : '下载与安装中',
      ),
      project_id: jobProjectId,
      project_name: jobProjectId ? (projectNames.get(jobProjectId) ?? null) : null,
      ...node,
      started_at: job.created_at,
      can_stop: true,
      navigation: {
        kind: 'extensions',
        project_id: jobProjectId,
      },
    });
  }

  // Sort deterministically: running -> waiting -> resident, newest `started_at` first within each tier.
  tasks.sort((a, b) => {
    const tierDiff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
    if (tierDiff !== 0) return tierDiff;
    const timeDiff = parseTaskTimestamp(b.started_at) - parseTaskTimestamp(a.started_at);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });

  return {
    tasks,
    generated_at: new Date().toISOString(),
  };
}

function stopResult(
  taskId: string,
  action: BackgroundTaskAction,
  outcome: BackgroundTaskStopOutcome,
  reason?: string | null,
): BackgroundTaskStopResult {
  return {
    task_id: taskId,
    action,
    outcome,
    stopped: outcome === 'stopped',
    ...(reason ? { reason } : {}),
  };
}

/**
 * Stop/cancel a background task through its authoritative subsystem owner while
 * enforcing authoritative project ownership, execution-attempt identity, and
 * Crossnode's owner-stop semantics.
 */
export async function stopBackgroundTask(
  backend: Backend,
  input: {
    task_id: string;
    action?: BackgroundTaskAction;
    project_id?: string;
    expected_session_id?: string;
    attempt_id?: string;
    attempt_seq?: number;
  },
  requestId?: string,
): Promise<BackgroundTaskStopResult> {
  const action: BackgroundTaskAction = input.action ?? 'stop';
  const parts = input.task_id.split(':');
  const prefix = parts[0];
  const makeKey = (tag: string) =>
    requestId
      ? `${tag}_${createHash('sha256').update(requestId).digest('hex').slice(0, 24)}`
      : `${tag}_${randomBytes(10).toString('hex')}`;

  if (action !== 'stop') {
    fail('INVALID_REQUEST', 'Unsupported background task action.');
  }

  switch (prefix) {
    case 'service': {
      const [, projectId, serviceId] = parts;
      if (!projectId || !serviceId || (input.project_id && input.project_id !== projectId)) {
        markRequestRejected(new Error('Invalid service task ID'));
        fail('INVALID_REQUEST', 'Invalid service background task identifier.');
      }
      const host = backend.requireOpen(projectId);
      await backend.services.stop(host, serviceId);
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'command': {
      const [, projectId, operationId] = parts;
      if (!projectId || !operationId || (input.project_id && input.project_id !== projectId)) {
        fail('INVALID_REQUEST', 'Invalid command background task identifier.');
      }
      const host = backend.requireOpen(projectId);
      const serviceManager = backend.services.managers.get(projectId);
      const inHostCommands = host.commands.running.has(operationId);
      const inServiceCommands = Boolean(serviceManager?.running.has(operationId));
      const inProjectStore = Boolean(
        host.store.db.prepare('SELECT 1 FROM operations WHERE id=?').get(operationId),
      );
      if (!inHostCommands && !inServiceCommands && !inProjectStore) {
        return stopResult(input.task_id, action, 'rejected', 'NOT_FOUND');
      }
      // Mark any pending ConversationBackground continuation in THIS project waiting on this
      // command as owner-stopped BEFORE cancelling the process, and abort only its target turn.
      const cancelledWaits = backend.conversations.background.cancelByOperation(
        projectId,
        operationId,
        'owner_stopped',
      );
      for (const wait of cancelledWaits) {
        await backend.conversations.cancelBackgroundTarget(wait.conversation_id, wait.target_turn_id);
      }
      let cancelledProcess = false;
      if (inHostCommands) {
        await host.commands.cancel(operationId, 'OWNER_STOPPED');
        cancelledProcess = true;
      } else if (inServiceCommands && serviceManager) {
        await serviceManager.cancel(operationId, 'OWNER_STOPPED');
        cancelledProcess = true;
      }
      if (!cancelledProcess && cancelledWaits.length === 0) {
        return stopResult(input.task_id, action, 'rejected', 'ALREADY_INACTIVE');
      }
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'background_wait': {
      const [, projectId, sourceSessionId] = parts;
      if (!projectId || !sourceSessionId || (input.project_id && input.project_id !== projectId)) {
        fail('INVALID_REQUEST', 'Invalid background continuation identifier.');
      }
      const row = backend.db
        .prepare(
          `SELECT b.source_session_id, b.conversation_id, b.target_turn_id, b.state, c.project_id
           FROM conversation_background_continuations b
           JOIN conversations c ON c.id = b.conversation_id
           WHERE b.source_session_id = ?`,
        )
        .get(sourceSessionId) as
        | {
            source_session_id: string;
            conversation_id: string;
            target_turn_id: string;
            state: string;
            project_id: string;
          }
        | undefined;
      if (!row) {
        return stopResult(input.task_id, action, 'rejected', 'NOT_FOUND');
      }
      const actualProjectId = String(row.project_id);
      if (actualProjectId !== projectId) {
        fail('INVALID_REQUEST', 'Background continuation does not belong to the specified project.');
      }
      const cancelled = backend.conversations.background.cancelSource(sourceSessionId, 'owner_stopped');
      if (!cancelled) {
        return stopResult(input.task_id, action, 'rejected', 'ALREADY_INACTIVE');
      }
      await backend.conversations.cancelBackgroundTarget(
        cancelled.conversation_id,
        cancelled.target_turn_id,
      );
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'terminal': {
      const [, projectId, terminalId] = parts;
      if (!projectId || !terminalId || (input.project_id && input.project_id !== projectId)) {
        fail('INVALID_REQUEST', 'Invalid terminal background task identifier.');
      }
      backend.requireOpen(projectId);
      const activeTerm = backend.terminals.listActive(projectId).find((t) => t.id === terminalId);
      if (!activeTerm) {
        return stopResult(input.task_id, action, 'rejected', 'ALREADY_INACTIVE');
      }
      await backend.terminals.close({
        project_id: projectId,
        target: activeTerm.target,
        terminal_id: terminalId,
      });
      await backend.terminalPreviews.closeTerminal(terminalId);
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'session': {
      const [, projectId, sessionId] = parts;
      if (!projectId || !sessionId || (input.project_id && input.project_id !== projectId)) {
        fail('INVALID_REQUEST', 'Invalid session background task identifier.');
      }
      const sessionRow = backend.db
        .prepare('SELECT project_id FROM agent_sessions WHERE id=?')
        .get(sessionId) as { project_id?: unknown } | undefined;
      let actualProjectId = sessionRow?.project_id ? String(sessionRow.project_id) : null;
      if (!actualProjectId) {
        const durableRow = backend.db
          .prepare('SELECT record_json FROM session_durable_turns WHERE session_id=?')
          .get(sessionId) as { record_json?: unknown } | undefined;
        if (durableRow?.record_json) {
          const parsed = JSON.parse(String(durableRow.record_json)) as { project_id?: unknown };
          if (typeof parsed.project_id === 'string') actualProjectId = parsed.project_id;
        }
      }
      if (!actualProjectId) {
        return stopResult(input.task_id, action, 'rejected', 'NOT_FOUND');
      }
      if (actualProjectId !== projectId) {
        fail('INVALID_REQUEST', 'Session does not belong to the specified project.');
      }
      const turnRow = backend.db
        .prepare(
          `SELECT t.conversation_id, c.sidecar_of
           FROM conversation_turns t
           LEFT JOIN conversations c ON c.id = t.conversation_id
           WHERE t.id = ?`,
        )
        .get(sessionId) as
        | { conversation_id?: unknown; sidecar_of?: unknown }
        | undefined;
      let activeConvId: string | null = null;
      if (turnRow?.conversation_id && !turnRow.sidecar_of) {
        const conv = backend.conversations.get(String(turnRow.conversation_id));
        if (conv.active_session_id === sessionId) activeConvId = conv.id;
      }
      if (activeConvId) {
        backend.conversationGoals.pauseForUser(activeConvId);
        await backend.conversations.cancel(activeConvId, { nativeInterrupt: true });
        backend.cancelUnpublishedSends(activeConvId);
      } else {
        await backend.sessions.cancel(sessionId, 'session_cancelled', { nativeInterrupt: true });
      }
      const updated = backend.db
        .prepare('SELECT status FROM agent_sessions WHERE id=?')
        .get(sessionId) as { status?: unknown } | undefined;
      const updatedStatus = updated?.status ? String(updated.status) : '';
      const outcome: BackgroundTaskStopOutcome = TERMINAL_SESSION_STATUSES.has(updatedStatus)
        ? 'stopped'
        : 'accepted';
      return stopResult(input.task_id, action, outcome);
    }
    case 'swarm_member': {
      const [, swarmId, memberName] = parts;
      if (!swarmId || !memberName) {
        fail('INVALID_REQUEST', 'Invalid Swarm member background task identifier.');
      }
      const swarmRow = backend.db
        .prepare('SELECT project_id FROM swarms WHERE id=?')
        .get(swarmId) as { project_id?: unknown } | undefined;
      if (!swarmRow) {
        return stopResult(input.task_id, action, 'rejected', 'NOT_FOUND');
      }
      if (input.project_id && String(swarmRow.project_id) !== input.project_id) {
        fail('INVALID_REQUEST', 'Swarm member does not belong to the specified project.');
      }
      const res = (await backend.swarmService.ownerInvoke('swarm.member_cancel', {
        swarm_id: swarmId,
        target_name: memberName,
        ...(input.expected_session_id ? { expected_session_id: input.expected_session_id } : {}),
        idempotency_key: makeKey('bgtask_mc'),
      })) as {
        cancelled_active_session?: boolean;
        session_mismatch?: boolean;
        snapshot?: { members?: Array<{ name: string; member_state: string }> };
      };
      if (res.session_mismatch) {
        return stopResult(input.task_id, action, 'rejected', 'SESSION_MISMATCH');
      }
      const memberAfter = res.snapshot?.members?.find((m) => m.name === memberName);
      const stillActive =
        memberAfter?.member_state === 'working' || memberAfter?.member_state === 'killing';
      return stopResult(input.task_id, action, stillActive ? 'accepted' : 'stopped');
    }
    case 'subagent': {
      const [, projectId, subagentId] = parts;
      if (!projectId || !subagentId || (input.project_id && input.project_id !== projectId)) {
        fail('INVALID_REQUEST', 'Invalid subagent background task identifier.');
      }
      backend.requireOpen(projectId);
      const outcome = await backend.subagents.stop(
        {
          project_id: projectId,
          subagent_id: subagentId,
          ...(input.attempt_id ? { attempt_id: input.attempt_id } : {}),
          ...(input.attempt_seq !== undefined ? { attempt_seq: input.attempt_seq } : {}),
        },
        makeKey('stop'),
      );
      if (outcome.confirmed_terminal) {
        return stopResult(input.task_id, action, 'stopped', outcome.reason ?? null);
      }
      if (outcome.status === 'accepted') {
        return stopResult(input.task_id, action, 'accepted', outcome.reason ?? null);
      }
      return stopResult(
        input.task_id,
        action,
        'rejected',
        outcome.reason ?? (outcome.status === 'unknown' ? 'STOP_UNCONFIRMED' : 'STOP_REJECTED'),
      );
    }
    case 'browser': {
      const [, projectId, browserId] = parts;
      if (!projectId || !browserId || (input.project_id && input.project_id !== projectId)) {
        fail('INVALID_REQUEST', 'Invalid browser background task identifier.');
      }
      const host = backend.requireOpen(projectId);
      const binding = backend.db
        .prepare('SELECT kind, target_id FROM task_browser_tabs WHERE project_id=? AND browser_id=?')
        .get(projectId, browserId) as { kind?: unknown; target_id?: unknown } | undefined;
      if (binding?.kind && binding?.target_id) {
        await backend.taskBrowsers.close(
          host,
          { kind: String(binding.kind) as 'conversation' | 'team_conversation', id: String(binding.target_id) },
          browserId,
        );
      } else {
        await backend.browsers.close(host, browserId);
      }
      await backend.terminalPreviews.closeBrowser(projectId, browserId);
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'agent_test': {
      const [, testId] = parts;
      if (!testId) fail('INVALID_REQUEST', 'Invalid connection test identifier.');
      const updated = backend.agentTests.cancel(testId);
      return stopResult(
        input.task_id,
        action,
        updated.state === 'cancelling' ? 'accepted' : 'stopped',
      );
    }
    case 'onboarding': {
      const [, onboardingId] = parts;
      if (!onboardingId) fail('INVALID_REQUEST', 'Invalid node onboarding identifier.');
      backend.nodeOnboarding.cancel(onboardingId);
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'discovery': {
      const [, scanId] = parts;
      if (!scanId) fail('INVALID_REQUEST', 'Invalid agent discovery identifier.');
      backend.agentDiscovery.cancel(scanId);
      return stopResult(input.task_id, action, 'stopped');
    }
    case 'skill_install': {
      const [, installId] = parts;
      if (!installId) fail('INVALID_REQUEST', 'Invalid skill install identifier.');
      const job = backend.skillInstalls.status(installId);
      const jobProjectId = job.scope?.type === 'project' ? job.scope.target_id : null;
      if (input.project_id && jobProjectId !== input.project_id) {
        fail('INVALID_REQUEST', 'Skill installation does not belong to the specified project.');
      }
      if (job.state !== 'downloading' && job.state !== 'authentication_required') {
        return stopResult(input.task_id, action, 'rejected', 'ALREADY_INACTIVE');
      }
      const cancelled = backend.skillInstalls.cancel(installId);
      return stopResult(
        input.task_id,
        action,
        cancelled.state === 'cancelled' ? 'stopped' : 'rejected',
      );
    }
    case 'antigravity_login': {
      const [, loginId] = parts;
      if (!loginId) fail('INVALID_REQUEST', 'Invalid Antigravity login identifier.');
      await backend.antigravityLogins.cancel(loginId);
      return stopResult(input.task_id, action, 'stopped');
    }
    default:
      fail('INVALID_REQUEST', `Unsupported background task type: ${prefix}`);
  }
}
