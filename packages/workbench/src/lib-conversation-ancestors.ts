import { read, type Data } from './lib-api.ts';
import { useResource } from './lib-hooks.ts';
import { loadConversationRoots } from './lib-conversation-tree.ts';

type Conversation = Data<'conversations.get'>;

/** Ancestors are separate from paged results so they never change the next-page cursor. */
export function useConversationAncestors(projectId: string, conversations: Conversation[]) {
  const identities = conversations.map(item => [item.id, item.fork_root_id ?? null]).sort();
  return useResource('conversation-ancestors:' + projectId + ':' + JSON.stringify(identities), signal =>
    loadConversationRoots(projectId, conversations, id => read('conversations.get', { conversation_id:id }, signal)));
}
