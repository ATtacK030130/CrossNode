import type { Job, Message, PresenceState, RosterMember } from './lib-types.ts';

export type FieldAction = 'idle' | 'working' | 'reviewing' | 'planning' | 'testing' | 'starting' | 'waiting' | 'ended' | 'uncertain';
export type FieldStreamState = 'live' | 'connecting' | 'offline' | 'reset';

/** Only a confirmed working presence may select a work animation. */
export function memberFieldState(bound: boolean, member: RosterMember | undefined, jobs: Job[]) {
  const presence = member?.presence;
  const state: PresenceState = !bound ? 'standby' : presence?.state ?? 'unknown';
  const job = (presence?.job_id ? jobs.find((entry) => entry.id === presence.job_id) : undefined)
    ?? jobs.find((entry) => ['starting', 'running'].includes(entry.status))
    ?? jobs.find((entry) => entry.status === 'queued')
    ?? [...jobs].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  let action: FieldAction = 'idle';
  if (state === 'working') {
    action = job?.kind === 'supervisor' ? 'planning'
      : job?.responsibilities?.some((entry) => entry.kind === 'review') ? 'reviewing'
      : job?.responsibilities?.some((entry) => entry.kind === 'verification') ? 'testing'
      : 'working';
  } else if (state === 'starting') action = 'starting';
  else if (['waiting_approval', 'waiting_dependency', 'queued', 'blocked', 'paused'].includes(state)) action = 'waiting';
  else if (['unknown', 'disconnected', 'stale', 'failed'].includes(state)) action = 'uncertain';
  else if (['completed', 'cancelled'].includes(state)) action = 'ended';
  return { state, action, job };
}

export interface FieldMessageCursor {
  teamId: string;
  sequence: number;
  live: boolean;
  armedAt: number;
}

/** A first snapshot, reconnect, sequence reset or hidden-page update is a baseline, never a replay. */
export function advanceFieldMessages(
  previous: FieldMessageCursor | null,
  input: { teamId: string; messages: Message[] | undefined; live: boolean; visible: boolean; now: number },
): { cursor: FieldMessageCursor | null; fresh: Message[] } {
  const { teamId, messages, visible, now } = input;
  if (!messages) return { cursor: null, fresh: [] };
  const current = messages.filter((message) => message.team_id === teamId);
  const sequence = Math.max(0, ...current.map((message) => message.sequence));
  const live = input.live && visible;
  const baseline = !previous || previous.teamId !== teamId || !previous.live || !live || sequence < previous.sequence;
  const cursor = { teamId, sequence, live, armedAt: baseline ? now : previous.armedAt };
  if (baseline) return { cursor, fresh: [] };
  return {
    cursor,
    fresh: current.filter((message) => {
      const at = Date.parse(message.created_at);
      return message.sequence > previous.sequence && Number.isFinite(at)
        && at >= previous.armedAt && at <= now + 5000 && now - at <= 20000;
    }).sort((a, b) => a.sequence - b.sequence).slice(-3),
  };
}

export interface FieldRoute { from: string; to: string; messageId: string }
export const FIELD_OWNER = '__crossnode_field_owner__';

export function fieldMessageRoutes(message: Message, memberIds: string[]): FieldRoute[] {
  // System notices are visible in the transcript, but are not a teammate speaking.
  if (String(message.source) === 'system') return [];
  const from = message.from_member_id ?? FIELD_OWNER;
  if (from !== FIELD_OWNER && !memberIds.includes(from)) return [];
  const targets = message.to_member_id === null ? memberIds : [message.to_member_id];
  return targets.filter((to) => to !== from && memberIds.includes(to))
    .slice(0, 24).map((to) => ({ from, to, messageId: message.id }));
}
