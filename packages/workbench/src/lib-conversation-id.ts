const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Single source of truth for conversation item IDs under the `sessions` view.
 * Conversations created from a phone up to 0.6.0 were saved with a bare UUID; they must still open as chats.
 * Links to an execution record name the `executions` view themselves instead of relying on this.
 */
export const isConversationItemId = (id: string | null | undefined): id is string =>
  !!id && (id.startsWith('chat-') || UUID.test(id));
