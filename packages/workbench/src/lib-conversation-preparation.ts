import { useEffect, useRef } from 'react';
import type { Conversation } from '../../client/src/types.ts';
import { client } from './lib-api.ts';

const PREPARATION_TTL_MS = 295_000;

function isConversationEligibleForPreparation(conversation: Conversation): boolean {
  if (
    conversation.active_session_id ||
    conversation.forked ||
    conversation.native_fork_pending ||
    conversation.archived ||
    conversation.deleted
  ) {
    return false;
  }
  const provider = conversation.agent_profile?.provider;
  if (provider === 'claude') {
    return !conversation.turn_count && !conversation.last_session_id && !!conversation.settings.native_controls;
  }
  return provider === 'codex' || provider === 'antigravity' || provider === 'grok' || provider === 'minimax';
}

/** One selection = at most one optional hint within the 295s prewarm TTL window.
 * Polls and normal React re-renders do not repeat it; re-selecting a changed
 * revision or staying idle past the 300s prewarm expiry can re-prepare. */
export function useSelectedConversationPreparation(conversationId: string, conversation?: Conversation) {
  const selected = useRef<{ id: string; sentAt: number | null }>({ id: conversationId, sentAt: null });
  const recent = useRef<Map<string, { revision: number; sentAt: number }>>(new Map());
  if (selected.current.id !== conversationId) selected.current = { id: conversationId, sentAt: null };
  useEffect(() => {
    if (!conversation || conversation.id !== conversationId) return;
    const now = Date.now();
    if (selected.current.sentAt !== null && now - selected.current.sentAt < PREPARATION_TTL_MS) return;
    const previous = recent.current.get(conversationId);
    if (previous && previous.revision === conversation.revision && now - previous.sentAt < PREPARATION_TTL_MS) {
      selected.current.sentAt = previous.sentAt;
      return;
    }
    selected.current.sentAt = now;
    if (!isConversationEligibleForPreparation(conversation)) return;
    recent.current.set(conversationId, { revision: conversation.revision, sentAt: now });
    // No durable UI intent and no automatic retry: this can only prepare an
    // unauthorised spare, and the actual send always validates independently.
    void client.call('conversations.prepare', {
      conversation_id: conversationId,
      expected_revision: conversation.revision,
    }).catch(() => {});
  }, [conversationId, conversation]);
}
