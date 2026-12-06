import type { TeamEvent } from '../../teams/src/contracts.ts';

/** The stream's opening watermark separates live handoffs from historical replay. */
export interface HandoffEventCursor {
  teamId: string;
  sequence: number | null;
  armedAt: number;
}

export function observeHandoffEvent(cursor: HandoffEventCursor | null, event: TeamEvent, visible: boolean) {
  if (!cursor || event.team_id !== cursor.teamId ||
    (cursor.sequence !== null && event.sequence <= cursor.sequence)) return { cursor, fresh: null };
  // A source reset has no sequence watermark. Its timestamp separates old rows
  // until the first genuinely new event establishes the sequence again.
  if (cursor.sequence === null && Date.parse(event.created_at) < cursor.armedAt)
    return { cursor, fresh: null };
  const next = { ...cursor, sequence: event.sequence };
  return { cursor: next, fresh: visible && event.kind.startsWith('job.') ? event : null };
}

export function retainHandoffEvent(previous: TeamEvent[], event: TeamEvent) {
  return [...previous.filter(entry => entry.team_id === event.team_id && entry.sequence !== event.sequence), event].slice(-32);
}
