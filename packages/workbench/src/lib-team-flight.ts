import type { Message } from './lib-types.ts';

export const FLIGHT_DURATION_MS = 920;
export const FLIGHT_LIFETIME_MS = 1150;
export const FLIGHT_LIMIT = 2;
export const OVERFLOW_ANCHOR = '__team_overflow__';

export interface FlightCursor {
  teamId: string;
  sequence: number;
  live: boolean;
  armedAt: number;
}

/** A message record is not proof that its recipient model has read it. */
export function observeTeamMessages(previous: FlightCursor | null, input: {
  teamId: string;
  messages: Message[] | undefined;
  live: boolean;
  visible: boolean;
  now: number;
}) {
  const current = input.messages?.filter(message => message.team_id === input.teamId);
  if (!current) return { cursor: null, fresh: [] as Message[], reset: true };
  if (input.messages!.length && !current.length) return { cursor: null, fresh: [] as Message[], reset: true };
  const sequence = Math.max(0, ...current.map(message => message.sequence));
  const live = input.live && input.visible;
  const reset = !previous || previous.teamId !== input.teamId || sequence < previous.sequence;
  const baseline = reset || !live || !previous?.live;
  const cursor: FlightCursor = { teamId: input.teamId, sequence, live, armedAt: baseline ? input.now : previous.armedAt };
  if (baseline) return { cursor, fresh: [] as Message[], reset };
  const ids = new Set<string>();
  const fresh = current.filter(message => {
    const time = Date.parse(message.created_at);
    if (message.sequence <= previous.sequence || ids.has(message.id) || !Number.isFinite(time)
      || time < previous.armedAt || time > input.now + 5000 || input.now - time > 20000) return false;
    ids.add(message.id);
    return true;
  }).sort((a, b) => a.sequence - b.sequence);
  return { cursor, fresh, reset };
}

export interface TeamFlight {
  id: string;
  pair: string;
  from: string;
  to: string;
  messageIds: string[];
  count: number;
  latestSequence: number;
  startedAt: number;
  expiresAt: number;
  returning: boolean;
}

export interface MessageNotice { count: number; sequence: number }

/** Only actual inter-member messages generate flights. Owner and system notices remain in chat. */
export function memberMessageTargets(message: Message, memberIds: readonly string[]) {
  if (message.source !== 'agent' || !message.from_member_id || !memberIds.includes(message.from_member_id)) return [];
  const targets = message.to_member_id === null ? memberIds : [message.to_member_id];
  return targets.filter((id, index) => id !== message.from_member_id && memberIds.includes(id) && targets.indexOf(id) === index);
}

/** All observed messages update page-local notices, even if motion is suppressed by the burst cap. */
export function addMessageNotices(previous: Record<string, MessageNotice>, messages: Message[], memberIds: readonly string[]) {
  const next = Object.fromEntries(Object.entries(previous).filter(([id]) => memberIds.includes(id)));
  for (const message of [...messages].sort((a, b) => a.sequence - b.sequence)) {
    for (const target of memberMessageTargets(message, memberIds)) {
      const prior = next[target];
      if (prior && prior.sequence >= message.sequence) continue;
      next[target] = { count: Math.min(99, (prior?.count ?? 0) + 1), sequence: message.sequence };
    }
  }
  return next;
}

/** Coalesce one short burst per sender/recipient. Never queue animations behind real state. */
export function mergeTeamFlights(previous: TeamFlight[], messages: Message[], memberIds: readonly string[], supervisorId: string, now: number) {
  const next = previous.filter(flight => flight.expiresAt > now && memberIds.includes(flight.from) && memberIds.includes(flight.to)).slice(0, FLIGHT_LIMIT)
    .map(flight => ({ ...flight, messageIds: [...flight.messageIds] }));
  const ordered = [...messages].sort((a, b) => a.sequence - b.sequence);
  for (const message of ordered) {
    for (const target of memberMessageTargets(message, memberIds)) {
      const pair = JSON.stringify([message.from_member_id, target]);
      const existing = next.find(flight => flight.pair === pair);
      if (existing) {
        if (!existing.messageIds.includes(message.id)) {
          existing.messageIds.push(message.id);
          existing.count += 1;
          existing.latestSequence = Math.max(existing.latestSequence, message.sequence);
        }
      } else if (next.length < FLIGHT_LIMIT) {
        next.push({ id: message.id + ':' + target, pair, from: message.from_member_id!, to: target,
          messageIds: [message.id], count: 1, latestSequence: message.sequence,
          startedAt: now, expiresAt: now + FLIGHT_LIFETIME_MS, returning: target === supervisorId });
      }
    }
  }
  return next;
}

/** Keep the overflow calculation and rendered seat width in sync. */
export function teamSeatWidth(width: number) {
  return width < 560 ? 174 : 220;
}

export function visibleTeamCount(width: number, members: number) {
  if (members <= 0) return 0;
  const seat = teamSeatWidth(width);
  const gap = 8;
  if (members * seat + Math.max(0, members - 1) * gap <= width) return members;
  return Math.min(members, Math.max(1, Math.floor((Math.max(0, width) - 58) / (seat + gap))));
}

export interface FlightPoint { x: number; y: number; radius: number }
export interface FlightSample { x: number; y: number; angle: number; offset: number }

/** Shallow paths live above/below portrait edges; a reply uses the lower lane. */
export function sampleFlightPath(from: FlightPoint, to: FlightPoint, height: number, returning: boolean): FlightSample[] {
  if (![from.x, from.y, from.radius, to.x, to.y, to.radius, height].every(Number.isFinite) || height < 24) return [];
  const sign = to.x >= from.x ? 1 : -1;
  const top = 9, bottom = height - 9;
  const sy = Math.max(top, Math.min(bottom, from.y + (returning ? 1 : -1) * (from.radius + 2)));
  const ey = Math.max(top, Math.min(bottom, to.y + (returning ? 1 : -1) * (to.radius + 2)));
  const sx = from.x + sign * 3, ex = to.x - sign * 3;
  if (Math.abs(ex - sx) < 10) return [];
  const laneY = returning ? bottom : top;
  const cx1 = sx + (ex - sx) * .28, cx2 = sx + (ex - sx) * .72;
  const samples = Array.from({ length: 25 }, (_, index) => {
    const t = index / 24, u = 1 - t;
    const x = u ** 3 * sx + 3 * u ** 2 * t * cx1 + 3 * u * t ** 2 * cx2 + t ** 3 * ex;
    const y = u ** 3 * sy + 3 * u ** 2 * t * laneY + 3 * u * t ** 2 * laneY + t ** 3 * ey;
    const dx = 3 * u ** 2 * (cx1 - sx) + 6 * u * t * (cx2 - cx1) + 3 * t ** 2 * (ex - cx2);
    const dy = 3 * u ** 2 * (laneY - sy) + 3 * t ** 2 * (ey - laneY);
    return { x, y, angle: Math.atan2(dy, dx) * 180 / Math.PI, offset: .12 + .76 * t };
  });
  // atan2 crosses -180/180 for leftward arcs. Unwrap it so the plane never spins a full turn.
  for (let index = 1; index < samples.length; index += 1) {
    while (samples[index].angle - samples[index - 1].angle > 180) samples[index].angle -= 360;
    while (samples[index].angle - samples[index - 1].angle < -180) samples[index].angle += 360;
  }
  return samples;
}
