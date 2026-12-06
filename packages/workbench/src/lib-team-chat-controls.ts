import { t as tr } from './lib-i18n.ts';
import type { TeamInterjection } from '../../teams/src/contracts.ts';

type ReceiptState = Pick<TeamInterjection, 'status' | 'delivery'>;

/** An older chat poll must not erase the live receipt before its projection catches up. */
export function teamInterjectionForDisplay(stored: ReceiptState, receipt?: ReceiptState): ReceiptState {
  if (!receipt || stored.status !== 'pending') return stored;
  if (receipt.status !== 'pending') return receipt;
  const rank = (value: ReceiptState) => value.delivery?.status === 'unknown' ? 3
    : value.delivery?.status === 'accepted' ? 2 : value.delivery ? 1 : 0;
  return rank(receipt) > rank(stored) ? receipt : stored;
}

/** Delivery acknowledgements are receipt evidence, never proof of completed work. */
export function teamInterjectionLabel(receipt: ReceiptState): string {
  if (receipt.status === 'cancelled') return tr('插话已取消', 'Follow-up cancelled');
  if (receipt.status === 'rejected') return tr('插话未采纳', 'Follow-up declined');
  if (receipt.status === 'unknown' || receipt.delivery?.status === 'unknown')
    return tr('插话接收状态待核对', 'Follow-up receipt needs checking');
  const delivery = receipt.delivery;
  if (receipt.status === 'confirmed' && (!delivery || delivery.reason === 'MEMBER_CONFIRMED'))
    return tr('插话已确认', 'Follow-up acknowledged');
  if (delivery?.status === 'accepted') {
    if (delivery.delivery === 'native_queue') return tr('插话已进入 Agent 队列', 'Follow-up queued by Agent');
    if (delivery.delivery === 'current_turn') return tr('插话已送达当前回合', 'Follow-up delivered to current turn');
    return tr('插话已送达后续回合', 'Follow-up delivered to follow-up turn');
  }
  if (delivery?.status === 'pending' && delivery.delivery === 'next_turn')
    return tr('插话已排队，等待后续回合', 'Follow-up queued for a later turn');
  if (delivery?.status === 'rejected') return tr('插话暂未送达', 'Follow-up not delivered');
  return tr('插话已保存，等待读取', 'Follow-up saved; waiting to be read');
}

/** Queued work remains stoppable even when configuration or approval has paused dispatch. */
export function teamReplyControls(jobs: ReadonlyArray<{ status: string }>, status: string) {
  const replying = jobs.some(job => ['queued', 'starting', 'running'].includes(job.status));
  return {
    replying,
    interject: replying && ['running', 'paused', 'needs_attention', 'changes_requested'].includes(status),
  };
}

/** The RPC receipt bridges the interval before the corresponding chat page arrives. */
export function unshownTeamInterjections<T extends { id: string }>(
  receipts: readonly T[], items: ReadonlyArray<{ interjection?: { id: string } }>,
): T[] {
  const shown = new Set(items.flatMap(item => item.interjection ? [item.interjection.id] : []));
  return receipts.filter(receipt => !shown.has(receipt.id));
}
