import type { Conversation, Conversations } from './conversations.ts';
import type { TeamConversations } from './team-conversations.ts';
import type { AgentProvider } from '../../agent-host/src/profile.ts';
import type { ProjectGitSummary } from './checkout-status-cache.ts';

export interface ThreadCheckoutSummary {
  checkout_id: string;
  kind: 'primary' | 'managed_worktree' | 'external_worktree';
  branch_label: string | null;
  state: ProjectGitSummary['state'];
  dirty: boolean;
  stale: boolean;
}

export interface ProjectionCursor {
  epoch: string;
  sequence: number;
}

export interface ProjectionSnapshot<T> {
  schema_version: 1;
  kind: string;
  scope: string;
  cursor: ProjectionCursor | null;
  items: T[];
  generated_at: string;
}

export interface ThreadShell {
  kind: 'conversation' | 'team_conversation';
  id: string;
  project_id: string;
  title: string;
  revision: number;
  status: string;
  unread: boolean;
  attention: 'none' | 'input' | 'failed';
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  archived: boolean;
  archived_at: string | null;
  deleted: boolean;
  deleted_at: string | null;
  // Solo conversation lightweight fields
  agent_profile_id?: string;
  provider?: AgentProvider | null;
  turn_count?: number;
  active_session_id?: string | null;
  last_session_id?: string | null;
  forked?: boolean;
  fork_parent_id?: string | null;
  fork_root_id?: string | null;
  branch_count?: number;
  cleanup_pending?: boolean;
  // Team conversation lightweight fields
  squad_id?: string;
  run_id?: string | null;
  phase?: string;
  member_count?: number;
  // Pure SQLite cached checkout metadata (never spawns Git during list projection)
  checkout_summary?: ThreadCheckoutSummary | null;
}

export interface UnreadProjectSummary {
  project_id: string;
  unread: number;
  attention: number;
}

export function conversationToThreadShell(conversation: Conversation): ThreadShell {
  return {
    kind: 'conversation',
    id: conversation.id,
    project_id: conversation.project_id,
    title: conversation.title,
    revision: conversation.revision,
    status: conversation.status,
    unread: conversation.unread,
    attention: conversation.attention,
    created_at: conversation.created_at,
    updated_at: conversation.updated_at,
    last_activity_at: conversation.last_activity_at,
    archived: conversation.archived,
    archived_at: conversation.archived_at,
    deleted: conversation.deleted,
    deleted_at: conversation.deleted_at,
    agent_profile_id: conversation.agent_profile_id,
    provider: conversation.agent_profile?.provider ?? null,
    turn_count: conversation.turn_count,
    active_session_id: conversation.active_session_id,
    last_session_id: conversation.last_session_id,
    forked: conversation.forked,
    fork_parent_id: conversation.fork_parent_id,
    fork_root_id: conversation.fork_root_id,
    branch_count: conversation.branch_count,
    cleanup_pending: conversation.cleanup_pending,
  };
}

export function teamConversationToThreadShell(
  conversation: ReturnType<TeamConversations['get']>,
): ThreadShell {
  return {
    kind: 'team_conversation',
    id: conversation.id,
    project_id: conversation.project_id,
    title: conversation.title,
    revision: conversation.revision,
    status: String(conversation.status),
    unread: conversation.unread,
    attention: conversation.attention,
    created_at: conversation.created_at,
    updated_at: conversation.updated_at,
    last_activity_at: conversation.updated_at,
    archived: conversation.archived,
    archived_at: conversation.archived_at ?? null,
    deleted: conversation.deleted,
    deleted_at: conversation.deleted_at ?? null,
    squad_id: conversation.squad_id,
    run_id: conversation.run_id ?? null,
    phase: conversation.phase,
    member_count: conversation.members.length,
  };
}

export interface ProjectionStorePorts {
  conversations: Conversations;
  projectCursor: (projectId: string) => ProjectionCursor | null;
  systemCursor: () => ProjectionCursor | null;
  checkoutSummary?: (projectId: string, checkoutId?: string) => ThreadCheckoutSummary | null;
}

/** Unified read-model projection layer separating lightweight list ThreadShells
 * from full thread hydration, capturing stream cursors BEFORE querying state so
 * snapshot + cursor reconnects never miss concurrent mutations. */
export class ProjectionStore {
  private readonly ports: ProjectionStorePorts;
  constructor(ports: ProjectionStorePorts) {
    this.ports = ports;
  }

  projectThreadShells(
    projectId: string,
    options: { limit?: number; include_archived?: boolean } = {},
  ): ProjectionSnapshot<ThreadShell> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)));
    const includeArchived = options.include_archived === true;
    // Capture cursor BEFORE reading so events committed during projection still stream.
    let cursor: ProjectionCursor | null = null;
    try {
      cursor = this.ports.projectCursor(projectId);
    } catch {
      cursor = null;
    }
    const checkoutCache = new Map<string, ThreadCheckoutSummary | null>();
    const lookupCheckout = (checkoutId?: string): ThreadCheckoutSummary | null => {
      const key = checkoutId ?? 'primary';
      if (checkoutCache.has(key)) return checkoutCache.get(key) ?? null;
      const summary = this.ports.checkoutSummary?.(projectId, key) ?? null;
      checkoutCache.set(key, summary);
      return summary;
    };
    const attachCheckout = (shell: ThreadShell, checkoutId?: string): ThreadShell => {
      const summary = lookupCheckout(checkoutId);
      return summary ? { ...shell, checkout_summary: summary } : shell;
    };
    const items = this.ports.conversations
      .list({ project_id: projectId, limit, include_archived: includeArchived })
      .map((item) => attachCheckout(conversationToThreadShell(item), item.checkout_id));
    return {
      schema_version: 1,
      kind: 'project.thread_shells',
      scope: projectId,
      cursor,
      items,
      generated_at: new Date().toISOString(),
    };
  }

  unreadSummary(): ProjectionSnapshot<UnreadProjectSummary> {
    let cursor: ProjectionCursor | null = null;
    try {
      cursor = this.ports.systemCursor();
    } catch {
      cursor = null;
    }
    const counts = new Map<string, UnreadProjectSummary>();
    for (const item of this.ports.conversations.unreadCounts()) {
      const count = counts.get(item.project_id) ?? {
        project_id: item.project_id,
        unread: 0,
        attention: 0,
      };
      count.unread += item.unread;
      count.attention += item.attention;
      counts.set(item.project_id, count);
    }
    return {
      schema_version: 1,
      kind: 'system.unread_summary',
      scope: 'system',
      cursor,
      items: [...counts.values()],
      generated_at: new Date().toISOString(),
    };
  }
}
