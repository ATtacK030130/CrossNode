import { cachedListsByPrefix } from './lib-list-cache.ts';

export const RECENT_CONVERSATION_CHOICES_KEY = 'crossnode.new-conversation-recent.v1';
const MAX_RECENT_ITEMS = 100;

export interface RecentConversationChoices {
  agents: string[];
  squads: string[];
}

interface CachedAgentConversation {
  agent_profile_id?: unknown;
  created_at?: unknown;
}

interface CachedTeamConversation {
  squad_id?: unknown;
  created_at?: unknown;
}

function normalizeIds(value: unknown, limit = MAX_RECENT_ITEMS): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
    if (result.length >= limit) break;
  }
  return result;
}

export function recordRecentId(
  current: readonly string[],
  id: string,
  limit = MAX_RECENT_ITEMS,
): string[] {
  if (!id) return normalizeIds(current, limit);
  return normalizeIds([id, ...current], limit);
}

export function mergeRecentIds(...sources: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const source of sources) {
    for (const entry of source) {
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      result.push(entry);
      if (result.length >= MAX_RECENT_ITEMS) return result;
    }
  }
  return result;
}

export function sortByRecentSelection<T>(
  items: readonly T[],
  getId: (item: T) => string,
  recentIds: readonly string[],
): T[] {
  if (items.length <= 1 || recentIds.length === 0) return [...items];
  const rank = new Map<string, number>();
  for (let i = 0; i < recentIds.length; i++) {
    const id = recentIds[i];
    if (id && !rank.has(id)) rank.set(id, i);
  }
  if (rank.size === 0) return [...items];
  return items
    .map((item, index) => ({
      item,
      index,
      order: rank.get(getId(item)) ?? Number.POSITIVE_INFINITY,
    }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map((entry) => entry.item);
}

function extractRecentFromCachedConversations(
  lists: readonly unknown[],
  idField: 'agent_profile_id' | 'squad_id',
): string[] {
  const rows: Array<{ id: string; createdAt: string }> = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const record = item as CachedAgentConversation & CachedTeamConversation;
      const id = record[idField];
      const createdAt = record.created_at;
      if (typeof id === 'string' && id) {
        rows.push({ id, createdAt: typeof createdAt === 'string' ? createdAt : '' });
      }
    }
  }
  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return normalizeIds(rows.map((row) => row.id));
}

function readStoredChoices(): RecentConversationChoices {
  try {
    if (typeof localStorage === 'undefined') return { agents: [], squads: [] };
    const raw = localStorage.getItem(RECENT_CONVERSATION_CHOICES_KEY);
    if (!raw) return { agents: [], squads: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { agents: [], squads: [] };
    const record = parsed as { agents?: unknown; squads?: unknown };
    return {
      agents: normalizeIds(record.agents),
      squads: normalizeIds(record.squads),
    };
  } catch {
    return { agents: [], squads: [] };
  }
}

function writeStoredChoices(choices: RecentConversationChoices) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(RECENT_CONVERSATION_CHOICES_KEY, JSON.stringify(choices));
  } catch {
    /* Storage may be unavailable in restricted contexts. */
  }
}

export function readRecentConversationChoices(): RecentConversationChoices {
  const stored = readStoredChoices();
  const cachedAgents = extractRecentFromCachedConversations(
    cachedListsByPrefix<unknown>('conversations:'),
    'agent_profile_id',
  );
  const cachedSquads = extractRecentFromCachedConversations(
    cachedListsByPrefix<unknown>('team-conversations:'),
    'squad_id',
  );
  return {
    agents: mergeRecentIds(stored.agents, cachedAgents),
    squads: mergeRecentIds(stored.squads, cachedSquads),
  };
}

export function recordRecentAgentChoice(agentProfileId: string) {
  if (!agentProfileId) return;
  const current = readRecentConversationChoices();
  writeStoredChoices({
    agents: recordRecentId(current.agents, agentProfileId),
    squads: current.squads,
  });
}

export function recordRecentSquadChoice(squadId: string) {
  if (!squadId) return;
  const current = readRecentConversationChoices();
  writeStoredChoices({
    agents: current.agents,
    squads: recordRecentId(current.squads, squadId),
  });
}
