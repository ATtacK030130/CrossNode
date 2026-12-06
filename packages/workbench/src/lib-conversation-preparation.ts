import { useEffect, useRef } from 'react';
import type { Conversation } from '../../client/src/types.ts';
import { client } from './lib-api.ts';

/** One selection = at most one optional hint. Data refreshes and TTL expiry do
 * not repeat it. A later explicit navigation can prepare an existing empty chat. */
export function useSelectedConversationPreparation(conversationId: string, conversation?: Conversation) {
  const selected = useRef<{ id: string; sent: boolean }>({ id: conversationId, sent: false });
  if (selected.current.id !== conversationId) selected.current = { id: conversationId, sent: false };
  useEffect(() => {
    if (selected.current.sent || !conversation || conversation.id !== conversationId) return;
    selected.current.sent = true;
    if (conversation.turn_count || conversation.last_session_id || conversation.active_session_id ||
        conversation.forked || conversation.native_fork_pending || conversation.archived || conversation.deleted ||
        conversation.agent_profile?.provider !== 'claude' || !conversation.settings.native_controls) return;
    // No durable UI intent and no automatic retry: this can only prepare an
    // unauthorised spare, and the actual send always validates independently.
    void client.call('conversations.prepare', { conversation_id: conversationId,
      expected_revision: conversation.revision }).catch(() => {});
  }, [conversationId, conversation]);
}
