import type { Data } from './lib-api.ts';

export type CallRun = Data<'conversations.calls.list'>['calls'][number];

/** The collaborator panel docks beside the chat when the layout is wide enough, else overlays it. */
export const CALL_PANEL_WIDTH = 380;
export const CALL_PANEL_DOCK_WIDTH = 960;

const ACTIVE = new Set(['accepted', 'preparing', 'running', 'cancelling']);
export const isActiveCall = (run: Pick<CallRun, 'status'>) => ACTIVE.has(run.status);
/** A finished call the Owner may not have seen yet. Their own stops are not news. */
export const hasCallResult = (run: Pick<CallRun, 'status'>) =>
  run.status === 'succeeded' || run.status === 'failed' || run.status === 'unknown';

/** Calls sent together in one message. */
export interface CallBatch {
  id: string;
  calls: CallRun[];
  placement: 'message' | 'reply' | 'after';
  messageTurnId: string | null;
  anchorTurnId: string | null;
  displayAnchor?: CallRun['display_anchor'];
  createdAt: string;
}

export function callBatches(calls: readonly CallRun[]): CallBatch[] {
  const batches = new Map<string, CallBatch>();
  for (const call of calls) {
    const batch = batches.get(call.batch_id);
    if (batch) {
      batch.calls.push(call);
      continue;
    }
    batches.set(call.batch_id, {
      id: call.batch_id,
      calls: [call],
      placement: call.placement ?? 'after',
      messageTurnId: call.message_turn_id ?? null,
      anchorTurnId: call.anchor_turn_id,
      displayAnchor: call.display_anchor,
      createdAt: call.created_at,
    });
  }
  return [...batches.values()];
}

export interface CallPlacements {
  /** Main turn ID → batches written in that user message. */
  message: Map<string, CallBatch[]>;
  /** Batches of the message that is being sent right now (its turn is not listed yet). */
  pending: CallBatch[];
  /** Turn ID → batches sent while that reply was being written. */
  reply: Map<string, CallBatch[]>;
  /** Turn ID (null = before the first turn) → batches shown after that turn. */
  after: Map<string | null, CallBatch[]>;
  /** Anchored to a turn that is not on screen (earlier page or another version). */
  orphans: CallBatch[];
}

export function placeCalls(
  batches: readonly CallBatch[],
  loadedTurnIds: ReadonlySet<string>,
  pendingTurnId?: string,
): CallPlacements {
  const placed: CallPlacements = { message: new Map(), pending: [], reply: new Map(), after: new Map(), orphans: [] };
  const push = <K,>(map: Map<K, CallBatch[]>, key: K, batch: CallBatch) => {
    const list = map.get(key);
    if (list) list.push(batch);
    else map.set(key, [batch]);
  };
  for (const batch of batches) {
    if (batch.messageTurnId && loadedTurnIds.has(batch.messageTurnId)) push(placed.message, batch.messageTurnId, batch);
    else if (batch.messageTurnId && batch.messageTurnId === pendingTurnId) placed.pending.push(batch);
    else if (batch.placement === 'reply' && batch.displayAnchor && batch.anchorTurnId && loadedTurnIds.has(batch.anchorTurnId))
      push(placed.reply, batch.anchorTurnId, batch);
    else if (!loadedTurnIds.size || batch.anchorTurnId === null) push(placed.after, null, batch);
    else if (loadedTurnIds.has(batch.anchorTurnId)) push(placed.after, batch.anchorTurnId, batch);
    else placed.orphans.push(batch);
  }
  return placed;
}

export interface TailOrphanCallWindow {
  messagesLoaded: boolean;
  loadedTurnIds: ReadonlySet<string>;
  hasEarlierTurns: boolean;
  earliestLoadedCreatedAt?: string;
  latestLoadedCreatedAt?: string;
  liveTailTurnIds?: ReadonlySet<string>;
}

/**
 * Orphan call batches that should render at the transcript tail.
 * Active calls always stay visible; settled calls anchored to earlier unloaded pages wait until
 * those pages are loaded instead of piling up below the latest turn.
 */
export function tailOrphanCallBatches(
  orphans: readonly CallBatch[],
  window: TailOrphanCallWindow,
): CallBatch[] {
  if (!window.messagesLoaded) return orphans.filter((batch) => batch.calls.some(isActiveCall));
  if (!window.hasEarlierTurns || !window.loadedTurnIds.size) return [...orphans];
  const earliestMs = window.earliestLoadedCreatedAt ? Date.parse(window.earliestLoadedCreatedAt) : NaN;
  const latestMs = window.latestLoadedCreatedAt ? Date.parse(window.latestLoadedCreatedAt) : NaN;
  return orphans.filter((batch) => {
    if (batch.calls.some(isActiveCall)) return true;
    const anchors = [batch.messageTurnId, batch.anchorTurnId];
    if (window.liveTailTurnIds && anchors.some((id) => !!id && window.liveTailTurnIds!.has(id))) {
      return true;
    }
    const batchMs = Date.parse(batch.createdAt);
    if (Number.isFinite(batchMs) && Number.isFinite(latestMs) && batchMs > latestMs) return true;
    if (Number.isFinite(batchMs) && Number.isFinite(earliestMs) && batchMs <= earliestMs) return false;
    return !anchors.some((id) => !!id);
  });
}

/** The first readable line of the final reply, without Markdown decoration. */
export function callSummary(call: Pick<CallRun, 'assistant_text' | 'assistant_output'>): string {
  const output = call.assistant_output?.version === 1 ? call.assistant_output : undefined;
  const final = output?.messages.find((message) => message.id === output.final_message_id)
    ?? output?.messages.findLast((message) => message.text.trim());
  const source = (final?.text ?? call.assistant_text ?? '').replace(/(```|~~~)[\s\S]*?(\1|$)/g, '\n');
  for (const line of source.split('\n')) {
    const text = line
      .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+|\|)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)/g, '')
      .trim();
    if (/[\p{L}\p{N}]/u.test(text)) return text.length > 160 ? text.slice(0, 160).trimEnd() + '…' : text;
  }
  return '';
}
