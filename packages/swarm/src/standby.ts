/**
 * Pure rules for a Swarm that has finished its round, shared by the Host and the workbench so both
 * agree on what "finished" means. Keep this file free of Node imports.
 */

export const FINISHED_WORKSTREAM_STATUSES: ReadonlySet<string> = new Set(['verified', 'landed', 'completed']);
export const TERMINAL_WORKSTREAM_STATUSES: ReadonlySet<string> = new Set([
  ...FINISHED_WORKSTREAM_STATUSES,
  'cancelled',
]);
const ACTIVE_MEMBER_STATES = new Set(['spawning', 'queued', 'working']);
const PROBLEM_MEMBER_STATES = new Set(['failed', 'unknown']);
const RUNNING_LANDING_STATUSES = new Set(['staging', 'verifying']);

/** `attention_reason` of a Swarm the Host paused because its round was finished and nobody used it. */
export const SWARM_WRAPPED_REASON = 'ROUND_COMPLETE';
export const SWARM_WRAP_UP_IDLE_MS = 30 * 60_000;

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

function hasUndeliveredWake(member: { pending_wake_seq?: number; delivered_seq?: number }): boolean {
  return (
    typeof member.pending_wake_seq === 'number' &&
    typeof member.delivered_seq === 'number' &&
    member.pending_wake_seq > member.delivered_seq
  );
}

export function countSwarmAttentionItems(snapshot: SwarmStandbySnapshotLike): number {
  const budgetOut = snapshot.budget?.exhausted || snapshot.swarm.attention_reason === 'EPOCH_WAKE_BUDGET_EXHAUSTED';
  return snapshot.members.filter((m) => PROBLEM_MEMBER_STATES.has(m.member_state)).length
    + (snapshot.landings?.filter((l) => l.status === 'held_for_user' || l.status === 'conflict').length ?? 0)
    + (snapshot.active_loop_edges?.filter((e) => e.paused).length ?? 0)
    + (budgetOut ? 1 : 0);
}

/** An active Swarm in which nobody is running or about to run, and nothing waits on the owner. */
export function isSwarmSettled(snapshot: SwarmStandbySnapshotLike): boolean {
  if (snapshot.swarm.status !== 'active' || countSwarmAttentionItems(snapshot)) return false;
  let hasMember = false;
  for (const member of snapshot.members) {
    if (member.member_state === 'killed') continue;
    hasMember = true;
    if (ACTIVE_MEMBER_STATES.has(member.member_state) || member.member_state === 'killing' ||
        member.runtime_state === 'active' || member.runtime_state === 'reconnecting' || hasUndeliveredWake(member)) {
      return false;
    }
  }
  return hasMember;
}

/**
 * True when an active Swarm has completed its current round and is standing by for the owner:
 * no member is working/queued/spawning/reconnecting/waking, none is failed/unknown, no attention
 * blocker is active, and every tracked workstream is terminal (or no workstreams are tracked and
 * the coordinator settled into `waiting_for_user`).
 */
export function isSwarmRoundStandby(snapshot: SwarmStandbySnapshotLike | null | undefined): boolean {
  if (!snapshot || !isSwarmSettled(snapshot)) return false;
  const workstreams = snapshot.swarm.overview?.workstreams ?? [];
  return workstreams.length > 0
    ? workstreams.every((ws) => TERMINAL_WORKSTREAM_STATUSES.has(ws.status))
    : snapshot.members.some((m) => m.role === 'coordinator' && m.member_state === 'waiting_for_user');
}

/**
 * True when a standing-by Swarm may be wrapped up once it has also been idle long enough.
 * Without workstreams the coordinator may simply be asking a question, so that never qualifies.
 */
export function canWrapUpSwarm(snapshot: SwarmStandbySnapshotLike): boolean {
  return (
    (snapshot.swarm.overview?.workstreams?.length ?? 0) > 0 &&
    !snapshot.landings?.some((l) => RUNNING_LANDING_STATUSES.has(l.status)) &&
    isSwarmRoundStandby(snapshot)
  );
}

/** Paused by the Host after a finished round (not by the owner): `/swarm` reopens it by itself. */
export function isSwarmWrapped(
  swarm: { status: string; attention_reason?: string | null } | null | undefined,
): boolean {
  return swarm?.status === 'paused' && swarm.attention_reason === SWARM_WRAPPED_REASON;
}
