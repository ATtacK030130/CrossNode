/** Semantic state only: this module does not choose assets, animation, color or layout. */
export const presenceStates = [
  'standby',
  'queued',
  'starting',
  'working',
  'waiting_dependency',
  'waiting_approval',
  'blocked',
  'stale',
  'disconnected',
  'completed',
  'failed',
  'cancelled',
  'unknown',
  'paused',
] as const;
export type PresenceState = (typeof presenceStates)[number];

// Structural snapshots deliberately avoid a dependency on mutable scheduler or Agent runtime code.
export interface PresenceMemberSnapshot {
  id: string;
  agent_profile_id: string;
  role?: string;
}
export interface PresenceTeamSnapshot {
  definition: {
    id: string;
    project_id?: string;
    task_id?: string;
    members?: readonly PresenceMemberSnapshot[];
  };
  status: string;
}
export interface PresenceJobSnapshot {
  id: string;
  team_id: string;
  member_id: string;
  status: string;
  depends_on: readonly string[];
  session_id?: string | null;
  cancel_requested?: boolean;
  result?: unknown;
}
export interface PresenceSessionSnapshot {
  id: string;
  project_id?: string;
  status: string;
  agent_profile?: { profile_id: string } | null;
  result?: unknown;
  runtime?: {
    last_activity_at?: string | null;
    inactivity_warning?: boolean;
    waiting_for_approval?: boolean;
    active_tool?: boolean;
    grant_expires_at?: string | null;
  } | null;
}
export interface MemberPresenceInput {
  team: PresenceTeamSnapshot;
  member: PresenceMemberSnapshot;
  job?: PresenceJobSnapshot | null;
  session?: PresenceSessionSnapshot | null;
  dependency_jobs?: readonly PresenceJobSnapshot[];
  /** Observation of this member's runtime node, not a global Agent/other-task connection. */
  connection?: { connected: boolean | null; observed_at?: string | null };
  /** Explicit clock input keeps the reducer deterministic. No implicit wall-clock calls. */
  now?: string | number;
  /** Optional presentation freshness policy. No implicit deadline or cancellation. */
  stale_after_ms?: number;
}

export type PresenceEvidence = {
  source: 'binding' | 'team' | 'job' | 'session' | 'dependency' | 'connection';
  code: string;
  reference_id: string;
};
export interface MemberPresence {
  task_key: string;
  team_id: string;
  member_id: string;
  agent_profile_id: string;
  job_id: string | null;
  session_id: string | null;
  state: PresenceState;
  semantic_action: PresenceState;
  reason: string;
  source: 'execution_evidence';
  evidence: PresenceEvidence[];
  /** null means no linked runtime completion evidence was supplied. */
  model_reported_complete: boolean | null;
  session_exit_code: number | null;
  test_verification: 'not_inferred';
  /** Acceptance is team-scoped, never attributed to an individual job or model reply. */
  team_user_acceptance: 'accepted' | 'changes_requested' | 'not_recorded';
}

const teamStatuses = new Set([
  'draft',
  'running',
  'paused',
  'cancelled',
  'review_required',
  'accepted',
  'changes_requested',
  'needs_attention',
]);
const jobStatuses = new Set([
  'queued',
  'starting',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
]);
const sessionStatuses = new Set([
  'accepted',
  'preparing',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
]);
const terminal = new Set(['succeeded', 'failed', 'cancelled']);
const activeSession = new Set(['accepted', 'preparing', 'running', 'cancelling']);

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A tuple is collision-free even if a future ID grammar permits punctuation. */
export function presenceTaskKey(teamId: string, memberId: string, jobId: string | null) {
  return JSON.stringify([teamId, memberId, jobId]);
}

