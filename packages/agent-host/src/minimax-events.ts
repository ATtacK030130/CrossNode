import { nativeTitleEvent } from './native-title.ts';

/** MiniMax Code ACP v1 notifications and adapter receipts. */
export function normalizeMinimaxEvent(native: Record<string, any>) {
  const params = native.params;
  if (native.crossnode?.replay === true) {
    return { kind: 'native.event', native_type: 'minimax.history_replay' };
  }
  if (native.method === 'crossnode/minimax') {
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
      return {
        kind: 'tool.requested',
        tool: update.name ?? update.title ?? null,
        tool_call_id: update.toolCallId ?? null,
      };
    }
  }
  return { kind: 'native.event', native_type: native.method ?? 'minimax.response' };
}
