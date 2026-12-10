import { nativeTitleEvent } from './native-title.ts';

/** Grok Build CLI ACP v1 notifications and Crossnode adapter receipts. */
export function normalizeGrokEvent(native: Record<string, any>) {
  const params = native.params;
  if (native.crossnode?.replay === true) {
    return { kind: 'native.event', native_type: 'grok.history_replay' };
  }
  if (native.method === 'crossnode/grok') {
    if (params?.event === 'session_started' && typeof params.sessionId === 'string') {
      return { kind: 'session.started', native_session_id: params.sessionId };
    }
    if (params?.event === 'turn_finished') {
      return {
        kind: 'turn.finished',
        native_session_id: params.sessionId ?? null,
        status:
          params.stopReason === 'end_turn' && params.status === 'completed'
            ? 'completed'
            : params.stopReason === 'cancelled' && params.status === 'cancelled'
              ? 'cancelled'
              : params.status === 'failed'
                ? 'failed'
                : 'unverified',
        ...(params.error && typeof params.error === 'object' ? { error: params.error } : {}),
      };
    }
  }
  if (native.method === 'session/update' && typeof params?.sessionId === 'string') {
    const update = params.update;
    if (
      update?.sessionUpdate === 'agent_message_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      return { kind: 'message.delta', text: update.content.text };
    }
    if (
      update?.sessionUpdate === 'agent_thought_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      return { kind: 'reasoning.delta', text: update.content.text };
    }
    if (update?.sessionUpdate === 'session_info_update') {
      const title = nativeTitleEvent(update.title, params.sessionId, 'provider');
      if (title) return title;
    }
    if (update?.sessionUpdate === 'tool_call') {
      const rawInput = update.rawInput;
      const mcpToolName =
        rawInput && typeof rawInput === 'object' && typeof rawInput.tool_name === 'string'
          ? rawInput.tool_name
          : null;
      return {
        kind: 'tool.requested',
        tool: mcpToolName ?? update.title ?? update.name ?? null,
        tool_call_id: update.toolCallId ?? null,
      };
    }
  }
  if (native.method === '_x.ai/session_notification' && typeof params?.sessionId === 'string') {
    const update = params.update;
    if (update?.sessionUpdate === 'session_summary_generated') {
      const title = nativeTitleEvent(update.session_summary, params.sessionId, 'provider');
      if (title) return title;
    }
  }
  return { kind: 'native.event', native_type: native.method ?? 'grok.response' };
}