function time(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Reduces one member/task binding. Never shares a global Agent state across jobs;
 * never treats a status label, exit code or decorative text as test/user acceptance.
 */
export function deriveMemberPresence(input: MemberPresenceInput): MemberPresence {
  const { team, member, job, session } = input;
  const teamId = team.definition.id;
  const evidence: PresenceEvidence[] = [];
  const result: MemberPresence = {
    task_key: presenceTaskKey(teamId, member.id, job?.id ?? null),
    team_id: teamId,
    member_id: member.id,
    agent_profile_id: member.agent_profile_id,
    job_id: job?.id ?? null,
    session_id: job?.session_id ?? null,
    state: 'unknown',
    semantic_action: 'unknown',
    reason: 'snapshot_unrecognized',
    source: 'execution_evidence',
    evidence,
    model_reported_complete: null,
    session_exit_code: null,
    test_verification: 'not_inferred',
    team_user_acceptance:
      team.status === 'accepted'
        ? 'accepted'
        : team.status === 'changes_requested'
          ? 'changes_requested'
          : 'not_recorded',
  };
  const note = (source: PresenceEvidence['source'], code: string, reference_id: string) => {
    evidence.push({ source, code, reference_id });
  };
  const finish = (state: PresenceState, reason: string): MemberPresence => ({
    ...result,
    state,
    semantic_action: state,
    reason,
  });

  if (team.definition.members) {
    const bound = team.definition.members.filter((candidate) => candidate.id === member.id);
    if (bound.length !== 1 || bound[0].agent_profile_id !== member.agent_profile_id) {
      note('binding', 'member_binding_mismatch', member.id);
      return finish('unknown', 'member_binding_mismatch');
    }
  }
  if (job && (job.team_id !== teamId || job.member_id !== member.id)) {
    note('binding', 'job_binding_mismatch', job.id);
    return finish('unknown', 'job_binding_mismatch');
  }
  if (
    session &&
    (!job ||
      !job.session_id ||
      session.id !== job.session_id ||
      (team.definition.project_id !== undefined &&
        session.project_id !== undefined &&
        session.project_id !== team.definition.project_id) ||
      (session.agent_profile && session.agent_profile.profile_id !== member.agent_profile_id))
  ) {
    note('binding', 'session_binding_mismatch', session.id);
    return finish('unknown', 'session_binding_mismatch');
  }
  note(
    'team',
    teamStatuses.has(team.status) ? 'status_' + team.status : 'status_unrecognized',
    teamId,
  );
  if (!teamStatuses.has(team.status)) return finish('unknown', 'team_status_unrecognized');
  if (job) {
    note(
      'job',
      jobStatuses.has(job.status) ? 'status_' + job.status : 'status_unrecognized',
      job.id,
    );
    if (!jobStatuses.has(job.status)) return finish('unknown', 'job_status_unrecognized');
  }
  if (session) {
    note(
      'session',
      sessionStatuses.has(session.status) ? 'status_' + session.status : 'status_unrecognized',
      session.id,
    );
    if (!sessionStatuses.has(session.status))
      return finish('unknown', 'session_status_unrecognized');
    const sessionResult = object(session.result);
    const finalEvent = object(sessionResult?.final_event);
    result.model_reported_complete =
      session.status === 'succeeded' ||
      (finalEvent?.kind === 'turn.finished' && finalEvent.status === 'completed');
    result.session_exit_code =
      typeof sessionResult?.exit_code === 'number' && Number.isInteger(sessionResult.exit_code)
        ? sessionResult.exit_code
        : null;
  }

  // A disconnection is a more specific unknown outcome, never proof of successful completion.
  const stopReason = object(session?.result)?.stop_reason ?? object(job?.result)?.stop_reason;
  if (stopReason === 'disconnected') {
    note(session ? 'session' : 'job', 'stop_disconnected', session?.id ?? job?.id ?? teamId);
    return finish('disconnected', 'runtime_disconnected');
  }
  if (job?.status === 'unknown' || session?.status === 'unknown')
    return finish(
      'unknown',
      session?.status === 'unknown' ? 'session_outcome_unknown' : 'job_outcome_unknown',
    );

  // A terminal job must not hide a still-live native session (cancellation may still be pending).
  if (job && terminal.has(job.status) && session && activeSession.has(session.status)) {
    note('binding', 'terminal_job_has_active_session', job.id);
    return finish('unknown', 'terminal_job_has_active_session');
  }
  // Runtime failure/cancellation dominates a stale success label; no green success inference.
  if (session?.status === 'failed' || job?.status === 'failed')
    return finish('failed', 'execution_failed');
  if (session?.status === 'cancelled' || job?.status === 'cancelled')
    return finish('cancelled', 'execution_cancelled');
  if (session?.status === 'succeeded' || job?.status === 'succeeded')
    return finish('completed', 'execution_completed_not_acceptance');

  // Current transport observations apply to live/pending bindings, not already-finished history.
  if (input.connection?.connected === false) {
    note('connection', 'disconnected', member.id);
    return finish('disconnected', 'runtime_node_disconnected');
  }
  if (job?.cancel_requested || session?.status === 'cancelling') {
    note('job', 'cancellation_requested', job?.id ?? session!.id);
    return finish('blocked', 'cancellation_pending');
  }
  if (session?.runtime?.waiting_for_approval) {
    note('session', 'waiting_for_local_approval', session.id);
    return finish('waiting_approval', 'waiting_for_local_approval');
  }

  const now = time(input.now);
  if (input.now !== undefined && now === null)
    return finish('unknown', 'invalid_observation_clock');
  if (
    input.stale_after_ms !== undefined &&
    (!Number.isFinite(input.stale_after_ms) || input.stale_after_ms <= 0)
  )
    return finish('unknown', 'invalid_freshness_policy');
  if (session && activeSession.has(session.status)) {
    const activeTool = session.runtime?.active_tool === true;
    const lastActivity = time(session.runtime?.last_activity_at);
    const observed = time(input.connection?.observed_at);
    const staleTransport =
      now !== null &&
      input.stale_after_ms !== undefined &&
      observed !== null &&
      now - observed >= input.stale_after_ms;
    const staleActivity =
      !activeTool &&
      now !== null &&
      input.stale_after_ms !== undefined &&
      lastActivity !== null &&
      now - lastActivity >= input.stale_after_ms;
    if (staleTransport || staleActivity || (!activeTool && session.runtime?.inactivity_warning)) {
      note(
        staleTransport ? 'connection' : 'session',
        staleTransport ? 'observation_stale' : 'activity_warning',
        staleTransport ? member.id : session.id,
      );
      return finish(
        'stale',
        staleTransport ? 'connection_observation_stale' : 'session_activity_stale',
      );
    }
    if (session.status === 'running') return finish('working', 'linked_session_running');
    return finish('starting', 'linked_session_starting');
  }
  if (job?.session_id && !session) {
    note('binding', 'session_snapshot_missing', job.session_id);
    return finish('unknown', 'session_snapshot_missing');
  }
  if (job?.status === 'running') return finish('unknown', 'running_job_without_session_evidence');
  if (job?.status === 'starting') return finish('starting', 'job_starting');

  // Dependencies gate pending jobs; a missing snapshot never means the dependency succeeded.
  if (job?.status === 'queued') {
    let waiting = false;
    let blocked = false;
    for (const dependencyId of job.depends_on) {
      const candidates = (input.dependency_jobs ?? []).filter(
        (candidate) => candidate.id === dependencyId && candidate.team_id === teamId,
      );
      if (dependencyId === job.id || candidates.length > 1) {
        note('dependency', 'dependency_binding_invalid', dependencyId);
        return finish('unknown', 'dependency_binding_invalid');
      }
      const dependency = candidates[0];
      if (!dependency) {
        waiting = true;
        note('dependency', 'dependency_snapshot_missing', dependencyId);
      } else if (!jobStatuses.has(dependency.status)) {
        note('dependency', 'status_unrecognized', dependencyId);
        return finish('unknown', 'dependency_status_unrecognized');
      } else {
        note('dependency', 'status_' + dependency.status, dependencyId);
        if (['failed', 'cancelled', 'unknown'].includes(dependency.status)) blocked = true;
        else if (dependency.status !== 'succeeded') waiting = true;
      }
    }
    if (blocked) return finish('blocked', 'dependency_has_no_successful_outcome');
    if (team.status === 'paused') return finish('paused', 'team_paused_before_dispatch');
    if (team.status === 'cancelled') return finish('cancelled', 'team_cancelled_before_dispatch');
    if (team.status === 'needs_attention') return finish('blocked', 'team_needs_attention');
    if (waiting) return finish('waiting_dependency', 'dependencies_pending');
    return finish('queued', 'job_queued');
  }
  if (team.status === 'paused') return finish('paused', 'team_paused');
  if (team.status === 'cancelled') return finish('cancelled', 'team_cancelled');
  return finish('standby', 'no_assigned_job');
}
