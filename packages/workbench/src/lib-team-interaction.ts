import type { JobRecord, TeamEvent } from '../../teams/src/contracts.ts';

export interface TeamInteraction {
  id: string;
  eventSequence: number;
  teamId: string;
  jobId: string;
  from: string;
  to: string;
  direction: 'codex-to-dsh' | 'dsh-to-codex';
}

type InteractionMember = { member_id: string; provider?: string };
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/** The caller supplies fresh, deduplicated events; a failed draw must not be retried. */
export function interactionForEvent(
  event: TeamEvent,
  supervisorId: string,
  members: readonly InteractionMember[],
  random: () => number = Math.random,
): TeamInteraction | null {
  if (event.kind !== 'job.queued') return null;
  const payload = record(event.payload);
  const assignedBy = record(payload?.assigned_by);
  if (payload?.kind !== 'work' || typeof payload.job_id !== 'string' ||
    typeof payload.member_id !== 'string' || assignedBy?.member_id !== supervisorId ||
    typeof assignedBy.job_id !== 'string' || payload.member_id === supervisorId) return null;
  const from = members.find(member => member.member_id === supervisorId);
  const to = members.find(member => member.member_id === payload.member_id);
  const direction = from?.provider === 'codex' && to?.provider === 'dsh' ? 'codex-to-dsh'
    : from?.provider === 'dsh' && to?.provider === 'codex' ? 'dsh-to-codex' : null;
  if (!direction || random() >= 0.6) return null;
  return {
    id: `${event.team_id}:${event.sequence}`,
    eventSequence: event.sequence,
    teamId: event.team_id,
    jobId: payload.job_id,
    from: supervisorId,
    to: payload.member_id,
    direction,
  };
}

const handedOff = new Set(['running', 'succeeded', 'failed', 'cancelled', 'unknown']);
const completedEvents = new Set([...handedOff].map(status => `job.${status}`));

/** Receiving the runtime, or ending before it starts, completes the handoff. */
export function handoffComplete(
  interaction: TeamInteraction,
  jobs: readonly Pick<JobRecord, 'id' | 'status'>[],
  events: readonly TeamEvent[],
): boolean {
  const job = jobs.find(entry => entry.id === interaction.jobId);
  if (job && handedOff.has(job.status)) return true;
  return events.some(event => {
    if (event.team_id !== interaction.teamId || event.sequence <= interaction.eventSequence) return false;
    const payload = record(event.payload);
    if (payload?.job_id !== interaction.jobId) return false;
    return completedEvents.has(event.kind) ||
      (event.kind === 'job.cancellation_requested' && payload.runtime_confirmation_required === false);
  });
}
