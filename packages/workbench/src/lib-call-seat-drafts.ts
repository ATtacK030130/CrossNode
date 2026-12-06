import type { Profile } from './lib-types.ts';
import type { CallSeatDraft } from './ui-agent-call.tsx';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PERMISSIONS = new Set<CallSeatDraft['permissionMode']>(['full_access', 'auto', 'ask', 'read_only']);

/** One saved capsule list per conversation; attachments keep their own drafts per capsule. */
export function callSeatDraftKey(projectId: string, conversationId: string): string {
  return 'crossnode.call-seats.v1.' + encodeURIComponent(projectId) + '.' + encodeURIComponent(conversationId);
}

/** Attachment draft identity of one capsule, for `useChatAttachments`. */
export function callSeatAttachmentDraftKey(conversationId: string, seatKey: string): string {
  return 'call-seat:' + conversationId + ':' + seatKey;
}

/**
 * Restores the called-agent capsules of one conversation. A known profile replaces the saved
 * snapshot so the send uses its current revision; an archived one drops the capsule.
 */
export function readCallSeatDrafts(
  storage: Pick<Store, 'getItem'> | undefined,
  key: string,
  profiles: readonly Profile[],
): CallSeatDraft[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(storage?.getItem(key) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item: Partial<CallSeatDraft> | null): CallSeatDraft[] => {
    if (!item || typeof item.key !== 'string' || !item.profile || typeof item.profile.id !== 'string') return [];
    const live = profiles.find((profile) => profile.id === item.profile!.id);
    const profile = live ?? item.profile;
    if (profile.archived_at) return [];
    return [
      {
        key: item.key,
        profile,
        model: typeof item.model === 'string' ? item.model : null,
        modelProvider: typeof item.modelProvider === 'string' ? item.modelProvider : null,
        effort: typeof item.effort === 'string' ? item.effort : null,
        permissionMode: item.permissionMode && PERMISSIONS.has(item.permissionMode) ? item.permissionMode : 'full_access',
        text: typeof item.text === 'string' ? item.text : '',
        reusesContext: !!item.reusesContext,
      },
    ];
  });
}

/** Saves the capsules without their live upload state; an empty list removes the entry. */
export function writeCallSeatDrafts(
  storage: Pick<Store, 'setItem' | 'removeItem'> | undefined,
  key: string,
  seats: readonly CallSeatDraft[],
): void {
  try {
    if (!seats.length) {
      storage?.removeItem(key);
      return;
    }
    storage?.setItem(
      key,
      JSON.stringify(
        seats.map((seat) => ({
          key: seat.key,
          profile: seat.profile,
          model: seat.model,
          modelProvider: seat.modelProvider,
          effort: seat.effort,
          permissionMode: seat.permissionMode,
          text: seat.text,
          reusesContext: seat.reusesContext,
        })),
      ),
    );
  } catch {
    // Storage full or unavailable: the capsules still work for this session.
  }
}
