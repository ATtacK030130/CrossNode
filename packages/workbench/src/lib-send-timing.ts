import type {StartupEvent} from './lib-agent-activity.ts';

/** All elapsed values here are browser-only. A buffered receipt is an observation,
 * not the time a remote process ran. No text or native identifiers are retained. */
export type SendTiming = {
  started: number; storage?: number; receipt?: number; textReceived?: number; rendered?: number;
  clicked?: number; ackSeen?: number; startedSeen?: number; buffered?: boolean;
};
const recent = new Map<string, SendTiming>();
const clicks = new Map<string,number>();

export function markSendClick(id:string, at:number) {
  clicks.set(id,at);
  if (clicks.size > 100) clicks.delete(clicks.keys().next().value!);
}

export function beginSendTiming(id: string) {
  const timing: SendTiming = { started: performance.now(), clicked:clicks.get(id) };
  clicks.delete(id);
  recent.set(id, timing);
  if (recent.size > 100) recent.delete(recent.keys().next().value!);
  return timing;
}

export function sendTiming(id: string) { return recent.get(id); }

export function startupEvidence(event: StartupEvent) {
  if (event.kind !== 'native.event') return;
  const n = (event.payload as {native?:Record<string,any>} | null)?.native;
  if (!n || n.crossnode?.replay === true) return;
  const p = n.params;
  if (n.method === 'turn/started' && p?.turn?.id && p.threadId && n.crossnode?.native_started === true)
    return 'started';
  if (n.method === 'crossnode/zcode' && p?.event==='turn_accepted' && p.sessionId && p.nativeInputId) return 'accepted';
  if (n.method === 'crossnode/pi' && p?.event === 'turn_accepted' && p.sessionId) return 'accepted';
  if (n.method === 'crossnode/nativeTurnStarted' && p?.provider === 'claude') return 'started';
  if (n.method === 'crossnode/promptAnchor' && p?.provider === 'dsh' && p.message_id && Number.isSafeInteger(p.event_sequence))
    return 'started';
  if (n.method === 'crossnode/runtimeProgress' && p?.phase === 'waiting_model' && !p.api_retry &&
      (p.native_started === true || (Number.isFinite(n.startup_timing?.ms?.native_ack) && n.startup_timing.ms.native_ack >= 0)) &&
      ['codex','claude','dsh'].includes(p.provider)) return p.native_started === true ? 'both' : 'accepted';
}

export function observeSendTiming(event:StartupEvent, buffered:boolean) {
  const t = recent.get(event.session_id);
  if (t?.clicked === undefined || (t.ackSeen !== undefined && t.startedSeen !== undefined)) return;
  const evidence = startupEvidence(event);
  if (!evidence) return;
  const elapsed = Math.round(performance.now()-t.clicked);
  if (evidence !== 'started') t.ackSeen ??= elapsed;
  if (evidence !== 'accepted') t.startedSeen ??= elapsed;
  if (buffered) t.buffered = true;
}
