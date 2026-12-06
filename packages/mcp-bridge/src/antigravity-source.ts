import type { NativeAgentSource } from '../../contracts/src/native-subagents.ts';

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

function validId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && !CONTROL_CHARS.test(value)
    ? value
    : undefined;
}

/**
 * Extract subagent provenance from Antigravity MCP `_meta` headers.
 * Root calls (conversation_id === root_conversation_id with no parent) return undefined
 * so only genuine subagent tool invocations carry a NativeAgentSource.
 */
export function extractAntigravitySource(meta: unknown): NativeAgentSource | undefined {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const record = meta as Record<string, unknown>;
  const conversationId = validId(record['antigravity.google/conversation_id']);
  if (!conversationId) return undefined;
  const parentId = validId(record['antigravity.google/parent_conversation_id']);
  const rootId = validId(record['antigravity.google/root_conversation_id']);
  const isChild =
    (parentId !== undefined && parentId !== conversationId) ||
    (rootId !== undefined && rootId !== conversationId);
  if (!isChild) return undefined;
  const effectiveParent =
    parentId && parentId !== conversationId
      ? parentId
      : rootId && rootId !== conversationId
        ? rootId
        : undefined;
  return {
    native_id: conversationId,
    ...(effectiveParent ? { parent_native_id: effectiveParent } : {}),
  };
}
