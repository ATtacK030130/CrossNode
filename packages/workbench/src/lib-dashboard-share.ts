import { createStore, useStoreSelector } from './lib-store.ts';
import type { DashboardReading } from './lib-dashboard-reading.ts';

/**
 * Readings the status bar has already fetched, shared with the right-sidebar Overview so it
 * never opens a second poller. Kept apart from the dashboard component so the sidebar does
 * not depend on it.
 */

type DashboardRequest = { project_id: string } & (
  | { conversation_id: string }
  | { team_conversation_id: string; agent_profile_id?: string }
  | { session_id: string }
);

// Switching conversations or team members must not replace another scope's last sample.
// Keep a small in-memory history; nothing is persisted or shared across scopes.
const retainedReadings = new Map<string, DashboardReading>();
const dashboardSnapshots = createStore<Record<string, DashboardReading>>({});
const MAX_SHARED_SNAPSHOTS = 64;

export function retainedDashboardReading(key: string): DashboardReading | undefined {
  return retainedReadings.get(key);
}

export function rememberDashboardReading(key: string, data: DashboardReading) {
  retainedReadings.delete(key);
  retainedReadings.set(key, data);
  if (retainedReadings.size > 128) retainedReadings.delete(retainedReadings.keys().next().value!);
  const current = dashboardSnapshots.get();
  const kept = Object.keys(current).filter((existing) => existing !== key);
  const start = Math.max(0, kept.length - (MAX_SHARED_SNAPSHOTS - 1));
  const next: Record<string, DashboardReading> = {};
  for (let i = start; i < kept.length; i += 1) {
    const existingKey = kept[i]!;
    next[existingKey] = current[existingKey]!;
  }
  next[key] = data;
  dashboardSnapshots.set(next);
}

/** Canonical request key shared between SessionDashboard and right-sidebar Overview. */
export function dashboardRequestKeyFor(input: {
  projectId: string;
  conversationId?: string | null;
  teamConversationId?: string | null;
  sessionId?: string | null;
  agentProfileId?: string | null;
}): string | null {
  if (!input.projectId) return null;
  const params: DashboardRequest | null = input.conversationId
    ? { project_id: input.projectId, conversation_id: input.conversationId }
    : input.teamConversationId
      ? {
          project_id: input.projectId,
          team_conversation_id: input.teamConversationId,
          ...(input.agentProfileId ? { agent_profile_id: input.agentProfileId } : {}),
        }
      : input.sessionId
        ? { project_id: input.projectId, session_id: input.sessionId }
        : null;
  return params ? JSON.stringify(params) : null;
}

/** Subscribes to live readings published by SessionDashboard without opening a duplicate poller. */
export function useSharedDashboardSnapshot(
  requestKey: string | null,
): DashboardReading | undefined {
  const live = useStoreSelector(dashboardSnapshots, (snapshots) =>
    requestKey ? snapshots[requestKey] : undefined,
  );
  if (live) return live;
  return requestKey ? retainedReadings.get(requestKey) : undefined;
}

// Which request the status bar currently shows for a conversation. Team conversations
// let the user pick a member there, and the sidebar follows that same pick.
const activeDashboardKeys = createStore<Record<string, string>>({});

function dashboardScopeKey(
  projectId: string,
  conversationId?: string | null,
  teamConversationId?: string | null,
): string | null {
  if (!projectId) return null;
  if (conversationId) return `${projectId}\0c\0${conversationId}`;
  if (teamConversationId) return `${projectId}\0t\0${teamConversationId}`;
  return null;
}

/** Records which request the status bar is showing for a conversation. */
export function publishActiveDashboardKey(
  input: { projectId: string; conversationId?: string | null; teamConversationId?: string | null },
  requestKey: string,
) {
  const scope = dashboardScopeKey(input.projectId, input.conversationId, input.teamConversationId);
  if (!scope || !requestKey || activeDashboardKeys.get()[scope] === requestKey) return;
  activeDashboardKeys.set({ ...activeDashboardKeys.get(), [scope]: requestKey });
}

/** Reading the status bar currently shows for this conversation, for the right-sidebar Overview. */
export function useActiveDashboardSnapshot(input: {
  projectId: string;
  conversationId?: string | null;
  teamConversationId?: string | null;
  agentProfileId?: string | null;
}): DashboardReading | undefined {
  const scope = dashboardScopeKey(input.projectId, input.conversationId, input.teamConversationId);
  const published = useStoreSelector(activeDashboardKeys, (keys) =>
    scope ? keys[scope] : undefined,
  );
  return useSharedDashboardSnapshot(published ?? dashboardRequestKeyFor(input));
}
