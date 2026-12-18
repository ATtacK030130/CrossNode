import type { Data } from './lib-api.ts';
import { hasCallResult } from './lib-call-view.ts';
import type { Profile } from './lib-types.ts';

type CallsList = Data<'conversations.calls.list'>;
export type AudienceCallRun = CallsList['calls'][number];
export type AudienceSeatRecord = CallsList['seats'][number];

const ACTIVE = new Set(['accepted', 'preparing', 'running', 'cancelling']);

export interface AudienceMember {
  seat: AudienceSeatRecord;
  name: string;
  provider?: string;
  model: string | null;
  activeCall: AudienceCallRun | null;
  lastStatus: string | null;
  /** Finished calls the Owner has not opened yet. */
  unread: number;
  unreadFailed: boolean;
  /** Active call is blocked on an interactive user question. */
  waitingInput?: boolean;
  /** Active call is blocked on an external-write approval. */
  waitingApproval?: boolean;
}

export interface AudienceAttention {
  questionCallIds?: ReadonlySet<string>;
  approvalCallIds?: ReadonlySet<string>;
}

/** What the audience saw last time, so the next look can tell what just finished. */
export interface AudienceWatch {
  primed: boolean;
  /** Seat id → call id seen running. */
  running: Map<string, string>;
  known: Set<string>;
}

export function createAudienceWatch(): AudienceWatch {
  return { primed: false, running: new Map(), known: new Set() };
}

/**
 * Calls that succeeded since the previous look: a call seen running that has now succeeded,
 * or a seat that first appears with its call already succeeded. The first
 * look only primes the watch, so history already on screen is not announced.
 */
export function finishedAudienceCalls(
  watch: AudienceWatch,
  members: readonly AudienceMember[],
  calls: readonly AudienceCallRun[],
): { seatId: string; callId: string }[] {
  const finished: { seatId: string; callId: string }[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const seatId = member.seat.id;
    seen.add(seatId);
    const previous = watch.running.get(seatId);
    const joined = watch.primed && !watch.known.has(seatId);
    if (member.activeCall) watch.running.set(seatId, member.activeCall.id);
    else watch.running.delete(seatId);
    if (previous && previous !== member.activeCall?.id) {
      if (calls.find((run) => run.id === previous)?.status === 'succeeded') finished.push({ seatId, callId: previous });
    } else if (joined && !member.activeCall) {
      const last = calls.filter((run) => run.seat_id === seatId).at(-1);
      if (last?.status === 'succeeded') finished.push({ seatId, callId: last.id });
    }
  }
  for (const seatId of [...watch.running.keys()]) if (!seen.has(seatId)) watch.running.delete(seatId);
  watch.known = seen;
  watch.primed = true;
  return finished;
}

/** One seat as the rail shows it. `read` is null until the read state is known. */
export function audienceMember(
  seat: AudienceSeatRecord,
  calls: readonly AudienceCallRun[],
  profiles: readonly Pick<Profile, 'id' | 'name' | 'provider'>[],
  read?: ReadonlySet<string> | null,
  attention?: AudienceAttention,
): AudienceMember {
  const runs = calls.filter((run) => run.seat_id === seat.id);
  const last = runs[runs.length - 1] ?? null;
  const profile = profiles.find((item) => item.id === seat.agent_profile_id);
  const unread = read ? runs.filter((run) => hasCallResult(run) && !read.has(run.id)) : [];
  const activeCall = [...runs].reverse().find((run) => ACTIVE.has(run.status)) ?? null;
  const waitingInput = Boolean(
    activeCall?.session?.runtime?.waiting_for_input ||
      (attention?.questionCallIds && runs.some((run) => attention.questionCallIds!.has(run.id))),
  );
  const waitingApproval = Boolean(
    activeCall?.session?.runtime?.waiting_for_approval ||
      (attention?.approvalCallIds && runs.some((run) => attention.approvalCallIds!.has(run.id))),
  );
  return {
    seat,
    name: profile?.name ?? last?.agent_name ?? seat.agent_profile_id,
    provider: profile?.provider ?? last?.provider,
    model: last?.runtime_options.model ?? null,
    activeCall,
    lastStatus: last?.status ?? null,
    unread: unread.length,
    unreadFailed: unread.some((run) => run.status !== 'succeeded'),
    waitingInput,
    waitingApproval,
  };
}

/**
 * Collaborators beside the chat, in first-seated order: used successfully before, working now,
 * waiting for user input/approval, or holding a result not opened yet. Dismissed seats stay out;
 * `keepSeatId` (its panel is open) stays in.
 */
export function audienceMembers(
  seats: readonly AudienceSeatRecord[],
  calls: readonly AudienceCallRun[],
  profiles: readonly Pick<Profile, 'id' | 'name' | 'provider'>[],
  read?: ReadonlySet<string> | null,
  keepSeatId?: string | null,
  attention?: AudienceAttention,
): AudienceMember[] {
  return seats
    .map((seat) => audienceMember(seat, calls, profiles, read, attention))
    .filter(
      ({ seat, activeCall, unread, waitingInput, waitingApproval }) =>
        !seat.dismissed &&
        (seat.in_audience || !!activeCall || unread > 0 || !!waitingInput || !!waitingApproval || seat.id === keepSeatId),
    );
}
